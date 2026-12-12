// The steps of renumber.js for the fonts of a CFF program, cairo's: the Type 0 font keyed by CID
// (CFF_CID: the codes change, as a composite TrueType font's do) and the Type 1 font keyed by name
// (CFF_NAMED: the codes stay, as a named TrueType font's do). The app's FontRenumbering.kt,
// 4.2.0 (prepareCffCid, prepareCffNamed, verifiedCffCid, verifiedCffNamed), on cff-reordering.js,
// which reads a program, plans the order of its glyphs and writes it again.
//
// Loaded by renumber.js with import() only when a font of one of these kinds has come so far (see
// kinds.js's `chunk` and renumber.js's loadChunk), so a PDF whose redacted pages show none never
// fetches this file or cff-reordering.js. The app has PDFBox read each new font as it read the old
// one; here the new program is read back by cff-reordering.js's own holds (outline, name or CID,
// private dictionary and subroutines of every glyph, byte for byte) and read again below for the
// glyph and the code of each code that stays, and the dictionaries are read as the old ones were
// (renumber.js's dictionaryReading).
import * as cff from './cff-reordering.js';
import { dict } from './cff-reordering.js';
import * as reordering from './reordering.js';
import { Kind, descriptorOf, descendantOf } from './kinds.js';
import {
  N, get, PDFArray, PDFStream, PDFNumber, streamBytes,
} from './objects.js';
import { mapLetters } from './fonts.js';
import {
  cidWidths, latin1, latin1Bytes, written, sorted, lengthOf, streamLike, liveCodes, keptEntries,
  tagsOf, retagged, withLetters, dictionaryReading, codeAgrees, latinNamesOf,
} from './renumber.js';

/**
 * The advance width the CFF program `source` gives glyph `gid` (Type 2: the first operand of the
 * first operator that clears the stack, if it has the one that is the width's more than it needs,
 * plus the private dictionary's nominalWidthX; else its defaultWidthX); null where it isn't read
 * so (a first operator that calls a subroutine, say). What PDFBox sizes a space by where the
 * dictionaries give none (getWidthFromFont, before any scaling, which changes no sign).
 */
function advanceOf(source, gid) {
  const entries = dict(source.bytes, source.privateAt, source.privateAt + source.privateSize);
  if (!entries) return null;
  const setting = (op) => entries.find((e) => e.op === op)?.numbers[0]?.value ?? 0;
  const code = source.outline(gid);
  let arguments_ = 0;
  let first = 0;
  for (let at = 0; at < code.length;) {
    const b = code[at];
    if (b >= 32 || b === 28) {
      let value;
      let length;
      if (b === 28) {
        value = (((code[at + 1] << 8) | code[at + 2]) << 16) >> 16;
        length = 3;
      } else if (b <= 246) {
        value = b - 139;
        length = 1;
      } else if (b <= 250) {
        value = (b - 247) * 256 + code[at + 1] + 108;
        length = 2;
      } else if (b <= 254) {
        value = -(b - 251) * 256 - code[at + 1] - 108;
        length = 2;
      } else {
        value = ((code[at + 1] << 24) | (code[at + 2] << 16) | (code[at + 3] << 8) | code[at + 4]) / 65536;
        length = 5;
      }
      if (at + length > code.length) return null;
      if (arguments_ === 0) first = value;
      arguments_++;
      at += length;
      continue;
    }
    let width;
    switch (b) {
      // Stems, and the masks that stand for stems: a width is the odd one out.
      case 1: case 3: case 18: case 23: case 19: case 20: width = arguments_ % 2 === 1; break;
      case 21: width = arguments_ > 2; break;
      case 22: case 4: width = arguments_ > 1; break;
      case 14: width = arguments_ === 1 || arguments_ === 5; break;
      default: return null;
    }
    return width ? setting(21) + first : setting(20);
  }
  return null;
}

// ---- Keyed by name ----

/**
 * `item`'s font, a Type 1 font of a CFF program keyed by name as cairo writes it, written again in
 * memory: its codes stay; its program is made anew with the glyphs the codes that stay lead to in
 * the order of those codes, its /ToUnicode map, /FirstChar, /LastChar and /Widths are written for
 * those codes alone, the tag from the new program. Null where it isn't understood beyond doubt:
 * each code that stays must lead, by the name its /Encoding gives it, to a glyph the program's own
 * encoding gives that code too, and to no glyph another does; the program must be read and its
 * glyphs understood (cff-reordering.js's read and planNamed); and what pdf.js sizes a space by must
 * be the same width afterwards (keptEntries).
 */
async function prepareNamed(ctx, item, row, users, pinned, check) {
  if (pinned >= 0) return null;
  const { font } = item;
  const descriptor = descriptorOf(font, 'FontFile3');
  if (!descriptor) return null;
  const file = get(descriptor, 'FontFile3');
  if (users.get(descriptor) !== 1 || users.get(file) !== 1) return null;
  if (file.dict.has(N('F')) || !(get(descriptor, 'FontBBox') instanceof PDFArray)) return null;
  // The tag before the name, if any: the program may not hold it.
  const named = [[font, 'BaseFont'], [descriptor, 'FontName']];
  const tags = tagsOf(named);
  if (tags.size > 1) return null;
  const [oldTag = null] = tags;
  const source = cff.read(streamBytes(file), oldTag);
  if (!source) return null;
  const nameFor = latinNamesOf(font);
  const live = liveCodes(item, false);
  const glyphOf = new Map();
  for (const code of live) {
    if (code < 1 || code > 255) return null;
    const name = nameFor(code);
    if (name === null || name === '.notdef') return null;
    const glyphs = source.glyphsNamed(name);
    if (glyphs.length !== 1) return null;
    glyphOf.set(code, glyphs[0]);
  }
  await check();
  const ordering = await cff.planNamed(source, glyphOf, check);
  if (!ordering) return null;
  const newProgram = cff.write(source, ordering);
  if (!newProgram || !cff.holds(source, ordering, newProgram)) return null;
  const kept = keptEntries(ctx, font, live);
  if (!kept) return null;
  const { entries } = kept;
  if (oldTag !== null) retagged(entries, named, oldTag, reordering.tag(newProgram));
  // The program stays what it was (/Subtype /Type1C); no /Length1 for it.
  entries.push([descriptor, 'FontFile3', streamLike(ctx, file, newProgram)]);
  // The lists of every glyph the program has, by name: no viewer needs one.
  entries.push([descriptor, 'CharSet', null], [descriptor, 'CIDSet', null]);
  return { font, row, descendant: null, descriptor, codes: null, size: 1, entries, work: { source, ordering, newProgram, oldTag } };
}

/**
 * Whether the CFF font keyed by name that `plan` makes reads as the font as it is: its dictionaries
 * (renumber.js's dictionaryReading: the space, the box, fixed pitch or not) and, for each code the
 * pages that stay show, the code named alike by the font's encoding, as wide, copying out as the
 * same letters, and drawn with a glyph of that name whose outline is the old one's, the new program
 * read again and its own encoding giving the code that glyph.
 */
async function verifiedNamed(ctx, plan, item, check) {
  const { source, ordering, newProgram } = plan.work;
  const again = cff.read(newProgram);
  if (!again || again.cidKeyed || again.count !== ordering.order.length) return false;
  // The glyph named space (glyph 0 where there is none).
  const spaceGlyph = (program) => {
    const found = program.glyphsNamed('space');
    return found.length > 1 ? null : found.length ? found[0] : 0;
  };
  const reading = dictionaryReading(ctx, plan, item, () => {
    const old = spaceGlyph(source);
    const now = spaceGlyph(again);
    return old === null || now === null ? null : [advanceOf(source, old), advanceOf(again, now)];
  });
  if (!reading) return false;
  const nameFor = latinNamesOf(plan.font);
  let count = 0;
  for (const code of sorted(item.kept)) {
    if (++count % 64 === 0) await check();
    const name = nameFor(code);
    if (name === null || name === '.notdef') return false;
    if (!codeAgrees(reading, plan.row, code, code)) return false;
    const old = source.glyphsNamed(name);
    const now = again.glyphsNamed(name);
    if (old.length !== 1 || now.length !== 1 || source.ownGlyph(code) !== old[0] || again.ownGlyph(code) !== now[0]) return false;
    if (ordering.order[now[0]] !== old[0] || !sameDigest(source.digest(old[0]), again.digest(now[0]))) return false;
  }
  return true;
}

const sameDigest = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

// ---- Keyed by CID ----

/**
 * `item`'s font, a Type0 font of a CFF program keyed by CID as cairo writes it, written again in
 * memory as a composite TrueType font is: each code that stays gets a new code by what it stands
 * for (its letters, its width, its glyph's outline), the glyphs come in that order each as its CID,
 * /W and /ToUnicode are written for them, the program is made anew and the tag comes from it. Null
 * where it isn't understood beyond doubt: the program is read and its glyphs understood, each code
 * that stays has a letter in the map and is a glyph of the program, and (with `pinned`, see
 * renumber.js) the numbers can be given as asked.
 */
async function prepareCid(ctx, item, row, users, pinned, check) {
  const { font } = item;
  // A pinned code must be one the pages that stay show.
  if (pinned >= 0 && !item.kept.has(pinned)) return null;
  const descendant = descendantOf(ctx, font);
  if (!descendant) return null;
  const descriptor = descriptorOf(descendant, 'FontFile3');
  if (!descriptor) return null;
  const file = get(descriptor, 'FontFile3');
  if (users.get(descriptor) !== 1 || users.get(file) !== 1 || users.get(descendant) !== 1) return null;
  if (file.dict.has(N('F')) || !(get(descriptor, 'FontBBox') instanceof PDFArray)) return null;
  const named = [[font, 'BaseFont'], [descendant, 'BaseFont'], [descriptor, 'FontName']];
  const tags = tagsOf(named);
  if (tags.size > 1) return null;
  const [oldTag = null] = tags;
  const source = cff.read(streamBytes(file), oldTag);
  if (!source?.cidKeyed) return null;
  const map = get(font, 'ToUnicode');
  if (!(map instanceof PDFStream) || map.dict.has(N('UseCMap'))) return null;
  const text = latin1(streamBytes(map));
  const letters = mapLetters(text, 4);
  if (!letters) return null;
  const listed = cidWidths(ctx, get(descendant, 'W'));
  const missing = get(descendant, 'DW');
  if (!listed || (missing !== undefined && !(missing instanceof PDFNumber))) return null;
  const widthOf = (cid) => listed.get(cid) ?? missing ?? PDFNumber.of(1000);
  const live = liveCodes(item, true);
  if (lengthOf(live) > source.count) return null;
  for (const code of live) if (code !== 0 && !letters.has(code)) return null;
  const ordering = await cff.planCid(source, live, pinned, check, (code) => [latin1Bytes(letters.get(code)), written(widthOf(code))]);
  if (!ordering) return null;
  const newProgram = cff.write(source, ordering);
  if (!newProgram || !cff.holds(source, ordering, newProgram)) return null;
  const newCodes = ordering.codes;
  if (!newCodes) return null;
  let most = 0;
  for (const code of newCodes) if (code > most) most = code;
  const newWidths = new Array(most + 1).fill(null);
  newWidths[0] = widthOf(0);
  const newLetters = new Map();
  for (const code of live) {
    const to = newCodes[code];
    if (to > 0) newWidths[to] = widthOf(code);
    if (letters.has(code)) newLetters.set(to, letters.get(code));
  }
  if (newWidths.some((width) => width === null)) return null;
  const entries = [[descendant, 'W', ctx.obj([0, ctx.obj(newWidths)])]];
  const newText = withLetters(text, 4, newLetters);
  if (newText === null) return null;
  entries.push([font, 'ToUnicode', streamLike(ctx, map, latin1Bytes(newText))]);
  if (oldTag !== null) retagged(entries, named, oldTag, reordering.tag(newProgram));
  entries.push([descriptor, 'FontFile3', streamLike(ctx, file, newProgram)]);
  // The lists of every glyph the program has, by CID: no viewer needs one.
  entries.push([descriptor, 'CharSet', null], [descriptor, 'CIDSet', null]);
  return { font, row, descendant, descriptor, codes: newCodes, size: 2, entries, work: { source, ordering, newProgram, oldTag } };
}

/**
 * Whether the CFF font keyed by CID that `plan` makes reads as the font as it is: its dictionaries
 * (renumber.js's dictionaryReading) and, for each code the pages that stay show, at its new code,
 * as wide, copying out as the same letters, and drawn with a glyph whose outline, name and
 * private dictionary are the old one's, the new program read again and giving its glyph the CID
 * the new code is.
 */
async function verifiedCid(ctx, plan, item, check) {
  const { source, ordering, newProgram } = plan.work;
  const again = cff.read(newProgram);
  if (!again?.cidKeyed || again.count !== ordering.order.length) return false;
  // The glyph CID 32 is (glyph 0 where the program has none).
  const reading = dictionaryReading(ctx, plan, item, () => [advanceOf(source, source.count > 32 ? 32 : 0), advanceOf(again, again.count > 32 ? 32 : 0)]);
  if (!reading) return false;
  let count = 0;
  for (const code of sorted(item.kept)) {
    if (++count % 64 === 0) await check();
    const to = code < plan.codes.length ? plan.codes[code] : -1;
    if (to < 0 || to >= again.count || code >= source.count) return false;
    if (!codeAgrees(reading, plan.row, code, to)) return false;
    if (ordering.order[to] !== code || !sameDigest(source.digest(code), again.digest(to))) return false;
  }
  return true;
}

/** The ways of the kinds of this module, by kind (renumber.js's loadChunk). */
export const WAYS = {
  [Kind.CFF_NAMED]: { prepare: prepareNamed, verified: verifiedNamed },
  [Kind.CFF_CID]: { prepare: prepareCid, verified: verifiedCid },
};
