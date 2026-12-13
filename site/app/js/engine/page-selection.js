// Page numbers as people type them on the PDF screens: "1,3,5-8" for a list of pages and
// "1-3;5;7-9" for Split's separate ranges (the app's PdfPageSelection.kt). Typed numbers count from
// 1; the page indexes returned count from 0. What is typed may use the digits of another script
// (Arabic-Indic "٣", Devanagari "३") and the Arabic comma and semicolon, as an Arabic keyboard
// writes them: they read as 3, "," and ";".
import { UserError } from '../core/errors.js';
import { withSuffix, withSuffixes, sanitizeName, uniqueName, baseName } from '../core/names.js';

/** Why typed pages can't be used, and the string that says so (strings.xml). */
const PROBLEM_KEYS = {
  FORMAT: 'pdf_pages_format',
  RANGES_FORMAT: 'pdf_ranges_format',
  OUT_OF_RANGE: 'pdf_pages_range',
  REVERSED: 'pdf_pages_reversed',
  CHUNK_SIZE: 'pdf_pages_chunk',
};

/** The problems whose message names the page count ("Pages must be between 1 and 6."). */
const NAMES_COUNT = new Set(['OUT_OF_RANGE', 'CHUNK_SIZE']);

/**
 * Page input the screens can't use. `problem` says why ('FORMAT', 'RANGES_FORMAT', 'OUT_OF_RANGE',
 * 'REVERSED' or 'CHUNK_SIZE'); as a UserError, its key and args are the message to show.
 */
export class PageSelectionError extends UserError {
  constructor(problem, pageCount) {
    super(PROBLEM_KEYS[problem], ...(NAMES_COUNT.has(problem) ? [pageCount] : []));
    this.name = 'PageSelectionError';
    this.problem = problem;
    this.pageCount = pageCount;
  }
}

// Java's \s and \d, as the app's regular expression has them: ASCII only.
const RANGE = /^[ \t\n\x0B\f\r]*(\d+)[ \t\n\x0B\f\r]*(?:-[ \t\n\x0B\f\r]*(\d+)[ \t\n\x0B\f\r]*)?$/;
const INT_MAX = 2147483647;

function checkCount(pageCount) {
  // A screen asking about a PDF without pages: as the app's "Check the page numbers" message.
  if (!Number.isInteger(pageCount) || pageCount < 1) throw new UserError('pdf_invalid_pages');
}

/** A whole number as Kotlin's toIntOrNull reads it: null when it doesn't fit in an Int. */
function toInt(digits) {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value <= INT_MAX ? value : null;
}

/** The pages of one part, like "3" or "2-5", zero-based. */
function range(text, pageCount) {
  const match = RANGE.exec(text);
  if (!match) throw new PageSelectionError('FORMAT', pageCount);
  // A number too long for an Int is out of range too.
  const first = toInt(match[1]);
  if (first === null) throw new PageSelectionError('OUT_OF_RANGE', pageCount);
  let last = first;
  if (match[2] !== undefined) {
    last = toInt(match[2]);
    if (last === null) throw new PageSelectionError('OUT_OF_RANGE', pageCount);
  }
  if (first >= 1 && first <= pageCount && last >= 1 && last < first) throw new PageSelectionError('REVERSED', pageCount);
  if (first < 1 || first > pageCount || last < first || last > pageCount) throw new PageSelectionError('OUT_OF_RANGE', pageCount);
  const pages = [];
  for (let page = first; page <= last; page++) pages.push(page - 1);
  return pages;
}

/**
 * The pages typed like "5,1,3-4" (Split's "Selected pages"), zero-based, in the order typed and
 * each once: [4, 0, 2, 3]. Throws PageSelectionError for input it can't use.
 * @param {string} text
 * @param {number} pageCount
 * @returns {number[]}
 */
export function parsePageSelection(text, pageCount) {
  checkCount(pageCount);
  const result = new Set();
  for (const part of normalized(String(text ?? '')).split(',')) {
    for (const page of range(part, pageCount)) result.add(page);
  }
  return [...result];
}

/**
 * Split's custom ranges typed like "1-2;5;3-4", each a list of zero-based pages: [[0, 1], [4], [2, 3]].
 * Input typed like a page list ("1-3,5") is told how ranges are separated ('RANGES_FORMAT').
 * @param {string} text
 * @param {number} pageCount
 * @returns {number[][]}
 */
export function parseRanges(text, pageCount) {
  checkCount(pageCount);
  return normalized(String(text ?? '')).split(';').map((part) => {
    try {
      return range(part, pageCount);
    } catch (e) {
      if (e instanceof PageSelectionError && e.problem === 'FORMAT') throw new PageSelectionError('RANGES_FORMAT', pageCount);
      throw e;
    }
  });
}

/**
 * The pages in chunks of `pagesPerFile` (Split's "Fixed chunks"), the last one shorter if need be:
 * 5 pages by 2 are [[0, 1], [2, 3], [4]]. `pagesPerFile` may be the text typed ("5", or "५": read
 * as the app reads it, in the digits of any script); anything but a whole number from 1 to
 * `pageCount` throws PageSelectionError with 'CHUNK_SIZE'.
 * @param {number} pageCount
 * @param {number|string} pagesPerFile
 * @returns {number[][]}
 */
export function fixedChunks(pageCount, pagesPerFile) {
  checkCount(pageCount);
  const size = typeof pagesPerFile === 'string' ? parseCount(pagesPerFile) : pagesPerFile;
  if (!Number.isInteger(size) || size < 1 || size > pageCount) throw new PageSelectionError('CHUNK_SIZE', pageCount);
  const chunks = [];
  for (let start = 0; start < pageCount; start += size) {
    const chunk = [];
    for (let page = start; page < Math.min(start + size, pageCount); page++) chunk.push(page);
    chunks.push(chunk);
  }
  return chunks;
}

// What Kotlin's trim() takes off both ends: the characters Char.isWhitespace() accepts, which are
// the Unicode space, line and paragraph separators and these control characters. (JavaScript's
// trim() also takes off U+FEFF, and leaves U+001C to U+001F.)
const BLANK = '[\\t\\n\\x0B\\f\\r\\x1C-\\x1F\\p{Zs}\\p{Zl}\\p{Zp}]';
const BLANK_ENDS = new RegExp(`^${BLANK}+|${BLANK}+$`, 'gu');
// What Kotlin's toIntOrNull() reads: a plus or minus sign, if any, then decimal digits of any
// script (Character.digit: the Unicode category Nd), "५" and "５" as well as "5".
const WHOLE_NUMBER = /^([+-]?)(\p{Nd}+)$/u;
const DIGIT = /^\p{Nd}$/u;

/**
 * The value of the decimal digit with UTF-16 code `code`. The digits of a script stand in a row,
 * zero to nine: it is the digit's place in its row.
 */
function digitValue(code) {
  let zero = code;
  while (code - zero < 9 && DIGIT.test(String.fromCharCode(zero - 1))) zero--;
  return code - zero;
}

const ARABIC_COMMA = '\u060C';
const ARABIC_SEMICOLON = '\u061B';

/**
 * `text` with every digit written as 0-9 and the Arabic comma and semicolon as the ones page lists
 * use (PdfPageSelection.normalized). Kotlin reads one UTF-16 character at a time, so a digit beyond
 * U+FFFF (two of them) stays as it is, and is no page number.
 */
function normalized(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === ARABIC_COMMA) out += ',';
    else if (c === ARABIC_SEMICOLON) out += ';';
    else if (DIGIT.test(c)) out += digitValue(text.charCodeAt(i));
    else out += c;
  }
  return out;
}

/**
 * "Pages per PDF" as typed, read as the app reads it (`text.trim().toIntOrNull() ?: 0`): a whole
 * number, also in the digits of another script, or 0 for anything else and for a number that
 * doesn't fit in an Int.
 */
export function parseCount(text) {
  const match = WHOLE_NUMBER.exec(text.replace(BLANK_ENDS, ''));
  if (!match) return 0;
  let value = 0;
  for (const digit of match[2]) {
    // A digit beyond U+FFFF is two characters to Kotlin, neither of them a digit.
    if (digit.length > 1) return 0;
    value = value * 10 + digitValue(digit.charCodeAt(0));
    if (value > INT_MAX) return 0;
  }
  return match[1] === '-' ? -value : value;
}

/** Joins the zero-based pages of `pages`, in its order, as one-based numbers with runs going up as ranges. */
function writeRuns(pages) {
  const parts = [];
  let start = 0;
  while (start < pages.length) {
    let end = start;
    while (end + 1 < pages.length && pages[end + 1] === pages[end] + 1) end++;
    parts.push(end === start ? `${pages[start] + 1}` : `${pages[start] + 1}-${pages[end] + 1}`);
    start = end + 1;
  }
  return parts.join(',');
}

/**
 * Zero-based `pages` written the way people type them, sorted, each once, runs as ranges: pages
 * 1, 4, 5 and 6 become "2,5-7". Blank for no pages. Reorganize's "Selected pages" field shows the
 * pages tapped so.
 * @param {Iterable<number>} pages
 * @returns {string}
 */
export function formatPages(pages) {
  return writeRuns([...new Set(pages)].sort((a, b) => a - b));
}

/**
 * Like formatPages, but in the order given, as Split's "Selected pages" keeps it (tapping a page
 * adds it at the end): pages 9, 0, 1, 2 and 4 become "10,1-3,5". Only runs going up become ranges.
 * @param {number[]} pages
 * @returns {string}
 */
export function formatPagesInOrder(pages) {
  return writeRuns([...pages]);
}

// ---------------------------------------------------------------------------------------------
// The names Split, Merge and Reorganize give their PDFs (the view model's defaultName). Here rather
// than in organize.js so a screen can show the name before that engine, with pdf-lib, has loaded;
// organize.js exports them too.

/** The most characters a part's name gives its pages (FileNames.MAX_PAGES_TEXT). */
const MAX_PAGES_TEXT = 40;

/**
 * Zero-based `pages` (in order) as a part's name says them (FileNames.pagesText): "3", "3-5",
 * "10,1-3,5"; a list longer than 40 characters keeps its first items and its last, "1,3,5,…,99".
 * @param {number[]} pages
 * @returns {string}
 */
export function pagesText(pages) {
  const all = writeRuns([...pages]);
  if (all.length <= MAX_PAGES_TEXT) return all;
  const items = all.split(',');
  const end = ',…,' + items[items.length - 1];
  let start = items[0];
  for (const item of items.slice(1, -1)) {
    if (start.length + 1 + item.length + end.length > MAX_PAGES_TEXT) break;
    start += ',' + item;
  }
  return start + end;
}

/**
 * What Split adds to the name of part `index` (zero-based), which holds `pages`: the pages,
 * counted from 1, as in "_p3-5" (FileNames.pageParts). `index` is not part of it: two parts with
 * the same pages are kept apart as files made together are, "Report_p1-3 (2)".
 */
export function partSuffix(index, pages) {
  return '_p' + pagesText(pages);
}

/**
 * The names of Split's parts (FileNames.pageParts): `base` followed by each part's pages, a long
 * base cut once so they all begin alike, and unique among them, ignoring case.
 * @param {string} base
 * @param {number[][]} parts zero-based pages of each part
 * @param {string} fallback
 * @returns {string[]}
 */
export function pageParts(base, parts, fallback) {
  const taken = new Set();
  return withSuffixes(base, parts.map((pages, i) => partSuffix(i, pages)), fallback).map((name) => {
    const unique = uniqueName(name, taken);
    taken.add(unique);
    return unique;
  });
}

/**
 * The name the tool's PDF gets unless another is typed (no extension), after `input`, the (first)
 * PDF: { name, pageCount? }. tool: 'split', 'merge' or 'reorganize'. Report.pdf gives "Report"
 * (each part adds its pages after it: "Report_p3-5"), "Merged_PDF" and "Report_reorganized".
 */
export function defaultName(tool, input) {
  const base = input?.name ? baseName(input.name) : 'Usugami';
  switch (tool) {
    case 'split': return sanitizeName(base, 'Usugami');
    case 'merge': return 'Merged_PDF';
    case 'reorganize': return withSuffix(base, '_reorganized', 'Usugami');
    default: throw new Error(`Unknown tool ${tool}`);
  }
}
