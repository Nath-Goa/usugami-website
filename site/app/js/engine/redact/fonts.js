// Fonts must not go on spelling what Redact PDF hides. A page with boxes becomes a picture, but a
// font it shared with a page that stays is still in the file, whole: its /ToUnicode map, its
// widths and its glyphs, also for the letters only the redacted page used. Many PDF makers number
// a font's glyphs as the text first uses them (LibreOffice, ReportLab), so that map reads like the
// hidden text with its repeats left out. (The app's FontCleanup.kt was ported from this.)
//
// So, before the pages become pictures: the fonts those pages show text with are found, and what
// the pages that stay show with them. A font no page that stays shows text with is emptied where
// it is. One they do use loses the codes only the pages that go show (with everyFont, every code
// those that stay don't show): their entries in /ToUnicode, /Widths (/W, /CIDToGIDMap) and
// /Encoding /Differences, and their glyphs where a code leads to its glyph beyond doubt (see blankGlyphs);
// but a code that gives the space stays, and so do the widths where a reader may size the space
// by their average (see spaceOf).
//
// A page that stays must look, and copy out, exactly as before. Whatever isn't fully understood
// here is therefore left whole: an operator or an operand that isn't as the PDF format has it, a
// resource a name doesn't lead to, text shown where it isn't clear with which font, a font kind,
// an encoding or a map this doesn't know. If a page that stays can't be read at all, no font it
// can reach is touched: it might show any letter of any of them.
//
// A font that numbers its codes in the order the document first showed them (LibreOffice, cairo)
// still tells something once it has forgotten: a code a page that stays shows too keeps its
// number, and a low number on a later page says an earlier page showed that letter first. Such
// fonts are found as the app's FontCleanup finds them (tells, mayTellUnseen). Redact PDF hands
// forgetFonts a way to load renumber.js (the app's FontRenumbering, 4.1.0), which numbers those it
// understands beyond doubt again; the others are counted, for Redact PDF to say so. This file
// doesn't import it, nor tokens.js, reordering.js and sha256.js, which only it uses: Reorganize,
// Merge and Split never number fonts again, and Redact loads them only for a PDF whose pages that
// go show a font of a kind of kinds.js.
import {
  N, get, getDict, getArray, getName, getNumber, resolve, items, streamBytes, dictOf, nameOf,
  PDFDict, PDFArray, PDFStream, PDFRawStream, PDFRef, PDFName, PDFNumber, PDFString, PDFHexString,
} from './objects.js';
import { Name, Str, tokenize, contentStreams } from './content.js';
import { shapeOf, byFirstUse } from './kinds.js';
import { STANDARD, MAC_ROMAN, WIN_ANSI, glyphToUnicode } from '../flatten/encodings.js';

/** Every code of a font counts as shown: how its text is written isn't understood. */
const ALL = Symbol('all');

/** Text shown while it isn't known which font is set (inside a soft mask's or a pattern's own drawing). */
const UNKNOWN = Symbol('unknown');

/** A content stream that isn't as the PDF format has it, or more than this reads. */
class NotUnderstood extends Error {}

const MAX_DEPTH = 32;
const MAX_OPERATIONS = 3_000_000;

/** How many codes must rise in the order first shown before a font is said to number them so (the app's MIN_ORDERED). */
const MIN_ORDERED = 8;

/** How many are enough when they count up one by one from 0 or 1 (the app's MIN_COUNTED). */
const MIN_COUNTED = 3;

// ---- Reading what pages show ----

/**
 * What each operator takes: n a number, N a name, s a string, a an array. Anything else in a
 * content stream means it wasn't read as a viewer reads it (damage, or bytes of an inline image
 * taken for operators), and then nothing can be said of the text it shows.
 */
const OPERANDS = {
  b: '', B: '', 'b*': '', 'B*': '', BMC: 'N', BT: '', c: 'nnnnnn', cm: 'nnnnnn', CS: 'N', cs: 'N', d: 'an', d0: 'nn', d1: 'nnnnnn', Do: 'N',
  EMC: '', ET: '', f: '', F: '', 'f*': '', G: 'n', g: 'n', gs: 'N', h: '', i: 'n', j: 'n', J: 'n', K: 'nnnn', k: 'nnnn', l: 'nn', m: 'nn', M: 'n',
  MP: 'N', n: '', q: '', Q: '', re: 'nnnn', RG: 'nnn', rg: 'nnn', ri: 'N', s: '', S: '', sh: 'N', 'T*': '', Tc: 'n', Td: 'nn', TD: 'nn', Tf: 'Nn',
  Tj: 's', TJ: 'a', TL: 'n', Tm: 'nnnnnn', Tr: 'n', Ts: 'n', Tw: 'n', Tz: 'n', v: 'nnnn', w: 'n', W: '', 'W*': '', y: 'nnnn', "'": 's', '"': 'nns',
};

/**
 * The two operators that mark a stretch a viewer may not know every operator of (BX, EX): they
 * draw nothing. Acrobat 4 and 5 put shadings in one. Read as such for Redact PDF (`stretches`, the
 * app's FontCleanup since 4.1.0); Reorganize, Merge and Split still take them for content they
 * can't read.
 */
const STRETCH = new Set(['BX', 'EX']);

const isKind = (value, kind) => (kind === 'n' ? typeof value === 'number'
  : kind === 'N' ? value instanceof Name
    : kind === 's' ? value instanceof Str
      : Array.isArray(value));

/** Whether an operator has the operands the PDF format gives it. */
function wellFormed(op, args) {
  const kinds = OPERANDS[op];
  if (kinds !== undefined) return args.length === kinds.length && args.every((a, i) => isKind(a, kinds[i]));
  switch (op) {
    case 'BI':
      return args.length === 1 && args[0] instanceof Map;
    case 'BDC': case 'DP':
      return args.length === 2 && args[0] instanceof Name && (args[1] instanceof Name || args[1] instanceof Map);
    case 'SC': case 'sc':
      return args.length >= 1 && args.length <= 32 && args.every((a) => typeof a === 'number');
    case 'SCN': case 'scn': {
      // Colour values, and a pattern's name last.
      const values = args[args.length - 1] instanceof Name ? args.slice(0, -1) : args;
      return args.length >= 1 && values.length <= 32 && values.every((a) => typeof a === 'number');
    }
    default:
      return false;
  }
}

/** How many bytes of a string make one code of `font`: 1, 2, or 0 when that isn't understood. */
function codeBytes(font) {
  switch (getName(font, 'Subtype')) {
    case 'Type1': case 'MMType1': case 'TrueType': case 'Type3':
      return 1;
    case 'Type0': {
      // Two bytes a code, each code its CID. Another CMap may take one to four bytes for a code.
      const encoding = get(font, 'Encoding');
      const name = encoding instanceof PDFName ? encoding.decodeText() : null;
      return name === 'Identity-H' || name === 'Identity-V' ? 2 : 0;
    }
    default:
      return 0;
  }
}

// ---- What a run of content is (the app's FontRenumbering.Origin and Source) ----

/** What a run of content is: a page's, a form's or an annotation's look, or anything else (a pattern, a soft mask, a Type 3 glyph). */
export const PAGE = 0;
export const FORM = 1;
export const OTHER = 2;

/** What may make a font's codes unsafe to write again in a run of content (the app's FontRenumbering.Met). */
export const Met = Object.freeze({ IMAGE: 'image', SPACING: 'spacing', UNMATCHED_Q: 'unmatched-q' });

/**
 * `origin`'s parts decoded, in a row, a line feed after each: part i from starts[i] to ends[i].
 * An origin is { key (the page, or the stream), parts (its content streams), kind, resources,
 * font (set at its start), inherits (a form without resources of its own that takes those of
 * something other than its page: the PDF standard says the page's, viewers differ) }.
 */
export class Source {
  constructor(origin, bytes, starts, ends) {
    this.origin = origin;
    this.bytes = bytes;
    this.starts = starts;
    this.ends = ends;
  }

  /** The part that holds all of `string` (a Str with from and to), or -1. */
  partOf(string) {
    const at = this.partStarting(string.from);
    return at >= 0 && string.to <= this.ends[at] ? at : -1;
  }

  /** The part a string starting at `from` starts in, or -1. */
  partStarting(from) {
    let low = 0;
    let high = this.starts.length - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      if (from < this.starts[middle]) high = middle - 1;
      else if (from >= this.ends[middle]) low = middle + 1;
      else return middle;
    }
    return -1;
  }
}

/**
 * What `origin` says to read: its streams decoded (by `decode`, pdf-lib's reading where it gives
 * null), in a row, a line feed after each, and where each starts. Throws when one can't be decoded.
 */
export function sourceOf(origin, decode = null) {
  const parts = origin.parts.map((stream) => decode?.(stream) ?? streamBytes(stream));
  const bytes = new Uint8Array(parts.reduce((sum, p) => sum + p.length + 1, 0));
  const starts = new Int32Array(parts.length);
  const ends = new Int32Array(parts.length);
  let at = 0;
  parts.forEach((part, i) => {
    starts[i] = at;
    bytes.set(part, at);
    at += part.length;
    ends[i] = at;
    bytes[at++] = 10;
  });
  return new Source(origin, bytes, starts, ends);
}

/**
 * Reads content streams as a viewer runs them, and keeps which codes are shown with which font.
 * `watch` is told of each string shown and of what may make a font's codes unsafe to write again
 * (renumber.js's Checking and its reading again); it reads each run from its bytes with the
 * strings' places (its `tokens`, tokens.js). `shallow`: only the page's or form's own content is read, again,
 * not the forms, patterns, soft masks or glyphs it draws. `noting`: what each run started with and
 * what was come to is kept (starts, came). (The app's FontCleanup.Reading, 4.1.0.)
 */
class Reading {
  /** `stretches`: BX and EX are read, as drawing nothing (see STRETCH). */
  constructor(reader, { stretches = false, watch = null, shallow = false, noting = false, decode = null } = {}) {
    this.reader = reader;
    this.stretches = stretches;
    /** With `watch`: what reads a content stream's bytes, before pdf-lib (see sourceOf). */
    this.decode = decode;
    this.watch = watch;
    this.shallow = shallow;
    this.noting = noting;
    /** Font dictionary → the codes shown with it (a Set), or ALL. A font set but never shown has an empty Set. */
    this.shown = new Map();
    this.budget = MAX_OPERATIONS;
    /** Forms, patterns, soft masks and Type 3 fonts already read: object → font → the resources each was read under. */
    this.read = new Map();
    this.sizes = new Map();
    /** Font dictionary → a flag for each of its codes already in its Set (a page shows most of them again and again): 1 seen, 2 shown bare. */
    this.flags = new Map();
    /**
     * With `noting`: font dictionary → the codes shown bare, in a page's own content (not a form's
     * or a look's), outside every marked-content sequence with /ActualText. Text in such a
     * sequence is copied out as that says, whatever the font's map gives its codes (the app's
     * FontCleanup.Codes.bare, 4.2.0).
     */
    this.bare = new Map();
    /** The place in the document of the page being read: its first index in the page list. */
    this.place = 0;
    /** Font dictionary → each code once, in the order first shown: [place, code, place, code, …]. */
    this.firsts = new Map();
    /** With `noting`: the resources each run started with, and the forms, patterns, soft masks and Type 3 fonts come to; never cleared. */
    this.starts = new Set();
    this.came = new Set();
    /** The resources of the page being read. */
    this.pageResources = null;
    /** The resources of a look without its own, which then names nothing. */
    this.none = PDFDict.withContext(reader.ctx);
  }

  /** Whether `item` is yet to be read under `font` and `resources`, noting that it now is (the app's Under). */
  firstTime(item, font, resources) {
    let byFont = this.read.get(item);
    if (!byFont) this.read.set(item, byFont = new Map());
    let under = byFont.get(font);
    if (!under) byFont.set(font, under = new Set());
    if (under.has(resources)) return false;
    under.add(resources);
    return true;
  }

  /** Notes that `font` is set: with a Type 3 font come its glyphs' own drawings, which may show text too. */
  select(font, resources, depth) {
    if (!this.shown.has(font)) this.shown.set(font, new Set());
    if (getName(font, 'Subtype') !== 'Type3') return;
    if (this.noting) this.came.add(font);
    if (this.shallow) return;
    const own = getDict(font, 'Resources') ?? resources;
    // Read once for each list of resources it is read with: a font without its own takes the page's.
    if (!this.firstTime(font, font, own)) return;
    if (depth >= MAX_DEPTH) throw new NotUnderstood();
    const procs = getDict(font, 'CharProcs');
    if (!procs) return;
    for (const [key] of procs.entries()) {
      const proc = get(procs, key.decodeText());
      if (!(proc instanceof PDFStream)) throw new NotUnderstood();
      // A glyph is drawn with the graphics state of the text it is part of: its font is this one.
      this.run({ key: proc, parts: [proc], kind: OTHER, resources: own, font, inherits: false }, depth + 1);
    }
  }

  show(font, bytes, bare = false) {
    // No font set: nothing is drawn.
    if (font === null) return;
    if (font === UNKNOWN) throw new NotUnderstood();
    // Read again only for where the strings are (the watch is told of them).
    if (this.shallow) return;
    let codes = this.shown.get(font);
    if (codes === ALL) return;
    if (!codes) this.shown.set(font, codes = new Set());
    let size = this.sizes.get(font);
    if (size === undefined) this.sizes.set(font, size = codeBytes(font));
    if (!size || bytes.length % size) {
      this.shown.set(font, ALL);
      return;
    }
    let flags = this.flags.get(font);
    if (!flags) this.flags.set(font, flags = new Uint8Array(size === 1 ? 0x100 : 0x10000));
    let firsts = this.firsts.get(font);
    if (!firsts) this.firsts.set(font, firsts = []);
    let barely = null;
    for (let i = 0; i < bytes.length; i += size) {
      const code = size === 1 ? bytes[i] : (bytes[i] << 8) | bytes[i + 1];
      const flag = flags[code];
      if (flag) {
        // Seen before; shown bare for the first time now?
        if (bare && !(flag & 2)) {
          flags[code] = flag | 2;
          (barely ??= this.bareOf(font)).add(code);
        }
        continue;
      }
      flags[code] = bare ? 3 : 1;
      codes.add(code);
      firsts.push(this.place, code);
      if (bare) (barely ??= this.bareOf(font)).add(code);
    }
  }

  /** The codes shown bare with `font` (see `bare`), a Set. */
  bareOf(font) {
    let codes = this.bare.get(font);
    if (!codes) this.bare.set(font, codes = new Set());
    return codes;
  }

  /**
   * Reads `stream` (a form or a look, `kind` FORM; a pattern's cell, a soft mask's group, OTHER)
   * once for each font and resources it is read under: a form without resources of its own shows
   * its text with the fonts of whatever draws it, which may name another font the same.
   */
  inner(stream, resources, font, depth, kind) {
    if (depth >= MAX_DEPTH) throw new NotUnderstood();
    const ownResources = getDict(stream.dict, 'Resources');
    const own = ownResources ?? resources;
    if (this.noting) this.came.add(stream);
    // Read already, or being read (a form that draws itself).
    if (!this.firstTime(stream, font, own)) return;
    this.run({ key: stream, parts: [stream], kind, resources: own, font, inherits: !ownResources && own !== this.pageResources }, depth + 1);
  }

  /** Runs what `origin` says (see Source), as a viewer does, with its resources and the font set at its start. */
  run(origin, depth = 0) {
    const { reader, watch } = this;
    let source = null;
    let ops;
    if (watch) {
      // Read from its bytes, each string with its place.
      source = sourceOf(origin, this.decode);
      ops = watch.tokens(source.bytes);
    } else {
      ops = origin.kind === PAGE ? pageOps(reader, origin.key) : reader.streamOps(origin.key);
    }
    if (!this.shallow && (this.budget -= ops.length) < 0) throw new NotUnderstood();
    const { resources } = origin;
    if (this.noting) this.starts.add(resources);
    watch?.began(source, ops);
    let { font } = origin;
    const saved = [];
    // With `noting`: the marked-content sequences open, each whether it has an /ActualText, and how
    // many have; and whether this is a page's own content. A code is shown bare there, outside them all.
    const marks = [];
    let spans = 0;
    const own = this.noting && origin.kind === PAGE;
    const named = (kind, operand) => {
      const value = reader.resource(resources, kind, operand);
      // A name that leads nowhere: a viewer may look further than this does.
      if (value === null) throw new NotUnderstood();
      return value;
    };
    for (const { op, args } of ops) {
      if (!wellFormed(op, args) && !(this.stretches && STRETCH.has(op) && !args.length)) throw new NotUnderstood();
      switch (op) {
        case 'q':
          saved.push(font);
          break;
        case 'Q':
          if (saved.length) font = saved.pop();
          else watch?.met(Met.UNMATCHED_Q);
          break;
        case 'Tf': {
          const set = named('Font', args[0]);
          if (!(set instanceof PDFDict)) throw new NotUnderstood();
          font = set;
          this.select(font, resources, depth);
          break;
        }
        case 'gs': {
          const state = named('ExtGState', args[0]);
          if (!(state instanceof PDFDict)) throw new NotUnderstood();
          const pair = get(state, 'Font');
          if (pair !== undefined) {
            const set = pair instanceof PDFArray ? resolve(reader.ctx, pair.get(0)) : null;
            if (!(set instanceof PDFDict)) throw new NotUnderstood();
            font = set;
            this.select(font, resources, depth);
          }
          const mask = get(state, 'SMask');
          if (mask instanceof PDFDict) {
            const group = get(mask, 'G');
            if (!(group instanceof PDFStream)) throw new NotUnderstood();
            if (!this.shallow) this.inner(group, resources, UNKNOWN, depth, OTHER);
          }
          break;
        }
        // Word spacing widens what code 32 shows, whichever letter it is.
        case 'Tw':
          if (args[0] !== 0) watch?.met(Met.SPACING);
          break;
        case 'BMC':
          if (own) marks.push(false);
          break;
        case 'BDC':
          if (own) {
            const span = hasActualText(args[1], this.reader, resources);
            marks.push(span);
            if (span) spans++;
          }
          break;
        case 'EMC':
          if (own && marks.length && marks.pop()) spans--;
          break;
        case 'Tj': case "'":
          watch?.shown(font, args[0]);
          this.show(font, args[0].bytes, own && spans === 0);
          break;
        case '"':
          if (args[0] !== 0) watch?.met(Met.SPACING);
          watch?.shown(font, args[2]);
          this.show(font, args[2].bytes, own && spans === 0);
          break;
        case 'TJ':
          for (const item of args[0]) {
            if (item instanceof Str) {
              watch?.shown(font, item);
              this.show(font, item.bytes, own && spans === 0);
            } else if (typeof item !== 'number') throw new NotUnderstood();
          }
          break;
        // An inline image's bytes may have been taken for anything: where a string is isn't sure.
        case 'BI':
          watch?.met(Met.IMAGE);
          break;
        case 'Do': {
          const xobject = named('XObject', args[0]);
          if (!(xobject instanceof PDFStream)) throw new NotUnderstood();
          // A form is drawn with the graphics state as it is, the font too. A kind other than a
          // form or an image isn't known to show no text.
          const subtype = getName(xobject.dict, 'Subtype');
          if (subtype === 'Form') {
            if (!this.shallow) this.inner(xobject, resources, font, depth, FORM);
          } else if (subtype !== 'Image') throw new NotUnderstood();
          break;
        }
        case 'scn': case 'SCN': {
          const last = args[args.length - 1];
          if (!(last instanceof Name)) break;
          const pattern = named('Pattern', last);
          if (pattern instanceof PDFStream) {
            if (!this.shallow) this.inner(pattern, resources, UNKNOWN, depth, OTHER);
          } else if (!(pattern instanceof PDFDict)) throw new NotUnderstood();
          else {
            // A shading pattern may set a graphics state, and its soft mask is content that may
            // show text too (cleanup.js's namedBy reads it so).
            const state = get(pattern, 'ExtGState');
            if (state !== undefined && !(state instanceof PDFDict)) throw new NotUnderstood();
            const mask = get(state, 'SMask');
            if (mask instanceof PDFDict) {
              const group = get(mask, 'G');
              if (!(group instanceof PDFStream)) throw new NotUnderstood();
              if (!this.shallow) this.inner(group, resources, UNKNOWN, depth, OTHER);
            }
          }
          break;
        }
        default:
          break;
      }
    }
    watch?.ran(source);
  }

  /** Reads what `origin` says again, alone (see `shallow`), telling the watch of it; false where it can't be read to its end. */
  again(origin) {
    try {
      this.run(origin, 0);
      return true;
    } catch {
      return false;
    }
  }

  /** Reads a page: its content, and every look of each of its annotations. Throws NotUnderstood. */
  page(node) {
    const { reader } = this;
    const { ctx } = reader;
    // At most so many operators for each page, not for the whole PDF.
    this.budget = MAX_OPERATIONS;
    try {
      const resources = reader.resourcesOf(node) ?? this.none;
      this.pageResources = resources;
      this.run({ key: node, parts: contentStreams(ctx, node), kind: PAGE, resources, font: null, inherits: false }, 0);
      for (const annotation of items(ctx, get(node, 'Annots'))) {
        if (!(annotation instanceof PDFDict)) continue;
        for (const look of looksOf(ctx, annotation)) this.inner(look, this.none, null, 0, FORM);
      }
    } catch (e) {
      // What was being read when it failed was noted as read, and isn't: the next page that draws
      // it must fail on it too, not pass it over. What the watch was told of it is half a
      // reading, which it forgets.
      this.read.clear();
      this.watch?.abandoned();
      throw e instanceof NotUnderstood ? e : new NotUnderstood();
    }
  }
}

/**
 * Whether the properties of a marked-content sequence (`properties`, BDC's operand: an inline
 * dictionary, or the name of one among the /Properties of `resources`) give it an /ActualText. A
 * name that leads nowhere is taken to: what it names is not known (the app's
 * FontCleanup.hasActualText, 4.2.0).
 */
function hasActualText(properties, reader, resources) {
  if (properties instanceof Map) return properties.has('ActualText');
  if (properties instanceof Name) {
    const named = reader.resource(resources, 'Properties', properties);
    return !(named instanceof PDFDict) || named.has(N('ActualText'));
  }
  return true;
}

/** A page's operators: those the reader has kept, or read here and not kept (a long PDF has many pages). */
function pageOps(reader, node) {
  const kept = reader.pages.get(node);
  if (kept) return kept;
  const parts = contentStreams(reader.ctx, node).map((s) => streamBytes(s));
  // One stream reads the same without the line end put after each.
  if (parts.length === 1) return tokenize(parts[0]);
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length + 1, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
    all[at++] = 10;
  }
  return tokenize(all);
}

/**
 * Every stream an annotation may be drawn with: those of its /AP (its normal, rollover and down
 * looks, in each state), and a button's icons (/MK /I, /RI, /IX), which a viewer draws the button
 * with when it makes its look again.
 */
function looksOf(ctx, annotation) {
  const out = [];
  const ap = get(annotation, 'AP');
  if (ap instanceof PDFDict) {
    for (const [key] of ap.entries()) {
      const look = get(ap, key.decodeText());
      if (look instanceof PDFStream) out.push(look);
      else if (look instanceof PDFDict) {
        for (const [state] of look.entries()) {
          const one = get(look, state.decodeText());
          if (one instanceof PDFStream) out.push(one);
        }
      }
    }
  }
  const more = get(annotation, 'MK');
  if (more instanceof PDFDict) {
    for (const key of ['I', 'RI', 'IX']) {
      const icon = get(more, key);
      if (icon instanceof PDFStream && getName(icon.dict, 'Subtype') === 'Form') out.push(icon);
    }
  }
  return out;
}

/** Whether `object` is a font a page sets (not the font inside a composite font). */
const isFont = (object) => object instanceof PDFDict && getName(object, 'Type') === 'Font' &&
  !['CIDFontType0', 'CIDFontType2'].includes(getName(object, 'Subtype'));

/**
 * Walks everything reachable from `start`, calling visit(object) for each dictionary, array and
 * stream once; stops as soon as visit returns true, and says so. A page or a node of the page
 * tree isn't walked into (a link leads to one, an annotation's /P, a page's /Parent), unless
 * `pages` says so.
 *
 * Every key is followed, /P and /Parent too. They lead up to a page or a field in an annotation,
 * but in a list of resources they are names like any other: a page whose font is named /P shows
 * its text with it, and to pass that name over was to take the font for one no page that stays
 * can reach, and empty it under the page. Following them reaches more at most (a field's other
 * widgets), which only means a page more is read, or a font more left whole.
 *
 * `seen`, shared by several walks, keeps each from going again where another went.
 */
function walk(ctx, start, visit, pages = false, seen = new Set()) {
  const first = resolve(ctx, start);
  const pending = [first];
  while (pending.length) {
    const item = pending.pop();
    if (item == null || seen.has(item)) continue;
    seen.add(item);
    if (!pages && item !== first && item instanceof PDFDict && ['Page', 'Pages'].includes(getName(item, 'Type'))) continue;
    if (visit(item) === true) return true;
    const dict = dictOf(item);
    if (dict) {
      for (const [, value] of dict.entries()) {
        const v = value instanceof PDFRef ? ctx.lookup(value) : value;
        if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) pending.push(v);
      }
    } else if (item instanceof PDFArray) {
      for (let i = 0; i < item.size(); i++) {
        const v = resolve(ctx, item.get(i));
        if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) pending.push(v);
      }
    }
  }
  return false;
}

/**
 * The names of the fonts `styles` set (each a /DA: a few operators that end with the font's name
 * and size before Tf), as a Set; null if one of them is no text (the app's FontCleanup.fontsNamed).
 */
function fontsNamed(styles) {
  const names = new Set();
  for (const style of styles) {
    if (style == null) continue;
    if (!(style instanceof PDFString || style instanceof PDFHexString)) return null;
    for (const { op, args } of tokenize(style.asBytes())) {
      if (op === 'Tf') for (const arg of args) if (arg instanceof Name) names.add(arg.name);
    }
  }
  return names;
}

/** Whether `font`, or the font a composite one is made of, comes with its program. */
function embedded(ctx, font) {
  return [font, ...items(ctx, get(font, 'DescendantFonts'))].some((part) => {
    const descriptor = getDict(part, 'FontDescriptor');
    return descriptor != null && ['FontFile', 'FontFile2', 'FontFile3'].some((key) => descriptor.has(N(key)));
  });
}

/** Adds to `into` the fonts reachable from `start`. */
function fontsUnder(ctx, start, into) {
  walk(ctx, start, (object) => {
    if (isFont(object)) into.add(object);
  });
}

// ---- /ToUnicode ----

const HEX = '<([0-9A-Fa-f\\s]*)>';
const CHAR_ENTRY = new RegExp(`${HEX}\\s*${HEX}`, 'y');
const RANGE_ENTRY = new RegExp(`${HEX}\\s*${HEX}\\s*(?:${HEX}|\\[((?:\\s*<[0-9A-Fa-f\\s]*>)*\\s*)\\])`, 'y');
const SECTION = /(\d+)(\s+)begin(bfchar|bfrange)([\s\S]*?)end\3/g;

const hexValue = (hex) => {
  const digits = hex.replace(/\s/g, '');
  return digits.length && digits.length <= 8 ? parseInt(digits, 16) : NaN;
};
const hexOf = (value, digits) => `<${value.toString(16).toUpperCase().padStart(digits, '0')}>`;

/**
 * A /ToUnicode map's text without the codes `dropped` says to drop: { text, changed }, or null
 * when the map isn't fully understood. A map that loses nothing stays as it was written.
 * Otherwise its bfchar and bfrange sections are written again as one block (the app's
 * FontForgetting.withoutCodes, 4.2.0), the entries that stay as they were written and in their
 * order; a range that loses a code in its middle becomes two. The block depends only on the
 * entries that stay: sections of one kind that follow each other become one run, at most a
 * hundred entries to a section, no emptied section leaves white space behind, so two maps that
 * differ only in the codes that went give the same bytes. Where something other than white space
 * stands between two sections, each section is written by itself instead. A range that counts its
 * letters up from one (rather than listing them) is only cut where that count stays within the
 * last byte, where every viewer agrees what it gives. A map the cut would leave without any entry
 * keeps one: the lowest code it drops, given U+FFFD. pdf.js takes an empty map for none, and makes
 * one of its own from the font's encoding instead, also for the codes the pages that stay show.
 * Not a space: PDFBox takes the code a map gives a space for the font's space. The lowest: pdf.js
 * reads an entry of glyph 0 in a composite font's /CIDToGIDMap only for a code the map has, and
 * takes a /CIDToGIDMap it reads no entry of for none; with the lowest code it reads one exactly
 * where it did. A string of an odd number of digits, which viewers read each their own way,
 * leaves the map whole.
 */
export function withoutCodes(text, dropped) {
  if (/\busecmap\b/.test(text)) return null;
  // Nothing but the sections it finds may hold a mapping.
  const found = [...text.matchAll(SECTION)];
  if ((text.match(/begin(?:bfchar|bfrange)/g) ?? []).length !== found.length) return null;
  // The lowest code dropped, as written: { code, digits }.
  let lowest = null;
  const drop = (code, digits) => {
    if (!lowest || code < lowest.code) lowest = { code, digits };
  };
  const parts = [];
  for (const one of found) {
    const part = cutSection(one, dropped, drop);
    if (!part) return null;
    parts.push(part);
  }
  if (!parts.some((part) => part.cut)) return { text, changed: false };
  const plain = parts.every((part, i) => i === 0 || blankBetween(text, parts[i - 1].end, part.start));
  const live = parts.filter((part) => part.entries.length);
  let out;
  if (plain) {
    // Where an entry goes, the sections are written again as one block, from where the first
    // began to where the last ended: the entries that stay, in their order, a hundred to a
    // section, as if the map had been written so. No section left empty leaves a line of white
    // space, and how the entries fall into sections no longer says in which of them the entries
    // that went stood.
    out = text.slice(0, parts[0].start);
    let first = true;
    for (let from = 0; from < live.length;) {
      let to = from;
      const entries = [];
      while (to < live.length && live[to].kind === live[from].kind) for (const entry of live[to++].entries) entries.push(entry);
      for (let i = 0; i < entries.length; i += 100) {
        if (!first) out += '\n';
        first = false;
        out += sectionOf(live[from].gap, live[from].kind, entries.slice(i, i + 100));
      }
      from = to;
    }
    // A map left without an entry keeps one (above); the white space after the last section stays.
    if (first) out += sectionOf(parts.find((part) => part.had).gap, 'bfchar', [`${hexOf(lowest.code, lowest.digits)} <FFFD>`]);
    out += text.slice(parts[parts.length - 1].end);
  } else {
    // Something other than white space stands between two sections: each is written by itself.
    out = '';
    let copied = 0;
    // A map left without an entry keeps one, in the first section that listed any.
    let spare = !live.length;
    for (const part of parts) {
      out += text.slice(copied, part.start);
      copied = part.end;
      if (spare && part.had) {
        spare = false;
        out += sectionOf(part.gap, 'bfchar', [`${hexOf(lowest.code, lowest.digits)} <FFFD>`]);
      } else {
        out += part.alone(text);
      }
    }
    out += text.slice(copied);
  }
  return { text: out, changed: true };
}

/** A section of `kind` (bfchar or bfrange) with `entries` and `gap` after its count. */
const sectionOf = (gap, kind, entries) => `${entries.length}${gap}begin${kind}\n${entries.join('\n')}\nend${kind}`;

/** Whether `text` holds only white space from `from` to `to`. */
function blankBetween(text, from, to) {
  for (let i = from; i < to; i++) if (!isMapSpace(text[i])) return false;
  return true;
}

/**
 * The section `found` (a match of SECTION) holds, without the codes `dropped` says to drop:
 * { start, end, kind, gap, entries (those that stay, as written), cut (whether any went), had
 * (whether it listed any), alone(text) (the section written by itself) }; null when it isn't
 * understood. `drop(code, digits)` is told of each code that goes, as written.
 */
function cutSection(found, dropped, drop) {
  const [whole, , gap, kind, body] = found;
  const entries = [];
  let cutHere = false;
  let at = 0;
  const skip = () => {
    const m = /\s*/y;
    m.lastIndex = at;
    at += m.exec(body)[0].length;
  };
  skip();
  while (at < body.length) {
    const pattern = kind === 'bfchar' ? CHAR_ENTRY : RANGE_ENTRY;
    pattern.lastIndex = at;
    const m = pattern.exec(body);
    if (!m) return null;
    at += m[0].length;
    skip();
    // A string of an odd number of digits: pdf.js drops the last one, the format says to add a
    // 0, so viewers read the entry, and any range cut from it, each their own way.
    if (m[0].match(/<[^>]*>/g).some((hex) => hex.replace(/[<>\s]/g, '').length % 2)) return null;
    if (kind === 'bfchar') {
      const code = hexValue(m[1]);
      if (Number.isNaN(code)) return null;
      if (dropped(code)) {
        cutHere = true;
        drop(code, m[1].replace(/\s/g, '').length);
      } else entries.push(m[0]);
      continue;
    }
    const low = hexValue(m[1]);
    const high = hexValue(m[2]);
    if (Number.isNaN(low) || Number.isNaN(high) || high < low || high - low > 0xFFFF) return null;
    const digits = m[1].replace(/\s/g, '').length;
    const listed = m[4] !== undefined ? m[4].match(/<[0-9A-Fa-f\s]*>/g) ?? [] : null;
    if (listed && listed.length < high - low + 1) return null;
    let cut = false;
    for (let code = low; code <= high && !cut; code++) {
      cut = dropped(code);
      if (cut) drop(code, digits);
    }
    if (!cut) {
      entries.push(m[0]);
      continue;
    }
    cutHere = true;
    const first = listed ? null : m[3].replace(/\s/g, '');
    // The runs of codes that stay.
    for (let from = low; from <= high; from++) {
      if (dropped(from)) continue;
      let to = from;
      while (to < high && !dropped(to + 1)) to++;
      if (listed) {
        entries.push(`${hexOf(from, digits)} ${hexOf(to, digits)} [${listed.slice(from - low, to - low + 1).join(' ')}]`);
      } else {
        // Counted up in its last byte: no further than that byte goes.
        const last = first.length >= 2 ? parseInt(first.slice(-2), 16) : NaN;
        if (Number.isNaN(last) || last + (high - low) > 0xFF) return null;
        const start = first.slice(0, -2) + (last + from - low).toString(16).toUpperCase().padStart(2, '0');
        entries.push(`${hexOf(from, digits)} ${hexOf(to, digits)} <${start}>`);
      }
      from = to;
    }
  }
  const start = found.index;
  return {
    start, end: start + whole.length, kind, gap, entries, cut: cutHere, had: body.includes('<'),
    // The section by itself: as it was where it lost nothing, else the entries that stay, at most a hundred to a section.
    alone(text) {
      if (!cutHere) return text.slice(start, start + whole.length);
      let sections = '';
      for (let i = 0; i < entries.length; i += 100) sections += `${i ? '\n' : ''}${sectionOf(gap, kind, entries.slice(i, i + 100))}`;
      return sections;
    },
  };
}

/**
 * The codes a /ToUnicode map gives a space (U+0020), every way a viewer may read them: a Set, or
 * null when the map isn't fully understood (as withoutCodes reads it). A range counted up from a
 * letter gives a space where it counts up to one as one number (pdf.js) or in its last byte alone
 * (PDFBox).
 */
export function spaceCodesOf(text) {
  if (/\busecmap\b/.test(text)) return null;
  if ((text.match(/begin(?:bfchar|bfrange)/g) ?? []).length !== (text.match(SECTION) ?? []).length) return null;
  const out = new Set();
  const isSpace = (hex) => hex === '20' || hex === '0020';
  const blank = /\s*/y;
  for (const [, , , kind, body] of text.matchAll(SECTION)) {
    const pattern = kind === 'bfchar' ? CHAR_ENTRY : RANGE_ENTRY;
    blank.lastIndex = 0;
    let at = blank.exec(body)[0].length;
    while (at < body.length) {
      pattern.lastIndex = at;
      const m = pattern.exec(body);
      if (!m) return null;
      at += m[0].length;
      blank.lastIndex = at;
      at += blank.exec(body)[0].length;
      const hexes = m[0].match(/<[^>]*>/g).map((hex) => hex.replace(/[<>\s]/g, '').toUpperCase());
      // A string of an odd number of digits: viewers read it each their own way.
      if (hexes.some((hex) => hex.length % 2)) return null;
      const low = hexValue(m[1]);
      if (Number.isNaN(low)) return null;
      if (kind === 'bfchar') {
        if (isSpace(hexes[1])) out.add(low);
        continue;
      }
      const high = hexValue(m[2]);
      if (Number.isNaN(high) || high < low || high - low > 0xFFFF) return null;
      if (m[4] !== undefined) {
        const listed = hexes.slice(2);
        if (listed.length < high - low + 1) return null;
        for (let k = 0; k <= high - low; k++) if (isSpace(listed[k])) out.add(low + k);
        continue;
      }
      const first = hexes[2];
      // Two letters or more never make one space.
      if (!first.length || first.length > 4) continue;
      const start = parseInt(first, 16);
      const last = parseInt(first.slice(-2), 16);
      const zeros = /^0*$/.test(first.slice(0, -2));
      for (let k = 0; k <= high - low; k++) {
        if (start + k === 0x20 || (zeros && ((last + k) & 0xFF) === 0x20)) out.add(low + k);
      }
    }
  }
  return out;
}

const latin1 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return text;
};

/** Gives `font` a /ToUnicode map without the codes `dropped` says to drop (a new stream: the old one may be another font's too). */
function pruneToUnicode(ctx, font, dropped, cache) {
  const map = get(font, 'ToUnicode');
  if (!(map instanceof PDFStream)) return;
  let result;
  try {
    result = withoutCodes(cache.text(map), dropped);
  } catch {
    return;
  }
  if (!result?.changed) return;
  const bytes = new Uint8Array(result.text.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = result.text.charCodeAt(i) & 0xFF;
  font.set(N('ToUnicode'), ctx.register(cache.stream(ctx, bytes)));
}

// ---- Work the parts of a split share ----

/** Decoding and compressing as they are, for a document cut once (Redact, Reorganize, Merge). */
const NO_CACHE = {
  bytes: streamBytes,
  text: (stream) => latin1(streamBytes(stream)),
  stream: (ctx, raw, dict) => ctx.flateStream(raw, dict),
};

/** A stream's filters, as they are written: the same data decodes the same with the same. */
const filtersOf = (stream) => `${stream.dict.get(N('Filter'))} ${stream.dict.get(N('DecodeParms'))}`;

/** Bytes' FNV-1a hash and length, as a key. */
function hashOf(bytes) {
  let h = 0x811C9DC5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return `${bytes.length} ${h >>> 0}`;
}

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Up to `most` values and `budget` bytes of them, the oldest going first to make room. */
class Kept {
  constructor(most, budget) {
    this.most = most;
    this.budget = budget;
    this.entries = new Map();
    this.held = 0;
  }

  get(key) {
    return this.entries.get(key)?.value;
  }

  /** Keeps `value`, of `size` bytes, under `key`; one larger than the whole budget isn't kept. */
  set(key, value, size) {
    if (size > this.budget) return;
    this.drop(key);
    while (this.entries.size && (this.entries.size >= this.most || this.held + size > this.budget)) this.drop(this.entries.keys().next().value);
    this.entries.set(key, { value, size });
    this.held += size;
  }

  drop(key) {
    const old = this.entries.get(key);
    if (!old) return;
    this.entries.delete(key);
    this.held -= old.size;
  }
}

/**
 * What the parts of one split share while their fonts forget (forgetFonts' `cache`). Every part's
 * copy of a font shares its program's and its map's data with the source's (cleanup.js's Copier
 * copies a stream's dictionary and shares its data): that data is decoded once for all the parts.
 * And a cut that gives bytes another part's gave (the font of a heading or of a page's foot, the
 * same few letters on every page) is compressed once. The decoded and compressed bytes are shared
 * by the parts' streams, and nothing here writes into them. At most `most` of each kind are kept,
 * and `budget` bytes: a PDF with more fonts, or larger ones (Chinese, Japanese, Korean), only does
 * some of the work again.
 */
export class FontCache {
  constructor(most = 64, budget = 32 * 1024 * 1024) {
    /** A stream's data → { filters, bytes }. */
    this.decoded = new Kept(most, budget);
    /** Hash → { raw, packed }. */
    this.packed = new Kept(most, budget);
    /** Decoded bytes → the same as text. */
    this.texts = new Kept(most, budget);
  }

  /** The decoded bytes of `stream`; not to be written into. Throws when they can't be decoded. */
  bytes(stream) {
    if (!(stream instanceof PDFRawStream)) return streamBytes(stream);
    const filters = filtersOf(stream);
    const known = this.decoded.get(stream.contents);
    if (known?.filters === filters) return known.bytes;
    const bytes = streamBytes(stream);
    this.decoded.set(stream.contents, { filters, bytes }, bytes.length);
    return bytes;
  }

  /** The decoded bytes of `stream` as text, one character a byte. */
  text(stream) {
    const bytes = this.bytes(stream);
    const known = this.texts.get(bytes);
    if (known !== undefined) return known;
    const text = latin1(bytes);
    this.texts.set(bytes, text, text.length);
    return text;
  }

  /** A new stream of `ctx` holding `raw` compressed (as ctx.flateStream makes it), with `dict`. */
  stream(ctx, raw, dict = {}) {
    const key = hashOf(raw);
    const known = this.packed.get(key);
    if (known && sameBytes(known.raw, raw)) return ctx.stream(known.packed, { ...dict, Filter: 'FlateDecode' });
    const fresh = ctx.flateStream(raw, dict);
    this.packed.set(key, { raw, packed: fresh.contents }, raw.length + fresh.contents.length);
    return fresh;
  }
}

// ---- Widths and encodings of one-byte fonts ----

/**
 * Whether pdf.js takes `widths` for those of a fixed-pitch font: every one that isn't 0 the same,
 * and the same as `missing` (the width of a code without one) when that isn't 0. It then draws a
 * font that isn't embedded with a fixed-pitch one (and says so of every font).
 */
function fixedPitch(widths, missing) {
  let first = missing;
  for (const width of widths) {
    if (!width) continue;
    if (!first) first = width;
    else if (first !== width) return false;
  }
  return true;
}

/** The mean of the widths more than 0, as PDFBox's getAverageFontWidth takes it; 0 without any. */
function meanOf(widths) {
  let sum = 0;
  let count = 0;
  for (const width of widths) {
    if (width > 0) {
      sum += width;
      count++;
    }
  }
  return count ? sum / count : 0;
}

/**
 * The codes whose widths pdf.js (Font._spaceWidth) goes through, in order, for the width of a
 * Type 1 font's space: the first that isn't 0 gives it. It draws a code at that width where the
 * font's program is missing or can't be read, the code's glyph has no name in the encoding (as
 * code 128 in the standard encoding) and its own width is 0.
 */
const PDFJS_SPACE_CODES = [0x20, 0x2212, 0x31, 0x69, 0x49];

/**
 * Sets the widths of the dropped codes to 0 (a new array: the old one may be another font's too).
 * Not where the widths left would make a font that wasn't one look fixed-pitch (see fixedPitch):
 * a part showing only digits, which have one width, in a font that isn't embedded. With `mean`,
 * not where the mean of the widths would change either (see spaceOf). In a Type 1 font, the width
 * pdf.js takes for the space stays (see PDFJS_SPACE_CODES), whichever pages showed its code.
 */
function pruneWidths(ctx, font, dropped, mean) {
  const first = getNumber(font, 'FirstChar');
  const widths = getArray(font, 'Widths');
  if (!Number.isInteger(first) || !widths) return;
  const values = items(ctx, widths);
  if (!values.every((v) => v instanceof PDFNumber)) return;
  const before = values.map((v) => v.asNumber());
  const type1 = ['Type1', 'MMType1'].includes(getName(font, 'Subtype'));
  const space = type1 ? PDFJS_SPACE_CODES.map((code) => code - first).find((i) => i >= 0 && i < before.length && before[i]) : undefined;
  const cut = (i) => dropped(first + i) && i !== space;
  if (!before.some((width, i) => cut(i) && width !== 0)) return;
  const after = before.map((width, i) => (cut(i) ? 0 : width));
  const missing = getNumber(getDict(font, 'FontDescriptor'), 'MissingWidth', 0);
  if (fixedPitch(after, missing) && !fixedPitch(before, missing)) return;
  if (mean && meanOf(after) !== meanOf(before)) return;
  font.set(N('Widths'), ctx.obj(after));
}

/** The names PDFBox 2.0 takes for the standard 14 fonts (Standard14Fonts), as /BaseFont gives them. */
const STANDARD_14 = new Set([
  'Courier', 'Courier-Bold', 'Courier-BoldOblique', 'Courier-Oblique', 'Helvetica', 'Helvetica-Bold', 'Helvetica-BoldOblique',
  'Helvetica-Oblique', 'Symbol', 'Times-Bold', 'Times-BoldItalic', 'Times-Italic', 'Times-Roman', 'ZapfDingbats',
  'CourierCourierNew', 'CourierNew', 'CourierNew,Italic', 'CourierNew,Bold', 'CourierNew,BoldItalic',
  'Arial', 'Arial,Italic', 'Arial,Bold', 'Arial,BoldItalic', 'TimesNewRoman', 'TimesNewRoman,Italic', 'TimesNewRoman,Bold',
  'TimesNewRoman,BoldItalic', 'Symbol,Italic', 'Symbol,Bold', 'Symbol,BoldItalic', 'Times', 'Times,Italic', 'Times,Bold',
  'Times,BoldItalic', 'ArialMT', 'Arial-ItalicMT', 'Arial-BoldMT', 'Arial-BoldItalicMT',
]);

/** An /Encoding's /Differences as a Map from code to glyph name, or null when it isn't as the format has it. */
function differencesOf(ctx, encoding) {
  const out = new Map();
  const list = getArray(encoding, 'Differences');
  if (!list) return out;
  let code = null;
  for (const item of items(ctx, list)) {
    if (item instanceof PDFNumber) code = item.asNumber();
    else if (item instanceof PDFName && Number.isInteger(code) && code >= 0 && code <= 255) out.set(code++, item);
    else return null;
  }
  return out;
}

/**
 * Names the dropped codes' glyphs /.notdef in /Encoding /Differences, which lists them code by
 * code (in a new dictionary: the old one may be another font's too). Each code stays listed:
 * viewers read a font whose /Differences list is empty, or shorter, otherwise (pdf.js takes one
 * without /BaseEncoding and with an empty list for a font with no encoding, and looks its codes
 * up another way).
 *
 * Left whole where PDFBox (the app's reader) would read the font otherwise for any name changed
 * there: a font one of the standard 14's names names, or a name PDFBox takes for one (it takes it
 * for that font, unless it is embedded, only while each name /Differences gives is the one its
 * base encoding gives, PDSimpleFont.isStandard14, and otherwise stretches each glyph to /Widths;
 * a cut may turn that either way), embedded or not (PDFBox takes a program it can't read for
 * none); and a font without a descriptor, which PDFBox takes for symbolic or not by the names
 * /Differences gives (isFontSymbolic). pdf.js and PDFium read neither so. A Type 3 font draws its
 * glyphs by name, whatever else.
 */
function pruneDifferences(ctx, font, dropped) {
  const encoding = getDict(font, 'Encoding');
  if (!encoding) return;
  if (getName(font, 'Subtype') !== 'Type3' && (STANDARD_14.has(getName(font, 'BaseFont')) || !getDict(font, 'FontDescriptor'))) return;
  const names = differencesOf(ctx, encoding);
  const notdef = N('.notdef');
  if (!names || ![...names].some(([code, name]) => dropped(code) && name !== notdef)) return;
  const list = [];
  let next = null;
  for (const [code, name] of [...names].sort((a, b) => a[0] - b[0])) {
    if (code !== next) list.push(PDFNumber.of(code));
    list.push(dropped(code) ? notdef : name);
    next = code + 1;
  }
  const fresh = ctx.obj({});
  for (const [key, value] of encoding.entries()) fresh.set(key, value);
  fresh.set(N('Differences'), ctx.obj(list));
  font.set(N('Encoding'), fresh);
}

/**
 * Takes the dropped codes out of a composite font's /W (in a new array, on its descendant font,
 * which only this font may use). Its codes are its CIDs (see codeBytes), and /W lists the widths
 * of the CIDs the text used: where those are the glyph numbers of the font as its maker sells it
 * (Word keeps them), the list names the letters. A CID it no longer lists takes /DW, and no page
 * that stays shows one. Left as it is where /W isn't as the format has it, or where the widths
 * left would make pdf.js take the font for a fixed-pitch one (see fixedPitch; /DW counts as
 * `missing`, 1000 without it), or, with `mean`, change the mean of the widths (see spaceOf).
 */
function pruneCompositeWidths(ctx, font, dropped, users, mean) {
  const descendants = items(ctx, get(font, 'DescendantFonts'));
  if (descendants.length !== 1 || !(descendants[0] instanceof PDFDict) || users().get(descendants[0]) !== 1) return;
  const [descendant] = descendants;
  const widths = compositeWidths(ctx, descendant);
  if (!widths || ![...widths.keys()].some(dropped)) return;
  const left = [...widths].filter(([cid]) => !dropped(cid)).sort((a, b) => a[0] - b[0]);
  const dw = getNumber(descendant, 'DW');
  const missing = dw === undefined ? 1000 : Math.ceil(dw);
  if (fixedPitch(left.map(([, w]) => w), missing) && !fixedPitch([...widths.values()], missing)) return;
  if (mean && meanOf(left.map(([, w]) => w)) !== meanOf(widths.values())) return;
  // Each run of CIDs one after the other as `first [w1 w2 ...]`.
  const list = [];
  for (let k = 0; k < left.length;) {
    let end = k;
    while (end + 1 < left.length && left[end + 1][0] === left[end][0] + 1) end++;
    list.push(PDFNumber.of(left[k][0]), ctx.obj(left.slice(k, end + 1).map(([, w]) => w)));
    k = end + 1;
  }
  descendant.set(N('W'), ctx.obj(list));
}

/**
 * A descendant font's /W as CID → width, a CID listed again taking the width given last, as
 * viewers read it; null when it isn't as the format has it.
 */
function compositeWidths(ctx, descendant) {
  const values = items(ctx, getArray(descendant, 'W'));
  const widths = new Map();
  const isInteger = (v) => v instanceof PDFNumber && Number.isInteger(v.asNumber());
  for (let i = 0; i < values.length;) {
    if (!isInteger(values[i])) return null;
    const start = values[i].asNumber();
    if (values[i + 1] instanceof PDFArray) {
      const listed = items(ctx, values[i + 1]);
      if (!listed.every((w) => w instanceof PDFNumber)) return null;
      listed.forEach((w, k) => widths.set(start + k, w.asNumber()));
      i += 2;
    } else if (isInteger(values[i + 1]) && values[i + 2] instanceof PDFNumber) {
      const last = values[i + 1].asNumber();
      if (last < start || last - start > 0xFFFF) return null;
      for (let cid = start; cid <= last; cid++) widths.set(cid, values[i + 2].asNumber());
      i += 3;
    } else {
      return null;
    }
  }
  return widths;
}

// ---- The space ----

/**
 * The width a font's dictionary gives `code`, as PDFBox's getWidth reads it: a one-byte font's
 * /Widths (from /FirstChar to /LastChar), else its descriptor's /MissingWidth; a composite font's
 * /W, else /DW. Null where the font program gives it instead, or where this isn't sure.
 */
function dictionaryWidth(ctx, font, code) {
  if (getName(font, 'Subtype') === 'Type0') {
    const descendants = items(ctx, get(font, 'DescendantFonts'));
    if (descendants.length !== 1 || !(descendants[0] instanceof PDFDict)) return null;
    const widths = compositeWidths(ctx, descendants[0]);
    if (!widths) return null;
    if (widths.has(code)) return widths.get(code);
    const dw = get(descendants[0], 'DW');
    return dw === undefined ? 1000 : dw instanceof PDFNumber ? dw.asNumber() : null;
  }
  const widths = getArray(font, 'Widths');
  const first = getNumber(font, 'FirstChar');
  const last = getNumber(font, 'LastChar');
  if (!widths || !Number.isInteger(first) || !Number.isInteger(last)) return null;
  if (code >= first && code <= last && code - first < widths.size()) {
    const width = resolve(ctx, widths.get(code - first));
    return width instanceof PDFNumber ? width.asNumber() : null;
  }
  const descriptor = getDict(font, 'FontDescriptor');
  return descriptor ? getNumber(descriptor, 'MissingWidth', 0) : null;
}

/** A TrueType program's table `tag`: { offset, length }, or null. */
function tableOf(program, tag) {
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  if (program.length < 12) return null;
  for (let i = 0; i < view.getUint16(4) && 12 + 16 * i + 16 <= program.length; i++) {
    const at = 12 + 16 * i;
    if (String.fromCharCode(...program.subarray(at, at + 4)) !== tag) continue;
    const offset = view.getUint32(at + 8);
    const length = view.getUint32(at + 12);
    return offset + length <= program.length ? { offset, length } : null;
  }
  return null;
}

/** How many glyphs a TrueType program has, or 0 when that can't be read. */
function glyphCount(program) {
  const maxp = tableOf(program, 'maxp');
  return maxp && maxp.length >= 6 ? new DataView(program.buffer, program.byteOffset, program.byteLength).getUint16(maxp.offset + 4) : 0;
}

/**
 * The width a composite font's embedded TrueType program gives `code`, as PDFBox's
 * getWidthFromFont reads it (the advance of the code's glyph, hmtx), or null where this isn't sure.
 */
function programWidth(ctx, font, code, cache) {
  if (getName(font, 'Subtype') !== 'Type0') return null;
  const descendants = items(ctx, get(font, 'DescendantFonts'));
  if (descendants.length !== 1 || !(descendants[0] instanceof PDFDict)) return null;
  const file = get(getDict(descendants[0], 'FontDescriptor'), 'FontFile2');
  if (!(file instanceof PDFStream)) return null;
  let program;
  try {
    program = cache.bytes(file);
  } catch {
    return null;
  }
  if (program.length < 12 || ![0x00010000, 0x74727565].includes(new DataView(program.buffer, program.byteOffset, program.byteLength).getUint32(0))) return null;
  const glyphOf = compositeGlyphs(ctx, font, descendants[0], cache);
  const glyphs = glyphCount(program);
  if (!glyphOf || !glyphs) return null;
  // A CID past the program's glyphs leads to glyph 0.
  const gid = glyphOf === ownGlyph && code >= glyphs ? 0 : glyphOf(code);
  const hhea = tableOf(program, 'hhea');
  const hmtx = tableOf(program, 'hmtx');
  if (!hhea || !hmtx || hhea.length < 36) return null;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const metrics = view.getUint16(hhea.offset + 34);
  if (!metrics || 4 * metrics > hmtx.length) return null;
  return view.getUint16(hmtx.offset + 4 * Math.min(gid, metrics - 1));
}

/**
 * The codes of `font` that give a space, which it never forgets: viewers and text extraction size
 * the gaps between words by the space's width, so a page that stays would copy out with other
 * spaces. They are those the /ToUnicode map gives a space and those /Differences names `space`
 * (PDFium and pdf.js go by these), and those PDFBox (the app's reader) takes the space's width
 * from as it copies text out (PDFont.getSpaceWidth): the code the map gives a space, without a
 * map code 32; where the width the font gives that isn't more than 0, or the map gives none,
 * code 32 in the font program; and where that isn't either, the average of all the font's widths.
 * Returns { spaces, widths, unmapped }: widths 'free' where PDFBox goes by a width those codes
 * keep; 'mean' where it may go by the average, which the widths left must then keep; 'whole' where
 * the map isn't understood (which code PDFBox goes by isn't known), and the widths stay as they
 * are. `unmapped`: code 32 is among the spaces only for its width and its glyph in the font
 * program, which PDFBox goes by where the map gives no space it can size: the map gives code 32
 * no space, and its entry there, which no reader takes for the space, may go like any other.
 */
function spaceOf(ctx, font, size, cache) {
  const spaces = new Set();
  const hasMap = font.has(N('ToUnicode'));
  // The codes the map gives a space; null when the map isn't understood.
  let mapped = new Set();
  if (hasMap) {
    const map = get(font, 'ToUnicode');
    try {
      mapped = map instanceof PDFStream ? spaceCodesOf(cache.text(map)) : null;
    } catch {
      mapped = null;
    }
  }
  if (size === 1) {
    for (const [code, name] of differencesOf(ctx, getDict(font, 'Encoding')) ?? []) if (name === N('space')) spaces.add(code);
  }
  if (mapped === null) {
    spaces.add(32);
    return { spaces, widths: 'whole' };
  }
  const given = hasMap ? [...mapped] : [32];
  for (const code of given) spaces.add(code);
  // The widths the font gives those codes: where each is more than 0, PDFBox goes by it alone.
  if (given.length && given.every((code) => dictionaryWidth(ctx, font, code) > 0)) return { spaces, widths: 'free' };
  // Else by code 32 in the font program, whose glyph stays; where that gives none, by the average.
  const unmapped = hasMap && !spaces.has(32);
  spaces.add(32);
  return { spaces, widths: programWidth(ctx, font, 32, cache) > 0 || constantAverage(ctx, font) ? 'free' : 'mean', unmapped };
}

/**
 * Whether PDFBox takes a constant for the average of `font`'s widths, which no width left out of
 * its lists can change: 500 for a font of a CFF program, a Type 1 font with a FontFile3
 * (PDType1CFont) and a Type 0 font of CIDFontType0 (PDCIDFontType0). Where the space isn't given
 * by a glyph, it is the average (spaceOf).
 */
function constantAverage(ctx, font) {
  const subtype = getName(font, 'Subtype');
  if (subtype === 'Type0') {
    const descendants = items(ctx, get(font, 'DescendantFonts'));
    return descendants.length === 1 && descendants[0] instanceof PDFDict && getName(descendants[0], 'Subtype') === 'CIDFontType0';
  }
  return subtype === 'Type1' && getDict(font, 'FontDescriptor')?.has(N('FontFile3')) === true;
}

/**
 * The codes of `font` that give a space, as the app's FontCleanup.spaceCodes finds them for a font
 * numbered again (renumber.js keeps them): those the /ToUnicode map gives a space, every way a
 * viewer may read it, and those /Differences names `space`; code 32 alone where nothing gives one.
 * Returns { codes, unmapped } (unmapped: the map was read and gives no space, so code 32 is among
 * them only for its width and its glyph), or null where the map isn't understood.
 */
function spaceCodes(ctx, font, size, cache) {
  const codes = new Set();
  const last = size === 1 ? 0xFF : 0xFFFF;
  const map = get(font, 'ToUnicode');
  let mapRead = false;
  if (map instanceof PDFStream) {
    const mapped = spaceCodesOf(cache.text(map));
    if (mapped === null) return null;
    for (const code of mapped) if (code <= last) codes.add(code);
    mapRead = true;
  }
  if (size === 1) {
    for (const [code, name] of differencesOf(ctx, getDict(font, 'Encoding')) ?? []) if (name === N('space')) codes.add(code);
  }
  const unmapped = !codes.size && mapRead;
  if (!codes.size) codes.add(32);
  return { codes, unmapped };
}

// ---- Glyphs ----

/**
 * A TrueType font program with the glyphs `blank(gid)` says to blank made empty (no outline),
 * or null when the program isn't fully understood. `needed` are the glyphs that must stay as
 * they are: with them stay the glyphs they are put together from. The glyph data and where each
 * glyph starts (glyf, loca) are written again, and the tables' places and checksums with them. A
 * blanked glyph's numbers in the tables that list some for each glyph go too, set to 0 where they
 * stand (see metricsWithout), and a post table that names the glyphs is cut to the form that names
 * none (version 3): a name says which letter the blanked glyph was. With `names` (a composite
 * font, whose codes don't go through it), the blanked glyphs' characters go too: the cmap table is
 * written without them (see cmapWithout). A glyph `hollow(gid)` says to is emptied the same way (a
 * glyph that isn't one of the glyphs that stay, or a part of one, and has an outline) but keeps
 * its width and side bearing: for a glyph a viewer sizes a space by, which must not come out
 * wider or narrower for it (the app's FontForgetting.blankGlyphs, 4.2.0). Everything else in the
 * program is as it was.
 */
export function blankGlyphs(bytes, needed, blank, { names = false, hollow = () => false } = {}) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12) return null;
  const version = view.getUint32(0);
  // TrueType outlines only: not a collection, not an OpenType font with CFF outlines.
  if (version !== 0x00010000 && version !== 0x74727565) return null;
  const count = view.getUint16(4);
  if (12 + 16 * count > bytes.length) return null;
  const tables = [];
  for (let i = 0; i < count; i++) {
    const at = 12 + 16 * i;
    const tag = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const offset = view.getUint32(at + 8);
    const length = view.getUint32(at + 12);
    if (offset + length > bytes.length || tables.some((t) => t.tag === tag)) return null;
    tables.push({ tag, offset, length });
  }
  const table = (tag) => tables.find((t) => t.tag === tag);
  const head = table('head');
  const maxp = table('maxp');
  const loca = table('loca');
  const glyf = table('glyf');
  if (!head || !maxp || !loca || !glyf || head.length < 54 || maxp.length < 6) return null;
  const glyphs = view.getUint16(maxp.offset + 4);
  const long = view.getInt16(head.offset + 50);
  if (long !== 0 && long !== 1) return null;
  if (loca.length < (glyphs + 1) * (long ? 4 : 2)) return null;
  const starts = [];
  for (let i = 0; i <= glyphs; i++) starts.push(long ? view.getUint32(loca.offset + 4 * i) : 2 * view.getUint16(loca.offset + 2 * i));
  for (let i = 0; i < glyphs; i++) if (starts[i + 1] < starts[i] || starts[i + 1] > glyf.length) return null;

  // The glyphs a kept glyph is put together from are kept too; so is glyph 0, shown for a code without one.
  const kept = new Set();
  const pending = [0, ...needed];
  while (pending.length) {
    const gid = pending.pop();
    if (!Number.isInteger(gid) || gid < 0 || gid >= glyphs) return null;
    if (kept.has(gid)) continue;
    kept.add(gid);
    const from = glyf.offset + starts[gid];
    const end = glyf.offset + starts[gid + 1];
    if (end - from < 10 || view.getInt16(from) >= 0) continue;
    let at = from + 10;
    for (let more = true; more;) {
      if (at + 4 > end) return null;
      const flags = view.getUint16(at);
      pending.push(view.getUint16(at + 2));
      at += 4 + (flags & 0x0001 ? 4 : 2) + (flags & 0x0008 ? 2 : flags & 0x0040 ? 4 : flags & 0x0080 ? 8 : 0);
      more = (flags & 0x0020) !== 0;
    }
    if (at > end) return null;
  }

  const lengths = [];
  // The glyphs emptied that keep their metrics.
  const hollowed = new Set();
  let any = false;
  let size = 0;
  for (let gid = 0; gid < glyphs; gid++) {
    const length = starts[gid + 1] - starts[gid];
    const gone = length > 0 && !kept.has(gid) && blank(gid);
    const empty = !gone && length > 0 && !kept.has(gid) && hollow(gid);
    if (empty) hollowed.add(gid);
    any = any || gone || empty;
    lengths.push(gone || empty ? 0 : length);
    // Each glyph starts at a multiple of four (the short form of loca counts in twos).
    size += gone || empty ? 0 : (length + 3) & ~3;
  }
  if (!any) return bytes;
  if (!long && size > 2 * 0xFFFF) return null;
  const newGlyf = new Uint8Array(size);
  const newLoca = new Uint8Array((glyphs + 1) * (long ? 4 : 2));
  const locaView = new DataView(newLoca.buffer);
  let at = 0;
  for (let gid = 0; gid <= glyphs; gid++) {
    if (long) locaView.setUint32(4 * gid, at);
    else locaView.setUint16(2 * gid, at / 2);
    if (gid === glyphs) break;
    newGlyf.set(bytes.subarray(glyf.offset + starts[gid], glyf.offset + starts[gid] + lengths[gid]), at);
    at += (lengths[gid] + 3) & ~3;
  }

  const fresh = new Map([[glyf, newGlyf], [loca, newLoca]]);
  const emptied = (gid) => gid >= 0 && gid < glyphs && lengths[gid] === 0 && starts[gid + 1] > starts[gid];
  // A glyph emptied but hollow keeps the width it had.
  const gone = (gid) => emptied(gid) && !hollowed.has(gid);
  // The numbers the program lists for each glyph (its width and side bearing, its widths at set
  // sizes) and the names it gives them would still tell the blanked glyphs apart (the app's
  // FontForgetting.metricsWithout and postWithoutNames, 4.1.0).
  for (const [t, data] of metricsWithout(bytes, view, table, glyphs, gone)) fresh.set(t, data);
  const post = table('post');
  if (post && post.length >= 32 && view.getUint32(post.offset) !== 0x00030000) {
    const plain = bytes.slice(post.offset, post.offset + 32);
    new DataView(plain.buffer).setUint32(0, 0x00030000);
    fresh.set(post, plain);
  }
  if (names) {
    const cmap = table('cmap');
    if (cmap) {
      // A table in a form this doesn't read stays as it is: the glyphs are blanked all the same.
      const without = cmapWithout(bytes.subarray(cmap.offset, cmap.offset + cmap.length), emptied);
      if (without) fresh.set(cmap, without);
    }
  }

  // The file again: its tables in the order they were in, each at a multiple of four, then the checksums.
  const data = (t) => fresh.get(t) ?? bytes.subarray(t.offset, t.offset + t.length);
  const order = [...tables].sort((a, b) => a.offset - b.offset);
  let total = 12 + 16 * count;
  const placed = new Map();
  for (const t of order) {
    placed.set(t, total);
    total += (data(t).length + 3) & ~3;
  }
  const out = new Uint8Array(total);
  const outView = new DataView(out.buffer);
  out.set(bytes.subarray(0, 12));
  const sum = (from, length) => {
    let s = 0;
    for (let i = from; i < from + ((length + 3) & ~3); i += 4) s = (s + outView.getUint32(i)) >>> 0;
    return s;
  };
  for (const t of tables) out.set(data(t), placed.get(t));
  const headAt = placed.get(head);
  outView.setUint32(headAt + 8, 0);
  tables.forEach((t, i) => {
    const entry = 12 + 16 * i;
    out.set(bytes.subarray(12 + 16 * i, 12 + 16 * i + 4), entry);
    outView.setUint32(entry + 4, sum(placed.get(t), data(t).length));
    outView.setUint32(entry + 8, placed.get(t));
    outView.setUint32(entry + 12, data(t).length);
  });
  outView.setUint32(headAt + 8, (0xB1B0AFBA - sum(0, total)) >>> 0);
  return out;
}

/**
 * The tables of a TrueType program (`bytes`, read through `view`; `table(tag)` its entry) that
 * list numbers for each of its `glyphs` glyphs (hmtx, vmtx, hdmx, LTSH), each with the numbers of
 * the glyphs `gone` set to 0 and as long as it was: [[entry, data], …], only those that change by
 * it (the app's FontForgetting.metricsWithout). Glyphs past the last full entry of hmtx or vmtx
 * share that entry's width: it stays while a glyph that isn't gone takes it. A table whose size
 * isn't what its header says is left as it is.
 */
function metricsWithout(bytes, view, table, glyphs, gone) {
  const fresh = [];
  const data = (t) => bytes.slice(t.offset, t.offset + t.length);
  const changed = (t, out) => {
    for (let i = 0; i < out.length; i++) if (out[i] !== bytes[t.offset + i]) return true;
    return false;
  };
  // hmtx and vmtx: a width and a side bearing for each of the first glyphs (as many as hhea and
  // vhea say), a bearing alone for the rest.
  for (const [headerTag, tag] of [['hhea', 'hmtx'], ['vhea', 'vmtx']]) {
    const header = table(headerTag);
    const metrics = table(tag);
    if (!header || !metrics || header.length < 36) continue;
    const full = view.getUint16(header.offset + 34);
    if (full < 1 || full > glyphs || metrics.length < 4 * full + 2 * (glyphs - full)) continue;
    const out = data(metrics);
    const put = new DataView(out.buffer);
    let shared = false;
    for (let gid = full; gid < glyphs; gid++) if (!gone(gid)) shared = true;
    for (let gid = 0; gid < glyphs; gid++) {
      if (!gone(gid)) continue;
      if (gid >= full) {
        put.setUint16(4 * full + 2 * (gid - full), 0);
      } else {
        if (gid < full - 1 || !shared) put.setUint16(4 * gid, 0);
        put.setUint16(4 * gid + 2, 0);
      }
    }
    if (changed(metrics, out)) fresh.push([metrics, out]);
  }
  // hdmx: records of one size each, a width for each glyph after two bytes of the record's own.
  const hdmx = table('hdmx');
  if (hdmx && hdmx.length >= 8 && view.getUint16(hdmx.offset) === 0) {
    const records = view.getInt16(hdmx.offset + 2);
    const size = view.getUint32(hdmx.offset + 4);
    if (records >= 0 && size >= glyphs + 2 && 8 + records * size <= hdmx.length) {
      const out = data(hdmx);
      for (let record = 0; record < records; record++) for (let gid = 0; gid < glyphs; gid++) if (gone(gid)) out[8 + record * size + 2 + gid] = 0;
      if (changed(hdmx, out)) fresh.push([hdmx, out]);
    }
  }
  // LTSH: one byte for each glyph.
  const ltsh = table('LTSH');
  if (ltsh && ltsh.length >= 4 + glyphs && view.getUint16(ltsh.offset) === 0 && view.getUint16(ltsh.offset + 2) === glyphs) {
    const out = data(ltsh);
    for (let gid = 0; gid < glyphs; gid++) if (gone(gid)) out[4 + gid] = 0;
    if (changed(ltsh, out)) fresh.push([ltsh, out]);
  }
  return fresh;
}

/** The characters a cmap subtable (format 0, 4, 6 or 12) leads to glyphs: [[code, glyph], ...], or null. */
function cmapPairs(view, at, end) {
  if (at + 4 > end) return null;
  const format = view.getUint16(at);
  const pairs = [];
  if (format === 0) {
    if (at + 262 > end) return null;
    for (let code = 0; code < 256; code++) pairs.push([code, view.getUint8(at + 6 + code)]);
  } else if (format === 6) {
    if (at + 10 > end) return null;
    const first = view.getUint16(at + 6);
    const entries = view.getUint16(at + 8);
    if (at + 10 + 2 * entries > end) return null;
    for (let i = 0; i < entries; i++) pairs.push([first + i, view.getUint16(at + 10 + 2 * i)]);
  } else if (format === 4) {
    if (at + 14 > end) return null;
    const length = view.getUint16(at + 2);
    const segments = view.getUint16(at + 6) / 2;
    const ends = at + 14;
    const starts = ends + 2 * segments + 2;
    const deltas = starts + 2 * segments;
    const offsets = deltas + 2 * segments;
    if (!Number.isInteger(segments) || offsets + 2 * segments > at + length || at + length > end) return null;
    for (let i = 0; i < segments; i++) {
      const last = view.getUint16(ends + 2 * i);
      const first = view.getUint16(starts + 2 * i);
      const delta = view.getUint16(deltas + 2 * i);
      const offset = view.getUint16(offsets + 2 * i);
      if (last < first) return null;
      for (let code = first; code <= last && code < 0xFFFF; code++) {
        let glyph;
        if (offset === 0) {
          glyph = (code + delta) & 0xFFFF;
        } else {
          const where = offsets + 2 * i + offset + 2 * (code - first);
          if (where + 2 > at + length) return null;
          glyph = view.getUint16(where);
          if (glyph !== 0) glyph = (glyph + delta) & 0xFFFF;
        }
        pairs.push([code, glyph]);
      }
    }
  } else if (format === 12) {
    if (at + 16 > end) return null;
    const groups = view.getUint32(at + 12);
    if (at + 16 + 12 * groups > end) return null;
    for (let i = 0; i < groups; i++) {
      const first = view.getUint32(at + 16 + 12 * i);
      const last = view.getUint32(at + 20 + 12 * i);
      const glyph = view.getUint32(at + 24 + 12 * i);
      if (last < first || pairs.length + (last - first) > 200000) return null;
      for (let code = first; code <= last; code++) pairs.push([code, glyph + (code - first)]);
    }
  } else {
    return null;
  }
  return pairs.filter(([, glyph]) => glyph !== 0);
}

/** A cmap subtable of `format` for `pairs` (sorted by code, no glyph 0), with the language it had; or null. */
function cmapSubtable(format, language, pairs) {
  // Runs of codes whose glyphs count up with them.
  const runs = [];
  for (const [code, glyph] of pairs) {
    const run = runs[runs.length - 1];
    if (run && code === run.last + 1 && glyph - code === run.glyph - run.first) run.last = code;
    else runs.push({ first: code, last: code, glyph });
  }
  if (format === 0 || format === 6) {
    const first = format === 0 ? 0 : (pairs[0]?.[0] ?? 0);
    const entries = format === 0 ? 256 : (pairs.length ? pairs[pairs.length - 1][0] - first + 1 : 0);
    const out = new DataView(new ArrayBuffer(format === 0 ? 262 : 10 + 2 * entries));
    out.setUint16(0, format);
    out.setUint16(2, out.byteLength);
    out.setUint16(4, language);
    if (format === 6) {
      out.setUint16(6, first);
      out.setUint16(8, entries);
    }
    for (const [code, glyph] of pairs) {
      if (code - first >= entries || (format === 0 && glyph > 255)) return null;
      if (format === 0) out.setUint8(6 + code, glyph);
      else out.setUint16(10 + 2 * (code - first), glyph);
    }
    return new Uint8Array(out.buffer);
  }
  if (format === 4) {
    if (pairs.some(([code, glyph]) => code >= 0xFFFF || glyph > 0xFFFF)) return null;
    const segments = [...runs, { first: 0xFFFF, last: 0xFFFF, glyph: 0 }];
    const count = segments.length;
    const length = 16 + 8 * count;
    if (length > 0xFFFF) return null;
    const out = new DataView(new ArrayBuffer(length));
    const power = 2 ** Math.floor(Math.log2(count));
    out.setUint16(0, 4);
    out.setUint16(2, length);
    out.setUint16(4, language);
    out.setUint16(6, 2 * count);
    out.setUint16(8, 2 * power);
    out.setUint16(10, Math.log2(power));
    out.setUint16(12, 2 * count - 2 * power);
    segments.forEach((segment, i) => {
      out.setUint16(14 + 2 * i, segment.last);
      out.setUint16(16 + 2 * count + 2 * i, segment.first);
      // The last segment maps its one code to glyph 0, as the format asks.
      out.setUint16(16 + 4 * count + 2 * i, (segment.glyph - segment.first) & 0xFFFF);
    });
    return new Uint8Array(out.buffer);
  }
  const out = new DataView(new ArrayBuffer(16 + 12 * runs.length));
  out.setUint16(0, 12);
  out.setUint32(4, out.byteLength);
  out.setUint32(8, language);
  out.setUint32(12, runs.length);
  runs.forEach((run, i) => {
    out.setUint32(16 + 12 * i, run.first);
    out.setUint32(20 + 12 * i, run.last);
    out.setUint32(24 + 12 * i, run.glyph);
  });
  return new Uint8Array(out.buffer);
}

/**
 * A TrueType program's cmap table without the characters that lead to the glyphs `blank(gid)`
 * says are blanked, or null when the table isn't fully understood. That table lists the
 * characters of the font's glyphs, the blanked ones too; a composite font's codes don't go
 * through it (see compositeGlyphs), so nothing a page shows depends on it. Each subtable is
 * written again in its own format, and read back to see that the characters left lead where
 * they did.
 */
function cmapWithout(table, blank) {
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  if (table.length < 4 || view.getUint16(0) !== 0) return null;
  const count = view.getUint16(2);
  if (4 + 8 * count > table.length) return null;
  const written = new Map();
  const records = [];
  let any = false;
  for (let i = 0; i < count; i++) {
    const offset = view.getUint32(8 + 8 * i);
    if (!written.has(offset)) {
      const pairs = cmapPairs(view, offset, table.length);
      if (!pairs) return null;
      const format = view.getUint16(offset);
      const language = format === 12 ? view.getUint32(offset + 8) : view.getUint16(offset + 4);
      const left = pairs.filter(([, glyph]) => !blank(glyph)).sort((a, b) => a[0] - b[0]);
      any = any || left.length !== pairs.length;
      const bytes = cmapSubtable(format, language, left);
      if (!bytes) return null;
      // Read back: the characters left, each to the glyph it led to.
      const again = cmapPairs(new DataView(bytes.buffer), 0, bytes.length);
      if (!again || again.length !== left.length || again.some(([code, glyph], k) => code !== left[k][0] || glyph !== left[k][1])) return null;
      written.set(offset, bytes);
    }
    records.push({ platform: view.getUint16(4 + 8 * i), encoding: view.getUint16(6 + 8 * i), offset });
  }
  if (!any) return table;
  const places = new Map();
  let size = 4 + 8 * count;
  for (const [offset, bytes] of written) {
    places.set(offset, size);
    size += (bytes.length + 1) & ~1;
  }
  const out = new Uint8Array(size);
  const outView = new DataView(out.buffer);
  outView.setUint16(2, count);
  records.forEach((record, i) => {
    outView.setUint16(4 + 8 * i, record.platform);
    outView.setUint16(6 + 8 * i, record.encoding);
    outView.setUint32(8 + 8 * i, places.get(record.offset));
  });
  for (const [offset, bytes] of written) out.set(bytes, places.get(offset));
  return out;
}

/** The glyph each code of a one-byte TrueType font leads to, where that is beyond doubt; else null. */
function simpleGlyphs(ctx, font, descriptor, program) {
  // Only a font that says it has its own, symbolic encoding, and names none: its codes are then
  // looked up in the program's own (1, 0) table, and with no other table there is no other way.
  if (font.has(N('Encoding'))) return null;
  const flags = getNumber(descriptor, 'Flags');
  if (!Number.isInteger(flags) || !(flags & 4) || (flags & 32)) return null;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  if (program.length < 12) return null;
  const count = view.getUint16(4);
  let cmap = null;
  for (let i = 0; i < count && 12 + 16 * i + 16 <= program.length; i++) {
    const at = 12 + 16 * i;
    if (String.fromCharCode(...program.subarray(at, at + 4)) === 'cmap') cmap = { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) };
  }
  if (!cmap || cmap.length < 12 || cmap.offset + cmap.length > program.length) return null;
  if (view.getUint16(cmap.offset + 2) !== 1) return null;
  if (view.getUint16(cmap.offset + 4) !== 1 || view.getUint16(cmap.offset + 6) !== 0) return null;
  const at = cmap.offset + view.getUint32(cmap.offset + 8);
  if (at + 6 > cmap.offset + cmap.length) return null;
  const format = view.getUint16(at);
  const end = cmap.offset + cmap.length;
  const gids = new Array(256).fill(0);
  if (format === 0) {
    if (at + 6 + 256 > end) return null;
    for (let code = 0; code < 256; code++) gids[code] = program[at + 6 + code];
  } else if (format === 6) {
    if (at + 10 > end) return null;
    const first = view.getUint16(at + 6);
    const entries = view.getUint16(at + 8);
    if (at + 10 + 2 * entries > end) return null;
    for (let i = 0; i < entries; i++) if (first + i < 256) gids[first + i] = view.getUint16(at + 10 + 2 * i);
  } else {
    return null;
  }
  return Object.assign((code) => gids[code] ?? 0, { codes: 256 });
}

/** Each code its own glyph (a composite font whose /CIDToGIDMap is Identity). */
const ownGlyph = (code) => code;

/**
 * The glyph each code of a composite TrueType font leads to, where that is beyond doubt; else
 * null. With `codes`, the codes past which every code leads to glyph 0.
 */
function compositeGlyphs(ctx, font, descendant, cache) {
  // Each code its CID (see codeBytes), and each CID its glyph: by itself, or by the font's own table.
  if (getName(descendant, 'Subtype') !== 'CIDFontType2') return null;
  const map = get(descendant, 'CIDToGIDMap');
  if (map === undefined || (map instanceof PDFName && map.decodeText() === 'Identity')) return ownGlyph;
  if (!(map instanceof PDFStream)) return null;
  let table;
  try {
    table = cache.bytes(map);
  } catch {
    return null;
  }
  return Object.assign((code) => (2 * code + 1 < table.length ? (table[2 * code] << 8) | table[2 * code + 1] : 0), { codes: table.length >> 1 });
}

/**
 * How many fonts use each font descriptor, descendant font and font program of the document:
 * one that two fonts share can't be changed for what one of them shows.
 */
function usersOf(reader) {
  const { ctx, doc } = reader;
  const users = new Map();
  const use = (object) => {
    if (object != null) users.set(object, (users.get(object) ?? 0) + 1);
  };
  walk(ctx, doc.catalog, (object) => {
    if (!(object instanceof PDFDict)) return;
    for (const descendant of items(ctx, get(object, 'DescendantFonts'))) use(descendant);
    const descriptor = get(object, 'FontDescriptor');
    if (descriptor instanceof PDFDict) use(descriptor);
    for (const key of ['FontFile', 'FontFile2', 'FontFile3']) use(get(object, key));
  }, true);
  return users;
}

/**
 * Blanks, in `font`'s TrueType program, the glyphs of the codes that are dropped and that no
 * code that stays needs (in a new stream). Only where each code leads to its glyph beyond doubt:
 * a composite font whose codes are its CIDs (Identity-H or -V) with TrueType outlines, a
 * one-byte TrueType font with its own encoding and a single (1, 0) table, as LibreOffice and
 * ReportLab make them, or one that names its letters, as Word makes them (`namedParts`, named-glyphs.js:
 * the app's FontCleanup.namedGlyphs). Every other kind of font program is left as it is.
 *
 * With `hollowSpace`, where each code leads to its glyph by its number, the glyph of code 32,
 * which no page that stays shows and which stays only for its width (the map gives no space),
 * loses its outline and its characters but keeps its width, unless a code that stays, or a glyph
 * that does, uses it too: the 32nd letter by first use is not left to be drawn (the app's
 * pruneTrueType, 4.2.0).
 */
function pruneProgram(reader, font, kept, spaces, dropped, users, cache, hollowSpace = false, namedParts = null) {
  const { ctx } = reader;
  const subtype = getName(font, 'Subtype');
  let holder = font;
  if (subtype === 'Type0') {
    const descendants = items(ctx, get(font, 'DescendantFonts'));
    if (descendants.length !== 1 || !(descendants[0] instanceof PDFDict) || users().get(descendants[0]) !== 1) return;
    [holder] = descendants;
  } else if (subtype !== 'TrueType') {
    return;
  }
  const descriptor = getDict(holder, 'FontDescriptor');
  const file = get(descriptor, 'FontFile2');
  if (!descriptor || !(file instanceof PDFStream) || users().get(descriptor) !== 1 || users().get(file) !== 1) return;
  let program;
  try {
    program = cache.bytes(file);
  } catch {
    return;
  }
  const glyphOf = subtype === 'Type0' ? compositeGlyphs(ctx, font, holder, cache) : simpleGlyphs(ctx, font, descriptor, program);
  // A font that names its letters: the glyph of a code is found by its letter's name (the module that knows is loaded for it).
  const named = glyphOf || !namedParts || !namedTrueType(font) ? null : namedParts(ctx, font, descriptor, program, kept, spaces, dropped);
  if (!glyphOf && !named) return;
  let needed;
  let blank;
  const hollow = new Set();
  if (named) {
    needed = named.needed;
    blank = (gid) => named.blanked.has(gid);
  } else {
    needed = new Set();
    for (const code of kept) needed.add(glyphOf(code));
    // And the space's, where the program has it (see spaceOf).
    const glyphs = glyphCount(program);
    const hollowing = hollowSpace && spaces.has(32) && !kept.has(32);
    if (hollowing && !needed.has(glyphOf(32))) hollow.add(glyphOf(32));
    for (const code of spaces) if (!(hollowing && code === 32) && glyphOf(code) < glyphs) needed.add(glyphOf(code));
    // The glyphs dropped codes lead to. Where each code is its own glyph, a glyph is blanked when
    // its code is dropped (blankGlyphs asks only of glyphs the program has, none past 0xFFFF);
    // otherwise the codes are gone through, as far as one may lead to a glyph other than 0, which
    // stays whatever happens.
    blank = dropped;
    if (glyphOf !== ownGlyph) {
      const blanked = new Set();
      const last = Math.min(subtype === 'Type0' ? 0x10000 : 0x100, glyphOf.codes);
      for (let code = 0; code < last; code++) if (dropped(code)) blanked.add(glyphOf(code));
      blank = (gid) => blanked.has(gid);
    }
  }
  let result;
  try {
    result = blankGlyphs(program, needed, blank, { names: subtype === 'Type0' || named !== null, hollow: (gid) => hollow.has(gid) });
  } catch {
    return;
  }
  if (!result || result === program) return;
  const fresh = cache.stream(ctx, result, { Length1: result.length });
  descriptor.set(N('FontFile2'), ctx.register(fresh));
}

/**
 * Leads the dropped codes' CIDs to no glyph (0) in a composite font's /CIDToGIDMap (a new stream,
 * on its descendant font, which only this font may use). Where the CIDs are the glyph numbers of
 * the font as its maker sells it (PDFBox cuts fonts down so), the CIDs the map leads to a glyph
 * name the letters, as /W does (see pruneCompositeWidths). No page that stays shows a CID dropped.
 * /CIDSet, which a font cut down may have too, goes with /CharSet (see forgetFonts).
 *
 * Only for a font with its own TrueType program: pdf.js draws one without it with a font of its
 * own, and then also leads codes to glyphs by the CIDs the map lists, so one it no longer lists
 * may change what a code that stays shows. And not where no CID would be left leading to a glyph:
 * pdf.js reads a map that leads none anywhere as no map, each CID its own glyph.
 */
function pruneGlyphMap(ctx, font, dropped, users, cache) {
  const descendants = items(ctx, get(font, 'DescendantFonts'));
  if (descendants.length !== 1 || !(descendants[0] instanceof PDFDict) || users().get(descendants[0]) !== 1) return;
  const [descendant] = descendants;
  const map = get(descendant, 'CIDToGIDMap');
  const file = get(getDict(descendant, 'FontDescriptor'), 'FontFile2');
  if (!(map instanceof PDFStream) || !(file instanceof PDFStream)) return;
  let table;
  try {
    const program = cache.bytes(file);
    if (program.length < 12 || ![0x00010000, 0x74727565].includes(new DataView(program.buffer, program.byteOffset, program.byteLength).getUint32(0))) return;
    // A copy: the decoded bytes may be shared (see FontCache).
    table = cache.bytes(map).slice();
  } catch {
    return;
  }
  let changed = false;
  let left = false;
  for (let cid = 0; 2 * cid + 1 < table.length; cid++) {
    if (!(table[2 * cid] | table[2 * cid + 1])) continue;
    if (dropped(cid)) {
      table[2 * cid] = 0;
      table[2 * cid + 1] = 0;
      changed = true;
    } else {
      left = true;
    }
  }
  if (changed && left) descendant.set(N('CIDToGIDMap'), ctx.register(cache.stream(ctx, table)));
}

/** Empties the drawings of a Type 3 font's glyphs that only dropped codes lead to (in a new /CharProcs). */
function pruneCharProcs(ctx, font, kept, spaces, dropped) {
  const procs = getDict(font, 'CharProcs');
  const names = differencesOf(ctx, getDict(font, 'Encoding'));
  if (!procs || !names) return;
  // A code that stays must name its glyph here: else a viewer finds it another way.
  const needed = new Set();
  for (const code of kept) {
    const name = names.get(code);
    if (!name) return;
    needed.add(name);
  }
  // A space without a glyph has none to keep.
  for (const code of spaces) if (names.has(code)) needed.add(names.get(code));
  const gone = new Set();
  for (const [code, name] of names) if (dropped(code) && !needed.has(name) && procs.has(name)) gone.add(name);
  if (!gone.size) return;
  const empty = ctx.register(ctx.stream('0 0 d0'));
  const fresh = ctx.obj({});
  for (const [key, value] of procs.entries()) fresh.set(key, gone.has(key) ? empty : value);
  font.set(N('CharProcs'), fresh);
}

/** A font no page that stays shows text with, made a plain one that holds nothing. */
function emptyFont(font) {
  for (const key of font.keys()) font.delete(key);
  font.set(N('Type'), N('Font'));
  font.set(N('Subtype'), N('Type1'));
  font.set(N('BaseFont'), N('Helvetica'));
}

// ---- What the order of a font's codes tells ----

/**
 * Whether a font's codes tell something of the pages that go though it forgets what only they
 * showed (the app's FontCleanup.tellsOrder). LibreOffice, cairo and others give a font's letters
 * their codes in the order the document first shows them: 1 for the first letter of page 1, 2 for
 * the next new one, and so on. A code a page that stays shows too keeps its number, and a low
 * number on a later page then says that an earlier page showed that letter first, and before or
 * after which others.
 *
 * So it is when the codes shown with the font (`goneFirsts` on the pages that go, `keptFirsts` on
 * those that stay, each [place, code, …] in the order first shown) rise in the very order the
 * pages first show them, and a page that goes was the first to show a code that stays (`kept`):
 * over at least MIN_ORDERED of them, or over MIN_COUNTED when they count up one by one from 0 or
 * 1, as no text set with the letters' own codes does. Redact counts with the wider fontTells
 * (below); this alone is what it falls back on for a font it can't read for that.
 */
export function tellsOrder(goneFirsts, keptFirsts, kept) {
  // Each a page's place, a code and whether it is a page that goes; those of one page are all in
  // one of the two lists, in the order shown, and the sort (stable) keeps that order.
  const firsts = [];
  for (let i = 0; i < goneFirsts.length; i += 2) firsts.push([goneFirsts[i], goneFirsts[i + 1], true]);
  for (let i = 0; i < keptFirsts.length; i += 2) firsts.push([keptFirsts[i], keptFirsts[i + 1], false]);
  firsts.sort((a, b) => a[0] - b[0]);
  const seen = new Set();
  let last = -1;
  let count = 0;
  let counted = true;
  let told = false;
  for (const [, code, going] of firsts) {
    if (seen.has(code)) continue;
    seen.add(code);
    if (code <= last) return false;
    if (count === 0 ? code > 1 : code !== last + 1) counted = false;
    last = code;
    count++;
    if (going && kept.has(code)) told = true;
  }
  return told && (count >= MIN_ORDERED || (counted && count >= MIN_COUNTED));
}

/**
 * What a reading found of `font`, as the app's FontCleanup.Codes: `all` when any code may have
 * been shown with it, `set` the codes read (before that too), `firsts` each once in the order
 * first shown, [place, code, …], `bare` those shown bare (see Reading.bare; empty unless the
 * reading was made with `noting`).
 */
function codesOf(reading, font) {
  const firsts = reading.firsts.get(font) ?? [];
  const set = new Set();
  for (let i = 1; i < firsts.length; i += 2) set.add(firsts[i]);
  return { all: reading.shown.get(font) === ALL, set, firsts, bare: reading.bare.get(font) ?? new Set() };
}

/** Each code as the pages first show it, in their order: [place, code, whether a page that goes showed it]. */
function firstsOf(gone, kept) {
  const out = [];
  if (!gone.all) for (let i = 0; i < gone.firsts.length; i += 2) out.push([gone.firsts[i], gone.firsts[i + 1], true]);
  for (let i = 0; i < kept.firsts.length; i += 2) out.push([kept.firsts[i], kept.firsts[i + 1], false]);
  // Those of one page are all in one of the two lists, in the order shown; the sort (stable) keeps that order.
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * Whether a page that goes was the first to show one of a font's codes (the app's
 * shownFirstThere): its codes may then say something of those pages by their order, kept or not.
 * So it is where what the pages that go show isn't known.
 */
function shownFirstThere(gone, kept) {
  if (gone.all) return true;
  const seen = new Set();
  for (const [, code, going] of firstsOf(gone, kept)) {
    if (seen.has(code)) continue;
    seen.add(code);
    if (going) return true;
  }
  return false;
}

/**
 * Whether a page that goes was the first to show a code that a page that stays shows, and what a
 * page that stays copies out for it may be what only that page typed (the app's
 * FontCleanup.unspoken, 4.2.0): a font may give such a code an entry in its map with the text of
 * the group of letters that first used its glyph (and a code without an entry copies out as the
 * character with its own number), and numbering the codes again changes neither. That is so
 * where no page that stays shows the code bare (Reading.bare), and where one does but the entry
 * is a group (isGroup): the glyph is then the same whichever way the group was typed, and the
 * staying page copies out the going page's typing. An entry of ASCII letters alone (ffi, fi) is
 * what any page would have typed for that glyph. Nothing is said where what the pages that go
 * show isn't known, or where the map can't be read.
 */
function unspoken(font, gone, kept, cache) {
  if (gone.all || kept.all) return false;
  const seen = new Set();
  let entries = null;
  let read = false;
  for (const [, code, going] of firstsOf(gone, kept)) {
    if (seen.has(code)) continue;
    seen.add(code);
    if (!going || !kept.set.has(code)) continue;
    if (!kept.bare.has(code)) return true;
    if (!read) {
      entries = entriesOf(font, cache);
      read = true;
    }
    const entry = entries?.get(code);
    if (entry !== undefined && isGroup(entry)) return true;
  }
  return false;
}

/** What `font`'s /ToUnicode says of each code (UTF-16BE in hexadecimal digits, see mapLetters), or null where there is none or it isn't understood. */
function entriesOf(font, cache) {
  const size = codeBytes(font);
  const map = get(font, 'ToUnicode');
  if (!(map instanceof PDFStream) || !size) return null;
  try {
    return mapLetters(cache.text(map), 2 * size);
  } catch {
    return null;
  }
}

/**
 * Whether the map entry `hex` (UTF-16BE, in hexadecimal digits) is more than one character of
 * which one is not ASCII. A variation selector or a joiner doesn't count as one: a heart emoji
 * with its selector is the one letter, typed with or without it.
 */
function isGroup(hex) {
  if (hex.length % 4) return false;
  let text = '';
  for (let at = 0; at < hex.length; at += 4) text += String.fromCharCode(parseInt(hex.slice(at, at + 4), 16));
  let characters = 0;
  let plain = true;
  for (const character of text) {
    const code = character.codePointAt(0);
    if ((code >= 0xFE00 && code <= 0xFE0F) || (code >= 0xE0100 && code <= 0xE01EF) || code === 0x200C || code === 0x200D) continue;
    characters++;
    if (code > 0x7F) plain = false;
  }
  return characters > 1 && !plain;
}

/**
 * How many codes, from 1 on, the pages that stay show first one after the other in that order
 * before any page that goes (or one read only in part, from `unreadFrom` on) may show the font
 * (the app's FontCleanup.settledCodes, 4.2.0): the pages in their order, up to the first page that
 * goes and shows it. Where a font numbers its letters by first use, those letters are a fact of
 * those pages alone: the same whatever the pages that go show, and so is the letter at any of
 * those codes.
 */
function settledCodes(gone, kept, unreadFrom) {
  if (gone.all || kept.all) return 0;
  const limit = Math.min(unreadFrom, gone.firsts.length ? gone.firsts[0] : Infinity);
  let settled = 0;
  for (let i = 0; i < kept.firsts.length; i += 2) {
    if (kept.firsts[i] >= limit || kept.firsts[i + 1] !== settled + 1) break;
    settled++;
  }
  return settled;
}

/** The tag that stands before the name of a font subset ("ABCDEF+DejaVuSans"). */
const SUBSET_TAG = /^[A-Z]{6}\+.+$/;

/** How many different codes (code 0 not counted) LibreOffice puts in a subset before it begins the next one. */
const SUBSET_CODES = 255;

/** A font's name: /BaseFont, else its descriptor's /FontName, else its /Name. */
const fontNameOf = (font) => getName(font, 'BaseFont') ?? getName(getDict(font, 'FontDescriptor'), 'FontName') ?? getName(font, 'Name');

/**
 * The fonts of a face that LibreOffice wrote as several subsets, numbering the letters of the
 * whole PDF by first use and beginning a new subset at every 255 of them, where a page that goes
 * may have shaped the split (the app's FontCleanup.splitFonts, 4.2.0): the fonts of the subsets a
 * page that stays shows are then counted, as nothing here can move a letter from one subset to
 * another. A face is counted only where every subset before the last holds exactly 255 codes,
 * one after the other in the order they were first shown, so PDFs from other makers, which split
 * a face in other ways, are not. `whole`: the fonts that are left as they are.
 */
function splitFonts(hidden, staying, whole) {
  const families = new Map();
  const fonts = new Set([...hidden.shown.keys(), ...staying.shown.keys()]);
  for (const font of fonts) {
    if (codeBytes(font) !== 1) continue;
    const name = fontNameOf(font);
    if (name === null || !SUBSET_TAG.test(name)) continue;
    const key = `${getName(font, 'Subtype')} ${name.slice(7)}`;
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(font);
  }
  // Each code's place, the first a reading shows it at.
  const placesOf = (codes) => {
    const out = new Map();
    for (let i = 0; i < codes.firsts.length; i += 2) out.set(codes.firsts[i + 1], codes.firsts[i]);
    return out;
  };
  const told = new Set();
  for (const family of families.values()) {
    if (family.length < 2) continue;
    // One font of the family: the places its codes were first shown at by pages that go and by pages that stay, whether
    // it was unread, and whether a page that stays shows it and it is kept.
    const subsets = family.map((font) => {
      const gone = codesOf(hidden, font);
      const kept = codesOf(staying, font);
      const subset = { font, gone: placesOf(gone), kept: placesOf(kept), unread: gone.all || kept.all, staying: false, codes: [], low: Infinity, high: -1, full: false };
      subset.codes = [...new Set([...subset.gone.keys(), ...subset.kept.keys()])].filter((code) => code !== 0);
      const first = (code) => Math.min(subset.gone.get(code) ?? Infinity, subset.kept.get(code) ?? Infinity);
      for (const code of subset.codes) {
        subset.low = Math.min(subset.low, first(code));
        subset.high = Math.max(subset.high, first(code));
      }
      subset.full = subset.codes.length === SUBSET_CODES;
      subset.staying = subset.kept.size > 0 && !whole.has(font);
      return subset;
    });
    // A font whose text isn't read is not judged here.
    if (subsets.some((subset) => subset.unread)) continue;
    // The order the subsets were begun in: by the first page they show a code on, a full one before one that isn't, and one
    // that ended earlier before one that ended later (two full subsets can begin on a page that shows more than 255 different
    // letters; their order in the family, which comes from a set, is not an order to rely on).
    const ordered = [...subsets].sort((a, b) => (a.low - b.low) || ((a.full ? 0 : 1) - (b.full ? 0 : 1)) || (a.high - b.high) || 0);
    // Every subset but the last full, and each begun no earlier than the one before ended.
    if (!ordered.some((subset) => subset.full) || ordered.slice(0, -1).some((subset, i) => !subset.full || subset.high > ordered[i + 1].low)) continue;
    // A page that goes first showed a code of the face (before any page that stays did) at or before the page where a subset
    // before the last had its last code shown first: which of the codes of a page came first isn't known, so a split that page
    // may have shaped is counted wherever that can't be ruled out.
    let earliest = Infinity;
    for (const subset of subsets) {
      for (const [code, place] of subset.gone) if (code !== 0 && place < (subset.kept.get(code) ?? Infinity)) earliest = Math.min(earliest, place);
    }
    if (earliest === Infinity || earliest > ordered[ordered.length - 2].high) continue;
    const stays = ordered.filter((subset) => subset.staying);
    if (stays.length >= 2) for (const subset of stays) told.add(subset.font);
  }
  return told;
}

/**
 * Whether the codes of `firsts`, each the first time shown, rise when numbered by `number` (a code
 * it gives no number is passed over): MIN_ORDERED or more, or MIN_COUNTED or more that count up one
 * by one from 0 or 1 (the app's rises).
 */
function rises(firsts, number) {
  const seen = new Set();
  let last = -1;
  let count = 0;
  let counted = true;
  for (const [, code] of firsts) {
    if (seen.has(code)) continue;
    seen.add(code);
    const n = number(code);
    if (n == null) continue;
    if (n <= last) return false;
    if (count === 0 ? n > 1 : n !== last + 1) counted = false;
    last = n;
    count++;
  }
  return count >= MIN_ORDERED || (counted && count >= MIN_COUNTED);
}

// The white space of Java's \s, as the app's FontForgetting reads a map (JavaScript's \s has more).
const MAP_SPACE = ' \\t\\n\\x0B\\f\\r';
const MAP_HEX = `<([0-9A-Fa-f${MAP_SPACE}]*)>`;
const MAP_CHAR = new RegExp(`${MAP_HEX}[${MAP_SPACE}]*${MAP_HEX}`, 'y');
const MAP_RANGE = new RegExp(`${MAP_HEX}[${MAP_SPACE}]*${MAP_HEX}[${MAP_SPACE}]*(?:${MAP_HEX}|\\[([0-9A-Fa-f${MAP_SPACE}<>]*)\\])`, 'y');
const MAP_SECTION = new RegExp(`(\\d+)([${MAP_SPACE}]+)begin(bfchar|bfrange)([\\s\\S]*?)end\\3`, 'g');
const MAP_CODE_SPACE = new RegExp(`(\\d+)[${MAP_SPACE}]+begincodespacerange([\\s\\S]*?)endcodespacerange`, 'g');
const MAP_WORDS = new Set(['begincmap', 'endcmap', 'begincodespacerange', 'endcodespacerange', 'beginbfchar', 'endbfchar', 'beginbfrange', 'endbfrange']);
const isMapSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\x0B' || c === '\f' || c === '\r';
const hexDigitsOf = (text) => text.replace(/[^0-9A-Fa-f]/g, '');

/** A range's list of letters, `<...>` each as written; null when it is anything else. */
function listedLetters(list) {
  const out = [];
  let i = 0;
  for (;;) {
    while (i < list.length && isMapSpace(list[i])) i++;
    if (i === list.length) return out;
    if (list[i] !== '<') return null;
    const start = i++;
    while (i < list.length && list[i] !== '>') {
      const c = list[i++];
      if (!/[0-9A-Fa-f]/.test(c) && !isMapSpace(c)) return null;
    }
    if (i === list.length) return null;
    out.push(list.slice(start, ++i));
  }
}

/**
 * What a /ToUnicode map's `text` gives each code of `digits` hex digits (2 for a font of one byte a
 * code, 4 for two): a Map from code to the letters (hex digits, upper case), in the order the map
 * writes them; null when the map isn't fully understood (the app's FontForgetting.letters): anything
 * but one range of codes that is every code of that size, and sections of bfchar and bfrange
 * entries (a range that counts its letters up only within the last byte, or lists one for each
 * code); another map built on (usecmap), a string of an odd number of digits, a code of another
 * size, or a code given twice.
 */
export function mapLetters(text, digits) {
  if (digits !== 2 && digits !== 4) return null;
  if (/\busecmap\b/.test(text)) return null;
  for (const [word] of text.matchAll(/\b(?:begin|end)[A-Za-z]+\b/g)) if (!MAP_WORDS.has(word)) return null;
  // One range of codes, every code of the size.
  const spaces = [...text.matchAll(MAP_CODE_SPACE)];
  if (spaces.length !== 1 || spaces[0][1] !== '1') return null;
  const range = spaces[0][2];
  const bounds = (range.match(/<[^>]*>/g) ?? []).map(hexDigitsOf);
  if (bounds.length !== 2 || bounds[0] !== '0'.repeat(digits) || bounds[1].toUpperCase() !== 'F'.repeat(digits)) return null;
  if ([...range.replace(/<[^>]*>/g, '')].some((c) => !isMapSpace(c))) return null;
  if ((text.match(/begincodespacerange/g) ?? []).length !== 1) return null;
  const out = new Map();
  const put = (code, letters) => {
    if (!letters.length || letters.length % 2 || code > 0x7FFFFFFF || out.has(code)) return false;
    out.set(code, letters.toUpperCase());
    return true;
  };
  let count = 0;
  for (const section of text.matchAll(MAP_SECTION)) {
    count++;
    const ranges = section[3] === 'bfrange';
    const body = section[4];
    const entry = ranges ? MAP_RANGE : MAP_CHAR;
    let at = 0;
    for (;;) {
      while (at < body.length && isMapSpace(body[at])) at++;
      if (at === body.length) break;
      entry.lastIndex = at;
      const m = entry.exec(body);
      if (!m) return null;
      at = entry.lastIndex;
      if ((m[0].match(/<[^>]*>/g) ?? []).some((hex) => hexDigitsOf(hex).length % 2)) return null;
      const low = hexDigitsOf(m[1]);
      if (low.length !== digits) return null;
      if (!ranges) {
        if (!put(parseInt(low, 16), hexDigitsOf(m[2]))) return null;
        continue;
      }
      const high = hexDigitsOf(m[2]);
      if (high.length !== digits) return null;
      const first = parseInt(low, 16);
      const last = parseInt(high, 16);
      if (last < first) return null;
      if (m[4] !== undefined) {
        const listed = listedLetters(m[4]);
        if (!listed || listed.length !== last - first + 1) return null;
        for (let k = 0; k < listed.length; k++) if (!put(first + k, hexDigitsOf(listed[k]))) return null;
      } else {
        // Counted up in its last byte, as withoutCodes reads it: no further than that byte goes.
        const start = hexDigitsOf(m[3]);
        if (start.length < 2) return null;
        const byte = parseInt(start.slice(-2), 16);
        if (byte + (last - first) > 0xFF) return null;
        for (let k = 0; k <= last - first; k++) {
          if (!put(first + k, start.slice(0, -2) + (byte + k).toString(16).padStart(2, '0'))) return null;
        }
      }
    }
  }
  if ((text.match(/begin(?:bfchar|bfrange)/g) ?? []).length !== count) return null;
  return out;
}

/**
 * Whether `font` is a TrueType font that names its letters by a Latin encoding, as cairo writes one
 * (the app's FontRenumbering.named): an /Encoding, a descriptor whose flags say it isn't symbolic
 * (nonsymbolic set, symbolic not), and a TrueType program (FontFile2) and no other.
 */
function namedTrueType(font) {
  if (getName(font, 'Subtype') !== 'TrueType' || !font.has(N('Encoding'))) return false;
  const descriptor = getDict(font, 'FontDescriptor');
  if (!descriptor) return false;
  if (['FontFile', 'FontFile2', 'FontFile3'].filter((key) => descriptor.has(N(key))).length !== 1) return false;
  if (!(get(descriptor, 'FontFile2') instanceof PDFStream)) return false;
  const flags = getNumber(descriptor, 'Flags');
  return Number.isInteger(flags) && !(flags & 4) && !!(flags & 32);
}

/** Whether `font` is a Type 1 font (a Type 1 or CFF program) whose codes are those of an encoding it names, as cairo writes one (the app's typeOneByName). */
function typeOneByName(font) {
  const subtype = getName(font, 'Subtype');
  return (subtype === 'Type1' || subtype === 'MMType1') && get(font, 'Encoding') instanceof PDFName;
}

const BASE_ENCODINGS = { StandardEncoding: STANDARD, WinAnsiEncoding: WIN_ANSI, MacRomanEncoding: MAC_ROMAN };

/**
 * The glyph each code of a named TrueType font (namedTrueType) leads to, as PDFBox's
 * PDTrueTypeFont.codeToGID finds it for a font that isn't symbolic: the code's name by the font's
 * encoding, looked up by its character in the program's Unicode table, else by its Mac Roman code
 * in the (1, 0) table. Null where this doesn't know the encoding; a code it finds no glyph for
 * gives null (the app's post table names aren't read here).
 */
function namedGlyphs(ctx, font, cache) {
  const encoding = get(font, 'Encoding');
  let base = null;
  let differences = new Map();
  if (encoding instanceof PDFName) base = BASE_ENCODINGS[nameOf(encoding)] ?? null;
  else if (encoding instanceof PDFDict) {
    // Without a base, PDFBox takes the standard one for a font that isn't symbolic.
    const named = getName(encoding, 'BaseEncoding');
    base = named === null ? STANDARD : BASE_ENCODINGS[named] ?? null;
    differences = differencesOf(ctx, encoding);
  }
  if (!base || !differences) return null;
  const program = cache.bytes(get(getDict(font, 'FontDescriptor'), 'FontFile2'));
  const cmap = tableOf(program, 'cmap');
  if (!cmap || cmap.length < 4) return null;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const end = cmap.offset + cmap.length;
  let unicode = null;
  let roman = null;
  const count = view.getUint16(cmap.offset + 2);
  for (let i = 0; i < count && cmap.offset + 12 + 8 * i <= end; i++) {
    const record = cmap.offset + 4 + 8 * i;
    const platform = view.getUint16(record);
    const which = view.getUint16(record + 2);
    const isUnicode = (platform === 3 && which === 1) || (platform === 0 && (which === 3 || which === 4));
    const isRoman = platform === 1 && which === 0;
    if (!isUnicode && !isRoman) continue;
    const pairs = cmapPairs(view, cmap.offset + view.getUint32(record + 4), end);
    if (!pairs) continue;
    if (isUnicode) unicode = new Map(pairs);
    else roman = new Map(pairs);
  }
  return (code) => {
    const name = differences.has(code) ? nameOf(differences.get(code)) : base[code];
    if (!name || name === '.notdef') return null;
    let glyph = 0;
    const character = unicode && glyphToUnicode(name);
    if (character) glyph = unicode.get(character.codePointAt(0)) ?? 0;
    if (!glyph && roman) {
      const macCode = MAC_ROMAN.indexOf(name);
      if (macCode >= 0) glyph = roman.get(macCode) ?? 0;
    }
    return glyph > 0 ? glyph : null;
  };
}

/**
 * Whether `font` still tells something of the pages that go by the order of its codes or glyphs,
 * found as tellsOrder finds it but wider (the app's FontCleanup.tells). A page that goes was the
 * first to show one of its codes (shownFirstThere), and the codes the pages show count up from 0 or
 * 1 with none left out, MIN_COUNTED or more of them, in whatever order the pages show them (cairo
 * writes a form's text after the page's); or they rise in the order first shown by one of three
 * numberings: the code itself; the place of its entry in the /ToUnicode map as written (cairo
 * writes a font that names its letters, whose codes are the letters' own, in the order of first
 * use there); or, in such a TrueType font, the glyph it leads to. `gone` and `kept` as codesOf
 * gives them. Throws where something of the font can't be read.
 */
function tells(ctx, font, gone, kept, cache) {
  if (!shownFirstThere(gone, kept)) return false;
  if (!gone.all) {
    const all = new Set([...gone.set, ...kept.set]);
    let first = Infinity;
    let highest = -1;
    for (const code of all) {
      first = Math.min(first, code);
      highest = Math.max(highest, code);
    }
    if ((first === 0 || first === 1) && highest - first + 1 === all.size && all.size >= MIN_COUNTED) return true;
  }
  const firsts = firstsOf(gone, kept);
  if (rises(firsts, (code) => code)) return true;
  const size = codeBytes(font);
  const map = get(font, 'ToUnicode');
  // A map that can't be read is no map, as the app's try/catch around it has it.
  let entries = null;
  try { entries = size && map instanceof PDFStream ? mapLetters(cache.text(map), 2 * size) : null; } catch { entries = null; }
  if (entries) {
    const placeOf = new Map();
    [...entries.keys()].forEach((code, i) => placeOf.set(code, i));
    if (rises(firsts, (code) => placeOf.get(code))) return true;
  }
  if (namedTrueType(font)) {
    const glyphOf = namedGlyphs(ctx, font, cache);
    if (glyphOf && rises(firsts, glyphOf)) return true;
  }
  return false;
}

/**
 * Whether a font that names its letters by a Latin encoding, a code of which a page that goes
 * showed first, may tell the order where tells doesn't see it (the app's mayTellUnseen): cairo
 * writes such a font's glyphs and /ToUnicode map in the order it first used each letter, but a
 * group's letters after the page's, where the reading meets them at the group, so they don't rise.
 * A TrueType one is taken so where its map lists no code the pages don't show, or what they show
 * isn't known. A Type 1 one only where its map is also out of the order of its codes, as cairo's is
 * (other writers list the codes in their order).
 */
function mayTellUnseen(font, gone, kept, cache) {
  const named = namedTrueType(font);
  if (!named && !typeOneByName(font)) return false;
  if (named && (gone.all || kept.all)) return true;
  const map = get(font, 'ToUnicode');
  if (!(map instanceof PDFStream)) return false;
  const entries = mapLetters(cache.text(map), 2);
  if (!entries) return named;
  const codes = [...entries.keys()];
  if (!gone.all && !kept.all && !codes.every((code) => gone.set.has(code) || kept.set.has(code))) return false;
  return named || codes.some((code, i) => i > 0 && code < codes[i - 1]);
}

/**
 * Whether `font` still tells something of the pages that go by its order, as the app's
 * FontCleanup counts it while it numbers fonts again (Redact): tells, or shownFirstThere and
 * mayTellUnseen; tellsOrder alone where the font can't be read for that. Nothing here numbers it
 * again, so each such font counts.
 */
function fontTells(ctx, font, gone, kept, cache) {
  try {
    return tells(ctx, font, gone, kept, cache) || (shownFirstThere(gone, kept) && mayTellUnseen(font, gone, kept, cache));
  } catch {
    return !gone.all && !kept.all && tellsOrder(gone.firsts, kept.firsts, kept.set);
  }
}

// ---- The whole of it ----

/**
 * What `load` (a function that imports a module) gives, awaiting `tick` every twentieth of a
 * second while it loads (a slow network, before the module's first use), so that a Cancel is heard
 * then, not once it came; null where it doesn't load (offline before its first use).
 */
async function loaded(load, tick) {
  const loading = Promise.resolve().then(load);
  let settled = false;
  const ended = loading.then(() => { settled = true; }, () => { settled = true; });
  while (!settled) {
    await tick?.();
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
 * Makes the document's fonts forget what only the pages that go show (`pictured`: their indices
 * in `nodes`): the pages about to become pictures in Redact PDF (all of them with its everyPage),
 * the pages removed in Reorganize PDF and Merge PDF. Called while those pages still have their content, resources and
 * annotations; Redact's pictures are drawn from another reading of the PDF, which this doesn't
 * change. Only the fonts' dictionaries are changed, with new streams, arrays and dictionaries put
 * in them: no stream's data is written into, so a stream whose data another document shares (a
 * part of a split shares its source's) stays as it is there.
 *
 * With `everyFont`, every font the pages that stay can reach counts as if a page that went had
 * shown each of its codes: they keep only what they show themselves. For a part of a split,
 * whose fonts came whole with its pages, and none of whose pages goes.
 *
 * With `telling` (Redact PDF), every page that stays and can reach one of the fonts is read, not
 * only until nothing is left to forget, and the fonts that still tell something by the order of
 * their codes or glyphs are counted (see fontTells), while they are as they were.
 *
 * A page that stays and can't be read counts as showing every code of the fonts it can reach
 * (what was read of them still counts, as in the app): those stay whole, and the others are cut
 * all the same, with `telling` or without (the app's FontCleanup, 4.1.0).
 *
 * The form's own list of fonts (/AcroForm /DR) is kept whole while a page stays; when every page
 * goes (Redact PDF's everyPage), a font of it the pages showed text with is emptied like any
 * other: no field is left on a page to be drawn with it (the app's FontCleanup builds that list
 * from the pages that stay).
 *
 * With `namedFieldFonts` (Redact PDF, as the app's FontCleanup has it since 4.1.0), of the lists a
 * viewer draws a field's text with (the form's, a field's and those above it, its looks') only the
 * fonts the field's /DA names stay whole, for each field or comment with /DA on a page that stays
 * (all a list holds where a /DA isn't text); and, while such a page has a field, every font of
 * the form's list that isn't embedded (Chrome's viewer writes a letter the field's font hasn't
 * with any of them). Without it (Reorganize, Merge and Split) all those lists hold stays whole.
 *
 * With `stretches` (Redact PDF, as the app's FontCleanup since 4.1.0), content marked as one a
 * viewer may not know every operator of (BX and EX) counts as read; without it, as unreadable.
 *
 * `tick` is awaited before each page is read and each font cut, and while renumber.js loads, every
 * tenth of a second: it throws when the work is
 * cancelled, and lets the browser in now and then (cleanup.js's ticker), so that a long PDF
 * doesn't hold the screen still while its pages are read.
 * @param {import('./content.js').ContentReader} reader
 * @param {PDFDict[]} nodes the pages' dictionaries, in order
 * @param {Set<number>} pictured
 * @param {() => Promise<void>} [tick]
 * @param {{ everyFont?: boolean, cache?: FontCache, telling?: boolean, namedFieldFonts?: boolean, stretches?: boolean, renumber?: object | (() => Promise<object>), named?: () => Promise<object> }} [options] `cache`: one FontCache for all the parts of a split; `renumber`: renumber.js, or what loads it (awaited only when needed); `named`: what loads named-glyphs.js (awaited only for a font that names its letters)
 * @returns {Promise<number>} with `telling`, how many fonts tell the order (0 otherwise)
 */
export async function forgetFonts(reader, nodes, pictured, tick, { everyFont = false, cache = NO_CACHE, telling = false, namedFieldFonts = false, stretches = false, renumber: load = null, named: loadNamed = () => import('./named-glyphs.js') } = {}) {
  const { ctx, doc } = reader;
  // Fonts are numbered again for one document alone, and only where the order of its pages counts;
  // those that still tell something of it are counted then, also where renumber.js doesn't load.
  const counting = load != null && telling && !everyFont && cache === NO_CACHE;
  let renumbering = counting;
  let renumber = null;
  // Each page's place in the document, its first in the list: a font may number its codes in the
  // order the pages show them.
  const places = new Map();
  nodes.forEach((node, index) => {
    if (!places.has(node)) places.set(node, index);
  });
  const byPlace = (list) => [...list].sort((a, b) => places.get(a) - places.get(b));
  const going = new Set(byPlace(new Set([...pictured].map((index) => nodes[index]))));

  // What the pages that go show, and with which fonts.
  const hidden = new Reading(reader, { stretches, noting: counting });
  for (const node of going) {
    await tick?.();
    hidden.place = places.get(node);
    try {
      hidden.page(node);
    } catch {
      // Not understood: any font it can reach, any letter of it.
      const reached = new Set();
      fontsUnder(ctx, reader.resourcesOf(node), reached);
      fontsUnder(ctx, get(node, 'Annots'), reached);
      for (const font of reached) hidden.shown.set(font, ALL);
    }
  }
  if (everyFont) {
    // Every font a page that stays can reach, found as for a page that goes and can't be read.
    const lists = new Set();
    for (const node of new Set(nodes)) {
      if (going.has(node)) continue;
      await tick?.();
      const reached = new Set();
      const resources = reader.resourcesOf(node);
      // Pages often share one list: it is walked once.
      if (resources && !lists.has(resources)) {
        lists.add(resources);
        fontsUnder(ctx, resources, reached);
      }
      fontsUnder(ctx, get(node, 'Annots'), reached);
      for (const font of reached) hidden.shown.set(font, ALL);
    }
  }
  if (!hidden.shown.size) return 0;

  // What the pages that stay show with those fonts. A page that can't reach any of them isn't read.
  const wanted = new Set(hidden.shown.keys());
  const reaches = new Map();
  const reach = (start) => walk(ctx, start, (object) => wanted.has(object));
  // Numbering again, the strings shown with a font whose codes may be written again are noted,
  // and where (renumber.js's Checking); with no such font, the pages are read as they are without.
  // renumber.js is loaded only when a font the pages that go show is of a kind it knows (the
  // only fonts it may number again); should it not load (offline, never used before), the fonts
  // are left and counted as without it. While it loads (a slow network, before its first use),
  // `tick` is awaited every twentieth of a second, so that a Cancel is heard then, not once it came.
  if (renumbering && [...hidden.shown.keys()].some((font) => shapeOf(ctx, font))) {
    renumber = typeof load === 'function' ? await loaded(load, tick) : load;
  }
  renumbering &&= renumber != null;
  const checking = renumbering ? new renumber.Checking(ctx, new Set([...hidden.shown.keys()].filter((font) => renumber.watched(ctx, font)))) : null;
  const staying = new Reading(reader, { stretches, noting: counting, watch: checking?.watched.size ? checking : null });
  // The pages that stay and weren't read, or not to their end.
  const notRead = [];
  // Whether the pages that stay, as far as they are read, show every code those that go show of
  // each font: then no font loses anything, and the pages after needn't be read. (A page removed
  // from a long PDF seldom shows a letter no other page does.)
  const nothingToForget = () => [...hidden.shown].every(([font, codes]) => {
    const kept = staying.shown.get(font);
    return kept === ALL || (codes !== ALL && kept !== undefined && [...codes].every((code) => kept.has(code)));
  });
  const unreadThere = [];
  for (const node of new Set(nodes)) {
    if (going.has(node)) continue;
    await tick?.();
    const resources = reader.resourcesOf(node);
    if (resources && !reaches.has(resources)) reaches.set(resources, reach(resources));
    if (!(resources && reaches.get(resources)) && !reach(get(node, 'Annots'))) {
      notRead.push(node);
      continue;
    }
    staying.place = places.get(node);
    try {
      staying.page(node);
    } catch {
      // A page that stays can't be read: it might show any letter of any font it can reach, and
      // those stay whole. The fonts it can't reach are cut all the same: one such page no longer
      // keeps every font of the PDF as it was (the app's FontCleanup, 4.1.0).
      unreadThere.push(node);
      notRead.push(node);
      continue;
    }
    if (!telling && nothingToForget()) return 0;
  }
  // Every font such a page can reach counts as showing every code, once all are read (as the
  // app's everyFontOf): the order in which the others first showed its codes is still known. A
  // font a page that goes set counts as one, also without /Type (a viewer needs none to draw with
  // it). One walk for them all: the widgets of a form all lead to the whole tree of its fields.
  const walked = new Set();
  for (const node of unreadThere) {
    for (const start of [reader.resourcesOf(node), get(node, 'Annots')]) {
      walk(ctx, start, (object) => {
        if (wanted.has(object)) staying.shown.set(object, ALL);
      }, false, walked);
    }
  }
  // A page that stays and wasn't read whole may draw a form whose strings were noted under
  // another page's fonts: with fonts of its own named the same, or none.
  checking?.unread(notRead);
  // The fonts that tell the order, found while they are as they were, as the app counts them
  // while it numbers fonts again. Not for a split's part, whose fonts were never shown in the
  // order of another document's pages. Numbering again, also whether a page that goes showed one
  // of a font's codes first, and which of its codes give a space.
  const tellers = new Set();
  const firsts = new Set();
  // Fonts that number their letters by first use whose staying pages show a code a page that went showed first in no way a
  // viewer copies out as typed (see unspoken).
  const unspokenFor = new Set();
  const spacesOf = new Map();
  const settled = new Map();
  // The first place a page that stays may show any font without being read to its end (every other page is going or staying).
  let unreadFrom = Infinity;
  for (const node of unreadThere) unreadFrom = Math.min(unreadFrom, places.get(node) ?? 0);
  if (telling && !everyFont) {
    for (const font of hidden.shown.keys()) {
      if (!staying.shown.has(font)) continue;
      const gone = codesOf(hidden, font);
      const kept = codesOf(staying, font);
      if (fontTells(ctx, font, gone, kept, cache)) tellers.add(font);
      if (!counting) continue;
      try {
        if (shownFirstThere(gone, kept)) firsts.add(font);
        if (byFirstUse(ctx, font, firsts.has(font), tellers.has(font)) && unspoken(font, gone, kept, cache)) unspokenFor.add(font);
        // Which codes give a space is only for numbering again.
        if (renumbering) {
          const size = codeBytes(font);
          const spaces = size ? spaceCodes(ctx, font, size, cache) : null;
          if (spaces) spacesOf.set(font, spaces);
          settled.set(font, settledCodes(gone, kept, unreadFrom));
        }
      } catch {
        // Not understood: not numbered again, and counted where it was found to tell before that or would count without numbering.
        spacesOf.delete(font);
        if (!gone.all && !kept.all && tellsOrder(gone.firsts, kept.firsts, kept.set)) tellers.add(font);
      }
    }
  }
  // A form field's text is drawn by the viewer, with a font of the form's own list: those stay
  // whole. So do the fonts of the looks of a field, or of a comment that says how its text is
  // set (/DA, a free text comment's): a viewer draws such a look again when a value is typed in,
  // or when the form asks it to (/NeedAppearances), and takes the font /DA names from the look's
  // own list too (pdf.js does, and pdf-lib puts a field's font only there), for any letter typed.
  // All those lists hold counts, a font without /Type too (PDFBox and pdf.js need none).
  const whole = new Set();
  const listedSeen = new Set();
  const listed = (start) => walk(ctx, start, (object) => {
    whole.add(object);
  }, false, listedSeen);
  if (namedFieldFonts) {
    // Redact PDF (the app's FontCleanup, 4.1.0): only the fonts named. LibreOffice gives the form,
    // each field and each look the list of every font of the PDF, and to keep all a list holds
    // whole was to let no font forget anything. Only for what is on a page that stays; where a
    // /DA can't be read, all the lists hold stays whole.
    const form = getDict(doc.catalog, 'AcroForm');
    let fields = false;
    for (const node of nodes) {
      if (going.has(node)) continue;
      await tick?.();
      for (const annotation of items(ctx, get(node, 'Annots'))) {
        if (!(annotation instanceof PDFDict)) continue;
        const widget = getName(annotation, 'Subtype') === 'Widget';
        if (!widget && !annotation.has(N('DA'))) continue;
        if (widget) fields = true;
        const lists = looksOf(ctx, annotation).map((look) => get(look.dict, 'Resources'));
        const styles = [];
        for (let field = annotation, depth = 0; field instanceof PDFDict && depth < MAX_DEPTH; field = get(field, 'Parent'), depth++) {
          lists.push(get(field, 'DR'));
          styles.push(get(field, 'DA'));
        }
        lists.push(get(form, 'DR'));
        styles.push(get(form, 'DA'));
        const names = fontsNamed(styles);
        for (const list of lists) {
          if (names === null) {
            listed(list);
            continue;
          }
          const fonts = getDict(list, 'Font');
          if (fonts) for (const name of names) listed(get(fonts, name));
        }
      }
    }
    // Chrome's viewer (PDFium) writes a letter the field's own font hasn't with any font of the
    // form's list that isn't embedded and has the letter, whatever its name: those stay whole too
    // while a page that stays has a field. The embedded ones it doesn't take that way.
    if (fields) {
      const fonts = getDict(get(form, 'DR'), 'Font');
      for (const [, value] of fonts?.entries() ?? []) {
        const font = resolve(ctx, value);
        if (font instanceof PDFDict && !embedded(ctx, font)) whole.add(font);
      }
    }
  } else {
    if (nodes.some((node) => !going.has(node))) listed(get(getDict(doc.catalog, 'AcroForm'), 'DR'));
    for (const node of nodes) {
      if (going.has(node)) continue;
      await tick?.();
      for (const annotation of items(ctx, get(node, 'Annots'))) {
        if (annotation instanceof PDFDict && (getName(annotation, 'Subtype') === 'Widget' || annotation.has(N('DA')))) {
          for (const look of looksOf(ctx, annotation)) listed(get(look.dict, 'Resources'));
        }
        for (let field = annotation, depth = 0; field instanceof PDFDict && depth < 32; field = get(field, 'Parent'), depth++) {
          listed(get(field, 'DR'));
        }
      }
    }
  }

  // A font that names its letters is cut by the glyphs its codes' letter names lead to (named-glyphs.js, loaded
  // for such a font alone); where that doesn't load (offline before its first use) the font is left whole, and counted.
  let namedParts = null;
  const uncut = new Set();
  const named = [...hidden.shown.keys()].filter((font) => {
    const kept = staying.shown.get(font);
    return !whole.has(font) && kept !== undefined && kept !== ALL && namedTrueType(font);
  });
  if (named.length) {
    namedParts = (await loaded(loadNamed, tick))?.namedParts ?? null;
    if (!namedParts) for (const font of named) uncut.add(font);
  }
  // The boxes of the fonts that may be numbered again, before they forget and after (renumber.js's Boxes, the app's
  // FontRenumbering.Boxes, 4.2.0): a font whose box says a letter only a page that goes showed was there is counted, not
  // numbered again.
  let boxes = null;
  if (renumbering) {
    try {
      boxes = new renumber.Boxes(ctx, [...hidden.shown.keys()].filter((font) => {
        const kept = staying.shown.get(font);
        return !whole.has(font) && kept !== undefined && kept !== ALL;
      }));
    } catch {
      boxes = null;
    }
  }
  let users = null;
  const usersOnce = () => (users ??= usersOf(reader));
  for (const [font, codes] of hidden.shown) {
    await tick?.();
    if (whole.has(font)) continue;
    const kept = staying.shown.get(font);
    if (kept === ALL) continue;
    if (kept === undefined) {
      emptyFont(font);
      continue;
    }
    const size = codeBytes(font);
    if (!size) continue;
    // The codes to forget: those the pages that go show and none that stays does, or, when what
    // the pages that go show isn't known, every code no page that stays shows. Never those that
    // give a space: a page that stays copies out with spaces as wide as they say (see spaceOf).
    const { spaces, widths, unmapped } = spaceOf(ctx, font, size, cache);
    const forgotten = codes === ALL ? (code) => !kept.has(code) : (code) => codes.has(code) && !kept.has(code);
    const dropped = (code) => forgotten(code) && !spaces.has(code);
    // The map forgets code 32's letter where 32 stays only for PDFBox's width of the space.
    const unmapsSpace = unmapped && forgotten(32);
    const unmapping = unmapsSpace ? (code) => code === 32 || dropped(code) : dropped;
    if (codes !== ALL && ![...codes].some(dropped) && unmapping === dropped) continue;
    // The lists of every glyph the font program has, by name (/CharSet) or by CID (/CIDSet),
    // would still name those dropped now. No viewer needs either (the app's forgetCodes, 4.1.0).
    const descendants = items(ctx, get(font, 'DescendantFonts'));
    const holder = descendants.length === 1 && descendants[0] instanceof PDFDict ? descendants[0] : font;
    const descriptor = get(holder, 'FontDescriptor');
    if (descriptor instanceof PDFDict) {
      descriptor.delete(N('CharSet'));
      descriptor.delete(N('CIDSet'));
    }
    const type3 = getName(font, 'Subtype') === 'Type3';
    if (type3) pruneCharProcs(ctx, font, kept, spaces, dropped);
    // For a redaction, code 32's glyph, which stays for its width alone, has no outline: it is the letter that is the 32nd by first use.
    else pruneProgram(reader, font, kept, spaces, dropped, usersOnce, cache, renumbering && unmapsSpace, namedParts);
    pruneToUnicode(ctx, font, unmapping, cache);
    if (getName(font, 'Subtype') !== 'Type0') {
      if (widths !== 'whole') pruneWidths(ctx, font, dropped, widths === 'mean');
      pruneDifferences(ctx, font, dropped);
    } else {
      pruneGlyphMap(ctx, font, dropped, usersOnce, cache);
      if (widths !== 'whole') pruneCompositeWidths(ctx, font, dropped, usersOnce, widths === 'mean');
    }
  }
  if (!counting) return tellers.size;
  // The fonts counted: those that still tell, and those a code a page that stays shows that no viewer copies out as that
  // page typed it, and the fonts of a face LibreOffice split, where a page that goes may have shaped the split (the
  // app's FontCleanup.forget, 4.2.0). Where renumber.js didn't load, none was numbered again.
  const told = (done) => {
    const out = new Set();
    for (const font of tellers) if (!done.has(font) || unspokenFor.has(font)) out.add(font);
    for (const font of unspokenFor) out.add(font);
    for (const font of splitFonts(hidden, staying, whole)) out.add(font);
    for (const font of uncut) if (!done.has(font)) out.add(font);
    return out.size;
  };
  if (!renumbering) return told(new Set());

  // Then the fonts that number their letters by first use are numbered again, where that is
  // understood beyond doubt; the others still tell, and the user is told of those.
  // Where the boxes can't be known, every font counts as one whose box says too much.
  let leaking = null;
  try {
    leaking = boxes?.leaking() ?? null;
  } catch {
    leaking = null;
  }
  const wantedFonts = [];
  for (const font of hidden.shown.keys()) {
    const kept = staying.shown.get(font);
    const spaces = spacesOf.get(font);
    if (kept === undefined || kept === ALL || !spaces) continue;
    wantedFonts.push({
      font, kept: new Set(kept), spaces, first: firsts.has(font), tells: tellers.has(font), leaks: leaking === null || leaking.has(font), settled: settled.get(font) ?? 0,
    });
  }
  let done;
  try {
    done = await renumber.renumber(
      reader, wantedFonts, checking, whole, new Set([...hidden.starts, ...staying.starts]), new Set([...hidden.came, ...staying.came]),
      (origin, watch, decode) => new Reading(reader, { stretches, watch, shallow: true, decode }).again(origin), tick,
    );
  } catch (e) {
    // A stop comes through as it was; anything else leaves the fonts as they are (nothing is
    // changed before everything is known to hold).
    if (e instanceof renumber.Stopped) throw e.cause;
    done = new Set();
  }
  return told(done);
}

// What renumber.js reads fonts and pages with: the same readers this file cuts fonts by, none of
// which reordering.js (which writes the new programs) uses.
export {
  codeBytes, walk, fixedPitch, meanOf, differencesOf, compositeWidths, dictionaryWidth, tableOf, cmapPairs, simpleGlyphs, namedGlyphs,
  fontsNamed, PDFJS_SPACE_CODES, hasActualText, isGroup,
};
