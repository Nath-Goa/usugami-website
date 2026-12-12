// The parts of numbering a font's letters again that need no PDF library, for Redact PDF (the
// app's core/FontReordering.kt, 4.2.0, ported whole; renumber.js is its FontRenumbering). The
// 4.2.0 additions: a pinned code that keeps its number (plan, newNumbers), the box of a program's
// glyphs and the edges of a font box it reaches (Glyphs.box, touched, with the head box kept
// where it is the font box), names that are only the old order (ordinal, ordinalNames), and the
// way a long loop is stopped (guarding, TICK_EVERY), which cff-reordering.js and
// type1-reordering.js share.
// LibreOffice and cairo give a font's letters their codes, and its glyphs their places in the
// program, in the order the document first shows them. A page that stays keeps its codes when a
// redacted one goes, and the codes and glyphs it still has then spell, in that order, the letters
// the redacted page showed first. So the font is written again in an order that depends only on
// what is left: each letter's record (what it copies out as, its width, its glyph) sorted
// (places), its glyphs in that order (plan), and the program written in it (write); the codes
// pages show are written again to match (recoded).
//
// What is written depends on the set of what is left, never on an old number: two documents whose
// pages that stay show the same text give the same bytes, whatever the pages that went showed. A
// glyph is known by its digest (Glyphs.digest), which leaves its number out.
//
// Only TrueType programs are read here (the CFF ones by cff-reordering.js, the Type 1 ones by
// type1-reordering.js), and only those with no table this doesn't know (a table that
// lists something for each glyph, as kern or GSUB do, would keep the old order): anything not
// fully understood gives null, and the font is then left as it is.
//
// This file reads and writes font programs with its own code (the app's FontForgetting parts it
// needs are ported below, not taken from fonts.js): renumber.js checks what it writes with the
// readers of fonts.js, which then share nothing with the writer.
import { Sha256, sha256 } from './sha256.js';

/** The tables a program may have: none of the others lists anything glyph by glyph. */
const KNOWN_TABLES = new Set(['cmap', 'cvt ', 'fpgm', 'gasp', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'OS/2', 'post', 'prep']);

/** How deep a glyph may be put together from others, as most programs allow. */
const MAX_PARTS_DEPTH = 8;

const ARGS_ARE_WORDS = 0x0001;
const HAS_SCALE = 0x0008;
const MORE_COMPONENTS = 0x0020;
const HAS_XY_SCALE = 0x0040;
const HAS_2X2 = 0x0080;
const HAS_INSTRUCTIONS = 0x0100;

// ---- Bytes ----
// Reading or writing past the end throws, as the app's arrays do: what isn't there isn't understood.

function u16(b, at) {
  if (!(at >= 0 && at + 2 <= b.length)) throw new RangeError('Past the end');
  return (b[at] << 8) | b[at + 1];
}

const s16 = (b, at) => (u16(b, at) << 16) >> 16;
const u32 = (b, at) => u16(b, at) * 0x10000 + u16(b, at + 2);

function put16(b, at, value) {
  if (!(at >= 0 && at + 2 <= b.length)) throw new RangeError('Past the end');
  b[at] = (value >> 8) & 0xFF;
  b[at + 1] = value & 0xFF;
}

function put32(b, at, value) {
  put16(b, at, Math.floor(value / 0x10000) & 0xFFFF);
  put16(b, at + 2, value & 0xFFFF);
}

/** A copy of `b` from `from` up to `to`. */
function range(b, from, to) {
  if (!(from >= 0 && from <= to && to <= b.length)) throw new RangeError('Past the end');
  return b.slice(from, to);
}

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const HEX_DIGITS = '0123456789abcdef';

function hex(bytes) {
  let s = '';
  for (const v of bytes) s += HEX_DIGITS[v >> 4] + HEX_DIGITS[v & 0xF];
  return s;
}

/** A string's bytes as Latin-1, '?' for a character past it (as Java writes it). */
const latin1Bytes = (text) => Uint8Array.from(text, (c) => (c.codePointAt(0) <= 0xFF ? c.codePointAt(0) : 0x3F));

/** A string's bytes in UTF-16, high byte first. */
function utf16Bytes(text) {
  const out = new Uint8Array(2 * text.length);
  for (let i = 0; i < text.length; i++) {
    out[2 * i] = text.charCodeAt(i) >> 8;
    out[2 * i + 1] = text.charCodeAt(i) & 0xFF;
  }
  return out;
}

/**
 * The checksum of `length` bytes of `data` from `from`, as a font file gives each table's: its
 * four-byte words added up, the last filled out with zeros (the app's TrueTypeSubset.checksum).
 */
export function checksum(data, from, length) {
  let sum = 0;
  for (let i = 0; i < length; i += 4) {
    let word = 0;
    for (let k = 0; k < 4; k++) word = word * 256 + (i + k < length ? data[from + i + k] : 0);
    sum = (sum + word) % 0x100000000;
  }
  return sum;
}

// ---- Font files (the app's FontForgetting, the parts written here) ----

/**
 * The tables the font file `bytes` lists, in the order it lists them: [{ tag, offset, length }];
 * null when the list isn't sound (a table past the end, a tag twice).
 */
function tablesOf(bytes) {
  if (bytes.length < 12) return null;
  const count = u16(bytes, 4);
  if (12 + 16 * count > bytes.length) return null;
  const tables = [];
  for (let i = 0; i < count; i++) {
    const at = 12 + 16 * i;
    const tag = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const offset = u32(bytes, at + 8);
    const length = u32(bytes, at + 12);
    if (offset + length > bytes.length || tables.some((t) => t.tag === tag)) return null;
    tables.push({ tag, offset, length });
  }
  return tables;
}

/** The post table of the font file `bytes` cut to the form that names no glyph (version 3), or null when it has none or names none already. */
function postWithoutNames(bytes, tables) {
  const post = tables.find((t) => t.tag === 'post');
  if (!post || post.length < 32 || u32(bytes, post.offset) === 0x00030000) return null;
  const out = range(bytes, post.offset, post.offset + 32);
  put32(out, 0, 0x00030000);
  return out;
}

const byTagOrder = (a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0);

/**
 * The font file `bytes` with the data `fresh` (a Map from a table of `tables` to its new bytes) has
 * for some of its tables in place of theirs. When each is as long as it was, it is written where it
 * was and the rest of the file is as it was, but for the checksums. Otherwise the file is written
 * again: its tables in the order they were in, each at a multiple of four, then the checksums.
 * `byTag`: always written again, the tables listed and placed in the order of their tags, so that
 * nothing of where the old file had them is left (a writer may place them in an order that says
 * something of their contents).
 */
function withTables(bytes, tables, fresh, byTag = false) {
  const count = tables.length;
  const data = (t) => fresh.get(t) ?? range(bytes, t.offset, t.offset + t.length);
  // The head table holds the whole file's checksum, written in it as it is or as given anew.
  const head = tables.find((t) => t.tag === 'head' && (fresh.get(t)?.length ?? t.length) >= 12) ?? null;
  const contents = new Map(tables.map((t) => [t, data(t)]));
  const placed = new Map();
  let out;
  const inPlace = !byTag && [...fresh].every(([t, d]) => d.length === t.length);
  if (inPlace) {
    for (const t of tables) placed.set(t, t.offset);
    out = bytes.slice();
  } else {
    let total = 12 + 16 * count;
    for (const t of byTag ? [...tables].sort(byTagOrder) : [...tables].sort((a, b) => a.offset - b.offset)) {
      placed.set(t, total);
      total += (contents.get(t).length + 3) & ~3;
    }
    out = new Uint8Array(total);
    out.set(range(bytes, 0, 12 + 16 * count));
  }
  for (const t of tables) out.set(contents.get(t), placed.get(t));
  if (head) put32(out, placed.get(head) + 8, 0);
  (byTag ? [...tables].sort(byTagOrder) : tables).forEach((t, i) => {
    const entry = 12 + 16 * i;
    if (byTag) for (let k = 0; k < 4; k++) out[entry + k] = t.tag.charCodeAt(k);
    // Written where it was, a table that didn't change keeps the checksum the file gave it.
    if (inPlace && !fresh.has(t)) return;
    put32(out, entry + 4, checksum(out, placed.get(t), contents.get(t).length));
    put32(out, entry + 8, placed.get(t));
    put32(out, entry + 12, contents.get(t).length);
  });
  if (head) put32(out, placed.get(head) + 8, (0xB1B0AFBA - checksum(out, 0, out.length) + 0x100000000) % 0x100000000);
  return out;
}

/** The characters a cmap subtable (format 0, 4, 6 or 12) at `at` of `table` leads to glyphs, without glyph 0, in its order: [[code, glyph], …]; or null. */
export function cmapPairs(table, at, end) {
  if (at < 0 || at + 4 > end) return null;
  const pairs = [];
  switch (u16(table, at)) {
    case 0:
      if (at + 262 > end) return null;
      for (let code = 0; code < 256; code++) pairs.push([code, table[at + 6 + code]]);
      break;
    case 6: {
      if (at + 10 > end) return null;
      const first = u16(table, at + 6);
      const entries = u16(table, at + 8);
      if (at + 10 + 2 * entries > end) return null;
      for (let i = 0; i < entries; i++) pairs.push([first + i, u16(table, at + 10 + 2 * i)]);
      break;
    }
    case 4: {
      if (at + 14 > end) return null;
      const length = u16(table, at + 2);
      const doubled = u16(table, at + 6);
      const segments = doubled >> 1;
      const ends = at + 14;
      const starts = ends + 2 * segments + 2;
      const deltas = starts + 2 * segments;
      const offsets = deltas + 2 * segments;
      if (doubled % 2 !== 0 || offsets + 2 * segments > at + length || at + length > end) return null;
      for (let i = 0; i < segments; i++) {
        const last = u16(table, ends + 2 * i);
        const first = u16(table, starts + 2 * i);
        const delta = u16(table, deltas + 2 * i);
        const offset = u16(table, offsets + 2 * i);
        if (last < first) return null;
        for (let code = first; code <= last && code < 0xFFFF; code++) {
          let glyph;
          if (offset === 0) {
            glyph = (code + delta) & 0xFFFF;
          } else {
            const where = offsets + 2 * i + offset + 2 * (code - first);
            if (where + 2 > at + length) return null;
            glyph = u16(table, where);
            if (glyph !== 0) glyph = (glyph + delta) & 0xFFFF;
          }
          pairs.push([code, glyph]);
        }
      }
      break;
    }
    case 12: {
      if (at + 16 > end) return null;
      const groups = u32(table, at + 12);
      if (at + 16 + 12 * groups > end) return null;
      for (let i = 0; i < groups; i++) {
        const first = u32(table, at + 16 + 12 * i);
        const last = u32(table, at + 20 + 12 * i);
        const glyph = u32(table, at + 24 + 12 * i);
        if (last < first || pairs.length + (last - first) > 200_000) return null;
        // Neither a character nor a glyph number past what 32 bits hold.
        if (last > 0x7FFFFFFF || glyph + (last - first) > 0x7FFFFFFF) return null;
        for (let code = first; code <= last; code++) pairs.push([code, glyph + (code - first)]);
      }
      break;
    }
    default:
      return null;
  }
  return pairs.filter((pair) => pair[1] !== 0);
}

/** A cmap subtable of `format` for `pairs` (sorted by code, no glyph 0), with the `language` it had; or null. */
function cmapSubtable(format, language, pairs) {
  // Runs of codes whose glyphs count up with them: first code, last code, first glyph.
  const runs = [];
  for (const [code, glyph] of pairs) {
    const run = runs[runs.length - 1];
    if (run && code === run[1] + 1 && glyph - code === run[2] - run[0]) run[1] = code;
    else runs.push([code, code, glyph]);
  }
  if (format === 0 || format === 6) {
    const first = format === 0 ? 0 : (pairs[0]?.[0] ?? 0);
    const entries = format === 0 ? 256 : (pairs.length ? pairs[pairs.length - 1][0] - first + 1 : 0);
    const size = format === 0 ? 262 : 10 + 2 * entries;
    if (size > 0xFFFF || language > 0xFFFF) return null;
    const out = new Uint8Array(size);
    put16(out, 0, format);
    put16(out, 2, size);
    put16(out, 4, language);
    if (format === 6) {
      put16(out, 6, first);
      put16(out, 8, entries);
    }
    for (const [code, glyph] of pairs) {
      if (code - first >= entries || (format === 0 && glyph > 255) || glyph > 0xFFFF) return null;
      if (format === 0) out[6 + code] = glyph;
      else put16(out, 10 + 2 * (code - first), glyph);
    }
    return out;
  }
  if (format === 4) {
    if (language > 0xFFFF || pairs.some(([code, glyph]) => code >= 0xFFFF || glyph > 0xFFFF)) return null;
    const segments = [...runs, [0xFFFF, 0xFFFF, 0]];
    const count = segments.length;
    const length = 16 + 8 * count;
    if (length > 0xFFFF) return null;
    const out = new Uint8Array(length);
    let power = 1;
    let log = 0;
    while (power * 2 <= count) {
      power *= 2;
      log++;
    }
    put16(out, 0, 4);
    put16(out, 2, length);
    put16(out, 4, language);
    put16(out, 6, 2 * count);
    put16(out, 8, 2 * power);
    put16(out, 10, log);
    put16(out, 12, 2 * count - 2 * power);
    segments.forEach(([first, last, glyph], i) => {
      put16(out, 14 + 2 * i, last);
      put16(out, 16 + 2 * count + 2 * i, first);
      // The last segment maps its one code to glyph 0, as the format asks.
      put16(out, 16 + 4 * count + 2 * i, (glyph - first) & 0xFFFF);
    });
    return out;
  }
  const out = new Uint8Array(16 + 12 * runs.length);
  put16(out, 0, 12);
  put32(out, 4, out.length);
  put32(out, 8, language);
  put32(out, 12, runs.length);
  runs.forEach(([first, last, glyph], i) => {
    put32(out, 16 + 12 * i, first);
    put32(out, 20 + 12 * i, last);
    put32(out, 24 + 12 * i, glyph);
  });
  return out;
}

// ---- Glyphs ----

/**
 * A TrueType program read: its glyphs (count), each one's bytes, width and left side bearing, and
 * the glyphs it is put together from (parts).
 */
export class Glyphs {
  constructor(program, tables, count, starts, advances, bearings, partsOf, partPlaces) {
    this.program = program;
    this.tables = tables;
    this.count = count;
    this.starts = starts;
    this.advances = advances;
    this.bearings = bearings;
    this.partsOf = partsOf;
    /** Where in each glyph's bytes the number of each of its parts is written. */
    this.partPlaces = partPlaces;
    this.digests = new Array(count).fill(null);
    this.glyf = this.table('glyf');
  }

  table(tag) {
    return this.tables.find((t) => t.tag === tag) ?? null;
  }

  /** Glyph `glyph`'s bytes as the program has them (not a copy: not to be changed). */
  view(glyph) {
    return this.program.subarray(this.glyf.offset + this.starts[glyph], this.glyf.offset + this.starts[glyph + 1]);
  }

  /** A copy of glyph `glyph`'s bytes. */
  bytes(glyph) {
    return this.view(glyph).slice();
  }

  advance(glyph) {
    return this.advances[glyph];
  }

  bearing(glyph) {
    return this.bearings[glyph];
  }

  /** The glyphs `glyph` is put together from, as it lists them (none for a glyph with an outline of its own). */
  parts(glyph) {
    return this.partsOf[glyph];
  }

  /**
   * What glyph `glyph` is, without its number: a SHA-256 of its width, its left side bearing and
   * its bytes padded with zeros to a multiple of four, each part's number in them replaced by that
   * part's digest. Two glyphs with the same digest look the same wherever they are.
   */
  digest(glyph) {
    const known = this.digests[glyph];
    if (known) return known;
    const sha = new Sha256();
    const advance = this.advances[glyph];
    const bearing = this.bearings[glyph];
    sha.update(Uint8Array.of((advance >> 8) & 0xFF, advance & 0xFF, (bearing >> 8) & 0xFF, bearing & 0xFF));
    const bytes = this.view(glyph);
    let at = 0;
    this.partPlaces[glyph].forEach((place, k) => {
      sha.update(bytes, at, place);
      // read() made sure the parts nest no deeper than MAX_PARTS_DEPTH, and in no circle.
      sha.update(this.digest(this.partsOf[glyph][k]));
      at = place + 2;
    });
    sha.update(bytes, at, bytes.length);
    sha.update(new Uint8Array(((bytes.length + 3) & ~3) - bytes.length));
    const digest = sha.digest();
    this.digests[glyph] = digest;
    return digest;
  }

  /** The program's design units to the em (head), 0 where it says none. */
  get unitsPerEm() {
    const head = this.table('head');
    return head ? u16(this.program, head.offset + 18) : 0;
  }

  /**
   * The box of all the glyphs' outlines ([xMin, yMin, xMax, yMax]) as their headers give it, in
   * design units; null where no glyph has an outline.
   */
  box() {
    let out = null;
    for (let glyph = 0; glyph < this.count; glyph++) {
      if (this.starts[glyph + 1] - this.starts[glyph] < 10) continue;
      const at = this.glyf.offset + this.starts[glyph];
      if (s16(this.program, at) === 0) continue;
      const next = [s16(this.program, at + 2), s16(this.program, at + 4), s16(this.program, at + 6), s16(this.program, at + 8)];
      out = out ? [Math.min(out[0], next[0]), Math.min(out[1], next[1]), Math.max(out[2], next[2]), Math.max(out[3], next[3])] : next;
    }
    return out;
  }

  /** Whether the program's name table holds `text`, in the one-byte form of a Mac name or in UTF-16 as Windows has it. */
  names(text) {
    const name = this.table('name');
    if (!name) return false;
    const data = this.program.subarray(name.offset, name.offset + name.length);
    return contains(data, latin1Bytes(text)) || contains(data, utf16Bytes(text));
  }
}

function contains(data, part) {
  if (!part.length) return false;
  outer: for (let i = 0; i <= data.length - part.length; i++) {
    for (let k = 0; k < part.length; k++) if (data[i + k] !== part[k]) continue outer;
    return true;
  }
  return false;
}

/** A TrueType `program` (a Uint8Array) read: Glyphs, or null when it isn't fully understood. */
export function read(program) {
  try {
    return reading(program);
  } catch {
    return null;
  }
}

function reading(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  const version = u32(bytes, 0);
  if (version !== 0x00010000 && version !== 0x74727565) return null;
  const tables = tablesOf(bytes);
  if (!tables) return null;
  if (tables.some((t) => !KNOWN_TABLES.has(t.tag))) return null;
  // No table may share bytes with another: one written again would change the other.
  const sorted = [...tables].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].offset < sorted[i - 1].offset + sorted[i - 1].length) return null;
  const table = (tag) => tables.find((t) => t.tag === tag);
  const head = table('head');
  const hhea = table('hhea');
  const hmtx = table('hmtx');
  const maxp = table('maxp');
  const loca = table('loca');
  const glyf = table('glyf');
  if (!head || !hhea || !hmtx || !maxp || !loca || !glyf) return null;
  if (head.length < 54 || hhea.length < 36 || maxp.length < 32 || u32(bytes, maxp.offset) !== 0x00010000) return null;
  const os2 = table('OS/2');
  if (os2 && os2.length < 68) return null;
  const count = u16(bytes, maxp.offset + 4);
  if (count < 1) return null;
  const long = s16(bytes, head.offset + 50);
  if (long !== 0 && long !== 1) return null;
  if (loca.length < (count + 1) * (long === 1 ? 4 : 2)) return null;
  const starts = new Int32Array(count + 1);
  for (let i = 0; i <= count; i++) {
    if (long === 1) {
      const start = u32(bytes, loca.offset + 4 * i);
      starts[i] = start > 0x7FFFFFFF ? -1 : start;
    } else {
      starts[i] = 2 * u16(bytes, loca.offset + 2 * i);
    }
  }
  for (let i = 0; i < count; i++) if (starts[i] < 0 || starts[i + 1] < starts[i] || starts[i + 1] > glyf.length) return null;
  const full = u16(bytes, hhea.offset + 34);
  if (full < 1 || full > count || hmtx.length < 4 * full + 2 * (count - full)) return null;
  const advances = new Int32Array(count);
  const bearings = new Int32Array(count);
  for (let g = 0; g < count; g++) {
    advances[g] = u16(bytes, hmtx.offset + 4 * Math.min(g, full - 1));
    bearings[g] = g < full ? s16(bytes, hmtx.offset + 4 * g + 2) : s16(bytes, hmtx.offset + 4 * full + 2 * (g - full));
  }

  const none = [];
  const parts = new Array(count).fill(none);
  const places = new Array(count).fill(none);
  for (let glyph = 0; glyph < count; glyph++) {
    const from = glyf.offset + starts[glyph];
    const end = glyf.offset + starts[glyph + 1];
    if (end === from) continue;
    if (end - from < 10) return null;
    const contours = s16(bytes, from);
    if (contours >= 0) {
      // An outline of its own: where its contours end, and its instructions, must be there.
      if (end - from < 10 + 2 * contours + 2) return null;
      continue;
    }
    const found = [];
    const at = [];
    let p = from + 10;
    let flags;
    do {
      if (p + 4 > end) return null;
      flags = u16(bytes, p);
      const part = u16(bytes, p + 2);
      if (part >= count) return null;
      found.push(part);
      at.push(p + 2 - from);
      p += 4 + (flags & ARGS_ARE_WORDS ? 4 : 2) + (flags & HAS_SCALE ? 2 : flags & HAS_XY_SCALE ? 4 : flags & HAS_2X2 ? 8 : 0);
    } while (flags & MORE_COMPONENTS);
    if (flags & HAS_INSTRUCTIONS) {
      if (p + 2 > end) return null;
      p += 2 + u16(bytes, p);
    }
    if (p > end) return null;
    parts[glyph] = found;
    places[glyph] = at;
  }
  // No glyph put together from itself, nor deeper than MAX_PARTS_DEPTH.
  const depth = new Int32Array(count).fill(-1);
  const TOO_DEEP = Number.MAX_SAFE_INTEGER;
  const depthOf = (glyph, path) => {
    if (path > MAX_PARTS_DEPTH) return TOO_DEEP;
    if (depth[glyph] >= 0) return depth[glyph];
    let most = 0;
    for (const part of parts[glyph]) {
      const below = depthOf(part, path + 1);
      if (below === TOO_DEEP) return below;
      most = Math.max(most, below + 1);
    }
    depth[glyph] = most;
    return most;
  };
  for (let glyph = 0; glyph < count; glyph++) if (depthOf(glyph, 0) > MAX_PARTS_DEPTH) return null;
  return new Glyphs(bytes, tables, count, starts, advances, bearings, parts, places);
}

// ---- The new order ----

/** Two lists of bytes compared byte by byte, each as an unsigned number, then by their lengths. */
function compareBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let k = 0; k < n; k++) if (a[k] !== b[k]) return (a[k] & 0xFF) - (b[k] & 0xFF);
  return a.length - b.length;
}

/** Two records compared field by field. */
function compareRecords(a, b) {
  const n = Math.min(a.length, b.length);
  for (let k = 0; k < n; k++) {
    const c = compareBytes(a[k], b[k]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

/**
 * Each record's place among `records` sorted, the same for records that are equal: 0 for the
 * first (an Int32Array). A record is a list of fields, each a list of bytes (a Uint8Array);
 * records are compared field by field, each by its bytes as unsigned numbers.
 */
export function places(records) {
  const order = records.map((_, i) => i).sort((a, b) => compareRecords(records[a], records[b]));
  const out = new Int32Array(records.length);
  let place = -1;
  order.forEach((index, i) => {
    if (i === 0 || compareRecords(records[order[i - 1]], records[index]) !== 0) place++;
    out[index] = place;
  });
  return out;
}

/**
 * Where a font's codes and glyphs go. codes: each old code's new one (-1: it goes). order: the old
 * glyph each new glyph is, glyph 0 first. glyphOf: each old glyph's new number, -1 for one that
 * goes. byCode: the new glyph of each new code, for a font that finds its glyphs by its codes in
 * its own table (null for the others). All Int32Arrays.
 */
export class Plan {
  constructor(codes, order, glyphOf, byCode) {
    this.codes = codes;
    this.order = order;
    this.glyphOf = glyphOf;
    this.byCode = byCode;
  }
}

/**
 * The new order of a font whose codes lead to glyphs: `live` the codes that stay (an iterable; 0
 * among them or not: it stays code 0, at glyph 0), `glyphOf(code)` the glyph each code leads to,
 * `records(code)` each live code's record but for its glyph (a list of Uint8Array fields: what it
 * copies out as, its width; or null), to which its glyph's digest is added. The codes other than 0
 * are numbered 1 and up in the order of their records, equal ones as one. With `identity` (a
 * composite font whose codes are its glyphs' numbers) code k is glyph k, and two codes keep a glyph
 * each though they look the same; otherwise each code's glyph comes in the order of the codes, once.
 * Then the glyphs those are put together from, in the order of their digests, each led to the first
 * glyph that looks the same. `size` is how many codes there may be (256 or 65536). Null where a code
 * other than 0 leads to glyph 0 or past the program's glyphs, a record is missing, or two live codes
 * would need more than `size` codes.
 *
 * With a `pinned` code (live, other than 0), it keeps its number and the others are numbered 1 and
 * up around it, skipping that number: for a font whose space is the letter at one code (32), which
 * is the same in every version of the document. Null where another code's record is equal to its
 * own, or there are too few others to fill the numbers below it. (The last argument, so that a
 * caller with none passes nothing.)
 */
export function plan(glyphs, live, size, identity, glyphOf, records, pinned = -1) {
  const liveCodes = [...live];
  const coded = [...new Set(liveCodes.filter((code) => code !== 0))].sort((a, b) => a - b);
  if (coded.some((code) => !Number.isInteger(code) || code < 0 || code >= size)) return null;
  const glyphs0 = coded.map((code) => glyphOf(code));
  if (glyphs0.some((g) => !Number.isInteger(g) || g <= 0 || g >= glyphs.count)) return null;
  const withDigest = [];
  for (let i = 0; i < coded.length; i++) {
    const record = records(coded[i]);
    if (!record) return null;
    withDigest.push([...record, glyphs.digest(glyphs0[i])]);
  }
  // Each live code's new number.
  const newOf = newNumbers(withDigest, coded, pinned);
  if (!newOf) return null;
  const codes = new Int32Array(size).fill(-1);
  if (liveCodes.includes(0)) codes[0] = 0;
  coded.forEach((code, i) => { codes[code] = newOf[i]; });
  // (Not Math.max(...newOf): a composite font may have more codes than a call takes arguments.)
  const newCodes = newOf.reduce((most, number) => Math.max(most, number), 0) + 1;
  if (newCodes > size) return null;
  // The old glyph of each new code, the first code of the equal ones standing for them all.
  const glyphOfNew = new Int32Array(newCodes);
  coded.forEach((_, i) => { glyphOfNew[newOf[i]] = glyphs0[i]; });

  const order = [0];
  const first = new Map();
  const newGlyph = new Int32Array(glyphs.count).fill(-1);
  newGlyph[0] = 0;
  const byCode = new Int32Array(newCodes);
  for (let code = 1; code < newCodes; code++) {
    const old = glyphOfNew[code];
    const key = hex(glyphs.digest(old));
    const at = identity ? undefined : first.get(key);
    if (at !== undefined) {
      byCode[code] = at;
    } else {
      byCode[code] = order.length;
      if (!first.has(key)) first.set(key, order.length);
      order.push(old);
    }
    if (newGlyph[old] < 0) newGlyph[old] = byCode[code];
  }
  // Every old glyph of a live code leads where its code does.
  coded.forEach((_, i) => { if (newGlyph[glyphs0[i]] < 0) newGlyph[glyphs0[i]] = byCode[newOf[i]]; });
  addParts(glyphs, order, first, newGlyph);
  return new Plan(codes, Int32Array.from(order), newGlyph, identity ? null : byCode);
}

/**
 * The new number of each of the live codes `coded` (sorted, none of them 0) whose records are
 * `records` (each a list of byte fields, as for `places`): 1 and up in the order of the records,
 * equal ones as one, as an Int32Array. With a `pinned` code (one of `coded`, 1 or more) it keeps
 * its number and the others are numbered around it, skipping that number; null where another
 * code's record is equal to its own, or there are too few others to fill the numbers below it. Also for the fonts of cff-reordering.js
 * and type1-reordering.js, whose codes are numbered the same way.
 */
export function newNumbers(records, coded, pinned = -1) {
  const newOf = new Int32Array(coded.length);
  if (pinned < 0) {
    const placed = places(records);
    for (let i = 0; i < coded.length; i++) newOf[i] = placed[i] + 1;
    return newOf;
  }
  const at = coded.indexOf(pinned);
  if (at < 0 || pinned < 1) return null;
  const others = [];
  for (let i = 0; i < coded.length; i++) if (i !== at) others.push(i);
  if (others.some((i) => compareRecords(records[i], records[at]) === 0)) return null;
  const placed = places(others.map((i) => records[i]));
  // The numbers below the pinned one must all be taken: none is left empty.
  if (placed.reduce((most, place) => Math.max(most, place), -1) + 1 < pinned - 1) return null;
  newOf[at] = pinned;
  others.forEach((i, k) => { newOf[i] = placed[k] + 1 < pinned ? placed[k] + 1 : placed[k] + 2; });
  return newOf;
}

/**
 * The new order of a font whose codes don't change and find their glyphs by the program's own
 * tables (`live`: the glyphs those may lead to): glyph 0, then every live glyph and every glyph
 * they are put together from, in the order of their digests, those that look the same as one.
 * (The app's second FontReordering.plan.)
 */
export function planGlyphs(glyphs, live) {
  const liveGlyphs = [...live];
  if (liveGlyphs.some((g) => !Number.isInteger(g) || g < 0 || g >= glyphs.count)) return null;
  const order = [0];
  const newGlyph = new Int32Array(glyphs.count).fill(-1);
  newGlyph[0] = 0;
  const first = new Map();
  const all = withParts(glyphs, liveGlyphs.filter((g) => g !== 0));
  const byDigest = new Map();
  for (const glyph of all) {
    const key = hex(glyphs.digest(glyph));
    if (!byDigest.has(key)) byDigest.set(key, glyph);
  }
  for (const key of [...byDigest.keys()].sort()) {
    first.set(key, order.length);
    order.push(byDigest.get(key));
  }
  for (const glyph of all) newGlyph[glyph] = first.get(hex(glyphs.digest(glyph)));
  return new Plan(new Int32Array(0), Int32Array.from(order), newGlyph, null);
}

/** `start` and every glyph they are put together from, glyph 0 left out: a Set, in the order found. */
function withParts(glyphs, start) {
  const all = new Set();
  const pending = [...start];
  while (pending.length) {
    const glyph = pending.pop();
    if (glyph === 0 || all.has(glyph)) continue;
    all.add(glyph);
    for (const part of glyphs.parts(glyph)) pending.push(part);
  }
  return all;
}

/** Adds to `order` the parts of its glyphs not yet in it, by their digests, each led to the first glyph that looks the same. */
function addParts(glyphs, order, first, newGlyph) {
  // The glyphs placed so far, by digest, the first of each counting.
  order.forEach((glyph, at) => {
    if (at > 0) {
      const key = hex(glyphs.digest(glyph));
      if (!first.has(key)) first.set(key, at);
    }
  });
  const parts = withParts(glyphs, order.slice(1).flatMap((glyph) => glyphs.parts(glyph)));
  const fresh = new Map();
  for (const part of parts) {
    const key = hex(glyphs.digest(part));
    if (!first.has(key) && !fresh.has(key)) fresh.set(key, part);
  }
  for (const key of [...fresh.keys()].sort()) {
    first.set(key, order.length);
    order.push(fresh.get(key));
  }
  for (const part of parts) if (newGlyph[part] < 0) newGlyph[part] = first.get(hex(glyphs.digest(part)));
}

// ---- Writing ----

/**
 * The program of `glyphs` with its glyphs in the order `plan` gives, each part led to the first
 * glyph that looks the same; null where that can't be written. Written again: glyf and loca (each
 * glyph's bytes whole, padded to four; loca's short form when it fits), hmtx with a full entry for
 * each glyph, what hhea, maxp and head say of all the glyphs (their count, widest width, extremes
 * and box, the form of loca), the cmap table (with plan.byCode, its one subtable leading each new
 * code to its glyph; otherwise each subtable keeping the characters of the glyphs that stay, led to
 * their new numbers), OS/2's range of characters (every one, as the font's own no longer says
 * which), post without glyph names, and the checksums. The tables are listed and placed in the
 * order of their tags (LibreOffice places them otherwise from one document to the next).
 * Everything else is as it was.
 *
 * head's box stays as it was where it is `fontBox` (the box the PDF gives the font, in its
 * thousandths of the em: four numbers), to the PDF's rounding: it then says nothing the PDF
 * doesn't, as with LibreOffice 26 and cairo, which give the whole font's, and Poppler, which places
 * glyphs by it, draws them as before to the pixel. LibreOffice 24 gives the subset's, the letters
 * only redacted pages showed too: the box is then that of the glyphs written.
 */
export function write(glyphs, plan, fontBox = null) {
  try {
    return writing(glyphs, plan, fontBox);
  } catch {
    return null;
  }
}

function writing(glyphs, plan, fontBox) {
  const { order } = plan;
  if (!order.length || order[0] !== 0 || order.some((g) => !(g >= 0 && g < glyphs.count))) return null;
  const bytes = glyphs.program;
  const { tables } = glyphs;
  const count = order.length;
  if (count > 0xFFFF) return null;
  const firstOf = new Map();
  order.forEach((glyph, at) => {
    if (at > 0) {
      const key = hex(glyphs.digest(glyph));
      if (!firstOf.has(key)) firstOf.set(key, at);
    }
  });

  // glyf and loca, and what is found of each glyph on the way.
  const pieces = [];
  let size = 0;
  const starts = new Int32Array(count + 1);
  let points = 0;
  let contours = 0;
  let compositePoints = 0;
  let compositeContours = 0;
  let box = null;
  let widest = 0;
  let leastLeft = Infinity;
  let leastRight = Infinity;
  let furthest = -Infinity;
  const sizes = new Map();
  for (let at = 0; at < count; at++) {
    const old = order[at];
    starts[at] = size;
    const glyph = glyphs.bytes(old);
    const partsOf = glyphs.parts(old);
    for (const [k, place] of glyphs.partPlaces[old].entries()) {
      const part = partsOf[k];
      const to = part === 0 ? 0 : firstOf.get(hex(glyphs.digest(part)));
      if (to === undefined) return null;
      glyph[place] = (to >> 8) & 0xFF;
      glyph[place + 1] = to & 0xFF;
    }
    pieces.push(glyph);
    size += (glyph.length + 3) & ~3;
    const advance = glyphs.advance(old);
    widest = Math.max(widest, advance);
    if (!glyph.length || s16(glyph, 0) === 0) continue;
    const xMin = s16(glyph, 2);
    const yMin = s16(glyph, 4);
    const xMax = s16(glyph, 6);
    const yMax = s16(glyph, 8);
    box = box ? [Math.min(box[0], xMin), Math.min(box[1], yMin), Math.max(box[2], xMax), Math.max(box[3], yMax)] : [xMin, yMin, xMax, yMax];
    const bearing = glyphs.bearing(old);
    const extent = bearing + (xMax - xMin);
    leastLeft = Math.min(leastLeft, bearing);
    leastRight = Math.min(leastRight, advance - extent);
    furthest = Math.max(furthest, extent);
    const outline = outlineSize(glyphs, old, 0, sizes);
    if (!outline) return null;
    const [p, c] = outline;
    if (s16(glyph, 0) > 0) {
      points = Math.max(points, p);
      contours = Math.max(contours, c);
    } else {
      compositePoints = Math.max(compositePoints, p);
      compositeContours = Math.max(compositeContours, c);
    }
  }
  starts[count] = size;
  const glyf = new Uint8Array(size);
  pieces.forEach((piece, at) => glyf.set(piece, starts[at]));
  const short = glyf.length <= 2 * 0xFFFF;
  const loca = new Uint8Array((count + 1) * (short ? 2 : 4));
  for (let i = 0; i <= count; i++) {
    if (short) put16(loca, 2 * i, starts[i] / 2);
    else put32(loca, 4 * i, starts[i]);
  }

  const table = (tag) => glyphs.table(tag);
  const data = (t) => range(bytes, t.offset, t.offset + t.length);
  const fresh = new Map();
  fresh.set(table('glyf'), glyf);
  fresh.set(table('loca'), loca);
  const hmtx = new Uint8Array(4 * count);
  order.forEach((old, at) => {
    put16(hmtx, 4 * at, glyphs.advance(old));
    put16(hmtx, 4 * at + 2, glyphs.bearing(old));
  });
  fresh.set(table('hmtx'), hmtx);
  const hhea = data(table('hhea'));
  put16(hhea, 10, widest);
  put16(hhea, 12, box ? leastLeft : 0);
  put16(hhea, 14, box ? leastRight : 0);
  put16(hhea, 16, box ? furthest : 0);
  put16(hhea, 34, count);
  fresh.set(table('hhea'), hhea);
  const maxp = data(table('maxp'));
  put16(maxp, 4, count);
  put16(maxp, 6, points);
  put16(maxp, 8, contours);
  put16(maxp, 10, compositePoints);
  put16(maxp, 12, compositeContours);
  fresh.set(table('maxp'), maxp);
  const head = data(table('head'));
  if (!isFontBox(head, fontBox)) {
    const edges = box ?? [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) put16(head, 36 + 2 * k, edges[k]);
  }
  put16(head, 50, short ? 0 : 1);
  fresh.set(table('head'), head);
  const os2 = table('OS/2');
  if (os2) {
    const out = data(os2);
    out.fill(0, 42, 58);
    put16(out, 64, 0);
    put16(out, 66, 0xFFFF);
    fresh.set(os2, out);
  }
  const post = postWithoutNames(bytes, tables);
  if (post) fresh.set(table('post'), post);
  const cmap = table('cmap');
  if (cmap) {
    const old = data(cmap);
    const written = plan.byCode ? codeTable(old, plan.byCode) : glyphTable(old, plan.glyphOf, count);
    if (!written) return null;
    fresh.set(cmap, written);
  }
  return withTables(bytes, tables, fresh, true);
}

/**
 * Whether the box of a `head` table is `fontBox`, given in thousandths of the em (corners in any
 * order), to within one of those and a unit of the font's own: writers round or cut it off.
 */
function isFontBox(head, fontBox) {
  if (!fontBox) return false;
  const edges = [0, 1, 2, 3].map((k) => s16(head, 36 + 2 * k));
  return touched(edges, u16(head, 18), fontBox).every(Boolean);
}

/**
 * Which edges (left, bottom, right, top) of `fontBox`, the box a PDF gives a font in thousandths
 * of the em (corners in any order), the box `box` of glyphs ([xMin, yMin, xMax, yMax], from
 * Glyphs.box), in `unitsPerEm` units to the em, reaches: to within one of those thousandths and
 * a unit of the font's own, as writers round or cut it off. None (four false) where either is
 * missing or isn't a number, or the em is 0.
 */
export function touched(box, unitsPerEm, fontBox) {
  const none = [false, false, false, false];
  const number = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!box || box.length !== 4 || !fontBox || fontBox.length !== 4 || ![...fontBox].every(number) || ![...box].every(number) || !unitsPerEm) return none;
  const scale = unitsPerEm / 1000;
  const corners = [Math.min(fontBox[0], fontBox[2]), Math.min(fontBox[1], fontBox[3]), Math.max(fontBox[0], fontBox[2]), Math.max(fontBox[1], fontBox[3])];
  return corners.map((corner, k) => Math.abs(box[k] - corner * scale) <= scale + 1);
}

/**
 * How many points and contours glyph `glyph` has, its parts' added up: [points, contours]; null
 * where they nest too deep or come to more than maxp can say (16 bits). Each glyph's is found once
 * (`sizes`): parts put together from parts, a few at each level, would otherwise be counted again
 * and again.
 */
function outlineSize(glyphs, glyph, depth, sizes) {
  if (depth > MAX_PARTS_DEPTH) return null;
  const known = sizes.get(glyph);
  if (known) return known;
  const bytes = glyphs.view(glyph);
  if (!bytes.length) return [0, 0];
  const contours = s16(bytes, 0);
  if (contours >= 0) {
    const size = [contours === 0 ? 0 : u16(bytes, 10 + 2 * (contours - 1)) + 1, contours];
    sizes.set(glyph, size);
    return size;
  }
  let points = 0;
  let all = 0;
  for (const part of glyphs.parts(glyph)) {
    const size = outlineSize(glyphs, part, depth + 1, sizes);
    if (!size) return null;
    points += size[0];
    all += size[1];
    if (points > 0xFFFF || all > 0xFFFF) return null;
  }
  const size = [points, all];
  sizes.set(glyph, size);
  return size;
}

/** Whether two lists of [code, glyph] pairs are the same, in the same order. */
const samePairs = (a, b) => a.length === b.length && a.every((pair, i) => pair[0] === b[i][0] && pair[1] === b[i][1]);

/**
 * A cmap table of one (1, 0) subtable leading each code to the glyph `byCode` gives; null when
 * `old` isn't one such subtable in form 0 or 6, or the codes don't fit. The form is LibreOffice's
 * rule over the new codes: 0 where every glyph's number fits in a byte, else 6. The old one's form
 * would tell whether the whole old subset, redacted pages' letters too, had one that didn't.
 */
function codeTable(old, byCode) {
  if (old.length < 12 || u16(old, 0) !== 0 || u16(old, 2) !== 1 || u16(old, 4) !== 1 || u16(old, 6) !== 0) return null;
  const at = u32(old, 8);
  if (at + 6 > old.length) return null;
  const format = u16(old, at);
  if (format !== 0 && format !== 6) return null;
  const language = u16(old, at + 4);
  const pairs = [];
  byCode.forEach((glyph, code) => { if (glyph > 0) pairs.push([code, glyph]); });
  const subtable = cmapSubtable(pairs.every((pair) => pair[1] < 256) ? 0 : 6, language, pairs);
  if (!subtable) return null;
  const again = cmapPairs(subtable, 0, subtable.length);
  if (!again || !samePairs(again, pairs)) return null;
  const out = new Uint8Array(12 + subtable.length);
  put16(out, 2, 1);
  put16(out, 4, 1);
  put32(out, 8, 12);
  out.set(subtable, 12);
  return out;
}

/**
 * `old`, a cmap table, each subtable keeping the characters of the glyphs `glyphOf` keeps, led to
 * their new numbers, in its own format and read back to check; null where it isn't fully
 * understood or can't be written so.
 */
function glyphTable(old, glyphOf, count) {
  if (old.length < 4 || u16(old, 0) !== 0) return null;
  const tables = u16(old, 2);
  if (4 + 8 * tables > old.length) return null;
  const written = new Map();
  const records = [];
  for (let i = 0; i < tables; i++) {
    const offset = u32(old, 8 + 8 * i);
    if (!written.has(offset)) {
      if (offset > old.length) return null;
      const pairs = cmapPairs(old, offset, old.length);
      if (!pairs) return null;
      const format = u16(old, offset);
      const language = format === 12 ? u32(old, offset + 8) : u16(old, offset + 4);
      const left = [];
      for (const [code, glyph] of pairs) {
        const to = glyph < glyphOf.length ? glyphOf[glyph] : -1;
        if (to > 0 && to < count) left.push([code, to]);
      }
      left.sort((a, b) => a[0] - b[0]);
      const subtable = cmapSubtable(format, language, left);
      if (!subtable) return null;
      const again = cmapPairs(subtable, 0, subtable.length);
      if (!again || !samePairs(again, left)) return null;
      written.set(offset, subtable);
    }
    records.push([u16(old, 4 + 8 * i), u16(old, 6 + 8 * i), offset]);
  }
  const placed = new Map();
  let size = 4 + 8 * tables;
  for (const [offset, subtable] of written) {
    placed.set(offset, size);
    size += (subtable.length + 1) & ~1;
  }
  const out = new Uint8Array(size);
  put16(out, 2, tables);
  records.forEach(([platform, encoding, offset], i) => {
    put16(out, 4 + 8 * i, platform);
    put16(out, 6 + 8 * i, encoding);
    put32(out, 8 + 8 * i, placed.get(offset));
  });
  for (const [offset, subtable] of written) out.set(subtable, placed.get(offset));
  return out;
}

// ---- Checking what was written ----

/**
 * Whether `written` holds the glyphs of `glyphs` as `plan` places them, read back: as many as
 * planned, each looking as the old one did (the same digest), and a cmap table whose characters
 * each lead to the glyph that looks as theirs did, those of the glyphs that went left out; with
 * plan.byCode, its one subtable leading each new code to the glyph planned.
 */
export function holds(glyphs, plan, written) {
  try {
    return holding(glyphs, plan, written);
  } catch {
    return false;
  }
}

function holding(glyphs, plan, written) {
  const again = read(written);
  if (!again || again.count !== plan.order.length) return false;
  for (let at = 0; at < plan.order.length; at++) if (!sameBytes(again.digest(at), glyphs.digest(plan.order[at]))) return false;
  const before = glyphs.table('cmap');
  const after = again.table('cmap');
  if (!before || !after) return !before && !after;
  const oldSubtables = subtables(range(glyphs.program, before.offset, before.offset + before.length));
  const newSubtables = subtables(range(written, after.offset, after.offset + after.length));
  if (!oldSubtables || !newSubtables) return false;
  if (plan.byCode) {
    if (newSubtables.length !== 1) return false;
    const pairs = newSubtables[0];
    const planned = new Map();
    plan.byCode.forEach((glyph, code) => { if (glyph > 0) planned.set(code, glyph); });
    return pairs.size === planned.size && [...planned].every(([code, glyph]) => pairs.get(code) === glyph);
  }
  if (oldSubtables.length !== newSubtables.length) return false;
  for (let i = 0; i < oldSubtables.length; i++) {
    const old = oldSubtables[i];
    const fresh = newSubtables[i];
    const kept = new Map();
    for (const [character, glyph] of old) {
      const to = glyph >= 0 && glyph < plan.glyphOf.length ? plan.glyphOf[glyph] : -1;
      if (to > 0) kept.set(character, glyph);
    }
    if (fresh.size !== kept.size || [...kept.keys()].some((character) => !fresh.has(character))) return false;
    for (const [character, glyph] of kept) {
      const now = fresh.get(character);
      if (!(now >= 0 && now < again.count) || !sameBytes(again.digest(now), glyphs.digest(glyph))) return false;
    }
  }
  return true;
}

/** Each subtable of a cmap `table`, in the order of its records: a Map character → glyph; null where one isn't read. */
function subtables(table) {
  if (table.length < 4) return null;
  const count = u16(table, 2);
  if (4 + 8 * count > table.length) return null;
  const out = [];
  for (let i = 0; i < count; i++) {
    const offset = u32(table, 8 + 8 * i);
    if (offset > table.length) return null;
    const pairs = cmapPairs(table, offset, table.length);
    if (!pairs) return null;
    out.push(new Map(pairs));
  }
  return out;
}

// ---- Codes ----

/**
 * `string`, the bytes a page shows with a font of `size` bytes a code, each code put where `codes`
 * says (code → new code, -1 for none); null when it isn't a whole number of codes or a code has no
 * new one.
 */
export function recoded(string, size, codes) {
  const out = new Uint8Array(string.length);
  return recodedInto(string, size, codes, out, 0) < 0 ? null : out;
}

/**
 * `recoded` written into `out` from `at` (which must have room for `string.length` bytes more): a
 * page of text has thousands of strings. Gives where it ends, or -1 where `recoded` gives null.
 */
export function recodedInto(string, size, codes, out, at) {
  if ((size !== 1 && size !== 2) || string.length % size !== 0) return -1;
  for (let i = 0; i < string.length; i += size) {
    const code = size === 1 ? string[i] : (string[i] << 8) | string[i + 1];
    const to = code < codes.length ? codes[code] : -1;
    if (!(to >= 0 && to < 1 << (8 * size))) return -1;
    if (size === 1) {
      out[at + i] = to;
    } else {
      out[at + i] = to >> 8;
      out[at + i + 1] = to & 0xFF;
    }
  }
  return at + string.length;
}

// ---- Names that are only the old order ----

/**
 * Whether names that are one prefix and decimal digits are only the order of the codes they name:
 * `numbers`, the digits' values for the codes in their order, rise, and none is over `most` (real
 * glyph numbers lie above the count of a subset's codes, so a few emoji do not look ordinal by
 * chance). Values are numbers (up to nine digits).
 */
export function ordinal(numbers, most) {
  return numbers.length > 0 && numbers.every((n) => n >= 0 && n <= most) && numbers.every((n, i) => i === 0 || numbers[i - 1] < n);
}

const ORDINAL = /^(\D*)(\d{1,9})$/;

/**
 * Whether `names`, those of glyphs in the order the program holds them, are one prefix and decimal
 * digits that rise with that order and lie within `most` (see `ordinal`): names that are only the
 * old order.
 */
export function ordinalNames(names, most) {
  let prefix = null;
  const numbers = [];
  for (const name of names) {
    const match = ORDINAL.exec(name);
    if (!match) return false;
    if (prefix !== null && prefix !== match[1]) return false;
    prefix = match[1];
    numbers.push(Number(match[2]));
  }
  return ordinal(numbers, most);
}

// ---- Stopping a long run ----

/** What a tick threw (a cancel), carried through code that turns damaged data into null. */
class Interrupted extends Error {
  constructor(cause) {
    super('Interrupted');
    this.cause = cause;
  }
}

/** How many glyphs (or digests of glyphs) a plan goes through between two ticks. */
export const TICK_EVERY = 64;

/**
 * What `body` gives, called with `check` (an async function, or null where there is no `tick`)
 * wrapped so that whatever the tick throws (a cancel) passes through the catching of damaged data,
 * which gives null, and is thrown again as it was: the app's CffReordering.guarding. Any other
 * error, a read past the end of a program, say, is damage and gives null.
 */
export async function guarding(tick, body) {
  const check = tick
    ? async () => {
      try {
        await tick();
      } catch (e) {
        throw new Interrupted(e);
      }
    }
    : null;
  try {
    return await body(check);
  } catch (e) {
    if (e instanceof Interrupted) throw e.cause;
    return null;
  }
}

/**
 * Six capital letters for a subset of `program`, as the tag before a font's name (ABCDEF+Name):
 * from its SHA-256, so they say nothing but which program it is. cairo's are a hash of the glyphs
 * in the order it first used them, LibreOffice's count the fonts in that order. Never one `dynaLab`
 * would take for a DynaLab font by its tag (it begins DF or DLC): the hash is taken again of the
 * digest until it isn't, so the same program still always gives the same tag.
 */
export function tag(program) {
  let digest = sha256(program);
  let letters = lettersOf(digest);
  while (letters.startsWith('DF') || letters.startsWith('DLC')) {
    digest = sha256(digest);
    letters = lettersOf(digest);
  }
  return letters;
}

function lettersOf(digest) {
  let out = '';
  for (let i = 0; i < 6; i++) out += String.fromCharCode(0x41 + (digest[i] % 26));
  return out;
}

/**
 * Whether MuPDF (pdf-font.c, is_dynalab, version 1.28.2) takes a font named `name` for a DynaLab
 * font: one whose name holds HuaTian or MingLi, or begins with DF or DLC (a tag does, too: +DF,
 * +DLC). It then sets FreeType's "tricky" flag on a TrueType font, and FreeType draws its glyphs
 * through the font's own hinting instructions whatever the caller asks, so the same program under
 * another name is drawn a little differently (the edges of the letters, by up to a few thousandths
 * of an em).
 */
export function dynaLab(name) {
  return name.includes('HuaTian') || name.includes('MingLi') || name.startsWith('DF') || name.includes('+DF') || name.startsWith('DLC') || name.includes('+DLC');
}

/** Whether a viewer that goes by `dynaLab` draws a font named `after` as it drew one named `before`: both DynaLab or neither. */
export function namesAlike(before, after) {
  return dynaLab(before) === dynaLab(after);
}
