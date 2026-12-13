// Builds PDFs from images, always compressed (the app's PdfExporter.kt and ImagePdfBuilder.kt):
// each image is shrunk to the compression level's resolution for the space it fills on its page and
// stored as JPEG, unless keeping the original is smaller. A page with a look of its own, or
// brightness and contrast, is given them at that size and stored as it needs: black and white a bit
// a pixel (CCITT Group 4, or Flate when that is smaller), grey as a one-component JPEG, colour as JPEG.
import { PDFName } from '../../lib/pdf-lib.js';
import { createPdf, savePdf } from '../pdf-common.js';
import { UserError, CancelledError, checkCancelled } from '../../core/errors.js';
import { sanitizeName, baseName, uniqueNames, defaultPdfName } from '../../core/names.js';
import {
  layoutSettings, computeLayout, scaleFor, scaledSize, imagePlacement, pdfNumber, pdfRound,
  imageTransform, swapsAxes, COMPRESSION,
} from './page-layout.js';
import { lookAdjustments, LOOKS } from './looks.js';
import { openPicture, pageImage, imageStream } from './page-image.js';
import { renderShown } from './page-source.js';
import { pause } from './canvas.js';
import { cardPages, addCardPage } from './id-card.js';

/** The name a PDF gets when its own is blank (PdfExporter.DEFAULT_NAME). */
export const DEFAULT_NAME = 'Usugami';

/** What the PDF's Producer and Creator say: the app's name. */
export const PRODUCER = 'Usugami';

/**
 * Makes one PDF of all `pages`, or one PDF per page. Each image is a page of its own, but for an
 * ID card's sides (the same `card`), which share one page at the card's real size, front above
 * back (see docs/api/id-card.md).
 *
 * @param {Array<{
 *   name: string,
 *   bytes?: Uint8Array,
 *   source?: ImageBitmap|HTMLCanvasElement|OffscreenCanvas|ImageData|HTMLImageElement|(() => Promise<any>),
 *   exifOrientation?: number,
 *   rotation?: number,
 *   look?: string,
 *   brightness?: number,
 *   contrast?: number,
 *   card?: number,
 * }>} pages each image: its file's name and bytes (JPEG, PNG, WebP, GIF, BMP, AVIF, or what else
 *   the browser decodes), or `source`, pixels already decoded (a cropped page, a HEIC photo
 *   decoded elsewhere), or a function giving them, called when the page is made. `exifOrientation`
 *   (1 to 8) is how those pixels are stored: by default read from `bytes`, 1 for a `source`.
 *   `rotation` is the user's clockwise turn (0, 90, 180, 270). `look` is one of LOOKS (default
 *   'original'), `brightness` and `contrast` -100 to 100. `card` (default 0, none) is the number of
 *   the ID card the image is a side of: a card's front comes first, its back right after it.
 * @param {{ pageSize?: string, orientation?: string, margin?: string, compressPictures?: boolean, compression?: string,
 *   merge?: boolean, name?: string, created?: Date }} [settings] pageSize 'fit' | 'a4' | 'letter' |
 *   'legal' | 'a3' | 'a5' (default 'a4'); orientation 'auto' | 'portrait' | 'landscape' (default
 *   'portrait'); margin 'none' | 'small' | 'big' (default 'none'); compression 'less' |
 *   'recommended' | 'extreme' (default 'recommended'); compressPictures: false keeps the original
 *   resolution and uses lossless encoding for changed pixels. merge: one PDF (default) or one per page (an
 *   ID card's two sides are one page, so one PDF); name: the merged PDF's name (default: the
 *   image's own for one page, an ID card's its front's, else Usugami_date_time).
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal,
 *   onPage?: (pdfDoc: any, page: any, info: object) => (void | Promise<void>) }} [hooks]
 *   onProgress counts images, as the app's does (an ID card's two sides once its page is made).
 *   onPage is called once for each image, once its page is drawn, before the PDF is saved, with
 *   pdf-lib's document and page and the image's info (see docs/api/images-looks.md): text
 *   recognition adds its layer there. An ID card's sides share their page: it is called for the
 *   front, then the back, with the same page (info.side 0 or 1).
 * @returns {Promise<Array<{ name: string, bytes: Uint8Array, type: 'application/pdf',
 *   pageCount: number, originalSize: number, images: object[] }>>} `pageCount` counts pages (an ID
 *   card's: one); `images` has an entry for each image, `{ item, placement, page }`, `page` the
 *   index of the page in the PDF it is on.
 */
export async function buildImagesPdf(pages, settings = {}, hooks = {}) {
  if (!Array.isArray(pages) || pages.length === 0) throw new RangeError('No images to make a PDF of');
  const layout = layoutSettings(settings);
  const compression = settings.compression ?? 'recommended';
  if (!(compression in COMPRESSION)) throw new RangeError(`Unknown compression ${compression}`);
  for (const page of pages) {
    const look = page.look ?? 'original';
    if (!LOOKS.includes(look)) throw new RangeError(`Unknown look ${look}`);
    lookAdjustments(page);
  }
  const options = {
    layout,
    compression,
    compressPictures: settings.compressPictures !== false,
    signal: hooks.signal,
    onPage: hooks.onPage,
    created: settings.created ?? new Date(),
  };
  // The progress counts images, as the app's does.
  const total = pages.length;
  let done = 0;
  const imagesDone = (count) => hooks.onProgress?.((done += count), total);
  checkCancelled(options.signal);
  hooks.onProgress?.(0, total);

  // The pages the images make: one each, but for an ID card's sides, which share one (PageGroups).
  const groups = cardPages(pages);
  // One page always makes one PDF, named as the user typed (as the app's Convert sheet does).
  if (settings.merge !== false || groups.length === 1) {
    const fallback = groups.length === 1 ? baseName(pages[0].name ?? '') : defaultPdfName();
    const name = sanitizeName(settings.name ?? fallback, DEFAULT_NAME);
    return [await writePdf(name, groups, options, imagesDone)];
  }
  // One PDF per page, named after its first image (an ID card's front).
  const names = uniqueNames(groups.map((g) => baseName(g[0].name ?? '')), DEFAULT_NAME);
  const files = [];
  for (let i = 0; i < groups.length; i++) {
    files.push(await writePdf(names[i], [groups[i]], options, imagesDone));
  }
  return files;
}

/** One PDF named `name`, a page for each of `groups` (one image, or an ID card's sides). */
async function writePdf(name, groups, options, imagesDone) {
  const doc = await createPdf();
  const images = [];
  let originalSize = 0;
  for (let index = 0; index < groups.length; index++) {
    checkCancelled(options.signal);
    const group = groups[index];
    for (const item of group) originalSize += item.bytes?.length ?? 0;
    if (group[0].card) {
      // An ID card's sides (or its front alone) at the card's real size (PdfExporter.writeCard).
      const { placements } = await addCardPage(doc, group, { ...options.layout, compression: options.compression, compressPictures: options.compressPictures }, { signal: options.signal, onPage: options.onPage });
      placements.forEach((placement, side) => images.push({ item: group[side], placement, page: index }));
    } else {
      const [item] = group;
      const source = await openSource(item, options);
      try {
        const scale = scaleFor(source.shownWidth, source.shownHeight, options.layout, options.compression);
        const image = await pageImage(item, source, scale, options.compression, options.signal, options.compressPictures);
        checkCancelled(options.signal);
        const { page, placement } = addPage(doc, image, options.layout);
        images.push({ item, placement, page: index });
        if (options.onPage) {
          const info = pageInfo(index, item, source, placement, options);
          try {
            await options.onPage(doc, page, info);
          } finally {
            info.close();
          }
        }
      } finally {
        source.close();
      }
    }
    imagesDone(group.length);
    await pause();
  }
  doc.setTitle(name);
  doc.setCreator(PRODUCER);
  doc.setProducer(PRODUCER);
  doc.setCreationDate(options.created);
  doc.setModificationDate(options.created);
  checkCancelled(options.signal);
  const bytes = await savePdf(doc);
  return { name: `${name}.pdf`, bytes, type: 'application/pdf', pageCount: groups.length, originalSize, images };
}

/**
 * The page's image opened, an unreadable one reported by its name: decoded no larger than the page
 * needs (at the nearest larger power-of-two reduction, as Android decodes it), or `whole`.
 */
async function openSource(item, options, { whole = false } = {}) {
  const sizeHint = whole ? null : (width, height, exif) => {
    const t = imageTransform(exif, item.rotation ?? 0);
    const [sw, sh] = swapsAxes(t) ? [height, width] : [width, height];
    return scaledSize(width, height, scaleFor(sw, sh, options.layout, options.compression));
  };
  try {
    return await openPicture(item, { sizeHint, compressPictures: options.compressPictures, onPage: options.onPage });
  } catch (e) {
    if (e instanceof UserError || e instanceof CancelledError) throw e;
    if (e instanceof RangeError) throw new UserError('msg_out_of_memory');
    throw new UserError('msg_image_unreadable', item.name);
  }
}

/** What onPage is told about a page: where its image sits, and the original image to read text from. */
function pageInfo(index, item, source, placement, options) {
  let open = true;
  return {
    index,
    item,
    placement,
    geometry: placement.geometry,
    matrix: placement.matrix,
    toPage: placement.toPage,
    /** The original image's size as shown on the page (upright and turned), in pixels. */
    width: source.shownWidth,
    height: source.shownHeight,
    /**
     * The original image as shown on the page (upright and turned as the user chose), in colour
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
      const full = await openSource(item, options, { whole: true });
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

// ---- Pages ----

/** Adds `image` as the next page of `doc` (ImagePdfBuilder.addPage); returns the page and where the image went. */
function addPage(doc, image, layout) {
  const swap = swapsAxes(image.transform);
  const shownWidth = swap ? image.height : image.width;
  const shownHeight = swap ? image.width : image.height;
  const geometry = computeLayout(shownWidth, shownHeight, layout);
  const placement = imagePlacement(geometry, image.transform);
  const context = doc.context;
  const imageRef = context.register(imageStream(context, image));
  // Numbers with four decimals at most, as the app writes them.
  const page = doc.addPage([pdfRound(geometry.pageWidth), pdfRound(geometry.pageHeight)]);
  page.node.setXObject(PDFName.of('Im0'), imageRef);
  page.node.Resources().set(PDFName.of('ProcSet'), context.obj(['PDF', 'ImageB', 'ImageC']));
  const content = `q\n${placement.matrix.map(pdfNumber).join(' ')} cm\n/Im0 Do\nQ\n`;
  page.node.addContentStream(context.register(context.stream(content)));
  return { page, placement };
}
