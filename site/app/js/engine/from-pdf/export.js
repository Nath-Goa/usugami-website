// PDF to images or text: the sizes, names, page choice and text rules (the app's core/PageExport.kt,
// with ReadingOrder of core/TextDetection.kt and the page choice of ui/FromPdfOptions.kt). Apart
// from pdf.js and the canvas, so a screen can show names and counts before the engine has loaded,
// and Node can test them.
import { withSuffix, withSuffixes, sanitizeName, uniqueName, baseName } from '../../core/names.js';
import { formatPagesInOrder, formatPages, parsePageSelection } from '../page-selection.js';
import { readPages } from '../page-choice.js';

/** How big pages are drawn, in pixels to an inch of the page (ExportImageSize). */
export const IMAGE_SIZES = Object.freeze({ small: 100, medium: 200, large: 300 });

/** The kinds of image a page becomes (ExportImageFormat, OutputType). */
export const IMAGE_FORMATS = Object.freeze({
  jpg: Object.freeze({ type: 'image/jpeg', extension: 'jpg' }),
  png: Object.freeze({ type: 'image/png', extension: 'png' }),
});

/** The text file (OutputType.TEXT). */
export const TEXT_FORMAT = Object.freeze({ type: 'text/plain', extension: 'txt' });

/** As Redaction.MAX_PIXELS: 48 MB as a bitmap, known to fit on a phone with 2 GB of memory. */
export const MAX_PIXELS = 12_000_000;

/** As OcrScale.MAX_SIDE. */
export const MAX_SIDE = 8192;

/** Below this, on the long side, a shortage of memory is reported rather than worked around. */
export const MIN_LONG_SIDE = 1000;

/** As Redactor.JPEG_QUALITY (0 to 100): the size is the user's choice, not the quality. */
export const JPEG_QUALITY = 90;

/** At most this many characters of the text show on the result screen. */
export const PREVIEW_CHARS = 20_000;

/**
 * A longer text isn't copied (the app's clipboard goes through a 1 MB limit of Android's, which a
 * text in more than one byte a character would pass): the file is the way to it then.
 */
export const COPY_MAX_CHARS = 200_000;

const FALLBACK = 'Usugami';
const TYPED_ENDING = /\.(pdf|jpg|jpeg|png)$/i;
const TYPED_TXT = /\.txt$/i;
const MAX_PAGES_TEXT = 40;

/** Kotlin's Char.isWhitespace: spaces (the no-break ones too), line breaks and some controls. */
const KOTLIN_SPACE = /^[\t\n\u000b\f\r\u001c-\u001f\p{Zs}\p{Zl}\p{Zp}]$/u;
const isSpace = (ch) => KOTLIN_SPACE.test(ch);

/** Kotlin's String.trim(). */
function kotlinTrim(text) {
  let start = 0;
  let end = text.length;
  while (start < end && isSpace(text[start])) start++;
  while (end > start && isSpace(text[end - 1])) end--;
  return text.slice(start, end);
}

/** Kotlin's trimEnd { it.isWhitespace() || it == '.' }. */
function trimSpacesAndDots(text) {
  let end = text.length;
  while (end > 0 && (isSpace(text[end - 1]) || text[end - 1] === '.')) end--;
  return text.slice(0, end);
}

/** Kotlin's trimEnd(). */
function trimEndSpaces(text) {
  let end = text.length;
  while (end > 0 && isSpace(text[end - 1])) end--;
  return text.slice(0, end);
}

// ---------------------------------------------------------------------------------------------
// Pages as images (ExportImages)

/**
 * Pixels for a page `shownWidth` × `shownHeight` points big as shown, at `dpi`: the page's size ×
 * dpi / 72, unless that is more than MAX_PIXELS or more than MAX_SIDE on a side, when it gets as
 * many as the caps allow, in the same shape, and `reduced` is true. At least 1 × 1. Throws
 * RangeError for a size that isn't one (ExportImages.pixelSize).
 * @returns {{ width: number, height: number, reduced: boolean }}
 */
export function pixelSize(shownWidth, shownHeight, dpi) {
  // Points as the app has them, in single precision.
  const w = Math.fround(shownWidth);
  const h = Math.fround(shownHeight);
  if (!(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h) && dpi > 0)) {
    throw new RangeError(`Bad page size ${shownWidth} × ${shownHeight} at ${dpi} dpi`);
  }
  const wanted = dpi / 72;
  const allowed = Math.min(Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / Math.max(w, h));
  if (wanted <= allowed) {
    const width = Math.max(1, Math.round(w * wanted));
    const height = Math.max(1, Math.round(h * wanted));
    // Rounded up on both sides, a page just inside the caps could be a pixel over them.
    if (width * height <= MAX_PIXELS && Math.max(width, height) <= MAX_SIDE) return { width, height, reduced: false };
    return capped(w * wanted, h * wanted, false);
  }
  return capped(w * allowed, h * allowed, true);
}

/** `width` × `height` rounded down, so the caps hold, but never under a pixel. */
function capped(width, height, reduced) {
  // A hair under a whole number is the whole number: 8192 worked out as 8191.999… stays 8192.
  let w = Math.min(MAX_SIDE, Math.max(1, Math.floor(width + 1e-6)));
  let h = Math.min(MAX_SIDE, Math.max(1, Math.floor(height + 1e-6)));
  while (w * h > MAX_PIXELS) {
    if (w >= h) w--;
    else h--;
  }
  return { width: w, height: h, reduced };
}

/**
 * The next smaller try after drawing at `size` ran out of memory: half the pixels, in the same
 * shape; null once the long side would be under MIN_LONG_SIDE (ExportImages.smaller).
 * @param {{ width: number, height: number }} size
 * @returns {{ width: number, height: number, reduced: true } | null}
 */
export function smaller(size) {
  const width = Math.max(1, Math.floor(size.width / Math.SQRT2));
  const height = Math.max(1, Math.floor(size.height / Math.SQRT2));
  if (Math.max(width, height) < MIN_LONG_SIDE) return null;
  return { width, height, reduced: true };
}

/** The name typed, without a typed ".pdf", ".jpg", ".jpeg" or ".png" ending, whatever its case. */
export function typedBase(typed) {
  return trimSpacesAndDots(kotlinTrim(String(typed ?? ''))).replace(TYPED_ENDING, '');
}

/**
 * The name of each page's image, for the zero-based `pages`, without its ending: "Report_p3" for
 * page 3, as Split PDF names a part of one page. A long name is cut alike for all, so they sort
 * together; a blank one is "Usugami" (ExportImages.names, FileNames.pageParts).
 * @param {string} typed
 * @param {number[]} pages
 * @returns {string[]}
 */
export function imageNames(typed, pages) {
  const taken = new Set();
  return withSuffixes(typedBase(typed), pages.map((p) => `_p${pagesText([p])}`), FALLBACK).map((name) => {
    const unique = uniqueName(name, taken);
    taken.add(unique);
    return unique;
  });
}

/** What the images are called together, and their ZIP file: "Report_images" (ExportImages.resultName). */
export function imagesName(typed) {
  return withSuffix(typedBase(typed), '_images', FALLBACK);
}

// ---------------------------------------------------------------------------------------------
// Text taken from pages (ExportText)

const CONTROL = /\p{Cc}/u;
const LETTER_OR_DIGIT = /[\p{L}\p{Nd}]/u;
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}]/u;

/**
 * One line as it is written into the file (ExportText.clean): presentation forms (ligatures such
 * as "ﬁ", Hebrew and Arabic letters in the shapes they take beside others) as the letters they
 * stand for (NFKC on those alone, trimmed as PDFBox trims them); control characters but tab,
 * U+FEFF, U+FFFC and U+FFFD dropped; white space at the end trimmed, at the start kept.
 * @param {string} line
 */
export function cleanLine(line) {
  let out = '';
  for (const ch of String(line)) {
    const cp = ch.codePointAt(0);
    if (cp === 0x09) {
      out += '\t';
    } else if (CONTROL.test(ch) || cp === 0xfeff || cp === 0xfffc || cp === 0xfffd) {
      // Dropped.
    } else if (cp === 0xfdf2 && out.length && (out[out.length - 1] === 'ا' || out[out.length - 1] === 'ﺍ')) {
      // The ligature for "Allah" after an alef: its letters but the alef, which is there already.
      out += 'لله';
    } else if ((cp >= 0xfb00 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) {
      // Trimmed as Java's String.trim: an Arabic vowel mark on its own, U+FE76 say, is a space and the mark.
      out += javaTrim(ch.normalize('NFKC'));
    } else {
      out += ch;
    }
  }
  return trimEndSpaces(out);
}

/** Java's String.trim(): characters up to U+0020 off both ends. */
function javaTrim(text) {
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) <= 0x20) start++;
  while (end > start && text.charCodeAt(end - 1) <= 0x20) end--;
  return text.slice(start, end);
}

/** Whether a page's text counts as text: it has a letter or a digit, of any script (ExportText.hasText). */
export function hasText(text) {
  return LETTER_OR_DIGIT.test(String(text ?? ''));
}

/**
 * What a gap between two words of a line is written as, given the code points `before` and
 * `after` it (-1 for none): a space, or nothing between two characters of writing that puts no
 * spaces between its words (Chinese characters, kana, bopomofo and their punctuation, the
 * full-width and half-width forms among it), where a gap is only how the line was spread out
 * (ExportText.gap).
 */
export function wordGap(before, after) {
  return unspaced(before) && unspaced(after) ? '' : ' ';
}

function unspaced(cp) {
  if (!(cp >= 0x2e80 && cp <= 0x10ffff)) return false;
  if (UNSPACED_SCRIPT.test(String.fromCodePoint(cp))) return true;
  // 、。「」 and the like; kana's voiced marks and ゠ ・ ー, which Unicode counts as common to all writing;
  // full-width punctuation (，！？：；（） and the like) and half-width ｡｢｣､･ ｰ ﾞ ﾟ, common to all writing too.
  return (cp >= 0x3001 && cp <= 0x303f) || (cp >= 0x3099 && cp <= 0x309c) || cp === 0x30a0 || cp === 0x30fb || cp === 0x30fc ||
    (cp >= 0xff01 && cp <= 0xff0f) || (cp >= 0xff1a && cp <= 0xff20) || (cp >= 0xff3b && cp <= 0xff40) || (cp >= 0xff5b && cp <= 0xff65) ||
    cp === 0xff70 || cp === 0xff9e || cp === 0xff9f;
}

/** The text file's name, "Report", without its ending (".txt" is added); a blank one is "Usugami" (ExportText.baseName). */
export function textBaseName(typed) {
  return sanitizeName(trimSpacesAndDots(kotlinTrim(String(typed ?? ''))).replace(TYPED_TXT, ''), FALLBACK);
}

/** Zero-based `pages` (in order) as a part's name says them: at most 40 characters (FileNames.pagesText). */
function pagesText(pages) {
  const all = formatPagesInOrder(pages);
  if (all.length <= MAX_PAGES_TEXT) return all;
  const items = all.split(',');
  const end = `,…,${items[items.length - 1]}`;
  let start = items[0];
  for (const item of items.slice(1, -1)) {
    if (start.length + 1 + item.length + end.length > MAX_PAGES_TEXT) break;
    start += `,${item}`;
  }
  return start + end;
}

/**
 * Zero-based `pages` as a note lists them, counted from 1, in order, each once, with runs as ranges
 * ("3,5-7"), and cut to 40 characters as a part's name cuts them ("1,3,5,…,399") (ExportText.pagesListed).
 * @param {Iterable<number>} pages
 */
export function pagesListed(pages) {
  return pagesText([...new Set(pages)].sort((a, b) => a - b));
}

/**
 * What of `text` the result screen shows: all of it when it has at most PREVIEW_CHARS characters
 * (UTF-16 units, as the app counts them), else its first PREVIEW_CHARS, cut back to the last line
 * break in them, and never between the two halves of a character (ExportText.preview).
 * @param {string} text
 */
export function textPreview(text) {
  if (text.length <= PREVIEW_CHARS) return text;
  const lineBreak = text.lastIndexOf('\n', PREVIEW_CHARS);
  if (lineBreak > 0) return text.slice(0, lineBreak);
  const code = text.charCodeAt(PREVIEW_CHARS - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? PREVIEW_CHARS - 1 : PREVIEW_CHARS);
}

/** Whether the result's Copy copies `text`: at most COPY_MAX_CHARS characters (else msg_text_too_long). */
export function canCopy(text) {
  return String(text ?? '').length <= COPY_MAX_CHARS;
}

/**
 * A page's text from the lines text recognition read on it, each { text, corners } (its four
 * corners, top-left, top-right, bottom-right and bottom-left as the text reads, in pixels): the
 * lines in reading order (columns one after the other, see readingOrder), each cleaned and trimmed,
 * empty ones dropped, each ending with "\n". Empty when none is left (ExportText.ofLines).
 * @param {{ text: string, corners: { x: number, y: number }[] }[]} lines
 */
export function textOfLines(lines) {
  let out = '';
  for (const index of readingOrder(lines.map((l) => l.corners))) {
    const line = kotlinTrim(cleanLine(lines[index].text ?? ''));
    if (line) out += `${line}\n`;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Reading order of recognized lines (ReadingOrder in core/TextDetection.kt)

/** Columns of at least this many lines on each side of a gap narrower than a line height. */
const MIN_COLUMN_LINES = 3;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
/** Height across the text: the longer of the left and right edges (OcrQuad.height). */
const quadHeight = (c) => Math.max(dist(c[0], c[3]), dist(c[1], c[2]));

/**
 * The order in which to read lines given by their four corners: columns one after the other, each
 * from top to bottom, and pieces of the same line from left to right. The page is first turned so
 * that the lines are level (by their mean angle, so a tilted photo works too), then cut
 * recursively at the widest gap (a recursive XY cut). A column gap must be at least one line high
 * to count, so separate boxes on one line stay together, or half a line between columns of
 * MIN_COLUMN_LINES lines or more (ReadingOrder.of).
 * @param {{ x: number, y: number }[][]} quads
 * @returns {number[]} the indexes of `quads`, in reading order
 */
export function readingOrder(quads) {
  if (quads.length < 2) return quads.map((_, i) => i);
  // The mean direction of the text, then again of only the lines within 45° of it, so that a line
  // at right angles to the rest (an arXiv paper's ID down its margin) doesn't tilt the page.
  const first = direction(quads, null);
  const [cos, sin] = first ? (direction(quads, first) ?? first) : [1, 0];
  const items = quads.map((corners, index) => {
    // Turned by minus the text's angle, so the lines are level.
    const xs = corners.map((p) => p.x * cos + p.y * sin);
    const ys = corners.map((p) => -p.x * sin + p.y * cos);
    const [topLeft, topRight] = corners;
    const along = (topRight.x - topLeft.x) * cos + (topRight.y - topLeft.y) * sin;
    const across = -(topRight.x - topLeft.x) * sin + (topRight.y - topLeft.y) * cos;
    if (Math.abs(across) < Math.abs(along)) {
      // A line at an angle of its own (a page photographed at a slant fans its lines out) is only
      // as high as it is thick: the bounds of a long one would reach into its neighbours.
      const middle = ys.reduce((s, v) => s + v, 0) / ys.length;
      const h = quadHeight(corners);
      return makeItem(index, Math.min(...xs), Math.max(...xs), middle - h / 2, middle + h / 2);
    }
    return makeItem(index, Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys));
  });
  const heights = items.map((it) => it.bottom - it.top).sort((a, b) => a - b);
  const lineHeight = Math.max(1, heights[Math.floor(items.length / 2)]);
  const order = [];
  cut(items, lineHeight, order);
  return order;
}

/**
 * The mean direction [cos, sin] of the lines from their top-left to their top-right corners,
 * weighted by length; with `around`, of only the lines within 45° of that direction. Null if there
 * are none, or they cancel out.
 */
function direction(quads, around) {
  let sumX = 0;
  let sumY = 0;
  for (const [topLeft, topRight] of quads) {
    const dx = topRight.x - topLeft.x;
    const dy = topRight.y - topLeft.y;
    if (around && dx * around[0] + dy * around[1] <= Math.sqrt(0.5) * Math.hypot(dx, dy)) continue;
    sumX += dx;
    sumY += dy;
  }
  const length = Math.hypot(sumX, sumY);
  return length > 0 ? [sumX / length, sumY / length] : null;
}

/** A line, level; lines are compared by their middle half, so boxes that overlap a little still count as separate rows. */
function makeItem(index, left, right, top, bottom) {
  return { index, left, right, top, bottom, coreTop: top + (bottom - top) / 4, coreBottom: bottom - (bottom - top) / 4 };
}

/** The widest gap between items along one axis, with where it is; null without any gap. */
function widestGap(items, start, end) {
  const sorted = items.slice().sort((a, b) => start(a) - start(b));
  let reach = end(sorted[0]);
  let best = null;
  for (const item of sorted.slice(1)) {
    const size = start(item) - reach;
    if (size > 0 && (best === null || size > best.size)) best = { after: reach, size };
    reach = Math.max(reach, end(item));
  }
  return best;
}

/** Cuts `all` recursively (with a stack of its own, as a page can have a thousand lines). */
function cut(all, lineHeight, order) {
  const pending = [all];
  while (pending.length) {
    const items = pending.pop();
    if (items.length === 1) {
      order.push(items[0].index);
      continue;
    }
    const rows = widestGap(items, (it) => it.coreTop, (it) => it.coreBottom);
    let columns = widestGap(items, (it) => it.left, (it) => it.right);
    if (columns && !(columns.size >= lineHeight || (columns.size >= lineHeight / 2 &&
      items.filter((it) => it.right <= columns.after).length >= MIN_COLUMN_LINES &&
      items.filter((it) => it.left > columns.after).length >= MIN_COLUMN_LINES))) columns = null;
    // A row gap measured between the middle halves of lines is half a line wider than the space.
    const rowSpace = rows ? rows.size - lineHeight / 2 : -Infinity;
    let first;
    let second;
    if (columns && columns.size > rowSpace) {
      first = items.filter((it) => it.right <= columns.after);
      second = items.filter((it) => !(it.right <= columns.after));
    } else if (rows) {
      first = items.filter((it) => it.coreBottom <= rows.after);
      second = items.filter((it) => !(it.coreBottom <= rows.after));
    } else {
      // Overlapping boxes: left to right, as pieces of one line.
      for (const it of items.slice().sort((a, b) => a.left - b.left || a.top - b.top)) order.push(it.index);
      continue;
    }
    pending.push(second, first);
  }
}

// ---------------------------------------------------------------------------------------------
// The page choice (ui/FromPdfOptions.kt, ui/PageGrids.kt)

/**
 * The pages to convert, zero-based and in page order: all of them while `text` is blank, else the
 * pages typed ("1,3,5-8"), each once (PdfToolsViewModel.exportPages). Throws PageSelectionError (a
 * UserError: its key and args are the message to show) for pages that can't be read.
 * @param {string} text
 * @param {number} pageCount
 * @returns {number[]}
 */
export function exportPages(text, pageCount) {
  if (isBlank(text)) return Array.from({ length: Math.max(0, pageCount) }, (_, i) => i);
  return parsePageSelection(text, pageCount).sort((a, b) => a - b);
}

const BLANK = /^[\t\n\x0B\f\r\x1C-\x1F\p{Zs}\p{Zl}\p{Zp}]*$/u;
const isBlank = (text) => BLANK.test(String(text ?? ''));

/**
 * The pages `text` names, zero-based, as the previews show them chosen and the count counts them:
 * none while it is blank or can't be read (a range half typed) (typedPages).
 * @returns {number[]}
 */
export function chosenPages(text, pageCount) {
  return readPages(text, pageCount) ?? [];
}

/**
 * The field's text after page `index` (zero-based) is tapped in the row of previews: the page added
 * or, when it is chosen, taken away, all of them written sorted as ranges ("2,5-7"). Left as it is
 * while what is typed can't be read, rather than replaced by this page alone (PagesChoice).
 * @returns {string}
 */
export function tapPage(text, pageCount, index) {
  const now = readPages(text, pageCount);
  if (now === null) return String(text ?? '');
  return formatPages(now.includes(index) ? now.filter((p) => p !== index) : [...now, index]);
}

/**
 * What the line under the pages field says, for t(key, ...args): "To convert: all pages" while it
 * is blank, else "To convert: 3 of 12" (none counted while it can't be read).
 * @returns {{ key: string, args: number[] }}
 */
export function pagesLabel(text, pageCount) {
  if (isBlank(text)) return { key: 'export_pages_all', args: [] };
  return { key: 'export_pages_count', args: [chosenPages(text, pageCount).length, pageCount] };
}

/**
 * The name, without its ending, of the image of the third page (the last, in a PDF of fewer pages)
 * as the run names it from `typed`: a long name is cut as the images of the pages in `pagesText`
 * are cut (all of them while it is blank or can't be read), to leave room for the longest page
 * number among them, so the example is cut as the files are (exampleImageName). For
 * "Each image adds its page number: {1}" with the ending added.
 */
export function exampleImageName(typed, pagesTyped, pageCount) {
  const example = Math.min(3, pageCount) - 1;
  const chosen = chosenPages(pagesTyped, pageCount);
  // The last page has the longest number; typed pages are made in page order.
  const last = chosen.length ? Math.max(...chosen) : pageCount - 1;
  return imageNames(typed, [...new Set([example, last])])[0];
}

/** The name the file name field starts with: the PDF's own, made safe ("Report" for Report.pdf). */
export function defaultExportName(input) {
  return sanitizeName(input?.name ? baseName(String(input.name)) : FALLBACK, FALLBACK);
}

/**
 * Zero-based `pages` as a note names them (NotedPages): how many there are and their numbers
 * ("3,5-7"), or null for none.
 * @returns {{ count: number, listed: string } | null}
 */
export function notedPages(pages) {
  const list = [...new Set(pages ?? [])];
  return list.length ? { count: list.length, listed: pagesListed(list) } : null;
}

// ---------------------------------------------------------------------------------------------
// What the screens say (ui/FromPdfOptions.kt, ui/FromPdfResult.kt)

/**
 * The line under the working dialog's bar for onProgress(done, total, stage), for t(key, ...args),
 * one message to a line (PdfToolsViewModel.tell): "Image 2 of 5", "Getting the text: page 2 of 5",
 * "Reading pages without text: 1 of 2"; while text recognition downloads, "Downloading text
 * recognition…", "{1}% downloaded" and the note that it happens the first time.
 * @returns {{ key: string, args: number[] }[]}
 */
export function progressLines(done, total, stage) {
  switch (stage) {
    case 'images': return [{ key: 'export_progress_image', args: [done + 1, total] }];
    case 'text': return [{ key: 'export_progress_text', args: [done + 1, total] }];
    case 'scans': return [{ key: 'export_progress_scans', args: [done + 1, total] }];
    case 'download': return [
      { key: 'ocr_downloading', args: [] },
      ...(total > 0 ? [{ key: 'ocr_download_percent', args: [done] }] : []),
      { key: 'ocr_download_note', args: [] },
    ];
    default: throw new RangeError(`Unknown stage ${stage}`);
  }
}

/**
 * The notes on a result of PDF to images or text, each a paragraph of its own (exportNotesText):
 * the pages without text and why, those text recognition failed on or read, form fields and
 * comments left out, and the pages whose images have fewer pixels. Each is { key, count, args }
 * for tp(key, count, ...args), or { key, args } for t(); none when there is nothing to say.
 * `readScans`: whether text recognition was on for the run.
 * @param {{ withoutText?: number[], failed?: number[], read?: number[], formsOrComments?: boolean, reduced?: number[] }} outcome
 * @param {{ readScans?: boolean }} [run]
 * @returns {{ key: string, count?: number, args: any[] }[]}
 */
export function exportNotes(outcome, { readScans = false } = {}) {
  const notes = [];
  const add = (key, pages) => {
    const noted = notedPages(pages);
    if (noted) notes.push({ key, count: noted.count, args: [noted.count, noted.listed] });
  };
  add(readScans ? 'export_no_text_found' : 'export_no_text_off', outcome.withoutText);
  add('export_ocr_failed_pages', outcome.failed);
  add('export_scans_read', outcome.read);
  if (outcome.formsOrComments) notes.push({ key: 'export_forms_left_out', args: [] });
  add('export_images_reduced', outcome.reduced);
  return notes;
}
