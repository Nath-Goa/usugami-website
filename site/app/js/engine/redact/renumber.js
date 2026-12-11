// Fonts that number their letters by first use, numbered again (the app's FontRenumbering.kt,
// 4.1.0, ported whole). LibreOffice and cairo give a font's letters their codes 1, 2, 3 in the
// order the document first shows them, and put the glyphs in the program in that order too (cairo
// keeps a letter's own code, and orders its glyphs and the entries of its /ToUnicode map so). A
// page that stays keeps its codes when a redacted page goes, and a page that shows J as code 6, o
// as 7, h as 8 and n as 9 says that the redacted page began with five letters and then "John". So
// the font such a page shares with a redacted one is written again after fonts.js has made it
// forget what only the redacted pages showed: its codes, its glyphs and everything in the file
// ordered by them, in an order that depends only on what is left (reordering.js), and the strings
// the pages that stay show with it to match. They then look and copy out as before, with other
// bytes.
//
// The kinds of font known are the rows of kinds.js's SHAPES, each by its shape, each with its ways
// of being written again here (KINDS), and each only where it is understood beyond doubt (a
// further kind is a row more there and its ways here):
// - SIMPLE, LibreOffice's TrueType fonts: one byte a code, no /Encoding, a program that finds each
//   code's glyph in its one (1, 0) table. Codes, widths, /ToUnicode, glyphs and strings are
//   written again.
// - COMPOSITE, cairo's Type0 fonts (and pdf-lib's): two bytes a code, each code its glyph's number
//   (Identity-H, no /CIDToGIDMap). Codes, /W, /ToUnicode, glyphs and strings.
// - NAMED, cairo's fonts that name their letters (WinAnsi): the codes are the letters' own and
//   stay, as do the pages; the glyphs, the program's tables and /ToUnicode are written again.
// Type 1, CFF and Type 3 fonts, and any other shape, stay as they are, and are counted as telling.
//
// All or nothing, font by font: everything is made in memory and checked before one step puts it
// all in place. The app has PDFBox read each new font as it read the old one, code by code; here
// fonts.js's own readers (widths, maps, the glyph each code leads to) and a reader of glyph
// outlines written apart from reordering.js stand in for it. Each new content stream reads as the
// old one but for the strings written again. Whatever isn't understood beyond doubt leaves the
// font as it is: a string that isn't sure to be read as these bytes by every viewer, a form that
// may be drawn with another font of the same name, word spacing (it widens code 32, whichever
// letter that becomes), something that could show the font's codes and wasn't read, a font a form
// field may be drawn with, an inline image, a Q with nothing saved, a Type 3 glyph, a pattern or a
// soft mask that shows its text.
//
// Nothing is kept between two calls: every state is made for one document. Redact PDF loads this
// file (and reordering.js, tokens.js and sha256.js with it) only for a PDF with a font of a kind
// of kinds.js; fonts.js reads with what it is handed (see its forgetFonts).
import * as reordering from './reordering.js';
import { each as eachToken, read as readTokens } from './tokens.js';
import { Kind, SHAPES, shapeOf, PROGRAM_KEYS, integer, descriptorOf, descendantOf } from './kinds.js';
import { Sha256 } from './sha256.js';
import { Name, Str } from './content.js';
import {
  N, get, getDict, getName, resolve, items, streamBytes, nameOf, inherited,
  PDFDict, PDFArray, PDFStream, PDFRawStream, PDFName, PDFNumber,
} from './objects.js';
import { inflateSync, zlibSync } from '../../lib/fflate.js';
import {
  OTHER, Met, codeBytes, walk, fixedPitch, meanOf, differencesOf, dictionaryWidth, cmapPairs, simpleGlyphs, namedGlyphs, mapLetters,
} from './fonts.js';
import { STANDARD, MAC_ROMAN, WIN_ANSI, glyphToUnicode } from '../flatten/encodings.js';

export { Kind, shapeOf };

/** What the tick threw (a cancel), to be thrown again as it was. */
export class Stopped extends Error {
  constructor(cause) {
    super('Stopped');
    this.cause = cause;
  }
}

/** How many points of a font's glyphs `verified` compares at most: a font of 3000 letters of 300 points each is 900,000. */
const POINTS = 2 ** 21;

/**
 * How hard the content streams written again are packed (fflate's level): a page of text packs
 * at 3 to about 6 % more than at 6, pdf-lib's, in half the time, and a long document has a
 * stream for each page. A font's program and map are packed as pdf-lib packs them.
 */
const CONTENT_LEVEL = 3;

/** The entries that say how a stream's bytes are written. */
const WRITTEN = new Set(['Length', 'Filter', 'DecodeParms', 'F', 'FFilter', 'FDecodeParms', 'DL', 'Length1']);

/** The hexadecimal digits in capitals, as bytes. */
const HEX = Uint8Array.from('0123456789ABCDEF', (c) => c.charCodeAt(0));

// ---- Small readers ----

/** A list of numbers, each as it is (PDFNumber); null when it is anything else. */
function numbers(ctx, value) {
  if (!(value instanceof PDFArray)) return null;
  const out = [];
  for (let i = 0; i < value.size(); i++) {
    const item = resolve(ctx, value.get(i));
    if (!(item instanceof PDFNumber)) return null;
    out.push(item);
  }
  return out;
}

/** A composite font's /W as CID → width (PDFNumber), the entry given last counting; null when it isn't as the format has it. */
function cidWidths(ctx, value) {
  const out = new Map();
  if (value === undefined) return out;
  if (!(value instanceof PDFArray)) return null;
  const list = items(ctx, value);
  for (let i = 0; i < list.length;) {
    const first = integer(list[i]);
    if (first === null || first < 0 || i + 1 >= list.length) return null;
    const next = list[i + 1];
    if (next instanceof PDFArray) {
      if (first + next.size() > 0x10000) return null;
      const widths = items(ctx, next);
      for (let k = 0; k < widths.length; k++) {
        if (!(widths[k] instanceof PDFNumber)) return null;
        out.set(first + k, widths[k]);
      }
      i += 2;
    } else {
      const last = integer(next);
      if (last === null || last < first || last > 0xFFFF || i + 2 >= list.length) return null;
      const width = list[i + 2];
      if (!(width instanceof PDFNumber)) return null;
      for (let cid = first; cid <= last; cid++) out.set(cid, width);
      i += 3;
    }
  }
  return out;
}

const latin1 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return text;
};

const latin1Bytes = (text) => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xFF;
  return out;
};

/** A number as it is written in the file: what a width's record is by. */
const written = (number) => latin1Bytes(number.toString());

const sameBytes = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** The codes of a Set, rising. */
const sorted = (set) => [...set].sort((a, b) => a - b);

/** One more than the highest of `codes` (BitSet.length()); 0 for none. */
const lengthOf = (codes) => codes.reduce((most, code) => Math.max(most, code + 1), 0);

// ---- The kinds ----

/**
 * The rows of kinds.js's SHAPES (what each kind is, which fonts are watched, which wanted), each
 * with how it is written again: `shape`, its codes, widths and glyphs in their new order; `glyphs`,
 * the reader of the glyph each code leads to that `verified` checks the new font with.
 */
const WAYS = {
  [Kind.SIMPLE]: { shape: shapeSimple, glyphs: simpleGlyphReader },
  [Kind.COMPOSITE]: { shape: shapeComposite, glyphs: () => (code) => code },
  [Kind.NAMED]: { shape: shapeNamed, glyphs: namedGlyphReader },
};
const KINDS = SHAPES.map((row) => ({ ...row, ...WAYS[row.kind] }));

/** `font`'s kind (its row of KINDS) by the shape of its dictionaries, or null. */
export function kindOf(ctx, font) {
  const shape = shapeOf(ctx, font);
  return shape && KINDS.find((row) => row.kind === shape.kind);
}

/** Whether the strings shown with `font` are to be noted while the pages that stay are read: a font whose codes may be written again. */
export function watched(ctx, font) {
  return shapeOf(ctx, font)?.watched === true;
}

// ---- Noting the strings, while the pages that stay are read ----

const EMPTY = new Sha256().digest();

/** Writes `value` (a 32-bit number) zigzagged, seven bits a byte, into `row` at `size`; gives where it ends. */
function written7(row, size, value) {
  let v = ((value << 1) ^ (value >> 31)) >>> 0;
  while (v >= 0x80) {
    row[size++] = (v & 0x7F) | 0x80;
    v >>>= 7;
  }
  row[size++] = v;
  return size;
}

/**
 * For each part of a run, a SHA-256 of where the strings shown with a watched font are written in
 * it, and with which font. A page of text has thousands of strings, so each string's numbers are
 * gathered in a row as they come, and hashed once the part is read: how far it starts from where
 * the one before ended, how long it is and its font's number, each zigzagged and written in seven
 * bits a byte (the high bit: more follows). The row gives back every string's numbers, so two
 * rows, and their digests, are the same only where the strings are (the app hashes the three
 * numbers in four bytes each; only digests made here are compared).
 */
class PartDigests {
  constructor(parts) {
    this.rows = new Array(parts).fill(null);
    this.sizes = new Int32Array(parts);
    this.ends = new Int32Array(parts);
    this.results = new Array(parts).fill(null);
  }

  add(part, from, to, font) {
    let row = this.rows[part];
    let size = this.sizes[part];
    // Three numbers of at most five bytes each.
    if (!row) {
      this.rows[part] = row = new Uint8Array(256);
    } else if (size + 15 > row.length) {
      const more = new Uint8Array(row.length * 2);
      more.set(row);
      this.rows[part] = row = more;
    }
    size = written7(row, written7(row, written7(row, size, from - this.ends[part]), to - from), font);
    this.sizes[part] = size;
    this.ends[part] = to;
  }

  /** The digest of part `part`, once all is added; the same each time asked. */
  result(part) {
    if (!this.results[part]) {
      const row = this.rows[part];
      this.results[part] = row ? new Sha256().update(row, 0, this.sizes[part]).digest() : EMPTY;
      this.rows[part] = null;
    }
    return this.results[part];
  }
}

/**
 * Notes, while the pages that stay are read, where the strings shown with the `watched` fonts are
 * and whether each can be written again beyond doubt; a font it can't be for goes in `failed`. A
 * string must be one every viewer reads as these bytes (tokens.js's `sure`), whole in one content
 * stream that is plainly compressed or not at all, a whole number of codes, on a page or in a form
 * or look whose resources are clear, in a run without an inline image. Each content stream, run
 * once for each font and resources it is drawn with, must give the same digest of where those
 * strings are and with which font each time (an empty run too): otherwise a form is drawn with
 * fonts named the same, and can't be written for one. Word spacing other than 0, or a Q with
 * nothing saved, anywhere, stops it all (`stopped`). fonts.js's Reading tells it what it reads.
 */
export class Checking {
  constructor(ctx, watchedFonts) {
    this.ctx = ctx;
    this.watched = watchedFonts;
    this.failed = new Set();
    this.stopped = false;
    /** Every content stream run → { digest of its first run, the watched fonts shown in it and in that whole run, what it was read as }. */
    this.notes = new Map();
    this.ids = new Map();
    this.runs = [];
    /** Each content stream → whether it is plain; each watched font → its bytes a code: asked for each string. */
    this.plains = new Map();
    this.sizes = new Map();
  }

  /** Whether `stream` is decoded as every viewer decodes it (see plain), asked once a stream. */
  plain(stream) {
    let is = this.plains.get(stream);
    if (is === undefined) this.plains.set(stream, is = plain(this.ctx, stream));
    return is;
  }

  /** A run's operators, each string with its place (fonts.js's Reading reads what is watched so). */
  tokens(bytes) {
    return readTokens(bytes);
  }

  /** A number for `font`, the same for the whole reading. */
  idOf(font) {
    let id = this.ids.get(font);
    if (id === undefined) this.ids.set(font, id = this.ids.size);
    return id;
  }

  began(source) {
    const parts = source.origin.parts.length;
    this.runs.push({ source, digests: new PartDigests(parts), fonts: new Set(), partFonts: Array.from({ length: parts }, () => new Set()), image: false });
  }

  /** `string` is shown with `font` (the one set: a font's dictionary, null for none) in the run begun last. */
  shown(font, string) {
    if (!(font instanceof PDFDict) || !this.watched.has(font)) return;
    const run = this.runs[this.runs.length - 1];
    if (!run) return;
    const { source } = run;
    run.fonts.add(font);
    const part = source.partOf(string);
    let size = this.sizes.get(font);
    if (size === undefined) this.sizes.set(font, size = codeBytes(font));
    if (part < 0 || !string.sure || !size || string.bytes.length % size || source.origin.kind === OTHER || source.origin.inherits || !this.plain(source.origin.parts[part])) {
      this.failed.add(font);
    }
    const at = part >= 0 ? part : source.partStarting(string.from);
    if (at < 0) return;
    run.digests.add(at, string.from - source.starts[at], string.to - source.starts[at], this.idOf(font));
    run.partFonts[at].add(font);
  }

  /** `what` is met in the run begun last: an inline image, word spacing other than 0, or a Q with nothing saved. */
  met(what) {
    if (what === Met.IMAGE) {
      const run = this.runs[this.runs.length - 1];
      if (run) run.image = true;
    } else {
      this.stopped = true;
    }
  }

  ran(source) {
    const run = this.runs.pop();
    if (run.image) for (const font of run.fonts) this.failed.add(font);
    source.origin.parts.forEach((part, i) => {
      const digest = run.digests.result(i);
      const was = this.notes.get(part);
      if (!was) {
        // With strings to write again: how long it is decoded, and the Adler-32 of that, which the
        // stream's own must be where it is read again from its bytes alone (see rewritten).
        const fonts = run.partFonts[i];
        const decoded = fonts.size ? source.bytes.subarray(source.starts[i], source.ends[i]) : null;
        this.notes.set(part, { digest, fonts, runFonts: run.fonts, origin: source.origin, length: decoded?.length ?? -1, sum: decoded ? adler32(decoded) : -1 });
      } else if (!sameBytes(was.digest, digest)) {
        for (const font of run.fonts) this.failed.add(font);
        for (const font of was.runFonts) this.failed.add(font);
      }
    });
  }

  /** The page being read couldn't be read to its end: what was begun on it is forgotten. */
  abandoned() {
    this.runs.length = 0;
  }

  /**
   * `pages` were not read, or not to their end: whatever they reach of the content streams that
   * hold a watched font's strings may draw those with other fonts named the same, or where it is
   * read differently. Those fonts fail.
   */
  unread(pages) {
    const held = new Set();
    for (const [stream, note] of this.notes) if (note.fonts.size) held.add(stream);
    if (!held.size) return;
    const seen = new Set();
    const visit = (item) => {
      if (item instanceof PDFStream && held.has(item)) for (const font of this.notes.get(item).fonts) this.failed.add(font);
    };
    for (const page of pages) {
      // A walk notes a page a link leads to as seen without going into it: this page's own walk
      // must still go into it, or what it shows is never looked at.
      seen.delete(page);
      for (const start of [page, inherited(this.ctx, page, 'Resources')]) walk(this.ctx, start, visit, false, seen);
    }
  }
}

/** Whether `stream` is decoded as every viewer decodes it: no filter, or one /FlateDecode without parameters, and in the file. */
function plain(ctx, stream) {
  const { dict } = stream;
  if (dict.has(N('F')) || dict.has(N('DecodeParms')) || dict.has(N('DP'))) return false;
  const filter = get(dict, 'Filter');
  if (filter === undefined) return true;
  if (filter instanceof PDFName) return nameOf(filter) === 'FlateDecode';
  if (filter instanceof PDFArray) {
    const only = filter.size() === 1 ? resolve(ctx, filter.get(0)) : null;
    return only instanceof PDFName && nameOf(only) === 'FlateDecode';
  }
  return false;
}

// ---- Numbering again ----

/**
 * Numbers again the fonts of `wanted` that tell the order (LibreOffice's: those a page that goes
 * showed a code of first), where that is understood beyond doubt, and gives those done (a Set).
 * `wanted`: [{ font, kept (the codes the pages that stay show), spaces: { codes, unmapped } (the
 * codes that give a space), first (a page that goes showed one of its codes first), tells }];
 * `checking`, what was noted while the pages that stay were read; `whole`, the fonts a form field
 * may be drawn with; `starts` and `came`, what either reading started a run with and came to (see
 * fonts.js's Reading); `again(origin, watch)` reads a page or form again, alone. Nothing is changed
 * unless all of it holds; `tick` is awaited between fonts, codes and content streams, never while
 * anything is being put in place. What it throws comes through as a Stopped.
 */
export async function renumber(reader, wanted, checking, whole, starts, came, again, tick) {
  const { ctx } = reader;
  const check = async () => {
    try {
      await tick?.();
    } catch (e) {
      throw new Stopped(e);
    }
  };
  const candidates = new Map();
  for (const item of wanted) {
    const row = kindOf(ctx, item.font);
    if (!row || !row.wants(item) || whole.has(item.font)) continue;
    if (row.watched && (checking.stopped || checking.failed.has(item.font))) continue;
    candidates.set(item.font, { item, row });
  }
  if (!candidates.size) return new Set();
  await check();
  const survey = await surveyOf(reader, new Set(candidates.keys()), checking, starts, came, check);
  if (!survey) return new Set();
  const plans = [];
  for (const [font, { item, row }] of candidates) {
    if (survey.failed.has(font)) continue;
    await check();
    let plan = null;
    try {
      plan = await prepare(ctx, item, row, survey.users, check);
      if (plan && !(await verified(ctx, plan, item, check))) plan = null;
    } catch (e) {
      if (e instanceof Stopped) throw e;
      plan = null;
    }
    if (plan) plans.push(plan);
  }
  const coded = plans.filter((plan) => plan.codes !== null);
  let streams = new Map();
  if (coded.length) {
    let made = null;
    try {
      made = await rewritten(reader, coded, checking, survey, again, check);
    } catch (e) {
      if (e instanceof Stopped) throw e;
      made = null;
    }
    // The pages' strings can't all be written again: no font of theirs is.
    if (made === null) plans.splice(0, plans.length, ...plans.filter((plan) => plan.codes === null));
    else streams = made;
  }
  if (!plans.length) return new Set();
  return commit(reader, plans, streams, survey.refs);
}

/**
 * One walk over everything the document's catalog leads to, the pages too. A font fails that a
 * form's list of fonts (/DR) names (the viewer draws a field's text with it), that a graphics
 * state sets (/Font: PDFium reads it otherwise), or that a list of resources names which no
 * reading started a run with, or which lists a form, a pattern, a soft mask or a Type 3 font no
 * reading came to; so does one a stream's own resources name, the stream not read. Each of those
 * could show the font's codes, and wasn't read. Null when pages may be drawn from outside the page
 * tree (/Names /Pages or /Templates): nothing is done then. Gives { failed, users (how many fonts
 * use each descendant, descriptor and program), held (the noted content streams it came to), refs
 * (the reference each of those is kept under) }.
 */
async function surveyOf(reader, fonts, checking, starts, came, check) {
  const { ctx, doc } = reader;
  const catalog = doc.catalog;
  const names = getDict(catalog, 'Names');
  if (names && (names.has(N('Pages')) || names.has(N('Templates')))) return null;
  const noted = new Set();
  for (const [stream, note] of checking.notes) if ([...note.fonts].some((font) => fonts.has(font))) noted.add(stream);
  const failed = new Set();
  const users = new Map();
  const held = new Set();
  const use = (item) => {
    if (item != null) users.set(item, (users.get(item) ?? 0) + 1);
  };
  const planned = (list) => {
    const out = [];
    for (const [, value] of list.entries()) {
      const font = resolve(ctx, value);
      if (font instanceof PDFDict && fonts.has(font)) out.push(font);
    }
    return out;
  };
  const seen = new Set();
  const pending = [catalog];
  let steps = 0;
  while (pending.length) {
    const item = pending.pop();
    if (seen.has(item)) continue;
    seen.add(item);
    if (++steps % 5000 === 0) await check();
    const dict = item instanceof PDFStream ? item.dict : item instanceof PDFDict ? item : null;
    if (dict) {
      for (const [, value] of dict.entries()) {
        const v = resolve(ctx, value);
        if (v instanceof PDFStream && noted.has(v)) held.add(v);
        if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) pending.push(v);
      }
      if (!(item instanceof PDFStream)) {
        for (const descendant of items(ctx, get(dict, 'DescendantFonts'))) use(descendant);
        const descriptor = get(dict, 'FontDescriptor');
        if (descriptor instanceof PDFDict) use(descriptor);
        for (const key of PROGRAM_KEYS) use(get(dict, key));
      }
      const fieldFonts = getDict(getDict(dict, 'DR'), 'Font');
      if (fieldFonts) for (const font of planned(fieldFonts)) failed.add(font);
      const list = get(dict, 'Font');
      if (list instanceof PDFArray) {
        const font = list.size() ? resolve(ctx, list.get(0)) : null;
        if (font instanceof PDFDict && fonts.has(font)) failed.add(font);
      } else if (list instanceof PDFDict) {
        const listed = planned(list);
        if (listed.length && !(starts.has(item) && everyDrawingRead(ctx, item, came))) for (const font of listed) failed.add(font);
      }
      // A stream or a Type 3 font with resources of its own that name one: it must have been read.
      if (item instanceof PDFStream || getName(dict, 'Subtype') === 'Type3') {
        const own = getDict(getDict(dict, 'Resources'), 'Font');
        if (own && !came.has(item)) for (const font of planned(own)) failed.add(font);
      }
    } else if (item instanceof PDFArray) {
      for (let i = 0; i < item.size(); i++) {
        const v = resolve(ctx, item.get(i));
        if (v instanceof PDFStream && noted.has(v)) held.add(v);
        if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) pending.push(v);
      }
    }
  }
  // Where each is kept: a content stream is put in place under the same reference.
  const refs = new Map();
  if (held.size) for (const [ref, object] of ctx.enumerateIndirectObjects()) if (held.has(object) && !refs.has(object)) refs.set(object, ref);
  return { failed, users, held, refs };
}

/** Whether every form, pattern, soft mask and Type 3 font `resources` lists was come to by a reading. */
function everyDrawingRead(ctx, resources, came) {
  const values = (kind) => {
    const list = getDict(resources, kind);
    return list ? list.entries().map(([, value]) => resolve(ctx, value)) : [];
  };
  for (const xobject of values('XObject')) if (xobject instanceof PDFStream && getName(xobject.dict, 'Subtype') === 'Form' && !came.has(xobject)) return false;
  for (const pattern of values('Pattern')) if (pattern instanceof PDFStream && !came.has(pattern)) return false;
  for (const font of values('Font')) if (font instanceof PDFDict && getName(font, 'Subtype') === 'Type3' && !came.has(font)) return false;
  for (const state of values('ExtGState')) {
    const group = get(getDict(state, 'SMask'), 'G');
    if (group instanceof PDFStream && !came.has(group)) return false;
  }
  return true;
}

/** The codes that stay in `item`'s font, rising: those the pages that stay show and those that give a space (`map`: but code 32 where it is one only for its width). */
function liveCodes(item, map) {
  const live = new Set([...item.kept, ...item.spaces.codes]);
  if (map && item.spaces.unmapped && !item.kept.has(32)) live.delete(32);
  return sorted(live);
}

/**
 * `item`'s font written again in memory, as its kind has it; null where it isn't understood beyond
 * doubt. A plan: { font, row, descendant, descriptor, codes (each old code's new one, -1 for a
 * code that goes; null where codes stay), size, entries ([dictionary, key, value]: the entries to
 * set in the font, its descendant and its descriptor; a null value takes the entry out) }.
 */
async function prepare(ctx, item, row, users, check) {
  const { font } = item;
  const descendant = row.kind === Kind.COMPOSITE ? descendantOf(ctx, font) : null;
  if (row.kind === Kind.COMPOSITE && !descendant) return null;
  const descriptor = descriptorOf(descendant ?? font);
  if (!descriptor) return null;
  const file = get(descriptor, 'FontFile2');
  if (users.get(descriptor) !== 1 || users.get(file) !== 1 || (descendant && users.get(descendant) !== 1)) return null;
  if (file.dict.has(N('F')) || !(get(descriptor, 'FontBBox') instanceof PDFArray)) return null;
  const program = streamBytes(file);
  const glyphs = reordering.read(program);
  if (!glyphs) return null;
  const { size } = row;
  const map = get(font, 'ToUnicode');
  if (map !== undefined && (!(map instanceof PDFStream) || map.dict.has(N('UseCMap')))) return null;
  const text = map === undefined ? null : latin1(streamBytes(map));
  let letters = null;
  if (text !== null) {
    letters = mapLetters(text, 2 * size);
    if (!letters) return null;
  }
  const live = liveCodes(item, row.kind !== Kind.NAMED);
  await check();
  const shaped = row.shape(ctx, { font, descendant, descriptor, program, glyphs, letters, live, item });
  if (!shaped) return null;
  const box = numbers(ctx, get(descriptor, 'FontBBox'));
  await check();
  const newProgram = reordering.write(glyphs, shaped.plan, box?.length === 4 ? box.map((n) => n.asNumber()) : null);
  if (!newProgram) return null;
  await check();
  if (!reordering.holds(glyphs, shaped.plan, newProgram)) return null;
  const entries = [...shaped.entries];
  if (text !== null) {
    const newText = withLetters(text, 2 * size, shaped.letters);
    if (newText === null) return null;
    entries.push([font, 'ToUnicode', streamLike(ctx, map, latin1Bytes(newText))]);
  }
  // The tag before the name: from the new program, as it may tell the order (cairo hashes the glyphs in the order of use).
  const named = [[font, 'BaseFont'], ...(descendant ? [[descendant, 'BaseFont']] : []), [descriptor, 'FontName']];
  const nameIn = (dictionary, key) => {
    const value = get(dictionary, key);
    return value instanceof PDFName ? nameOf(value) : null;
  };
  const tags = new Set();
  for (const [dictionary, key] of named) {
    const name = nameIn(dictionary, key);
    if (name !== null && /^[A-Z]{6}\+/.test(name)) tags.add(name.slice(0, 6));
  }
  if (tags.size > 1) return null;
  if (tags.size === 1) {
    const [old] = tags;
    if (glyphs.names(old)) return null;
    const fresh = reordering.tag(newProgram);
    for (const [dictionary, key] of named) {
      const name = nameIn(dictionary, key);
      if (name !== null && name.startsWith(`${old}+`)) entries.push([dictionary, key, PDFName.of(fresh + name.slice(6))]);
    }
  }
  const stream = streamLike(ctx, file, newProgram);
  stream.dict.set(N('Length1'), PDFNumber.of(newProgram.length));
  entries.push([descriptor, 'FontFile2', stream]);
  // The lists of every glyph the program has, by name or by CID: no viewer needs either.
  entries.push([descriptor, 'CharSet', null], [descriptor, 'CIDSet', null]);
  return { font, row, descendant, descriptor, codes: shaped.codes, size, entries };
}

/** A LibreOffice font's codes, widths and glyphs in their new order: { plan, codes, letters (new code → letters), entries }; or null. */
function shapeSimple(ctx, { font, descriptor, program, glyphs, letters, live }) {
  if (!letters) return null;
  const glyphOf = simpleGlyphs(ctx, font, descriptor, program);
  if (!glyphOf || glyphOf(0) !== 0) return null;
  const last = integer(get(font, 'LastChar'));
  const widths = numbers(ctx, get(font, 'Widths'));
  if (last === null || !widths || widths.length !== last + 1 || lengthOf(live) > last + 1) return null;
  // A code the map gives no letter would copy out by its own number (PDFBox and others), which changes.
  for (const code of live) if (code !== 0 && !letters.has(code)) return null;
  const plan = reordering.plan(glyphs, live, 256, false, glyphOf, (code) => [latin1Bytes(letters.get(code)), written(widths[code])]);
  if (!plan?.byCode) return null;
  const count = plan.byCode.length;
  const newWidths = new Array(count).fill(null);
  newWidths[0] = widths[0];
  const newLetters = new Map();
  for (const code of live) {
    const to = plan.codes[code];
    if (to > 0) newWidths[to] = widths[code];
    if (letters.has(code)) newLetters.set(to, letters.get(code));
  }
  if (newWidths.some((width) => width === null)) return null;
  return {
    plan, codes: plan.codes, letters: newLetters,
    entries: [[font, 'LastChar', PDFNumber.of(count - 1)], [font, 'Widths', ctx.obj(newWidths)]],
  };
}

/** A composite font's codes (its glyphs' numbers), /W and glyphs in their new order; or null. */
function shapeComposite(ctx, { descendant, glyphs, letters, live }) {
  if (!letters) return null;
  const listed = cidWidths(ctx, get(descendant, 'W'));
  const missing = get(descendant, 'DW');
  if (!listed || (missing !== undefined && !(missing instanceof PDFNumber))) return null;
  const widthOf = (cid) => listed.get(cid) ?? missing ?? PDFNumber.of(1000);
  if (lengthOf(live) > glyphs.count) return null;
  for (const code of live) if (code !== 0 && !letters.has(code)) return null;
  const plan = reordering.plan(glyphs, live, 0x10000, true, (code) => code, (code) => [latin1Bytes(letters.get(code)), written(widthOf(code))]);
  if (!plan) return null;
  let most = 0;
  for (const code of plan.codes) most = Math.max(most, code);
  const newWidths = new Array(most + 1).fill(null);
  newWidths[0] = widthOf(0);
  const newLetters = new Map();
  for (const code of live) {
    const to = plan.codes[code];
    if (to > 0) newWidths[to] = widthOf(code);
    if (letters.has(code)) newLetters.set(to, letters.get(code));
  }
  if (newWidths.some((width) => width === null)) return null;
  return { plan, codes: plan.codes, letters: newLetters, entries: [[descendant, 'W', ctx.obj([0, ctx.obj(newWidths)])]] };
}

/** A font that names its letters: its codes stay, its glyphs and its widths are only those of the codes that stay; or null. */
function shapeNamed(ctx, { font, descriptor, program, glyphs, letters, live, item }) {
  const needed = namedNeeded(ctx, font, descriptor, program, item.kept, item.spaces.codes);
  if (!needed) return null;
  const plan = reordering.planGlyphs(glyphs, [...needed, 0]);
  if (!plan) return null;
  // The codes stay; the widths of those that stay only.
  const first = integer(get(font, 'FirstChar'));
  const widths = numbers(ctx, get(font, 'Widths'));
  if (first === null || !widths || !live.length || live[0] < first || live[live.length - 1] >= first + widths.length) return null;
  const low = live[0];
  const high = live[live.length - 1];
  const all = new Set(live);
  const newWidths = [];
  for (let code = low; code <= high; code++) newWidths.push(all.has(code) ? widths[code - first] : PDFNumber.of(0));
  const newLetters = new Map();
  if (letters) {
    for (const code of live) if (letters.has(code)) newLetters.set(code, letters.get(code));
    // A map left without any entry is taken for none by pdf.js.
    if (!newLetters.size) return null;
  }
  return {
    plan, codes: null, letters: newLetters,
    entries: [[font, 'FirstChar', PDFNumber.of(low)], [font, 'LastChar', PDFNumber.of(high)], [font, 'Widths', ctx.obj(newWidths)]],
  };
}

/**
 * A new stream of `ctx` holding `bytes` compressed, with `like`'s entries but those of how its
 * bytes were written: by pdf-lib, or at fflate's `level` (see CONTENT_LEVEL).
 */
function streamLike(ctx, like, bytes, level = 0) {
  const fresh = level ? ctx.stream(zlibSync(bytes, { level }), { Filter: 'FlateDecode' }) : ctx.flateStream(bytes);
  for (const [key, value] of like.dict.entries()) if (!WRITTEN.has(nameOf(key))) fresh.dict.set(key, value);
  return fresh;
}

// ---- A font that names its letters: the glyphs its codes may lead to ----

/** Where a viewer looks a code up in a table of a symbolic font: as it is, and in the rows fonts for Windows keep symbols in. */
const SYMBOL_ROWS = [0, 0xF000, 0xF100, 0xF200];

/** The letters' names every viewer reads alike: those of the Latin sets of the PDF standard. */
let latinNames = null;
const LATIN_NAMES = () => {
  if (!latinNames) {
    latinNames = new Set([...WIN_ANSI, ...MAC_ROMAN, ...STANDARD].filter((name) => name && name !== '.notdef'));
  }
  return latinNames;
};

/** The names a TrueType program's post table gives its glyphs (version 1 or 2): name → glyph, the last of a name counting; empty for none. */
function postNames(program, tables) {
  const out = new Map();
  const post = tables.post;
  if (!post || post.length < 32) return out;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const version = view.getUint32(post.offset);
  if (version === 0x00010000) {
    MAC_GLYPH_NAMES().forEach((name, glyph) => out.set(name, glyph));
    return out;
  }
  if (version !== 0x00020000 || post.length < 34) return out;
  const count = view.getUint16(post.offset + 32);
  if (34 + 2 * count > post.length) return out;
  const own = [];
  for (let at = post.offset + 34 + 2 * count; at < post.offset + post.length;) {
    const length = program[at];
    own.push(latin1(program.subarray(at + 1, at + 1 + length)));
    at += 1 + length;
  }
  const standard = MAC_GLYPH_NAMES();
  for (let glyph = 0; glyph < count; glyph++) {
    const index = view.getUint16(post.offset + 34 + 2 * glyph);
    const name = index < 258 ? standard[index] : own[index - 258];
    if (name) out.set(name, glyph);
  }
  return out;
}

/** The 258 glyph names of the Macintosh set, which a post table numbers its standard glyphs by. */
let macNames = null;
function MAC_GLYPH_NAMES() {
  if (!macNames) {
    macNames = ('.notdef .null nonmarkingreturn space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright ' +
      'asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater ' +
      'question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave ' +
      'a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde Adieresis Aring Ccedilla Eacute Ntilde ' +
      'Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ecircumflex edieresis iacute igrave ' +
      'icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis dagger degree cent ' +
      'sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash infinity plusminus ' +
      'lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash questiondown ' +
      'exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis nonbreakingspace Agrave Atilde ' +
      'Otilde OE oe endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency ' +
      'guilsinglleft guilsinglright fi fl daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex ' +
      'Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex apple Ograve Uacute Ucircumflex Ugrave dotlessi ' +
      'circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron Lslash lslash Scaron scaron Zcaron zcaron ' +
      'brokenbar Eth eth Yacute yacute Thorn thorn minus multiply onesuperior twosuperior threesuperior onehalf onequarter ' +
      'threequarters franc Gbreve gbreve Idotaccent Scedilla scedilla Cacute cacute Ccaron ccaron dcroat').split(' ');
  }
  return macNames;
}

/**
 * For a one-byte TrueType font that names its letters (/WinAnsiEncoding or /MacRomanEncoding, and
 * not symbolic), the glyphs that must stay for the codes `kept` and `spaces`; null where that
 * isn't beyond doubt (the app's FontCleanup.namedGlyphs). A viewer finds such a font's glyph by
 * the letter's name: the name's character in the program's Unicode table (3, 1), or, in a program
 * without one, the name's code in its Mac table (1, 0). Every viewer starts there, and they differ
 * only in what they try when that finds nothing. So a code that stays must be found there, by a
 * name every viewer reads alike (one of the Latin sets): otherwise the font is left whole. What
 * must stay is still taken widely: every glyph any table or the glyph names give for the code that
 * stays, by its name or by the code itself.
 */
function namedNeeded(ctx, font, descriptor, program, kept, spaces) {
  const flags = integer(get(descriptor, 'Flags'));
  if (flags === null || (flags & 4) || !(flags & 32)) return null;
  const latin = (name) => (name === 'WinAnsiEncoding' ? WIN_ANSI : name === 'MacRomanEncoding' ? MAC_ROMAN : null);
  const encoding = get(font, 'Encoding');
  let base;
  let differences = new Map();
  if (encoding instanceof PDFName) {
    base = latin(nameOf(encoding));
  } else if (encoding instanceof PDFDict) {
    // Without a base, viewers take different ones.
    base = latin(getName(encoding, 'BaseEncoding'));
    differences = differencesOf(ctx, encoding);
  } else {
    return null;
  }
  if (!base || !differences) return null;
  const tables = tablesOf(program);
  if (!tables?.cmap || !tables.maxp) return null;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const count = view.getUint16(tables.maxp.offset + 4);
  const cmap = tables.cmap;
  const end = cmap.offset + cmap.length;
  const subtables = [];
  for (let i = 0; i < view.getUint16(cmap.offset + 2); i++) {
    const record = cmap.offset + 4 + 8 * i;
    if (record + 8 > end) return null;
    const pairs = cmapPairs(view, cmap.offset + view.getUint32(record + 4), end);
    if (!pairs) return null;
    subtables.push({ platform: view.getUint16(record), encoding: view.getUint16(record + 2), glyphs: new Map(pairs) });
  }
  const unicode = subtables.find((t) => t.platform === 3 && t.encoding === 1) ?? null;
  const roman = subtables.find((t) => t.platform === 1 && t.encoding === 0) ?? null;
  if (!unicode && !roman) return null;
  const names = postNames(program, tables);
  const nameToGlyph = (name) => {
    const glyph = names.get(name);
    if (glyph > 0 && glyph < count) return glyph;
    const m = /^uni([0-9A-F]{4})$/.exec(name);
    return m && unicode ? unicode.glyphs.get(parseInt(m[1], 16)) ?? 0 : 0;
  };
  /** Adds the glyphs code `code` may lead to; returns whether it is found where every viewer looks first. */
  const reach = (code, into) => {
    const add = (glyph) => {
      const found = Number.isInteger(glyph) && glyph >= 1 && glyph < count;
      if (found) into.add(glyph);
      return found;
    };
    // By the code itself, as a viewer reads a font it takes for a symbolic one.
    for (const table of subtables) for (const high of SYMBOL_ROWS) add(table.glyphs.get(high + code));
    const name = differences.has(code) ? nameOf(differences.get(code)) : base[code] || '.notdef';
    if (name === '.notdef') return false;
    add(nameToGlyph(name));
    const character = glyphToUnicode(name);
    const point = character && [...character].length === 1 ? character.codePointAt(0) : null;
    let first = false;
    if (point !== null) {
      for (const table of subtables) {
        if (table.platform !== 0 && !(table.platform === 3 && (table.encoding === 1 || table.encoding === 10))) continue;
        const found = add(table.glyphs.get(point));
        if (table === unicode) first = found;
      }
    }
    const macCode = MAC_ROMAN.indexOf(name);
    const byRoman = macCode >= 0 && roman !== null && add(roman.glyphs.get(macCode));
    return (unicode ? first : byRoman) && LATIN_NAMES().has(name);
  };
  const needed = new Set();
  for (const code of kept) if (code > 0xFF || !reach(code, needed)) return null;
  for (const code of spaces) if (code <= 0xFF) reach(code, needed);
  return needed;
}

/** A TrueType program's tables by tag: { offset, length }; null where the directory isn't whole. */
function tablesOf(program) {
  if (program.length < 12) return null;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const count = view.getUint16(4);
  if (12 + 16 * count > program.length) return null;
  const out = {};
  for (let i = 0; i < count; i++) {
    const at = 12 + 16 * i;
    const offset = view.getUint32(at + 8);
    const length = view.getUint32(at + 12);
    if (offset + length > program.length) return null;
    out[latin1(program.subarray(at, at + 4))] = { offset, length };
  }
  return out;
}

// ---- Checking the new font ----

/**
 * A TrueType program read for checking, apart from reordering.js: its glyph count, units, box,
 * each glyph's width and side bearing and its outline (see outline); null where it can't be read.
 */
function trueType(program) {
  const tables = tablesOf(program);
  if (!tables) return null;
  const { head, hhea, hmtx, maxp, loca, glyf } = tables;
  if (!head || !hhea || !hmtx || !maxp || !loca || !glyf || head.length < 54 || hhea.length < 36 || maxp.length < 6) return null;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const count = view.getUint16(maxp.offset + 4);
  const long = view.getInt16(head.offset + 50);
  const metrics = view.getUint16(hhea.offset + 34);
  if (!count || (long !== 0 && long !== 1) || !metrics || metrics > count || hmtx.length < 4 * metrics + 2 * (count - metrics)) return null;
  if (loca.length < (count + 1) * (long ? 4 : 2)) return null;
  const start = (glyph) => (long ? view.getUint32(loca.offset + 4 * glyph) : 2 * view.getUint16(loca.offset + 2 * glyph));
  return {
    view, count,
    unitsPerEm: view.getUint16(head.offset + 18),
    box: [0, 2, 4, 6].map((k) => view.getInt16(head.offset + 36 + k)),
    advance: (glyph) => view.getUint16(hmtx.offset + 4 * Math.min(glyph, metrics - 1)),
    bearing: (glyph) => (glyph < metrics ? view.getInt16(hmtx.offset + 4 * glyph + 2) : view.getInt16(hmtx.offset + 4 * metrics + 2 * (glyph - metrics))),
    /** Glyph `glyph`'s bytes as [from, to) in the program; throws past glyf's end. */
    span: (glyph) => {
      const from = start(glyph);
      const to = start(glyph + 1);
      if (to < from || to > glyf.length) throw new RangeError('glyph');
      return [glyf.offset + from, glyf.offset + to];
    },
  };
}

const ARGS_ARE_WORDS = 0x1;
const ARGS_ARE_XY = 0x2;
const HAS_SCALE = 0x8;
const MORE = 0x20;
const HAS_XY_SCALE = 0x40;
const HAS_2X2 = 0x80;

/**
 * Glyph `glyph`'s outline, its parts put together as PDFBox puts them (GlyfCompositeDescript):
 * { ends (each contour's last point), flags, xs, ys, composite }, or null for a glyph without one.
 * Throws where it can't be read, or for a part placed by matching points, or deeper than 8 parts.
 */
function outline(font, glyph, depth = 0) {
  if (depth > 8 || glyph >= font.count) throw new RangeError('glyph');
  const [from, to] = font.span(glyph);
  if (to === from) return null;
  const { view } = font;
  const contours = view.getInt16(from);
  if (contours >= 0) {
    const ends = [];
    for (let i = 0; i < contours; i++) ends.push(view.getUint16(from + 10 + 2 * i));
    const points = contours ? ends[contours - 1] + 1 : 0;
    let at = from + 10 + 2 * contours;
    at += 2 + view.getUint16(at);
    const flags = [];
    while (flags.length < points) {
      const flag = view.getUint8(at++);
      flags.push(flag);
      if (flag & 8) {
        const repeat = view.getUint8(at++);
        for (let k = 0; k < repeat; k++) flags.push(flag);
      }
    }
    if (flags.length !== points) throw new RangeError('flags');
    const coordinates = (shortBit, sameBit) => {
      const out = [];
      let value = 0;
      for (const flag of flags) {
        if (flag & shortBit) {
          const delta = view.getUint8(at++);
          value += flag & sameBit ? delta : -delta;
        } else if (!(flag & sameBit)) {
          value += view.getInt16(at);
          at += 2;
        }
        out.push(value);
      }
      return out;
    };
    const xs = coordinates(2, 16);
    const ys = coordinates(4, 32);
    if (at > to) throw new RangeError('coordinates');
    return { ends, flags, xs, ys, composite: false };
  }
  const out = { ends: [], flags: [], xs: [], ys: [], composite: true };
  let at = from + 10;
  let flags;
  do {
    flags = view.getUint16(at);
    const part = view.getUint16(at + 2);
    at += 4;
    if (!(flags & ARGS_ARE_XY)) throw new RangeError('points matched');
    let dx;
    let dy;
    if (flags & ARGS_ARE_WORDS) {
      dx = view.getInt16(at);
      dy = view.getInt16(at + 2);
      at += 4;
    } else {
      dx = view.getInt8(at);
      dy = view.getInt8(at + 1);
      at += 2;
    }
    let [a, b, c, d] = [1, 0, 0, 1];
    const f2dot14 = (k) => view.getInt16(k) / 16384;
    if (flags & HAS_SCALE) {
      a = d = f2dot14(at);
      at += 2;
    } else if (flags & HAS_XY_SCALE) {
      a = f2dot14(at);
      d = f2dot14(at + 2);
      at += 4;
    } else if (flags & HAS_2X2) {
      [a, b, c, d] = [f2dot14(at), f2dot14(at + 2), f2dot14(at + 4), f2dot14(at + 6)];
      at += 8;
    }
    if (at > to) throw new RangeError('parts');
    const inner = outline(font, part, depth + 1);
    if (!inner) continue;
    const before = out.xs.length;
    for (const end of inner.ends) out.ends.push(before + end);
    for (let i = 0; i < inner.xs.length; i++) {
      out.flags.push(inner.flags[i]);
      out.xs.push(Math.round(a * inner.xs[i] + c * inner.ys[i]) + dx);
      out.ys.push(Math.round(b * inner.xs[i] + d * inner.ys[i]) + dy);
    }
  } while (flags & MORE);
  return out;
}

/**
 * Whether glyph `first` of `a` and glyph `second` of `b` have the same outline (their parts' put
 * together), width and side bearing; false once `budget.points`, the points left to compare, runs
 * out (a point of a glyph made of parts counts as many).
 */
function sameGlyph(a, first, b, second, budget) {
  if (!(first >= 0 && first < a.count) || !(second >= 0 && second < b.count)) return false;
  if (a.advance(first) !== b.advance(second) || a.bearing(first) !== b.bearing(second)) return false;
  const one = outline(a, first);
  const other = outline(b, second);
  if (!one || !other) return !one && !other;
  const points = one.xs.length;
  if (points !== other.xs.length || one.ends.length !== other.ends.length || one.composite !== other.composite) return false;
  if (points > 0xFFFF) return false;
  budget.points -= points * (one.composite ? 16 : 1);
  if (budget.points < 0) return false;
  for (let i = 0; i < one.ends.length; i++) if (one.ends[i] !== other.ends[i]) return false;
  for (let i = 0; i < points; i++) {
    if (one.flags[i] !== other.flags[i] || one.xs[i] !== other.xs[i] || one.ys[i] !== other.ys[i]) return false;
  }
  return true;
}

function simpleGlyphReader(ctx, font, descriptor, program) {
  const glyphOf = simpleGlyphs(ctx, font, descriptor, program);
  return glyphOf && ((code) => glyphOf(code));
}

function namedGlyphReader(ctx, font) {
  const glyphOf = namedGlyphs(ctx, font, { bytes: streamBytes });
  return glyphOf && ((code) => glyphOf(code) ?? -1);
}

/**
 * What a viewer makes of `font` (of the kind `row`), as the app has PDFBox read it to compare a
 * font numbered again with the one it was: each code's width, letters and glyph, the width of its
 * space (PDFBox's getSpaceWidth: the code the map gives a space, else code 32; where that isn't
 * more than 0, code 32's glyph, glyph 0 where it has none; else the mean of the widths), the mean width where the space has
 * none, whether pdf.js takes it for fixed-pitch, the width it lists for code 32 and its box. Null
 * where something of it can't be read.
 */
function factsOf(ctx, font, row) {
  const descendant = row.kind === Kind.COMPOSITE ? descendantOf(ctx, font) : null;
  const descriptor = getDict(descendant ?? font, 'FontDescriptor');
  const file = get(descriptor, 'FontFile2');
  if (!(file instanceof PDFStream)) return null;
  const program = streamBytes(file);
  const read = trueType(program);
  if (!read) return null;
  const map = get(font, 'ToUnicode');
  let letters = null;
  if (map !== undefined) {
    if (!(map instanceof PDFStream)) return null;
    letters = mapLetters(latin1(streamBytes(map)), 2 * row.size);
    if (!letters) return null;
  }
  const glyphOf = row.glyphs(ctx, font, descriptor, program);
  if (!glyphOf) return null;
  const width = (code) => dictionaryWidth(ctx, font, code);
  let listed;
  let missing;
  let widths;
  if (descendant) {
    const all = cidWidths(ctx, get(descendant, 'W'));
    if (!all) return null;
    const dw = get(descendant, 'DW');
    missing = dw instanceof PDFNumber ? dw.asNumber() : 1000;
    widths = [...all.values()].map((w) => w.asNumber());
    listed = all.get(32)?.asNumber() ?? null;
  } else {
    const list = numbers(ctx, get(font, 'Widths'));
    const first = integer(get(font, 'FirstChar'));
    if (!list || first === null) return null;
    missing = get(descriptor, 'MissingWidth') instanceof PDFNumber ? get(descriptor, 'MissingWidth').asNumber() : 0;
    widths = list.map((w) => w.asNumber());
    listed = widths[32 - first] ?? null;
  }
  let mean = meanOf(widths);
  if (descendant && !(mean > 0)) mean = missing;
  let space;
  if (letters) {
    let mapping = -1;
    for (const [code, hex] of letters) if (hex === '0020' || hex === '20') mapping = code;
    space = mapping >= 0 ? width(mapping) : -1;
  } else {
    space = width(32);
  }
  if (space === null) return null;
  if (!(space > 0)) {
    // PDFBox's getWidthFromFont(32): the advance of the glyph code 32 leads to, which is glyph 0
    // (.notdef) where it leads to none; the mean only after that. A glyph past the program's
    // glyphs is glyph 0 only in a composite font (PDCIDFontType2.codeToGID: cid < numGlyphs ? cid : 0);
    // a one-byte font hands it on, and the advance of one past the long metrics is the last one's.
    const found = glyphOf(32);
    const glyph = found >= 0 && (row.kind !== Kind.COMPOSITE || found < read.count) ? found : 0;
    space = read.unitsPerEm ? (read.advance(glyph) * 1000) / read.unitsPerEm : 0;
    if (!(space > 0)) space = mean;
  }
  const box = numbers(ctx, get(descriptor, 'FontBBox'))?.map((n) => n.asNumber()) ?? [];
  const scale = read.unitsPerEm ? 1000 / read.unitsPerEm : 0;
  return {
    read, width, glyph: (code) => glyphOf(code), letter: (code) => letters?.get(code) ?? null,
    space, mean: space === 0 ? mean : 0, fixed: fixedPitch(widths, missing), listed,
    box: box.length === 4 && box.some((n) => n !== 0) ? box : read.box.map((n) => n * scale),
  };
}

/**
 * Whether `plan` makes a font that reads as the font as it is: neither damaged, the same space and
 * mean width, the same box, fixed pitch or not alike; and each code the pages that stay show, at
 * its new code, as wide, copying out as the same letters (some, for a font whose codes change),
 * drawn with a glyph of the same outline and metrics. Where the map gives no space, code 32's
 * listed width, which viewers size the space by, is the same too. A font whose glyphs have more
 * points to compare than POINTS isn't: parts put together from parts may make one glyph of millions.
 */
async function verified(ctx, plan, item, check) {
  if (!namesAlike(plan)) return false;
  const { font, row } = plan;
  // The font as it would be: copies of its dictionaries with the new entries.
  const copies = new Map();
  for (const part of [font, plan.descendant, plan.descriptor]) {
    if (!part) continue;
    const copy = PDFDict.withContext(ctx);
    for (const [key, value] of part.entries()) copy.set(key, value);
    copies.set(part, copy);
  }
  for (const [dictionary, key, value] of plan.entries) {
    const copy = copies.get(dictionary);
    if (value === null) copy.delete(N(key));
    else copy.set(N(key), value);
  }
  const after = copies.get(font);
  const descriptor = copies.get(plan.descriptor);
  if (plan.descendant) {
    const descendant = copies.get(plan.descendant);
    descendant.set(N('FontDescriptor'), descriptor);
    after.set(N('DescendantFonts'), ctx.obj([descendant]));
  } else {
    after.set(N('FontDescriptor'), descriptor);
  }
  const before = factsOf(ctx, font, row);
  const now = factsOf(ctx, after, row);
  if (!before || !now) return false;
  if (before.space !== now.space || before.mean !== now.mean || before.fixed !== now.fixed) return false;
  if (before.box.length !== now.box.length || before.box.some((n, i) => n !== now.box[i])) return false;
  const budget = { points: POINTS };
  let count = 0;
  for (const code of sorted(item.kept)) {
    if (++count % 256 === 0) await check();
    const to = plan.codes ? (code < plan.codes.length ? plan.codes[code] : -1) : code;
    if (to < 0) return false;
    const width = before.width(code);
    if (width === null || width !== now.width(to)) return false;
    const letter = before.letter(code);
    if (letter !== now.letter(to) || (letter === null && row.letters)) return false;
    if (!sameGlyph(before.read, before.glyph(code), now.read, now.glyph(to), budget)) return false;
  }
  if (item.spaces.unmapped && before.listed !== now.listed) return false;
  return true;
}

/**
 * Whether every /BaseFont and /FontName `plan` writes is taken for a DynaLab font by MuPDF exactly
 * when the name it replaces was (reordering.dynaLab): MuPDF draws a TrueType font it takes for one
 * through the font's own hinting instructions, so a name that changes that changes how the same
 * letters are drawn. The new tags never begin DF or DLC (reordering.tag), so this refuses the font
 * whose old tag does; it is then left as it is.
 */
function namesAlike(plan) {
  for (const [dictionary, key, value] of plan.entries) {
    if (key !== 'BaseFont' && key !== 'FontName') continue;
    const old = get(dictionary, key);
    if (!(old instanceof PDFName)) continue;
    if (!(value instanceof PDFName)) return false;
    if (!reordering.namesAlike(nameOf(old), nameOf(value))) return false;
  }
  return true;
}

// ---- The strings of the pages that stay ----

/**
 * Reads one page or form again (fonts.js's Reading.again), noting where the strings of the
 * checking's watched fonts are as it did, and the new bytes of those of a font `plans` numbers
 * again. A page of text has thousands of strings, so the new bytes are kept in one row (`fresh`),
 * and for each part the strings to write again in the order read, by where each is written in the
 * part (`froms`, `tos`) and where its new bytes end in the row (`ends`; each begins where the one
 * before ends, the first of the run at 0).
 */
class Splice {
  constructor(checking, plans) {
    this.checking = checking;
    this.plans = plans;
    this.source = null;
    this.failed = false;
    this.ended = false;
    this.fresh = new Uint8Array(1024);
    this.size = 0;
  }

  /** As Checking's: the run read again, as it was read the first time. */
  tokens(bytes) {
    return readTokens(bytes);
  }

  began(source, ops) {
    if (this.source) this.failed = true;
    this.source = source;
    // What it was read as: readsTheSame compares the new bytes with it.
    this.ops = ops;
    const parts = source.origin.parts.length;
    this.digests = new PartDigests(parts);
    this.edits = Array.from({ length: parts }, () => ({ froms: [], tos: [], ends: [] }));
  }

  shown(font, string) {
    if (!(font instanceof PDFDict) || !this.checking.watched.has(font)) return;
    const { source } = this;
    if (!source) return;
    const part = source.partOf(string);
    const at = part >= 0 ? part : source.partStarting(string.from);
    if (at >= 0) this.digests.add(at, string.from - source.starts[at], string.to - source.starts[at], this.checking.idOf(font));
    const plan = this.plans.get(font);
    if (!plan) return;
    if (part < 0 || !string.sure || !plan.codes) {
      this.failed = true;
      return;
    }
    const { bytes } = string;
    if (this.size + bytes.length > this.fresh.length) {
      const more = new Uint8Array(Math.max(2 * this.fresh.length, this.size + bytes.length));
      more.set(this.fresh.subarray(0, this.size));
      this.fresh = more;
    }
    const end = reordering.recodedInto(bytes, plan.size, plan.codes, this.fresh, this.size);
    const edits = this.edits[part];
    const from = string.from - source.starts[part];
    // Each after the one before it, as they are read.
    if (end < 0 || (edits.tos.length && from < edits.tos[edits.tos.length - 1])) {
      this.failed = true;
      return;
    }
    this.size = end;
    edits.froms.push(from);
    edits.tos.push(string.to - source.starts[part]);
    edits.ends.push(end);
  }

  // Checking found none where a font is numbered again.
  met() {
    this.failed = true;
  }

  ran() {
    this.ended = true;
  }

  abandoned() {
    this.failed = true;
  }

  digest(part) {
    return this.digests.result(part);
  }
}

/**
 * The content streams that hold strings of the fonts `plans` numbers again, each written again
 * with those strings in hex of their new codes and everything else as it was (a Map old stream →
 * new); null where any of it isn't as it was found while the pages that stay were read, or doesn't
 * read back as the old one but for those strings.
 */
async function rewritten(reader, plans, checking, survey, again, check) {
  const byFont = new Map(plans.map((plan) => [plan.font, plan]));
  const origins = new Map();
  for (const note of checking.notes.values()) {
    if ([...note.fonts].some((font) => byFont.has(font)) && !origins.has(note.origin.key)) origins.set(note.origin.key, note.origin);
  }
  // Each content stream that holds such strings is read again from its bytes alone, by zlib, its
  // checksum read where its data end, as every viewer reads it: what it then holds must be as long
  // as what was read of it, and have the same Adler-32, which is the one the stream ends with
  // (the app's decodesCleanly). Only one read so can be written again; the others are read as
  // before.
  const clean = new Set();
  const decode = (stream) => {
    const note = checking.notes.get(stream);
    const bytes = note && note.length >= 0 && checking.plain(stream) ? cleanly(stream, note) : null;
    if (bytes) clean.add(stream);
    return bytes;
  };
  const made = new Map();
  for (const origin of origins.values()) {
    await check();
    const splice = new Splice(checking, byFont);
    if (!again(origin, splice, decode) || splice.failed || !splice.ended || !splice.source) return null;
    const { source, fresh } = splice;
    const newParts = [];
    // The strings written again, by where each starts in the old bytes, and their new bytes' end in `fresh`.
    const replaced = { froms: [], ends: [] };
    let first = 0;
    for (let i = 0; i < origin.parts.length; i++) {
      const part = origin.parts[i];
      const old = source.bytes.subarray(source.starts[i], source.ends[i]);
      const note = checking.notes.get(part);
      if (!note || !sameBytes(splice.digest(i), note.digest)) return null;
      const edits = splice.edits[i];
      if (!edits.froms.length) {
        newParts.push(old);
        continue;
      }
      const bytes = spliced(old, edits, fresh, first);
      if (!bytes) return null;
      // Met in another page or form already: it must come out the same. Met first: somewhere to
      // put it, and read from the file as every viewer reads it.
      const before = made.get(part);
      if (!before) {
        if (!survey.held.has(part) || !survey.refs.has(part) || !clean.has(part)) return null;
        made.set(part, bytes);
      } else if (!sameBytes(before, bytes)) {
        return null;
      }
      newParts.push(bytes);
      for (let k = 0; k < edits.froms.length; k++) {
        replaced.froms.push(source.starts[i] + edits.froms[k]);
        replaced.ends.push(edits.ends[k]);
      }
      first = edits.ends[edits.ends.length - 1];
    }
    const all = new Uint8Array(newParts.reduce((sum, p) => sum + p.length + 1, 0));
    let at = 0;
    for (const part of newParts) {
      all.set(part, at);
      at += part.length;
      all[at++] = 10;
    }
    if (!readsTheSame(splice.ops, all, replaced, fresh)) return null;
  }
  const streams = new Map();
  for (const [part, bytes] of made) {
    await check();
    streams.set(part, streamLike(reader.ctx, part, bytes, CONTENT_LEVEL));
  }
  return streams;
}

/**
 * `old` with each string `edits` names in place, as hex in capitals of its new bytes (in `fresh`,
 * the first from `first`); null where they overlap or run past its end.
 */
function spliced(old, edits, fresh, first) {
  const { froms, tos, ends } = edits;
  let size = old.length;
  let copied = 0;
  let begin = first;
  for (let k = 0; k < froms.length; k++) {
    if (froms[k] < copied || tos[k] > old.length) return null;
    size += 2 + 2 * (ends[k] - begin) - (tos[k] - froms[k]);
    copied = tos[k];
    begin = ends[k];
  }
  const out = new Uint8Array(size);
  let at = 0;
  copied = 0;
  begin = first;
  for (let k = 0; k < froms.length; k++) {
    // What lies between two strings is mostly a few bytes (a number, TJ's spacing): copied by hand.
    if (froms[k] - copied > 32) {
      out.set(old.subarray(copied, froms[k]), at);
      at += froms[k] - copied;
    } else {
      for (let j = copied; j < froms[k]; j++) out[at++] = old[j];
    }
    out[at++] = 0x3C;
    for (let j = begin; j < ends[k]; j++) {
      out[at++] = HEX[fresh[j] >> 4];
      out[at++] = HEX[fresh[j] & 0xF];
    }
    out[at++] = 0x3E;
    copied = tos[k];
    begin = ends[k];
  }
  out.set(old.subarray(copied), at);
  return out;
}

/**
 * Whether `fresh` reads as the old bytes did (`before`, what they were read as: tokens.js's
 * operators): the same operators with the same operands, but each string `replaced` names (by
 * where it starts in the old bytes, rising) with its new bytes (in `row`, each from where the one
 * before ends), and every one of those met. The operators come in the order they are written,
 * and so do the strings in them.
 */
function readsTheSame(before, fresh, replaced, row) {
  const { froms, ends } = replaced;
  let next = 0;
  const same = (a, b) => {
    if (a instanceof Str) {
      if (!(b instanceof Str)) return false;
      if (next < froms.length && froms[next] === a.from) {
        const begin = next ? ends[next - 1] : 0;
        const end = ends[next++];
        const { bytes } = b;
        if (bytes.length !== end - begin) return false;
        for (let k = 0; k < bytes.length; k++) if (bytes[k] !== row[begin + k]) return false;
        return true;
      }
      return sameBytes(b.bytes, a.bytes);
    }
    if (a instanceof Name) return b instanceof Name && a.name === b.name;
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
      return true;
    }
    if (a instanceof Map) {
      if (!(b instanceof Map) || a.size !== b.size) return false;
      for (const [key, value] of a) if (!b.has(key) || !same(value, b.get(key))) return false;
      return true;
    }
    return a === b;
  };
  // The new bytes' operators are compared as they are read, not kept.
  let i = 0;
  let alike = true;
  eachToken(fresh, (operation) => {
    if (!alike) return;
    const was = before[i++];
    if (!was || was.op !== operation.op || was.args.length !== operation.args.length) {
      alike = false;
      return;
    }
    for (let k = 0; k < was.args.length; k++) {
      if (!same(was.args[k], operation.args[k])) {
        alike = false;
        return;
      }
    }
  });
  return alike && i === before.length && next === froms.length;
}

/** The Adler-32 of `bytes`, as zlib writes it after its data. */
function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(i + 3800, bytes.length);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * What the zlib stream `raw` holds, read as java.util.zip's Inflater reads it: its header, its data
 * to the end of their last block, and its Adler-32 right after, which must be that of what it
 * holds; whatever follows is let be (a /Length may count the line's end before endstream). Null
 * where it doesn't read so. `expected`: how many bytes it should hold (what is read into).
 */
function inflated(raw, expected) {
  if (raw.length < 6) return null;
  // Deflate, a window the format allows, the header's check, and no preset dictionary.
  if ((raw[0] & 15) !== 8 || raw[0] >> 4 > 7 || ((raw[0] << 8) | raw[1]) % 31 || raw[1] & 32) return null;
  // Where the data end isn't said: the data from byte 2 up to `end` read whole (every block,
  // the last one marked so) where `end` is at or past their end, and fail before it. A byte more
  // than expected is room to find that they hold more. What the data before `end` hold is the
  // start of what they all hold, so all is read into one place.
  const out = new Uint8Array(expected + 1);
  const holds = (end) => {
    if (end <= 2) return false;
    try {
      return inflateSync(raw.subarray(2, end), { out }).length === expected;
    } catch {
      return false;
    }
  };
  const bytes = out.subarray(0, expected);
  const at = (end) => ((raw[end] << 24) | (raw[end + 1] << 16) | (raw[end + 2] << 8) | raw[end + 3]) >>> 0;
  let end = raw.length - 4;
  // The checksum must follow the data whole, and they must hold what is expected.
  if (!holds(end)) return null;
  const sum = adler32(bytes);
  // Most streams end with it: the data then end where it starts, or before it with this very
  // checksum after them, which as well says what they hold.
  if (at(end) === sum) return bytes;
  // Else some bytes follow it: a line's end or two, the rest found by halves.
  let found = false;
  for (let step = 0; step < 4 && !found; step++) {
    if (holds(end - 1)) end--;
    else found = true;
  }
  if (!found) {
    let low = 2;
    while (end - low > 1) {
      const middle = (low + end) >>> 1;
      if (holds(middle)) end = middle;
      else low = middle;
    }
  }
  return at(end) === sum ? bytes : null;
}

/**
 * `stream`'s bytes as written decoded by zlib alone, with their checksum, where they are as long
 * as `note` says what was read of them is, with its Adler-32; else null (the app's decodesCleanly).
 * The stream is plain (see plain).
 */
function cleanly(stream, note) {
  if (!(stream instanceof PDFRawStream)) return null;
  try {
    const raw = stream.contents;
    const bytes = get(stream.dict, 'Filter') === undefined ? raw : inflated(raw, note.length);
    return bytes && bytes.length === note.length && adler32(bytes) === note.sum ? bytes : null;
  } catch {
    return null;
  }
}

// ---- Putting it in place ----

/**
 * Puts every new content stream where the old one was (under its reference) and every font's new
 * entries in its dictionaries, in one step: each change is noted, and should anything go wrong on
 * the way (it is only setting entries in memory), they are undone in reverse and no font is done.
 * Nothing in it waits, so a cancel lands before it or after it. Gives the fonts done. What the
 * reader kept of the pages' and forms' operators is dropped: what is read after is what is there.
 */
function commit(reader, plans, streams, refs) {
  const { ctx } = reader;
  const undo = [];
  try {
    for (const [old, fresh] of streams) {
      const ref = refs.get(old);
      undo.push(() => ctx.assign(ref, old));
      ctx.assign(ref, fresh);
    }
    for (const plan of plans) {
      for (const [dictionary, key, value] of plan.entries) {
        const name = N(key);
        const was = dictionary.get(name);
        undo.push(() => (was === undefined ? dictionary.delete(name) : dictionary.set(name, was)));
        if (value === null) dictionary.delete(name);
        else dictionary.set(name, value instanceof PDFStream ? ctx.register(value) : value);
      }
    }
  } catch {
    for (const step of undo.reverse()) {
      try {
        step();
      } catch {
        // Setting an entry back can't fail.
      }
    }
    return new Set();
  }
  reader.pages.clear();
  reader.forms.clear();
  return new Set(plans.map((plan) => plan.font));
}

// ---- The map ----

const MAP_SPACE = ' \\t\\n\\x0B\\f\\r';
const SECTION = new RegExp(`(\\d+)([${MAP_SPACE}]+)begin(bfchar|bfrange)([\\s\\S]*?)end\\3`, 'g');
const isMapSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\x0B' || c === '\f' || c === '\r';

/**
 * A /ToUnicode map's `text` with `letters` (a Map code → hex digits) in place of all its entries:
 * bfchar sections of at most a hundred, the codes rising, each written with `digits` digits,
 * standing where the first section of the map began, the rest of the map as it was (the app's
 * FontForgetting.withLetters). Null when the map has no section, or something other than white
 * space stands between two of its sections, or `letters` is empty.
 */
export function withLetters(text, digits, letters) {
  if (!letters.size) return null;
  let first = -1;
  let last = -1;
  for (const m of text.matchAll(SECTION)) {
    if (first < 0) first = m.index;
    else if ([...text.slice(last, m.index)].some((c) => !isMapSpace(c))) return null;
    last = m.index + m[0].length;
  }
  if (first < 0) return null;
  const entries = [...letters].sort((a, b) => a[0] - b[0]);
  let out = text.slice(0, first);
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100);
    if (i > 0) out += '\n';
    out += `${part.length} beginbfchar\n`;
    for (const [code, hex] of part) {
      const code16 = code.toString(16).toUpperCase().padStart(digits, '0');
      if (code16.length !== digits || !hex.length || hex.length % 2 || !/^[0-9A-Fa-f]+$/.test(hex)) return null;
      out += `<${code16}> <${hex.toUpperCase()}>\n`;
    }
    out += 'endbfchar';
  }
  return out + text.slice(last);
}
