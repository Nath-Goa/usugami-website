// What Find text reads each glyph as, as the app reads it with PDFBox (PDFont.toUnicode and the
// text extraction around it), where pdf.js reads it otherwise.
//
// pdf.js and PDFBox read most text alike: a font's ToUnicode map first, then, for a composite font
// with a CMap of Chinese, Japanese or Korean (90ms-RKSJ-H, UniGB-UCS2-H...) or one of Adobe's
// character collections for them, the collection's table to Unicode, from the CMaps both carry
// (site/app/vendor/pdfjs/cmaps/, read here by cmaps.js). Where neither has the glyph, PDFBox reads
// it as nothing and leaves it out of the text, and the page is one whose text couldn't be read;
// pdf.js reads it as the character with its code, which is no letter of the page. pdf.js doesn't
// look in the CJK tables once a font has a ToUnicode map, where PDFBox reads the codes the map
// leaves out there. A composite TrueType font with neither (Identity-H, no ToUnicode) PDFBox reads
// through the font's own cmap, from the glyph back to the character, which pdf.js doesn't. Of a
// simple font, PDFBox reads a code its ToUnicode map gives nothing as nothing, pdf.js as the code's
// letter. pdf.js hands over each glyph's code and what it read it as, but not the font's maps:
// those are read here from the PDF itself (pdf-lib), and each font pdf.js draws with is matched to
// the font dictionary it was made from by what both know of it.
import {
  get, getDict, getName, resolve, items, streamBytes, inherited, nameOf, textOf,
  PDFDict, PDFArray, PDFStream, PDFName, PDFNumber,
} from './objects.js';
import { tokenize, Name, Str } from './content.js';
import { loadCMap } from './cmaps.js';

/** Adobe's character collections for Chinese, Japanese and Korean. */
const CJK_ORDERINGS = new Set(['GB1', 'CNS1', 'Japan1', 'Korea1']);

/** At most this many resource dictionaries, forms and appearances are looked through for a page's fonts. */
const MAX_VISITS = 4000;

/** A code PDF text strings give as one number, its bytes big-endian (as pdf.js's originalCharCode). */
function codeOf(bytes) {
  let code = 0;
  for (const b of bytes) code = code * 256 + b;
  return code;
}

/** Bytes as a CMap's destination string: UTF-16BE, or a single byte as a Latin-1 letter (PDFBox's createStringFromBytes). */
function textOfBytes(bytes) {
  if (bytes.length === 1) return String.fromCharCode(bytes[0]);
  let s = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  return s;
}

/**
 * A CMap stream a PDF carries (a ToUnicode map, or a composite font's own encoding), as far as
 * Find text needs it: { unicode(code) → string | undefined, empty(code) (whether it maps the code
 * to nothing), cid(code) → number | undefined, hasUnicode, name, ordering, uses, vertical }.
 * Damaged parts are skipped.
 */
export function parseCMap(bytes) {
  const singles = new Map();
  const ranges = [];
  const cids = new Map();
  const cidRanges = [];
  let name = null;
  let ordering = null;
  let uses = null;
  let vertical = false;
  const ops = tokenize(bytes);
  for (const { op, args } of ops) {
    if (op === 'endbfchar') {
      for (let i = 0; i + 1 < args.length; i += 2) {
        if (args[i] instanceof Str && args[i + 1] instanceof Str) singles.set(codeOf(args[i].bytes), textOfBytes(args[i + 1].bytes));
      }
    } else if (op === 'endbfrange') {
      for (let i = 0; i + 2 < args.length; i += 3) {
        const [lo, hi, dst] = args.slice(i, i + 3);
        if (!(lo instanceof Str) || !(hi instanceof Str)) continue;
        const low = codeOf(lo.bytes);
        const high = codeOf(hi.bytes);
        if (high < low) continue;
        if (dst instanceof Str && dst.bytes.length) {
          // PDFBox stops a range of a PDF's own CMap where its destination's last byte would run past
          // 255 (PDFBOX-4661, strict mode), except for a one-byte destination.
          const last = dst.bytes[dst.bytes.length - 1];
          const end = dst.bytes.length > 1 ? Math.min(high, low + (255 - last)) : high;
          ranges.push({ low, high: end, dst: dst.bytes });
        } else if (Array.isArray(dst)) {
          for (let k = 0; k < dst.length && low + k <= high; k++) {
            if (dst[k] instanceof Str) singles.set(low + k, textOfBytes(dst[k].bytes));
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
      const key = args[args.length - 2].name;
      const value = args[args.length - 1];
      if (key === 'CMapName' && value instanceof Name) name = value.name;
      // PDFBox reads /Ordering where it stands on its own, not inside a CIDSystemInfo << >>.
      if (key === 'Ordering' && value instanceof Str) ordering = String.fromCharCode(...value.bytes.subarray(0, 256));
      if (key === 'WMode' && value === 1) vertical = true;
    }
  }
  return {
    name,
    ordering,
    uses,
    vertical,
    hasUnicode: singles.size > 0 || ranges.length > 0,
    // Only a single code, or one of a range's list, can map to nothing: a range's destination can't be empty.
    empty: (code) => singles.get(code) === '',
    unicode(code) {
      if (singles.has(code)) return singles.get(code);
      for (const r of ranges) {
        if (code < r.low || code > r.high) continue;
        // The destination's last byte counts on, as PDFBox increments it.
        const dst = Uint8Array.from(r.dst);
        let carry = code - r.low;
        for (let k = dst.length - 1; k >= 0 && carry > 0; k--) {
          const v = dst[k] + carry;
          dst[k] = v & 255;
          carry = v >> 8;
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

/**
 * What decides how the app reads a font's glyphs, from its dictionary (pdf-lib), and what pdf.js
 * knows of it to tell it from the others of its page.
 */
export class FontFacts {
  constructor(ctx, dict) {
    this.ctx = ctx;
    this.dict = dict;
    const subtype = getName(dict, 'Subtype');
    this.composite = subtype === 'Type0';
    const descendant = this.composite ? items(ctx, get(dict, 'DescendantFonts')).find((d) => d instanceof PDFDict) ?? null : null;
    this.descendant = descendant;
    const own = descendant ?? dict;
    this.type = this.composite ? (descendant ? getName(descendant, 'Subtype') : null) : subtype;
    const descriptor = getDict(own, 'FontDescriptor');
    this.descriptor = descriptor;
    // The names pdf.js may give it: the descriptor's FontName, or the font's BaseFont.
    this.names = new Set();
    for (const value of [descriptor ? get(descriptor, 'FontName') : undefined, get(own, 'BaseFont'), get(dict, 'BaseFont')]) {
      const text = nameText(value);
      if (text) {
        this.names.add(text);
        this.names.add(normalizeFontName(text));
      }
    }
    // The ToUnicode map PDFBox reads: the font's own (a Type0 font's, not its descendant's).
    this.toUnicodeObject = get(dict, 'ToUnicode') ?? null;
    this.defaultWidth = this.composite ? (descendant && get(descendant, 'DW') instanceof PDFNumber ? get(descendant, 'DW').asNumber() : 1000) : null;
    // A composite font's encoding: a CMap PDF names (predefined) or one of its own.
    this.predefined = null;
    this.encodingStream = null;
    this.vertical = false;
    if (this.composite) {
      const encoding = get(dict, 'Encoding');
      if (encoding instanceof PDFName) {
        this.predefined = nameOf(encoding);
        this.vertical = /(^|-)V$/.test(this.predefined);
      } else if (encoding instanceof PDFStream) {
        this.encodingStream = encoding;
        const wmode = get(encoding.dict, 'WMode');
        if (wmode instanceof PDFNumber && wmode.asNumber() === 1) this.vertical = true;
      }
      const system = descendant ? getDict(descendant, 'CIDSystemInfo') : null;
      this.ordering = system && textOf(get(system, 'Registry')) === 'Adobe' ? textOf(get(system, 'Ordering')) : null;
      this.cjk = CJK_ORDERINGS.has(this.ordering);
    } else {
      this.ordering = null;
      this.cjk = false;
    }
    this.identity = this.predefined === 'Identity-H' || this.predefined === 'Identity-V';
    this.program = descriptor ? (get(descriptor, 'FontFile2') ?? get(descriptor, 'FontFile3')) : undefined;
    if (!(this.program instanceof PDFStream)) this.program = null;
    this.toUnicodeMap = undefined;
    this.encodingMap = undefined;
    this.glyphChars = undefined;
    // The CJK tables its glyphs are read by (see loadTables): undefined until read, null if they can't be.
    this.tables = undefined;
  }

  /**
   * The font's ToUnicode map as PDFBox reads it (PDFont), parsed once: { identity } where PDFBox
   * reads each code as the character with it, a parsed CMap, or null. Identity-H named as a
   * ToUnicode map, which isn't one, is an identity; so is a map without mappings that calls itself
   * an identity one (its name or ordering) or is a font's whose encoding is Identity-H or -V.
   */
  unicodeMap() {
    if (this.toUnicodeMap !== undefined) return this.toUnicodeMap;
    let map = null;
    const t = this.toUnicodeObject;
    if (t instanceof PDFName) {
      map = nameOf(t).startsWith('Identity-') ? { identity: true } : null;
    } else if (t instanceof PDFStream) {
      try {
        const parsed = parseCMap(streamBytes(t));
        const identity = !parsed.hasUnicode && ((parsed.name ?? '').includes('Identity') || (parsed.ordering ?? '').includes('Identity') || this.identity);
        map = identity ? { identity: true } : parsed;
      } catch {
        map = null;
      }
    }
    this.toUnicodeMap = map;
    return map;
  }

  /**
   * Whether pdf.js reads the font's glyphs by its ToUnicode map, and so not by the CJK tables: an
   * Identity one it is given by name, or one with mappings.
   */
  get pdfjsMap() {
    if (this.toUnicodeObject instanceof PDFName) return !!this.unicodeMap()?.identity;
    return !!this.unicodeMap()?.hasUnicode;
  }

  /**
   * Reads the CJK tables the app reads its glyphs by, once (PDFBox's cMapUCS2, for a font of one of
   * Adobe's Chinese, Japanese or Korean collections): its encoding's codes to CIDs (a named CMap,
   * Identity, or a CMap of the PDF's own and the named one it builds on) and its collection's CIDs
   * to Unicode (Adobe-Japan1-UCS2...). `load(name)` is cmaps.js' loadCMap. `tables` is then
   * { read(code) → string | undefined }, or null when they can't be read.
   */
  async loadTables(load) {
    if (this.tables !== undefined) return;
    this.tables = null;
    if (!this.composite || !this.cjk) return;
    const ucs2 = await load(`Adobe-${this.ordering}-UCS2`);
    if (!ucs2) return;
    const identity = { cid: (code) => code };
    let cid;
    if (this.identity) {
      cid = identity.cid;
    } else if (this.predefined) {
      const named = await load(this.predefined);
      if (!named) return;
      cid = named.cid;
    } else {
      const own = this.ownEncoding();
      if (!own) return;
      const base = !own.uses ? null : own.uses.startsWith('Identity-') ? identity : await load(own.uses);
      if (own.uses && !base) return;
      cid = (code) => own.cid(code) ?? base?.cid(code);
    }
    // A code its encoding doesn't map is CID 0, which the tables read as U+FFFD.
    this.tables = { read: (code) => ucs2.unicode(cid(code) ?? 0) };
  }

  /** The font's own encoding CMap (a stream), parsed once, or null. */
  ownEncoding() {
    if (this.encodingMap !== undefined) return this.encodingMap;
    let map = null;
    if (this.encodingStream) {
      try {
        map = parseCMap(streamBytes(this.encodingStream));
      } catch {
        map = null;
      }
    }
    this.encodingMap = map;
    return map;
  }

  /** Whether the code is read through a CJK CMap's or collection's table (PDFBox's cMapUCS2). */
  get throughCjkTables() {
    return (this.predefined !== null && !this.identity) || this.cjk;
  }

  /** Whether the font's codes are Unicode themselves (UniJIS-UCS2-H, UniGB-UTF16-H...). */
  get unicodeCodes() {
    return /^Uni/.test(encodingBase(this));
  }

  /** Whether reading its glyphs may need its font program's cmap (see readComposite). */
  get needsProgram() {
    return this.composite && this.type === 'CIDFontType2' && !!this.program && !this.throughCjkTables;
  }

  /**
   * Reads the embedded TrueType program's cmap, from each glyph back to a character, once (PDFBox's
   * PDFBOX-5324 reading). `fontkit` is the fontkit module.
   */
  loadProgram(fontkit) {
    if (this.glyphChars !== undefined || !this.needsProgram) return;
    this.glyphChars = null;
    try {
      const bytes = streamBytes(this.program);
      const font = fontkit.create(bytes);
      const cmap = font?._cmapProcessor;
      if (!cmap?.cmap || typeof cmap.codePointsForGlyph !== 'function') return;
      const count = font.numGlyphs ?? 0;
      this.glyphCount = count;
      const known = new Map();
      this.glyphChars = (gid) => {
        if (!(gid > 0 && gid < count)) return undefined;
        if (!known.has(gid)) {
          let char;
          try {
            // The first character the cmap gives the glyph, cut to 16 bits as PDFBox's (char) is.
            const points = cmap.codePointsForGlyph(gid);
            char = points?.length ? String.fromCharCode(points[0]) : undefined;
          } catch {
            char = undefined;
          }
          known.set(gid, char);
        }
        return known.get(gid);
      };
    } catch {
      this.glyphChars = null;
    }
  }

  /** The glyph number an embedded TrueType program draws `code` with (PDFCIDFontType2.codeToGID), or -1. */
  glyphOf(code) {
    let cid = code;
    if (!this.identity) {
      const own = this.ownEncoding();
      cid = own ? own.cid(code) : undefined;
      if (cid === undefined) return -1;
    }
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
      if (!table) return -1;
      return 2 * cid + 1 < table.length ? (table[2 * cid] << 8) | table[2 * cid + 1] : 0;
    }
    return cid < (this.glyphCount ?? 0) ? cid : 0;
  }
}

/**
 * How the app reads glyph `code` of a font with `facts`, given what pdf.js read it as
 * (`unicode`): a string (perhaps empty), or null for nothing (the glyph is left out of the text,
 * and its page couldn't all be read). Only for composite fonts. PDFBox reads the font's ToUnicode
 * map first, then, for a font of a CJK collection, the CJK tables (loadTables), then, for a
 * composite TrueType font, its program's cmap.
 */
export function readComposite(facts, code, unicode) {
  // What pdf.js reads a glyph as when it has no map for it (String.fromCharCode keeps 16 bits, as
  // the app's (char) code does).
  const own = String.fromCharCode(code);
  // pdf.js found it in the ToUnicode map, or in the CJK tables, as PDFBox does.
  if (unicode !== own) return unicode;
  const map = facts.unicodeMap();
  if (map?.identity) return own;
  if (map) {
    const value = map.unicode(code);
    // A map to nothing, which pdf.js reads as the code.
    if (value !== undefined) return value;
  }
  if (facts.throughCjkTables) {
    // Read through the tables, as the app reads it: the Latin letters and digits of a CJK encoding
    // (90ms-RKSJ-H's 0x31 is "1", as pdf.js read it), a code a ToUnicode map leaves out (pdf.js
    // doesn't look in the tables once a font has one, where the app does), or nothing.
    if (facts.tables) return facts.tables.read(code) ?? null;
    // The tables can't be read here (not loaded yet when offline). With a ToUnicode map, pdf.js
    // didn't look in them; with none, it did: the code is what it found, as far as can be told,
    // when it is the character itself (UniJIS-UCS2-H's codes are) or a Latin letter or digit.
    if (facts.pdfjsMap) return null;
    if (facts.unicodeCodes) return unicodeOfCode(code, encodingBase(facts)) === unicode ? unicode : null;
    return !facts.identity && code >= 0x20 && code <= 0x7E ? unicode : null;
  }
  if (facts.type === 'CIDFontType2') {
    // Not embedded, the app reads it with one of the phone's fonts: as some character, though not
    // the one shown. pdf.js's reading is no better and no worse.
    if (!facts.program) return unicode;
    if (!facts.glyphChars) return null;
    return facts.glyphChars(facts.glyphOf(code)) ?? null;
  }
  return null;
}

/**
 * The glyph names PDFBox's glyph list reads as control codes (the Adobe Glyph List's): those, with
 * uniXXXX and uXXXX, are the only names a glyph pdf.js reads as a control code can have and the
 * app still read.
 */
const CONTROL_NAMES = new Map([
  'STX', 'SOT', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'HT', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI', 'DLE',
  'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US',
].map((name, i) => [`control${name}`, String.fromCharCode(i + 1)]).concat([['controlDEL', '\u{7F}']]));

/**
 * What PDFBox's glyph list (GlyphList.toUnicode) reads a glyph named `name` as, where it reads it
 * as a control code, or a character named by its code (uniXXXX, uXXXX), its suffix (".alt") taken
 * off: a string, or null when this can't tell (no name, or one that is neither).
 */
export function glyphNameText(name) {
  if (typeof name !== 'string' || !name) return null;
  if (CONTROL_NAMES.has(name)) return CONTROL_NAMES.get(name);
  const dot = name.indexOf('.');
  if (dot > 0) return glyphNameText(name.slice(0, dot));
  const hex = name.length === 7 && name.startsWith('uni') ? name.slice(3) : name.length === 5 && name.startsWith('u') ? name.slice(1) : null;
  if (hex === null || !/^[0-9A-Fa-f]{4}$/.test(hex)) return null;
  const c = parseInt(hex, 16);
  // A surrogate: PDFBox leaves it out of a uniXXXX name (which reads as nothing) and gives up on a uXXXX one.
  if (c >= 0xD800 && c <= 0xDFFF) return name.length === 7 ? '' : null;
  return String.fromCharCode(c);
}

/** The glyph name pdf.js `font` (read with fontExtraProperties) gives `code`: its Differences', or its encoding's. */
function glyphNameOf(font, code) {
  const differences = font?.differences;
  let name;
  if (differences instanceof Map) name = differences.get(code);
  else if (differences && typeof differences === 'object') name = differences[code];
  if (!name && Array.isArray(font?.defaultEncoding)) name = font.defaultEncoding[code];
  return typeof name === 'string' ? name : null;
}

/**
 * How the app reads glyph `code` of a simple font (pdf.js's `font`, made from one of the
 * dictionaries `known`: their facts, perhaps none), which pdf.js read as `unicode`, the character
 * with its code or a control code: { unicode, unread }. PDFBox reads the font's ToUnicode map
 * first: a code it maps to nothing is nothing, where pdf.js reads it as the code's letter. A
 * control code that no map gives and no glyph name PDFBox knows names is read as that code, and
 * its page counts as unread (an old TeX font's "fi" at 12, a form feed); one named uni000C reads
 * as what the name says. Fonts that can't be told apart and would read it otherwise leave the
 * page unread.
 */
export function readSimple(font, known, code, unicode) {
  const nothing = known.map((facts) => {
    const map = facts.unicodeMap();
    return !!map && !map.identity && map.empty(code);
  });
  if (nothing.length && nothing.every(Boolean)) return { unicode: '', unread: false };
  if (nothing.some(Boolean)) return { unicode, unread: true };
  if (!(unicode.length === 1 && isISOControl(unicode.charCodeAt(0)))) return { unicode, unread: false };
  // A control code a map gives: meant, and pdf.js read what the map says.
  const mapped = known.some((facts) => {
    const map = facts.unicodeMap();
    return !!map && (map.identity || map.unicode(code) !== undefined);
  });
  if (mapped) return { unicode, unread: false };
  const named = glyphNameText(glyphNameOf(font, code));
  if (named !== null) return { unicode: named, unread: false };
  return { unicode, unread: true };
}

/**
 * The font dictionaries `node` (a page) may draw text with: its resources' fonts and those of the
 * forms it draws, of its annotations' appearances and of the form's default resources (for the
 * looks pdf.js makes of fields), each once.
 */
export function pageFontDicts(ctx, node) {
  const fonts = new Set();
  const seen = new Set();
  let visits = 0;
  const visit = (resources, depth) => {
    if (!(resources instanceof PDFDict) || seen.has(resources) || depth > 24 || ++visits > MAX_VISITS) return;
    seen.add(resources);
    const fontDict = getDict(resources, 'Font');
    if (fontDict) {
      for (const [, ref] of fontDict.entries()) {
        const font = resolve(ctx, ref);
        if (font instanceof PDFDict) fonts.add(font);
      }
    }
    const states = getDict(resources, 'ExtGState');
    if (states) {
      for (const [, ref] of states.entries()) {
        const state = resolve(ctx, ref);
        const pair = state instanceof PDFDict ? get(state, 'Font') : undefined;
        if (pair instanceof PDFArray && pair.size() > 0) {
          const font = resolve(ctx, pair.get(0));
          if (font instanceof PDFDict) fonts.add(font);
        }
      }
    }
    const xobjects = getDict(resources, 'XObject');
    if (xobjects) {
      for (const [, ref] of xobjects.entries()) {
        const x = resolve(ctx, ref);
        if (x instanceof PDFStream && getName(x.dict, 'Subtype') === 'Form') {
          // A form without resources of its own uses those it is drawn with.
          visit(getDict(x.dict, 'Resources') ?? resources, depth + 1);
        }
      }
    }
  };
  const pageResources = resolve(ctx, inherited(ctx, node, 'Resources'));
  visit(pageResources, 0);
  for (const annotation of items(ctx, get(node, 'Annots'))) {
    if (!(annotation instanceof PDFDict)) continue;
    const normal = getDict(annotation, 'AP') ? get(getDict(annotation, 'AP'), 'N') : undefined;
    const looks = normal instanceof PDFStream ? [normal] : normal instanceof PDFDict ? normal.entries().map(([, v]) => resolve(ctx, v)) : [];
    for (const look of looks) if (look instanceof PDFStream) visit(getDict(look.dict, 'Resources'), 1);
  }
  let form = null;
  try {
    form = getDict(resolve(ctx, ctx.trailerInfo.Root), 'AcroForm');
  } catch {
    form = null;
  }
  if (form) visit(getDict(form, 'DR'), 1);
  return [...fonts];
}

/**
 * The fonts of a document, for reading glyphs as the app does: `doc` is pdf-lib's reading of the
 * PDF pdf.js draws, `nodes` its page dictionaries in order.
 */
export class FontReader {
  constructor(doc, nodes) {
    this.ctx = doc.context;
    this.nodes = nodes;
    this.facts = new Map();
    this.fontkit = undefined;
  }

  /** The facts of a font dictionary, made once. */
  factsOf(dict) {
    let facts = this.facts.get(dict);
    if (!facts) {
      try {
        facts = new FontFacts(this.ctx, dict);
      } catch {
        facts = null;
      }
      this.facts.set(dict, facts);
    }
    return facts;
  }

  /**
   * The fonts of page `index`, matched to the pdf.js fonts `used` on it: a Map from each pdf.js
   * font object (read with fontExtraProperties) to the glyphs it drew there ({ code, unicode }), in;
   * out, a Map from each to the facts of the dictionaries it may have been made from (most likely
   * first), empty when none matches.
   */
  async forPage(index, used) {
    const node = this.nodes[index];
    const out = new Map();
    if (!node) return out;
    let dicts = [];
    try {
      dicts = pageFontDicts(this.ctx, node);
    } catch {
      dicts = [];
    }
    const candidates = dicts.map((d) => this.factsOf(d)).filter(Boolean);
    for (const [font, glyphs] of used) {
      const matches = matching(font, glyphs, candidates);
      if (matches.some((f) => f.needsProgram)) await this.#loadPrograms(matches);
      for (const facts of matches) if (facts.composite && facts.throughCjkTables) await facts.loadTables(this.loadCMap);
      out.set(font, matches);
    }
    return out;
  }

  /** How the CJK tables are read: cmaps.js' loadCMap, from the site. */
  loadCMap = loadCMap;

  async #loadPrograms(list) {
    if (this.fontkit === undefined) {
      try {
        this.fontkit = (await import('../../lib/fontkit.js')).default;
      } catch {
        this.fontkit = null;
      }
    }
    for (const facts of list) {
      if (this.fontkit) facts.loadProgram(this.fontkit);
      else if (facts.glyphChars === undefined) facts.glyphChars = null;
    }
  }
}

/** At most this many of a font's glyphs on a page are weighed to tell which dictionary it was made from. */
const SAMPLE = 256;

/**
 * The character a code of a CMap whose codes are Unicode stands for (UniJIS-UCS2-H's 6771 is 東,
 * UniJIS-UTF16-H's D842DFB7 is 𠮷), or undefined.
 */
function unicodeOfCode(code, encoding) {
  try {
    if (/-UTF32-/.test(encoding)) return String.fromCodePoint(code);
    if (/-UTF8-/.test(encoding)) {
      const bytes = [];
      for (let c = code; c > 0; c = Math.floor(c / 256)) bytes.unshift(c % 256);
      return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes.length ? bytes : [0]));
    }
    if (code > 0xFFFF) return String.fromCharCode(Math.floor(code / 0x10000), code % 0x10000);
    return String.fromCharCode(code);
  } catch {
    return undefined;
  }
}

/** The name of the CMap a composite font's codes are read by, its own one's base if it has one. */
const encodingBase = (facts) => facts.predefined ?? facts.ownEncoding()?.uses ?? '';

/** A reading that is not the code's own character (one found in a CJK table). */
const OTHER = Symbol('other');

/**
 * What pdf.js reads glyph `code` of a font with `facts` as, as far as can be told without the CJK
 * tables: a string, OTHER, or undefined (no telling).
 */
function expectedReading(facts, code) {
  const own = String.fromCharCode(code);
  const map = facts.unicodeMap();
  if (facts.pdfjsMap) {
    if (map.identity) return own;
    const value = map.unicode(code);
    return value === undefined || value === '' ? own : value;
  }
  if (facts.throughCjkTables) {
    if (facts.unicodeCodes) return unicodeOfCode(code, encodingBase(facts));
    // The Latin letters and digits of a CJK encoding read as themselves.
    return !facts.identity && code < 0x80 ? undefined : OTHER;
  }
  return own;
}

/** How many CIDs a composite font's W array gives widths for (as pdf.js counts its widths). */
function widthCount(ctx, descendant) {
  if (!descendant) return 0;
  const w = items(ctx, get(descendant, 'W'));
  let count = 0;
  for (let i = 0; i < w.length && count < 70000;) {
    const first = w[i];
    const next = w[i + 1];
    if (!(first instanceof PDFNumber)) {
      i++;
      continue;
    }
    if (next instanceof PDFArray) {
      count += next.size();
      i += 2;
    } else if (next instanceof PDFNumber && w[i + 2] instanceof PDFNumber) {
      count += Math.max(0, next.asNumber() - first.asNumber() + 1);
      i += 3;
    } else {
      i++;
    }
  }
  return count;
}

/**
 * The facts among `candidates` that pdf.js `font` was made from, best first: the same kind
 * (composite or not), then the same name, type, direction, default width and number of widths
 * count, and how well what pdf.js read its `glyphs` as agrees with what each would give. Several
 * are given when the best can't be told apart.
 */
function matching(font, glyphs, candidates) {
  if (!font || typeof font !== 'object') return [];
  const composite = !!font.composite;
  const sample = glyphs.slice(0, SAMPLE);
  const pdfjsWidths = composite && font.widths && typeof font.widths === 'object' ? Object.keys(font.widths).length : null;
  let best = [];
  let bestScore = -Infinity;
  let bestName = false;
  for (const facts of candidates) {
    if (facts.composite !== composite) continue;
    const named = typeof font.name === 'string' && (facts.names.has(font.name) || facts.names.has(normalizeFontName(font.name)));
    let score = named ? 4 : 0;
    if (font.type && facts.type === font.type) score += 2;
    if (composite) {
      if (!!font.vertical === facts.vertical) score += 1;
      if (typeof font.defaultWidth === 'number' && Math.abs(font.defaultWidth - facts.defaultWidth) < 1e-6) score += 1;
      if (pdfjsWidths !== null) {
        facts.widthCount ??= widthCount(facts.ctx, facts.descendant);
        if (facts.widthCount === pdfjsWidths) score += 1;
      }
      // Each glyph read as this font would have it read counts a little, each read otherwise
      // takes a little away: never as much as a name.
      let agree = 0;
      for (const g of sample) {
        const expected = expectedReading(facts, g.code);
        if (expected === undefined) continue;
        const own = String.fromCharCode(g.code);
        const same = expected === OTHER ? g.unicode !== own : g.unicode === expected;
        agree += same ? 1 : -1;
      }
      if (sample.length) score += agree / sample.length;
    }
    if (score > bestScore + 1e-9) {
      best = [facts];
      bestScore = score;
      bestName = named;
    } else if (Math.abs(score - bestScore) <= 1e-9) {
      best.push(facts);
    }
  }
  // A font of another name, and of another type too or not the only one so close, is not this one.
  return bestName || (bestScore >= 2 && best.length === 1) ? best : [];
}

/** Whether `unicode`, what a glyph reads as, is letters (the app's Redactor.readable). */
export function readable(unicode) {
  for (let i = 0; i < unicode.length; i++) {
    const c = unicode.charCodeAt(i);
    if (c === 0xFFFD) return false;
    if (isISOControl(c) && !isControlSpace(c)) return false;
  }
  return true;
}

/** Java's Character.isISOControl. */
export const isISOControl = (c) => c <= 0x1F || (c >= 0x7F && c <= 0x9F);

/** The control codes Java's Character.isWhitespace counts as white space: tab, line breaks and the separators. */
const isControlSpace = (c) => (c >= 0x09 && c <= 0x0D) || (c >= 0x1C && c <= 0x1F);

/**
 * Reads `glyphs` (pageGlyphs's, of one page) as the app does: each as the app reads it (its
 * `unicode` changed where that differs from pdf.js's), those it reads as nothing left out.
 * `fontsFor(used)` gives the facts of the page's fonts (FontReader.forPage), and is only called
 * when a glyph needs them: one pdf.js read as the character with its code (where it found no
 * mapping, or a simple font's ToUnicode map may give it nothing), or a simple font's at a control
 * code. Returns { glyphs, unread }: `unread` says whether a glyph on the page reads as no letters
 * (see readable; a simple font's glyph at a control code with no name for it is one, also one that
 * reads as white space; see readSimple).
 */
export async function readAsTheApp(glyphs, fontsFor) {
  const needs = (g) => {
    if (typeof g.code !== 'number') return false;
    if (g.unicode === String.fromCharCode(g.code)) return true;
    return !g.font?.composite && g.unicode.length === 1 && isISOControl(g.unicode.charCodeAt(0));
  };
  // The fonts whose dictionaries must be found, with all they drew on the page, to tell them apart.
  const asking = new Set();
  for (const g of glyphs) if (needs(g)) asking.add(g.font);
  const used = new Map([...asking].map((font) => [font, []]));
  for (const g of glyphs) if (typeof g.code === 'number') used.get(g.font)?.push({ code: g.code, unicode: g.unicode });
  const facts = used.size ? await fontsFor(used) : new Map();
  let unread = false;
  const out = [];
  for (const g of glyphs) {
    let unicode = g.unicode;
    if (needs(g)) {
      const known = facts.get(g.font) ?? [];
      if (g.font?.composite) {
        if (known.length) {
          // Of fonts that can't be told apart, any that leaves the glyph unread wins: the page
          // is then checked by hand rather than taken as read.
          const readings = known.map((f) => readComposite(f, g.code, g.unicode));
          unicode = readings.includes(null) ? null : readings[0];
        }
      } else {
        const read = readSimple(g.font, known, g.code, g.unicode);
        unicode = read.unicode;
        if (read.unread) unread = true;
      }
    }
    if (unicode === null) {
      unread = true;
      continue;
    }
    if (!readable(unicode)) unread = true;
    out.push(unicode === g.unicode ? g : { ...g, unicode, chars: Math.max(1, unicode.length) });
  }
  return { glyphs: out, unread };
}
