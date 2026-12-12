// Writing a Type 1 font program again with its glyphs in an order that depends only on the glyphs
// left, for Redact PDF (the app's core/Type1Reordering.kt, 4.2.0, with the parts of Type1Forgetting.kt
// it stands on; renumber-type1.js is its FontRenumbering side): what reordering.js does for
// TrueType programs and cff-reordering.js for CFF ones, for the programs a PDF keeps under /FontFile.
// LibreOffice writes OpenType fonts with PostScript outlines so, and cairo writes copies of them (and
// of Type 1 fonts): both give a subset's glyphs, and the codes of its letters, their places in the
// order the document first used them. A page that stays keeps its codes when a redacted one goes, so
// what is left would spell, in that order, what the redacted page showed first.
//
// Two shapes are written, each only where it is understood beyond doubt, else read, planCoded or
// planNamed give null and the font stays as it is:
// - a font whose codes are numbered by first use (the program's own encoding gives each glyph but
//   .notdef one code, and the codes rise in the order the glyphs are in): the codes change, as
//   reordering.js changes a TrueType font's, and each glyph's place is its new code's.
// - a font whose codes are named by a Latin /Encoding (cairo's): the codes stay, and the glyphs come
//   in the order of their names.
//
// Only a program with exactly the five subroutines every Type 1 font starts with (0 to 4: flex and
// hint replacement, which LibreOffice writes and cairo keeps) is read: a program with more (cairo's
// copies of a Type 1 font keep those the glyphs it ever had call) holds the old glyphs in them, and
// dropping the unused ones safely needs a Type 1 interpreter.
//
// Each glyph's entry in the dictionary of glyphs is written whole, as it was, in the new order, with
// its outline as encrypted (each outline is encrypted by itself). The font's encoding in the clear
// text gets one line for each code that stays; the encrypted part is encrypted again, with the same
// four bytes that mean nothing at its start, and the dictionary's size is counted again. Everything
// else (the rest of the clear text, the subroutines, the rest of the private dictionary, what
// follows the glyphs and the trailer of zeros) is copied as it was: it can't hold an order, for it
// is the same wherever a glyph stood. But for the font's /UniqueID, which is left out (both of its
// places): LibreOffice numbers the subsets it writes, in an order its document decides, so that
// the numbers of two fonts say which of them the pages that went showed first. A viewer needs
// none; an /XUID, or an /UniqueID written any other way, leaves the font as it is.
//
// What the app reads with Type1Forgetting is ported below (the tokens, the two encryptions, the
// encrypted part's glyphs and subroutines, the clear text's encoding, the seac test, an outline).
// Left out: the names of StandardEncoding (a font that has no encoding of its own is refused here
// as the app refuses it, for it gives no entries to number).
//
// The long loops are async: `tick` (optional) is awaited before the first glyph and then after
// every TICK_EVERY of them, and whatever it throws (a cancel) comes through as thrown, not as
// "damaged" (reordering.js's guarding). read, write and holds are synchronous.
import { guarding, newNumbers, ordinalNames, TICK_EVERY } from './reordering.js';

/** How many elements PDFBox's reading of all the outlines that stay, subroutines put in, may come to. */
const BUDGET = 2 ** 22;

/** How deep subroutines may call each other (a program holds five). */
const MAX_DEPTH = 10;

const NOTDEF = '.notdef';

// The operators of outlines that PDFBox's reading tells apart here, and how it keeps them in a list of numbers.
const CALLSUBR = 10;
const RETURN = 11;
const ESCAPE = 12;
const OPERATOR = -(2 ** 31);
const SEAC = 6;

// ---- Bytes ----

/** `b` from `from` up to `to`, a copy; throws where that is not inside it (as the app's copyOfRange does). */
function range(b, from, to) {
  if (!(from >= 0 && from <= to && to <= b.length)) throw new RangeError('Past the end');
  return b.slice(from, to);
}

const text = (b, from, to) => {
  if (!(from >= 0 && from <= to && to <= b.length)) throw new RangeError('Past the end');
  let s = '';
  for (let i = from; i < to; i += 4096) s += String.fromCharCode(...b.subarray(i, Math.min(to, i + 4096)));
  return s;
};

const latin1Bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xFF);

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

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function contains(b, from, to, part) {
  if (!part.length) return false;
  outer: for (let i = from; i <= to - part.length; i++) {
    for (let k = 0; k < part.length; k++) if (b[i + k] !== part[k]) continue outer;
    return true;
  }
  return false;
}

// ---- Reading (the app's Type1Forgetting) ----

export const WORD = 1;
export const NAME = 2;
export const OPEN = 3;
export const CLOSE = 4;
export const OTHER = 5;

/** What the PostScript scanner counts as white space (the NUL too). */
export const isSpace = (c) => c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D || c === 0x0C || c === 0;

export const isHex = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66) || (c >= 0x41 && c <= 0x46);

const DELIMITERS = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));

/** The PostScript tokens of `b` from `at` to `end`, one at a time: `kind`, and where it is (`from` to `to`). */
export class Tokens {
  constructor(b, at, end) {
    this.b = b;
    this.at = at;
    this.end = end;
    this.kind = 0;
    this.from = 0;
    this.to = 0;
  }

  text() {
    return text(this.b, this.from, this.to);
  }

  /** The token as a whole number (as Kotlin's toIntOrNull reads one), or null when it is none. */
  number() {
    if (this.kind !== WORD || this.to - this.from > 9) return null;
    const t = this.text();
    return /^[+-]?\d+$/.test(t) ? Number(t) : null;
  }

  /** Reads the next token; false at the end, or at something that is no token. */
  next() {
    const { b, end } = this;
    while (this.at < end) {
      const c = b[this.at];
      if (isSpace(c)) {
        this.at++;
      } else if (c === 0x25) {
        while (this.at < end && b[this.at] !== 0x0A && b[this.at] !== 0x0D) this.at++;
      } else {
        break;
      }
    }
    if (this.at >= end) return false;
    this.from = this.at;
    const c = b[this.at];
    switch (c) {
      case 0x7B: case 0x7D: case 0x5B: case 0x5D: // { } [ ]
        this.kind = c === 0x7B ? OPEN : c === 0x7D ? CLOSE : OTHER;
        this.at++;
        break;
      case 0x28: { // A string: brackets within it pair up, a backslash takes the next byte with it.
        let depth = 0;
        do {
          if (this.at >= end) return false;
          const d = b[this.at++];
          if (d === 0x5C) this.at++;
          else if (d === 0x28) depth++;
          else if (d === 0x29) depth--;
        } while (depth > 0);
        if (this.at > end) return false;
        this.kind = OTHER;
        break;
      }
      case 0x3C: case 0x3E: // < >
        if (this.at + 1 < end && b[this.at + 1] === b[this.at]) {
          this.at += 2;
        } else if (c === 0x3C) {
          while (this.at < end && b[this.at] !== 0x3E) this.at++;
          if (this.at >= end) return false;
          this.at++;
        } else {
          return false;
        }
        this.kind = OTHER;
        break;
      case 0x29: // )
        return false;
      default:
        // A name (with its slash) or a word: up to the next space or delimiter.
        this.kind = c === 0x2F ? NAME : WORD;
        this.at++;
        if (c === 0x2F && this.at < end && b[this.at] === 0x2F) this.at++;
        while (this.at < end && !isSpace(b[this.at]) && !DELIMITERS.has(b[this.at])) this.at++;
    }
    this.to = this.at;
    return true;
  }
}

/** What eexec and the outlines are encrypted with: each byte mixed with a key that the bytes before it turn. */
export function decrypt(b, from, to, key) {
  let r = key;
  const out = new Uint8Array(to - from);
  for (let i = 0; i < out.length; i++) {
    const c = b[from + i];
    out[i] = c ^ (r >> 8);
    r = ((c + r) * 52845 + 22719) & 0xFFFF;
  }
  return out;
}

export function encrypt(b, key) {
  let r = key;
  const out = new Uint8Array(b.length);
  for (let i = 0; i < out.length; i++) {
    const c = (b[i] ^ (r >> 8)) & 0xFF;
    out[i] = c;
    r = ((c + r) * 52845 + 22719) & 0xFFFF;
  }
  return out;
}

/**
 * The encrypted part for the decrypted `plain` (its four leading bytes included), written as bytes:
 * they mustn't look like hex digits, nor start with a space. Four zeros lead the text then (they
 * mean nothing).
 */
export function sealed(plain) {
  const cipher = encrypt(plain, 55665);
  if ([0, 1, 2, 3].every((i) => isHex(cipher[i])) || isSpace(cipher[0])) {
    const zeroed = plain.slice();
    zeroed.fill(0, 0, 4);
    return encrypt(zeroed, 55665);
  }
  return cipher;
}

/** A glyph's entry in the dictionary of glyphs: from `at` (its name) to `end` (the next entry), with `length` bytes of outline at `data`. */
export class Glyph {
  constructor(name, at, end, data, length) {
    this.name = name;
    this.at = at;
    this.end = end;
    this.data = data;
    this.length = length;
  }
}

/**
 * The encrypted part, read: its bytes decrypted (`plain`, the four leading bytes that mean
 * nothing included), the glyphs, where the dictionary's size is written (`sizeAt` to `sizeEnd`),
 * how many bytes that mean nothing lead each outline (`lead`, -1 when outlines aren't encrypted),
 * and the subroutines' outlines (`subrs`: [where, how long], and the number each is given in the
 * program, `subrNumbers`).
 */
export class Font {
  constructor(plain, glyphs, size, sizeAt, sizeEnd, lead, subrs, subrNumbers) {
    this.plain = plain;
    this.glyphs = glyphs;
    this.size = size;
    this.sizeAt = sizeAt;
    this.sizeEnd = sizeEnd;
    this.lead = lead;
    this.subrs = subrs;
    this.subrNumbers = subrNumbers;
  }
}

/** The program's encrypted part read; null where it isn't understood (a .pfb file's wrapping, say). */
export function parse(program, length1, length2) {
  if (!(Number.isInteger(length1) && Number.isInteger(length2)) || length1 < 6 || length2 < 4 || length1 + length2 > program.length) return null;
  // The parts of a .pfb file each start with a header (128, then the part's kind): not read.
  if (program[0] === 0x80) return null;
  // The clear text ends by handing over to the encrypted part: eexec, then one line break or space.
  let at = length1;
  while (at > 0 && isSpace(program[at - 1])) at--;
  if (at === length1 || at < 5 || text(program, at - 5, at) !== 'eexec') return null;

  // The encrypted part: bytes, or (when its first four are hex digits) hex digits and spaces.
  const end = length1 + length2;
  let cipher;
  if ([0, 1, 2, 3].every((i) => isHex(program[length1 + i]))) {
    const out = [];
    let high = -1;
    for (let i = length1; i < end; i++) {
      const c = program[i];
      if (isSpace(c)) continue;
      if (!isHex(c)) return null;
      const digit = parseInt(String.fromCharCode(c), 16);
      if (high < 0) {
        high = digit;
      } else {
        out.push(high * 16 + digit);
        high = -1;
      }
    }
    if (high >= 0) return null;
    cipher = Uint8Array.from(out);
  } else {
    // Bytes never start with a space: a reader would skip it, another wouldn't.
    if (isSpace(program[length1])) return null;
    cipher = program.slice(length1, end);
  }
  if (cipher.length < 4) return null;
  const plain = decrypt(cipher, 0, cipher.length, 55665);

  // Through the decrypted text, token by token, over the outlines: each is so many bytes after the word that reads them.
  const tokens = new Tokens(plain, 4, plain.length);
  const readers = new Set(['RD', '-|']);
  const subrs = [];
  const subrNumbers = [];
  let glyphs = null;
  let size = 0;
  let sizeAt = 0;
  let sizeEnd = 0;
  let lead = 4;
  let before = null;
  let earlier = null;
  while (tokens.next()) {
    const number = before;
    const index = earlier;
    earlier = before;
    before = tokens.number();
    if (tokens.kind === WORD) {
      const word = tokens.text();
      if (word === 'closefile') break;
      if (readers.has(word)) {
        // A subroutine's outline.
        if (number === null || number < 0 || tokens.to + 1 + number > plain.length) return null;
        subrs.push([tokens.to + 1, number]);
        subrNumbers.push(index ?? -1);
        tokens.at = tokens.to + 1 + number;
      }
      continue;
    }
    if (tokens.kind !== NAME) continue;
    const name = tokens.text();
    const mark = tokens.at;
    if (!tokens.next()) break;
    if (tokens.kind === OPEN) {
      // A procedure given a name: one that reads a string off the file is the font's word for reading an outline.
      let depth = 1;
      let reads = false;
      while (depth > 0) {
        if (!tokens.next()) return null;
        if (tokens.kind === OPEN) depth++;
        else if (tokens.kind === CLOSE) depth--;
        else if (tokens.kind === WORD && tokens.text() === 'readstring') reads = true;
      }
      if (reads) readers.add(name.substring(1));
      before = null;
      earlier = null;
    } else if (name === '/lenIV') {
      lead = tokens.number();
      if (lead === null || lead < -1 || lead > 64) return null;
      before = null;
      earlier = null;
    } else if (name === '/CharStrings') {
      // One dictionary of glyphs: a font with two (one for printers of low resolution) isn't read.
      if (glyphs !== null) return null;
      size = tokens.number();
      if (size === null) return null;
      sizeAt = tokens.from;
      sizeEnd = tokens.to;
      // "dict dup begin", then an entry for each glyph: its name, how many bytes, the word that reads them, the bytes, a word or two that store them.
      let words = 0;
      for (;;) {
        if (!tokens.next()) return null;
        if (tokens.kind === NAME) break;
        if (tokens.kind !== WORD || ++words > 4 || readers.has(tokens.text())) return null;
      }
      const found = [];
      while (tokens.kind === NAME) {
        const start = tokens.from;
        const glyph = tokens.text().substring(1);
        if (!tokens.next()) return null;
        const length = tokens.number();
        if (length === null) return null;
        if (!tokens.next() || tokens.kind !== WORD || !readers.has(tokens.text())) return null;
        const data = tokens.to + 1;
        if (length < 0 || data + length > plain.length) return null;
        tokens.at = data + length;
        words = 0;
        for (;;) {
          if (!tokens.next()) return null;
          if (tokens.kind === NAME || (tokens.kind === WORD && tokens.text() === 'end')) break;
          if (tokens.kind !== WORD || ++words > 4 || readers.has(tokens.text())) return null;
        }
        found.push(new Glyph(glyph, start, tokens.from, data, length));
      }
      glyphs = found;
      before = null;
      earlier = null;
    } else {
      // Some other entry: its value is looked at as a token of its own.
      tokens.at = mark;
    }
  }
  if (glyphs === null || glyphs.length === 0) return null;
  return new Font(plain, glyphs, size, sizeAt, sizeEnd, lead, subrs, subrNumbers);
}

/** One line of the font's own encoding: `dup code /name put`, from `from` to `to` in the clear text. */
export class Entry {
  constructor(code, name, from, to) {
    this.code = code;
    this.name = name;
    this.from = from;
    this.to = to;
  }
}

/**
 * The font's own encoding as the clear text gives it: its `codes`, and where each entry of a list of
 * the font's own stands. `filled` says the list is first filled with .notdef by a loop, so that a
 * code without an entry still has a name. StandardEncoding gives no entries and no names (see the
 * head of this file).
 */
export class Encoding {
  constructor(codes, entries, filled) {
    this.codes = codes;
    this.entries = entries;
    this.filled = filled;
  }
}

/** The encoding the clear text of `program` gives, or null when it is written in a way that isn't read here. */
export function encoding(program, length1) {
  const tokens = new Tokens(program, 0, length1);
  let found = null;
  while (tokens.next()) {
    if (tokens.kind !== NAME || tokens.text() !== '/Encoding') continue;
    // Given twice: no telling which holds.
    if (found !== null) return null;
    if (!tokens.next()) return null;
    if (tokens.kind === WORD && tokens.text() === 'StandardEncoding') {
      if (!tokens.next() || tokens.text() !== 'def') return null;
      found = new Encoding(new Array(256).fill(null), [], true);
      continue;
    }
    // "256 array", perhaps a loop that fills it with .notdef, then "dup code /name put" for each code, up to "def".
    if (tokens.number() !== 256 || !tokens.next() || tokens.text() !== 'array') return null;
    const codes = new Array(256).fill(null);
    const entries = [];
    let filled = false;
    for (;;) {
      if (!tokens.next()) return null;
      if (tokens.kind === OPEN) {
        if (entries.length === 0) filled = true;
        let depth = 1;
        while (depth > 0) {
          if (!tokens.next()) return null;
          if (tokens.kind === OPEN) depth++;
          else if (tokens.kind === CLOSE) depth--;
        }
        continue;
      }
      if (tokens.kind === NAME) return null;
      if (tokens.kind !== WORD) continue;
      const word = tokens.text();
      if (word === 'def') break;
      if (word !== 'dup') continue;
      const from = tokens.from;
      if (!tokens.next()) return null;
      const code = tokens.number();
      if (code === null || code < 0 || code > 255 || !tokens.next() || tokens.kind !== NAME) return null;
      const name = tokens.text().substring(1);
      if (!tokens.next() || tokens.kind !== WORD || tokens.text() !== 'put') return null;
      entries.push(new Entry(code, name, from, tokens.to));
      codes[code] = name !== NOTDEF ? name : null;
    }
    found = new Encoding(codes, entries, filled);
  }
  return found;
}

/**
 * The StandardEncoding codes of the two glyphs the `outline` is put together from (the numbers
 * right before its seac operator): none for a glyph of its own, null when the outline can't be
 * read or the numbers aren't written out.
 */
export function parts(outline) {
  const found = [];
  // The last two numbers, and how many came since the last operator.
  let first = 0;
  let second = 0;
  let numbers = 0;
  let at = 0;
  while (at < outline.length) {
    const b0 = outline[at];
    if (b0 >= 32) {
      const length = b0 <= 246 ? 1 : b0 <= 254 ? 2 : 5;
      if (at + length > outline.length) return null;
      first = second;
      if (b0 <= 246) second = b0 - 139;
      else if (b0 <= 250) second = (b0 - 247) * 256 + outline[at + 1] + 108;
      else if (b0 <= 254) second = -(b0 - 251) * 256 - outline[at + 1] - 108;
      else second = (outline[at + 1] << 24) | (outline[at + 2] << 16) | (outline[at + 3] << 8) | outline[at + 4];
      numbers++;
      at += length;
      continue;
    }
    if (b0 === 12) {
      if (at + 2 > outline.length) return null;
      if (outline[at + 1] === SEAC) {
        if (numbers < 2 || first < 0 || first > 255 || second < 0 || second > 255) return null;
        found.push(first, second);
      }
      at++;
    }
    at++;
    numbers = 0;
  }
  return found;
}

/** The outline of `length` bytes at `at`, decrypted and without its leading bytes; null when it is shorter than those. */
export function outline(font, at, length) {
  if (font.lead < 0) return range(font.plain, at, at + length);
  if (length < font.lead) return null;
  return decrypt(font.plain, at, at + length, 4330).slice(font.lead);
}

// ---- Reading for writing again (Type1Reordering) ----

/** A Type 1 program read, with what is needed to write it again. Made by `read`. */
export class Source {
  /**
   * `reader`: the word that reads an outline in the encrypted part (RD, or -|). `tail`: what follows
   * each outline, up to the next entry: the same everywhere. `separator`: what stands between two
   * entries of the encoding in the clear text: the same everywhere. `places`: each glyph by name, its
   * place among the glyphs. `glyphOf`: the place of the glyph each code leads to by the program's own
   * encoding. `numbered`: see `read`. `before`, `after`: the clear text up to the encoding's first
   * line and after its last, `head`: the encrypted part's text up to its first subroutine's outline,
   * each without the font's /UniqueID.
   */
  constructor(program, length1, length2, font, encoding, reader, tail, separator, places, glyphOf, numbered, before, after, head) {
    this.program = program;
    this.length1 = length1;
    this.length2 = length2;
    this.font = font;
    this.encoding = encoding;
    this.reader = reader;
    this.tail = tail;
    this.separator = separator;
    this.places = places;
    this.glyphOf = glyphOf;
    this.numbered = numbered;
    this.before = before;
    this.after = after;
    this.head = head;
  }

  /** The glyphs' names, in the order the program has them. */
  get names() {
    return this.font.glyphs.map((g) => g.name);
  }

  get count() {
    return this.font.glyphs.length;
  }

  /** The place of the glyph named `name`, -1 for none. */
  placeOf(name) {
    return this.places.get(name) ?? -1;
  }

  /** The name the program's own encoding gives `code`, null for none. */
  ownName(code) {
    return this.encoding.codes[code] ?? null;
  }

  /** The place of the glyph the program's own encoding gives `code`, -1 for none. */
  ownGlyph(code) {
    return this.glyphOf.get(code) ?? -1;
  }

  /** The bytes of glyph `place`'s outline as the program holds them (encrypted by themselves). */
  outline(place) {
    const g = this.font.glyphs[place];
    return range(this.font.plain, g.data, g.data + g.length);
  }
}

/**
 * Where a font's glyphs and codes go. `order`: the place in the old program of each new glyph,
 * .notdef first. `codes`: where the codes change, each old code's new one (-1 for one that goes),
 * else null. `ownCodes`: the code the program's own encoding gives each new glyph (.notdef none).
 */
export class Plan {
  constructor(order, codes, ownCodes) {
    this.order = order;
    this.codes = codes;
    this.ownCodes = ownCodes;
  }
}

/** A program written again, and the lengths of its three parts to write beside it (/Length1, /Length2, /Length3). */
export class Written {
  constructor(program, length1, length2, length3) {
    this.program = program;
    this.length1 = length1;
    this.length2 = length2;
    this.length3 = length3;
  }
}

/**
 * The Type 1 `program` (with `length1` bytes of clear text and `length2` encrypted ones) read for
 * writing again; null where it isn't fully understood: not in the wrapping of a .pfb file, one
 * dictionary of glyphs of entries written alike, no glyph named twice, .notdef among them, no
 * subroutine put together from others, the five subroutines 0 to 4 and no other, and in the clear
 * text an encoding of the font's own that is filled with .notdef first and then gives each code a
 * glyph the program has, one to a line. With the six-letter `tag` of the font's subset, a program
 * that holds it (outside its outlines) gives null too: the tag says which glyphs the subset had.
 */
export function read(program, length1, length2, tag = null) {
  try {
    return reading(program, length1, length2, tag);
  } catch {
    return null;
  }
}

function reading(program, length1, length2, tag) {
  if (!(program instanceof Uint8Array)) return null;
  const font = parse(program, length1, length2);
  if (!font) return null;
  if (font.subrs.length !== 5 || font.subrNumbers.some((n, i) => n !== i)) return null;
  // A subroutine that puts a glyph together from two others: no telling which glyphs use it.
  for (const [at, length] of font.subrs) {
    const own = outline(font, at, length);
    if (!own) return null;
    const joined = parts(own);
    if (!joined || joined.length > 0) return null;
  }
  const plain = font.plain;
  const glyphs = font.glyphs;
  const places = new Map();
  for (let i = 0; i < glyphs.length; i++) {
    if (places.has(glyphs[i].name)) return null;
    places.set(glyphs[i].name, i);
  }
  if (!places.has(NOTDEF)) return null;
  // Each entry is written here as it is read: its name, its length, the word that reads it, a space, its outline, and what stores it.
  const first = glyphs[0];
  const header = text(plain, first.at, first.data);
  const reader = header.endsWith(' RD ') ? 'RD' : header.endsWith(' -| ') ? '-|' : null;
  if (reader === null) return null;
  const tail = range(plain, first.data + first.length, first.end);
  for (const glyph of glyphs) {
    if (text(plain, glyph.at, glyph.data) !== `/${glyph.name} ${glyph.length} ${reader} `) return null;
    if (!sameBytes(range(plain, glyph.data + glyph.length, glyph.end), tail)) return null;
  }
  // The encoding: each entry its own glyph, one to a line, the same between all of them.
  const own = encoding(program, length1);
  if (!own || !own.filled || own.entries.length === 0) return null;
  const coded = new Set();
  const glyphOf = new Map();
  for (const entry of own.entries) {
    if (entry.name === NOTDEF || coded.has(entry.code)) return null;
    coded.add(entry.code);
    const place = places.get(entry.name);
    if (place === undefined) return null;
    glyphOf.set(entry.code, place);
  }
  let separator = new Uint8Array(0);
  for (let i = 1; i < own.entries.length; i++) {
    const between = range(program, own.entries[i - 1].to, own.entries[i].from);
    if (between.length === 0 || between.some((v) => !isSpace(v)) || !between.some((v) => v === 0x0A || v === 0x0D)) return null;
    if (i > 1 && !sameBytes(between, separator)) return null;
    separator = between;
  }
  if (tag !== null && tag !== undefined) {
    const marker = latin1Bytes(tag);
    // Outside the outlines, which are the same wherever a glyph stands.
    if (contains(program, 0, length1, marker) || contains(plain, 0, first.at, marker) || contains(plain, glyphs[glyphs.length - 1].end, plain.length, marker)) return null;
    if (glyphs.some((g) => g.name.includes(tag))) return null;
  }
  // Numbered by first use: every glyph but .notdef has one code, and the codes rise as the glyphs follow each other.
  const byName = new Map(own.entries.map((e) => [e.name, e.code]));
  const rising = glyphs.filter((g) => g.name !== NOTDEF).map((g) => byName.get(g.name) ?? -1);
  const numbered = own.entries.length === glyphs.length - 1 && byName.size === own.entries.length && rising[0] >= 1 && rising.every((v, i) => i === 0 || rising[i - 1] < v);
  // LibreOffice numbers the subsets it writes in /UniqueID, in an order that comes from the document: it is left out (with every other font number, which none of them writes).
  const head = dropId(plain, 0, font.subrs[0][0]);
  if (!head) return null;
  const before = dropId(program, 0, own.entries[0].from);
  if (!before) return null;
  const after = dropId(program, own.entries[own.entries.length - 1].to, length1);
  if (!after) return null;
  if (!plainOutside(font)) return null;
  return new Source(program, length1, length2, font, own, reader, tail, separator, places, glyphOf, numbered, before, after, head);
}

/** A font's /UniqueID entry: its number, as one a viewer needs no more than the glyphs' own names (white space as Java's \s: no non-breaking one). */
const UNIQUE_ID = /\/UniqueID[ \t\n\x0B\f\r]+\d{1,9}[ \t\n\x0B\f\r]+def[ \t\n\x0B\f\r]+/g;

/** The text of `bytes` from `from` to `to` without its /UniqueID entry; null where it holds an /XUID or an /UniqueID that isn't written as an entry is. */
function dropId(bytes, from, to) {
  const t = text(bytes, from, to);
  if (t.includes('XUID')) return null;
  const left = t.replace(UNIQUE_ID, '');
  if (left.includes('UniqueID')) return null;
  return latin1Bytes(left);
}

/** Whether the text of the encrypted part that isn't the beginning, the outlines of subroutines and glyphs or the glyphs' entries holds no number a font gets from its document. */
function plainOutside(font) {
  const plain = font.plain;
  const glyphs = font.glyphs;
  const ranges = [];
  for (let i = 0; i < font.subrs.length; i++) {
    const end = font.subrs[i][0] + font.subrs[i][1];
    ranges.push([end, i + 1 < font.subrs.length ? font.subrs[i + 1][0] : font.sizeAt]);
  }
  ranges.push([font.sizeEnd, glyphs[0].at]);
  ranges.push([glyphs[glyphs.length - 1].end, plain.length]);
  for (const [from, to] of ranges) {
    if (to <= from) continue;
    const t = text(plain, from, to);
    if (t.includes('UniqueID') || t.includes('XUID')) return false;
  }
  return true;
}

// ---- Planning ----

/**
 * The order of a font whose codes are numbered by first use (`Source.numbered`): `live` the codes
 * that stay (code 0 not among them), `records(code)` each one's record but for its glyph (what it
 * copies out as, its width: a list of Uint8Array fields, or null), to which the glyph's name is
 * added. The codes are numbered 1 and up in the order of their records (reordering.js's
 * newNumbers, with a `pinned` code, one that keeps its number), and each glyph comes in the place
 * of its code. Null where a code leads to no glyph by the program's own encoding, no record is
 * given, numbers can't be given as asked, the glyphs' names are only the old order (one prefix and
 * digits that rise with it), or a glyph that stays is put together from others, isn't understood
 * or, with the rest, takes more than the budget to read. `tick` is awaited before the first glyph
 * and every TICK_EVERY of them.
 */
export function planCoded(source, live, pinned, tick, records) {
  return guarding(tick ?? null, (check) => planningCoded(source, [...live], pinned ?? -1, check, records));
}

async function planningCoded(source, live, pinned, check, records) {
  if (!source.numbered) return null;
  const coded = [...new Set(live)].sort((a, b) => a - b);
  if (coded.length === 0 || coded.some((code) => !Number.isInteger(code) || code < 1 || code > 255)) return null;
  const glyphs = [];
  for (const code of coded) {
    const place = source.ownGlyph(code);
    if (place < 0) return null;
    glyphs.push(place);
  }
  const withName = [];
  for (let i = 0; i < coded.length; i++) {
    const record = records(coded[i]);
    if (!record) return null;
    withName.push([...record, latin1Bytes(source.font.glyphs[glyphs[i]].name)]);
  }
  const newOf = newNumbers(withName, coded, pinned);
  if (!newOf) return null;
  // Each new code stands for one glyph: the numbers are 1 and up with none left out.
  if (new Set(newOf).size !== coded.length || newOf.some((n) => n < 1 || n > coded.length)) return null;
  const order = new Int32Array(coded.length + 1);
  order[0] = source.placeOf(NOTDEF);
  coded.forEach((_, i) => { order[newOf[i]] = glyphs[i]; });
  const codes = new Int32Array(256).fill(-1);
  coded.forEach((code, i) => { codes[code] = newOf[i]; });
  if (!(await suited(source, order, check))) return null;
  return new Plan(order, codes, Int32Array.from(order, (_, i) => i));
}

/**
 * The order of a font whose codes stay and are named by a Latin /Encoding: `live` (a Map) each
 * code that stays, the name /Encoding gives it. The glyphs come in the order of their names,
 * .notdef first. Null where a code's name isn't the one the program's own encoding gives it, is
 * .notdef, or leads to no glyph; two codes lead to one glyph; the glyphs' names are only the old
 * order; or a glyph that stays is put together from others, isn't understood or, with the rest,
 * takes more than the budget to read. `tick` is awaited before the first glyph and every TICK_EVERY.
 */
export function planNamed(source, live, tick = null) {
  return guarding(tick ?? null, (check) => planningNamed(source, live, check));
}

async function planningNamed(source, live, check) {
  if (live.size === 0 || [...live.keys()].some((code) => !Number.isInteger(code) || code < 1 || code > 255)) return null;
  const byName = new Map();
  for (const [code, name] of live) {
    if (name === NOTDEF || source.ownName(code) !== name || source.placeOf(name) < 0) return null;
    if (byName.has(name)) return null;
    byName.set(name, code);
  }
  // In the order of the names (as their UTF-16 units, which for Latin-1 names is the order of their bytes).
  const names = [...byName.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const order = new Int32Array(names.length + 1);
  const own = new Int32Array(order.length);
  order[0] = source.placeOf(NOTDEF);
  names.forEach((name, i) => {
    order[i + 1] = source.placeOf(name);
    own[i + 1] = byName.get(name);
  });
  if (!(await suited(source, order, check))) return null;
  return new Plan(order, null, own);
}

/** Whether the glyphs `order` holds may be written again: their names aren't the old order, none is put together from others, and PDFBox's reading of them stays within the budget. */
async function suited(source, order, check) {
  const font = source.font;
  const names = [...order].slice(1).sort((a, b) => a - b).map((place) => font.glyphs[place].name);
  if (ordinalNames(names, source.count)) return false;
  const subrs = [];
  for (const [at, length] of font.subrs) {
    const own = outline(font, at, length);
    if (!own) return false;
    subrs.push(own);
  }
  const budget = { left: BUDGET };
  for (let i = 0; i < order.length; i++) {
    if (check && i % TICK_EVERY === 0) await check();
    const glyph = font.glyphs[order[i]];
    const own = outline(font, glyph.data, glyph.length);
    if (!own) return false;
    const joined = parts(own);
    if (!joined || joined.length > 0) return false;
    if (!fits(own, subrs, budget)) return false;
  }
  return true;
}

const OVER = { over: true };

/**
 * Whether PDFBox's reading of `outline` stays within `budget` elements: it makes a list of the
 * numbers and operators, and where the number right before a callsubr names one of `subrs` puts
 * that subroutine's own list in, without a limit of its own.
 */
function fits(outline, subrs, budget) {
  let list = new Int32Array(64);
  let size = 0;
  const add = (value) => {
    if (--budget.left < 0) throw OVER;
    if (size === list.length) {
      const grown = new Int32Array(2 * size);
      grown.set(list);
      list = grown;
    }
    list[size++] = value;
  };
  const run = (bytes, depth) => {
    if (depth > MAX_DEPTH) throw OVER;
    let at = 0;
    while (at < bytes.length) {
      const b0 = bytes[at++];
      if (b0 === CALLSUBR) {
        if (size === 0) throw OVER;
        const operand = list[--size];
        if (operand >= 0 && operand < subrs.length) {
          run(subrs[operand], depth + 1);
          if (size > 0 && list[size - 1] === OPERATOR + RETURN) size--;
        }
      } else if (b0 === ESCAPE) {
        if (at >= bytes.length) throw OVER;
        add(OPERATOR + 32 + bytes[at++]);
      } else if (b0 < 32) {
        add(OPERATOR + b0);
      } else if (b0 <= 246) {
        add(b0 - 139);
      } else if (b0 <= 250) {
        if (at >= bytes.length) throw OVER;
        add((b0 - 247) * 256 + bytes[at++] + 108);
      } else if (b0 <= 254) {
        if (at >= bytes.length) throw OVER;
        add(-(b0 - 251) * 256 - bytes[at++] - 108);
      } else {
        if (at + 4 > bytes.length) throw OVER;
        let value = 0;
        for (let k = 0; k < 4; k++) value = (value << 8) | bytes[at++];
        // A number that would look like an operator in the list is none that names a subroutine either.
        add(value < OPERATOR + 1000 ? OPERATOR + 1000 : value);
      }
    }
  };
  try {
    run(outline, 0);
    return true;
  } catch (e) {
    if (e === OVER) return false;
    throw e;
  }
}

// ---- Writing ----

/**
 * The program of `source` with its glyphs in the order `plan` gives and its encoding listing the
 * codes that stay, made as the head of this file says; null where that can't be written. Read back
 * by `holds`.
 */
export function write(source, plan) {
  try {
    return writing(source, plan);
  } catch {
    return null;
  }
}

function writing(source, plan) {
  const font = source.font;
  const plain = font.plain;
  const glyphs = font.glyphs;
  if (plan.order.length === 0 || plan.order[0] !== source.placeOf(NOTDEF) || new Set(plan.order).size !== plan.order.length || plan.order.some((p) => !(p >= 0 && p < glyphs.length))) return null;
  const parts = [];
  // Up to the dictionary's size, which counts the glyphs again; then each entry as it was, in the new order.
  parts.push(source.head);
  const headEnd = font.subrs[0][0];
  parts.push(range(plain, headEnd, font.sizeAt));
  parts.push(latin1Bytes(String(plan.order.length)));
  parts.push(range(plain, font.sizeEnd, glyphs[0].at));
  for (const place of plan.order) {
    const glyph = glyphs[place];
    parts.push(latin1Bytes(`/${glyph.name} ${glyph.length} ${source.reader} `));
    parts.push(range(plain, glyph.data, glyph.data + glyph.length));
    parts.push(source.tail);
  }
  const after = glyphs[glyphs.length - 1].end;
  parts.push(range(plain, after, plain.length));
  const cipher = sealed(concat(parts));

  // The clear text with one line to each code that stays, in the order of the codes.
  const lines = [];
  for (let i = 1; i < plan.order.length; i++) lines.push([plan.ownCodes[i], glyphs[plan.order[i]].name]);
  lines.sort((a, b) => a[0] - b[0]);
  if (new Set(lines.map((l) => l[0])).size !== lines.length || lines.some((l) => !(l[0] >= 1 && l[0] <= 255))) return null;
  const clear = [source.before];
  lines.forEach(([code, name], i) => {
    if (i > 0) clear.push(source.separator);
    clear.push(latin1Bytes(`dup ${code} /${name} put`));
  });
  clear.push(source.after);
  const head = concat(clear);
  const length3 = source.program.length - source.length1 - source.length2;
  const out = concat([head, cipher, source.program.subarray(source.length1 + source.length2)]);
  return new Written(out, head.length, cipher.length, length3);
}

/**
 * Whether `written` holds the glyphs of `source` as `plan` places them, read back: the names in
 * the order planned, each outline as it was, byte for byte, the five subroutines, the dictionary's
 * size and everything of the encrypted part that isn't a glyph's entry as they were, the clear
 * text but for the lines of the encoding as it was, the encoding giving exactly the codes and
 * glyphs planned, and the trailer as it was.
 */
export function holds(source, plan, written) {
  try {
    return holding(source, plan, written);
  } catch {
    return false;
  }
}

function holding(source, plan, written) {
  const again = read(written.program, written.length1, written.length2);
  if (!again) return false;
  const font = source.font;
  const glyphs = font.glyphs;
  const now = again.font;
  if (now.glyphs.length !== plan.order.length || now.lead !== font.lead || now.size !== plan.order.length) return false;
  for (let i = 0; i < plan.order.length; i++) {
    const before = glyphs[plan.order[i]];
    const after = now.glyphs[i];
    if (before.name !== after.name || !sameBytes(source.outline(plan.order[i]), again.outline(i))) return false;
  }
  if (now.subrs.length !== font.subrs.length) return false;
  for (let i = 0; i < font.subrs.length; i++) {
    const [at, length] = font.subrs[i];
    const [nowAt, nowLength] = now.subrs[i];
    if (length !== nowLength || !sameBytes(range(font.plain, at, at + length), range(now.plain, nowAt, nowAt + nowLength))) return false;
  }
  // The encrypted part around the glyphs: before the dictionary's size, up to the first entry, and after the last.
  const headEnd = font.subrs[0][0];
  if (!sameBytes(concat([source.head, range(font.plain, headEnd, font.sizeAt)]), range(now.plain, 0, now.sizeAt))) return false;
  if (!sameBytes(range(font.plain, font.sizeEnd, glyphs[0].at), range(now.plain, now.sizeEnd, now.glyphs[0].at))) return false;
  if (!sameBytes(range(font.plain, glyphs[glyphs.length - 1].end, font.plain.length), range(now.plain, now.glyphs[now.glyphs.length - 1].end, now.plain.length))) return false;
  // The clear text but for the encoding's lines, and the trailer.
  const entries = again.encoding.entries;
  if (!sameBytes(source.before, range(written.program, 0, entries[0].from))) return false;
  if (!sameBytes(source.after, range(written.program, entries[entries.length - 1].to, written.length1))) return false;
  if (!sameBytes(range(source.program, source.length1 + source.length2, source.program.length), range(written.program, written.length1 + written.length2, written.program.length))) return false;
  // The encoding gives exactly the codes and glyphs planned, sorted by code.
  const planned = new Map();
  for (let i = 1; i < plan.order.length; i++) planned.set(plan.ownCodes[i], glyphs[plan.order[i]].name);
  if (entries.length !== planned.size) return false;
  for (const entry of entries) if (planned.get(entry.code) !== entry.name) return false;
  return entries.every((e, i) => i === 0 || entries[i - 1].code < e.code);
}
