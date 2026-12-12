// The steps of renumber.js for the fonts of a Type 1 program (/FontFile): LibreOffice's, which are
// OpenType fonts with PostScript outlines, and cairo's copies of those (TYPE1_CODED: no /Encoding,
// the codes change, as a one-byte TrueType font's do) and cairo's of Type 1 fonts (TYPE1_NAMED: a
// Latin /Encoding, the codes stay, as a named TrueType font's do). The app's FontRenumbering.kt,
// 4.2.0 (prepareType1Coded, prepareType1Named, verifiedType1), on type1-reordering.js, which reads a
// program, plans the order of its glyphs and writes it again.
//
// Loaded by renumber.js with import() only when a font of one of these kinds has come so far (see
// kinds.js's `chunk` and renumber.js's loadChunk), so a PDF whose redacted pages show none never
// fetches this file or type1-reordering.js. The app has PDFBox read each new font as it read the
// old one; here the new program is read back by type1-reordering.js's own holds (every outline byte
// for byte, the subroutines, the encoding and everything else of the program) and read again below
// for the name and glyph of each code that stays, and the dictionaries are read as the old ones
// were (renumber.js's dictionaryReading).
import * as type1 from './type1-reordering.js';
import * as reordering from './reordering.js';
import { Kind, descriptorOf, integer } from './kinds.js';
import {
  N, get, PDFArray, PDFStream, PDFNumber, streamBytes,
} from './objects.js';
import { mapLetters } from './fonts.js';
import {
  latin1, latin1Bytes, written, sameBytes, sorted, lengthOf, numbers, streamLike, liveCodes, keptEntries, pdfjsSpace, byCode,
  tagsOf, retagged, withLetters, dictionaryReading, codeAgrees, latinNamesOf,
} from './renumber.js';

const NOTDEF = '.notdef';

/**
 * The advance width the Type 1 program `source` gives the glyph at `place` (its charstring's hsbw
 * or sbw, which is where it says it, first); null where it isn't read so. What PDFBox sizes a space
 * by where the dictionaries give none (getWidthFromFont, before any scaling, which changes no sign).
 */
function advanceOf(source, place) {
  const glyph = source.font.glyphs[place];
  const code = glyph && type1.outline(source.font, glyph.data, glyph.length);
  if (!code) return null;
  const stack = [];
  for (let at = 0; at < code.length;) {
    const b = code[at];
    if (b >= 32) {
      let value;
      let length;
      if (b <= 246) {
        value = b - 139;
        length = 1;
      } else if (b <= 250) {
        value = (b - 247) * 256 + code[at + 1] + 108;
        length = 2;
      } else if (b <= 254) {
        value = -(b - 251) * 256 - code[at + 1] - 108;
        length = 2;
      } else {
        value = (code[at + 1] << 24) | (code[at + 2] << 16) | (code[at + 3] << 8) | code[at + 4];
        length = 5;
      }
      if (at + length > code.length) return null;
      stack.push(value);
      at += length;
      continue;
    }
    if (b === 13) return stack.length === 2 ? stack[1] : null;
    if (b === 12 && code[at + 1] === 7) return stack.length === 4 ? stack[2] : null;
    return null;
  }
  return null;
}

/**
 * What the font `font`'s program and descriptor have in common for both kinds, or null where it isn't
 * as they need: the descriptor and its program, which only this font uses, whole in the file, with
 * its box and its /Length1 and /Length2; the tag before the name, if any (the program may not hold
 * it); the program read. { descriptor, file, named, oldTag, source }.
 */
function programOf(ctx, font, users) {
  const descriptor = descriptorOf(font, 'FontFile');
  if (!descriptor) return null;
  const file = get(descriptor, 'FontFile');
  if (users.get(descriptor) !== 1 || users.get(file) !== 1) return null;
  if (file.dict.has(N('F')) || !(get(descriptor, 'FontBBox') instanceof PDFArray)) return null;
  const length1 = integer(get(file.dict, 'Length1'));
  const length2 = integer(get(file.dict, 'Length2'));
  if (length1 === null || length2 === null) return null;
  const named = [[font, 'BaseFont'], [descriptor, 'FontName']];
  const tags = tagsOf(named);
  if (tags.size > 1) return null;
  const [oldTag = null] = tags;
  const source = type1.read(streamBytes(file), length1, length2, oldTag);
  return source ? { descriptor, file, named, oldTag, source } : null;
}

/** The new program as a stream of `file`'s kind, its three lengths set. */
function programStream(ctx, file, written3) {
  const stream = streamLike(ctx, file, written3.program);
  stream.dict.set(N('Length1'), PDFNumber.of(written3.length1));
  stream.dict.set(N('Length2'), PDFNumber.of(written3.length2));
  stream.dict.set(N('Length3'), PDFNumber.of(written3.length3));
  return stream;
}

// ---- Numbered by first use ----

/**
 * `item`'s font, a Type 1 font as LibreOffice writes one (and cairo's copies of those), written
 * again in memory as a one-byte TrueType font is: each code that stays gets a new code by what it
 * stands for (its letters, its width, its glyph's name), the glyphs come in the order of those
 * codes, the program is made anew and the tag comes from it; /Widths, /LastChar and /ToUnicode are
 * written for the new codes. Null where it isn't understood beyond doubt: the program is read and
 * numbered by first use, each code that stays has a letter in the map and a glyph by the
 * program's own encoding, the numbers can be given as asked (with `pinned`, see renumber.js), and
 * what pdf.js sizes a space by is the same width afterwards (pdfjsSpace).
 */
async function prepareCoded(ctx, item, row, users, pinned, check) {
  const { font } = item;
  // A pinned code must be one the pages that stay show.
  if (pinned >= 0 && !item.kept.has(pinned)) return null;
  const found = programOf(ctx, font, users);
  if (!found) return null;
  const { descriptor, file, named, oldTag, source } = found;
  const map = get(font, 'ToUnicode');
  if (!(map instanceof PDFStream) || map.dict.has(N('UseCMap'))) return null;
  const text = latin1(streamBytes(map));
  const letters = mapLetters(text, 2);
  if (!letters) return null;
  const last = integer(get(font, 'LastChar'));
  const widths = numbers(ctx, get(font, 'Widths'));
  const live = liveCodes(item, true);
  if (last === null || !widths || widths.length !== last + 1 || lengthOf(live) > last + 1) return null;
  // A code the map gives no letter would copy out by its own number, which changes.
  for (const code of live) if (!letters.has(code)) return null;
  await check();
  const ordering = await type1.planCoded(source, live, pinned, check, (code) => [latin1Bytes(letters.get(code)), written(widths[code])]);
  if (!ordering) return null;
  const newProgram = type1.write(source, ordering);
  if (!newProgram || !type1.holds(source, ordering, newProgram)) return null;
  const newCodes = ordering.codes;
  if (!newCodes) return null;
  let most = 0;
  for (const code of newCodes) if (code > most) most = code;
  const newWidths = new Array(most + 1).fill(null);
  newWidths[0] = widths[0];
  const newLetters = new Map();
  for (const code of live) {
    const to = newCodes[code];
    newWidths[to] = widths[code];
    newLetters.set(to, letters.get(code));
  }
  if (newWidths.some((width) => width === null)) return null;
  // What pdf.js sizes a space by, from the widths and the map as they are and as they will be.
  if (pdfjsSpace(0, widths, letters) !== pdfjsSpace(0, newWidths, byCode(newLetters))) return null;
  const entries = [[font, 'LastChar', PDFNumber.of(most)], [font, 'Widths', ctx.obj(newWidths)]];
  const newText = withLetters(text, 2, newLetters);
  if (newText === null) return null;
  entries.push([font, 'ToUnicode', streamLike(ctx, map, latin1Bytes(newText))]);
  if (oldTag !== null) retagged(entries, named, oldTag, reordering.tag(newProgram.program));
  entries.push([descriptor, 'FontFile', programStream(ctx, file, newProgram)]);
  // The lists of every glyph the program has, by name: no viewer needs one.
  entries.push([descriptor, 'CharSet', null], [descriptor, 'CIDSet', null]);
  return { font, row, descendant: null, descriptor, codes: newCodes, size: 1, entries, work: { source, ordering, newProgram } };
}

// ---- Named by a Latin encoding ----

/**
 * `item`'s font, a Type 1 font of a Type 1 program as cairo writes it (a Latin /Encoding, the
 * program's own encoding listing the codes it uses), written again in memory: its codes stay; its
 * program is made anew with the glyphs the codes that stay lead to in the order of their names, its
 * /ToUnicode map, /FirstChar, /LastChar and /Widths are written for those codes alone, the tag from
 * the new program. Null where it isn't understood beyond doubt: each code that stays must lead, by
 * the name its /Encoding gives it, to the glyph of that name that the program's own encoding gives
 * that code too, and to no glyph another does; the program must be read and its glyphs understood;
 * and what pdf.js sizes a space by must be the same width afterwards (keptEntries).
 */
async function prepareNamed(ctx, item, row, users, pinned, check) {
  if (pinned >= 0) return null;
  const { font } = item;
  const found = programOf(ctx, font, users);
  if (!found) return null;
  const { descriptor, file, named, oldTag, source } = found;
  const nameFor = latinNamesOf(font);
  const live = liveCodes(item, false);
  const names = new Map();
  for (const code of live) {
    if (code < 1 || code > 255) return null;
    const name = nameFor(code);
    if (name === null || name === NOTDEF) return null;
    names.set(code, name);
  }
  await check();
  const ordering = await type1.planNamed(source, names, check);
  if (!ordering) return null;
  const newProgram = type1.write(source, ordering);
  if (!newProgram || !type1.holds(source, ordering, newProgram)) return null;
  const kept = keptEntries(ctx, font, live);
  if (!kept) return null;
  const { entries } = kept;
  if (oldTag !== null) retagged(entries, named, oldTag, reordering.tag(newProgram.program));
  entries.push([descriptor, 'FontFile', programStream(ctx, file, newProgram)]);
  // The lists of every glyph the program has, by name: no viewer needs one.
  entries.push([descriptor, 'CharSet', null], [descriptor, 'CIDSet', null]);
  return { font, row, descendant: null, descriptor, codes: null, size: 1, entries, work: { source, ordering, newProgram } };
}

// ---- Checking ----

/**
 * Whether the Type 1 font that `plan` makes reads as the font as it is: its dictionaries
 * (renumber.js's dictionaryReading: the space, the box, fixed pitch or not) and, for each code the
 * pages that stay show, at its new code, the glyph the program's own encoding gives it named as it
 * was, as wide, copying out as the same letters, and drawn with an outline that is the old one's
 * byte for byte, the new program read again and giving the new code that glyph.
 */
async function verified(ctx, plan, item, check) {
  const { source, ordering, newProgram } = plan.work;
  const again = type1.read(newProgram.program, newProgram.length1, newProgram.length2);
  if (!again || again.count !== ordering.order.length) return false;
  // The glyph code 32 leads to: by the program's own encoding, or, named, the one called space (.notdef where there is none).
  const coded = plan.row.kind === Kind.TYPE1_CODED;
  const spaceOf = (program) => program.placeOf((coded ? program.ownName(32) : 'space') ?? NOTDEF);
  const reading = dictionaryReading(ctx, plan, item, () => {
    const old = spaceOf(source);
    const now = spaceOf(again);
    return old < 0 || now < 0 ? null : [advanceOf(source, old), advanceOf(again, now)];
  });
  if (!reading) return false;
  const nameFor = coded ? null : latinNamesOf(plan.font);
  let count = 0;
  for (const code of sorted(item.kept)) {
    if (++count % 64 === 0) await check();
    const to = plan.codes ? (code < plan.codes.length ? plan.codes[code] : -1) : code;
    if (to < 0) return false;
    const name = source.ownName(code);
    if (name === null || name === NOTDEF || again.ownName(to) !== name) return false;
    if (nameFor && nameFor(code) !== name) return false;
    if (!codeAgrees(reading, plan.row, code, to)) return false;
    const old = source.placeOf(name);
    const now = again.placeOf(name);
    if (old < 0 || now < 0 || source.ownGlyph(code) !== old || again.ownGlyph(to) !== now || ordering.order[now] !== old) return false;
    if (!sameBytes(source.outline(old), again.outline(now))) return false;
  }
  return true;
}

/** The ways of the kinds of this module, by kind (renumber.js's loadChunk). */
export const WAYS = {
  [Kind.TYPE1_CODED]: { prepare: prepareCoded, verified },
  [Kind.TYPE1_NAMED]: { prepare: prepareNamed, verified },
};
