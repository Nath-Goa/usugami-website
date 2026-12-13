// Document info: what a PDF says of itself (its title, author, subject and keywords, when it was
// made and changed, the apps that made it, its PDF version and size), those four fields changed
// or emptied, in /Info and in its XMP packet alike, or all of it removed, with the hidden info
// other apps keep in a PDF. A port of the app's DocumentInfo.kt (core/: InfoText, PdfDates,
// XmpPacket; data/: reading and saving), XmlTree.kt, the signature check of PageMark.kt and the
// form's rules of DocumentInfoState.kt.
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFStream, PDFRawStream, PDFRef, PDFNumber, PDFString,
  PDFHexString, PDFBool, PDFNull,
} from '../lib/pdf-lib.js';
import { loadPdf, pruneUnreferenced } from './pdf-common.js';
import { UserError, PasswordError, CancelledError, checkCancelled } from '../core/errors.js';
import { baseName, sanitizeName, withSuffix } from '../core/names.js';
import { viewerPages } from './flatten/pages.js';
import { decodeTo, filtersOf } from './compress/filters.js';

/** The four fields Document info lets the user change (the app's InfoField), in their order. */
export const INFO_FIELDS = Object.freeze(['title', 'author', 'subject', 'keywords']);

/** Characters a field shows and takes. */
export const MAX_FIELD = 2000;

/** Characters of an app's name shown in "Made with". */
export const MAX_SHOWN_APP = 200;

/** Characters shown of a date that can't be read as one. */
export const MAX_SHOWN_RAW_DATE = 100;

/** An XMP packet longer than this counts as unreadable. */
export const XMP_MAX_BYTES = 2 * 1024 * 1024;

/** What a filter before the last may give: room for a packet written in hex before it was compressed. */
const STAGE_BYTES = 4 * XMP_MAX_BYTES;

const INFO_KEYS = { title: 'Title', author: 'Author', subject: 'Subject', keywords: 'Keywords' };

const names = new Map();
/** The PDF name `key`, made once. */
const N = (key) => {
  let n = names.get(key);
  if (!n) {
    n = PDFName.of(key);
    names.set(key, n);
  }
  return n;
};

// ---------------------------------------------------------------------------------------------
// Text (InfoText)

/**
 * Kotlin's Char.isWhitespace: Java's whitespace and space characters, the no-break spaces too, which
 * Kotlin's trim() drops and JavaScript's keeps or not otherwise (it drops U+FEFF, Kotlin doesn't).
 */
const KOTLIN_SPACE = /^[\t\n\u000b\f\r\u001c-\u001f\p{Zs}\p{Zl}\p{Zp}]$/u;
const isKotlinSpace = (ch) => KOTLIN_SPACE.test(ch);

/** Kotlin's String.trim(). */
function kotlinTrim(text) {
  let start = 0;
  let end = text.length;
  while (start < end && isKotlinSpace(text[start])) start++;
  while (end > start && isKotlinSpace(text[end - 1])) end--;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}

const ESCAPE = 0x1b;
const isAsciiLetter = (c) => (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a);
const isTwoAsciiLetters = (c) => isAsciiLetter(c >> 8) && isAsciiLetter(c & 0xff);

/** The index after a U+001B that follows `short` or `long` characters passing `isCode` after `start`, or -1. */
function escapeEnd(text, start, short, long, isCode) {
  let i = start + 1;
  while (i < text.length && i - start - 1 < long && isCode(text.charCodeAt(i))) i++;
  const count = i - start - 1;
  return (count === short || count === long) && i < text.length && text.charCodeAt(i) === ESCAPE ? i + 1 : -1;
}

/**
 * Where the language escape starting at `start` ends (the index after its second U+001B), or -1:
 * 2 or 4 ASCII letters between the escapes (a UTF-8 or unmarked string), or 1 or 2 characters each
 * holding two ASCII letters in its two bytes (a UTF-16 string, either byte order).
 */
function languageEscapeEnd(text, start) {
  const end = escapeEnd(text, start, 2, 4, isAsciiLetter);
  return end > 0 ? end : escapeEnd(text, start, 1, 2, isTwoAsciiLetters);
}

/**
 * Text for showing and for saving typed text (InfoText.clean): language escapes and U+0000
 * dropped, every run of line breaks, tabs and other control characters (Cc, and U+2028, U+2029)
 * turned into one space, trimmed.
 *
 * A language escape is what a PDF text string puts before text in another language: U+001B, a
 * two-letter language code, perhaps a two-letter country code, and U+001B again. In a UTF-16 string
 * each code is one character whose two bytes are letters ("en" reads as U+656E). Only that is
 * dropped: an escape with anything else after it is a control character like the others.
 * @param {string} raw
 * @returns {string}
 */
export function cleanInfoText(raw) {
  const s = String(raw ?? '');
  let out = '';
  let from = 0;
  let spaced = false;
  for (let i = 0; i < s.length;) {
    const c = s.charCodeAt(i);
    if (c === ESCAPE) {
      const end = languageEscapeEnd(s, i);
      if (end > 0) {
        out += s.slice(from, i);
        i = end;
        from = i;
        continue;
      }
    }
    if (c === 0) {
      out += s.slice(from, i);
      from = i + 1;
    } else if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) {
      out += s.slice(from, i);
      if (!spaced) out += ' ';
      spaced = true;
      from = i + 1;
    } else {
      spaced = false;
    }
    i++;
  }
  out += s.slice(from);
  return kotlinTrim(out);
}

/**
 * `text` cut to `max` characters (UTF-16 code units, as the app counts them) without splitting a
 * surrogate pair (InfoText.cut).
 * @param {string} text
 * @param {number} [max]
 */
export function cutInfoText(text, max = MAX_FIELD) {
  if (text.length <= max) return text;
  const code = max > 0 ? text.charCodeAt(max - 1) : 0;
  const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return text.slice(0, Math.max(0, end));
}

/**
 * What a field keeps of what was typed or pasted (the app's infoTyped): each line break, or run of
 * them (a Windows one, an empty line), one space; then cut to the length a field takes.
 * @param {string} typed
 */
export function infoTyped(typed) {
  return cutInfoText(String(typed ?? '').replace(/[\r\n]+/g, ' '));
}

/** UTF-16 code units of `bytes` from `start` (big- or little-endian), half a pair and an odd last byte as U+FFFD. */
function utf16Lenient(bytes, start, bigEndian) {
  const units = [];
  let i = start;
  for (; i + 1 < bytes.length; i += 2) units.push(bigEndian ? (bytes[i] << 8) | bytes[i + 1] : bytes[i] | (bytes[i + 1] << 8));
  if (i < bytes.length) units.push(0xfffd);
  for (let k = 0; k < units.length; k++) {
    const u = units[k];
    if (u >= 0xd800 && u <= 0xdbff && k + 1 < units.length && units[k + 1] >= 0xdc00 && units[k + 1] <= 0xdfff) k++;
    else if (u >= 0xd800 && u <= 0xdfff) units[k] = 0xfffd;
  }
  return fromCodeUnits(units);
}

function fromCodeUnits(units) {
  let s = '';
  for (let i = 0; i < units.length; i += 0x8000) s += String.fromCharCode(...units.slice(i, i + 0x8000));
  return s;
}

const utf8Lenient = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * The text of a PDF string that starts with a Unicode byte order mark (FE FF UTF-16BE, FF FE
 * UTF-16LE, EF BB BF UTF-8), else null: PDFDocEncoding is then the string's encoding.
 * (InfoText.unicode; what can't be decoded becomes U+FFFD, as in the app.)
 * @param {Uint8Array} bytes
 * @returns {string | null}
 */
export function unicodeText(bytes) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return utf16Lenient(bytes, 2, true);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return utf16Lenient(bytes, 2, false);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return utf8Lenient.decode(bytes.subarray(3));
  return null;
}

/** PDFDocEncoding as PDFBox reads it: 0x7F and 0x9F are U+FFFD, 0xAD (undefined there) U+0000. */
const PDF_DOC = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    if ((i > 0x17 && i < 0x20) || (i > 0x7e && i < 0xa1) || i === 0xad) continue;
    table[i] = i;
  }
  const deviations = [
    0x02d8, 0x02c7, 0x02c6, 0x02d9, 0x02dd, 0x02db, 0x02da, 0x02dc, // 0x18 to 0x1F
  ];
  deviations.forEach((u, k) => { table[0x18 + k] = u; });
  const high = [
    0x2022, 0x2020, 0x2021, 0x2026, 0x2014, 0x2013, 0x0192, 0x2044, 0x2039, 0x203a, 0x2212, 0x2030,
    0x201e, 0x201c, 0x201d, 0x2018, 0x2019, 0x201a, 0x2122, 0xfb01, 0xfb02, 0x0141, 0x0152, 0x0160,
    0x0178, 0x017d, 0x0131, 0x0142, 0x0153, 0x0161, 0x017e, 0xfffd, 0x20ac, // 0x80 to 0xA0
  ];
  high.forEach((u, k) => { table[0x80 + k] = u; });
  table[0x7f] = 0xfffd;
  return table;
})();

function pdfDocDecode(bytes) {
  const units = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) units[i] = PDF_DOC[bytes[i]];
  return fromCodeUnits(units);
}

/**
 * A PDF text string's bytes (InfoText.bytes): plain ASCII (0x20 to 0x7E only) as it is, anything
 * else UTF-16BE after FE FF (half a surrogate pair written as U+FFFD, as Java writes it).
 * @param {string} text
 * @returns {Uint8Array}
 */
export function infoTextBytes(text) {
  let ascii = true;
  for (let i = 0; i < text.length && ascii; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) ascii = false;
  }
  if (ascii) return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = 0xfe;
  out[1] = 0xff;
  for (let i = 0; i < text.length; i++) {
    let u = text.charCodeAt(i);
    if (u >= 0xd800 && u <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out[2 + i * 2] = u >> 8;
        out[3 + i * 2] = u & 0xff;
        i++;
        u = next;
      } else {
        u = 0xfffd;
      }
    } else if (u >= 0xdc00 && u <= 0xdfff) {
      u = 0xfffd;
    }
    out[2 + i * 2] = u >> 8;
    out[3 + i * 2] = u & 0xff;
  }
  return out;
}

/**
 * Keywords as a list for XMP's dc:subject (InfoText.keywordList): split at commas and semicolons,
 * trimmed, empty ones and repeats dropped.
 * @param {string} keywords
 * @returns {string[]}
 */
export function keywordList(keywords) {
  const out = [];
  for (const part of keywords.split(/[,;]/)) {
    const word = kotlinTrim(part);
    if (word && !out.includes(word)) out.push(word);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Dates (PdfDates)

/** Longer than any date either form can write. */
const MAX_DATE_LENGTH = 64;

// D:YYYYMMDDHHmmSS, every part after the year optional but only after the one before it, then, after
// the hour, Z (perhaps followed by 00'00', which some apps write) or an offset with or without
// apostrophes.
const PDF_DATE = new RegExp(
  "^(?:D:)?([0-9]{4})(?:([0-9]{2})(?:([0-9]{2})(?:([0-9]{2})(?:([0-9]{2})(?:([0-9]{2}))?)?" +
    "(?:(Z)(?:[0-9]{2}'?(?:[0-9]{2}'?)?)?|([+-])([0-9]{2})(?:'?([0-9]{2}))?'?)?)?)?)?$",
);

// YYYY, YYYY-MM, YYYY-MM-DD, then Thh:mm[:ss[.fraction]] and Z or +hh:mm (also +hhmm or +hh).
const ISO_DATE = new RegExp(
  '^([0-9]{4})(?:-([0-9]{2})(?:-([0-9]{2})(?:T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\\.([0-9]+))?)?' +
    '(?:(Z)|([+-])([0-9]{2})(?::?([0-9]{2}))?)?)?)?)?$',
);

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysIn = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];

/** Epoch milliseconds of a date and time read as UTC; years below 100 as themselves. */
function utcMillis(y, mo, d, h, mi, s, ms) {
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, d);
  date.setUTCHours(h, mi, s, ms);
  return date.getTime();
}

/** Epoch milliseconds of a date and time in the device's time zone. */
function localMillis(y, mo, d, h, mi, s, ms) {
  const date = new Date(2000, 0, 1, 12);
  date.setFullYear(y, mo - 1, d);
  date.setHours(h, mi, s, ms);
  return date.getTime();
}

/**
 * The moment a PDF date (D:YYYYMMDDHHmmSSOHH'mm', every part after the year optional, "D:"
 * optional, Z or an offset with or without apostrophes) or an XMP date (ISO 8601: YYYY, YYYY-MM,
 * YYYY-MM-DD, then Thh:mm[:ss[.fraction]] and Z or +hh:mm) names, in epoch milliseconds; null when
 * `text` is neither or names no real date (month 13, day 32, hour 25, February 30, year 0, an offset
 * past 18 hours). Only the whole text counts. One without an offset is taken in `zone`: the
 * device's time zone, or a fixed offset in minutes east of UTC (PdfDates.parse).
 * @param {string} text
 * @param {number} [zone] minutes east of UTC; the device's own time zone when not given
 * @returns {number | null}
 */
export function parsePdfDate(text, zone) {
  const s = kotlinTrim(String(text ?? ''));
  if (!s || s.length > MAX_DATE_LENGTH) return null;
  const iso = !s.startsWith('D:') && s.length > 4 && s[4] === '-';
  const m = (iso ? ISO_DATE : PDF_DATE).exec(s);
  if (!m) return null;
  const g = (i) => m[i] ?? '';
  const part = (i, fallback) => (g(i) ? Number(g(i)) : fallback);
  const millis = iso && g(7) ? Number(g(7).slice(0, 3).padEnd(3, '0')) : 0;
  const utc = iso ? g(8) : g(7);
  const sign = iso ? g(9) : g(8);
  const offsetHours = iso ? g(10) : g(9);
  const offsetMinutes = iso ? g(11) : g(10);
  const year = part(1, 0);
  const month = part(2, 1);
  const day = part(3, 1);
  const hour = part(4, 0);
  const minute = part(5, 0);
  const second = part(6, 0);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysIn(year, month) || hour > 23 || minute > 59 || second > 59) return null;
  if (utc) return utcMillis(year, month, day, hour, minute, second, millis);
  if (sign) {
    const hours = Number(offsetHours);
    const minutes = offsetMinutes ? Number(offsetMinutes) : 0;
    // As java.time's ZoneOffset: at most 18 hours either way.
    if (hours > 23 || minutes > 59 || hours * 60 + minutes > 18 * 60) return null;
    const offset = (sign === '-' ? -1 : 1) * (hours * 60 + minutes);
    return utcMillis(year, month, day, hour, minute, second, millis) - offset * 60000;
  }
  if (typeof zone === 'number' && Number.isFinite(zone)) return utcMillis(year, month, day, hour, minute, second, millis) - zone * 60000;
  return localMillis(year, month, day, hour, minute, second, millis);
}

// ---------------------------------------------------------------------------------------------
// The XML reader (XmlTree): Usugami's own small, strict one, for XMP packets. No platform parser
// reads this untrusted input, so no DOCTYPE or entity can make it do anything, it reads the same in
// every browser, and the tree it makes can be written back as it was read.

const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const MAX_DEPTH = 64;
const MAX_NODES = 200000;
/** The longest entity read between "&" and ";" ("#x10FFFF" with a few leading zeros). */
const MAX_REFERENCE = 12;

const prefixOf = (name) => {
  const colon = name.indexOf(':');
  return colon < 0 ? null : name.slice(0, colon);
};
const localNameOf = (name) => name.slice(name.indexOf(':') + 1);

/** Text as it is, entities decoded, white space included. */
class XmlText {
  constructor(value) {
    this.value = value;
  }
}

/** An element: its name as written, with its prefix; its attributes in order ([name, value], xmlns ones included). */
class XmlElement {
  constructor(name, attributes = [], children = []) {
    this.name = name;
    this.attributes = attributes;
    this.children = children;
    this.parent = null;
    this.declared = null;
  }

  get localName() {
    return localNameOf(this.name);
  }

  /** The namespace `prefix` ("" for an unprefixed name) stands for here, or null; "xml" is always XML's. */
  namespace(prefix) {
    if (prefix === 'xml') return XML_NAMESPACE;
    for (let element = this; element; element = element.parent) {
      const declared = element.declaredPrefixes();
      if (declared.has(prefix)) return declared.get(prefix) || null;
    }
    return null;
  }

  declaredPrefixes() {
    if (!this.declared) {
      this.declared = new Map();
      for (const [name, value] of this.attributes) {
        if (name === 'xmlns') this.declared.set('', value);
        else if (name.startsWith('xmlns:')) this.declared.set(name.slice(6), value);
      }
    }
    return this.declared;
  }

  /** The namespace of this element's name, or null. */
  uri() {
    return this.namespace(prefixOf(this.name) ?? '');
  }

  /** The namespace of attribute `name`: null when unprefixed (attributes then have none) or xmlns. */
  attributeUri(name) {
    const prefix = prefixOf(name);
    if (prefix == null || prefix === 'xmlns') return null;
    return this.namespace(prefix);
  }

  /** The text directly inside this element (not inside its child elements). */
  text() {
    let out = '';
    for (const child of this.children) if (child instanceof XmlText) out += child.value;
    return out;
  }

  /** Namespace + local name, or null when its prefix has no namespace. */
  key() {
    const uri = this.uri();
    return uri == null ? null : uri + this.localName;
  }

  /** An attribute's namespace + local name, or null for an unprefixed or xmlns one. */
  attributeKey(name) {
    const uri = this.attributeUri(name);
    return uri == null ? null : uri + localNameOf(name);
  }

  /** Adds `child` (as its parent) and returns this element. */
  add(child) {
    if (child instanceof XmlElement) child.parent = this;
    this.children.push(child);
    return this;
  }
}

class Unreadable extends Error {}
const fail = () => {
  throw new Unreadable();
};

const isXmlSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isXmlCharacter = (code) => code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
const inRange = (c, from, to) => c >= from && c <= to;

/** XML's NameStartChar; a surrogate stands for the characters above U+FFFF, which all are one. */
function isNameStart(ch) {
  const c = ch.charCodeAt(0);
  return inRange(c, 0x61, 0x7a) || inRange(c, 0x41, 0x5a) || c === 0x5f || c === 0x3a ||
    inRange(c, 0xc0, 0xd6) || inRange(c, 0xd8, 0xf6) || inRange(c, 0xf8, 0x2ff) ||
    inRange(c, 0x370, 0x37d) || inRange(c, 0x37f, 0x1fff) || inRange(c, 0x200c, 0x200d) ||
    inRange(c, 0x2070, 0x218f) || inRange(c, 0x2c00, 0x2fef) || inRange(c, 0x3001, 0xd7ff) ||
    inRange(c, 0xd800, 0xdfff) || inRange(c, 0xf900, 0xfdcf) || inRange(c, 0xfdf0, 0xfffd);
}

function isNameChar(ch) {
  const c = ch.charCodeAt(0);
  return isNameStart(ch) || c === 0x2d || c === 0x2e || inRange(c, 0x30, 0x39) || c === 0xb7 ||
    inRange(c, 0x300, 0x36f) || inRange(c, 0x203f, 0x2040);
}

const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** UTF-16 from `start`, or null for an odd byte count or half a surrogate pair. */
function utf16Strict(bytes, start, bigEndian) {
  if ((bytes.length - start) % 2) return null;
  const units = new Array((bytes.length - start) / 2);
  for (let i = start, k = 0; i < bytes.length; i += 2, k++) units[k] = bigEndian ? (bytes[i] << 8) | bytes[i + 1] : bytes[i] | (bytes[i + 1] << 8);
  for (let k = 0; k < units.length; k++) {
    const u = units[k];
    if (u >= 0xd800 && u <= 0xdbff) {
      if (!(k + 1 < units.length && units[k + 1] >= 0xdc00 && units[k + 1] <= 0xdfff)) return null;
      k++;
    } else if (u >= 0xdc00 && u <= 0xdfff) {
      return null;
    }
  }
  return fromCodeUnits(units);
}

/**
 * `bytes` as text: UTF-8 (its byte order mark skipped), or UTF-16BE or LE told by a byte order mark
 * or by the first two bytes 00 3C / 3C 00; null for UTF-32 and anything that doesn't decode cleanly.
 */
function decodeXml(bytes) {
  const at = (i) => (i < bytes.length ? bytes[i] : -1);
  if (at(0) === 0x00 && at(1) === 0x00) return null;
  if (at(0) === 0xff && at(1) === 0xfe && at(2) === 0x00 && at(3) === 0x00) return null;
  if (at(0) === 0x3c && at(1) === 0x00 && at(2) === 0x00 && at(3) === 0x00) return null;
  if (at(0) === 0xfe && at(1) === 0xff) return utf16Strict(bytes, 2, true);
  if (at(0) === 0xff && at(1) === 0xfe) return utf16Strict(bytes, 2, false);
  let start = 0;
  if (at(0) === 0xef && at(1) === 0xbb && at(2) === 0xbf) start = 3;
  else if (at(0) === 0x00 && at(1) === 0x3c) return utf16Strict(bytes, 0, true);
  else if (at(0) === 0x3c && at(1) === 0x00) return utf16Strict(bytes, 0, false);
  try {
    return utf8Strict.decode(bytes.subarray(start));
  } catch {
    return null;
  }
}

/** Reads one document; throws Unreadable for anything the reader doesn't take. */
class XmlParser {
  constructor(s) {
    this.s = s;
    this.i = 0;
    this.nodes = 0;
    this.open = [];
    this.text = '';
    this.hasText = false;
  }

  document() {
    const { s } = this;
    this.checkCharacters();
    let root = null;
    while (this.i < s.length) {
      if (s[this.i] !== '<') {
        if (!this.open.length) {
          // Outside the root only white space may stand between the markup.
          if (!isXmlSpace(s[this.i])) fail();
          this.i++;
        } else {
          let end = s.indexOf('<', this.i);
          if (end < 0) end = s.length;
          this.text += this.decode(end, false);
          this.hasText = true;
        }
        continue;
      }
      if (s.startsWith('<?', this.i)) {
        this.i = this.after('?>', this.i + 2);
      } else if (s.startsWith('<!--', this.i)) {
        this.i = this.after('-->', this.i + 4);
      } else if (s.startsWith('<![CDATA[', this.i)) {
        if (!this.open.length) fail();
        const end = s.indexOf(']]>', this.i + 9);
        if (end < 0) fail();
        this.text += s.slice(this.i + 9, end);
        this.hasText = true;
        this.i = end + 3;
      } else if (s.startsWith('<!', this.i)) {
        fail();
      } else if (s.startsWith('</', this.i)) {
        this.flushText();
        this.endTag();
      } else {
        if (root && !this.open.length) fail();
        this.flushText();
        const element = this.startTag();
        if (!root) root = element;
      }
    }
    if (!root || this.open.length) fail();
    return root;
  }

  /** Every character must be one XML allows; the strict decoder has already refused half pairs. */
  checkCharacters() {
    const { s } = this;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 && c !== 0x9 && c !== 0xa && c !== 0xd) fail();
      if (c === 0xfffe || c === 0xffff) fail();
    }
  }

  /** The index after the next `marker` from `from`. */
  after(marker, from) {
    const end = this.s.indexOf(marker, from);
    if (end < 0) fail();
    return end + marker.length;
  }

  flushText() {
    if (!this.hasText) return;
    this.node();
    this.open[this.open.length - 1].children.push(new XmlText(this.text));
    this.text = '';
    this.hasText = false;
  }

  node() {
    if (++this.nodes > MAX_NODES) fail();
  }

  startTag() {
    const { s } = this;
    this.i++;
    const element = new XmlElement(this.readName());
    const seen = new Set();
    let empty = false;
    for (;;) {
      const spaced = this.skipSpace();
      if (this.i >= s.length) fail();
      const c = s[this.i];
      if (c === '>') {
        this.i++;
        break;
      }
      if (c === '/') {
        if (this.i + 1 >= s.length || s[this.i + 1] !== '>') fail();
        this.i += 2;
        empty = true;
        break;
      }
      if (!spaced) fail();
      const name = this.readName();
      this.skipSpace();
      if (this.i >= s.length || s[this.i] !== '=') fail();
      this.i++;
      this.skipSpace();
      if (this.i >= s.length) fail();
      const quote = s[this.i];
      if (quote !== '"' && quote !== "'") fail();
      this.i++;
      const end = s.indexOf(quote, this.i);
      if (end < 0) fail();
      const value = this.decode(end, true);
      this.i = end + 1;
      if (seen.has(name)) fail();
      seen.add(name);
      element.attributes.push([name, value]);
    }
    if (this.open.length >= MAX_DEPTH) fail();
    this.node();
    const parent = this.open[this.open.length - 1] ?? null;
    element.parent = parent;
    if (parent) parent.children.push(element);
    this.checkNamespaces(element);
    if (!empty) this.open.push(element);
    return element;
  }

  checkNamespaces(element) {
    const prefix = prefixOf(element.name);
    if (prefix != null && (prefix === 'xmlns' || element.namespace(prefix) == null)) fail();
    for (const [name, value] of element.attributes) {
      if (name === 'xmlns') continue;
      if (name.startsWith('xmlns:')) {
        if (!value || name === 'xmlns:xmlns') fail();
      } else {
        const p = prefixOf(name);
        if (p != null && element.namespace(p) == null) fail();
      }
    }
  }

  endTag() {
    const { s } = this;
    this.i += 2;
    const name = this.readName();
    this.skipSpace();
    if (this.i >= s.length || s[this.i] !== '>') fail();
    this.i++;
    if (!this.open.length || this.open[this.open.length - 1].name !== name) fail();
    this.open.pop();
  }

  /** A name, at most one colon in it and not at either end. */
  readName() {
    const { s } = this;
    const start = this.i;
    if (this.i >= s.length || !isNameStart(s[this.i])) fail();
    this.i++;
    while (this.i < s.length && isNameChar(s[this.i])) this.i++;
    const name = s.slice(start, this.i);
    const colon = name.indexOf(':');
    if (colon >= 0 && (colon === 0 || colon === name.length - 1 || name.indexOf(':', colon + 1) >= 0)) fail();
    return name;
  }

  skipSpace() {
    const start = this.i;
    while (this.i < this.s.length && isXmlSpace(this.s[this.i])) this.i++;
    return this.i > start;
  }

  /**
   * Text or an attribute's value from here up to `end`, entities decoded. In an attribute value "<"
   * is not allowed and a tab or line break written as itself is a space, as XML has it.
   */
  decode(end, attribute) {
    const { s } = this;
    let out = '';
    while (this.i < end) {
      const c = s[this.i];
      if (c === '&') {
        out += this.reference(end);
      } else if (!attribute) {
        const next = s.indexOf('&', this.i);
        const stop = next < 0 || next > end ? end : next;
        out += s.slice(this.i, stop);
        this.i = stop;
      } else if (c === '<') {
        fail();
      } else if (c === '\r') {
        out += ' ';
        this.i++;
        if (this.i < end && s[this.i] === '\n') this.i++;
      } else if (c === '\t' || c === '\n') {
        out += ' ';
        this.i++;
      } else {
        out += c;
        this.i++;
      }
    }
    return out;
  }

  reference(end) {
    const { s } = this;
    const limit = Math.min(end, this.i + 2 + MAX_REFERENCE);
    let semicolon = this.i + 1;
    while (semicolon < limit && s[semicolon] !== ';') semicolon++;
    if (semicolon >= limit) fail();
    const body = s.slice(this.i + 1, semicolon);
    let out;
    switch (body) {
      case 'lt': out = '<'; break;
      case 'gt': out = '>'; break;
      case 'amp': out = '&'; break;
      case 'quot': out = '"'; break;
      case 'apos': out = "'"; break;
      default: {
        const hex = body.startsWith('#x');
        let digits;
        if (hex) digits = body.slice(2);
        else if (body.startsWith('#')) digits = body.slice(1);
        else fail();
        if (!digits || !(hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits)) fail();
        const code = parseInt(digits, hex ? 16 : 10);
        if (!isXmlCharacter(code)) fail();
        out = String.fromCodePoint(code);
      }
    }
    this.i = semicolon + 1;
    return out;
  }
}

/** The root element of `bytes`, or null when they are not XML this reader reads. */
function parseXml(bytes) {
  const text = decodeXml(bytes);
  if (text == null) return null;
  try {
    return new XmlParser(text).document();
  } catch (e) {
    if (e instanceof Unreadable) return null;
    throw e;
  }
}

/** The first element, in document order, of `root` or below it at most `maxDepth` levels down that passes `test`. */
function findElement(root, maxDepth, test) {
  const stack = [[root, 0]];
  while (stack.length) {
    const [element, depth] = stack.pop();
    if (test(element)) return element;
    if (depth < maxDepth) {
      for (let k = element.children.length - 1; k >= 0; k--) {
        const child = element.children[k];
        if (child instanceof XmlElement) stack.push([child, depth + 1]);
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The XMP packet (XmpPacket)

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const DC = 'http://purl.org/dc/elements/1.1/';
const PDF_NS = 'http://ns.adobe.com/pdf/1.3/';
const XMP = 'http://ns.adobe.com/xap/1.0/';
const PHOTOSHOP = 'http://ns.adobe.com/photoshop/1.0/';
const TIFF = 'http://ns.adobe.com/tiff/1.0/';

/**
 * The other properties a field's text is written in, as namespace + local name: those Adobe's XMP
 * toolkit reads as the standard one (its aliases). Packets of Acrobat 5's time carry them beside
 * it (pdf:Author and xap:Author with dc:creator, each with the same name), and image tools write
 * some (photoshop:Caption, tiff:Artist). A field changed or emptied loses them too (xmpWithTexts),
 * or the old text would stay in the file under another name, where Adobe's readers show it once
 * the standard property has gone; and readXmp takes one where the standard property is missing,
 * so the screen shows what the file holds (XmpPacket.ALIASES in the app's DocumentInfo.kt).
 */
const ALIASES = {
  title: [PDF_NS + 'Title', XMP + 'Title', PHOTOSHOP + 'Title'],
  author: [PDF_NS + 'Author', XMP + 'Author', XMP + 'Authors', PHOTOSHOP + 'Author', TIFF + 'Artist'],
  subject: [PDF_NS + 'Subject', XMP + 'Description', PHOTOSHOP + 'Caption', TIFF + 'ImageDescription'],
  keywords: [XMP + 'Keywords', PHOTOSHOP + 'Keywords'],
};

/** How far below the root rdf:RDF is looked for. */
const RDF_DEPTH = 3;

const PACKET_BEGIN = '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>';
const PACKET_END = '<?xpacket end="w"?>';

/** The properties readXmp takes, as namespace + local name. */
const XMP_PROPERTIES = new Set([
  DC + 'title', DC + 'creator', DC + 'description', DC + 'subject', PDF_NS + 'Keywords', PDF_NS + 'Producer',
  XMP + 'CreatorTool', XMP + 'CreateDate', XMP + 'ModifyDate',
  ...Object.values(ALIASES).flat(),
]);

const CONTAINERS = new Set(['Alt', 'Seq', 'Bag']);

/** The properties that hold `field`, as namespace + local name: the standard ones first, then its other names. */
const FIELD_PROPERTIES = {
  title: [DC + 'title', ...ALIASES.title],
  author: [DC + 'creator', ...ALIASES.author],
  subject: [DC + 'description', ...ALIASES.subject],
  keywords: [PDF_NS + 'Keywords', DC + 'subject', ...ALIASES.keywords],
};

/** `packet`'s first rdf:RDF element (the root or below it, at most three levels down), or null. */
function rdfOf(packet) {
  if (packet.length > XMP_MAX_BYTES) return null;
  const root = parseXml(packet);
  if (!root) return null;
  return findElement(root, RDF_DEPTH, (e) => e.uri() === RDF && e.localName === 'RDF');
}

/**
 * A property element's value, cleaned: the items of the rdf:Alt, rdf:Seq or rdf:Bag it holds (an
 * Alt's x-default one, else its first; all of a Seq's or Bag's, joined with ", "), else its own text.
 */
function valueOf(property) {
  const container = property.children.find((c) => c instanceof XmlElement && c.uri() === RDF && CONTAINERS.has(c.localName));
  if (!container) return cleanInfoText(property.text());
  const items = container.children.filter((c) => c instanceof XmlElement && c.uri() === RDF && c.localName === 'li');
  if (container.localName === 'Alt') {
    const chosen = items.find((item) => item.attributes.some(([name, value]) => item.attributeKey(name) === XML_NAMESPACE + 'lang' &&
      value.toLowerCase() === 'x-default')) ?? items[0];
    return chosen ? cleanInfoText(chosen.text()) : '';
  }
  return items.map((item) => cleanInfoText(item.text())).filter((v) => v).join(', ');
}

/**
 * What an XMP packet says of the document (XmpPacket.read): { title, author, subject, keywords,
 * creatorTool, producer, created, modified }, each null where it says nothing; or null when the
 * packet can't be read: over XMP_MAX_BYTES, not UTF-8 or UTF-16, not the strict XML the reader takes
 * (no DOCTYPE, no entity XML doesn't define, prefixes declared, at most 64 deep), or without an
 * rdf:RDF element. Each value is cleaned (cleanInfoText) but not cut; an empty one counts as
 * absent, so a later description's value of the same property is taken instead. A field is its
 * standard property's text, else the first of its other names that says something: the keywords
 * are pdf:Keywords, else dc:subject's items, else xmp:Keywords and photoshop:Keywords.
 * @param {Uint8Array} packet
 */
export function readXmp(packet) {
  const rdf = rdfOf(packet);
  if (!rdf) return null;
  const found = new Map();
  const put = (key, value) => {
    if (value && !found.has(key)) found.set(key, value);
  };
  for (const description of rdf.children) {
    if (!(description instanceof XmlElement)) continue;
    for (const [name, value] of description.attributes) {
      const key = description.attributeKey(name);
      if (key != null && XMP_PROPERTIES.has(key)) put(key, cleanInfoText(value));
    }
    for (const property of description.children) {
      if (!(property instanceof XmlElement)) continue;
      const key = property.key();
      if (key == null || !XMP_PROPERTIES.has(key)) continue;
      put(key, valueOf(property));
    }
  }
  const at = (key) => found.get(key) ?? null;
  // A field's standard property, else the first of its other names that says something.
  const text = (field) => {
    for (const key of FIELD_PROPERTIES[field]) {
      const value = found.get(key);
      if (value != null) return value;
    }
    return null;
  };
  return {
    title: text('title'),
    author: text('author'),
    subject: text('subject'),
    keywords: text('keywords'),
    creatorTool: at(XMP + 'CreatorTool'),
    producer: at(PDF_NS + 'Producer'),
    created: at(XMP + 'CreateDate'),
    modified: at(XMP + 'ModifyDate'),
  };
}

const isSpaceText = (node) => node instanceof XmlText && /^[ \t\n\r]*$/.test(node.value);

/**
 * The rdf:about of the first description in `rdf` that has one, else the `about` without a prefix of
 * the first RDF element there that has one (older packets write it so), or "".
 */
function aboutOf(rdf) {
  const descriptions = rdf.children.filter((c) => c instanceof XmlElement);
  for (const d of descriptions) {
    for (const [name, value] of d.attributes) if (d.attributeKey(name) === RDF + 'about') return value;
  }
  for (const d of descriptions) {
    if (d.uri() !== RDF) continue;
    for (const [name, value] of d.attributes) if (name === 'about') return value;
  }
  return '';
}

/** Takes the property elements named in `removed` out of `description`, each with the white space before it. */
function removeProperties(description, removed) {
  const children = description.children;
  if (!children.some((c) => c instanceof XmlElement && removed.has(c.key()))) return;
  const kept = [];
  for (const child of children) {
    if (child instanceof XmlElement && removed.has(child.key())) {
      if (kept.length && isSpaceText(kept[kept.length - 1])) kept.pop();
      continue;
    }
    kept.push(child);
  }
  description.children = kept;
}

/** `text` without the characters XML can't carry. */
function xmlText(text) {
  let out = '';
  // A half surrogate pair comes as one code point in the surrogate range, which XML doesn't take.
  for (const ch of text) if (isXmlCharacter(ch.codePointAt(0))) out += ch;
  return out;
}

const element = (name, ...attributes) => new XmlElement(name, attributes);
const alt = (text) => element('rdf:Alt').add(element('rdf:li', ['xml:lang', 'x-default']).add(new XmlText(text)));
const items = (name, texts) => {
  const list = element(name);
  for (const text of texts) list.add(element('rdf:li').add(new XmlText(text)));
  return list;
};

/** The rdf:Description holding the fields of `texts` whose text isn't empty, a property a line, or null. */
function newDescription(about, texts) {
  const values = {};
  for (const field of INFO_FIELDS) {
    if (!(field in texts)) continue;
    const v = xmlText(texts[field]);
    if (v) values[field] = v;
  }
  if (!Object.keys(values).length) return null;
  const description = element('rdf:Description', ['rdf:about', about], ['xmlns:rdf', RDF], ['xmlns:dc', DC], ['xmlns:pdf', PDF_NS]);
  const line = (property) => {
    description.add(new XmlText('\n'));
    description.add(property);
  };
  if (values.title) line(element('dc:title').add(alt(values.title)));
  if (values.author) line(element('dc:creator').add(items('rdf:Seq', [values.author])));
  if (values.subject) line(element('dc:description').add(alt(values.subject)));
  if (values.keywords) {
    const list = keywordList(values.keywords);
    if (list.length) line(element('dc:subject').add(items('rdf:Bag', list)));
    line(element('pdf:Keywords').add(new XmlText(values.keywords)));
  }
  description.add(new XmlText('\n'));
  return description;
}

/** Adds `description` at the end of `rdf`, before the line break that ends it and indented as the first description is. */
function appendDescription(rdf, description) {
  description.parent = rdf;
  const children = rdf.children;
  const first = children.findIndex((c) => c instanceof XmlElement);
  const before = first > 0 ? children[first - 1] : undefined;
  const indent = before && isSpaceText(before) ? before : null;
  const at = children.length && isSpaceText(children[children.length - 1]) ? children.length - 1 : children.length;
  children.splice(at, 0, description);
  if (indent) children.splice(at, 0, new XmlText(indent.value));
}

function escapeXml(text, attribute) {
  let out = '';
  for (const c of text) {
    if (c === '&') out += '&amp;';
    else if (c === '<') out += '&lt;';
    else if (c === '>' && !attribute) out += '&gt;';
    else if (c === '"' && attribute) out += '&quot;';
    else if (c === '\t' && attribute) out += '&#x9;';
    else if (c === '\r' && attribute) out += '&#xD;';
    else if (c === '\n' && attribute) out += '&#xA;';
    else out += c;
  }
  return out;
}

/**
 * `root` written out as UTF-8 between xpacket markers, without padding: names and attributes as
 * kept; in text & < > escaped; in attribute values & < " escaped and tab, CR and LF as character
 * references; an element without children as <a/>. No recursion.
 */
function writeXml(root) {
  const out = [PACKET_BEGIN, '\n'];
  const open = [];
  const next = [];
  const start = (e) => {
    let tag = '<' + e.name;
    for (const [name, value] of e.attributes) tag += ` ${name}="${escapeXml(value, true)}"`;
    if (!e.children.length) {
      out.push(tag + '/>');
    } else {
      out.push(tag + '>');
      open.push(e);
      next.push(0);
    }
  };
  start(root);
  while (open.length) {
    const top = open.length - 1;
    const e = open[top];
    const index = next[top];
    if (index === e.children.length) {
      out.push(`</${e.name}>`);
      open.pop();
      next.pop();
      continue;
    }
    next[top] = index + 1;
    const child = e.children[index];
    if (child instanceof XmlElement) start(child);
    else out.push(escapeXml(child.value, false));
  }
  out.push('\n', PACKET_END);
  return new TextEncoder().encode(out.join(''));
}

/**
 * `packet` with the fields in `texts` changed (an empty text: removed) and everything else as it
 * was, as UTF-8 between xpacket markers; null when the packet can't be read (see readXmp)
 * (XmpPacket.withTexts).
 *
 * Each field's properties go from every description in rdf:RDF, written as attributes or as
 * elements: the title's dc:title, the author's dc:creator, the subject's dc:description, the
 * keywords' pdf:Keywords and dc:subject, and the other names each goes by (ALIASES: pdf:Author,
 * xmp:Author and so on). The fields whose text isn't empty then come back in one
 * rdf:Description added at the end, which declares its own prefixes and has the rdf:about of the
 * packet's other descriptions (Adobe's reader refuses a packet whose descriptions differ there).
 * Fields not in `texts` are not touched. Characters XML can't carry are left out of the new values.
 * Comments, processing instructions and the packet's padding are not kept; everything else is
 * written as it was read, white space included.
 * @param {Uint8Array} packet
 * @param {{ title?: string, author?: string, subject?: string, keywords?: string }} texts
 * @returns {Uint8Array | null}
 */
export function xmpWithTexts(packet, texts) {
  const rdf = rdfOf(packet);
  if (!rdf) return null;
  const removed = new Set();
  for (const field of INFO_FIELDS) if (field in texts) for (const p of FIELD_PROPERTIES[field]) removed.add(p);
  const about = aboutOf(rdf);
  for (const description of rdf.children) {
    if (!(description instanceof XmlElement)) continue;
    // Every name resolved before the list changes.
    const attributes = description.attributes.filter(([name]) => !removed.has(description.attributeKey(name)));
    if (attributes.length !== description.attributes.length) description.attributes = attributes;
    removeProperties(description, removed);
  }
  const added = newDescription(about, texts);
  if (added) appendDescription(rdf, added);
  let root = rdf;
  while (root.parent) root = root.parent;
  return writeXml(root);
}

// ---------------------------------------------------------------------------------------------
// The PDF

const resolve = (ctx, v) => {
  for (let i = 0; i < 8 && v instanceof PDFRef; i++) v = ctx.lookup(v);
  return v instanceof PDFRef || v === PDFNull ? undefined : v;
};

/** A dictionary, or a stream's (PDFBox's COSStream is a COSDictionary). */
const dictOf = (v) => (v instanceof PDFDict ? v : v instanceof PDFStream ? v.dict : undefined);

/** The trailer's /Info as a dictionary, or undefined. */
function infoDict(ctx) {
  return dictOf(resolve(ctx, ctx.trailerInfo.Info));
}

// Windows-1252 as a phone decodes it (ICU, like browsers): 0x81, 0x8D, 0x8F, 0x90 and 0x9D as the
// control characters of the same number. (Java on a computer makes them U+FFFD; the app runs on Android.)
const winAnsi = new TextDecoder('windows-1252');

const isOctalDigit = (c) => c >= 0x30 && c <= 0x37;
const isEolByte = (c) => c === 0x0a || c === 0x0d;

/**
 * The bytes of a literal string from the text pdf-lib keeps of it (what is between its parentheses,
 * as written), its escapes read as PDFBox reads them: \n \r \t \b \f; \( \) \\; one to three octal
 * digits (the low byte of their value); a backslash at the end of a line joining it to the next,
 * every line break after the backslash skipped; any other character after a backslash as itself.
 */
function literalBytes(text) {
  const out = new Uint8Array(text.length);
  let size = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) & 0xff;
    if (c !== 0x5c) {
      out[size++] = c;
      continue;
    }
    if (++i >= text.length) break;
    const next = text.charCodeAt(i) & 0xff;
    if (next === 0x6e) out[size++] = 0x0a;
    else if (next === 0x72) out[size++] = 0x0d;
    else if (next === 0x74) out[size++] = 0x09;
    else if (next === 0x62) out[size++] = 0x08;
    else if (next === 0x66) out[size++] = 0x0c;
    else if (isEolByte(next)) {
      while (i + 1 < text.length && isEolByte(text.charCodeAt(i + 1))) i++;
    } else if (isOctalDigit(next)) {
      let value = next - 0x30;
      for (let digits = 1; digits < 3 && i + 1 < text.length && isOctalDigit(text.charCodeAt(i + 1)); digits++) {
        value = value * 8 + (text.charCodeAt(++i) - 0x30);
      }
      out[size++] = value & 0xff;
    } else {
      out[size++] = next;
    }
  }
  return out.subarray(0, size);
}

/**
 * An info entry's text, cleaned, or null when it is empty or neither a string nor a name. A string
 * with a Unicode byte order mark is read by it, any other as PDFDocEncoding; a name as UTF-8 when it
 * is that, else as Windows-1252, as PDFBox reads names.
 */
function entryText(value) {
  let raw;
  if (value instanceof PDFString || value instanceof PDFHexString) {
    const bytes = value instanceof PDFString ? literalBytes(value.asString()) : value.asBytes();
    raw = unicodeText(bytes) ?? pdfDocDecode(bytes);
  } else if (value instanceof PDFName) {
    const bytes = value.asBytes();
    try {
      raw = utf8Strict.decode(bytes);
    } catch {
      raw = winAnsi.decode(bytes);
    }
  } else {
    return null;
  }
  return cleanInfoText(raw) || null;
}

/** A string object holding `text` as infoTextBytes writes it: a literal for ASCII, hex for the rest. */
function pdfText(text) {
  if (/^[\x20-\x7e]*$/.test(text)) return PDFString.of(text.replace(/[\\()]/g, (c) => '\\' + c));
  const bytes = infoTextBytes(text);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0').toUpperCase();
  return PDFHexString.of(hex);
}

/** The bytes of each half of a new /ID. */
const ID_BYTES = 16;

/**
 * A new /ID: 16 random bytes, twice (both parts are the same in a PDF written for the first time).
 * Random, so it neither ties the PDF to the one it came from nor gives away when it was saved.
 */
function randomId(ctx) {
  const bytes = crypto.getRandomValues(new Uint8Array(ID_BYTES));
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0').toUpperCase();
  const id = PDFHexString.of(hex);
  return ctx.obj([id, id]);
}

/** Whether the trailer's /ID is what a PDF must have: an array of two strings. */
function hasId(ctx) {
  const id = resolve(ctx, ctx.trailerInfo.ID);
  if (!(id instanceof PDFArray) || id.size() !== 2) return false;
  const isString = (v) => v instanceof PDFString || v instanceof PDFHexString;
  return isString(resolve(ctx, id.get(0))) && isString(resolve(ctx, id.get(1)));
}

/** The raw (still filtered) bytes of a stream. */
function rawContents(stream) {
  return stream instanceof PDFRawStream ? stream.contents : stream.getContents();
}

const FILTER_NAMES = {
  FlateDecode: 'FlateDecode', Fl: 'FlateDecode', LZWDecode: 'LZWDecode', LZW: 'LZWDecode',
  ASCII85Decode: 'ASCII85Decode', A85: 'ASCII85Decode', ASCIIHexDecode: 'ASCIIHexDecode', AHx: 'ASCIIHexDecode',
  RunLengthDecode: 'RunLengthDecode', RL: 'RunLengthDecode', Crypt: 'Crypt',
};

/**
 * A stream's filters, as PDFBox reads /Filter (a name, an array of names, anything else none), each
 * `{ name, params }` with its /DecodeParms as PDFBox picks them; null when one isn't a name, isn't
 * one a packet of text can be written with (Flate, LZW, ASCII85, ASCIIHex, RunLength, Crypt), comes
 * twice (a name and its abbreviation count as one), or is a Crypt filter PDFBox can't undo. PDFBox's
 * Crypt filter reads /Name from the stream's own dictionary (the parameters the app hands every
 * filter), not from /DecodeParms: none or /Identity copies the data, another name or a value that
 * isn't a name fails.
 */
function textFilters(ctx, dict) {
  const filter = resolve(ctx, dict.get(N('Filter')));
  let list;
  if (filter instanceof PDFName) list = [filter];
  else if (filter instanceof PDFArray) {
    list = [];
    for (let i = 0; i < filter.size(); i++) {
      const name = resolve(ctx, filter.get(i));
      if (!(name instanceof PDFName)) return null;
      list.push(name);
    }
  } else list = [];
  const parms = resolve(ctx, dict.get(N('DecodeParms'))) ?? resolve(ctx, dict.get(N('DP')));
  const paramsAt = (index) => {
    if (filter instanceof PDFName && parms instanceof PDFDict) return parms;
    if (filter instanceof PDFArray && parms instanceof PDFArray && index < parms.size()) {
      const p = resolve(ctx, parms.get(index));
      return p instanceof PDFDict ? p : undefined;
    }
    return undefined;
  };
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const name = FILTER_NAMES[list[i].decodeText()];
    if (!name || seen.has(name)) return null;
    seen.add(name);
    if (name === 'Crypt') {
      const crypt = resolve(ctx, dict.get(N('Name')));
      if (crypt !== undefined && crypt !== N('Identity')) return null;
    }
    out.push({ name, params: paramsAt(i) });
  }
  return out;
}

const isZlibHeader = (data) => data.length >= 2 && (data[0] & 0x0f) === 8 && (data[0] >> 4) <= 7 &&
  ((data[0] << 8) | data[1]) % 31 === 0 && !(data[1] & 0x20);

/**
 * `data` as inflateTo should read it to read what PDFBox's FlateDecode reads: PDFBox skips the first
 * two bytes, whatever they are (a zlib header, it takes them for), and inflates the rest as deflate
 * data; inflateTo would read data without a zlib header as deflate data from its first byte. Null
 * for two bytes or fewer, from which PDFBox reads nothing.
 */
function asPdfBoxReadsFlate(data) {
  if (data.length <= 2) return null;
  if (isZlibHeader(data)) return data;
  const out = new Uint8Array(data.length);
  out.set(data);
  out[0] = 0x78;
  out[1] = 0x9c;
  return out;
}

/** Collects what a decoder pushes, up to `max` bytes; past it, says it has enough and marks itself overflowed. */
class Capped {
  constructor(max) {
    this.max = max;
    this.chunks = [];
    this.size = 0;
    this.overflow = false;
  }

  push(chunk) {
    if (this.size + chunk.length > this.max) {
      this.overflow = true;
      return true;
    }
    this.chunks.push(chunk.slice());
    this.size += chunk.length;
    return false;
  }

  result() {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

/**
 * The bytes of the catalog's XMP packet, or null when it has none, it is longer than XMP_MAX_BYTES,
 * or its stream can't be read. A compressed one is decoded filter by filter, as the app does, each
 * stopped as soon as it passes its limit: XMP_MAX_BYTES for the last, four times that for one before
 * it, so a packet of a few megabytes that inflates to gigabytes is refused before it fills memory.
 * Only the filters text is written with are decoded, each once; an Identity Crypt filter copies.
 */
async function packetOf(ctx, catalog, signal) {
  const stream = resolve(ctx, catalog.get(N('Metadata')));
  if (!(stream instanceof PDFStream)) return null;
  try {
    const filters = textFilters(ctx, stream.dict);
    if (!filters) return null;
    let data = rawContents(stream);
    if (!filters.length) return data.length <= XMP_MAX_BYTES ? data : null;
    for (let i = 0; i < filters.length; i++) {
      const limit = i === filters.length - 1 ? XMP_MAX_BYTES : STAGE_BYTES;
      const filter = filters[i];
      if (filter.name === 'Crypt') {
        if (data.length > limit) return null;
        continue;
      }
      const input = filter.name === 'FlateDecode' ? asPdfBoxReadsFlate(data) : data;
      const out = new Capped(limit);
      if (input) await decodeTo(ctx, input, [filter], out, { maxBytes: limit, signal });
      if (out.overflow) return null;
      data = out.result();
    }
    return data;
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    return null;
  }
}

/** What the catalog's XMP packet says, or null when there is none or it can't be read. */
async function xmpOf(doc, signal) {
  const packet = await packetOf(doc.context, doc.catalog, signal);
  return packet ? readXmp(packet) : null;
}

/** Whether the bytes of `data` start with those of the ASCII `text`. */
function startsWithAscii(data, text) {
  if (data.length < text.length) return false;
  for (let i = 0; i < text.length; i++) if (data[i] !== text.charCodeAt(i)) return false;
  return true;
}

/** Collects what a decoder pushes up to `max` bytes, then says it has enough. */
class Head {
  constructor(max) {
    this.max = max;
    this.text = '';
  }

  push(chunk) {
    const room = this.max - this.text.length;
    if (room <= 0) return true;
    const part = chunk.subarray(0, room);
    for (let i = 0; i < part.length; i += 0x8000) this.text += String.fromCharCode(...part.subarray(i, i + 0x8000));
    return this.text.length >= this.max;
  }
}

/**
 * The numbers of the objects `ctx`'s object streams hold, read from each stream's header (pairs of
 * an object's number and its place, /N of them, in the /First bytes before the objects).
 */
async function objectStreamMembers(ctx, tick) {
  const members = new Set();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || resolve(ctx, obj.dict.get(N('Type'))) !== N('ObjStm')) continue;
    await tick();
    const count = resolve(ctx, obj.dict.get(N('N')));
    const first = resolve(ctx, obj.dict.get(N('First')));
    if (!(count instanceof PDFNumber) || !(first instanceof PDFNumber)) continue;
    const head = new Head(Math.max(0, Math.min(first.asNumber(), 1 << 24)));
    try {
      await decodeTo(ctx, obj.contents, filtersOf(ctx, obj.dict), head);
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      // pdf-lib couldn't read its objects either.
    }
    const numbers = head.text.match(/\d+/g) ?? [];
    for (let k = 0; k < count.asNumber() && 2 * k < numbers.length; k++) members.add(Number(numbers[2 * k]));
  }
  return members;
}

/** `raw` (bytes, a character each) written as a literal string's text, read back as the same bytes by any reader. */
function escapeLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\' || c === '(' || c === ')') out += '\\' + c;
    else if (c === '\r') out += '\\r';
    else if (c === '\n') out += '\\n';
    else out += c;
  }
  return out;
}

/**
 * pdf-lib keeps a literal string it decrypted as the decrypted bytes themselves, where it keeps every
 * other literal string as the text written between its parentheses: read back, a backslash among the
 * bytes counts as an escape (a CJK character of UTF-16 such as 山, 5C 71, loses half), and written
 * out, a parenthesis or backslash among them breaks the string and what follows it. Each such string
 * (in an object the file stores on its own; those in object streams pdf-lib didn't decrypt one by
 * one) is written as a literal string's text of the same bytes here.
 */
async function escapeDecryptedStrings(ctx, tick) {
  const members = await objectStreamMembers(ctx, tick);
  const fixed = (s) => PDFString.of(escapeLiteral(s.asString()));
  let visited = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (++visited % CHECK_EVERY === 0) await tick();
    if (ref.generationNumber === 0 && members.has(ref.objectNumber)) continue;
    if (obj instanceof PDFString) {
      ctx.assign(ref, fixed(obj));
      continue;
    }
    const pending = [obj instanceof PDFStream ? obj.dict : obj];
    while (pending.length) {
      const item = pending.pop();
      if (item instanceof PDFDict) {
        for (const [key, value] of item.entries()) {
          if (value instanceof PDFString) item.set(key, fixed(value));
          else if (value instanceof PDFDict || value instanceof PDFArray) pending.push(value);
        }
      } else if (item instanceof PDFArray) {
        for (let i = 0; i < item.size(); i++) {
          const value = item.get(i);
          if (value instanceof PDFString) item.set(i, fixed(value));
          else if (value instanceof PDFDict || value instanceof PDFArray) pending.push(value);
        }
      }
    }
  }
}

/**
 * Mends what pdf-lib gets wrong in a PDF it decrypted (loadPdf with a password, or one only an
 * owner password restricts, opened with none or with ""):
 * - literal strings it decrypted (escapeDecryptedStrings);
 * - the trailer's /Info and /ID, lost when the file keeps its trailer in a cross-reference stream
 *   (pdf-lib decrypts that stream too, which is never encrypted, and can't read it then);
 * - XMP streams the file leaves unencrypted (EncryptMetadata false, or a packet that starts
 *   "<?xpacket " in the clear), which pdf-lib turns into noise by decrypting them, while PDFBox, which
 *   the app reads PDFs with, leaves them as they are (SecurityHandler.decryptStream).
 * The last two read the file's own bytes again, without decrypting, only when there is something to
 * mend. pdf-lib's context says whether it decrypted the PDF (isDecrypted, false for a PDF read as it is).
 */
async function mendDecrypted(doc, bytes, tick) {
  const ctx = doc.context;
  if (ctx.isDecrypted !== true) return;
  await escapeDecryptedStrings(ctx, tick);
  const metadata = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && resolve(ctx, obj.dict.get(N('Type'))) === N('Metadata')) metadata.push([ref, obj]);
  }
  const trailer = ctx.trailerInfo;
  if (!metadata.length && trailer.Info && trailer.ID) return;
  let raw;
  try {
    raw = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    return;
  }
  const rawCtx = raw.context;
  const rawTrailer = rawCtx.trailerInfo;
  if (!rawTrailer.Encrypt) return;
  // A reference names the same object in both readings; a direct value of a cross-reference
  // stream's dictionary was never encrypted.
  if (!trailer.Info && rawTrailer.Info) {
    const info = rawTrailer.Info;
    if (info instanceof PDFRef) {
      if (dictOf(ctx.lookup(info))) trailer.Info = info;
    } else if (info instanceof PDFDict) {
      trailer.Info = ctx.register(ctx.obj(Object.fromEntries(info.entries().map(([k, v]) => [k.decodeText(), v]))));
    }
  }
  if (!trailer.ID && rawTrailer.ID) {
    const id = resolve(rawCtx, rawTrailer.ID);
    if (id instanceof PDFArray) trailer.ID = ctx.obj(id.asArray().map((v) => resolve(rawCtx, v)).filter((v) => v !== undefined));
  }
  const encrypt = dictOf(resolve(rawCtx, rawTrailer.Encrypt));
  const flag = encrypt ? resolve(rawCtx, encrypt.get(N('EncryptMetadata'))) : undefined;
  const encryptsMetadata = !(flag instanceof PDFBool && !flag.asBoolean());
  for (const [ref, stream] of metadata) {
    const plain = rawCtx.lookup(ref);
    if (!(plain instanceof PDFRawStream)) continue;
    if (encryptsMetadata && !startsWithAscii(plain.contents, '<?xpacket ')) continue;
    ctx.assign(ref, PDFRawStream.of(stream.dict, plain.contents));
  }
}

/** How deep a form's fields are followed. */
const MAX_FIELD_DEPTH = 64;

/** How far before a signed revision's end its end of file mark is looked for. */
const EOF_TAIL = 1024;

/** Kotlin's isWhitespace of a Latin-1 character, or U+0000. */
const isTailSpace = (b) => (b >= 0x09 && b <= 0x0d) || (b >= 0x1c && b <= 0x20) || b === 0xa0 || b === 0x00;

/** Whether the bytes of `bytes` before `end` end with an end of file mark, but for line breaks and the like. */
function endsWithEof(bytes, end) {
  let at = end;
  const stop = end - Math.min(end, EOF_TAIL);
  while (at > stop && isTailSpace(bytes[at - 1])) at--;
  return at - 5 >= stop && startsWithAscii(bytes.subarray(at - 5, at), '%%EOF');
}

/**
 * Whether `value`'s /ByteRange fits `bytes` as signing left it: all of a revision, from the start to
 * an end of file mark, but the /Contents string between. Saved anew, a PDF keeps the value, but no
 * longer the signature: its bytes have moved.
 */
function fits(ctx, value, bytes) {
  const range = resolve(ctx, value.get(N('ByteRange')));
  if (!(range instanceof PDFArray) || range.size() !== 4) return false;
  const numbers = [];
  for (let i = 0; i < 4; i++) {
    const n = resolve(ctx, range.get(i));
    if (!(n instanceof PDFNumber)) return false;
    numbers.push(Math.trunc(n.asNumber()));
  }
  const [start, gap, after, last] = numbers;
  if (start !== 0 || gap < 1 || after <= gap || last < 0 || after > bytes.length || last > bytes.length - after) return false;
  return bytes[gap] === 0x3c && bytes[after - 1] === 0x3e && endsWithEof(bytes, after + last);
}

/**
 * Whether `doc`, read from `bytes`, has a digital signature that still holds there (PageMark's
 * signatures): a signature field's value, or one of the catalog's /Perms (a certification, usage
 * rights), with a /ByteRange that fits the file.
 */
export function isSigned(doc, bytes) {
  const ctx = doc.context;
  const found = [];
  const seen = new Set();
  const take = (value) => {
    const dict = dictOf(value);
    if (dict && dict.has(N('ByteRange')) && !seen.has(dict)) {
      seen.add(dict);
      found.push(dict);
    }
  };
  const walk = (fields, depth) => {
    if (!(fields instanceof PDFArray) || depth > MAX_FIELD_DEPTH) return;
    for (let i = 0; i < fields.size(); i++) {
      const field = dictOf(resolve(ctx, fields.get(i)));
      if (!field || seen.has(field)) continue;
      seen.add(field);
      take(resolve(ctx, field.get(N('V'))));
      walk(resolve(ctx, field.get(N('Kids'))), depth + 1);
    }
  };
  const catalog = doc.catalog;
  const form = dictOf(resolve(ctx, catalog.get(N('AcroForm'))));
  if (form) walk(resolve(ctx, form.get(N('Fields'))), 0);
  const perms = dictOf(resolve(ctx, catalog.get(N('Perms'))));
  if (perms) for (const key of perms.keys()) take(resolve(ctx, perms.get(key)));
  return found.some((value) => fits(ctx, value, bytes));
}

/**
 * The PDF version as PDFBox gives it: the header's, or from 1.4 on the catalog's /Version when that
 * is higher, with one decimal ("1.7", "2.0").
 */
function versionOf(doc) {
  const header = parseFloat(doc.context.header.getVersionString());
  let version = Number.isFinite(header) ? Math.fround(header) : Math.fround(1.7);
  if (version >= Math.fround(1.4)) {
    const v = resolve(doc.context, doc.catalog.get(N('Version')));
    let text = null;
    if (v instanceof PDFName) text = v.decodeText();
    else if (v instanceof PDFString || v instanceof PDFHexString) text = v.decodeText();
    const catalog = text == null ? -1 : javaFloat(text);
    version = Number.isNaN(catalog) ? NaN : Math.max(catalog, version);
  }
  if (Number.isNaN(version)) return 'NaN';
  if (!Number.isFinite(version)) return version > 0 ? 'Infinity' : '-Infinity';
  return version.toFixed(1);
}

/** Java's Float.parseFloat for the forms a version is written in; -1 for what it can't read. */
function javaFloat(text) {
  const s = text.replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');
  if (/^[+-]?NaN$/.test(s)) return NaN;
  if (/^[+-]?Infinity$/.test(s)) return s.startsWith('-') ? -Infinity : Infinity;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?[fFdD]?$/.test(s)) return -1;
  return Math.fround(parseFloat(s.replace(/[fFdD]$/, '')));
}

/** A date entry: { millis, raw } (millis null when it can't be read as a date), or null when there is none. */
function dateOf(raw, zone) {
  if (raw == null) return null;
  return { millis: parsePdfDate(raw, zone), raw: cutInfoText(raw, MAX_SHOWN_RAW_DATE) };
}

/** Lets the page paint now and then during long work, and stops when cancelled. */
function ticker(signal) {
  let last = Date.now();
  return async () => {
    checkCancelled(signal);
    if (Date.now() - last > 25) {
      await new Promise((r) => setTimeout(r, 0));
      last = Date.now();
      checkCancelled(signal);
    }
  };
}

/**
 * What a PDF says of itself, for the Document info screen (DocumentInfo.read and documentDetails).
 *
 * Each of the title, author, subject, keywords, creator, producer and the two dates is /Info's when it
 * has one (an empty one counts as none), else the XMP packet's; a packet that can't be read counts as
 * none. The four fields are cleaned (cleanInfoText) and cut to MAX_FIELD characters, '' when the PDF
 * has none, and `cut` names those that were longer; the creator and producer are cut to
 * MAX_SHOWN_APP. A date is `{ millis, raw }`: the moment it names (parsePdfDate, in `options.zone`),
 * or null when it can't be read as one, and the text as the PDF has it, cut to MAX_SHOWN_RAW_DATE.
 * `signed` tells whether a digital signature in it still holds; `pageCount` counts the pages as
 * viewers find them. The PDF is read as it is (Usugami's mark left on).
 *
 * @param {{ name?: string, bytes: Uint8Array, password?: string }} input
 * @param {{ zone?: number }} [options] zone: minutes east of UTC for dates without an offset (the device's time zone when not given)
 * @param {{ signal?: AbortSignal }} [hooks]
 * @returns {Promise<{ fields: { title: string, author: string, subject: string, keywords: string },
 *   cut: string[], created: { millis: number|null, raw: string } | null,
 *   modified: { millis: number|null, raw: string } | null, creator: string|null, producer: string|null,
 *   version: string, sizeBytes: number, signed: boolean, pageCount: number }>}
 */
export async function readDocumentInfo(input, options = {}, hooks = {}) {
  const { signal } = hooks;
  const zone = options?.zone;
  checkCancelled(signal);
  const bytes = input.bytes;
  const doc = await loadPdf(bytes, { password: input.password, unmark: false });
  checkCancelled(signal);
  try {
    await mendDecrypted(doc, bytes, ticker(signal));
    checkCancelled(signal);
    const pageCount = viewerPages(doc).length;
    const ctx = doc.context;
    const info = infoDict(ctx);
    // Read only when /Info lacks something.
    let xmp;
    const fromXmp = async (key) => {
      if (xmp === undefined) xmp = await xmpOf(doc, signal);
      return xmp ? xmp[key] : null;
    };
    const value = async (key, xmpKey) => (info ? entryText(resolve(ctx, info.get(N(key)))) : null) ?? fromXmp(xmpKey);
    const texts = {};
    for (const field of INFO_FIELDS) texts[field] = await value(INFO_KEYS[field], field);
    const created = dateOf(await value('CreationDate', 'created'), zone);
    const modified = dateOf(await value('ModDate', 'modified'), zone);
    const creator = await value('Creator', 'creatorTool');
    const producer = await value('Producer', 'producer');
    checkCancelled(signal);
    return {
      fields: Object.fromEntries(INFO_FIELDS.map((f) => [f, cutInfoText(texts[f] ?? '')])),
      cut: INFO_FIELDS.filter((f) => (texts[f]?.length ?? 0) > MAX_FIELD),
      created,
      modified,
      creator: creator == null ? null : cutInfoText(creator, MAX_SHOWN_APP),
      producer: producer == null ? null : cutInfoText(producer, MAX_SHOWN_APP),
      version: versionOf(doc),
      sizeBytes: bytes.length,
      signed: isSigned(doc, bytes),
      pageCount,
    };
  } catch (e) {
    if (e instanceof UserError || e instanceof CancelledError || e instanceof PasswordError) throw e;
    throw new UserError('pdf_import_failed');
  }
}

/**
 * Sets `texts` in the trailer's /Info, made when there is none (or it isn't a dictionary) and a text
 * isn't empty; "" removes the field, and an /Info left empty is taken out.
 */
function setTexts(ctx, texts) {
  const fields = INFO_FIELDS.filter((f) => f in texts);
  if (!fields.length) return;
  let info = infoDict(ctx);
  if (!info) {
    if (fields.every((f) => texts[f] === '')) return;
    info = ctx.obj({});
    ctx.trailerInfo.Info = ctx.register(info);
  }
  for (const field of fields) {
    const key = N(INFO_KEYS[field]);
    if (texts[field] === '') info.delete(key);
    else info.set(key, pdfText(texts[field]));
  }
  if (!info.keys().length) delete ctx.trailerInfo.Info;
}

/**
 * Writes `texts` into the catalog's XMP packet, in a new stream not compressed (as XMP is meant to be
 * kept), and returns false; a packet that can't be read is removed, and true returned. A catalog
 * without an XMP stream is left as it is.
 */
async function patchXmp(doc, texts, signal) {
  const ctx = doc.context;
  const catalog = doc.catalog;
  if (!(resolve(ctx, catalog.get(N('Metadata'))) instanceof PDFStream)) return false;
  const packet = await packetOf(ctx, catalog, signal);
  const patched = packet && xmpWithTexts(packet, texts);
  if (!patched) {
    catalog.delete(N('Metadata'));
    return true;
  }
  catalog.set(N('Metadata'), ctx.register(ctx.stream(patched, { Type: 'Metadata', Subtype: 'XML' })));
  return false;
}

/** How many objects Remove all info visits between two checks for Cancel. */
const CHECK_EVERY = 1000;

/** Removes from `dict` the entries that say how and with what it was made. */
function strip(ctx, dict) {
  if (resolve(ctx, dict.get(N('Metadata'))) instanceof PDFStream) dict.delete(N('Metadata'));
  dict.delete(N('PieceInfo'));
  dict.delete(N('CreatorInfo'));
  if (resolve(ctx, dict.get(N('Type'))) === N('Page') || resolve(ctx, dict.get(N('Subtype'))) === N('Form')) dict.delete(N('LastModified'));
}

/**
 * Takes out of `doc` everything Remove all info removes but the texts: /Info, the catalog's
 * /SpiderInfo, and in every dictionary reachable from the trailer (streams' included) an XMP
 * /Metadata stream, /PieceInfo, /CreatorInfo, and a page's or form XObject's /LastModified; the /ID
 * becomes a random one. Each object is visited once, without recursion, however deep the PDF.
 */
async function removeAll(doc, tick) {
  const ctx = doc.context;
  delete ctx.trailerInfo.Info;
  dictOf(resolve(ctx, ctx.trailerInfo.Root))?.delete(N('SpiderInfo'));
  const seen = new Set();
  const pending = [];
  const push = (value) => {
    const item = resolve(ctx, value);
    const target = item instanceof PDFStream ? item.dict : item;
    if ((target instanceof PDFDict || target instanceof PDFArray) && !seen.has(target)) {
      seen.add(target);
      pending.push(target);
    }
  };
  push(ctx.trailerInfo.Root);
  push(ctx.trailerInfo.ID);
  let visited = 0;
  while (pending.length) {
    if (++visited % CHECK_EVERY === 0) await tick();
    const item = pending.pop();
    if (item instanceof PDFDict) {
      strip(ctx, item);
      for (const [, v] of item.entries()) push(v);
    } else {
      for (let i = 0; i < item.size(); i++) push(item.get(i));
    }
  }
  ctx.trailerInfo.ID = randomId(ctx);
}

/**
 * Changes `doc` in memory as `change` says, and returns whether an XMP packet that couldn't be read
 * was dropped (DocumentInfo.apply).
 *
 * Without removeAll, only the fields in `texts` change, in /Info and in the catalog's XMP packet
 * (patched, so everything else in it stays): a text sets its field, "" removes it. A PDF without XMP
 * gets none; a packet that can't be read is removed. Nothing else is touched (the producer, the
 * creator, the dates and the trailer's /ID stay as they are), but a PDF without a usable /ID gets a
 * random one. With removeAll, /Info, the catalog's /SpiderInfo and, wherever they are in the PDF,
 * every XMP /Metadata stream, /PieceInfo and /CreatorInfo go, with the /LastModified date of pages
 * and form XObjects; the /ID is replaced by a random one. The texts that aren't empty are then the
 * PDF's only info, in a new /Info.
 */
async function applyChange(doc, change, tick, signal) {
  const ctx = doc.context;
  if (change.removeAll) {
    await removeAll(doc, tick);
    setTexts(ctx, Object.fromEntries(Object.entries(change.texts).filter(([, t]) => t !== '')));
    return false;
  }
  if (!hasId(ctx)) ctx.trailerInfo.ID = randomId(ctx);
  if (!Object.keys(change.texts).length) return false;
  setTexts(ctx, change.texts);
  return patchXmp(doc, change.texts, signal);
}

/**
 * `doc` saved as it is. Not with savePdf: that names Usugami the producer, and Document info changes
 * nothing it isn't asked to. No object streams, as PDFBox (the app's) writes none: the PDF keeps its
 * version, and a PDF/A-1 file, whose XMP says so, stays one.
 *
 * pdf-lib's save() starts by inflating the catalog's whole XMP stream, to see whether the PDF is
 * PDF/A-1 and choose whether to write object streams (chosen here): a packet that inflates to
 * gigabytes, kept when no field changes, would fill memory there. The catalog's /Metadata is taken
 * out while save() starts (it reads the packet before it first waits) and put back before anything
 * is written; a test checks that the packet is in the PDF saved.
 */
async function savePlain(doc) {
  const catalog = doc.catalog;
  const metadata = catalog.get(N('Metadata'));
  if (metadata !== undefined) catalog.delete(N('Metadata'));
  let saving;
  try {
    saving = doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  } finally {
    if (metadata !== undefined) catalog.set(N('Metadata'), metadata);
  }
  return saving;
}

/** The four fields of `texts` that are given, as strings; anything else is left out. */
function givenTexts(texts) {
  const out = {};
  if (!texts) return out;
  const get = texts instanceof Map ? (f) => texts.get(f) : (f) => texts[f];
  for (const field of INFO_FIELDS) {
    const v = get(field);
    if (v != null) out[field] = String(v);
  }
  return out;
}

/**
 * The name Document info's PDF gets unless another is typed (no extension), after `input`'s name:
 * "Report.pdf" gives "Report_info" (the app's defaultName, "_info"; "Usugami_info" without a name).
 * @param {{ name?: string }} [input]
 */
export function defaultInfoName(input) {
  const base = input?.name ? baseName(input.name) : 'Usugami';
  return withSuffix(base, '_info', 'Usugami');
}

/**
 * Saves a PDF with its info changed (setDocumentInfo): only the fields in `options.texts` change, in
 * /Info and in its XMP packet ("" empties one); with `options.removeAll`, all the info a PDF keeps of
 * its making goes first, and the texts given that aren't empty are then its only info. See
 * applyChange above for exactly what changes. The PDF made has no password, its page tree mended
 * when damaged; nothing else in it changes, its producer and PDF version included.
 *
 * @param {{ name?: string, bytes: Uint8Array, password?: string }} input
 * @param {{ texts?: { title?: string, author?: string, subject?: string, keywords?: string } | Map<string, string>,
 *   removeAll?: boolean, name?: string }} [options] name: the file's name, made safe ("Document_info" when
 *   nothing is left of it); defaultInfoName(input) when not given
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [hooks]
 * @returns {Promise<{ name: string, bytes: Uint8Array, type: 'application/pdf', pageCount: number,
 *   droppedXmp: boolean, passwordRemoved?: true }>}
 */
export async function saveDocumentInfo(input, options = {}, hooks = {}) {
  const { onProgress, signal } = hooks;
  const change = { texts: givenTexts(options?.texts), removeAll: !!options?.removeAll };
  const name = (options?.name != null ? sanitizeName(options.name, 'Document_info') : defaultInfoName(input)) + '.pdf';
  checkCancelled(signal);
  onProgress?.(0, 3);
  const doc = await loadPdf(input.bytes, { password: input.password });
  checkCancelled(signal);
  const tick = ticker(signal);
  let droppedXmp;
  let pageCount;
  let bytes;
  try {
    await mendDecrypted(doc, input.bytes, tick);
    pageCount = viewerPages(doc).length;
    onProgress?.(1, 3);
    droppedXmp = await applyChange(doc, change, tick, signal);
    checkCancelled(signal);
    onProgress?.(2, 3);
    pruneUnreferenced(doc);
    bytes = await savePlain(doc);
  } catch (e) {
    if (e instanceof UserError || e instanceof CancelledError) throw e;
    throw new UserError('pdf_process_failed');
  }
  checkCancelled(signal);
  onProgress?.(3, 3);
  return {
    name,
    bytes,
    type: 'application/pdf',
    pageCount,
    droppedXmp,
    ...(input.password ? { passwordRemoved: true } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// For the screen

/** Java's String.equalsIgnoreCase, character by character. */
function equalsIgnoreCase(a, b) {
  if (a.length !== b.length) return false;
  const one = (c, f) => {
    const m = f(c);
    return m.length === 1 ? m : c;
  };
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    const ux = one(x, (c) => c.toUpperCase());
    const uy = one(y, (c) => c.toUpperCase());
    if (ux === uy) continue;
    if (one(ux, (c) => c.toLowerCase()) === one(uy, (c) => c.toLowerCase())) continue;
    return false;
  }
  return true;
}

/**
 * The apps "Made with" names: the creator and the producer that are set, one name when both say
 * the same (ignoring case). Two are shown with the app's `docinfo_made_with_both` ("{1} · {2}").
 * @param {string | null} creator
 * @param {string | null} producer
 * @returns {string[]}
 */
export function madeWithApps(creator, producer) {
  const apps = [creator, producer].filter((a) => a != null);
  return apps.length === 2 && equalsIgnoreCase(apps[0], apps[1]) ? apps.slice(0, 1) : apps;
}

/**
 * The form's rules (DocumentInfoState, without Android's saved state): what is typed, cleaned and
 * cut, counts only where it differs from what the PDF has (or, once Remove all info is chosen, from
 * ""); Remove all info empties the fields and keeps what was typed for its Undo; saving is possible
 * once the PDF's info is read and something differs.
 */
export class InfoForm {
  constructor() {
    /** What readDocumentInfo gave; null while it is being read. */
    this.details = null;
    this.typed = {};
    this.removing = false;
    this.beforeRemoving = {};
  }

  /** The PDF's info was read: what was typed before counts only where it still differs from it. */
  loaded(details) {
    this.details = details;
    this.typed = Object.fromEntries(Object.entries(this.typed).filter(([field, text]) => !this.isOriginal(field, text)));
  }

  /** What `field` shows: what was typed, else what the PDF has, or nothing once Remove all info is chosen. */
  shown(field) {
    return this.typed[field] ?? this.original(field);
  }

  /** `field` holds `text` now: kept cleaned and cut, or forgotten when that is what the PDF has. */
  setText(field, text) {
    if (!INFO_FIELDS.includes(field)) throw new Error(`Unknown field ${field}`);
    const value = cutInfoText(cleanInfoText(text));
    if (this.isOriginal(field, value)) delete this.typed[field];
    else this.typed[field] = value;
  }

  /** Whether Remove all info is chosen. */
  get removingAll() {
    return this.removing;
  }

  /** Remove all info chosen: the fields are emptied, what was typed kept for undoRemoveAll. Nothing is saved yet. */
  removeAll() {
    if (this.removing) return;
    this.beforeRemoving = { ...this.typed };
    this.removing = true;
    this.typed = {};
  }

  /** Takes Remove all info back: the fields as they were just before it, what was typed since forgotten. */
  undoRemoveAll() {
    if (!this.removing) return;
    this.removing = false;
    this.typed = this.beforeRemoving;
    this.beforeRemoving = {};
  }

  /** What was typed that differs, by field. */
  get texts() {
    return { ...this.typed };
  }

  /** Whether saving would change the PDF: once its info is read, a field typed or Remove all info chosen. */
  get changed() {
    return this.details != null && (this.removing || Object.keys(this.typed).length > 0);
  }

  /** Whether leaving would lose what was typed or Remove all info. */
  get hasUnsavedWork() {
    return this.removing || Object.keys(this.typed).length > 0;
  }

  /** The options for saveDocumentInfo ({ texts, removeAll }), or null while nothing differs. */
  change() {
    return this.changed ? { texts: { ...this.typed }, removeAll: this.removing } : null;
  }

  /** What `field` is compared with: the PDF's, or "" once Remove all info is chosen. */
  original(field) {
    return this.removing ? '' : this.details?.fields?.[field] ?? '';
  }

  /**
   * Whether `text` is what `field` shows unchanged, compared cleaned: a value cut where it ends in a
   * space would otherwise count as changed when typed in and put back.
   */
  isOriginal(field, text) {
    return text === cleanInfoText(this.original(field));
  }
}
