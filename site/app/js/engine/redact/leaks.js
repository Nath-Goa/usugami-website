// What else in a PDF could give away what Redact PDF hides (the app's Redactor.removeLeaks and
// findInComments): the document's details and number, bookmarks, tags, attached files, scripts,
// form fields, names of layers and places, and what comments, links and fields say where no page
// shows it.
import {
  N, get, getDict, getArray, getName, getString, getNumber, resolve, items, textOf, nameOf, numbers,
  streamBytes, PDFDict, PDFArray, PDFStream, PDFName, PDFString, PDFHexString, PDFRef, PDFNumber,
} from './objects.js';
import { between, clamp, makeBox, addressForms } from './boxes.js';
import { normalize, containsIgnoringCase } from './page-text.js';
import { emptyTags, emptyThreads, Renamed, sweep, pageTree, dropUnusedTreeResources } from './leftovers.js';
import { forgetNames, renameDestinations } from './name-cleanup.js';
// HTML 4's named character references, which EPUB to PDF reads too.
import { HtmlEntities } from '../html-entities.js';

/**
 * The pages' dictionaries in order: `nodes` when given (the page tree as mended, which pdf-lib's
 * own page list may not follow), else pdf-lib's pages.
 */
const pageNodesOf = (doc, nodes) => nodes ?? doc.getPages().map((p) => p.node);

/** Annotation flags (/F): hidden, and not shown on the screen. */
const HIDDEN = 1 << 1;
const NO_VIEW = 1 << 5;

/** The kinds of comment that mark what the page itself shows: text, or a place drawn around. */
const MARKUP = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Ink', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Line', 'Caret']);

/** A file specification's names: /F, /UF and the older ones for each system. */
const FILE_NAMES = ['F', 'UF', 'DOS', 'Mac', 'Unix'];

/**
 * All the catalog keeps (the app's KEPT_CATALOG_KEYS): the pages and how a viewer opens and shows
 * them, the named destinations, the form, the layers and the page labels (both without their words,
 * see name-cleanup.js), the language, the colours the PDF is meant for, and the base of its web
 * links while a link that stays needs it (see leftovers.js' sweep). Everything else goes, an entry
 * an app added for itself too: the XMP metadata, the bookmarks, the tags, the articles, attached
 * files and scripts, applications' private data, what signatures need (/DSS, /Perms), and the
 * parts a PDF for printing is made of, one for each person it is sent to, with what is known of
 * each (/DPartRoot).
 */
const KEPT_CATALOG_KEYS = new Set([
  'Type', 'Version', 'Extensions', 'Pages', 'PageLabels', 'Names', 'Dests', 'ViewerPreferences', 'PageLayout', 'PageMode',
  'OpenAction', 'AcroForm', 'Lang', 'OutputIntents', 'OCProperties', 'URI',
]);

/** What a page takes from the nodes of the page tree above it when it has none of its own. */
const INHERITED_PAGE_KEYS = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

/** A signature field's signature and what it locks. */
const SIGNATURE_KEYS = ['V', 'Lock', 'SV'];

/**
 * What a form field with no place on any page keeps (the app's BARE_FIELD_KEYS): its name, its
 * kind and how it is set, and where it is in the form.
 */
const BARE_FIELD_KEYS = new Set(['Type', 'Subtype', 'T', 'FT', 'Ff', 'Parent', 'Kids', 'DA', 'Q', 'MaxLen', 'Rect', 'F']);

const REMOVED_PAGE_KEYS = ['Metadata', 'PieceInfo', 'AA', 'StructParents', 'B', 'AF', 'DPart'];

/** The bytes of each half of a new /ID. */
const ID_BYTES = 16;

/**
 * A new /ID for the trailer: 16 random bytes, twice (the app's DocumentInfo.randomId), so that the
 * redacted PDF can't be matched to the original by it.
 */
function randomId(ctx) {
  const bytes = crypto.getRandomValues(new Uint8Array(ID_BYTES));
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0').toUpperCase();
  const id = PDFHexString.of(hex);
  return ctx.obj([id, id]);
}

/** The kinds of annotation (/Subtype) the PDF format names. */
const ANNOTATION_SUBTYPES = new Set([
  'Text', 'Link', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly',
  'StrikeOut', 'Caret', 'Stamp', 'Ink', 'Popup', 'FileAttachment', 'Sound', 'Movie', 'Screen', 'Widget', 'PrinterMark',
  'TrapNet', 'Watermark', '3D', 'Redact', 'Projection', 'RichMedia',
]);

/**
 * A form field has at least one of these: its names (one a viewer shows, one for export), type,
 * value, default value, rich text value or choices, or the field it belongs to. A field above
 * others may have no name of its own, and only its tooltip, default value or choices; no other
 * object of a PDF has any of these.
 */
const FIELD_KEYS = ['T', 'TU', 'TM', 'FT', 'V', 'DV', 'RV', 'Opt', 'Parent'];

/**
 * Whether `dict`, which a redacted page lists among its annotations or a field above one of them
 * leads to, is an annotation (a /Subtype the PDF format names) or a form field (no /Subtype, one
 * of FIELD_KEYS, and no /S, which an action or a tag has). A broken PDF may list there what is
 * none, such as a font, a layer or the form itself, which pages that stay use.
 */
function annotationOrField(dict) {
  const type = getName(dict, 'Type');
  if (type !== null && type !== 'Annot') return false;
  const subtype = getName(dict, 'Subtype');
  if (subtype !== null) return ANNOTATION_SUBTYPES.has(subtype);
  return !dict.has(N('Subtype')) && !dict.has(N('S')) && FIELD_KEYS.some((key) => dict.has(N(key)));
}

/** `widget` and the form fields it belongs to, up to the top. */
function fieldOf(widget) {
  const out = [];
  let current = widget;
  while (current instanceof PDFDict && out.length < 32) {
    out.push(current);
    current = get(current, 'Parent');
  }
  return out;
}

/** How much of a text kept as a stream is read (a field's long value, a script): its start. */
const MAX_TEXT_STREAM = 256 * 1024;

/** The text a stream holds, read as a text string of a PDF is (PDFBox's COSString); of a very long one, its start. */
function streamText(stream) {
  let bytes;
  try {
    bytes = streamBytes(stream);
  } catch {
    return null;
  }
  if (bytes.length > MAX_TEXT_STREAM) bytes = bytes.subarray(0, MAX_TEXT_STREAM);
  let hex = '';
  for (const b of bytes) hex += b < 16 ? `0${b.toString(16)}` : b.toString(16);
  return textOf(PDFHexString.of(hex));
}

/** A field's value as text: a text (a long one may be kept as a stream), a choice (a name) or the choices of a list. */
function texts(ctx, value) {
  if (value instanceof PDFString || value instanceof PDFHexString) return [textOf(value) ?? ''];
  if (value instanceof PDFName) return [nameOf(value)];
  if (value instanceof PDFStream) {
    const text = streamText(value);
    return text === null ? [] : [text];
  }
  if (value instanceof PDFArray) {
    return items(ctx, value).flatMap((item) => (item instanceof PDFArray ? [] : texts(ctx, item)));
  }
  return [];
}

/** A choice field's choices (/Opt): each a text, or the value it gives and the text it shows. */
function options(ctx, choices) {
  if (!(choices instanceof PDFArray)) return [];
  return items(ctx, choices).flatMap((choice) => {
    if (choice instanceof PDFString || choice instanceof PDFHexString) return [textOf(choice) ?? ''];
    if (choice instanceof PDFArray) return items(ctx, choice).map(textOf).filter((t) => t !== null);
    return [];
  });
}

/** What a form field says of itself that no page shows: its names, tooltip, default value and choices. */
function labels(ctx, field) {
  return [...['T', 'TM', 'TU'].map((k) => getString(field, k)).filter((t) => t !== null),
    ...texts(ctx, get(field, 'DV')), ...options(ctx, get(field, 'Opt'))];
}

/** A field's value (/V) as text, and its value with its formatting (/RV), as plain text. */
function values(ctx, field) {
  const rich = richText(field, 'RV');
  return [...texts(ctx, get(field, 'V')), ...(rich === null ? [] : [rich])];
}

/**
 * The text typed into a field as its value: its values but a name, which says only which box is
 * ticked or which button chosen.
 */
function typed(ctx, field) {
  const value = get(field, 'V');
  const rich = richText(field, 'RV');
  return [...(value instanceof PDFName ? [] : texts(ctx, value)), ...(rich === null ? [] : [rich])];
}

/** All a form field holds as text: its labels and its values. */
const fieldTexts = (ctx, field) => [...labels(ctx, field), ...values(ctx, field)];

/**
 * The words a button shows as it is, when the pointer is over it and when it is pressed (/MK /CA,
 * /RC, /AC): only the first is on the page.
 */
function captions(widget) {
  const look = getDict(widget, 'MK');
  if (!look) return [];
  return ['CA', 'RC', 'AC'].map((k) => getString(look, k)).filter((t) => t !== null);
}

const flagsOf = (dict) => getNumber(dict, 'F', 0) | 0;

/**
 * Walks the form's fields under `kids` (and their widgets), calling offPage(field, page) for each
 * that has no widget among `onPages`, with the page one of its widgets names (/P), if any.
 * Returns [whether any of them has a widget on a page, the page one names].
 */
function walkFields(ctx, kids, onPages, offPage, seen = new Set(), depth = 0) {
  let shown = false;
  let named = null;
  if (!(kids instanceof PDFArray) || depth > 32) return [shown, named];
  for (const field of items(ctx, kids)) {
    if (!(field instanceof PDFDict) || seen.has(field)) continue;
    seen.add(field);
    const [below, namedBelow] = walkFields(ctx, get(field, 'Kids'), onPages, offPage, seen, depth + 1);
    const onPage = below || onPages.has(field);
    const p = get(field, 'P');
    const page = namedBelow ?? (p instanceof PDFDict ? p : null);
    if (!onPage) offPage(field, page);
    shown = shown || onPage;
    named = named ?? page;
  }
  return [shown, named];
}

/**
 * The top field above each of `widgets` that the form's own list (/AcroForm /Fields) doesn't lead
 * to (the app's fieldRoots): the fields are walked from these as well as from the list. A PDF whose
 * pages were copied from another often has no list at all, and a field with no place on any page
 * is then reached only from a widget of a page, up (/Parent) and down again (/Kids).
 */
function fieldRoots(doc, widgets) {
  const ctx = doc.context;
  const roots = [];
  const reached = new Set();
  const fields = get(getDict(doc.catalog, 'AcroForm'), 'Fields');
  if (fields instanceof PDFArray) collectFields(ctx, fields, reached, new Set());
  // The page tree, which a broken widget may name as its field: none of it is one.
  const tree = pageTree(ctx, doc.catalog.get(N('Pages')));
  for (const widget of widgets) {
    if (!(widget instanceof PDFDict) || getName(widget, 'Subtype') !== 'Widget') continue;
    const above = [];
    for (const field of fieldOf(widget).slice(1)) {
      if (tree.has(field)) break;
      above.push(field);
    }
    const top = above[above.length - 1];
    if (!top || above.some((f) => reached.has(f))) continue;
    roots.push(top);
    reached.add(top);
    const kids = get(top, 'Kids');
    if (kids instanceof PDFArray) collectFields(ctx, kids, reached, new Set([top]));
  }
  return ctx.obj(roots);
}

/**
 * The form fields whose own text has `has` where no page shows it, for their widgets on pages to
 * be boxed (fields), and the pages to box for those none of whose widgets is on a page
 * (elsewhere: the one a widget names, or the first). `nodes` are the pages' dictionaries. A
 * field's names (/T, /TM), tooltip (/TU), default value (/DV) and choices (/Opt) never show; its
 * value (/V, /RV, also of the fields above it) doesn't where its widget is hidden, nor at all when
 * none of its widgets is on a page.
 *
 * `valued` are the fields whose value has it as text and whose widget isn't hidden: the page shows
 * the value, as a rule, but not always as text that can be found there (see findInComments). A
 * value that is a name (a ticked box, a chosen button) isn't looked at there: it is no text anyone
 * typed.
 */
function fieldsHolding(doc, nodes, has, check) {
  const ctx = doc.context;
  const holders = new Set();
  const valued = new Set();
  const onPages = new Set();
  const pageOf = new Map();
  nodes.forEach((node, index) => {
    check?.();
    pageOf.set(node, index);
    for (const widget of items(ctx, get(node, 'Annots'))) {
      if (!(widget instanceof PDFDict) || getName(widget, 'Subtype') !== 'Widget') continue;
      onPages.add(widget);
      const hidden = (flagsOf(widget) & (HIDDEN | NO_VIEW)) !== 0;
      for (const field of fieldOf(widget)) {
        if (labels(ctx, field).some(has) || (hidden && values(ctx, field).some(has))) holders.add(field);
        else if (!hidden && typed(ctx, field).some(has)) valued.add(field);
      }
    }
  });
  const elsewhere = [];
  const fields = get(getDict(doc.catalog, 'AcroForm'), 'Fields');
  const walked = new Set();
  for (const roots of [fields, fieldRoots(doc, onPages)]) {
    walkFields(ctx, roots, onPages, (field, page) => {
      if (fieldTexts(ctx, field).some(has)) elsewhere.push(page ? pageOf.get(page) ?? 0 : 0);
    }, walked);
  }
  return { fields: holders, valued, elsewhere };
}

/** Adds to `into` the names a file specification gives. */
function fileNames(spec, into) {
  const text = textOf(spec);
  if (text !== null) into.push(text);
  else if (spec instanceof PDFDict) for (const key of FILE_NAMES) {
    const name = getString(spec, key);
    if (name !== null) into.push(name);
  }
}

/**
 * The web and email addresses and files an annotation leads to, each also as a person reads it:
 * a link's, a button's, also when it is clicked, pressed or left (/AA, and a widget's field's
 * own), those that follow (/Next), and a link's former one (/PA). With them, as the app's 4.1.0:
 * the scripts its actions run, the name of the place in another PDF one jumps to (or the title of
 * an article, an attached file's name), and what names the file inside this one it opens.
 */
function addresses(ctx, annotation) {
  const scripts = [];
  const pending = [get(annotation, 'A'), get(annotation, 'PA')];
  const triggered = getName(annotation, 'Subtype') === 'Widget' ? fieldOf(annotation) : [annotation];
  for (const holder of triggered) {
    const triggers = getDict(holder, 'AA');
    if (triggers) for (const [key] of triggers.entries()) pending.push(get(triggers, nameOf(key)));
  }
  const seen = new Set();
  const found = [];
  while (pending.length && seen.size < 64) {
    const action = pending.pop();
    if (action instanceof PDFArray) {
      if (!seen.has(action)) {
        seen.add(action);
        pending.push(...items(ctx, action));
      }
    } else if (action instanceof PDFDict && !seen.has(action)) {
      seen.add(action);
      const uri = getString(action, 'URI');
      if (uri !== null) found.push(uri);
      // GoToR's other PDF, Launch's file, SubmitForm's address, and so on.
      fileNames(get(action, 'F'), found);
      // An app launched on Windows: its file, its folder and its parameters.
      const win = getDict(action, 'Win');
      if (win) for (const key of ['F', 'D', 'P']) {
        const v = getString(win, key);
        if (v !== null) found.push(v);
      }
      // A script, which may send the form to an address or hold a list of names.
      const js = get(action, 'JS');
      if (js instanceof PDFString || js instanceof PDFHexString || js instanceof PDFStream) scripts.push(...texts(ctx, js));
      // The name of a place in another PDF, or the title of an article; an attached file's name.
      // (The names of this PDF's own places all go when it is redacted, see name-cleanup.js.)
      const place = get(action, 'D');
      if (getName(action, 'S') !== 'GoTo' && (place instanceof PDFString || place instanceof PDFHexString || place instanceof PDFName)) {
        found.push(...texts(ctx, place));
      }
      const target = getDict(action, 'T');
      if (target) for (const key of ['N', 'P', 'A']) {
        const v = getString(target, key);
        if (v !== null) found.push(v);
      }
      pending.push(get(action, 'Next'));
    }
  }
  return [...found.flatMap(addressForms), ...scripts];
}

/** The references XML has and HTML's no-break space, also written in capitals (&AMP;). */
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u{A0}' };

/**
 * A comment's rich text (/RC, XHTML; a field's value is under /RV), as plain text. Its character
 * references are read as the app's Html.fromHtml reads them: by number, and by all of HTML 4's
 * names (&eacute;, &rsquo;...), which rich text written by hand or by a lenient app may use though
 * XML knows only five.
 */
function richText(annotation, key = 'RC') {
  const rich = get(annotation, key);
  let xhtml = textOf(rich);
  if (xhtml === null && rich instanceof PDFStream) {
    try {
      xhtml = new TextDecoder('utf-8').decode(streamBytes(rich));
    } catch {
      xhtml = null;
    }
  }
  if (xhtml === null) return null;
  return xhtml
    .replace(/<(br|p|div|li|tr|td|h[1-6]|body|ol|ul|table)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|li|tr|td|h[1-6]|ol|ul|table)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code <= 0x10FFFF ? String.fromCodePoint(code) : m;
      }
      return HtmlEntities.all.get(e) ?? ENTITIES[e.toLowerCase()] ?? m;
    });
}

/**
 * A box over each comment on the document's pages whose text has `query`: what it says, its
 * author or its subject, which viewers list though the page doesn't show them. The box covers the
 * comment as the page shows it, so that page becomes a picture and the comment goes. A comment
 * that marks the page's own content (a highlight, a drawing) gets the smallest box, at its corner.
 *
 * So do links and buttons whose web or email address, the file they open, their script, a
 * button's caption (also the one it shows only when pressed) or the name of the place in another
 * PDF they jump to has `query`, and form fields that hold it where no page shows it (see
 * fieldsHolding). The value of a field the page shows is on the page, where it is found as its
 * text (`inText`, what Find text found there). Where it isn't (a barcode made of the values of
 * other fields, a password shown as dots, a look that was never drawn again after the value
 * changed), the field is boxed whole: its look may say the same in another way.
 *
 * A page with the text on it (`inText`) gets one smallest box for all of these it has, however
 * many: its boxes over the text may be ones the user takes off again (a name found inside another
 * word), and the comment by that name would then stay, with nothing to show for it. Only when
 * nothing else has `query` is a page boxed for a field none of whose widgets is on a page. As the
 * app's Redactor.findInComments of 4.1.0. Returns [[box], ...] (fractions of the shown page).
 * `inText`: the matches found in the pages' text, [[box, ...], ...]. `nodes`: the pages'
 * dictionaries in order (default: pdf-lib's pages).
 */
export function findInComments(doc, frames, query, inText, check, nodes) {
  const ctx = doc.context;
  const wanted = normalize(query);
  if (!wanted.length) return [];
  const has = (text) => containsIgnoringCase(normalize(text), wanted);
  const pages = pageNodesOf(doc, nodes);
  const holding = fieldsHolding(doc, pages, has, check);
  const textBoxes = new Map();
  for (const b of inText.flat()) {
    if (!textBoxes.has(b.page)) textBoxes.set(b.page, []);
    textBoxes.get(b.page).push(b);
  }
  const found = [];
  pages.forEach((node, index) => {
    check?.();
    const annotations = get(node, 'Annots');
    if (!(annotations instanceof PDFArray)) return;
    const frame = frames[index];
    const onText = textBoxes.get(index);
    let marked = false;
    for (const annotation of items(ctx, annotations)) {
      if (!(annotation instanceof PDFDict)) continue;
      const subtype = getName(annotation, 'Subtype');
      const widget = subtype === 'Widget';
      const rich = widget ? null : richText(annotation);
      const says = !widget && [...['Contents', 'T', 'Subj'].map((k) => getString(annotation, k)), rich]
        .some((t) => t !== null && has(t));
      const leads = addresses(ctx, annotation).some(has) || (widget && captions(annotation).some(has));
      const holds = widget && fieldOf(annotation).some((f) => holding.fields.has(f));
      const shows = widget && !holds && fieldOf(annotation).some((f) => holding.valued.has(f));
      if (!says && !leads && !holds && !shows) continue;
      // A pop-up's window may be anywhere: it is boxed where its comment is.
      const parent = get(annotation, 'Parent');
      const placed = subtype === 'Popup' && parent instanceof PDFDict ? parent : annotation;
      const rect = numbers(ctx, get(placed, 'Rect'), 4) ?? [0, 0, 0, 0];
      const [x0, y0] = frame.toShown(rect[0], rect[1]);
      const [x1, y1] = frame.toShown(rect[2], rect[3]);
      const box = between(index, x0 / frame.shownWidth, 1 - y0 / frame.shownHeight, x1 / frame.shownWidth, 1 - y1 / frame.shownHeight);
      // The value a field shows is boxed whole, but where it was found as the page's text, and is boxed there.
      const valued = shows && !(onText ?? []).some((t) => t.left < box.right && box.left < t.right && t.top < box.bottom && box.top < t.bottom);
      if (!says && !leads && !holds && !valued) continue;
      // What the page shows there needn't hold the text: it isn't blacked out.
      const small = !valued && (!says || MARKUP.has(getName(placed, 'Subtype')));
      if (onText && !valued) {
        // One for the page, which has its boxes over the text.
        if (marked) continue;
        marked = true;
        found.push([clamp({ ...box, right: box.left, bottom: box.top })]);
        continue;
      }
      // Off the page, it is boxed at the nearest edge, so the page is still redacted.
      found.push([clamp(small ? { ...box, right: box.left, bottom: box.top } : box)]);
    }
  });
  if (!found.length && !inText.length && holding.elsewhere.length) {
    found.push([clamp(makeBox(holding.elsewhere[0], 0, 0, 0, 0))]);
  }
  return found;
}

// ---- Removing ----

/** A form field's type (/FT), which it may inherit from the fields above it. */
function fieldType(field) {
  for (const f of fieldOf(field)) {
    const type = getName(f, 'FT');
    if (type) return type;
  }
  return null;
}

/**
 * Removes from a name tree the entries `drop` says to (given each name and what it names), in
 * every node, and the nodes left empty; the first and last names each node keeps in its /Limits
 * are set again. Returns whether `node` is left empty.
 */
function pruneNameTree(ctx, node, seen, drop, root = true) {
  if (seen.has(node)) return false;
  seen.add(node);
  let first = null;
  let last = null;
  const pairs = getArray(node, 'Names');
  if (pairs) {
    // A name left without what it names, at the end of a damaged list, goes: the pairs are read
    // from the front, as a viewer reads them.
    if (pairs.size() % 2 === 1) pairs.remove(pairs.size() - 1);
    for (let i = pairs.size() - 2; i >= 0; i -= 2) {
      if (drop(resolve(ctx, pairs.get(i)), pairs.get(i + 1))) {
        pairs.remove(i + 1);
        pairs.remove(i);
      }
    }
    if (pairs.size() >= 2) {
      first = pairs.get(0);
      last = pairs.get(pairs.size() - 2);
    }
  }
  const kids = getArray(node, 'Kids');
  if (kids) {
    for (let i = kids.size() - 1; i >= 0; i--) {
      const kid = resolve(ctx, kids.get(i));
      if (kid instanceof PDFDict && pruneNameTree(ctx, kid, seen, drop, false)) kids.remove(i);
    }
    const limits = items(ctx, kids)
      .map((kid) => (kid instanceof PDFDict ? getArray(kid, 'Limits') : null))
      .filter((l) => l && l.size() === 2);
    if (first === null && limits.length) {
      first = limits[0].get(0);
      last = limits[limits.length - 1].get(1);
    }
  }
  // The root has no /Limits.
  if (root || first === null || last === null) node.delete(N('Limits'));
  else node.set(N('Limits'), ctx.obj([first, last]));
  return (!pairs || pairs.size() === 0) && (!kids || kids.size() === 0);
}

/** Removes widgets in `removed` from the form's field tree, and fields left with none. */
function pruneFields(ctx, kids, removed, seen) {
  for (let i = kids.size() - 1; i >= 0; i--) {
    const kid = resolve(ctx, kids.get(i));
    if (!(kid instanceof PDFDict)) continue;
    if (seen.has(kid)) {
      kids.remove(i);
      continue;
    }
    seen.add(kid);
    let gone = removed.has(kid);
    if (!gone) {
      const children = getArray(kid, 'Kids');
      if (children) {
        pruneFields(ctx, children, removed, seen);
        gone = children.size() === 0;
      }
    }
    if (gone) kids.remove(i);
  }
}

function collectFields(ctx, kids, into, seen) {
  for (const field of items(ctx, kids)) {
    if (!(field instanceof PDFDict) || seen.has(field)) continue;
    seen.add(field);
    into.add(field);
    const children = getArray(field, 'Kids');
    if (children) collectFields(ctx, children, into, seen);
  }
}

/**
 * Takes out of the form the fields under `kids` whose own text has any of `searched`, and that no
 * page that stays has a widget of. Their values go with them; fields left with none under them too.
 * Returns those fields, and all under them.
 */
function dropFieldsHolding(doc, nodes, kids, searched) {
  const ctx = doc.context;
  const dropped = new Set();
  const wanted = searched.map(normalize).filter((w) => w.length);
  if (!wanted.length) return dropped;
  const has = (text) => {
    const t = normalize(text);
    return wanted.some((w) => containsIgnoringCase(t, w));
  };
  const onPages = new Set();
  for (const node of nodes) for (const a of items(ctx, get(node, 'Annots'))) if (a instanceof PDFDict) onPages.add(a);
  const doomed = new Set();
  walkFields(ctx, kids, onPages, (field) => {
    if (fieldTexts(ctx, field).some(has)) doomed.add(field);
  });
  if (doomed.size) pruneFields(ctx, kids, doomed, new Set());
  for (const field of doomed) {
    dropped.add(field);
    collectFields(ctx, get(field, 'Kids'), dropped, new Set([field]));
  }
  return dropped;
}

/**
 * The annotations in `removed` (those of the pages now pictures) and the form fields that go with
 * them: each field above a removed widget that is left with no place on a page. The form's own
 * list (/AcroForm /Fields) needn't lead to such a field: a PDF whose pages were copied from
 * another often has no list at all, and the field is then reached through a widget of a page
 * that stays (/Parent, then /Kids). So the fields are walked up from the widgets, and each loses
 * the kids that went and those that lead nowhere. A field left with nothing, or with only
 * widgets that are on no page (their page was deleted before, and they show nothing), goes too,
 * with those widgets: its value was shown on the redacted pages only. `placed` are the
 * annotations of the pages that stay, and `owners` the fields their widgets belong to. The walk
 * stops at the page `tree`, which a broken widget may name as its parent.
 */
function withBareFields(ctx, removed, placed, owners, tree) {
  const gone = new Set(removed);
  for (const widget of removed) {
    if (getName(widget, 'Subtype') !== 'Widget') continue;
    let field = get(widget, 'Parent');
    for (let depth = 0; field instanceof PDFDict && !gone.has(field) && !placed.has(field) && !tree.has(field) && depth < 32; depth++) {
      const kids = getArray(field, 'Kids');
      if (!kids) break;
      for (let i = kids.size() - 1; i >= 0; i--) {
        const kid = resolve(ctx, kids.get(i));
        if (!(kid instanceof PDFDict) || gone.has(kid)) kids.remove(i);
      }
      const left = items(ctx, kids);
      // A kid with a name or kids of its own is a field, which may have a place elsewhere.
      if (owners.has(field) || left.some((kid) => placed.has(kid) || kid.has(N('T')) || kid.has(N('Kids')))) break;
      gone.add(field);
      for (const kid of left) gone.add(kid);
      field = get(field, 'Parent');
    }
  }
  return gone;
}

/**
 * Removes what could still hold the hidden content once the redacted pages are pictures: the
 * document's information and XMP metadata, bookmarks, tags, form fields whose only places were on
 * redacted pages (and those holding what was `searched` that no page that stays shows), what
 * fields no page shows hold (they keep their names and kinds), what digital signatures say of
 * their signers (also where only a widget leads to the field), named destinations to redacted
 * pages, attached files, JavaScript, applications' private data, article threads, pages' metadata
 * and actions, and the pop-ups of annotations that were removed. Of the catalog and the trailer only what is needed to
 * show the pages stays (KEPT_CATALOG_KEYS), and the PDF's own number (/ID) is a new, random one.
 * Layers, page labels and the named destinations that stay say nothing in words (name-cleanup.js),
 * and the links on pages that stay follow them. The annotations and fields that go are emptied
 * where they are, so that nothing that still refers to one keeps what it held; so are the tags,
 * the articles and a page another app cut out that something still leads to (leftovers.js). A
 * list of resources on the page tree that no page that stays takes anything from goes. The pages
 * without boxes otherwise stay as they were.
 * `nodes`: the pages' dictionaries in order (default: pdf-lib's pages).
 */
export function removeLeaks(doc, redactedPages, removedAnnotations, searched, nodes) {
  const ctx = doc.context;
  const pages = pageNodesOf(doc, nodes);
  // Of the trailer only what leads to the PDF itself stays: the document information goes, and so
  // does the PDF's own number (/ID), by which the redacted PDF could be told to come from the
  // original. It gets a random one. (pdf-lib keeps no other entry of a trailer it reads.)
  ctx.trailerInfo.Info = undefined;
  ctx.trailerInfo.ID = randomId(ctx);
  const catalog = doc.catalog;
  // The tags and the articles are emptied where they are: a link on a page that stays can lead to them still.
  emptyTags(ctx, catalog.get(N('StructTreeRoot')));
  emptyThreads(ctx, catalog.get(N('Threads')));
  for (const key of catalog.keys()) if (!KEPT_CATALOG_KEYS.has(nameOf(key))) catalog.delete(key);
  const pageMode = getName(catalog, 'PageMode');
  if (pageMode === 'UseOutlines' || pageMode === 'UseAttachments') catalog.delete(N('PageMode'));
  // A destination stays; an action (perhaps JavaScript) goes, and so does a destination by its name.
  if (!(get(catalog, 'OpenAction') instanceof PDFArray)) catalog.delete(N('OpenAction'));
  // The pages may hang under a node that isn't the catalog's (another app cut pages out by
  // pointing the catalog further down): what they take from above (size, turn, resources) is set
  // on the catalog's node, which then has nothing above it. The rest of the old tree goes.
  const root = getDict(catalog, 'Pages');
  if (root) {
    let above = getDict(root, 'Parent');
    for (let depth = 0; above && depth < 64; depth++) {
      for (const key of INHERITED_PAGE_KEYS) {
        const value = above.get(N(key));
        if (!root.has(N(key)) && value !== undefined) root.set(N(key), value);
      }
      above = getDict(above, 'Parent');
    }
    root.delete(N('Parent'));
  }
  forgetNames(doc);

  // The pages, and the tree that lists them: a destination that names a page as its target and
  // leads to none of these leads to a page another app cut out, which goes (see leftovers.js' sweep).
  const listed = pageTree(ctx, catalog.get(N('Pages')));
  for (const node of pages) listed.add(node);
  // Each page's reference, for a destination that gives the page as its number.
  let refs = null;
  const refOf = (node) => {
    if (!refs) {
      refs = new Map();
      for (const [ref, obj] of ctx.enumerateIndirectObjects()) refs.set(obj, ref);
    }
    return refs.get(node);
  };
  // The page a destination leads to (as it is written there, a reference mostly), where it says
  // one. A few apps give the page as its number.
  const targetOf = (destination) => {
    const d = resolve(ctx, destination);
    const parts = d instanceof PDFArray ? d : d instanceof PDFDict ? get(d, 'D') : null;
    if (!(parts instanceof PDFArray) || parts.size() === 0) return null;
    const page = parts.get(0);
    const number = resolve(ctx, page);
    if (number instanceof PDFNumber) {
      const node = pages[number.asNumber()];
      return node ? refOf(node) ?? null : null;
    }
    return page ?? null;
  };
  // Whether a destination leads to a page that went: a page now a picture, or one another app cut out.
  const leadsToRedactedPage = (destination) => {
    const page = resolve(ctx, targetOf(destination));
    return redactedPages.has(page) || (page instanceof PDFDict && !listed.has(page));
  };
  // The page, as a reference, a destination that goes led to, if that is one of the redacted pages.
  const redactedTarget = (destination) => {
    const page = targetOf(destination);
    return page instanceof PDFRef && redactedPages.has(resolve(ctx, page)) ? page : null;
  };
  // The names of the destinations that go, each with the page it led to, if that is still one: a
  // link on a page that stays may jump to one by its name, which can repeat a heading of the
  // redacted page. It then jumps to the page itself (see leftovers.js' sweep).
  const renamed = new Renamed(ctx, redactedPages);
  // Only named destinations stay of the name trees: attached files and scripts go.
  const names = getDict(catalog, 'Names');
  const destsRaw = names ? names.get(N('Dests')) : undefined;
  const dests = resolve(ctx, destsRaw);
  if (dests instanceof PDFDict) {
    pruneNameTree(ctx, dests, new Set(), (name, destination) => {
      const goes = leadsToRedactedPage(destination);
      const text = textOf(name);
      if (goes && text !== null) renamed.strings.set(text, redactedTarget(destination));
      return goes;
    });
    catalog.set(N('Names'), ctx.obj({ Dests: destsRaw }));
  } else {
    catalog.delete(N('Names'));
  }
  const oldDests = getDict(catalog, 'Dests');
  if (oldDests) {
    for (const [key, value] of [...oldDests.entries()]) {
      if (!leadsToRedactedPage(value)) continue;
      renamed.names.set(nameOf(key), redactedTarget(value));
      oldDests.delete(key);
    }
  }
  // Those that stay are named after nothing any more: a name is often the heading's own words.
  renameDestinations(ctx, catalog, renamed);

  // What goes: the annotations of the pages now pictures (but one a page that stays lists too),
  // and the fields left with no place on a page. A field that a widget of a page that stays
  // belongs to (/Parent) has one, also where the field doesn't list that widget among its kids.
  const placed = new Set();
  for (const node of pages) for (const a of items(ctx, get(node, 'Annots'))) if (a instanceof PDFDict) placed.add(a);
  const owners = new Set();
  for (const a of placed) if (getName(a, 'Subtype') === 'Widget') for (const field of fieldOf(a).slice(1)) owners.add(field);
  // The page tree, which a broken widget may name as its field (/Parent): none of it is one.
  const tree = new Set();
  const top = get(catalog, 'Pages');
  if (top instanceof PDFDict) tree.add(top);
  for (const node of pages) {
    let current = node;
    for (let depth = 0; current instanceof PDFDict && depth < 64; depth++) {
      tree.add(current);
      current = get(current, 'Parent');
    }
  }
  const gone = withBareFields(ctx, [...removedAnnotations].filter((a) => !placed.has(a) && !owners.has(a)), placed, owners, tree);

  // The fields are walked from the form's own list and from the top field above each widget the
  // list doesn't lead to (see fieldRoots): a field with no place on any page may be reached only
  // through a widget of a page that stays. A form may have no list at all, or there may be no form.
  const unlisted = fieldRoots(doc, [...placed, ...removedAnnotations]);
  const form = getDict(catalog, 'AcroForm');
  const fields = form ? getArray(form, 'Fields') : null;
  if (form) form.delete(N('XFA'));
  if (fields) pruneFields(ctx, fields, gone, new Set());
  const walked = new Set();
  for (const roots of [fields, unlisted]) {
    if (!roots) continue;
    for (const field of dropFieldsHolding(doc, pages, roots, searched)) if (!placed.has(field) && !owners.has(field)) gone.add(field);
    // A field with no place on any page is shown by none, and no box could be drawn over it: it
    // may hold what a redacted page showed (a value worked out from other fields, a copy for a
    // barcode). It keeps its name and its kind, and loses what it holds. What only a widget's
    // /Parent led to must be a field or a widget to be one (see annotationOrField); a damaged
    // list may name what is no field (a font, a stream), which stays as it is.
    walkFields(ctx, roots, placed, (field) => {
      const type = getName(field, 'Type');
      const fieldLike = type === null || type === 'Annot';
      // A field above others may have nothing but them (/Kids): in the form's own list it counts as one.
      const bareParent = roots === fields && !field.has(N('Subtype')) && !field.has(N('S')) && get(field, 'Kids') instanceof PDFArray;
      if (owners.has(field) || tree.has(field) || !fieldLike || !(annotationOrField(field) || bareParent)) return;
      for (const key of field.keys()) if (!BARE_FIELD_KEYS.has(nameOf(key))) field.delete(key);
    }, walked);
  }
  if (form) {
    if (!fields || fields.size() === 0) {
      catalog.delete(N('AcroForm'));
    } else {
      // The calculation order mustn't keep removed fields alive.
      const remaining = new Set();
      collectFields(ctx, fields, remaining, new Set());
      const order = getArray(form, 'CO');
      if (order) for (let i = order.size() - 1; i >= 0; i--) if (!remaining.has(resolve(ctx, order.get(i)))) order.remove(i);
      // A digital signature no longer matches anyway: what it says of the signer (name, reason,
      // place, certificate) goes, wherever its field is. The field stays, unsigned.
      for (const field of remaining) if (fieldType(field) === 'Sig') for (const key of SIGNATURE_KEYS) field.delete(N(key));
      form.delete(N('SigFlags'));
    }
  }
  // A signature field the form doesn't list (a PDF may have no form at all, and the field only as
  // a widget on a page) no longer matches either: what it says of its signer goes as well.
  for (const annotation of placed) {
    if (getName(annotation, 'Subtype') !== 'Widget') continue;
    for (const field of fieldOf(annotation)) if (!tree.has(field) && fieldType(field) === 'Sig') for (const key of SIGNATURE_KEYS) field.delete(N(key));
  }

  // Attached files go from the pages that stay too; then nothing there may still lead to an
  // annotation that went: a pop-up goes with it, and a reply or a field forgets it.
  const kept = pages.filter((node) => !redactedPages.has(node));
  for (const node of kept) {
    for (const key of REMOVED_PAGE_KEYS) node.delete(N(key));
    const annotations = getArray(node, 'Annots');
    if (!annotations) continue;
    for (let i = annotations.size() - 1; i >= 0; i--) {
      const annotation = resolve(ctx, annotations.get(i));
      if (annotation instanceof PDFDict && getName(annotation, 'Subtype') === 'FileAttachment') {
        annotations.remove(i);
        gone.add(annotation);
      }
    }
  }
  const popups = [];
  for (const node of kept) {
    const annotations = getArray(node, 'Annots');
    if (!annotations) continue;
    for (let i = annotations.size() - 1; i >= 0; i--) {
      const annotation = resolve(ctx, annotations.get(i));
      if (!(annotation instanceof PDFDict)) continue;
      if (getName(annotation, 'Subtype') === 'Popup' && gone.has(get(annotation, 'Parent'))) {
        annotations.remove(i);
        popups.push(annotation);
        continue;
      }
      annotation.delete(N('AF'));
      for (const key of ['IRT', 'Parent', 'Popup']) if (gone.has(get(annotation, key))) annotation.delete(N(key));
    }
  }
  // What went is emptied where it is, so that it holds nothing whatever else still leads to it:
  // a button on a page that stays that resets, sends or hides the fields it lists (/Fields, /T)
  // keeps a field with its value and its look in the file, as does anything this doesn't know
  // of. What a page that stays still shows or has as a field, the page tree, and what is no
  // annotation or field however it is listed (see annotationOrField) are left as they are.
  const shown = new Set([...owners, ...tree]);
  for (const node of pages) for (const a of items(ctx, get(node, 'Annots'))) shown.add(a);
  for (const dict of [...gone, ...popups]) {
    if (dict instanceof PDFDict && !shown.has(dict) && annotationOrField(dict)) for (const key of dict.keys()) dict.delete(key);
  }

  // A list of resources on the page tree is for the pages below that have none of their own.
  // LibreOffice puts the one list of everything there too: with every page a picture, or each
  // with a list of its own, it would keep in the file what nothing draws any more.
  dropUnusedTreeResources(listed, kept);
  // Last, through all that is left: what still leads to something that went (see leftovers.js'
  // sweep). The base of the PDF's web links stays only while a link that stays needs it.
  if (!sweep(ctx, catalog, listed, renamed)) catalog.delete(N('URI'));
}
