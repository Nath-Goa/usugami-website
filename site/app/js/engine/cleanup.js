// Making pages that leave a PDF really gone (the app's PageCleanup.kt and XObjectCleanup.kt).
//
// Pages taken out of a document can still be reached through bookmarks, links, named destinations,
// form fields and the tags of an accessible PDF, and everything that can be reached is saved. A
// deleted page, with its text and pictures, would then still be inside the file. This cuts those
// links. Pictures only removed pages drew are emptied, since pages that stay may still list them
// (pages often share one list of resources), and the tags of what was on removed pages go.
//
// It also holds what the organize tools share: reading the page tree as viewers do, taking pages
// out of it or laying them out again, and copying objects from one PDF into another without what
// must stay behind.
import {
  PDFArray, PDFDict, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, PDFRawStream,
  PDFString, PDFHexString, PDFPageLeaf, PDFInvalidObject, decodePDFRawStream,
} from '../lib/pdf-lib.js';
import { Inflate, Unzlib } from '../lib/fflate.js';
import { checkCancelled, UserError } from '../core/errors.js';

// ---------------------------------------------------------------------------------------------
// Small helpers over pdf-lib's objects

const names = new Map();
/** PDFName.of, kept: the same few names are looked up very often. */
export function nm(text) {
  let name = names.get(text);
  if (!name) names.set(text, (name = PDFName.of(text)));
  return name;
}

/** Bookmarks, fields, tags and forms nest; a damaged file could make them loop or nest without end. */
export const MAX_DEPTH = 64;

/** `value` itself, or the object it refers to. */
export function resolve(ctx, value) {
  return value instanceof PDFRef ? ctx.lookup(value) : value;
}

export function dictOf(ctx, value) {
  const v = resolve(ctx, value);
  return v instanceof PDFDict ? v : undefined;
}

export function arrayOf(ctx, value) {
  const v = resolve(ctx, value);
  return v instanceof PDFArray ? v : undefined;
}

export function streamOf(ctx, value) {
  const v = resolve(ctx, value);
  return v instanceof PDFStream ? v : undefined;
}

export function nameOf(ctx, value) {
  const v = resolve(ctx, value);
  return v instanceof PDFName ? v : undefined;
}

export function numberOf(ctx, value) {
  const v = resolve(ctx, value);
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

/** A string, hex string or name as text, or undefined. */
export function textOf(ctx, value) {
  const v = resolve(ctx, value);
  try {
    if (v instanceof PDFString || v instanceof PDFHexString || v instanceof PDFName) return v.decodeText();
  } catch {
    // Text that can't be decoded is as good as none.
  }
  return undefined;
}

/** A dictionary, or a stream's dictionary. */
function entriesHolder(value) {
  if (value instanceof PDFDict) return value;
  if (value instanceof PDFStream) return value.dict;
  return undefined;
}

const isName = (ctx, value, text) => nameOf(ctx, value) === nm(text);

/**
 * The document's catalog (its root dictionary). pdf-lib opens a file that has none, or something
 * else in its place ('%PDF-1.4' and nothing more, a /Root that isn't a dictionary), and leaves
 * `doc.catalog` undefined or not a dictionary: such a file can't be read as a PDF, so this throws
 * UserError('pdf_import_failed') rather than let a TypeError reach the screen.
 */
export function catalogOf(doc) {
  const catalog = doc?.catalog;
  if (!(catalog instanceof PDFDict)) throw new UserError('pdf_import_failed');
  return catalog;
}

/**
 * A loop that checks for cancelling and lets the browser draw now and then (every 30 ms of work).
 * A timer, not core/dom.js's yieldToUI(): Chromium's scheduler.yield() runs the work on ahead of
 * drawing, and yielding this often with it left Split's progress undrawn on a long PDF.
 */
export function ticker(signal) {
  let last = performance.now();
  return async () => {
    checkCancelled(signal);
    if (performance.now() - last > 30) {
      await new Promise((ok) => setTimeout(ok, 0));
      last = performance.now();
      checkCancelled(signal);
    }
  };
}

// ---------------------------------------------------------------------------------------------
// The page tree

export const LETTER = [0, 0, 612, 792];

/**
 * The value of `key` for `page`, its own or inherited from the page tree above it (as stored: a
 * reference stays a reference). Each level is read once, so a tree leading back into itself ends.
 */
export function inherited(ctx, page, key) {
  const seen = new Set();
  let node = page;
  for (let depth = 0; node && depth <= MAX_DEPTH && !seen.has(node); depth++) {
    seen.add(node);
    const value = node.get(key);
    if (value !== undefined) return value;
    node = dictOf(ctx, node.get(nm('Parent')));
  }
  return undefined;
}

/** The page's resources, its own or inherited; undefined if it has none. */
export function resourcesOf(ctx, page) {
  return dictOf(ctx, inherited(ctx, page, nm('Resources')));
}

/** The page's turn as viewers read it: 0, 90, 180 or 270 (anything not a quarter turn is 0). */
export function rotationOf(ctx, page) {
  const value = numberOf(ctx, inherited(ctx, page, nm('Rotate')));
  if (value === undefined) return 0;
  const r = Math.trunc(value);
  return r % 90 === 0 ? ((r % 360) + 360) % 360 : 0;
}

/** A box ([x1 y1 x2 y2]) as numbers, lower left first; undefined if it isn't one. */
export function boxOf(ctx, value) {
  const array = arrayOf(ctx, value);
  if (!array || array.size() < 4) return undefined;
  const n = [0, 1, 2, 3].map((i) => numberOf(ctx, array.get(i)));
  if (n.some((v) => v === undefined || !Number.isFinite(v))) return undefined;
  return [Math.min(n[0], n[2]), Math.min(n[1], n[3]), Math.max(n[0], n[2]), Math.max(n[1], n[3])];
}

/** The page's media box (US Letter if it has none) and crop box (cut to the media box), as numbers. */
export function boxesOf(ctx, page) {
  const media = boxOf(ctx, inherited(ctx, page, nm('MediaBox'))) ?? LETTER;
  const asked = boxOf(ctx, inherited(ctx, page, nm('CropBox')));
  let crop = media;
  if (asked) {
    const c = [Math.max(asked[0], media[0]), Math.max(asked[1], media[1]), Math.min(asked[2], media[2]), Math.min(asked[3], media[3])];
    crop = c[2] > c[0] && c[3] > c[1] ? c : media;
  }
  return { media, crop };
}

/**
 * The pages of `doc` as viewers find them: walking the page tree, entering each part of it once,
 * and taking what ends each branch for a page (the app's repairPageTree). Returns
 * `{ pages: [{ ref, dict }], sound }`: `sound` is false when the tree miscounts, leads back into
 * itself, ends a branch with something other than a page, or its pages and parts don't name the
 * part that holds them; such a tree should be laid out again (`setPages`) before it is saved.
 */
export function readPages(doc) {
  const ctx = doc.context;
  const rootRaw = catalogOf(doc).get(nm('Pages'));
  const root = dictOf(ctx, rootRaw);
  if (!root) throw new UserError('pdf_import_failed');
  // A lone page in the tree's place, which is read as a tree holding it.
  if (isName(ctx, root.get(nm('Type')), 'Page')) {
    return { pages: [{ ref: rootRaw instanceof PDFRef ? rootRaw : null, dict: root }], sound: false };
  }
  const pages = [];
  const seen = new Set([root]);
  const sound = walkPageTree(ctx, root, seen, pages, 0);
  return { pages, sound };
}

function walkPageTree(ctx, node, seen, pages, depth) {
  // Only a crafted file nests its page tree this deep.
  if (depth > 512) throw new UserError('pdf_import_failed');
  const first = pages.length;
  let sound = true;
  const kids = arrayOf(ctx, node.get(nm('Kids')));
  for (let i = 0; kids && i < kids.size(); i++) {
    const raw = kids.get(i);
    const kid = dictOf(ctx, raw);
    if (!kid) continue;
    if (dictOf(ctx, kid.get(nm('Parent'))) !== node) sound = false;
    const type = nameOf(ctx, kid.get(nm('Type')));
    if (type === nm('Pages') || kid.has(nm('Kids'))) {
      // A part of the tree, as PDF libraries tell them from pages. One without its type isn't a part
      // to pdf-lib, which then can't read what its pages inherit.
      if (type !== nm('Pages')) sound = false;
      if (seen.has(kid)) sound = false;
      else {
        seen.add(kid);
        if (!walkPageTree(ctx, kid, seen, pages, depth + 1)) sound = false;
      }
    } else if (type === undefined || type === nm('Page')) {
      pages.push({ ref: raw instanceof PDFRef ? raw : null, dict: kid });
    } else {
      sound = false;
    }
  }
  return sound && numberOf(ctx, node.get(nm('Count'))) === pages.length - first;
}

/**
 * Mends a page tree that libraries would read otherwise than viewers do (see readPages): a page
 * without its type gets it, and an unsound tree is laid out again flat with the pages found. Returns
 * `{ pages, changed }`, the pages as readPages gives them. Throws UserError('pdf_import_failed')
 * for a PDF without pages.
 */
export function repairPageTree(doc) {
  const { pages, sound } = readPages(doc);
  if (!pages.length) throw new UserError('pdf_import_failed');
  let changed = false;
  for (const { dict } of pages) {
    if (dict.has(nm('Type'))) continue;
    dict.set(nm('Type'), nm('Page'));
    changed = true;
  }
  if (!sound) {
    setPages(doc, pages);
    changed = true;
  }
  return { pages: readPages(doc).pages, changed };
}

/**
 * Gives `page` its own size, crop, turn and resources where it inherited them from the page tree,
 * which it would lose when moved: US Letter and empty resources if it has none at all.
 */
export function ownInherited(ctx, page) {
  const media = inherited(ctx, page, nm('MediaBox'));
  page.set(nm('MediaBox'), boxOf(ctx, media) ? media : ctx.obj(LETTER));
  const crop = inherited(ctx, page, nm('CropBox'));
  if (crop !== undefined && boxOf(ctx, crop)) page.set(nm('CropBox'), crop);
  if (inherited(ctx, page, nm('Rotate')) !== undefined) page.set(nm('Rotate'), PDFNumber.of(rotationOf(ctx, page)));
  if (!page.has(nm('Resources'))) {
    let resources = inherited(ctx, page, nm('Resources'));
    if (!(resources instanceof PDFRef) && !(resources instanceof PDFDict)) resources = PDFDict.withContext(ctx);
    page.set(nm('Resources'), resources);
  }
}

/**
 * Makes `pages` ([{ ref, dict }]) the document's pages, in order, all straight under the page
 * tree's root. Each first gets what it inherited where it was (ownInherited). A page listed twice
 * must be two objects; a page without a reference gets one.
 */
export function setPages(doc, pages) {
  const ctx = doc.context;
  // Resources inherited from a level of the tree held inline would be written out once per page.
  for (const { dict } of pages) {
    const holder = inheritedHolder(ctx, dict, nm('Resources'));
    if (holder && holder !== dict && holder.get(nm('Resources')) instanceof PDFDict) {
      holder.set(nm('Resources'), ctx.register(holder.get(nm('Resources'))));
    }
  }
  for (const { dict } of pages) ownInherited(ctx, dict);
  const catalog = catalogOf(doc);
  let rootRef = catalog.get(nm('Pages'));
  let root = dictOf(ctx, rootRef);
  if (!root || !isName(ctx, root.get(nm('Type')), 'Pages')) {
    // A lone page, or something else, in the tree's place: the pages get a proper root.
    root = PDFDict.withContext(ctx);
    root.set(nm('Type'), nm('Pages'));
    rootRef = undefined;
  }
  if (!(rootRef instanceof PDFRef)) {
    rootRef = ctx.register(root);
    catalog.set(nm('Pages'), rootRef);
  }
  const kids = PDFArray.withContext(ctx);
  for (const page of pages) {
    if (!page.ref) page.ref = ctx.register(page.dict);
    page.dict.set(nm('Parent'), rootRef);
    kids.push(page.ref);
  }
  root.set(nm('Kids'), kids);
  root.set(nm('Count'), PDFNumber.of(pages.length));
}

/**
 * Takes `removed` (page dictionaries) out of the document's page tree where they stand: each leaves
 * the /Kids that lists it, and every part of the tree above it counts that many pages fewer (what
 * PDFBox's removePage does for the app). Nothing else changes: the tree keeps its nesting, and the
 * pages left keep what they inherit from it, which setPages would write into each of them. A part
 * of the tree left without pages stays, empty. For a sound tree (see repairPageTree) that lists
 * each page once; `dropRemovedPages` then cuts what still leads to the pages taken out.
 */
export function removePages(doc, removed) {
  const gone = new Set(removed);
  if (!gone.size) return;
  const ctx = doc.context;
  const root = dictOf(ctx, catalogOf(doc).get(nm('Pages')));
  if (!root) throw new UserError('pdf_import_failed');
  takeOut(ctx, root, gone, new Set([root]), 0);
}

/** Takes the pages in `gone` out of the part of the tree at `node`; returns how many it lost. */
function takeOut(ctx, node, gone, seen, depth) {
  // As walkPageTree: only a crafted file nests its page tree this deep.
  if (depth > 512) throw new UserError('pdf_import_failed');
  const kids = arrayOf(ctx, node.get(nm('Kids')));
  let lost = 0;
  // From the end, so taking one out doesn't move those still to be looked at.
  for (let i = (kids ? kids.size() : 0) - 1; i >= 0; i--) {
    const kid = dictOf(ctx, kids.get(i));
    if (!kid) continue;
    if (gone.has(kid)) {
      kids.remove(i);
      lost++;
    } else if (kid.has(nm('Kids')) && !seen.has(kid)) {
      seen.add(kid);
      lost += takeOut(ctx, kid, gone, seen, depth + 1);
    }
  }
  // A part of the tree that lost no page is left exactly as it was.
  if (lost) node.set(nm('Count'), PDFNumber.of(Math.max(0, (numberOf(ctx, node.get(nm('Count'))) ?? lost) - lost)));
  return lost;
}

function inheritedHolder(ctx, page, key) {
  const seen = new Set();
  let node = page;
  for (let depth = 0; node && depth <= MAX_DEPTH && !seen.has(node); depth++) {
    seen.add(node);
    if (node.get(key) !== undefined) return node;
    node = dictOf(ctx, node.get(nm('Parent')));
  }
  return undefined;
}

/** The annotations on `page` (a page dictionary), added to `into`. */
export function annotationsOf(ctx, page, into) {
  const annotations = arrayOf(ctx, page.get(nm('Annots')));
  for (let i = 0; annotations && i < annotations.size(); i++) {
    const annotation = dictOf(ctx, annotations.get(i));
    if (annotation) into.add(annotation);
  }
  return into;
}

// ---------------------------------------------------------------------------------------------
// Name and number trees, and destinations

/**
 * Every [key, value] pair of the name tree (`entries` 'Names') or number tree ('Nums') at `node`,
 * values as stored. Each node is read once; a damaged one is skipped.
 */
export function treePairs(ctx, node, entries = 'Names') {
  const pairs = [];
  const seen = new Set();
  const visit = (value, depth) => {
    const dict = dictOf(ctx, value);
    if (!dict || depth > MAX_DEPTH || seen.has(dict)) return;
    seen.add(dict);
    const list = arrayOf(ctx, dict.get(nm(entries)));
    for (let i = 0; list && i + 1 < list.size(); i += 2) pairs.push([resolve(ctx, list.get(i)), list.get(i + 1)]);
    const kids = arrayOf(ctx, dict.get(nm('Kids')));
    for (let i = 0; kids && i < kids.size(); i++) visit(kids.get(i), depth + 1);
  };
  visit(node, 0);
  return pairs;
}

const destCache = new WeakMap();

/** The document's named destinations, by name: from its /Names /Dests tree, then its /Dests dictionary. */
function namedDestinations(doc) {
  let cached = destCache.get(doc);
  if (cached) return cached;
  const ctx = doc.context;
  const tree = new Map();
  const old = new Map();
  try {
    const namesDict = dictOf(ctx, catalogOf(doc).get(nm('Names')));
    for (const [key, value] of treePairs(ctx, namesDict?.get(nm('Dests')))) {
      const text = textOf(ctx, key);
      if (text !== undefined && !tree.has(text)) tree.set(text, value);
    }
    const dests = dictOf(ctx, catalogOf(doc).get(nm('Dests')));
    for (const [key, value] of dests ? dests.entries() : []) old.set(key.decodeText(), value);
  } catch {
    // A damaged entry among the names: those that can be read still count.
  }
  cached = { tree, old };
  destCache.set(doc, cached);
  return cached;
}

/**
 * The explicit destination ([page /XYZ ...], an array) that `dest` gives: itself, or what the name
 * it gives stands for. Undefined if it isn't one or can't be found.
 */
export function explicitDestination(doc, dest) {
  const ctx = doc.context;
  let value = resolve(ctx, dest);
  if (value instanceof PDFString || value instanceof PDFHexString || value instanceof PDFName) {
    const text = textOf(ctx, value);
    const { tree, old } = namedDestinations(doc);
    value = resolve(ctx, tree.get(text) ?? old.get(text));
  }
  if (value instanceof PDFDict) value = resolve(ctx, value.get(nm('D')));
  return value instanceof PDFArray && value.size() > 0 ? value : undefined;
}

/** Where `dict` (a link, a bookmark) leads: its /Dest, or its GoTo action's. Undefined if neither. */
export function destinationOf(ctx, dict) {
  const dest = dict.get(nm('Dest'));
  if (dest !== undefined) return dest;
  const action = dictOf(ctx, dict.get(nm('A')));
  if (action && isName(ctx, action.get(nm('S')), 'GoTo')) return action.get(nm('D'));
  return undefined;
}

/**
 * The page `dest` leads to, among `pages` (the document's, as readPages gives them): a page
 * dictionary, or undefined. A page number in place of the page, as some PDFs have, counts too.
 */
export function destinationPage(doc, pages, dest) {
  const array = explicitDestination(doc, dest);
  if (!array) return undefined;
  const first = resolve(doc.context, array.get(0));
  if (first instanceof PDFDict) return first;
  if (first instanceof PDFNumber) return pages[first.asNumber()]?.dict;
  return undefined;
}

/**
 * For copying a link, bookmark or action out of `doc`: a copy of `dict` whose destination by name is
 * the destination itself (the names don't come along, or would clash with another PDF's), or `dict`
 * itself when it has none.
 */
export function withExplicitDestination(doc, dict) {
  const ctx = doc.context;
  let key;
  if (dict.has(nm('Dest'))) key = nm('Dest');
  else if (dict.has(nm('D')) && isName(ctx, dict.get(nm('S')), 'GoTo')) key = nm('D');
  if (!key) return dict;
  const value = resolve(ctx, dict.get(key));
  if (!(value instanceof PDFString || value instanceof PDFHexString || value instanceof PDFName)) return dict;
  const explicit = explicitDestination(doc, value);
  if (!explicit) return dict;
  const copy = dict.clone(ctx);
  copy.set(key, explicit);
  return copy;
}

// ---------------------------------------------------------------------------------------------
// Copying objects into another PDF

/** Arrays whose entries are a list: an entry cut is left out rather than made null. */
const LIST_KEYS = new Set(['Kids', 'Annots', 'Fields', 'CO']);

/**
 * Copies objects of one PDF (`src`, a PDFContext) into another (`dest`), each object once, however
 * often it is reached. Following references never recurses, so long chains (bookmarks thousands
 * long) can't overflow the stack.
 *
 * Options:
 * - `redirect(obj)`: for a dictionary or stream about to be copied, a PDFRef of `dest` to use
 *   instead (a page copied already), `null` to cut every reference to it (a dictionary entry goes, an
 *   array entry becomes null or, in lists such as /Kids, goes), or undefined to copy it.
 * - `transform(dict)`: the dictionary to copy in place of `dict` (a link with its destination
 *   written out, say), or `dict` itself.
 * - `locked`: the source PDF was opened with a password (see below).
 * Stream contents are shared, not copied: the source is never changed.
 *
 * An object pdf-lib couldn't read is kept as the bytes it is written with (PDFInvalidObject; what
 * loadPdf can't read again either). Its copy is those bytes with every reference in them leading
 * to the copy of what it referred to: the numbers they are written with mean other objects in
 * another PDF. Where that can't be done with certainty (a string in it without its end; or
 * `locked`, as its strings and stream are then still encrypted), the copy fails with
 * UserError('pdf_process_failed') rather than point at the wrong things. The app has no such
 * objects: PDFBox reads them or refuses the file.
 */
export class Copier {
  constructor(src, dest, { redirect, transform, locked = false } = {}) {
    this.src = src;
    this.dest = dest;
    this.redirect = redirect;
    this.transform = transform;
    this.locked = locked;
    this.refs = new Map();
    this.queue = [];
  }

  /** The copy of `value` (anything a PDF holds), or undefined if it is cut. */
  copy(value) {
    const out = this.value(value, undefined);
    this.drain();
    return out;
  }

  /**
   * Copies `obj` as the object `srcRef` stands for, so that references to `srcRef` lead to the copy:
   * for an object copied otherwise than it is (a bookmark without its siblings, say). Returns its ref.
   */
  copyAs(srcRef, obj) {
    let destRef = this.refs.get(srcRef);
    if (!destRef) {
      destRef = this.dest.nextRef();
      if (srcRef) this.refs.set(srcRef, destRef);
    }
    this.dest.assign(destRef, this.direct(obj));
    this.drain();
    return destRef;
  }

  /** Makes references to `srcRef` lead to `destRef`, an object made otherwise. */
  map(srcRef, destRef) {
    this.refs.set(srcRef, destRef);
  }

  /** The copy of each entry of `dict` (but those in `skip`), set on `target`, a dictionary of `dest`. */
  copyEntries(dict, target, skip = new Set()) {
    const source = this.transform ? this.transform(dict) : dict;
    for (const [key, value] of source.entries()) {
      if (skip.has(key.decodeText())) continue;
      const copied = this.value(value, key);
      if (copied !== undefined) target.set(key, copied);
    }
    this.drain();
    return target;
  }

  value(value, key) {
    if (value instanceof PDFRef) return this.ref(value);
    if (value instanceof PDFDict || value instanceof PDFStream) {
      const to = this.redirect?.(value);
      if (to === null) return undefined;
      if (to) return to;
      return this.direct(value);
    }
    if (value instanceof PDFArray) return this.array(value, key);
    return value;
  }

  ref(ref) {
    if (this.refs.has(ref)) return this.refs.get(ref) ?? undefined;
    const target = this.src.lookup(ref);
    if (target === undefined || target === PDFNull) {
      this.refs.set(ref, null);
      return undefined;
    }
    if (target instanceof PDFDict || target instanceof PDFStream) {
      const to = this.redirect?.(target);
      if (to !== undefined) {
        this.refs.set(ref, to);
        return to ?? undefined;
      }
    }
    const destRef = this.dest.nextRef();
    this.refs.set(ref, destRef);
    this.queue.push([target, destRef]);
    return destRef;
  }

  direct(obj) {
    if (obj instanceof PDFStream) {
      const dict = this.dictCopy(obj.dict);
      const contents = obj instanceof PDFRawStream ? obj.contents : obj.getContents();
      return PDFRawStream.of(dict, contents);
    }
    if (obj instanceof PDFDict) return this.dictCopy(obj);
    if (obj instanceof PDFArray) return this.array(obj, undefined);
    if (obj instanceof PDFInvalidObject) return this.unread(obj);
    return obj;
  }

  /** The copy of an object kept as its bytes: its references lead to the copies of what they named. */
  unread(obj) {
    if (this.locked) throw new UserError('pdf_process_failed');
    return PDFInvalidObject.of(withReferences(obj.data, (ref) => this.ref(ref)));
  }

  dictCopy(dict) {
    const source = this.transform ? this.transform(dict) : dict;
    const out = PDFDict.withContext(this.dest);
    for (const [key, value] of source.entries()) {
      const copied = this.value(value, key);
      if (copied !== undefined) out.set(key, copied);
    }
    return out;
  }

  array(array, key) {
    const out = PDFArray.withContext(this.dest);
    const list = key && LIST_KEYS.has(key.decodeText());
    for (let i = 0; i < array.size(); i++) {
      const copied = this.value(array.get(i), undefined);
      if (copied !== undefined) out.push(copied);
      else if (!list) out.push(PDFNull);
    }
    return out;
  }

  drain() {
    while (this.queue.length) {
      const [target, destRef] = this.queue.pop();
      this.dest.assign(destRef, this.direct(target));
    }
  }
}

/**
 * The bytes of an object that couldn't be read (`data`: what stands between "n g obj" and
 * "endobj"), with each reference in them ("12 0 R") written as `mapped(ref)` gives it: a reference
 * of the PDF copied into, or undefined for one that leads nowhere there, which is written null.
 * Strings, names and comments are stepped over, and nothing from the word "stream" on is looked
 * at: that is the stream's data. Throws UserError('pdf_process_failed') for a string that doesn't
 * end, as nothing after it can then be told apart.
 */
function withReferences(data, mapped) {
  const n = data.length;
  const pieces = [];
  let total = 0;
  const put = (bytes) => {
    pieces.push(bytes);
    total += bytes.length;
  };
  // The two tokens before the one being read, while both are whole numbers: a reference's.
  let first = null;
  let second = null;
  let from = 0;
  let i = 0;
  while (i < n) {
    const c = data[i];
    if (WHITE[c]) { i++; continue; }
    if (c === 0x25) {
      // A comment counts as white space.
      while (i < n && data[i] !== 0x0a && data[i] !== 0x0d) i++;
      continue;
    }
    if (DELIM[c]) {
      if (c === 0x28) {
        i = stringEnd(data, i);
        if (i < 0) throw new UserError('pdf_process_failed');
      } else if (c === 0x3c && data[i + 1] !== 0x3c) {
        while (i < n && data[i] !== 0x3e) i++;
        if (i >= n) throw new UserError('pdf_process_failed');
        i++;
      } else if (c === 0x2f) {
        i++;
        while (i < n && !WHITE[data[i]] && !DELIM[data[i]]) i++;
      } else {
        // << and >> are two characters; the other brackets one.
        i += (c === 0x3c || c === 0x3e) && data[i + 1] === c ? 2 : 1;
      }
      first = null;
      second = null;
      continue;
    }
    let j = i;
    while (j < n && !WHITE[data[j]] && !DELIM[data[j]]) j++;
    const token = latin1(data, i, j);
    if (token === 'stream') break;
    if (/^\d+$/.test(token)) {
      first = second;
      second = { at: i, value: Number(token) };
    } else {
      if (token === 'R' && first && second) {
        const ref = mapped(PDFRef.of(first.value, second.value));
        put(data.subarray(from, first.at));
        put(Uint8Array.from(ref ? `${ref.objectNumber} ${ref.generationNumber} R` : 'null', (ch) => ch.charCodeAt(0)));
        from = j;
      }
      first = null;
      second = null;
    }
    i = j;
  }
  put(data.subarray(from));
  return concat(pieces, total);
}

/** A new page dictionary of `ctx` (pdf-lib's own kind, so its page tools work on it). */
export function newPage(ctx) {
  const page = PDFPageLeaf.fromMapWithContext(new Map(), ctx, false);
  page.set(nm('Type'), nm('Page'));
  return page;
}

/**
 * Copies `page` (a page of `copier.src`) as the page `destRef` of `copier.dest`, under `parentRef`:
 * all it holds and what it inherited where it was, with `resources` in place of its own if given.
 * `skip` lists keys left out (beside /Parent).
 */
export function copyPage(copier, page, destRef, parentRef, { resources, skip = [] } = {}) {
  const ctx = copier.src;
  const dict = page.clone(ctx);
  // What it inherited, made its own while it is still where it was.
  const media = inherited(ctx, page, nm('MediaBox'));
  dict.set(nm('MediaBox'), boxOf(ctx, media) ? media : ctx.obj(LETTER));
  const crop = inherited(ctx, page, nm('CropBox'));
  if (crop !== undefined && boxOf(ctx, crop)) dict.set(nm('CropBox'), crop);
  if (inherited(ctx, page, nm('Rotate')) !== undefined) dict.set(nm('Rotate'), PDFNumber.of(rotationOf(ctx, page)));
  const own = resources ?? inherited(ctx, page, nm('Resources'));
  if (own !== undefined) dict.set(nm('Resources'), own);
  else dict.set(nm('Resources'), PDFDict.withContext(ctx));
  const target = newPage(copier.dest);
  copier.copyEntries(dict, target, new Set(['Parent', 'Type', ...skip]));
  target.set(nm('Parent'), parentRef);
  copier.dest.assign(destRef, target);
  return target;
}

// ---------------------------------------------------------------------------------------------
// Reading content streams

/** Decoded content larger than this is taken for unreadable rather than filling memory. */
const MAX_DECODED = 128 * 1024 * 1024;

function concat(chunks, total) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

class TooLarge extends Error {}

/** Inflates `data` (zlib or raw deflate), fed a little at a time so that a small bomb fails early. */
function inflate(data, zlib) {
  if (!data.length) return new Uint8Array(0);
  const chunks = [];
  let total = 0;
  const onData = (chunk) => {
    total += chunk.length;
    if (total > MAX_DECODED) throw new TooLarge('Stream too large');
    chunks.push(chunk);
  };
  const inflater = zlib ? new Unzlib(onData) : new Inflate(onData);
  const step = 16 * 1024;
  for (let at = 0; at < data.length; at += step) {
    inflater.push(data.subarray(at, Math.min(at + step, data.length)), at + step >= data.length);
  }
  return concat(chunks, total);
}

function inflateAny(data) {
  const header = data.length > 1 && (data[0] & 15) === 8 && ((data[0] << 8) | data[1]) % 31 === 0;
  if (!header) return inflate(data, false);
  try {
    return inflate(data, true);
  } catch (e) {
    if (e instanceof TooLarge) throw e;
    // Some makers leave out the checksum at the end, or cut the stream short of it.
    return inflate(data.subarray(2), false);
  }
}

/** The decoded bytes of `stream`. Throws when they can't be read faithfully. */
export function decodeStream(ctx, stream) {
  let bytes = stream.getContents();
  const filterValue = resolve(ctx, stream.dict.get(nm('Filter')));
  const parmsValue = resolve(ctx, stream.dict.get(nm('DecodeParms')));
  const filters = filterValue instanceof PDFArray ? filterValue.asArray().map((f) => resolve(ctx, f)) : filterValue ? [filterValue] : [];
  const parms = parmsValue instanceof PDFArray ? parmsValue.asArray().map((p) => resolve(ctx, p)) : [parmsValue];
  filters.forEach((filter, i) => {
    if (!(filter instanceof PDFName)) throw new Error('Bad filter');
    const parm = parms[i] instanceof PDFDict ? parms[i] : undefined;
    // A predictor isn't undone by the decoders used here: the content would come out wrong.
    if ((numberOf(ctx, parm?.get(nm('Predictor'))) ?? 1) > 1) throw new Error('Predictor');
    const name = filter.decodeText();
    if (name === 'FlateDecode' || name === 'Fl') {
      bytes = inflateAny(bytes);
    } else {
      const dict = PDFDict.withContext(ctx);
      dict.set(nm('Filter'), filter);
      if (parm) dict.set(nm('DecodeParms'), parm);
      bytes = decodePDFRawStream(PDFRawStream.of(dict, bytes)).decode();
      if (bytes.length > MAX_DECODED) throw new Error('Stream too large');
    }
  });
  return bytes;
}

/** The page's content, decoded: its stream, or its streams one after another. */
function pageContent(ctx, page) {
  const contents = resolve(ctx, page.get(nm('Contents')));
  if (contents === undefined || contents === PDFNull) return new Uint8Array(0);
  const streams = contents instanceof PDFArray ? contents.asArray().map((s) => resolve(ctx, s)) : [contents];
  const parts = [];
  let total = 0;
  for (const stream of streams) {
    if (stream === undefined || stream === PDFNull) continue;
    if (!(stream instanceof PDFStream)) throw new Error('Bad contents');
    const bytes = decodeStream(ctx, stream);
    // Streams of one page are read as one, with a space between them.
    parts.push(bytes, SPACE);
    total += bytes.length + 1;
  }
  return concat(parts, total);
}

const SPACE = new Uint8Array([0x20]);
const WHITE = new Uint8Array(256);
for (const c of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) WHITE[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;
const OTHER = Symbol('operand');

/**
 * Reads the content stream `bytes` and calls `visit(operator, operands)` for each operator, its
 * operands being the names before it (PDFName) or OTHER for anything else. Strings, arrays,
 * dictionaries and inline images are stepped over. `notes`, when given, gets `unclosed: true` if
 * the content ends inside an inline image, an array or a dictionary: operators after its start
 * may then have been taken for its data, and what was read can't be relied on to be all there is.
 */
export function scanContent(bytes, visit, notes) {
  const n = bytes.length;
  let i = 0;
  let operands = [];
  let depth = 0;
  while (i < n) {
    const c = bytes[i];
    if (WHITE[c]) { i++; continue; }
    if (c === 0x25) {
      while (i < n && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x2f) {
      let j = i + 1;
      while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
      if (depth === 0) operands.push(PDFName.of(latin1(bytes, i + 1, j)));
      i = j;
      continue;
    }
    if (c === 0x28) {
      i = skipString(bytes, i);
      if (depth === 0) operands.push(OTHER);
      continue;
    }
    if (c === 0x3c) {
      if (bytes[i + 1] === 0x3c) { depth++; i += 2; continue; }
      while (i < n && bytes[i] !== 0x3e) i++;
      i++;
      if (depth === 0) operands.push(OTHER);
      continue;
    }
    if (c === 0x3e) {
      if (bytes[i + 1] === 0x3e) {
        depth = Math.max(0, depth - 1);
        i += 2;
        if (depth === 0) operands.push(OTHER);
      } else i++;
      continue;
    }
    if (c === 0x5b) { depth++; i++; continue; }
    if (c === 0x5d) {
      depth = Math.max(0, depth - 1);
      i++;
      if (depth === 0) operands.push(OTHER);
      continue;
    }
    if (DELIM[c]) { i++; continue; }
    let j = i;
    while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
    const start = i;
    i = j;
    if (depth > 0) continue;
    if ((c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e) {
      operands.push(OTHER);
      continue;
    }
    const token = latin1(bytes, start, j);
    if (token === 'true' || token === 'false' || token === 'null') {
      operands.push(OTHER);
      continue;
    }
    if (token === 'BI') {
      i = skipInlineImage(bytes, i, notes);
      operands = [];
      continue;
    }
    visit(token, operands);
    operands = [];
  }
  if (depth > 0 && notes) notes.unclosed = true;
}

function latin1(bytes, from, to) {
  if (to - from < 4096) return String.fromCharCode.apply(null, bytes.subarray(from, to));
  let s = '';
  for (let k = from; k < to; k++) s += String.fromCharCode(bytes[k]);
  return s;
}

function skipString(bytes, i) {
  const end = stringEnd(bytes, i);
  return end < 0 ? bytes.length : end;
}

/** Where the string that starts at `i` ends (just after its closing bracket); -1 if it never does. */
function stringEnd(bytes, i) {
  let nesting = 0;
  for (; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0x5c) i++;
    else if (c === 0x28) nesting++;
    else if (c === 0x29 && --nesting === 0) return i + 1;
  }
  return -1;
}

/**
 * Steps over an inline image (BI ... ID data EI), from just after its BI. An image without an end
 * takes the rest of the content, and `notes` (see scanContent) is told so.
 */
function skipInlineImage(bytes, i, notes) {
  const n = bytes.length;
  // Its dictionary, token by token up to ID.
  while (i < n) {
    const c = bytes[i];
    if (WHITE[c]) { i++; continue; }
    if (c === 0x28) { i = skipString(bytes, i); continue; }
    if (c === 0x2f) {
      i++;
      while (i < n && !WHITE[bytes[i]] && !DELIM[bytes[i]]) i++;
      continue;
    }
    if (DELIM[c]) { i++; continue; }
    let j = i;
    while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
    const isId = j - i === 2 && c === 0x49 && bytes[i + 1] === 0x44;
    i = j;
    if (isId) {
      // One white-space character separates ID from the data.
      i++;
      break;
    }
  }
  // Its data, up to an EI followed by white space and by what looks like content again. The data
  // may run straight into the EI (four pixels and "EI", or hexadecimal ending ">EI"): pdf.js and
  // poppler draw such a page whole, and PDFBox's parser, which the app reads content with, reads
  // "until EI<whitespace>" as well. Asking for white space before it too took the rest of the
  // page for the image's data, and the pictures drawn after it for not drawn.
  for (; i < n - 1; i++) {
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x49) continue;
    if (i + 2 < n && !WHITE[bytes[i + 2]]) continue;
    let plain = true;
    for (let k = i + 2; k < Math.min(n, i + 12); k++) {
      if (bytes[k] > 0x7e || (bytes[k] < 0x20 && !WHITE[bytes[k]])) { plain = false; break; }
    }
    if (plain && contentFollows(bytes, i + 2)) return i + 2;
  }
  if (notes) notes.unclosed = true;
  return n;
}

/** The operators of page content: what can come after an inline image. */
const OPERATORS = new Set(('b B b* B* BDC BI BMC BT BX c cm CS cs d d0 d1 Do DP EMC ET EX f F f* G g gs h i j J K k l m M MP n q Q re RG '
  + 'rg ri s S SC sc SCN scn sh T* Tc Td TD Tf Tj TJ TL Tm Tr Ts Tw Tz v w W W* y \' "').split(' '));

/** How far after an inline image's EI the content is read to see that it is content. */
const AFTER_IMAGE = 200;

/**
 * Whether what stands at `from` reads as content again: operands, if any, then an operator. Image
 * data written in letters (ASCII85, hexadecimal) can hold "EI" at the end of a line, and what
 * follows it there is no operator (pdf.js tells them apart the same way; PDFBox asks for Q, EMC
 * or S). Content that ends there, or whose operands go on past the bytes looked at, counts.
 */
function contentFollows(bytes, from) {
  const end = Math.min(bytes.length, from + AFTER_IMAGE);
  const window = end === bytes.length ? bytes : bytes.subarray(0, end);
  let i = from;
  while (i < end) {
    const c = bytes[i];
    if (WHITE[c]) { i++; continue; }
    if (c === 0x25) {
      while (i < end && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
    } else if (c === 0x28) {
      i = stringEnd(window, i);
      if (i < 0) return true;
    } else if (c === 0x3c && bytes[i + 1] === 0x3c) {
      i += 2;
    } else if (c === 0x3c) {
      while (i < end && bytes[i] !== 0x3e) i++;
      i++;
    } else if (c === 0x2f) {
      i++;
      while (i < end && !WHITE[bytes[i]] && !DELIM[bytes[i]]) i++;
    } else if (c === 0x29 || c === 0x7b || c === 0x7d) {
      // A closing bracket without its string, braces: not content.
      return false;
    } else if (DELIM[c]) {
      i++;
    } else {
      let j = i;
      while (j < end && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
      const number = (c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e;
      if (!number) {
        // A word cut off by the end of what is looked at can't be told.
        if (j === end && end < bytes.length) return true;
        const word = latin1(bytes, i, j);
        if (word !== 'true' && word !== 'false' && word !== 'null') return OPERATORS.has(word);
      }
      i = j;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Images and forms pages draw (XObjectCleanup.kt)

const isImage = (ctx, stream) => isName(ctx, stream.dict.get(nm('Subtype')), 'Image');
const isForm = (ctx, stream) => isName(ctx, stream.dict.get(nm('Subtype')), 'Form');

/**
 * The entries of resources whose keys are names a PDF's maker chose (/Im1, /P, /Parent...), not
 * keys PDF gives a meaning: those of a list of images and forms, of patterns and so on, and the
 * glyphs of a Type 3 font.
 */
const NAME_LISTS = new Set(['XObject', 'Pattern', 'ExtGState', 'Font', 'Shading', 'ColorSpace', 'Properties', 'CharProcs'].map(nm));

/**
 * Whether `item`, an entry of /Properties, is a list of what marked content says of itself: not a
 * layer, nor what says which layers show (the app's XObjectCleanup.isPropertyList).
 */
export function isPropertyList(ctx, item) {
  return item instanceof PDFDict && !isName(ctx, item.get(nm('Type')), 'OCG') && !isName(ctx, item.get(nm('Type')), 'OCMD');
}

/**
 * Adds to `into` every image, form and (tiling) pattern stream reachable from `start`, not
 * following links up to pages (/Parent, /P). In a list of resources those two are names like any
 * other (a picture named /P): there they are followed. (The app's XObjectCleanup.collect skips
 * them there too, and so takes such a picture for one no page draws.)
 *
 * With `marks` (Redact PDF, as the app's collect has it since 4.1.0), every shading counts too (a
 * mesh is a drawing by itself), and every named list of what marked content says of itself (an
 * entry of /Properties: its text, or the metadata of a placed graphic), but a layer.
 */
export function collect(ctx, start, into, marks = false) {
  const seen = new Set();
  // The lists of names read whole, their /P and /Parent too.
  const whole = new Set();
  const pending = [];
  const first = resolve(ctx, start);
  if (first !== undefined) pending.push([first, false]);
  while (pending.length) {
    const [item, names] = pending.pop();
    // Met before as something else than a list of names: only what was passed over then is read.
    const again = seen.has(item);
    if (again && (!names || whole.has(item))) continue;
    seen.add(item);
    if (names) whole.add(item);
    if (!again && item instanceof PDFStream) {
      if (isImage(ctx, item) || isForm(ctx, item) || item.dict.has(nm('PatternType'))) into.add(item);
    }
    const dict = entriesHolder(item);
    if (marks && !again && dict?.has(nm('ShadingType'))) into.add(item);
    if (dict) {
      for (const [key, value] of dict.entries()) {
        const up = key === nm('Parent') || key === nm('P');
        if (up ? !names : again) continue;
        const v = resolve(ctx, value);
        if (marks && key === nm('Properties') && !names && v instanceof PDFDict) {
          for (const [, entry] of v.entries()) {
            const list = resolve(ctx, entry);
            if (isPropertyList(ctx, list)) into.add(list);
          }
        }
        if (v instanceof PDFDict || v instanceof PDFStream || v instanceof PDFArray) pending.push([v, NAME_LISTS.has(key)]);
      }
    } else if (!again && item instanceof PDFArray) {
      for (let i = 0; i < item.size(); i++) {
        const v = resolve(ctx, item.get(i));
        if (v instanceof PDFDict || v instanceof PDFStream || v instanceof PDFArray) pending.push([v, false]);
      }
    }
  }
  return into;
}

/** Forms nested deeper than this in each other are taken for unreadable content. */
const MAX_FORM_DEPTH = 50;

/**
 * Finds the images and forms a page's content draws, those inside forms included, and the patterns
 * it paints with and the soft masks of the graphics states it sets, with all they hold: those draw
 * content of their own, text too. Adds them to `drawn`. For what pages that go drew: all a pattern
 * or a soft mask holds counts, the more to empty if no page that stays names it (see usedBy).
 * Throws when the content can't be read.
 */
class DrawnXObjects {
  constructor(ctx, drawn) {
    this.ctx = ctx;
    this.drawn = drawn;
    // The patterns and graphics states already followed: a page may set the same one thousands of times.
    this.followed = new Set();
    // Each form is read once with each list of resources it is drawn with.
    this.forms = new Map();
  }

  processPage(page) {
    const resources = resourcesOf(this.ctx, page);
    this.process(pageContent(this.ctx, page), resources, 0);
  }

  process(bytes, resources, depth) {
    const ctx = this.ctx;
    const notes = {};
    scanContent(bytes, (op, operands) => {
      if (op === 'Do') {
        const name = operands[0];
        if (!(name instanceof PDFName)) return;
        const xobject = streamOf(ctx, dictOf(ctx, resources?.get(nm('XObject')))?.get(name));
        if (!xobject) return;
        this.drawn.add(xobject);
        if (!isForm(ctx, xobject)) return;
        const own = dictOf(ctx, xobject.dict.get(nm('Resources')));
        this.showForm(xobject, own ?? resources, depth + 1);
      } else if (op === 'scn' || op === 'SCN') {
        // A pattern is named last, after any colour it is painted in.
        this.follow(this.resource(resources, 'Pattern', operands[operands.length - 1]));
      } else if (op === 'gs') {
        this.follow(this.resource(resources, 'ExtGState', operands[0]));
      }
    }, notes);
    // An inline image or a list without its end: what it draws after that wasn't seen.
    if (notes.unclosed) throw new Error('Content cut short');
  }

  showForm(form, resources, depth) {
    if (depth > MAX_FORM_DEPTH) throw new Error('Forms nested too deeply');
    let done = this.forms.get(form);
    if (!done) this.forms.set(form, (done = new Set()));
    const key = resources ?? NO_RESOURCES;
    if (done.has(key)) return;
    done.add(key);
    this.process(decodeStream(this.ctx, form), resources, depth);
  }

  resource(resources, kind, name) {
    if (!(name instanceof PDFName)) return undefined;
    return resolve(this.ctx, dictOf(this.ctx, resources?.get(nm(kind)))?.get(name));
  }

  follow(resource) {
    if (resource === undefined || this.followed.has(resource)) return;
    this.followed.add(resource);
    collect(this.ctx, resource, this.drawn);
  }
}

const NO_RESOURCES = {};

/**
 * Adds to `into` the images, forms, patterns and soft masks `page` draws (see DrawnXObjects). If
 * its content can't be read, everything its resources list counts, so nothing it might have drawn
 * is missed.
 */
export function drawnBy(ctx, page, into) {
  const found = new Set();
  try {
    new DrawnXObjects(ctx, found).processPage(page);
    for (const x of found) into.add(x);
  } catch {
    collect(ctx, resourcesOf(ctx, page), into);
  }
  return into;
}

/**
 * Whether `page`'s resources list any of `xobjects`, also inside forms and the like: if not, it
 * can't draw them, and its content needn't be read. `known` keeps the answer for resources shared
 * by several pages.
 */
export function mayDraw(ctx, page, xobjects, known, marks = false) {
  const resources = resourcesOf(ctx, page);
  if (!resources) return false;
  if (!known.has(resources)) {
    let any = false;
    for (const x of collect(ctx, resources, new Set(), marks)) if (xobjects.has(x)) { any = true; break; }
    known.set(resources, any);
  }
  return known.get(resources);
}

/**
 * Adds to `into` every image, form and pattern `page` might draw: every one its content and its
 * annotations' looks name, in each list of resources they are drawn with, and the forms, pattern
 * cells, soft masks and Type 3 glyphs those draw, all of it read (see namedBy). Only what is named
 * of a list counts: a pattern, a soft mask, a Type 3 font or a look whose resources are the list
 * the page shares with others (as LibreOffice writes them) names what it draws, as the page does,
 * and the list's other pictures (those of pages that went) aren't counted for it. The fonts of the
 * looks of a field, or of a comment that says how its text is set (/DA), count whole: a viewer
 * draws such a look again with them (a value typed, /NeedAppearances), whatever it shows now. Of
 * a Type 3 font there, that is what every glyph of it draws, all of them read. If
 * the content can't be read with certainty, everything its resources list counts, and all its
 * looks hold. `reading` (a KeptReading) is shared by the pages of one clean-up, whose `into` is
 * the same for each.
 */
function usedBy(ctx, page, into, reading) {
  const reader = readNames(ctx, page, reading);
  const marks = reading?.marks ?? false;
  if (!reader) {
    collect(ctx, resourcesOf(ctx, page), into, marks);
    // Each look by itself: a state of a check box can be named /P, which isn't a link up there.
    for (const look of pageLooks(ctx, page)) collect(ctx, look, into, marks);
    return;
  }
  const resources = resourcesOf(ctx, page);
  const chain = resources ? [resources] : [];
  // Once a glyph can't be read, the reader is no longer trusted for this page (see KeptReading).
  let readable = true;
  for (const annotation of annotationsOf(ctx, page, new Set())) {
    if (!isName(ctx, annotation.get(nm('Subtype')), 'Widget') && !annotation.has(nm('DA'))) continue;
    for (const look of looksOf(ctx, annotation)) {
      const own = dictOf(ctx, look.dict.get(nm('Resources')));
      for (const [, value] of dictOf(ctx, own?.get(nm('Font')))?.entries() ?? []) {
        const font = dictOf(ctx, value);
        if (readable && font && isName(ctx, font.get(nm('Subtype')), 'Type3')) {
          try {
            reader.font(font, own ? [own, ...chain] : chain, 1);
            continue;
          } catch {
            readable = false;
            if (reading) reading.reader = null;
          }
        }
        collect(ctx, value, into, marks);
      }
    }
  }
  // What a stream read for a page before draws is in `into` already: the reader won't read it again.
  for (const x of reader.drawn) into.add(x);
  reader.drawn.clear();
}

/** The looks of `page`'s annotations (see looksOf). */
function pageLooks(ctx, page) {
  return [...annotationsOf(ctx, page, new Set())].flatMap((annotation) => looksOf(ctx, annotation));
}

/**
 * What the pages that stay of one clean-up are read with (see keptUses): whether a list of
 * resources several pages share reaches what may go, and one reader for all the pages, so that a
 * form, a pattern cell, a soft mask or a Type 3 glyph drawn with the same lists (LibreOffice's
 * pages share one list, which those name as their own) is read once, not again for each page.
 * After a page that can't be read to its end, the next starts with a new reader: what that page
 * left half read mustn't count as read.
 */
export class KeptReading {
  /** `marks`: shadings and what marked content says count too (see collect), for Redact PDF. */
  constructor({ marks = false } = {}) {
    this.reaches = new Map();
    this.reader = null;
    this.marks = marks;
  }
}

/**
 * Adds to `into` what `page` (one that stays) may still draw of `drawn` (see usedBy): its content
 * is read only where its resources or its annotations' looks reach one of them (see mayDraw).
 * `reading`: one KeptReading for all the pages of the clean-up, with the same `into`. For Redact
 * PDF too.
 */
export function keptUses(ctx, page, drawn, reading, into) {
  const reach = (look) => [...collect(ctx, look, new Set(), reading.marks)].some((x) => drawn.has(x));
  if (mayDraw(ctx, page, drawn, reading.reaches, reading.marks) || pageLooks(ctx, page).some(reach)) usedBy(ctx, page, into, reading);
}

/** The streams an annotation is drawn with: its appearances, in every state, and a button's icons. */
function looksOf(ctx, annotation) {
  const looks = [];
  const appearances = dictOf(ctx, annotation.get(nm('AP')));
  for (const key of ['N', 'R', 'D']) {
    const value = resolve(ctx, appearances?.get(nm(key)));
    if (value instanceof PDFStream) looks.push(value);
    else if (value instanceof PDFDict) {
      for (const [, state] of value.entries()) {
        const stream = streamOf(ctx, state);
        if (stream) looks.push(stream);
      }
    }
  }
  const more = dictOf(ctx, annotation.get(nm('MK')));
  for (const key of ['I', 'RI', 'IX']) {
    const stream = streamOf(ctx, more?.get(nm(key)));
    if (stream) looks.push(stream);
  }
  return looks;
}

/**
 * Empties, in place, each of `drawn` that none of `users` (the pages that stay, as page
 * dictionaries) nor the form's default resources might still draw. Only for objects that belong
 * to this document alone.
 */
export async function emptyUnused(doc, drawn, users, tick) {
  if (!drawn.size) return;
  const ctx = doc.context;
  const used = new Set();
  // Most pages' resources don't reach any of `drawn`, and their content needn't be read.
  const reading = new KeptReading();
  for (const page of users) {
    await tick();
    keptUses(ctx, page, drawn, reading, used);
  }
  collect(ctx, dictOf(ctx, catalogOf(doc).get(nm('AcroForm')))?.get(nm('DR')), used);
  // What an image drawn there needs to look as it does: its soft mask, its mask, its alternates.
  for (const x of [...used]) if (x instanceof PDFStream && isImage(ctx, x)) collect(ctx, x, used);
  for (const x of drawn) if (!used.has(x) && x instanceof PDFRawStream) empty(ctx, x);
}

/**
 * Adds to `into` what the glyphs of each Type 3 font in `resources`' list of fonts draw (for the
 * form's default resources, /DR: a field may be written in such a font; the app's
 * XObjectCleanup.formFonts, 4.1.0). Each glyph is read, with the font's own resources before
 * `resources`, so that of a list every page shares only what the glyphs name counts. A font whose
 * glyphs can't be read counts with all it reaches (see collect, with `marks`).
 */
export function formFonts(ctx, resources, into, marks = false) {
  const fonts = dictOf(ctx, dictOf(ctx, resources)?.get(nm('Font')));
  for (const [, value] of fonts?.entries() ?? []) {
    const font = dictOf(ctx, value);
    if (!font || !isName(ctx, font.get(nm('Subtype')), 'Type3')) continue;
    // A reader of its own for each font: one that failed half way mustn't be trusted for the next.
    const reader = new NamedResources(ctx);
    try {
      reader.font(font, [dictOf(ctx, resources)], 1);
      for (const x of reader.drawn) into.add(x);
    } catch {
      collect(ctx, font, into, marks);
    }
  }
  return into;
}

const IMAGE_KEEP = new Set(['Type', 'Subtype']);
const PATTERN_KEEP = new Set(['Type', 'PatternType', 'PaintType', 'TilingType', 'BBox', 'XStep', 'YStep', 'Matrix']);
const FORM_KEEP = new Set(['Type', 'Subtype', 'BBox', 'Matrix', 'FormType']);

/** Empties an image, form or pattern that only pages which have gone drew: a white pixel, or nothing to draw. */
function empty(ctx, stream) {
  const image = isImage(ctx, stream);
  const keep = image ? IMAGE_KEEP : stream.dict.has(nm('PatternType')) ? PATTERN_KEEP : FORM_KEEP;
  for (const key of stream.dict.keys()) if (!keep.has(key.decodeText())) stream.dict.delete(key);
  if (image) {
    stream.dict.set(nm('Width'), PDFNumber.of(1));
    stream.dict.set(nm('Height'), PDFNumber.of(1));
    stream.dict.set(nm('BitsPerComponent'), PDFNumber.of(8));
    stream.dict.set(nm('ColorSpace'), nm('DeviceGray'));
    stream.updateContents(new Uint8Array([0xff]));
  } else {
    stream.dict.set(nm('Resources'), PDFDict.withContext(ctx));
    stream.updateContents(new Uint8Array(0));
  }
}

/**
 * A copy of `resources` (a page's) whose list of images and forms keeps only those `page` draws,
 * for a page copied into another document: the others would go with it. The rest is shared.
 * `resources` itself if the page's content can't be read or it draws them all.
 */
export function drawnOnly(ctx, page, resources) {
  const xobjects = dictOf(ctx, resources.get(nm('XObject')));
  if (!xobjects) return resources;
  const drawn = new Set();
  try {
    new DrawnXObjects(ctx, drawn).processPage(page);
  } catch {
    return resources;
  }
  const kept = PDFDict.withContext(ctx);
  for (const [name, value] of xobjects.entries()) {
    if (drawn.has(resolve(ctx, value))) kept.set(name, value);
  }
  if (kept.keys().length === xobjects.keys().length) return resources;
  const copy = resources.clone(ctx);
  copy.set(nm('XObject'), kept);
  return copy;
}

// ---------------------------------------------------------------------------------------------
// What a page names of its resources, for the parts of a split. The app's drawnOnly (above) keeps
// of a page's list the images and forms it draws; a part still got every page's patterns and soft
// masks with the list, and the whole list again through a form that names it as its own. The app's
// XObjectCleanup does this too now (namedBy, namedOnly, narrowLists: 57943f0e, 0fcedc93).

/**
 * The kinds of resources of which a part of a split keeps only what its pages name. Not the
 * fonts, of which it still gets every one a list holds.
 */
export const NAMED_KINDS = ['XObject', 'Pattern', 'ExtGState'];

/** More content behind one page than this many streams is taken for unreadable. */
const MAX_NAMED_STREAMS = 20000;

/** The operators whose names NamedResources looks up. */
const NAMING = new Set(['Do', 'scn', 'SCN', 'gs', 'Tf', 'sh', 'BDC', 'DP']);

/**
 * Reads a page's content, and all the content that draws (forms, the cells of tiling patterns,
 * soft masks, the glyphs of Type 3 fonts), noting which names each list of resources is asked
 * for. A name is looked up in the list of the content that uses it, then in those of the content
 * it is drawn in, out to the page's: a form without the name in its own list takes the page's in
 * some viewers, and it must not go missing for them. Throws when content can't be read to its end.
 */
class NamedResources {
  constructor(ctx) {
    this.ctx = ctx;
    /** By list of resources: by kind, the names asked of it. Every list read with is in it. */
    this.named = new Map();
    /** Every stream named (an image, a form, a pattern) and every one read (those, soft masks, glyphs, looks). */
    this.drawn = new Set();
    // Each stream is read once with each chain of lists it is drawn with.
    this.done = new Map();
    this.ids = new Map();
    this.streams = 0;
  }

  kindsOf(resources) {
    let kinds = this.named.get(resources);
    if (!kinds) this.named.set(resources, (kinds = new Map()));
    return kinds;
  }

  /** What `name` is under `kind` in the first list of `chain` that has it: { resources, value }. */
  find(chain, kind, name) {
    for (const resources of chain) {
      const value = dictOf(this.ctx, resources.get(nm(kind)))?.get(name);
      if (value !== undefined) return { resources, value };
    }
    return undefined;
  }

  /** Notes that `name` is asked of the list that has it, and returns what it names there. */
  use(chain, kind, name) {
    const found = this.find(chain, kind, name);
    if (!found) return undefined;
    const kinds = this.kindsOf(found.resources);
    let names = kinds.get(kind);
    if (!names) kinds.set(kind, (names = new Set()));
    names.add(name);
    const value = resolve(this.ctx, found.value);
    if (value instanceof PDFStream) this.drawn.add(value);
    return value;
  }

  read(bytes, chain, depth) {
    const ctx = this.ctx;
    for (const resources of chain) this.kindsOf(resources);
    const notes = {};
    scanContent(bytes, (op, operands) => {
      if (!NAMING.has(op)) return;
      // Every name before the operator counts, should there be more than the one it takes.
      for (const name of operands) {
        if (!(name instanceof PDFName)) continue;
        if (op === 'sh') {
          // A shading and a named list of marked content count as drawn whatever they are:
          // neither is read further (the app's NamedResources, 4.1.0).
          this.mark(this.use(chain, 'Shading', name));
        } else if (op === 'BDC' || op === 'DP') {
          // The tag of marked content is a name too, and no resource: looked up all the same, it only keeps more.
          this.mark(this.use(chain, 'Properties', name));
        } else if (op === 'Do') {
          const xobject = streamOf(ctx, this.use(chain, 'XObject', name));
          if (xobject && isForm(ctx, xobject)) this.show(xobject, chain, depth + 1);
        } else if (op === 'gs') {
          this.state(dictOf(ctx, this.use(chain, 'ExtGState', name)), chain, depth);
        } else if (op === 'Tf') {
          // Noted too, though a part keeps every font for now: for the clean-up of fonts to come.
          this.font(dictOf(ctx, this.use(chain, 'Font', name)), chain, depth);
        } else {
          // A tiling pattern's cell is content; a shading pattern may set a graphics state.
          const pattern = this.use(chain, 'Pattern', name);
          // A shading pattern paints with its shading.
          this.mark(resolve(ctx, entriesHolder(pattern)?.get(nm('Shading'))));
          if (pattern instanceof PDFStream) this.show(pattern, chain, depth + 1);
          else if (pattern instanceof PDFDict) this.state(dictOf(ctx, pattern.get(nm('ExtGState'))), chain, depth);
        }
      }
    }, notes);
    if (notes.unclosed) throw new Error('Content cut short');
  }

  /** Notes a shading or a named list of marked content as drawn. */
  mark(value) {
    if (value instanceof PDFDict || value instanceof PDFStream) this.drawn.add(value);
  }

  /** Reads `stream`'s content, drawn with `own` resources (its own, if not given) before those of `chain`. */
  show(stream, chain, depth, own = dictOf(this.ctx, stream.dict.get(nm('Resources')))) {
    if (depth > MAX_FORM_DEPTH) throw new Error('Forms nested too deeply');
    this.drawn.add(stream);
    const inner = own && chain[0] !== own ? [own, ...chain.filter((resources) => resources !== own)] : chain;
    const key = inner.map((resources) => this.idOf(resources)).join(' ');
    let done = this.done.get(stream);
    if (!done) this.done.set(stream, (done = new Set()));
    if (done.has(key)) return;
    done.add(key);
    if (++this.streams > MAX_NAMED_STREAMS) throw new Error('Too much content');
    this.read(decodeStream(this.ctx, stream), inner, depth);
  }

  idOf(resources) {
    let id = this.ids.get(resources);
    if (id === undefined) this.ids.set(resources, (id = this.ids.size));
    return id;
  }

  /** A graphics state's soft mask is content too, and so are the glyphs of a Type 3 font it sets. */
  state(state, chain, depth) {
    if (!state) return;
    const group = streamOf(this.ctx, dictOf(this.ctx, state.get(nm('SMask')))?.get(nm('G')));
    if (group) this.show(group, chain, depth + 1);
    this.font(dictOf(this.ctx, arrayOf(this.ctx, state.get(nm('Font')))?.get(0)), chain, depth);
  }

  /** The glyphs of a Type 3 font: drawn with the font's resources, or without any with the page's. */
  font(font, chain, depth) {
    if (!font || !isName(this.ctx, font.get(nm('Subtype')), 'Type3')) return;
    const glyphs = dictOf(this.ctx, font.get(nm('CharProcs')));
    if (!glyphs) return;
    const own = dictOf(this.ctx, font.get(nm('Resources')));
    for (const [, value] of glyphs.entries()) {
      const glyph = streamOf(this.ctx, value);
      if (glyph) this.show(glyph, chain, depth + 1, own ?? null);
    }
  }
}

/**
 * What `page` asks of the lists of resources its content is drawn with: for each list (the page's
 * own or inherited one; those of the forms, pattern cells, soft masks and Type 3 glyphs it draws
 * and of its annotations' looks), the names used of its images and forms (XObject), its patterns
 * and its graphics states (ExtGState), as Map(list → Map(kind → Set(PDFName))). A list read with
 * of which nothing is asked is in it too, without names. The fonts it selects are noted as well,
 * under 'Font'.
 *
 * Null when the content can't be read with certainty (it can't be decoded, an inline image or a
 * list in it has no end, forms nest too deeply): nothing may then be left out of what it lists.
 */
export function namedBy(ctx, page) {
  return readNames(ctx, page)?.named ?? null;
}

/**
 * `page`'s content and its annotations' looks, read (see NamedResources); null if not with
 * certainty (see namedBy). With `reading` (a KeptReading), by the reader the pages before used.
 */
function readNames(ctx, page, reading) {
  const reader = reading ? (reading.reader ??= new NamedResources(ctx)) : new NamedResources(ctx);
  reader.streams = 0;
  const resources = resourcesOf(ctx, page);
  const chain = resources ? [resources] : [];
  try {
    reader.read(pageContent(ctx, page), chain, 0);
    // PDFBox draws an annotation's look that has no resources of its own with the page's.
    for (const look of pageLooks(ctx, page)) reader.show(look, chain, 1);
  } catch {
    if (reading) reading.reader = null;
    return null;
  }
  return reader;
}

/**
 * A copy of `resources` (a list of resources) that keeps, of its images and forms, its patterns
 * and its graphics states, only the entries `named` has (Map(kind → Set(PDFName)): what namedBy
 * gives for the list; none of them without it). The others would bring other pages' pictures,
 * pattern cells and soft masks into a part of a split. Everything else in the list is shared with
 * it; `resources` itself when nothing has to go.
 */
export function namedOnly(ctx, resources, named) {
  let copy = resources;
  for (const kind of NAMED_KINDS) {
    const list = dictOf(ctx, resources.get(nm(kind)));
    if (!list) continue;
    const wanted = named?.get(kind);
    const kept = PDFDict.withContext(ctx);
    for (const [name, value] of list.entries()) {
      if (wanted?.has(name)) kept.set(name, value);
    }
    if (kept.keys().length === list.keys().length) continue;
    if (copy === resources) copy = resources.clone(ctx);
    copy.set(nm(kind), kept);
  }
  return copy;
}

// ---------------------------------------------------------------------------------------------
// Pages that have gone (PageCleanup.kt)

/**
 * Cuts every link to `removed` pages (page dictionaries) that are no longer in `doc`'s page tree:
 * their form fields go, bookmarks to them go (unless they hold bookmarks to pages that stay), so do
 * their tags and the pictures and forms only they drew, and any other reference to them or their
 * annotations, such as a link's destination, is emptied. A static XFA form goes too: it would keep
 * the fields' values. So do the article threads that ran only over them, and what else names a
 * field that went (a button that clears or sends it). `tick` is awaited now and then (see ticker).
 *
 * `fonts(nodes, going)`, if given, makes the fonts forget what only the pages gone showed
 * (organize.js hands in engine/redact/fonts.js's forgetFonts: every tool loads this file to open
 * a PDF, and needn't load that too). It is awaited first, with the pages that stay followed by
 * those gone (`nodes`) and the places of those gone among them (`going`): their content, their
 * resources (through /Parent, which taking them out of the page tree leaves as it was) and their
 * annotations are still there to read, and nothing they draw has been emptied yet.
 */
export async function dropRemovedPages(doc, removed, tick, { fonts } = {}) {
  const ctx = doc.context;
  const pages = readPages(doc).pages;
  const kept = new Set(pages.map((p) => p.dict));
  const gone = new Set(removed.filter((page) => !kept.has(page)));
  if (!gone.size) return;
  if (fonts) {
    const nodes = [...pages.map((p) => p.dict), ...gone];
    await fonts(nodes, new Set(nodes.map((_, i) => i).filter((i) => i >= pages.length)));
    await tick();
  }
  // Their annotations go too (unless a page that stays shows them as well): a reply to a comment,
  // or the tags of an accessible PDF, can still point at them.
  const keptAnnotations = new Set();
  for (const page of kept) annotationsOf(ctx, page, keptAnnotations);
  const goneAnnotations = new Set();
  for (const page of gone) annotationsOf(ctx, page, goneAnnotations);
  for (const a of keptAnnotations) goneAnnotations.delete(a);

  const goneFields = pruneForm(doc, goneAnnotations, keptAnnotations);
  await pruneOutline(doc, pages, gone, tick);
  // Pictures they alone drew go too, though pages that stay may still list them.
  const drawn = new Set();
  for (const page of gone) {
    await tick();
    drawnBy(ctx, page, drawn);
  }
  await emptyUnused(doc, drawn, pages.map((p) => p.dict), tick);
  const goneTags = pruneTags(doc, gone, goneAnnotations);
  const goneThreads = pruneThreads(doc, gone);
  const cut = new Set([...gone, ...goneAnnotations, ...goneTags, ...goneFields, ...goneThreads]);
  await cutReferences(ctx, [ctx.trailerInfo.Root, ctx.trailerInfo.Info], (d) => cut.has(d), tick);
}

/**
 * Form fields whose widgets were all on removed pages go, so their values don't stay behind.
 * Returns the fields that went and were not widgets themselves (a group of radio buttons, a field
 * shown in two places): out of the form's list, they could still be reached through what names
 * them elsewhere, such as the list of fields a button clears, sends or hides, and so stay in the
 * file with their values. The caller cuts those references. (The app leaves them.)
 */
function pruneForm(doc, widgets, keptWidgets) {
  const ctx = doc.context;
  const dropped = new Set();
  const form = dictOf(ctx, catalogOf(doc).get(nm('AcroForm')));
  if (!form) return dropped;
  const fields = arrayOf(ctx, form.get(nm('Fields')));
  // Asked before any field goes: a form whose fields all went with their pages had fields.
  const hadFields = !!fields && fields.size() > 0;
  if (fields && widgets.size) pruneFields(ctx, fields, widgets, 0, dropped);
  // A widget that stays may name as its parent a field that doesn't list it: neither that field
  // nor those above it are cut from it.
  for (const widget of dropped.size ? keptWidgets : []) {
    let field = widget;
    for (let depth = 0; field && depth <= MAX_DEPTH; depth++) {
      dropped.delete(field);
      field = dictOf(ctx, field.get(nm('Parent')));
    }
  }
  // A static XFA form holds every field's value again, those of the pages gone too: it goes when
  // pages go, also (and above all) when every field went with them. A form drawn by XFA alone had
  // no fields to begin with, and stays. (The app keeps a static XFA form through all of this.)
  if (form.has(nm('XFA')) && hadFields) {
    form.delete(nm('XFA'));
    catalogOf(doc).delete(nm('NeedsRendering'));
  }
  // The calculation order lists fields too; one that has gone mustn't stay in it.
  const order = arrayOf(ctx, form.get(nm('CO')));
  if (!order) return dropped;
  const remaining = new Set();
  if (fields) collectFields(ctx, fields, remaining, 0);
  for (let i = order.size() - 1; i >= 0; i--) {
    if (!remaining.has(resolve(ctx, order.get(i)))) order.remove(i);
  }
  return dropped;
}

function pruneFields(ctx, kids, widgets, depth, dropped) {
  if (depth > MAX_DEPTH) return;
  for (let i = kids.size() - 1; i >= 0; i--) {
    const kid = dictOf(ctx, kids.get(i));
    if (!kid) continue;
    // A widget on a removed page, or a field that is its own widget there.
    if (widgets.has(kid)) {
      kids.remove(i);
      continue;
    }
    const grandKids = arrayOf(ctx, kid.get(nm('Kids')));
    if (!grandKids || grandKids.size() === 0) continue;
    pruneFields(ctx, grandKids, widgets, depth + 1, dropped);
    // A field left with no widgets and no fields under it has gone with its pages.
    if (grandKids.size() === 0) {
      kids.remove(i);
      dropped.add(kid);
    }
  }
}

/**
 * Article threads (/Threads) whose beads were all on removed pages go, with the title and author
 * they give the article. Returns them, so that a link that opens one is cut from it too. A thread
 * with a bead on a page that stays is left as it is. (The app leaves them all.)
 */
function pruneThreads(doc, gone) {
  const ctx = doc.context;
  const dropped = new Set();
  const catalog = catalogOf(doc);
  const threads = arrayOf(ctx, catalog.get(nm('Threads')));
  if (!threads) return dropped;
  for (let i = threads.size() - 1; i >= 0; i--) {
    const thread = dictOf(ctx, threads.get(i));
    // Its beads are a ring, each naming the next: read once round.
    const seen = new Set();
    let bead = dictOf(ctx, thread?.get(nm('F')));
    let allGone = !!bead;
    while (bead && !seen.has(bead)) {
      seen.add(bead);
      // A bead that doesn't say which page it is on can't be said to have gone.
      if (!gone.has(dictOf(ctx, bead.get(nm('P'))))) {
        allGone = false;
        break;
      }
      bead = dictOf(ctx, bead.get(nm('N')));
    }
    if (!allGone) continue;
    threads.remove(i);
    dropped.add(thread);
  }
  if (dropped.size && threads.size() === 0) catalog.delete(nm('Threads'));
  return dropped;
}

export function collectFields(ctx, kids, into, depth) {
  if (depth > MAX_DEPTH) return into;
  for (let i = 0; i < kids.size(); i++) {
    const kid = dictOf(ctx, kids.get(i));
    if (!kid || into.has(kid)) continue;
    into.add(kid);
    const grandKids = arrayOf(ctx, kid.get(nm('Kids')));
    if (grandKids) collectFields(ctx, grandKids, into, depth + 1);
  }
  return into;
}

/**
 * Bookmarks that lead only to removed pages go; the /Count of each is then put right. Each bookmark
 * is read once: in a damaged outline, the bookmarks under one can lead back to those above it.
 */
async function pruneOutline(doc, pages, gone, tick) {
  const ctx = doc.context;
  const root = dictOf(ctx, catalogOf(doc).get(nm('Outlines')));
  if (!root) return;
  await pruneBookmarks(doc, pages, root, gone, new Set([root]), tick, 0);
  recountOutline(ctx, root);
}

async function pruneBookmarks(doc, pages, parent, gone, seen, tick, depth) {
  if (depth > MAX_DEPTH) return;
  const ctx = doc.context;
  let item = dictOf(ctx, parent.get(nm('First')));
  while (item && !seen.has(item)) {
    seen.add(item);
    await tick();
    const next = dictOf(ctx, item.get(nm('Next')));
    const heldSome = !!dictOf(ctx, item.get(nm('First')));
    await pruneBookmarks(doc, pages, item, gone, seen, tick, depth + 1);
    let target;
    try {
      target = destinationPage(doc, pages, destinationOf(ctx, item));
    } catch {
      target = undefined;
    }
    const holdsNone = !dictOf(ctx, item.get(nm('First')));
    // A heading that leads nowhere itself and only held bookmarks, all gone now, names what the
    // removed pages were about: it goes with them. (The app's pruneBookmarks leaves it.)
    const emptied = heldSome && holdsNone && !item.has(nm('Dest')) && !item.has(nm('A')) && !item.has(nm('SE'));
    if (holdsNone && ((target && gone.has(target)) || emptied)) unlink(ctx, parent, item);
    item = next;
  }
}

/** Takes `item` out of `parent`'s list of bookmarks. Raw entries are moved, so references stay references. */
function unlink(ctx, parent, item) {
  const prev = item.get(nm('Prev'));
  const next = item.get(nm('Next'));
  const prevItem = dictOf(ctx, prev);
  const nextItem = dictOf(ctx, next);
  setOrRemove(prevItem ?? parent, prevItem ? 'Next' : 'First', next);
  setOrRemove(nextItem ?? parent, nextItem ? 'Prev' : 'Last', prev);
}

function setOrRemove(dict, key, value) {
  if (value === undefined || value === PDFNull) dict.delete(nm(key));
  else dict.set(nm(key), value);
}

/**
 * Sets the /Count of the outline at `root` and of each bookmark from those left: an open bookmark
 * counts those shown under it, a closed one the negative of that; the root counts every bookmark shown.
 */
export function recountOutline(ctx, root) {
  recount(ctx, root, true, new Set([root]), 0);
}

function recount(ctx, node, isRoot, seen, depth) {
  let shown = 0;
  let item = dictOf(ctx, node.get(nm('First')));
  while (item && depth <= MAX_DEPTH && !seen.has(item)) {
    seen.add(item);
    recount(ctx, item, false, seen, depth + 1);
    shown += 1 + Math.max(0, numberOf(ctx, item.get(nm('Count'))) ?? 0);
    item = dictOf(ctx, item.get(nm('Next')));
  }
  if (isRoot) node.set(nm('Count'), PDFNumber.of(shown));
  else if (shown === 0) node.delete(nm('Count'));
  else node.set(nm('Count'), PDFNumber.of((numberOf(ctx, node.get(nm('Count'))) ?? 0) > 0 ? shown : -shown));
}

/**
 * Takes out of the tags (the structure tree of an accessible PDF) the elements whose content was all
 * on `gone` pages or in `goneAnnotations`, with their alternate text, ActualText, titles and
 * expansions, which can repeat what the pages said. Returns them, so that references to them from
 * elsewhere (the parent tree) are cut too. Elements with content on pages that stay are kept.
 */
function pruneTags(doc, gone, goneAnnotations) {
  const ctx = doc.context;
  const root = dictOf(ctx, catalogOf(doc).get(nm('StructTreeRoot')));
  const dropped = new Set();
  if (!root) return dropped;
  const seen = new Set();

  // Removes `element`'s kids that were on gone pages: marked content (by number, or by a reference
  // saying which page), objects such as annotations, and elements left with nothing. Returns
  // whether `element` goes too. Its content is on `page` unless it or an item says otherwise.
  const prune = (element, page, depth) => {
    if (depth > MAX_DEPTH || seen.has(element)) return false;
    seen.add(element);
    const on = dictOf(ctx, element.get(nm('Pg'))) ?? page;
    const goes = (kid) => {
      if (kid instanceof PDFNumber) return gone.has(on);
      if (!(kid instanceof PDFDict)) return false;
      const type = nameOf(ctx, kid.get(nm('Type')));
      if (type === nm('MCR') || type === nm('OBJR')) {
        return gone.has(dictOf(ctx, kid.get(nm('Pg'))) ?? on) || goneAnnotations.has(dictOf(ctx, kid.get(nm('Obj'))));
      }
      const goesToo = prune(kid, on, depth + 1);
      if (goesToo) dropped.add(kid);
      return goesToo;
    };
    const isRoot = element === root;
    const kids = resolve(ctx, element.get(nm('K')));
    if (kids === undefined || kids === PDFNull) return !isRoot && gone.has(on);
    if (kids instanceof PDFArray) {
      if (kids.size() === 0) return !isRoot && gone.has(on);
      for (let i = kids.size() - 1; i >= 0; i--) if (goes(resolve(ctx, kids.get(i)))) kids.remove(i);
      return !isRoot && kids.size() === 0;
    }
    const single = goes(kids);
    if (single) element.delete(nm('K'));
    return single && !isRoot;
  };
  prune(root, undefined, 0);
  // The index of elements by their /ID, and the parent tree's entries for single elements (an
  // annotation's tag), lose those that went, rather than keep their keys with nothing.
  if (dropped.size) {
    for (const [tree, entries] of [['IDTree', 'Names'], ['ParentTree', 'Nums']]) {
      const node = dictOf(ctx, root.get(nm(tree)));
      if (node && pruneEntries(ctx, node, entries, dropped, new Set(), 0)) root.delete(nm(tree));
    }
  }
  return dropped;
}

/**
 * Takes out of the name or number tree at `node` (its pairs listed under `entries`) those whose value
 * is one of `dropped`, and puts its limits right. Returns whether `node` is left empty.
 */
function pruneEntries(ctx, node, entries, dropped, seen, depth) {
  if (depth > MAX_DEPTH || seen.has(node)) return false;
  seen.add(node);
  let isEmpty = true;
  let first;
  let last;
  const pairs = arrayOf(ctx, node.get(nm(entries)));
  if (pairs) {
    for (let pair = Math.floor(pairs.size() / 2) - 1; pair >= 0; pair--) {
      if (dropped.has(resolve(ctx, pairs.get(2 * pair + 1)))) {
        pairs.remove(2 * pair + 1);
        pairs.remove(2 * pair);
      }
    }
    if (pairs.size() >= 2) {
      isEmpty = false;
      first = pairs.get(0);
      last = pairs.get(Math.floor(pairs.size() / 2) * 2 - 2);
    }
  }
  const kids = arrayOf(ctx, node.get(nm('Kids')));
  if (kids) {
    for (let i = kids.size() - 1; i >= 0; i--) {
      const kid = dictOf(ctx, kids.get(i));
      if (kid && pruneEntries(ctx, kid, entries, dropped, seen, depth + 1)) kids.remove(i);
    }
    if (kids.size() > 0) {
      isEmpty = false;
      const limit = (kid, end) => arrayOf(ctx, dictOf(ctx, kid)?.get(nm('Limits')))?.get(end);
      first = first ?? limit(kids.get(0), 0);
      last = limit(kids.get(kids.size() - 1), 1) ?? last;
    }
  }
  // Nodes but the root say which keys they hold.
  if (arrayOf(ctx, node.get(nm('Limits'))) && first !== undefined && last !== undefined) {
    const limits = PDFArray.withContext(ctx);
    limits.push(first);
    limits.push(last);
    node.set(nm('Limits'), limits);
  }
  return isEmpty;
}

/**
 * Walks everything that can be reached from `starts` and empties each reference to what has `gone`
 * (pages, annotations, form fields, tags): a dictionary entry is removed, an array entry becomes
 * null. They aren't entered, so nothing reached only through them is saved.
 */
export async function cutReferences(ctx, starts, gone, tick) {
  const seen = new Set();
  const pending = [];
  for (const start of starts) {
    const value = resolve(ctx, start);
    if (value !== undefined) pending.push(value);
  }
  let visited = 0;
  while (pending.length) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    if (++visited % 2000 === 0) await tick();
    const dict = entriesHolder(current);
    if (dict) {
      for (const [key, raw] of dict.entries()) {
        const value = resolve(ctx, raw);
        if (value instanceof PDFDict) {
          if (gone(value)) dict.delete(key);
          else pending.push(value);
        } else if (value instanceof PDFArray || value instanceof PDFStream) pending.push(value);
      }
    } else if (current instanceof PDFArray) {
      for (let i = 0; i < current.size(); i++) {
        const value = resolve(ctx, current.get(i));
        if (value instanceof PDFDict) {
          if (gone(value)) current.set(i, PDFNull);
          else pending.push(value);
        } else if (value instanceof PDFArray || value instanceof PDFStream) pending.push(value);
      }
    }
  }
}

/**
 * The form fields and widgets that hang under the same fields as the widgets in `kept` but hold
 * none of them, with all they hold: in a form whose fields nest, the fields of other pages.
 */
export function fieldsElsewhere(ctx, kept) {
  // The fields the widgets kept belong to, up to the top.
  const owners = new Set();
  for (const annotation of kept) {
    if (!isName(ctx, annotation.get(nm('Subtype')), 'Widget')) continue;
    let field = dictOf(ctx, annotation.get(nm('Parent')));
    let depth = 0;
    while (field && depth++ <= MAX_DEPTH && !owners.has(field)) {
      owners.add(field);
      field = dictOf(ctx, field.get(nm('Parent')));
    }
  }
  const others = new Set();
  const pending = [...owners].map((owner) => [owner, 0]);
  while (pending.length) {
    const [field, depth] = pending.pop();
    if (depth > MAX_DEPTH) continue;
    const kids = arrayOf(ctx, field.get(nm('Kids')));
    for (let i = 0; kids && i < kids.size(); i++) {
      const kid = dictOf(ctx, kids.get(i));
      if (kid && !owners.has(kid) && !kept.has(kid) && !others.has(kid)) {
        others.add(kid);
        pending.push([kid, depth + 1]);
      }
    }
  }
  return { owners, others };
}
