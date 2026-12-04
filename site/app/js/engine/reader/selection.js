// The reader's text selection, worked out on a page's glyphs: the app's core/TextSelection.kt,
// line for line (its unit tests are in tests/reader.test.mjs). Pure: Node runs it.
//
// A page's text for selecting is { glyphs: [{ text, box, line, wordStart }] } in reading order
// (engine/reader/text.js reads it): what each glyph reads as (never empty), where it is on the page
// as shown (`box`: { left, top, right, bottom, across }, points from its top-left corner, `across`
// whether its line runs across the page as shown), the line it is on (numbered in reading order, a
// line's glyphs one after another) and whether a word starts with it (the first glyph of a line
// always does). A place in a document is { page, glyph }, both zero-based.
//
// A **word** is a run of glyphs on one line from one that starts a word to before the next; a
// Chinese character, a hiragana or a katakana is a word by itself, as that writing has no spaces.
// A line may run across the page as shown or down it (writing down the page, or text on a page
// turned a quarter): everything here measures in both directions.
import { cleanLine, wordGap, COPY_MAX_CHARS } from '../from-pdf/export.js';

/** More characters than this aren't copied at once (ExportText.COPY_MAX_CHARS). */
export { COPY_MAX_CHARS };

/** A glyph box: points on the page as shown, `across` whether its line runs across the page. */
export function glyphBox(left, top, right, bottom, across = true) {
  return { left, top, right, bottom, across };
}

/** A glyph of a page's text for selecting (TextGlyph). */
export function textGlyph(text, box, line, wordStart) {
  return { text, box, line, wordStart };
}

/** A glyph of a document: glyph `glyph` of page `page`, both zero-based (TextPlace). */
export function place(page, glyph) {
  return { page, glyph };
}

/** TextPlace's order: by page, then glyph. */
export function comparePlaces(a, b) {
  return a.page !== b.page ? a.page - b.page : a.glyph - b.glyph;
}

/** Whether two places are the same glyph. */
export function samePlace(a, b) {
  return !!a && !!b && a.page === b.page && a.glyph === b.glyph;
}

const IDEOGRAPHIC = /\p{Ideographic}/u;
const KANA = /\p{Script=Hiragana}|\p{Script=Katakana}/u;
// Right-to-left letters (Java's DIRECTIONALITY_RIGHT_TO_LEFT and _ARABIC), as Redact PDF's bidi.js tells them.
const RIGHT_TO_LEFT = /[\u{590}-\u{5FF}\u{7C0}-\u{85F}\u{FB1D}-\u{FB4F}\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}\u{600}-\u{65F}\u{66D}-\u{6EF}\u{6FA}-\u{7BF}\u{860}-\u{8FF}\u{FB50}-\u{FDFF}\u{FE70}-\u{FEFF}]/u;

/** The first character of `text` (a whole code point), or ''. */
const firstChar = (text) => (text ? String.fromCodePoint(text.codePointAt(0)) : '');

/** The code point `text` ends with, or -1. */
function lastCodePoint(text) {
  if (!text) return -1;
  const low = text.charCodeAt(text.length - 1);
  if (low >= 0xdc00 && low <= 0xdfff && text.length > 1) {
    const high = text.charCodeAt(text.length - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.codePointAt(text.length - 2);
  }
  return low;
}

/**
 * The glyphs of the word at (x, y): the glyph there, or else the nearest within `reach` points
 * of it, and the rest of its word, as { first, last } (indices); null where there is none: blank
 * paper, a page without text.
 */
export function wordAt(page, x, y, reach) {
  const { glyphs } = page;
  let best = -1;
  let bestDistance = Infinity;
  let bestCentre = Infinity;
  glyphs.forEach((glyph, i) => {
    const d = distance(glyph.box, x, y);
    const c = centreDistance(glyph.box, x, y);
    if (d < bestDistance || (d === bestDistance && c < bestCentre)) {
      best = i;
      bestDistance = d;
      bestCentre = c;
    }
  });
  if (best < 0 || bestDistance > reach) return null;
  return wordOf(glyphs, best);
}

/** The word glyph `index` of `glyphs` is in. */
function wordOf(glyphs, index) {
  if (alone(glyphs[index])) return { first: index, last: index };
  const { line } = glyphs[index];
  let first = index;
  while (first > 0 && !glyphs[first].wordStart && glyphs[first - 1].line === line && !alone(glyphs[first - 1])) first--;
  let last = index;
  while (last + 1 < glyphs.length && glyphs[last + 1].line === line && !glyphs[last + 1].wordStart && !alone(glyphs[last + 1])) last++;
  return { first, last };
}

/** Whether `glyph` is a word by itself: a Chinese character, a hiragana or a katakana. */
function alone(glyph) {
  const ch = firstChar(glyph.text);
  if (!ch) return false;
  return IDEOGRAPHIC.test(ch) || KANA.test(ch);
}

/**
 * The glyph a handle held at (x, y) stands on: on the line nearest to it, the glyph nearest along
 * that line (where two are as near, the one whose middle is nearer). The nearest line is, of the
 * lines level with the point (a line across the page from its top to its bottom, one down the page
 * from its left to its right side), the one nearest along it: so a handle beside the end of a short
 * line stands on that line's last glyph, and one in a column on that column's line. Level with none
 * (between two lines, above or below the text), it is the line nearest across, then along. Null on
 * a page without text.
 */
export function glyphNear(page, x, y) {
  const { glyphs } = page;
  if (!glyphs.length) return null;
  let lineFirst = 0;
  let lineLast = 0;
  let bestLevel = false;
  let bestAcross = Infinity;
  let bestAlong = Infinity;
  let start = 0;
  while (start < glyphs.length) {
    let end = start;
    while (end + 1 < glyphs.length && glyphs[end + 1].line === glyphs[start].line) end++;
    const box = union(glyphs, start, end);
    // Across the line (up and down for a line across the page, sideways for one down it), and along it.
    const across = box.across ? gapTo(y, box.top, box.bottom) : gapTo(x, box.left, box.right);
    const along = box.across ? gapTo(x, box.left, box.right) : gapTo(y, box.top, box.bottom);
    const level = across === 0;
    let nearer;
    if (level !== bestLevel) nearer = level;
    else if (level) nearer = along < bestAlong;
    else nearer = across < bestAcross || (across === bestAcross && along < bestAlong);
    if (nearer) {
      lineFirst = start;
      lineLast = end;
      bestLevel = level;
      bestAcross = across;
      bestAlong = along;
    }
    start = end + 1;
  }
  let best = lineFirst;
  let bestGlyph = Infinity;
  let bestCentre = Infinity;
  for (let i = lineFirst; i <= lineLast; i++) {
    const d = distance(glyphs[i].box, x, y);
    const c = centreDistance(glyphs[i].box, x, y);
    if (d < bestGlyph || (d === bestGlyph && c < bestCentre)) {
      best = i;
      bestGlyph = d;
      bestCentre = c;
    }
  }
  return best;
}

/**
 * The glyphs of page `page` (which has `count`) between places `from` and `to`, both included, in
 * either order, as { first, last }: from the first's glyph on its page, whole on the pages between,
 * up to the last's glyph on its page. Null when the page is outside them, or has no glyphs there.
 */
export function onPage(from, to, page, count) {
  const [first, last] = comparePlaces(from, to) <= 0 ? [from, to] : [to, from];
  if (count <= 0 || page < first.page || page > last.page) return null;
  const start = Math.max(0, page === first.page ? first.glyph : 0);
  const end = Math.min(count - 1, page === last.page ? last.glyph : count - 1);
  return start <= end ? { first: start, last: end } : null;
}

/** One box for each line of glyphs `range` ({ first, last }) of `page`: the smallest around that line's glyphs among them. */
export function lineBoxes(page, range) {
  const all = page.glyphs;
  const first = Math.max(0, range.first);
  const last = Math.min(all.length - 1, range.last);
  const boxes = [];
  let start = first;
  while (start <= last) {
    let end = start;
    while (end + 1 <= last && all[end + 1].line === all[start].line) end++;
    boxes.push(union(all, start, end));
    start = end + 1;
  }
  return boxes;
}

/**
 * The text of glyphs `range` of `page`, as PDF to images or text writes it: before a glyph that
 * starts a word, the gap of the characters on either side (a space, or nothing between two Chinese
 * or Japanese characters); a line break before one that starts a line; each line cleaned
 * (ligatures and presentation forms as their letters, control characters dropped), and a line left
 * with nothing left out.
 */
export function text(page, range) {
  const all = page.glyphs;
  let out = '';
  let line = '';
  const endLine = () => {
    const cleaned = cleanLine(line);
    line = '';
    if (!cleaned) return;
    if (out) out += '\n';
    out += cleaned;
  };
  let lineNumber = null;
  for (let i = Math.max(0, range.first); i <= Math.min(all.length - 1, range.last); i++) {
    const glyph = all[i];
    if (!glyph.text) continue;
    if (lineNumber !== null && glyph.line !== lineNumber) endLine();
    else if (glyph.wordStart && line) line += wordGap(lastCodePoint(line), glyph.text.codePointAt(0));
    line += glyph.text;
    lineNumber = glyph.line;
  }
  endLine();
  return out;
}

/** The whole text of `page`. */
export function pageText(page) {
  return page.glyphs.length ? text(page, { first: 0, last: page.glyphs.length - 1 }) : '';
}

/**
 * Where the start handle hangs, in points, as [x, y]: under the outer end of the selection's first
 * glyph `glyph`, its left end in text that runs left to right, its right end in text that runs
 * right to left (on its line the next glyph lies to the left), its upper end in a line down the page.
 */
export function startHandle(page, glyph) {
  const { box } = page.glyphs[glyph];
  switch (direction(page.glyphs, glyph)) {
    case 'right': return [box.left, box.bottom];
    case 'left': return [box.right, box.bottom];
    case 'down': return [(box.left + box.right) / 2, box.top];
    default: return [(box.left + box.right) / 2, box.bottom];
  }
}

/** Where the end handle hangs, in points: under the outer end of the selection's last glyph `glyph` (see startHandle). */
export function endHandle(page, glyph) {
  const { box } = page.glyphs[glyph];
  switch (direction(page.glyphs, glyph)) {
    case 'right': return [box.right, box.bottom];
    case 'left': return [box.left, box.bottom];
    case 'down': return [(box.left + box.right) / 2, box.bottom];
    default: return [(box.left + box.right) / 2, box.top];
  }
}

/**
 * Which way the line of glyph `index` runs ('right', 'left', 'down', 'up'), from where the next
 * glyph on it lies (or the one before it); a glyph alone on its line runs as its writing does
 * (right to left for Hebrew and Arabic), or down for a line down the page.
 */
function direction(glyphs, index) {
  const glyph = glyphs[index];
  const next = glyphs[index + 1]?.line === glyph.line ? glyphs[index + 1] : null;
  const before = glyphs[index - 1]?.line === glyph.line ? glyphs[index - 1] : null;
  let from = null;
  let to = null;
  if (next) {
    from = glyph.box;
    to = next.box;
  } else if (before) {
    from = before.box;
    to = glyph.box;
  }
  if (!from || !to) {
    if (!glyph.box.across) return 'down';
    return RIGHT_TO_LEFT.test(firstChar(glyph.text)) ? 'left' : 'right';
  }
  if (glyph.box.across) return to.left + to.right < from.left + from.right ? 'left' : 'right';
  return to.top + to.bottom < from.top + from.bottom ? 'up' : 'down';
}

/** The smallest box around glyphs `first` to `last` of `all`, running as the first of them does. */
function union(all, first, last) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = first; i <= last; i++) {
    const { box } = all[i];
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.right);
    bottom = Math.max(bottom, box.bottom);
  }
  return glyphBox(left, top, right, bottom, all[first].box.across);
}

/** How far `value` is from the span `low` to `high`: 0 within it. */
const gapTo = (value, low, high) => Math.max(0, Math.max(low - value, value - high));

/** How far (x, y) is from `box`: 0 inside it. */
function distance(box, x, y) {
  const dx = Math.max(0, Math.max(box.left - x, x - box.right));
  const dy = Math.max(0, Math.max(box.top - y, y - box.bottom));
  return Math.sqrt(dx * dx + dy * dy);
}

/** How far (x, y) is from the middle of `box`. */
function centreDistance(box, x, y) {
  const dx = x - (box.left + box.right) / 2;
  const dy = y - (box.top + box.bottom) / 2;
  return Math.sqrt(dx * dx + dy * dy);
}
