// The small "Usugami" mark's look and place (core/MarkLayout.kt: MarkStyle, MarkLayer and
// MarkLayout): pure, without pdf-lib, so the result screen can show it before any PDF is read.
// engine/page-mark.js puts it in PDFs and re-exports all of this.
import * as MarkGlyphs from './mark-glyphs.js';

export const DEFAULT_SIZE = 20;
export const DEFAULT_OPACITY = 30;
export const MIN_OPACITY = 10;

/**
 * The mark's look, as the result screen's sliders set it: `size` from 0 (smallest) to 100
 * (largest), and `opacity` in percent, from MIN_OPACITY (barely visible) to 100 (solid). Both
 * whole numbers; out of range throws RangeError (MarkStyle.of brings values into range).
 * @example new MarkStyle({ size: 0 })   // the smallest, at the default opacity
 */
export class MarkStyle {
  constructor({ size = DEFAULT_SIZE, opacity = DEFAULT_OPACITY } = {}) {
    if (!Number.isInteger(size) || size < 0 || size > 100) throw new RangeError(`Size must be 0 to 100, not ${size}`);
    if (!Number.isInteger(opacity) || opacity < MIN_OPACITY || opacity > 100) {
      throw new RangeError(`Opacity must be ${MIN_OPACITY} to 100, not ${opacity}`);
    }
    this.size = size;
    this.opacity = opacity;
    Object.freeze(this);
  }

  /** How much of the page the mark covers, from 0.1 to 1. */
  get alpha() {
    return this.opacity / 100;
  }

  /** Whether `other` (a MarkStyle or { size, opacity }) is the same style. */
  equals(other) {
    return !!other && other.size === this.size && other.opacity === this.opacity;
  }

  /** The style with `size` and `opacity`, each rounded and brought into its range, as read from settings or a PDF. */
  static of(size, opacity) {
    const whole = (v, fallback) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Math.round(Number(v)) : fallback);
    return new MarkStyle({
      size: Math.min(100, Math.max(0, whole(size, DEFAULT_SIZE))),
      opacity: Math.min(100, Math.max(MIN_OPACITY, whole(opacity, DEFAULT_OPACITY))),
    });
  }
}

/** `style` as a MarkStyle (from a MarkStyle or a plain { size, opacity }), or null for none. */
export function markStyle(style) {
  if (style == null || style === false) return null;
  if (style instanceof MarkStyle) return style;
  return MarkStyle.of(style.size, style.opacity);
}

/** Whether `a` and `b` (MarkStyles, plain styles or null for none) are the same mark. */
export function sameMark(a, b) {
  if (a == null || b == null) return a == null && b == null;
  return a.size === b.size && a.opacity === b.opacity;
}

/**
 * Draws a path: a layer's outlines, for MarkLayer.draw. y runs up.
 * @typedef {{ moveTo(x: number, y: number): void, lineTo(x: number, y: number): void,
 *   quadTo(x1: number, y1: number, x: number, y: number): void, close(): void }} MarkPen
 */

/**
 * One shape of the mark (MarkLayout.LAYERS): its contours, filled by the nonzero winding rule in
 * `rgb` (0xRRGGBB) at `alpha`, within the mark as a whole, whose own opacity the user sets.
 */
export class MarkLayer {
  #tokens;

  /** @param {number} rgb 0xRRGGBB @param {number} alpha 0 to 1 @param {string} outline MarkGlyphs' contours */
  constructor(rgb, alpha, outline) {
    this.rgb = rgb;
    this.alpha = alpha;
    this.#tokens = outline.split(' ').filter((s) => s.length > 0);
    Object.freeze(this);
  }

  get red() {
    return ((this.rgb >> 16) & 0xff) / 255;
  }

  get green() {
    return ((this.rgb >> 8) & 0xff) / 255;
  }

  get blue() {
    return (this.rgb & 0xff) / 255;
  }

  /**
   * Draws its contours with `pen`, to be filled by the nonzero winding rule: at `fontSize` (in
   * font sizes by default), the word's baseline starting at the origin, y up.
   * @param {MarkPen} pen
   */
  draw(pen, fontSize = 1) {
    const scale = fontSize / MarkGlyphs.UNITS_PER_EM;
    const tokens = this.#tokens;
    let i = 0;
    const next = () => Number(tokens[i++]) * scale;
    while (i < tokens.length) {
      const command = tokens[i++];
      switch (command) {
        case 'M': pen.moveTo(next(), next()); break;
        case 'L': pen.lineTo(next(), next()); break;
        case 'Q': pen.quadTo(next(), next(), next(), next()); break;
        case 'Z': pen.close(); break;
        default: throw new Error(`Unknown outline command ${command}`);
      }
    }
  }
}

const LAYERS = Object.freeze(MarkGlyphs.LAYERS.map((l) => new MarkLayer(l.rgb, l.alpha, l.outline)));
const WIDTH = MarkGlyphs.ADVANCE / MarkGlyphs.UNITS_PER_EM;
const MARGIN = 1;

/**
 * `value` as PDF content writes it: to `decimals` places, rounded half up, without the zeros at
 * its end (the app's BigDecimal(value).setScale(decimals, HALF_UP).stripTrailingZeros()).
 */
function decimal(value, decimals = 2) {
  const fixed = value.toFixed(decimals);
  const out = fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
  return out === '-0' ? '0' : out;
}

/**
 * Where the mark goes on a page as shown (its crop box, turned by its rotation): upright in its
 * bottom-right corner, kept from the right and bottom edges by MARGIN font sizes. The mark is the
 * word "Usugami" as the banners write it (Segoe UI Semibold, in the logo's deep purple) with the
 * app's logo to its right (engine/mark-glyphs.js): filled shapes rather than text, so a PDF's text
 * search and copy, and screen readers, don't find it. Its size sets the mark's width as a share of
 * the shown page's width: from MIN_WIDTH, where the word is barely readable on a whole page seen on
 * a phone, to MAX_WIDTH, where the mark starts on the page's middle. In between the share grows
 * geometrically, so the small end, where most will want it, has the finest control.
 */
export const MarkLayout = Object.freeze({
  TEXT: 'Usugami',
  /** The mark's width, in font sizes: the word, a gap, and the logo. */
  WIDTH,
  /** How far it reaches below the word's baseline, in font sizes: the word's "g". */
  DESCENT: -MarkGlyphs.Y_MIN / MarkGlyphs.UNITS_PER_EM,
  /** Where its outlines start and end, from the word's baseline's start, in font sizes. */
  INK_LEFT: MarkGlyphs.X_MIN / MarkGlyphs.UNITS_PER_EM,
  INK_RIGHT: MarkGlyphs.X_MAX / MarkGlyphs.UNITS_PER_EM,
  /** How far it reaches above the word's baseline, in font sizes: the logo's circle. */
  INK_TOP: MarkGlyphs.Y_MAX / MarkGlyphs.UNITS_PER_EM,
  /** How far the mark keeps from the shown page's right and bottom edges, in font sizes. */
  MARGIN,
  /** The mark's width as a share of the shown page's width at the smallest size: the word in about a 5.6 pt font on A4. */
  MIN_WIDTH: WIDTH * 0.0095,
  /** At the largest size: the mark then starts on the middle of the page. */
  MAX_WIDTH: WIDTH / (2 * (WIDTH + MARGIN)),
  /** The font size is at most this share of the shown page's height, for a page much wider than tall. */
  MAX_HEIGHT: 0.25,
  /**
   * The mark's shapes (MarkLayer), painted in this order: the word in the deep purple #4A3F6B; then
   * the logo, its lilac #E8DEF8 circle, the deep-purple disc, the sheet of paper over it in white at
   * 0.55, and the sheet's outline in the deep purple at 0.4.
   */
  LAYERS,

  /** The mark's width as a share of the shown page's width at `size` (0 to 100). */
  widthShare(size) {
    const s = Math.min(100, Math.max(0, size));
    return this.MIN_WIDTH * (this.MAX_WIDTH / this.MIN_WIDTH) ** (s / 100);
  },

  /**
   * Where the mark goes in `style` on a page `shownWidth` × `shownHeight` as shown (origin
   * bottom-left, y up): the word's baseline starts at (x, y), in fontSize. Throws RangeError for a
   * page without width or height.
   * @param {{ size: number }} style
   * @returns {{ x: number, y: number, fontSize: number }}
   */
  place(style, shownWidth, shownHeight) {
    if (!(shownWidth > 0 && shownHeight > 0)) throw new RangeError('A page needs a width and a height');
    const fontSize = Math.min((this.widthShare(style.size) * shownWidth) / this.WIDTH, this.MAX_HEIGHT * shownHeight);
    return {
      x: shownWidth - (this.MARGIN + this.WIDTH) * fontSize,
      y: (this.MARGIN + this.DESCENT) * fontSize,
      fontSize,
    };
  },

  /**
   * The name pdfMark gives the graphics state of LAYERS' layer `index`, one painted at an opacity
   * below 1: the PDF's resources give it that opacity (ca).
   */
  pdfStateName(index) {
    return `L${index}`;
  },

  /**
   * PDF content that paints the mark's layers, each filled in its colour and opacity: at a font
   * size of 1, the word's baseline starting at the origin. It is shapes, not text: there is nothing
   * to find, copy or read out. Drawn as a transparency group, it takes the user's opacity as a
   * whole. Its numbers are worked out in single precision, as the app's Floats are, so the content
   * is the app's to the last digit.
   * @returns {string}
   */
  pdfMark() {
    const f = Math.fround;
    const out = [];
    const line = (...parts) => out.push(`${parts.join(' ')}\n`);
    // In the font's units, which keep the numbers short and exact.
    const scale = String(1 / MarkGlyphs.UNITS_PER_EM);
    line(scale, 0, 0, scale, 0, 0, 'cm');
    LAYERS.forEach((layer, index) => {
      line('q');
      if (layer.alpha < 1) line(`/${this.pdfStateName(index)}`, 'gs');
      line(decimal(f(layer.red), 4), decimal(f(layer.green), 4), decimal(f(layer.blue), 4), 'rg');
      let x0 = 0;
      let y0 = 0;
      let startX = 0;
      let startY = 0;
      layer.draw({
        moveTo(x, y) {
          line(decimal(f(x)), decimal(f(y)), 'm');
          x0 = startX = f(x);
          y0 = startY = f(y);
        },
        lineTo(x, y) {
          line(decimal(f(x)), decimal(f(y)), 'l');
          x0 = f(x);
          y0 = f(y);
        },
        // PDF has cubic curves only: this one is the same curve.
        quadTo(qx1, qy1, qx, qy) {
          const [x1, y1, x, y] = [f(qx1), f(qy1), f(qx), f(qy)];
          const c1x = f(x0 + f((2 * f(x1 - x0)) / 3));
          const c1y = f(y0 + f((2 * f(y1 - y0)) / 3));
          const c2x = f(x + f((2 * f(x1 - x)) / 3));
          const c2y = f(y + f((2 * f(y1 - y)) / 3));
          line(decimal(c1x), decimal(c1y), decimal(c2x), decimal(c2y), decimal(x), decimal(y), 'c');
          x0 = x;
          y0 = y;
        },
        close() {
          line('h');
          x0 = startX;
          y0 = startY;
        },
      }, MarkGlyphs.UNITS_PER_EM);
      line('f');
      line('Q');
    });
    return out.join('');
  },
});

const NEEDLE = [...'/UsugamiMark'].map((c) => c.charCodeAt(0));

/**
 * Whether `bytes` may hold Usugami's mark, told quickly without reading the PDF: each of the
 * mark's streams has /UsugamiMark in its dictionary, which is never compressed. False means it
 * certainly hasn't.
 * @param {Uint8Array} bytes
 */
export function mayCarryMark(bytes) {
  if (!bytes?.length) return false;
  // Searched from its "U", much rarer in a PDF than the "/" every name starts with.
  const first = NEEDLE[1];
  const n = NEEDLE.length;
  for (let i = bytes.indexOf(first, 1); i >= 1 && i + n - 1 <= bytes.length; i = bytes.indexOf(first, i + 1)) {
    if (bytes[i - 1] !== NEEDLE[0]) continue;
    let j = 2;
    while (j < n && bytes[i - 1 + j] === NEEDLE[j]) j++;
    if (j === n) return true;
  }
  return false;
}
