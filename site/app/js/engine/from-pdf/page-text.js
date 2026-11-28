// A page's text for PDF to images or text (the app's data/PageTextReader.kt): a line of the page to
// a line of the text, in the order the PDF draws them (so a column's lines stay together), read as
// Redact's Find text reads lines (engine/redact/glyphs.js), from the page's own content: what its
// form fields and comments show is not in it, as text extraction leaves it out. Where a font is
// matched to its dictionary (from-pdf/fonts.js), its space's width, its glyphs' height and what a
// composite font's glyphs read as are the app's (PDFBox's) rather than pdf.js's.
import { pdfjsLib } from '../../lib/pdfjs.js';
import { pageGlyphs } from '../redact/glyphs.js';
import { readingOrder, mirror } from '../redact/bidi.js';
import { PageFrame } from '../redact/boxes.js';
import { cleanLine, wordGap } from './export.js';
import { FontMeasures } from './fonts.js';

const { AnnotationMode, OPS } = pdfjsLib;

/** How long to wait for pdf.js to hand over a font (as pageGlyphs waits). */
const FONT_WAIT_MS = 15000;

/**
 * What a glyph left out of the text reads as, while pageGlyphs places it: a glyph the app reads as
 * nothing, and the space each font is given its width with (a noncharacter, which no text has).
 */
const UNREAD = '\uFFFF';

/** How far outside the crop box, in points, a glyph may start and still be read. */
const SPARE = 1;

/** Text extraction's measures, as engine/redact/glyphs.js has them (PDFBox's PDFTextStripper). */
const SPACING_TOLERANCE = 0.5;
const AVERAGE_CHAR_TOLERANCE = 0.3;

/**
 * Down a line of vertical writing, the next letter of a word is no further from the last than this
 * part of a letter, and the next word no further than VERTICAL_LINE (Finder.carriesOn and
 * Redaction.follows); further than that, it starts another line.
 */
const VERTICAL_LETTER = 0.25;
const VERTICAL_LINE = 0.5;

/** An annotation's flags that keep it off the screen (PDF 32000-1, 12.5.3). */
const HIDDEN = 0x02;
const NO_VIEW = 0x20;

const OPERATOR_LIST = { intent: 'display', annotationMode: AnnotationMode.DISABLE };

/** Each page's frame as viewers show it, from a pdf.js page: its crop box, turned by its /Rotate. */
export const frameOf = (page) => PageFrame.fromView(page.view, page.rotate);

/**
 * `page` (a pdf.js page) as pageGlyphs reads it: its operator list is `operators`, the page's own
 * content only (the glyphs of its form fields' and comments' appearances are left out, as text
 * extraction reads a page's contents alone), as asTheAppReadsIt makes it.
 */
function contentOnly(page, operators) {
  return new Proxy(page, {
    get(target, prop) {
      if (prop === 'getOperatorList') return async () => operators;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** The fonts the operator list sets, once pdf.js has them ready: a Map from each font's id to pdf.js's font object. */
async function fontsOf(page, operators) {
  const ids = new Set();
  const { fnArray, argsArray } = operators;
  for (let i = 0; i < fnArray.length; i++) {
    if (fnArray[i] === OPS.setFont) ids.add(argsArray[i]?.[0]);
    else if (fnArray[i] === OPS.setGState) {
      for (const [key, value] of argsArray[i]?.[0] ?? []) if (key === 'Font' && Array.isArray(value)) ids.add(value[0]);
    }
  }
  const fonts = new Map();
  await Promise.all([...ids].filter((id) => typeof id === 'string').map((id) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), FONT_WAIT_MS);
    try {
      page.commonObjs.get(id, (font) => {
        clearTimeout(timer);
        resolve(font);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  }).then((font) => {
    if (font && typeof font === 'object') fonts.set(id, font);
  })));
  return fonts;
}

/**
 * Calls `visit(glyphs, fontId)` for each showText of the operator list, with the font it draws in
 * (following the graphics state as pageGlyphs does); its result, if any, takes the glyphs' place.
 */
function eachShowText({ fnArray, argsArray }, visit) {
  const out = argsArray.slice();
  let current = null;
  const stack = [];
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
      case OPS.beginGroup:
        stack.push(current);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endGroup:
        if (stack.length) current = stack.pop();
        break;
      case OPS.setFont:
        current = args?.[0] ?? null;
        break;
      case OPS.setGState:
        for (const [key, value] of args?.[0] ?? []) if (key === 'Font' && Array.isArray(value)) current = value[0];
        break;
      case OPS.showText: {
        const glyphs = visit(Array.isArray(args?.[0]) ? args[0] : [], current);
        if (glyphs) out[i] = [glyphs];
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * The page's operator list as pageGlyphs is to read it for the app's text: each font matched to
 * its dictionary first shows a space (UNREAD, taken out afterwards) of the width PDFBox gives its
 * space, as pageGlyphs takes a font's space width from the first space it shows, and keeps it; and
 * each glyph of a composite font that pdf.js had no Unicode for reads as PDFBox reads it (UNREAD
 * when it reads as nothing).
 */
function asTheAppReadsIt(operators, fonts, measured) {
  const fnArray = [];
  const argsArray = [];
  for (const [id, font] of fonts) {
    const space = measured.get(font)?.spaceWidth;
    // pageGlyphs's space width is the glyph's width times the font matrix (a thousandth for most).
    const width = space / (font.fontMatrix?.[0] || 0.001);
    if (!(space > 0) || !(width > 0) || !Number.isFinite(width)) continue;
    fnArray.push(OPS.save, OPS.setFont, OPS.showText, OPS.restore);
    argsArray.push([], [id, 1], [[{ unicode: UNREAD, isSpace: true, width, originalCharCode: 32 }]], []);
  }
  const reread = eachShowText(operators, (glyphs, id) => {
    const m = measured.get(fonts.get(id));
    if (!m?.composite) return null;
    let changed = false;
    const out = glyphs.map((g) => {
      if (!g || typeof g !== 'object' || !Number.isFinite(g.originalCharCode) || typeof g.unicode !== 'string') return g;
      const unicode = m.readGlyph(g.originalCharCode, g.unicode);
      if (unicode === g.unicode) return g;
      changed = true;
      return { ...g, unicode: unicode ?? UNREAD };
    });
    return changed ? out : null;
  });
  return { fnArray: [...fnArray, ...operators.fnArray], argsArray: [...argsArray, ...reread], lastChunk: true };
}

/** The composite fonts' measures whose program must be read for glyphs pdf.js had no Unicode for. */
function programsWanted(operators, fonts, measured) {
  const wanted = new Set();
  eachShowText(operators, (glyphs, id) => {
    const m = measured.get(fonts.get(id));
    if (!m?.readsThroughProgram || m.font !== undefined || wanted.has(m)) return null;
    if (glyphs.some((g) => g && Number.isFinite(g.originalCharCode) && FontMeasures.coerced(g.originalCharCode, g.unicode))) wanted.add(m);
    return null;
  });
  return wanted;
}

/**
 * The page's fonts measured as the app measures them, through `book` (from-pdf/fonts.js): a Map
 * from pdf.js's font objects to their measures, empty when none can be (the page is then read with
 * the measures pdf.js gives).
 */
async function measuredFonts(book, pdf, index, fonts, operators) {
  if (!book || !fonts.size) return new Map();
  try {
    const measured = await book.forPage(index, pdf.numPages, [...fonts.values()]);
    for (const m of programsWanted(operators, fonts, measured)) await book.loadProgram(m);
    return measured;
  } catch {
    return new Map();
  }
}

/**
 * The text of page `index` (zero-based) of `pdf` (a pdf.js document), each line ending with "\n"
 * (the text of a page with glyphs but no letters may be empty or blank); null when the page
 * couldn't be read (a font pdf.js can't use, damaged content); undefined for a page without
 * contents, a blank one, which is neither started nor read (PDFBox draws no such page).
 * `onStart` is told before a page with contents is read, and may throw to stop. `fonts` (a
 * FontBook of from-pdf/fonts.js, for a document opened with fontExtraProperties) measures its fonts
 * as the app does.
 * @param {object} pdf
 * @param {number} index
 * @param {{ onStart?: () => void, fonts?: import('./fonts.js').FontBook }} [hooks]
 * @returns {Promise<string|null|undefined>}
 */
export async function readPageText(pdf, index, { onStart, fonts: book } = {}) {
  let page;
  try {
    page = await pdf.getPage(index + 1);
  } catch {
    onStart?.();
    return null;
  }
  try {
    let operators;
    try {
      operators = await page.getOperatorList(OPERATOR_LIST);
    } catch {
      onStart?.();
      return null;
    }
    if (!operators?.fnArray?.length) return undefined;
    // Outside the try: what it throws (to stop) is no unreadable page.
    onStart?.();
    let glyphs;
    let measured;
    try {
      const fonts = await fontsOf(page, operators);
      measured = await measuredFonts(book, pdf, index, fonts, operators);
      const list = measured.size ? asTheAppReadsIt(operators, fonts, measured) : operators;
      glyphs = (await pageGlyphs(contentOnly(page, list))).filter((g) => g.unicode !== UNREAD);
    } catch {
      return null;
    }
    const heights = new Map();
    for (const [font, m] of measured) if (Number.isFinite(m.height)) heights.set(font, m.height);
    return textOfGlyphs(glyphs, frameOf(page), page.view, heights);
  } finally {
    try {
      page.cleanup();
    } catch {
      // The document is being closed.
    }
  }
}

/**
 * The page's text from its glyphs (pageGlyphs, in drawing order, in the page's own coordinates):
 * those starting within the crop box `view` ([x0, y0, x1, y1]) and a point more, placed on the page
 * as `frame` shows it, read into lines as text extraction reads them, each line in the order it is
 * read and cleaned, ending with "\n". `heights` gives the glyph height (in ems) of fonts PDFBox
 * measures otherwise than pageGlyphs: a Map from pdf.js's font objects.
 */
export function textOfGlyphs(glyphs, frame, view, heights = new Map()) {
  const [left, bottom, right, top] = [Math.min(view[0], view[2]), Math.min(view[1], view[3]), Math.max(view[0], view[2]), Math.max(view[1], view[3])];
  const inside = glyphs.filter((g) => {
    const x = g.origin[0] - left;
    const y = g.origin[1] - bottom;
    return x >= -SPARE && x <= right - left + SPARE && y >= -SPARE && y <= top - bottom + SPARE;
  });
  let text = '';
  for (const line of lines(kept(onShownPage(inside, frame, heights)))) {
    const made = lineText(line);
    const cleaned = cleanLine(made);
    if (cleaned) text += `${cleaned}\n`;
  }
  return text;
}

/**
 * Each glyph placed on the page as shown (points from its top-left corner, y down), with text
 * extraction's measures in the direction its line runs (0, 90, 180 or 270 degrees, clockwise): its
 * own direction, so text that runs up or down the page as shown is read along its line, also on a
 * turned page (PageTextReader.alongItsLine), and writing down the page (a vertical font) comes out
 * a column to a line. A glyph's height is its font's (PDFBox's computeFontHeight, from `heights`,
 * else pageGlyphs's) times the size of one em up: PDFBox's scaling of the text rendering matrix.
 */
function onShownPage(glyphs, frame, heights) {
  const sh = frame.shownHeight;
  const shown = ([x, y]) => {
    const [sx, sy] = frame.toShown(x, y);
    return [sx, sh - sy];
  };
  const out = [];
  for (const g of glyphs) {
    const origin = shown(g.origin);
    const end = shown(g.end);
    const tip = shown([g.origin[0] + g.up[0], g.origin[1] + g.up[1]]);
    const up = [tip[0] - origin[0], tip[1] - origin[1]];
    if (![...origin, ...end, ...up].every(Number.isFinite)) continue;
    let bx = end[0] - origin[0];
    let by = end[1] - origin[1];
    if (Math.hypot(bx, by) < 1e-9) {
      bx = -up[1];
      by = up[0];
    }
    const dir = ((Math.round(Math.atan2(by, bx) / (Math.PI / 2)) % 4) + 4) % 4;
    const cos = [1, 0, -1, 0][dir];
    const sin = [0, 1, 0, -1][dir];
    const along = ([x, y]) => x * cos + y * sin;
    const across = ([x, y]) => -x * sin + y * cos;
    const width = Math.abs(along(end) - along(origin));
    out.push({
      unicode: g.unicode,
      chars: g.chars,
      x: origin[0],
      y: origin[1],
      dir,
      xAdj: along(origin),
      yAdj: across(origin),
      width,
      // Each letter's width, as text extraction keeps them for placing an accent (one a glyph).
      widths: [width],
      height: Math.abs((heights.get(g.font) ?? g.height) * Math.hypot(up[0], up[1])),
      spaceWidth: g.spaceWidth,
      font: g.font ?? null,
      size: g.fontSize ?? 0,
      vertical: !!g.font?.vertical && !g.font?.isType3Font,
    });
  }
  return out;
}

/** Whether a glyph that reads as `unicode` is an accent drawn on its own (TextPosition.isDiacritic). */
function isDiacritic(unicode) {
  if (unicode.length !== 1 || unicode === 'ー') return false;
  return /[\p{Mn}\p{Sk}\p{Lm}]/u.test(unicode);
}

/**
 * Whether glyph b sits over a (TextPosition.contains), as an accent over its letter: they overlap
 * along the line, by more than 15% of a's width where b sticks out on one side, and b's baseline is
 * no more than its height above a's nor more than a's height below it (y runs down the page).
 */
function contains(a, b) {
  const aStart = a.xAdj;
  const aEnd = a.xAdj + a.width;
  const bStart = b.xAdj;
  const bEnd = b.xAdj + b.width;
  if (bEnd <= aStart || bStart >= aEnd) return false;
  if (b.yAdj + b.height < a.yAdj || b.yAdj > a.yAdj + a.height) return false;
  if (bStart > aStart && bEnd > aEnd) return (aEnd - bStart) / a.width > 0.15;
  if (bStart < aStart && bEnd < aEnd) return (bEnd - aStart) / a.width > 0.15;
  return true;
}

/** Accents drawn on their own, as the combining marks text extraction writes them as (TextPosition.DIACRITICS). */
const COMBINING = new Map([
  [0x0060, '̀'], [0x02cb, '̀'], [0x0027, '́'], [0x02b9, '́'], [0x02ca, '́'],
  [0x005e, '̂'], [0x02c6, '̂'], [0x007e, '̃'], [0x02c9, '̄'], [0x00b0, '̊'],
  [0x02ba, '̋'], [0x02c7, '̌'], [0x02c8, '̍'], [0x0022, '̎'], [0x02bb, '̒'],
  [0x02bc, '̓'], [0x0486, '̓'], [0x055a, '̓'], [0x02bd, '̔'], [0x0485, '̔'],
  [0x0559, '̔'], [0x02d4, '̝'], [0x02d5, '̞'], [0x02d6, '̟'], [0x02d7, '̠'],
  [0x02b2, '̡'], [0x02cc, '̩'], [0x02b7, '̫'], [0x02cd, '̱'], [0x005f, '̲'],
  [0x204e, '͙'],
]);

/** An accent as the mark that goes on a letter (TextPosition.combineDiacritic). */
function combining(accent) {
  const known = COMBINING.get(accent.codePointAt(0));
  if (known) return known;
  const form = accent.normalize('NFKC');
  let start = 0;
  let end = form.length;
  while (start < end && form.charCodeAt(start) <= 0x20) start++;
  while (end > start && form.charCodeAt(end - 1) <= 0x20) end--;
  return form.slice(start, end);
}

/** `accent`'s mark put after the letter of `base` it is over (TextPosition.mergeDiacritic). */
function mergeAccent(base, accent) {
  if (accent.unicode.length > 1) return;
  const accentStart = accent.xAdj;
  const accentEnd = accentStart + accent.widths[0];
  let start = base.xAdj;
  const length = base.unicode.length;
  for (let i = 0; i < length; i++) {
    // An accent on a ligature's later letters isn't placed (PDFBOX-2831).
    if (i >= base.widths.length) return;
    const end = start + base.widths[i];
    let at = -1;
    if (accentStart < start && accentEnd <= end) {
      if (i === 0) {
        at = 0;
      } else {
        const overThis = (accentEnd - start) / base.widths[i];
        const overBefore = (start - accentStart) / base.widths[i - 1];
        at = overThis >= overBefore ? i : i - 1;
      }
    } else if (accentStart < start && accentEnd > end) {
      at = i;
    } else if (accentStart >= start && accentEnd <= end) {
      at = i;
    } else if (accentStart >= start && accentEnd > end && i === length - 1) {
      at = i;
    }
    if (at >= 0) {
      base.unicode = base.unicode.slice(0, at + 1) + combining(accent.unicode) + base.unicode.slice(at + 1);
      base.widths = [...base.widths.slice(0, at + 1), 0, ...base.widths.slice(at + 1)];
      return;
    }
    start = end;
  }
}

/**
 * The glyphs as text extraction keeps them: a glyph drawn twice in the same place (fake bold) once,
 * and an accent drawn on its own put on the letter under it as its combining mark.
 */
function kept(glyphs) {
  const out = [];
  const seen = new Map();
  for (const g of glyphs) {
    const tolerance = g.width / g.chars / 3;
    // As PDFBox looks them up (TreeMap.subMap, TreeSet.subSet): from the tolerance before to short of it after.
    const near = (x, y) => x >= g.x - tolerance && x < g.x + tolerance && y >= g.y - tolerance && y < g.y + tolerance;
    const cell = (v) => Math.floor(v);
    let duplicate = false;
    const reach = Math.ceil(tolerance);
    if (reach <= 8) {
      for (let dx = -reach; dx <= reach && !duplicate; dx++) {
        for (let dy = -reach; dy <= reach && !duplicate; dy++) {
          for (const [x, y] of seen.get(`${g.unicode}|${cell(g.x) + dx}|${cell(g.y) + dy}`) ?? []) {
            if (near(x, y)) {
              duplicate = true;
              break;
            }
          }
        }
      }
    } else {
      for (const [key, list] of seen) {
        if (!key.startsWith(`${g.unicode}|`)) continue;
        if (list.some(([x, y]) => near(x, y))) {
          duplicate = true;
          break;
        }
      }
    }
    if (duplicate) continue;
    const key = `${g.unicode}|${cell(g.x)}|${cell(g.y)}`;
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push([g.x, g.y]);
    const previous = out[out.length - 1];
    if (previous && isDiacritic(g.unicode) && contains(previous, g)) {
      mergeAccent(previous, g);
      continue;
    }
    if (previous && isDiacritic(previous.unicode) && contains(g, previous)) {
      mergeAccent(g, previous);
      out.pop();
    }
    out.push(g);
  }
  return out;
}

/** Whether a line with baseline y2 and height h2 is one a glyph at y1, h1 tall is on (PDFBox's overlap). */
function overlap(y1, height1, y2, height2) {
  return Math.abs(y1 - y2) < 0.1 || (y2 <= y1 && y2 >= y1 - height1) || (y1 <= y2 && y1 >= y2 - height2);
}

/**
 * The glyphs in lines, as text extraction reads them: [[glyph or null (a gap where a new word
 * would start), ...], ...]. Down a line of vertical writing, a letter no more than a quarter of a
 * letter after the last carries the word on, one up to half a letter after it is the next word, and
 * one further on starts another line (PageTextReader.carriesOn).
 */
function lines(glyphs) {
  const out = [];
  let line = [];
  let last = null;
  let maxY = -Infinity;
  let maxHeight = -1;
  let endOfLastX = null;
  let lastWordSpacing = -1;
  let previousAverage = -1;
  for (const g of glyphs) {
    // Another font or size: the average letter width starts again from this glyph.
    if (last && (g.font !== last.font || g.size !== last.size)) previousAverage = -1;
    const wordSpacing = g.spaceWidth;
    let deltaSpace;
    if (!wordSpacing || Number.isNaN(wordSpacing)) deltaSpace = Infinity;
    else if (lastWordSpacing < 0) deltaSpace = wordSpacing * SPACING_TOLERANCE;
    else deltaSpace = ((wordSpacing + lastWordSpacing) / 2) * SPACING_TOLERANCE;
    const average = previousAverage < 0 ? g.width / g.chars : (previousAverage + g.width / g.chars) / 2;
    const deltaChar = average * AVERAGE_CHAR_TOLERANCE;
    let expected = endOfLastX === null ? null : endOfLastX + Math.min(deltaSpace, deltaChar);
    if (last) {
      let newLine = g.dir !== last.dir || !overlap(g.yAdj, g.height, maxY, maxHeight);
      let gap = expected !== null && expected < g.xAdj;
      if (!newLine && g.vertical && last.vertical) {
        // Along the line, between the two letters' cells, either way.
        const space = Math.max(g.xAdj - (last.xAdj + last.width), last.xAdj - (g.xAdj + g.width));
        const length = Math.max(last.width, g.width);
        newLine = space > VERTICAL_LINE * length;
        gap = space > VERTICAL_LETTER * length;
      }
      if (newLine) {
        out.push(line);
        line = [];
        gap = false;
        maxY = -Infinity;
        maxHeight = -1;
      }
      if (gap && !last.unicode.endsWith(' ')) line.push(null);
      // A space or more from the last glyph: what is on the line is measured again from this one,
      // as its size may be another (PDFTextStripper.writePage).
      if (Math.abs(g.xAdj - last.xAdj) > wordSpacing + deltaSpace) {
        maxY = -Infinity;
        maxHeight = -1;
      }
    }
    if (g.yAdj >= maxY) maxY = g.yAdj;
    endOfLastX = g.xAdj + g.width;
    line.push(g);
    maxHeight = Math.max(maxHeight, g.height);
    last = g;
    lastWordSpacing = wordSpacing;
    previousAverage = average;
  }
  if (line.length) out.push(line);
  return out;
}

/**
 * A line's text, its glyphs in the order they are read: the words of a line of Hebrew or Arabic
 * in reading order (each glyph drawn mirrored written as what it stands for), and a gap text
 * extraction found between two words written as a space, but not between two Chinese or Japanese
 * characters (PageTextReader.endLine).
 */
function lineText(line) {
  let made = '';
  let gap = false;
  for (const [glyph, mirrored] of readingOrder(line)) {
    if (glyph === null) {
      // Written only between two glyphs, once, as the characters on its two sides ask.
      gap = true;
      continue;
    }
    const unicode = mirrored ? mirror(glyph.unicode ?? '') : (glyph.unicode ?? '');
    if (!unicode) continue;
    if (gap && made) made += wordGap(made.codePointAt(lastCodePointAt(made)), unicode.codePointAt(0));
    gap = false;
    made += unicode;
  }
  return made;
}

/** Where the last code point of `text` starts. */
function lastCodePointAt(text) {
  const i = text.length - 1;
  const code = text.charCodeAt(i);
  return i > 0 && code >= 0xdc00 && code <= 0xdfff && (text.charCodeAt(i - 1) & 0xfc00) === 0xd800 ? i - 1 : i;
}

/**
 * The zero-based pages of `pages` (sorted) of `pdf` with a form field or a comment the page shows:
 * an annotation that is not a link or a pop-up, is neither hidden nor left out of view, and has room
 * on the page (an invisible signature has none) (withFormsOrComments). Pages whose annotations
 * can't be read count as having none.
 * @returns {Promise<Set<number>>}
 */
export async function formsOrCommentsOn(pdf, pages, { signal } = {}) {
  const found = new Set();
  for (const index of pages) {
    if (signal?.aborted) break;
    let page;
    try {
      page = await pdf.getPage(index + 1);
      const annotations = await page.getAnnotations({ intent: 'display' });
      if (annotations.some(shows)) found.add(index);
    } catch {
      // Unreadable annotations: none.
    } finally {
      try {
        page?.cleanup();
      } catch {
        // Closed meanwhile.
      }
    }
  }
  return found;
}

/** Whether an annotation (pdf.js's data of it) is a form field or comment its page shows. */
function shows(a) {
  if (!a || a.subtype === 'Link' || a.subtype === 'Popup') return false;
  const flags = Number(a.annotationFlags) || 0;
  if (flags & (HIDDEN | NO_VIEW)) return false;
  const r = a.rect;
  if (!Array.isArray(r) || r.length !== 4 || !r.every(Number.isFinite)) return false;
  return Math.abs(r[2] - r[0]) > 0 && Math.abs(r[3] - r[1]) > 0;
}
