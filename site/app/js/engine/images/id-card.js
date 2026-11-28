// The page an ID card makes in a PDF of images: its front and back (or the front alone, after No
// back side) at the card's real size, the front above the back, on one page. A port of the app's
// IdCardLayout.kt (where the sides go), PageGroups.kt (which images share a page),
// Compressor.scaleFor with its detail (how many pixels a side keeps), PdfExporter.writeCard and
// ImagePdfBuilder.addPage(drawings) (the page itself).
//
// The sides come cropped: the app crops a card's side as it crops any page (crop.js cropImage), only
// the crop screen's hints speak of the card. Each side is stored as build-pdf.js stores a page
// (PdfExporter.loadPage), at the size it has on the card's page: with its look, or as the smaller of
// a compressed copy and the original. That code is build-pdf.js's, kept here line for line, as
// build-pdf.js doesn't export it.
import { PDFName } from '../../lib/pdf-lib.js';
import { createPdf, savePdf } from '../pdf-common.js';
import { UserError, CancelledError, checkCancelled } from '../../core/errors.js';
import { sanitizeName, baseName } from '../../core/names.js';
import {
  PAGE_SIZES, MARGINS, COMPRESSION, MIN_PAGE_SIDE, layoutSettings, scaledSize, imagePlacement,
  imageTransform, swapsAxes, pdfNumber, pdfRound,
} from './page-layout.js';
import { lookGen, lookAdjustments, isBilevel, isColour, LOOKS } from './looks.js';
import { encodeJpeg, flateRaster, flateBits, isGray } from './encode.js';
import { encodeBitImage } from './ccitt.js';
import {
  parseJpeg, stripJpeg, jpegStrippedSize, jpegIsSrgb, isLossyOpaqueWebp, InvalidJpegError,
} from './jpeg.js';
import { openPageSource, renderShown, release } from './page-source.js';
import { context2d, runAsync } from './canvas.js';

/** An ID-1 card's long edge (ISO/IEC 7810: 85.60 mm x 53.98 mm): ID cards, driving licences, bank cards. */
export const CARD_LONG_MM = 85.6;

/** A bigger document's long edge: a passport's page (ID-3, 125 mm x 88 mm). */
export const LARGE_LONG_MM = 125;

/** Sides whose long edge is, on average, at least this many times the short one are a card's. */
export const MIN_CARD_RATIO = 1.48;

/** Between the front and the back. */
export const GAP_MM = 10;

/**
 * A side keeps this many times the compression level's pixels per inch: it is drawn small, and its
 * print is half the size of a letter's.
 */
export const DETAIL = 2;

/** The name a PDF gets when its own is blank (PdfExporter.DEFAULT_NAME, build-pdf.js's DEFAULT_NAME). */
const DEFAULT_NAME = 'Usugami';

/** What the PDF's Producer and Creator say (build-pdf.js's PRODUCER). */
const PRODUCER = 'Usugami';

/** At most this many pixels are drawn for a side; a larger one is halved until it fits. */
const MAX_PIXELS = 40_000_000;

/** How many times a side is halved, at most, when the browser runs out of memory for it. */
const MAX_HALVINGS = 5;

const points = (mm) => (mm * 72) / 25.4;

// ---- Where the sides go ----

/**
 * Where a card's sides go on their page (IdCardLayout.compute): at the card's real size, the front
 * above the back, each centred across the page and the pair centred down it, GAP_MM apart. A side's
 * long edge is CARD_LONG_MM and its other edge follows from its own proportions as cropped; sides
 * squarer than a card's (on average under MIN_CARD_RATIO) are a bigger document's, such as a
 * passport's page, and get LARGE_LONG_MM. When that doesn't fit inside the margins, both sides and
 * the gap shrink together until it does; nothing is enlarged past those sizes and nothing is cut.
 *
 * On a paper size the page is portrait unless `settings` asks for landscape (Auto is portrait for a
 * card's page). On Fit the page is as big as the sides at real size with the gap between them, plus
 * the margin in proportion, as Fit pages have it (page-layout.js).
 *
 * @param {Array<[number, number] | { width: number, height: number }>} sides each side's size in
 *   pixels as it shows (after EXIF orientation and the user's turn), front first; one or two
 * @param {{ pageSize?: string, orientation?: string, margin?: string }} [settings] as buildImagesPdf takes them
 * @returns {Array<{ pageWidth: number, pageHeight: number, imageX: number, imageY: number,
 *   imageWidth: number, imageHeight: number, imageTop: number }>} one per side, in points from the
 *   page's bottom-left, all with the same page box
 */
export function idCardLayout(sides, settings = {}) {
  if (!Array.isArray(sides) || sides.length < 1 || sides.length > 2) {
    throw new RangeError(`A card has one or two sides, not ${Array.isArray(sides) ? sides.length : sides}`);
  }
  const sizes = sides.map((s) => (Array.isArray(s) ? s : [s?.width, s?.height]));
  if (!sizes.every(([w, h]) => w > 0 && h > 0)) throw new RangeError(`Invalid side size ${JSON.stringify(sizes)}`);
  const s = layoutSettings(settings);

  const ratios = sizes.map(([w, h]) => Math.max(w, h) / Math.min(w, h));
  const card = ratios.reduce((sum, r) => sum + r, 0) / ratios.length >= MIN_CARD_RATIO;
  const long = points(card ? CARD_LONG_MM : LARGE_LONG_MM);
  // Each side's natural size: its long edge `long`, its other edge in its own proportions.
  const widths = [];
  const heights = [];
  for (const [w, h] of sizes) {
    if (w >= h) {
      widths.push(long);
      heights.push((long * h) / w);
    } else {
      heights.push(long);
      widths.push((long * w) / h);
    }
  }
  const gap = sizes.length === 2 ? points(GAP_MM) : 0;
  const contentW = Math.max(...widths);
  const contentH = heights.reduce((sum, h) => sum + h, 0) + gap;

  let pageW;
  let pageH;
  let scale;
  if (s.pageSize === 'fit') {
    // The margin in proportion to the content, as Fit pages have it.
    const m = (MARGINS[s.margin] / PAGE_SIZES.a4.shortSide) * Math.min(contentW, contentH);
    pageW = Math.max(contentW + 2 * m, MIN_PAGE_SIDE);
    pageH = Math.max(contentH + 2 * m, MIN_PAGE_SIDE);
    scale = 1;
  } else {
    const landscape = s.orientation === 'landscape';
    const size = PAGE_SIZES[s.pageSize];
    pageW = landscape ? size.longSide : size.shortSide;
    pageH = landscape ? size.shortSide : size.longSide;
    const m = MARGINS[s.margin];
    scale = Math.min(1, Math.min((pageW - 2 * m) / contentW, (pageH - 2 * m) / contentH));
  }

  // The group centred down the page, each side centred across it, the front on top.
  let top = (pageH - contentH * scale) / 2;
  return sizes.map((_, i) => {
    const w = widths[i] * scale;
    const h = heights[i] * scale;
    const imageY = pageH - top - h;
    top += h + gap * scale;
    return { pageWidth: pageW, pageHeight: pageH, imageX: (pageW - w) / 2, imageY, imageWidth: w, imageHeight: h, imageTop: pageH - imageY - h };
  });
}

/**
 * The factor (at most 1, never enlarging) to shrink a side by (Compressor.scaleFor with a detail):
 * `shownWidth` is its pixel width as it shows, `placedWidth` the points it is drawn wide on its
 * page; it keeps `detail` times the compression level's resolution.
 * @param {number} shownWidth
 * @param {number} placedWidth
 * @param {string} compression 'less' | 'recommended' | 'extreme'
 * @param {number} [detail]
 */
export function cardScaleFor(shownWidth, placedWidth, compression, detail = DETAIL) {
  const level = COMPRESSION[compression];
  if (!level) throw new RangeError(`Unknown compression ${compression}`);
  return Math.min(1, ((placedWidth / 72) * level.dpi * detail) / shownWidth);
}

// ---- Which images share a page ----

/** An image's card number: 0 (or none) when it is not a card's side. */
const cardNumber = (item) => item?.card;

/**
 * The pages a list of images makes, in order (PageGroups.pages): an image with no card number (0,
 * null or none) is a page of its own; images next to each other with the same card number are one
 * page, two at most (a third starts a new page). A card's side alone is a page of its own too, and
 * goes on a card's page (addCardPage).
 * @template T
 * @param {T[]} items
 * @param {(item: T) => any} [cardOf] the image's card number (default: its `card`)
 * @returns {T[][]}
 */
export function cardPages(items, cardOf = cardNumber) {
  const pages = [];
  let i = 0;
  while (i < items.length) {
    const number = cardOf(items[i]) || 0;
    const pairs = number !== 0 && i + 1 < items.length && (cardOf(items[i + 1]) || 0) === number;
    if (pairs) {
      pages.push([items[i], items[i + 1]]);
      i += 2;
    } else {
      pages.push([items[i]]);
      i += 1;
    }
  }
  return pages;
}

/**
 * `items` with `added` put right after the last image of its card, or at the end when it has no
 * card or its card has no image yet (PageGroups.withAdded): a card's back goes right after its
 * front, whatever came in meanwhile.
 * @template T
 * @param {T[]} items
 * @param {T} added
 * @param {(item: T) => any} [cardOf]
 * @returns {T[]}
 */
export function withAddedImage(items, added, cardOf = cardNumber) {
  const number = cardOf(added) || 0;
  let last = -1;
  if (number !== 0) {
    for (let i = items.length - 1; i >= 0; i--) {
      if ((cardOf(items[i]) || 0) === number) {
        last = i;
        break;
      }
    }
  }
  if (last < 0) return [...items, added];
  return [...items.slice(0, last + 1), added, ...items.slice(last + 1)];
}

// ---- The card's page ----

/**
 * Adds the page of an ID card with `sides` (front first; one or two) to `doc`, at the card's real
 * size (idCardLayout), each side shrunk for the room it takes there, keeping DETAIL times the
 * compression level's resolution (PdfExporter.writeCard). The sides are held, made small, until
 * their page is written. The front is drawn first, as /Im0, the back as /Im1.
 *
 * @param {import('../../lib/pdf-lib.js').PDFDocument} doc pdf-lib's document (createPdf())
 * @param {object[]} sides each as buildImagesPdf takes a page: { name, bytes?, source?,
 *   exifOrientation?, rotation?, look?, brightness?, contrast? }
 * @param {{ pageSize?: string, orientation?: string, margin?: string, compression?: string }} [settings]
 * @param {{ signal?: AbortSignal, onPage?: (pdfDoc: any, page: any, info: object) => (void | Promise<void>) }} [hooks]
 *   onPage is called once for each side, front first, once the page is drawn, with the info
 *   buildImagesPdf gives (index: the page's place in `doc`) and `side` (0 the front, 1 the back)
 * @returns {Promise<{ page: any, placements: object[] }>} pdf-lib's page, and where each side went
 *   ({ geometry, transform, matrix, toPage }), front first
 */
export async function addCardPage(doc, sides, settings = {}, hooks = {}) {
  checkSides(sides);
  const layout = layoutSettings(settings);
  const compression = settings.compression ?? 'recommended';
  if (!(compression in COMPRESSION)) throw new RangeError(`Unknown compression ${compression}`);
  const { signal, onPage } = hooks;
  checkCancelled(signal);
  const sources = [];
  try {
    for (const side of sides) {
      checkCancelled(signal);
      sources.push(await openSide(side, compression));
    }
    const geometries = idCardLayout(sources.map((s) => [s.shownWidth, s.shownHeight]), layout);
    const images = [];
    for (let i = 0; i < sides.length; i++) {
      checkCancelled(signal);
      const scale = cardScaleFor(sources[i].shownWidth, geometries[i].imageWidth, compression);
      images.push(await sideImage(sides[i], sources[i], scale, compression, signal));
      // Its pixels are needed again only to read text from (onPage).
      if (!onPage) sources[i].close();
    }
    checkCancelled(signal);
    const { page, placements } = drawPage(doc, images, geometries);
    if (onPage) {
      const index = doc.getPageCount() - 1;
      for (let i = 0; i < sides.length; i++) {
        const info = sideInfo(index, i, sides[i], sources[i], placements[i]);
        try {
          await onPage(doc, page, info);
        } finally {
          info.close();
        }
      }
    }
    return { page, placements };
  } finally {
    for (const source of sources) source.close();
  }
}

/**
 * A PDF of one ID card: its page alone (addCardPage), as the app makes a card that is the only
 * page, or one PDF per page. Named `settings.name`, or else after the front, as the app suggests.
 *
 * @param {object[]} sides front first; one or two, as addCardPage takes them
 * @param {{ pageSize?: string, orientation?: string, margin?: string, compression?: string,
 *   name?: string, created?: Date }} [settings] as buildImagesPdf takes them
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal,
 *   onPage?: (pdfDoc: any, page: any, info: object) => (void | Promise<void>) }} [hooks]
 *   onProgress counts images, as the app's does: 0 first, then both sides once the page is made
 * @returns {Promise<Array<{ name: string, bytes: Uint8Array, type: 'application/pdf', pageCount: 1,
 *   originalSize: number, images: Array<{ item: object, placement: object, page: 0 }> }>>} one file
 */
export async function buildIdCardPdf(sides, settings = {}, hooks = {}) {
  checkSides(sides);
  const layout = layoutSettings(settings);
  const compression = settings.compression ?? 'recommended';
  if (!(compression in COMPRESSION)) throw new RangeError(`Unknown compression ${compression}`);
  const { signal } = hooks;
  const total = sides.length;
  checkCancelled(signal);
  hooks.onProgress?.(0, total);
  const name = sanitizeName(settings.name ?? baseName(sides[0].name ?? ''), DEFAULT_NAME);
  const created = settings.created ?? new Date();
  const doc = await createPdf();
  const { placements } = await addCardPage(doc, sides, { ...layout, compression }, { signal, onPage: hooks.onPage });
  hooks.onProgress?.(total, total);
  doc.setTitle(name);
  doc.setCreator(PRODUCER);
  doc.setProducer(PRODUCER);
  doc.setCreationDate(created);
  doc.setModificationDate(created);
  checkCancelled(signal);
  const bytes = await savePdf(doc);
  return [{
    name: `${name}.pdf`,
    bytes,
    type: 'application/pdf',
    pageCount: 1,
    originalSize: sides.reduce((n, side) => n + (side.bytes?.length ?? 0), 0),
    images: placements.map((placement, i) => ({ item: sides[i], placement, page: 0 })),
  }];
}

/** One or two sides, each with a known look and adjustments within range; RangeError otherwise. */
function checkSides(sides) {
  if (!Array.isArray(sides) || sides.length < 1 || sides.length > 2) {
    throw new RangeError(`A card has one or two sides, not ${Array.isArray(sides) ? sides.length : sides}`);
  }
  for (const side of sides) {
    const look = side?.look ?? 'original';
    if (!LOOKS.includes(look)) throw new RangeError(`Unknown look ${look}`);
    lookAdjustments(side ?? {});
  }
}

/**
 * The side's picture opened, an unreadable one reported by its name. It is decoded before the
 * page's layout is known, so no smaller than the largest it can be drawn (a long edge of
 * LARGE_LONG_MM), at the nearest larger power-of-two reduction, as Android decodes it.
 */
async function openSide(item, compression) {
  const sizeHint = (width, height, exif) => {
    const t = imageTransform(exif, item.rotation ?? 0);
    const [sw, sh] = swapsAxes(t) ? [height, width] : [width, height];
    const widest = (points(LARGE_LONG_MM) * sw) / Math.max(sw, sh);
    return scaledSize(width, height, cardScaleFor(sw, widest, compression));
  };
  try {
    return await openPageSource(item, { sizeHint });
  } catch (e) {
    if (e instanceof UserError || e instanceof CancelledError) throw e;
    throw new UserError('msg_image_unreadable', item.name);
  }
}

/** What onPage is told about a side: where it sits, and the original picture to read text from. */
function sideInfo(index, side, item, source, placement) {
  let open = true;
  return {
    index,
    side,
    item,
    placement,
    geometry: placement.geometry,
    matrix: placement.matrix,
    toPage: placement.toPage,
    /** The original picture's size as shown on the page (upright and turned), in pixels. */
    width: source.shownWidth,
    height: source.shownHeight,
    /**
     * The original picture as shown on the page (upright and turned as the user chose), in colour
     * whatever its look, at most `maxSide` pixels on its long side, on a canvas. Only while onPage runs.
     */
    async render({ maxSide = 4000, dom = false } = {}) {
      if (!open || !source.pixels) throw new Error('The page has been made: render() is only there during onPage');
      const whole = source.width >= source.fullWidth && source.height >= source.fullHeight;
      const wanted = Math.min(maxSide, Math.max(source.shownWidth, source.shownHeight));
      if (whole || Math.max(source.width, source.height) >= wanted) {
        return renderShown(source.pixels, source.width, source.height, source.transform, { maxSide, dom });
      }
      // The PDF's copy was decoded smaller than the original: the text is read from the original.
      let full;
      try {
        full = await openPageSource(item);
      } catch (e) {
        if (e instanceof UserError || e instanceof CancelledError) throw e;
        throw new UserError('msg_image_unreadable', item.name);
      }
      try {
        return renderShown(full.pixels, full.width, full.height, full.transform, { maxSide, dom });
      } finally {
        full.close();
      }
    },
    close() {
      open = false;
    },
  };
}

// ---- Each side's picture (build-pdf.js's pageImage and what it uses, at the side's scale) ----

/**
 * The picture for a side (PdfExporter.loadPage) shrunk by `scale`: the smaller of the compressed
 * picture and the original (when the original can be kept as it is), or the picture with its look.
 * Returns { kind: 'jpeg' | 'raster' | 'bilevel', width, height, transform, ... }.
 */
async function sideImage(item, source, scale, compression, signal) {
  const quality = COMPRESSION[compression].jpegQuality;
  const look = item.look ?? 'original';
  const adjustments = lookAdjustments(item);
  const styled = look !== 'original' || adjustments.brightness !== 0 || adjustments.contrast !== 0;
  if (styled) return halving(scale, (s) => withLook(source, s, look, adjustments, quality, signal));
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
    if (!info.canEmbedDirectly || jpegStrippedSize(bytes) > maxSize) return null;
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
 * as a grey JPEG, the colour looks as a colour JPEG, at the compression level's quality.
 */
async function withLook(source, scale, look, adjustments, quality, signal) {
  const [w, h] = targetSize(source, scale);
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
  if (!isColour(look)) {
    return jpegImage(await encodeJpeg(result.gray, { quality, gray: true, signal }), transform);
  }
  return jpegImage(await encodeJpeg(result.imageData, { quality }), transform);
}

// ---- The page ----

/**
 * Adds a page with `images` on it, each in its rectangle of `geometries` (all with the same page
 * box), the first drawn first (ImagePdfBuilder.addPage(drawings)). Returns the page and where each
 * image went, in the same order.
 */
function drawPage(doc, images, geometries) {
  const box = geometries[0];
  const context = doc.context;
  const placements = images.map((image, i) => imagePlacement(geometries[i], image.transform));
  const refs = images.map((image) => context.register(imageStream(context, image)));
  // Numbers with four decimals at most, as the app writes them.
  const page = doc.addPage([pdfRound(box.pageWidth), pdfRound(box.pageHeight)]);
  refs.forEach((ref, i) => page.node.setXObject(PDFName.of(`Im${i}`), ref));
  page.node.Resources().set(PDFName.of('ProcSet'), context.obj(['PDF', 'ImageB', 'ImageC']));
  const content = placements.map((p, i) => `q\n${p.matrix.map(pdfNumber).join(' ')} cm\n/Im${i} Do\nQ\n`).join('');
  page.node.addContentStream(context.register(context.stream(content)));
  return { page, placements };
}

/** The image XObject for a side's picture (ImagePdfBuilder.writeImage). */
function imageStream(context, image) {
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
