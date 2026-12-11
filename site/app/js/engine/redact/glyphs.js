// Where each glyph of a page is, for Find text. pdf.js's text content gives runs of text, not
// glyphs, so this follows the page's operator list (its content and its annotations' appearances,
// as pdf.js draws them) the way pdf.js's canvas does, glyph by glyph, with each glyph's own advance.
// Then, as the app's PDFBox text stripper does, the glyphs are read into lines and words, and a
// gap where the PDF has no space is told from the spacing of letter-spaced text.
import { pdfjsLib } from '../../lib/pdfjs.js';
import { multiply, IDENTITY, boxesFor, LEVEL_SLOPE } from './boxes.js';
import { PageTextBuilder, fold } from './page-text.js';
import { readingOrder, mirror } from './bidi.js';

const { OPS, AnnotationMode } = pdfjsLib;

const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const FONT_IDENTITY = [0.001, 0, 0, 0.001, 0, 0];

/** The font boxes of Helvetica, Times and Courier, regular and bold (from their font metrics). */
const STANDARD_BOXES = {
  'sans-serif': [[-166, -225, 1000, 931], [-170, -228, 1003, 962]],
  serif: [[-168, -218, 1000, 898], [-168, -218, 1000, 935]],
  monospace: [[-23, -250, 715, 805], [-113, -250, 749, 801]],
};

/** How long to wait for pdf.js to hand over a font before reading on with typical measures. */
const FONT_WAIT_MS = 15000;

/**
 * How far a font reaches above and below the baseline, in ems: the higher of its ascent and its
 * bounding box's top, so accents on capitals are covered, and the lower of its descent and its
 * bounding box's bottom. Values out of reason give way to typical ones (as the app's fontExtent).
 */
function fontExtent(font) {
  if (!font || typeof font !== 'object') return { ascent: 1, descent: -0.3, height: 0.6 };
  const fm = font.fontMatrix ?? FONT_IDENTITY;
  // pdf.js's box is the font descriptor's /FontBBox, in thousandths of an em whatever the font
  // program's own matrix says (1/2048 for an OpenType font that LibreOffice embeds as Type 1):
  // scaled by that matrix, the box of a match ended below the tops of its letters. Only a Type 3
  // font's box is in its own glyph space. (The app scales by the font's matrix throughout.)
  const sy = font.isType3Font ? (Math.abs(fm[3]) || 0.001) : 0.001;
  const ascents = [];
  const descents = [];
  if (typeof font.ascent === 'number') ascents.push(font.ascent);
  if (typeof font.descent === 'number') descents.push(font.descent);
  let bbox = font.bbox;
  // pdf.js keeps no box for the standard fonts: theirs, as PDF readers know them.
  if (!(bbox && bbox.length === 4 && bbox[3] > bbox[1])) bbox = STANDARD_BOXES[font.fallbackName]?.[font.bold ? 1 : 0];
  let height = 0.6;
  if (bbox && bbox.length === 4) {
    ascents.push(bbox[3] * sy);
    descents.push(bbox[1] * sy);
    // Text extraction takes half the font's box as a glyph's height.
    const half = ((bbox[3] - bbox[1]) * sy) / 2;
    if (half >= 0.3 && half <= 1) height = half;
  }
  const ascent = Math.max(...ascents.filter((a) => a >= 0.5 && a <= 1.3), -Infinity);
  const descent = Math.min(...descents.filter((d) => d >= -0.5 && d <= -0.05), Infinity);
  return {
    ascent: Number.isFinite(ascent) ? ascent : 1,
    descent: Number.isFinite(descent) ? descent : -0.3,
    height,
  };
}

/** The fonts the operator list sets, once pdf.js has them ready. */
async function loadFonts(page, opList) {
  const ids = new Set();
  const { fnArray, argsArray } = opList;
  for (let i = 0; i < fnArray.length; i++) {
    if (fnArray[i] === OPS.setFont) ids.add(argsArray[i][0]);
    else if (fnArray[i] === OPS.setGState) {
      for (const [key, value] of argsArray[i][0] ?? []) if (key === 'Font' && Array.isArray(value)) ids.add(value[0]);
    }
  }
  const fonts = new Map();
  await Promise.all([...ids].map((id) => new Promise((resolve) => {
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
  }).then((font) => fonts.set(id, font))));
  return fonts;
}

/**
 * The glyphs pdf.js draws on a page, its annotations' appearances included, in drawing order:
 * [{ unicode, points (four corners, user space: start and end at the descent, start and end at
 * the ascent), origin, end, up (one em up, as a vector), along (one unit along the line, as a
 * vector), spaceWidth, height (text extraction's glyph height), chars, font (pdf.js's font
 * object, or null), fontSize (Tf's size), vertical (written down its line with a vertical font) }],
 * everything in the page's own coordinates (PDF user space). The list has `drawnUnread: true` when
 * the page shows text outside a text object, in a tiling pattern's cell or in a soft mask's group.
 */
export async function pageGlyphs(page) {
  const opList = await page.getOperatorList({ intent: 'display', annotationMode: AnnotationMode.ENABLE });
  const fonts = await loadFonts(page, opList);
  const extents = new Map();
  const extentOf = (font) => {
    if (!extents.has(font)) extents.set(font, fontExtent(font));
    return extents.get(font);
  };
  // Each font's space width, in ems, once one of its spaces has been seen.
  const spaces = new Map();
  const glyphs = [];

  const fresh = (ctm) => ({
    ctm, textMatrix: null, x: 0, y: 0, lineX: 0, lineY: 0, charSpacing: 0, wordSpacing: 0,
    textHScale: 1, leading: 0, font: null, fontSize: 0, fontDirection: 1, fontMatrix: FONT_IDENTITY, textRise: 0,
  });
  let st = fresh(IDENTITY);
  const stack = [];
  const annotationDepths = [];

  const setFont = (id, size) => {
    const font = fonts.get(id);
    st.font = font && typeof font === 'object' ? font : null;
    st.fontMatrix = st.font?.fontMatrix ?? FONT_IDENTITY;
    if (size < 0) {
      st.fontSize = -size;
      st.fontDirection = -1;
    } else {
      st.fontSize = size;
      st.fontDirection = 1;
    }
  };
  const moveText = (tx, ty) => {
    st.x = st.lineX += tx;
    st.y = st.lineY += ty;
  };

  const showText = (items) => {
    const font = st.font;
    const fontSize = st.fontSize;
    if (!fontSize) return;
    const fd = st.fontDirection;
    const hs = st.textHScale * fd;
    const fm = st.fontMatrix;
    const type3 = !!font?.isType3Font;
    const vertical = !type3 && !!font?.vertical;
    const spacingDir = font?.vertical ? 1 : -1;
    const extent = extentOf(font);
    const base = multiply(st.ctm, multiply(st.textMatrix ?? IDENTITY, [1, 0, 0, 1, st.x, st.y + st.textRise]));
    // Glyphs are placed in a local space: pdf.js's canvas space (y down) for fonts it draws, the
    // font's own (y up) for Type 3 fonts.
    const local = multiply(base, type3 ? [hs, 0, 0, fd, 0, 0] : (fd > 0 ? [hs, 0, 0, -1, 0, 0] : [hs, 0, 0, 1, 0, 0]));
    const upSign = type3 ? 1 : -1;
    const was = fontSize * (fm[0] || 0.001);
    const alongUnit = Math.hypot(local[0], local[1]);
    let spaceEm = spaces.get(font);
    let x = 0;
    for (const glyph of items) {
      if (typeof glyph === 'number') {
        x += (spacingDir * glyph * fontSize) / 1000;
        continue;
      }
      if (!glyph || typeof glyph !== 'object') continue;
      const spacing = (glyph.isSpace ? st.wordSpacing : 0) + st.charSpacing;
      const unicode = typeof glyph.unicode === 'string' ? glyph.unicode : '';
      const width = Number.isFinite(glyph.width) ? glyph.width : 0;
      if ((glyph.isSpace || unicode === ' ') && width > 0 && spaceEm === undefined) {
        spaceEm = width * (fm[0] || 0.001);
        spaces.set(font, spaceEm);
      }
      let points, origin, end, up, advance;
      const asc = extent.ascent * fontSize * upSign;
      const desc = extent.descent * fontSize * upSign;
      if (type3) {
        const w = (fm[0] * width + fm[2] * 0) * fontSize;
        points = [[x, desc], [x + w, desc], [x, asc], [x + w, asc]];
        origin = [x, 0];
        end = [x + w, 0];
        up = [x, fontSize];
        advance = w + spacing;
      } else if (vertical) {
        const vmetric = Array.isArray(glyph.vmetric) ? glyph.vmetric : [-1000, width / 2, 880];
        const vx = -vmetric[1] * was;
        const vy = vmetric[2] * was;
        const down = -vmetric[0] * was;
        const across = (width || -vmetric[0]) * was;
        const baseline = x + vy;
        points = [[vx, baseline + desc], [vx + across, baseline + desc], [vx, baseline + asc], [vx + across, baseline + asc]];
        origin = [0, x];
        end = [0, x + down];
        up = [fontSize, x];
        advance = down - spacing * fd;
      } else {
        const w = width * was;
        points = [[x, desc], [x + w, desc], [x, asc], [x + w, asc]];
        origin = [x, 0];
        end = [x + w, 0];
        up = [x, -fontSize];
        advance = w + spacing * fd;
      }
      const o = apply(local, origin[0], origin[1]);
      const u = apply(local, up[0], up[1]);
      // The way the line runs, also for a glyph that takes no room along it (an accent set over a letter).
      const a = vertical ? apply(local, origin[0], origin[1] + 1) : apply(local, origin[0] + 1, origin[1]);
      glyphs.push({
        unicode,
        points: points.map(([px, py]) => apply(local, px, py)),
        origin: o,
        end: apply(local, end[0], end[1]),
        up: [u[0] - o[0], u[1] - o[1]],
        along: [a[0] - o[0], a[1] - o[1]],
        spaceWidth: (spaceEm ?? 0.25) * fontSize * alongUnit,
        height: extent.height,
        chars: Math.max(1, unicode.length),
        // Text extraction starts its average letter width afresh where the font or size changes.
        font,
        fontSize,
        vertical,
      });
      x += advance;
    }
    if (type3 || !vertical) st.x += x * hs;
    else st.y -= x;
  };

  // Text a viewer draws where text extraction doesn't read (the app's Finder.processOperator,
  // 4.1.0): shown outside a text object, in the cell of a tiling pattern the page paints with, or
  // in the group of a soft mask it sets. pdf.js hands over the first and the last with the page's
  // own drawing, and they are found here where it draws them; a pattern's cell it keeps apart,
  // unread. All three put the page among those to look through by hand (see unreadable).
  // A soft mask whose group (/G) has no /Group entry of its own comes as a form like any other, with
  // nothing to say it is a mask's: it is the form that ended just before the graphics state that
  // sets the mask (pdf.js reads /G while it reads the gs).
  let inText = false;
  /** For each group begun and not yet ended, whether it is a soft mask's. */
  const groups = [];
  let masks = 0;
  let drawnUnread = false;
  /** For each form begun and not yet ended, whether it has shown text so far. */
  const forms = [];
  /** Whether the form that ended last showed text, while nothing but its ends came after it. */
  let formWithText = false;

  const { fnArray, argsArray } = opList;
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i] ?? [];
    const fn = fnArray[i];
    switch (fn) {
      case OPS.setFillColorN:
      case OPS.setStrokeColorN:
        if (args[0] === 'TilingPattern' && patternShowsText(args[2])) drawnUnread = true;
        break;
      case OPS.endText:
        inText = false;
        break;
      case OPS.save:
        stack.push({ ...st });
        break;
      case OPS.restore:
        if (stack.length > (annotationDepths[annotationDepths.length - 1] ?? 0)) st = stack.pop();
        break;
      case OPS.transform:
        st.ctm = multiply(st.ctm, args);
        break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ...st });
        forms.push(false);
        if (args[0]) st.ctm = multiply(st.ctm, Array.from(args[0]));
        break;
      case OPS.paintFormXObjectEnd: {
        if (stack.length) st = stack.pop();
        formWithText = forms.pop() ?? false;
        if (formWithText && forms.length) forms[forms.length - 1] = true;
        break;
      }
      case OPS.endGroup:
        if (stack.length) st = stack.pop();
        if (groups.pop()) masks--;
        break;
      case OPS.beginGroup: {
        stack.push({ ...st });
        const mask = !!args[0]?.smask;
        groups.push(mask);
        if (mask) masks++;
        break;
      }
      case OPS.beginAnnotation: {
        // Drawn from the page's own coordinates, whatever state the page's content left.
        annotationDepths.push(stack.length);
        stack.push({ ...st });
        const transform = args[2] ?? IDENTITY;
        const matrix = args[3] ?? IDENTITY;
        st = fresh(multiply(multiply(IDENTITY, Array.from(transform)), Array.from(matrix)));
        break;
      }
      case OPS.endAnnotation: {
        const depth = annotationDepths.pop() ?? 0;
        while (stack.length > depth + 1) stack.pop();
        if (stack.length > depth) st = stack.pop();
        break;
      }
      case OPS.beginText:
        inText = true;
        st.textMatrix = null;
        st.x = st.lineX = 0;
        st.y = st.lineY = 0;
        break;
      case OPS.setTextMatrix: {
        const m = args.length === 1 ? Array.from(args[0]) : args.slice(0, 6);
        st.textMatrix = m;
        st.x = st.lineX = 0;
        st.y = st.lineY = 0;
        break;
      }
      case OPS.moveText:
        moveText(args[0], args[1]);
        break;
      case OPS.setLeadingMoveText:
        st.leading = args[1];
        moveText(args[0], args[1]);
        break;
      case OPS.setLeading:
        st.leading = -args[0];
        break;
      case OPS.nextLine:
        moveText(0, st.leading);
        break;
      case OPS.setCharSpacing:
        st.charSpacing = args[0];
        break;
      case OPS.setWordSpacing:
        st.wordSpacing = args[0];
        break;
      case OPS.setHScale:
        st.textHScale = args[0] / 100;
        break;
      case OPS.setTextRise:
        st.textRise = args[0];
        break;
      case OPS.setFont:
        setFont(args[0], args[1]);
        break;
      case OPS.setGState:
        for (const [key, value] of args[0] ?? []) {
          if (key === 'Font' && Array.isArray(value)) setFont(value[0], value[1]);
          // A soft mask set: its group, read just before, is the form that ended last.
          else if (key === 'SMask' && value === true && formWithText) drawnUnread = true;
        }
        break;
      case OPS.showText:
        if (showsGlyphs(args[0])) {
          if (!inText || masks > 0) drawnUnread = true;
          if (forms.length) forms[forms.length - 1] = true;
        }
        showText(args[0] ?? []);
        break;
      default:
        break;
    }
    // Only the end of what a form was marked as, and what pdf.js waits for, may come between a
    // mask's group and the graphics state that sets it.
    if (fn !== OPS.paintFormXObjectEnd && fn !== OPS.endMarkedContent && fn !== OPS.dependency) formWithText = false;
  }
  if (drawnUnread) glyphs.drawnUnread = true;
  return glyphs;
}

/** Whether a text-showing operator's glyphs (pdf.js's list of glyphs and spacings) show any. */
const showsGlyphs = (items) => Array.isArray(items) && items.some((g) => g && typeof g === 'object');

/** How deep patterns drawn in patterns are looked into: deeper, one counts as showing text. */
const MAX_NESTED_TEXT = 16;

/**
 * Whether a tiling pattern's cell (pdf.js's operator list of it) shows text, in itself or in a
 * pattern it paints with (the app's Finder.drawsText). What pdf.js can't read of it, it leaves out.
 */
function patternShowsText(ir, depth = 0) {
  if (depth > MAX_NESTED_TEXT) return true;
  const fns = ir?.fnArray;
  const all = ir?.argsArray;
  if (!fns) return false;
  for (let i = 0; i < fns.length; i++) {
    const args = all?.[i] ?? [];
    if (fns[i] === OPS.showText && showsGlyphs(args[0])) return true;
    if ((fns[i] === OPS.setFillColorN || fns[i] === OPS.setStrokeColorN) && args[0] === 'TilingPattern' && patternShowsText(args[2], depth + 1)) return true;
  }
  return false;
}

// ---- Reading glyphs as text ----

const SPACING_TOLERANCE = 0.5;
const AVERAGE_CHAR_TOLERANCE = 0.3;

/** Directions are told apart to half a degree: 720 of them. */
const DIRECTIONS = 720;
const DIRECTION_STEP = (2 * Math.PI) / DIRECTIONS;

/**
 * Each glyph placed on the page as shown (points from its top-left corner, y down), with text
 * extraction's measures in the direction its line runs: `dir` counts half degrees clockwise (0
 * for a level line, 180 for one running down the page). Text extraction takes the nearest
 * quarter turn; along a line that isn't level (a scan lying askew made searchable, a watermark
 * written across the page) each glyph is then a little higher than the one before, and after a
 * few words the line is taken for a new one, in the middle of a word. Measured in the line's own
 * direction, its glyphs are all at one height. A level or upright line (within a quarter of a
 * degree) is measured exactly as before. (The app, with PDFBox, takes the quarter turn.)
 */
function onShownPage(glyphs, frame) {
  const sh = frame.shownHeight;
  const shown = ([x, y]) => {
    const [sx, sy] = frame.toShown(x, y);
    return [sx, sh - sy];
  };
  const out = [];
  for (const g of glyphs) {
    const points = g.points.map(shown);
    const origin = shown(g.origin);
    const end = shown(g.end);
    const tip = shown([g.origin[0] + g.up[0], g.origin[1] + g.up[1]]);
    const up = [tip[0] - origin[0], tip[1] - origin[1]];
    if (![...points.flat(), ...origin, ...end, ...up].every(Number.isFinite)) continue;
    let bx = end[0] - origin[0];
    let by = end[1] - origin[1];
    if (Math.hypot(bx, by) < 1e-9) {
      // No advance: the way its line runs (slanted letters lean, so not a quarter turn from "up").
      const ahead = g.along ? shown([g.origin[0] + g.along[0], g.origin[1] + g.along[1]]) : null;
      if (ahead && ahead.every(Number.isFinite) && Math.hypot(ahead[0] - origin[0], ahead[1] - origin[1]) > 0) {
        bx = ahead[0] - origin[0];
        by = ahead[1] - origin[1];
      } else {
        bx = -up[1];
        by = up[0];
      }
    }
    const dir = ((Math.round(Math.atan2(by, bx) / DIRECTION_STEP) % DIRECTIONS) + DIRECTIONS) % DIRECTIONS;
    const quarter = DIRECTIONS / 4;
    const cos = dir % quarter === 0 ? [1, 0, -1, 0][dir / quarter] : Math.cos(dir * DIRECTION_STEP);
    const sin = dir % quarter === 0 ? [0, 1, 0, -1][dir / quarter] : Math.sin(dir * DIRECTION_STEP);
    const along = ([x, y]) => x * cos + y * sin;
    const acrossOf = ([x, y]) => -x * sin + y * cos;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    // Whether the line runs across the page as shown, from the direction of the advance (or of "up").
    const dx = end[0] - origin[0];
    const dy = end[1] - origin[1];
    const across = dx !== 0 || dy !== 0 ? Math.abs(dx) >= Math.abs(dy) : Math.abs(up[1]) >= Math.abs(up[0]);
    const level = levelOf(g, origin, across, dx, dy, shown);
    const em = Math.hypot(up[0], up[1]);
    out.push({
      unicode: g.unicode,
      chars: g.chars,
      box: { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys), across, level },
      x: origin[0],
      y: origin[1],
      dir,
      xAdj: along(origin),
      yAdj: acrossOf(origin),
      width: Math.abs(along(end) - along(origin)),
      height: g.height * em,
      spaceWidth: g.spaceWidth,
      font: g.font ?? null,
      size: g.fontSize ?? 0,
    });
  }
  return out;
}

/** Whether a line running dx, dy on the page as shown (y down) runs left to right within LEVEL_SLOPE of level (the app's isLevel). */
const isLevel = (dx, dy) => dx > 0 && Math.abs(dy) <= LEVEL_SLOPE * dx;

/**
 * Whether glyph `g`'s line runs left to right and level on the page as shown (the app's
 * Redactor.glyphBox `level`), from its baseline (`along`, one unit along it from its origin: not
 * from its advance, so a slanted "up", as synthetic italics have, doesn't count), or without one
 * from its advance. A glyph of a vertical font is level when its line runs across the page. With
 * `across`, this tells a line that runs down the page (boxes.js' runsDown).
 */
function levelOf(g, origin, across, dx, dy, shown) {
  if (g.vertical) return across;
  const ahead = g.along ? shown([g.origin[0] + g.along[0], g.origin[1] + g.along[1]]) : null;
  const bx = ahead ? ahead[0] - origin[0] : NaN;
  const by = ahead ? ahead[1] - origin[1] : NaN;
  if (Number.isFinite(bx) && Number.isFinite(by) && (bx !== 0 || by !== 0)) return isLevel(bx, by);
  if (dx !== 0 || dy !== 0) return across && isLevel(dx, dy);
  return across;
}

/**
 * The glyphs without the spaces that take no room: a space whose place the next glyph drawn
 * starts at. Chromium writes a character that shows nothing (a soft hyphen inside a word, a
 * zero-width space or non-joiner, a word joiner) as its font's space with the character in an
 * /ActualText span, which pdf.js doesn't hand over, and moves back over it: read as a space, it
 * split the word, which was then not found. (The app reads such a space as a space, as PDFBox
 * does.) A space the next glyph merely comes before or after, as where a line is drawn from
 * right to left, stays.
 */
function withoutUnseenSpaces(glyphs) {
  return glyphs.filter((g, i) => {
    const next = glyphs[i + 1];
    if (!next || !(g.width > 0) || !/^\s+$/u.test(g.unicode) || next.dir !== g.dir) return true;
    return Math.abs(next.xAdj - g.xAdj) > 0.1 * g.width || Math.abs(next.yAdj - g.yAdj) > 0.1 * g.width;
  });
}

/** Whether a glyph that reads as `unicode` is an accent drawn on its own (PDFBox's isDiacritic). */
function isDiacritic(unicode) {
  if (unicode.length !== 1 || unicode === 'ー') return false;
  return /[\p{Mn}\p{Sk}\p{Lm}]/u.test(unicode);
}

/** Whether glyph b sits over a (PDFBox's TextPosition.contains), as an accent over its letter. */
function contains(a, b) {
  const aStart = a.xAdj;
  const aEnd = a.xAdj + a.width;
  const bStart = b.xAdj;
  const bEnd = b.xAdj + b.width;
  if (bEnd <= aStart || bStart >= aEnd) return false;
  if (b.yAdj + b.height < a.yAdj - a.height || b.yAdj - b.height > a.yAdj) return false;
  if (bStart > aStart && bEnd > aEnd) return (aEnd - bStart) / (a.width || 1) > 0.15;
  if (bStart < aStart && bEnd < aEnd) return (bEnd - aStart) / (a.width || 1) > 0.15;
  return true;
}

/**
 * Whether mark b, which takes no room along its line, is set at the end of letter a, the glyph
 * drawn just before it: its ink reaches back over the letter. Thai and Indic vowel signs and
 * tone marks are drawn so, after their letter, the second of two a little further on. Whether
 * such a mark, exactly where one letter ends and the next begins, counts as over the one, over
 * the other or over neither is otherwise down to the last digit of a sum.
 */
function trails(a, b) {
  if (a.dir !== b.dir || !(a.width > 0) || b.width > 0.01 * a.width || !a.unicode.trim()) return false;
  if (b.yAdj + b.height < a.yAdj - a.height || b.yAdj - b.height > a.yAdj) return false;
  const past = b.xAdj - (a.xAdj + a.width);
  return past >= -0.05 * a.width && past <= 0.25 * a.width;
}

/**
 * The accents with a place of their own that PDFBox turns into the ones set on a letter (its
 * DIACRITICS), of those isDiacritic lets through; the others split up that way by themselves.
 */
const COMBINING = new Map([
  ['`', '\u0300'], ['\u02CB', '\u0300'], ['\u02B9', '\u0301'], ['\u02CA', '\u0301'], ['^', '\u0302'], ['\u02C6', '\u0302'], ['\u02C9', '\u0304'],
  ['\u02BA', '\u030B'], ['\u02C7', '\u030C'], ['\u02C8', '\u030D'], ['\u02BB', '\u0312'], ['\u02BC', '\u0313'], ['\u0486', '\u0313'],
  ['\u02BD', '\u0314'], ['\u0485', '\u0314'], ['\u0559', '\u0314'], ['\u02D4', '\u031D'], ['\u02D5', '\u031E'], ['\u02D6', '\u031F'],
  ['\u02D7', '\u0320'], ['\u02B2', '\u0321'], ['\u02CC', '\u0329'], ['\u02B7', '\u032B'], ['\u02CD', '\u0331'],
]);

/** Hebrew, Arabic and the other right-to-left scripts' marks: points, vowel signs, the lengthening stroke. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/**
 * What a mark merged into its letter adds to the letter's text: the mark as it is set on a
 * letter (PDFBox's combineDiacritic), or nothing when it doesn't count in a search anyway (the
 * accents fold drops) or is a right-to-left script's. Thai, Devanagari and other scripts' vowel
 * signs and tone marks are part of how a word is spelt: left out, the word typed as it is
 * written was never found. Hebrew points and Arabic vowel marks are mostly not typed, and may be
 * drawn before or after their letter: they are left out, as every merged mark was before, so
 * that the word typed without them is found. (The app, with PDFBox, keeps every mark.)
 */
function lasting(mark) {
  const set = COMBINING.get(mark) ?? mark.normalize('NFKC').trim();
  return RIGHT_TO_LEFT.test(set) || !fold(set).length ? '' : set;
}

/** Merges `mark` into `letter`: its text after the letter's (see lasting), its place within the letter's. */
function merge(letter, mark) {
  const text = lasting(mark.unicode);
  if (text) {
    letter.unicode += text;
    // As PDFBox's insertDiacritic: one more character, of no width.
    letter.chars += 1;
  }
  const a = letter.box;
  const b = mark.box;
  letter.box = { ...a, left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
}

/**
 * The glyphs as text extraction keeps them: a glyph drawn twice in the same place (fake bold) once,
 * and an accent drawn on its own merged into the letter under it (PDFBox's mergeDiacritic), or
 * into the letter it is set at the end of (see trails).
 */
function kept(glyphs) {
  const out = [];
  const seen = new Map();
  for (const g of glyphs) {
    const tolerance = g.width / g.chars / 3;
    const cell = (v) => Math.floor(v);
    let duplicate = false;
    const reach = Math.ceil(tolerance);
    if (reach <= 8) {
      for (let dx = -reach; dx <= reach && !duplicate; dx++) {
        for (let dy = -reach; dy <= reach && !duplicate; dy++) {
          for (const [x, y] of seen.get(`${g.unicode}|${cell(g.x) + dx}|${cell(g.y) + dy}`) ?? []) {
            if (Math.abs(x - g.x) <= tolerance && Math.abs(y - g.y) <= tolerance) {
              duplicate = true;
              break;
            }
          }
        }
      }
    } else {
      for (const [key, list] of seen) {
        if (!key.startsWith(`${g.unicode}|`)) continue;
        if (list.some(([x, y]) => Math.abs(x - g.x) <= tolerance && Math.abs(y - g.y) <= tolerance)) {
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
    if (previous && isDiacritic(g.unicode) && (contains(previous, g) || trails(previous, g))) {
      merge(previous, g);
      continue;
    }
    // A mark drawn before its letter; a space is no letter to set one on.
    if (previous && isDiacritic(previous.unicode) && g.unicode.trim() && contains(g, previous)) merge(g, out.pop());
    out.push(g);
  }
  return out;
}

/** Whether a line with baseline y2 and height h2 is one a glyph at y1, h1 tall is on (PDFBox's overlap). */
function overlap(y1, height1, y2, height2) {
  return Math.abs(y1 - y2) < 0.1 || (y2 <= y1 && y2 >= y1 - height1) || (y1 <= y2 && y1 >= y2 - height2);
}

/** PDFBox's TextPositionComparator: by direction, then by line, then along it. */
function compareByPosition(a, b) {
  if (a.dir !== b.dir) return a.dir - b.dir;
  const aTop = a.yAdj - a.height;
  const bTop = b.yAdj - b.height;
  const yDifference = Math.abs(a.yAdj - b.yAdj);
  if (yDifference < 0.1 || (b.yAdj >= aTop && b.yAdj <= a.yAdj) || (a.yAdj >= bTop && a.yAdj <= b.yAdj)) return a.xAdj - b.xAdj;
  return a.yAdj < b.yAdj ? -1 : 1;
}

/**
 * The glyphs in lines, as text extraction reads them: [[glyph or null (a gap where a new word
 * would start), ...], ...].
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
    // Another font or size: the average letter width starts again from this glyph, as PDFBox's
    // PDFTextStripper.writePage does, so a small word after a large one isn't run into it.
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
      if (g.dir !== last.dir || !overlap(g.yAdj, g.height, maxY, maxHeight)) {
        out.push(line);
        line = [];
        expected = null;
        maxY = -Infinity;
        maxHeight = -1;
      }
      if (expected !== null && expected < g.xAdj && !last.unicode.endsWith(' ')) line.push(null);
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

/** The page's text as Find text reads it, from glyphs in the order given, and the glyphs it names. */
function readText(glyphs) {
  const builder = new PageTextBuilder();
  const order = [];
  lines(glyphs).forEach((line, index) => {
    if (index > 0) builder.lineBreak();
    for (const [glyph, mirrored] of readingOrder(line)) {
      // Text extraction found a gap there, with no space in the text: between two words, or
      // between two letters of letter-spaced text.
      if (glyph === null) {
        builder.gap();
        continue;
      }
      builder.glyph(order.length, mirrored ? mirror(glyph.unicode) : glyph.unicode);
      order.push(glyph);
    }
  });
  return { text: builder.build(), order };
}

/**
 * Every place `query` is found on a page, as boxes (fractions of the page as shown) over each line
 * of each match: [[box, ...], ...]. The text is read twice: in the order the PDF draws it, which
 * keeps a column's lines together so a phrase is found across a line break, and sorted by
 * position along each direction, which reads text that runs up or down the page as shown.
 * Matches found both ways count once.
 */
export function findOnPage(glyphs, frame, pageIndex, query) {
  const placed = kept(withoutUnseenSpaces(onShownPage(glyphs, frame)));
  const found = new Map();
  for (const sorted of [false, true]) {
    const list = sorted ? placed.slice().sort(compareByPosition) : placed;
    const { text, order } = readText(list);
    for (const match of text.find(query)) {
      const shapes = match.map((i) => order[i].box);
      if (!shapes.length) continue;
      const boxes = boxesFor(pageIndex, shapes, frame.shownWidth, frame.shownHeight);
      // Rounded to a thousandth of a point or so: the same glyphs give the same boxes.
      const key = boxes.map((b) => [b.page, ...[b.left, b.top, b.right, b.bottom].map((v) => Math.trunc(Math.fround(v * 1e5)))].join(',')).join(';');
      if (!found.has(key)) found.set(key, boxes);
    }
  }
  return [...found.values()];
}

/** U+FFFD ("no character"), or a control code that is no kind of space (Java's isISOControl without isWhitespace). */
const NO_LETTER = /\uFFFD|(?![\t\n\u000B\f\r\u001C-\u001F])[\u0000-\u001F\u007F-\u009F]/;

/**
 * Whether any of a page's glyphs reads as no letters (the app's Redactor.readable): as nothing
 * at all, as U+FFFD, or as a control code, which is what pdf.js gives for a glyph whose font
 * doesn't say which letter it stands for. Find text can't find what such glyphs spell, so their
 * page is one to look through by hand. A glyph that reads as the wrong letters can't be told:
 * the app knows a font without a list of its letters when it sees one, pdf.js doesn't say. So is
 * a page with text drawn where text extraction doesn't read (`drawnUnread`, see pageGlyphs).
 */
export function unreadable(glyphs) {
  return glyphs.drawnUnread === true || glyphs.some((g) => !g.unicode.length || NO_LETTER.test(g.unicode));
}

/**
 * The glyphs of a page in lines, as Find text reads them in drawing order: on the page as shown,
 * without spaces that take no room, without what is kept out. The reader selects text on these
 * (engine/reader/text.js), so the two read text the same way.
 */
export function readingLines(glyphs, frame) {
  return lines(kept(withoutUnseenSpaces(onShownPage(glyphs, frame))));
}

/**
 * The glyphs of a page as Black out the whole line reads its lines (the app's Redactor.lines, which
 * reads them as Find text does): { boxes, allRead }. `boxes` are the glyphs' boxes on the page as
 * shown ({ left, top, right, bottom, across, level }, points from its top-left corner), in the order
 * Find text reads them in drawing order (for PageLines.of); `allRead` is false when a glyph had no
 * place on the page or reads as no letters (see unreadable): where that text is, and which way it
 * runs, isn't known.
 */
export function lineGlyphs(glyphs, frame) {
  const shown = onShownPage(glyphs, frame);
  const { order } = readText(kept(withoutUnseenSpaces(shown)));
  return { boxes: order.map((g) => g.box), allRead: shown.length === glyphs.length && !unreadable(glyphs) };
}

/** The page's text as Find text reads it in drawing order (for tests and checks). */
export function pageTextOf(glyphs, frame) {
  return readText(kept(withoutUnseenSpaces(onShownPage(glyphs, frame)))).text.text;
}
