// Opening a PDF for the reader (the app's ReaderState.show and openPreview): pdf.js reads the file
// as it is, with its password, so it shows as viewers show it: its comments and filled-in fields
// drawn, and Usugami's own mark kept (the app draws its view with unmark = false), which the
// kit's openPdf would take off. Each page's size as shown, read once, lays the pages out.
import { preloadPdfJs } from '../../core/pdfdoc.js';
import { passwordDialog } from '../../core/ui.js';
import { UserError, CancelledError, checkCancelled } from '../../core/errors.js';

/** A4 in points: the size taken for a page whose box gives none that can be used (ReaderDocument). */
const FALLBACK = [595, 842];

/** `size` ([w, h] in points), or A4 when it isn't a finite size of at least a point each way. */
export function usable([w, h]) {
  return Number.isFinite(w) && Number.isFinite(h) && w >= 1 && h >= 1 ? [w, h] : FALLBACK.slice();
}

/** Where `text` (ASCII) is in `bytes`, or -1. */
function indexOfAscii(bytes, text) {
  const first = text.charCodeAt(0);
  outer: for (let i = bytes.indexOf(first); i >= 0 && i <= bytes.length - text.length; i = bytes.indexOf(first, i + 1)) {
    for (let j = 1; j < text.length; j++) if (bytes[i + j] !== text.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}

/** The message for a PDF pdf.js can't open, as the kit's openPdf says it. */
function openError(bytes) {
  const certificate = indexOfAscii(bytes, 'Adobe.PubSec') >= 0 || (indexOfAscii(bytes, 'Adobe.PPKLite') >= 0 && indexOfAscii(bytes, '/Encrypt') >= 0);
  return new UserError(certificate ? 'pdf_certificate_unsupported' : 'pdf_import_failed');
}

/** Frees what pdf.js holds for a document (pdf.js 6's document has no destroy()). */
export function closeDoc(doc) {
  try {
    doc?.loadingTask?.destroy()?.catch?.(() => {});
  } catch {
    // Closed already.
  }
}

/** Every page's size as shown ([w, h] in points: its crop box turned by its /Rotate), a few at a time. */
export async function pageSizes(doc, signal) {
  const sizes = new Array(doc.numPages);
  const BATCH = 64;
  for (let start = 0; start < doc.numPages; start += BATCH) {
    checkCancelled(signal);
    const end = Math.min(doc.numPages, start + BATCH);
    const pages = await Promise.all(Array.from({ length: end - start }, (_, k) => doc.getPage(start + k + 1)));
    pages.forEach((page, k) => {
      const [x0, y0, x1, y1] = page.view;
      const w = Math.abs(x1 - x0);
      const h = Math.abs(y1 - y0);
      const turned = (((page.rotate % 360) + 360) % 360) % 180 !== 0;
      sizes[start + k] = usable(turned ? [h, w] : [w, h]);
    });
  }
  return sizes;
}

/**
 * Opens `item` ({ name, bytes, password? }) for reading: { doc (pdf.js), sizes, password }, or null
 * when its password was asked for and Cancel tapped. The password `item.password` (or `password`)
 * is tried first; a wrong one is asked again, saying so. Throws UserError('pdf_import_failed' or
 * 'pdf_certificate_unsupported'), CancelledError once `signal` is aborted.
 * @param {{ name: string, bytes: Uint8Array, password?: string }} item
 * @param {{ signal?: AbortSignal, password?: string, ask?: boolean }} [options]
 */
export async function openForReading(item, { signal, password, ask = true } = {}) {
  let lib;
  try {
    lib = await preloadPdfJs();
  } catch {
    throw new UserError('pdf_import_failed');
  }
  checkCancelled(signal);
  const { openPdfJs, pdfjsLib } = lib;
  const isPassword = (e) => e?.name === 'PasswordException' || (!!pdfjsLib?.PasswordException && e instanceof pdfjsLib.PasswordException);
  /** The document, or null when `pw` isn't its password (or one is needed). */
  const tryOpen = async (pw) => {
    try {
      return await openPdfJs(item.bytes, pw ? { password: pw } : {});
    } catch (e) {
      if (isPassword(e)) return null;
      throw openError(item.bytes);
    }
  };
  let given = password ?? item.password ?? '';
  let doc = await tryOpen(given);
  if (!doc) {
    // A password given that doesn't open it is asked for again, saying it was wrong.
    if (signal?.aborted) throw new CancelledError();
    if (!ask) throw new UserError('pdf_import_failed');
    let opened = null;
    const answer = await passwordDialog({
      fileName: item.name,
      wrong: !!given,
      signal,
      check: async (pw) => {
        opened = await tryOpen(pw);
        return !!opened;
      },
    });
    if (signal?.aborted) {
      closeDoc(opened);
      throw new CancelledError();
    }
    if (answer == null) {
      closeDoc(opened);
      return null;
    }
    doc = opened;
    given = answer;
  }
  try {
    if (!(doc.numPages >= 1)) throw new UserError('pdf_import_failed');
    const sizes = await pageSizes(doc, signal);
    return { doc, sizes, password: given };
  } catch (e) {
    closeDoc(doc);
    if (e instanceof CancelledError || e instanceof UserError) throw e;
    throw new UserError('pdf_import_failed');
  }
}
