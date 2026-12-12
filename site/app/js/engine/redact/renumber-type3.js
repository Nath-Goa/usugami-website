// The steps of renumber.js for LibreOffice's Type 3 font of pictures (colour emoji from a bitmap
// font): one byte a code, a glyph that is a picture each. The app's FontRenumbering.kt, 4.2.0
// (prepareType3, verifiedType3, Pictures, readProcedure, sameProcedure). Codes, /Differences,
// /CharProcs, the resources the procedures name their pictures by, /Widths, /ToUnicode and the
// strings of the pages that stay are written again, the procedures as new streams whose pictures
// have names of their own (I and sixteen digits of the picture's key), the pictures as they were.
//
// Loaded by renumber.js with import() only when a font of this kind has come so far (see kinds.js's
// `chunk` and renumber.js's loadChunk), so a PDF whose redacted pages show no such font never
// fetches this file. The app has PDFBox read each new font as it read the old one; here the new
// font's own dictionaries are read as the old one's were (renumber.js's dictionaryReading) and
// each procedure of a code that stays is read again token by token against the old one's, its
// pictures found by their names in the new resources and keyed again (verified).
import * as reordering from './reordering.js';
import { read as readTokens } from './tokens.js';
import { Name } from './content.js';
import { Sha256 } from './sha256.js';
import { Kind, integer } from './kinds.js';
import {
  N, get, getDict, resolve, nameOf, streamBytes, PDFDict, PDFArray, PDFName, PDFNumber, PDFStream, PDFRawStream,
} from './objects.js';
import { mapLetters, differencesOf } from './fonts.js';
import {
  latin1, latin1Bytes, written, sorted, numbers, streamLike, liveCodes, plain,
  tagsOf, retagged, withLetters, asItWouldBe, dictionaryReading, codeAgrees,
} from './renumber.js';

/** The entries of a picture a Type 3 glyph draws, and of its mask, that LibreOffice writes: another may differ between two pictures without being part of them. */
const PICTURE_ENTRIES = new Set(['Type', 'Subtype', 'Width', 'Height', 'BitsPerComponent', 'Filter', 'ColorSpace', 'SMask', 'Length', 'Decode']);

/** LibreOffice names a glyph of a Type 3 font after its number in the font it came from. */
const GLYPH_NAME = /^gid[0-9]{1,9}$/;

/** How many bytes of a picture are hashed between two ticks. */
const HASH_BLOCK = 2 ** 18;

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** A name or a number as text that says which; null for anything else. */
function scalar(value) {
  if (value instanceof PDFName) return `/${nameOf(value)}`;
  if (value instanceof PDFNumber) return Number.isInteger(value.asNumber()) ? `i${value.asNumber()}` : `f${value.asNumber()}`;
  return null;
}

/**
 * The key of each picture: a SHA-256 of its entries (sorted by name, but for /Length) and its bytes
 * as written, with its mask's key; null where it has an entry that isn't one of PICTURE_ENTRIES,
 * that isn't a name, a number or a list of them (but a mask), or a mask of its own on a mask. The
 * same pictures have the same key whatever object they are. `check` is awaited before each picture
 * and between the blocks of a large one.
 */
class Pictures {
  constructor(ctx, check) {
    this.ctx = ctx;
    this.check = check;
    this.keys = new Map();
  }

  async key(image) {
    if (this.keys.has(image)) return this.keys.get(image);
    await this.check();
    const key = await this.compute(image, false);
    this.keys.set(image, key);
    return key;
  }

  async compute(image, mask) {
    if (!(image instanceof PDFRawStream)) return null;
    const { dict } = image;
    const names = dict.entries().map(([key]) => nameOf(key));
    const subtype = get(dict, 'Subtype');
    if (!(subtype instanceof PDFName) || nameOf(subtype) !== 'Image') return null;
    if (names.some((name) => !PICTURE_ENTRIES.has(name))) return null;
    const digest = new Sha256();
    for (const name of [...names].sort()) {
      if (name === 'Length') continue;
      digest.update(latin1Bytes(`/${name} `));
      const value = get(dict, name);
      let text;
      if (value instanceof PDFStream) {
        if (name !== 'SMask' || mask) return null;
        const inner = await this.compute(value, true);
        if (inner === null) return null;
        text = `S${inner}`;
      } else if (value instanceof PDFArray) {
        const parts = [];
        for (let i = 0; i < value.size(); i++) {
          const part = scalar(resolve(this.ctx, value.get(i)));
          if (part === null) return null;
          parts.push(part);
        }
        text = `[${parts.join(' ')}]`;
      } else {
        text = scalar(value);
        if (text === null) return null;
      }
      digest.update(latin1Bytes(text));
      digest.update(Uint8Array.of(0x20));
    }
    const bytes = image.contents;
    for (let at = 0; at < bytes.length; at += HASH_BLOCK) {
      if (at > 0) await this.check();
      digest.update(bytes, at, Math.min(bytes.length, at + HASH_BLOCK));
    }
    return hex(digest.digest());
  }
}

/** The key of the picture `name` names among `images`; null where it names none, or not plainly (a name written with an escape is left alone). */
async function pictureNamed(name, images, pictures) {
  const text = name.name;
  if (!text.length || /[^\x21-\x7E]|#/.test(text) || name.to - name.from !== text.length + 1) return null;
  const image = resolve(pictures.ctx, images.get(N(text)));
  return image instanceof PDFStream ? pictures.key(image) : null;
}

const doubleBits = new DataView(new ArrayBuffer(8));

/**
 * `bytes` as LibreOffice writes the procedure of a glyph of pictures: d0 or d1, then q, Q, cm and
 * Do, each Do naming a picture of `images`; null where it is anything else. { bytes, digest (of its
 * tokens, each picture's name replaced by the picture's key), pictures ([name token, key] of each
 * name met) }.
 */
async function readProcedure(bytes, images, pictures) {
  const ops = readTokens(bytes);
  if (!ops.length || (ops[0].op !== 'd0' && ops[0].op !== 'd1')) return null;
  const digest = new Sha256();
  const named = [];
  const numbersOnly = (args) => args.every((arg) => typeof arg === 'number');
  for (let i = 0; i < ops.length; i++) {
    const { op, args } = ops[i];
    let sound;
    if (op === 'd0') sound = i === 0 && args.length === 2 && numbersOnly(args);
    else if (op === 'd1') sound = i === 0 && args.length === 6 && numbersOnly(args);
    else if (op === 'q' || op === 'Q') sound = args.length === 0;
    else if (op === 'cm') sound = args.length === 6 && numbersOnly(args);
    else if (op === 'Do') sound = args.length === 1 && args[0] instanceof Name;
    else sound = false;
    if (!sound) return null;
    digest.update(latin1Bytes(op));
    digest.update(Uint8Array.of(0));
    for (const arg of args) {
      if (typeof arg === 'number') {
        doubleBits.setFloat64(0, arg);
        digest.update(new Uint8Array(doubleBits.buffer.slice(0)));
      } else {
        const key = await pictureNamed(arg, images, pictures);
        if (key === null) return null;
        named.push([arg, key]);
        digest.update(latin1Bytes(key));
      }
    }
  }
  return { bytes, digest: digest.digest(), pictures: named };
}

/** The new name of the picture whose key is `key`. */
const newName = (key) => `I${key.slice(0, 16)}`;

/**
 * `item`'s font, a Type 3 font of pictures as LibreOffice writes it, written again in memory with
 * its codes in the order of what each stands for: its letters, its width, its glyph (the procedure
 * read with each picture by its key) and the glyph's name, all of which are the same whatever order
 * the document first showed them in. Null where it isn't of the shape beyond doubt: a descriptor
 * of its own; /Encoding with /Differences and nothing else, each live code naming a glyph "gid" and
 * digits that /CharProcs has; resources of its own with only pictures and /ProcSet; each live
 * procedure d0 or d1, then q, Q, cm and Do of such pictures (each with its mask, and entries from
 * PICTURE_ENTRIES alone); a map entry for each live code; none of the pages that stay showing code 0.
 *
 * New objects only: the procedures are new streams in which each picture has a name of its own, "I"
 * and sixteen digits of its key (the names it had were numbered by first use), in new dictionaries
 * for /CharProcs, /Resources and /Encoding; the pictures stay as they are.
 */
async function prepare(ctx, item, row, users, pinned, check) {
  if (pinned >= 0) return null;
  const { font } = item;
  const descriptor = getDict(font, 'FontDescriptor');
  if (!descriptor || users.get(descriptor) !== 1) return null;
  const last = integer(get(font, 'LastChar'));
  const widths = numbers(ctx, get(font, 'Widths'));
  const live = liveCodes(item, true);
  if (last === null || !widths || !live.length || live[0] === 0 || widths.length !== last + 1 || live[live.length - 1] > last) return null;
  const map = get(font, 'ToUnicode');
  if (!(map instanceof PDFStream) || map.dict.has(N('UseCMap'))) return null;
  const text = latin1(streamBytes(map));
  const letters = mapLetters(text, 2);
  if (!letters) return null;
  const encoding = getDict(font, 'Encoding');
  if (!encoding || encoding.entries().some(([key]) => !['Type', 'Differences'].includes(nameOf(key)))) return null;
  const names = differencesOf(ctx, encoding);
  const procs = getDict(font, 'CharProcs');
  const resources = getDict(font, 'Resources');
  if (!names || !procs || !resources || resources.entries().some(([key]) => !['XObject', 'ProcSet'].includes(nameOf(key)))) return null;
  const images = getDict(resources, 'XObject');
  if (!images) return null;
  const pictures = new Pictures(ctx, check);

  const glyphs = new Map();
  const records = [];
  const glyphOf = [];
  const numbered = [];
  for (const code of live) {
    const name = names.get(code);
    if (!name) return null;
    const text3 = nameOf(name);
    if (!GLYPH_NAME.test(text3)) return null;
    numbered.push(Number(text3.slice(3)));
    let glyph = glyphs.get(text3);
    if (!glyph) {
      const proc = get(procs, text3);
      if (!(proc instanceof PDFStream) || !plain(ctx, proc)) return null;
      const read = await readProcedure(streamBytes(proc), images, pictures);
      if (!read) return null;
      glyph = { name: text3, proc, read };
      glyphs.set(text3, glyph);
    }
    const letter = letters.get(code);
    if (letter === undefined) return null;
    records.push([latin1Bytes(letter), written(widths[code]), glyph.read.digest, latin1Bytes(text3)]);
    glyphOf.push(glyph);
  }
  // Names that only count up are the order itself.
  if (reordering.ordinal(numbered, last + 1)) return null;
  const places = reordering.places(records);
  let most = -1;
  for (const place of places) if (place > most) most = place;
  const count = most + 2;
  if (count > 256) return null;
  const newCodes = new Int32Array(256).fill(-1);
  const byNew = new Array(count).fill(null);
  const newWidths = new Array(count).fill(null);
  newWidths[0] = widths[0];
  const newLetters = new Map();
  live.forEach((code, i) => {
    const to = places[i] + 1;
    newCodes[code] = to;
    if (byNew[to] === null) {
      byNew[to] = glyphOf[i];
      newWidths[to] = widths[code];
    }
    newLetters.set(to, letters.get(code));
  });
  // Each picture a name of its own, from its key; two keys alike in those digits are too few for a name.
  const short = new Map();
  const shown = new Map();
  for (const glyph of new Set(byNew.filter((g) => g !== null))) {
    for (const [token, key] of glyph.read.pictures) {
      const name = newName(key);
      if (short.has(name) && short.get(name) !== key) return null;
      short.set(name, key);
      shown.set(name, images.get(N(token.name)));
    }
  }
  const newImages = PDFDict.withContext(ctx);
  for (const name of [...shown.keys()].sort()) {
    const image = shown.get(name);
    if (image === undefined) return null;
    newImages.set(N(name), image);
  }
  const newResources = PDFDict.withContext(ctx);
  newResources.set(N('XObject'), newImages);
  if (resources.has(N('ProcSet'))) newResources.set(N('ProcSet'), resources.get(N('ProcSet')));
  const newProcs = PDFDict.withContext(ctx);
  const tagged = [];
  for (let to = 1; to < count; to++) {
    const glyph = byNew[to];
    if (!glyph) return null;
    if (newProcs.has(N(glyph.name))) continue;
    const renamed = new Map(glyph.read.pictures.map(([token, key]) => [token.name, newName(key)]));
    const edits = glyph.read.pictures.map(([token, key]) => ({ from: token.from, to: token.to, bytes: latin1Bytes(`/${newName(key)}`) }));
    const bytes = renamedProcedure(glyph.read.bytes, edits);
    if (!bytes || !(await sameButNames(glyph.read.bytes, bytes, renamed))) return null;
    newProcs.set(N(glyph.name), streamLike(ctx, glyph.proc, bytes));
    tagged.push(latin1Bytes(glyph.name), bytes);
  }
  // In the order of their names, as the app keeps them (a TreeMap): the tag is the same as its.
  for (const name of [...shown.keys()].sort()) tagged.push(latin1Bytes(name));
  const differences = [PDFNumber.of(1)];
  for (let to = 1; to < count; to++) differences.push(PDFName.of(byNew[to].name));
  const newEncoding = PDFDict.withContext(ctx);
  if (encoding.has(N('Type'))) newEncoding.set(N('Type'), encoding.get(N('Type')));
  newEncoding.set(N('Differences'), ctx.obj(differences));
  const entries = [
    [font, 'Encoding', newEncoding], [font, 'CharProcs', newProcs], [font, 'Resources', newResources],
    [font, 'LastChar', PDFNumber.of(count - 1)], [font, 'Widths', ctx.obj(newWidths)],
  ];
  const newText = withLetters(text, 2, newLetters);
  if (newText === null) return null;
  entries.push([font, 'ToUnicode', streamLike(ctx, map, latin1Bytes(newText))]);
  // The tag before the name: from the new procedures, as it may tell the order.
  const named = [...(get(font, 'BaseFont') instanceof PDFName ? [[font, 'BaseFont']] : []), [descriptor, 'FontName']];
  const tags = tagsOf(named);
  if (tags.size > 1) return null;
  if (tags.size === 1) {
    const [old] = tags;
    const all = new Uint8Array(tagged.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of tagged) {
      all.set(part, at);
      at += part.length;
    }
    retagged(entries, named, old, reordering.tag(all));
  }
  // The lists of every glyph by name: no viewer needs one.
  entries.push([descriptor, 'CharSet', null], [descriptor, 'CIDSet', null]);
  return { font, row, descendant: null, descriptor, codes: newCodes, size: 1, entries, work: { pictures, count } };
}

/** `old` with each of `edits` (rising, from where it starts to where it ends) in place of the name it is, as it is given; null where they overlap or run past its end. */
function renamedProcedure(old, edits) {
  const parts = [];
  let copied = 0;
  for (const edit of [...edits].sort((a, b) => a.from - b.from)) {
    if (edit.from < copied || edit.to > old.length) return null;
    parts.push(old.subarray(copied, edit.from), edit.bytes);
    copied = edit.to;
  }
  parts.push(old.subarray(copied));
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Whether `fresh` reads as `old` does: the same operators with the same operands, but each name `renamed` gives another (a Map name → name) is that other. */
async function sameButNames(old, fresh, renamed) {
  const before = readTokens(old);
  const after = readTokens(fresh);
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    if (before[i].op !== after[i].op || before[i].args.length !== after[i].args.length) return false;
    for (let k = 0; k < before[i].args.length; k++) {
      const x = before[i].args[k];
      const y = after[i].args[k];
      if (x instanceof Name) {
        if (!(y instanceof Name) || (renamed.has(x.name) ? renamed.get(x.name) !== y.name : x.name !== y.name)) return false;
      } else if (typeof x !== 'number' || x !== y) {
        return false;
      }
    }
  }
  return true;
}

/** Whether `fresh` reads as `old` token for token, each picture of `old` named by one of `fresh` that leads to a picture of its key. */
async function sameProcedure(old, fresh, oldImages, newImages, pictures) {
  const before = readTokens(old);
  const after = readTokens(fresh);
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    if (before[i].op !== after[i].op || before[i].args.length !== after[i].args.length) return false;
    for (let k = 0; k < before[i].args.length; k++) {
      const x = before[i].args[k];
      const y = after[i].args[k];
      if (x instanceof Name) {
        if (before[i].op !== 'Do' || !(y instanceof Name)) return false;
        const key = await pictureNamed(x, oldImages, pictures);
        if (key === null || key !== (await pictureNamed(y, newImages, pictures)) || y.name !== newName(key)) return false;
      } else if (typeof x !== 'number' || x !== y) {
        return false;
      }
    }
  }
  return true;
}

/** The procedure the code `code` of the font `font` (a Type 3 one) draws, a stream; null where it has none. */
function procedureOf(ctx, font, names, code) {
  const name = names.get(code);
  const proc = name ? get(getDict(font, 'CharProcs'), nameOf(name)) : undefined;
  return proc instanceof PDFStream ? proc : null;
}

/**
 * Whether the Type 3 font that `plan` makes reads as the font as it is: its dictionaries
 * (renumber.js's dictionaryReading: the space, the box, fixed pitch or not) and, for each code the
 * pages that stay show, at its new code, as wide, copying out as the same letters, with a
 * procedure that reads token for token as the old one (so with the same width and box), each
 * picture by a name that leads to a picture of the old one's key.
 */
async function verified(ctx, plan, item, check) {
  const { font } = plan;
  const { after } = asItWouldBe(ctx, plan);
  const oldNames = differencesOf(ctx, getDict(font, 'Encoding'));
  const newNames = differencesOf(ctx, getDict(after, 'Encoding'));
  if (!oldNames || !newNames) return false;
  // The width of the procedure code 32 is (0 for none), which is what PDFBox sizes a space by where the dictionaries give none.
  const advance = (proc) => {
    if (!proc) return 0;
    const first = readTokens(streamBytes(proc))[0];
    return first && (first.op === 'd0' || first.op === 'd1') && typeof first.args[0] === 'number' ? first.args[0] : null;
  };
  const reading = dictionaryReading(ctx, plan, item, () => {
    const old = advance(procedureOf(ctx, font, oldNames, 32));
    const now = advance(procedureOf(ctx, after, newNames, 32));
    return old === null || now === null ? null : [old, now];
  });
  if (!reading) return false;
  const oldImages = getDict(getDict(font, 'Resources'), 'XObject');
  const newImages = getDict(getDict(after, 'Resources'), 'XObject');
  if (!oldImages || !newImages) return false;
  const { pictures } = plan.work;
  for (const code of sorted(item.kept)) {
    await check();
    const to = code < plan.codes.length ? plan.codes[code] : -1;
    if (to < 0 || !codeAgrees(reading, plan.row, code, to)) return false;
    const oldProc = procedureOf(ctx, font, oldNames, code);
    const newProc = procedureOf(ctx, after, newNames, to);
    if (!oldProc || !newProc) return false;
    if (!(await sameProcedure(streamBytes(oldProc), streamBytes(newProc), oldImages, newImages, pictures))) return false;
  }
  return true;
}

/** The ways of the kind of this module (renumber.js's loadChunk). */
export const WAYS = {
  [Kind.TYPE3]: { prepare, verified },
};
