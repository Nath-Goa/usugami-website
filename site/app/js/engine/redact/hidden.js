// Pages without boxes that would keep, out of sight, something the boxes hide (the app's
// Redactor.keepingHidden): they draw a content stream of a page with boxes, or an image or form a
// box covers part of, but don't show the part under the box, which would then stay in the file. A
// scanned spread split into two pages is like that when each page draws the whole scan and its
// crop box shows one half. Those pages become pictures too, of what they show. When a page
// without boxes shows that part, as with a logo every page draws, it is there for all to see
// anyway, so no page becomes a picture because of it.
//
// So it is with a form field a box covers where a page shows it, whose value a hidden copy of it
// on another page, or one outside what that page shows, would keep; and with scans that share a
// table of letter shapes with a scan of a page with boxes (the app's 4.1.0).
import {
  placements, contentStreams, mayDraw, annotationPlacements, isHiddenAnnotation,
} from './content.js';
import {
  N, get, getName, resolve, items, numbers, dictOf, pageView, PDFDict, PDFArray, PDFStream, PDFString, PDFHexString, PDFNull,
} from './objects.js';
import { mapped, inverted, intersection, inside, pageArea } from './boxes.js';

/** How far, in points, something may reach past the edge of a page and still count as shown on it. */
const SLACK = 1;

/** What of `area` the forms it is drawn in let show, if they cut it to `clip`; null for nothing. */
const shownPart = (area, clip) => (clip == null ? area : intersection(area, clip));

/**
 * The indices of the pages without boxes that keep, out of sight, part of what the boxes hide.
 * `byPage` maps page indices to their boxes; `frames` gives each page's frame (as shown).
 *
 * So it is with a form field a box covers where a page shows it: the field keeps its value for
 * its other widgets too (a name filled in once and repeated on each page). A page without boxes
 * that has one of those and doesn't show it (a hidden one, or one outside what the page shows)
 * would keep the value in the file with nothing to draw a box on, and becomes a picture too;
 * unless some page without boxes shows the field, where it is the user's to box.
 *
 * And so it is with scans that share a table of shapes (JBIG2 keeps each letter's shape once, and
 * a table of them can serve many pages: /JBIG2Globals). The table holds the shapes of a page with
 * boxes among those of the others, under the boxes too, and stays as long as one scan uses it.
 * Which shapes are whose can't be told without reading the scans, so every page without boxes
 * that can draw a scan with such a table becomes a picture too, also where its scan has a copy of
 * the table of its own (the same bytes in another object: the parts of a split PDF merged again
 * each bring theirs).
 */
export function keepingHidden(reader, nodes, byPage, frames, check) {
  const { ctx } = reader;
  // What the boxes hide: in the page's own coordinates, for each content stream that drew it…
  const inStreams = new Map();
  // …and in their own space, for the images and forms under them.
  const inXObjects = new Map();
  // …and the form fields with a value that a box covers where a page shows them.
  const boxedFields = new Set();
  const fieldKeptBy = new Map();
  const fieldShown = new Set();
  // …and the tables of shapes their scans share with other pages' scans.
  const tables = new Set();
  const add = (map, key, part) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(part);
  };
  // A damaged PDF may list a widget among a field's /Kids without the widget naming the field (/Parent).
  const listedUnder = new Map();
  const list = (kids, field, depth) => {
    if (!(kids instanceof PDFArray) || depth > 32) return;
    for (const kid of items(ctx, kids)) {
      if (!(kid instanceof PDFDict)) continue;
      if (field) {
        if (listedUnder.has(kid)) continue;
        listedUnder.set(kid, field);
      }
      list(get(kid, 'Kids'), kid, depth + 1);
    }
  };
  list(get(get(reader.doc.catalog, 'AcroForm'), 'Fields'), null, 0);
  const fieldsOf = (widget) => {
    const out = [];
    for (let field = widget; field instanceof PDFDict && out.length < 32;) {
      out.push(field);
      const parent = get(field, 'Parent');
      field = parent instanceof PDFDict ? parent : listedUnder.get(field);
    }
    return out;
  };
  for (const [index, boxes] of byPage) {
    check?.();
    const node = nodes[index];
    const frame = frames(index);
    const sw = frame.shownWidth;
    const sh = frame.shownHeight;
    const areas = boxes.map((box) => pageArea(frame.matrix, box.left * sw, (1 - box.bottom) * sh, (box.right - box.left) * sw, (box.bottom - box.top) * sh));
    for (const stream of contentStreams(ctx, node)) for (const area of areas) add(inStreams, stream, { area });
    shapeTables(reader, node, tables);
    for (const widget of widgetsOf(ctx, node)) {
      if (isHiddenAnnotation(ctx, widget)) continue;
      const rect = rectOf(ctx, widget);
      if (!rect || !areas.some((area) => intersection(area, rect))) continue;
      for (const field of fieldsOf(widget)) if (valued(ctx, field)) boxedFields.add(field);
    }
    for (const placement of placements(reader, node) ?? []) {
      const inverse = inverted(placement.matrix);
      if (!inverse) continue;
      const drawn = shownPart(mapped(placement.matrix, placement.extent), placement.clip);
      if (!drawn) continue;
      for (const area of areas) {
        const covered = intersection(area, drawn);
        if (!covered) continue;
        const own = intersection(mapped(inverse, covered), placement.extent);
        if (own) add(inXObjects, placement.xobject, { area: own });
      }
    }
  }
  // For each page without boxes, what it keeps out of sight; and what some page shows.
  const keptBy = new Map();
  const shown = new Set();
  const reaches = new Map();
  const xobjects = new Set(inXObjects.keys());
  const sharing = new Set();
  const tableKeys = new Map();
  const boxedTables = new Map();
  for (const table of tables) {
    const key = tableKey(ctx, table, tableKeys);
    if (key == null) continue;
    if (!boxedTables.has(key.text)) boxedTables.set(key.text, []);
    boxedTables.get(key.text).push(key.bytes);
  }
  const boxedTable = (table) => {
    if (tables.has(table)) return true;
    const key = tableKey(ctx, table, tableKeys);
    return key != null && (boxedTables.get(key.text) ?? []).some((bytes) => sameBytes(bytes, key.bytes));
  };
  nodes.forEach((node, index) => {
    if (byPage.has(index)) return;
    check?.();
    if (tables.size) {
      const own = new Set();
      shapeTables(reader, node, own);
      if ([...own].some(boxedTable)) sharing.add(index);
    }
    const crop = pageView(ctx, node).view;
    const shows = (area, clip) => {
      const part = shownPart(crop, clip);
      return part != null && inside(area, part, SLACK);
    };
    const kept = [];
    for (const stream of contentStreams(ctx, node)) {
      for (const part of inStreams.get(stream) ?? []) (shows(part.area, null) ? shown.add(part) : kept.push(part));
    }
    // A page whose content can't be read is left as it is.
    const drawnHere = [];
    if (xobjects.size && mayDraw(reader, node, xobjects, reaches)) {
      for (const p of placements(reader, node) ?? []) if (xobjects.has(p.xobject)) drawnHere.push(p);
    }
    // Its annotations' appearances draw them too, where they show; and a hidden annotation, or a
    // look not shown, keeps them out of sight as well, since they'd stay in the file for it.
    const unseen = new Set();
    if (xobjects.size) drawnHere.push(...annotationPlacements(reader, node, xobjects, unseen));
    const here = new Set(drawnHere.map((p) => p.xobject));
    for (const x of unseen) here.add(x);
    for (const xobject of here) {
      for (const part of inXObjects.get(xobject)) {
        const showing = drawnHere.some((p) => p.xobject === xobject && shows(mapped(p.matrix, part.area), p.clip));
        if (showing) shown.add(part);
        else kept.push(part);
      }
    }
    if (kept.length) keptBy.set(index, kept);
    if (!boxedFields.size) return;
    for (const widget of widgetsOf(ctx, node)) {
      const held = fieldsOf(widget).filter((field) => boxedFields.has(field));
      if (!held.length) continue;
      const rect = rectOf(ctx, widget);
      const showsIt = !isHiddenAnnotation(ctx, widget) && rect != null && inside(rect, crop, SLACK);
      for (const field of held) {
        if (showsIt) fieldShown.add(field);
        else {
          if (!fieldKeptBy.has(field)) fieldKeptBy.set(field, new Set());
          fieldKeptBy.get(field).add(index);
        }
      }
    }
  });
  const out = new Set([...keptBy].filter(([, parts]) => parts.some((p) => !shown.has(p))).map(([index]) => index));
  for (const [field, indices] of fieldKeptBy) if (!fieldShown.has(field)) for (const index of indices) out.add(index);
  for (const index of sharing) out.add(index);
  return [...out].sort((a, b) => a - b);
}

/** The form fields' widgets among a page's annotations. */
function widgetsOf(ctx, node) {
  return items(ctx, get(node, 'Annots')).filter((a) => a instanceof PDFDict && getName(a, 'Subtype') === 'Widget');
}

/** Where a widget is on its page ([left, bottom, right, top]); null when it says nowhere, or takes no room. */
function rectOf(ctx, widget) {
  const r = numbers(ctx, get(widget, 'Rect'), 4);
  if (!r) return null;
  const rect = [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
  return rect[2] > rect[0] && rect[3] > rect[1] ? rect : null;
}

/** Whether a field has a value (/V or /RV): an empty text, or a list of none, is none. */
function valued(ctx, field) {
  return ['V', 'RV'].some((key) => {
    const value = get(field, key);
    if (value == null || value === PDFNull) return false;
    if (value instanceof PDFString || value instanceof PDFHexString) {
      try {
        return value.decodeText() !== '';
      } catch {
        return true;
      }
    }
    return !(value instanceof PDFArray && value.size() === 0);
  });
}

/**
 * Adds to `into` the tables of shapes (/JBIG2Globals) of the scans a page can draw: those in its
 * list of resources and in all that list leads to (forms, patterns, fonts, soft masks), and in
 * the looks of its comments. A scan a page lists and doesn't draw counts too: it stays in the file
 * for that page, and its table with it.
 */
function shapeTables(reader, node, into) {
  const { ctx } = reader;
  const seen = new Set();
  const pending = [];
  const resources = reader.resourcesOf(node);
  if (resources) pending.push(resources);
  for (const annotation of items(ctx, get(node, 'Annots'))) {
    const looks = annotation instanceof PDFDict ? get(annotation, 'AP') : undefined;
    if (looks !== undefined) pending.push(looks);
  }
  let steps = 0;
  while (pending.length && steps++ < 1_000_000) {
    const item = resolve(ctx, pending.pop());
    if (item == null || seen.has(item)) continue;
    seen.add(item);
    if (item instanceof PDFArray) {
      for (let i = 0; i < item.size(); i++) pending.push(item.get(i));
      continue;
    }
    const dict = dictOf(item);
    if (!dict) continue;
    // A page or the tree above it is another page's business (a comment's look can name its page).
    if (['Page', 'Pages', 'Catalog'].includes(getName(dict, 'Type'))) continue;
    if (item instanceof PDFStream) {
      const parms = get(dict, 'DecodeParms') ?? get(dict, 'DP');
      for (const one of parms instanceof PDFArray ? items(ctx, parms) : [parms]) {
        const table = one instanceof PDFDict ? get(one, 'JBIG2Globals') : undefined;
        if (table instanceof PDFStream) into.add(table);
      }
    }
    for (const [, value] of dict.entries()) pending.push(value);
  }
}

/**
 * What a table of shapes holds, to know a copy of it under another object: { text, bytes }, its
 * filter and its bytes as stored (text: the filter, their length and a hash of them, for looking
 * up; bytes for comparing); null where they can't be read. `keys` keeps each answer.
 */
function tableKey(ctx, table, keys) {
  if (keys.has(table)) return keys.get(table);
  let key = null;
  try {
    const bytes = table.getContents();
    let hash = 0x811C9DC5;
    for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes[i], 0x01000193) >>> 0;
    key = { text: `${resolve(ctx, table.dict.get(N('Filter')))} ${bytes.length} ${hash}`, bytes };
  } catch {
    key = null;
  }
  keys.set(table, key);
  return key;
}

const sameBytes = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
