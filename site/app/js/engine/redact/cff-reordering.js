// Writing a CFF font program again with its glyphs in an order that depends only on the glyphs
// left, for Redact PDF (the app's core/CffReordering.kt, 4.2.0, with the parts of CffForgetting.kt
// and PostScriptNames.kt it stands on; renumber-cff.js is its FontRenumbering side): what
// reordering.js does for TrueType programs, for the programs cairo keeps under /FontFile3 (the PDF
// subtypes Type1C and CIDFontType0C). cairo gives a subset's glyphs, and the codes of its letters,
// their places in the order the document first used them, and fills the subroutines the glyphs it
// ever had call: a page that stays keeps its codes when a redacted one goes, so what is left would
// spell, in that order, what the redacted page showed first.
//
// Two shapes are written, each only where it is understood beyond doubt, else read, planNamed or
// planCid give null and the font stays as it is:
// - a font keyed by name (/Type1 with a Latin /Encoding): the codes stay, and the program's glyphs
//   come in the order of their codes. Its own encoding gives each of them its code again, its
//   charset their names, and its strings the names it has of its own, sorted.
// - a font keyed by CID, the CID of each glyph its own number (Identity-H): the codes change, as
//   reordering.js changes a TrueType font's. Glyph k is CID k.
//
// Nothing is copied by its place: the program is made anew, part after part in a layout of its own
// (header, name, first dictionary, strings, global subroutines, encoding, charset, the list that
// sends glyphs to the font dictionary, outlines, font dictionary, private dictionary, local
// subroutines), so no gap or padding of the old program is left, and no number in it that tells
// where a glyph stood. The first dictionary's entries are copied in their order but for the places,
// which are written in five bytes each. Every glyph that stays has its outline, its name or CID,
// its private dictionary and the subroutines it calls byte for byte; a subroutine no such glyph
// calls is one byte, `return` (the count of subroutines stays, as the numbers that call them
// depend on it). No glyph is ever drawn or measured here: an outline is a run of bytes that is
// copied, and a viewer reads the same bytes as before.
//
// What the app reads with CffForgetting is ported below (INDEX and DICT, the first dictionary and
// the font's parts, the charset, the encoding, the reader of charstrings that finds the
// subroutines a glyph calls) and the 391 standard strings (PostScriptNames). Left out: the
// predefined charsets and encodings (ISOAdobe, Expert, ExpertSubset, Standard, Expert), which
// CffReordering refuses at once whatever else it reads (a font keyed by CID has none, and a font
// keyed by name needs an encoding of its own with a charset of its own), so parse gives null
// where it would have read one; the strings those lists name are not needed either.
//
// The long loops are async: `tick` (optional) is awaited before the first glyph and then after
// every TICK_EVERY of them, and whatever it throws (a cancel) comes through as thrown, not as
// "damaged" (reordering.js's guarding). read, write and holds are synchronous and take about as
// long as the program is long, plus at most BUDGET steps of reading outlines.
import { sha256 } from './sha256.js';
import { guarding, newNumbers, ordinalNames, TICK_EVERY } from './reordering.js';

/** The bytes of outlines and subroutines all the glyphs that stay may run through, the subroutines they call counted each time. */
const BUDGET = 2 ** 22;

const RETURN = 11;

// ---- Bytes ----
// Reading past the end throws, as the app's arrays do: what isn't there isn't understood.

function u8(b, at) {
  if (!(at >= 0 && at < b.length)) throw new RangeError('Past the end');
  return b[at];
}

function u16(b, at) {
  if (!(at >= 0 && at + 2 <= b.length)) throw new RangeError('Past the end');
  return (b[at] << 8) | b[at + 1];
}

const s16 = (b, at) => (u16(b, at) << 16) >> 16;

/** `b` from `from` up to `to`, a copy; throws where that is not inside it. */
function range(b, from, to) {
  if (!(from >= 0 && from <= to && to <= b.length)) throw new RangeError('Past the end');
  return b.slice(from, to);
}

/** Whether `a` from `aFrom` to `aTo` and `b` from `bFrom` to `bTo` hold the same bytes. */
function sameRange(a, aFrom, aTo, b, bFrom, bTo) {
  if (!(aFrom >= 0 && aFrom <= aTo && aTo <= a.length && bFrom >= 0 && bFrom <= bTo && bTo <= b.length) || aTo - aFrom !== bTo - bFrom) return false;
  for (let i = 0; i < aTo - aFrom; i++) if (a[aFrom + i] !== b[bFrom + i]) return false;
  return true;
}

function latin1(b, from, to) {
  let s = '';
  for (let i = from; i < to; i += 4096) s += String.fromCharCode(...b.subarray(i, Math.min(to, i + 4096)));
  return s;
}

const latin1Bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xFF);

function concat(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function contains(b, from, to, part) {
  if (!part.length) return false;
  outer: for (let i = from; i <= to - part.length; i++) {
    for (let k = 0; k < part.length; k++) if (b[i + k] !== part[k]) continue outer;
    return true;
  }
  return false;
}

// ---- The standard strings ----

/** The 391 standard strings of the Compact Font Format (Adobe Technical Note 5176, appendix A): a glyph or a text of a font is named by its number in this list, or by a string of the font's own from 391 on. */
export const STRINGS = (
  '.notdef space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash ' +
  'zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V ' +
  'W X Y Z bracketleft backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft ' +
  'bar braceright asciitilde exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft ' +
  'guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ' +
  'ellipsis perthousand questiondown grave acute circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash ' +
  'AE ordfeminine Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls onesuperior logicalnot mu trademark Eth onehalf ' +
  'plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright ' +
  'Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde ' +
  'Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis ' +
  'agrave aring atilde ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ' +
  'ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ydieresis zcaron exclamsmall Hungarumlautsmall dollaroldstyle dollarsuperior ' +
  'ampersandsmall Acutesmall parenleftsuperior parenrightsuperior twodotenleader onedotenleader zerooldstyle oneoldstyle twooldstyle ' +
  'threeoldstyle fouroldstyle fiveoldstyle sixoldstyle sevenoldstyle eightoldstyle nineoldstyle commasuperior threequartersemdash ' +
  'periodsuperior questionsmall asuperior bsuperior centsuperior dsuperior esuperior isuperior lsuperior msuperior nsuperior osuperior ' +
  'rsuperior ssuperior tsuperior ff ffi ffl parenleftinferior parenrightinferior Circumflexsmall hyphensuperior Gravesmall Asmall Bsmall Csmall ' +
  'Dsmall Esmall Fsmall Gsmall Hsmall Ismall Jsmall Ksmall Lsmall Msmall Nsmall Osmall Psmall Qsmall Rsmall Ssmall Tsmall Usmall Vsmall Wsmall ' +
  'Xsmall Ysmall Zsmall colonmonetary onefitted rupiah Tildesmall exclamdownsmall centoldstyle Lslashsmall Scaronsmall Zcaronsmall ' +
  'Dieresissmall Brevesmall Caronsmall Dotaccentsmall Macronsmall figuredash hypheninferior Ogoneksmall Ringsmall Cedillasmall ' +
  'questiondownsmall oneeighth threeeighths fiveeighths seveneighths onethird twothirds zerosuperior foursuperior fivesuperior sixsuperior ' +
  'sevensuperior eightsuperior ninesuperior zeroinferior oneinferior twoinferior threeinferior fourinferior fiveinferior sixinferior ' +
  'seveninferior eightinferior nineinferior centinferior dollarinferior periodinferior commainferior Agravesmall Aacutesmall Acircumflexsmall ' +
  'Atildesmall Adieresissmall Aringsmall AEsmall Ccedillasmall Egravesmall Eacutesmall Ecircumflexsmall Edieresissmall Igravesmall Iacutesmall ' +
  'Icircumflexsmall Idieresissmall Ethsmall Ntildesmall Ogravesmall Oacutesmall Ocircumflexsmall Otildesmall Odieresissmall OEsmall Oslashsmall ' +
  'Ugravesmall Uacutesmall Ucircumflexsmall Udieresissmall Yacutesmall Thornsmall Ydieresissmall 001.000 001.001 001.002 001.003 Black Bold ' +
  'Book Light Medium Regular Roman Semibold'
).split(' ');

/** How many strings every font has without holding them: a font's own are numbered from here on. */
export const STANDARD = 391;

const IDS = new Map(STRINGS.map((name, i) => [name, i]));

/** The number of the standard string `name`, or -1 when it is none of them. */
export const standardId = (name) => IDS.get(name) ?? -1;

// ---- Reading (the app's CffForgetting) ----

// Dictionary operators: a two-byte operator 12 x is ESCAPE + x.
export const ESCAPE = 0x0C00;
export const CHARSET = 15;
export const ENCODING = 16;
export const CHARSTRINGS = 17;
export const PRIVATE = 18;
export const SUBRS = 19;
export const CHARSTRING_TYPE = ESCAPE + 6;
export const SYNTHETIC_BASE = ESCAPE + 20;
export const ROS = ESCAPE + 30;
export const CID_COUNT = ESCAPE + 34;
export const FD_ARRAY = ESCAPE + 36;
export const FD_SELECT = ESCAPE + 37;

/** The entries whose number is a string's: version, Notice, FullName, FamilyName, Weight, Copyright, PostScript, BaseFontName, FontName. */
const NAMING = new Set([0, 1, 2, 3, 4, ESCAPE, ESCAPE + 21, ESCAPE + 22, ESCAPE + 38]);

// The limits of a charstring: numbers waiting, subroutines within subroutines (the format says 48 and 10; viewers allow more), and steps for the whole font.
const STACK = 513;
const DEPTH = 16;
const STEPS = 200_000_000;

// Charstring operators.
const HSTEM = 1;
const VSTEM = 3;
const VMOVETO = 4;
const RLINETO = 5;
const HLINETO = 6;
const VLINETO = 7;
const RRCURVETO = 8;
const CALLSUBR = 10;
const ENDCHAR = 14;
const HSTEMHM = 18;
const HINTMASK = 19;
const CNTRMASK = 20;
const RMOVETO = 21;
const HMOVETO = 22;
const VSTEMHM = 23;
const RCURVELINE = 24;
const RLINECURVE = 25;
const VVCURVETO = 26;
const HHCURVETO = 27;
const CALLGSUBR = 29;
const VHCURVETO = 30;
const HVCURVETO = 31;

// The two-byte ones, by their second byte.
const DOTSECTION = 0;
const AND = 3;
const OR = 4;
const NOT = 5;
const ABS = 9;
const ADD = 10;
const SUB = 11;
const DIV = 12;
const NEG = 14;
const EQ = 15;
const DROP = 18;
const PUT = 20;
const GET = 21;
const IFELSE = 22;
const RANDOM = 23;
const MUL = 24;
const SQRT = 26;
const DUP = 27;
const EXCH = 28;
const INDEX = 29;
const ROLL = 30;
const HFLEX = 34;
const FLEX = 35;
const HFLEX1 = 36;
const FLEX1 = 37;

/** An INDEX: a list of pieces of data. `starts` has where each begins, and after the last one where it ends. */
export class Index {
  constructor(at, starts) {
    this.at = at;
    this.starts = starts;
  }

  get count() {
    return this.starts.length - 1;
  }

  get end() {
    return this.starts[this.starts.length - 1];
  }
}

/** The INDEX of `b` at `at`; null where it isn't sound. */
export function index(b, at) {
  if (at < 0 || at + 2 > b.length) return null;
  const count = u16(b, at);
  if (count === 0) return new Index(at, Int32Array.of(at + 2));
  if (at + 3 > b.length) return null;
  const width = b[at + 2];
  if (width < 1 || width > 4) return null;
  // The places are counted from the byte before the data, the first being 1.
  const base = at + 3 + (count + 1) * width - 1;
  if (base + 1 > b.length) return null;
  const starts = new Int32Array(count + 1);
  let last = 1;
  for (let i = 0; i <= count; i++) {
    let offset = 0;
    for (let k = 0; k < width; k++) offset = offset * 256 + b[at + 3 + i * width + k];
    if ((i === 0 && offset !== 1) || offset < last || base + offset > b.length) return null;
    last = offset;
    starts[i] = base + offset;
  }
  return new Index(at, starts);
}

/** A number of a dictionary, in the bytes from `at` to `end`; `whole` when it is written as a whole number. */
class Num {
  constructor(at, end, value, whole) {
    this.at = at;
    this.end = end;
    this.value = value;
    this.whole = whole;
  }
}

/** An entry of a dictionary: its `numbers`, then its operator `op` (a two-byte operator 12 x is ESCAPE + x). */
export class Entry {
  constructor(op, at, end, numbers) {
    this.op = op;
    this.at = at;
    this.end = end;
    this.numbers = numbers;
  }

  /** Its number `i` when that is a whole number, else null. */
  whole(i = 0) {
    const n = this.numbers[i];
    return n && n.whole ? n.value : null;
  }
}

/** A real number as Java reads it from the text a dictionary's half bytes spell; null where that is none. */
function real(text) {
  return /^-?(?:\d+\.?\d*|\.\d+)(?:E-?\d+)?$/.test(text) ? Number(text) : null;
}

/** The entries of the dictionary in the bytes `from` to `to`, or null when it isn't sound or has an operator twice. */
export function dict(b, from, to) {
  if (from < 0 || to > b.length || from > to) return null;
  const entries = [];
  let numbers = [];
  let start = from;
  let at = from;
  while (at < to) {
    const b0 = b[at];
    if (b0 <= 21) {
      const end = b0 === 12 ? at + 2 : at + 1;
      if (end > to) return null;
      const op = b0 === 12 ? ESCAPE + b[at + 1] : b0;
      if (entries.some((e) => e.op === op)) return null;
      entries.push(new Entry(op, start, end, numbers));
      numbers = [];
      start = end;
      at = end;
    } else if (b0 === 30) {
      // A real number, a digit or a sign to each half byte, until the half byte 15.
      let text = '';
      let p = at + 1;
      let done = false;
      while (!done) {
        if (p >= to) return null;
        const both = b[p++];
        for (const half of [both >> 4, both & 15]) {
          if (done) break;
          if (half <= 9) text += half;
          else if (half === 10) text += '.';
          else if (half === 11) text += 'E';
          else if (half === 12) text += 'E-';
          else if (half === 14) text += '-';
          else if (half === 15) done = true;
          else return null;
        }
      }
      const value = real(text);
      if (value === null) return null;
      numbers.push(new Num(at, p, value, false));
      at = p;
    } else if (b0 === 28 || b0 === 29 || (b0 >= 32 && b0 <= 254)) {
      const end = at + (b0 === 28 ? 3 : b0 === 29 ? 5 : b0 <= 246 ? 1 : 2);
      if (end > to) return null;
      let value;
      if (b0 === 28) value = s16(b, at + 1);
      else if (b0 === 29) value = (u16(b, at + 1) << 16) | u16(b, at + 3);
      else if (b0 <= 246) value = b0 - 139;
      else if (b0 <= 250) value = (b0 - 247) * 256 + b[at + 1] + 108;
      else value = -(b0 - 251) * 256 - b[at + 1] - 108;
      numbers.push(new Num(at, end, value, true));
      at = end;
    } else {
      return null;
    }
    if (numbers.length > 48) return null;
  }
  return numbers.length === 0 ? entries : null;
}

/** The subroutines of an INDEX: which of them a glyph read so far calls, and what is added to the number they are called by. */
export class Routines {
  constructor(idx) {
    this.index = idx;
    this.used = new Uint8Array(idx.count);
    this.bias = idx.count < 1240 ? 107 : idx.count < 33900 ? 1131 : 32768;
  }
}

/**
 * The font's own encoding, of a font keyed by name: the glyph each code leads to in `codes`, and
 * where it is written: from `at` to `end`, `count` codes (`format` 0) or runs of codes (1), and its
 * added entries from `more` on (their count first), -1 when it has none.
 */
export class Encoding {
  constructor(at, end, format, count, more, codes) {
    this.at = at;
    this.end = end;
    this.format = format;
    this.count = count;
    this.more = more;
    this.codes = codes;
  }
}

/**
 * A CFF font, read: its data `b`, the INDEX with its first dictionary (`top`) and that
 * dictionary's entries (`entries`), its strings, glyphs and subroutines, and for each glyph its
 * name's string or its CID (`ids`, written from `charsetAt` to `charsetEnd` in `charsetFormat`).
 * `locals`: the subroutines of each font dictionary's own (one dictionary in a font keyed by
 * name), `dictOf`: for each glyph its dictionary. `named`: the strings the dictionaries name
 * (a notice, the font's name and such): they stay.
 */
export class Font {
  constructor(b, top, entries, strings, global, glyphs, cid, charsetAt, charsetEnd, charsetFormat, ids, encoding, locals, dictOf, named) {
    this.b = b;
    this.top = top;
    this.entries = entries;
    this.strings = strings;
    this.global = global;
    this.glyphs = glyphs;
    this.cid = cid;
    this.charsetAt = charsetAt;
    this.charsetEnd = charsetEnd;
    this.charsetFormat = charsetFormat;
    this.ids = ids;
    this.encoding = encoding;
    this.locals = locals;
    this.dictOf = dictOf;
    this.named = named;
  }

  /** The string numbered `sid`, or null when the font hasn't one. */
  string(sid) {
    if (sid < 0) return null;
    if (sid < STANDARD) return STRINGS[sid];
    if (sid - STANDARD < this.strings.count) return latin1(this.b, this.strings.starts[sid - STANDARD], this.strings.starts[sid - STANDARD + 1]);
    return null;
  }

  localOf(gid) {
    return this.locals[this.dictOf ? this.dictOf[gid] : 0];
  }
}

/**
 * The CFF data `b` read (bare, not in an OpenType file): version 1, one font, its INDEXes, its
 * first dictionary, glyphs, private dictionaries and their subroutines, charset and encoding, each
 * part in a place of its own; null where any of that isn't sound. A predefined charset or encoding
 * gives null here (see the head of this file).
 */
export function parse(b) {
  // The header: version 1 (CFF2, the version of variable fonts, is another format), then its own size.
  if (b.length < 4 || b[0] !== 1) return null;
  const header = b[2];
  if (header < 4) return null;
  const names = index(b, header);
  if (!names) return null;
  // One font, and not one marked as deleted.
  if (names.count !== 1 || names.end === names.starts[0] || u8(b, names.starts[0]) === 0) return null;
  const top = index(b, names.end);
  if (!top || top.count !== 1) return null;
  const strings = index(b, top.end);
  if (!strings) return null;
  const globalIndex = index(b, strings.end);
  if (!globalIndex) return null;
  const global = new Routines(globalIndex);
  const entries = dict(b, top.starts[0], top.starts[1]);
  if (!entries) return null;
  const entry = (op) => entries.find((e) => e.op === op) ?? null;
  const single = (e) => (e && e.numbers.length === 1 ? e.whole() : null);
  // Type 2 charstrings only, and no font that is another one changed.
  const type = entry(CHARSTRING_TYPE);
  if (type && (type.numbers.length !== 1 || type.whole() !== 2)) return null;
  if (entry(SYNTHETIC_BASE)) return null;
  const glyphsAt = single(entry(CHARSTRINGS));
  if (glyphsAt === null) return null;
  const glyphs = index(b, glyphsAt);
  if (!glyphs) return null;
  const count = glyphs.count;
  if (count < 1) return null;

  // Every part read is noted with where it starts and ends: none may lie over another.
  const parts = new Map();
  const part = (from, to) => parts.set(`${from},${to}`, [from, to]);
  part(0, header);
  for (const idx of [names, top, strings, globalIndex, glyphs]) part(idx.at, idx.end);
  const named = new Set();
  const name = (dictionary) => {
    for (const e of dictionary) {
      const sids = NAMING.has(e.op) ? 1 : e.op === ROS ? 2 : 0;
      for (let i = 0; i < sids; i++) {
        const sid = e.whole(i);
        if (sid !== null) named.add(sid);
      }
    }
  };
  name(entries);

  // The subroutines the private dictionary an entry of `dictionary` places has: null without any. False when something isn't sound.
  const locals = [];
  const seen = new Map();
  const own = (dictionary) => {
    const place = dictionary.find((e) => e.op === PRIVATE);
    if (!place) {
      locals.push(null);
      return true;
    }
    const size = place.whole(0);
    if (size === null) return false;
    const at = place.whole(1);
    if (at === null) return false;
    if (place.numbers.length !== 2 || size < 0 || at < 0 || at + size > b.length) return false;
    const inside = dict(b, at, at + size);
    if (!inside) return false;
    if (size > 0) part(at, at + size);
    const subrs = inside.find((e) => e.op === SUBRS);
    if (!subrs) {
      locals.push(null);
      return true;
    }
    const relative = subrs.numbers.length === 1 ? subrs.whole() : null;
    if (relative === null) return false;
    const start = at + relative;
    if (start < 0 || start > b.length) return false;
    // Dictionaries may share their subroutines.
    let routines = seen.get(start);
    if (!routines) {
      const idx = index(b, start);
      if (!idx) return false;
      part(idx.at, idx.end);
      routines = new Routines(idx);
      seen.set(start, routines);
    }
    locals.push(routines);
    return true;
  };

  const cid = entry(ROS) !== null;
  let dictOf = null;
  if (cid) {
    const arrayAt = single(entry(FD_ARRAY));
    if (arrayAt === null) return null;
    const array = index(b, arrayAt);
    if (!array || array.count < 1 || array.count > 256) return null;
    part(array.at, array.end);
    for (let i = 0; i < array.count; i++) {
      const inside = dict(b, array.starts[i], array.starts[i + 1]);
      if (!inside) return null;
      name(inside);
      if (!own(inside)) return null;
    }
    // Which dictionary each glyph goes by: one byte for each, or runs of glyphs.
    const at = single(entry(FD_SELECT));
    if (at === null || at < 0 || at >= b.length) return null;
    const select = new Int32Array(count);
    let end;
    if (b[at] === 0) {
      end = at + 1 + count;
      if (end > b.length) return null;
      for (let gid = 0; gid < count; gid++) select[gid] = b[at + 1 + gid];
    } else if (b[at] === 3) {
      if (at + 5 > b.length) return null;
      const runs = u16(b, at + 1);
      end = at + 5 + 3 * runs;
      if (runs < 1 || end > b.length || u16(b, at + 3) !== 0 || u16(b, end - 2) !== count) return null;
      for (let run = 0; run < runs; run++) {
        const first = u16(b, at + 3 + 3 * run);
        const next = u16(b, at + 6 + 3 * run);
        if (next <= first || next > count) return null;
        for (let gid = first; gid < next; gid++) select[gid] = b[at + 5 + 3 * run];
      }
    } else {
      return null;
    }
    if (select.some((d) => d >= array.count)) return null;
    part(at, end);
    dictOf = select;
  } else {
    if (entry(FD_ARRAY) || entry(FD_SELECT)) return null;
    if (!own(entries)) return null;
  }

  // The charset: for each glyph but the first the string of its name, or its CID.
  const charsetEntry = entry(CHARSET);
  const charsetAt = charsetEntry ? single(charsetEntry) : 0;
  if (charsetAt === null) return null;
  const ids = new Int32Array(count);
  let charsetEnd = charsetAt;
  let charsetFormat = -1;
  // A predefined list of names (0 to 2) isn't read: see the head of this file.
  if (charsetAt >= 0 && charsetAt <= 2) return null;
  if (charsetAt < 0 || charsetAt >= b.length) return null;
  charsetFormat = b[charsetAt];
  let at = charsetAt + 1;
  if (charsetFormat === 0) {
    if (at + 2 * (count - 1) > b.length) return null;
    for (let gid = 1; gid < count; gid++) ids[gid] = u16(b, at + 2 * (gid - 1));
    at += 2 * (count - 1);
  } else if (charsetFormat === 1 || charsetFormat === 2) {
    // Runs: a first number and how many more count up from it.
    const width = charsetFormat === 1 ? 3 : 4;
    let gid = 1;
    while (gid < count) {
      if (at + width > b.length) return null;
      const first = u16(b, at);
      const more = charsetFormat === 1 ? b[at + 2] : u16(b, at + 2);
      at += width;
      // A last run may say more glyphs than are left, but no run may count past what two bytes hold.
      if (first + more > 0xFFFF && first + (count - 1 - gid) > 0xFFFF) return null;
      for (let k = 0; k <= more; k++) {
        if (gid === count) break;
        ids[gid++] = first + k;
      }
    }
  } else {
    return null;
  }
  charsetEnd = at;
  part(charsetAt, charsetEnd);
  if (!cid && ids.some((id) => id >= STANDARD + strings.count)) return null;

  // The encoding of a font keyed by name: a code for each glyph in turn, or runs of codes, then perhaps more codes for glyphs by their names.
  let encoding = null;
  if (!cid) {
    const encodingEntry = entry(ENCODING);
    const encodingAt = encodingEntry ? single(encodingEntry) : 0;
    if (encodingAt === null) return null;
    const codes = new Int32Array(256);
    const glyphNamed = (sid) => {
      for (let g = 1; g < count; g++) if (ids[g] === sid) return g;
      return 0;
    };
    // A predefined encoding (0, 1) isn't read either.
    if (encodingAt >= 0 && encodingAt <= 1) return null;
    if (encodingAt < 0 || encodingAt + 2 > b.length) return null;
    const format = b[encodingAt] & 0x7F;
    const entriesHere = b[encodingAt + 1];
    let p = encodingAt + 2;
    if (format === 0) {
      if (p + entriesHere > b.length) return null;
      for (let i = 0; i < entriesHere; i++) if (i + 1 < count) codes[b[p + i]] = i + 1;
      p += entriesHere;
    } else if (format === 1) {
      if (p + 2 * entriesHere > b.length) return null;
      let gid = 1;
      for (let run = 0; run < entriesHere; run++) {
        const first = b[p + 2 * run];
        const more = b[p + 2 * run + 1];
        if (first + more > 255) return null;
        for (let k = 0; k <= more; k++) {
          if (gid < count) codes[first + k] = gid;
          gid++;
        }
      }
      p += 2 * entriesHere;
    } else {
      return null;
    }
    let more = -1;
    if (b[encodingAt] & 0x80) {
      more = p;
      if (p + 1 > b.length) return null;
      const added = b[p];
      if (p + 1 + 3 * added > b.length) return null;
      for (let i = 0; i < added; i++) {
        const glyph = glyphNamed(u16(b, p + 2 + 3 * i));
        if (glyph !== 0) codes[b[p + 1 + 3 * i]] = glyph;
      }
      p += 1 + 3 * added;
    }
    part(encodingAt, p);
    encoding = new Encoding(encodingAt, p, format, entriesHere, more, codes);
  }

  // No part over another; two entries may point at the very same part.
  let end = 0;
  for (const [from, to] of [...parts.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    if (from < end) return null;
    end = to;
  }
  return new Font(b, top, entries, strings, global, glyphs, cid, charsetAt, charsetEnd, charsetFormat, ids, encoding, locals, dictOf, named);
}

/**
 * Reads a glyph's Type 2 charstring the way a viewer runs it, only to learn two things: which
 * subroutines it calls, and whether it ends as an accented letter put together from two other
 * glyphs (`endchar` with four numbers left: where the accent goes, then the codes of the letter
 * and of the accent in StandardEncoding). For that it has to keep the numbers pushed (a
 * subroutine is called by the number on top), and to count the hints declared (the bytes after
 * hintmask and cntrmask are one bit for each). Anything it doesn't know for sure (an operator of
 * no meaning, a number that isn't there, a call too deep) makes the glyph not understood.
 */
export class Reader {
  constructor(font, limit = STEPS) {
    this.font = font;
    this.b = font.b;
    this.limit = limit;
    this.stack = new Float64Array(STACK);
    this.store = new Float64Array(32);
    this.size = 0;
    this.hints = 0;
    this.ended = false;
    this.local = null;
    /** How many bytes of outlines and subroutines have been run, for a font's budget. */
    this.steps = 0;
    /** The StandardEncoding codes of the two glyphs the glyph last read is put together from, -1 when it is a glyph of its own. */
    this.letter = -1;
    this.accent = -1;
  }

  /** Reads glyph `gid`, marking the subroutines it calls as used; false when it isn't understood for sure. */
  read(gid) {
    this.size = 0;
    this.hints = 0;
    this.ended = false;
    this.letter = -1;
    this.accent = -1;
    this.store.fill(NaN);
    this.local = this.font.localOf(gid);
    return this.run(this.font.glyphs.starts[gid], this.font.glyphs.starts[gid + 1], 0);
  }

  run(from, to, depth) {
    const { b, stack } = this;
    let at = from;
    while (at < to) {
      // A font made to take forever: given up on.
      if (++this.steps > this.limit) return false;
      const b0 = b[at];
      if (b0 >= 32 || b0 === 28) {
        const length = b0 === 28 ? 3 : b0 <= 246 ? 1 : b0 <= 254 ? 2 : 5;
        if (at + length > to || this.size === stack.length) return false;
        let value;
        if (b0 === 28) value = s16(b, at + 1);
        else if (b0 <= 246) value = b0 - 139;
        else if (b0 <= 250) value = (b0 - 247) * 256 + b[at + 1] + 108;
        else if (b0 <= 254) value = -(b0 - 251) * 256 - b[at + 1] - 108;
        // Sixteen bits before the point, sixteen after.
        else value = ((u16(b, at + 1) << 16) | u16(b, at + 3)) / 65536;
        stack[this.size++] = value;
        at += length;
        continue;
      }
      at++;
      switch (b0) {
        // Hints: two numbers each (a first odd one is the glyph's width).
        case HSTEM: case VSTEM: case HSTEMHM: case VSTEMHM:
          this.hints += this.size >> 1;
          this.size = 0;
          break;
        // The numbers before a first mask are hints too; then a bit for each hint.
        case HINTMASK: case CNTRMASK:
          this.hints += this.size >> 1;
          this.size = 0;
          at += (this.hints + 7) >> 3;
          if (at > to) return false;
          break;
        // Moves, lines and curves take all the numbers there are.
        case VMOVETO: case RLINETO: case HLINETO: case VLINETO: case RRCURVETO: case RMOVETO: case HMOVETO: case RCURVELINE:
        case RLINECURVE: case VVCURVETO: case HHCURVETO: case VHCURVETO: case HVCURVETO:
          this.size = 0;
          break;
        case CALLSUBR: case CALLGSUBR: {
          const routines = b0 === CALLSUBR ? this.local : this.font.global;
          if (!routines) return false;
          if (this.size < 1) return false;
          const number = stack[--this.size];
          // Not a whole number (or one not known): no telling which is called.
          if (!Number.isInteger(number) || Math.abs(number) > 0xFFFF) return false;
          const i = number + routines.bias;
          if (i < 0 || i >= routines.index.count || depth >= DEPTH) return false;
          routines.used[i] = 1;
          if (!this.run(routines.index.starts[i], routines.index.starts[i + 1], depth + 1)) return false;
          if (this.ended) return true;
          break;
        }
        case RETURN:
          return depth > 0;
        case ENDCHAR: {
          // Nothing left, or the width alone: a glyph of its own. Four numbers at the end: the two glyphs it is made of.
          if (this.size >= 4) {
            const first = stack[this.size - 2];
            const second = stack[this.size - 1];
            if (!Number.isInteger(first) || !Number.isInteger(second) || first < 0 || first > 255 || second < 0 || second > 255) return false;
            this.letter = first;
            this.accent = second;
          } else if (this.size >= 2) {
            return false;
          }
          this.ended = true;
          return true;
        }
        case 12:
          if (at >= to) return false;
          if (!this.escaped(b[at++])) return false;
          break;
        default:
          return false;
      }
    }
    // A charstring may stop without endchar, a subroutine without return.
    return true;
  }

  /** The two-byte operators: curves that take all the numbers, and sums on the numbers; false for one not understood. */
  escaped(op) {
    const { stack, store } = this;
    const needs = (count) => this.size >= count;
    switch (op) {
      case HFLEX: case FLEX: case HFLEX1: case FLEX1:
        this.size = 0;
        break;
      // An old operator that takes nothing and does nothing; between two paths, where no number waits.
      case DOTSECTION:
        if (this.size !== 0) return false;
        break;
      case AND: case OR: case ADD: case SUB: case DIV: case MUL: case EQ: {
        if (!needs(2)) return false;
        const y = stack[--this.size];
        const x = stack[--this.size];
        let value;
        if (op === ADD) value = x + y;
        else if (op === SUB) value = x - y;
        else if (op === MUL) value = x * y;
        else if (op === DIV) value = y === 0 ? NaN : x / y;
        else if (Number.isNaN(x) || Number.isNaN(y)) value = NaN;
        else if (op === AND) value = x !== 0 && y !== 0 ? 1 : 0;
        else if (op === OR) value = x !== 0 || y !== 0 ? 1 : 0;
        else value = x === y ? 1 : 0;
        stack[this.size++] = value;
        break;
      }
      case NOT: case ABS: case NEG: case SQRT: {
        if (!needs(1)) return false;
        const x = stack[this.size - 1];
        let value;
        if (op === NOT) value = Number.isNaN(x) ? x : x === 0 ? 1 : 0;
        else if (op === ABS) value = Math.abs(x);
        else if (op === NEG) value = -x;
        else value = Math.sqrt(x);
        stack[this.size - 1] = value;
        break;
      }
      case DROP:
        if (!needs(1)) return false;
        this.size--;
        break;
      case PUT: case GET: {
        if (!needs(op === PUT ? 2 : 1)) return false;
        const i = stack[--this.size];
        if (!Number.isInteger(i) || i < 0 || i >= store.length) return false;
        if (op === PUT) store[i] = stack[--this.size];
        else stack[this.size++] = store[i];
        break;
      }
      case IFELSE: {
        if (!needs(4)) return false;
        this.size -= 3;
        const x = stack[this.size + 1];
        const y = stack[this.size + 2];
        stack[this.size - 1] = Number.isNaN(x) || Number.isNaN(y) ? NaN : x <= y ? stack[this.size - 1] : stack[this.size];
        break;
      }
      // A number nobody knows before the glyph is drawn.
      case RANDOM:
        if (this.size === stack.length) return false;
        stack[this.size++] = NaN;
        break;
      case DUP:
        if (!needs(1) || this.size === stack.length) return false;
        stack[this.size] = stack[this.size - 1];
        this.size++;
        break;
      case EXCH: {
        if (!needs(2)) return false;
        const x = stack[this.size - 1];
        stack[this.size - 1] = stack[this.size - 2];
        stack[this.size - 2] = x;
        break;
      }
      case INDEX: {
        if (!needs(1)) return false;
        const i = stack[this.size - 1];
        if (!Number.isInteger(i)) return false;
        const back = i < 0 ? 0 : i;
        if (back > this.size - 2) return false;
        stack[this.size - 1] = stack[this.size - 2 - back];
        break;
      }
      case ROLL: {
        if (!needs(2)) return false;
        const by = stack[--this.size];
        const count = stack[--this.size];
        if (!Number.isInteger(by) || !Number.isInteger(count) || count < 0 || count > this.size || Math.abs(by) > 0xFFFF) return false;
        if (count > 0) {
          const rolled = Float64Array.from({ length: count }, (_, k) => stack[this.size - count + ((((k - by) % count) + count) % count)]);
          stack.set(rolled, this.size - count);
        }
        break;
      }
      default:
        return false;
    }
    return true;
  }
}

/** A charset for the glyphs' `ids`, in the form `format`: each one (0), or runs that count up, of at most 256 (1) or of any length (2). */
export function charset(format, ids) {
  const out = [format];
  const w16 = (value) => out.push((value >> 8) & 0xFF, value & 0xFF);
  let gid = 1;
  while (gid < ids.length) {
    let more = 0;
    if (format !== 0) while (gid + more + 1 < ids.length && more < (format === 1 ? 255 : 0xFFFF) && ids[gid + more + 1] === ids[gid + more] + 1) more++;
    w16(ids[gid]);
    if (format === 1) out.push(more);
    else if (format === 2) w16(more);
    gid += more + 1;
  }
  return Uint8Array.from(out);
}

/** The whole number `value` in `size` bytes: three (if it fits sixteen bits) or five. */
export function wide(value, size) {
  return size === 3 ? Uint8Array.of(28, (value >> 8) & 0xFF, value & 0xFF) : Uint8Array.of(29, (value >> 24) & 0xFF, (value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF);
}

// ---- Reading for writing again (CffReordering) ----

/** The operators of a first dictionary that are copied as they are; any other gives null. */
const TOP_OPERATORS = new Set([0, 1, 2, 3, 4, 5, 13, 14, 15, 16, 17, 18, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 21, 22, 23, 30, 31, 32, 33, 34, 35, 36, 37, 38].map((x) => ESCAPE + x)]);

/** The operators a font dictionary of a font keyed by CID may have: its name, matrix and private dictionary. */
const FONT_OPERATORS = new Set([ESCAPE + 38, ESCAPE + 7, PRIVATE]);

/**
 * A CFF program read: `count` glyphs, keyed by CID (`cidKeyed`) or by name, with what is needed to
 * write it again. Made by `read`. `prefix`: the strings the dictionaries name are the first ones
 * of the string list, and stay as they are. `fontDictionary`: the entries of the one font
 * dictionary of a font keyed by CID.
 */
export class Source {
  constructor(bytes, font, prefix, privateAt, privateSize, fontDictionary) {
    this.bytes = bytes;
    this.font = font;
    this.prefix = prefix;
    this.privateAt = privateAt;
    this.privateSize = privateSize;
    this.fontDictionary = fontDictionary;
    this.digests = new Array(font.glyphs.count).fill(null);
    this.byName = null;
  }

  get count() {
    return this.font.glyphs.count;
  }

  get cidKeyed() {
    return this.font.cid;
  }

  /** The name of glyph `glyph` in a font keyed by name; null otherwise. */
  nameOf(glyph) {
    return this.font.cid ? null : this.font.string(this.font.ids[glyph]);
  }

  /** Every glyph other than glyph 0 named `name`. */
  glyphsNamed(name) {
    if (this.font.cid) return [];
    if (!this.byName) {
      this.byName = new Map();
      for (let glyph = 1; glyph < this.count; glyph++) {
        const named = this.font.string(this.font.ids[glyph]);
        if (named === null) continue;
        const list = this.byName.get(named);
        if (list) list.push(glyph);
        else this.byName.set(named, [glyph]);
      }
    }
    return this.byName.get(name) ?? [];
  }

  /** The glyph the program's own encoding gives `code`, 0 for none; in a font keyed by name. */
  ownGlyph(code) {
    return this.font.encoding?.codes[code] ?? 0;
  }

  /** What glyph `glyph`'s outline is, wherever it stands: a SHA-256 of its bytes (the subroutines it calls are the font's, the same for all). */
  digest(glyph) {
    return this.digests[glyph] ?? (this.digests[glyph] = sha256(this.outline(glyph)));
  }

  outline(glyph) {
    return this.bytes.slice(this.font.glyphs.starts[glyph], this.font.glyphs.starts[glyph + 1]);
  }
}

/**
 * Where a font's glyphs go. `order`: the old glyph each new glyph is, glyph 0 first. `codes`: in a
 * font keyed by CID, each old code's new one (-1 for one that goes; null for a font keyed by
 * name, whose codes stay). `ownCodes`: in a font keyed by name, the code the program's own
 * encoding gives each new glyph (glyph 0: none). `usedGlobal`, `usedLocal`: the subroutines the
 * glyphs call (1), the others being written as one `return`.
 */
export class Plan {
  constructor(order, codes, ownCodes, usedGlobal, usedLocal) {
    this.order = order;
    this.codes = codes;
    this.ownCodes = ownCodes;
    this.usedGlobal = usedGlobal;
    this.usedLocal = usedLocal;
  }
}

/**
 * The CFF `program` (bare, not in an OpenType file) read for writing again; null where it isn't
 * fully understood: version 1, one font, the header its four bytes, a first dictionary of known
 * operators only, a charset and (by name) an encoding of the font's own, one private dictionary
 * that holds its subroutines right after it, no glyph put together from others, strings the
 * dictionaries name that come first. A font keyed by CID has one font dictionary, one run of
 * glyphs for it, and each glyph's CID its number. With the six-letter `tag` of the font's subset,
 * a program that holds it in its name or its strings gives null too: the tag says which glyphs
 * the subset had.
 */
export function read(program, tag = null) {
  try {
    return reading(program, tag);
  } catch {
    return null;
  }
}

function reading(b, tag) {
  if (!(b instanceof Uint8Array)) return null;
  const font = parse(b);
  if (!font) return null;
  if (b[2] !== 4) return null;
  const names = index(b, 4);
  if (!names) return null;
  if (names.count !== 1 || font.top.at !== names.end) return null;
  if (tag) {
    const text = latin1Bytes(tag);
    if (contains(b, names.at, names.end, text) || contains(b, font.strings.at, font.strings.end, text)) return null;
  }
  if (font.entries.some((e) => !TOP_OPERATORS.has(e.op))) return null;
  if (font.entries.some((e) => e.op === PRIVATE) === font.cid) return null;
  // The strings the dictionaries name are the first ones, all of them.
  const named = [...font.named].filter((sid) => sid >= STANDARD);
  const prefix = (named.length ? Math.max(...named) : STANDARD - 1) - (STANDARD - 1);
  if (named.length !== prefix || prefix > font.strings.count) return null;
  // The place of the private dictionary and its subroutines: in the first dictionary, or in the one font dictionary.
  let dictionary = null;
  let place;
  if (font.cid) {
    if (font.locals.length !== 1 || font.ids[0] !== 0) return null;
    for (let g = 1; g < font.glyphs.count; g++) if (font.ids[g] !== g) return null;
    const arrayAt = font.entries.find((e) => e.op === FD_ARRAY).whole();
    if (arrayAt === null) return null;
    const array = index(b, arrayAt);
    if (!array || array.count !== 1) return null;
    dictionary = dict(b, array.starts[0], array.starts[1]);
    if (!dictionary) return null;
    if (dictionary.some((e) => !FONT_OPERATORS.has(e.op))) return null;
    place = dictionary.find((e) => e.op === PRIVATE);
    if (!place) return null;
    // A count of the CIDs is the count of the glyphs, or the font's own and none of the subset's.
    const counted = font.entries.find((e) => e.op === CID_COUNT);
    if (counted && (counted.numbers.length !== 1 || counted.whole() !== font.glyphs.count)) return null;
  } else {
    const encoding = font.encoding;
    if (!encoding) return null;
    // The font's own encoding, one code for each glyph in turn and nothing added.
    if (encoding.format !== 0 || encoding.more >= 0 || (font.charsetAt >= 0 && font.charsetAt <= 2) || encoding.count !== font.glyphs.count - 1) return null;
    place = font.entries.find((e) => e.op === PRIVATE);
  }
  if (place.numbers.length !== 2) return null;
  const size = place.whole(0);
  const at = place.whole(1);
  if (size === null || at === null) return null;
  if (size <= 0 || at < 0 || at + size > b.length) return null;
  const inside = dict(b, at, at + size);
  if (!inside) return null;
  const subrs = inside.find((e) => e.op === SUBRS);
  // The subroutines follow it directly, so that its number for them stays right.
  if (subrs && (subrs.numbers.length !== 1 || subrs.whole() !== size)) return null;
  if (!subrs !== !font.locals[0]) return null;
  return new Source(b, font, prefix, at, size, dictionary);
}

// ---- Planning ----

/**
 * The order of a font keyed by name whose codes stay, `live` code → the glyph it leads to (a Map):
 * the glyphs in the order of their codes. Null where a code doesn't lead to a glyph of the font,
 * two codes lead to one glyph, the font's own encoding doesn't give a code the glyph it leads to
 * (the order is that of the codes only where the encoding says so too), a glyph's name is empty,
 * .notdef or another glyph's, a name of the font's own is a standard name or a string the
 * dictionaries name, the names of the glyphs are only the old order (one prefix and digits that
 * rise with it), or a glyph is not understood, is put together from others, or all of them take
 * more than the budget to read. `tick` is awaited before the first glyph and every TICK_EVERY of
 * them (a Promise of the plan, or null).
 */
export function planNamed(source, live, tick = null) {
  return guarding(tick, (check) => planningNamed(source, live, check));
}

async function planningNamed(source, live, check) {
  const font = source.font;
  if (font.cid || live.size > 255) return null;
  const codes = [...live.keys()].sort((a, b) => a - b);
  const seen = new Set();
  const order = new Int32Array(codes.length + 1);
  const own = new Int32Array(codes.length + 1);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const glyph = live.get(code);
    if (!(code >= 0 && code <= 255) || !Number.isInteger(glyph) || glyph <= 0 || glyph >= source.count || seen.has(glyph)) return null;
    seen.add(glyph);
    if (source.ownGlyph(code) !== glyph) return null;
    const name = source.nameOf(glyph);
    if (name === null || name === '' || name === '.notdef' || source.glyphsNamed(name).length !== 1) return null;
    const id = font.ids[glyph];
    if (id >= STANDARD + source.prefix) {
      // A name of the font's own that a standard string or one of the dictionaries' also is: viewers find them by number or by text.
      if (standardId(name) >= 0) return null;
      for (let k = 0; k < source.prefix; k++) if (font.string(STANDARD + k) === name) return null;
    }
    order[i + 1] = glyph;
    own[i + 1] = code;
  }
  // Names that are one prefix and digits that rise with the old order are that order.
  if (ordinalNamed(source, order)) return null;
  const used = await marked(source, order, check, { done: 0 });
  if (!used) return null;
  return new Plan(order, null, own, used[0], used[1]);
}

/** Whether the names of the glyphs `order` holds (but glyph 0) are one prefix and decimal digits that rise as the glyphs' old numbers do, and lie within the font's count: names that are the old order. */
function ordinalNamed(source, order) {
  const names = [];
  for (const glyph of [...order].slice(1).sort((a, b) => a - b)) {
    const name = source.nameOf(glyph);
    if (name === null) return false;
    names.push(name);
  }
  return ordinalNames(names, source.count);
}

/**
 * The order of a font keyed by CID whose codes are its CIDs, each glyph its CID's number: `live`
 * the codes that stay (an iterable; 0 among them or not: it stays code 0), `records(code)` each
 * one's record but for its glyph (what it copies out as, its width: a list of Uint8Array fields;
 * or null), to which its outline's digest is added. The codes other than 0 are numbered 1 and up in
 * the order of their records, equal ones as one (reordering.js's newNumbers, with a `pinned` code,
 * -1 for none, one that keeps its number). Null where a code other than 0 is no glyph of the font,
 * no record is given, numbers can't be given as asked or a glyph isn't understood, is put together
 * from others or all of them take more than the budget to read.
 */
export function planCid(source, live, pinned, tick, records) {
  return guarding(tick ?? null, (check) => planningCid(source, [...live], pinned ?? -1, check, records));
}

async function planningCid(source, live, pinned, check, records) {
  if (!source.font.cid) return null;
  const coded = [...new Set(live.filter((code) => code !== 0))].sort((a, b) => a - b);
  if (coded.some((code) => !Number.isInteger(code) || code <= 0 || code >= source.count)) return null;
  // Each glyph's outline is read (for its digest) and, below, run: one tick before each TICK_EVERY units of that work.
  const progress = { done: 0 };
  const withDigest = [];
  for (const code of coded) {
    if (check && progress.done++ % TICK_EVERY === 0) await check();
    const record = records(code);
    if (!record) return null;
    withDigest.push([...record, source.digest(code)]);
  }
  const newOf = newNumbers(withDigest, coded, pinned);
  if (!newOf) return null;
  const codes = new Int32Array(0x10000).fill(-1);
  if (live.includes(0)) codes[0] = 0;
  coded.forEach((code, i) => { codes[code] = newOf[i]; });
  const count = newOf.reduce((most, number) => Math.max(most, number), 0) + 1;
  if (count > 0x10000) return null;
  // The old glyph of each new code, the last of the codes that came out as one standing for them.
  const order = new Int32Array(count).fill(-1);
  order[0] = 0;
  coded.forEach((code, i) => { order[newOf[i]] = code; });
  if (order.some((glyph) => glyph < 0)) return null;
  const used = await marked(source, order, check, progress);
  if (!used) return null;
  return new Plan(order, codes, null, used[0], used[1]);
}

/** The subroutines the glyphs `order` call, global and local, found by running them as a viewer does; null where one isn't understood, is put together from others, or the run is too long. */
async function marked(source, order, check, progress) {
  // A font of its own, so that the marks of one plan are not another's.
  const fresh = parse(source.bytes);
  if (!fresh) return null;
  const reader = new Reader(fresh, BUDGET);
  for (let i = 0; i < order.length; i++) {
    if (check && progress.done++ % TICK_EVERY === 0) await check();
    if (!reader.read(order[i]) || reader.letter >= 0) return null;
  }
  return [Uint8Array.from(fresh.global.used), fresh.locals[0] ? Uint8Array.from(fresh.locals[0].used) : null];
}

// ---- Writing ----

/**
 * The program of `source` with its glyphs in the order `plan` gives, made anew (see the head of
 * this file); null where that can't be written. Read back by `holds`.
 */
export function write(source, plan) {
  try {
    return writing(source, plan);
  } catch {
    return null;
  }
}

/** An INDEX of `items`, its places in as few bytes as they take. */
function makeIndex(items) {
  const n = items.length;
  if (n > 0xFFFF) throw new RangeError('Too many');
  if (n === 0) return Uint8Array.of(0, 0);
  let total = 1;
  for (const item of items) total += item.length;
  const width = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4;
  const head = new Uint8Array(3 + (n + 1) * width);
  head[0] = n >> 8;
  head[1] = n & 0xFF;
  head[2] = width;
  let at = 1;
  for (let i = 0; i <= n; i++) {
    for (let shift = width - 1; shift >= 0; shift--) head[3 + i * width + (width - 1 - shift)] = Math.floor(at / 2 ** (8 * shift)) & 0xFF;
    if (i < n) at += items[i].length;
  }
  return concat([head, ...items]);
}

const operator = (op) => (op >= ESCAPE ? Uint8Array.of(12, op - ESCAPE) : Uint8Array.of(op));

/** The first dictionary's entries as they are, but for the places of the parts, which `places` gives in five bytes each (as the size of the private dictionary), and the count of the CIDs. */
function topDictionary(source, places, count) {
  const out = [];
  for (const entry of source.font.entries) {
    if (entry.op === CHARSET || entry.op === ENCODING || entry.op === CHARSTRINGS || entry.op === FD_ARRAY || entry.op === FD_SELECT) {
      out.push(wide(places.get(entry.op), 5), operator(entry.op));
    } else if (entry.op === PRIVATE) {
      out.push(wide(source.privateSize, 5), wide(places.get(entry.op), 5), operator(entry.op));
    } else if (entry.op === CID_COUNT) {
      out.push(wide(count, 5), operator(entry.op));
    } else {
      out.push(range(source.bytes, entry.at, entry.end));
    }
  }
  return concat(out);
}

/** The one font dictionary of a font keyed by CID as it is, but for the place of its private dictionary. */
function fontDictionary(source, privateAt) {
  const out = [];
  for (const entry of source.fontDictionary) {
    if (entry.op === PRIVATE) out.push(wide(source.privateSize, 5), wide(privateAt, 5), operator(entry.op));
    else out.push(range(source.bytes, entry.at, entry.end));
  }
  return concat(out);
}

/** A list of subroutines with those `used` as they are and every other one a single `return`; the count stays. */
function subroutines(source, routines, used) {
  const items = [];
  for (let i = 0; i < routines.index.count; i++) {
    items.push(used[i] ? range(source.bytes, routines.index.starts[i], routines.index.starts[i + 1]) : Uint8Array.of(RETURN));
  }
  return makeIndex(items);
}

function writing(source, plan) {
  const b = source.bytes;
  const font = source.font;
  const count = plan.order.length;
  if (count < 1 || count > 0xFFFF || plan.order[0] !== 0 || plan.order.some((g) => !(g >= 0 && g < source.count))) return null;
  const cid = font.cid;
  if (cid !== (plan.codes !== null) || cid === (plan.ownCodes !== null)) return null;
  if (plan.usedGlobal.length !== font.global.index.count || (plan.usedLocal ? plan.usedLocal.length : -1) !== (font.locals[0] ? font.locals[0].index.count : -1)) return null;

  // The strings: those the dictionaries name, then the names of the glyphs' own, sorted.
  const strings = [];
  for (let i = 0; i < source.prefix; i++) strings.push(range(b, font.strings.starts[i], font.strings.starts[i + 1]));
  const ids = new Int32Array(count);
  if (cid) {
    for (let k = 1; k < count; k++) ids[k] = k;
  } else {
    const first = STANDARD + source.prefix;
    const own = new Set();
    for (let k = 1; k < count; k++) {
      const old = font.ids[plan.order[k]];
      if (old >= first) {
        const text = font.string(old);
        if (text === null) return null;
        own.add(text);
      }
    }
    const sids = new Map();
    for (const text of [...own].sort()) {
      sids.set(text, first + sids.size);
      strings.push(latin1Bytes(text));
    }
    for (let k = 1; k < count; k++) {
      const old = font.ids[plan.order[k]];
      ids[k] = old >= first ? sids.get(font.string(old)) : old;
    }
  }
  const header = range(b, 0, 4);
  const nameIndex = range(b, 4, font.top.at);
  const stringIndex = makeIndex(strings);
  const globalIndex = subroutines(source, font.global, plan.usedGlobal);
  const encoding = cid ? null : concat([Uint8Array.of(0, count - 1), Uint8Array.from({ length: count - 1 }, (_, k) => plan.ownCodes[k + 1])]);
  const charsetBytes = charset(cid ? 2 : 0, ids);
  const select = cid ? Uint8Array.of(3, 0, 1, 0, 0, 0, count >> 8, count & 0xFF) : null;
  const outlines = makeIndex(Array.from(plan.order, (glyph) => source.outline(glyph)));
  const privateBytes = range(b, source.privateAt, source.privateAt + source.privateSize);
  const local = font.locals[0] ? subroutines(source, font.locals[0], plan.usedLocal) : null;

  // The two dictionaries' sizes don't depend on the places they hold, so the places can be found first.
  const noPlaces = new Map(font.entries.map((e) => [e.op, 0]));
  const topIndexSize = makeIndex([topDictionary(source, noPlaces, count)]).length;
  const fontIndexSize = cid ? makeIndex([fontDictionary(source, 0)]).length : 0;
  let at = header.length + nameIndex.length;
  const topAt = at;
  at += topIndexSize;
  const stringsAt = at;
  at += stringIndex.length;
  at += globalIndex.length;
  const encodingAt = at;
  at += encoding ? encoding.length : 0;
  const charsetAt = at;
  at += charsetBytes.length;
  const selectAt = at;
  at += select ? select.length : 0;
  const outlinesAt = at;
  at += outlines.length;
  const fontAt = at;
  at += fontIndexSize;
  const privateAt = at;
  at += privateBytes.length;
  at += local ? local.length : 0;
  const places = new Map([[CHARSET, charsetAt], [ENCODING, encodingAt], [CHARSTRINGS, outlinesAt], [PRIVATE, privateAt], [FD_ARRAY, fontAt], [FD_SELECT, selectAt]]);
  const top = makeIndex([topDictionary(source, places, count)]);
  if (header.length + nameIndex.length + top.length !== stringsAt || topAt !== header.length + nameIndex.length) return null;
  const out = concat([
    header, nameIndex, top, stringIndex, globalIndex, encoding ?? new Uint8Array(0), charsetBytes, select ?? new Uint8Array(0), outlines,
    cid ? makeIndex([fontDictionary(source, privateAt)]) : new Uint8Array(0), privateBytes, local ?? new Uint8Array(0),
  ]);
  return out.length === at ? out : null;
}

// ---- Reading back ----

/**
 * Whether `written` holds the program of `source` as `plan` places it, read back: as many glyphs
 * as planned, each with the outline it had; by name, each with the name it had and the program's
 * own encoding giving each its code and no other; by CID, each glyph its number for CID; the
 * strings the dictionaries name as they were, and no other but the glyphs' own names; the first
 * dictionary's entries as they were but for the places and the count of the CIDs; the private
 * dictionary as it was, and the subroutines: those a glyph calls as they were, the others one
 * `return` each, as many as before; and no byte but those of these parts.
 */
export function holds(source, plan, written) {
  try {
    return holding(source, plan, written);
  } catch {
    return false;
  }
}

const PLACED = new Set([CHARSET, ENCODING, CHARSTRINGS, PRIVATE, FD_ARRAY, FD_SELECT, CID_COUNT]);

function holding(source, plan, w) {
  const made = read(w);
  if (!made) return false;
  const old = source.font;
  const now = made.font;
  const count = plan.order.length;
  if (made.count !== count || made.cidKeyed !== old.cid || made.prefix !== source.prefix) return false;
  for (let k = 0; k < count; k++) {
    if (!sameRange(source.bytes, old.glyphs.starts[plan.order[k]], old.glyphs.starts[plan.order[k] + 1], w, now.glyphs.starts[k], now.glyphs.starts[k + 1])) return false;
  }
  if (old.cid) {
    if (!plan.codes) return false;
    for (let k = 0; k < count; k++) if (now.ids[k] !== k) return false;
    if (now.locals.length !== 1) return false;
    // One run of glyphs for the one font dictionary.
    if (!now.dictOf || now.dictOf.some((d) => d !== 0)) return false;
  } else {
    const own = plan.ownCodes;
    if (!own) return false;
    if (now.ids[0] !== 0) return false;
    for (let k = 1; k < count; k++) {
      const name = old.string(old.ids[plan.order[k]]);
      if (name === null || now.string(now.ids[k]) !== name || (old.ids[plan.order[k]] < STANDARD) !== (now.ids[k] < STANDARD)) return false;
      if (now.ids[k] < STANDARD && now.ids[k] !== old.ids[plan.order[k]]) return false;
    }
    const codes = now.encoding?.codes;
    if (!codes) return false;
    const glyphOfCode = new Map();
    for (let k = 1; k < count; k++) if (!glyphOfCode.has(own[k])) glyphOfCode.set(own[k], k);
    for (let code = 0; code < 256; code++) {
      if (codes[code] !== (glyphOfCode.get(code) ?? 0)) return false;
    }
  }
  // The strings the dictionaries name stay; the glyphs' own names follow them and are all there is.
  for (let i = 0; i < source.prefix; i++) {
    if (!sameRange(source.bytes, old.strings.starts[i], old.strings.starts[i + 1], w, now.strings.starts[i], now.strings.starts[i + 1])) return false;
  }
  let glyphNames = 0;
  if (!old.cid) {
    const distinct = new Set();
    for (let k = 1; k < count; k++) if (now.ids[k] >= STANDARD + source.prefix) distinct.add(now.ids[k]);
    glyphNames = distinct.size;
  }
  if (now.strings.count !== source.prefix + glyphNames) return false;
  // The first dictionary: the same entries but for the places.
  if (old.entries.length !== now.entries.length || old.entries.some((e, i) => e.op !== now.entries[i].op)) return false;
  for (let i = 0; i < old.entries.length; i++) {
    const before = old.entries[i];
    const after = now.entries[i];
    if (PLACED.has(before.op)) continue;
    if (!sameRange(source.bytes, before.at, before.end, w, after.at, after.end)) return false;
  }
  if (made.privateSize !== source.privateSize || !sameRange(source.bytes, source.privateAt, source.privateAt + source.privateSize, w, made.privateAt, made.privateAt + made.privateSize)) return false;
  if (old.cid) {
    const before = source.fontDictionary;
    const after = made.fontDictionary;
    if (!before || !after) return false;
    if (before.length !== after.length || before.some((e, i) => e.op !== after[i].op)) return false;
    for (let i = 0; i < before.length; i++) {
      if (before[i].op !== PRIVATE && !sameRange(source.bytes, before[i].at, before[i].end, w, after[i].at, after[i].end)) return false;
    }
  }
  if (!sameRoutines(source.bytes, old.global, plan.usedGlobal, w, now.global)) return false;
  const local = old.locals[0];
  const newLocal = now.locals[0];
  if (!local !== !newLocal) return false;
  if (local && !sameRoutines(source.bytes, local, plan.usedLocal ?? null, w, newLocal)) return false;
  // No byte beyond the parts: their sizes add up to the whole.
  let total = now.top.end + (now.strings.end - now.strings.at) + (now.global.index.end - now.global.index.at) + (now.charsetEnd - now.charsetAt) +
    (now.glyphs.end - now.glyphs.at) + made.privateSize + (newLocal ? newLocal.index.end - newLocal.index.at : 0);
  if (now.encoding) total += now.encoding.end - now.encoding.at;
  if (now.cid) {
    const array = index(w, now.entries.find((e) => e.op === FD_ARRAY).whole());
    if (!array) return false;
    total += 8 + (array.end - array.at);
  }
  return total === w.length;
}

function sameRoutines(before, old, used, after, now) {
  if (!used || old.index.count !== now.index.count || used.length !== old.index.count) return false;
  for (let i = 0; i < old.index.count; i++) {
    const a = now.index.starts[i];
    const z = now.index.starts[i + 1];
    if (used[i]) {
      if (!sameRange(before, old.index.starts[i], old.index.starts[i + 1], after, a, z)) return false;
    } else if (z - a !== 1 || after[a] !== RETURN) {
      return false;
    }
  }
  return true;
}
