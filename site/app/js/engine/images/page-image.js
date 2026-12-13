// Pages and ID sides share the encoding path. The layout decides the scale only when
// picture compression is on. The full-size option never halves a picture on allocation failure.
import { UserError, checkCancelled } from '../../core/errors.js';
import { COMPRESSION, imageTransform, scaledSize, swapsAxes } from './page-layout.js';
import { lookGen, lookAdjustments, isBilevel, isColour } from './looks.js';
import { encodeJpeg, flateRaster, flateBits, isGray } from './encode.js';
import { encodeBitImage } from './ccitt.js';
import {
  isJpeg, exifOrientation, parseJpeg, stripJpeg, jpegStrippedSize, jpegIsSrgb, isLossyOpaqueWebp, InvalidJpegError,
} from './jpeg.js';
import { openPageSource, release } from './page-source.js';
import { context2d, runAsync } from './canvas.js';

/** With compression on, a larger page is halved until it fits this limit. */
const MAX_PIXELS = 40_000_000;

/** How many times a page is halved, at most, when the browser runs out of memory for it. */
const MAX_HALVINGS = 5;

function styled(item) {
  const { brightness, contrast } = lookAdjustments(item);
  return (item.look ?? 'original') !== 'original' || brightness !== 0 || contrast !== 0;
}

/**
 * For an unchanged JPEG the PDF only needs the cleaned stream and the dimensions.
 * Decode pixels as well if the caller wants access to them for text recognition.
 */
export async function openPicture(item, { sizeHint, compressPictures = true, onPage }) {
  if (!compressPictures && !onPage && !item.source && !styled(item) && item.bytes && isJpeg(item.bytes)) {
    const exif = item.exifOrientation ?? exifOrientation(item.bytes);
    const direct = originalJpeg({ bytes: item.bytes, exif }, item, Infinity);
    if (direct) {
      const swap = swapsAxes(direct.transform);
      return {
        direct,
        shownWidth: swap ? direct.height : direct.width,
        shownHeight: swap ? direct.width : direct.height,
        close() {},
      };
    }
  }
  return openPageSource(item, { sizeHint: compressPictures ? sizeHint : null });
}

/** The page or side's image, either sized for its rectangle or kept at full resolution. */
export async function pageImage(item, source, scale, compression, signal, compressPictures = true) {
  if (source.direct) return source.direct;
  const quality = COMPRESSION[compression].jpegQuality;
  const look = item.look ?? 'original';
  const adjustments = lookAdjustments(item);
  if (!compressPictures) {
    try {
      if (styled(item)) return await withLook(source, 1, look, adjustments, null, signal);
      if (source.type === 'jpeg' && !item.source) {
        const direct = originalJpeg(source, item, Infinity);
        if (direct) return direct;
      }
      return raster(source);
    } catch (e) {
      if (isOutOfMemory(e)) throw new UserError('msg_out_of_memory');
      throw e;
    }
  }
  if (styled(item)) return halving(scale, (s) => withLook(source, s, look, adjustments, quality, signal));
  const compressed = await halving(scale, (s) => compressedJpeg(source, s, quality));
  checkCancelled(signal);
  if (source.type === 'jpeg' && source.bytes) {
    return originalJpeg(source, item, compressed.data.length) ?? compressed;
  }
  // Small PNGs (screenshots of plain colours, diagrams) can beat JPEG; keep those lossless. The
  // app stores GIF, BMP and lossless or see-through WebP as PNG when they are picked, so they count too.
  const lossless = source.type === 'png' || source.type === 'gif' || source.type === 'bmp' ||
    (source.type === 'webp' && !isLossyOpaqueWebp(source.bytes));
  if (lossless && source.bytes && source.bytes.length <= compressed.data.length && scale >= 1) {
    try {
      return raster(source);
    } catch (e) {
      if (!isOutOfMemory(e)) throw e;
    }
  }
  return compressed;
}

/** Runs make(scale), halving the scale while the browser runs out of memory for the picture. */
async function halving(scale, make) {
  let s = scale;
  for (let halvings = 0; ; halvings++) {
    try {
      return await make(s);
    } catch (e) {
      if (!isOutOfMemory(e) || halvings >= MAX_HALVINGS) {
        if (isOutOfMemory(e)) throw new UserError('msg_out_of_memory');
        throw e;
      }
      s /= 2;
    }
  }
}

function isOutOfMemory(e) {
  return (e instanceof UserError && e.key === 'msg_out_of_memory') || (e instanceof RangeError && /memory|allocat|buffer|size/i.test(e.message));
}

/** The size the pixels are drawn at for `scale` of the picture's full size, at most MAX_PIXELS. */
function targetSize(source, scale) {
  let [w, h] = scaledSize(source.fullWidth, source.fullHeight, scale);
  while (w * h > MAX_PIXELS) {
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
  }
  return [w, h];
}

/** The picture drawn at `scale`, flattened onto white and encoded as JPEG. */
async function compressedJpeg(source, scale, quality) {
  const [w, h] = targetSize(source, scale);
  const canvas = source.draw(w, h);
  try {
    const data = await encodeJpeg(canvas, { quality });
    return jpegImage(data, source.transform);
  } finally {
    release(canvas);
  }
}

function jpegImage(data, transform) {
  const info = parseJpeg(data);
  return { kind: 'jpeg', data, info, width: info.width, height: info.height, transform };
}

/**
 * The original JPEG, stripped for embedding, if a PDF can show it as it is, its colours are sRGB
 * and it is no bigger than `maxSize` bytes; otherwise null.
 */
function originalJpeg(source, item, maxSize) {
  const bytes = source.bytes;
  // A PDF says how to read the colours (/DeviceRGB, as sRGB), and viewers ignore a profile in the
  // JPEG, so a wide-gamut photo would look dull. The compressed copy has been converted to sRGB.
  if (!jpegIsSrgb(bytes)) return null;
  try {
    const info = parseJpeg(bytes);
    // Sized first, so a big photo that can't beat the compressed copy isn't copied as well.
    if (!info.canEmbedDirectly || (maxSize !== Infinity && jpegStrippedSize(bytes) > maxSize)) return null;
    // As stored: the PDF turns it by its EXIF orientation, then the user's rotation.
    return { kind: 'jpeg', data: stripJpeg(bytes), info, width: info.width, height: info.height, transform: imageTransform(source.exif, item.rotation ?? 0) };
  } catch (e) {
    if (e instanceof InvalidJpegError) return null;
    throw e;
  }
}

/** The picture at its full size, stored losslessly. */
function raster(source) {
  const canvas = source.draw(source.fullWidth, source.fullHeight);
  try {
    const pixels = context2d(canvas, { willRead: true }).getImageData(0, 0, canvas.width, canvas.height);
    const gray = isGray(pixels);
    return { kind: 'raster', data: flateRaster(pixels, gray), gray, width: pixels.width, height: pixels.height, transform: source.transform };
  } finally {
    release(canvas);
  }
}

/**
 * The picture shrunk by `scale` with its look and adjustments: black and white a bit a pixel, grey
 * and other looks as JPEG at the selected quality, or losslessly at full size if quality is null.
 */
async function withLook(source, scale, look, adjustments, quality, signal) {
  const [w, h] = quality == null ? [source.fullWidth, source.fullHeight] : targetSize(source, scale);
  const canvas = source.draw(w, h);
  let pixels;
  try {
    pixels = context2d(canvas, { willRead: true }).getImageData(0, 0, canvas.width, canvas.height);
  } catch (e) {
    release(canvas);
    if (e instanceof RangeError) throw new UserError('msg_out_of_memory');
    throw e;
  }
  release(canvas);
  // A colour look is made in the pixels themselves, rather than in a second picture as large.
  const result = await runAsync(lookGen(pixels, look, adjustments, { inPlace: true }), { signal });
  const transform = source.transform;
  if (isBilevel(look)) return { kind: 'bilevel', bits: result.bits, width: result.bits.width, height: result.bits.height, transform };
  if (quality == null) {
    const gray = !isColour(look);
    const data = flateRaster(gray ? result.gray : result.imageData, gray);
    return { kind: 'raster', data, gray, width: w, height: h, transform };
  }
  if (!isColour(look)) {
    return jpegImage(await encodeJpeg(result.gray, { quality, gray: true, signal }), transform);
  }
  return jpegImage(await encodeJpeg(result.imageData, { quality }), transform);
}

/** The image XObject for a page's image (ImagePdfBuilder.writeImage). */
export function imageStream(context, image) {
  const size = { Type: 'XObject', Subtype: 'Image', Width: image.width, Height: image.height };
  if (image.kind === 'jpeg') {
    const dict = { ...size, BitsPerComponent: 8, ColorSpace: image.info.components === 1 ? 'DeviceGray' : 'DeviceRGB', Filter: 'DCTDecode' };
    if (image.info.isPlainRgb) dict.DecodeParms = { ColorTransform: 0 };
    return context.stream(image.data, dict);
  }
  if (image.kind === 'raster') {
    return context.stream(image.data, {
      ...size,
      BitsPerComponent: 8,
      ColorSpace: image.gray ? 'DeviceGray' : 'DeviceRGB',
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 15, Colors: image.gray ? 1 : 3, BitsPerComponent: 8, Columns: image.width },
    });
  }
  const g4 = encodeBitImage(image.bits);
  const flate = flateBits(image.bits);
  const bilevel = { ...size, BitsPerComponent: 1, ColorSpace: 'DeviceGray' };
  if (g4.length <= flate.length) {
    // 0 is black, as in DeviceGray (/BlackIs1 false).
    return context.stream(g4, { ...bilevel, Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: image.width, Rows: image.height } });
  }
  return context.stream(flate, {
    ...bilevel,
    Filter: 'FlateDecode',
    DecodeParms: { Predictor: 15, Colors: 1, BitsPerComponent: 1, Columns: image.width },
  });
}
