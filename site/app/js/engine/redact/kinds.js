// The kinds of font Redact PDF numbers again (renumber.js, the app's FontRenumbering, 4.2.0), told
// by the shape of their dictionaries alone. Kept apart from renumber.js so that Redact's engine
// knows whether a PDF needs it before loading it: most PDFs have no such font, and renumber.js and
// what it imports (reordering.js, tokens.js, sha256.js) are loaded only for one that has.
//
// A row of SHAPES says what renumber.js needs to know of a kind before reading anything else:
// `is`, whether a font has its shape (a test of dictionaries, strict enough that another maker's
// fonts, such as pdfTeX's Type 1 fonts with an /Encoding dictionary or Skia's Type 3 fonts, have
// none: nothing is parsed here); `watched`, whether its codes and the strings shown with it are
// written again (the strings are then noted while the pages that stay are read); `size`, its bytes
// a code; `wants`, whether a font found to share codes with the pages that go is to be numbered
// again (LibreOffice's whenever a page that goes showed a code first, the others where they are
// found to tell: Chrome and Word write fonts of those shapes with the font's own order);
// `letters`, whether each code that stays must copy out as letters the map gives;
// `numberedByFirstUse`, that the kind is LibreOffice's, which numbers its letters by first use (see
// byFirstUse); `chunk`, the module that holds the kind's own steps (renumber-cff.js,
// renumber-type1.js, renumber-type3.js: each loaded only when a font of a kind that needs it has
// come so far). renumber.js adds to each row how the kind is written again; a further kind is a row
// more here and its ways there.
import { N, get, getDict, getName, resolve, nameOf, textOf, PDFDict, PDFArray, PDFStream, PDFName, PDFNumber } from './objects.js';

/** The kinds of font that can be numbered again (see renumber.js). */
export const Kind = Object.freeze({
  SIMPLE: 'SIMPLE', COMPOSITE: 'COMPOSITE', NAMED: 'NAMED', TYPE3: 'TYPE3', CFF_NAMED: 'CFF_NAMED', CFF_CID: 'CFF_CID',
  TYPE1_CODED: 'TYPE1_CODED', TYPE1_NAMED: 'TYPE1_NAMED',
});

/** Where a descriptor holds its font's program. */
export const PROGRAM_KEYS = ['FontFile', 'FontFile2', 'FontFile3'];

/** A whole number, as PDFBox's COSInteger is one; else null. */
export const integer = (value) => (value instanceof PDFNumber && Number.isInteger(value.asNumber()) ? value.asNumber() : null);

/** `holder`'s descriptor, when it has one with a program under `key` (TrueType's /FontFile2 unless said) and no other. */
export function descriptorOf(holder, key = 'FontFile2') {
  const descriptor = get(holder, 'FontDescriptor');
  if (!(descriptor instanceof PDFDict)) return null;
  if (PROGRAM_KEYS.filter((program) => descriptor.has(N(program))).length !== 1 || !(get(descriptor, key) instanceof PDFStream)) return null;
  return descriptor;
}

/** A Type0 font's one descendant font, or null. */
export function descendantOf(ctx, font) {
  const list = get(font, 'DescendantFonts');
  if (!(list instanceof PDFArray) || list.size() !== 1) return null;
  const descendant = resolve(ctx, list.get(0));
  return descendant instanceof PDFDict ? descendant : null;
}

const TAGGED = /^[A-Z]{6}\+/;

/**
 * Whether the name `font` and its `descriptor` give, after the tag, is one cairo gives a font it
 * made up: CairoFont- and a number (the app's FontRenumbering.madeUpName).
 */
export function madeUpName(font, descriptor) {
  for (const name of [get(font, 'BaseFont'), get(descriptor, 'FontName')]) {
    if (!(name instanceof PDFName)) continue;
    const text = nameOf(name);
    if ((TAGGED.test(text.slice(0, 7)) ? text.slice(7) : text).startsWith('CairoFont-')) return true;
  }
  return false;
}

/**
 * Whether `font` is one of cairo's made-up fonts (a font it has no program name for): its box, its
 * ascent and its descent are those of the subset it wrote, and can't be written again without
 * moving what Poppler draws. Told by the name after the tag, or by an ascent that is the box's top
 * and a descent that is its bottom (the app's FontRenumbering.madeUp).
 */
export function madeUp(ctx, font, descriptor) {
  if (madeUpName(font, descriptor)) return true;
  const list = get(descriptor, 'FontBBox');
  if (!(list instanceof PDFArray) || list.size() !== 4) return true;
  const box = [];
  for (let i = 0; i < 4; i++) {
    const value = resolve(ctx, list.get(i));
    if (!(value instanceof PDFNumber)) return true;
    box.push(Math.fround(value.asNumber()));
  }
  const ascent = get(descriptor, 'Ascent');
  const descent = get(descriptor, 'Descent');
  return ascent instanceof PDFNumber && descent instanceof PDFNumber
    && Math.abs(Math.fround(Math.fround(ascent.asNumber()) - box[3])) <= 1 && Math.abs(Math.fround(Math.fround(descent.asNumber()) - box[1])) <= 1;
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

/** Whether the Type0 font `font` is of the shape both of its kinds share: Identity-H, one descendant of CIDs by Identity, no vertical widths. */
function identityComposite(ctx, font, subtype) {
  if (getName(font, 'Subtype') !== 'Type0') return null;
  const encoding = get(font, 'Encoding');
  if (!(encoding instanceof PDFName) || nameOf(encoding) !== 'Identity-H') return null;
  const descendant = descendantOf(ctx, font);
  if (!descendant || getName(descendant, 'Subtype') !== subtype) return null;
  if (textOf(get(getDict(descendant, 'CIDSystemInfo'), 'Ordering')) !== 'Identity') return null;
  if (descendant.has(N('W2')) || descendant.has(N('DW2'))) return null;
  return descendant;
}

function isComposite(ctx, font) {
  const descendant = identityComposite(ctx, font, 'CIDFontType2');
  if (!descendant) return false;
  const map = get(descendant, 'CIDToGIDMap');
  if (map !== undefined && !(map instanceof PDFName && nameOf(map) === 'Identity')) return false;
  return descriptorOf(descendant) !== null;
}

/** cairo's Type0 font of a CFF program keyed by CID (/CIDFontType0C), no table from CIDs to glyphs (it has none to give). */
function isCffCid(ctx, font) {
  const descendant = identityComposite(ctx, font, 'CIDFontType0');
  if (!descendant || descendant.has(N('CIDToGIDMap'))) return false;
  const descriptor = descriptorOf(descendant, 'FontFile3');
  if (!descriptor || getName(get(descriptor, 'FontFile3').dict, 'Subtype') !== 'CIDFontType0C') return false;
  return !madeUp(ctx, font, descriptor) && !madeUp(ctx, descendant, descriptor);
}

/** Whether `font`'s /Encoding is the name /WinAnsiEncoding or /MacRomanEncoding. */
function latinEncoding(font) {
  const encoding = get(font, 'Encoding');
  return encoding instanceof PDFName && (nameOf(encoding) === 'WinAnsiEncoding' || nameOf(encoding) === 'MacRomanEncoding');
}

/** cairo's Type 1 font of a CFF program (/Type1C): a Latin encoding by name, the program keyed by name. */
function isCffNamed(ctx, font) {
  if (getName(font, 'Subtype') !== 'Type1') return false;
  const descriptor = descriptorOf(font, 'FontFile3');
  if (!descriptor || getName(get(descriptor, 'FontFile3').dict, 'Subtype') !== 'Type1C') return false;
  return latinEncoding(font) && !madeUp(ctx, font, descriptor);
}

/** A Type 1 font of a Type 1 program (/FontFile) that isn't cairo's made-up one; its descriptor, or null. */
function type1Descriptor(font) {
  if (getName(font, 'Subtype') !== 'Type1') return null;
  const descriptor = descriptorOf(font, 'FontFile');
  return descriptor && !madeUpName(font, descriptor) ? descriptor : null;
}

/** cairo's Type 1 font of a Type 1 program: a Latin encoding by name, the program's own encoding giving the same names. */
const isType1Named = (ctx, font) => type1Descriptor(font) !== null && latinEncoding(font);

/** LibreOffice's Type 1 font (and cairo's of letters outside Latin-1): no /Encoding, symbolic, its codes from 0. */
function isType1Coded(ctx, font) {
  const descriptor = type1Descriptor(font);
  if (!descriptor || font.has(N('Encoding'))) return false;
  const flags = integer(get(descriptor, 'Flags'));
  return flags !== null && (flags & 4) !== 0 && (flags & 32) === 0 && integer(get(font, 'FirstChar')) === 0;
}

/**
 * LibreOffice's Type 3 font of pictures (colour emoji from a bitmap font), as far as its
 * dictionaries go: an /Encoding with /Differences and no /BaseEncoding, its codes from 0,
 * /CharProcs, /Resources and a descriptor of its own. What renumber-type3.js then reads of it (a
 * glyph named gid and digits, a procedure of pictures) is looked at there; a Type 3 font of
 * another maker has no descriptor or other names, and does not come so far.
 */
function isType3(ctx, font) {
  if (getName(font, 'Subtype') !== 'Type3') return false;
  const encoding = get(font, 'Encoding');
  if (!(encoding instanceof PDFDict) || encoding.has(N('BaseEncoding')) || !(get(encoding, 'Differences') instanceof PDFArray)) return false;
  if (integer(get(font, 'FirstChar')) !== 0) return false;
  return get(font, 'CharProcs') instanceof PDFDict && get(font, 'Resources') instanceof PDFDict && get(font, 'FontDescriptor') instanceof PDFDict;
}

/** One row a kind (see the file's description). */
export const SHAPES = Object.freeze([
  Object.freeze({ kind: Kind.SIMPLE, is: isSimple, watched: true, size: 1, wants: (item) => item.first, letters: true, numberedByFirstUse: true, chunk: null }),
  Object.freeze({ kind: Kind.COMPOSITE, is: isComposite, watched: true, size: 2, wants: (item) => item.tells, letters: true, chunk: null }),
  Object.freeze({ kind: Kind.NAMED, is: isNamed, watched: false, size: 1, wants: (item) => item.tells, letters: false, chunk: null }),
  Object.freeze({ kind: Kind.TYPE3, is: isType3, watched: true, size: 1, wants: (item) => item.first, letters: true, numberedByFirstUse: true, chunk: 'type3' }),
  Object.freeze({ kind: Kind.CFF_NAMED, is: isCffNamed, watched: false, size: 1, wants: (item) => item.tells, letters: false, chunk: 'cff' }),
  Object.freeze({ kind: Kind.CFF_CID, is: isCffCid, watched: true, size: 2, wants: (item) => item.tells, letters: true, chunk: 'cff' }),
  Object.freeze({ kind: Kind.TYPE1_CODED, is: isType1Coded, watched: true, size: 1, wants: (item) => item.first, letters: true, numberedByFirstUse: true, chunk: 'type1' }),
  Object.freeze({ kind: Kind.TYPE1_NAMED, is: isType1Named, watched: false, size: 1, wants: (item) => item.tells, letters: false, chunk: 'type1' }),
]);

/** `font`'s row of SHAPES by the shape of its dictionaries, or null. */
export function shapeOf(ctx, font) {
  if (!(font instanceof PDFDict)) return null;
  return SHAPES.find((row) => row.is(ctx, font)) ?? null;
}

/**
 * The dictionary that holds `font`'s descriptor, where its program is a TrueType one: its
 * descendant for a composite font; null for any other kind (the app's FontRenumbering.holderOf).
 */
export function holderOf(ctx, font, row) {
  if (!row) return null;
  if (row.kind === Kind.COMPOSITE) return descendantOf(ctx, font);
  return row.kind === Kind.SIMPLE || row.kind === Kind.NAMED ? font : null;
}

/**
 * Whether a font counts for what a page that goes first showed (`first`: it was the first to show
 * one of the font's codes) or for what it is found to tell (`tells`): a kind that numbers its
 * letters by first use (`numberedByFirstUse` of its row: LibreOffice's) goes by the first, any
 * other font by the second (the app's FontRenumbering.byFirstUse, 4.2.0). Read by fonts.js, which
 * counts the fonts whose staying pages show a code in a way no viewer copies out as typed.
 */
export function byFirstUse(ctx, font, first, tells) {
  return shapeOf(ctx, font)?.numberedByFirstUse ? first : tells;
}
