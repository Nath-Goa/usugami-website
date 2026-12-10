// A page's text for Find text (the app's core PageText): each character knows the glyph it came
// from. Letters are compared ignoring case and accents (é finds e), and every gap between words or
// lines is a single space, so a phrase is found across a line break. Letter-spaced text, such as a
// name in a heading set in S P A C E D capitals, is read with a gap between each two letters, and a
// word that breaks after a hyphen at the end of a line with a line break after the hyphen: a match
// may cross those (see Builder.gap and Builder.lineBreak). So may an email address, a web address
// or a number cross a plain line break (see PageText.find).
//
// Chinese and Japanese are written without spaces between words and break a line at any
// character, so a match may cross any break beside one of their characters, a space too (山田　太郎
// is found by 山田太郎); Korean separates words with spaces but breaks a line inside a word, so a
// match may cross a line break between two of its letters, not a space. Full-width and half-width
// forms are the ordinary letters (see fold).

const SPACE = 0;
const GAP = 1;
const HYPHEN_BREAK = 2;
/** A break between lines, not after a hyphen. */
const LINE = 3;
const SOFT_HYPHEN = '\u{AD}';

/** ‘ ’ ‚ ‛, the modifier letters apostrophe, prime and turned comma, the prime and the grave accent. */
const APOSTROPHES = '‘’‚‛ʼʹʻ′`';
/** Letters with a stroke, which don't split into a letter and an accent, and their plain letters. */
const STROKED = 'łŁøØđĐħĦŧŦ';
const UNSTROKED = 'lLoOdDhHtT';

// Java's Character.isWhitespace: separators but the no-break ones, and some ASCII controls.
const WHITESPACE = /[\t\n\u000B\f\r\u001C-\u001F]|(?![\u{A0}\u{2007}\u{202F}])[\p{Zs}\p{Zl}\p{Zp}]/u;
const FORMAT_OR_CONTROL = /[\p{Cf}\u0000-\u001F\u007F-\u009F]/u;

/** The stroke that lengthens an Arabic word to fill its line (tatweel, kashida). */
const TATWEEL = 0x640;
const NON_SPACING_MARK = /\p{Mn}/u;

/**
 * Whether the character with `code` is a Hebrew point or accent, or an Arabic vowel mark, hamza or
 * madda above or below, or Quranic mark (the app's PageText.semiticMark).
 */
function semiticMark(c, code) {
  return ((code >= 0x591 && code <= 0x5C7) || (code >= 0x610 && code <= 0x61A) || (code >= 0x64B && code <= 0x65F) ||
    code === 0x670 || (code >= 0x6D6 && code <= 0x6ED)) && NON_SPACING_MARK.test(c);
}

/**
 * `text` as Find text compares it: compatibility forms split up (the ligature ﬁ becomes f and i),
 * Latin, Greek and Cyrillic accents dropped, invisible format characters dropped, every kind of
 * space a plain one, typographic apostrophes, quotes, hyphens and dashes the plain ones a phone's
 * keyboard types, letters with a stroke the plain letter (Walesa finds Wałęsa), and ß, œ and æ the
 * two letters they are often typed as (Strasse finds Straße). Arabic and Hebrew are compared
 * without their vowel marks and points, and Arabic without the stroke that lengthens a word to
 * fill its line (tatweel): a name is typed plainly, and alef finds alef with a hamza or a madda,
 * which are marks once the letter is split up (the app's 4.1.0).
 */
export function fold(text) {
  // An acute accent on its own would split into a space and the accent that goes on a letter.
  const split = text.replaceAll('´', "'").normalize('NFKD');
  let out = '';
  // Code unit by code unit, as the app does, so each still knows its glyph.
  for (let i = 0; i < split.length; i++) {
    const c = split[i];
    const code = c.charCodeAt(0);
    if (code >= 0x300 && code <= 0x36F) continue;
    if (code === TATWEEL || semiticMark(c, code)) continue;
    if (WHITESPACE.test(c)) { out += ' '; continue; }
    if (FORMAT_OR_CONTROL.test(c)) continue;
    if (APOSTROPHES.includes(c)) { out += "'"; continue; }
    const stroked = STROKED.indexOf(c);
    if (stroked >= 0) { out += UNSTROKED[stroked]; continue; }
    if (code >= 0x201C && code <= 0x201F) { out += '"'; continue; }
    if ((code >= 0x2010 && code <= 0x2015) || code === 0x2212) { out += '-'; continue; }
    if (c === 'ß' || c === 'ẞ') { out += 'ss'; continue; }
    if (c === 'œ' || c === 'Œ') { out += 'oe'; continue; }
    if (c === 'æ' || c === 'Æ') { out += 'ae'; continue; }
    out += c;
  }
  return out;
}

const CJK_SCRIPTS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}]/u;
const HANGUL = /\p{Script=Hangul}/u;

/**
 * Whether `codePoint` belongs to writing that has no spaces between words: Chinese characters,
 * kana, bopomofo, and their punctuation (the app's PageText.unspaced).
 */
export function unspaced(codePoint) {
  if (!(codePoint >= 0x2E80)) return false;
  if (CJK_SCRIPTS.test(String.fromCodePoint(codePoint))) return true;
  // 、。「」 and the like; the kana voiced marks; ゠ ・ ー.
  return (codePoint >= 0x3001 && codePoint <= 0x303F) || (codePoint >= 0x3099 && codePoint <= 0x309C) ||
    codePoint === 0x30A0 || codePoint === 0x30FB || codePoint === 0x30FC;
}

const hangul = (codePoint) => codePoint >= 0x1100 && HANGUL.test(String.fromCodePoint(codePoint));

/** The code point that ends before index k of `text`, or -1 (Java's codePointBefore). */
function codePointBefore(text, k) {
  if (k <= 0) return -1;
  const low = text.charCodeAt(k - 1);
  if (low >= 0xDC00 && low <= 0xDFFF && k >= 2) {
    const high = text.charCodeAt(k - 2);
    if (high >= 0xD800 && high <= 0xDBFF) return text.codePointAt(k - 2);
  }
  return low;
}

/** The code point that starts at index k of `text`, or -1. */
const codePointAt = (text, k) => (k >= 0 && k < text.length ? text.codePointAt(k) : -1);

/**
 * `query` folded like page text, with its spaces trimmed and each run of them made one; a space
 * beside a Chinese or Japanese character is dropped, as a match may cross one there.
 */
export function normalize(query) {
  const plain = fold(query).replace(/^ +| +$/g, '').replace(/ +/g, ' ');
  if (!plain.includes(' ')) return plain;
  let out = '';
  for (let i = 0; i < plain.length; i++) {
    if (plain[i] === ' ' && (unspaced(codePointBefore(plain, i)) || unspaced(codePointAt(plain, i + 1)))) continue;
    out += plain[i];
  }
  return out;
}

/** Kotlin's Char.equals(other, ignoreCase = true): the same letter in either case. */
export function sameChar(a, b) {
  if (a === b) return true;
  const ua = a.toUpperCase();
  const ub = b.toUpperCase();
  if (ua.length === 1 && ub.length === 1 && ua === ub) return true;
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  return la.length === 1 && lb.length === 1 && la === lb;
}

/** Whether `text` contains `part`, ignoring case letter by letter (Kotlin's contains(ignoreCase = true)). */
export function containsIgnoringCase(text, part) {
  if (!part.length) return true;
  outer: for (let i = 0; i + part.length <= text.length; i++) {
    for (let j = 0; j < part.length; j++) if (!sameChar(text[i + j], part[j])) continue outer;
    return true;
  }
  return false;
}

/** Builds a page's text, glyph by glyph, as text extraction reads it. */
export class PageTextBuilder {
  constructor() {
    this.chars = [];
    this.owners = [];
    /** For each space, whether it is a SPACE, a GAP, a HYPHEN_BREAK or a LINE break. */
    this.kinds = [];
    /** Whether the last glyph read as nothing but a soft hyphen, the hyphen of a word broken at a line's end. */
    this.softHyphen = false;
  }

  #append(c, owner, kind = SPACE) {
    this.chars.push(c);
    this.owners.push(owner);
    this.kinds.push(kind);
    this.softHyphen = false;
  }

  get #last() { return this.chars[this.chars.length - 1]; }

  /** Adds glyph `index`, which reads as `unicode`. */
  glyph(index, unicode) {
    const folded = fold(unicode);
    for (const c of folded.split('')) {
      if (c === ' ') this.space();
      else this.#append(c, index);
    }
    if (!folded.length && unicode.includes(SOFT_HYPHEN)) this.softHyphen = true;
  }

  /** A break between words. */
  space() {
    if (!this.chars.length) return;
    if (this.#last === ' ') this.kinds[this.kinds.length - 1] = SPACE;
    else this.#append(' ', -1);
  }

  /**
   * A gap between two glyphs where the PDF has no space: a break between words, or the spacing
   * between the letters of letter-spaced text. Between two lone letters it may be either, so a
   * match may cross it, as it may beside a Chinese or Japanese character; elsewhere it is a space.
   */
  gap() {
    if (this.chars.length && this.#last !== ' ') this.#append(' ', -1, GAP);
  }

  /**
   * A break between lines. After a hyphen it may break a word, so a match may cross it, and the
   * hyphen too; so may it beside a Chinese or Japanese character, and between two Korean
   * letters. Otherwise it is a space.
   */
  lineBreak() {
    if (!this.chars.length) return;
    const last = this.chars.length - 1;
    if (this.chars[last] === ' ') {
      // Several breaks in a row (a line's and a paragraph's) are one.
      if (this.kinds[last] === GAP) this.kinds[last] = LINE;
    } else if (this.softHyphen || this.chars[last] === '-') {
      this.#append(' ', -1, HYPHEN_BREAK);
    } else {
      this.#append(' ', -1, LINE);
    }
  }

  /**
   * The text read so far, with what a match may cross where it has none of its letters: a gap
   * between two lone glyphs, a hyphen break with the hyphen before it, a break of any kind beside
   * a Chinese or Japanese character, and a line break between two Korean letters.
   */
  build() {
    const { chars, owners, kinds } = this;
    const length = chars.length;
    const text = chars.join('');
    // A word that is a single glyph (one that reads as several letters too) between two spaces.
    const lone = (from, step) => {
      let k = from;
      while (k >= 0 && k < length && chars[k] !== ' ') {
        if (owners[k] !== owners[from]) return false;
        k += step;
      }
      return k !== from;
    };
    const inWord = new Uint8Array(length);
    for (let k = 0; k < length; k++) {
      let crossed;
      if (chars[k] !== ' ') crossed = chars[k] === '-' && k + 1 < length && chars[k + 1] === ' ' && kinds[k + 1] === HYPHEN_BREAK;
      else if (kinds[k] === HYPHEN_BREAK) crossed = true;
      // Chinese and Japanese are written without spaces between words, and a line breaks at any
      // character: a break of any kind beside one may be inside a word.
      else if (unspaced(codePointBefore(text, k)) || unspaced(codePointAt(text, k + 1))) crossed = true;
      else if (kinds[k] === GAP) crossed = lone(k - 1, -1) && lone(k + 1, 1);
      // Korean has spaces between words, but breaks a line inside a word too.
      else if (kinds[k] === LINE) crossed = hangul(codePointBefore(text, k)) && hangul(codePointAt(text, k + 1));
      else crossed = false;
      inWord[k] = crossed ? 1 : 0;
    }
    // A line break with no space before it and no hyphen: a long address or number may run on past it (see PageText.find).
    const lines = new Uint8Array(length);
    for (let k = 0; k < length; k++) lines[k] = chars[k] === ' ' && kinds[k] === LINE ? 1 : 0;
    return new PageText(text, Int32Array.from(owners), inWord, lines);
  }
}

/** What a word that isn't letters alone has besides digits (see PageText.find). */
const RUNS_ON = '@._/:=&?#%+~';
const DIGIT = /\p{Nd}/u;

export class PageText {
  constructor(text, owners, inWord, lines = new Uint8Array(text.length)) {
    this.text = text;
    this.owners = owners;
    this.inWord = inWord;
    this.lines = lines;
  }

  /**
   * For each place `query` is found, in order, the glyphs it covers, in reading order.
   *
   * A word of `query` that isn't made of letters alone (it has a digit, or one of @ . _ / : = & ?
   * # % + ~: an email address, a web address, an account number) may run on over a line break
   * without a hyphen: a table cell too narrow for one breaks it at any character (the app's
   * 4.1.0). A plain word doesn't: "dential end" is two words.
   */
  find(query) {
    const wanted = normalize(query);
    if (!wanted.length) return [];
    // For each letter of the query, whether its word may run on over a line break.
    const runsOn = new Uint8Array(wanted.length);
    for (let from = 0; from < wanted.length;) {
      let to = wanted.indexOf(' ', from);
      if (to < 0) to = wanted.length;
      let runs = false;
      for (let k = from; k < to && !runs; k++) runs = DIGIT.test(wanted[k]) || RUNS_ON.includes(wanted[k]);
      if (runs) runsOn.fill(1, from, to);
      from = to + 1;
    }
    const { text, owners } = this;
    const found = [];
    let i = 0;
    while (i < text.length) {
      let end = this.#matchAt(i, wanted, runsOn);
      if (end < 0) {
        i++;
        continue;
      }
      // A match that crosses a gap or a hyphen break can take the first letters of another right
      // after it, which then wouldn't be found ("Bo-" and "Bob"): one that starts before it ends
      // is part of it.
      let crossed = end - i > wanted.length;
      let start = i + 1;
      while (crossed && start < end) {
        const next = this.#matchAt(start, wanted, runsOn);
        if (next > end) {
          end = next;
          crossed = next - start > wanted.length;
        }
        start++;
      }
      const glyphs = [];
      const seen = new Set();
      for (let k = i; k < end; k++) {
        if (owners[k] >= 0 && !seen.has(owners[k])) {
          seen.add(owners[k]);
          glyphs.push(owners[k]);
        }
      }
      if (glyphs.length) found.push(glyphs);
      i = end;
    }
    return found;
  }

  /**
   * Where a match of `wanted` that starts at `start` ends, exclusive, or -1 if there is none. A gap
   * between two lone letters, a line break after a hyphen and that hyphen, a break beside a
   * Chinese or Japanese character and a line break between two Korean letters (see Builder.gap,
   * Builder.lineBreak and Builder.build) may come between two of its letters where it has none
   * of them; so may a line break inside a word of it that `runsOn` says may run on.
   */
  #matchAt(start, wanted, runsOn) {
    const { text, inWord, lines } = this;
    let k = start;
    for (let j = 0; j < wanted.length; j++) {
      const c = wanted[j];
      if (j > 0) {
        const across = runsOn[j] && runsOn[j - 1];
        while (k < text.length && (inWord[k] || (across && lines[k])) && !sameChar(text[k], c)) k++;
      }
      if (k === text.length || !sameChar(text[k], c)) return -1;
      k++;
    }
    return k;
  }
}
