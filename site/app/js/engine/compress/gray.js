// Compress PDF's Black and white (the app's PdfGray.kt): every colour a PDF draws turned into a
// shade of gray while text stays text and drawings stay drawings. No page is ever turned into a
// picture.
//
// Each page's content is read one operator at a time (ContentGray decides what each colour operator
// becomes), and so is everything it draws with: forms, tiling patterns, Type 3 glyphs, graphics
// states (transfer functions, a Type 3 font) and small pictures written inside the content. Then the
// colours outside content streams: annotations' appearances and colour arrays, the text colour of
// form fields (/DA), transparency groups (made DeviceGray) and page thumbnails (removed: they would
// show the old colours). Forms, patterns and glyphs are changed in place, so every reference to them
// sees the change; a page gets one new content stream, so a stream several pages share is never
// changed under another page. At the end, colour space resources nothing uses any more leave the
// file, but never from a dictionary that content left as it was, or content not read on purpose (a
// soft mask's group, an uncoloured pattern, a d1 glyph), may still use.
//
// What can't be read is left exactly as it was and its pages are reported: content that can't be
// read whole, a colour space that can't be read, an inline JPEG. Soft masks are left alone: they only
// give opacity, and their luminosity is the formula used here. ICC profiles are not read: an
// ICCBased space counts as gray, RGB or CMYK by its components.
//
// Pictures (gray-pictures.js) and shadings (gray-shadings.js) are turned gray in place as they are
// met, once each. Compress's own pass over pictures comes first: with Black and white it stores the
// pictures it makes smaller as gray JPEGs and names those that were in colour (turnedGray), a change
// once something draws them.
import { PDFObjectParser, PDFString } from '../../lib/pdf-lib.js';
import { zlibSync } from '../../lib/fflate.js';
import {
  GRAY, RGB, CMYK, ICC_CMYK, GrayMath, GrayPixels, CalGraySpace, CalRgbSpace, LabSpace, IndexedSpace, TintSpace,
  NoneSpace, PatternSpace, UnknownSpace, readable, pdfNumber,
} from './gray-math.js';
import {
  ContentParser, ContentGray, ContentError, numbersOf, lastName, firstName, endsEarly, mayEndEarly,
} from './gray-content.js';
import { makeFunction } from './gray-functions.js';
import { GrayShadings, CHANGED, LEFT } from './gray-shadings.js';
import { GrayPictures, grayIndexed } from './gray-pictures.js';
import { filtersOf, decodeAll } from './filters.js';
import {
  N, resolve, get, getAny, intOf, boolOf, floats, item, stringBytes, filterNames, decodeSync, decodeBytesSync,
  replaceData, dictOf, nameOf, numberOf, PDFName, PDFArray, PDFDict, PDFStream, PDFNumber,
} from './gray-objects.js';

const MAX_DEPTH = 32;
const MAX_SPACE_DEPTH = 8;
const MAX_PROTECT_DEPTH = 8;
const MAX_FIELD_DEPTH = 64;
const GRAY_PATTERN = 'UsugamiGrayPattern';
const MAX_INLINE_PIXELS = 16_000_000;

/** The most a content stream may inflate to before it counts as one that can't be read. */
const MAX_CONTENT_BYTES = 1 << 27;

const INLINE_DEVICE_NAMES = new Set(['G', 'RGB', 'CMYK', 'DeviceGray', 'DeviceRGB', 'DeviceCMYK', 'I', 'Indexed', 'Pattern']);
const INLINE_BITS = [1, 2, 4, 8];
const LOSSLESS_FILTERS = new Set(['AHx', 'ASCIIHexDecode', 'A85', 'ASCII85Decode', 'LZW', 'LZWDecode', 'Fl', 'FlateDecode', 'RL', 'RunLengthDecode']);

/** Inline image entries the gray picture doesn't keep: its bits, space, decode, filters and lengths are new. */
const INLINE_REPLACED = new Set(['BPC', 'BitsPerComponent', 'CS', 'ColorSpace', 'D', 'Decode', 'DP', 'DecodeParms', 'F', 'Filter', 'L', 'Length', 'DL', 'IM', 'ImageMask']);

/** A glyph that starts with d1: its colours are ignored by viewers, so it is left as it is. */
const LEFT_ON_PURPOSE = { changed: false, failed: false, onPurpose: true };

const isCancel = (e) => e?.name === 'CancelledError';
const ascii = (text) => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
};

/** The resources a content stream reads names from (`dict`, null when none) and the dictionary they are (or would be) the /Resources of. */
class Res {
  constructor(dict, owner) {
    this.dict = dict ?? null;
    this.owner = owner ?? null;
  }
}

/** The colour state of a /ColorSpace resource dictionary, for prune(). */
class SpaceUse {
  constructor() {
    /** Read by a content stream: only those are pruned. */
    this.met = false;
    /** Content that uses it was left in colour, so every name stays. */
    this.failed = false;
    /** A stream not read on purpose may use it. */
    this.neverPrune = false;
    /** The names still used by what was left as it was. */
    this.kept = new Set();
  }
}

/**
 * What Black and white did to a PDF: `changed`, some colour that shows was turned gray;
 * `colorPages`, the pages (zero-based, in order) that draw something it couldn't turn gray.
 * @typedef {{ changed: boolean, colorPages: number[] }} GrayOutcome
 */

export class PdfGray {
  /**
   * @param {object} doc pdf-lib's PDFDocument
   * @param {{ maxDimension: number, level: { dpi: number, quality: number },
   *   size: (w: number, h: number, extent: number) => [number, number], extentOf?: (stream) => number,
   *   check: () => Promise<void>, signal?: AbortSignal }} options
   *   `size`: the size Compress's own pass stores a picture at; `extentOf`: the most points one of a
   *   picture's pixels covers where it is drawn (0 when unknown); `check`: gives the page its turn
   *   now and then, throws CancelledError once cancelled
   */
  constructor(doc, options) {
    this.doc = doc;
    this.ctx = doc.context;
    this.check = options.check;
    this.signal = options.signal;
    this.changed = false;
    this.pictures = new GrayPictures(this.ctx, {
      maxDimension: options.maxDimension,
      level: options.level,
      size: options.size,
      extentOf: options.extentOf ?? (() => 0),
      check: options.check,
      signal: options.signal,
    });
    this.shadings = new GrayShadings(this.ctx, options.check, options.signal);
    /** Every object converted: true when it, and all it draws, turned gray. Set true before work on it starts, so a loop ends. */
    this.converted = new Map();
    /** Colour space arrays already read. */
    this.spaces = new Map();
    /** What is known of each /ColorSpace resource dictionary, for pruning at the end. */
    this.uses = new Map();
    /** /ColorSpace dictionaries whose odd /DefaultGray was taken out, with what it was. */
    this.removedGray = new Map();
    /** The resources of every content stream read, in order, for the sweep. */
    this.visited = new Set();
    this.visitOrder = [];
    /** The groups of soft masks met: the sweep leaves them as they are. */
    this.maskGroups = new Set();
    /** Forms, patterns and Type 3 fonts without resources of their own, with those they were read under. */
    this.inheritedFrom = new Map();
    /** /DA strings done. */
    this.daDone = new Set();
    /** Resources dictionaries protect() has marked already. */
    this.protectedRoots = new Set();
    this.operators = 0;
    /** The gray JPEGs Compress's own pass put in place of pictures in colour. */
    this.fromColour = new Set();
  }

  /** Compress's own pass put `picture` (a gray JPEG stream) in place of one in colour: a change once something draws it. */
  turnedGray(picture) {
    this.fromColour.add(picture);
  }

  /**
   * Turns the document gray, page by page (`pages`: pdf-lib's PDFPage objects, as viewers find
   * them), then the form fields' text colours, what the pages' resources list but nothing drew (whose
   * failures count for no page and which is no change), and prunes the colour space resources no
   * longer used. `onPage` is told as each page is done.
   * @returns {Promise<GrayOutcome>}
   */
  async convert(pages, onPage) {
    const colorPages = [];
    for (let index = 0; index < pages.length; index++) {
      await this.check();
      const node = pages[index].node;
      let ok = await this.pageContent(node);
      ok = (await this.annotations(node)) && ok;
      this.group(node);
      node.delete(N('Thumb'));
      if (!ok) colorPages.push(index);
      onPage?.(index);
    }
    this.formTexts();
    // What no page draws is turned gray too, but nobody sees it: it isn't a change.
    const drawn = this.changed;
    await this.sweep();
    this.changed = drawn;
    this.prune();
    return { changed: this.changed, colorPages };
  }

  /** The colour space `value` names, read with `resources` (exported for tests). */
  space(value, resources) {
    return this.readSpace(value, resources, 0);
  }

  // ---- Content streams ---------------------------------------------------------------------------

  /** A page's content, read as one stream (a /Contents array joined); a new stream becomes its only /Contents. */
  async pageContent(page) {
    const ctx = this.ctx;
    const contents = resolve(ctx, page.get(N('Contents')));
    if (contents == null) return true;
    const resources = resolve(ctx, page.Resources ? page.Resources() : page.get(N('Resources')));
    // The page's own streams count as being read, so a Do naming one of them (a damaged file)
    // doesn't rewrite it under the page.
    const parts = [];
    if (contents instanceof PDFStream) parts.push(contents);
    else if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const s = resolve(ctx, contents.get(i));
        if (s instanceof PDFStream) parts.push(s);
      }
    }
    for (const s of parts) if (!this.converted.has(s)) this.converted.set(s, true);
    const read = await this.content(async () => {
      const decoded = [];
      for (const s of parts) decoded.push(await this.decodeContent(s));
      return join(decoded);
    }, new Res(resources instanceof PDFDict ? resources : null, page), GRAY, GRAY, 0);
    if (read.data) {
      page.set(N('Contents'), ctx.register(ctx.flateStream(read.data)));
      this.changed = true;
    }
    return read.ok;
  }

  /** A content stream's data with its filters undone; ContentError when it can't be read whole. */
  async decodeContent(stream) {
    const { bytes, complete } = await decodeAll(this.ctx, stream.getContents(), filtersOf(this.ctx, stream.dict), { maxBytes: MAX_CONTENT_BYTES, signal: this.signal });
    if (!complete) throw new ContentError('Content that can\'t be read whole');
    return bytes;
  }

  /**
   * Reads a content stream from what `open` gives and writes it anew, gray. One that can't be read
   * is left as it was, and that is a failure; so is one that had to keep some colour. `glyph`: a
   * Type 3 glyph procedure, left as it is when it starts with d1.
   * @returns {Promise<{ data: Uint8Array|null, ok: boolean }>} data: its gray content when anything changed
   */
  async content(open, res, fill, stroke, depth, glyph = false) {
    await this.check();
    const use = this.use(res);
    const gray = new ContentGray((name) => this.lookup(name, res), () => this.grayPattern(res), fill, stroke);
    const kept = new Set();
    let driven;
    try {
      driven = await this.drive(await open(), res, gray, depth, glyph, kept);
    } catch (e) {
      if (isCancel(e)) throw e;
      // Content that can't be read whole, a colour that can't be read.
      if (use) use.failed = true;
      return { data: null, ok: false };
    }
    if (driven.onPurpose) {
      if (res.dict) this.protect(res.dict);
      return { data: null, ok: true };
    }
    if (use) {
      for (const name of gray.kept) use.kept.add(name);
      for (const name of kept) use.kept.add(name);
      if (driven.failed) use.failed = true;
    }
    if (!driven.changed) return { data: null, ok: !driven.failed };
    return { data: driven.bytes, ok: !driven.failed };
  }

  /**
   * The driver: one operator at a time from `bytes`, each given to `gray`, what it draws with
   * converted first; what changes is put in place of the operator and its operands, the rest copied
   * byte for byte. Throws ContentError when the stream can't be read.
   */
  async drive(bytes, res, gray, depth, glyph, kept) {
    const parser = new ContentParser(bytes);
    const chunks = [];
    let copied = 0;
    let first = true;
    let failed = false;
    let inlineChanged = false;
    const put = (op, replacement) => {
      chunks.push(bytes.subarray(copied, op.start), replacement);
      copied = op.end;
    };
    for (let op = parser.next(); op; op = parser.next()) {
      if ((++this.operators & 0xfff) === 0) await this.check();
      const name = op.name;
      if (first) {
        first = false;
        if (glyph && name === 'd1') return LEFT_ON_PURPOSE;
      }
      let inline = null;
      switch (name) {
        case 'Do': {
          const n = lastName(op);
          if (n != null && !(await this.xObject(n, res, gray.fill, gray.stroke, depth))) failed = true;
          break;
        }
        case 'gs': {
          const n = lastName(op);
          if (n != null && !(await this.graphicsState(n, res, depth))) failed = true;
          break;
        }
        case 'Tf': {
          const n = firstName(op);
          if (n != null && !(await this.font(n, res, depth))) failed = true;
          break;
        }
        case 'scn': case 'SCN': {
          const n = lastName(op);
          if (n != null && !(await this.pattern(n, res, depth))) failed = true;
          break;
        }
        case 'sh': {
          const n = lastName(op);
          if (n != null) {
            const shading = resolve(this.ctx, dictOf(get(this.ctx, res.dict, 'Shading'))?.get(N(n)));
            if (dictOf(shading) && !(await this.grayShading(shading, res))) failed = true;
          }
          break;
        }
        case 'BI':
          inline = this.inlineImage(op, bytes, res, kept);
          if (inline.result === 'failed') failed = true;
          break;
        default:
          break;
      }
      const text = gray.rewrite(name, numbersOf(op), lastName(op));
      if (text != null) put(op, ascii(text + '\n'));
      else if (inline?.result === 'changed') {
        put(op, inline.bytes);
        inlineChanged = true;
      }
    }
    const changed = gray.changed || inlineChanged;
    let out = null;
    if (changed) {
      chunks.push(bytes.subarray(copied));
      out = join(chunks, false);
    }
    return { changed, failed: failed || gray.failed, bytes: out };
  }

  /** Do: a form is converted, starting with the colour spaces of the content that draws it; a picture is turned gray. */
  async xObject(name, res, fill, stroke, depth) {
    const stream = resolve(this.ctx, dictOf(get(this.ctx, res.dict, 'XObject'))?.get(N(name)));
    if (!(stream instanceof PDFStream)) return true;
    switch (nameOf(get(this.ctx, stream.dict, 'Subtype'))) {
      case 'Form': return this.form(stream, res, fill, stroke, depth);
      case 'Image': return this.picture(stream, res);
      default: return true;
    }
  }

  /**
   * A picture, turned gray in place once; drawn again, it gives the same answer, so every page that
   * draws a picture left in colour is named. Its colour space is read as the content drawing it
   * reads one. What it still names in that content's /ColorSpace dictionary is kept there.
   */
  async picture(stream, res) {
    if (this.fromColour.has(stream)) this.changed = true;
    let ok;
    if (this.converted.has(stream)) {
      ok = this.converted.get(stream);
    } else {
      this.converted.set(stream, true);
      const done = await this.pictures.convert(stream, this.drawnIn(stream.dict.get(N('ColorSpace')), res));
      if (done === CHANGED) this.changed = true;
      ok = done !== LEFT;
      this.converted.set(stream, ok);
    }
    this.stillNamed(dictOf(stream), res, ok);
    return ok;
  }

  /** A shading, turned gray in place once, by sh or a shading pattern; as picture() for the rest. */
  async grayShading(shading, res) {
    let ok;
    if (this.converted.has(shading)) {
      ok = this.converted.get(shading);
    } else {
      this.converted.set(shading, true);
      const done = await this.shadings.convert(shading, this.drawnIn(dictOf(shading).get(N('ColorSpace')), res));
      if (done === CHANGED) this.changed = true;
      ok = done !== LEFT;
      this.converted.set(shading, ok);
    }
    this.stillNamed(dictOf(shading), res, ok);
    return ok;
  }

  /**
   * The colour space `value` of a picture or shading drawn by content read with `res`: a device space
   * reads through the /DefaultGray, /DefaultRGB or /DefaultCMYK there, as the content's own colours
   * do, when that has as many components and can be read.
   */
  drawnIn(value, res) {
    const read = this.readSpace(value, res.dict, 0);
    const v = resolve(this.ctx, value);
    let device;
    if (v instanceof PDFName) device = v.decodeText();
    else if (v instanceof PDFArray && v.size() === 1) device = nameOf(resolve(this.ctx, v.get(0)));
    let name;
    switch (device) {
      case 'DeviceGray': case 'G': name = 'DeviceGray'; break;
      case 'DeviceRGB': case 'RGB': name = 'DeviceRGB'; break;
      case 'DeviceCMYK': case 'CMYK': name = 'DeviceCMYK'; break;
      default: return read;
    }
    const found = this.lookup(name, res);
    return found && found.components === read.components && readable(found) ? found : read;
  }

  /** After a picture or shading is done: the /ColorSpace names it still uses are kept; one left in colour keeps the dictionary whole. */
  stillNamed(dict, res, ok) {
    const use = this.use(res);
    if (!use) return;
    if (!ok) use.failed = true;
    const value = resolve(this.ctx, dict.get(N('ColorSpace')));
    if (value instanceof PDFName) use.kept.add(value.decodeText());
    else if (value instanceof PDFArray) for (const n of this.namesIn(value)) use.kept.add(n);
  }

  /**
   * A form XObject or an annotation's appearance, changed in place, once: in the context of the first
   * place that draws it. Without /Resources of its own it uses its caller's. Its transparency group
   * is made gray.
   */
  async form(stream, caller, fill, stroke, depth) {
    const own = resolve(this.ctx, stream.dict.get(N('Resources')));
    const res = own instanceof PDFDict ? new Res(own, stream.dict) : caller;
    if (this.converted.has(stream)) {
      if (!(own instanceof PDFDict)) this.drawnAgain(stream, caller);
      return this.converted.get(stream);
    }
    if (!(own instanceof PDFDict)) this.inheritedFrom.set(stream, caller.dict);
    if (depth >= MAX_DEPTH) {
      const use = this.use(res);
      if (use) use.failed = true;
      return false;
    }
    this.converted.set(stream, true);
    const read = await this.content(() => this.decodeContent(stream), res, fill, stroke, depth + 1);
    if (read.data) {
      replaceData(stream, zlibSync(read.data, { level: 6 }), 'FlateDecode');
      this.changed = true;
    }
    this.group(stream.dict);
    this.converted.set(stream, read.ok);
    return read.ok;
  }

  /**
   * `item`, without resources of its own and read already under other resources, is drawn by content
   * under `caller`'s: its names were noted for the first, so caller's colour spaces are never pruned.
   * The gray pattern spaces the first reading wrote into the first resources' /ColorSpace are put in
   * caller's too, where the name is free, so a pattern it fills with is found here as well.
   */
  drawnAgain(itemValue, caller) {
    const dict = caller.dict;
    if (!dict) return;
    const first = this.inheritedFrom.get(itemValue);
    if (first === dict) return;
    let spaces = resolve(this.ctx, dict.get(N('ColorSpace')));
    if (!(spaces instanceof PDFDict)) spaces = null;
    if (spaces) this.useOf(spaces).neverPrune = true;
    const written = first ? resolve(this.ctx, first.get(N('ColorSpace'))) : null;
    if (!(written instanceof PDFDict)) return;
    for (const [key, value] of [...written.entries()]) {
      if (!key.decodeText().startsWith(GRAY_PATTERN) || !this.isGrayPattern(resolve(this.ctx, value))) continue;
      if (!spaces) {
        spaces = this.ctx.obj({});
        dict.set(N('ColorSpace'), spaces);
        this.useOf(spaces).neverPrune = true;
      }
      if (!spaces.has(key)) spaces.set(key, this.grayPatternSpace());
    }
  }

  /** scn/SCN with a pattern's name: a tiling pattern's content, or a shading pattern's shading and graphics state. */
  async pattern(name, res, depth) {
    const pattern = resolve(this.ctx, dictOf(get(this.ctx, res.dict, 'Pattern'))?.get(N(name)));
    const dict = dictOf(pattern);
    if (!dict) return true;
    switch (intOf(this.ctx, dict, 'PatternType')) {
      case 1: return pattern instanceof PDFStream ? this.tiling(pattern, res, depth) : true;
      case 2: return this.shadingPattern(dict, res, depth);
      default: return true;
    }
  }

  /** A shading pattern: its /Shading turned gray, its /ExtGState visited as gs visits one. */
  async shadingPattern(pattern, res, depth) {
    const shading = get(this.ctx, pattern, 'Shading');
    let ok = dictOf(shading) ? await this.grayShading(shading, res) : true;
    const state = get(this.ctx, pattern, 'ExtGState');
    if (state instanceof PDFDict) ok = (await this.visitState(state, res, depth)) && ok;
    return ok;
  }

  /**
   * A tiling pattern, changed in place, starting gray. An uncoloured one (/PaintType 2) is left as
   * it is: its colour comes from the scn that paints with it, which is rewritten; the colour spaces
   * its resources hold are then never pruned.
   */
  async tiling(stream, caller, depth) {
    const own = resolve(this.ctx, stream.dict.get(N('Resources')));
    const res = own instanceof PDFDict ? new Res(own, stream.dict) : caller;
    if (this.converted.has(stream)) {
      if (!(own instanceof PDFDict)) this.drawnAgain(stream, caller);
      return this.converted.get(stream);
    }
    if (!(own instanceof PDFDict)) this.inheritedFrom.set(stream, caller.dict);
    if (intOf(this.ctx, stream.dict, 'PaintType') === 2) {
      if (res.dict) this.protect(res.dict);
      this.converted.set(stream, true);
      return true;
    }
    if (depth >= MAX_DEPTH) {
      const use = this.use(res);
      if (use) use.failed = true;
      return false;
    }
    this.converted.set(stream, true);
    const read = await this.content(() => this.decodeContent(stream), res, GRAY, GRAY, depth + 1);
    if (read.data) {
      replaceData(stream, zlibSync(read.data, { level: 6 }), 'FlateDecode');
      this.changed = true;
    }
    this.converted.set(stream, read.ok);
    return read.ok;
  }

  /** Tf: a Type 3 font's glyph procedures. */
  async font(name, res, depth) {
    const font = resolve(this.ctx, dictOf(get(this.ctx, res.dict, 'Font'))?.get(N(name)));
    if (!(font instanceof PDFDict)) return true;
    return this.type3(font, res, depth);
  }

  /** A Type 3 font: each glyph procedure in place, starting gray (one that starts with d1 left as it is). */
  async type3(font, caller, depth) {
    if (nameOf(get(this.ctx, font, 'Subtype')) !== 'Type3') return true;
    const own = resolve(this.ctx, font.get(N('Resources')));
    const res = own instanceof PDFDict ? new Res(own, font) : caller;
    if (this.converted.has(font)) {
      if (!(own instanceof PDFDict)) this.drawnAgain(font, caller);
      return this.converted.get(font);
    }
    if (!(own instanceof PDFDict)) this.inheritedFrom.set(font, caller.dict);
    if (depth >= MAX_DEPTH) {
      const use = this.use(res);
      if (use) use.failed = true;
      return false;
    }
    this.converted.set(font, true);
    let ok = true;
    const procs = get(this.ctx, font, 'CharProcs');
    if (procs instanceof PDFDict) {
      for (const [, value] of [...procs.entries()]) {
        const glyph = resolve(this.ctx, value);
        if (!(glyph instanceof PDFStream)) continue;
        ok = (await this.glyph(glyph, res, depth + 1)) && ok;
      }
    }
    this.converted.set(font, ok);
    return ok;
  }

  async glyph(stream, res, depth) {
    if (this.converted.has(stream)) return this.converted.get(stream);
    this.converted.set(stream, true);
    const read = await this.content(() => this.decodeContent(stream), res, GRAY, GRAY, depth, true);
    if (read.data) {
      replaceData(stream, zlibSync(read.data, { level: 6 }), 'FlateDecode');
      this.changed = true;
    }
    this.converted.set(stream, read.ok);
    return read.ok;
  }

  /**
   * gs: the graphics state, once. A transfer function of four (one per colour component) becomes its
   * fourth, the one for gray, so it can't tint gray. A Type 3 font in /Font is converted. A soft mask
   * is left alone with its group: since its group isn't read, every colour space dictionary it may
   * use is never pruned.
   */
  async graphicsState(name, res, depth) {
    const state = resolve(this.ctx, dictOf(get(this.ctx, res.dict, 'ExtGState'))?.get(N(name)));
    if (!(state instanceof PDFDict)) return true;
    return this.visitState(state, res, depth);
  }

  async visitState(state, res, depth) {
    const ctx = this.ctx;
    const seen = this.converted.get(state);
    if (seen === undefined) {
      this.converted.set(state, true);
      for (const key of ['TR', 'TR2']) {
        const functions = get(ctx, state, key);
        if (!(functions instanceof PDFArray) || functions.size() !== 4) continue;
        const fourth = resolve(ctx, functions.get(3));
        const same = [0, 1, 2].every((i) => resolve(ctx, functions.get(i)) === fourth);
        state.set(N(key), functions.get(3));
        if (!same) this.changed = true;
      }
    }
    // Also when met before, maybe under other resources: a Type 3 font or a soft mask's group
    // without resources of its own uses those of the content setting the state.
    let ok = true;
    const fontArray = get(ctx, state, 'Font');
    const font = fontArray instanceof PDFArray ? item(ctx, fontArray, 0) : undefined;
    if (font instanceof PDFDict) ok = await this.type3(font, res, depth + 1);
    const mask = get(ctx, state, 'SMask');
    if (mask instanceof PDFDict) {
      const group = get(ctx, mask, 'G');
      if (group instanceof PDFStream) this.maskGroups.add(group);
      const groupResources = group instanceof PDFStream ? resolve(ctx, group.dict.get(N('Resources'))) : undefined;
      const target = groupResources instanceof PDFDict ? groupResources : res.dict;
      if (target) this.protect(target);
    }
    if (seen !== undefined) return seen;
    this.converted.set(state, ok);
    return ok;
  }

  // ---- Inline images -----------------------------------------------------------------------------

  /**
   * An inline image, changed on its operator: a stencil or a gray one is kept; a palette over
   * colours gets a palette of grays (its data untouched); one with lossless filters and 1, 2, 4 or 8
   * bits becomes 8-bit DeviceGray of the same size. Anything else (an inline JPEG, a colour space
   * that can't be read) is kept, and is a failure. The name of a colour space resource it keeps goes
   * into `kept`. Returns `{ result: 'kept'|'changed'|'failed', bytes? }`.
   */
  inlineImage(op, bytes, res, kept) {
    const ctx = this.ctx;
    let params;
    try {
      params = PDFObjectParser.forBytes(join([ascii('<<'), bytes.subarray(op.dictStart, op.dictEnd), ascii('>>')], false), ctx).parseObject();
    } catch {
      return { result: 'failed' };
    }
    if (!(params instanceof PDFDict)) return { result: 'failed' };
    const data = bytes.subarray(op.dataStart, op.dataEnd);
    if (boolOf(ctx, params, 'IM') || boolOf(ctx, params, 'ImageMask')) return { result: 'kept' };
    const value = getAny(ctx, params, 'CS', 'ColorSpace');
    const named = value instanceof PDFName && !INLINE_DEVICE_NAMES.has(value.decodeText()) ? value.decodeText() : null;
    const keep = (failed) => {
      if (named != null) kept.add(named);
      if (value instanceof PDFArray) for (const n of this.namesIn(value)) kept.add(n);
      return { result: failed ? 'failed' : 'kept' };
    };
    const space = value === undefined ? new UnknownSpace(0) : this.readSpace(value, res.dict, 0);
    if (space.isGray || space.kind === 'none') return keep(false);
    // A reader finds the end of the data by the first "EI" between spaces: data holding another
    // such "EI" may have swallowed what came after it. Left as it was, it is written back as it was.
    if (endsEarly(data)) return keep(true);
    if (space.kind === 'indexed') {
      params.delete(N('ColorSpace'));
      params.set(N('CS'), grayIndexed(ctx, space, true));
      return { result: 'changed', bytes: inlineBytes(params, data) };
    }
    const filters = filterNames(ctx, getAny(ctx, params, 'F', 'Filter'));
    if (!filters || filters.some((f) => !LOSSLESS_FILTERS.has(f))) return keep(true);
    const bits = numberOf(getAny(ctx, params, 'BPC', 'BitsPerComponent')) ?? -1;
    const width = numberOf(getAny(ctx, params, 'W', 'Width')) ?? -1;
    const height = numberOf(getAny(ctx, params, 'H', 'Height')) ?? -1;
    if (!INLINE_BITS.includes(bits) || !(width > 0) || !(height > 0) || !Number.isInteger(width) || !Number.isInteger(height) || width * height > MAX_INLINE_PIXELS) return keep(true);
    const decodeValue = getAny(ctx, params, 'D', 'Decode');
    const decode = decodeValue instanceof PDFArray ? floats(ctx, decodeValue) : null;
    let gray;
    try {
      const pixels = new GrayPixels(space, bits, decode);
      const holder = ctx.obj({});
      const f = getAny(ctx, params, 'F', 'Filter');
      const dp = getAny(ctx, params, 'DP', 'DecodeParms');
      if (f !== undefined) holder.set(N('Filter'), f);
      if (dp !== undefined) holder.set(N('DecodeParms'), dp);
      const rowBytes = pixels.rowBytes(width);
      const samples = decodeBytesSync(ctx, data, filtersOf(ctx, holder), rowBytes * height + (1 << 16));
      const packed = new Uint8Array(rowBytes);
      const row = new Uint8Array(width);
      gray = new Uint8Array(width * height);
      for (let y = 0; y < height; y++) {
        // Rows the data lacks are read as zeros.
        packed.fill(0);
        const from = y * rowBytes;
        if (from < samples.length) packed.set(samples.subarray(from, Math.min(samples.length, from + rowBytes)));
        pixels.row(packed, width, row);
        gray.set(row, y * width);
      }
    } catch (e) {
      if (isCancel(e)) throw e;
      return keep(true);
    }
    const replaced = ctx.obj({});
    for (const [key, v] of params.entries()) if (!INLINE_REPLACED.has(key.decodeText())) replaced.set(key, v);
    replaced.set(N('BPC'), PDFNumber.of(8));
    replaced.set(N('CS'), N('G'));
    const stored = inlineData(ctx, gray);
    if (stored.filter) replaced.set(N('F'), stored.filter);
    return { result: 'changed', bytes: inlineBytes(replaced, stored.bytes) };
  }

  // ---- Colour spaces -----------------------------------------------------------------------------

  /**
   * What ContentGray asks for: a device space's default space (/DefaultGray, /DefaultRGB,
   * /DefaultCMYK in the resources' /ColorSpace dictionary), "Pattern", or a resource by name; null
   * when there is none.
   */
  lookup(name, res) {
    const resources = res.dict;
    const dict = resources ? resolve(this.ctx, resources.get(N('ColorSpace'))) : undefined;
    const spaces = dict instanceof PDFDict ? dict : null;
    switch (name) {
      case 'DeviceGray': return this.defaultGray(spaces, resources);
      case 'DeviceRGB': {
        const v = spaces?.get(N('DefaultRGB'));
        return v !== undefined ? this.readSpace(v, resources, 1) : null;
      }
      case 'DeviceCMYK': {
        const v = spaces?.get(N('DefaultCMYK'));
        return v !== undefined ? this.readSpace(v, resources, 1) : null;
      }
      case 'Pattern': return new PatternSpace(null);
      default: {
        const v = spaces?.get(N(name));
        return v !== undefined && resolve(this.ctx, v) != null ? this.readSpace(v, resources, 1) : null;
      }
    }
  }

  /**
   * /DefaultGray. One that is gray changes nothing. Any other that can be read (a spot colour, say)
   * is used to read g and G, which are then rewritten, and is taken out of its dictionary at once
   * (remembered for content read later), so the gray written can't be recoloured.
   */
  defaultGray(dict, resources) {
    if (!dict) return null;
    if (this.removedGray.has(dict)) return this.removedGray.get(dict);
    const value = dict.get(N('DefaultGray'));
    if (value === undefined || resolve(this.ctx, value) == null) return null;
    const space = this.readSpace(value, resources, 1);
    if (space.isGray || space.components !== 1 || !readable(space)) return space;
    dict.delete(N('DefaultGray'));
    this.removedGray.set(dict, space);
    return space;
  }

  readSpace(value, resources, depth) {
    const ctx = this.ctx;
    const v = resolve(ctx, value);
    if (v instanceof PDFName) {
      switch (v.decodeText()) {
        case 'DeviceGray': case 'G': return GRAY;
        case 'DeviceRGB': case 'RGB': return RGB;
        case 'DeviceCMYK': case 'CMYK': return CMYK;
        case 'Pattern': return new PatternSpace(null);
        default: {
          const dict = resources ? resolve(ctx, resources.get(N('ColorSpace'))) : undefined;
          const found = dict instanceof PDFDict ? resolve(ctx, dict.get(v)) : undefined;
          if (found == null || depth >= MAX_SPACE_DEPTH) return new UnknownSpace(0);
          return this.readSpace(found, resources, depth + 1);
        }
      }
    }
    if (v instanceof PDFArray) {
      if (this.spaces.has(v)) return this.spaces.get(v);
      if (depth >= MAX_SPACE_DEPTH) return new UnknownSpace(0);
      // A space that is there but can't be read keeps its number of components, so the colours set
      // in it stay with its cs, which is kept: Unknown(0) is for a space that isn't there.
      let space;
      try {
        space = this.array(v, resources, depth);
      } catch (e) {
        if (isCancel(e)) throw e;
        space = new UnknownSpace(this.componentsOf(v));
      }
      this.spaces.set(v, space);
      return space;
    }
    return new UnknownSpace(0);
  }

  array(array, resources, depth) {
    const ctx = this.ctx;
    const family = nameOf(item(ctx, array, 0));
    if (family === undefined) return new UnknownSpace(0);
    const at = (i) => item(ctx, array, i);
    switch (family) {
      case 'DeviceGray': case 'G': return GRAY;
      case 'DeviceRGB': case 'RGB': return RGB;
      case 'DeviceCMYK': case 'CMYK': return CMYK;
      case 'CalGray': return new CalGraySpace(numberOf(get(ctx, at(1), 'Gamma')) ?? 1);
      case 'CalRGB': return new CalRgbSpace(floats(ctx, get(ctx, at(1), 'Gamma')) ?? [1, 1, 1]);
      case 'Lab': {
        const range = floats(ctx, get(ctx, at(1), 'Range'));
        const r = range && range.length >= 4 ? range : [-100, 100, -100, 100];
        return new LabSpace(r[0], r[1], r[2], r[3]);
      }
      case 'ICCBased': {
        // The profile isn't read: by its components.
        const stream = at(1);
        if (!(stream instanceof PDFStream)) return new UnknownSpace(0);
        const n = intOf(ctx, stream.dict, 'N', -1);
        if (n === 1) return GRAY;
        if (n === 3) return RGB;
        if (n === 4) return ICC_CMYK;
        const alternate = stream.dict.get(N('Alternate'));
        if (alternate !== undefined && resolve(ctx, alternate) != null) return this.readSpace(alternate, resources, depth + 1);
        return new UnknownSpace(Math.max(0, n));
      }
      case 'Indexed': case 'I': {
        const base = this.readSpace(array.get(1), resources, depth + 1);
        const hival = numberOf(at(2));
        if (hival === undefined) return new UnknownSpace(1);
        const count = (Math.min(255, Math.max(0, Math.trunc(hival))) + 1) * base.components;
        const table = at(3);
        let lookup = stringBytes(table);
        if (lookup === undefined) {
          if (!(table instanceof PDFStream)) return new UnknownSpace(1);
          lookup = decodeSync(ctx, table).subarray(0, count);
        }
        try {
          return IndexedSpace.of(base, Math.trunc(hival), lookup);
        } catch (e) {
          if (isCancel(e)) throw e;
          return new UnknownSpace(1);
        }
      }
      case 'Separation':
        if (nameOf(at(1)) === 'None') return new NoneSpace(1);
        return this.tint(1, array.get(2), array.get(3), resources, depth);
      case 'DeviceN': {
        const names = at(1);
        if (!(names instanceof PDFArray) || names.size() === 0) return new UnknownSpace(0);
        const n = names.size();
        let none = true;
        for (let i = 0; i < n; i++) if (nameOf(resolve(ctx, names.get(i))) !== 'None') none = false;
        if (none) return new NoneSpace(n);
        return this.tint(n, array.get(2), array.get(3), resources, depth);
      }
      case 'Pattern': {
        const base = array.size() > 1 ? array.get(1) : undefined;
        return new PatternSpace(base !== undefined && resolve(ctx, base) != null ? this.readSpace(base, resources, depth + 1) : null);
      }
      default: return new UnknownSpace(0);
    }
  }

  /** A Separation or DeviceN space: its tint transform gives the alternate's colour. One whose alternate or transform can't be read is Unknown. */
  tint(components, alternate, transform, resources, depth) {
    const alt = this.readSpace(alternate, resources, depth + 1);
    if (!readable(alt) || alt.kind === 'pattern') return new UnknownSpace(components);
    if (transform === undefined || resolve(this.ctx, transform) == null) return new UnknownSpace(components);
    let fn;
    try {
      fn = makeFunction(this.ctx, transform);
    } catch (e) {
      if (isCancel(e)) throw e;
      return new UnknownSpace(components);
    }
    return new TintSpace(components, alt, (c) => fn.eval(c));
  }

  /** How many components a colour space of `array`'s family takes, told without reading it (0 when it can't be told). */
  componentsOf(array) {
    const ctx = this.ctx;
    switch (nameOf(item(ctx, array, 0))) {
      case 'DeviceGray': case 'G': case 'CalGray': case 'Indexed': case 'I': case 'Separation': case 'Pattern': return 1;
      case 'DeviceRGB': case 'RGB': case 'CalRGB': case 'Lab': return 3;
      case 'DeviceCMYK': case 'CMYK': return 4;
      case 'DeviceN': {
        const names = item(ctx, array, 1);
        return names instanceof PDFArray ? names.size() : 0;
      }
      case 'ICCBased': {
        const stream = item(ctx, array, 1);
        return stream instanceof PDFStream ? Math.max(0, intOf(ctx, stream.dict, 'N', 0)) : 0;
      }
      default: return 0;
    }
  }

  /** The names in a colour space array, and in the arrays in it (a few deep). */
  namesIn(array, depth = 0) {
    if (depth > 4) return [];
    const names = [];
    for (let i = 0; i < array.size(); i++) {
      const v = resolve(this.ctx, array.get(i));
      if (v instanceof PDFName) names.push(v.decodeText());
      else if (v instanceof PDFArray) names.push(...this.namesIn(v, depth + 1));
    }
    return names;
  }

  // ---- Colour outside content --------------------------------------------------------------------

  /**
   * A page's annotations: colour arrays become three equal numbers (a neutral gray every viewer
   * reads, and the only form a redaction's /IC and /OC allow), /DA is rewritten, and every appearance
   * stream (/N, /R, /D) is converted, starting gray, without inherited resources.
   */
  async annotations(page) {
    const ctx = this.ctx;
    const annots = resolve(ctx, page.get(N('Annots')));
    if (!(annots instanceof PDFArray)) return true;
    let ok = true;
    for (let i = 0; i < annots.size(); i++) {
      const annot = resolve(ctx, annots.get(i));
      if (!(annot instanceof PDFDict)) continue;
      if (this.converted.has(annot)) {
        ok = this.converted.get(annot) && ok;
        continue;
      }
      this.converted.set(annot, true);
      let annotOk = true;
      this.colors(annot, 'C', !this.hiddenLinkBorder(annot));
      this.colors(annot, 'IC');
      // /OC is optional content, but an array of numbers in a redaction annotation: a colour.
      if (get(ctx, annot, 'OC') instanceof PDFArray) this.colors(annot, 'OC');
      const mk = get(ctx, annot, 'MK');
      if (mk instanceof PDFDict) {
        this.colors(mk, 'BC');
        this.colors(mk, 'BG');
      }
      annotOk = this.textColor(annot) && annotOk;
      const appearances = get(ctx, annot, 'AP');
      if (appearances instanceof PDFDict) {
        for (const key of ['N', 'R', 'D']) {
          const entry = get(ctx, appearances, key);
          if (entry instanceof PDFStream) {
            annotOk = (await this.form(entry, new Res(null, entry.dict), GRAY, GRAY, 0)) && annotOk;
          } else if (entry instanceof PDFDict) {
            for (const [, value] of [...entry.entries()]) {
              const stream = resolve(ctx, value);
              if (!(stream instanceof PDFStream)) continue;
              annotOk = (await this.form(stream, new Res(null, stream.dict), GRAY, GRAY, 0)) && annotOk;
            }
          }
        }
      }
      this.converted.set(annot, annotOk);
      ok = annotOk && ok;
    }
    return ok;
  }

  /**
   * A colour array of three numbers (RGB) or four (CMYK) becomes three equal ones; none, one, or
   * three equal already stay. `count`: false for a colour no viewer draws, turned gray all the same
   * but no change by itself.
   */
  colors(dict, key, count = true) {
    const c = floats(this.ctx, get(this.ctx, dict, key));
    if (!c) return;
    let gray;
    if (c.length === 3) {
      if (c[0] === c[1] && c[1] === c[2]) return;
      gray = GrayMath.rgb(c[0], c[1], c[2]);
    } else if (c.length === 4) {
      gray = GrayMath.cmyk(c[0], c[1], c[2], c[3]);
    } else {
      return;
    }
    const n = Number(pdfNumber(GrayMath.unit(gray)));
    dict.set(N(key), this.ctx.obj([n, n, n]));
    if (count) this.changed = true;
  }

  /**
   * A link without an appearance whose border is 0 wide (as LaTeX's hidden links are): viewers draw
   * nothing with its /C. /BS's /W comes before /Border; with neither, the border is 1 wide.
   */
  hiddenLinkBorder(annot) {
    const ctx = this.ctx;
    if (nameOf(get(ctx, annot, 'Subtype')) !== 'Link' || get(ctx, annot, 'AP') instanceof PDFDict) return false;
    const style = get(ctx, annot, 'BS');
    let width;
    if (style instanceof PDFDict) {
      width = numberOf(get(ctx, style, 'W'));
    } else {
      const border = get(ctx, annot, 'Border');
      width = border instanceof PDFArray && border.size() >= 3 ? numberOf(item(ctx, border, 2)) : undefined;
    }
    return width !== undefined && width <= 0;
  }

  /** A /DA string, through the same driver with no resources; replaced when something changed. */
  textColor(dict) {
    if (this.daDone.has(dict)) return true;
    this.daDone.add(dict);
    const da = stringBytes(get(this.ctx, dict, 'DA'));
    if (!da) return true;
    const res = new Res(null, null);
    const gray = new ContentGray((name) => this.lookup(name, res), () => GRAY_PATTERN, GRAY, GRAY);
    let driven;
    try {
      // No operator in a /DA draws anything: the driver runs at once.
      driven = this.driveSync(da, gray);
    } catch (e) {
      if (isCancel(e)) throw e;
      return false;
    }
    if (driven.changed) {
      let end = driven.bytes.length;
      while (end > 0 && [10, 13, 32].includes(driven.bytes[end - 1])) end--;
      dict.set(N('DA'), PDFString.of(escapeLiteral(driven.bytes.subarray(0, end))));
      this.changed = true;
    }
    return !driven.failed;
  }

  /** drive() for a /DA: colour operators only (nothing in it is drawn with resources). */
  driveSync(bytes, gray) {
    const parser = new ContentParser(bytes);
    const chunks = [];
    let copied = 0;
    for (let op = parser.next(); op; op = parser.next()) {
      const text = gray.rewrite(op.name, numbersOf(op), lastName(op));
      if (text != null) {
        chunks.push(bytes.subarray(copied, op.start), ascii(text + '\n'));
        copied = op.end;
      }
    }
    if (!gray.changed) return { changed: false, failed: gray.failed, bytes: null };
    chunks.push(bytes.subarray(copied));
    return { changed: true, failed: gray.failed, bytes: join(chunks, false) };
  }

  /** The AcroForm's /DA and every field's, walking /Fields and /Kids at most 64 deep. Failures here count for no page. */
  formTexts() {
    const ctx = this.ctx;
    const form = get(ctx, this.doc.catalog, 'AcroForm');
    if (!(form instanceof PDFDict)) return;
    this.textColor(form);
    const seen = new Set();
    const walk = (fields, depth) => {
      if (!(fields instanceof PDFArray) || depth > MAX_FIELD_DEPTH) return;
      for (let i = 0; i < fields.size(); i++) {
        const field = resolve(ctx, fields.get(i));
        if (!(field instanceof PDFDict) || seen.has(field)) continue;
        seen.add(field);
        this.textColor(field);
        walk(get(ctx, field, 'Kids'), depth + 1);
      }
    };
    walk(get(ctx, form, 'Fields'), 0);
  }

  /**
   * A transparency group whose colour space isn't gray gets /DeviceGray: gray composited in a CMYK
   * group comes out of some renderers as a tinted black. By itself that is no change.
   */
  group(dict) {
    const group = get(this.ctx, dict, 'Group');
    if (!(group instanceof PDFDict)) return;
    const value = group.get(N('CS'));
    if (value === undefined) return;
    if (!this.readSpace(value, null, 1).isGray) group.set(N('CS'), N('DeviceGray'));
  }

  // ---- Sweep and resources -----------------------------------------------------------------------

  /**
   * What no content drew but a resources dictionary that was read still lists: its forms, pictures,
   * shadings and coloured tiling and shading patterns, without counting failures for any page. A
   * soft mask's group listed there is left as it is.
   */
  async sweep() {
    const ctx = this.ctx;
    for (let i = 0; i < this.visitOrder.length; i++) {
      const res = this.visitOrder[i];
      const dict = res.dict;
      if (!dict) continue;
      await this.check();
      const xobjects = get(ctx, dict, 'XObject');
      if (xobjects instanceof PDFDict) {
        for (const [, value] of [...xobjects.entries()]) {
          const stream = resolve(ctx, value);
          if (!(stream instanceof PDFStream)) continue;
          const subtype = nameOf(get(ctx, stream.dict, 'Subtype'));
          if (subtype === 'Form' && !this.maskGroups.has(stream)) await this.form(stream, res, GRAY, GRAY, 0);
          else if (subtype === 'Image') await this.picture(stream, res);
        }
      }
      const patterns = get(ctx, dict, 'Pattern');
      if (patterns instanceof PDFDict) {
        for (const [, value] of [...patterns.entries()]) {
          const pattern = resolve(ctx, value);
          const pd = dictOf(pattern);
          if (!pd) continue;
          const type = intOf(ctx, pd, 'PatternType');
          if (type === 1 && pattern instanceof PDFStream) await this.tiling(pattern, res, 0);
          else if (type === 2) await this.shadingPattern(pd, res, 0);
        }
      }
      const shadings = get(ctx, dict, 'Shading');
      if (shadings instanceof PDFDict) {
        for (const [, value] of [...shadings.entries()]) {
          const shading = resolve(ctx, value);
          if (dictOf(shading)) await this.grayShading(shading, res);
        }
      }
    }
  }

  /**
   * Notes `res` as read (for the sweep) and gives the state of its /ColorSpace dictionary, if it has
   * one. An odd /DefaultGray in it goes the first time it is met, also when the content reading it
   * has no g, so no gray written can be recoloured by it.
   */
  use(res) {
    const dict = res.dict;
    if (!dict) return null;
    if (!this.visited.has(dict)) {
      this.visited.add(dict);
      this.visitOrder.push(res);
    }
    const spaces = resolve(this.ctx, dict.get(N('ColorSpace')));
    if (!(spaces instanceof PDFDict)) return null;
    const use = this.useOf(spaces);
    if (!use.met) {
      use.met = true;
      this.defaultGray(spaces, dict);
    }
    return use;
  }

  useOf(spaces) {
    let use = this.uses.get(spaces);
    if (!use) {
      use = new SpaceUse();
      this.uses.set(spaces, use);
    }
    return use;
  }

  /** Marks the /ColorSpace dictionary of `resources`, and those of the forms and patterns it lists (8 deep), never to be pruned. */
  protect(resources) {
    if (this.protectedRoots.has(resources)) return;
    this.protectedRoots.add(resources);
    const ctx = this.ctx;
    const seen = new Set();
    const mark = (dict, depth) => {
      if (!(dict instanceof PDFDict) || depth > MAX_PROTECT_DEPTH || seen.has(dict)) return;
      seen.add(dict);
      const spaces = get(ctx, dict, 'ColorSpace');
      if (spaces instanceof PDFDict) this.useOf(spaces).neverPrune = true;
      for (const kind of ['XObject', 'Pattern']) {
        const listed = get(ctx, dict, kind);
        if (!(listed instanceof PDFDict)) continue;
        for (const [, value] of listed.entries()) {
          const d = dictOf(resolve(ctx, value));
          if (d) mark(get(ctx, d, 'Resources'), depth + 1);
        }
      }
    };
    mark(resources, 0);
  }

  /**
   * Takes out of each /ColorSpace dictionary read every name nothing uses any more, unless content
   * using it was left in colour or something not read may use it. The gray pattern space stays, and
   * so does a /DefaultGray that is gray: it still colours the grays.
   */
  prune() {
    const ctx = this.ctx;
    for (const [dict, use] of this.uses) {
      if (!use.met || use.failed || use.neverPrune) continue;
      // A name kept keeps the names its space refers to (a palette's base given by name, say).
      const kept = new Set(use.kept);
      const queue = [...kept];
      while (queue.length) {
        const value = resolve(ctx, dict.get(N(queue.shift())));
        if (!(value instanceof PDFArray)) continue;
        for (const n of this.namesIn(value)) {
          if (dict.has(N(n)) && !kept.has(n)) {
            kept.add(n);
            queue.push(n);
          }
        }
      }
      for (const key of [...dict.keys()]) {
        const n = key.decodeText();
        if (kept.has(n) || n.startsWith(GRAY_PATTERN)) continue;
        if (n === 'DefaultGray' && this.readSpace(dict.get(key), null, 1).isGray) continue;
        dict.delete(key);
      }
    }
  }

  /** The name of a [/Pattern /DeviceGray] space in res's /ColorSpace dictionary, made there (and the dictionaries with it) the first time. */
  grayPattern(res) {
    const ctx = this.ctx;
    let resources = res.dict;
    if (!resources) {
      resources = ctx.obj({});
      res.owner?.set(N('Resources'), resources);
      res.dict = resources;
    }
    let dict = resolve(ctx, resources.get(N('ColorSpace')));
    if (!(dict instanceof PDFDict)) {
      dict = ctx.obj({});
      resources.set(N('ColorSpace'), dict);
    }
    for (let n = 1; ; n++) {
      const name = n === 1 ? GRAY_PATTERN : `${GRAY_PATTERN}${n}`;
      const existing = resolve(ctx, dict.get(N(name)));
      if (existing == null) {
        dict.set(N(name), this.grayPatternSpace());
        return name;
      }
      if (this.isGrayPattern(existing)) return name;
    }
  }

  /** A new [/Pattern /DeviceGray]. */
  grayPatternSpace() {
    const a = PDFArray.withContext(this.ctx);
    a.push(N('Pattern'));
    a.push(N('DeviceGray'));
    return a;
  }

  isGrayPattern(value) {
    return value instanceof PDFArray && value.size() === 2 && nameOf(resolve(this.ctx, value.get(0))) === 'Pattern' &&
      nameOf(resolve(this.ctx, value.get(1))) === 'DeviceGray';
  }
}

/** Byte arrays one after another; with `newlines`, a line break between them (a page's /Contents array read as one stream). */
function join(parts, newlines = true) {
  let size = 0;
  for (const p of parts) size += p.length + (newlines ? 1 : 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
    if (newlines) out[at++] = 0x0a;
  }
  return out;
}

/** An inline image as content writes it: BI, its entries, ID, its data, EI. */
function inlineBytes(params, data) {
  let head = 'BI';
  for (const [key, value] of params.entries()) head += ` ${key.asString()} ${value.toString()}`;
  head += '\nID\n';
  return join([ascii(head), data, ascii('\nEI\n')], false);
}

/**
 * Gray samples stored for an inline image: deflated when that is smaller, else bare. Readers find
 * the end of inline data by an "EI" followed by white space (PDFBox and pdf.js whatever comes
 * before it), so data that holds one, or ends in "EI", is written as ASCIIHex instead, which never
 * does. (The app looks only for an "EI" between white space.)
 */
export function inlineData(ctx, gray) {
  const deflated = zlibSync(gray, { level: 9 });
  const smaller = deflated.length < gray.length;
  const bytes = smaller ? deflated : gray;
  if (!mayEndEarly(bytes)) return { bytes, filter: smaller ? N('Fl') : null };
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  hex += '>';
  return { bytes: ascii(hex), filter: smaller ? ctx.obj([N('AHx'), N('Fl')]) : N('AHx') };
}

/** Bytes as a literal string's text, its backslashes and parentheses escaped. */
function escapeLiteral(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c === 0x5c || c === 0x28 || c === 0x29) s += '\\';
    s += String.fromCharCode(c);
  }
  return s;
}

export { GRAY_PATTERN };
