// The geometry and colours of a look made for a form widget (the app's core/form/WidgetLook.kt). A
// look is drawn upright in a box of its own, x to the right and y up from its bottom left corner;
// the widget's rotation (/MK /R) is only the look's matrix, so what is drawn inside is the same for
// all four. Lengths and colour parts are 32-bit floats (Math.fround), as in the app.

const f = Math.fround;

/**
 * /MK /R as 0, 90, 180 or 270 degrees anticlockwise; anything that is no quarter turn is 0
 * (rotation).
 * @param {number} degrees
 * @returns {number}
 */
export function rotation(degrees) {
  // `| 0`: the app's Int, a whole number in 32 bits.
  const turn = (((degrees | 0) % 360) + 360) % 360;
  return turn % 90 === 0 ? turn : 0;
}

/**
 * The look's [width, height] for a widget `width` by `height` on its page and turned by `turn`: the
 * sides change places for a quarter turn. Null for a widget with no area (box).
 * @param {number} width
 * @param {number} height
 * @param {number} turn as rotation() gives it
 * @returns {readonly [number, number]|null}
 */
export function box(width, height, turn) {
  const w = f(width);
  const h = f(height);
  if (!(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h))) return null;
  return Object.freeze(turn === 90 || turn === 270 ? [h, w] : [w, h]);
}

/**
 * How far inside a box `width` by `height` the middle of a border line `line` wide runs; null when
 * there is no line to draw or no room for one (borderInset).
 * @param {number} width
 * @param {number} height
 * @param {number} line
 * @returns {number|null}
 */
export function borderInset(width, height, line) {
  const wide = f(line);
  if (!(wide > 0 && Number.isFinite(wide))) return null;
  const inset = Math.max(0.5, f(wide / 2));
  return f(2 * inset) < f(width) && f(2 * inset) < f(height) ? inset : null;
}

/**
 * How far inside the box what a list shows is cut off, so it stays off a border line `line` wide
 * (0: none): at least a point, and nothing where the box has no room for that (contentInset).
 * @param {number} width
 * @param {number} height
 * @param {number} line
 * @returns {number}
 */
export function contentInset(width, height, line) {
  const wide = f(line);
  const inset = wide > 1 && Number.isFinite(wide) ? wide : 1;
  return f(2 * inset) < f(width) && f(2 * inset) < f(height) ? inset : 0;
}

/**
 * A /MK colour: grey, RGB or CMYK, each part from 0 to 1. Null (not drawn) for anything else
 * (colour).
 * @param {ReadonlyArray<number|null>} parts
 * @returns {readonly number[]|null}
 */
export function colour(parts) {
  if (parts.length !== 1 && parts.length !== 3 && parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const part = typeof parts[i] === 'number' ? f(parts[i]) : NaN;
    if (!(part >= 0 && part <= 1)) return null;
    out.push(part);
  }
  return Object.freeze(out);
}
