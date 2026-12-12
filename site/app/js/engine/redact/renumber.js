// Fonts that number their letters by first use, numbered again (the app's FontRenumbering.kt,
// 4.2.0, ported whole). LibreOffice and cairo give a font's letters their codes 1, 2, 3 in the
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
// - TYPE3, LibreOffice's font of emoji pictures; CFF_CID and CFF_NAMED, cairo's fonts of a CFF
//   program (Type0 keyed by CID, Type1 with a Latin encoding); TYPE1_CODED and TYPE1_NAMED,
//   LibreOffice's and cairo's Type 1 fonts: each kind's own steps are in a module of its own
//   (renumber-type3.js, renumber-cff.js, renumber-type1.js; the last two with the pure readers and
//   writers of cff-reordering.js and type1-reordering.js) that is loaded only when a font of
//   that kind has come so far (see loadChunk), so a PDF whose redacted pages show none of them
//   never fetches one.
// Every other Type 1, CFF and Type 3 font, a glyph that stands for several letters, and any other
// shape, stay as they are, and are counted as telling.
//
// All or nothing, font by font: everything is made in memory and checked before one step puts it
// all in place. The app has PDFBox read each new font as it read the old one, code by code; here
// fonts.js's own readers (widths, maps, the glyph each code leads to) and a reader of glyph
// outlines written apart from reordering.js stand in for it; for a CFF or Type 1 font the
// glyphs of the new program are the old ones' bytes, which the new program is read back and
// compared with (the pure modules' holds), and the dictionaries are read again as the old ones
// were (widths, letters, space, glyph each new code leads to). Each new content stream reads as the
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
import { Kind, SHAPES, shapeOf, holderOf, PROGRAM_KEYS, integer, descriptorOf, descendantOf } from './kinds.js';
import { Sha256 } from './sha256.js';
import { Name, Str } from './content.js';
import {
  N, get, getDict, getName, resolve, items, streamBytes, nameOf, inherited,
  PDFDict, PDFArray, PDFStream, PDFRawStream, PDFName, PDFNumber, PDFString, PDFHexString, PDFNull,
} from './objects.js';
import { inflateSync, zlibSync } from '../../lib/fflate.js';
import {
  OTHER, Met, codeBytes, walk, fixedPitch, meanOf, dictionaryWidth, simpleGlyphs, namedGlyphs, mapLetters,
  fontsNamed, PDFJS_SPACE_CODES,
} from './fonts.js';
import { MAC_ROMAN, WIN_ANSI } from '../flatten/encodings.js';

export { Kind, shapeOf, holderOf };

/** What the tick threw (a cancel), to be thrown again as it was. */
export class Stopped extends Error {
  constructor(cause) {
    super('Stopped');
    this.cause = cause;
  }
}

/** How many points of a font's glyphs `verified` compares at most: a font of 3000 letters of 300 points each is 900,000. */
export const POINTS = 2 ** 21;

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
export function numbers(ctx, value) {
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
export function cidWidths(ctx, value) {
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

export const latin1 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return text;
};

export const latin1Bytes = (text) => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xFF;
  return out;
};

/** A number as it is written in the file: what a width's record is by. */
export const written = (number) => latin1Bytes(number.toString());

export const sameBytes = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** The codes of a Set, rising. */
export const sorted = (set) => [...set].sort((a, b) => a - b);

/** One more than the highest of `codes` (BitSet.length()); 0 for none. */
export const lengthOf = (codes) => codes.reduce((most, code) => Math.max(most, code + 1), 0);

// ---- The kinds ----

/**
 * The rows of kinds.js's SHAPES (what each kind is, which fonts are watched, which wanted), each
 * with how it is written again: `shape`, its codes, widths and glyphs in their new order; `glyphs`,
 * the reader of the glyph each code leads to that `verified` checks the new font with. The kinds
 * of a `chunk` (see kinds.js) have their steps in that module instead (its WAYS, by kind: `prepare`
 * and `verified`).
 */
const WAYS = {
  [Kind.SIMPLE]: { shape: shapeSimple, glyphs: simpleGlyphReader },
  [Kind.COMPOSITE]: { shape: shapeComposite, glyphs: () => (code) => code },
  [Kind.NAMED]: { shape: shapeNamed, glyphs: namedGlyphReader },
};
const KINDS = SHAPES.map((row) => ({ ...row, ...WAYS[row.kind] }));

/** The modules of the chunks, loaded by import() only for a font of a kind that needs one (the file names are the ones kinds.js's rows give). */
export const CHUNKS = {
  cff: () => import('./renumber-cff.js'),
  type1: () => import('./renumber-type1.js'),
  type3: () => import('./renumber-type3.js'),
  named: () => import('./named-glyphs.js'),
};

/** The code that keeps its number where the map gives no space: PDFBox and the other viewers size a space by it. */
const PINNED = 32;

/** The kinds a code can be pinned for (the others keep their codes, or have no code 32 to keep). */
const PINNABLE = new Set([Kind.SIMPLE, Kind.COMPOSITE, Kind.CFF_CID, Kind.TYPE1_CODED]);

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
export function plain(ctx, stream) {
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

// ---- The boxes of fonts ----

/**
 * Whether the boxes of fonts say something of the letters only the pages that go showed. A font's
 * /FontBBox, which numbering again leaves as it is (and head's box where it is the same), is, with
 * some writers, the box of every letter the document set in the font, the redacted pages' too;
 * cairo splits one font into several subsets that share it, none of which has the glyphs for all
 * four of its edges. So the TrueType fonts of one /FontBBox value are taken together: noted when
 * made, for each of the `fonts`, which edges of the box the glyphs of the programs reach; `leaking`
 * then says which of them reached an edge before they forgot what only the pages that go showed
 * and no longer do (only a letter that went explains that edge), or can't be read, or share their
 * box with one that can't (the app's FontRenumbering.Boxes, 4.2.0). fonts.js makes one before the
 * fonts forget and asks it after.
 */
export class Boxes {
  constructor(ctx, fonts) {
    this.ctx = ctx;
    /** Each font → { key (its box as text), box, before (the edges reached, or null where unread) }. */
    this.noted = new Map();
    for (const font of fonts) {
      const box = this.boxOf(font);
      if (!box) continue;
      this.noted.set(font, { key: box.join(' '), box, before: this.reach(font, box) });
    }
  }

  /** The fonts that say too much, now that the fonts have forgotten (a Set). */
  leaking() {
    const out = new Set();
    const groups = new Map();
    for (const [font, note] of this.noted) {
      const group = groups.get(note.key);
      if (group) group.push([font, note]);
      else groups.set(note.key, [[font, note]]);
    }
    for (const group of groups.values()) {
      const after = group.map(([font, note]) => this.reach(font, note.box));
      const unread = group.some(([, note]) => note.before === null) || after.some((edges) => edges === null);
      if (unread || [0, 1, 2, 3].some((edge) => group.some(([, note]) => note.before[edge]) && after.every((edges) => !edges[edge]))) {
        for (const [font] of group) out.add(font);
      }
    }
    return out;
  }

  /** Which edges of `box` the glyphs of `font`'s program reach; null where it can't be read. */
  reach(font, box) {
    try {
      const file = get(descriptorOf(holderOf(this.ctx, font, shapeOf(this.ctx, font))), 'FontFile2');
      if (!(file instanceof PDFStream)) return null;
      const glyphs = reordering.read(streamBytes(file));
      return glyphs ? reordering.touched(glyphs.box(), glyphs.unitsPerEm, box) : null;
    } catch {
      return null;
    }
  }

  boxOf(font) {
    const holder = holderOf(this.ctx, font, shapeOf(this.ctx, font));
    const list = holder ? numbers(this.ctx, get(descriptorOf(holder), 'FontBBox')) : null;
    return list?.length === 4 ? list.map((n) => Math.fround(n.asNumber())) : null;
  }
}

// ---- Numbering again ----

/**
 * Numbers again the fonts of `wanted` that tell the order (LibreOffice's: those a page that goes
 * showed a code of first), where that is understood beyond doubt, and gives those done (a Set).
 * `wanted`: [{ font, kept (the codes the pages that stay show), spaces: { codes, unmapped } (the codes
 * that give a space), first (a page that goes showed one of its codes first), tells, leaks
 * (its box says something of the pages that go, see Boxes), settled (how many of its codes, from 1
 * on, the pages that stay showed first, one after the other, before any page that goes could show
 * it) }]; `checking`, what was noted while the pages that stay were read; `whole`, the fonts a form
 * field may be drawn with; `starts` and `came`, what either reading started a run with and came to
 * (see fonts.js's Reading); `again(origin, watch)` reads a page or form again, alone. Nothing is
 * changed unless all of it holds; `tick` is awaited between fonts, codes and content streams, never
 * while anything is being put in place. What it throws comes through as a Stopped.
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
    // A font whose box says what only a page that goes showed (see Boxes).
    if (item.leaks && holderOf(ctx, item.font, row)) continue;
    candidates.set(item.font, { item, row });
  }
  if (!candidates.size) return new Set();
  await check();
  const survey = await surveyOf(reader, new Set(candidates.keys()), checking, starts, came, check);
  if (!survey) return new Set();
  // The modules of the kinds that remain, each loaded once, and only now: a module that doesn't
  // load (offline before its first use) leaves the fonts of its kinds as they are, and counted.
  const chunks = new Map();
  for (const [font, { row }] of candidates) {
    if (survey.failed.has(font) || !row.chunk || chunks.has(row.chunk)) continue;
    chunks.set(row.chunk, await loadChunk(row.chunk, check));
  }
  // A font that names its letters is read by named-glyphs.js, loaded for such a font alone.
  let named = null;
  if ([...candidates].some(([font, { row }]) => row.kind === Kind.NAMED && !survey.failed.has(font))) named = await loadChunk('named', check);
  const plans = [];
  for (const [font, { item, row }] of candidates) {
    if (survey.failed.has(font)) continue;
    if (row.kind === Kind.NAMED) {
      if (!named) continue;
      item.named = named.namedParts;
    }
    let ways = null;
    if (row.chunk) {
      const module = chunks.get(row.chunk);
      ways = module?.WAYS[row.kind];
      if (!ways) continue;
    }
    await check();
    let plan = null;
    try {
      plan = await planned(ctx, item, row, survey.users, ways, check);
    } catch (e) {
      if (e instanceof Stopped) throw e;
      plan = null;
    }
    if (plan) plans.push(plan);
  }
  const coded = plans.filter((plan) => plan.codes !== null);
  let streams = new Map();
  if (coded.length) {
    const attempt = async (list) => {
      try {
        return await rewritten(reader, list, checking, survey, again, check);
      } catch (e) {
        if (e instanceof Stopped) throw e;
        return null;
      }
    };
    let made = await attempt(coded);
    // The strings of a Type 3 font can't be written again: those of the other fonts still can, as they could before it was done.
    if (made === null && coded.some((plan) => plan.row.kind === Kind.TYPE3) && coded.some((plan) => plan.row.kind !== Kind.TYPE3)) {
      for (const plan of coded) if (plan.row.kind === Kind.TYPE3) plans.splice(plans.indexOf(plan), 1);
      made = await attempt(coded.filter((plan) => plan.row.kind !== Kind.TYPE3));
    }
    // The pages' strings can't all be written again: no font of theirs is.
    if (made === null) plans.splice(0, plans.length, ...plans.filter((plan) => plan.codes === null));
    else streams = made;
  }
  if (!plans.length) return new Set();
  return commit(reader, plans, streams, survey.refs);
}

/**
 * Loads the chunk `name` (see CHUNKS), awaiting `check` every twentieth of a second while it loads, so
 * that a Cancel is heard then; null where it doesn't load.
 */
async function loadChunk(name, check) {
  const loading = Promise.resolve().then(CHUNKS[name]);
  let settled = false;
  const ended = loading.then(() => { settled = true; }, () => { settled = true; });
  while (!settled) {
    await check();
    let timer;
    await Promise.race([ended, new Promise((ok) => { timer = setTimeout(ok, 50); })]);
    clearTimeout(timer);
  }
  try {
    return await loading;
  } catch {
    return null;
  }
}

/**
 * `item`'s font written again and checked, or null. A Type 1 font's space is sized by code 32
 * where the map gives none, and pdf.js sizes it by the width of that code too. Whether another
 * letter at code 32 has the width the old one had depends on the old numbering, which a page that
 * goes decided: so where the font has a code 32 only a letter kept at it is tried. For any font
 * whose map gives no space, code 32 is the one whose width PDFBox sizes the space by: a font whose
 * first 32 letters the pages that stay explain (`settled`) keeps the letter at code 32.
 */
async function planned(ctx, item, row, users, ways, check) {
  const attempt = async (pinned) => {
    const plan = await prepare(ctx, item, row, users, ways, pinned, check);
    return plan && (await verified(ctx, plan, item, ways, check)) ? plan : null;
  };
  const lastChar = integer(get(item.font, 'LastChar')) ?? Infinity;
  const plan = row.kind === Kind.TYPE1_CODED && item.spaces.unmapped && lastChar >= PINNED ? null : await attempt(-1);
  if (plan) return plan;
  return PINNABLE.has(row.kind) && item.spaces.unmapped && item.settled >= PINNED ? attempt(PINNED) : null;
}

/**
 * One walk over everything the document's catalog leads to, the pages too. A font fails that a
 * form's list of fonts (/DR) holds and a field may be written in (see FieldFonts: the viewer draws
 * a field's text with it), that a graphics state sets (/Font: PDFium reads it otherwise), or that a
 * list of resources names which no reading started a run with, or which lists a form, a pattern, a
 * soft mask or a Type 3 font no reading came to; so does one a stream's own resources name, the
 * stream not read. Each of those could show the font's codes, and wasn't read. A list of resources
 * that only a /DR leads to is no resources of any run of content, so the last rule isn't asked of
 * it. Null when pages may be drawn from outside the page tree (/Names /Pages or /Templates):
 * nothing is done then. Gives { failed, users (how many fonts use each descendant, descriptor and
 * program), held (the noted content streams it came to), refs (the reference each of those is kept
 * under) }.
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
  const field = new FieldFonts(ctx);
  // The dictionaries and arrays an edge other than a /DR entry led to.
  const reached = new Set();
  // Each dictionary with a list of fonts that holds planned fonts, and those; the planned fonts a /DR lists.
  const resourceLists = [];
  const formFonts = new Set();
  // Each planned font and the names any list of fonts holds it under.
  const namesOf = new Map();
  const seen = new Set();
  const pending = [catalog];
  let steps = 0;
  while (pending.length) {
    const item = pending.pop();
    if (seen.has(item)) continue;
    seen.add(item);
    if (++steps % 1000 === 0) await check();
    const dict = item instanceof PDFStream ? item.dict : item instanceof PDFDict ? item : null;
    if (dict) {
      for (const [key, value] of dict.entries()) {
        const v = resolve(ctx, value);
        if (v instanceof PDFStream && noted.has(v)) held.add(v);
        if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) {
          if (key !== DR) reached.add(v);
          pending.push(v);
        }
      }
      if (!(item instanceof PDFStream)) {
        for (const descendant of items(ctx, get(dict, 'DescendantFonts'))) use(descendant);
        const descriptor = get(dict, 'FontDescriptor');
        if (descriptor instanceof PDFDict) use(descriptor);
        for (const key of PROGRAM_KEYS) use(get(dict, key));
      }
      field.note(dict);
      const fieldFonts = getDict(getDict(dict, 'DR'), 'Font');
      if (fieldFonts) for (const font of planned(fieldFonts)) formFonts.add(font);
      const list = get(dict, 'Font');
      if (list instanceof PDFArray) {
        const font = list.size() ? resolve(ctx, list.get(0)) : null;
        if (font instanceof PDFDict && fonts.has(font)) failed.add(font);
      } else if (list instanceof PDFDict) {
        for (const [name, value] of list.entries()) {
          const font = resolve(ctx, value);
          if (!(font instanceof PDFDict) || !fonts.has(font)) continue;
          const under = namesOf.get(font);
          if (under) under.add(nameOf(name));
          else namesOf.set(font, new Set([nameOf(name)]));
        }
        const listed = planned(list);
        if (listed.length) resourceLists.push([item, listed]);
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
        if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) {
          reached.add(v);
          pending.push(v);
        }
      }
    }
  }
  // Resources only a /DR leads to are no run's: a list of fonts there is judged by the fonts below.
  for (const [holder, listed] of resourceLists) {
    if (reached.has(holder) && !(starts.has(holder) && everyDrawingRead(ctx, holder, came))) for (const font of listed) failed.add(font);
  }
  for (const font of formFonts) {
    if (field.anyWay || [...(namesOf.get(font) ?? [])].some((name) => field.names.has(name))) failed.add(font);
  }
  // Where each is kept: a content stream is put in place under the same reference.
  const refs = new Map();
  if (held.size) for (const [ref, object] of ctx.enumerateIndirectObjects()) if (held.has(object) && !refs.has(object)) refs.set(object, ref);
  return { failed, users, held, refs };
}

const DR = N('DR');

/** What lets a field's font be another than its /DA's: rich text's own styles and values, a form made of XFA, a script. */
const RICH_KEYS = ['DS', 'RV', 'RC', 'XFA', 'JS'].map(N);

/** The bit of a field's flags (/Ff) that says its text is rich text (bit 26). */
const RICH_TEXT = 2 ** 25;

/**
 * What the document says of the fonts a field (or a comment that says how its text is set) may be
 * written in, noted dictionary by dictionary: the names its /DA strings set with Tf (and Helv and
 * ZaDb, which PDFBox and Acrobat take where a field has no /DA), and whether a font may be chosen
 * another way (`anyWay`): a /DA that is no plain text, can't be read or sets no font, rich text
 * (/DS, /RV, /RC, the flag in /Ff), XFA, or a script (/JS). A font a /DR lists under one of the
 * `names`, under whatever list, may be written in; with `anyWay`, every font a /DR lists may (the
 * app's FontRenumbering.FieldFonts, 4.2.0).
 */
class FieldFonts {
  constructor(ctx) {
    this.ctx = ctx;
    this.names = new Set(['Helv', 'ZaDb']);
    this.anyWay = false;
    /** Each /DA's text → the names it sets (null: it sets none, or can't be read). */
    this.known = new Map();
  }

  note(dict) {
    if (this.anyWay) return;
    if (RICH_KEYS.some((key) => dict.has(key))) {
      this.anyWay = true;
      return;
    }
    const flags = dict.has(FF) ? get(dict, 'Ff') : undefined;
    if (flags instanceof PDFNumber && Number.isInteger(flags.asNumber()) && (flags.asNumber() & RICH_TEXT) !== 0) {
      this.anyWay = true;
      return;
    }
    if (!dict.has(DA)) return;
    const style = get(dict, 'DA');
    if (style === undefined || style === PDFNull) return;
    const bytes = style instanceof PDFString || style instanceof PDFHexString ? style.asBytes() : null;
    // A byte that is 0 or past 127 (a byte order mark among them) is a /DA no viewer is taken to read alike.
    if (bytes === null || bytes.some((b) => b === 0 || b >= 0x80)) {
      this.anyWay = true;
      return;
    }
    const text = latin1(bytes);
    let named = this.known.get(text);
    if (named === undefined) {
      named = fontsNamed([style]);
      if (named !== null && !named.size) named = null;
      this.known.set(text, named);
    }
    if (named === null) this.anyWay = true;
    else for (const name of named) this.names.add(name);
  }
}

const FF = N('Ff');
const DA = N('DA');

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
export function liveCodes(item, map) {
  const live = new Set([...item.kept, ...item.spaces.codes]);
  if (map && item.spaces.unmapped && !item.kept.has(32)) live.delete(32);
  return sorted(live);
}

/**
 * What pdf.js sizes a Type 1 font's space by (its Font spaceWidth, with `widths` (PDFNumbers)
 * listed from `first`): the first width that isn't 0 among those of the codes for U+0020, U+2212,
 * 1, i and I. A code is the first the map `letters` (code → hex digits, in the order given) gives
 * that letter, else the number of the letter itself; 0 where none has a width (the app's
 * FontRenumbering.pdfjsSpace).
 */
export function pdfjsSpace(first, widths, letters) {
  for (const char of PDFJS_SPACE_CODES) {
    const hex = char.toString(16).toUpperCase().padStart(4, '0');
    let code = char;
    if (letters) for (const [at, value] of letters) if (value === hex) { code = at; break; }
    const width = widths[code - first]?.asNumber();
    if (width !== undefined && width !== 0) return width;
  }
  return 0;
}

/** `letters` (a Map) with its codes rising, as a TreeMap gives them. */
export const byCode = (letters) => new Map([...letters].sort((a, b) => a[0] - b[0]));

/**
 * The entries of a font that names its letters by a Latin encoding and keeps its codes, for the
 * codes `live` (those that stay, rising): /FirstChar, /LastChar and /Widths for them alone (the
 * others 0), and its /ToUnicode map with their letters alone. Null where that isn't understood
 * beyond doubt: the widths don't reach the codes, the map can't be read or would be left without an
 * entry, or what pdf.js sizes a space by would be another width (pdfjsSpace). Gives { entries,
 * letters (the new map, a Map code → letters, or null for a font with none) }.
 */
export function keptEntries(ctx, font, live) {
  // The codes stay; the widths of those that stay only.
  const first = integer(get(font, 'FirstChar'));
  const widths = numbers(ctx, get(font, 'Widths'));
  if (first === null || !widths || !live.length || live[0] < first || live[live.length - 1] >= first + widths.length) return null;
  const low = live[0];
  const high = live[live.length - 1];
  const all = new Set(live);
  const newWidths = [];
  for (let code = low; code <= high; code++) newWidths.push(all.has(code) ? widths[code - first] : PDFNumber.of(0));
  const entries = [
    [font, 'FirstChar', PDFNumber.of(low)], [font, 'LastChar', PDFNumber.of(high)], [font, 'Widths', ctx.obj(newWidths)],
  ];
  const map = get(font, 'ToUnicode');
  if (map !== undefined && (!(map instanceof PDFStream) || map.dict.has(N('UseCMap')))) return null;
  const text = map === undefined ? null : latin1(streamBytes(map));
  const letters = text === null ? null : mapLetters(text, 2);
  if (text !== null && !letters) return null;
  const newLetters = new Map();
  if (letters) {
    for (const code of live) if (letters.has(code)) newLetters.set(code, letters.get(code));
    // A map left without any entry is taken for none by pdf.js.
    if (!newLetters.size) return null;
  }
  // What pdf.js sizes a space by, from the widths and the map as they are and as they will be.
  if (pdfjsSpace(first, widths, letters) !== pdfjsSpace(low, newWidths, letters ? newLetters : null)) return null;
  if (text !== null) {
    const newText = withLetters(text, 2, newLetters);
    if (newText === null) return null;
    entries.push([font, 'ToUnicode', streamLike(ctx, map, latin1Bytes(newText))]);
  }
  return { entries, letters: letters ? newLetters : null };
}

/**
 * The name a Latin /Encoding of `font` gives each code (null where it gives none): the font's
 * /Encoding is the name WinAnsiEncoding or MacRomanEncoding (kinds.js), whose names are those of
 * PDFBox's tables.
 */
export function latinNamesOf(font) {
  const encoding = get(font, 'Encoding');
  const table = encoding instanceof PDFName && nameOf(encoding) === 'MacRomanEncoding' ? MAC_ROMAN : WIN_ANSI;
  return (code) => table[code] || null;
}

/** The six-letter subset tags the names `named` ([dictionary, key] pairs) have: a Set (the names are /BaseFont and /FontName entries). */
export function tagsOf(named) {
  const tags = new Set();
  for (const [dictionary, key] of named) {
    const value = get(dictionary, key);
    const name = value instanceof PDFName ? nameOf(value) : null;
    if (name !== null && /^[A-Z]{6}\+/.test(name)) tags.add(name.slice(0, 6));
  }
  return tags;
}

/** Adds to `entries` each of the names `named` that begins with the tag `old`, with `fresh` in its place. */
export function retagged(entries, named, old, fresh) {
  for (const [dictionary, key] of named) {
    const value = get(dictionary, key);
    const name = value instanceof PDFName ? nameOf(value) : null;
    if (name !== null && name.startsWith(`${old}+`)) entries.push([dictionary, key, PDFName.of(fresh + name.slice(6))]);
  }
}

/**
 * What the dictionaries of the font `plan` makes say, read as those of the font as it is, for a
 * kind whose program this file doesn't read (CFF, Type 1, Type 3: the app has PDFBox read both
 * fonts, a second reader the web has no use for; its own checks stand in for it): the space
 * PDFBox sizes (FontCleanup.seen: PDFont.getSpaceWidth, the width of the code the map gives a
 * space, else of the program's glyph for code 32 where that isn't more than 0, else the mean
 * width) is the same, the box, whether the widths are alike enough to say fixed pitch, and where
 * the map gives no space what viewers size one by (spaceWidths). The dictionaries give the first
 * of those; `programSpace` gives [what the program's glyph for code 32 is in the font as it is,
 * in the new one] (its advance, 0 for none), or null where that can't be read; it is asked only
 * where a dictionary gives none (not more than 0). The mean of a CFF font is the 500 PDFBox
 * takes for it (PDType1CFont, PDCIDFontType0), that of the others the mean of their widths. Gives
 * { before, now } (the facts of each) or null where the font is to stay as it is.
 */
export function dictionaryReading(ctx, plan, item, programSpace) {
  const { row } = plan;
  const { after, descriptor, descendant } = asItWouldBe(ctx, plan);
  const before = dictionaryFacts(ctx, plan.font, row, plan.descendant, plan.descriptor);
  const now = dictionaryFacts(ctx, after, row, descendant, descriptor);
  if (!before || !now || before.fixed !== now.fixed) return null;
  let advances = [0, 0];
  if (!(before.space > 0 && now.space > 0)) {
    advances = programSpace();
    if (!advances) return null;
  }
  const sized = (facts, advance) => (facts.space > 0 ? facts.space : advance > 0 ? advance : facts.mean);
  if (sized(before, advances[0]) !== sized(now, advances[1])) return null;
  if (before.box.length !== now.box.length || before.box.some((n, i) => n !== now.box[i])) return null;
  // Not for a Type 3 font, whose space is drawn by its own procedure: the app asks nothing of its widths there (verifiedType3).
  if (item.spaces.unmapped && row.kind !== Kind.TYPE3 && !sameWidths(before.spaced, now.spaced)) return null;
  return { before, now };
}

/** Whether a code (`code`) of the old font and `to` of the new one are as wide and copy out as the same letters (see dictionaryReading); `row`, their kind's. */
export function codeAgrees({ before, now }, row, code, to) {
  const width = before.width(code);
  if (width === null || width !== now.width(to)) return false;
  const letter = before.letter(code);
  return letter === now.letter(to) && !(letter === null && row.letters);
}

/**
 * `item`'s font written again in memory, as its kind has it (`ways`: the steps of a kind of a
 * chunk, else those here); null where it isn't understood beyond doubt. A plan: { font, row,
 * descendant, descriptor, codes (each old code's new one, -1 for a code that goes; null where codes
 * stay), size, entries ([dictionary, key, value]: the entries to set in the font, its descendant
 * and its descriptor; a null value takes the entry out), work (what a chunk's kind keeps for
 * checking the new font) }. With `pinned` (a code), that code keeps its number (see planned).
 */
async function prepare(ctx, item, row, users, ways, pinned, check) {
  if (ways) return ways.prepare(ctx, item, row, users, pinned, check);
  const { font } = item;
  // A pinned code must be one the pages that stay show.
  if (pinned >= 0 && !item.kept.has(pinned)) return null;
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
  const shaped = row.shape(ctx, { font, descendant, descriptor, program, glyphs, letters, live, item, pinned });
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
  return { font, row, descendant, descriptor, codes: shaped.codes, size, entries, work: null };
}

/** A LibreOffice font's codes, widths and glyphs in their new order: { plan, codes, letters (new code → letters), entries }; or null. */
function shapeSimple(ctx, { font, descriptor, program, glyphs, letters, live, pinned }) {
  if (!letters) return null;
  const glyphOf = simpleGlyphs(ctx, font, descriptor, program);
  if (!glyphOf || glyphOf(0) !== 0) return null;
  const last = integer(get(font, 'LastChar'));
  const widths = numbers(ctx, get(font, 'Widths'));
  if (last === null || !widths || widths.length !== last + 1 || lengthOf(live) > last + 1) return null;
  // A code the map gives no letter would copy out by its own number (PDFBox and others), which changes.
  for (const code of live) if (code !== 0 && !letters.has(code)) return null;
  const plan = reordering.plan(glyphs, live, 256, false, glyphOf, (code) => [latin1Bytes(letters.get(code)), written(widths[code])], pinned);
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
function shapeComposite(ctx, { descendant, glyphs, letters, live, pinned }) {
  if (!letters) return null;
  const listed = cidWidths(ctx, get(descendant, 'W'));
  const missing = get(descendant, 'DW');
  if (!listed || (missing !== undefined && !(missing instanceof PDFNumber))) return null;
  const widthOf = (cid) => listed.get(cid) ?? missing ?? PDFNumber.of(1000);
  if (lengthOf(live) > glyphs.count) return null;
  for (const code of live) if (code !== 0 && !letters.has(code)) return null;
  const plan = reordering.plan(glyphs, live, 0x10000, true, (code) => code, (code) => [latin1Bytes(letters.get(code)), written(widthOf(code))], pinned);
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
  const needed = item.named(ctx, font, descriptor, program, item.kept, item.spaces.codes)?.needed;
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
export function streamLike(ctx, like, bytes, level = 0) {
  const fresh = level ? ctx.stream(zlibSync(bytes, { level }), { Filter: 'FlateDecode' }) : ctx.flateStream(bytes);
  for (const [key, value] of like.dict.entries()) if (!WRITTEN.has(nameOf(key))) fresh.dict.set(key, value);
  return fresh;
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
 * What viewers size a space by where the map gives none (the app's FontRenumbering.spaceWidths). A
 * one-byte font: the width it lists for code 32 (null where it lists none). A composite font: the
 * width of code 32 as PDFBox and others find it (its /W entry, else /DW, else 1000), and the width
 * pdf.js takes (the first /W entry that isn't 0 among CIDs 32, 0x2212, 49, 105 and 73, else the
 * same). A width listed or left to /DW is one: a font whose codes are all as wide, and so is its
 * space, may be listed in another form afterwards. A list, or null where it can't be read.
 */
export function spaceWidths(ctx, font, descendant) {
  if (!descendant) {
    const first = integer(get(font, 'FirstChar'));
    if (first === null) return null;
    return [numbers(ctx, get(font, 'Widths'))?.[32 - first]?.asNumber() ?? null];
  }
  const listed = cidWidths(ctx, get(descendant, 'W'));
  if (!listed) return null;
  const dw = get(descendant, 'DW');
  const missing = dw instanceof PDFNumber ? dw.asNumber() : 1000;
  let pdfjs = missing;
  for (const cid of [32, 0x2212, 49, 105, 73]) {
    const width = listed.get(cid)?.asNumber();
    if (width !== undefined && width !== 0) {
      pdfjs = width;
      break;
    }
  }
  return [listed.get(32)?.asNumber() ?? missing, pdfjs];
}

/** Whether two lists of space widths (or nulls: not read) are the same. */
export const sameWidths = (a, b) => (a === null || b === null ? a === b : a.length === b.length && a.every((width, i) => width === b[i]));

/**
 * What the dictionaries of `font` (of the kind `row`; `descendant`, `descriptor`: where its
 * widths and its box are) say a viewer makes of it, as the app has PDFBox read it: each code's
 * width and letters, the width of its space (PDFBox's getSpaceWidth: the code the map gives a
 * space, else code 32; -1 where the font itself would have to say), the mean width (500 for a CFF
 * font, as PDFBox has it), whether pdf.js takes it for fixed-pitch, the widths of its space where
 * the map gives none, its box. Null where something of it can't be read.
 */
function dictionaryFacts(ctx, font, row, descendant, descriptor) {
  const map = get(font, 'ToUnicode');
  let letters = null;
  if (map !== undefined) {
    if (!(map instanceof PDFStream)) return null;
    letters = mapLetters(latin1(streamBytes(map)), 2 * row.size);
    if (!letters) return null;
  }
  const width = (code) => dictionaryWidth(ctx, font, code);
  let missing;
  let widths;
  if (descendant) {
    const all = cidWidths(ctx, get(descendant, 'W'));
    if (!all) return null;
    const dw = get(descendant, 'DW');
    missing = dw instanceof PDFNumber ? dw.asNumber() : 1000;
    widths = [...all.values()].map((w) => w.asNumber());
  } else {
    const list = numbers(ctx, get(font, 'Widths'));
    const first = integer(get(font, 'FirstChar'));
    if (!list || first === null) return null;
    missing = get(descriptor, 'MissingWidth') instanceof PDFNumber ? get(descriptor, 'MissingWidth').asNumber() : 0;
    widths = list.map((w) => w.asNumber());
  }
  let mean = meanOf(widths);
  if (descendant && !(mean > 0)) mean = missing;
  // PDType1CFont and PDCIDFontType0 give 500 for the average, whatever the widths say.
  if (row.kind === Kind.CFF_NAMED || row.kind === Kind.CFF_CID) mean = 500;
  let space;
  if (letters) {
    let mapping = -1;
    for (const [code, hex] of letters) if (hex === '0020' || hex === '20') mapping = code;
    space = mapping >= 0 ? width(mapping) : -1;
  } else {
    space = width(32);
  }
  if (space === null) return null;
  return {
    width, letter: (code) => letters?.get(code) ?? null, letters, space, mean, fixed: fixedPitch(widths, missing),
    spaced: spaceWidths(ctx, font, descendant), box: numbers(ctx, get(descriptor, 'FontBBox'))?.map((n) => n.asNumber()) ?? [],
  };
}

/**
 * What a viewer makes of `font` (of the kind `row`), as the app has PDFBox read it to compare a
 * font numbered again with the one it was: what its dictionaries say (see dictionaryFacts) and,
 * of its program, each code's glyph, the width of its space where the dictionaries have none
 * (PDFBox's getSpaceWidth: code 32's glyph, glyph 0 where it has none; else the mean of the
 * widths) and its box. Null where something of it can't be read.
 */
function factsOf(ctx, font, row) {
  const descendant = row.kind === Kind.COMPOSITE ? descendantOf(ctx, font) : null;
  const descriptor = getDict(descendant ?? font, 'FontDescriptor');
  const file = get(descriptor, 'FontFile2');
  if (!(file instanceof PDFStream)) return null;
  const program = streamBytes(file);
  const read = trueType(program);
  if (!read) return null;
  const facts = dictionaryFacts(ctx, font, row, descendant, descriptor);
  if (!facts) return null;
  const glyphOf = row.glyphs(ctx, font, descriptor, program);
  if (!glyphOf) return null;
  let { space } = facts;
  if (!(space > 0)) {
    // PDFBox's getWidthFromFont(32): the advance of the glyph code 32 leads to, which is glyph 0
    // (.notdef) where it leads to none; the mean only after that. A glyph past the program's
    // glyphs is glyph 0 only in a composite font (PDCIDFontType2.codeToGID: cid < numGlyphs ? cid : 0);
    // a one-byte font hands it on, and the advance of one past the long metrics is the last one's.
    const found = glyphOf(32);
    const glyph = found >= 0 && (row.kind !== Kind.COMPOSITE || found < read.count) ? found : 0;
    space = read.unitsPerEm ? (read.advance(glyph) * 1000) / read.unitsPerEm : 0;
    if (!(space > 0)) space = facts.mean;
  }
  const scale = read.unitsPerEm ? 1000 / read.unitsPerEm : 0;
  return {
    read, width: facts.width, glyph: (code) => glyphOf(code), letter: facts.letter,
    space, mean: space === 0 ? facts.mean : 0, fixed: facts.fixed, spaced: facts.spaced,
    box: facts.box.length === 4 && facts.box.some((n) => n !== 0) ? facts.box : read.box.map((n) => n * scale),
  };
}

/**
 * `plan`'s font as it would be: copies of its dictionaries with the new entries (a null value
 * takes the entry out), joined as they are in the file. { after (the font), descriptor, descendant }.
 */
export function asItWouldBe(ctx, plan) {
  const copies = new Map();
  for (const part of [plan.font, plan.descendant, plan.descriptor]) {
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
  const after = copies.get(plan.font);
  const descriptor = copies.get(plan.descriptor);
  const descendant = plan.descendant ? copies.get(plan.descendant) : null;
  if (descendant) {
    descendant.set(N('FontDescriptor'), descriptor);
    after.set(N('DescendantFonts'), ctx.obj([descendant]));
  } else {
    after.set(N('FontDescriptor'), descriptor);
  }
  return { after, descriptor, descendant };
}

/**
 * Whether `plan` makes a font that reads as the font as it is: neither damaged, the same space and
 * mean width, the same box, fixed pitch or not alike; and each code the pages that stay show, at
 * its new code, as wide, copying out as the same letters (some, for a font whose codes change),
 * drawn with a glyph of the same outline and metrics. Where the map gives no space, the widths
 * viewers size the space by (see spaceWidths) are the same too. A font whose glyphs have more
 * points to compare than POINTS isn't: parts put together from parts may make one glyph of
 * millions. `ways`: the steps of a kind of a chunk, which checks its own fonts.
 */
async function verified(ctx, plan, item, ways, check) {
  if (ways) return ways.verified(ctx, plan, item, check);
  if (!namesAlike(plan)) return false;
  const { font, row } = plan;
  const { after } = asItWouldBe(ctx, plan);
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
  if (item.spaces.unmapped && !sameWidths(before.spaced, now.spaced)) return false;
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
 * `value` as it is set in a dictionary: a new stream is registered and led to by its reference, as
 * are those a new dictionary of a plan (a Type 3 font's /CharProcs) holds.
 */
function placed(ctx, value) {
  if (value instanceof PDFStream) return ctx.register(value);
  if (value instanceof PDFDict) {
    for (const [key, item] of value.entries()) if (item instanceof PDFStream) value.set(key, ctx.register(item));
  }
  return value;
}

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
        else dictionary.set(name, placed(ctx, value));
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
