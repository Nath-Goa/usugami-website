// The kinds of font Redact PDF numbers again (renumber.js, the app's FontRenumbering, 4.1.0), told
// by the shape of their dictionaries alone. Kept apart from renumber.js so that Redact's engine
// knows whether a PDF needs it before loading it: most PDFs have no such font, and renumber.js and
// what it imports (reordering.js, tokens.js, sha256.js) are loaded only for one that has.
//
// A row of SHAPES says what renumber.js needs to know of a kind before reading anything else:
// `is`, whether a font has its shape; `watched`, whether its codes and the strings shown with it
// are written again (the strings are then noted while the pages that stay are read); `size`, its
// bytes a code; `wants`, whether a font found to share codes with the pages that go is to be
// numbered again (LibreOffice's whenever a page that goes showed a code first, the others where
// they are found to tell: Chrome and Word write fonts of those shapes with the font's own order);
// `letters`, whether each code that stays must copy out as letters the map gives. renumber.js adds
// to each row how the kind is written again; a further kind is a row more here and its ways there.
import { N, get, getDict, getName, resolve, nameOf, textOf, PDFDict, PDFArray, PDFStream, PDFName, PDFNumber } from './objects.js';

/** The kinds of font that can be numbered again (see renumber.js). */
export const Kind = Object.freeze({ SIMPLE: 'SIMPLE', COMPOSITE: 'COMPOSITE', NAMED: 'NAMED' });

/** Where a descriptor holds its font's program. */
export const PROGRAM_KEYS = ['FontFile', 'FontFile2', 'FontFile3'];

/** A whole number, as PDFBox's COSInteger is one; else null. */
export const integer = (value) => (value instanceof PDFNumber && Number.isInteger(value.asNumber()) ? value.asNumber() : null);

/** `holder`'s descriptor, when it has one with a TrueType program and no other. */
export function descriptorOf(holder) {
  const descriptor = get(holder, 'FontDescriptor');
  if (!(descriptor instanceof PDFDict)) return null;
  if (PROGRAM_KEYS.filter((key) => descriptor.has(N(key))).length !== 1 || !(get(descriptor, 'FontFile2') instanceof PDFStream)) return null;
  return descriptor;
}

/** A Type0 font's one descendant font, or null. */
export function descendantOf(ctx, font) {
  const list = get(font, 'DescendantFonts');
  if (!(list instanceof PDFArray) || list.size() !== 1) return null;
  const descendant = resolve(ctx, list.get(0));
  return descendant instanceof PDFDict ? descendant : null;
}

/** A one-byte TrueType font's flags, where its descriptor is as a kind needs it; else null. */
function trueTypeFlags(font) {
  if (getName(font, 'Subtype') !== 'TrueType') return null;
  const descriptor = descriptorOf(font);
  return descriptor ? integer(get(descriptor, 'Flags')) : null;
}

const isSimple = (ctx, font) => {
  const flags = trueTypeFlags(font);
  // Symbolic and not said to be anything else; the codes from 0.
  return flags !== null && !font.has(N('Encoding')) && (flags & 4) !== 0 && (flags & 32) === 0 && integer(get(font, 'FirstChar')) === 0;
};

const isNamed = (ctx, font) => {
  const flags = trueTypeFlags(font);
  return flags !== null && font.has(N('Encoding')) && (flags & 4) === 0 && (flags & 32) !== 0;
};

function isComposite(ctx, font) {
  if (getName(font, 'Subtype') !== 'Type0') return false;
  const encoding = get(font, 'Encoding');
  if (!(encoding instanceof PDFName) || nameOf(encoding) !== 'Identity-H') return false;
  const descendant = descendantOf(ctx, font);
  if (!descendant || getName(descendant, 'Subtype') !== 'CIDFontType2') return false;
  if (textOf(get(getDict(descendant, 'CIDSystemInfo'), 'Ordering')) !== 'Identity') return false;
  const map = get(descendant, 'CIDToGIDMap');
  if (map !== undefined && !(map instanceof PDFName && nameOf(map) === 'Identity')) return false;
  if (descendant.has(N('W2')) || descendant.has(N('DW2'))) return false;
  return descriptorOf(descendant) !== null;
}

/** One row a kind (see the file's description). */
export const SHAPES = Object.freeze([
  Object.freeze({ kind: Kind.SIMPLE, is: isSimple, watched: true, size: 1, wants: (item) => item.first, letters: true }),
  Object.freeze({ kind: Kind.COMPOSITE, is: isComposite, watched: true, size: 2, wants: (item) => item.tells, letters: true }),
  Object.freeze({ kind: Kind.NAMED, is: isNamed, watched: false, size: 1, wants: (item) => item.tells, letters: false }),
]);

/** `font`'s row of SHAPES by the shape of its dictionaries, or null. */
export function shapeOf(ctx, font) {
  if (!(font instanceof PDFDict)) return null;
  return SHAPES.find((row) => row.is(ctx, font)) ?? null;
}
