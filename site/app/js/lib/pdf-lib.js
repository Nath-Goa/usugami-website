// pdf-lib (Cantoo's fork), served from site/app/vendor. Import PDF building blocks from here:
//   import { PDFDocument, PDFName, rgb } from '../lib/pdf-lib.js';
//
// Two of its methods are replaced here, in memory (the vendored file is as npm gives it). Each
// replacement is made only when the method it stands in for is there, so a later version of
// pdf-lib that names things otherwise works as it comes; tests/pdf-common.test.mjs says so then.
import { PDFCrossRefStream, PDFObjectStreamParser, PDFInvalidObject, PDFRef } from '../../vendor/pdf-lib/pdf-lib.esm.min.js';

export * from '../../vendor/pdf-lib/pdf-lib.esm.min.js';

/**
 * The objects of object streams that pdf-lib couldn't read and that are kept as they are written
 * (see below): they are plain text also in a PDF that had a password, whose streams are decrypted
 * whole.
 */
export const unreadInObjectStreams = new WeakSet();

// Saving with object streams: pdf-lib 2.11.1 looks through the whole cross-reference table for
// every entry it adds, so the time grows with the square of the number of objects (two minutes
// for 200,000). Entries nearly always come in order: one that belongs at the end goes there at
// once, and only the others are looked up a place.
const crossRefs = PDFCrossRefStream?.prototype;
const appendEntry = crossRefs?.appendEntry;
if (typeof appendEntry === 'function') {
  crossRefs.appendEntry = function appendEntryInOrder(entry) {
    const entries = this.entries;
    if (!Array.isArray(entries)) return appendEntry.call(this, entry);
    const last = entries[entries.length - 1];
    if (!last || last.ref.objectNumber <= entry.ref.objectNumber) entries.push(entry);
    else appendEntry.call(this, entry);
    return undefined;
  };
}

// Reading an object stream: pdf-lib gives up the whole stream at the first object in it that it
// can't read (a number written 1.0E-4, say, which viewers take), and every object after that one
// is missing from the document without a word: pages, fonts, pictures. Each object is read on its
// own instead, and one that can't be read is kept as it is written, as pdf-lib keeps such an
// object outside a stream (engine/pdf-common.js then reads it again, more patiently).
const objectStreams = PDFObjectStreamParser?.prototype;
const parseIntoContext = objectStreams?.parseIntoContext;
if (typeof parseIntoContext === 'function' && typeof objectStreams.parseOffsetsAndObjectNumbers === 'function') {
  objectStreams.parseIntoContext = async function parseEachIntoContext() {
    const bytes = this.bytes;
    const usable = !this.alreadyParsed && typeof this.parseObject === 'function' && typeof bytes?.moveTo === 'function'
      && typeof bytes.slice === 'function' && Number.isFinite(bytes.length) && Number.isFinite(this.firstOffset);
    if (!usable) return parseIntoContext.call(this);
    this.alreadyParsed = true;
    const members = this.parseOffsetsAndObjectNumbers();
    // Where each object ends: where the next one in the stream starts.
    const starts = members.map((m) => this.firstOffset + m.offset).sort((a, b) => a - b);
    for (const { objectNumber, offset } of members) {
      const start = this.firstOffset + offset;
      const ref = PDFRef.of(objectNumber, 0);
      let object;
      try {
        bytes.moveTo(start);
        object = this.parseObject(ref);
      } catch {
        const end = starts.find((s) => s > start) ?? bytes.length;
        object = PDFInvalidObject.of(bytes.slice(start, end));
        unreadInObjectStreams.add(object);
      }
      this.context.assign(ref, object);
      if (this.shouldWaitForTick?.()) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return undefined;
  };
}

/** Whether the two replacements above are in place (false: pdf-lib has changed, and they must be looked at again). */
export const pdfLibMended = crossRefs?.appendEntry?.name === 'appendEntryInOrder' && objectStreams?.parseIntoContext?.name === 'parseEachIntoContext';
