// Which passwords Protect PDF may put on a PDF: the Android app's core/PdfPassword.kt, giving the
// same answer for every input. PDF readers prepare a typed password with SASLprep and pdf-lib does
// not, so only a password that preparation leaves unchanged is accepted: every reader then uses the
// same bytes. password-tables.js holds what the app's rule says of each code point.
//
// The answer must be the same in every browser, though browsers differ in Unicode version. Only
// normalize('NFKC') below asks the browser anything:
// - Every code point the browser is asked about was assigned in the tables' Unicode version, since
//   all others are refused first. Unicode never changes how a string of assigned characters
//   normalises, so a browser with that version or a newer one answers as the app does.
// - An older browser doesn't know the newest combining marks, so it would leave two of them in the
//   wrong order. ORDER settles that here, without the browser.
// - A browser older than Unicode 13 (2020) would also leave uncomposed the last pairs that compose
//   into one character (Dives Akuru). Nothing here covers that.
import { REFUSED, RIGHT_TO_LEFT, LEFT_TO_RIGHT, ORDER } from './password-tables.js';

const MAX_BYTES = 127;

/** A table's ranges, decoded once: password-tables.js says how they are written. */
function decode(text) {
  const firsts = [];
  const lasts = [];
  const values = [];
  let next = 0;
  for (const item of text.split(' ')) {
    const [range, value = '1'] = item.split(':');
    const [step, more = '0'] = range.split('+');
    const first = next + parseInt(step, 16);
    const last = first + parseInt(more, 16);
    firsts.push(first);
    lasts.push(last);
    values.push(parseInt(value, 16));
    next = last + 1;
  }
  return { firsts: Int32Array.from(firsts), lasts: Int32Array.from(lasts), values: Uint8Array.from(values) };
}

const refused = decode(REFUSED);
const rightToLeft = decode(RIGHT_TO_LEFT);
const leftToRight = decode(LEFT_TO_RIGHT);
const order = decode(ORDER);

/** The value of the range `codePoint` is in, or 0. */
function lookUp({ firsts, lasts, values }, codePoint) {
  let low = 0;
  let high = firsts.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (codePoint < firsts[middle]) high = middle - 1;
    else if (codePoint > lasts[middle]) low = middle + 1;
    else return values[middle];
  }
  return 0;
}

/** Whether `password` is more than 127 bytes of UTF-8, counted as Kotlin counts them. */
function tooLong(password) {
  // No UTF-16 unit takes less than a byte, so a huge paste needs no walk.
  if (password.length > MAX_BYTES) return true;
  let bytes = 0;
  for (const character of password) {
    const c = character.codePointAt(0);
    // A surrogate without its pair is written "?", one byte (TextEncoder would write three).
    bytes += c < 0x80 || (c >= 0xd800 && c <= 0xdfff) ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return bytes > MAX_BYTES;
}

/** Whether preparation would refuse or change a character of `password`. */
function hasChangedCharacter(password, codePoints) {
  let previous = 0;
  for (const c of codePoints) {
    if (lookUp(refused, c)) return true;
    const place = lookUp(order, c);
    if (place && previous > place) return true;
    previous = place;
  }
  return password.normalize('NFKC') !== password;
}

/**
 * Right-to-left letters can't be mixed with left-to-right ones, and a password with any must begin
 * and end with one.
 */
function directionsAgree(codePoints) {
  const isRightToLeft = (c) => lookUp(rightToLeft, c) !== 0;
  if (!codePoints.some(isRightToLeft)) return true;
  return isRightToLeft(codePoints[0]) && isRightToLeft(codePoints[codePoints.length - 1])
    && !codePoints.some((c) => lookUp(leftToRight, c));
}

/**
 * What is wrong with `password`, the first of these that applies; null when it can be used. An
 * empty one passes: whether a password is needed is for the screen to say. Spaces count. The
 * password is never trimmed, changed or logged.
 * @param {string} password
 * @returns {'too_long'|'character'|'direction'|null}
 */
export function passwordProblem(password) {
  if (tooLong(password)) return 'too_long';
  const codePoints = Array.from(password, (character) => character.codePointAt(0));
  if (hasChangedCharacter(password, codePoints)) return 'character';
  if (!directionsAgree(codePoints)) return 'direction';
  return null;
}
