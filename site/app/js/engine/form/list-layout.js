// Which rows of a list box show, and where (the app's core/form/ListBoxLayout.kt). Rows are the
// options read, numbered from 0; /TI in the PDF counts /Opt positions (an option's `at`), which
// rowAt and newTop turn into rows and back. Lengths are in points and, as in the app, 32-bit
// floats (Math.fround), so both apps come to the same whole rows.

const f = Math.fround;
/** Room a list box keeps above and below its rows together. */
const PADDING = 4;
/** The font size of a list box that asks for "as big as fits", or for none that can be read. */
const DEFAULT_SIZE = 12;
/** No list is set bigger than this: a damaged /DA can ask for any number. */
const MAX_SIZE = 1000;
/** No look has more rows than this, however small a damaged PDF's font or big its box. */
const MAX_DRAWN = 500;
const INT_MAX = 2147483647;

/** A count as the app's Int: a whole number in an Int's range, 0 for NaN. */
const int = (n) => (Number.isNaN(n) ? 0 : Math.max(-INT_MAX - 1, Math.min(INT_MAX, Math.trunc(n))));

/**
 * Rows of `rowHeight` that fit whole in a box `height` high: at least one (visibleRows).
 * @param {number} height
 * @param {number} rowHeight
 * @returns {number}
 */
export function visibleRows(height, rowHeight) {
  return f(rowHeight) > 0 ? Math.max(1, int(f(f(f(height) - PADDING) / f(rowHeight)))) : 1;
}

/**
 * The top row of `count`, `visible` of which show (ListBoxLayout.top): `current` if it leaves no
 * room empty at the end and shows the first of the `picked` rows, else that row, as far down as the
 * list scrolls. With nothing picked, `current` if it is in range, else the start.
 * @param {number} count
 * @param {number} visible
 * @param {number} current
 * @param {readonly number[]} picked
 * @returns {number}
 */
export function top(count, visible, current, picked) {
  const shows = Math.max(1, int(visible));
  const last = Math.max(0, int(count) - shows);
  const inRange = Number.isInteger(current) && current >= 0 && current <= last;
  let first = null;
  // Not Math.min(...picked): a long list is too many arguments.
  for (const row of picked) if (Number.isInteger(row) && (first === null || row < first)) first = row;
  if (first === null) return inRange ? current : 0;
  if (inRange && first >= current && first - current < shows) return current;
  return Math.min(Math.max(first, 0), last);
}

/**
 * The size to draw at when the list's /DA asks for `asked` (0: none) (fontSize).
 * @param {number} asked
 * @returns {number}
 */
export function fontSize(asked) {
  const size = f(asked);
  return size > 0 && size <= MAX_SIZE ? size : DEFAULT_SIZE;
}

/**
 * The height of one of `rows` lines of a block `blockHeight` high at a font size of one, drawn at
 * `size` (rowHeight).
 * @param {number} blockHeight
 * @param {number} rows
 * @param {number} size
 * @returns {number}
 */
export function rowHeight(blockHeight, rows, size) {
  return f(f(f(blockHeight) / f(Math.max(1, int(rows)))) * f(size));
}

/**
 * The rows to draw from `from`: those that fit whole and one more, cut off, as far as there are any
 * (drawnRows). At most 500.
 * @param {number} count
 * @param {number} from the top row
 * @param {number} visible
 * @returns {number}
 */
export function drawnRows(count, from, visible) {
  const whole = Math.min(Math.max(int(visible), 1), MAX_DRAWN - 1);
  return Math.max(0, Math.min(whole, int(count) - int(from) - 1) + 1);
}

/**
 * Where the first row's top is in a box `height` high whose y points up (textTop).
 * @param {number} height
 * @returns {number}
 */
export function textTop(height) {
  return f(f(height) - PADDING / 2);
}

/**
 * The bottom edge of the `row`th row drawn (from 0, downwards), each `height` of a row high
 * (rowBottom).
 * @param {number} height the box's
 * @param {number} rowHeight
 * @param {number} row
 * @returns {number}
 */
export function rowBottom(height, rowHeight, row) {
  return f(textTop(height) - f(f(int(row) + 1) * f(rowHeight)));
}

/**
 * The row /TI names (rowAt). `positions` are the rows' places in /Opt, ascending, and `position` is
 * /TI: the first row at or after it, the row count when there is none, -1 for a negative number
 * (or none at all).
 * @param {readonly number[]} positions
 * @param {number} position
 * @returns {number}
 */
export function rowAt(positions, position) {
  if (!(position >= 0)) return -1;
  const wanted = int(position);
  // Java's binary search, step for step.
  let low = 0;
  let high = positions.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (positions[middle] < wanted) low = middle + 1;
    else if (positions[middle] > wanted) high = middle - 1;
    else return middle;
  }
  return low;
}

/**
 * The /TI to write for a list `visible` rows high with the `picked` rows, whose /TI is `present`
 * (0 when it has none); null when the present one shows the right rows already (newTop).
 * @param {readonly number[]} positions the rows' places in /Opt, ascending
 * @param {number} present
 * @param {number} visible
 * @param {readonly number[]} picked
 * @returns {number|null}
 */
export function newTop(positions, present, visible, picked) {
  const row = rowAt(positions, present);
  const first = top(positions.length, visible, row, picked);
  if (first === row) return null;
  return first === 0 ? 0 : positions[first];
}
