// What the app's text extraction (PDFBox's LegacyPDFStreamEngine.showGlyph) takes from a font: the
// width of its space (PDFont.getSpaceWidth), which says where a word ends where the PDF has no
// space; the height of its glyphs (computeFontHeight), which says what is on a line; and, for a
// composite font, what a glyph pdf.js has no Unicode for reads as (PDType0Font.toUnicode). pdf.js
// hands over neither a font's ToUnicode map nor its descriptor, so these are read from the PDF
// itself (pdf-lib), and each font pdf.js draws with is matched to the dictionary it was made from
// by its name and its widths.
import {
  get, getDict, getName, getNumber, resolve, items, streamBytes, inherited, nameOf, textOf, numbers,
  PDFDict, PDFArray, PDFStream, PDFName, PDFNumber,
} from '../redact/objects.js';
import { tokenize, Name, Str } from '../redact/content.js';

/**
 * The standard 14 fonts as PDFBox's AFM files have them: the space's width, the font's box, and
 * its CapHeight, Ascender and Descender (Symbol and ZapfDingbats have none of those three).
 */
const STANDARD_14 = {
  Courier: [600, [-23, -250, 715, 805], 562, 629, -157],
  'Courier-Bold': [600, [-113, -250, 749, 801], 562, 629, -157],
  'Courier-Oblique': [600, [-27, -250, 849, 805], 562, 629, -157],
  'Courier-BoldOblique': [600, [-57, -250, 869, 801], 562, 629, -157],
  Helvetica: [278, [-166, -225, 1000, 931], 718, 718, -207],
  'Helvetica-Bold': [278, [-170, -228, 1003, 962], 718, 718, -207],
  'Helvetica-Oblique': [278, [-170, -225, 1116, 931], 718, 718, -207],
  'Helvetica-BoldOblique': [278, [-174, -228, 1114, 962], 718, 718, -207],
  'Times-Roman': [250, [-168, -218, 1000, 898], 662, 683, -217],
  'Times-Bold': [250, [-168, -218, 1000, 935], 676, 683, -217],
  'Times-Italic': [250, [-169, -217, 1010, 883], 653, 683, -217],
  'Times-BoldItalic': [250, [-200, -218, 996, 921], 669, 683, -217],
  Symbol: [250, [-180, -293, 1090, 1010], 0, 0, 0],
  ZapfDingbats: [278, [-1, -143, 981, 820], 0, 0, 0],
};

/** The other names PDFBox gives the standard 14 fonts (Standard14Fonts). */
const STANDARD_NAMES = {
  CourierCourierNew: 'Courier', CourierNew: 'Courier', 'CourierNew,Italic': 'Courier-Oblique',
  'CourierNew,Bold': 'Courier-Bold', 'CourierNew,BoldItalic': 'Courier-BoldOblique',
  Arial: 'Helvetica', 'Arial,Italic': 'Helvetica-Oblique', 'Arial,Bold': 'Helvetica-Bold',
  'Arial,BoldItalic': 'Helvetica-BoldOblique', ArialMT: 'Helvetica', 'Arial-ItalicMT': 'Helvetica-Oblique',
  'Arial-BoldMT': 'Helvetica-Bold', 'Arial-BoldItalicMT': 'Helvetica-BoldOblique',
  TimesNewRoman: 'Times-Roman', 'TimesNewRoman,Italic': 'Times-Italic', 'TimesNewRoman,Bold': 'Times-Bold',
  'TimesNewRoman,BoldItalic': 'Times-BoldItalic', Times: 'Times-Roman', 'Times,Italic': 'Times-Italic',
  'Times,Bold': 'Times-Bold', 'Times,BoldItalic': 'Times-BoldItalic',
  'Symbol,Italic': 'Symbol', 'Symbol,Bold': 'Symbol', 'Symbol,BoldItalic': 'Symbol',
};

/** Adobe's character collections for Chinese, Japanese and Korean. */
const CJK_ORDERINGS = new Set(['GB1', 'CNS1', 'Japan1', 'Korea1']);

/** At most this many resource dictionaries and forms are looked through for a page's fonts. */
const MAX_VISITS = 4000;

/** At most this many of a font's widths are compared to tell which dictionary it was made from. */
const SAMPLE = 32;

/** A code as one number, its bytes big-endian (as pdf.js's originalCharCode). */
function codeOf(bytes) {
  let code = 0;
  for (const b of bytes) code = code * 256 + b;
  return code;
}

/** A CMap's destination as text: one byte as a Latin-1 letter, more as UTF-16BE (PDFBox's createStringFromBytes). */
function textOfBytes(bytes) {
  if (bytes.length === 1) return String.fromCharCode(bytes[0]);
  let s = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  return s;
}

/**
 * A CMap stream as PDFBox reads it: { unicode(code) → string | undefined (a ToUnicode map),
 * cid(code) → number | undefined (a composite font's own encoding), spaceCode (the last code mapped
 * to a space: CMap.getSpaceMapping), or -1, hasUnicode, name, uses }. Damaged parts are skipped.
 */
export function parseCMap(bytes) {
  const singles = new Map();
  const ranges = [];
  const cids = new Map();
  const cidRanges = [];
  let spaceCode = -1;
  let name = null;
  let uses = null;
  const single = (code, text) => {
    singles.set(code, text);
    if (text === ' ') spaceCode = code;
  };
  for (const { op, args } of tokenize(bytes)) {
    if (op === 'endbfchar') {
      for (let i = 0; i + 1 < args.length; i += 2) {
        if (args[i] instanceof Str && args[i + 1] instanceof Str) single(codeOf(args[i].bytes), textOfBytes(args[i + 1].bytes));
      }
    } else if (op === 'endbfrange') {
      for (let i = 0; i + 2 < args.length; i += 3) {
        const [lo, hi, dst] = args.slice(i, i + 3);
        if (!(lo instanceof Str) || !(hi instanceof Str)) continue;
        const low = codeOf(lo.bytes);
        const high = codeOf(hi.bytes);
        if (high < low) continue;
        if (dst instanceof Str && dst.bytes.length) {
          const d = dst.bytes;
          // PDFBox stops a range of a PDF's own CMap where its destination's last byte would run past
          // 255 (PDFBOX-4661), except for a one-byte destination, which goes round.
          const end = d.length > 1 ? Math.min(high, low + (255 - d[d.length - 1])) : high;
          ranges.push({ low, high: end, dst: d });
          let k = -1;
          if (d.length === 1) k = (0x20 - d[0] + 256) % 256;
          else if (d.length === 2 && d[0] === 0 && d[1] <= 0x20) k = 0x20 - d[1];
          if (k >= 0 && low + k <= end) spaceCode = low + k;
        } else if (Array.isArray(dst)) {
          for (let k = 0; k < dst.length && low + k <= high; k++) {
            if (dst[k] instanceof Str) single(low + k, textOfBytes(dst[k].bytes));
          }
        }
      }
    } else if (op === 'endcidchar') {
      for (let i = 0; i + 1 < args.length; i += 2) {
        if (args[i] instanceof Str && typeof args[i + 1] === 'number') cids.set(codeOf(args[i].bytes), args[i + 1]);
      }
    } else if (op === 'endcidrange') {
      for (let i = 0; i + 2 < args.length; i += 3) {
        const [lo, hi, cid] = args.slice(i, i + 3);
        if (lo instanceof Str && hi instanceof Str && typeof cid === 'number') cidRanges.push({ low: codeOf(lo.bytes), high: codeOf(hi.bytes), cid });
      }
    } else if (op === 'usecmap') {
      const last = args[args.length - 1];
      if (last instanceof Name) uses = last.name;
    } else if (op === 'def' && args.length >= 2 && args[args.length - 2] instanceof Name) {
      const value = args[args.length - 1];
      if (args[args.length - 2].name === 'CMapName' && value instanceof Name) name = value.name;
    }
  }
  return {
    name,
    uses,
    spaceCode,
    hasUnicode: singles.size > 0 || ranges.length > 0,
    unicode(code) {
      if (singles.has(code)) return singles.get(code);
      for (const r of ranges) {
        if (code < r.low || code > r.high) continue;
        // The destination counts on from its last byte, as PDFBox increments it.
        const dst = Uint8Array.from(r.dst);
        let carry = code - r.low;
        for (let k = dst.length - 1; k >= 0 && carry > 0; k--) {
          const v = dst[k] + carry;
          dst[k] = v & 255;
          carry = dst.length === 1 ? 0 : v >> 8;
        }
        return textOfBytes(dst);
      }
      return undefined;
    },
    cid(code) {
      if (cids.has(code)) return cids.get(code);
      for (const r of cidRanges) if (code >= r.low && code <= r.high) return r.cid + (code - r.low);
      return undefined;
    },
  };
}

/** A name or text string's text, or null. */
function nameText(obj) {
  if (obj instanceof PDFName) return nameOf(obj);
  return textOf(obj);
}

/** pdf.js's normalizeFontName: commas and underscores as hyphens, no white space. */
const normalizeFontName = (name) => name.replace(/[,_]/g, '-').replace(/\s/g, '');

/** A rectangle's numbers, lowest corner first (PDFBox's PDRectangle of an array), or null. */
function rectangle(ctx, array) {
  const r = numbers(ctx, array, 4);
  if (!r) return null;
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}

/** The first operator of a Type 3 glyph's procedure: { op, args }, or null. */
function firstOperator(stream) {
  try {
    const bytes = streamBytes(stream);
    if (!bytes?.length) return null;
    return tokenize(bytes)[0] ?? null;
  } catch {
    return null;
  }
}

/** The measures of one font dictionary, as the app's text extraction takes them. */
export class FontMeasures {
  constructor(ctx, dict) {
    this.ctx = ctx;
    this.dict = dict;
    const subtype = getName(dict, 'Subtype');
    this.composite = subtype === 'Type0';
    this.type3 = subtype === 'Type3';
    this.descendant = this.composite ? (items(ctx, get(dict, 'DescendantFonts')).find((d) => d instanceof PDFDict) ?? null) : null;
    const own = this.descendant ?? dict;
    this.type = this.composite ? (this.descendant ? getName(this.descendant, 'Subtype') : null) : subtype;
    this.descriptor = getDict(own, 'FontDescriptor');
    // The names pdf.js may give it: the descriptor's FontName, or the font's BaseFont.
    this.names = new Set();
    for (const value of [this.descriptor ? get(this.descriptor, 'FontName') : undefined, get(own, 'BaseFont'), get(dict, 'BaseFont')]) {
      const text = nameText(value);
      if (text) {
        this.names.add(text);
        this.names.add(normalizeFontName(text));
      }
    }
    const baseFont = nameText(get(dict, 'BaseFont'));
    const embedded = !!this.descriptor && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => get(this.descriptor, k) instanceof PDFStream);
    // PDFont reads a standard 14 font's AFM by its name (for a descriptor it lacks), and its widths
    // too when it isn't embedded (isStandard14).
    this.afm = !this.composite && baseFont ? STANDARD_14[STANDARD_NAMES[baseFont] ?? baseFont] ?? null : null;
    this.standard = this.afm && !embedded ? this.afm : null;
    // The program a glyph's width or Unicode may have to be read from: TrueType (or OpenType) only.
    const program = this.descriptor ? (get(this.descriptor, 'FontFile2') ?? get(this.descriptor, 'FontFile3')) : undefined;
    this.program = program instanceof PDFStream && (get(this.descriptor, 'FontFile2') === program || getName(program.dict, 'Subtype') === 'OpenType') ? program : null;
    this.trueType = this.type === 'TrueType' || this.type === 'CIDFontType2';
    // The ToUnicode map PDFBox reads: the font's own (a Type 0 font's, not its descendant's).
    this.toUnicodeObject = get(dict, 'ToUnicode');
    this.fontMatrix = (this.type3 && numbers(ctx, get(dict, 'FontMatrix'), 6)) || [0.001, 0, 0, 0.001, 0, 0];
    if (this.composite) {
      const dw = this.descendant ? get(this.descendant, 'DW') : undefined;
      this.defaultWidth = dw instanceof PDFNumber ? dw.asNumber() : 1000;
      this.cidWidths = this.#readW();
      const encoding = get(dict, 'Encoding');
      this.predefined = encoding instanceof PDFName ? nameOf(encoding) : null;
      this.encodingStream = encoding instanceof PDFStream ? encoding : null;
      this.identity = this.predefined === 'Identity-H' || this.predefined === 'Identity-V';
      const system = this.descendant ? getDict(this.descendant, 'CIDSystemInfo') : null;
      const cjk = !!system && textOf(get(system, 'Registry')) === 'Adobe' && CJK_ORDERINGS.has(textOf(get(system, 'Ordering')));
      // PDFBox reads such a font's codes through the collection's table to Unicode (cMapUCS2).
      this.throughCjkTables = (this.predefined !== null && !this.identity) || cjk;
    } else {
      const widths = get(dict, 'Widths');
      this.widths = widths instanceof PDFArray ? items(ctx, widths).map((w) => (w instanceof PDFNumber ? w.asNumber() : null)) : null;
      this.hasMissingWidth = get(dict, 'MissingWidth') !== undefined;
      this.firstChar = getNumber(dict, 'FirstChar', -1);
      this.lastChar = getNumber(dict, 'LastChar', -1);
      const encoding = get(dict, 'Encoding');
      this.differences = new Map();
      const differences = encoding instanceof PDFDict ? items(ctx, get(encoding, 'Differences')) : [];
      let code = 0;
      for (const item of differences) {
        if (item instanceof PDFNumber) code = item.asNumber();
        else if (item instanceof PDFName) this.differences.set(code++, nameOf(item));
      }
    }
    this.toUnicodeMap = undefined;
    this.ownEncodingMap = undefined;
    this.font = undefined;
    this.spaceWidth = undefined;
    this.height = undefined;
  }

  /** A composite font's W array: [{ start, end, width } or { start, values }], in order. */
  #readW() {
    const out = [];
    const w = this.descendant ? items(this.ctx, get(this.descendant, 'W')) : [];
    for (let i = 0; i < w.length;) {
      const first = w[i++];
      if (!(first instanceof PDFNumber)) continue;
      if (i >= w.length) break;
      const next = w[i++];
      if (next instanceof PDFArray) {
        out.push({ start: first.asNumber(), values: items(this.ctx, next).map((v) => (v instanceof PDFNumber ? v.asNumber() : undefined)) });
      } else {
        if (i >= w.length) break;
        const width = w[i++];
        if (next instanceof PDFNumber && width instanceof PDFNumber) out.push({ start: first.asNumber(), end: next.asNumber(), width: width.asNumber() });
      }
    }
    return out;
  }

  /** The width W gives a CID (the last it gives), or undefined. */
  #cidWidth(cid) {
    for (let i = this.cidWidths.length - 1; i >= 0; i--) {
      const e = this.cidWidths[i];
      if (e.values) {
        const v = e.values[cid - e.start];
        if (cid >= e.start && v !== undefined) return v;
      } else if (cid >= e.start && cid <= e.end) {
        return e.width;
      }
    }
    return undefined;
  }

  /** The ToUnicode map: a parsed CMap, { identity } for an Identity one, or null; parsed once. */
  unicodeMap() {
    if (this.toUnicodeMap !== undefined) return this.toUnicodeMap;
    let map = null;
    const t = this.toUnicodeObject;
    if (t instanceof PDFName) {
      // A CMap PDF names (Identity-H, which isn't one to Unicode): it maps no code to a space.
      map = { identity: nameOf(t).startsWith('Identity-'), spaceCode: -1, unicode: () => undefined };
    } else if (t instanceof PDFStream) {
      try {
        const parsed = parseCMap(streamBytes(t));
        const identity = !parsed.hasUnicode && ((parsed.name ?? '').startsWith('Identity-') || (parsed.uses ?? '').startsWith('Identity-'));
        map = identity ? { identity: true, spaceCode: parsed.spaceCode, unicode: () => undefined } : parsed;
      } catch {
        map = null;
      }
    }
    this.toUnicodeMap = map;
    return map;
  }

  /** The CID a composite font's code stands for (codeToCID), or undefined. */
  cidOf(code) {
    if (this.identity) return code;
    if (this.encodingStream) {
      if (this.ownEncodingMap === undefined) {
        try {
          this.ownEncodingMap = parseCMap(streamBytes(this.encodingStream));
        } catch {
          this.ownEncodingMap = null;
        }
      }
      const cid = this.ownEncodingMap?.cid(code);
      if (cid !== undefined) return cid;
      return (this.ownEncodingMap?.uses ?? '').startsWith('Identity-') ? code : undefined;
    }
    // A CMap of Chinese, Japanese or Korean by name: its space (code 32) is CID 1 in all four collections.
    return code === 0x20 ? 1 : undefined;
  }

  /** The width the dictionary gives `key` (a CID, or a simple font's code), or undefined: to match pdf.js's widths. */
  widthAt(key) {
    if (this.composite) return this.#cidWidth(key);
    if (!this.widths) return undefined;
    const i = key - this.firstChar;
    return i >= 0 && i < this.widths.length && this.widths[i] !== null ? this.widths[i] : undefined;
  }

  /** PDFont.getWidth: a code's width, in glyph units (NaN while the program it needs isn't read). */
  width(code) {
    if (this.composite) {
      const cid = this.cidOf(code);
      const w = cid === undefined ? undefined : this.#cidWidth(cid);
      return w ?? this.defaultWidth;
    }
    if (this.widths || this.hasMissingWidth) {
      const list = this.widths ?? [];
      const i = code - this.firstChar;
      if (list.length > 0 && code >= this.firstChar && code <= this.lastChar) {
        if (i < list.length) return list[i] ?? 0;
        if (this.type3) return 0;
      }
      if (this.descriptor) return getNumber(this.descriptor, 'MissingWidth', 0);
    }
    if (this.standard) return this.#standardWidth(code);
    return this.widthFromFont(code);
  }

  /** A standard 14 font's width of a space by its AFM (getStandard14Width), 0 for another glyph. */
  #standardWidth(code) {
    const name = this.differences?.get(code) ?? (code === 32 ? 'space' : code === 160 ? 'nbspace' : null);
    return name === 'space' || name === 'nbspace' ? this.standard[0] : 0;
  }

  /** PDFont.getWidthFromFont: a code's width as the font program has it (NaN while it isn't read). */
  widthFromFont(code) {
    if (this.type3) {
      // The width its glyph procedure sets with d0 or d1 (PDType3CharProc.getWidth).
      const name = this.differences.get(code);
      const procs = getDict(this.dict, 'CharProcs');
      const proc = name && procs ? get(procs, name) : undefined;
      if (!(proc instanceof PDFStream)) return 0;
      const first = firstOperator(proc);
      return first && (first.op === 'd0' || first.op === 'd1') && typeof first.args[0] === 'number' ? first.args[0] : 0;
    }
    if (this.standard) return this.#standardWidth(code);
    if (!this.trueType || !this.program) return 0;
    if (this.font === undefined) {
      this.wantsProgram = true;
      return NaN;
    }
    if (!this.font) return 0;
    const gid = this.composite ? this.glyphOf(code) : this.#simpleGlyphOf(code);
    return this.#advance(gid);
  }

  /** PDFont.getAverageFontWidth: the average of the widths given (above 0), in glyph units. */
  averageWidth() {
    if (this.composite) {
      let total = 0;
      let count = 0;
      for (const e of this.cidWidths) {
        if (e.values) {
          for (const v of e.values) if (v > 0) { total += v; count++; }
        } else if (e.width > 0 && e.end >= e.start) {
          total += e.width * (e.end - e.start + 1);
          count += e.end - e.start + 1;
        }
      }
      const average = count ? total / count : 0;
      return average > 0 ? average : this.defaultWidth;
    }
    const positive = (this.widths ?? []).filter((w) => w > 0);
    return positive.length ? positive.reduce((s, w) => s + w, 0) / positive.length : 0;
  }

  /** PDFont.getSpaceWidth, in glyph units. */
  #spaceGlyphWidth() {
    let width = -1;
    try {
      const map = this.unicodeMap();
      if (this.toUnicodeObject !== undefined && map) {
        if (map.spaceCode > -1) width = this.width(map.spaceCode);
      } else {
        width = this.width(32);
      }
      if (!(width > 0)) width = this.widthFromFont(32);
      if (!(width > 0)) width = this.averageWidth();
    } catch {
      width = 250;
    }
    return width;
  }

  /** The width of a space in text space, per unit of font size (showGlyph's spaceWidthText). */
  #textSpaceWidth() {
    const factor = this.type3 ? this.fontMatrix[0] : 1 / 1000;
    let space = this.#spaceGlyphWidth() * factor;
    if (space === 0) space = this.averageWidth() * factor * 0.8;
    if (space === 0) space = 1;
    return space;
  }

  /** The font's box, lowest corner first, as PDFont.getBoundingBox gives it; null where it can't be told. */
  #box() {
    if (this.type3) {
      const box = rectangle(this.ctx, get(this.dict, 'FontBBox')) ?? [0, 0, 0, 0];
      if (box.some((v) => v !== 0)) return box;
      // All nought: the union of its glyphs' boxes (as d1 gives them), with the origin.
      const procs = getDict(this.dict, 'CharProcs');
      for (const [, ref] of procs ? procs.entries() : []) {
        const proc = resolve(this.ctx, ref);
        const first = proc instanceof PDFStream ? firstOperator(proc) : null;
        if (first?.op !== 'd1' || first.args.length < 6 || !first.args.slice(2, 6).every((v) => typeof v === 'number')) continue;
        const [llx, lly, urx, ury] = first.args.slice(2, 6);
        box[0] = Math.min(box[0], llx, urx);
        box[1] = Math.min(box[1], lly, ury);
        box[2] = Math.max(box[2], llx, urx);
        box[3] = Math.max(box[3], lly, ury);
      }
      return box;
    }
    const own = this.descriptor ? rectangle(this.ctx, get(this.descriptor, 'FontBBox')) : null;
    if (own && own.some((v) => v !== 0)) return own;
    if (!this.descriptor && this.afm) return this.afm[1].slice();
    if (this.trueType && this.program && this.font === undefined) {
      this.wantsProgram = true;
      return null;
    }
    if (this.trueType && this.program && this.font) {
      try {
        const scale = 1000 / this.font.unitsPerEm;
        const { xMin, yMin, xMax, yMax } = this.font.head;
        const box = [xMin, yMin, xMax, yMax].map((v) => v * scale);
        if (box.every(Number.isFinite)) return box;
      } catch {
        // No head table to read.
      }
    }
    return null;
  }

  /** LegacyPDFStreamEngine.computeFontHeight: a glyph's height in text space, per unit of font size, or undefined. */
  #textHeight() {
    const box = this.#box();
    if (!box) return undefined;
    let lly = box[1];
    // Boxes of ClibPDF's, written as unsigned numbers (PDFBOX-2158).
    if (lly < -32768) lly = -(lly + 65536);
    let glyphHeight = (box[3] - lly) / 2;
    let cap = 0;
    let ascent = 0;
    let descent = 0;
    if (this.descriptor) {
      cap = Math.abs(getNumber(this.descriptor, 'CapHeight', 0));
      ascent = getNumber(this.descriptor, 'Ascent', 0);
      descent = getNumber(this.descriptor, 'Descent', 0);
    } else if (this.afm) {
      [, , cap, ascent, descent] = this.afm;
    }
    if (this.descriptor || this.afm) {
      // A box much too tall, where its CapHeight is right; or a CapHeight too, where its Ascent and
      // Descent are (PDFBOX-3464).
      if (cap !== 0 && (cap < glyphHeight || glyphHeight === 0)) glyphHeight = cap;
      if (cap > ascent && ascent > 0 && descent < 0 && ((ascent - descent) / 2 < glyphHeight || glyphHeight === 0)) glyphHeight = (ascent - descent) / 2;
    }
    if (this.type3) return glyphHeight * this.fontMatrix[3] + this.fontMatrix[5];
    return glyphHeight / 1000;
  }

  /** Works out `spaceWidth` and `height` once, reading the font program through `book` if they need it. */
  async prepare(book) {
    if (this.spaceWidth !== undefined) return;
    this.wantsProgram = false;
    let space = this.#textSpaceWidth();
    let height = this.#textHeight();
    if (this.wantsProgram && this.font === undefined) {
      await book.loadProgram(this);
      space = this.#textSpaceWidth();
      height = this.#textHeight();
    }
    this.spaceWidth = Number.isFinite(space) ? space : null;
    this.height = Number.isFinite(height) ? height : null;
  }

  /** Reads the TrueType program once, with `fontkit` (the module). */
  loadProgram(fontkit) {
    if (this.font !== undefined) return;
    this.font = null;
    if (!this.program || !fontkit) return;
    try {
      this.font = fontkit.create(streamBytes(this.program)) ?? null;
    } catch {
      this.font = null;
    }
  }

  /** The program's advance of a glyph, in thousandths of an em (TrueTypeFont.getAdvanceWidth). */
  #advance(gid) {
    try {
      const metrics = this.font.hmtx?.metrics;
      const count = metrics?.length ?? 0;
      const advance = count ? metrics.get(Math.min(Math.max(0, gid), count - 1)).advance : 250;
      return (advance * 1000) / (this.font.unitsPerEm || 1000);
    } catch {
      return 0;
    }
  }

  /** A simple TrueType font's glyph for a code: its letter through the program's cmap (as codeToGID mostly does). */
  #simpleGlyphOf(code) {
    try {
      const cmap = this.font._cmapProcessor;
      const name = this.differences.get(code);
      const char = name === 'space' || (!name && code === 32) ? 0x20 : code;
      return cmap.lookup(char) || cmap.lookup(0xF000 + code) || 0;
    } catch {
      return 0;
    }
  }

  /** The glyph an embedded composite TrueType program draws a code with (PDCIDFontType2.codeToGID). */
  glyphOf(code) {
    const cid = this.cidOf(code);
    if (cid === undefined) return 0;
    const map = this.descendant ? get(this.descendant, 'CIDToGIDMap') : undefined;
    if (map instanceof PDFStream) {
      if (this.cidToGid === undefined) {
        try {
          this.cidToGid = streamBytes(map);
        } catch {
          this.cidToGid = null;
        }
      }
      const table = this.cidToGid;
      return table && 2 * cid + 1 < table.length ? (table[2 * cid] << 8) | table[2 * cid + 1] : 0;
    }
    return cid < (this.font?.numGlyphs ?? 0) ? cid : 0;
  }

  /**
   * Whether a composite font's glyph read as `unicode` by pdf.js may read otherwise in the app: pdf.js
   * gives a code it has no Unicode for as the character with that code.
   */
  static coerced(code, unicode) {
    return unicode === String.fromCharCode(code);
  }

  /** Whether reading a composite font's coerced glyphs needs its program (see readGlyph). */
  get readsThroughProgram() {
    return this.composite && this.type === 'CIDFontType2' && !!this.program && !this.throughCjkTables;
  }

  /**
   * What the app reads a composite font's glyph `code` as (PDType0Font.toUnicode), given what pdf.js
   * read it as: a string, or null for nothing (PDFBox leaves such a glyph out of the text).
   */
  readGlyph(code, unicode) {
    if (!FontMeasures.coerced(code, unicode)) return unicode;
    const map = this.unicodeMap();
    // Identity-H as a ToUnicode map: PDFBox reads each code as the character with it.
    if (map?.identity) return unicode;
    const mapped = map?.unicode(code);
    if (mapped !== undefined) return mapped;
    // Through a Chinese, Japanese or Korean table pdf.js and PDFBox both have: as pdf.js read it.
    if (this.throughCjkTables) return unicode;
    if (this.type === 'CIDFontType2') {
      // Not embedded, PDFBox reads it through some font of the phone's: no better, no worse.
      if (!this.program) return unicode;
      // Through the program's cmap, from the glyph back to its character (PDFBOX-5324).
      if (!this.font) return null;
      try {
        const points = this.font._cmapProcessor?.codePointsForGlyph(this.glyphOf(code));
        // The first, cut to 16 bits as PDFBox's (char) is.
        return points?.length ? String.fromCharCode(points[0] & 0xFFFF) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * The font dictionaries a page's own content may draw text with: its resources' fonts and those of
 * the forms it draws, each once (not its annotations': their text isn't read).
 */
export function contentFontDicts(ctx, node) {
  const fonts = new Set();
  const seen = new Set();
  let visits = 0;
  const visit = (resources, depth) => {
    if (!(resources instanceof PDFDict) || seen.has(resources) || depth > 24 || ++visits > MAX_VISITS) return;
    seen.add(resources);
    const fontDict = getDict(resources, 'Font');
    for (const [, ref] of fontDict ? fontDict.entries() : []) {
      const font = resolve(ctx, ref);
      if (font instanceof PDFDict) fonts.add(font);
    }
    const states = getDict(resources, 'ExtGState');
    for (const [, ref] of states ? states.entries() : []) {
      const state = resolve(ctx, ref);
      const pair = state instanceof PDFDict ? get(state, 'Font') : undefined;
      const font = pair instanceof PDFArray && pair.size() > 0 ? resolve(ctx, pair.get(0)) : null;
      if (font instanceof PDFDict) fonts.add(font);
    }
    const xobjects = getDict(resources, 'XObject');
    for (const [, ref] of xobjects ? xobjects.entries() : []) {
      const x = resolve(ctx, ref);
      // A form without resources of its own uses those it is drawn with.
      if (x instanceof PDFStream && getName(x.dict, 'Subtype') === 'Form') visit(getDict(x.dict, 'Resources') ?? resources, depth + 1);
    }
  };
  visit(resolve(ctx, inherited(ctx, node, 'Resources')), 0);
  return [...fonts];
}

/**
 * How well `measures` agree with pdf.js `font` on their widths: +2 when all compared agree, less
 * the more disagree, 0 when none can be compared.
 */
function widthsAgreement(font, measures) {
  const widths = font.widths;
  if (!widths || typeof widths !== 'object') return 0;
  let agree = 0;
  let compared = 0;
  for (const key in widths) {
    const w = widths[key];
    if (typeof w !== 'number') continue;
    const own = measures.widthAt(Number(key));
    if (own === undefined) continue;
    compared++;
    if (Math.abs(own - w) <= 0.01 + 1e-4 * Math.abs(w)) agree++;
    if (compared >= SAMPLE) break;
  }
  if (!compared) return 0;
  return agree === compared ? 2 : -2 * ((compared - agree) / compared);
}

/**
 * The measures among `candidates` that pdf.js `font` (read with fontExtraProperties) was made from:
 * of its kind (composite, Type 3 or neither), its name, then the one whose widths agree best; a font
 * of no name of theirs only when one alone agrees on its widths. Null when none can be told.
 */
export function matchingFont(font, candidates) {
  if (!font || typeof font !== 'object') return null;
  const composite = !!font.composite;
  const type3 = !!font.isType3Font;
  const name = typeof font.name === 'string' ? font.name : null;
  let best = null;
  let bestScore = -Infinity;
  let ties = 0;
  for (const m of candidates) {
    if (m.composite !== composite || m.type3 !== type3) continue;
    const named = !!name && (m.names.has(name) || m.names.has(normalizeFontName(name)));
    let score = (named ? 10 : 0) + widthsAgreement(font, m);
    if (font.type && m.type === font.type) score += 1;
    if (composite && typeof font.defaultWidth === 'number' && Math.abs(font.defaultWidth - m.defaultWidth) < 1e-6) score += 0.5;
    if (score > bestScore + 1e-9) {
      best = m;
      bestScore = score;
      ties = 0;
    } else if (Math.abs(score - bestScore) <= 1e-9) {
      ties++;
    }
  }
  if (!best) return null;
  if (bestScore >= 10) return best;
  // No name of its own: its widths must agree, and no other font's as well.
  return bestScore >= 3 && ties === 0 ? best : null;
}

/**
 * The fonts of one document, measured as the app measures them. `open()` gives pdf-lib's reading
 * of the PDF pdf.js reads (only once a page with text needs it); a PDF pdf-lib can't read, or whose
 * pages it counts otherwise, has none, and its pages are read with the measures pdf.js gives.
 */
export class FontBook {
  constructor(open) {
    this.open = open;
    this.docState = null;
    this.measures = new Map();
    this.fontkit = undefined;
  }

  async #doc() {
    if (!this.docState) {
      this.docState = (async () => {
        try {
          const doc = await this.open();
          return { ctx: doc.context, nodes: doc.getPages().map((p) => p.node) };
        } catch {
          return null;
        }
      })();
    }
    return this.docState;
  }

  #measuresOf(ctx, dict) {
    if (!this.measures.has(dict)) {
      let m = null;
      try {
        m = new FontMeasures(ctx, dict);
      } catch {
        m = null;
      }
      this.measures.set(dict, m);
    }
    return this.measures.get(dict);
  }

  /**
   * The measures of the pdf.js `fonts` page `index` (of `count`, as pdf.js counts them) draws with:
   * a Map from each font matched to its measures, each with `spaceWidth` and `height` worked out.
   */
  async forPage(index, count, fonts) {
    const out = new Map();
    if (!fonts.length) return out;
    const doc = await this.#doc();
    if (!doc || doc.nodes.length !== count || !doc.nodes[index]) return out;
    let candidates;
    try {
      candidates = contentFontDicts(doc.ctx, doc.nodes[index]).map((d) => this.#measuresOf(doc.ctx, d)).filter(Boolean);
    } catch {
      return out;
    }
    for (const font of fonts) {
      const m = matchingFont(font, candidates);
      if (m) out.set(font, m);
    }
    for (const m of new Set(out.values())) {
      try {
        await m.prepare(this);
      } catch {
        m.spaceWidth = m.spaceWidth ?? null;
        m.height = m.height ?? null;
      }
    }
    return out;
  }

  /** Reads a font's TrueType program, loading fontkit the first time. */
  async loadProgram(measures) {
    if (this.fontkit === undefined) {
      try {
        this.fontkit = (await import('../../lib/fontkit.js')).default;
      } catch {
        this.fontkit = null;
      }
    }
    measures.loadProgram(this.fontkit);
  }
}
