// Printing a PDF: the app's Print button (data/PdfPrinting.kt, which hands the file to Android's
// print screen), on the result, in Recent files and in the reader. The browser's print screen takes
// the place of Android's, in one of two ways:
//
// - The browser's own PDF viewer, in a hidden frame of the PDF, prints the PDF as it is (its own
//   pages and sizes, text as text). Only where that works: desktop Chrome and Edge, whose viewer
//   shows in a frame, and only while the page's Content-Security-Policy lets a blob: frame load
//   (frame-src blob:). Firefox shows a PDF in a frame too, but as another origin's page, so what
//   it prints can't be told; phones show none in a frame.
// - Everywhere else, the pages are drawn with pdf.js into pictures, in a layer only print shows
//   (components.css, "Print"), and the page itself is printed. The pictures are 150 dpi (fewer
//   for long PDFs), each on a sheet of its page's size where the browser takes named pages.
//
// Where the browser can't print at all, nothing shows a Print button: canPrint() is false, as the
// app's is on a phone without printing.
import { UserError, CancelledError, checkCancelled } from './errors.js';
import { t, tp } from './i18n.js';
import { progressDialog } from './ui.js';

/** The pictures' resolution, in dots per inch, and for a PDF of more pages than LONG_PDF. */
const DRAWN_DPI = 150;
const LONG_DPI = 110;
const LONG_PDF = 100;
/** The longest side a page's picture may have, in pixels (a poster-sized page). */
const MAX_SIDE = 3000;
/** pdf.js's AnnotationMode.ENABLE: annotations drawn on the canvas, fields with their appearances. */
const ANNOTATIONS_DRAWN = 1;
/** How long the hidden frame may take to load the PDF before it counts as failed. */
const FRAME_LOAD_MS = 30_000;

/**
 * Whether this browser can print a PDF from the app. Print buttons and menu rows show only while
 * this is true (the app's `canPrint`). Read it when drawing a screen, not once: it is false where
 * the page has no print() (some in-app browsers).
 * @returns {boolean}
 */
export function canPrint() {
  return typeof window !== 'undefined' && typeof window.print === 'function';
}

let printing = null;
/** Stops the print being got ready (forgetPrinted). */
let stopper = null;

/**
 * Opens the browser's print screen for `file`, a PDF (an OutputFile or FileItem: `{ name, bytes }`,
 * with `password` if it needs one), named by `file.name`. Resolves once the print screen is up (or,
 * in browsers whose print() waits, once it is closed). Call it only while canPrint() is true, from
 * a tap. A second call while one is getting ready gives the same promise.
 *
 * Drawing the pages shows "Getting ready to print…" with the pages drawn so far, after 400 ms, with
 * Cancel. A file with `hasPassword` (Protect PDF's) is refused without being read.
 * @param {{ name: string, bytes: Uint8Array, password?: string, hasPassword?: boolean }} file
 * @returns {Promise<void>}
 * @throws {UserError} 'print_failed' when the PDF couldn't be sent to print; screens show
 *   tWeb(error.key) in a snackbar.
 * @throws {CancelledError} when Cancel was tapped while the pages were drawn: say nothing.
 */
export function printPdf(file) {
  if (printing) return printing;
  const controller = new AbortController();
  stopper = controller;
  printing = (async () => {
    try {
      if (!canPrint() || !file?.bytes?.length || file.hasPassword) throw new UserError('print_failed');
      clearFrame();
      clearLayer();
      if (framesAllowed() && viewerInFrame() && (await printInFrame(file, controller.signal))) return;
      await printDrawn(file, controller.signal);
    } finally {
      printing = null;
    }
  })();
  return printing;
}

/**
 * Drops what the last print holds of its PDF: the hidden frame and its URL, the pages drawn into
 * the print-only layer. A print still being got ready is stopped (it throws CancelledError).
 * @returns {Promise<void>}
 */
export async function forgetPrinted() {
  stopper?.abort();
  clearFrame();
  clearLayer();
  await printing?.catch(() => {});
  clearFrame();
  clearLayer();
}

// ---------------------------------------------------------------------------------------------
// The browser's own viewer in a hidden frame

/** Whether this page's Content-Security-Policy lets a blob: frame load. */
function framesAllowed() {
  const meta = document.querySelector('meta[http-equiv="Content-Security-Policy" i]');
  if (!meta) return true;
  const directives = new Map();
  for (const part of (meta.getAttribute('content') || '').split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), values);
  }
  const list = directives.get('frame-src') ?? directives.get('child-src') ?? directives.get('default-src');
  return !list || list.some((v) => v.toLowerCase() === 'blob:');
}

/** Whether the browser shows a PDF in a frame with a viewer whose print() prints the PDF: desktop Chromium. */
function viewerInFrame() {
  const brands = navigator.userAgentData;
  return navigator.pdfViewerEnabled === true && brands?.mobile === false &&
    brands.brands.some((b) => /Chromium|Google Chrome|Microsoft Edge/i.test(b.brand));
}

/** The frame of the last PDF printed this way: kept until the next print, as its print screen may still be reading it. */
let frame = null;

function clearFrame() {
  if (!frame) return;
  frame.el.remove();
  URL.revokeObjectURL(frame.url);
  frame = null;
}

/**
 * Prints `file` from a hidden frame showing it in the browser's viewer. False when the frame
 * didn't come to show the PDF (the policy, a viewer turned off): the pages are drawn instead.
 */
async function printInFrame(file, signal) {
  const url = URL.createObjectURL(new Blob([file.bytes], { type: 'application/pdf' }));
  const el = document.createElement('iframe');
  el.className = 'ui-print-frame';
  el.title = file.name;
  el.tabIndex = -1;
  el.setAttribute('aria-hidden', 'true');
  frame = { el, url };
  const loaded = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), FRAME_LOAD_MS);
    el.addEventListener('load', () => { clearTimeout(timer); resolve(true); }, { once: true });
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(false); }, { once: true });
  });
  el.src = url;
  document.body.append(el);
  let doc = null;
  try {
    if (await loaded) doc = el.contentDocument;
  } catch {
    // Another origin's page: not the viewer.
  }
  // Forgotten meanwhile: neither printed here nor drawn.
  checkCancelled(signal);
  if (doc?.contentType !== 'application/pdf' || !el.contentWindow) {
    clearFrame();
    return false;
  }
  // The viewer waits for its PDF before it prints, so this needn't.
  el.contentWindow.focus();
  el.contentWindow.print();
  return true;
}

// ---------------------------------------------------------------------------------------------
// The pages drawn into a print-only layer

/** What printing in the page puts on it until the print screen closes: the layer, the title it replaced. */
let layer = null;

function clearLayer() {
  if (!layer) return;
  window.removeEventListener('afterprint', layer.done);
  layer.el.remove();
  for (const url of layer.urls) URL.revokeObjectURL(url);
  document.documentElement.classList.remove('is-printing');
  if (document.title === layer.title) document.title = layer.oldTitle;
  layer = null;
}

/** A length in points for CSS, rounded down a little so a page's picture never spills onto another sheet. */
const pt = (n) => `${Math.max(1, Math.floor(n * 100) / 100)}pt`;

async function printDrawn(file, signal) {
  const controller = new AbortController();
  signal.addEventListener('abort', () => controller.abort(), { once: true });
  const dialog = progressDialog({ title: t('web_print_preparing'), onCancel: () => controller.abort() });
  const urls = [];
  const pictures = [];
  const sizes = new Map();
  let doc = null;
  try {
    const { openPdfJs } = await import('../lib/pdfjs.js');
    doc = await openPdfJs(file.bytes, { password: file.password });
    const count = doc.numPages;
    const dpi = count > LONG_PDF ? LONG_DPI : DRAWN_DPI;
    for (let n = 1; n <= count; n++) {
      checkCancelled(controller.signal);
      dialog.update((n - 1) / count, tp('progress_pages', count, n, count));
      const page = await doc.getPage(n);
      // The page as it shows, turned as it says, in points.
      const box = page.getViewport({ scale: 1 });
      const scale = Math.min(dpi / 72, MAX_SIDE / Math.max(box.width, box.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext('2d');
      // White paper under a page that has none of its own (data: the page, not the theme).
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      // As a printer would: the comments and fields a PDF marks for print, drawn as they look.
      await page.render({ canvasContext: context, canvas, viewport, intent: 'print', annotationMode: ANNOTATIONS_DRAWN }).promise;
      page.cleanup();
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) throw new UserError('print_failed');
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = document.createElement('img');
      img.alt = '';
      img.src = url;
      await img.decode();
      const key = `${pt(box.width)} ${pt(box.height)}`;
      if (!sizes.has(key)) sizes.set(key, `ui-print-${sizes.size}`);
      img.style.width = pt(box.width);
      img.style.height = pt(box.height);
      img.style.page = sizes.get(key);
      pictures.push(img);
    }
    checkCancelled(controller.signal);
  } catch (e) {
    for (const url of urls) URL.revokeObjectURL(url);
    if (e instanceof CancelledError || e instanceof UserError) throw e;
    throw new UserError('print_failed');
  } finally {
    doc?.loadingTask?.destroy();
    await dialog.close();
  }
  // Forgotten while the dialog was closing.
  if (signal.aborted) {
    for (const url of urls) URL.revokeObjectURL(url);
    throw new CancelledError();
  }
  // Each sheet the size of its page where the browser takes named pages; else every sheet the
  // first page's size, each picture made to fit it.
  const style = document.createElement('style');
  const [first] = sizes.keys();
  style.textContent = `@page { size: ${first}; margin: 0; }\n` +
    [...sizes].map(([size, name]) => `@page ${name} { size: ${size}; margin: 0; }`).join('\n');
  const el = document.createElement('div');
  el.className = 'ui-print-layer';
  el.setAttribute('aria-hidden', 'true');
  el.append(style, ...pictures);
  document.body.append(el);
  // The print job, and the file a "Save as PDF" makes, are named after the PDF, as the app's are.
  const oldTitle = document.title;
  const title = file.name.replace(/\.pdf$/i, '');
  document.title = title;
  document.documentElement.classList.add('is-printing');
  const done = () => clearLayer();
  layer = { el, urls, title, oldTitle, done };
  window.addEventListener('afterprint', done, { once: true });
  window.print();
}
