// PDF to images or text (the app's data/FromPdf.kt): the chosen pages of a PDF as JPG or PNG
// pictures, each the page as a viewer shows it, or their text as one .txt file in reading order,
// pages without text read with text recognition when "Read pages without text" is on.
//
//   const { files, reduced, zipName } = await pdfToImages(source, { pages, format: 'jpg', size: 'medium', name }, { onProgress, signal });
//   const { file, text, withoutText, read, failed, formsOrComments } = await pdfToText(source, { pages, name, readScans: true, language: 'en' }, hooks);
//
// The names, sizes, page choice and the notes' rules live in engine/from-pdf/export.js (re-exported
// here), which a screen can load before this engine and pdf.js.
import { openPdfJs, pdfjsLib } from '../lib/pdfjs.js';
import { UserError, PasswordError, CancelledError, checkCancelled } from '../core/errors.js';
import { yieldToUI } from '../core/dom.js';
import { newCanvas, context2d, canvasToBlob } from './images/canvas.js';
import { ocrScale } from './ocr/scale.js';
import { READ_SIDE, MAX_ENLARGE } from './ocr/picture.js';
import { encodePng } from './from-pdf/png.js';
import { readPageText, formsOrCommentsOn, frameOf } from './from-pdf/page-text.js';
import { FontBook } from './from-pdf/fonts.js';
import {
  IMAGE_FORMATS, IMAGE_SIZES, TEXT_FORMAT, JPEG_QUALITY, pixelSize, smaller, imageNames, imagesName,
  hasText, textBaseName, textOfLines, defaultExportName,
} from './from-pdf/export.js';

export * from './from-pdf/export.js';

const { AnnotationMode } = pdfjsLib;

/** The long side, in pixels, the app draws pages at for text recognition (PdfOcr.RENDER_SIDE). */
export const RENDER_SIDE = 2600;

// ---------------------------------------------------------------------------------------------
// The PDF drawn and read

/**
 * What pdf.js reads of `input`: what the screen's previews show (PdfToolsEngine.previewView). A
 * PdfSource has it: `viewBytes`, opened with `viewPassword` (without the password, Usugami's mark
 * and a damaged page tree). A plain input ({ bytes, password }) is read as it is, unless its page
 * tree has to be mended or it carries Usugami's mark: then a copy without them, made as
 * core/pdfdoc.js makes the view. Usugami's mark is outlines, as the app draws it, but PDFs the web
 * app marked before 3.0.0 have it as text (the word "Usugami"), which the view leaves out, as it
 * does from the pictures. Returns { bytes, password, doc }: `doc`, pdf-lib's
 * reading of those bytes, when one was made (and `keepDoc`).
 */
async function shownOf(input, { keepDoc = false } = {}) {
  if (input?.viewBytes instanceof Uint8Array) {
    return { bytes: input.viewBytes, password: input.viewPassword || undefined, doc: null };
  }
  try {
    const [{ loadPdf, savePdf, wasUnmarked }, { repairPageTree }] = await Promise.all([import('./pdf-common.js'), import('./cleanup.js')]);
    const doc = await loadPdf(input.bytes, { password: input.password ?? undefined });
    const { changed } = repairPageTree(doc);
    if (!changed && !wasUnmarked(doc)) return { bytes: input.bytes, password: input.password ?? undefined, doc: keepDoc ? doc : null };
    return { bytes: await savePdf(doc), password: undefined, doc: keepDoc ? doc : null };
  } catch {
    // pdf-lib can't read it: pdf.js reads the PDF itself, and says what is wrong with it.
    return { bytes: input.bytes, password: input.password ?? undefined, doc: null };
  }
}

/**
 * Opens what `input` shows with pdf.js: PasswordError when its password is missing or wrong. For
 * the text (`forText`), with what pdf.js knows of each font handed over, and `fonts`: a FontBook
 * of the same PDF, to measure its fonts as the app does. Returns { pdf, fonts }.
 */
async function openView(input, { forText = false } = {}) {
  if (!(input?.bytes instanceof Uint8Array)) throw new TypeError('PDF to images or text needs { bytes }');
  const shown = await shownOf(input, { keepDoc: forText });
  let pdf;
  try {
    pdf = await openPdfJs(shown.bytes, { password: shown.password ?? undefined, ...(forText ? { fontExtraProperties: true } : {}) });
  } catch (e) {
    if (e?.name === 'PasswordException') throw new PasswordError(e.code === 2);
    throw new UserError('pdf_import_failed');
  }
  const fonts = forText ? new FontBook(async () => {
    if (shown.doc) return shown.doc;
    const { loadPdf } = await import('./pdf-common.js');
    return loadPdf(shown.bytes, { password: shown.password, unmark: false });
  }) : null;
  return { pdf, fonts };
}

async function closeView(pdf) {
  try {
    await pdf.loadingTask.destroy();
  } catch {
    // Already closed.
  }
}

/**
 * The zero-based pages asked for, checked as the app checks them: sorted, each once, at least one,
 * within the PDF's `count` pages as pdf.js reads them (all of them when none are given). A list
 * that isn't is a mistake of the caller's: RangeError (the screens use exportPages, which gives
 * such a list or says why not). A page the tools count (`input.pageCount`) that pdf.js doesn't
 * find, as when a damaged PDF's view couldn't be made, is UserError('pdf_process_failed') (the
 * app's "renderer reads N pages, PDFBox M").
 */
function checkedPages(pages, count, input) {
  const list = pages == null ? Array.from({ length: count }, (_, i) => i) : Array.from(pages);
  const ok = list.length > 0 && list.every((p, i) => Number.isInteger(p) && p >= 0 && (i === 0 || p > list[i - 1]));
  const last = list[list.length - 1];
  if (ok && last >= count && Number.isInteger(input?.pageCount) && last < input.pageCount) throw new UserError('pdf_process_failed');
  if (!ok || last >= count) throw new RangeError(`Pages ${JSON.stringify(list)} aren't sorted, each once, within the PDF's ${count}`);
  return list;
}

/** Frees a canvas's pixels now rather than when it is collected (Safari counts them till then). */
function release(canvas) {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Already let go.
  }
}

/** Whether `e` says memory ran short: a canvas the browser couldn't make, or pixels it couldn't hold. */
function outOfMemory(e) {
  return (e instanceof UserError && e.key === 'msg_out_of_memory') || e instanceof RangeError ||
    /memory|allocation/i.test(String(e?.name ?? '') + String(e?.message ?? ''));
}

/**
 * Draws `page` (a pdf.js page) as shown, exactly `width` × `height` pixels, on white, with what
 * its comments, stamps and filled-in fields show, as viewers show them. A canvas the browser can't
 * make that large, which can draw nothing without saying so, is UserError('msg_out_of_memory').
 * `willRead`: its pixels will be read back (a PNG), so the browser keeps them where that is quick.
 */
async function drawPage(page, width, height, signal, { willRead = false } = {}) {
  const frame = frameOf(page);
  const canvas = newCanvas(width, height);
  try {
    // With an alpha channel, so text is smoothed in grey: an opaque canvas may smooth it in colour.
    const context = context2d(canvas, { willRead });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    let probe = null;
    try {
      probe = context.getImageData(0, 0, 1, 1).data;
    } catch {
      // Pixels that can't be read: the canvas has none.
    }
    if (!probe || probe[0] !== 255 || probe[3] !== 255) throw new UserError('msg_out_of_memory');
    const task = page.render({
      canvasContext: context,
      canvas,
      // The page exactly as big as it is shown, stretched over the picture.
      viewport: page.getViewport({ scale: 1 / (page.userUnit || 1) }),
      transform: [width / frame.shownWidth, 0, 0, height / frame.shownHeight, 0, 0],
      intent: 'display',
      annotationMode: AnnotationMode.ENABLE,
      background: '#ffffff',
    });
    const stop = () => task.cancel();
    signal?.addEventListener('abort', stop);
    try {
      await task.promise;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
    checkCancelled(signal);
    return canvas;
  } catch (e) {
    release(canvas);
    checkCancelled(signal);
    throw e;
  }
}

/** The page couldn't be drawn, not even with fewer pixels (PageNotDrawn): "Couldn't draw page 3. …". */
function notDrawn(index) {
  const error = new UserError('export_page_failed', index + 1);
  error.page = index;
  return error;
}

// ---------------------------------------------------------------------------------------------
// Pages as images

/**
 * The chosen pages of `input` as pictures (pagesToImages): each the page as a viewer shows it (its
 * crop box, turned by its /Rotate, on white, with what its comments, stamps and filled-in fields
 * show), without Usugami's own mark, at the size chosen. A page too big for MAX_PIXELS or MAX_SIDE,
 * or for the memory there is, gets fewer pixels and is listed in `reduced`.
 *
 * @param {{ name?: string, bytes: Uint8Array, password?: string, viewBytes?: Uint8Array, viewPassword?: string }} input
 *   a FileItem, or a PdfSource (its viewBytes are what is drawn)
 * @param {{ pages?: number[], format?: 'jpg'|'png', size?: 'small'|'medium'|'large', name?: string }} [options]
 *   pages: zero-based, sorted, each once (exportPages gives them; all when not given); name: the
 *   name typed (defaultExportName(input) when not given), each image adding its page: Report_p3.jpg
 * @param {{ onProgress?: (done: number, total: number, stage: 'images') => void, signal?: AbortSignal }} [hooks]
 *   onProgress is told before each page: the pages done, of how many
 * @returns {Promise<{ files: { name: string, bytes: Uint8Array, type: string, pageCount: 1, page: number, width: number, height: number }[],
 *   reduced: number[], zipName: string }>} zipName: what the images are called together ("Report_images"),
 *   the result screen's ZIP file name without ".zip"
 * @throws PasswordError; UserError('pdf_import_failed') for a file pdf.js can't read;
 *   UserError('pdf_process_failed') for a page the tools count that pdf.js can't find;
 *   UserError('export_page_failed', page) with `page` (zero-based) for a page that can't be drawn;
 *   CancelledError
 */
export async function pdfToImages(input, options = {}, hooks = {}) {
  const { onProgress, signal } = hooks;
  const format = IMAGE_FORMATS[options.format ?? 'jpg'];
  const dpi = IMAGE_SIZES[options.size ?? 'medium'];
  if (!format) throw new RangeError(`Unknown image format ${options.format}`);
  if (!dpi) throw new RangeError(`Unknown image size ${options.size}`);
  checkCancelled(signal);
  const { pdf } = await openView(input);
  try {
    checkCancelled(signal);
    const pages = checkedPages(options.pages, pdf.numPages, input);
    const typed = options.name ?? defaultExportName(input);
    const names = imageNames(typed, pages);
    const files = [];
    const reduced = [];
    for (let done = 0; done < pages.length; done++) {
      checkCancelled(signal);
      onProgress?.(done, pages.length, 'images');
      const index = pages[done];
      const image = await pageImage(pdf, index, format, dpi, signal);
      if (image.reduced) reduced.push(index);
      files.push({
        name: `${names[done]}.${format.extension}`,
        bytes: image.bytes,
        type: format.type,
        pageCount: 1,
        page: index,
        width: image.width,
        height: image.height,
      });
      await yieldToUI();
    }
    checkCancelled(signal);
    return { files, reduced, zipName: imagesName(typed) };
  } finally {
    await closeView(pdf);
  }
}

/**
 * Page `index` drawn at `dpi` and encoded as `format`, with half the pixels each time memory runs
 * out (smaller): { bytes, width, height, reduced }, reduced when it got fewer pixels than the size
 * gives.
 */
async function pageImage(pdf, index, format, dpi, signal) {
  let page;
  try {
    page = await pdf.getPage(index + 1);
  } catch {
    throw notDrawn(index);
  }
  try {
    const frame = frameOf(page);
    let pixels;
    try {
      pixels = pixelSize(frame.shownWidth, frame.shownHeight, dpi);
    } catch {
      throw notDrawn(index);
    }
    let reduced = pixels.reduced;
    for (;;) {
      checkCancelled(signal);
      let canvas = null;
      try {
        const png = format === IMAGE_FORMATS.png;
        canvas = await drawPage(page, pixels.width, pixels.height, signal, { willRead: png });
        const bytes = png ? await encodePng(canvas, { signal }) : await jpegOf(canvas);
        return { bytes, width: pixels.width, height: pixels.height, reduced };
      } catch (e) {
        checkCancelled(signal);
        if (e instanceof CancelledError) throw e;
        if (!outOfMemory(e)) throw notDrawn(index);
        pixels = smaller(pixels);
        if (!pixels) throw notDrawn(index);
        reduced = true;
      } finally {
        release(canvas);
      }
    }
  } finally {
    try {
      page.cleanup();
    } catch {
      // The document is being closed.
    }
  }
}

/** The canvas as a JPEG at JPEG_QUALITY (the browser's encoder, as the app uses Android's). */
async function jpegOf(canvas) {
  let blob;
  try {
    blob = await canvasToBlob(canvas, 'image/jpeg', JPEG_QUALITY / 100);
  } catch {
    throw new UserError('msg_out_of_memory');
  }
  if (!blob || blob.type !== 'image/jpeg') throw new UserError('msg_out_of_memory');
  return new Uint8Array(await blob.arrayBuffer());
}

// ---------------------------------------------------------------------------------------------
// The text of pages

/**
 * The text of the chosen pages of `input` as one UTF-8 file (pagesToText), named after the name
 * typed ("Report.txt"): each line of a page a line of the file, in the order the PDF draws them,
 * and one empty line between two pages. It is read from the page's own text (what the previews
 * show, without Usugami's mark), each font's space width, glyph height and composite glyphs as the
 * app's text extraction measures and reads them (from-pdf/fonts.js). A page without text (none, no
 * letter or digit, or text that can't be read) adds nothing; with `readScans`, such pages are drawn
 * and read with text recognition in `language`, their lines in reading order (only then is it got
 * ready, and downloaded the first time). A page with nothing to draw (no contents, no form field or
 * comment shown) is not read.
 *
 * @param {{ name?: string, bytes: Uint8Array, password?: string, viewBytes?: Uint8Array, viewPassword?: string }} input
 * @param {{ pages?: number[], name?: string, readScans?: boolean, language?: string }} [options]
 *   pages as for pdfToImages; readScans: "Read pages without text" (the screen's switch starts on;
 *   false when not given); language: one of OCR_LANGUAGES (engine/ocr/languages.js)
 * @param {{ onProgress?: (done: number, total: number, stage: 'text'|'download'|'scans') => void, signal?: AbortSignal,
 *   createRecognizer?: (language: string, hooks: object) => Promise<{ recognize: Function, terminate: Function }> }} [hooks]
 *   onProgress: 'text' before each page with contents (its place among the pages chosen); 'download'
 *   while text recognition downloads (done per cent of 100); 'scans' before each page read with it.
 *   createRecognizer: engine/ocr.js's, unless another is given
 * @returns {Promise<{ file: { name: string, bytes: Uint8Array, type: 'text/plain', pageCount: number }, text: string,
 *   withoutText: number[], read: number[], failed: number[], formsOrComments: boolean }>}
 *   withoutText: the pages chosen with no text, also after text recognition where it ran; read: those
 *   text recognition read; failed: those it failed on or never got to; formsOrComments: whether a
 *   page chosen has form fields or comments whose text isn't in the file (text recognition reads
 *   them with the page, as it is shown). pageCount: the pages with text.
 * @throws PasswordError; UserError('pdf_import_failed'); UserError('export_none_failed' |
 *   'export_none_found' | 'export_none_off') when no page chosen has text, with `recognitionFailed`;
 *   createRecognizer's UserError('ocr_problem_download' | 'ocr_problem_failed') when text
 *   recognition can't get ready (nothing is made); CancelledError
 */
export async function pdfToText(input, options = {}, hooks = {}) {
  const { onProgress, signal } = hooks;
  const readScans = !!options.readScans;
  const language = options.language ?? 'en';
  checkCancelled(signal);
  const { pdf, fonts } = await openView(input, { forText: true });
  try {
    checkCancelled(signal);
    const pages = checkedPages(options.pages, pdf.numPages, input);
    const typed = options.name ?? defaultExportName(input);
    const spool = new Map();
    const started = new Set();
    for (let place = 0; place < pages.length; place++) {
      const index = pages[place];
      // As the app checks: when a page with contents is started (before it is read), and here
      // after a page without, which isn't.
      const text = await readPageText(pdf, index, {
        fonts,
        onStart: () => {
          started.add(index);
          checkCancelled(signal);
          onProgress?.(place, pages.length, 'text');
        },
      });
      if (text === undefined) checkCancelled(signal);
      if (text != null && hasText(text)) spool.set(index, text);
      await yieldToUI();
    }
    checkCancelled(signal);
    const annotated = await formsOrCommentsOn(pdf, pages, { signal });
    checkCancelled(signal);

    const read = [];
    const failed = [];
    // A page with nothing drawn on it is white: no text to read, and no reason to get text recognition ready.
    const blank = pages.filter((p) => !spool.has(p) && (started.has(p) || annotated.has(p)));
    if (readScans && blank.length) {
      const create = hooks.createRecognizer ?? (await import('./ocr.js')).createRecognizer;
      const recognizer = await create(language, {
        signal,
        onProgress: (done, total) => onProgress?.(total > 0 ? Math.min(100, Math.floor((100 * done) / total)) : 0, 100, 'download'),
      });
      try {
        for (let done = 0; done < blank.length; done++) {
          checkCancelled(signal);
          onProgress?.(done, blank.length, 'scans');
          const index = blank[done];
          let text;
          try {
            text = await recognizePage(pdf, index, recognizer, signal);
          } catch (e) {
            checkCancelled(signal);
            if (e instanceof CancelledError) throw e;
            // Text recognition went since it was ready: no page after this one can be read either.
            if (e instanceof UserError && /^ocr_problem_/.test(e.key)) {
              failed.push(...blank.slice(done));
              break;
            }
            failed.push(index);
            continue;
          }
          if (hasText(text)) {
            spool.set(index, text);
            read.push(index);
          }
          await yieldToUI();
        }
      } finally {
        recognizer.terminate?.();
      }
    }

    const failedSet = new Set(failed);
    const withoutText = pages.filter((p) => !spool.has(p) && !failedSet.has(p));
    const readSet = new Set(read);
    // pdf.js draws what form fields and comments show, so the pages read with text recognition have it.
    const formsOrComments = [...annotated].some((p) => !readSet.has(p));
    if (!spool.size) {
      const error = new UserError(failed.length ? 'export_none_failed' : readScans ? 'export_none_found' : 'export_none_off');
      error.recognitionFailed = failed.length > 0;
      throw error;
    }
    checkCancelled(signal);
    // Each page's text ends with a line break: one more leaves an empty line between pages.
    const text = pages.filter((p) => spool.has(p)).map((p) => spool.get(p)).join('\n');
    return {
      file: { name: `${textBaseName(typed)}.${TEXT_FORMAT.extension}`, bytes: new TextEncoder().encode(text), type: TEXT_FORMAT.type, pageCount: spool.size },
      text,
      withoutText,
      read,
      failed,
      formsOrComments,
    };
  } finally {
    await closeView(pdf);
  }
}

/**
 * Page `index` drawn on white and read with `recognizer`, as text (textOfLines). It is drawn at the
 * size the app draws it at for reading (RENDER_SIDE on its long side, enlarged at most 2.5 times),
 * then enlarged as the recognizer enlarges every picture it reads (READ_SIDE): drawn at that size
 * directly, so its text stays sharp, where the recognizer then reads it as it is.
 */
async function recognizePage(pdf, index, recognizer, signal) {
  const page = await pdf.getPage(index + 1);
  let canvas = null;
  try {
    const frame = frameOf(page);
    // Android gives a page's size in whole points.
    const pointsWide = Math.max(1, Math.trunc(frame.shownWidth));
    const pointsHigh = Math.max(1, Math.trunc(frame.shownHeight));
    const scale = ocrScale(pointsWide, pointsHigh, RENDER_SIDE, MAX_ENLARGE);
    let width = Math.max(1, Math.trunc(pointsWide * scale));
    let height = Math.max(1, Math.trunc(pointsHigh * scale));
    const enlarge = ocrScale(width, height, READ_SIDE, MAX_ENLARGE);
    if (enlarge > 1 && Math.max(width, height) * enlarge >= READ_SIDE - 0.5) {
      width = Math.max(1, Math.round(width * enlarge));
      height = Math.max(1, Math.round(height * enlarge));
    }
    canvas = await drawPage(page, width, height, signal);
    const recognition = await recognizer.recognize(canvas, { signal });
    return textOfLines((recognition?.lines ?? []).filter((l) => Array.isArray(l?.corners) && l.corners.length === 4));
  } finally {
    release(canvas);
    try {
      page.cleanup();
    } catch {
      // The document is being closed.
    }
  }
}
