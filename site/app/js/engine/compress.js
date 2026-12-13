// Compress PDF: the app's PdfToolsEngine.compress. Only images are made smaller: text stays text and
// drawings stay drawings. Each image is shrunk to the level's resolution for the largest space it
// fills on a page (and never past what the largest page needs, as in the app), stored again as JPEG
// at the level's quality, and kept as it was unless that is smaller. With a fixed level, a saving
// below 1% keeps the original PDF, unless it had a password, was locked against changes
// (an owner password) or carried Usugami's own watermark: then it is always saved again, without
// them, as every tool's PDFs are (the app's compressTo).
//
// With Black and white (`gray`), the pictures made smaller are stored as gray JPEGs, and then every
// colour the PDF draws is turned gray (engine/compress/gray.js), text staying text; once anything
// that shows was turned gray, that PDF is the result, smaller or not.
import { PDFName, PDFArray, PDFNumber, PDFRef } from '../lib/pdf-lib.js';
import { loadPdf, savePdf, wasEncrypted, wasUnmarked } from './pdf-common.js';
import { UserError, PasswordError, CancelledError, checkCancelled } from '../core/errors.js';
import { sanitizeName, withSuffix, baseName, namesArg } from '../core/names.js';
import { savedPercent } from './images/page-layout.js';
import { pause } from './images/canvas.js';
import { encodeJpeg } from './images/encode.js';
import { formatPages } from './page-selection.js';
import { findImages, measureImages } from './compress/placements.js';
import { examine, readImage, encodeImage, imageStream } from './compress/image.js';
import { WorkBudget } from './compress/budget.js';
import { PdfGray } from './compress/gray.js';
import { GrayPixels, readable } from './compress/gray-math.js';
import { viewerPages, wasMended } from './flatten/pages.js';

/**
 * The levels (the app's PdfCompression): the most pixels per inch an image keeps where it is shown,
 * and the JPEG quality it is stored with. Labels and summaries are strings.xml keys.
 */
export const LEVELS = {
  less: { dpi: 200, quality: 85, label: 'compression_less', summary: 'compression_less_summary' },
  recommended: { dpi: 150, quality: 68, label: 'compression_recommended', summary: 'compression_recommended_summary' },
  extreme: { dpi: 100, quality: 48, label: 'compression_extreme', summary: 'compression_extreme_summary' },
};

/** The levels in the order the app shows them, and the one it starts on. */
export const LEVEL_ORDER = ['less', 'recommended', 'extreme'];
export const DEFAULT_LEVEL = 'recommended';

// Each trial starts from the original PDF. The first one that fits keeps the most detail.
const TARGET_STEPS = [
  { dpi: 240, quality: 92 }, LEVELS.less, { dpi: 175, quality: 77 }, LEVELS.recommended,
  { dpi: 125, quality: 58 }, LEVELS.extreme, { dpi: 75, quality: 38 }, { dpi: 50, quality: 28 },
];

/** No image is kept larger than this on its long side (the app's limit). */
export const MAX_IMAGE_SIDE = 4000;

/** Letter, the page size PDFBox gives a page without a media box. */
const DEFAULT_MEDIA_BOX = [0, 0, 612, 792];

export { savedPercent };

/**
 * The name the app gives a compressed PDF before the user types another (no extension):
 * "Report.pdf" becomes "Report_compressed".
 * @param {{ name?: string }} input
 */
export function defaultCompressName(input) {
  return withSuffix(baseName(input?.name ?? ''), '_compressed', 'Usugami');
}

/**
 * The size an image `width` x `height` is stored at: shrunk (never enlarged) to `dpi` for the
 * largest space it fills (`extent`: points of the page one of its pixels covers there; 0 when
 * unknown), and never past `maxDimension` pixels on its long side.
 * @returns {[number, number]}
 */
export function targetSize(width, height, extent, dpi, maxDimension) {
  let scale = Math.min(1, maxDimension / Math.max(width, height));
  if (extent > 0) scale = Math.min(scale, (extent * dpi) / 72);
  if (scale >= 1) return [width, height];
  return [Math.max(1, Math.floor(width * scale + 1e-9)), Math.max(1, Math.floor(height * scale + 1e-9))];
}

/**
 * The app's limit for a PDF: the largest page side at the level's resolution, at most 4000 pixels.
 * @param {number} maxPageSide in points
 */
export function maxDimensionFor(maxPageSide, dpi) {
  return Math.min(MAX_IMAGE_SIDE, Math.max(1, Math.floor((maxPageSide * dpi) / 72)));
}

/**
 * Compresses a PDF at a fixed level or to strictly below targetKB × 1,000 bytes.
 * A size target takes precedence over a level. The smallest result is kept if no trial fits.
 * @param {{ name: string, bytes: Uint8Array, password?: string }} input
 * @param {{ level?: 'less'|'recommended'|'extreme', targetKB?: number, name?: string, fileName?: string, gray?: boolean }} [options]
 *   name (or fileName): the new PDF's name as typed, without .pdf (default defaultCompressName(input));
 *   gray: Black and white, every colour turned into a shade of gray (default false)
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [hooks]
 * @returns {Promise<{ name: string, bytes: Uint8Array, type: 'application/pdf', pageCount: number,
 *   keptOriginal: boolean, originalSize: number, imagesReduced: number, targetKB?: number,
 *   gray: { changed: boolean, colorPages: number[] } | null }>}
 */
export async function compressPdf(input, options = {}, hooks = {}) {
  const levelId = options.level ?? DEFAULT_LEVEL;
  const level = LEVELS[levelId];
  if (!level) throw new RangeError(`Unknown compression level ${levelId}`);
  const { targetKB } = options;
  if (targetKB == null) return (await tryCompression(input, options, level, hooks)).file;
  if (!Number.isInteger(targetKB) || targetKB < 1 || targetKB > 2147483647) throw new RangeError('Invalid targetKB');
  // Keep only the best complete copy and the current trial. A lower quality can give more bytes.
  const total = TARGET_STEPS.length * 100;
  let best;
  for (const [i, step] of TARGET_STEPS.entries()) {
    checkCancelled(hooks.signal);
    const { file, canShrink } = await tryCompression(input, options, step, {
      signal: hooks.signal,
      onProgress: (d, n) => hooks.onProgress?.(i * 100 + Math.floor(100 * d / n), total),
    });
    checkCancelled(hooks.signal);
    if (!best || file.bytes.length < best.bytes.length) best = file;
    if (best.bytes.length < targetKB * 1000 || !canShrink) break;
  }
  hooks.onProgress?.(total, total);
  return { ...best, targetKB };
}

async function tryCompression(input, options, level, hooks) {
  const gray = options.gray === true;
  const { onProgress, signal } = hooks;
  const typed = options.name ?? options.fileName ?? input.outputName ?? defaultCompressName(input);
  const name = `${sanitizeName(typed, 'Compressed')}.pdf`;
  const original = input.bytes;
  const hasPassword = typeof input.password === 'string' && input.password !== '';
  checkCancelled(signal);

  const doc = await loadPdf(original, { password: hasPassword ? input.password : undefined });
  checkCancelled(signal);
  // The pages viewers find, a damaged page tree mended first (as the app mends it when the PDF is
  // picked); without pages that can be found it is as damaged as one that can't be read.
  const pages = viewerPages(doc);
  const pageCount = pages.length;
  const canKeep = !hasPassword && !wasEncrypted(doc) && !wasUnmarked(doc) && !wasMended(doc);
  const base = { name, type: 'application/pdf', pageCount, originalSize: original.length };
  if (canKeep && !gray && options.targetKB != null && original.length < options.targetKB * 1000) {
    return {
      file: { ...base, bytes: original.slice(), keptOriginal: true, imagesReduced: 0, gray: null },
      canShrink: false,
    };
  }
  let canShrink;
  let bytes;
  let imagesReduced = 0;
  let outcome = null;
  try {
    const ctx = doc.context;
    const maxPageSide = pages.reduce((m, page) => Math.max(m, pageSide(ctx, page.node)), 0);
    const maxDimension = maxDimensionFor(maxPageSide, level.dpi);
    const images = findImages(ctx, pages);
    canShrink = images.size > 0 || gray;
    const total = pages.length + images.size + (gray ? pages.length : 0) + 1;
    let done = 0;
    onProgress?.(0, total);
    await measureImages(ctx, pages, images, { signal, onPage: () => onProgress?.(++done, total) });
    // Without pictures no page needs following: those steps are done at once.
    if (done < pages.length) {
      done = pages.length;
      onProgress?.(done, total);
    }

    // Black and white: what each picture's size is worked out from, and the pass after this one.
    let grayer = null;
    if (gray) {
      const extents = new Map();
      for (const entry of images.values()) extents.set(entry.stream, entry.unknown ? 0 : entry.extent);
      const budget = new WorkBudget(signal);
      grayer = new PdfGray(doc, {
        maxDimension,
        level,
        size: (w, h, extent) => targetSize(w, h, extent, level.dpi, maxDimension),
        extentOf: (stream) => extents.get(stream) ?? 0,
        check: () => budget.check(),
        signal,
      });
    }

    let started = performance.now();
    for (const entry of images.values()) {
      checkCancelled(signal);
      if (await reduce(ctx, entry, level, maxDimension, signal, grayer)) imagesReduced++;
      onProgress?.(++done, total);
      if (performance.now() - started > 24) {
        await pause();
        started = performance.now();
      }
    }
    // Black and white's pass over everything the pages draw, after the pictures were made smaller.
    if (grayer) outcome = await grayer.convert(pages, () => onProgress?.(++done, total));
    checkCancelled(signal);
    bytes = await savePdf(doc);
    checkCancelled(signal);
    onProgress?.(total, total);
  } catch (e) {
    if (e instanceof UserError || e instanceof PasswordError || e?.name === 'CancelledError') throw e;
    throw new UserError('pdf_process_failed');
  }
  // With a limit even a fraction of a percent can matter. Preserve password removal,
  // removal of an old Usugami mark, a repaired page tree and a requested change to gray.
  const keptOriginal = canKeep && !outcome?.changed && (options.targetKB == null
    ? savedPercent(original.length, bytes.length) == null : bytes.length >= original.length);
  return {
    file: { ...base, bytes: keptOriginal ? original.slice() : bytes, keptOriginal, imagesReduced, gray: outcome },
    canShrink,
  };
}

/**
 * What the result screen says under a compressed PDF (the app's ResultScreen): how much smaller it
 * got, or that its original was kept; null when neither (a PDF that had a password and didn't get
 * smaller). `compressed_from` takes the original size formatted with formatSize, then the percent.
 * @param {{ bytes: Uint8Array, originalSize: number, keptOriginal: boolean }} file
 * @returns {{ key: 'compressed_from', originalSize: number, percent: number } | { key: 'original_kept' } | null}
 */
export function compressDetail(file) {
  const percent = savedPercent(file.originalSize, file.bytes.length);
  if (percent != null) return { key: 'compressed_from', originalSize: file.originalSize, percent };
  return file.keptOriginal ? { key: 'original_kept' } : null;
}

/**
 * The second line under a PDF Black and white left partly in colour (the app's ResultScreen, in
 * the error colour, for as long as the result shows): its pages as "2,5-7", cut after eight of those
 * with an ellipsis. Null for any other PDF. For tp(key, count, ...args).
 * @param {{ gray?: { colorPages: number[] } | null }} file
 * @returns {{ key: 'gray_color_left', count: number, args: [number, string] } | null}
 */
export function grayDetail(file) {
  const pages = file?.gray?.colorPages ?? [];
  if (!pages.length) return null;
  const parts = formatPages(pages).split(',');
  const text = parts.length > 8 ? parts.slice(0, 8).join(',') + '\u2026' : parts.join(',');
  return { key: 'gray_color_left', count: pages.length, args: [pages.length, text] };
}

/**
 * The app's messages after Compress PDF, for one PDF (runCompress) or several (runCompressAll), in
 * the order it shows them. Each is { key, args } for t(key, ...args), or { key, count, args } for
 * tp(key, count, ...args). Give it every PDF's outcome, in order; cancelled ones are left out.
 * @param {{ name: string, result?: { bytes: Uint8Array, originalSize: number, keptOriginal: boolean }, error?: Error }[]} outcomes
 * @returns {{ key: string, count?: number, args: any[] }[]}
 */
export function compressNotes(outcomes) {
  const notSmaller = (r) => savedPercent(r.originalSize, r.bytes.length) == null;
  // Black and white left some part in colour (on the pages its outcome names), or turned it all gray.
  const colorLeft = (r) => (r.gray?.colorPages?.length ?? 0) > 0;
  const madeGray = (r) => r.gray?.changed === true && !colorLeft(r);
  if (outcomes.length === 1) {
    const [{ result, error }] = outcomes;
    if (error) {
      if (error instanceof CancelledError) return [];
      return [{ key: error instanceof UserError ? error.key : 'pdf_process_failed', args: error instanceof UserError ? error.args : [] }];
    }
    // A part left in colour is said first (the line under the PDF names its pages). Kept as it was,
    // or (with a password, which can't be kept) no smaller: said, or the result would look as if
    // nothing had happened; made gray and no smaller: that it is gray now.
    const messages = [];
    if (colorLeft(result)) messages.push({ key: 'pdf_gray_partial', args: [] });
    if (result.targetKB == null && notSmaller(result)) {
      const key = result.keptOriginal ? 'pdf_no_reduction' : madeGray(result) ? 'pdf_gray_not_smaller' : 'pdf_not_smaller';
      messages.push({ key, args: [] });
    }
    return messages;
  }
  const failed = outcomes.filter((o) => o.error && !(o.error instanceof CancelledError)).map((o) => o.name);
  const partial = outcomes.filter((o) => o.result && colorLeft(o.result)).map((o) => o.name);
  // A PDF kept as it was says so under its name; those not kept that came out no smaller are named:
  // first those made gray, then the others (those with a password).
  const unchanged = outcomes.filter((o) => o.result && o.result.targetKB == null && !o.result.keptOriginal && notSmaller(o.result));
  const grayed = unchanged.filter((o) => madeGray(o.result)).map((o) => o.name);
  const others = unchanged.filter((o) => !madeGray(o.result)).map((o) => o.name);
  const messages = [];
  const named = (key, names) => {
    if (names.length) messages.push({ key, count: names.length, args: [names.length, namesArg(names)] });
  };
  named('batch_failed', failed);
  named('batch_gray_partial', partial);
  named('batch_gray_not_smaller', grayed);
  named('batch_not_smaller', others);
  return messages;
}

/**
 * Shrinks one image and puts the smaller copy where the old one was used, when it is smaller.
 * An image that can't be read faithfully, or doesn't get smaller, is left as it is. With Black and
 * white (`grayer`), one in colour is stored as a gray JPEG instead (reduceGray).
 * @returns {Promise<boolean>} whether it was replaced
 */
async function reduce(ctx, entry, level, maxDimension, signal, grayer = null) {
  try {
    const facts = examine(ctx, entry.stream);
    if (!facts.ok) return false;
    const [width, height] = targetSize(facts.width, facts.height, entry.unknown ? 0 : entry.extent, level.dpi, maxDimension);
    if (grayer) {
      const space = grayer.space(entry.stream.dict.get(PDFName.of('ColorSpace')), null);
      if (!space.isGray && space.kind !== 'none') return await reduceGray(ctx, entry, facts, space, width, height, level, signal, grayer);
    }
    const cs = facts.colourSpace;
    const components = cs.palette ? cs.palette.components : cs.components;
    const shrinks = width < facts.width || height < facts.height;
    // CMYK and other colour spaces a JPEG can't hold here are only worth storing again when smaller.
    if (components !== 1 && components !== 3 && !shrinks) return false;
    const read = await readImage(ctx, facts, width, height, { signal, rgba: true });
    if (!read) return false;
    // Reading the pixels back took a while: the page paints before they are stored again.
    checkCancelled(signal);
    await pause();
    const encoded = await encodeImage(read.rgba ?? read.pixels, width, height, read.components, {
      quality: level.quality,
      deviceRgb: cs.palette ? cs.palette.deviceRgb : cs.deviceRgb,
      decode: cs.palette ? undefined : facts.decode,
      signal,
    });
    if (encoded.bytes.length >= facts.data.length) return false;
    const ref = ctx.register(imageStream(ctx, entry.stream, facts, encoded, width, height));
    for (const use of entry.uses) use.xobjects.set(use.name, ref);
    return true;
  } catch (e) {
    if (e?.name === 'CancelledError') throw e;
    // As in the app: an image that can't be decoded or is too large for memory stays as it is.
    return false;
  }
}

/**
 * Black and white's way for Compress's own pass (the app's PdfGray.jpeg): a picture in colour it can
 * read, shrunk as the level says, turned gray (each pixel's colour read in the picture's own colour
 * space, its /Decode applied) and stored as a one-component DeviceGray JPEG at the level's quality.
 * It takes the picture's place when that is smaller, and a JPEG's also when it isn't: it must turn
 * gray anyway, and it is at the level's size and quality already. A lossless picture whose gray JPEG
 * isn't smaller is left for the gray pass, which keeps it lossless. The new picture is named to the
 * gray pass (turnedGray): a change once something draws it.
 */
async function reduceGray(ctx, entry, facts, space, width, height, level, signal, grayer) {
  // A colour that can't be read is left for the gray pass, which reports its pages.
  if (!readable(space) || (space.kind === 'indexed' && !readable(space.base))) return false;
  const read = await readImage(ctx, facts, width, height, { signal });
  if (!read) return false;
  checkCancelled(signal);
  await pause();
  // A palette's colours come out in its base space, as its table holds them.
  const indexed = space.kind === 'indexed';
  const pixels = new GrayPixels(indexed ? space.base : space, 8, indexed ? null : facts.decode ?? null);
  if (pixels.components !== read.components) return false;
  const gray = new Uint8Array(width * height);
  const row = new Uint8Array(width);
  const rowBytes = width * read.components;
  const budget = new WorkBudget(signal);
  for (let y = 0; y < height; y++) {
    pixels.row(read.pixels.subarray(y * rowBytes, (y + 1) * rowBytes), width, row);
    gray.set(row, y * width);
    if ((y & 31) === 31) await budget.check();
  }
  await budget.check();
  const bytes = await encodeJpeg({ width, height, pixels: gray }, { quality: level.quality, gray: true, signal });
  if (bytes.length >= facts.data.length && !facts.dct) return false;
  const encoded = { bytes, filter: 'DCTDecode', components: 1, grey: true };
  const stream = imageStream(ctx, entry.stream, facts, encoded, width, height);
  const ref = ctx.register(stream);
  for (const use of entry.uses) use.xobjects.set(use.name, ref);
  grayer.turnedGray(stream);
  return true;
}

/** The longer side of a page's media box (inherited, Letter when missing), in points. */
function pageSide(ctx, node) {
  let box = DEFAULT_MEDIA_BOX;
  try {
    const value = node.getInheritableAttribute(PDFName.of('MediaBox'));
    const array = value instanceof PDFRef ? ctx.lookup(value) : value;
    if (array instanceof PDFArray && array.size() >= 4) {
      const n = array.asArray().slice(0, 4).map((v) => {
        const x = v instanceof PDFRef ? ctx.lookup(v) : v;
        return x instanceof PDFNumber ? x.asNumber() : NaN;
      });
      if (n.every(Number.isFinite)) box = n;
    }
  } catch {
    // A damaged tree: the default size.
  }
  return Math.max(Math.abs(box[2] - box[0]), Math.abs(box[3] - box[1]));
}
