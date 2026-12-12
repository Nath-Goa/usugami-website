// A content stream read as its operators with their operands, as content.js's tokenize reads them,
// each string and name also saying where it is written (the app's core/ContentTokens.kt, 4.2.0,
// ported whole): numbering a font's letters again (renumber.js) writes the strings pages show again in
// their places. It never stops early: anything it can't read is skipped a byte at a time, and
// what it then gives is checked operator by operator by its caller.
//
// The operands are content.js's own: numbers, Names, Strs, booleans, null, arrays, and
// dictionaries (Maps by the key's name). A Str here also has `from` (its first byte, the ( or <),
// `to` (just after its last) and `sure`: every viewer reads it as these bytes, so it may be written
// again in another form in its place. So is a string that ends, and that is, in hex, only digits,
// an even number of them, with spaces between; or, as a literal string, has no carriage return of
// its own (the format reads it as a line feed, this as it is), no octal escape past \377 (viewers
// keep different bits of it), no backslash at a line's end followed by another line's end (PDFBox
// skips them all, the others one), and no ) inside it followed by a line's end and then / or >
// (PDFBox ends the string there, taking it for a string not closed). A Name here has `from` (its
// slash) and `to` (just after its last byte) too.
//
// Where it reads otherwise than tokenize, it reads as the app does: an inline image without ID or
// EI is an operator BI with no operand (the rest of the stream would be taken for its data, and
// with it any text a viewer might draw there), and dictionaries, like arrays, nest at most 64 deep.
import { Name, Str } from './content.js';

const WHITE = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WHITE[c] = 1;
/** What a hex string may hold between its digits for every viewer to skip it: white space but the null byte, which some don't. */
const HEX_SPACE = new Uint8Array(256);
for (const c of [9, 10, 12, 13, 32]) HEX_SPACE[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;
const NUMERIC = new Uint8Array(256);
for (const c of '+-.0123456789') NUMERIC[c.charCodeAt(0)] = 1;
/** Each byte's value as a hexadecimal digit, or -1. */
const HEX = new Int8Array(256).fill(-1);
for (const c of '0123456789abcdefABCDEF') HEX[c.charCodeAt(0)] = parseInt(c, 16);

/** The most operands kept for one operator; more are damage, which the operator's check then finds. */
const MAX_OPERANDS = 10_000;
const MAX_NESTING = 64;

const latin1 = (bytes, from, to) => {
  let s = '';
  for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]);
  return s;
};

/** A Str (content.js's) that also says where it is written, from `from` up to `to`, and whether it is `sure`. */
class Placed extends Str {
  constructor(bytes, from, to, sure) {
    super(bytes);
    this.from = from;
    this.to = to;
    this.sure = sure;
  }
}

const placed = (bytes, from, to, sure) => new Placed(bytes, from, to, sure);

/**
 * A Name (content.js's) that also says where it is written: from its slash up to `to`, just after
 * its last byte (the app's ContentTokens.Name, 4.2.0). A Type 3 font's glyph procedures are
 * written again with the names of the pictures they draw in place (renumber-type3.js).
 */
class PlacedName extends Name {
  constructor(name, from, to) {
    super(name);
    this.from = from;
    this.to = to;
  }
}

/** The operators of `bytes` (a Uint8Array), in order: [{ op, args }]. */
export function read(bytes) {
  return readRange(bytes, 0, bytes.length);
}

/**
 * Gives `visit` the operators of `bytes`, in order ({ op, args }), without keeping them: a large
 * drawing's operators together take many times the room of its content.
 */
export function each(bytes, visit) {
  eachIn(bytes, 0, bytes.length, visit);
}

function readRange(bytes, from, n) {
  const ops = [];
  eachIn(bytes, from, n, (operation) => ops.push(operation));
  return ops;
}

function eachIn(bytes, from, n, visit) {
  let args = [];
  const stack = [];
  const push = (value) => {
    if (stack.length) stack[stack.length - 1].items.push(value);
    else if (args.length < MAX_OPERANDS) args.push(value);
  };
  let i = from;
  while (i < n) {
    const c = bytes[i];
    if (WHITE[c]) {
      i++;
    } else if (c === 0x25) { // %
      while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++;
    } else if (c === 0x2F) { // /
      let j = i + 1;
      while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
      push(new PlacedName(unescape(bytes, i + 1, j), i, j));
      i = j;
    } else if (c === 0x28) { // (
      i = literalString(bytes, i, n, push);
    } else if (c === 0x3C && i + 1 < n && bytes[i + 1] === 0x3C) { // <<
      if (stack.length < MAX_NESTING) stack.push({ dict: true, items: [] });
      i += 2;
    } else if (c === 0x3C) { // <
      // Its digits two by two, anything else between them left out; a last digit alone as if a 0 followed.
      let end = i + 1;
      let digits = 0;
      // Only digits, an even number of them, and the spaces every viewer skips between them.
      let plain = true;
      for (; end < n && bytes[end] !== 0x3E; end++) {
        if (HEX[bytes[end]] >= 0) digits++;
        else if (!HEX_SPACE[bytes[end]]) plain = false;
      }
      if (end >= n || digits & 1) plain = false;
      const out = new Uint8Array((digits + 1) >> 1);
      for (let j = i + 1, d = 0; j < end; j++) {
        const digit = HEX[bytes[j]];
        if (digit < 0) continue;
        if (d & 1) out[d >> 1] |= digit;
        else out[d >> 1] = digit << 4;
        d++;
      }
      push(placed(out, i, Math.min(end + 1, n), plain));
      i = end + 1;
    } else if (c === 0x3E) { // >
      if (i + 1 < n && bytes[i + 1] === 0x3E && stack.length && stack[stack.length - 1].dict) {
        const entries = stack.pop().items;
        const dict = new Map();
        for (let k = 0; k + 1 < entries.length; k += 2) if (entries[k] instanceof Name) dict.set(entries[k].name, entries[k + 1]);
        push(dict);
        i += 2;
      } else {
        i++;
      }
    } else if (c === 0x5B) { // [
      if (stack.length < MAX_NESTING) stack.push({ dict: false, items: [] });
      i++;
    } else if (c === 0x5D) { // ]
      if (stack.length && !stack[stack.length - 1].dict) push(stack.pop().items);
      i++;
    } else if (NUMERIC[c]) {
      let j = i;
      while (j < n && NUMERIC[bytes[j]]) j++;
      push(number(bytes, i, j));
      i = j;
    } else if (DELIM[c]) { // a stray ), { or }
      i++;
    } else {
      let j = i;
      while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
      const word = latin1(bytes, i, j);
      i = j;
      if (word === 'true') push(true);
      else if (word === 'false') push(false);
      else if (word === 'null') push(null);
      else {
        // An operator inside an array or dictionary is damage: it ends them.
        stack.length = 0;
        if (word === 'BI') {
          const [dict, next] = inlineImage(bytes, i, n);
          visit({ op: 'BI', args: dict ? [dict] : [] });
          i = next;
        } else {
          visit({ op: word, args });
        }
        args = [];
      }
    }
  }
}

const isDigit = (b) => b >= 0x30 && b <= 0x39;

/**
 * The number of `bytes` from `from` to `to` as content.js reads it: signs in front run together
 * (negative with any minus), then the longest number from there (digits, a point and digits),
 * else 0.
 */
function number(bytes, from, to) {
  let i = from;
  let negative = false;
  while (i < to && (bytes[i] === 0x2B || bytes[i] === 0x2D)) {
    if (bytes[i] === 0x2D) negative = true;
    i++;
  }
  const start = i;
  // Digits alone, as most numbers are, are counted up here: exactly as Number reads them, up to 15.
  let whole = 0;
  while (i < to && isDigit(bytes[i])) whole = whole * 10 + (bytes[i++] - 0x30);
  let end = i;
  if (end > start && end - start <= 15 && !(i < to && bytes[i] === 0x2E)) return negative ? -whole : whole;
  if (i < to && bytes[i] === 0x2E) {
    let k = i + 1;
    while (k < to && isDigit(bytes[k])) k++;
    // A point after digits takes the digits after it, if any; a point first needs one.
    if (end > start || k > i + 1) end = k;
  }
  if (end === start) return 0;
  const value = Number(latin1(bytes, start, end));
  if (!Number.isFinite(value)) return 0;
  return negative ? -value : value;
}

/** A name's bytes from `from` to `to`, each #xx made the byte it stands for, as Latin-1 text (content.js's Name). */
function unescape(bytes, from, to) {
  let s = '';
  for (let i = from; i < to;) {
    if (bytes[i] === 0x23 && i + 2 < to && HEX[bytes[i + 1]] >= 0 && HEX[bytes[i + 2]] >= 0) {
      s += String.fromCharCode((HEX[bytes[i + 1]] << 4) | HEX[bytes[i + 2]]);
      i += 3;
    } else {
      s += String.fromCharCode(bytes[i]);
      i++;
    }
  }
  return s;
}

/** Reads the literal string starting at `start` (its "("), hands it to `push`, and gives where it ends. */
function literalString(bytes, start, n, push) {
  // Nearly every string has no escape, no bracket and no carriage return in it: its bytes, as they stand, up to its ).
  let end = start + 1;
  while (end < n && bytes[end] !== 0x29 && bytes[end] !== 0x5C && bytes[end] !== 0x28 && bytes[end] !== 13) end++;
  if (end < n && bytes[end] === 0x29) {
    const plain = new Uint8Array(end - start - 1);
    for (let k = 0; k < plain.length; k++) plain[k] = bytes[start + 1 + k];
    push(placed(plain, start, end + 1, true));
    return end + 1;
  }
  let out = new Uint8Array(64);
  let size = 0;
  const write = (b) => {
    if (size === out.length) {
      const more = new Uint8Array(out.length * 2);
      more.set(out);
      out = more;
    }
    out[size++] = b;
  };
  let depth = 1;
  let i = start + 1;
  // Read as every viewer reads it (see `sure`).
  let plain = true;
  while (i < n && depth > 0) {
    const b = bytes[i++];
    if (b === 0x5C) { // backslash
      if (i >= n) break;
      const e = bytes[i++];
      switch (e) {
        case 0x6E: write(10); break;
        case 0x72: write(13); break;
        case 0x74: write(9); break;
        case 0x62: write(8); break;
        case 0x66: write(12); break;
        case 0x28: case 0x5C: write(e); break;
        case 0x29:
          if (endsEarlyInPdfBox(bytes, i, n)) plain = false;
          write(e);
          break;
        case 13: case 10:
          if (e === 13 && i < n && bytes[i] === 10) i++;
          // The format skips one line's end after the backslash, PDFBox every one that follows.
          if (i < n && (bytes[i] === 10 || bytes[i] === 13)) plain = false;
          break;
        default:
          if (e >= 0x30 && e <= 0x37) {
            let v = e - 0x30;
            for (let k = 0; k < 2 && i < n && bytes[i] >= 0x30 && bytes[i] <= 0x37; k++) v = v * 8 + (bytes[i++] - 0x30);
            if (v > 0xFF) plain = false;
            write(v & 0xFF);
          } else {
            write(e);
          }
      }
    } else if (b === 0x28) {
      depth++;
      write(b);
    } else if (b === 0x29) {
      depth--;
      if (depth > 0) {
        if (endsEarlyInPdfBox(bytes, i, n)) plain = false;
        write(b);
      }
    } else if (b === 13) {
      plain = false;
      write(b);
    } else {
      write(b);
    }
  }
  push(placed(out.slice(0, size), start, i, plain && depth === 0));
  return i;
}

/**
 * Whether PDFBox ends a literal string at a ) that doesn't end it by its count of brackets, the
 * byte after which is at `at`: it does where a line's end follows and then, within two bytes, a /
 * or a > (taking the string for one never closed, as a broken file may have it).
 */
function endsEarlyInPdfBox(bytes, at, n) {
  if (at >= n || (bytes[at] !== 10 && bytes[at] !== 13)) return false;
  for (let k = at + 1; k <= Math.min(at + 2, n - 1); k++) if (bytes[k] === 0x2F || bytes[k] === 0x3E) return true;
  return false;
}

/**
 * An inline image starting at `start` (just after BI): [its dictionary, where its data ends
 * (after EI)]. No dictionary (null) when there is no ID or no EI: the rest of the stream would be
 * taken for its data, and with it any text a viewer might draw there.
 */
function inlineImage(bytes, start, n) {
  const apart = (i) => WHITE[bytes[i]] || DELIM[bytes[i]];
  // Its dictionary runs to the ID keyword.
  let id = -1;
  for (let i = start; i + 1 < n; i++) {
    if (bytes[i] === 0x49 && bytes[i + 1] === 0x44 && (i === 0 || apart(i - 1)) && (i + 2 >= n || apart(i + 2))) {
      id = i;
      break;
    }
  }
  if (id < 0) return [null, n];
  const dict = new Map();
  const flat = readRange(bytes, start, id).flatMap((operation) => operation.args);
  for (let k = 0; k + 1 < flat.length; k += 2) if (flat[k] instanceof Name) dict.set(flat[k].name, flat[k + 1]);
  let data = id + 2;
  if (data < n && WHITE[bytes[data]]) data++;
  for (let i = data; i + 1 < n; i++) {
    if (bytes[i] === 0x45 && bytes[i + 1] === 0x49 && (i === data || WHITE[bytes[i - 1]]) && (i + 2 >= n || apart(i + 2))) {
      return [dict, i + 2];
    }
  }
  return [null, n];
}
