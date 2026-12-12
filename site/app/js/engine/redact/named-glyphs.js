// The glyphs of a one-byte TrueType font that names its letters (WinAnsiEncoding or
// MacRomanEncoding, not symbolic: what Word, cairo and many others write): which a code may lead
// to, so that forgetting blanks those of the codes only the pages that go show (fonts.js's
// pruneProgram), and numbering fonts again keeps only those that stay (renumber.js's shapeNamed).
// The app's FontCleanup.namedGlyphs. Both load this file only for such a font.
import { get, getName, nameOf, PDFDict, PDFName } from './objects.js';
import { integer } from './kinds.js';
import { differencesOf, cmapPairs, tableOf } from './fonts.js';
import { STANDARD, MAC_ROMAN, WIN_ANSI, glyphToUnicode } from '../flatten/encodings.js';

const latin1 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return text;
};

/** Where a viewer looks a code up in a table of a symbolic font: as it is, and in the rows fonts for Windows keep symbols in. */
const SYMBOL_ROWS = [0, 0xF000, 0xF100, 0xF200];

/** The letters' names every viewer reads alike: those of the Latin sets of the PDF standard. */
let latinNames = null;
const LATIN_NAMES = () => {
  if (!latinNames) {
    latinNames = new Set([...WIN_ANSI, ...MAC_ROMAN, ...STANDARD].filter((name) => name && name !== '.notdef'));
  }
  return latinNames;
};

/** The names a TrueType program's post table gives its glyphs (version 1 or 2): name → glyph, the last of a name counting; empty for none. */
function postNames(program) {
  const out = new Map();
  const post = tableOf(program, 'post');
  if (!post || post.length < 32) return out;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const version = view.getUint32(post.offset);
  if (version === 0x00010000) {
    MAC_GLYPH_NAMES().forEach((name, glyph) => out.set(name, glyph));
    return out;
  }
  if (version !== 0x00020000 || post.length < 34) return out;
  const count = view.getUint16(post.offset + 32);
  if (34 + 2 * count > post.length) return out;
  const own = [];
  for (let at = post.offset + 34 + 2 * count; at < post.offset + post.length;) {
    const length = program[at];
    own.push(latin1(program.subarray(at + 1, at + 1 + length)));
    at += 1 + length;
  }
  const standard = MAC_GLYPH_NAMES();
  for (let glyph = 0; glyph < count; glyph++) {
    const index = view.getUint16(post.offset + 34 + 2 * glyph);
    const name = index < 258 ? standard[index] : own[index - 258];
    if (name) out.set(name, glyph);
  }
  return out;
}

/** The 258 glyph names of the Macintosh set, which a post table numbers its standard glyphs by. */
let macNames = null;
function MAC_GLYPH_NAMES() {
  if (!macNames) {
    macNames = ('.notdef .null nonmarkingreturn space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright ' +
      'asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater ' +
      'question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave ' +
      'a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde Adieresis Aring Ccedilla Eacute Ntilde ' +
      'Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ecircumflex edieresis iacute igrave ' +
      'icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis dagger degree cent ' +
      'sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash infinity plusminus ' +
      'lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash questiondown ' +
      'exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis nonbreakingspace Agrave Atilde ' +
      'Otilde OE oe endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency ' +
      'guilsinglleft guilsinglright fi fl daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex ' +
      'Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex apple Ograve Uacute Ucircumflex Ugrave dotlessi ' +
      'circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron Lslash lslash Scaron scaron Zcaron zcaron ' +
      'brokenbar Eth eth Yacute yacute Thorn thorn minus multiply onesuperior twosuperior threesuperior onehalf onequarter ' +
      'threequarters franc Gbreve gbreve Idotaccent Scedilla scedilla Cacute cacute Ccaron ccaron dcroat').split(' ');
  }
  return macNames;
}

/**
 * For a one-byte TrueType font that names its letters (/WinAnsiEncoding or /MacRomanEncoding, and
 * not symbolic: what Word and many others write), the glyphs that must stay for the codes `kept`
 * and `spaces` (a Set of glyph numbers) and, for the codes `dropped` (a function of a code, asked
 * for 0 to 255; none where it is absent), the glyphs to blank; null where that isn't beyond doubt
 * (the app's FontCleanup.namedGlyphs).
 *
 * A viewer finds such a font's glyph by the letter's name: the name's character in the program's
 * Unicode table (3, 1), or, in a program without one, the name's code in its Mac table (1, 0).
 * Every viewer starts there, and they differ only in what they try when that finds nothing. So a
 * code that stays must be found there, by a name every viewer reads alike (one of the Latin sets):
 * otherwise the font is left whole. What must stay is still taken widely: every glyph any table or
 * the glyph names give for the code that stays, by its name or by the code itself. What is blanked
 * is taken narrowly: the glyphs the dropped codes' names lead to, and none that must stay.
 */
export function namedParts(ctx, font, descriptor, program, kept, spaces, dropped) {
  const flags = integer(get(descriptor, 'Flags'));
  if (flags === null || (flags & 4) || !(flags & 32)) return null;
  const latin = (name) => (name === 'WinAnsiEncoding' ? WIN_ANSI : name === 'MacRomanEncoding' ? MAC_ROMAN : null);
  const encoding = get(font, 'Encoding');
  let base;
  let differences = new Map();
  if (encoding instanceof PDFName) {
    base = latin(nameOf(encoding));
  } else if (encoding instanceof PDFDict) {
    // Without a base, viewers take different ones.
    base = latin(getName(encoding, 'BaseEncoding'));
    differences = differencesOf(ctx, encoding);
  } else {
    return null;
  }
  if (!base || !differences) return null;
  const cmap = tableOf(program, 'cmap');
  const maxp = tableOf(program, 'maxp');
  if (!cmap || !maxp) return null;
  const view = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const count = view.getUint16(maxp.offset + 4);
  const end = cmap.offset + cmap.length;
  const subtables = [];
  for (let i = 0; i < view.getUint16(cmap.offset + 2); i++) {
    const record = cmap.offset + 4 + 8 * i;
    if (record + 8 > end) return null;
    const pairs = cmapPairs(view, cmap.offset + view.getUint32(record + 4), end);
    if (!pairs) return null;
    subtables.push({ platform: view.getUint16(record), encoding: view.getUint16(record + 2), glyphs: new Map(pairs) });
  }
  const unicode = subtables.find((t) => t.platform === 3 && t.encoding === 1) ?? null;
  const roman = subtables.find((t) => t.platform === 1 && t.encoding === 0) ?? null;
  if (!unicode && !roman) return null;
  const names = postNames(program);
  const nameToGlyph = (name) => {
    const glyph = names.get(name);
    if (glyph > 0 && glyph < count) return glyph;
    const m = /^uni([0-9A-F]{4})$/.exec(name);
    return m && unicode ? unicode.glyphs.get(parseInt(m[1], 16)) ?? 0 : 0;
  };
  /** Adds the glyphs code `code` may lead to; returns whether it is found where every viewer looks first. */
  const reach = (code, into, wide) => {
    const add = (glyph) => {
      const found = Number.isInteger(glyph) && glyph >= 1 && glyph < count;
      if (found) into.add(glyph);
      return found;
    };
    // By the code itself, as a viewer reads a font it takes for a symbolic one.
    if (wide) for (const table of subtables) for (const high of SYMBOL_ROWS) add(table.glyphs.get(high + code));
    const name = differences.has(code) ? nameOf(differences.get(code)) : base[code] || '.notdef';
    if (name === '.notdef') return false;
    add(nameToGlyph(name));
    const character = glyphToUnicode(name);
    const point = character && [...character].length === 1 ? character.codePointAt(0) : null;
    let first = false;
    if (point !== null) {
      for (const table of subtables) {
        if (table.platform !== 0 && !(table.platform === 3 && (table.encoding === 1 || table.encoding === 10))) continue;
        const found = add(table.glyphs.get(point));
        if (table === unicode) first = found;
      }
    }
    const macCode = MAC_ROMAN.indexOf(name);
    const byRoman = macCode >= 0 && roman !== null && add(roman.glyphs.get(macCode));
    return (unicode ? first : byRoman) && LATIN_NAMES().has(name);
  };
  const needed = new Set();
  for (const code of kept) if (code > 0xFF || !reach(code, needed, true)) return null;
  for (const code of spaces) if (code <= 0xFF) reach(code, needed, true);
  const blanked = new Set();
  if (dropped) for (let code = 0; code < 0x100; code++) if (dropped(code)) reach(code, blanked, false);
  for (const glyph of needed) blanked.delete(glyph);
  return { needed, blanked };
}

