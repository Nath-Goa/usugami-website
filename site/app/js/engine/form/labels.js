// An option's label as the screen shows it: InfoText.clean and InfoText.cut of the app's core, and
// Kotlin's isBlank. engine/docinfo.js has the same two, but it loads pdf-lib, which the form's
// logic must not; tests/form-logic.test.mjs holds the two copies to the same answers.

/** Characters of an option's label shown on the screen (MAX_OPTION_LABEL). */
export const MAX_OPTION_LABEL = 200;

// Kotlin's Char.isWhitespace. JavaScript's \s and trim() take U+FEFF and leave U+001C to U+001F.
const SPACE = /^[\t\n\x0B\f\r\x1C-\x1F\p{Zs}\p{Zl}\p{Zp}]$/u;
const ESCAPE = 0x1b;

/**
 * Whether `text` is empty or all white space (Kotlin's isBlank).
 * @param {string} text
 * @returns {boolean}
 */
export function isBlank(text) {
  for (let i = 0; i < text.length; i++) if (!SPACE.test(text[i])) return false;
  return true;
}

const isAsciiLetter = (c) => (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a);
const isTwoAsciiLetters = (c) => isAsciiLetter(c >> 8) && isAsciiLetter(c & 0xff);

/** The index after a U+001B that follows `short` or `long` characters passing `isCode` after `start`, or -1. */
function escapeEnd(text, start, short, long, isCode) {
  let i = start + 1;
  while (i < text.length && i - start - 1 < long && isCode(text.charCodeAt(i))) i++;
  const count = i - start - 1;
  return (count === short || count === long) && text.charCodeAt(i) === ESCAPE ? i + 1 : -1;
}

/**
 * `raw` for the screen (InfoText.clean): language escapes and U+0000 dropped, every run of control
 * characters and of U+2028 and U+2029 one space, trimmed.
 * @param {string} raw
 * @returns {string}
 */
export function cleanLabel(raw) {
  let out = '';
  let spaced = false;
  for (let i = 0; i < raw.length;) {
    const c = raw.charCodeAt(i);
    if (c === ESCAPE) {
      let end = escapeEnd(raw, i, 2, 4, isAsciiLetter);
      if (end < 0) end = escapeEnd(raw, i, 1, 2, isTwoAsciiLetters);
      if (end > 0) {
        i = end;
        continue;
      }
    }
    if (c !== 0) {
      if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) {
        if (!spaced) out += ' ';
        spaced = true;
      } else {
        out += raw[i];
        spaced = false;
      }
    }
    i++;
  }
  let start = 0;
  let end = out.length;
  while (start < end && SPACE.test(out[start])) start++;
  while (end > start && SPACE.test(out[end - 1])) end--;
  return out.slice(start, end);
}

/**
 * `raw` cleaned and cut to MAX_OPTION_LABEL UTF-16 code units, never through a surrogate pair
 * (InfoText.cut of InfoText.clean).
 * @param {string} raw
 * @returns {string}
 */
export function optionLabel(raw) {
  const text = cleanLabel(raw);
  if (text.length <= MAX_OPTION_LABEL) return text;
  const last = text.charCodeAt(MAX_OPTION_LABEL - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_OPTION_LABEL - 1 : MAX_OPTION_LABEL);
}
