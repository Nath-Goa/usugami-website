// A page's text for selecting in the reader: the app's data/ReaderText.kt (PageGlyphReader). The
// glyphs in reading order, each with what it reads as, where it shows on the page as shown (points
// from its top-left corner), its line and whether a word starts with it (engine/reader/selection.js
// works on them). It reads as Redact PDF's Find text does (engine/redact/glyphs.js), in the order
// the PDF draws the text, so a column's lines stay together: a line's words in the order they are
// read, also in Hebrew and Arabic, whose brackets read as their mirror images, and each glyph boxed
// where it is drawn, on a turned or cropped page too. A glyph that reads as nothing or only white
// space is left out, and a word starts after it, as after a gap text extraction finds between two
// words; so is one boxed wholly outside the page. A space that takes no room (as Chromium writes a
// soft hyphen inside a word) is no gap: it is left out without starting a word.
//
// Where it reads otherwise than the app: a line written down the page (a vertical font) is one line
// here, as Find text reads it, rather than a letter to a line carried on (the app's carriesOn).
//
// The lines come from glyphs.js's readingLines, so the reader and Find text read text the same way.
import { pageGlyphs, readingLines } from '../redact/glyphs.js';
import { PageFrame } from '../redact/boxes.js';
import { readingOrder, mirror } from '../redact/bidi.js';

/** Whether a glyph's box lies wholly outside the page as shown. */
function offPage(box, frame) {
  return box.right < 0 || box.bottom < 0 || box.left > frame.shownWidth || box.top > frame.shownHeight;
}

/**
 * The text of the pdf.js page `page` for selecting: { glyphs: [{ text, box, line, wordStart }] }
 * (see selection.js). Throws what pdf.js throws on a page it can't read.
 */
export async function readPageText(page) {
  const frame = PageFrame.fromView(page.view, page.rotate);
  const read = readingLines(await pageGlyphs(page), frame);
  const glyphs = [];
  let lineNumber = -1;
  let startsWord = true;
  for (const line of read) {
    let started = false;
    for (const [glyph, mirrored] of readingOrder(line)) {
      // A gap text extraction found, or a glyph that reads as nothing or only white space: the next starts a word.
      if (glyph === null || !glyph.unicode.trim()) {
        startsWord = true;
        continue;
      }
      const { left, top, right, bottom, across } = glyph.box;
      if (offPage(glyph.box, frame)) continue;
      if (!started) {
        // A line's first glyph starts a word.
        started = true;
        lineNumber++;
        startsWord = true;
      }
      glyphs.push({ text: mirrored ? mirror(glyph.unicode) : glyph.unicode, box: { left, top, right, bottom, across }, line: lineNumber, wordStart: startsWord });
      startsWord = false;
    }
  }
  return { glyphs };
}
