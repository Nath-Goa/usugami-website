// Numbering a font's letters again, the parts that need no PDF library, in Node, no browser:
// engine/redact/reordering.js (the app's FontReorderingTest, ported case for case),
// engine/redact/tokens.js (the app's ContentTokensTest) and engine/redact/sha256.js. Besides the
// app's cases: tokens.js reads every content stream as content.js's tokenize does, but for where
// each string is written; the SHA-256 is the standard one; and a real LibreOffice program and a
// real subset written by pdf-lib come out with each kept glyph drawing the same path, read by
// fontkit, which shares no code with the writer.
//
//   node tests/renumber.test.mjs
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFRawStream, PDFName, PDFDict, PDFRef, decodePDFRawStream } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { assert, root } from './harness.mjs';
import * as R from '../site/app/js/engine/redact/reordering.js';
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
