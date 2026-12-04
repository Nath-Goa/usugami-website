// Find text in the reader: the app's ReaderSession.find (ui/ReaderState.kt) and
// Redactor.findOnPages (data/Redaction.kt). A long PDF is searched CHUNK pages at a time, from the
// page showing to the end, then from the first page up to it; the matches show as they are found,
// in page order, the match marked staying the same one as those of earlier pages come in.
//
// The pure part (chunks, the found state and how a chunk's matches go into it, Next and Previous)
// runs in Node (tests/reader.test.mjs); findOnPages reads a pdf.js document's pages with Redact
// PDF's text reading (engine/redact/glyphs.js), the same as Find text there, but pages only: the
// reader marks what the pages show, not what comments or form fields say.
import { pageGlyphs, findOnPage, unreadable } from '../redact/glyphs.js';
import { PageFrame } from '../redact/boxes.js';
import { normalize } from '../redact/page-text.js';
import { checkCancelled } from '../../core/errors.js';
import { yieldToUI } from '../../core/dom.js';

export { CHUNK, MAX_MATCHES, chunks, found, merge, step } from './found.js';

/** Whether `query` has anything to find (Redact PDF's folding: blank after it, nothing). */
export function searchable(query) {
  return normalize(String(query ?? '')).length > 0;
}

/**
 * Finds `query` on pages `first` to `last` (zero-based) of the pdf.js document `pdf` (the app's
 * Redactor.findOnPages): { matches: [[box, ...], ...], unread: [page, ...] }, the matches in page
 * order, as they are on each page, each the boxes over its lines (fractions of the page as shown).
 * A page whose text can't be read, or that pdf.js can't read at all, is in `unread`. Throws
 * CancelledError once `signal` is aborted; any other failure is thrown as it is.
 * @param {object} pdf  a PDFDocumentProxy
 * @param {string} query
 * @param {{ first: number, last: number }} pages
 * @param {{ signal?: AbortSignal }} [hooks]
 */
export async function findOnPages(pdf, query, { first, last }, { signal } = {}) {
  const matches = [];
  const unread = [];
  if (!searchable(query)) return { matches, unread };
  for (let i = first; i <= last && i < pdf.numPages; i++) {
    checkCancelled(signal);
    const page = await pdf.getPage(i + 1);
    try {
      const frame = PageFrame.fromView(page.view, page.rotate);
      let glyphs = [];
      try {
        glyphs = await pageGlyphs(page);
        if (unreadable(glyphs)) unread.push(i);
      } catch {
        // A page pdf.js can't read has no text to find.
        unread.push(i);
      }
      checkCancelled(signal);
      matches.push(...findOnPage(glyphs, frame, i, query));
    } finally {
      try {
        page.cleanup();
      } catch {
        // The document was closed meanwhile.
      }
    }
    await yieldToUI();
  }
  return { matches, unread };
}
