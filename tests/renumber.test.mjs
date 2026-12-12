// Numbering a font's letters again, the parts that need no PDF library, in Node, no browser:
// engine/redact/reordering.js (the app's FontReorderingTest, ported case for case, with the 4.2.0
// cases: a pinned code, the box of the glyphs and the edges of a font box, names that are the old
// order), engine/redact/cff-reordering.js and engine/redact/type1-reordering.js (the app's
// CffReorderingTest and Type1ReorderingTest, ported case for case, then each line of the
// modules' own refusals), engine/redact/tokens.js (the app's ContentTokensTest) and
// engine/redact/sha256.js. Besides the app's cases: tokens.js reads every content stream as
// content.js's tokenize does, but for where each string is written; the SHA-256 is the standard
// one; a real LibreOffice program and a real subset written by pdf-lib come out with each kept
// glyph drawing the same path, read by fontkit, which shares no code with the writer; and the
// CFF and Type 1 programs of the app's own test PDFs (cairo-cff, cairo-cid, cairo-type1,
// libreoffice-type1, cairo-box-leak, v1/v2 pairs) are numbered again, each kept glyph the
// outline it was and two versions that differ in a page that went giving the same programs.
// Those PDFs are looked for in tests/fixtures/redact, and in the folder APP_FIXTURES names (the
// app's app/src/androidTest/assets); a test whose PDF is in neither says it is skipped.
//
//   node tests/renumber.test.mjs
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFRawStream, PDFName, PDFDict, PDFRef, decodePDFRawStream } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { assert, root } from './harness.mjs';
import * as R from '../site/app/js/engine/redact/reordering.js';
import * as Cff from '../site/app/js/engine/redact/cff-reordering.js';
import * as T1 from '../site/app/js/engine/redact/type1-reordering.js';
import * as T from '../site/app/js/engine/redact/tokens.js';
import { Sha256, sha256 } from '../site/app/js/engine/redact/sha256.js';
import { tokenize, Name, Str } from '../site/app/js/engine/redact/content.js';

const started = Date.now();
let count = 0;
async function test(name, fn) {
  const t = Date.now();
  await fn();
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}
const eq = (a, b, what) => {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  assert(x === y, `${what}: expected ${y}, got ${x}`);
};
const isNull = (value, what) => assert(value === null, `${what}: expected null, got ${value}`);
const notNull = (value, what) => assert(value !== null && value !== undefined, `${what}: expected something, got ${value}`);
const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const list = (a) => Array.from(a);
const latin1 = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const ascii = (text) => new TextEncoder().encode(text);

/** A repeatable stream of numbers in [0, 1). */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// =================================================================================================
// FontReorderingTest
// =================================================================================================

const u16 = (b, at) => (b[at] << 8) | b[at + 1];
const s16 = (b, at) => (u16(b, at) << 16) >> 16;
const u32 = (b, at) => u16(b, at) * 0x10000 + u16(b, at + 2);

class Writer {
  constructor() { this.out = []; }
  w16(...values) { for (const v of values) this.out.push((v >> 8) & 0xFF, v & 0xFF); return this; }
  w32(...values) { for (const v of values) this.w16(Math.floor(v / 0x10000) & 0xFFFF, v & 0xFFFF); return this; }
  byte(v) { this.out.push(v & 0xFF); return this; }
  write(bytes) { for (const v of bytes) this.out.push(v & 0xFF); return this; }
  bytes() { return Uint8Array.from(this.out); }
}

/** A file's checksum, written here apart from reordering.js's. */
function sumOf(data, from, length) {
  let sum = 0;
  for (let i = 0; i < length; i += 4) {
    let word = 0;
    for (let k = 0; k < 4; k++) word = word * 256 + (i + k < length ? data[from + i + k] : 0);
    sum = (sum + word) % 0x100000000;
  }
  return sum;
}

/** A glyph, its width and side bearing: what a letter is in a program, whatever its number. */
const Letter = (outline, width, bearing) => ({ outline, width, bearing });

/** A simple glyph of one contour of `points` points in the box `box`, its outline bytes marked with `mark`. */
function simple(mark, box = [10, 0, 400, 700], points = 4) {
  const w = new Writer().w16(1, ...box, points - 1, 0);
  for (let i = 0; i < 3 * points; i++) w.byte(mark);
  return w.bytes();
}

/** A composite glyph made of `parts` (their numbers in the font it is written for). */
function composite(parts, box = [10, 0, 400, 900]) {
  const w = new Writer().w16(0xFFFF, ...box);
  parts.forEach((part, i) => w.w16(0x0001 | (i < parts.length - 1 ? 0x0020 : 0), part, 5, 7));
  return w.bytes();
}

function format0(chars) {
  const w = new Writer().w16(0, 262, 0);
  for (let c = 0; c < 256; c++) w.byte(chars[c] ?? 0);
  return w.bytes();
}

function format6(chars) {
  const keys = Object.keys(chars).map(Number);
  const first = keys.length ? Math.min(...keys) : 0;
  const entries = (keys.length ? Math.max(...keys) : -1) - first + 1;
  const w = new Writer().w16(6, 10 + 2 * entries, 0, first, entries);
  for (let c = first; c < first + entries; c++) w.w16(chars[c] ?? 0);
  return w.bytes();
}

function format4(chars) {
  const segments = [...Object.entries(chars).map(([c, g]) => [Number(c), g]).sort((a, b) => a[0] - b[0]), [0xFFFF, 0]];
  const w = new Writer().w16(4, 16 + segments.length * 8, 0, segments.length * 2, 0, 0, 0);
  segments.forEach(([c]) => w.w16(c));
  w.w16(0);
  segments.forEach(([c]) => w.w16(c));
  segments.forEach(([c, g]) => w.w16(c === 0xFFFF ? 1 : (g - c) & 0xFFFF));
  segments.forEach(() => w.w16(0));
  return w.bytes();
}

const cmap = (platform, encoding, subtable) => new Writer().w16(0, 1, platform, encoding).w32(12).write(subtable).bytes();

/** A font file with `tables` (tag → bytes), with their checksums; placed in the order `placed` gives, or by tag. */
function sfnt(tables, placed = null) {
  const tags = [...tables.keys()].sort();
  const padded = (tag) => (tables.get(tag).length + 3) & ~3;
  const out = new Uint8Array(12 + 16 * tags.length + tags.reduce((sum, tag) => sum + padded(tag), 0));
  const put32 = (at, v) => { for (let k = 0; k < 4; k++) out[at + k] = Math.floor(v / 2 ** (24 - 8 * k)) & 0xFF; };
  put32(0, 0x00010000);
  out[5] = tags.length;
  const offsets = new Map();
  let offset = 12 + 16 * tags.length;
  for (const tag of placed ?? tags) {
    offsets.set(tag, offset);
    offset += padded(tag);
  }
  let headAt = -1;
  tags.forEach((tag, i) => {
    const data = tables.get(tag);
    const at = offsets.get(tag);
    for (let k = 0; k < 4; k++) out[12 + i * 16 + k] = tag.charCodeAt(k);
    put32(12 + i * 16 + 4, sumOf(data, 0, data.length));
    put32(12 + i * 16 + 8, at);
    put32(12 + i * 16 + 12, data.length);
    out.set(data, at);
    if (tag === 'head') headAt = at;
  });
  if (headAt >= 0) put32(headAt + 8, (0xB1B0AFBA - sumOf(out, 0, out.length) + 0x100000000) % 0x100000000);
  return out;
}

/**
 * A program of `letters` in that order (glyph 0 first), `cmapTable` beside them. The first `full`
 * glyphs have a width of their own in hmtx, the rest take the last of those. `more` tables are
 * added, or take the place of those.
 */
function program(letters, cmapTable, { full = letters.length, longLoca = false, more = {}, placed = null } = {}) {
  const glyf = new Writer();
  const offsets = [];
  for (const letter of letters) {
    offsets.push(glyf.out.length);
    glyf.write(letter.outline);
    if (letter.outline.length % 2 === 1) glyf.byte(0);
  }
  offsets.push(glyf.out.length);
  const loca = new Writer();
  offsets.forEach((o) => (longLoca ? loca.w32(o) : loca.w16(o / 2)));
  const head = new Uint8Array(54);
  head[1] = 1; head[19] = 99; head[51] = longLoca ? 1 : 0;
  const hhea = new Uint8Array(36);
  hhea[1] = 1; hhea[34] = full >> 8; hhea[35] = full & 0xFF;
  const maxp = new Uint8Array(32);
  maxp[1] = 1; maxp[4] = letters.length >> 8; maxp[5] = letters.length & 0xFF; maxp[15] = 2;
  const hmtx = new Writer();
  letters.forEach((l, i) => (i < full ? hmtx.w16(l.width, l.bearing) : hmtx.w16(l.bearing)));
  const post = new Uint8Array(32);
  post[1] = 3;
  const os2 = new Uint8Array(96).fill(0x11);
  const tables = new Map([['head', head], ['hhea', hhea], ['maxp', maxp], ['loca', loca.bytes()], ['glyf', glyf.bytes()], ['hmtx', hmtx.bytes()], ['post', post], ['cmap', cmapTable], ['OS/2', os2]]);
  for (const [tag, data] of Object.entries(more)) tables.set(tag, data);
  return sfnt(tables, placed);
}

/** The tables of `font` by tag, with their checksums as the file gives them. */
function tablesOf(font) {
  const out = new Map();
  for (let i = 0; i < u16(font, 4); i++) {
    const record = 12 + i * 16;
    const tag = String.fromCharCode(...font.subarray(record, record + 4));
    const offset = u32(font, record + 8);
    out.set(tag, { data: font.slice(offset, offset + u32(font, record + 12)), sum: u32(font, record + 4) });
  }
  return out;
}

/** The tables of `font` by tag, checking each one's checksum and the whole file's on the way. */
function tables(font) {
  eq(sumOf(font, 0, font.length), 0xB1B0AFBA, "The whole file's checksum");
  const out = new Map();
  for (const [tag, { data, sum }] of tablesOf(font)) {
    const summed = tag === 'head' ? data.slice().fill(0, 8, 12) : data;
    eq(sumOf(summed, 0, summed.length), sum, `${tag} checksum`);
    out.set(tag, data);
  }
  return out;
}

function outlines(font) {
  const t = tables(font);
  const long = u16(t.get('head'), 50) === 1;
  const loca = t.get('loca');
  const glyf = t.get('glyf');
  const glyphs = u16(t.get('maxp'), 4);
  const offsets = Array.from({ length: glyphs + 1 }, (_, i) => (long ? u32(loca, i * 4) : u16(loca, i * 2) * 2));
  return Array.from({ length: glyphs }, (_, i) => glyf.slice(offsets[i], offsets[i + 1]));
}

/** The glyph each code 0 to 255 leads to in a program whose only cmap subtable is the (1, 0) one (the app's FontForgetting.symbolicGlyphs), written here apart. */
function symbolicGlyphs(font) {
  const table = tablesOf(font).get('cmap')?.data;
  if (!table || u16(table, 2) !== 1 || u16(table, 4) !== 1 || u16(table, 6) !== 0) return null;
  const at = u32(table, 8);
  const gids = new Array(256).fill(0);
  if (u16(table, at) === 0) for (let c = 0; c < 256; c++) gids[c] = table[at + 6 + c];
  else if (u16(table, at) === 6) for (let k = 0; k < u16(table, at + 8); k++) if (u16(table, at + 6) + k < 256) gids[u16(table, at + 6) + k] = u16(table, at + 10 + 2 * k);
  else return null;
  return gids;
}

/** A cmap table's first subtable, character → glyph. */
const pairsOf = (table) => Object.fromEntries(R.cmapPairs(table, 12, table.length));

/** `bytes` cut or filled out with zeros to `n` bytes (Kotlin's copyOf). */
const prefix = (bytes, n) => { const out = new Uint8Array(n); out.set(bytes.subarray(0, n)); return out; };

const utf16 = (c) => ascii(c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
const width = (w) => ascii(String(w));

// The letters of a word, glyph 0 aside: the parts of Ä (A and the dots) and of Ö (O and the dots).
const notdef = Letter(simple(0), 500, 10);
const a = Letter(simple(0x41), 600, 11);
const o = Letter(simple(0x4F, [20, -10, 580, 710], 9), 640, 20);
const dots = Letter(simple(0xDD, [100, 800, 300, 900]), 0, 100);
const x = Letter(simple(0x58), 600, 11);
const secret = Letter(simple(0x55, [-900, -900, 2000, 2000], 99), 1999, -900);
const secretPart = Letter(simple(0x56, [-800, -800, 1800, 1800], 77), 0, -800);

/** Ä made of `aAt` and `dotsAt`. */
const aUmlaut = (aAt, dotsAt) => Letter(composite([aAt, dotsAt]), 600, 11);

/** Ö made of `oAt` and `dotsAt`. */
const oUmlaut = (oAt, dotsAt) => Letter(composite([oAt, dotsAt], [20, -10, 580, 900]), 640, 20);

/** A one-byte font's record for each code: its letter and width (as the PDF writes them). */
const records = { A: 600, Ä: 600, Ö: 640, x: 600, Q: 1999 };

/** S: reordered by its codes in its one (1, 0) table, as LibreOffice writes them. */
function bySimpleCodes(font, letterOf, live) {
  const glyphs = R.read(font);
  const gids = symbolicGlyphs(font);
  const plan = R.plan(glyphs, live, 256, false, (code) => gids[code], (code) => [utf16(letterOf[code]), width(records[letterOf[code]])]);
  notNull(plan, 'a plan');
  const written = R.write(glyphs, plan);
  notNull(written, 'a program written');
  return [plan, written];
}

await test('two programs that differ only in the order of use come out the same', () => {
  // "QxÄ" then "Ö": Q, x, A, the dots, Ä, then O and Ö, as LibreOffice numbers them (parts after the first glyph that needs them).
  const first = program(
    [notdef, secret, x, a, dots, aUmlaut(3, 4), o, oUmlaut(6, 4), secretPart],
    cmap(1, 0, format0({ 1: 1, 2: 2, 3: 5, 4: 7 })),
  );
  const firstLetters = { 1: 'Q', 2: 'x', 3: 'Ä', 4: 'Ö' };
  // "ÖxÄ": another order, other numbers, no Q; some hmtx entries share a width; the tables placed
  // in another order in the file (LibreOffice places them otherwise from one document to the next);
  // and its codes in form 6, as LibreOffice 24.2 writes them where the whole subset, the redacted
  // pages' letters too, had a glyph past 255.
  const second = program(
    [notdef, o, dots, oUmlaut(1, 2), x, a, aUmlaut(5, 2)],
    cmap(1, 0, format6({ 1: 3, 2: 4, 3: 6 })),
    { full: 6, placed: ['cmap', 'OS/2', 'loca', 'head', 'hhea', 'glyf', 'hmtx', 'maxp', 'post'] },
  );
  const secondLetters = { 1: 'Ö', 2: 'x', 3: 'Ä' };
  // What stays is x, Ä and Ö in both.
  const [firstPlan, firstWritten] = bySimpleCodes(first, firstLetters, new Set([2, 3, 4]));
  const [secondPlan, secondWritten] = bySimpleCodes(second, secondLetters, new Set([1, 2, 3]));
  assert(sameBytes(firstWritten, secondWritten), 'The same bytes, whatever the order was');
  // Each letter has the same new code in both, by its record: x (0078), Ä (00C4), Ö (00D6).
  eq([firstPlan.codes[2], firstPlan.codes[3], firstPlan.codes[4]], [1, 2, 3], 'the first one\'s codes');
  eq([secondPlan.codes[2], secondPlan.codes[3], secondPlan.codes[1]], [1, 2, 3], 'the second one\'s codes');
  eq(firstPlan.codes[1], -1, 'Q goes');

  const glyphs = outlines(firstWritten);
  eq(glyphs.length, 7, 'glyph 0, x, Ä, Ö, then the parts');
  const t = tables(firstWritten);
  eq(pairsOf(t.get('cmap')), { 1: 1, 2: 2, 3: 3 }, 'Each new code leads to its glyph, in the order of the codes');
  assert(sameBytes(x.outline, prefix(glyphs[1], x.outline.length)), 'x is glyph 1');
  // The parts come after, by their digests; each composite leads to them.
  const dotsAt = [4, 5, 6].find((g) => sameBytes(prefix(glyphs[g], dots.outline.length), dots.outline));
  for (const glyph of [2, 3]) eq(u16(glyphs[glyph], 10 + 8 + 2), dotsAt, 'Each accented letter is made of its letter and the dots');
  // hmtx has a full entry for each glyph, its width and side bearing as they were.
  const hmtx = t.get('hmtx');
  eq(hmtx.length, 4 * 7, 'hmtx');
  eq([0, 1, 2, 3].map((g) => u16(hmtx, 4 * g)), [500, 600, 600, 640], 'widths');
  eq(u16(t.get('hhea'), 34), 7, 'hhea counts the glyphs');
  eq(u16(t.get('maxp'), 4), 7, 'maxp counts the glyphs');
});

await test('what the tables say of all the glyphs is of those left', () => {
  const font = program([notdef, secret, a, secretPart, x], cmap(1, 0, format0({ 1: 1, 2: 2, 3: 4 })));
  const [, written] = bySimpleCodes(font, { 1: 'Q', 2: 'A', 3: 'x' }, new Set([2, 3]));
  const t = tables(written);
  const head = t.get('head');
  eq([0, 1, 2, 3].map((k) => s16(head, 36 + 2 * k)), [10, 0, 400, 700], 'The box of the glyphs left');
  eq(head[19], 99, 'The rest of head as it was');
  const hhea = t.get('hhea');
  eq(u16(hhea, 10), 600, 'Widest');
  eq(s16(hhea, 12), 10, 'Least left side bearing');
  eq(s16(hhea, 14), 500 - (10 + 390), 'Least right side bearing');
  eq(s16(hhea, 16), 11 + 390, 'Furthest extent');
  const maxp = t.get('maxp');
  eq(u16(maxp, 6), 4, 'Most points');
  eq(u16(maxp, 8), 1, 'Most contours');
  eq(u16(maxp, 14), 2, 'What maxp says besides stays');
  const os2 = t.get('OS/2');
  assert(os2.subarray(42, 58).every((v) => v === 0), 'OS/2 no longer says which characters were in the font');
  eq([u16(os2, 64), u16(os2, 66)], [0, 0xFFFF], 'OS/2 first and last character');
  eq(os2[2], 0x11, 'The rest of OS/2 as it was');
  eq(u16(head, 50), 0, 'The short form of loca, as it fits');
  notNull(R.read(written), 'read back');
  // A box that is the one the PDF gives the font (LibreOffice 26 and cairo give the whole font's)
  // says nothing more, and stays as it was: here 0 0 0 0, the em being 99 units.
  const glyphs0 = R.read(font);
  const gids0 = symbolicGlyphs(font);
  const plan0 = R.plan(glyphs0, new Set([2, 3]), 256, false, (c) => gids0[c], (c) => [Uint8Array.of(c), width(600)]);
  const kept = tables(R.write(glyphs0, plan0, [5, 9, -5, -9])).get('head');
  eq([0, 1, 2, 3].map((k) => s16(kept, 36 + 2 * k)), [0, 0, 0, 0], 'The box the PDF gives stays');
  const other = tables(R.write(glyphs0, plan0, [-900, -900, 2000, 2000])).get('head');
  eq([0, 1, 2, 3].map((k) => s16(other, 36 + 2 * k)), [10, 0, 400, 700], "Another box is the subset's, the secret too: the box of those left");

  // A program too long for the short form gets the long one.
  const big = Letter(new Writer().w16(1, 0, 0, 10, 10, 0, 0).write(new Uint8Array(70_000)).bytes(), 600, 0);
  const bigToo = big.outline.slice();
  bigToo[30] = 1;
  const long = program([notdef, big, Letter(bigToo, 600, 0)], cmap(1, 0, format0({ 1: 1, 2: 2 })), { longLoca: true });
  const glyphs = R.read(long);
  const gids = symbolicGlyphs(long);
  const plan = R.plan(glyphs, new Set([1, 2]), 256, false, (c) => gids[c], (c) => [Uint8Array.of(c), width(600)]);
  const longWritten = R.write(glyphs, plan);
  eq(u16(tables(longWritten).get('head'), 50), 1, 'The long form of loca');
  eq(outlines(longWritten).length, 3, 'three glyphs');
});

await test('glyphs that look the same become one', () => {
  // Two codes that copy out as different letters but have the same glyph (a no-break space and a space).
  const blank = Letter(new Uint8Array(0), 250, 0);
  const font = program([notdef, blank, a, Letter(new Uint8Array(0), 250, 0)], cmap(1, 0, format0({ 1: 1, 2: 2, 3: 3 })));
  const glyphs = R.read(font);
  const gids = symbolicGlyphs(font);
  const letter = { 1: ' ', 2: 'A', 3: ' ' };
  const plan = R.plan(glyphs, new Set([1, 2, 3]), 256, false, (c) => gids[c], (c) => [utf16(letter[c]), width(600)]);
  eq([plan.codes[1], plan.codes[2], plan.codes[3]], [1, 2, 3], 'Three codes');
  eq(plan.order.length, 3, 'Two glyphs besides glyph 0');
  eq(plan.byCode[plan.codes[1]], plan.byCode[plan.codes[3]], 'the space and the no-break space share a glyph');
  // A composite font keeps a glyph for each code, as each code is its glyph's number.
  const identity = R.plan(glyphs, new Set([1, 2, 3]), 65536, true, (c) => c, (c) => [utf16(letter[c]), width(600)]);
  eq(identity.order.length, 4, 'a glyph for each code');
  eq([1, 2, 3].map((k) => identity.glyphOf[identity.order[k]]), [1, 2, 3], 'Each new code is its new glyph');
  eq(identity.byCode, null, 'no table of codes for a composite font');
  // Codes whose records are equal become one.
  const same = R.plan(glyphs, new Set([1, 3]), 256, false, (c) => gids[c], () => [utf16(' '), width(250)]);
  eq(same.codes[1], same.codes[3], 'equal records, one code');
});

await test('a font that finds its glyphs by its own tables keeps its codes and their characters', () => {
  // cairo's: codes are the letters' own, the program's (3, 1) table leads each character to its glyph, in the order of first use.
  const first = program([notdef, secret, x, a, dots, aUmlaut(3, 4)], cmap(3, 1, format4({ 81: 1, 120: 2, 65: 3, 0xC4: 5 })));
  const second = program([notdef, a, x, dots, aUmlaut(1, 3), o], cmap(3, 1, format4({ 65: 1, 120: 2, 0xC4: 4, 79: 5 })));
  // What stays: A, x and Ä, and the glyphs they lead to.
  const firstPlan = R.planGlyphs(R.read(first), [2, 3, 5]);
  const secondPlan = R.planGlyphs(R.read(second), [1, 2, 4]);
  const firstWritten = R.write(R.read(first), firstPlan);
  assert(sameBytes(firstWritten, R.write(R.read(second), secondPlan)), 'The same bytes, whatever the order was');
  const pairs = pairsOf(tables(firstWritten).get('cmap'));
  eq(Object.keys(pairs).map(Number).sort((p, q) => p - q), [65, 120, 0xC4], 'Q and O go with their glyphs');
  const glyphs = outlines(firstWritten);
  assert(sameBytes(a.outline, prefix(glyphs[pairs[65]], a.outline.length)), 'A leads to A');
  assert(sameBytes(x.outline, prefix(glyphs[pairs[120]], x.outline.length)), 'x leads to x');
  eq(glyphs.length, 5, 'glyph 0, A, x, the dots, Ä');
});

await test("programs that aren't fully understood give nothing", () => {
  const letters = [notdef, a, x];
  const mac = cmap(1, 0, format0({ 1: 1, 2: 2 }));
  notNull(R.read(program(letters, mac)), 'a program it knows');
  isNull(R.read(program(letters, mac, { more: { kern: new Uint8Array(8) } })), 'A table that lists something glyph by glyph');
  isNull(R.read(program([notdef, Letter(composite([1]), 600, 0)], mac)), 'A glyph made of itself');
  isNull(R.read(program([notdef, Letter(composite([5]), 600, 0)], mac)), "A glyph made of one the font hasn't");
  isNull(R.read(program([notdef, a, Letter(prefix(composite([1]), 14), 600, 0)], mac)), 'A composite glyph cut short');
  isNull(R.read(program(letters, mac, { more: { 'OS/2': new Uint8Array(60) } })), 'OS/2 too short to say its range of characters');
  const cff = new Uint8Array(6);
  cff[2] = 0x50; cff[5] = 3;
  isNull(R.read(program(letters, mac, { more: { maxp: cff } })), 'maxp of a font with PostScript outlines');
  const font = program(letters, mac);
  isNull(R.read(font.slice(0, font.length / 2)), 'Cut short');
  // Parts nested deeper than eight.
  const deep = [notdef, a];
  for (let k = 0; k < 9; k++) deep.push(Letter(composite([deep.length - 1]), 600, 0));
  isNull(R.read(program(deep, mac)), 'Parts nested deeper than eight');
  // A code leading to glyph 0 can't be given a code of its own.
  const glyphs = R.read(font);
  const gids = symbolicGlyphs(font);
  isNull(R.plan(glyphs, new Set([1, 9]), 256, false, (c) => gids[c], () => [Uint8Array.of(1)]), 'A code leading to glyph 0');
  const next = random(11);
  for (let run = 0; run < 300; run++) {
    const noise = font.slice();
    for (let k = 0; k < 20; k++) noise[Math.floor(next() * noise.length)] = Math.floor(next() * 256);
    const read = R.read(noise);
    const plan = read && R.planGlyphs(read, [1, 2]);
    if (plan) R.write(read, plan);
  }
  // Not a program at all.
  isNull(R.read(new Uint8Array(0)), 'nothing');
  isNull(R.read(ascii('OTTO and more bytes than twelve')), 'an OpenType font with PostScript outlines');
});

await test('parts made of parts are counted once each', async () => {
  const t = Date.now();
  // Glyph 2 is fourteen copies of a, glyph 3 fourteen of glyph 2, and so on eight deep: counted
  // part by part, that is 14^8 parts, half a minute's work; the points then pass what maxp can say.
  const nested = (copies) => {
    const letters = [notdef, a];
    for (let k = 0; k < 8; k++) letters.push(Letter(composite(Array(copies).fill(letters.length - 1)), 600, 0));
    return program(letters, cmap(1, 0, format0({ 1: 9 })));
  };
  const many = R.read(nested(14));
  isNull(R.write(many, R.planGlyphs(many, [9])), 'More points than maxp can say');
  // Two copies at each level: 2^8 copies of a's 4 points, written.
  const few = R.read(nested(2));
  const written = R.write(few, R.planGlyphs(few, [9]));
  const maxp = tables(written).get('maxp');
  eq(u16(maxp, 10), 4 * 256, 'Most points of a glyph made of parts');
  eq(u16(maxp, 12), 256, 'Most contours of a glyph made of parts');
  assert(Date.now() - t < 5000, `under 5 s (the app's limit), took ${Date.now() - t} ms`);
});

await test('records are placed by their bytes and codes written again', () => {
  const record = (...fields) => fields.map(ascii);
  eq(list(R.places([record('0061', '500'), record('0041', '600'), record('0041', '700'), record('0041', '600'), record('00E9', '1')])), [2, 0, 1, 0, 3], 'places');
  // Bytes count as unsigned numbers: 0xE9 after 0x41.
  eq(list(R.places([[Uint8Array.of(0xE9)], [Uint8Array.of(0x41)]])), [1, 0], 'unsigned');

  const codes = new Int32Array(256).fill(-1);
  codes[0x41] = 1;
  codes[0x42] = 7;
  eq(list(R.recoded(ascii('ABA'), 1, codes)), [1, 7, 1], 'recoded');
  isNull(R.recoded(ascii('AC'), 1, codes), 'A code with no new one');
  const wide = new Int32Array(65536).fill(-1);
  wide[0x0102] = 0x0003;
  eq(list(R.recoded(Uint8Array.of(1, 2, 1, 2), 2, wide)), [0, 3, 0, 3], 'two bytes a code');
  isNull(R.recoded(Uint8Array.of(1, 2, 1), 2, wide), 'Not a whole number of codes');
  eq(list(R.recoded(new Uint8Array(0), 2, wide)), [], 'Nothing to show stays nothing');

  const tag = R.tag(Uint8Array.of(1, 2, 3));
  assert(/^[A-Z]{6}$/.test(tag), `six capitals: ${tag}`);
  eq(R.tag(Uint8Array.of(1, 2, 3)), tag, 'the same program, the same tag');
  assert(R.tag(Uint8Array.of(1, 2, 4)) !== tag, 'another program, another tag');
});

await test('a tag never begins with the letters MuPDF takes for a DynaLab font', () => {
  const program = (number) => Uint8Array.of(number >>> 24, (number >>> 16) & 0xFF, (number >>> 8) & 0xFF, number & 0xFF);
  // Node's own SHA-256, not the one tag() uses.
  const plain = (bytes) => Array.from(createHash('sha256').update(bytes).digest().subarray(0, 6), (b) => String.fromCharCode(0x41 + (b % 26))).join('');
  for (let number = 0; number < 100_000; number++) {
    const tag = R.tag(program(number));
    assert(/^[A-Z]{6}$/.test(tag), `six capitals: ${tag}`);
    assert(!tag.startsWith('DF') && !tag.startsWith('DLC'), `not DynaLab: ${tag}`);
  }
  // A program whose plain hash would begin DF gets another tag, the same one every time; any other keeps its plain tag.
  let unlucky = 0;
  while (!plain(program(unlucky)).startsWith('DF')) unlucky++;
  assert(plain(program(unlucky)) !== R.tag(program(unlucky)), `another tag than the plain ${plain(program(unlucky))}`);
  eq(R.tag(program(unlucky)), R.tag(program(unlucky)), 'the same tag every time');
  let lucky = 0;
  while (plain(program(lucky)).startsWith('DF') || plain(program(lucky)).startsWith('DLC')) lucky++;
  eq(R.tag(program(lucky)), plain(program(lucky)), 'the plain tag');
});

await test('a name is DynaLab to MuPDF where its real part or its tag says so, and only then are names not alike', () => {
  // Word for word MuPDF's is_dynalab: case counts, DF and DLC at the start or after the plus, HuaTian and MingLi anywhere.
  for (const name of ['DFAAAA+DejaVuSans', 'DLCAAA+DejaVuSans', 'BAAAAA+DFDejaVuSans', 'BAAAAA+DLCDejaVuSans', 'BAAAAA+DejaVuSansHuaTian', 'BAAAAA+MingLiU', 'DF', 'DFDejaVuSans']) {
    assert(R.dynaLab(name), `${name} is DynaLab`);
  }
  for (const name of ['DLAAAA+DejaVuSans', 'ADFAAA+DejaVuSans', 'DEAAAA+DejaVuSans', 'FDAAAA+DejaVuSans', 'dfDejaVuSans', 'HUATIA+DejaVuSans', 'MINGLI+DejaVuSans', 'XYZABC+DejaVuSans', 'DejaVuSans']) {
    assert(!R.dynaLab(name), `${name} is not DynaLab`);
  }
  assert(!R.namesAlike('DFAAAA+DejaVuSans', 'XYZABC+DejaVuSans'), 'DynaLab before, not after');
  assert(!R.namesAlike('XYZABC+DejaVuSans', 'DFAAAA+DejaVuSans'), 'not DynaLab before, DynaLab after');
  assert(R.namesAlike('ABCDEF+DFKaiShu', 'GHIJKL+DFKaiShu'), 'DynaLab by the real part both times');
  assert(R.namesAlike('ABCDEF+DejaVuSans', 'GHIJKL+DejaVuSans'), 'neither');
});

await test('a pinned code keeps its number and the others are numbered around it', () => {
  // Four letters, the one at code 3 pinned (code 32 in a real font). Whatever order the others
  // were first used in, A stays 3 and the others take 1, 2 and 4 by their records.
  const plain = { Ö: o, x, A: a, Ä: Letter(simple(0x44, [10, 0, 400, 800]), 600, 11) };
  const planned = (codes, pinned, live = codes.map((_, i) => i + 1)) => {
    const font = program([notdef, ...codes.map((c) => plain[c])], cmap(1, 0, format0(Object.fromEntries(codes.map((_, i) => [i + 1, i + 1])))));
    const glyphs = R.read(font);
    const plan = R.plan(glyphs, live, 256, false, (code) => code, (code) => [utf16(codes[code - 1]), width(600)], pinned);
    return plan ? [plan, R.write(glyphs, plan)] : null;
  };
  const [one, oneWritten] = planned(['Ö', 'x', 'A', 'Ä'], 3);
  const [two, twoWritten] = planned(['x', 'Ä', 'A', 'Ö'], 3);
  assert(sameBytes(oneWritten, twoWritten), 'The same bytes, whatever the order of the others');
  eq(one.codes[3], 3, 'A keeps its number');
  eq([one.codes[2], one.codes[4], one.codes[1]], [1, 2, 4], 'The others by their records: x (0078), Ä (00C4), Ö (00D6)');
  eq([two.codes[1], two.codes[2], two.codes[4]], [1, 2, 4], 'the same in the other order');
  eq(one.order.length, 5, 'Glyph 0 and a glyph for each code: nothing is left empty');
  // Without a pinned code the same fonts are numbered by their records alone.
  const unpinned = (() => {
    const font = program([notdef, o, x, a, plain.Ä], cmap(1, 0, format0({ 1: 1, 2: 2, 3: 3, 4: 4 })));
    return R.plan(R.read(font), [1, 2, 3, 4], 256, false, (code) => code, (code) => [utf16('ÖxAÄ'[code - 1]), width(600)]);
  })();
  eq([1, 2, 3, 4].map((code) => unpinned.codes[code]), [4, 2, 1, 3], 'A, x, Ä, Ö by their records');
  // Too few others to fill the numbers below the pinned code: none.
  isNull(planned(['Ö', 'x', 'A', 'Ä'], 4, [3, 4]), 'too few others');
  // A pinned letter that is not live, or code 0: none.
  isNull(planned(['Ö', 'x', 'A', 'Ä'], 3, [1, 2, 4]), 'a pinned code that is not live');
  isNull(planned(['Ö', 'x', 'A', 'Ä'], 0), 'code 0 pinned');
  // A pinned letter whose record another code has too: none (the two would be one code).
  const twin = program([notdef, a, a, x], cmap(1, 0, format0({ 1: 1, 2: 2, 3: 3 })));
  isNull(R.plan(R.read(twin), [1, 2, 3], 256, false, (code) => code, (code) => [utf16(code === 3 ? 'x' : 'A'), width(600)], 2), 'a twin of the pinned record');
  // newNumbers on its own, the way cff-reordering.js and type1-reordering.js use it: equal records are one number.
  const rec = (...fields) => fields.map(ascii);
  eq(list(R.newNumbers([rec('b'), rec('a'), rec('a'), rec('c')], [4, 5, 6, 9], -1)), [2, 1, 1, 3], 'equal records, one number');
  eq(list(R.newNumbers([rec('c'), rec('a'), rec('b'), rec('d')], [1, 2, 3, 4], 2)), [3, 2, 1, 4], 'the pinned one keeps its number, the others go around it');
});

await test("the box of a program's glyphs and the edges of a font box it reaches", () => {
  // 1000 units to the em: the glyphs' box is the extremes of their headers, the empty glyph none.
  const head = new Uint8Array(54);
  head[1] = 1; head[18] = 0x03; head[19] = 0xE8;
  const mac = cmap(1, 0, format0({ 1: 1, 2: 2 }));
  const both = R.read(program([notdef, secret, x], mac, { more: { head } }));
  eq(both.unitsPerEm, 1000, 'units to the em');
  eq(both.box(), [-900, -900, 2000, 2000], 'the extremes of the headers');
  const without = R.read(program([notdef, x], mac, { more: { head } }));
  eq(without.box(), [10, 0, 400, 700], 'without the glyph that reaches further');
  isNull(R.read(program([Letter(new Uint8Array(0), 500, 0)], mac, { more: { head } })).box(), 'No glyph has an outline');
  // A glyph whose header says no contours has no box, whatever its header holds (an empty glyph that still has a header).
  const hollow = Letter(new Writer().w16(0, 0xEC78, 0xEC78, 0x1388, 0x1388, 0).bytes(), 500, 0);
  eq(R.read(program([notdef, hollow, x], mac, { more: { head } })).box(), [10, 0, 400, 700], 'a glyph with no contours is left out');

  const fontBox = [-900, -900, 2000, 2000];
  eq(R.touched(both.box(), 1000, fontBox), [true, true, true, true], 'Every edge is reached by the glyph the writer took the box from');
  eq(R.touched(without.box(), 1000, fontBox), [false, false, false, false], 'Once that glyph is gone, no edge is');
  // Writers round the box: a unit of the font's own and a thousandth of the em still count; corners in any order.
  eq(R.touched([-901, -900, 2001, 2000], 1000, [2000, 2000, -900, -900]), [true, true, true, true], 'rounded, corners the other way');
  eq(R.touched([10, 5, 5, 5], 1000, [10, 50, 400, 700]), [true, false, false, false], 'only the left edge');
  // In a font of 2048 units to the em, the box is in thousandths of that.
  eq(R.touched([-2048, 0, 4096, 4096], 2048, [-1000, 0, 2000, 2000]), [true, true, true, true], '2048 units to the em');
  eq(R.touched(null, 1000, fontBox), [false, false, false, false], 'Nothing without a box');
  eq(R.touched([0, 0, 1, 1], 0, fontBox), [false, false, false, false], 'or a size');
  eq(R.touched([0, 0, 1, 1], 1000, [0, 0, NaN, 1]), [false, false, false, false], 'or a box that is no numbers');
  eq(R.touched([0, 0, 1000], 1000, [0, 0, 1000, 1000]), [false, false, false, false], 'or a box of three numbers');
  eq(R.touched([0, 0, 1000, 1000], 1000, [0, 0, 1000]), [false, false, false, false], 'or a font box of three');
  eq(R.touched([0, 0, 1000, 1000, 0], 1000, [0, 0, 1000, 1000]), [false, false, false, false], 'or a box of five');
  // write() leaves the head box alone where it is the font's box to the writers' rounding (every edge touched), and writes the box of the glyphs left where it is not.
  const rounded = head.slice();
  [-901, -899, 2001, 2000].forEach((v, k) => { rounded[36 + 2 * k] = (v >> 8) & 0xFF; rounded[37 + 2 * k] = v & 0xFF; });
  const written = (headTable, live) => {
    const glyphs = R.read(program([notdef, secret, x], mac, { more: { head: headTable } }));
    const plan = R.plan(glyphs, live, 256, false, (code) => code, (code) => [Uint8Array.of(code), width(600)]);
    const out = tables(R.write(glyphs, plan, fontBox)).get('head');
    return [0, 1, 2, 3].map((k) => s16(out, 36 + 2 * k));
  };
  eq(written(rounded, [1, 2]), [-901, -899, 2001, 2000], 'the head box that is the font box stays as it was');
  eq(written(rounded, [2]), [-901, -899, 2001, 2000], 'also where the glyphs left no longer reach the edges: it says nothing the PDF does not');
  eq(written(head, [2]), [10, 0, 400, 700], 'a head box that is not the font box is the box of the glyphs left');
  // One edge missing is no font box: a box that is the font box on three edges only is rewritten.
  const three = head.slice();
  [-901, -899, 2001, 1500].forEach((v, k) => { three[36 + 2 * k] = (v >> 8) & 0xFF; three[37 + 2 * k] = v & 0xFF; });
  eq(written(three, [1, 2]), [-900, -900, 2000, 2000], 'three edges alike are not the font box');
});

await test('names that rise and stay under the count are the order', () => {
  // gid1 gid2 gid3 gid4 for four codes: the names are the first use itself.
  assert(R.ordinal([1, 2, 3, 4], 5), 'one to four');
  // Gaps are still the order (a number is used once, in rising order), as long as all stay under the count.
  assert(R.ordinal([1, 3, 5], 5), 'with gaps');
  // One emoji whose glyph number lies far above the count is not.
  assert(!R.ordinal([381], 2), 'one far above');
  assert(!R.ordinal([381, 883, 168, 182], 5), 'four far above');
  // Not rising: the names don't say the order.
  assert(!R.ordinal([2, 1, 3], 5), 'not rising');
  assert(!R.ordinal([1, 1], 5), 'twice');
  assert(!R.ordinal([], 5), 'none');
  // The same read off names: one prefix and decimal digits.
  assert(R.ordinalNames(['gid1', 'gid3', 'gid4'], 5), 'a prefix and rising digits');
  assert(R.ordinalNames(['7', '9'], 10), 'digits only');
  assert(R.ordinalNames(['g100', 'g200', 'g300'], 1000), 'three digits');
  assert(!R.ordinalNames(['gid1', 'git3'], 5), 'another prefix');
  assert(!R.ordinalNames(['gid1', 'gid'], 5), 'a name with no digits');
  assert(!R.ordinalNames(['gid1', 'gid4000'], 5), 'one past the count');
  assert(!R.ordinalNames(['gid1234567890'], 2000000000000), 'more than nine digits');
  assert(!R.ordinalNames(['gid1', 'gid1'], 5), 'a number twice');
  assert(!R.ordinalNames([], 5), 'no names');
  assert(!R.ordinalNames(['a1b2'], 5), 'digits in the middle');
});

await test('a tick that throws stops what guarding runs, and is not taken for damage', async () => {
  let calls = 0;
  eq(await R.guarding(() => { calls++; }, async (check) => { await check(); await check(); return 7; }), 7, 'the value');
  eq(calls, 2, 'each check calls the tick');
  eq(await R.guarding(null, async (check) => (check === null ? 8 : 0)), 8, 'without a tick there is no check');
  // Damage (a read past the end, anything thrown that is not the tick's) gives null.
  isNull(await R.guarding(() => {}, async () => { throw new RangeError('Past the end'); }), 'damage');
  isNull(await R.guarding(() => {}, async () => { throw new TypeError('not a function'); }), 'any other error is damage too: refused');
  // What the tick throws comes through as it was thrown, not as null (the damage the same run turns into null).
  const stop = new Error('stop');
  let seen = null;
  try {
    await R.guarding(() => { throw stop; }, async (check) => { await check(); return 2; });
  } catch (e) {
    seen = e;
  }
  assert(seen === stop, "the tick's own error, not null");
  // A tick that is a promise is awaited, and what it rejects with comes through too.
  seen = null;
  try {
    await R.guarding(() => Promise.reject(stop), async (check) => { await check(); return 2; });
  } catch (e) {
    seen = e;
  }
  assert(seen === stop, 'a rejected tick');
});

// =================================================================================================
// CffReorderingTest (cff-reordering.js; the app's CffReorderingTest, ported case for case)
// =================================================================================================

/** A byte string from numbers (each its low eight bits), as the app's test writes bytes(...). */
const bytes = (...values) => Uint8Array.from(values, (v) => v & 0xFF);
const cat = (...parts) => {
  const out = [];
  for (const part of parts) for (const v of part) out.push(v);
  return Uint8Array.from(out);
};
const latin1Text = (b) => Array.from(b, (v) => String.fromCharCode(v)).join('');
/** Java's String.hashCode. */
const javaHash = (text) => [...text].reduce((h, c) => (Math.imul(31, h) + c.charCodeAt(0)) | 0, 0);

function cffNumber(value, wide = false) {
  if (wide) return bytes(29, value >> 24, value >> 16, value >> 8, value);
  if (value >= -107 && value <= 107) return bytes(value + 139);
  if (value >= 108 && value <= 1131) return bytes(((value - 108) >> 8) + 247, value - 108);
  if (value >= -1131 && value <= -108) return bytes(((-value - 108) >> 8) + 251, -value - 108);
  return bytes(28, value >> 8, value);
}

/** An INDEX with two-byte places, as cairo writes them (four-byte ones where the data is longer than they reach). */
function cffIndex(items) {
  const out = [items.length >> 8, items.length & 0xFF];
  if (!items.length) return Uint8Array.from(out);
  const width = items.reduce((sum, item) => sum + item.length, 1) > 0xFFFF ? 4 : 2;
  out.push(width);
  let at = 1;
  for (let i = 0; i <= items.length; i++) {
    for (let shift = width - 1; shift >= 0; shift--) out.push(Math.floor(at / 2 ** (8 * shift)) & 0xFF);
    if (i < items.length) at += items[i].length;
  }
  return cat(Uint8Array.from(out), ...items);
}

const lineTo = bytes(5);
const moveTo = bytes(21);
const endChar = bytes(14);
const giveBack = bytes(11);

/** An outline of its own: one line, which only the glyph `n` draws. */
const cffOutline = (n) => cat(cffNumber(n), cffNumber(0), moveTo, cffNumber(50), cffNumber(n), lineTo, endChar);

/** A piece of outline for a subroutine: one line, which only the subroutine `n` draws. */
const piece = (n) => cat(cffNumber(n), cffNumber(n), lineTo, giveBack);

/** The call of the subroutine `n` of a list with fewer than 1240 of them. */
const call = (n, global = false) => cat(cffNumber(n - 107), bytes(global ? 29 : 10));

/**
 * A font as cairo writes one: header, name, first dictionary, strings, global subroutines, charset,
 * `names` keyed (its own encoding with `codes`, format 0) or (`cid`) keyed by CID (charset in one
 * run, one font dictionary, one run of glyphs), outlines, private dictionary and its local
 * subroutines right after it. `gap` bytes of 0xAA lie between the parts, the places are written in
 * the fewest bytes (`wide`: five), `extra` is an entry added to the first dictionary.
 * `charsetId` and `encodingId` put a number (a predefined list's) in place of where they stand.
 */
function cffFont(glyphs, {
  names = null, codes = null, cid = false, globals = [], locals = [], gap = 0, wide = false, extra = new Uint8Array(0), header = 4,
  cidCount = glyphs.length, glyphCids = null, fontCount = 1, named = ['1.0', 'Notice'], tag = null, forceOwn = false, namesFirst = false,
  charsetId = null, encodingId = null, encodingBytes = null, fdExtra = new Uint8Array(0), subrsGap = 0, pickBytes = null,
} = {}) {
  const dictionary = [...(cid ? ['Adobe', 'Identity'] : []), ...named];
  const glyphNames = [...new Set((names ?? []).filter((name) => forceOwn || Cff.standardId(name) < 0))];
  const own = namesFirst ? [...glyphNames, ...dictionary] : [...dictionary, ...glyphNames];
  const sidOf = (text) => {
    const standard = forceOwn ? -1 : Cff.standardId(text);
    return standard >= 0 ? standard : 391 + own.indexOf(text);
  };
  const ids = cid ? glyphCids ?? Array.from({ length: glyphs.length - 1 }, (_, i) => i + 1) : names.map(sidOf);
  const pad = new Uint8Array(gap).fill(0xAA);
  const head = cat(bytes(1, 0, header, 3), new Uint8Array(header - 4).fill(0xBB));
  const name = cffIndex([ascii((tag ? `${tag}+` : '') + 'Test-Font')]);
  const strings = cffIndex(own.map((text) => latin1(text)));
  const shared = cffIndex(globals);
  const list = cid && glyphCids === null
    ? bytes(2, ids[0] >> 8, ids[0], (ids.length - 1) >> 8, ids.length - 1)
    : cat(bytes(0), ...ids.map((id) => bytes(id >> 8, id)));
  const encoding = cid ? new Uint8Array(0) : encodingBytes ?? cat(bytes(0, codes.length), bytes(...codes));
  const pick = cid ? pickBytes ?? bytes(3, 0, 1, 0, 0, 0, glyphs.length >> 8, glyphs.length) : new Uint8Array(0);
  const outlines = cffIndex(glyphs);
  // The private dictionary: a default width of 500 and, right after it, its subroutines.
  const first = cat(cffNumber(500), bytes(20));
  const priv = locals.length ? cat(first, bytes(28, 0, first.length + 4 + subrsGap, 19)) : first;
  const routines = locals.length ? cat(new Uint8Array(subrsGap).fill(0xAA), cffIndex(locals)) : new Uint8Array(0);
  let top = new Uint8Array(0);
  for (let round = 0; round < 8; round++) {
    let at = head.length + name.length + cffIndex([top]).length;
    const place = (part, padded = true) => {
      if (padded) at += gap;
      const here = at;
      at += part.length;
      return here;
    };
    // The first four lists follow one another; the padding comes after them.
    place(strings, false);
    place(shared, false);
    const listAt = place(list);
    const codesAt = place(encoding);
    const pickAt = place(pick);
    const outlinesAt = place(outlines);
    const dictionariesAt = at + gap;
    const fontDictionary = (privateAt) => cat(fdExtra, cffNumber(priv.length, wide), cffNumber(privateAt, true), bytes(18));
    const sizeOfFonts = cid ? cffIndex(Array.from({ length: fontCount }, () => fontDictionary(0))).length : 0;
    const privateAt = dictionariesAt + (cid ? sizeOfFonts + gap : 0);
    const dictionaries = cid ? cffIndex(Array.from({ length: fontCount }, () => fontDictionary(privateAt))) : new Uint8Array(0);
    const t = [];
    if (cid) t.push(cffNumber(391 + own.indexOf('Adobe')), cffNumber(391 + own.indexOf('Identity')), cffNumber(0), bytes(12, 30));
    t.push(cffNumber(391 + own.indexOf(named[0])), bytes(0));
    t.push(cffNumber(391 + own.indexOf(named[1])), bytes(1));
    t.push(cffNumber(-100), cffNumber(-200), cffNumber(1000), cffNumber(900), bytes(5));
    t.push(bytes(30, 0x0a, 0x00, 0x1f), cffNumber(0), cffNumber(0), bytes(30, 0x0a, 0x00, 0x1f), cffNumber(0), cffNumber(0), bytes(12, 7));
    t.push(extra);
    if (cid && cidCount !== null) t.push(cffNumber(cidCount, true), bytes(12, 34));
    t.push(cffNumber(charsetId ?? listAt, wide), bytes(15));
    if (!cid) t.push(cffNumber(encodingId ?? codesAt, wide), bytes(16));
    if (cid) t.push(cffNumber(pickAt, wide), bytes(12, 37), cffNumber(dictionariesAt, wide), bytes(12, 36));
    t.push(cffNumber(outlinesAt, wide), bytes(17));
    if (!cid) t.push(cffNumber(priv.length), cffNumber(privateAt, wide), bytes(18));
    const made = cat(...t);
    if (sameBytes(made, top)) {
      const all = [head, name, cffIndex([top]), strings, shared, pad, list, pad, encoding, pad, pick, pad, outlines, pad];
      if (cid) all.push(dictionaries, pad);
      all.push(priv, routines);
      return cat(...all);
    }
    top = made;
  }
  throw new Error("The first dictionary's size doesn't settle");
}

const cffRead = (program, tag = null) => Cff.read(program, tag);

// ---- A font keyed by name: the codes stay, the glyphs come in the order of their codes ----

const seven = [endChar, ...[1, 2, 3, 4, 5, 6].map(cffOutline)];

/** The same glyphs (name, code) of `order`, as written by a font that first used its glyphs in that order with `dead` other glyphs that went. */
function cffNamed(order, { dead = 0, globals = [], locals = [], gap = 0, wide = false } = {}) {
  const all = [...order, ...Array.from({ length: dead }, (_, i) => [`gone${i + 1}`, 151 + i])];
  const glyphs = [endChar, ...all.map(([name]) => cffOutline(javaHash(name) & 0xFF))];
  return cffFont(glyphs, { names: all.map((p) => p[0]), codes: all.map((p) => p[1]), globals, locals, gap, wide });
}

async function cffPlanOf(program, live) {
  const source = cffRead(program);
  if (!source) return null;
  const plan = await Cff.planNamed(source, live);
  return plan ? [source, plan] : null;
}

/** Where the glyph named `name` stands in `program`. */
const cffGlyphOf = (program, name) => {
  const found = cffRead(program).glyphsNamed(name);
  eq(found.length, 1, `one glyph named ${name}`);
  return found[0];
};

/** What the program `written` says of its glyphs and codes, read by cff-reordering.js's own parser. */
function cffInfo(written) {
  const font = Cff.parse(written);
  return { names: Array.from(font.ids, (id) => font.string(id)), codes: font.encoding ? font.encoding.codes : null, font };
}

await test("the 391 standard strings of the format are the format's", () => {
  eq(Cff.STRINGS.length, 391, 'how many');
  eq(Cff.STANDARD, 391, 'the first string a font has of its own');
  eq([0, 1, 2, 17, 26, 34, 59, 66, 91, 95, 96, 228, 229, 378, 379, 382, 390].map((sid) => Cff.STRINGS[sid]),
    ['.notdef', 'space', 'exclam', 'zero', 'nine', 'A', 'Z', 'a', 'z', 'asciitilde', 'exclamdown', 'zcaron', 'exclamsmall', 'Ydieresissmall', '001.000', '001.003', 'Semibold'], 'known numbers');
  eq(new Set(Cff.STRINGS).size, 391, 'no string twice');
  eq(Cff.standardId('A'), 34, 'a name');
  eq(Cff.standardId('alpha.alt'), -1, 'not a standard name');
  eq(Cff.STRINGS.slice(379), ['001.000', '001.001', '001.002', '001.003', 'Black', 'Bold', 'Book', 'Light', 'Medium', 'Regular', 'Roman', 'Semibold'], 'the last twelve');
});

await test('a font named by its glyphs comes out the same whatever order and glyphs the document had before', async () => {
  const letters = [['B', 66], ['A', 65], ['alpha.alt', 200], ['D', 68], ['C', 67], ['beta.alt', 201]];
  const one = cffNamed(letters);
  // The first use came in another order, with glyphs that only a page that went showed, the program's places other bytes.
  const other = cffNamed([['D', 68], ['gone-first', 99], ['beta.alt', 201], ['C', 67], ['B', 66], ['alpha.alt', 200], ['A', 65]], { dead: 3, gap: 5, wide: true });
  const liveOf = (program) => new Map([[65, cffGlyphOf(program, 'A')], [67, cffGlyphOf(program, 'C')], [200, cffGlyphOf(program, 'alpha.alt')], [201, cffGlyphOf(program, 'beta.alt')]]);
  const [sourceOne, planOne] = await cffPlanOf(one, liveOf(one));
  const [sourceOther, planOther] = await cffPlanOf(other, liveOf(other));
  const writtenOne = Cff.write(sourceOne, planOne);
  const writtenOther = Cff.write(sourceOther, planOther);
  assert(sameBytes(writtenOne, writtenOther), 'the same bytes');
  assert(Cff.holds(sourceOne, planOne, writtenOne), 'the first holds');
  assert(Cff.holds(sourceOther, planOther, writtenOther), 'the other holds');
  // Glyph 0, then the glyphs in the order of their codes, with the codes they had.
  const info = cffInfo(writtenOne);
  eq(info.names.map((n) => n ?? '.notdef'), ['.notdef', 'A', 'C', 'alpha.alt', 'beta.alt'], 'names');
  eq([65, 67, 200, 201].map((code) => info.codes[code]), [1, 2, 3, 4], 'codes');
  // No other code, and none of the glyphs that went.
  eq(Array.from(info.codes).filter((glyph) => glyph !== 0).length, 4, 'four codes');
  eq(writtenOne.length, writtenOther.length, 'as long');
});

await test("nothing of the old program's places or padding is left", async () => {
  const one = cffNamed([['B', 66], ['A', 65]], { dead: 2, gap: 16 });
  const [source, plan] = await cffPlanOf(one, new Map([[65, cffGlyphOf(one, 'A')]]));
  const out = Cff.write(source, plan);
  eq(latin1Text(out).indexOf('ªªª'), -1, 'no padding');
  eq(latin1Text(out).indexOf('gone'), -1, 'no name of a glyph that went');
  // The places of the parts are five bytes each in the first dictionary, whatever size they were.
  const tight = cffNamed([['B', 66], ['A', 65]], { dead: 2 });
  const [s2, p2] = await cffPlanOf(tight, new Map([[65, cffGlyphOf(tight, 'A')]]));
  assert(sameBytes(out, Cff.write(s2, p2)), 'the same with no padding');
  // A second time over the result changes nothing.
  const again = cffRead(out);
  const second = await Cff.planNamed(again, new Map([[65, again.glyphsNamed('A')[0]]]));
  assert(sameBytes(out, Cff.write(again, second)), 'a second run changes nothing');
});

await test('a subroutine only a glyph that went called is one byte in the new program, and one a glyph that stays calls is kept', async () => {
  const globals = [0, 1, 2, 3].map((i) => piece(10 + i));
  const locals = [0, 1, 2, 3, 4, 5].map((i) => piece(20 + i));
  // Glyph A calls local 3 and global 2 (which calls local 1); glyph B, which goes, calls local 4 and global 0.
  const inA = cat(cffNumber(1), cffNumber(2), moveTo, call(3), call(2, true), endChar);
  const globalCallingLocal = cat(cffNumber(1), cffNumber(1), lineTo, call(1), giveBack);
  const globalsWith = globals.slice();
  globalsWith[2] = globalCallingLocal;
  const inB = cat(cffNumber(1), cffNumber(2), moveTo, call(4), call(0, true), endChar);
  const font = cffFont([endChar, inA, inB], { names: ['A', 'B'], codes: [65, 66], globals: globalsWith, locals });
  const source = cffRead(font);
  const plan = await Cff.planNamed(source, new Map([[65, 1]]));
  const out = Cff.write(source, plan);
  assert(Cff.holds(source, plan, out), 'holds');
  const made = Cff.parse(out);
  [false, false, true, false].forEach((used, i) => {
    const routine = made.global.index;
    eq(list(out.slice(routine.starts[i], routine.starts[i + 1])), list(used ? globalCallingLocal : bytes(11)), `global ${i}`);
  });
  [false, true, false, true, false, false].forEach((used, i) => {
    const routine = made.locals[0].index;
    eq(list(out.slice(routine.starts[i], routine.starts[i + 1])), list(used ? locals[i] : bytes(11)), `local ${i}`);
  });
  // The counts stay: numbers that call a routine depend on them.
  eq(made.global.index.count, 4, 'global count');
  eq(made.locals[0].index.count, 6, 'local count');
  // The private dictionary is as it was, with the subroutines right after it.
  eq(cffRead(out).privateSize, cffRead(font).privateSize, 'the private dictionary');
});

await test("any byte of the result that doesn't say what was planned is found on reading back", async () => {
  const globals = [0, 1, 2, 3].map((i) => piece(10 + i));
  const locals = [0, 1, 2, 3, 4, 5].map((i) => piece(20 + i));
  const glyph = (...calls) => cat(cffNumber(1), cffNumber(2), moveTo, ...calls, endChar);
  const glyphs = [endChar, glyph(call(3), call(2, true)), glyph(call(4), call(0, true)), glyph(call(5), call(3, true))];
  const byName = cffFont(glyphs, { names: ['A', 'B', 'alpha.alt'], codes: [65, 66, 200], globals, locals });
  const byCid = cffFont(glyphs, { cid: true, globals, locals });
  const nameSource = cffRead(byName);
  const namePlan = await Cff.planNamed(nameSource, new Map([[65, 1], [200, 3]]));
  const cidSource = cffRead(byCid);
  const cidPlan = await Cff.planCid(cidSource, [1, 3], -1, null, (code) => [bytes(code)]);
  for (const [what, source, plan] of [['by name', nameSource, namePlan], ['by CID', cidSource, cidPlan]]) {
    const out = Cff.write(source, plan);
    assert(Cff.holds(source, plan, out), `holds ${what}`);
    const made = cffRead(out);
    // Every byte changed, one at a time: all are found but the header's minor version and offset size, the program's name
    // (copied as it is, and no part of the order) and, by CID, the count the charset's last run says too many of.
    const allowed = new Set([1, 3]);
    for (let at = made.font.top.at - 9; at < made.font.top.at; at++) allowed.add(at);
    if (made.cidKeyed) allowed.add(made.font.charsetAt + 3).add(made.font.charsetAt + 4);
    const missed = [];
    for (let at = 0; at < out.length; at++) {
      const bad = out.slice();
      bad[at] ^= 0x55;
      if (Cff.holds(source, plan, bad) && !allowed.has(at)) missed.push(at);
    }
    eq(missed, [], `bytes whose change is not found ${what}`);
    // Bytes after the end are no part.
    assert(!Cff.holds(source, plan, cat(out, bytes(0))), `bytes after the end ${what}`);
  }
  // A plan of other glyphs in another order, or other subroutines kept, is not what was written.
  const out = Cff.write(nameSource, namePlan);
  const other = new Cff.Plan(Int32Array.of(0, namePlan.order[2], namePlan.order[1]), null, Int32Array.of(0, 200, 65), namePlan.usedGlobal, namePlan.usedLocal);
  assert(!Cff.holds(nameSource, other, out), 'another order');
  assert(!Cff.holds(nameSource, new Cff.Plan(namePlan.order, null, namePlan.ownCodes, namePlan.usedGlobal, Uint8Array.from(namePlan.usedLocal, (v) => 1 - v)), out), 'other local subroutines kept');
  assert(!Cff.holds(nameSource, new Cff.Plan(namePlan.order, null, namePlan.ownCodes, Uint8Array.from(namePlan.usedGlobal, (v) => 1 - v), namePlan.usedLocal), out), 'other global subroutines kept');
});

await test('a plan that does not fit the program is not written', async () => {
  const source = cffRead(cffNamed([['B', 66], ['A', 65]], { locals: [piece(1), piece(2)] }));
  const plan = await Cff.planNamed(source, new Map([[65, 2]]));
  notNull(Cff.write(source, plan), 'a plan that fits');
  const make = (o) => new Cff.Plan(o.order ?? plan.order, 'codes' in o ? o.codes : plan.codes, 'ownCodes' in o ? o.ownCodes : plan.ownCodes, o.usedGlobal ?? plan.usedGlobal, o.usedLocal ?? plan.usedLocal);
  isNull(Cff.write(source, make({ order: Int32Array.of(1, 2) })), 'glyph 0 not first');
  isNull(Cff.write(source, make({ order: Int32Array.of(0, 9) })), 'a glyph that is not there');
  isNull(Cff.write(source, make({ order: new Int32Array(0) })), 'no glyph');
  isNull(Cff.write(source, make({ usedGlobal: Uint8Array.of(1) })), 'a count of global subroutines that is not the font\'s');
  isNull(Cff.write(source, make({ usedLocal: Uint8Array.of(1, 1, 1) })), 'a count of local subroutines that is not the font\'s');
  isNull(Cff.write(source, make({ codes: new Int32Array(10), ownCodes: null })), 'codes of a font keyed by CID for one keyed by name');
  isNull(Cff.write(source, make({ ownCodes: null })), 'no codes of its own for a font keyed by name');
});

// ---- What is left as it is ----

const cffRefuses = async (program, live, tag = null) => {
  const source = cffRead(program, tag);
  return !source || (await Cff.planNamed(source, live)) === null;
};

const cffBasic = cffNamed([['B', 66], ['A', 65], ['alpha.alt', 200]]);
const six = { names: ['A', 'B', 'C', 'D', 'E', 'F'], codes: [65, 66, 67, 68, 69, 70] };

await test('a CFF font is only read where it is understood beyond doubt', () => {
  notNull(cffRead(cffBasic), 'a font it knows');
  // A header longer than its four bytes has room for anything.
  isNull(cffRead(cffFont(seven, { ...six, header: 6 })), 'a long header');
  // An entry in the first dictionary this doesn't know (OtherBlues, which belongs to the private dictionary).
  isNull(cffRead(cffFont(seven, { ...six, extra: cat(cffNumber(1), bytes(7)) })), 'an entry it does not know');
  // A font that is a made-up bold of another has a synthetic base.
  isNull(cffRead(cffFont(seven, { ...six, extra: cat(cffNumber(0), bytes(12, 20)) })), 'a synthetic base');
  // The tag of the subset in the program's name.
  isNull(cffRead(cffFont(seven, { ...six, tag: 'ABCDEF' }), 'ABCDEF'), 'the tag in the name');
  notNull(cffRead(cffFont(seven, { ...six, tag: 'ABCDEF' }), 'GHIJKL'), 'another tag');
  // An OpenType file is not read.
  isNull(cffRead(cat(ascii('OTTO'), cffBasic)), 'an OpenType file');
  isNull(cffRead(bytes(1, 0, 4)), 'cut short');
  isNull(cffRead(cffBasic.slice(0, cffBasic.length - 30)), 'a program cut short');
  // CFF2, the version of variable fonts, is another format.
  const second = cffBasic.slice();
  second[0] = 2;
  isNull(cffRead(second), 'version 2');
});

await test('the predefined charsets and encodings are no ones the font gives: they are left (the same set the app refuses)', () => {
  const program = (options) => cffFont(seven.slice(0, 3), { names: ['A', 'B'], codes: [65, 66], ...options });
  notNull(cffRead(program({})), 'the font whose own lists it has');
  // A charset that is one of the three predefined (0 ISOAdobe, 1 Expert, 2 ExpertSubset), in a font keyed by name.
  for (const id of [0, 1, 2]) isNull(cffRead(program({ charsetId: id })), `charset ${id}`);
  // An encoding that is one of the two predefined (0 Standard, 1 Expert).
  for (const id of [0, 1]) isNull(cffRead(program({ encodingId: id })), `encoding ${id}`);
  // A font keyed by CID has no predefined charset either.
  const glyphs = [endChar, ...[1, 2, 3].map(cffOutline)];
  notNull(cffRead(cffFont(glyphs, { cid: true })), 'a font keyed by CID');
  for (const id of [0, 1, 2]) isNull(cffRead(cffFont(glyphs, { cid: true, charsetId: id })), `CID charset ${id}`);
});

await test("a font named by its glyphs is left where the codes don't lead to the glyphs the way the encoding does", async () => {
  const program = cffNamed([['B', 66], ['A', 65], ['alpha.alt', 200]]);
  const a = cffGlyphOf(program, 'A');
  const b = cffGlyphOf(program, 'B');
  const alpha = cffGlyphOf(program, 'alpha.alt');
  assert(!(await cffRefuses(program, new Map([[65, a], [66, b], [200, alpha]]))), 'what the encoding says');
  // A code the encoding gives another glyph, or none.
  assert(await cffRefuses(program, new Map([[65, b]])), 'another glyph');
  assert(await cffRefuses(program, new Map([[67, a]])), 'no glyph');
  // Two codes for one glyph; a glyph that isn't there, glyph 0.
  assert(await cffRefuses(program, new Map([[65, a], [66, a]])), 'two codes one glyph');
  assert(await cffRefuses(program, new Map([[65, 9]])), 'a glyph that is not there');
  assert(await cffRefuses(program, new Map([[65, 0]])), 'glyph 0');
  // A code past a byte.
  assert(await cffRefuses(program, new Map([[300, a]])), 'a code past a byte');
  assert(await cffRefuses(program, new Map([[65, 1.5]])), 'a glyph that is no number');
});

await test("a glyph's name decides whether its order is only that of its code", async () => {
  // Two glyphs by one name: viewers differ in which they take.
  const twice = cffFont(seven.slice(0, 3), { names: ['A', 'A'], codes: [65, 66] });
  assert(await cffRefuses(twice, new Map([[65, 1]])), 'a name twice');
  // A name of the font's own that is a standard string (FreeType finds a glyph by its number, PDFBox by its text).
  assert(!(await cffRefuses(cffFont(seven.slice(0, 2), { names: ['A'], codes: [65] }), new Map([[65, 1]]))), 'a standard name by its number');
  const ownA = cffFont(seven.slice(0, 2), { names: ['A'], codes: [65], forceOwn: true });
  eq(cffRead(ownA).nameOf(1), 'A', 'the name read');
  assert(await cffRefuses(ownA, new Map([[65, 1]])), 'a standard name as a string of its own');
  // A glyph that takes the name a dictionary has, as its own string, is the dictionary's string: it stays.
  assert(!(await cffRefuses(cffFont(seven.slice(0, 2), { names: ['1.0'], codes: [65] }), new Map([[65, 1]]))), 'a dictionary string');
  // .notdef.
  assert(await cffRefuses(cffFont(seven.slice(0, 2), { names: ['.notdef'], codes: [65] }), new Map([[65, 1]])), '.notdef');
});

await test('names that are only the old order leave the font as it is', async () => {
  const program = (names) => cffFont(seven.slice(0, names.length + 1), { names, codes: names.map((_, i) => 65 + i) });
  const live = (count) => new Map(Array.from({ length: count }, (_, i) => [65 + i, i + 1]));
  // g1, g3, g4 in the order the glyphs are: the numbers say how the glyphs stood.
  assert(await cffRefuses(program(['g1', 'g3', 'g4']), live(3)), 'rising numbers');
  // The numbers don't rise, or the prefix differs, or one lies past the glyphs there are, or one has no digits.
  assert(!(await cffRefuses(program(['g4', 'g3', 'g1']), live(3))), 'not rising');
  assert(!(await cffRefuses(program(['g1', 'h3', 'g4']), live(3))), 'another prefix');
  assert(!(await cffRefuses(program(['g1', 'g3', 'g400']), live(3))), 'past the count');
  assert(!(await cffRefuses(program(['g1', 'g3', 'gx']), live(3))), 'no digits');
});

await test('a glyph that is not understood, put together from others or too long to run leaves the font as it is', async () => {
  const program = (glyph) => cffFont([endChar, glyph], { names: ['A'], codes: [65] });
  assert(!(await cffRefuses(program(cffOutline(1)), new Map([[65, 1]]))), 'a glyph it knows');
  // An operator nobody knows.
  assert(await cffRefuses(program(cat(cffNumber(1), bytes(2), endChar)), new Map([[65, 1]])), 'an unknown operator');
  // endchar with the four numbers of an accented letter: put together from two others.
  assert(await cffRefuses(program(cat(cffNumber(10), cffNumber(20), cffNumber(65), cffNumber(194), endChar)), new Map([[65, 1]])), 'put together');
  // A call of a subroutine there is none of.
  assert(await cffRefuses(program(cat(cffNumber(1), cffNumber(2), moveTo, call(3), endChar)), new Map([[65, 1]])), 'a subroutine that is not there');
  // A glyph 0 that isn't understood.
  assert(await cffRefuses(cffFont([bytes(2), cffOutline(1)], { names: ['A'], codes: [65] }), new Map([[65, 1]])), 'glyph 0 not understood');
  // Subroutines that call the next four times, twelve deep: more steps than any real glyph takes, over the budget, and given up on fast.
  const deep = Array.from({ length: 12 }, (_, i) => (i === 11 ? piece(1) : cat(...[1, 2, 3, 4].map(() => cat(cffNumber(i + 1 - 107), bytes(10))), giveBack)));
  const glyph = cat(cffNumber(1), cffNumber(2), moveTo, call(0), endChar);
  const explosion = cffFont([endChar, glyph], { names: ['A'], codes: [65], locals: deep });
  const started = Date.now();
  assert(await cffRefuses(explosion, new Map([[65, 1]])), 'a font made to take forever');
  assert(Date.now() - started < 1500, `refused in ${Date.now() - started} ms`);
});

await test('the strings the dictionaries name must come first', () => {
  const program = cffFont(seven.slice(0, 3), { names: ['alpha.alt', 'beta.alt'], codes: [65, 66] });
  eq(cffRead(program).prefix, 2, 'two strings the dictionaries name');
  // The names of two glyphs before the strings a dictionary names: dropping them would move those.
  isNull(cffRead(cffFont(seven.slice(0, 3), { names: ['alpha.alt', 'beta.alt'], codes: [65, 66], namesFirst: true })), 'glyph names first');
});

await test('a tick is awaited between glyphs and stops the plan, and a cancel is not taken for damage', async () => {
  const source = cffRead(cffBasic);
  const live = new Map([[65, cffGlyphOf(cffBasic, 'A')], [66, cffGlyphOf(cffBasic, 'B')]]);
  let calls = 0;
  notNull(await Cff.planNamed(source, live, () => { calls++; }), 'a plan with a tick');
  eq(calls, 1, 'one tick before the first glyph (three glyphs, one every 64)');
  const stop = new Error('stop');
  let seen = null;
  try {
    await Cff.planNamed(source, live, () => { throw stop; });
  } catch (e) {
    seen = e;
  }
  assert(seen === stop, 'a cancel is not swallowed: it passes through as it is thrown');
  // A font of more glyphs than a tick covers: one tick before every 64th unit of work, each live glyph read for its digest
  // (130) and then run (131 with glyph 0): units 0, 64, 128, 192 and 256.
  const glyphs = [endChar, ...Array.from({ length: 200 }, (_, i) => cffOutline(i + 1))];
  const big = cffFont(glyphs, { cid: true });
  const everyLetter = Array.from({ length: 130 }, (_, i) => i + 1);
  const record = (code) => [ascii(`u${code}`), bytes(5, 0, 0)];
  let ticks = 0;
  notNull(await Cff.planCid(cffRead(big), everyLetter, -1, () => { ticks++; }, record), 'a plan of 131 glyphs');
  eq(ticks, 5, 'ticks for 261 units of work');
  // A tick that stops on its second call stops the run half way.
  let seenSecond = null;
  let n = 0;
  try {
    await Cff.planCid(cffRead(big), everyLetter, -1, () => { if (++n === 2) throw stop; }, record);
  } catch (e) {
    seenSecond = e;
  }
  assert(seenSecond === stop && n === 2, 'stopped at the second tick');
});

// ---- A font keyed by CID: the codes change ----

function cidFont(order, { dead = 0, gap = 0, locals = [], wide = false } = {}) {
  // Glyph k is CID k; its outline is the one of `order`'s k-th letter.
  const glyphs = [endChar, ...order.map(cffOutline), ...Array.from({ length: dead }, (_, i) => cffOutline(201 + i))];
  return cffFont(glyphs, { cid: true, gap, locals, wide });
}

async function cidPlan(program, live, pinned, record) {
  const source = cffRead(program);
  return source ? Cff.planCid(source, live, pinned, null, (code) => [ascii(record(code)), bytes(5, 0, 0)]) : null;
}

await test('a font keyed by CID comes out the same whatever order the document first showed its letters in', async () => {
  // Letters 10, 20, 30 stay; the first font used them in the order 20, 10, 30 after glyphs that went, the second in another order.
  const orderOne = [99, 20, 10, 98, 30];
  const orderOther = [30, 10, 97, 20, 96];
  const one = cidFont(orderOne, { dead: 1 });
  const other = cidFont(orderOther, { dead: 2, gap: 7, wide: true });
  const letterOf = (glyphs) => (code) => `u${glyphs[code - 1]}`;
  const planOne = await cidPlan(one, [2, 3, 5], -1, letterOf(orderOne));
  const planOther = await cidPlan(other, [1, 2, 4], -1, letterOf(orderOther));
  const writtenOne = Cff.write(cffRead(one), planOne);
  const writtenOther = Cff.write(cffRead(other), planOther);
  assert(sameBytes(writtenOne, writtenOther), 'the same bytes');
  assert(Cff.holds(cffRead(one), planOne, writtenOne), 'holds the first');
  assert(Cff.holds(cffRead(other), planOther, writtenOther), 'holds the other');
  // The codes are the letters' order: u10 is 1, u20 is 2, u30 is 3, whatever they were.
  eq(list(planOne.codes.slice(0, 6)), [-1, -1, 2, 1, -1, 3], "the first one's codes");
  eq(list(planOther.codes.slice(0, 5)), [-1, 3, 1, -1, 2], "the other one's codes");
  const made = Cff.parse(writtenOne);
  eq(list(made.ids), [0, 1, 2, 3], 'the CIDs are the numbers');
  eq(list(made.dictOf), [0, 0, 0, 0], 'one font dictionary');
  eq(made.entries.find((e) => e.op === Cff.CID_COUNT).whole() - 1, 3, 'the count of the CIDs');
  assert(sameBytes(cffOutline(10), writtenOne.slice(made.glyphs.starts[1], made.glyphs.starts[2])), 'glyph 1 is the outline of 10');
  // A second run over the result changes nothing.
  const again = cffRead(writtenOne);
  const second = await Cff.planCid(again, [1, 2, 3], -1, null, (code) => [ascii(`u${[0, 10, 20, 30][code]}`), bytes(5, 0, 0)]);
  assert(sameBytes(writtenOne, Cff.write(again, second)), 'a second run changes nothing');
});

await test('two codes that look the same are one, and the one that keeps its number keeps it', async () => {
  const program = cidFont([10, 10, 20, 30]);
  const plan = await cidPlan(program, [1, 2, 3, 4], -1, (code) => (code <= 2 ? 'same' : `u${code}`));
  // The first two are one code: three glyphs.
  eq([plan.codes[1], plan.codes[2]], [1, 1], 'one code');
  eq(plan.order.length, 4, 'glyph 0 and three');
  // A pinned code keeps its number, the others go around it.
  const big = cidFont(Array.from({ length: 40 }, (_, i) => i + 1));
  const pinned = await cidPlan(big, Array.from({ length: 40 }, (_, i) => i + 1), 32, (code) => `u${code}`);
  eq(pinned.codes[32], 32, 'the pinned code keeps its number');
  eq(pinned.order.length, 41, 'a glyph for each');
  isNull(await cidPlan(big, Array.from({ length: 30 }, (_, i) => i + 1), 32, (code) => `u${code}`), 'too few others to fill the numbers below 32');
});

await test('a font keyed by CID is left where its CIDs are not its glyph numbers or it has more than one font dictionary', async () => {
  const glyphs = [endChar, ...[1, 2, 3].map(cffOutline)];
  notNull(cffRead(cffFont(glyphs, { cid: true })), 'a font keyed by CID');
  isNull(cffRead(cffFont(glyphs, { cid: true, glyphCids: [1, 3, 2] })), 'CIDs in another order');
  isNull(cffRead(cffFont(glyphs, { cid: true, glyphCids: [5, 6, 7] })), 'other CIDs');
  isNull(cffRead(cffFont(glyphs, { cid: true, fontCount: 2 })), 'two font dictionaries');
  // The count of the CIDs is the glyphs' or the font's own, which is no business of the subset.
  isNull(cffRead(cffFont(glyphs, { cid: true, cidCount: 8720 })), 'the count of the whole font');
  notNull(cffRead(cffFont(glyphs, { cid: true, cidCount: null })), 'no count');
  // A code that is no glyph; a record missing.
  const source = cffRead(cffFont(glyphs, { cid: true }));
  isNull(await Cff.planCid(source, [9], -1, null, () => [bytes(1)]), 'a code that is no glyph');
  isNull(await Cff.planCid(source, [1], -1, null, () => null), 'a record missing');
  // A font keyed by CID is no font keyed by name, and the other way round.
  isNull(await Cff.planCid(cffRead(cffBasic), [1], -1, null, () => [bytes(1)]), 'a font keyed by name');
  isNull(await Cff.planNamed(source, new Map([[65, 1]])), 'a font keyed by CID, named');
});

await test("a real font's subroutines follow the glyphs that stay", async () => {
  const locals = [0, 1, 2, 3, 4].map((i) => piece(30 + i));
  const glyphs = [endChar, cat(cffNumber(1), cffNumber(2), moveTo, call(2), endChar), cat(cffNumber(1), cffNumber(2), moveTo, call(4), endChar)];
  const program = cffFont(glyphs, { cid: true, locals });
  const source = cffRead(program);
  const plan = await Cff.planCid(source, [2], -1, null, () => [bytes(1)]);
  const out = Cff.write(source, plan);
  assert(Cff.holds(source, plan, out), 'holds');
  const made = Cff.parse(out);
  const subroutines = made.locals[0].index;
  for (let i = 0; i < 5; i++) eq(list(out.slice(subroutines.starts[i], subroutines.starts[i + 1])), list(i === 4 ? locals[4] : bytes(11)), `subroutine ${i}`);
});

// ---- More of what a CFF font is read, and planned, for ----

await test('a hint mask is as many bytes as the hints declared need, so the calls after it are found', async () => {
  const locals = [0, 1, 2, 3].map((i) => piece(30 + i));
  const pairs = (n, first) => cat(...Array.from({ length: n }, (_, i) => cat(cffNumber(first + 10 * i), cffNumber(5))));
  // Nine hints: two bytes of mask, the second the byte of callsubr (a mask of one byte would run it as an operator).
  const declared = cat(cffNumber(1), cffNumber(2), pairs(9, 0), bytes(18, 19, 0xFF, 0x0A), cffNumber(2), cffNumber(2), moveTo, call(2), endChar);
  // Four horizontal ones declared, five vertical ones left on the stack before the mask (implied): nine again.
  const implied = cat(cffNumber(1), cffNumber(2), pairs(4, 0), bytes(18), pairs(5, 100), bytes(19, 0xFF, 0x0A), cffNumber(2), cffNumber(2), moveTo, call(1), endChar);
  const program = cffFont([endChar, declared, implied], { names: ['A', 'B'], codes: [65, 66], locals });
  const source = cffRead(program);
  const plan = await Cff.planNamed(source, new Map([[65, 1], [66, 2]]));
  notNull(plan, 'both glyphs are understood');
  eq(list(plan.usedLocal), [0, 1, 1, 0], 'the subroutines they call');
  const only = await Cff.planNamed(source, new Map([[65, 1]]));
  eq(list(only.usedLocal), [0, 0, 1, 0], 'those of the first alone');
});

await test('subroutines are counted from the bias their list gives: 107, 1131 or 32768', async () => {
  for (const [count, bias] of [[1239, 107], [1240, 1131], [33900, 32768]]) {
    const locals = Array.from({ length: count }, (_, i) => (i === 7 ? piece(7) : bytes(11)));
    const glyph = cat(cffNumber(1), cffNumber(2), moveTo, cffNumber(7 - bias), bytes(10), endChar);
    const source = cffRead(cffFont([endChar, glyph], { names: ['A'], codes: [65], locals, wide: true }));
    const plan = await Cff.planNamed(source, new Map([[65, 1]]));
    notNull(plan, `a plan with ${count} subroutines`);
    eq([plan.usedLocal.length, plan.usedLocal[7], plan.usedLocal.reduce((a, b) => a + b, 0)], [count, 1, 1], `only subroutine 7 of ${count}`);
  }
});

await test('subroutines may call subroutines sixteen deep, and no further', async () => {
  const chain = (depth) => {
    const locals = Array.from({ length: depth }, (_, i) => (i === depth - 1 ? piece(1) : cat(call(i + 1), giveBack)));
    return cffFont([endChar, cat(cffNumber(1), cffNumber(2), moveTo, call(0), endChar)], { names: ['A'], codes: [65], locals });
  };
  notNull(await Cff.planNamed(cffRead(chain(16)), new Map([[65, 1]])), 'sixteen deep');
  isNull(await Cff.planNamed(cffRead(chain(17)), new Map([[65, 1]])), 'seventeen deep');
});

await test('a CFF font with something in its dictionaries this does not copy whole is left as it is', async () => {
  const one = (options) => cffFont(seven.slice(0, 2), { names: ['A'], codes: [65], ...options });
  const cid = (options) => cffFont([endChar, ...[1, 2, 3].map(cffOutline)], { cid: true, ...options });
  notNull(cffRead(one({})), 'the plain one');
  // A subset's tag in a string of the font's, not only in its name.
  isNull(cffRead(one({ named: ['1.0 ABCDEF', 'Notice'] }), 'ABCDEF'), 'the tag in a string');
  notNull(cffRead(one({ named: ['1.0 ABCDEF', 'Notice'] }), 'GHIJKL'), 'another tag');
  // The Type 2 charstrings only; an operator twice; more numbers than a dictionary may hold.
  isNull(cffRead(one({ extra: cat(cffNumber(1), bytes(12, 6)) })), 'charstrings of type 1');
  notNull(cffRead(one({ extra: cat(cffNumber(2), bytes(12, 6)) })), 'charstrings of type 2');
  isNull(cffRead(one({ extra: cat(cffNumber(391), bytes(0)) })), 'an operator twice');
  isNull(cffRead(one({ extra: cat(...Array.from({ length: 49 }, () => cffNumber(1)), bytes(5)) })), 'forty-nine numbers');
  // An encoding in another form: runs of codes, or codes added by name.
  isNull(cffRead(one({ encodingBytes: bytes(1, 1, 65, 0) })), 'runs of codes');
  isNull(cffRead(one({ encodingBytes: bytes(0x80, 1, 65, 1, 66, 0, 34) })), 'a supplement');
  notNull(cffRead(one({ encodingBytes: bytes(0, 1, 65) })), 'the encoding it writes itself');
  // The subroutines not right after the private dictionary: its number for them would not stay right.
  const withLocals = (options) => cffFont([endChar, cffOutline(1)], { names: ['A'], codes: [65], locals: [piece(1), piece(2)], ...options });
  notNull(cffRead(withLocals({})), 'subroutines right after');
  isNull(cffRead(withLocals({ subrsGap: 3 })), 'subroutines a little after');
  // A font keyed by CID: a private dictionary of its first dictionary's, an entry of its font dictionary the program does not copy, a list of fonts another way.
  notNull(cffRead(cid({})), 'a font keyed by CID');
  isNull(cffRead(cid({ extra: cat(cffNumber(5), cffNumber(0), bytes(18)) })), 'a private dictionary in the first dictionary');
  isNull(cffRead(cid({ fdExtra: cat(cffNumber(0), bytes(5)) })), 'an entry of the font dictionary');
  notNull(cffRead(cid({ pickBytes: bytes(0, 0, 0, 0, 0) })), 'a font for each glyph by number');
  isNull(cffRead(cid({ pickBytes: bytes(0, 0, 5, 0, 0) })), 'a glyph of a font there is none of');
});

await test('names go by the glyph numbers the font gave, however the codes lead to them', async () => {
  // Glyph 1 is g1 and has the code 67, glyph 3 is g4 and has 65: by code the glyphs come g4, g3, g1, but by their numbers the names rise.
  const program = cffFont(seven.slice(0, 4), { names: ['g1', 'g3', 'g4'], codes: [67, 66, 65] });
  assert(await cffRefuses(program, new Map([[67, 1], [66, 2], [65, 3]])), 'rising names by the glyphs');
});

await test('a font keyed by CID is no plan by name, whatever codes are given', async () => {
  const source = cffRead(cffFont([endChar, ...[1, 2, 3].map(cffOutline)], { cid: true }));
  isNull(await Cff.planNamed(source, new Map()), 'nothing live');
  notNull(await Cff.planNamed(cffRead(cffBasic), new Map()), 'a font keyed by name with nothing live is glyph 0 alone');
});

await test('two codes with one record but outlines that differ are two codes, and code 0 stays code 0', async () => {
  const program = cidFont([10, 11, 20]);
  const plan = await cidPlan(program, [0, 1, 2, 3], -1, (code) => (code <= 2 ? 'same' : `u${code}`));
  eq([plan.codes[0], plan.codes[3]], [0, 3], 'code 0 stays, the code with the later record comes after both');
  eq([plan.codes[1], plan.codes[2]].sort(), [1, 2], 'the two codes of one record are two, told apart by their outlines');
  eq(plan.order.length, 4, 'a glyph each');
  const without = await cidPlan(program, [1, 2, 3], -1, (code) => (code <= 2 ? 'same' : `u${code}`));
  eq(without.codes[0], -1, 'code 0 not asked for is not given');
  // The charset is one run (format 2) in a font keyed by CID, a list (format 0) in one keyed by name.
  eq(Cff.parse(Cff.write(cffRead(program), plan)).charsetFormat, 2, 'one run');
  const names = cffRead(cffNamed([['B', 66], ['A', 65]]));
  eq(Cff.parse(Cff.write(names, await Cff.planNamed(names, new Map([[65, names.glyphsNamed('A')[0]]])))).charsetFormat, 0, 'a list');
});

await test('the places of an INDEX are as many bytes as its data needs', async () => {
  const source = cffRead(cffNamed([['B', 66], ['A', 65]]));
  const out = Cff.write(source, await Cff.planNamed(source, new Map([[65, source.glyphsNamed('A')[0]]])));
  const made = Cff.parse(out);
  eq(out[made.strings.at + 2], 1, 'strings: one byte');
  eq(out[made.glyphs.at + 2], 1, 'glyphs: one byte');
  // Over 255 bytes of data: two.
  const big = cffRead(cffFont([endChar, ...Array.from({ length: 60 }, (_, i) => cffOutline(i + 1))], { cid: true }));
  const bigOut = Cff.write(big, await Cff.planCid(big, Array.from({ length: 60 }, (_, i) => i + 1), -1, null, (code) => [bytes(code)]));
  eq(bigOut[Cff.parse(bigOut).glyphs.at + 2], 2, 'glyphs: two bytes');
});

// ---- What else leaves a CFF font as it is, and what a plan and a written program must be ----

/** `program` with the number of its first dictionary's entry `op` (written in five bytes: a `wide` font) set to `value`. */
function cffPatched(program, op, value) {
  const at = Cff.parse(program).entries.find((e) => e.op === op).numbers[0].at;
  eq(program[at], 29, 'a number written in five bytes');
  const out = program.slice();
  out.set(bytes(29, value >> 24, value >> 16, value >> 8, value), at);
  return out;
}

await test('a CFF font is left as it is where its parts lie over each other, its encoding is not one code to a glyph or it has a made-up base', () => {
  const wideFont = cffFont(seven.slice(0, 3), { names: ['A', 'B'], codes: [65, 66], wide: true });
  const parsed = Cff.parse(wideFont);
  notNull(parsed, 'the font as it is');
  // The encoding put where the charset is.
  const over = cffPatched(wideFont, Cff.ENCODING, parsed.charsetAt);
  isNull(Cff.parse(over), 'the encoding over the charset');
  isNull(cffRead(over), 'also read');
  // The encoding that gives fewer codes than there are glyphs, or more.
  for (const codes of [[65, 66, 67, 68, 69], [65, 66, 67, 68, 69, 70, 71]]) {
    const program = cffFont(seven, { ...six, encodingBytes: bytes(0, codes.length, ...codes) });
    notNull(Cff.parse(program), `${codes.length} codes in a parse`);
    isNull(cffRead(program), `${codes.length} codes for six glyphs`);
  }
  // A made-up base is another font changed.
  isNull(Cff.parse(cffFont(seven, { ...six, extra: cat(cffNumber(0), bytes(12, 20)) })), 'a synthetic base');
  // A dictionary holds forty-eight numbers before an operator, no more.
  const numbers = (n) => cat(...Array.from({ length: n }, () => cffNumber(1)), bytes(13));
  notNull(cffRead(cffFont(seven, { ...six, extra: numbers(48) })), 'forty-eight numbers');
  isNull(cffRead(cffFont(seven, { ...six, extra: numbers(49) })), 'forty-nine numbers');
  isNull(Cff.dict(cat(...Array.from({ length: 49 }, () => cffNumber(1)), bytes(13)), 0, 49 * 1 + 1), 'forty-nine numbers of a dictionary');
});

await test('a glyph name that is a string a dictionary names, and strings that come out in the order of their text', async () => {
  // A glyph with a string of its own that has the text of one a dictionary names: viewers find it by number or by text.
  const named = cffFont(seven.slice(0, 2), { names: ['Zoo Bar'], codes: [65], named: ['Foo Bar', 'Notice'] });
  notNull(await Cff.planNamed(cffRead(named), new Map([[65, 1]])), 'a name of its own');
  const at = latin1Text(named).indexOf('Zoo Bar');
  const copy = named.slice();
  copy.set(ascii('Foo Bar'), at);
  eq(cffRead(copy).nameOf(1), 'Foo Bar', 'the glyph is named as the dictionary names its version');
  isNull(await Cff.planNamed(cffRead(copy), new Map([[65, 1]])), 'the text of a string a dictionary names');
  // The glyphs come in the order of their codes, their names' strings in the order of their text.
  const program = cffNamed([['zz.alt', 66], ['aa.alt', 67]]);
  const source = cffRead(program);
  const out = Cff.write(source, await Cff.planNamed(source, new Map([[66, cffGlyphOf(program, 'zz.alt')], [67, cffGlyphOf(program, 'aa.alt')]])));
  const made = Cff.parse(out);
  eq([1, 2].map((glyph) => made.string(made.ids[glyph])), ['zz.alt', 'aa.alt'], 'the glyphs by their codes');
  eq([0, 1].map((i) => made.string(Cff.STANDARD + source.prefix + i)), ['aa.alt', 'zz.alt'], 'the strings by their text');
});

await test('a CFF program read back is not what was planned where the plan is for other glyphs or other routines than it holds', async () => {
  const globals = [0, 1, 2, 3].map((i) => piece(10 + i));
  const locals = [0, 1, 2, 3, 4, 5].map((i) => piece(20 + i));
  const glyph = (...calls) => cat(cffNumber(1), cffNumber(2), moveTo, ...calls, endChar);
  const glyphs = [endChar, glyph(call(3), call(2, true)), glyph(call(4), call(0, true)), glyph(call(5), call(3, true))];
  const byName = cffFont(glyphs, { names: ['A', 'B', 'alpha.alt'], codes: [65, 66, 200], globals, locals });
  const byCid = cffFont(glyphs, { cid: true, globals, locals, fdExtra: cat(...[1, 0, 0, 1, 0, 0].map((n) => cffNumber(n)), bytes(12, 7)) });
  for (const [what, program, planOf] of [
    ['by name', byName, (source) => Cff.planNamed(source, new Map([[65, 1], [66, 2], [200, 3]]))],
    ['by CID', byCid, (source) => Cff.planCid(source, [1, 2, 3], -1, null, (code) => [bytes(code)])],
  ]) {
    const source = cffRead(program);
    const plan = await planOf(source);
    const out = Cff.write(source, plan);
    assert(Cff.holds(source, plan, out), `holds ${what}`);
    const make = (o) => new Cff.Plan(o.order ?? plan.order, 'codes' in o ? o.codes : plan.codes, 'ownCodes' in o ? o.ownCodes : plan.ownCodes, o.usedGlobal ?? plan.usedGlobal, o.usedLocal ?? plan.usedLocal);
    // Fewer glyphs than were written, whichever way the font is keyed.
    assert(!Cff.holds(source, make({ order: plan.order.slice(0, 3), ownCodes: plan.ownCodes ? plan.ownCodes.slice(0, 3) : null }), out), `fewer glyphs ${what}`);
    // The routines: those planned as called are not the ones that were written as called.
    assert(!Cff.holds(source, make({ usedGlobal: Uint8Array.from(plan.usedGlobal, (v) => 1 - v) }), out), `other global routines ${what}`);
    assert(!Cff.holds(source, make({ usedLocal: Uint8Array.from(plan.usedLocal, () => 1) }), out), `every local routine kept ${what}`);
    // A plan of the other kind of font.
    assert(!Cff.holds(source, make({ codes: plan.codes ? null : new Int32Array(10), ownCodes: plan.ownCodes ? null : Int32Array.of(0, 1, 2, 3) }), out), `codes of the other kind ${what}`);
    // Every byte changed in turn: found, but the bytes of the header the app does not read back (its minor version and offset size), the program's name, and the CID count's last run.
    const made = cffRead(out);
    const allowed = new Set([1, 3]);
    for (let at = made.font.top.at - 9; at < made.font.top.at; at++) allowed.add(at);
    if (made.cidKeyed) allowed.add(made.font.charsetAt + 3).add(made.font.charsetAt + 4);
    const missed = [];
    for (let at = 0; at < out.length; at++) {
      const bad = out.slice();
      bad[at] ^= 0x01;
      if (Cff.holds(source, plan, bad) && !allowed.has(at)) missed.push(at);
    }
    eq(missed, [], `bytes whose change by one bit is not found ${what}`);
  }
});

// =================================================================================================
// Type1ReorderingTest (type1-reordering.js; the app's Type1ReorderingTest, ported case for case)
// =================================================================================================

const t1Number = (value) => bytes(value + 139);

/** An outline: the width first (hsbw), then one line that only the glyph `n` draws. */
const t1Outline = (n, width = 100 + n) => cat(t1Number(0), t1Number(width), bytes(13), t1Number(n), t1Number(0), bytes(21), t1Number(50), t1Number(n), bytes(5, 9, 14));
const t1Notdef = cat(t1Number(0), t1Number(250), bytes(13, 14));

/** The outline of a glyph put together from the glyphs with the codes `letter` and `accent` of StandardEncoding. */
const t1Joined = (letter, accent) => cat(t1Number(0), t1Number(0), bytes(13), t1Number(0), t1Number(0), t1Number(0), bytes(255, 0, 0, 0, letter), bytes(255, 0, 0, 0, accent), bytes(12, 6));

/** The five subroutines every Type 1 font starts with; the fifth calls what its callothersubr hands back, as LibreOffice's does. */
const t1Subrs = [
  cat(t1Number(3), t1Number(0), bytes(12, 16, 12, 17, 12, 17, 12, 33, 11)),
  cat(t1Number(0), t1Number(1), bytes(12, 16, 11)),
  cat(t1Number(0), t1Number(2), bytes(12, 16, 11)),
  bytes(11),
  cat(t1Number(1), t1Number(3), bytes(12, 16, 12, 17, 10, 11)),
];

/** The encryption written here apart from the module's own. */
function t1Encrypt(plain, key) {
  let r = key;
  return Uint8Array.from(plain, (p) => {
    const c = (p & 0xFF) ^ (r >> 8);
    r = ((c + r) * 52845 + 22719) & 0xFFFF;
    return c;
  });
}

/** Lead bytes that encrypt (with the key of the encrypted part) to the bytes `wanted`. */
const t1LeadFor = (wanted) => {
  let r = 55665;
  return Uint8Array.from(wanted, (c) => {
    const plain = c ^ (r >> 8);
    r = ((c + r) * 52845 + 22719) & 0xFFFF;
    return plain;
  });
};

const t1Hidden = (outline) => t1Encrypt(cat(bytes(7, 7, 7, 7), outline), 4330);

/**
 * A font as LibreOffice writes one: `glyphs` ([name, outline]) in the order written (the first
 * .notdef), each entry `/name length RD bytes ND`, five subroutines (or `subrs`), an encoding of the
 * font's own filled with .notdef and then a line for each of `codes` ([code, name]). `tag` is a
 * string the clear text holds, `between` what stands between two lines of the encoding (one string, or
 * a list: the first goes between the first and the second line and so on), `hex` writes the encrypted
 * part as hex digits. `subrNumbers` are the numbers the subroutines are put at, `entry(name, length,
 * reader)` the text that leads each glyph's outline, and `inSubr`, `afterSubrs`, `afterDict` and
 * `afterGlyphs` text put after the first subroutine, after the last one, after the dictionary of
 * glyphs is opened and after the last glyph, `atEnd` text at the very end of the encrypted part.
 */
function t1Font(glyphs, codes, {
  subrs = t1Subrs, tails = null, tag = '', between = '\n', hex = false, lead = bytes(72, 68, 85, 32), filled = true, reader = 'RD',
  id = null, clearId = id, other = '', encoding = null, subrNumbers = null, entry = null, inSubr = '', afterSubrs = '', afterDict = '', afterGlyphs = '', atEnd = '',
} = {}) {
  const own = encoding ?? `/Encoding 256 array\n${filled ? '0 1 255 {1 index exch /.notdef put} for\n' : ''}${codes.map(([code, name]) => `dup ${code} /${name} put`).reduce((text, line, i) => text + (i ? (Array.isArray(between) ? between[i - 1] : between) : '') + line, '')}\nreadonly def\n`;
  const clear = `%!FontType1-1.0: Made 001.000\n11 dict begin\n/FontType 1 def\n/FontName /Made${tag} def\n${clearId !== null ? `/UniqueID ${clearId} def\n` : ''}/FontBBox {-100 -200 900 800}readonly def\n${own}currentdict end\ncurrentfile eexec\n`;
  const plain = [lead];
  const write = (s) => plain.push(latin1(s));
  write(`dup\n/Private 14 dict dup begin\n/${reader}{string currentfile exch readstring pop}executeonly def\n/ND{noaccess def}executeonly def\n/NP{noaccess put}executeonly def\n/BlueValues [-11 0 1062 1082]ND\n${id !== null ? `/UniqueID ${id} def\n` : ''}${other}/Subrs ${subrs.length} array\n`);
  subrs.forEach((subr, i) => {
    const data = t1Hidden(subr);
    write(`dup ${subrNumbers ? subrNumbers[i] : i} ${data.length} ${reader} `);
    plain.push(data);
    write(` NP\n${i === 0 ? inSubr : ''}`);
  });
  write(`${afterSubrs}ND\n2 index /CharStrings ${glyphs.length} dict dup begin\n${afterDict}`);
  glyphs.forEach(([name, outline], i) => {
    const data = t1Hidden(outline);
    write(entry ? entry(name, data.length, reader, i) : `/${name} ${data.length} ${reader} `);
    plain.push(data);
    write(tails ? tails[i] : ' ND\n');
  });
  write(`${afterGlyphs}end end\nreadonly put\nput\ndup/FontName get exch definefont pop\nmark currentfile closefile\n${atEnd}`);
  let cipher = t1Encrypt(cat(...plain), 55665);
  if (hex) {
    const digits = Array.from(cipher, (v) => v.toString(16).padStart(2, '0')).join('');
    cipher = latin1(`${digits.match(/.{1,64}/g).join('\n')}\n`);
  }
  const trailer = latin1(`\n${`${'0'.repeat(64)}\n`.repeat(8)}cleartomark\n`);
  return { bytes: cat(latin1(clear), cipher, trailer), length1: clear.length, length2: cipher.length };
}

/** The letters `order` of a font as one-letter names (each its own outline), the first the one that was used first. */
function t1Lo(order, { extra = '', withNotdef = true, between = '\n', subrs = t1Subrs } = {}) {
  const all = [...order, ...extra];
  const glyphs = [...(withNotdef ? [['.notdef', t1Notdef]] : []), ...all.map((c) => [c, t1Outline(c.charCodeAt(0))])];
  return t1Font(glyphs, all.map((c, i) => [i + 1, c]), { between, subrs });
}

const t1Read = (made, tag = null) => T1.read(made.bytes, made.length1, made.length2, tag);

/** The plan for the letters `live` of a font in `made`: each code's record is its letter and a width. */
async function t1PlanCoded(made, live, pinned = -1) {
  const source = t1Read(made);
  if (!source) return null;
  const codes = [];
  for (let code = 1; code <= 255; code++) {
    const name = source.ownName(code);
    if (name !== null && live.includes(name)) codes.push(code);
  }
  const plan = await T1.planCoded(source, codes, pinned, null, (code) => [latin1(source.ownName(code)), bytes(5, 0, 0)]);
  return plan ? [source, plan] : null;
}

async function t1Written(made, live, pinned = -1) {
  const [source, plan] = await t1PlanCoded(made, live, pinned);
  const out = T1.write(source, plan);
  assert(T1.holds(source, plan, out), 'the program written holds');
  return out;
}

/** The encrypted part of `out`, decrypted, after its four leading bytes. */
const t1PlainOf = (out) => T1.decrypt(out.program, out.length1, out.length1 + out.length2, 55665).slice(4);
const t1ClearOf = (out) => latin1Text(out.program.slice(0, out.length1));
const t1NamesOf = (out) => T1.read(out.program, out.length1, out.length2).names;
const t1Same = (a, b, what) => assert(sameBytes(a.program, b.program) && a.length1 === b.length1 && a.length2 === b.length2 && a.length3 === b.length3, what);

// ---- Codes that change ----

await test('a Type 1 font numbered by first use comes out the same whatever order and glyphs the document had before', async () => {
  // The letters left are the same; the pages that went used other letters, in another order.
  const one = await t1Written(t1Lo('xQRAPbyaz', { extra: 'kD' }), 'ARab');
  const two = await t1Written(t1Lo('jbRaApQwxyz'), 'ARab');
  const three = await t1Written(t1Lo('aARb'), 'ARab');
  t1Same(one, two, 'one and two');
  t1Same(one, three, 'one and three');
  // Each letter is the code its record gives it: the codes 1 and up with none left out, and the glyphs in the order of the codes.
  eq(t1NamesOf(one), ['.notdef', 'A', 'R', 'a', 'b'], 'names');
  assert(t1ClearOf(one).includes('for\ndup 1 /A put\ndup 2 /R put\ndup 3 /a put\ndup 4 /b put\nreadonly def\n'), 'the encoding lines');
  assert(latin1Text(t1PlainOf(one)).includes('/CharStrings 5 dict dup begin\n/.notdef '), 'the dictionary counts its glyphs again');
});

await test('a Type 1 subset of every code there is comes out whole with no gap and the same whatever the old order was', async () => {
  // Two subsets of 255 glyphs (codes 1 to 255), the second written in the first's reverse order: numbered again, they are one program.
  const names = Array.from({ length: 255 }, (_, i) => String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)));
  const full = (order) => t1Font([['.notdef', t1Notdef], ...order.map((name) => [name, t1Outline((names.indexOf(name) % 90) + 1)])], order.map((name, i) => [i + 1, name]));
  const all = Array.from({ length: 255 }, (_, i) => i + 1);
  const out = async (made) => {
    const source = T1.read(made.bytes, made.length1, made.length2);
    const plan = await T1.planCoded(source, all, -1, null, (code) => [latin1(source.ownName(code)), bytes(5, 0, 0)]);
    const written = T1.write(source, plan);
    assert(T1.holds(source, plan, written), 'holds');
    return written;
  };
  const one = await out(full(names));
  const two = await out(full(names.slice().reverse()));
  t1Same(one, two, 'reversed');
  eq(t1NamesOf(one).length, 256, 'a glyph for each code and .notdef');
  eq(t1NamesOf(one).slice(1), names.slice().sort(), 'in the order of the names');
  // A code past 255 has no glyph to number: the font is left as it is.
  const source = T1.read(full(names).bytes, full(names).length1, full(names).length2);
  isNull(await T1.planCoded(source, [...all, 256], -1, null, () => [bytes(1)]), 'a code past 255');
});

await test('the new Type 1 program holds each glyph and subroutine as it was and nothing of the old order', async () => {
  const made = t1Lo('xQRAPbyaz');
  const [source, plan] = await t1PlanCoded(made, 'ARab');
  const out = T1.write(source, plan);
  eq(t1Read(made).names.length, 10, 'the old names');
  const now = T1.read(out.program, out.length1, out.length2);
  for (const letter of 'ARab') assert(sameBytes(source.outline(source.placeOf(letter)), now.outline(now.placeOf(letter))), `the outline of ${letter}`);
  // Five subroutines, as they were; the old bytes of the other letters are in no place of the program.
  const plain = latin1Text(t1PlainOf(out));
  eq((plain.match(/dup \d \d+ RD /g) ?? []).length, 5, 'five subroutines');
  assert(!plain.includes('/Q '), 'no glyph that went');
  // The clear text and the trailer as they were; the new program is not longer than the old.
  const oldClear = latin1Text(made.bytes.slice(0, made.length1));
  assert(t1ClearOf(out).startsWith(oldClear.slice(0, oldClear.indexOf('dup 1 /'))), 'the clear text up to the encoding');
  assert(out.program.length < made.bytes.length, 'shorter');
  assert(sameBytes(made.bytes.slice(made.length1 + made.length2), out.program.slice(out.length1 + out.length2)), 'the trailer');
  eq(out.length3, made.bytes.length - made.length1 - made.length2, 'length3');
  // The same four bytes that mean nothing lead the encrypted part.
  eq(list(T1.decrypt(out.program, out.length1, out.length1 + 4, 55665)), [72, 68, 85, 32], 'the lead bytes');
});

await test("the codes of a Type 1 font are the rank of their records, not of their old numbers", async () => {
  const made = t1Lo('xQRAPbyaz');
  const [, plan] = await t1PlanCoded(made, 'ARab');
  // A is code 1 and 'r' (an old code of 3) is not there.
  const old = t1Read(made);
  const codeOf = (letter) => { for (let code = 1; code <= 255; code++) if (old.ownName(code) === letter) return code; return -1; };
  eq([...'ARab'].map((c) => plan.codes[codeOf(c)]), [1, 2, 3, 4], 'the codes');
  eq(plan.codes[codeOf('Q')], -1, 'a letter that went');
});

await test('a pinned letter of a Type 1 font keeps its code and the others are numbered around it', async () => {
  const made = t1Lo('abcdefg');
  // The letter 'd' keeps code 4, which it has: the others are numbered around it.
  const [, plan] = await t1PlanCoded(made, 'abcdefg', 4);
  const old = t1Read(made);
  const codeOf = (letter) => { for (let code = 1; code <= 255; code++) if (old.ownName(code) === letter) return code; return -1; };
  eq(plan.codes[codeOf('d')], 4, 'd');
  eq([...'abcdefg'].map((c) => plan.codes[codeOf(c)]), [1, 2, 3, 4, 5, 6, 7], 'all');
  // With a letter gone the others are numbered around the pinned one, skipping its number: d keeps 4, e and f are 3 and 5.
  const [, around] = await t1PlanCoded(made, 'abdefg', 4);
  eq([...'abdefg'].map((c) => around.codes[codeOf(c)]), [1, 2, 4, 3, 5, 6], 'around d');
  // Where the letters left can't fill the numbers below the pinned one, there is no plan.
  isNull(await t1PlanCoded(t1Lo('abcde'), 'ae', 5), 'too few others');
});

// ---- Codes that stay ----

function t1Named(order, { extra = '', between = '\n' } = {}) {
  // cairo: the codes are the letters' own, the entries in the order of the codes.
  const all = [...order, ...extra];
  const glyphs = [['.notdef', t1Notdef], ...all.map((c) => [c, t1Outline(c.charCodeAt(0))])];
  return t1Font(glyphs, all.map((c) => [c.charCodeAt(0), c]).sort((p, q) => p[0] - q[0]), { between });
}

async function t1PlannedNamed(made, live) {
  const source = t1Read(made);
  if (!source) return null;
  const plan = await T1.planNamed(source, new Map([...live].map((c) => [c.charCodeAt(0), c])));
  return plan ? [source, plan] : null;
}

await test('a Type 1 font named by its glyphs comes out the same whatever order and glyphs the document had before', async () => {
  const out = async (made) => {
    const [source, plan] = await t1PlannedNamed(made, 'ARab');
    const written = T1.write(source, plan);
    assert(T1.holds(source, plan, written), 'holds');
    return written;
  };
  const one = await out(t1Named('xQRAPbyaz'));
  const two = await out(t1Named('zybaRPAQxk', { extra: 'D' }));
  t1Same(one, two, 'one and two');
  // The glyphs in the order of their names, the codes as they were.
  eq(t1NamesOf(one), ['.notdef', 'A', 'R', 'a', 'b'], 'names');
  assert(t1ClearOf(one).includes('for\ndup 65 /A put\ndup 82 /R put\ndup 97 /a put\ndup 98 /b put\nreadonly def\n'), 'the encoding lines');
});

// ---- Where the font is left as it is ----

await test('a Type 1 font is only read where it is understood beyond doubt', () => {
  notNull(t1Read(t1Lo('ab')), 'a font it knows');
  // A sixth subroutine (cairo's copies of a Type 1 font keep those their glyphs called).
  isNull(t1Read(t1Lo('ab', { subrs: [...t1Subrs, bytes(11)] })), 'a sixth subroutine');
  isNull(t1Read(t1Lo('ab', { subrs: t1Subrs.slice(0, 4) })), 'four subroutines');
  // No .notdef; two entries to a line; a name twice; two entries that store differently.
  isNull(t1Read(t1Lo('ab', { withNotdef: false })), 'no .notdef');
  isNull(t1Read(t1Lo('ab', { between: ' ' })), 'two entries to a line');
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['a', t1Outline(98)]], [[1, 'a']])), 'a name twice');
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { tails: [' ND\n', ' ND\n', 'ND\n'] })), 'entries that store differently');
  // An encoding that isn't filled first, or gives a glyph the program hasn't, or a code twice.
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)]], [[1, 'a']], { filled: false })), 'not filled first');
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)]], [[1, 'a'], [2, 'b']])), 'a glyph the program has not');
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a'], [1, 'b']])), 'a code twice');
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)]], [])), 'no entries');
  // A program in the wrapping of a .pfb file.
  const made = t1Lo('ab');
  isNull(T1.read(cat(bytes(0x80, 1), made.bytes), made.length1 + 2, made.length2), 'a .pfb');
  // Written as hex digits it is read, and written again as bytes.
  notNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { hex: true })), 'hex digits');
  // The words that read an outline: RD, or -|.
  notNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { reader: '-|' })), 'the word -|');
});

await test("a Type 1 font's UniqueID is left out so the numbers of several fonts say nothing of their order", async () => {
  const font = (id) => t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { id });
  const one = await t1Written(font('4100001'), 'ab');
  const two = await t1Written(font('4100002'), 'ab');
  t1Same(one, two, 'two numbers');
  assert(!t1ClearOf(one).includes('UniqueID'), 'none in the clear text');
  assert(!latin1Text(t1PlainOf(one)).includes('UniqueID'), 'none in the private dictionary');
  // The clear text only, or the private dictionary only (cairo's copies have it in the second).
  const clearOnly = font(null);
  t1Same(await t1Written(clearOnly, 'ab'), one, 'no number at all');
  const privateOnly = t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { id: '4100003', clearId: null });
  t1Same(await t1Written(privateOnly, 'ab'), one, 'the private dictionary only');
  // A font with an /XUID, an /UniqueID that isn't a number or one written after the outlines is left as it is.
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)]], [[1, 'a']], { other: '/XUID [1 11 4100001]def\n' })), 'an XUID');
  isNull(t1Read(t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)]], [[1, 'a']], { id: '{4100001} readonly' })), 'a UniqueID that is no number');
});

await test("a subset's tag in the Type 1 program leaves the font as it is", () => {
  const made = t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { tag: 'BAAAAA' });
  notNull(t1Read(made), 'without a tag');
  isNull(t1Read(made, 'BAAAAA'), 'its own tag');
  notNull(t1Read(made, 'CAAAAA'), 'another tag');
});

await test('codes not numbered by first use are left to the fonts that name their letters', async () => {
  // The codes don't rise along the glyphs: not a font numbered by first use.
  const made = t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)], ['c', t1Outline(99)]], [[3, 'a'], [2, 'b'], [1, 'c']].sort((p, q) => p[0] - q[0]));
  assert(!t1Read(made).numbered, 'not numbered');
  isNull(await t1PlanCoded(made, 'abc'), 'no plan by codes');
  // A glyph with no code of its own in the encoding.
  const missing = t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[1, 'a']]);
  assert(!t1Read(missing).numbered, 'a glyph without a code');
  // Code 0 isn't one a font numbers by first use.
  assert(t1Read(t1Lo('abc')).numbered, 'numbered');
  const zero = t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]], [[0, 'a'], [1, 'b']]);
  assert(!t1Read(zero).numbered, 'code 0');
});

await test("a Type 1 font named by its glyphs is left where the codes don't lead to the glyphs the way the encoding does", async () => {
  const source = t1Read(t1Named('abc'));
  const plan = (live) => T1.planNamed(source, new Map(live));
  notNull(await plan([[97, 'a'], [98, 'b']]), 'what the encoding says');
  // The encoding the PDF names gives the code another glyph than the program's own.
  isNull(await plan([[97, 'b']]), 'another glyph');
  // A code the program's encoding doesn't give; .notdef; two codes for one glyph; nothing.
  isNull(await plan([[100, 'd']]), 'a code the program does not give');
  isNull(await plan([[97, '.notdef']]), '.notdef');
  isNull(await plan([]), 'nothing');
  const twice = t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)]], [[65, 'a'], [97, 'a']]);
  isNull(await T1.planNamed(t1Read(twice), new Map([[65, 'a'], [97, 'a']])), 'two codes for one glyph');
});

await test('Type 1 glyph names that are only the old order leave the font as it is', async () => {
  // Glyphs named g1, g2, g3 are numbered in the order they came, as the codes are.
  const names = ['g1', 'g2', 'g3', 'g4'];
  const ordinal = t1Font([['.notdef', t1Notdef], ...names.map((n, i) => [n, t1Outline(i)])], names.map((n, i) => [i + 1, n]));
  isNull(await T1.planCoded(t1Read(ordinal), [1, 2, 3], -1, null, (code) => [bytes(code)]), 'rising numbers');
  // A real font's glyph numbers are larger than its count, and rise or not as they will.
  const real = t1Font([['.notdef', t1Notdef], ...['glyph517', 'glyph9000', 'glyph12'].map((n) => [n, t1Outline(n.length)])], [[1, 'glyph517'], [2, 'glyph9000'], [3, 'glyph12']]);
  notNull(await T1.planCoded(t1Read(real), [1, 2, 3], -1, null, (code) => [bytes(code)]), 'numbers past the count');
  // The same by name, for a font whose codes stay.
  const namedOrdinal = t1Font([['.notdef', t1Notdef], ...names.map((n, i) => [n, t1Outline(i)])], names.map((n, i) => [65 + i, n]));
  isNull(await T1.planNamed(t1Read(namedOrdinal), new Map([[65, 'g1'], [66, 'g2'], [67, 'g3']])), 'rising numbers by name');
});

await test('a Type 1 glyph put together from others or too long to run leaves the font as it is', async () => {
  const records = (code) => [bytes(code)];
  const together = t1Font([['.notdef', t1Notdef], ['a', t1Outline(97)], ['eacute', t1Joined(101, 194)]], [[1, 'a'], [2, 'eacute']]);
  isNull(await T1.planCoded(t1Read(together), [1, 2], -1, null, records), 'put together');
  notNull(await T1.planCoded(t1Read(together), [1], -1, null, records), 'the glyph that is not put together');
  // In a subroutine, no telling which glyphs use it.
  const inSubroutine = [...t1Subrs.slice(0, 4), cat(t1Number(0), t1Number(0), bytes(255, 0, 0, 0, 101, 255, 0, 0, 0, 194, 12, 6, 11))];
  isNull(t1Read(t1Lo('ab', { subrs: inSubroutine })), 'a subroutine that puts a glyph together');
  // A subroutine that calls itself: PDFBox puts it in without a limit.
  const loop = [...t1Subrs.slice(0, 3), cat(t1Number(3), bytes(10, 11)), t1Subrs[4]];
  const looping = t1Font([['.notdef', t1Notdef], ['a', cat(t1Number(0), t1Number(100), bytes(13), t1Number(3), bytes(10, 14))], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { subrs: loop });
  isNull(await T1.planCoded(t1Read(looping), [1, 2], -1, null, records), 'a subroutine that calls itself');
  // A glyph that calls a subroutine that stays within the budget is fine.
  const calls = t1Font([['.notdef', t1Notdef], ['a', cat(t1Number(0), t1Number(100), bytes(13), t1Number(1), bytes(10, 14))], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']]);
  notNull(await T1.planCoded(t1Read(calls), [1, 2], -1, null, records), 'a call within the budget');
});

await test('Type 1 subroutines that call each other too often are over the budget, and refused fast', async () => {
  // Subroutine 0 holds two hundred calls of 1, which holds two hundred of 2 and so on: PDFBox would make 200^4 elements.
  const calls = (to) => cat(...Array.from({ length: 200 }, () => cat(t1Number(to), bytes(10))), bytes(11));
  const deep = [calls(1), calls(2), calls(3), calls(4), bytes(11)];
  const glyph = cat(t1Number(0), t1Number(100), bytes(13), t1Number(0), bytes(10, 14));
  const made = t1Font([['.notdef', t1Notdef], ['a', glyph], ['b', t1Outline(98)]], [[1, 'a'], [2, 'b']], { subrs: deep });
  notNull(t1Read(made), 'read');
  const started = performance.now();
  isNull(await T1.planCoded(t1Read(made), [1, 2], -1, null, (code) => [bytes(code)]), 'over the budget');
  const took = performance.now() - started;
  assert(took < 400, `refused in ${took.toFixed(0)} ms`);
});

await test("any byte of the Type 1 result that doesn't say what was planned is found on reading back", async () => {
  const made = t1Lo('xQRAPbyaz');
  const [source, plan] = await t1PlanCoded(made, 'ARab');
  const out = T1.write(source, plan);
  assert(T1.holds(source, plan, out), 'holds');
  // A glyph in the wrong place.
  const swapped = Int32Array.from(plan.order);
  [swapped[1], swapped[2]] = [swapped[2], swapped[1]];
  assert(!T1.holds(source, new T1.Plan(swapped, plan.codes, Int32Array.from(plan.order, (_, i) => i)), out), 'a glyph in the wrong place');
  // A byte of the clear text (the trailer is the same bytes), of the encrypted part (any), changed.
  const clear = out.program.slice();
  clear[5] = (clear[5] + 1) & 0xFF;
  assert(!T1.holds(source, plan, new T1.Written(clear, out.length1, out.length2, out.length3)), 'a byte of the clear text');
  const trailer = out.program.slice();
  trailer[trailer.length - 3] = 'x'.charCodeAt(0);
  assert(!T1.holds(source, plan, new T1.Written(trailer, out.length1, out.length2, out.length3)), 'a byte of the trailer');
  // The glyph lines of the encoding not as planned.
  assert(!T1.holds(source, new T1.Plan(plan.order, plan.codes, Int32Array.from(plan.order, (_, i) => (i === 0 ? 0 : i + 1))), out), 'other codes');
  // Every byte of the encrypted part changed one at a time (decrypted, changed, encrypted again): all found but the lead's four.
  const plain = T1.decrypt(out.program, out.length1, out.length1 + out.length2, 55665);
  let found = 0;
  for (let at = 4; at < plain.length; at++) {
    const bad = plain.slice();
    bad[at] ^= 0x01;
    const program = cat(out.program.slice(0, out.length1), t1Encrypt(bad, 55665), out.program.slice(out.length1 + out.length2));
    if (!T1.holds(source, plan, new T1.Written(program, out.length1, out.length2, out.length3))) found++;
  }
  assert(found >= plain.length - 4 - 24, `${found} of ${plain.length - 4} changed bytes found`);
});

await test('a tick is awaited between Type 1 glyphs and stops the plan, and a cancel is not taken for damage', async () => {
  const source = t1Read(t1Lo('abcd'));
  let calls = 0;
  notNull(await T1.planCoded(source, [1, 2, 3], -1, () => { calls++; }, (code) => [bytes(code)]), 'a plan with a tick');
  eq(calls, 1, 'one tick before the first glyph (four glyphs, one every 64)');
  const stop = new Error('stop');
  let seen = null;
  try {
    await T1.planCoded(source, [1, 2, 3], -1, () => { throw stop; }, (code) => [bytes(code)]);
  } catch (e) {
    seen = e;
  }
  assert(seen === stop, 'a cancel is not swallowed: it passes through as it is thrown');
  let seenNamed = null;
  try {
    await T1.planNamed(t1Read(t1Named('abc')), new Map([[97, 'a']]), () => { throw stop; });
  } catch (e) {
    seenNamed = e;
  }
  assert(seenNamed === stop, 'by name too');
  // A font of 255 glyphs: one tick before each 64th (the first, the 65th, the 129th and the 193rd of 256 with .notdef).
  const names = Array.from({ length: 255 }, (_, i) => String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)));
  const big = t1Font([['.notdef', t1Notdef], ...names.map((name, i) => [name, t1Outline((i % 90) + 1)])], names.map((name, i) => [i + 1, name]));
  const bigSource = T1.read(big.bytes, big.length1, big.length2);
  let ticks = 0;
  notNull(await T1.planCoded(bigSource, Array.from({ length: 255 }, (_, i) => i + 1), -1, () => { ticks++; }, (code) => [bytes(code)]), 'a plan of 256 glyphs');
  eq(ticks, 4, 'ticks for 256 glyphs');
  let n = 0;
  let seenHalf = null;
  try {
    await T1.planCoded(bigSource, Array.from({ length: 255 }, (_, i) => i + 1), -1, () => { if (++n === 3) throw stop; }, (code) => [bytes(code)]);
  } catch (e) {
    seenHalf = e;
  }
  assert(seenHalf === stop && n === 3, 'stopped half way');
});

await test('the lead bytes and the form of the encrypted part do not change what is written', async () => {
  const glyphs = [['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]];
  const codes = [[1, 'a'], [2, 'b']];
  const plain = t1Font(glyphs, codes);
  const hex = t1Font(glyphs, codes, { hex: true });
  const one = T1.write(t1Read(plain), (await t1PlanCoded(plain, 'ab'))[1]);
  const two = T1.write(t1Read(hex), (await t1PlanCoded(hex, 'ab'))[1]);
  t1Same(one, two, 'bytes and hex');
});

await test('an encrypted part that would begin like hex digits or a space gets four zeros to lead it, so that it is read as bytes', async () => {
  // Lead bytes that encrypt to "0000" (four hex digits, which a reader takes for hex) or to a space first.
  const glyphs = [['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]];
  const codes = [[1, 'a'], [2, 'b']];
  for (const [what, wanted] of [['hex digits', [0x30, 0x30, 0x30, 0x30]], ['a space', [0x20, 0x41, 0x42, 0x43]]]) {
    // Written as hex digits (as bytes this program could not be read), these leads still give such bytes when written as bytes.
    const made = t1Font(glyphs, codes, { hex: true, lead: t1LeadFor(wanted) });
    notNull(t1Read(made), `the hex form of ${what}`);
    const [source, plan] = await t1PlanCoded(made, 'ab');
    const out = T1.write(source, plan);
    notNull(out, `written for ${what}`);
    // The program is read as bytes (without the zeros it would be taken for hex digits and not read at all) ...
    notNull(T1.read(out.program, out.length1, out.length2), `read back for ${what}`);
    // ... but its lead is no longer the old one, so the read-back finds the difference and the font is left as it is (as the app does).
    assert(!T1.holds(source, plan, out), `the read-back finds the lead changed for ${what}`);
    eq(list(T1.decrypt(out.program, out.length1, out.length1 + 4, 55665)), [0, 0, 0, 0], `four zeros lead for ${what}`);
    const first = out.program.slice(out.length1, out.length1 + 4);
    assert(!(first.every((v) => T1.isHex(v)) || T1.isSpace(first[0])), `the bytes do not look like ${what}`);
  }
  // Leads that do not look like either are kept.
  const made = t1Font(glyphs, codes, { hex: true, lead: bytes(1, 2, 3, 4) });
  const [source, plan] = await t1PlanCoded(made, 'ab');
  const out = T1.write(source, plan);
  eq(list(T1.decrypt(out.program, out.length1, out.length1 + 4, 55665)), [1, 2, 3, 4], 'other leads stay');
  assert(T1.holds(source, plan, out), 'and the program holds');
});

await test('a Type 1 font with an encoding of the standard names, or one given twice, is left as it is', () => {
  const glyphs = [['.notdef', t1Notdef], ['a', t1Outline(97)]];
  // StandardEncoding gives no entries to number: the same set the app refuses.
  isNull(t1Read(t1Font(glyphs, [[1, 'a']], { encoding: '/Encoding StandardEncoding def\n' })), 'StandardEncoding');
  // An encoding of the font's own, but twice: no telling which holds.
  const twice = '/Encoding 256 array\n0 1 255 {1 index exch /.notdef put} for\ndup 1 /a put\nreadonly def\n/Encoding 256 array\n0 1 255 {1 index exch /.notdef put} for\ndup 1 /a put\nreadonly def\n';
  isNull(t1Read(t1Font(glyphs, [[1, 'a']], { encoding: twice })), 'an encoding twice');
  // The ordinary one is read.
  notNull(t1Read(t1Font(glyphs, [[1, 'a']])), 'an ordinary encoding');
});

// ---- What else leaves a Type 1 font as it is, and what a plan or a written program must be ----

const t1Pair = [['.notdef', t1Notdef], ['a', t1Outline(97)], ['b', t1Outline(98)]];
const t1PairCodes = [[1, 'a'], [2, 'b']];

await test('a Type 1 font is left as it is where a part of it is written in a way that is not read', () => {
  const font = (more = {}, codes = t1PairCodes, glyphs = t1Pair) => t1Font(glyphs, codes, more);
  notNull(t1Read(font()), 'the font as it is');
  // The subroutines are the numbers 0 to 4 in turn.
  isNull(t1Read(font({ subrNumbers: [1, 0, 2, 3, 4] })), 'subroutines out of order');
  // An entry's head is written as the program writes them all again: one space between its parts.
  isNull(t1Read(font({ entry: (name, length, reader, i) => (i === 2 ? `/${name}  ${length} ${reader} ` : `/${name} ${length} ${reader} `) })), 'two spaces in an entry');
  // .notdef is no glyph of a code; the lines of the encoding are written alike.
  isNull(t1Read(font({}, [[1, 'a'], [2, '.notdef']])), 'a code of .notdef');
  const three = [...t1Pair, ['c', t1Outline(99)]];
  const lines = [[1, 'a'], [2, 'b'], [3, 'c']];
  notNull(t1Read(font({ between: ['\n  ', '\n  '] }, lines, three)), 'lines alike');
  isNull(t1Read(font({ between: ['\n', '\n\n'] }, lines, three)), 'lines apart by other bytes');
  // The clear text ends by handing over to the encrypted part; a number of the encrypted part may not be odd digits of hex.
  const made = font();
  const at = latin1Text(made.bytes).indexOf('eexec');
  const noEexec = made.bytes.slice();
  noEexec[at + 4] = 'd'.charCodeAt(0);
  isNull(T1.read(noEexec, made.length1, made.length2), 'the clear text does not end in eexec');
  // Bytes that begin with a space would be skipped by one reader and not by another.
  isNull(t1Read(font({ lead: t1LeadFor([0x20, 0x41, 0x42, 0x43]) })), 'bytes that begin with a space');
  const hex = font({ hex: true });
  const end = hex.length1 + hex.length2;
  notNull(T1.read(hex.bytes, hex.length1, hex.length2), 'hex digits');
  isNull(T1.read(cat(hex.bytes.slice(0, end - 1), ascii('0'), hex.bytes.slice(end - 1)), hex.length1, hex.length2 + 1), 'a half byte of hex');
  // lenIV: how many bytes lead an outline; -1 for none (written plain), nothing below that.
  notNull(t1Read(font({ other: '/lenIV 4 def\n' })), 'lenIV 4');
  isNull(t1Read(font({ other: '/lenIV -2 def\n' })), 'lenIV -2');
  // A font's own number written in a way the drop does not know, or left in a part that is not dropped.
  notNull(t1Read(font({ clearId: '4100001' })), 'a UniqueID entry');
  isNull(t1Read(font({ clearId: '4100001def' })), 'a UniqueID with no space before its def');
  for (const [where, text] of [['between two subroutines', { inSubr: '%UniqueID\n' }], ['after the subroutines', { afterSubrs: '%XUID\n' }], ['after the dictionary is opened', { afterDict: '%UniqueID\n' }], ['after the glyphs', { afterGlyphs: '%UniqueID\n' }], ['at the very end', { atEnd: '%UniqueID\n' }]]) {
    isNull(t1Read(font(text)), `a number left ${where}`);
  }
  // The word that reads an outline may be one the font defines (here XX), which parse understands.
  const own = font({ reader: 'XX' });
  notNull(T1.parse(own.bytes, own.length1, own.length2), 'a word the font defines');
  // The tag of the subset in the program, anywhere that is no outline.
  const tagged = (more, glyphs = t1Pair, codes = t1PairCodes) => t1Font(glyphs, codes, more);
  notNull(T1.read(...[tagged({}), 0].slice(0, 1).map((m) => m.bytes), tagged({}).length1, tagged({}).length2, 'BAAAAA'), 'a tag that is not there');
  for (const [where, made] of [
    ['the clear text', tagged({ tag: 'BAAAAA' })],
    ['the first part of the encrypted text', tagged({ other: '/Notice (BAAAAA) def\n' })],
    ['its end', tagged({ afterGlyphs: '%BAAAAA\n' })],
    ['a glyph name', tagged({}, [['.notdef', t1Notdef], ['a', t1Outline(97)], ['xBAAAAAx', t1Outline(98)]], [[1, 'a']])],
  ]) {
    isNull(t1Read(made, 'BAAAAA'), `the tag in ${where}`);
  }
});

await test('PostScript tokens: a string holds escaped brackets, a comment ends with its line, a number has its sign', () => {
  const read = (source) => {
    const t = new T1.Tokens(ascii(source), 0, source.length);
    const out = [];
    while (t.next()) out.push([t.kind, t.text(), t.number()]);
    return out;
  };
  eq(read('(a\\)b) /n'), [[T1.OTHER, '(a\\)b)', null], [T1.NAME, '/n', null]], 'an escaped bracket');
  eq(read('((a)b) 7'), [[T1.OTHER, '((a)b)', null], [T1.WORD, '7', 7]], 'brackets that pair up');
  eq(read('% (\n12'), [[T1.WORD, '12', 12]], 'a comment');
  eq(read('% (\r12'), [[T1.WORD, '12', 12]], 'a comment ended by a carriage return');
  eq(read('-7 +7 7.5 1234567890 123456789'), [[T1.WORD, '-7', -7], [T1.WORD, '+7', 7], [T1.WORD, '7.5', null], [T1.WORD, '1234567890', null], [T1.WORD, '123456789', 123456789]], 'numbers');
  eq(read('{ a } [ b ] << >> <4f>').map((t) => t[0]), [T1.OPEN, T1.WORD, T1.CLOSE, T1.OTHER, T1.WORD, T1.OTHER, T1.OTHER, T1.OTHER, T1.OTHER], 'brackets');
  eq(read('a )'), [[T1.WORD, 'a', null]], 'a bracket that closes nothing ends the reading');
  eq(read('(open'), [], 'a string that never ends');
});

await test('a Type 1 plan by codes is made only where every code leads to a glyph, and the glyphs are told apart by their names', async () => {
  const same = () => [bytes(5, 0, 0)];
  const source = t1Read(t1Lo('abc'));
  notNull(await T1.planCoded(source, [1, 2], -1, null, same), 'what is asked');
  isNull(await T1.planCoded(source, [1, 77], -1, null, same), 'a code the encoding does not give');
  isNull(await T1.planCoded(source, [1, 2], -1, null, (code) => (code === 2 ? null : [bytes(1)])), 'a code with no record');
  isNull(await T1.planCoded(source, [], -1, null, same), 'no code at all');
  isNull(await T1.planCoded(source, [1, 2], 9, null, same), 'a pinned code that is no code');
  // Records that are alike but for the glyph are two codes, told apart by the glyph's name.
  eq(list((await T1.planCoded(t1Read(t1Lo('ab')), [1, 2], -1, null, same)).codes.slice(1, 3)), [1, 2], 'a before b');
  eq(list((await T1.planCoded(t1Read(t1Lo('ba')), [1, 2], -1, null, same)).codes.slice(1, 3)), [2, 1], 'b before a');
  // A font that is no one numbered by first use, or a code of the first use that is 0, is no plan by codes.
  const zero = t1Font(t1Pair, [[0, 'a'], [1, 'b']]);
  isNull(await T1.planCoded(t1Read(zero), [0, 1], -1, null, same), 'code 0');
});

await test('a Type 1 plan by names is made in the order of the names and only for codes the encoding gives', async () => {
  // The glyphs z and a are written z first: in the order of their names a is first, the codes stay.
  const made = t1Font([['.notdef', t1Notdef], ['z', t1Outline(122)], ['a', t1Outline(97)]], [[1, 'z'], [2, 'a']]);
  const source = t1Read(made);
  const plan = await T1.planNamed(source, new Map([[1, 'z'], [2, 'a']]));
  eq(list(plan.order), [0, 2, 1], 'a then z');
  eq(list(plan.ownCodes), [0, 2, 1], 'their codes');
  const out = T1.write(source, plan);
  assert(T1.holds(source, plan, out), 'holds');
  eq(t1NamesOf(out), ['.notdef', 'a', 'z'], 'names');
  assert(t1ClearOf(out).includes('dup 1 /z put\ndup 2 /a put\n'), 'the lines in the order of the codes');
  // Code 0 is no code to number (a font may give it a glyph, the viewer does not take it).
  const zero = t1Font(t1Pair, [[0, 'a'], [1, 'b']]);
  isNull(await T1.planNamed(t1Read(zero), new Map([[0, 'a']])), 'code 0');
  notNull(await T1.planNamed(t1Read(zero), new Map([[1, 'b']])), 'code 1');
  isNull(await T1.planNamed(t1Read(zero), new Map([[256, 'a']])), 'code 256');
});

await test('Type 1 names that are the old order are told by the old order of the glyphs, not by the order they come in', async () => {
  const names = ['g1', 'g2', 'g3', 'g4'];
  const ordinal = t1Font([['.notdef', t1Notdef], ...names.map((n, i) => [n, t1Outline(i)])], names.map((n, i) => [i + 1, n]));
  // The records put the glyphs in the opposite order: still the names rise with the old numbers of the glyphs.
  isNull(await T1.planCoded(t1Read(ordinal), [1, 2, 3], -1, null, (code) => [bytes(9 - code)]), 'in the opposite order');
});

await test('the glyphs of a Type 1 font are read within one budget for all of them, and a callsubr with nothing before it is no plan', async () => {
  const fan = (to, n) => cat(...Array.from({ length: n }, () => cat(t1Number(to), bytes(10))), bytes(11));
  const heavy = [fan(1, 90), fan(2, 90), fan(3, 90), bytes(11), bytes(11)];
  const glyph = cat(t1Number(0), t1Number(100), bytes(13), t1Number(0), bytes(10, 14));
  const made = t1Font([['.notdef', t1Notdef], ['a', glyph], ['b', glyph], ['c', glyph]], [[1, 'a'], [2, 'b'], [3, 'c']], { subrs: heavy });
  const records = (code) => [bytes(code)];
  // One glyph is 729,000 calls of the last subroutine; two of them are within the budget of 4,194,304 elements, three are not.
  notNull(await T1.planCoded(t1Read(made), [1, 2], -1, null, records), 'two glyphs');
  isNull(await T1.planCoded(t1Read(made), [1, 2, 3], -1, null, records), 'three glyphs');
  // A callsubr that finds nothing to call is no outline PDFBox reads.
  const bare = t1Font([['.notdef', t1Notdef], ['a', bytes(10, 14)], ['b', t1Outline(98)]], t1PairCodes);
  isNull(await T1.planCoded(t1Read(bare), [1, 2], -1, null, records), 'a call of nothing');
  // A subroutine that returns takes its own return off the numbers; one that does not leaves what lies there.
  const nothing = [...t1Subrs.slice(0, 3), new Uint8Array(0), t1Subrs[4]];
  const twice = cat(bytes(12, 11), t1Number(3), bytes(10), bytes(10, 14));
  const left = t1Font([['.notdef', t1Notdef], ['a', twice], ['b', t1Outline(98)]], t1PairCodes, { subrs: nothing });
  notNull(await T1.planCoded(t1Read(left), [1, 2], -1, null, records), 'an escape operator is no return');
  const doubled = cat(t1Number(3), bytes(10), bytes(10, 14));
  const gone = t1Font([['.notdef', t1Notdef], ['a', doubled], ['b', t1Outline(98)]], t1PairCodes);
  isNull(await T1.planCoded(t1Read(gone), [1, 2], -1, null, records), 'a return taken off, then a call of nothing');
});

await test('a plan that does not fit the Type 1 program is not written, and the lines and entries keep the form the font gave them', async () => {
  const made = t1Lo('abc');
  const [source, plan] = await t1PlanCoded(made, 'abc');
  notNull(T1.write(source, plan), 'a plan that fits');
  const make = (o) => new T1.Plan(o.order ?? plan.order, plan.codes, o.ownCodes ?? plan.ownCodes);
  isNull(T1.write(source, make({ order: Int32Array.of(1, 0, 2, 3) })), 'glyph .notdef not first');
  isNull(T1.write(source, make({ order: Int32Array.of(0, 1, 1, 2) })), 'a glyph twice');
  isNull(T1.write(source, make({ order: Int32Array.of(0, 1, 2, 9) })), 'a glyph that is not there');
  isNull(T1.write(source, make({ order: new Int32Array(0) })), 'no glyph');
  isNull(T1.write(source, make({ ownCodes: Int32Array.of(0, 1, 1, 3) })), 'a code twice');
  isNull(T1.write(source, make({ ownCodes: Int32Array.of(0, 1, 2, 256) })), 'a code past 255');
  isNull(T1.write(source, make({ ownCodes: Int32Array.of(0, 1, 2, 0) })), 'code 0');
  // The words that store an entry and the bytes that part two lines are the font's own.
  const three = t1Font([...t1Pair, ['c', t1Outline(99)]], [[1, 'a'], [2, 'b'], [3, 'c']], { between: '\n  ', tails: Array(4).fill(' |-\n') });
  const out = await t1Written(three, 'abc');
  assert(t1ClearOf(out).includes('dup 1 /a put\n  dup 2 /b put\n  dup 3 /c put'), 'the lines are parted as they were');
  const again = T1.read(out.program, out.length1, out.length2);
  eq(latin1Text(again.tail), ' |-\n', 'the words that store an entry');
  eq(latin1Text(again.separator), '\n  ', 'the bytes between lines');
});

await test('read back, a Type 1 program is not what was planned where any byte of it is not, and the lines of the encoding are in the order of the codes', async () => {
  const made = t1Lo('xQRAPbyaz');
  const [source, plan] = await t1PlanCoded(made, 'ARab');
  const out = T1.write(source, plan);
  const check = (program) => T1.holds(source, plan, new T1.Written(program, out.length1, out.length2, out.length3));
  // Every byte of the encrypted part (decrypted, changed, encrypted again), of the clear text and of the trailer, changed one at a time.
  const plain = T1.decrypt(out.program, out.length1, out.length1 + out.length2, 55665);
  const missed = [];
  for (let at = 0; at < plain.length; at++) {
    const bad = plain.slice();
    bad[at] ^= 1;
    if (check(cat(out.program.slice(0, out.length1), t1Encrypt(bad, 55665), out.program.slice(out.length1 + out.length2)))) missed.push(`encrypted ${at}`);
  }
  for (let at = 0; at < out.program.length; at++) {
    if (at >= out.length1 && at < out.length1 + out.length2) continue;
    const bad = out.program.slice();
    bad[at] ^= 1;
    if (check(bad)) missed.push(`clear ${at}`);
  }
  eq(missed, [], 'bytes whose change is not found');
  // A different number of glyphs is found whatever else is the same.
  assert(!T1.holds(source, new T1.Plan(plan.order.slice(0, 3), plan.codes, plan.ownCodes.slice(0, 3)), out), 'fewer glyphs than written');
  // The lines of the encoding as they are, but out of the order of their codes.
  const text = t1ClearOf(out);
  const one = text.indexOf('dup 1 /A put');
  const two = text.indexOf('dup 2 /R put');
  assert(one > 0 && two > one, 'lines to swap');
  const swapped = latin1Text(out.program.slice(0, out.length1)).replace('dup 1 /A put\ndup 2 /R put', 'dup 2 /R put\ndup 1 /A put');
  assert(swapped.length === out.length1 && swapped !== text, 'the swap');
  assert(!check(cat(latin1(swapped), out.program.slice(out.length1))), 'lines out of the order of their codes');
  // A line of the encoding missing, though what is before and after the lines is as it was.
  const fewer = latin1Text(out.program.slice(0, out.length1)).replace('\ndup 4 /b put', '');
  assert(fewer.length < out.length1 && T1.read(cat(latin1(fewer), out.program.slice(out.length1)), fewer.length, out.length2) !== null, 'a program with a line less that is read');
  assert(!T1.holds(source, plan, new T1.Written(cat(latin1(fewer), out.program.slice(out.length1)), fewer.length, out.length2, out.length3)), 'a line of the encoding less than planned');
});

// =================================================================================================
// On real programs: LibreOffice's, and pdf-lib's subset of Noto Sans; fontkit as the reader
// =================================================================================================

/** Each FontFile2 program of a PDF, with the font dictionary it is for. */
async function programsOf(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Type'))?.toString() !== '/FontDescriptor') continue;
    const ref = object.get(PDFName.of('FontFile2'));
    const stream = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
    if (stream instanceof PDFRawStream) out.push(decodePDFRawStream(stream).decode());
  }
  return out;
}

/** What fontkit draws for glyph `gid` of `font`, and its width. */
const drawn = (font, gid) => {
  const glyph = font.getGlyph(gid);
  return `${glyph.advanceWidth} ${glyph.path.toSVG()}`;
};

/**
 * `glyphs` written in another order (glyph 0 first, then those of `live` and their parts, the
 * order turned round): a program as another document's first use might have numbered it. Gives the
 * program and each old glyph's number in it.
 */
function reordered(glyphs, live) {
  const forward = R.planGlyphs(glyphs, live);
  const order = Int32Array.from([0, ...[...forward.order.slice(1)].reverse()]);
  const glyphOf = new Int32Array(glyphs.count).fill(-1);
  order.forEach((old, at) => { glyphOf[old] = at; });
  // Every glyph that looks the same as one placed leads where it does.
  for (let g = 0; g < glyphs.count; g++) if (forward.glyphOf[g] >= 0) glyphOf[g] = glyphOf[forward.order[forward.glyphOf[g]]];
  return { program: R.write(glyphs, new R.Plan(new Int32Array(0), order, glyphOf, null)), glyphOf };
}

await test("LibreOffice's own program: each kept code draws the same, whatever order the glyphs were in", async () => {
  const pdf = await readFile(join(root, 'tests', 'fixtures', 'redact', 'libreoffice-letter.pdf'));
  const [font] = await programsOf(pdf);
  notNull(font, 'the letter has a TrueType program');
  const glyphs = R.read(font);
  notNull(glyphs, 'LibreOffice writes a program reordering.js understands');
  const gids = symbolicGlyphs(font);
  const codes = gids.map((g, code) => (g > 0 ? code : -1)).filter((code) => code > 0);
  assert(codes.length >= 4, `codes: ${codes}`);
  // The first code stays only on the page that goes.
  const live = codes.slice(1);
  const record = (code) => [Uint8Array.of(code), width(glyphs.advance(gids[code]))];
  const plan = R.plan(glyphs, live, 256, false, (c) => gids[c], record);
  notNull(plan, 'a plan');
  const written = R.write(glyphs, plan);
  notNull(written, 'written');
  assert(R.holds(glyphs, plan, written), 'holds what was planned');
  tables(written);
  eq(plan.codes[codes[0]], -1, 'the code of the page that goes has none');
  eq(R.read(written).count, plan.order.length, 'only the glyphs left');
  const before = fontkit.create(Buffer.from(font));
  const after = fontkit.create(Buffer.from(written));
  const newGids = symbolicGlyphs(written);
  for (const code of live) {
    const fresh = plan.codes[code];
    assert(fresh > 0, `code ${code} has a new one`);
    eq(newGids[fresh], plan.byCode[fresh], `the new table leads code ${fresh} to its glyph`);
    eq(drawn(after, newGids[fresh]), drawn(before, gids[code]), `code ${code}, now ${fresh}, draws the same`);
  }
  // The same program, its glyphs in another order and its codes with them: the same bytes come out.
  const { program: other, glyphOf } = reordered(glyphs, gids.filter((g) => g > 0));
  notNull(other, 'the program in another order');
  const otherGlyphs = R.read(other);
  const otherGids = gids.map((g) => (g > 0 ? glyphOf[g] : 0));
  // Its codes too in another order: each code k becomes 255 - k.
  const otherPlan = R.plan(otherGlyphs, live.map((c) => 255 - c), 256, false, (c) => otherGids[255 - c], (c) => record(255 - c));
  assert(sameBytes(R.write(otherGlyphs, otherPlan), written), 'the same bytes, whatever the order was');
  // Nothing of the first program's order stays: its tag is another one.
  assert(R.tag(written) !== R.tag(font), 'another tag');
});

await test("a composite font's subset as pdf-lib writes it keeps a glyph for each code", async () => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const noto = await readFile(join(root, 'site', 'app', 'fonts', 'NotoSans-Regular.ttf'));
  // The whole font has tables that list glyph by glyph (GSUB, GPOS): not understood.
  isNull(R.read(new Uint8Array(noto)), 'Noto Sans whole');
  const font = await doc.embedFont(noto, { subset: true });
  doc.addPage().drawText('Wolfgang Tifflinger', { font, x: 20, y: 700 });
  doc.addPage().drawText('gnome Äé', { font, x: 20, y: 700 });
  const saved = await PDFDocument.load(await doc.save());
  const [subset] = await programsOf(await saved.save());
  const glyphs = R.read(subset);
  notNull(glyphs, 'the subset is understood');
  const before = fontkit.create(Buffer.from(subset));
  // Page 2 alone stays: the codes its strings show (in an Identity-H font, each code its glyph's number).
  const contents = saved.getPage(1).node.Contents();
  const stream = contents instanceof PDFRawStream ? contents : saved.context.lookup(contents.get(0));
  const used = [];
  for (const { op, args } of T.read(decodePDFRawStream(stream).decode())) {
    if (op === 'Tj') for (let k = 0; k < args[0].bytes.length; k += 2) used.push((args[0].bytes[k] << 8) | args[0].bytes[k + 1]);
  }
  assert(used.length === 8, `the codes of gnome Äé: ${used}`);
  const live = [...new Set(used)];
  const record = (code) => [Uint8Array.of(code >> 8, code & 0xFF), width(glyphs.advance(code))];
  const plan = R.plan(glyphs, live, 65536, true, (c) => c, record);
  notNull(plan, 'a plan');
  const written = R.write(glyphs, plan);
  assert(R.holds(glyphs, plan, written), 'holds what was planned');
  const after = fontkit.create(Buffer.from(written));
  for (const code of live) {
    const fresh = plan.codes[code];
    eq(plan.glyphOf[code], fresh, `code ${code} is still its glyph's number`);
    eq(drawn(after, fresh), drawn(before, code), `glyph ${code}, now ${fresh}, draws the same`);
  }
  assert(after.numGlyphs < before.numGlyphs, `the glyphs of the page that goes are gone: ${after.numGlyphs} of ${before.numGlyphs}`);
});

// ---- CFF and Type 1 programs: fontkit as the reader of what is drawn, and the app's real fonts ----

/** A bare CFF program as an OpenType file fontkit opens: the tables it asks for, made up. */
function otfOf(cff, numGlyphs) {
  const tables = new Map();
  tables.set('CFF ', cff);
  tables.set('head', new Writer().w32(0x00010000, 0, 0, 0x5F0F3CF5).w16(0, 1000).write(new Uint8Array(16)).w16(0, 0, 0, 0, 0, 8, 2, 0, 0).bytes());
  tables.set('hhea', new Writer().w32(0x00010000).w16(800, -200, 0, 1000, 0, 0, 1000, 1, 0, 0, 0, 0, 0, 0, 0, numGlyphs).bytes());
  const hmtx = new Writer();
  for (let i = 0; i < numGlyphs; i++) hmtx.w16(500, 0);
  tables.set('hmtx', hmtx.bytes());
  // The whole table of version 1.0 (fontkit reads no shorter one), its limits all 0.
  tables.set('maxp', new Writer().w32(0x00010000).w16(numGlyphs, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0).bytes());
  const out = sfnt(tables);
  out.set(ascii('OTTO'), 0);
  return out;
}

const cffPathOf = (font, gid) => font.getGlyph(gid).path.toSVG();

await test('a written CFF program draws what the old one drew: each kept glyph as fontkit reads it, subroutines included', async () => {
  const globals = [0, 1, 2, 3].map((i) => piece(10 + i));
  // Global 2 calls local 1: a subroutine only a subroutine calls is kept as well.
  globals[2] = cat(cffNumber(1), cffNumber(1), lineTo, call(1), giveBack);
  const locals = [0, 1, 2, 3, 4, 5].map((i) => piece(20 + i));
  const glyph = (...calls) => cat(cffNumber(1), cffNumber(2), moveTo, ...calls, endChar);
  const glyphs = [endChar, glyph(call(3), call(2, true)), glyph(call(4), call(0, true)), glyph(call(5), call(3, true))];
  // By name (codes stay) ...
  const program = cffFont(glyphs, { names: ['A', 'B', 'C'], codes: [65, 66, 67], globals, locals });
  const source = cffRead(program);
  const plan = await Cff.planNamed(source, new Map([[65, 1], [67, 3]]));
  const out = Cff.write(source, plan);
  assert(Cff.holds(source, plan, out), 'holds');
  const before = fontkit.create(otfOf(program, 4));
  const after = fontkit.create(otfOf(out, 3));
  eq(after.numGlyphs, 3, 'glyphs');
  const drawing = cffPathOf(before, 1);
  assert((drawing.match(/L/g) ?? []).length >= 3, `the old glyph draws its subroutines: ${drawing}`);
  eq(cffPathOf(after, 1), cffPathOf(before, 1), 'A');
  eq(cffPathOf(after, 2), cffPathOf(before, 3), 'C');
  // ... and by CID (codes change).
  const cidProgram = cffFont(glyphs, { cid: true, globals, locals });
  const cidSource = cffRead(cidProgram);
  const cidPlan = await Cff.planCid(cidSource, [1, 3], -1, null, (code) => [bytes(code)]);
  const cidOut = Cff.write(cidSource, cidPlan);
  assert(Cff.holds(cidSource, cidPlan, cidOut), 'holds by CID');
  const cidBefore = fontkit.create(otfOf(cidProgram, 4));
  const cidAfter = fontkit.create(otfOf(cidOut, 3));
  eq(cffPathOf(cidAfter, cidPlan.codes[1]), cffPathOf(cidBefore, 1), 'CID 1');
  eq(cffPathOf(cidAfter, cidPlan.codes[3]), cffPathOf(cidBefore, 3), 'CID 3');
});

/** The programs of one kind of font file of a PDF (FontFile or FontFile3), each with its Length1 and Length2. */
async function fontFilesOf(pdf, key) {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const out = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Type'))?.toString() !== '/FontDescriptor') continue;
    const ref = object.get(PDFName.of(key));
    const stream = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
    if (!(stream instanceof PDFRawStream)) continue;
    const length = (name) => Number(stream.dict.get(PDFName.of(name))?.toString() ?? 0);
    out.push({ data: decodePDFRawStream(stream).decode(), length1: length('Length1'), length2: length('Length2') });
  }
  return out;
}

/**
 * The fixture `name`, or null where tests/fixtures/redact doesn't hold it (the app's PDFs are copied
 * in as they are needed; APP_FIXTURES, a folder, is looked in too, to run these on the app's own).
 */
const fixture = async (name) => {
  for (const dir of [join(root, 'tests', 'fixtures', 'redact'), process.env.APP_FIXTURES].filter(Boolean)) {
    const found = await readFile(join(dir, name)).catch(() => null);
    if (found) return found;
  }
  return null;
};

await test("the Type 1 program of a real LibreOffice PDF is numbered again: each kept glyph is the outline it was, and the program holds", async () => {
  const pdf = await fixture('inter-type1.pdf');
  const [{ data, length1, length2 }] = await fontFilesOf(pdf, 'FontFile');
  const source = T1.read(data, length1, length2);
  notNull(source, 'read');
  assert(source.numbered, 'numbered by first use');
  eq(source.count, 19, 'glyphs');
  const live = [];
  for (let code = 1; code < 256; code++) if (source.ownGlyph(code) >= 0 && code % 2 === 1) live.push(code);
  const records = (code) => [latin1(source.ownName(code)), bytes(5, 0, 0)];
  const plan = await T1.planCoded(source, live, -1, null, records);
  notNull(plan, 'plan');
  const out = T1.write(source, plan);
  assert(T1.holds(source, plan, out), 'holds');
  const now = T1.read(out.program, out.length1, out.length2);
  eq(now.count, live.length + 1, 'a glyph for each code and .notdef');
  // The names are in the order of the records, so by name; every kept outline is the old one.
  const kept = live.map((code) => source.ownName(code)).sort();
  eq(now.names.slice(1), kept, 'the kept glyphs, in the order of their names');
  for (const name of kept) assert(sameBytes(source.outline(source.placeOf(name)), now.outline(now.placeOf(name))), `outline of ${name}`);
  // Written again from the result, nothing changes.
  const plan2 = await T1.planCoded(now, Array.from({ length: live.length }, (_, i) => i + 1), -1, null, (code) => [latin1(now.ownName(code)), bytes(5, 0, 0)]);
  const out2 = T1.write(now, plan2);
  t1Same(out, out2, 'a second run');
  assert(out.program.length < data.length, 'smaller than the program with every glyph');
});

for (const [name, kind] of [['cairo-cff-v1.pdf', 'Type1C'], ['cairo-cff-v2.pdf', 'Type1C'], ['cairo-cid-v1.pdf', 'CIDFontType0C'], ['cairo-cid-v2.pdf', 'CIDFontType0C'], ['cairo-box-leak.pdf', 'Type1C']]) {
  const pdf = await fixture(name);
  if (!pdf) {
    console.log(`skipped - ${name}: the CFF fixture is not in tests/fixtures/redact`);
    continue;
  }
  await test(`cairo's ${kind} program in ${name} is numbered again and draws the same`, async () => {
    const programs = await fontFilesOf(pdf, 'FontFile3');
    assert(programs.length > 0, 'a program');
    for (const { data } of programs) {
      const source = cffRead(data);
      notNull(source, 'read');
      const before = fontkit.create(otfOf(data, source.count));
      if (source.cidKeyed) {
        const live = [];
        for (let code = 1; code < source.count; code += 2) live.push(code);
        const plan = await Cff.planCid(source, live, -1, null, (code) => [bytes(code >> 8, code)]);
        notNull(plan, 'plan');
        const out = Cff.write(source, plan);
        assert(Cff.holds(source, plan, out), 'holds');
        const after = fontkit.create(otfOf(out, plan.order.length));
        for (const code of live) eq(cffPathOf(after, plan.codes[code]), cffPathOf(before, code), `code ${code}`);
        assert(out.length < data.length, 'smaller');
      } else {
        const live = new Map();
        for (let code = 0; code < 256; code++) {
          const glyph = source.ownGlyph(code);
          if (glyph > 0 && glyph % 2 === 1) live.set(code, glyph);
        }
        const plan = await Cff.planNamed(source, live);
        notNull(plan, 'plan');
        const out = Cff.write(source, plan);
        assert(Cff.holds(source, plan, out), 'holds');
        const after = fontkit.create(otfOf(out, plan.order.length));
        plan.order.forEach((old, k) => {
          eq(cffPathOf(after, k), cffPathOf(before, old), `glyph ${old}`);
          eq(after.getGlyph(k).name, before.getGlyph(old).name, `name of glyph ${old}`);
        });
      }
    }
  });
}

for (const name of ['cairo-type1-v1.pdf', 'cairo-type1-v2.pdf', 'libreoffice-type1-v1.pdf', 'libreoffice-type1-v2.pdf', 'cairo-box-leak.pdf']) {
  const pdf = await fixture(name);
  if (!pdf) {
    console.log(`skipped - ${name}: the Type 1 fixture is not in tests/fixtures/redact`);
    continue;
  }
  await test(`the Type 1 programs of ${name} are numbered again where they are understood, and every glyph kept is the outline it was`, async () => {
    const programs = await fontFilesOf(pdf, 'FontFile');
    assert(programs.length > 0, 'a program');
    for (const { data, length1, length2 } of programs) {
      const source = T1.read(data, length1, length2);
      notNull(source, 'read');
      let plan;
      if (source.numbered) {
        const live = [];
        for (let code = 1; code < 256; code++) if (source.ownGlyph(code) >= 0 && code % 2 === 1) live.push(code);
        plan = await T1.planCoded(source, live, -1, null, (code) => [latin1(source.ownName(code)), bytes(5, 0, 0)]);
      } else {
        const live = new Map();
        let n = 0;
        for (let code = 1; code < 256; code++) {
          const glyph = source.ownName(code);
          if (glyph !== null && source.placeOf(glyph) >= 0 && n++ % 2 === 0) live.set(code, glyph);
        }
        plan = await T1.planNamed(source, live);
      }
      notNull(plan, 'plan');
      const out = T1.write(source, plan);
      assert(T1.holds(source, plan, out), 'holds');
      const now = T1.read(out.program, out.length1, out.length2);
      plan.order.forEach((place, k) => assert(sameBytes(source.outline(place), now.outline(k)), `outline ${k}`));
    }
  });
}

// The same letters left of two versions of a document, whatever the page that went showed first: one program.
for (const base of ['cairo-cff', 'cairo-cid', 'cairo-type1', 'libreoffice-type1']) {
  const one = await fixture(`${base}-v1.pdf`);
  const two = await fixture(`${base}-v2.pdf`);
  if (!one || !two) {
    console.log(`skipped - ${base}: the two versions are not in tests/fixtures/redact`);
    continue;
  }
  await test(`${base}: two versions of a document that differ in a page that went come out with the same font programs`, async () => {
    const cff = base.endsWith('cff') || base.endsWith('cid');
    const [a, b] = [await fontFilesOf(one, cff ? 'FontFile3' : 'FontFile'), await fontFilesOf(two, cff ? 'FontFile3' : 'FontFile')];
    eq(a.length, b.length, 'fonts');
    assert(a.length > 0, 'a font');
    const hex = (digest) => Array.from(digest, (v) => v.toString(16).padStart(2, '0')).join('');
    for (let i = 0; i < a.length; i++) {
      if (cff) {
        const [x, y] = [cffRead(a[i].data), cffRead(b[i].data)];
        let live;
        if (x.cidKeyed) {
          // The glyphs that look the same in both are the letters left.
          const seen = new Map();
          for (let g = 1; g < x.count; g++) seen.set(hex(x.digest(g)), g);
          live = [[], []];
          for (let g = 1; g < y.count; g++) if (seen.has(hex(y.digest(g)))) { live[0].push(seen.get(hex(y.digest(g)))); live[1].push(g); }
          assert(live[0].length > 10, 'letters in common');
          const [px, py] = [await Cff.planCid(x, live[0], -1, null, () => [bytes(7)]), await Cff.planCid(y, live[1], -1, null, () => [bytes(7)])];
          assert(sameBytes(Cff.write(x, px), Cff.write(y, py)), 'one program by CID');
        } else {
          const common = new Set(Array.from({ length: x.count - 1 }, (_, g) => x.nameOf(g + 1)).filter((n) => y.glyphsNamed(n).length === 1));
          const pick = (s) => new Map(Array.from({ length: 256 }, (_, code) => [code, s.ownGlyph(code)]).filter(([, g]) => g > 0 && common.has(s.nameOf(g))));
          assert(pick(x).size > 10, 'letters in common');
          const [px, py] = [await Cff.planNamed(x, pick(x)), await Cff.planNamed(y, pick(y))];
          assert(sameBytes(Cff.write(x, px), Cff.write(y, py)), 'one program by name');
        }
      } else {
        const [x, y] = [T1.read(a[i].data, a[i].length1, a[i].length2), T1.read(b[i].data, b[i].length1, b[i].length2)];
        eq(x.numbered, y.numbered, 'the same kind');
        const common = x.names.filter((n) => y.placeOf(n) >= 0 && n !== '.notdef');
        assert(common.length > 5, 'letters in common');
        const written = [];
        for (const s of [x, y]) {
          let plan;
          if (s.numbered) {
            const codes = [];
            for (let code = 1; code < 256; code++) if (s.ownName(code) !== null && common.includes(s.ownName(code))) codes.push(code);
            plan = await T1.planCoded(s, codes, -1, null, (code) => [latin1(s.ownName(code)), bytes(5, 0, 0)]);
          } else {
            const live = new Map();
            for (let code = 1; code < 256; code++) if (s.ownName(code) !== null && common.includes(s.ownName(code))) live.set(code, s.ownName(code));
            plan = await T1.planNamed(s, live);
          }
          notNull(plan, 'plan');
          written.push(T1.write(s, plan));
        }
        t1Same(written[0], written[1], 'one program');
      }
    }
  });
}

// =================================================================================================
// ContentTokensTest
// =================================================================================================

/** Each operator with its operands written out: names with /, strings as their bytes in hex. */
function show(value) {
  if (value instanceof Name) return '/' + value.name;
  if (value instanceof Str) return '<' + [...value.bytes].map((v) => v.toString(16).toUpperCase().padStart(2, '0')).join('') + '>';
  if (Array.isArray(value)) return '[' + value.map(show).join(' ') + ']';
  if (value instanceof Map) return '<<' + [...value].map(([k, v]) => `/${k} ${show(v)}`).join(' ') + '>>';
  return String(value);
}
const readOut = (content) => T.read(latin1(content)).map((operation) => [...operation.args.map(show), operation.op].join(' '));

await test('reads operators as the web app does', () => {
  eq(
    readOut('/F#231 12 Tf [(A) -250 (\\(\\)\\n) <0102>] TJ % a comment (no string)\n/Span<</MCID 0>>BDC --5 .0 Td <41 42> Tj'),
    ['/F#1 12 Tf', '[<41> -250 <28290A> <0102>] TJ', '/Span <</MCID 0>> BDC', '-5 0 Td', '<4142> Tj'],
    'operators',
  );
  // Signs run together, the longest number from the start, nothing of one 0; a last hex digit alone as if a 0 followed.
  eq(readOut('+-3 5. -. 1.2.3 + <4 1x4> X'), ['-3 5 0 1.2 0 <4140> X'], 'numbers');
  // An inline image's data is skipped; one that doesn't end has no dictionary, so that it isn't taken for one.
  eq(readOut('q BI /W 1 /H 1 ID \u0000ÿ( EI Q'), ['q', '<<>> BI', 'Q'], 'an inline image');
  eq(readOut('q BI /W 1 ID \u0000(Tj'), ['q', 'BI'], "an inline image that doesn't end");
  // An operator inside an array is damage: it ends the array.
  eq(readOut('[(A) Tj] TJ'), ['Tj', 'TJ'], 'an operator in an array');
  // A byte that is no part of any token makes an operator of its own, which the caller rejects.
  eq(readOut('(A) ÿ Tj'), ['<41> ÿ', 'Tj'], 'a stray byte');
  // Stray ) { } are skipped.
  eq(readOut(') { (A) } Tj'), ['<41> Tj'], 'stray brackets');
  // each() gives the same, one at a time.
  const bytes = latin1('BT /F1 9 Tf (a) Tj ET');
  const seen = [];
  T.each(bytes, (operation) => seen.push(operation.op));
  eq(seen, ['BT', 'Tf', 'Tj', 'ET'], 'each');
});

/** Each string of `content`: where it is written, and whether every viewer reads it alike. */
const strings = (content) => T.read(latin1(content))
  .flatMap((operation) => operation.args.flatMap((arg) => (Array.isArray(arg) ? arg : [arg])))
  .filter((arg) => arg instanceof Str)
  .map((s) => `${content.substring(s.from, s.to)} ${s.sure}`);

await test('strings say where they are written', () => {
  eq(
    strings('BT [(A\\(b\\)) -250 <00 4\n1>] TJ () Tj <> Tj (\\101) Tj ET'),
    ['(A\\(b\\)) true', '<00 4\n1> true', '() true', '<> true', '(\\101) true'],
    'strings',
  );
  // What viewers read each their own way: an odd digit, a byte that isn't one, a carriage return
  // of its own (the format reads a line feed), an octal escape past one byte.
  eq(strings('<414> Tj <41x> Tj <41\u0000> Tj (a\rb) Tj (\\777) Tj'), ['<414> false', '<41x> false', '<41\u0000> false', '(a\rb) false', '(\\777) false'], 'not sure');
  // A string that doesn't end takes the rest of the stream, the operator with it: it is shown by none.
  eq(strings('(open) Tj (open Tj').slice(1), [], 'a string that does not end');
  // A backslash at a line's end skips that line's end; PDFBox skips the next ones too, the others don't.
  eq(strings('(a\\\nb) Tj (a\\\r\nb) Tj (a\\\n\nb) Tj (a\\\r\n\nb) Tj'), ['(a\\\nb) true', '(a\\\r\nb) true', '(a\\\n\nb) false', '(a\\\r\n\nb) false'], 'line ends');
  // PDFBox ends a string at a ) inside it followed by a line's end and / or >; a ) elsewhere is read alike.
  eq(strings('(a(b)\n/c) Tj (a\\)\n>c) Tj (a(b)\nc) Tj (a\\) /c) Tj'), ['(a(b)\n/c) false', '(a\\)\n>c) false', '(a(b)\nc) true', '(a\\) /c) true'], 'brackets');
});

// =================================================================================================
// tokens.js against content.js, and SHA-256 against the standard
// =================================================================================================

/** Operators written out to compare, strings by their bytes only. */
function plainOf(ops) {
  const plain = (value) => {
    if (value instanceof Name) return { name: value.name };
    if (value instanceof Str) return { str: [...value.bytes] };
    if (Array.isArray(value)) return value.map(plain);
    if (value instanceof Map) return { dict: [...value].map(([k, v]) => [k, plain(v)]) };
    return value;
  };
  return ops.map(({ op, args }) => [op, args.map(plain)]);
}

/**
 * Whether tokens.js reads `bytes` as content.js's tokenize does, but for the one place it reads as
 * the app does: an inline image without ID or EI (always the last operator) has no operand. Also
 * that each string says where it is written: its first byte ( or <, and a sure one read alone
 * giving the same bytes.
 */
function readsAlike(bytes, what) {
  const ours = T.read(bytes);
  const theirs = tokenize(bytes);
  if (ours.length && ours[ours.length - 1].op === 'BI' && !ours[ours.length - 1].args.length) {
    assert(theirs.length === ours.length && theirs[theirs.length - 1].op === 'BI', `${what}: an inline image that doesn't end`);
    ours.pop();
    theirs.pop();
  }
  const a = JSON.stringify(plainOf(ours));
  const b = JSON.stringify(plainOf(theirs));
  assert(a === b, `${what}: tokens.js reads ${a.slice(0, 300)}, content.js ${b.slice(0, 300)}`);
  const check = (value) => {
    if (Array.isArray(value)) value.forEach(check);
    else if (value instanceof Map) [...value.values()].forEach(check);
    else if (value instanceof Str) {
      assert(value.from >= 0 && value.from < value.to && value.to <= bytes.length, `${what}: a string's place ${value.from}-${value.to}`);
      assert(bytes[value.from] === 0x28 || bytes[value.from] === 0x3C, `${what}: a string starts with ( or <`);
      if (value.sure) {
        const alone = T.read(Uint8Array.from([...bytes.subarray(value.from, value.to), 0x20, 0x54, 0x6A]));
        assert(alone.length === 1 && alone[0].args.length === 1 && sameBytes(alone[0].args[0].bytes, value.bytes), `${what}: a sure string read alone`);
      }
    }
  };
  for (const { args } of ours) check(args);
  return ours.length;
}

await test("tokens.js reads every content stream as content.js does, but for each string's place", async () => {
  // The PDFs among the fixtures (those that open), and a few pages pdf-lib writes.
  const pdfs = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(join(dir, entry.name));
      else if (entry.name.endsWith('.pdf')) pdfs.push([entry.name, await readFile(join(dir, entry.name))]);
    }
  };
  await walk(join(root, 'tests', 'fixtures'));
  const made = await PDFDocument.create();
  const helvetica = await made.embedFont('Helvetica');
  for (let p = 0; p < 3; p++) {
    const page = made.addPage();
    page.drawText(`Page ${p} (with brackets) and \\ back slashes`, { font: helvetica, x: 20, y: 700, size: 12 });
    page.drawRectangle({ x: 10, y: 10, width: 100, height: 50, borderWidth: 2 });
  }
  pdfs.push(['made by pdf-lib', await made.save()]);
  let streams = 0;
  let operators = 0;
  for (const [name, bytes] of pdfs) {
    let doc;
    try {
      doc = await PDFDocument.load(bytes, { updateMetadata: false });
    } catch {
      continue;
    }
    for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFRawStream)) continue;
      const subtype = object.dict.get(PDFName.of('Subtype'))?.toString();
      const type = object.dict.get(PDFName.of('Type'))?.toString();
      if (subtype === '/Image' || type === '/XRef' || type === '/ObjStm' || object.dict.has(PDFName.of('Length1'))) continue;
      let content;
      try {
        content = decodePDFRawStream(object).decode();
      } catch {
        continue;
      }
      operators += readsAlike(content, `${name} ${ref}`);
      streams++;
    }
  }
  assert(streams >= 8 && operators >= 100, `read ${streams} streams, ${operators} operators`);
  // Made-up content: pieces of what content streams hold, run together at random.
  const pieces = ['BT', 'ET', 'Tj', 'TJ', "'", '"', 'Tf', 'Td', '(', ')', '\\', '\\\n', '\\\r', '\\(', '\\)', '\\0', '\\12', '\\777', '\\n', '<', '>', '<<', '>>',
    '[', ']', '{', '}', '/F1', '/A#41', '/#', '#4', '12', '-3.5', '.', '+-', '5.', '.7', '-', 'BI', 'ID', 'EI', ' ', ' ', ' ', '\n', '\r', '\r\n', '%', '0', '7',
    'a', 'f', 'Z', '\u0000', 'ÿ', '\u0080', 'true', 'false', 'null', 'q', 'Q', '\t', '\f'];
  const next = random(2026);
  for (let run = 0; run < 2000; run++) {
    let text = '';
    const length = 1 + Math.floor(next() * 80);
    for (let k = 0; k < length; k++) text += pieces[Math.floor(next() * pieces.length)];
    readsAlike(latin1(text), `made-up ${run}: ${JSON.stringify(text)}`);
  }
});

await test('SHA-256 is the standard one, read at once or in pieces', () => {
  const hex = (bytes) => Buffer.from(bytes).toString('hex');
  eq(hex(sha256(new Uint8Array(0))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'nothing');
  eq(hex(sha256(ascii('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'abc');
  eq(hex(sha256(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1', 'two blocks');
  eq(hex(sha256(new Uint8Array(1_000_000).fill(0x61))), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0', 'a million a');
  const next = random(7);
  for (let run = 0; run < 200; run++) {
    const bytes = Uint8Array.from({ length: Math.floor(next() * 300) }, () => Math.floor(next() * 256));
    const expected = createHash('sha256').update(bytes).digest('hex');
    eq(hex(sha256(bytes)), expected, `${bytes.length} bytes at once`);
    const sha = new Sha256();
    for (let at = 0; at < bytes.length;) {
      const to = Math.min(bytes.length, at + Math.floor(next() * 70));
      sha.update(bytes, at, to);
      at = to;
    }
    eq(hex(sha.digest()), expected, `${bytes.length} bytes in pieces`);
  }
});

console.log(`\n${count} tests passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
