// Black and white for one content stream: reading it one operator at a time (ContentParser), and
// what each colour operator becomes (ContentGray, the app's ContentGray.kt). The stream is written
// anew by copying what stays byte for byte and putting new text in place of what changes, so text
// stays text and drawings stay drawings.
import {
  GRAY, RGB, CMYK, GrayMath, grayNumber, readable, UnknownSpace,
} from './gray-math.js';

const WHITE = new Uint8Array(256);
for (const c of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) WHITE[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;

/** An operand that is neither a number nor a name (a string, an array, a dictionary, true, null). */
export const OTHER = 0;
export const NUMBER = 1;
export const NAME = 2;

/** A content stream that can't be read whole: it is left as it was. */
export class ContentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContentError';
  }
}

/**
 * Reads a decoded content stream one operator at a time, never holding more than one operator's
 * operands. next() gives the next operator, or null at the end:
 * `{ name, start, end, kinds, values }`: `start` is where its first operand (or the operator)
 * begins, `end` just after it; `kinds[i]` is NUMBER, NAME or OTHER and `values[i]` its number or
 * its name's text (with #xx escapes undone). An inline image is one operator 'BI' with
 * `{ dictStart, dictEnd, dataStart, dataEnd }`. Throws ContentError for an inline image whose data
 * has no end, and for an ID outside one (the app's driver throws for what PDFBox can't read whole).
 * `rest` (after the last operator): where operands with no operator after them start.
 */
export class ContentParser {
  constructor(bytes) {
    this.bytes = bytes;
    this.at = 0;
    this.kinds = [];
    this.values = [];
    this.operandStart = -1;
  }

  next() {
    const bytes = this.bytes;
    const n = bytes.length;
    const kinds = this.kinds;
    const values = this.values;
    kinds.length = 0;
    values.length = 0;
    this.operandStart = -1;
    let i = this.at;
    const operand = (kind, value, start) => {
      if (this.operandStart < 0) this.operandStart = start;
      kinds.push(kind);
      values.push(value);
    };
    while (i < n) {
      const c = bytes[i];
      if (WHITE[c]) {
        i++;
        continue;
      }
      if (c === 0x25) {
        while (i < n && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
        continue;
      }
      const start = i;
      if (c === 0x2f) {
        let j = i + 1;
        while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
        operand(NAME, nameText(bytes, i + 1, j), start);
        i = j;
        continue;
      }
      if (c === 0x28) {
        i = skipLiteral(bytes, i + 1);
        operand(OTHER, null, start);
        continue;
      }
      if (c === 0x3c && bytes[i + 1] === 0x3c) {
        i = skipNested(bytes, i);
        operand(OTHER, null, start);
        continue;
      }
      if (c === 0x3c) {
        i++;
        while (i < n && bytes[i] !== 0x3e) i++;
        i++;
        operand(OTHER, null, start);
        continue;
      }
      if (c === 0x5b || c === 0x7b) {
        i = skipNested(bytes, i);
        operand(OTHER, null, start);
        continue;
      }
      let j = i;
      while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
      if (j === i) {
        // A stray ')', ']', '>' or '}': read past, as part of the operands.
        i++;
        continue;
      }
      const first = bytes[i];
      if ((first >= 0x30 && first <= 0x39) || first === 0x2b || first === 0x2d || first === 0x2e) {
        const v = numberAt(bytes, i, j);
        operand(Number.isNaN(v) ? OTHER : NUMBER, v, start);
        i = j;
        continue;
      }
      const word = latin1(bytes, i, j);
      if (word === 'true' || word === 'false' || word === 'null') {
        operand(OTHER, null, start);
        i = j;
        continue;
      }
      if (word === 'ID') throw new ContentError('An inline image that couldn\'t be read whole');
      const op = { name: word, start: this.operandStart >= 0 ? this.operandStart : start, end: j, kinds, values };
      if (word === 'BI') {
        const image = inlineImage(bytes, j);
        if (!image) throw new ContentError('An inline image that couldn\'t be read whole');
        Object.assign(op, image);
        op.end = image.end;
      }
      this.at = op.end;
      return op;
    }
    this.at = n;
    this.rest = this.operandStart;
    return null;
  }
}

/** The text of a name's bytes, #xx escapes undone, one character a byte. */
export function nameText(bytes, start, end) {
  let s = '';
  for (let k = start; k < end; k++) {
    const c = bytes[k];
    if (c === 0x23 && k + 2 < end && isHex(bytes[k + 1]) && isHex(bytes[k + 2])) {
      s += String.fromCharCode(parseInt(String.fromCharCode(bytes[k + 1], bytes[k + 2]), 16));
      k += 2;
      continue;
    }
    s += String.fromCharCode(c);
  }
  return s;
}

const isHex = (c) => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

const latin1 = (bytes, from, to) => {
  let s = '';
  for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]);
  return s;
};

/** The number in bytes[start..end), read leniently as viewers do ("--5", "5." and ".5" included); NaN if none. */
function numberAt(bytes, start, end) {
  let k = start;
  let negative = false;
  while (k < end && (bytes[k] === 0x2b || bytes[k] === 0x2d)) {
    if (bytes[k] === 0x2d) negative = !negative;
    k++;
  }
  let v = 0;
  let scale = 0;
  let digits = 0;
  for (; k < end; k++) {
    const c = bytes[k];
    if (c >= 0x30 && c <= 0x39) {
      v = v * 10 + (c - 0x30);
      if (scale) scale *= 10;
      digits++;
    } else if (c === 0x2e && !scale) {
      scale = 1;
    } else {
      return NaN;
    }
  }
  if (!digits) return NaN;
  if (scale) v /= scale;
  return negative ? -v : v;
}

/** The index after a literal string whose '(' is just before `i`. */
function skipLiteral(bytes, i) {
  let level = 1;
  const n = bytes.length;
  while (i < n) {
    const c = bytes[i++];
    if (c === 0x5c) i++;
    else if (c === 0x28) level++;
    else if (c === 0x29 && --level === 0) break;
  }
  return Math.min(i, n);
}

/** The index after the array, dictionary or brace group that starts at `i`, nested ones and strings inside included. */
function skipNested(bytes, i) {
  const n = bytes.length;
  let depth = 0;
  while (i < n) {
    const c = bytes[i];
    if (c === 0x28) {
      i = skipLiteral(bytes, i + 1);
      continue;
    }
    if (c === 0x25) {
      while (i < n && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x3c && bytes[i + 1] === 0x3c) {
      depth++;
      i += 2;
      continue;
    }
    if (c === 0x3e && bytes[i + 1] === 0x3e) {
      depth--;
      i += 2;
      if (depth <= 0) return i;
      continue;
    }
    if (c === 0x3c) {
      while (i < n && bytes[i] !== 0x3e) i++;
      i++;
      continue;
    }
    if (c === 0x5b || c === 0x7b) depth++;
    else if (c === 0x5d || c === 0x7d) {
      depth--;
      if (depth <= 0) return i + 1;
    }
    i++;
  }
  return n;
}

/**
 * How many bytes after an "EI" are looked at to tell whether it ends an inline image's data: the
 * app's PDFBox looks at 10 (MAX_BIN_CHAR_TEST_LENGTH), the white space after EI included.
 */
const EI_WINDOW = 10;

/**
 * The words content may have right after an inline image: every operator but ID and EI (an EI
 * right after EI, as after data that ends in "EI", is no content), and true, false and null.
 */
const OPERATORS = new Set([
  'b', 'B', 'b*', 'B*', 'BDC', 'BI', 'BMC', 'BT', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do', 'DP',
  'EMC', 'ET', 'EX', 'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'j', 'J', 'K', 'k', 'l', 'm', 'M', 'MP', 'n', 'q',
  'Q', 're', 'RG', 'rg', 'ri', 's', 'S', 'SC', 'sc', 'SCN', 'scn', 'sh', 'T*', 'Tc', 'Td', 'TD', 'Tf', 'Tj', 'TJ',
  'TL', 'Tm', 'Tr', 'Ts', 'Tw', 'Tz', 'v', 'w', 'W', 'W*', 'y', "'", '"', 'true', 'false', 'null',
]);

const isEI = (bytes, k) => bytes[k] === 0x45 && bytes[k + 1] === 0x49 && (k + 2 >= bytes.length || WHITE[bytes[k + 2]] || DELIM[bytes[k + 2]]);

/**
 * An inline image whose BI ends just before `i`: where its dictionary is (up to ID), where its
 * data is (after the one white-space byte past ID, up to the EI that ends it) and where it ends;
 * null when it has no ID or no EI. The data ends where its /L (or /Length) says when that is
 * followed by EI; data whose first filter is ASCIIHex or ASCII85 at its own end mark (">" or
 * "~>", which nothing before it holds) when EI follows, as pdf.js reads it (ASCII85 data can hold
 * "EI" followed by what reads as content); otherwise at the first "EI" (whatever comes before it,
 * as PDFBox and pdf.js read it) that is followed by what reads as content (followedByContent):
 * binary data can hold "EI". Compress's own reader (content.js) skips inline images by it too.
 * @returns {{ dictStart: number, dictEnd: number, dataStart: number, dataEnd: number, end: number } | null}
 */
export function inlineImage(bytes, i) {
  const n = bytes.length;
  const dictStart = i;
  let length = -1;
  let filter = null;
  // The key whose value comes next; null while a key comes next.
  let key = null;
  let dictEnd = -1;
  const isFilter = () => key === 'F' || key === 'Filter';
  while (i < n) {
    const c = bytes[i];
    if (WHITE[c]) {
      i++;
      continue;
    }
    if (c === 0x25) {
      while (i < n && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x2f) {
      let j = i + 1;
      while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
      const name = nameText(bytes, i + 1, j);
      if (key == null) {
        key = name;
      } else {
        if (isFilter()) filter = name;
        key = null;
      }
      i = j;
      continue;
    }
    if (c === 0x28) {
      i = skipLiteral(bytes, i + 1);
      key = null;
      continue;
    }
    if (c === 0x5b || (c === 0x3c && bytes[i + 1] === 0x3c)) {
      const j = skipNested(bytes, i);
      if (c === 0x5b && isFilter()) filter = firstNameIn(bytes, i + 1, j);
      key = null;
      i = j;
      continue;
    }
    if (c === 0x3c) {
      while (i < n && bytes[i] !== 0x3e) i++;
      i++;
      key = null;
      continue;
    }
    let j = i;
    while (j < n && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
    if (j === i) {
      i++;
      continue;
    }
    if (j - i === 2 && bytes[i] === 0x49 && bytes[i + 1] === 0x44) {
      dictEnd = i;
      i = j;
      break;
    }
    if ((key === 'L' || key === 'Length') && bytes[i] >= 0x30 && bytes[i] <= 0x39) length = numberAt(bytes, i, j);
    key = null;
    i = j;
  }
  if (dictEnd < 0) return null;
  if (i < n && WHITE[bytes[i]]) i++;
  const dataStart = i;
  const found = (dataEnd, k) => ({ dictStart, dictEnd, dataStart, dataEnd, end: k + 2 });
  if (length >= 0 && Number.isInteger(length) && dataStart + length <= n) {
    let k = dataStart + length;
    while (k < n && WHITE[bytes[k]]) k++;
    if (isEI(bytes, k)) return found(dataStart + length, k);
  }
  let mark = -1;
  if (filter === 'AHx' || filter === 'ASCIIHexDecode') mark = hexEnd(bytes, dataStart);
  else if (filter === 'A85' || filter === 'ASCII85Decode') mark = ascii85End(bytes, dataStart);
  if (mark >= 0) {
    let k = mark;
    while (k < n && WHITE[bytes[k]]) k++;
    if (isEI(bytes, k)) return found(mark, k);
  }
  for (let k = dataStart; k + 1 < n; k++) {
    if (isEI(bytes, k) && followedByContent(bytes, k + 2)) return found(k, k);
  }
  return null;
}

/** The first name in bytes[from..to) (an array's first element), null when the first thing there isn't one. */
function firstNameIn(bytes, from, to) {
  let i = from;
  while (i < to && WHITE[bytes[i]]) i++;
  if (bytes[i] !== 0x2f) return null;
  let j = i + 1;
  while (j < to && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
  return nameText(bytes, i + 1, j);
}

/** Just after the first ">" from `i` (ASCIIHex data's end), -1 when there is none. */
function hexEnd(bytes, i) {
  const k = bytes.indexOf(0x3e, i);
  return k < 0 ? -1 : k + 1;
}

/** Just after the first "~>" from `i` (ASCII85 data's end; white space between them read past), -1 when there is none. */
function ascii85End(bytes, i) {
  const n = bytes.length;
  const k = bytes.indexOf(0x7e, i);
  if (k < 0) return -1;
  let j = k + 1;
  while (j < n && WHITE[bytes[j]]) j++;
  return bytes[j] === 0x3e ? j + 1 : -1;
}

/**
 * Whether what comes from `i` (just after an "EI") reads as content, so that the EI ends an inline
 * image's data: no binary byte among the next EI_WINDOW (a control byte other than white space, or
 * one above 0x7F; a single NUL passes, as pdf.js lets it, two in a row don't), and the first word
 * after it an operator (or an operand: a number, a name, a string, an array, a dictionary). The
 * app's PDFBox takes only Q, EMC or S as that word, so it reads past an EI followed by BT, say, to
 * the end of the stream (and the app then leaves that picture, and what follows it, as they were);
 * pdf.js takes any operator it knows, as here.
 */
export function followedByContent(bytes, i) {
  const n = bytes.length;
  const end = Math.min(n, i + EI_WINDOW);
  for (let k = i; k < end; k++) {
    const c = bytes[k];
    if (c === 0 && bytes[k + 1] !== 0) continue;
    if (c > 0x7f || (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0c && c !== 0x0d)) return false;
  }
  let k = i;
  while (k < n && WHITE[bytes[k]]) k++;
  if (k >= n) return true;
  const c = bytes[k];
  if (DELIM[c] || (c >= 0x30 && c <= 0x39) || c === 0x2b || c === 0x2d || c === 0x2e) return true;
  let j = k;
  while (j < n && j - k < 6 && !WHITE[bytes[j]] && !DELIM[bytes[j]]) j++;
  return OPERATORS.has(latin1(bytes, k, j)) && (j >= n || WHITE[bytes[j]] || DELIM[bytes[j]]);
}

/** Whether `bytes` hold "EI" between white space (or at the end), where a reader would take inline data to end (the app's endsEarly). */
export function endsEarly(bytes) {
  const white = (b) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x49) continue;
    const before = i === 0 || white(bytes[i - 1]);
    const after = i + 2 === bytes.length || white(bytes[i + 2]);
    if (before && after) return true;
  }
  return false;
}

/**
 * Whether inline data written as `bytes`, an "EI" after it, holds an "EI" a reader could take for
 * its end: one followed by white space or by the end of the data, whatever comes before it (PDFBox
 * and pdf.js don't look before an EI; the app's endsEarly does).
 */
export function mayEndEarly(bytes) {
  const white = (b) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0x45 && bytes[i + 1] === 0x49 && (i + 2 === bytes.length || white(bytes[i + 2]))) return true;
  }
  return false;
}

/**
 * The numbers among `op`'s operands, in order; null when one is neither a number nor a trailing
 * name (the app's numbers()).
 */
export function numbersOf(op) {
  const { kinds, values } = op;
  const count = kinds.length && kinds[kinds.length - 1] === NAME ? kinds.length - 1 : kinds.length;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    if (kinds[i] !== NUMBER) return null;
    out[i] = values[i];
  }
  return out;
}

/** The last operand when it is a name, else null. */
export const lastName = (op) => (op.kinds.length && op.kinds[op.kinds.length - 1] === NAME ? op.values[op.values.length - 1] : null);

/** The first operand when it is a name, else null. */
export const firstName = (op) => (op.kinds.length && op.kinds[0] === NAME ? op.values[0] : null);

// ---- What each colour operator becomes -----------------------------------------------------------

const DEVICE_NAMES = ['DeviceGray', 'DeviceRGB', 'DeviceCMYK'];
const DEVICE_SPACES = [GRAY, RGB, CMYK];
const NAME_CHARACTERS = '+-_@*$;.';

/** A name as PDF syntax writes it, without its slash: bytes outside a safe set as #xx. */
export function pdfName(name) {
  let s = '';
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i) & 0xff;
    const safe = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || NAME_CHARACTERS.includes(String.fromCharCode(c));
    s += safe ? String.fromCharCode(c) : '#' + c.toString(16).toUpperCase().padStart(2, '0');
  }
  return s;
}

/**
 * The colour state of one content stream while it is turned gray: the fill and stroke colour
 * spaces the source set, saved by q and put back by Q. rewrite() says what to write in place of an
 * operator: always g/G, a gray pattern space or nothing (the operator kept, under a space whose cs
 * was kept too), so the stream stays valid whatever the source did. A colour that can't be read (a
 * tint transform that fails) throws ColourError: the stream is then left as it was.
 *
 * `space(name)` finds a colour space by the name an operator gives ("DeviceGray", "DeviceRGB",
 * "DeviceCMYK" through the resources' default spaces, "Pattern" or a resource name), null when
 * there is none. `grayPattern()` gives the name of a [/Pattern /DeviceGray] resource, made the first
 * time. `fill` and `stroke` are the spaces the content starts with: a form starts with its caller's.
 */
export class ContentGray {
  constructor(space, grayPattern, fill = GRAY, stroke = GRAY) {
    this.space = space;
    this.grayPattern = grayPattern;
    this.fill = fill;
    this.stroke = stroke;
    /** Something was written in place of an operator. */
    this.changed = false;
    /** Something had to be left in colour as it was. */
    this.failed = false;
    /** The colour space resource names still used by what was left as it was. */
    this.kept = new Set();
    // What q saved, as runs of equal states: one entry per change of colour space, not per q.
    this.savedFill = [];
    this.savedStroke = [];
    this.savedRuns = [];
    this.devices = [null, null, null];
    this.patternName = null;
  }

  /**
   * What to write in place of `operator` and its operands, or null to keep them. `numbers`: the
   * operands that are numbers (null when one is neither a number nor a trailing name); `name`: the
   * last operand when it is a name. Operands an operator doesn't take keep it, without a failure.
   */
  rewrite(operator, numbers, name) {
    let text = null;
    switch (operator) {
      case 'q': this.save(); break;
      case 'Q': this.restore(); break;
      case 'g': text = this.deviceColour(true, 0, numbers, name); break;
      case 'G': text = this.deviceColour(false, 0, numbers, name); break;
      case 'rg': text = this.deviceColour(true, 1, numbers, name); break;
      case 'RG': text = this.deviceColour(false, 1, numbers, name); break;
      case 'k': text = this.deviceColour(true, 2, numbers, name); break;
      case 'K': text = this.deviceColour(false, 2, numbers, name); break;
      case 'cs': text = this.setSpace(true, name); break;
      case 'CS': text = this.setSpace(false, name); break;
      case 'sc': text = this.setColour(true, false, numbers, name); break;
      case 'scn': text = this.setColour(true, true, numbers, name); break;
      case 'SC': text = this.setColour(false, false, numbers, name); break;
      case 'SCN': text = this.setColour(false, true, numbers, name); break;
      default: break;
    }
    if (text != null) this.changed = true;
    return text;
  }

  deviceColour(fill, which, numbers, name) {
    const count = DEVICE_SPACES[which].components;
    if (!numbers || numbers.length < count || name != null) return null;
    const space = this.device(which);
    this.track(fill, space);
    if (space.isGray) return null;
    // With more numbers than it takes, the last ones count, as viewers read them.
    const colour = numbers.length === count ? numbers : numbers.slice(numbers.length - count);
    return gray(fill, space.gray(colour));
  }

  setSpace(fill, name) {
    if (name == null) return null;
    const device = DEVICE_NAMES.indexOf(name);
    const space = device >= 0 ? this.device(device) : this.space(name);
    if (space == null) {
      // No such resource: the content is damaged, and its colours are read by their count.
      this.track(fill, new UnknownSpace(0));
      return null;
    }
    this.track(fill, space);
    if (space.kind === 'pattern') {
      const base = space.base;
      if (base == null || base.isGray || base.kind === 'none') return this.keep(name);
      if (!readable(base)) {
        this.failed = true;
        return this.keep(name);
      }
      if (this.patternName == null) this.patternName = this.grayPattern();
      return `/${pdfName(this.patternName)} ${fill ? 'cs' : 'CS'}`;
    }
    if (space.isGray || space.kind === 'none') return this.keep(name);
    if (!readable(space)) {
      this.failed = true;
      return this.keep(name);
    }
    // cs alone sets the space's initial colour: full tint for a spot colour, no ink for an
    // ICCBased space of four, black otherwise.
    return gray(fill, space.gray(space.initial));
  }

  setColour(fill, scn, numbers, name) {
    if (!numbers) return null;
    const space = fill ? this.fill : this.stroke;
    if (space.kind === 'pattern') {
      const base = space.base;
      if (base == null || base.isGray || !readable(base)) return null;
      // A colour base: cs was written as the gray pattern space, which takes one number and the
      // pattern's name. With no numbers it is a coloured pattern (or damaged): kept.
      if (!scn || name == null || numbers.length === 0) return null;
      const value = numbers.length === base.components ? base.gray(numbers) : byCount(numbers);
      if (value == null) {
        this.failed = true;
        return null;
      }
      return `${grayNumber(value)} /${pdfName(name)} ${fill ? 'scn' : 'SCN'}`;
    }
    // A real space that can't be read: its cs was kept (and counted), so this stays with it.
    if (space.kind === 'unknown' && space.components > 0) return null;
    if (space.kind !== 'unknown' && !readable(space)) return null;
    if (numbers.length === 0) return null;
    if (space.kind !== 'unknown' && numbers.length === space.components) {
      return space.isGray ? null : gray(fill, space.gray(numbers));
    }
    // A count that doesn't fit (damaged content, a resource that isn't there): read by the count,
    // and never kept when it can be read, since kept it would be read as something else.
    const value = byCount(numbers);
    if (value == null) {
      this.failed = true;
      return null;
    }
    return gray(fill, value);
  }

  keep(name) {
    if (!DEVICE_NAMES.includes(name) && name !== 'Pattern') this.kept.add(name);
    return null;
  }

  track(fill, space) {
    if (fill) this.fill = space;
    else this.stroke = space;
  }

  /** The device space `which`, read through its default space when that is one that fits. */
  device(which) {
    if (this.devices[which]) return this.devices[which];
    const plain = DEVICE_SPACES[which];
    const found = this.space(DEVICE_NAMES[which]);
    const fits = found != null && found.components === plain.components && found.kind !== 'pattern' && readable(found);
    const chosen = fits ? found : plain;
    this.devices[which] = chosen;
    return chosen;
  }

  save() {
    const top = this.savedRuns.length - 1;
    if (top >= 0 && this.savedFill[top] === this.fill && this.savedStroke[top] === this.stroke) {
      this.savedRuns[top]++;
      return;
    }
    this.savedFill.push(this.fill);
    this.savedStroke.push(this.stroke);
    this.savedRuns.push(1);
  }

  /** A Q with nothing saved does nothing. */
  restore() {
    const top = this.savedRuns.length - 1;
    if (top < 0) return;
    this.fill = this.savedFill[top];
    this.stroke = this.savedStroke[top];
    if (--this.savedRuns[top] === 0) {
      this.savedFill.pop();
      this.savedStroke.pop();
      this.savedRuns.pop();
    }
  }
}

/** One number is a gray, three are RGB, four are CMYK; null for any other count. */
function byCount(numbers) {
  switch (numbers.length) {
    case 1: return GrayMath.unit(numbers[0]);
    case 3: return GrayMath.rgb(numbers[0], numbers[1], numbers[2]);
    case 4: return GrayMath.cmyk(numbers[0], numbers[1], numbers[2], numbers[3]);
    default: return null;
  }
}

const gray = (fill, value) => `${grayNumber(value)} ${fill ? 'g' : 'G'}`;

