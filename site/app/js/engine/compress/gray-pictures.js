// Black and white's pass over pictures (image XObjects): the app's PdfGrayImages.kt. Every picture
// still in colour after Compress's own pass is turned gray in place, its stream's data and
// dictionary changed, so every reference to it, its /SMask and its /Mask stay attached. The first
// route that fits is taken:
//
// - A: a stencil (/ImageMask), or a colour space that is gray already or paints nothing: as it is.
// - B: a palette over colours (any filter, the data unread): a palette of grays.
// - C: one component of a spot colour, at most 8 bits, not a JPEG: a palette of grays with an entry
//   for every possible sample, /Decode worked in; the data unread.
// - D: lossless filters only: a row at a time to 8-bit DeviceGray, deflated with the PNG predictors,
//   the same size; a colour key becomes a one-bit stencil /Mask.
// - E: an RGB JPEG (or one in a spot colour of one component) the browser decodes as a viewer would:
//   decoded at the size it is stored at, to a one-component gray JPEG.
// - F: any other JPEG (four components, Lab, a spot colour of several, a colour transform the
//   browser would read otherwise, a JPEG it can't decode) and JPEG 2000 in colour or without
//   /ColorSpace: drawn alone by pdf.js, as viewers show it, to a gray JPEG. A JPEG 2000 whose
//   transparency is in its data (/SMaskInData) is left.
// - Anything else (a filter nothing here reads, a colour space that can't be read) is left as it
//   is, and reported.
//
// A plain picture (no /SMask, no /Mask) coming out of route E or F is sized and stored as Compress's
// own pass would store it at the level; one with a mask keeps its size at quality 85, halved while it
// has more than 8 million pixels unless its soft mask has /Matte (they must then match). A soft
// mask's /Matte, a colour in the picture's space, becomes its gray.
import {
  PDFDocument, PDFRawStream, PDFDict, PDFArray, PDFStream, PDFRef, PDFHexString, PDFNumber,
} from '../../lib/pdf-lib.js';
import { Zlib } from '../../lib/fflate.js';
import { checkCancelled } from '../../core/errors.js';
import { encodeJpeg, filterRow } from '../images/encode.js';
import { newCanvas, context2d } from '../images/canvas.js';
import { release } from '../images/page-source.js';
import { GrayMath, GrayPixels, ColourError, pdfNumber } from './gray-math.js';
import { AS_IT_WAS, CHANGED, LEFT } from './gray-shadings.js';
import { filtersOf, decodeTo, decodeAll, paramInt } from './filters.js';
import { jpegFacts, canDecode, decodeJpegImage } from './jpeg-source.js';
import {
  N, get, intOf, boolOf, floats, filterNames, replaceData,
} from './gray-objects.js';

/** Plain pictures from routes E and F are never stored larger than this; masked ones are halved below it. */
const MAX_PIXELS = 8_000_000;

/** A picture with a mask keeps its size, stored at this quality. */
const MASKED_QUALITY = 85;

/** Route F: the largest picture drawn, the most pixels drawn at a time, how far apart a gray pixel's channels may come back. */
const MAX_RENDERED_PIXELS = 40_000_000;
const BAND_PIXELS = 1_000_000;
const GRAY_SPREAD = 2;

/** Route D: the most pixels a picture read a row at a time may have (its gray picture is never held whole, its JPEG is). */
const MAX_ROW_PIXELS = 400_000_000;

const TABLE_BITS = [1, 2, 4, 8];
const ROW_BITS = [1, 2, 4, 8, 16];
const DCT = new Set(['DCTDecode', 'DCT']);
const JPX = new Set(['JPXDecode']);
const JPEG_FILTERS = new Set(['DCTDecode', 'DCT', 'JPXDecode']);
const LOSSLESS = new Set(['FlateDecode', 'Fl', 'LZWDecode', 'LZW', 'RunLengthDecode', 'RL', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85']);

/** What route F's copy of a picture leaves out: its masks, and what concerns only the document it is in. */
const NOT_COPIED = new Set(['Length', 'SMask', 'Mask', 'Metadata', 'OC', 'StructParent', 'Alternates', 'OPI']);

const isCancel = (e) => e?.name === 'CancelledError';

/**
 * An Indexed space's palette as grays, [/Indexed /DeviceGray hival <one byte per entry>] (or, for an
 * inline image, [/I /G ...]): what draws in it stays in palette numbers, so its data, /Decode and a
 * colour-key mask stay as they are.
 */
export function grayIndexed(ctx, space, inline = false) {
  const levels = new Uint8Array(space.grays.length);
  for (let i = 0; i < levels.length; i++) levels[i] = GrayMath.level(space.grays[i]);
  const a = PDFArray.withContext(ctx);
  a.push(N(inline ? 'I' : 'Indexed'));
  a.push(N(inline ? 'G' : 'DeviceGray'));
  a.push(PDFNumber.of(levels.length - 1));
  a.push(PDFHexString.fromBytes(levels));
  return a;
}

export class GrayPictures {
  /**
   * @param {object} ctx pdf-lib's PDFContext
   * @param {{ maxDimension: number, level: { dpi: number, quality: number }, extentOf: (stream) => number,
   *   size: (w: number, h: number, extent: number) => [number, number], check: () => Promise<void>, signal?: AbortSignal }} options
   *   `size`: the size Compress's own pass stores a picture at (targetSize at the level)
   */
  constructor(ctx, options) {
    this.ctx = ctx;
    Object.assign(this, options);
  }

  /** Turns `image` gray, read in `space` (its /ColorSpace as the content drawing it resolves it). */
  async convert(image, space) {
    await this.check();
    const ctx = this.ctx;
    const dict = image.dict;
    if (boolOf(ctx, dict, 'ImageMask')) return AS_IT_WAS;
    if (space.isGray || space.kind === 'none') return AS_IT_WAS;
    const names = filterNames(ctx, dict.get(N('Filter')));
    // A JPEG 2000 without /ColorSpace has its colours in its own data, which pdf.js reads (route F);
    // one whose /ColorSpace can't be read is left, as other pictures are.
    const last = names?.[names.length - 1];
    const bare = JPX.has(last) && get(ctx, dict, 'ColorSpace') === undefined;
    if ((space.kind === 'unknown' && !bare) || space.kind === 'pattern') return LEFT;
    if (space.kind === 'indexed') {
      dict.set(N('ColorSpace'), grayIndexed(ctx, space));
      return CHANGED;
    }
    if (!names) return LEFT;
    const bits = intOf(ctx, dict, 'BitsPerComponent');
    const mask = get(ctx, dict, 'SMask');
    let matteColor = null;
    if (mask instanceof PDFStream && get(ctx, mask.dict, 'Matte') instanceof PDFArray) {
      matteColor = floats(ctx, get(ctx, mask.dict, 'Matte'));
      if (!matteColor) return LEFT;
    }
    if (space.kind === 'tint' && space.components === 1 && TABLE_BITS.includes(bits) && !JPEG_FILTERS.has(last) && !matteColor) {
      return this.table(image, space, bits);
    }
    const width = intOf(ctx, dict, 'Width');
    const height = intOf(ctx, dict, 'Height');
    if (!(width > 0 && height > 0)) return LEFT;
    try {
      // A soft mask's /Matte is a colour in the picture's space: its gray, worked out before anything changes.
      const matte = matteColor ? GrayMath.unit(space.gray(padded(matteColor, space.components))) : null;
      if (names.every((f) => LOSSLESS.has(f)) && ROW_BITS.includes(bits)) return await this.rows(image, space, bits, width, height, matte);
      if (DCT.has(last) && bits === 8 && (space.kind === 'rgb' || space.kind === 'calRgb' || (space.kind === 'tint' && space.components === 1))) {
        const done = await this.jpeg(image, space, width, height, matte, names);
        if (done !== null) return done;
      }
      // A JPEG 2000 whose transparency is in its data: a renderer that ignores /SMaskInData would
      // draw it opaque, so route F would pass it and lose the transparency.
      if (JPX.has(last) && intOf(ctx, dict, 'SMaskInData', 0) !== 0) return LEFT;
      if (DCT.has(last) || JPX.has(last)) return await this.rendered(image, width, height, matte, bare);
      return LEFT;
    } catch (e) {
      if (isCancel(e)) throw e;
      // A damaged stream, a picture too big for memory, a tint transform that throws, a picture the
      // renderer can't draw: left as it was, and reported.
      return LEFT;
    }
  }

  /**
   * Route C: a palette of grays with an entry for each possible sample, the picture's /Decode
   * worked in, so its data (and a colour key, in sample values) stays as it is.
   */
  table(image, space, bits) {
    const max = (1 << bits) - 1;
    const decode = this.decodeOf(image, 1) ?? space.defaultDecode(bits);
    const levels = new Uint8Array(max + 1);
    try {
      for (let s = 0; s <= max; s++) levels[s] = GrayMath.level(space.gray([Math.fround(decode[0] + (s * (decode[1] - decode[0])) / max)]));
    } catch (e) {
      if (e instanceof ColourError) return LEFT;
      throw e;
    }
    const a = PDFArray.withContext(this.ctx);
    a.push(N('Indexed'));
    a.push(N('DeviceGray'));
    a.push(PDFNumber.of(max));
    a.push(PDFHexString.fromBytes(levels));
    image.dict.set(N('ColorSpace'), a);
    image.dict.delete(N('Decode'));
    return CHANGED;
  }

  /**
   * Route D: the samples a row at a time to 8-bit gray rows deflated with the PNG predictors; a
   * colour key's masked pixels go, as the rows are read, into a one-bit stencil that takes the key's
   * place as /Mask. Rows the data lacks are read as zeros; data that can't be read whole leaves the
   * picture as it was. Nothing of the picture changes until both are whole.
   */
  async rows(image, space, bits, width, height, matte) {
    const ctx = this.ctx;
    const dict = image.dict;
    if (width * height > MAX_ROW_PIXELS) return LEFT;
    let key = null;
    const keyValue = get(ctx, dict, 'Mask');
    if (keyValue instanceof PDFArray) {
      const f = floats(ctx, keyValue);
      if (!f) return LEFT;
      key = f.map((v) => Math.floor(v + 0.5));
    }
    const pixels = new GrayPixels(space, bits, this.decodeOf(image, space.components), key);
    const rowBytes = pixels.rowBytes(width);
    const packed = new Uint8Array(rowBytes);
    let gray = new Uint8Array(width);
    let previous = new Uint8Array(width);
    const candidates = Array.from({ length: 5 }, () => new Uint8Array(width));
    const maskBytes = (width + 7) >> 3;
    const masked = key ? new Uint8Array(maskBytes) : null;
    const data = deflater();
    const stencil = key ? deflater() : null;
    const filterByte = new Uint8Array(1);
    let filled = 0;
    let y = 0;
    let started = performance.now();
    const takeRow = () => {
      pixels.row(packed, width, gray, masked);
      const filter = filterRow(gray, previous, 1, candidates);
      filterByte[0] = filter;
      data.push(filterByte);
      data.push(candidates[filter]);
      if (masked) stencil.push(masked);
      [previous, gray] = [gray, previous];
      y++;
    };
    const sink = {
      push(chunk) {
        let at = 0;
        while (at < chunk.length && y < height) {
          const take = Math.min(rowBytes - filled, chunk.length - at);
          packed.set(chunk.subarray(at, at + take), filled);
          filled += take;
          at += take;
          if (filled === rowBytes) {
            filled = 0;
            takeRow();
          }
        }
        return y >= height;
      },
    };
    const filters = filtersOf(ctx, dict);
    const { complete } = await decodeTo(ctx, image.getContents(), filters, sink, { maxBytes: rowBytes * height + (1 << 20), signal: this.signal });
    if (!complete && y < height) return LEFT;
    // Rows the data lacks are read as zeros.
    if (y < height) {
      packed.fill(0, filled);
      takeRow();
      packed.fill(0);
      while (y < height) {
        takeRow();
        if ((y & 63) === 0 && performance.now() - started > 24) {
          await this.check();
          started = performance.now();
        }
      }
    }
    await this.check();
    replaceData(image, data.finish(), 'FlateDecode');
    dict.set(N('DecodeParms'), ctx.obj({ Predictor: 15, Colors: 1, BitsPerComponent: 8, Columns: width }));
    this.stored(image, width, height, matte);
    if (stencil) {
      const ref = ctx.register(PDFRawStream.of(ctx.obj({
        Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 1, ImageMask: true, Filter: 'FlateDecode',
      }), stencil.finish()));
      dict.set(N('Mask'), ref);
    }
    return CHANGED;
  }

  /**
   * Route E: an RGB JPEG (or one in a spot colour of one component) the browser decodes as a viewer
   * would, at the size it is stored at, /Decode and a CalRGB gamma applied per channel, to a gray
   * JPEG. Null when the browser can't read it as a viewer would: route F then draws it.
   */
  async jpeg(image, space, width, height, matte, names) {
    const ctx = this.ctx;
    const dict = image.dict;
    // A colour key needs the exact samples, which a JPEG doesn't keep.
    if (get(ctx, dict, 'Mask') instanceof PDFArray) return LEFT;
    let bytes = image.getContents();
    const filters = filtersOf(ctx, dict);
    if (filters.length > 1) {
      const r = await decodeAll(ctx, bytes, filters.slice(0, -1), { maxBytes: bytes.length * 64 + (1 << 20), signal: this.signal });
      if (!r.complete) return LEFT;
      bytes = r.bytes;
    }
    const colorTransform = paramInt(ctx, filters[filters.length - 1]?.params, 'ColorTransform', undefined);
    const facts = jpegFacts(bytes);
    if (!canDecode(facts, space.components, width, height, colorTransform)) return null;
    const plain = this.isPlain(image);
    const [targetWidth, targetHeight] = this.storedSize(image, width, height, plain, matte != null);
    const decoded = await decodeJpegImage(bytes, { width, height }, targetWidth, targetHeight);
    if (!decoded) return null;
    checkCancelled(this.signal);
    const pixels = await this.grayOf(decoded, space, this.decodeOf(image, space.components));
    await this.storeJpeg(image, pixels, plain, matte);
    return CHANGED;
  }

  /** No /SMask and no /Mask: the Compress level decides its size and quality. */
  isPlain(image) {
    return image.dict.get(N('SMask')) === undefined && image.dict.get(N('Mask')) === undefined;
  }

  /**
   * The size routes E and F store a `width` by `height` picture at: a plain one the size Compress's
   * own pass gives it at the level (for the largest space it fills), never more than 8 million
   * pixels and never enlarged; one with a mask its own, halved while it has more than 8 million
   * pixels, unless its soft mask has /Matte (a soft mask with /Matte must match its picture).
   */
  storedSize(image, width, height, plain, matte) {
    if (plain) {
      let [w, h] = this.size(width, height, this.extentOf(image));
      if (w * h > MAX_PIXELS) {
        const fit = Math.sqrt(MAX_PIXELS / (width * height));
        w = Math.max(1, Math.floor(width * fit));
        h = Math.max(1, Math.floor(height * fit));
      }
      return [w, h];
    }
    let w = width;
    let h = height;
    if (!matte) {
      while (w * h > MAX_PIXELS && w > 1 && h > 1) {
        w = Math.max(1, Math.floor(w / 2));
        h = Math.max(1, Math.floor(h / 2));
      }
    }
    return [w, h];
  }

  /** `pixels` as a gray JPEG in place of the picture's data, at the level's quality when it is plain, else 85. */
  async storeJpeg(image, pixels, plain, matte) {
    const quality = plain ? Math.min(100, Math.max(1, Math.round(this.level.quality))) : MASKED_QUALITY;
    const bytes = await encodeJpeg(pixels, { quality, gray: true, signal: this.signal });
    replaceData(image, bytes, 'DCTDecode');
    this.stored(image, pixels.width, pixels.height, matte);
  }

  /**
   * Route F: a picture the browser doesn't read as the PDF means it (JPEG 2000, a four-component
   * JPEG and the like) drawn alone by pdf.js, as viewers show it, at the size storedSize gives, to
   * a gray JPEG; `bare`, a JPEG 2000 without /ColorSpace whose every pixel comes back gray, is gray
   * already and stays as it is. pdf.js draws nothing for a picture it can't decode, so the picture
   * must come back opaque; if not, it is left as it was. A colour key and a picture of more than 40
   * million pixels are left too.
   */
  async rendered(image, width, height, matte, bare) {
    const ctx = this.ctx;
    if (get(ctx, image.dict, 'Mask') instanceof PDFArray) return LEFT;
    if (width * height > MAX_RENDERED_PIXELS) return LEFT;
    const plain = this.isPlain(image);
    const [targetWidth, targetHeight] = this.storedSize(image, width, height, plain, matte != null);
    const alone = await this.alone(image, targetWidth, targetHeight);
    checkCancelled(this.signal);
    const pixels = { width: targetWidth, height: targetHeight, pixels: new Uint8Array(targetWidth * targetHeight) };
    const colour = await this.drawn(alone, pixels);
    if (colour === null) return LEFT;
    if (bare && !colour) return AS_IT_WAS;
    await this.storeJpeg(image, pixels, plain, matte);
    return CHANGED;
  }

  /**
   * A PDF of one page, `width` by `height` points, that the picture fills: a copy of it (its data as
   * stored and its dictionary, what that refers to copied too), but for its masks and what concerns
   * only the document it is in.
   */
  async alone(image, width, height) {
    const temp = await PDFDocument.create({ updateMetadata: false });
    const target = temp.context;
    const copied = new Map();
    const dict = target.obj({});
    for (const [key, value] of image.dict.entries()) {
      if (NOT_COPIED.has(key.decodeText())) continue;
      dict.set(key, copyInto(this.ctx, target, value, copied));
    }
    const picture = target.register(PDFRawStream.of(dict, image.getContents()));
    const page = temp.addPage([width, height]);
    page.node.set(N('Resources'), target.obj({ XObject: { Im: picture } }));
    page.node.set(N('Contents'), target.register(target.flateStream(`q ${width} 0 0 ${height} 0 0 cm /Im Do Q`)));
    return temp.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
  }

  /**
   * Draws the one-page PDF `bytes` into `gray` (a byte a pixel), a band of at most a million pixels
   * at a time on a transparent canvas, each pixel's gray by GrayMath.rgb8. Null when the picture
   * wasn't drawn: a pixel not fully opaque but on the picture's outer edge (which a renderer may
   * leave partly uncovered, and which then takes the gray of the pixel inside it; a picture 2
   * pixels or less across must be opaque everywhere). Else whether a pixel came back in colour.
   */
  async drawn(bytes, gray) {
    const { width, height, pixels } = gray;
    const inside = width > 2 && height > 2;
    const bandHeight = Math.max(1, Math.min(height, Math.floor(BAND_PIXELS / width)));
    const uncovered = [];
    let colour = false;
    let doc = null;
    let canvas = null;
    try {
      // pdf.js is loaded only when a picture needs it.
      const { openPdfJs } = await import('../../lib/pdfjs.js');
      doc = await openPdfJs(bytes);
      const page = await doc.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      canvas = newCanvas(width, bandHeight);
      const context = context2d(canvas, { willRead: true });
      for (let top = 0; top < height; top += bandHeight) {
        await this.check();
        const rows = Math.min(bandHeight, height - top);
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, width, bandHeight);
        const task = page.render({
          canvasContext: context,
          canvas,
          viewport,
          transform: [1, 0, 0, 1, 0, -top],
          intent: 'display',
          background: 'rgba(0,0,0,0)',
        });
        const abort = () => task.cancel();
        this.signal?.addEventListener('abort', abort);
        try {
          await task.promise;
        } finally {
          this.signal?.removeEventListener('abort', abort);
        }
        checkCancelled(this.signal);
        const data = context.getImageData(0, 0, width, rows).data;
        for (let dy = 0; dy < rows; dy++) {
          const y = top + dy;
          const edgeRow = y === 0 || y === height - 1;
          for (let x = 0, i = dy * width * 4; x < width; x++, i += 4) {
            if (data[i + 3] !== 255) {
              if (inside && (edgeRow || x === 0 || x === width - 1)) {
                uncovered.push(y * width + x);
                continue;
              }
              return null;
            }
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            if (Math.max(r, g, b) - Math.min(r, g, b) > GRAY_SPREAD) colour = true;
            pixels[y * width + x] = GrayMath.rgb8(r, g, b);
          }
        }
      }
    } catch (e) {
      // Cancelled while pdf.js drew (it then says its drawing was cancelled), or what it throws
      // for a picture it can't draw.
      checkCancelled(this.signal);
      if (isCancel(e)) throw e;
      return null;
    } finally {
      release(canvas);
      if (doc) await doc.loadingTask.destroy().catch(() => {});
    }
    for (const i of uncovered) {
      const x = Math.min(width - 2, Math.max(1, i % width));
      const y = Math.min(height - 2, Math.max(1, Math.floor(i / width)));
      pixels[i] = pixels[y * width + x];
    }
    return colour;
  }

  /**
   * The gray of each pixel of `image` (opaque RGBA): each channel through `decode` and, for CalRGB,
   * its gamma (a table of 256 per channel), then GrayMath.rgb8; for a spot colour of one component,
   * the sample (the JPEG's own gray, or the luma of its three channels) through the tint's table.
   */
  async grayOf(image, space, decode) {
    const { width, height, data } = image;
    const out = new Uint8Array(width * height);
    const ranges = decode ?? space.defaultDecode(8);
    const decoded = (channel, s) => Math.fround(ranges[2 * channel] + (s * (ranges[2 * channel + 1] - ranges[2 * channel])) / 255);
    let started = performance.now();
    const slice = async (y) => {
      if ((y & 63) === 0 && performance.now() - started > 24) {
        await this.check();
        started = performance.now();
      }
    };
    if (space.components === 1) {
      const table = new Uint8Array(256);
      for (let s = 0; s < 256; s++) table[s] = GrayMath.level(space.gray([decoded(0, s)]));
      for (let y = 0; y < height; y++) {
        await slice(y);
        for (let x = 0, p = y * width, i = p * 4; x < width; x++, p++, i += 4) out[p] = table[GrayMath.rgb8(data[i], data[i + 1], data[i + 2])];
      }
      return { width, height, pixels: out };
    }
    const gamma = space.kind === 'calRgb' ? space.gamma : null;
    const tables = [0, 1, 2].map((c) => {
      const t = new Uint8Array(256);
      for (let s = 0; s < 256; s++) {
        const value = decoded(c, s);
        t[s] = GrayMath.level(gamma ? GrayMath.gamma(value, c < gamma.length ? gamma[c] : 1) : value);
      }
      return t;
    });
    const [red, green, blue] = tables;
    for (let y = 0; y < height; y++) {
      await slice(y);
      for (let x = 0, p = y * width, i = p * 4; x < width; x++, p++, i += 4) out[p] = GrayMath.rgb8(red[data[i]], green[data[i + 1]], blue[data[i + 2]]);
    }
    return { width, height, pixels: out };
  }

  /**
   * What every route that stores new data sets: its size, 8 bits, DeviceGray, no /Decode and no
   * /Alternates; a soft mask's /Matte becomes its gray. /SMask, a /Mask stream, /Interpolate, /OC,
   * /StructParent and /Metadata stay.
   */
  stored(image, width, height, matte) {
    const dict = image.dict;
    dict.set(N('Width'), PDFNumber.of(width));
    dict.set(N('Height'), PDFNumber.of(height));
    dict.set(N('BitsPerComponent'), PDFNumber.of(8));
    dict.set(N('ColorSpace'), N('DeviceGray'));
    dict.delete(N('Decode'));
    dict.delete(N('Alternates'));
    if (matte != null) {
      const mask = get(this.ctx, dict, 'SMask');
      if (mask instanceof PDFStream) mask.dict.set(N('Matte'), this.ctx.obj([PDFNumber.of(Number(pdfNumber(matte)))]));
    }
  }

  /** The picture's /Decode when it has two numbers for each of `components`; null to use the space's own. */
  decodeOf(image, components) {
    const d = floats(this.ctx, get(this.ctx, image.dict, 'Decode'));
    return d && d.length >= 2 * components ? d : null;
  }
}

/**
 * `value` copied from the document of `from` into the context `to`: dictionaries and arrays copied,
 * references to objects copied once each (`copied`), streams with their data as stored.
 */
function copyInto(from, to, value, copied, depth = 0) {
  if (depth > 32) return PDFNumber.of(0);
  if (value instanceof PDFRef) {
    if (copied.has(value.tag)) return copied.get(value.tag);
    const target = from.lookup(value);
    if (target === undefined) return PDFNumber.of(0);
    const ref = to.nextRef();
    copied.set(value.tag, ref);
    to.assign(ref, copyInto(from, to, target, copied, depth + 1));
    return ref;
  }
  if (value instanceof PDFStream) {
    const dict = copyInto(from, to, value.dict, copied, depth + 1);
    return PDFRawStream.of(dict, value.getContents());
  }
  if (value instanceof PDFDict) {
    const dict = to.obj({});
    for (const [k, v] of value.entries()) dict.set(k, copyInto(from, to, v, copied, depth + 1));
    return dict;
  }
  if (value instanceof PDFArray) {
    const a = PDFArray.withContext(to);
    for (let i = 0; i < value.size(); i++) a.push(copyInto(from, to, value.get(i), copied, depth + 1));
    return a;
  }
  return value;
}

/** A Zlib deflater rows are pushed into, a few hundred kilobytes at a time; finish() gives the whole zlib data. */
function deflater() {
  const chunks = [];
  let size = 0;
  const z = new Zlib({ level: 6 });
  z.ondata = (chunk) => {
    chunks.push(chunk);
    size += chunk.length;
  };
  const pending = new Uint8Array(1 << 18);
  let filled = 0;
  const flush = (final) => {
    z.push(pending.slice(0, filled), final);
    filled = 0;
  };
  return {
    push(bytes) {
      let at = 0;
      while (at < bytes.length) {
        const take = Math.min(pending.length - filled, bytes.length - at);
        pending.set(bytes.subarray(at, at + take), filled);
        filled += take;
        at += take;
        if (filled === pending.length) flush(false);
      }
    },
    finish() {
      flush(true);
      const out = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      return out;
    },
  };
}

const padded = (values, n) => (values.length >= n ? values : [...values, ...new Array(n - values.length).fill(0)]);

