// Page layout's geometry: Crop's box (the app's core CropBox.kt), the sheets of Pages per sheet
// (SheetLayout.kt), the page as shown (PageFrame in PageStamps.kt), the rectangles and matrices
// between them (Areas.kt) and the paper sizes (PageLayout.kt). No pdf-lib here, so a screen can
// drag the box, step it and lay out its preview before the engine (engine/layout.js) has loaded.
//
// Kotlin keeps all of this in 32-bit floats; each step here is rounded to one (Math.fround), as
// engine/redact/boxes.js does, so that limits, ties and the boxes saved come out as in the app.
// Shares run from the top-left corner of the page as shown, as on a screen; page coordinates
// (PDF user space) have y running up.
import { withSuffix, baseName } from '../../core/names.js';

const f = Math.fround;

// ---------------------------------------------------------------------------------------------
// Crop's box (CropShare, CropHandle, CropBoxes)

/** The whole page: what Crop starts with, and what "Whole page" gives back. */
export const WHOLE = Object.freeze({ left: 0, top: 0, right: 1, bottom: 1 });

/** How far from the page's edges a box may be and still be the whole page (Float rounding). */
const ROUNDING = f(0.001);

/**
 * What Crop keeps of a page as it is shown (its crop box, turned by its /Rotate), as shares of that
 * page: `left` and `right` from its left edge, `top` and `bottom` from its top edge. One box fits
 * every page, whatever its size or turn. (The app's CropShare.)
 * @returns {{ left: number, top: number, right: number, bottom: number }}
 */
export function cropShare(left, top, right, bottom) {
  return { left: f(left), top: f(top), right: f(right), bottom: f(bottom) };
}

/** The box's width, as a share of the page's. */
export const shareWidth = (share) => f(share.right - share.left);

/** The box's height, as a share of the page's. */
export const shareHeight = (share) => f(share.bottom - share.top);

/** Whether `share` is the whole page, give or take a rounding error (0.001). */
export function isWhole(share) {
  return share.left <= ROUNDING && share.top <= ROUNDING && share.right >= f(1 - ROUNDING) && share.bottom >= f(1 - ROUNDING);
}

/** Whether two boxes are the same, as the app's data class compares them (each side exactly). */
export function sameShare(a, b) {
  return Object.is(a.left, b.left) && Object.is(a.top, b.top) && Object.is(a.right, b.right) && Object.is(a.bottom, b.bottom);
}

/** What of the box a finger or a button moves: a side, or a corner with its two sides. */
export const CropHandle = Object.freeze({
  LEFT: 'LEFT',
  TOP: 'TOP',
  RIGHT: 'RIGHT',
  BOTTOM: 'BOTTOM',
  TOP_LEFT: 'TOP_LEFT',
  TOP_RIGHT: 'TOP_RIGHT',
  BOTTOM_RIGHT: 'BOTTOM_RIGHT',
  BOTTOM_LEFT: 'BOTTOM_LEFT',
});

/** The box is at least this share of the page, each way. */
export const MIN_SHARE = f(0.05);

/** One press of a step button: 1 % of the page. */
export const STEP = f(0.01);

/** Points; the smallest page side viewers accept (PageLayout.MIN_PAGE_SIDE). */
export const MIN_SIDE = 3;

/** Float rounding allowed when a saved box is checked against MIN_SHARE. */
const SLACK = f(0.0001);

/** A step inwards that moves its side less than this moves nothing (Float rounding at its limit). */
const NO_MOVE = f(1e-6);

/**
 * The handle a touch at (`x`, `y`) (shares of the page) takes: the nearest corner within `reachX`,
 * `reachY` of it, else the nearest side within reach of its line and between its ends, else null.
 * Nearness is measured in reaches, so a reach of the same size on screen each way makes it the
 * distance on screen. The app's reach is 24 dp, as a share of the page drawn: 24 / width, 24 / height.
 * @returns {string|null} one of CropHandle
 */
export function grab(share, x, y, reachX, reachY) {
  x = f(x);
  y = f(y);
  reachX = f(reachX);
  reachY = f(reachY);
  const reaches = (d, reach) => (reach > 0 ? f(d / reach) : 0);
  const corners = [
    [CropHandle.TOP_LEFT, share.left, share.top],
    [CropHandle.TOP_RIGHT, share.right, share.top],
    [CropHandle.BOTTOM_RIGHT, share.right, share.bottom],
    [CropHandle.BOTTOM_LEFT, share.left, share.bottom],
  ];
  let corner = null;
  let nearest = Infinity;
  for (const [handle, cx, cy] of corners) {
    const ax = Math.abs(f(x - cx));
    const ay = Math.abs(f(y - cy));
    if (!(ax <= reachX && ay <= reachY)) continue;
    const dx = reaches(ax, reachX);
    const dy = reaches(ay, reachY);
    const d = f(f(dx * dx) + f(dy * dy));
    // The first of those equally near, as Kotlin's minByOrNull.
    if (corner === null || d < nearest) {
      corner = handle;
      nearest = d;
    }
  }
  if (corner !== null) return corner;
  const betweenTopAndBottom = y >= share.top && y <= share.bottom;
  const betweenLeftAndRight = x >= share.left && x <= share.right;
  // Each side with how far the touch is from its line, in reaches.
  const sides = [];
  const fromLeft = Math.abs(f(x - share.left));
  const fromTop = Math.abs(f(y - share.top));
  const fromRight = Math.abs(f(x - share.right));
  const fromBottom = Math.abs(f(y - share.bottom));
  if (betweenTopAndBottom && fromLeft <= reachX) sides.push([CropHandle.LEFT, reaches(fromLeft, reachX)]);
  if (betweenLeftAndRight && fromTop <= reachY) sides.push([CropHandle.TOP, reaches(fromTop, reachY)]);
  if (betweenTopAndBottom && fromRight <= reachX) sides.push([CropHandle.RIGHT, reaches(fromRight, reachX)]);
  if (betweenLeftAndRight && fromBottom <= reachY) sides.push([CropHandle.BOTTOM, reaches(fromBottom, reachY)]);
  let side = null;
  for (const item of sides) if (side === null || item[1] < side[1]) side = item;
  return side ? side[0] : null;
}

/**
 * `start` with `handle` moved by (`dx`, `dy`) shares (dy down the page): the moved sides stay on
 * the page and at least MIN_SHARE from the side opposite. A side ignores the drag along itself.
 * Never throws, also for a box already smaller than the limits allow; a move that is not a number
 * (a drag over a preview of no size) moves nothing.
 */
export function dragged(start, handle, dx, dy) {
  const byX = Number.isNaN(f(dx)) ? 0 : f(dx);
  const byY = Number.isNaN(f(dy)) ? 0 : f(dy);
  const low = (value, opposite) => Math.max(0, Math.min(value, f(opposite - MIN_SHARE)));
  const high = (value, opposite) => Math.min(1, Math.max(value, f(opposite + MIN_SHARE)));
  const H = CropHandle;
  const movesLeft = handle === H.LEFT || handle === H.TOP_LEFT || handle === H.BOTTOM_LEFT;
  const movesRight = handle === H.RIGHT || handle === H.TOP_RIGHT || handle === H.BOTTOM_RIGHT;
  const movesTop = handle === H.TOP || handle === H.TOP_LEFT || handle === H.TOP_RIGHT;
  const movesBottom = handle === H.BOTTOM || handle === H.BOTTOM_LEFT || handle === H.BOTTOM_RIGHT;
  return {
    left: movesLeft ? low(f(start.left + byX), start.right) : start.left,
    top: movesTop ? low(f(start.top + byY), start.bottom) : start.top,
    right: movesRight ? high(f(start.right + byX), start.left) : start.right,
    bottom: movesBottom ? high(f(start.bottom + byY), start.top) : start.bottom,
  };
}

/**
 * A step button: side `side` (LEFT, TOP, RIGHT or BOTTOM) moved STEP inwards (`more`: crops more
 * off that side) or outwards. At its limit `share` itself comes back, so a button whose step gives
 * back the same box (sameShare) can be turned off.
 */
export function stepped(share, side, more) {
  const inwards = more ? STEP : -STEP;
  let next;
  switch (side) {
    case CropHandle.LEFT: next = dragged(share, side, inwards, 0); break;
    case CropHandle.TOP: next = dragged(share, side, 0, inwards); break;
    case CropHandle.RIGHT: next = dragged(share, side, -inwards, 0); break;
    case CropHandle.BOTTOM: next = dragged(share, side, 0, -inwards); break;
    default: throw new Error(`A step button moves one side, not ${side}`);
  }
  // Inwards the limit is the side opposite less MIN_SHARE, which Float can't always give back
  // exactly: on a box made smallest by dragging the side opposite, the step would move this side
  // by a hair, nothing to see, and its button would stay on. Outwards the limit is the page's
  // edge, 0 or 1 exactly, so a side a hair off the edge still gets there.
  const moved = f(f(f(Math.abs(f(next.left - share.left)) + Math.abs(f(next.top - share.top)))
    + Math.abs(f(next.right - share.right))) + Math.abs(f(next.bottom - share.bottom)));
  return more && moved < NO_MOVE ? share : next;
}

/**
 * The new crop box, as [left, bottom, right, top] in the page's own coordinates: `share` of the
 * page as `frame` shows it, cut to `media` ([left, bottom, right, top]). Null when it would be
 * under MIN_SIDE points wide or tall: such a page is left as it is.
 * @param {PageFrame} frame
 */
export function pageBox(frame, share, media) {
  const w = frame.shownWidth;
  const h = frame.shownHeight;
  // Shown y runs up from the bottom; the share's top and bottom are measured from the top.
  const [x1, y1] = frame.toPage(f(share.left * w), f(f(1 - share.bottom) * h));
  const [x2, y2] = frame.toPage(f(share.right * w), f(f(1 - share.top) * h));
  const bounds = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  const box = intersection(bounds, media.map(f));
  if (!box) return null;
  if (box.some((v) => !Number.isFinite(v))) return null;
  return f(box[2] - box[0]) >= MIN_SIDE && f(box[3] - box[1]) >= MIN_SIDE ? box : null;
}

/** The box as 4 numbers, for the saved state (localStorage, say). */
export function pack(share) {
  return [share.left, share.top, share.right, share.bottom];
}

/** The box pack saved; WHOLE for anything else than 4 numbers that make a box on the page. */
export function unpack(values) {
  if (!Array.isArray(values) && !ArrayBuffer.isView(values)) return WHOLE;
  if (values.length !== 4 || [...values].some((v) => typeof v !== 'number' || !Number.isFinite(v))) return WHOLE;
  const [left, top, right, bottom] = [...values].map(f);
  const onPage = left >= 0 && top >= 0 && right <= 1 && bottom <= 1;
  const least = f(MIN_SHARE - SLACK);
  const bigEnough = f(right - left) >= least && f(bottom - top) >= least;
  return onPage && bigEnough ? { left, top, right, bottom } : WHOLE;
}

// ---------------------------------------------------------------------------------------------
// The page as shown (PageFrame) and rectangles on it (Areas)

/**
 * A page as a viewer shows it: its crop box (`left`, `bottom`, `width`, `height`, in the page's own
 * coordinates) turned clockwise by `rotation`, the page's /Rotate (a multiple of 90). Shown points
 * have their origin at the shown page's bottom-left corner, y up; `matrix` takes them to the
 * page's own coordinates.
 */
export class PageFrame {
  constructor(left, bottom, width, height, rotation = 0) {
    if (!Number.isInteger(rotation) || rotation % 90 !== 0) throw new Error(`Rotation must be a multiple of 90, not ${rotation}`);
    this.left = f(left);
    this.bottom = f(bottom);
    this.width = f(width);
    this.height = f(height);
    /** 0, 90, 180 or 270. */
    this.rotation = ((rotation % 360) + 360) % 360;
  }

  get sideways() { return this.rotation === 90 || this.rotation === 270; }
  get shownWidth() { return this.sideways ? this.height : this.width; }
  get shownHeight() { return this.sideways ? this.width : this.height; }

  /** a, b, c, d, e, f as in a PDF `cm` operator: page x = a·x + c·y + e and page y = b·x + d·y + f. */
  get matrix() {
    const { left, bottom, width, height } = this;
    switch (this.rotation) {
      // The shown bottom-left corner is the box's bottom-right corner, and shown x runs up the page.
      case 90: return [0, 1, -1, 0, f(left + width), bottom];
      case 180: return [-1, 0, 0, -1, f(left + width), f(bottom + height)];
      // The shown bottom-left corner is the box's top-left corner, and shown x runs down the page.
      case 270: return [0, -1, 1, 0, left, f(bottom + height)];
      default: return [1, 0, 0, 1, left, bottom];
    }
  }

  /** The page's own coordinates of the shown point (x, y). */
  toPage(x, y) {
    const m = this.matrix;
    x = f(x);
    y = f(y);
    return [f(f(f(m[0] * x) + f(m[2] * y)) + m[4]), f(f(f(m[1] * x) + f(m[3] * y)) + m[5])];
  }

  /** The shown point (origin at its bottom-left corner, y up) at the page's own coordinates (x, y). */
  toShown(x, y) {
    const dx = f(f(x) - this.left);
    const dy = f(f(y) - this.bottom);
    switch (this.rotation) {
      case 90: return [dy, f(this.width - dx)];
      case 180: return [f(this.width - dx), f(this.height - dy)];
      case 270: return [f(this.height - dy), dx];
      default: return [dx, dy];
    }
  }
}

/** The bounds ([left, bottom, right, top]) of `area` once matrix `m` has moved it. */
export function mapped(m, area) {
  const xs = [];
  const ys = [];
  for (const [x, y] of [[area[0], area[1]], [area[2], area[1]], [area[0], area[3]], [area[2], area[3]]]) {
    xs.push(f(f(f(m[0] * x) + f(m[2] * y)) + m[4]));
    ys.push(f(f(f(m[1] * x) + f(m[3] * y)) + m[5]));
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The matrix that undoes `m`; null if `m` squashes everything onto a line or a point. Worked in doubles, as the app does. */
export function inverted(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (det === 0 || !Number.isFinite(det)) return null;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  const e = -(a * m[4] + c * m[5]);
  const g = -(b * m[4] + d * m[5]);
  return [a, b, c, d, e, g].map(f);
}

/** Where `a` and `b` ([left, bottom, right, top]) overlap; null if they don't, or only along an edge. */
export function intersection(a, b) {
  const left = Math.max(a[0], b[0]);
  const bottom = Math.max(a[1], b[1]);
  const right = Math.min(a[2], b[2]);
  const top = Math.min(a[3], b[3]);
  return left < right && bottom < top ? [left, bottom, right, top] : null;
}

/** Whether `inner` lies within `outer`, reaching at most `slack` beyond its edges. */
export function inside(inner, outer, slack = 0) {
  return inner[0] >= f(outer[0] - slack) && inner[1] >= f(outer[1] - slack) && inner[2] <= f(outer[2] + slack) && inner[3] <= f(outer[3] + slack);
}

// ---------------------------------------------------------------------------------------------
// Pages per sheet (PageSize, SheetGrid, SheetSlot, SheetLayout)

const mm = (value) => value * 72 / 25.4;

/** Paper sizes in PDF points (1/72 inch), portrait: the two Pages per sheet offers. */
export const PageSize = Object.freeze({
  A4: Object.freeze({ name: 'A4', shortSide: mm(210), longSide: mm(297) }),
  LETTER: Object.freeze({ name: 'LETTER', shortSide: 612, longSide: 792 }),
});

/** How many pages a sheet can hold, in the order the screen offers them (2 is the first choice). */
export const COUNTS = Object.freeze([2, 4, 6, 9]);

/** The papers, by name, in the order the screen offers them. */
export const PAPERS = Object.freeze(['A4', 'LETTER']);

/** Points round the sheet (1/4 inch, printers' unprintable edge). */
export const MARGIN = 18;

/** Points between two cells (1/8 inch). */
export const GAP = 9;

/** The border round each page, when it is on: its width in points… */
export const BORDER_WIDTH = 0.5;
/** …and its gray (0 black, 1 white). */
export const BORDER_GRAY = 0.5;

/** How close to US Letter, in points, a page is still taken for it. */
const LETTER_SLACK = 2;

/** By how much a later candidate grid must beat an earlier one to be chosen (0.01 %). */
const BETTER_BY = 1e-4;

/** A paper by name ('A4', 'LETTER') or a PageSize itself. */
function paperOf(paper) {
  const size = typeof paper === 'string' ? PageSize[paper] : paper;
  if (!size || !(size.shortSide > 0) || !(size.longSide > 0)) throw new Error(`A sheet needs a paper size, not ${paper}`);
  return size;
}

/** A page's shown size, given as [width, height] (as the app's pairs) or { width, height }. */
function sizeOf(page) {
  return Array.isArray(page) ? [f(page[0]), f(page[1])] : [f(page?.width), f(page?.height)];
}

/** 'LETTER' when a page `width` × `height` is US Letter (either way round, within 2 points), else 'A4'. */
export function paperLike(width, height) {
  const letterWidth = f(PageSize.LETTER.shortSide);
  const letterHeight = f(PageSize.LETTER.longSide);
  const w = f(width);
  const h = f(height);
  const near = (a, b) => Math.abs(f(a - b)) <= LETTER_SLACK;
  const letter = (near(w, letterWidth) && near(h, letterHeight)) || (near(w, letterHeight) && near(h, letterWidth));
  return letter ? 'LETTER' : 'A4';
}

/**
 * The paper the sheets get (PageLayoutChoices.paperFor): the one chosen (`chosen`, 'A4' or
 * 'LETTER'), else as the first of the pages' shown `sizes`, or A4 while they are unknown (null)
 * or there are none.
 */
export function paperFor(chosen, sizes) {
  if (chosen) return paperOf(chosen).name;
  const first = sizes?.[0];
  if (first === undefined) return 'A4';
  const [w, h] = sizeOf(first);
  return paperLike(w, h);
}

/**
 * The grid that lets `pages` (their shown sizes, [width, height] or { width, height }) come out
 * biggest: of the candidates (a portrait sheet with no more columns than rows, a landscape sheet
 * with no more rows than columns, a portrait sheet with more columns than rows, a landscape sheet
 * with more rows than columns), the first whose total area of pages drawn is not beaten by more
 * than 0.01 %. The whole PDF gets one grid, so a cover the other way round doesn't turn the sheets.
 * @param {number} perSheet 2, 4, 6 or 9
 * @param {'A4'|'LETTER'|{ shortSide: number, longSide: number }} paper
 * @returns {{ columns: number, rows: number, width: number, height: number }}
 */
export function grid(perSheet, paper, pages) {
  // The cells as (fewer, more): columns × rows on a portrait sheet, rows × columns on a landscape one.
  const cells = { 2: [1, 2], 4: [2, 2], 6: [2, 3], 9: [3, 3] }[perSheet];
  if (!cells || !COUNTS.includes(perSheet)) throw new Error(`Pages per sheet must be one of ${COUNTS.join(', ')}, not ${perSheet}`);
  const [fewer, more] = cells;
  const size = paperOf(paper);
  const short = f(size.shortSide);
  const long = f(size.longSide);
  const sheet = (columns, rows, width, height) => ({ columns, rows, width, height });
  const candidates = [sheet(fewer, more, short, long), sheet(more, fewer, long, short)];
  if (fewer !== more) candidates.push(sheet(more, fewer, short, long), sheet(fewer, more, long, short));
  const sizes = [...(pages ?? [])].map(sizeOf);
  const scores = candidates.map((g) => {
    let total = 0;
    for (const [w, h] of sizes) {
      const s = slot(g, 0, w, h);
      if (s) total += s.width * s.height;
    }
    return total;
  });
  const best = Math.max(...scores);
  return candidates[scores.findIndex((score) => score >= best * (1 - BETTER_BY))];
}

/** How many sheets `pageCount` pages make at `perSheet` a sheet, the last one perhaps not full. */
export function sheets(pageCount, perSheet) {
  if (!(Number.isInteger(perSheet) && perSheet > 0 && Number.isInteger(pageCount) && pageCount >= 0)) {
    throw new Error(`No sheets for ${pageCount} pages at ${perSheet} a sheet`);
  }
  return Math.floor((pageCount + perSheet - 1) / perSheet);
}

/**
 * Where the page in cell `position` (0 until columns × rows, across then down) lands: its
 * lower-left corner (x, y) from the sheet's lower-left corner, its size there, and `scale`, points
 * on the sheet for a point of the page. Scaled (down or up) to fit its cell, centred. Null for a
 * page with no width or height, also one so small that its scale is past what a Float holds.
 * @returns {{ x: number, y: number, width: number, height: number, scale: number } | null}
 */
export function slot(sheetGrid, position, pageWidth, pageHeight) {
  const { columns, rows } = sheetGrid;
  if (!Number.isInteger(position) || position < 0 || position >= columns * rows) {
    throw new Error(`No cell ${position} on a ${columns}×${rows} sheet`);
  }
  const pw = f(pageWidth);
  const ph = f(pageHeight);
  if (!(pw > 0 && ph > 0) || !Number.isFinite(pw) || !Number.isFinite(ph)) return null;
  const cellWidth = f(f(f(sheetGrid.width - 2 * MARGIN) - f((columns - 1) * GAP)) / columns);
  const cellHeight = f(f(f(sheetGrid.height - 2 * MARGIN) - f((rows - 1) * GAP)) / rows);
  const column = position % columns;
  const row = Math.floor(position / columns);
  const cellLeft = f(MARGIN + f(column * f(cellWidth + GAP)));
  const cellBottom = f(f(f(sheetGrid.height - MARGIN) - f((row + 1) * cellHeight)) - f(row * GAP));
  const scale = Math.min(f(cellWidth / pw), f(cellHeight / ph));
  const width = f(pw * scale);
  const height = f(ph * scale);
  // A damaged crop box far under a point each way (1e-38) scales past what a Float holds, and a
  // very thin one to 0 across: such a page has no size to draw, and an infinite matrix can't be
  // written.
  if (!Number.isFinite(scale) || !(width > 0 && height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  return {
    x: f(cellLeft + f(f(cellWidth - width) / 2)),
    y: f(cellBottom + f(f(cellHeight - height) / 2)),
    width,
    height,
    scale,
  };
}

/**
 * The `cm` matrix [a, b, c, d, e, f] that takes the page's own coordinates to the sheet's, for a
 * page `frame` shows: turned by its /Rotate, so that what shows at its top-left lands at the
 * slot's top-left, and its crop box filling `sheetSlot`.
 * @param {PageFrame} frame
 */
export function sheetMatrix(frame, sheetSlot) {
  // A frame's matrix only ever turns and moves, so it can always be undone.
  const inv = inverted(frame.matrix);
  const s = sheetSlot.scale;
  return [f(s * inv[0]), f(s * inv[1]), f(s * inv[2]), f(s * inv[3]), f(f(s * inv[4]) + sheetSlot.x), f(f(s * inv[5]) + sheetSlot.y)];
}

// ---------------------------------------------------------------------------------------------
// The name

/**
 * The name Page layout's PDF gets unless another is typed (no extension), after `input` ({ name }),
 * as the app's defaultName: Report.pdf gives "Report_layout"; a long name is cut, not "_layout".
 * Here rather than in engine/layout.js so a screen can show it before pdf-lib has loaded.
 */
export function defaultLayoutName(input) {
  const base = input?.name ? baseName(input.name) : 'Usugami';
  return withSuffix(base, '_layout', 'Usugami');
}
