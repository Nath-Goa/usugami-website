// The PDF the converters draw, and the pictures in it: a port of the app's OfficePdf.kt (PagedPdf,
// OfficeImages, ImagePicture) and of OfficeText.kt's BitmapPicture and StandInPicture.
//
// At the selected compression level each picture is decoded once, at the resolution
// needed for its frame. With compression off the PDF keeps one original per part and
// applies the crop at draw time. Pages are drawn with the text engine (PdfCanvas).
import { createPdf, savePdf } from '../pdf-common.js';
import { PdfCanvas, embedImage, ensureFonts, fontsReady, layoutParagraphSync } from '../text/index.js';
import { imageFileType, IMAGE_MIME } from '../images/image-type.js';
import { readImageInfo, withoutExifOrientation } from '../images/image-meta.js';
import { COMPRESSION } from '../images/page-layout.js';
import { originalPicture, drawOriginal } from './original-picture.js';
import { tiffInfo, storeTiff } from './office-tiff.js';
import { makeCanvas, releaseCanvas, context2d, encodeCanvas } from '../images/image-canvas.js';
import { Zlib } from '../../lib/fflate.js';
import { checkCancelled } from '../../core/errors.js';
import { box } from './drawingml.js';

const f = Math.fround;

/** Pixels per inch a picture keeps where it is shown (Compress PDF's Recommended level). */
export const DPI = COMPRESSION.recommended.dpi;

/** JPEG quality pictures are stored at (Recommended's). */
export const JPEG_QUALITY = COMPRESSION.recommended.jpegQuality / 100;

/** Limits for pictures decoded with compression on (OfficeImages). */
export const MAX_SIDE = 2400;
export const MAX_PIXELS = 12000000;

/** Pictures claiming more pixels than this aren't decoded: what a crafted file claims to make a browser run out of memory. */
export const MAX_DECODE_PIXELS = 220000000;

/**
 * Pictures whose lossless stream is smaller than this stay lossless (Compress PDF leaves streams
 * under 2 KB as they are): small flat pictures, such as logos and diagrams, shown large.
 */
export const MIN_JPEG_BYTES = 2048;

const roundToInt = (x) => Math.round(x);
const clampInt = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------------------------
// Pages

/**
 * The PDF a conversion draws: pages one after another (the app's PagedPdf). Page sizes are
 * whole points, as Android's PDF writer makes them.
 */
export class OfficePdf {
  /** A new, empty PDF. */
  static async create() {
    return new OfficePdf(await createPdf());
  }

  constructor(doc) {
    this.doc = doc;
    this.page = null;
    this.canvas = null;
    this.pageCount = 0;
  }

  /** Starts a page `width` × `height` points big, and returns its canvas (points, top-left origin). */
  startPage(width, height) {
    if (this.page) throw new Error('A page is already open');
    const w = Math.max(1, roundToInt(Number.isFinite(width) ? width : 1));
    const h = Math.max(1, roundToInt(Number.isFinite(height) ? height : 1));
    this.page = this.doc.addPage([w, h]);
    this.canvas = new PdfCanvas(this.page);
    return this.canvas;
  }

  finishPage() {
    if (!this.page) return;
    this.page = null;
    this.canvas = null;
    this.pageCount++;
  }

  /**
   * Finishes the last page and saves the PDF (fonts are subset and pictures written here):
   * { bytes, pageCount }. `onProgress(pages, pages, { compressing: true })` is told first, as the
   * app's progress shows its last step.
   */
  async finish({ onProgress, signal } = {}) {
    this.finishPage();
    checkCancelled(signal);
    onProgress?.(this.pageCount, this.pageCount, { compressing: true });
    const bytes = await savePdf(this.doc);
    checkCancelled(signal);
    return { bytes, pageCount: this.pageCount };
  }
}

// ---------------------------------------------------------------------------------------------
// Pictures

/** How `open` gives a part's bytes: an OfficePackage or ZipArchive, or a function. */
function opener(source) {
  if (typeof source === 'function') return source;
  if (source && typeof source.bytes === 'function') return (path) => source.bytes(path);
  throw new TypeError('OfficeImages needs an OfficePackage, a ZipArchive or a function giving bytes');
}

/** The size a picture `w` × `h` is decoded at to be shown at `targetW` × `targetH` pixels (OfficeImages.decode). */
export function decodedSize(w, h, targetW, targetH) {
  let sample = 1;
  while (Math.floor(w / (sample * 2)) >= targetW && Math.floor(h / (sample * 2)) >= targetH) sample *= 2;
  while (Math.floor(w / sample) * Math.floor(h / sample) > MAX_PIXELS) sample *= 2;
  let dw = Math.max(1, Math.floor(w / sample));
  let dh = Math.max(1, Math.floor(h / sample));
  // Still well over the size shown: scaled down the rest of the way.
  const scale = Math.max(targetW / dw, targetH / dh);
  if (scale < 0.8) {
    dw = Math.max(1, roundToInt(dw * scale));
    dh = Math.max(1, roundToInt(dh * scale));
  }
  return [dw, dh];
}

/**
 * Pictures from the document, once per size and crop or once per original. `source` gives a part's bytes: an OfficePackage, a ZipArchive, or
 * `(path) => Promise<Uint8Array | null>`.
 */
export class OfficeImages {
  constructor(source, doc, { signal, compressPictures = true, compression = 'recommended' } = {}) {
    this.original = compressPictures === false;
    const level = Object.hasOwn(COMPRESSION, compression) ? COMPRESSION[compression] : COMPRESSION.recommended;
    this.dpi = level.dpi;
    this.quality = level.jpegQuality / 100;
    this.open = opener(source);
    this.doc = doc;
    this.signal = signal;
    this.cache = new Map();
  }

  /**
   * The picture in part `path`, to be shown `width` × `height` points big, decoded and put into the
   * PDF: { ref, width, height } (pixels) to draw with canvas.drawImage, or null when the browser
   * can't decode it (EMF and WMF drawings, damaged files). With compression on,
   * the part hidden by a positive crop is removed from the PDF (cut: true). With
   * compression off, the original image is shared across frames, clipped on the page.
   */
  image(path, width, height, crop = null) {
    const targetW = clampInt(roundToInt((width / 72) * this.dpi) || 1, 1, MAX_SIDE);
    const targetH = clampInt(roundToInt((height / 72) * this.dpi) || 1, 1, MAX_SIDE);
    const cut = crop && crop.some((v) => v > 0) ? crop : null;
    const key = this.original ? path : `${path}@${targetW}×${targetH}${cut ? '#' + cut.join(',') : ''}`;
    let found = this.cache.get(key);
    if (!found) {
      found = this.decode(path, targetW, targetH, cut).catch((e) => {
        if (e?.name === 'CancelledError') throw e;
        return null;
      });
      this.cache.set(key, found);
    }
    return found;
  }

  /** A loaded ImagePicture of part `path`, shown `width` × `height` points big, with `crop` cut off. */
  async picture(path, width, height, crop = null) {
    return new ImagePicture(this, path, width, height, crop).load();
  }

  async decode(path, targetW, targetH, crop = null) {
    checkCancelled(this.signal);
    const bytes = await this.open(path);
    checkCancelled(this.signal);
    if (!bytes || !bytes.length) return null;
    const type = imageFileType(bytes.subarray(0, 64));
    if (!type) {
      const tiff = this.original && tiffInfo(bytes, MAX_DECODE_PIXELS);
      return tiff ? storeTiff(this.doc.context, bytes, tiff, this.signal) : null;
    }
    const info = readImageInfo(bytes, type);
    if (info.width > 0 && info.height > 0 && info.width * info.height > MAX_DECODE_PIXELS) return null;
    if (this.original) return originalPicture(this.doc, bytes, type, info, this.signal);
    // As Android decodes pictures for the app: without turning them by their EXIF orientation.
    const plain = type === 'jpeg' || type === 'webp' || type === 'png' ? withoutExifOrientation(bytes, type, info) : bytes;
    const blob = new Blob([plain], { type: IMAGE_MIME[type] });
    let w = info.width;
    let h = info.height;
    let bitmap;
    if (w > 0 && h > 0) {
      const [dw, dh] = decodedSize(w, h, targetW, targetH);
      bitmap = await createImageBitmap(blob, dw === w && dh === h ? {} : { resizeWidth: dw, resizeHeight: dh, resizeQuality: 'high' });
      w = dw;
      h = dh;
    } else {
      bitmap = await createImageBitmap(blob);
      if (bitmap.width * bitmap.height > MAX_DECODE_PIXELS) {
        bitmap.close?.();
        return null;
      }
      [w, h] = decodedSize(bitmap.width, bitmap.height, targetW, targetH);
    }
    checkCancelled(this.signal);
    // The picture at its size, on a canvas of its own: read for its pixels, and encoded as a JPEG.
    const canvas = makeCanvas(w, h);
    try {
      const ctx = context2d(canvas, { willReadFrequently: true });
      // A browser that doesn't resize while decoding: scaled here.
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close?.();
      bitmap = null;
      const part = crop ? cropPixels(crop, w, h) : null;
      if (!part) return await storePicture(this.doc, canvas, ctx.getImageData(0, 0, w, h).data, w, h, this.quality);
      // Only the part that shows, on a canvas of its own.
      const shown = makeCanvas(part.width, part.height);
      try {
        const sctx = context2d(shown, { willReadFrequently: true });
        sctx.drawImage(canvas, part.x, part.y, part.width, part.height, 0, 0, part.width, part.height);
        const stored = await storePicture(this.doc, shown, sctx.getImageData(0, 0, part.width, part.height).data, part.width, part.height, this.quality);
        return { ...stored, cut: true };
      } finally {
        releaseCanvas(shown);
      }
    } finally {
      bitmap?.close?.();
      releaseCanvas(canvas);
    }
  }
}

/**
 * The pixels of a `w` × `h` picture left by `crop` (the share of each side cut off, [left, top,
 * right, bottom]; a negative share cuts nothing), as { x, y, width, height }, or null when that is
 * the whole picture or nothing of it.
 */
function cropPixels(crop, w, h) {
  const left = clampInt(roundToInt(crop[0] * w), 0, w - 1);
  const top = clampInt(roundToInt(crop[1] * h), 0, h - 1);
  const right = clampInt(roundToInt(w - crop[2] * w), 1, w);
  const bottom = clampInt(roundToInt(h - crop[3] * h), 1, h);
  if (!(right - left > 0 && bottom - top > 0)) return null;
  if (left === 0 && top === 0 && right === w && bottom === h) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Puts the picture on `canvas` (its RGBA `data`, `w` × `h`) into `doc` as Compress PDF's
 * selected level does, as a JPEG when that is smaller than the
 * picture stored losslessly and the lossless stream is MIN_JPEG_BYTES or more
 * (PdfToolsEngine.compressResources), else losslessly; with transparency, always losslessly with
 * its soft mask (Compress PDF leaves masked pictures as they are). Returns { ref, width, height,
 * format } for PdfCanvas.drawImage.
 */
async function storePicture(doc, canvas, data, w, h, quality) {
  let alpha = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      alpha = true;
      break;
    }
  }
  if (alpha) return embedImage(doc, canvas, { format: 'png' });
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    rgb[j] = data[i];
    rgb[j + 1] = data[i + 1];
    rgb[j + 2] = data[i + 2];
  }
  let jpeg = null;
  try {
    jpeg = await encodeCanvas(canvas, 'jpeg', quality);
  } catch {
    jpeg = null;
  }
  // Deflated only as far as needed to tell: once past the JPEG's size (and 2 KB), the JPEG it is.
  const lossless = deflateBelow(rgb, jpeg ? Math.max(MIN_JPEG_BYTES, jpeg.length + 1) : Infinity);
  const ctx = doc.context;
  const dict = { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 };
  if (lossless) return { ref: ctx.register(ctx.stream(lossless, { ...dict, Filter: 'FlateDecode' })), width: w, height: h, format: 'png' };
  return { ref: ctx.register(ctx.stream(jpeg, { ...dict, Filter: 'DCTDecode' })), width: w, height: h, format: 'jpeg' };
}

/** `bytes` as a zlib stream (a PDF's FlateDecode), or null as soon as it reaches `limit` bytes. */
export function deflateBelow(bytes, limit = Infinity) {
  const parts = [];
  let size = 0;
  const zlib = new Zlib({ level: 6 }, (chunk) => {
    parts.push(chunk);
    size += chunk.length;
  });
  const STEP = 64 * 1024;
  for (let p = 0; p < bytes.length || p === 0; p += STEP) {
    const end = Math.min(bytes.length, p + STEP);
    zlib.push(bytes.subarray(p, end), end >= bytes.length);
    if (size >= limit) return null;
  }
  if (size >= limit) return null;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * `image` (anything canvas.drawImage takes: an ImageBitmap, a canvas, what OfficeImages.image
 * gives), or the part of it in `crop` ({ x, y, width, height } in its pixels), stretched over the
 * rectangle it is drawn in.
 */
export class BitmapPicture {
  constructor(image, crop = null) {
    this.image = image;
    this.crop = crop;
  }

  draw(canvas, rect) {
    const r = box(rect);
    if (!(r.width > 0 && r.height > 0)) return;
    canvas.imageSmoothingEnabled = true;
    const c = this.crop;
    if (c) canvas.drawImage(this.image, c.x, c.y, c.width, c.height, r.x, r.y, r.width, r.height);
    else canvas.drawImage(this.image, r.x, r.y, r.width, r.height);
  }
}

const STAND_IN_FILL = 0xfff1f1f1;
const STAND_IN_LINE = 0xffc8c8c8;
const STAND_IN_TEXT = 0xff757575;

/** A light grey box, with `caption` in it when there is one: for charts and the like. */
export class StandInPicture {
  constructor(caption = null) {
    this.caption = caption;
  }

  /** A stand-in whose caption's fonts are loaded, ready to draw. */
  static async create(caption = null) {
    return new StandInPicture(caption).prepare();
  }

  /** Loads the fonts the caption needs; draw() leaves out a caption whose fonts aren't loaded. */
  async prepare() {
    const text = this.caption?.trim();
    if (text) await ensureFonts(text, { size: 10 });
    return this;
  }

  draw(canvas, rect) {
    const r = box(rect);
    canvas.fillStyle = STAND_IN_FILL;
    canvas.fillRect(r.x, r.y, r.width, r.height);
    canvas.strokeStyle = STAND_IN_LINE;
    canvas.lineWidth = 0.75;
    canvas.lineCap = 'butt';
    canvas.lineJoin = 'miter';
    canvas.setLineDash([]);
    canvas.strokeRect(r.x, r.y, r.width, r.height);
    const text = this.caption?.trim();
    if (!text) return;
    const size = Math.min(10, r.height / 3, r.width / 6);
    if (size < 3) return;
    const style = { size, color: STAND_IN_TEXT };
    if (!fontsReady(text, style)) return;
    const layout = layoutParagraphSync({ text, base: style, width: Math.max(1, r.width * 0.9), align: 'center', maxLines: 3 });
    canvas.save();
    canvas.beginPath();
    canvas.rect(r.x, r.y, r.width, r.height);
    canvas.clip();
    layout.draw(canvas, r.x + r.width * 0.05, r.y + r.height / 2 - layout.height / 2);
    canvas.restore();
  }
}

/** A stand-in without a caption, for a picture that can't be decoded. */
StandInPicture.EMPTY = Object.freeze(new StandInPicture(null));

/**
 * A picture from the document, shown `width` × `height` points big, with the share of each side in
 * `crop` ([left, top, right, bottom]) cut off. load() decodes it (as the size shown asks); draw()
 * then draws it, or a grey box when it can't be decoded (or wasn't loaded).
 */
export class ImagePicture {
  constructor(images, path, width, height, crop = null) {
    this.images = images;
    this.path = path;
    this.width = width;
    this.height = height;
    this.crop = crop ?? null;
    const c = this.crop;
    const x = c ? f(f(1 - c[0]) - c[2]) : 1;
    const y = c ? f(f(1 - c[1]) - c[3]) : 1;
    this.shownX = c && x > 0.05 ? x : 1;
    this.shownY = c && y > 0.05 ? y : 1;
    this.image = undefined;
  }

  get loaded() {
    return this.image !== undefined;
  }

  async load() {
    if (this.image === undefined) this.image = await this.images.image(this.path, this.width / this.shownX, this.height / this.shownY, this.crop);
    return this;
  }

  draw(canvas, rect) {
    const r = box(rect);
    const image = this.image;
    if (!image) return StandInPicture.EMPTY.draw(canvas, r);
    const c = this.crop;
    if (image.transform) return drawOriginal(canvas, image, r, c);
    // A picture stored already cut to its crop (OfficeImages.image) is drawn whole.
    const source = c && !image.cut ? cropPixels(c, image.width, image.height) : null;
    // A side cropped by a negative share (Crop > Fit) leaves that much of the frame empty, rather
    // than the picture being stretched over it.
    let target = r;
    if (c && c.some((v) => v < 0) && this.shownX === f(f(1 - c[0]) - c[2]) && this.shownY === f(f(1 - c[1]) - c[3])) {
      const sx = this.shownX;
      const sy = this.shownY;
      const left = r.x + (r.width * (Math.max(c[0], 0) - c[0])) / sx;
      const top = r.y + (r.height * (Math.max(c[1], 0) - c[1])) / sy;
      const right = r.x + (r.width * (1 - Math.max(c[2], 0) - c[0])) / sx;
      const bottom = r.y + (r.height * (1 - Math.max(c[3], 0) - c[1])) / sy;
      target = { x: left, y: top, width: right - left, height: bottom - top };
    }
    new BitmapPicture(image, source).draw(canvas, target);
  }
}

/**
 * A picture (anything with draw(canvas, rect)) as an inline object for the text engine's
 * RichText.appendObject: it sits on the baseline, `width` × `height` points big (PictureSpan).
 */
export function inlinePicture(picture, width, height) {
  return {
    width,
    height,
    draw(target, rect) {
      picture.draw(target, rect);
    },
  };
}
