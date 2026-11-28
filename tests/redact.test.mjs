// Redact PDF's engine (site/app/js/engine/redact.js): what the boxes cover is gone from the whole
// file, not just hidden; pages without boxes stay as they were; sizes and turns are kept;
// metadata, bookmarks, tags, attachments, scripts and form fields that could repeat the hidden
// text are removed; Find text boxes the right words on upright, turned and cropped pages, in
// several fonts, letter-spaced and broken by a hyphen. Ported from the app's RedactionTest.kt,
// AreasTest.kt and RedactionDeviceTest.kt. The PDFs are made up here with pdf-lib.
import { readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync, deflateSync, crc32 } from 'node:zlib';
import {
  PDFDocument, StandardFonts, rgb, degrees, PDFName, PDFString, PDFHexString, PDFDict, PDFArray,
  PDFRawStream, PDFStream, PDFRef, PDFNumber, decodePDFRawStream,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, setCharacterSpacing,
} from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { withPage, assert, saveOutput, root } from './harness.mjs';
import * as R from '../site/app/js/engine/redact/boxes.js';
import { PageTextBuilder, PageText, normalize } from '../site/app/js/engine/redact/page-text.js';
import { readingOrder } from '../site/app/js/engine/redact/bidi.js';
import { parseCMap, readable, FontFacts, readComposite, readSimple, glyphNameText } from '../site/app/js/engine/redact/fonts.js';
import { loadCMap, parseBinaryCMap } from '../site/app/js/engine/redact/cmaps.js';
import { sanitize, redactedName } from '../site/app/js/engine/redact/names.js';
// The site's own pdf-lib, whose objects the engine's helpers know, for building font dictionaries in Node.
import * as V from '../site/app/js/lib/pdf-lib.js';

const ENGINE = 'app/js/engine/redact.js';
const near = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;
const eq = (a, b, message) => assert(JSON.stringify(a) === JSON.stringify(b), `${message}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
function assertBox(expected, actual, message = 'box') {
  assert(expected.page === actual.page, `${message}: page ${actual.page} is not ${expected.page}`);
  for (const k of ['left', 'top', 'right', 'bottom']) {
    assert(near(expected[k], actual[k]), `${message}: ${k} ${actual[k]} is not ${expected[k]}`);
  }
}
const box = (page, left, top, right, bottom) => ({ page, left, top, right, bottom });
let passed = 0;
async function test(name, fn) {
  const started = performance.now();
  await fn();
  passed++;
  console.log(`  ok ${name} (${Math.round(performance.now() - started)} ms)`);
}

// ---- The app's unit tests (RedactionTest.kt, AreasTest.kt), in Node ----

console.log('Boxes, areas and page text');

await test('shown points go back to where they came from', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const frame = new R.PageFrame(10, 20, 400, 600, rotation);
    for (const [x, y] of [[0, 0], [12, 34], [frame.shownWidth, frame.shownHeight], [100, 5]]) {
      const [px, py] = frame.toPage(x, y);
      const [sx, sy] = frame.toShown(px, py);
      assert(near(sx, x, 0.001) && near(sy, y, 0.001), `rotation ${rotation}`);
    }
  }
  const turned = new R.PageFrame(10, 20, 400, 600, 90);
  eq(turned.toShown(410, 20), [0, 0], 'turned corner');
  eq(turned.toShown(10, 20), [0, 400], 'turned corner 2');
  // Boxes and user-space rectangles turn into each other.
  for (const rotation of [0, 90, 180, 270]) {
    const frame = new R.PageFrame(10, 20, 400, 600, rotation);
    const b = box(3, 0.1, 0.2, 0.4, 0.3);
    assertBox(b, R.rectToBox(frame, 3, R.boxToRect(frame, b)), `round trip at ${rotation}`);
  }
});

await test('boxes drawn either way are cut to the page', () => {
  assertBox(box(2, 0.1, 0.2, 0.5, 0.6), R.between(2, 0.5, 0.6, 0.1, 0.2));
  assertBox(box(0, 0, 0, 1, 0.3), R.between(0, -0.2, 0.3, 1.4, -1));
});

await test('moving stops at the edges and keeps the size', () => {
  const b = box(0, 0.1, 0.1, 0.3, 0.2);
  assertBox(box(0, 0.15, 0.08, 0.35, 0.18), R.moved(b, 0.05, -0.02));
  assertBox(box(0, 0, 0, 0.2, 0.1), R.moved(b, -1, -1));
  assertBox(box(0, 0.8, 0.9, 1, 1), R.moved(b, 5, 5));
});

await test('resizing keeps the centre and a minimum', () => {
  const b = box(1, 0.4, 0.4, 0.6, 0.5);
  assertBox(box(1, 0.39, 0.4, 0.61, 0.5), R.resized(b, 0.02, 0));
  const tiny = R.resized(b, -1, -1);
  assert(near(tiny.right - tiny.left, R.MIN_SIZE, 1e-6) && near(tiny.bottom - tiny.top, R.MIN_SIZE, 1e-6), 'smallest size');
  assert(near((tiny.left + tiny.right) / 2, 0.5, 1e-6), 'centre kept');
  assertBox(box(0, 0.8, 0, 1, 0.2), R.resized(box(0, 0.9, 0, 1, 0.1), 0.1, 0.1));
});

await test('dragging the corner keeps the other one', () => {
  const b = box(0, 0.2, 0.3, 0.4, 0.5);
  assertBox(box(0, 0.2, 0.3, 0.7, 0.9), R.withCorner(b, 0.7, 0.9));
  assertBox(box(0, 0.2, 0.3, 0.2 + R.MIN_SIZE, 0.3 + R.MIN_SIZE), R.withCorner(b, 0, 0));
  assertBox(box(0, 0.2, 0.3, 1, 1), R.withCorner(b, 3, 3));
});

await test('new boxes are centred and do not land on each other', () => {
  const first = R.defaultBox(4, 595, 842, 0);
  assert(first.page === 4, 'page');
  assert(near(first.right - first.left, 144 / 595) && near(first.bottom - first.top, 24 / 842), 'size');
  assert(near((first.left + first.right) / 2, 0.5) && near((first.top + first.bottom) / 2, 0.5), 'centred');
  const placed = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => R.defaultBox(0, 595, 842, i));
  assert(new Set(placed.map((b) => b.top)).size === 8, 'all apart');
  for (const b of placed) assert(b.top >= 0.15 && b.bottom <= 0.85, 'within the middle');
  const label = R.defaultBox(0, 100, 50, 0);
  assert(near(label.right - label.left, 0.6) && near(label.bottom - label.top, 0.2), 'small page');
});

await test('pages are drawn at 200 dpi unless huge', () => {
  eq(R.pixelSize(595, 842), [1653, 2339], 'A4');
  const [w, h] = R.pixelSize(2384, 3370);
  assert(w * h <= R.MAX_PIXELS + 10000, 'A0 is drawn smaller');
  assert(near(w / h, 2384 / 3370, 0.001), 'A0 keeps its shape');
  eq(R.pixelSize(0.1, 0.1), [1, 1], 'tiny');
});

await test('pixel bounds round outwards', () => {
  eq(R.pixelBounds(box(0, 0.101, 0.2, 0.3005, 0.40001), 100, 100), [10, 20, 31, 41], 'rounded out');
  eq(R.pixelBounds(box(0, 0, 0, 1, 1), 100, 100), [0, 0, 100, 100], 'whole page');
});

await test('tapping picks the smallest box under the finger', () => {
  const boxes = [box(0, 0.1, 0.1, 0.9, 0.9), box(0, 0.4, 0.4, 0.5, 0.42), box(1, 0.4, 0.4, 0.5, 0.42)];
  assert(R.hit(boxes, 0, 0.45, 0.41, 0, 0) === 1, 'small inside big');
  assert(R.hit(boxes, 0, 0.45, 0.395, 0.01, 0.01) === 1, 'within reach');
  assert(R.hit(boxes, 0, 0.2, 0.2, 0.01, 0.01) === 0, 'big');
  assert(R.hit(boxes, 0, 0.95, 0.95, 0.01, 0.01) === -1, 'none');
  assert(R.hit(boxes, 1, 0.45, 0.41, 0, 0) === 2, 'other page');
});

await test('a box touched is found where it is now', () => {
  const a = R.makeBox(0, 0.1, 0.1, 0.2, 0.2);
  const b = R.makeBox(1, 0.1, 0.1, 0.2, 0.2);
  const c = R.makeBox(0, 0.5, 0.5, 0.6, 0.6);
  assert(R.findBox([a, b, c], 2, c) === 2, 'in place');
  assert(R.findBox([b, c], 2, c) === 1, 'moved up');
  assert(R.findBox([a, b], 1, c) === -1, 'deleted');
  assert(R.findBox([a, b, R.moved(c, 0.1, 0)], 2, c) === -1, 'changed');
  assert(R.findBox([], 0, a) === -1, 'empty');
});

await test('boxes survive being packed into numbers', () => {
  const boxes = [R.makeBox(0, 0.1, 0.2, 0.3, 0.4), R.makeBox(41, 0, 0.5, 1, 0.75)];
  eq(R.unpack(R.pack(boxes)), boxes, 'round trip');
  eq(R.unpack([]), [], 'empty');
  assert(R.same(boxes[0], { ...boxes[0], left: 0.10001 }), 'same');
  assert(!R.same(boxes[0], { ...boxes[0], page: 1 }), 'other page');
});

function pageText(...words) {
  const b = new PageTextBuilder();
  let glyph = 0;
  for (const word of words) {
    if (word === ' ') b.space();
    else for (const c of word) b.glyph(glyph++, c);
  }
  return b.build();
}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** A ToUnicode map of `pairs` ([code, destination], both hex), as PDF makers write them. */
const toUnicodeMap = (pairs) => '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def\n' +
  `1 begincodespacerange <0000> <FFFF> endcodespacerange\n${pairs.length} beginbfchar\n${pairs.map(([c, u]) => `<${c}> <${u}>`).join('\n')}\nendbfchar\n` +
  'endcmap CMapName currentdict /CMap defineresource pop end end';

/** A ToUnicode map of one-byte codes, `pairs` ([code, destination], both hex), as a simple font's. */
const simpleToUnicodeMap = (pairs) => '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Usugami-Test-UCS def /CMapType 2 def\n' +
  `1 begincodespacerange <00> <FF> endcodespacerange\n${pairs.length} beginbfchar\n${pairs.map(([c, u]) => `<${c}> <${u}>`).join('\n')}\nendbfchar\n` +
  'endcmap CMapName currentdict /CMap defineresource pop end end';

/** A ToUnicode map with no mappings, named `name`. */
const emptyToUnicode = (name) => `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /${name} def /CMapType 2 def\n` +
  '1 begincodespacerange <0000> <FFFF> endcodespacerange\nendcmap CMapName currentdict /CMap defineresource pop end end';

/** The hex of `text`'s bytes (one-byte codes). */
const hexOf = (text) => Buffer.from(text, 'latin1').toString('hex').toUpperCase();

await test('find ignores case and accents and matches across lines', () => {
  const text = pageText('Top', ' ', 'SECRET', ' ', 'José', ' ', 'Smith', ' ', 'secretary');
  eq(text.text, 'Top SECRET Jose Smith secretary', 'text');
  const secret = text.find('secret');
  eq(secret, [range(3, 8), range(18, 23)], 'secret');
  eq(text.find('  jose   SMITH '), [range(9, 17)], 'phrase');
  eq(text.find('JOSÉ'), [range(9, 12)], 'accent in the query');
  eq(text.find('   '), [], 'blank');
  eq(text.find('nothing'), [], 'nothing');
});

await test('letter-spaced text is found', () => {
  const b = new PageTextBuilder();
  [...'JANE'].forEach((c, i) => { if (i > 0) b.gap(); b.glyph(i, c); });
  b.space();
  [...'DOE'].forEach((c, i) => { if (i > 0) b.gap(); b.glyph(4 + i, c); });
  b.gap();
  b.glyph(7, 'a');
  b.gap();
  [...'natural'].forEach((c, i) => b.glyph(8 + i, c));
  const text = b.build();
  eq(text.text, 'J A N E D O E a natural', 'text');
  eq(text.find('Jane Doe'), [range(0, 6)], 'Jane Doe');
  eq(text.find('jane'), [range(0, 3)], 'jane');
  eq(text.find('anatural'), [], 'a gap beside a whole word is a space');
  eq(text.find('Ana'), [], 'Ana');
  eq(text.find('a natural'), [range(7, 14)], 'a natural');
});

await test('words broken after a hyphen are found', () => {
  const b = new PageTextBuilder();
  let g = 0;
  const word = (w) => { for (const c of w) b.glyph(g++, c); };
  word('jane.smith-'); b.lineBreak(); b.lineBreak(); word('jones@example.com'); b.space();
  word('confi'); b.glyph(g++, '\u{AD}'); b.lineBreak(); word('dential'); b.lineBreak(); word('end'); b.lineBreak();
  word('Bo-'); b.lineBreak(); word('Bob'); b.space(); word('555-'); b.lineBreak(); word('5555');
  const text = b.build();
  eq(text.text, 'jane.smith- jones@example.com confi dential end Bo- Bob 555- 5555', 'text');
  eq(text.find('Jane.Smith-Jones@example.com'), [range(0, 27)], 'address');
  assert(text.find('smith jones').length === 1, 'smith jones');
  eq(text.find('confidential'), [[...range(28, 32), ...range(34, 40)]], 'soft hyphen');
  eq(text.find('dentialend'), [], 'a break after a whole word is a space');
  assert(text.find('dential end').length === 1, 'dential end');
  eq(text.find('bob'), [range(44, 49)], 'bob');
  eq(text.find('5555'), [range(50, 57)], '5555');
});

await test('matches do not overlap', () => {
  eq(pageText('aaaa').find('aa'), [[0, 1], [2, 3]], 'aa');
});

await test('glyphs that read as several letters or none still match', () => {
  const b = new PageTextBuilder();
  b.glyph(0, '\u{FB01}'); b.glyph(1, 'n'); b.glyph(2, 'd'); b.glyph(3, '\u{AD}'); b.glyph(4, 'e'); b.glyph(5, '\u{A0}'); b.glyph(6, 'x');
  const text = b.build();
  eq(text.text, 'finde x', 'text');
  eq(text.find('find'), [[0, 1, 2]], 'find');
  eq(text.find('fin'), [[0, 1]], 'fin');
  eq(text.find('e x'), [[4, 6]], 'e x');
});

await test('typographic apostrophes and dashes match the keyboard ones', () => {
  const text = pageText('D\u{2019}Souza', ' ', '555\u{2011}1234', ' ', '10\u{2212}3', ' ', '\u{201C}quoted\u{201D}');
  eq(text.find("d'souza"), [range(0, 6)], 'apostrophe');
  eq(text.find('555-1234'), [range(7, 14)], 'hyphen');
  eq(text.find('10-3'), [range(15, 18)], 'minus');
  eq(text.find('"quoted"'), [range(19, 26)], 'quotes');
  assert(text.find('D\u{2019}SOUZA').length === 1, 'typed curly');
  const words = pageText('Straße', ' ', 'sœur');
  eq(words.find('strasse'), [range(0, 5)], 'strasse');
  eq(words.find('STRAßE'), [range(0, 5)], 'STRAßE');
  eq(words.find('soeur'), [range(6, 9)], 'soeur');
  const names = pageText('O\u{B4}Neill', ' ', 'Wałęsa', ' ', 'Søren', ' ', 'Łódź');
  eq(names.find("o'neill"), [range(0, 6)], "o'neill");
  eq(names.find('Walesa'), [range(7, 12)], 'Walesa');
  eq(names.find('soren'), [range(13, 17)], 'soren');
  eq(names.find('LODZ'), [range(18, 21)], 'LODZ');
});

await test('Devanagari is matched as written', () => {
  const b = new PageTextBuilder();
  [...'नमस्ते दुनिया'].forEach((c, i) => b.glyph(i, c));
  const text = b.build();
  assert(text.find('दुनिया').length === 1, 'found');
  assert(text.find('दनय').length === 0, "vowel signs aren't dropped");
});

/** One glyph for each character of `text` (a code point each), as text extraction reads CJK text. */
function cjkGlyphs(builder, text, from = 0) {
  let index = from;
  for (const c of text) builder.glyph(index++, c);
}

await test('Chinese and Japanese are found across breaks of every kind', () => {
  // A word wrapped onto the next line at any character.
  const wrapped = new PageTextBuilder();
  cjkGlyphs(wrapped, '東京');
  wrapped.lineBreak();
  cjkGlyphs(wrapped, '都', 2);
  eq(wrapped.build().find('東京都'), [[0, 1, 2]], 'wrapped');
  // A name with a space in it (U+3000, which reads as a space), found with and without one.
  const name = new PageTextBuilder();
  cjkGlyphs(name, '山田\u{3000}太郎');
  eq(name.build().find('山田太郎'), [[0, 1, 3, 4]], 'without the space');
  eq(name.build().find('山田 太郎'), [[0, 1, 3, 4]], 'with it');
  // A sliver of room between Japanese and a Latin word.
  const mixed = new PageTextBuilder();
  cjkGlyphs(mixed, '東京');
  mixed.gap();
  cjkGlyphs(mixed, 'Tower', 2);
  eq(mixed.build().find('東京tower'), [range(0, 6)], 'mixed');
  eq(normalize('山田 太郎'), '山田太郎', 'query 山田 太郎');
  eq(normalize('Windows 版'), 'Windows版', 'query Windows 版');
  eq(normalize('John  Smith'), 'John Smith', 'query John Smith');
});

await test('Korean is found across a line break but not across a space', () => {
  const wrapped = new PageTextBuilder();
  cjkGlyphs(wrapped, '서울');
  wrapped.lineBreak();
  cjkGlyphs(wrapped, '시', 2);
  eq(wrapped.build().find('서울시'), [[0, 1, 2]], 'wrapped');
  // Korean separates words with spaces: a typed space must match one.
  const spaced = new PageTextBuilder();
  cjkGlyphs(spaced, '홍길 동');
  eq(spaced.build().find('홍길동'), [], 'no space typed');
  eq(spaced.build().find('홍길 동'), [[0, 1, 3]], 'the space typed');
  // A line break between Latin words stays a space (as before), and a gap between Korean words too.
  const latin = new PageTextBuilder();
  cjkGlyphs(latin, 'end');
  latin.lineBreak();
  cjkGlyphs(latin, 'game', 3);
  eq(latin.build().find('endgame'), [], 'Latin words across a line break');
  const gapped = new PageTextBuilder();
  cjkGlyphs(gapped, '서울');
  gapped.gap();
  cjkGlyphs(gapped, '특별시', 2);
  eq(gapped.build().find('서울특별시'), [], 'Korean words a gap apart');
  eq(gapped.build().find('서울 특별시'), [range(0, 4)], 'with the space');
});

await test('full-width and half-width forms match', () => {
  const full = new PageTextBuilder();
  cjkGlyphs(full, 'ＡＢＣ１２３');
  eq(full.build().find('abc123'), [range(0, 5)], 'full-width');
  // ｶﾞ is two glyphs, ガ one.
  const half = new PageTextBuilder();
  cjkGlyphs(half, 'ｶﾞ');
  eq(half.build().find('ガ'), [[0, 1]], 'half-width with its voiced mark');
  const whole = new PageTextBuilder();
  cjkGlyphs(whole, 'ガ');
  eq(whole.build().find('ｶﾞ'), [[0]], 'typed half-width');
  const unvoiced = new PageTextBuilder();
  cjkGlyphs(unvoiced, 'カ');
  eq(unvoiced.build().find('ガ'), [], 'カ is not ガ');
});

await test('a break beside Chinese, Japanese or Korean is crossed only where the app crosses it', () => {
  // Punctuation of CJK writing counts as theirs; ideographs outside the first plane too.
  const quoted = new PageTextBuilder();
  cjkGlyphs(quoted, '「東京」');
  quoted.lineBreak();
  cjkGlyphs(quoted, '𠮷野家', 4);
  const text = quoted.build();
  eq(text.find('」𠮷野'), [[3, 4, 5]], 'after a closing bracket, before an ideograph of the second plane');
  eq(text.find('東京」𠮷'), [[1, 2, 3, 4]], 'a character of two code units is one glyph');
  // A space between Latin text and a katakana word: crossed, since katakana is written unspaced.
  const latin = new PageTextBuilder();
  cjkGlyphs(latin, 'PDF');
  latin.space();
  cjkGlyphs(latin, 'ファイル', 3);
  eq(latin.build().find('PDFファイル'), [range(0, 6)], 'a space before katakana');
  eq(latin.build().find('PDF ファイル'), [range(0, 6)], 'typed with the space');
  eq(normalize(' 東京  タワー '), '東京タワー', 'spaces trimmed and dropped beside kana');
  // A break beside CJK punctuation is crossed with Latin on the other side, as in the app.
  const bracket = new PageTextBuilder();
  cjkGlyphs(bracket, '東京」');
  bracket.lineBreak();
  cjkGlyphs(bracket, 'ABC', 3);
  bracket.lineBreak();
  cjkGlyphs(bracket, '「港', 6);
  eq(bracket.build().find('」abc'), [[2, 3, 4, 5]], 'after a closing bracket, before a Latin letter');
  eq(bracket.build().find('abc「'), [[3, 4, 5, 6]], 'after a Latin letter, before an opening bracket');
  // Korean syllables are compared as the letters they are made of (NFKD), as in the app.
  eq(normalize('서울  시'), '서울 시'.normalize('NFKD'), 'kept between Korean letters');
});

await test('letters down a column follow one another', () => {
  const g = (l, t, r, bt, across) => ({ left: l, top: t, right: r, bottom: bt, across });
  const first = g(490, 442, 510, 462, false);
  assert(R.follows(first, g(490, 462, 510, 482, false)), 'the next letter');
  assert(!R.follows(first, g(460, 442, 480, 462, false)), 'the next column');
  assert(!R.follows(first, g(490, 477, 510, 497, false)), '15 points further down');
  // A column lying on its side, as on a page turned by 90°.
  assert(R.follows(g(442, 490, 462, 510, true), g(462, 490, 482, 510, true)), 'on its side');
});

await test('pages are listed as they are typed', () => {
  eq(R.pageList([2]), '3', 'one page');
  eq(R.pageList([1, 4, 5, 6]), '2, 5-7', 'a run');
  eq(R.pageList([...Array(10).keys()].map((i) => i * 2), 8), '1, 3, 5, 7, 9, 11, 13, 15…', 'at most 8 parts');
  eq(R.pageList([...Array(10).keys()].map((i) => i * 2)), '1, 3, 5, 7, 9, 11, 13, 15…', 'at most 8 unless told otherwise');
  eq(R.pageList([0, 1, 2, 4, 6, 8, 10, 12, 14, 16]), '1-3, 5, 7, 9, 11, 13, 15, 17', 'a run counts as one part');
  eq(R.pageList([6, 5, 4, 1, 4]), '2, 5-7', 'sorted, each once');
  eq(R.pageList([]), '', 'none');
});

await test('CMaps a PDF carries are read as PDFBox reads them', () => {
  const cmap = (text) => parseCMap(new TextEncoder().encode(text));
  const map = cmap(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap
    /CMapName /Adobe-Identity-UCS def /CMapType 2 def
    1 begincodespacerange <0000> <FFFF> endcodespacerange
    3 beginbfchar <0003> <0020> <0010> <D842DFB7> <0011> <> endbfchar
    2 beginbfrange <0020> <0022> <6771> <0030> <0031> [<0041> <00660069>] endbfrange
    1 beginbfrange <0100> <01FF> <00FE> endbfrange
    endcmap CMapName currentdict /CMap defineresource pop end end`);
  eq([map.unicode(3), map.unicode(0x10), map.unicode(0x11)], [' ', '𠮷', ''], 'single codes, to two units and to none');
  eq([map.unicode(0x20), map.unicode(0x22), map.unicode(0x23)], ['東', '杳', undefined], 'a range counts on');
  eq([map.unicode(0x30), map.unicode(0x31)], ['A', 'fi'], 'a range of destinations');
  // PDFBox stops a range where its destination's last byte would run past 255 (PDFBOX-4661).
  eq([map.unicode(0x100), map.unicode(0x101), map.unicode(0x102)], ['\u{FE}', '\u{FF}', undefined], 'stops at 255');
  assert(map.hasUnicode && map.name === 'Adobe-Identity-UCS', 'its name');
  const own = cmap('/CMapName /Usugami-Test-V def /WMode 1 def /UniJIS-UCS2-V usecmap 1 begincidrange <8140> <817E> 633 endcidrange 1 begincidchar <00> 1 endcidchar');
  eq([own.uses, own.vertical, own.hasUnicode, own.cid(0x8141), own.cid(0), own.cid(0x8200)], ['UniJIS-UCS2-V', true, false, 634, 1, undefined], 'an encoding of its own');
  eq(cmap('garbage ] } >> <<').hasUnicode, false, 'damage is skipped');
  assert(readable('東京') && readable('a\tb') && !readable('\u{FFFD}') && !readable('\u{1}') && !readable('x\u{85}'), 'readable');
  eq([map.empty(0x11), map.empty(0x10), map.empty(0x99)], [true, false, false], 'codes mapped to nothing');
  const named = cmap('/CMapName /Usugami-Empty def /Ordering (Identity) def 1 begincodespacerange <0000> <FFFF> endcodespacerange');
  eq([named.name, named.ordering, named.hasUnicode], ['Usugami-Empty', 'Identity', false], 'its name and ordering');
});

/** pdf.js's CMaps, from disk (in the browser cmaps.js fetches them from the site). */
const cmapFromDisk = async (name) => {
  try {
    return new Uint8Array(await readFile(join(root, 'site', 'app', 'vendor', 'pdfjs', 'cmaps', `${name}.bcmap`)));
  } catch {
    return null;
  }
};
const loadFromDisk = (name) => loadCMap(name, cmapFromDisk);

await test('the CJK tables are read as PDFBox reads them', async () => {
  const read = (cmap, ucs2, code) => ucs2.unicode(cmap.cid(code) ?? 0);
  const japan1 = await loadFromDisk('Adobe-Japan1-UCS2');
  const rksj = await loadFromDisk('90ms-RKSJ-H');
  // Shift-JIS: one byte for Latin letters, digits and half-width kana, two for the rest.
  eq([0x31, 0x54, 0x5C, 0xB6, 0xDE, 0x938C, 0x8B9E, 0x8140].map((c) => read(rksj, japan1, c)), ['1', 'T', '¥', 'ｶ', 'ﾞ', '東', '京', '\u{3000}'], '90ms-RKSJ-H');
  eq([rksj.cid(0x31), rksj.cid(0x938C), rksj.vertical], [248, 3174, false], 'its CIDs');
  // A code the CMap leaves out is CID 0, which the table reads as U+FFFD, "no character", as PDFBox's does.
  eq([rksj.cid(0x80), read(rksj, japan1, 0x80)], [undefined, '\u{FFFD}'], 'a code with no CID');
  // A vertical CMap builds on its horizontal one (usecmap), its own mappings first.
  const vertical = await loadFromDisk('90ms-RKSJ-V');
  eq([vertical.vertical, vertical.cid(0x31), read(vertical, japan1, 0x8141), rksj.cid(0x8141) !== vertical.cid(0x8141)], [true, 248, '、', true], '90ms-RKSJ-V');
  eq([read(await loadFromDisk('GBK-EUC-H'), await loadFromDisk('Adobe-GB1-UCS2'), 0x42), read(await loadFromDisk('GBK-EUC-H'), await loadFromDisk('Adobe-GB1-UCS2'), 0xB1B1)], ['B', '北'], 'GBK-EUC-H');
  eq([read(await loadFromDisk('ETen-B5-H'), await loadFromDisk('Adobe-CNS1-UCS2'), 0x54), read(await loadFromDisk('ETen-B5-H'), await loadFromDisk('Adobe-CNS1-UCS2'), 0xA578)], ['T', '台'], 'ETen-B5-H');
  eq([read(await loadFromDisk('KSCms-UHC-H'), await loadFromDisk('Adobe-Korea1-UCS2'), 0x53), read(await loadFromDisk('KSCms-UHC-H'), await loadFromDisk('Adobe-Korea1-UCS2'), 0xBCAD)], ['S', '서'], 'KSCms-UHC-H');
  // Codes that are Unicode, four bytes for a character outside the first plane.
  eq([read(await loadFromDisk('UniJIS-UTF16-H'), japan1, 0x6771), read(await loadFromDisk('UniJIS-UTF16-H'), japan1, 0xD842DFB7)], ['東', '𠮷'], 'UniJIS-UTF16-H');
  // Nothing but a CMap's name is fetched; a damaged one, or one the site doesn't have, is none.
  let asked = 0;
  const counting = async (name) => { asked++; return cmapFromDisk(name); };
  eq([await loadCMap('../pdfjs/cmaps/90ms-RKSJ-H', counting), await loadCMap('Usugami Nowhere', counting), asked], [null, null, 0], 'a path is no name');
  eq(await loadCMap('Usugami-Nowhere-H', cmapFromDisk), null, 'none of that name');
  let threw = false;
  try {
    parseBinaryCMap(Uint8Array.from([0, 0x60, 5]));
  } catch {
    threw = true;
  }
  assert(threw, 'a damaged CMap throws when read');
  eq(await loadCMap('Usugami-Damaged-H', async () => Uint8Array.from([0, 0x60, 5])), null, 'and is none');
  // One that couldn't be read is asked for again next time (it may be there once online).
  eq(await loadCMap('Usugami-Later-H', async () => null), null, 'not there');
  eq((await loadCMap('Usugami-Later-H', (n) => cmapFromDisk(n === 'Usugami-Later-H' ? '90ms-RKSJ-H' : n)))?.cid(0x31), 248, 'there the next time');
});

/** A composite font of the site's pdf-lib (whose objects the engine knows), as FontFacts reads it. */
function compositeFacts(doc, encoding, ordering, { toUnicode, subtype = 'CIDFontType0' } = {}) {
  const ctx = doc.context;
  const descendant = ctx.obj({
    Type: 'Font', Subtype: subtype, BaseFont: 'Usugami-Test', DW: 1000,
    CIDSystemInfo: { Registry: V.PDFString.of('Adobe'), Ordering: V.PDFString.of(ordering), Supplement: 2 },
  });
  const dict = ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Usugami-Test', Encoding: encoding, DescendantFonts: [descendant] });
  if (toUnicode) dict.set(V.PDFName.of('ToUnicode'), ctx.register(ctx.stream(toUnicode)));
  return new FontFacts(ctx, dict);
}

await test('composite fonts are read as PDFBox reads them', async () => {
  const doc = await V.PDFDocument.create({ updateMetadata: false });
  const readAll = (facts, readings) => readings.map(([code, unicode]) => readComposite(facts, code, unicode));
  // pdf.js reads a Latin letter or digit of 90ms-RKSJ-H as itself, through the tables (which the
  // app reads it by too), and a code they don't have as the character with its code.
  const rksj = compositeFacts(doc, '90ms-RKSJ-H', 'Japan1');
  const shown = [[0x31, '1'], [0x54, 'T'], [0x80, '\u{80}'], [0x938C, '東']];
  await rksj.loadTables(loadFromDisk);
  eq(readAll(rksj, shown), ['1', 'T', '\u{FFFD}', '東'], 'through the tables, as the app');
  // Where the tables can't be read (offline, before they were first fetched), pdf.js's reading of
  // a Latin letter or digit stands, and a code it has no letter for is nothing.
  const offline = compositeFacts(doc, '90ms-RKSJ-H', 'Japan1');
  await offline.loadTables(async () => null);
  eq([offline.tables, ...readAll(offline, shown)], [null, '1', 'T', null, '東'], 'without the tables');
  // A ToUnicode map that leaves codes out: PDFBox reads them through the tables, where pdf.js reads their codes.
  const partial = compositeFacts(doc, 'Identity-H', 'Japan1', { toUnicode: toUnicodeMap([['0C66', '6771']]) });
  await partial.loadTables(loadFromDisk);
  eq(readAll(partial, [[0x0C66, '東'], [0x0698, '\u{698}'], [0x0C4E, '\u{C4E}']]), ['東', '京', '都'], 'codes a ToUnicode map leaves out');
  // A font of no CJK collection has no tables: a code no map has is nothing.
  const plain = compositeFacts(doc, 'Identity-H', 'Identity');
  await plain.loadTables(loadFromDisk);
  eq([plain.tables, readComposite(plain, 0x41, 'A')], [null, null], 'no tables');
  // A ToUnicode map with no mappings is an identity one for PDFBox where its name or the font's
  // encoding says Identity: each code reads as the character with it.
  eq(readComposite(compositeFacts(doc, 'Identity-H', 'Identity', { toUnicode: emptyToUnicode('Usugami-Empty') }), 0x41, 'A'), 'A', 'of an Identity-H font');
  eq(readComposite(compositeFacts(doc, 'UniJIS-UCS2-H', 'Identity', { toUnicode: emptyToUnicode('Adobe-Identity-UCS') }), 0x41, 'A'), 'A', 'named an identity one');
  const unnamed = compositeFacts(doc, 'UniJIS-UCS2-H', 'Japan1', { toUnicode: emptyToUnicode('Usugami-Empty') });
  await unnamed.loadTables(loadFromDisk);
  eq([unnamed.pdfjsMap, readComposite(unnamed, 0x6771, '東')], [false, '東'], 'otherwise not, and the tables read it');
});

await test('simple fonts are read as PDFBox reads them', async () => {
  eq(['uni000C', 'uni0009', 'u000D', 'controlHT', 'controlFF.alt', 'uni000c', 'uniD800', 'a12', 'G0C', 'c12', 'uni00XY', '', undefined].map(glyphNameText),
    ['\f', '\t', '\r', '\t', '\f', '\f', '', null, null, null, null, null, null], 'glyph names');
  const doc = await V.PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const simple = (toUnicode) => {
    const dict = ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Usugami-Test-Math', FirstChar: 0, LastChar: 255, Encoding: 'WinAnsiEncoding' });
    if (toUnicode) dict.set(V.PDFName.of('ToUnicode'), ctx.register(ctx.stream(toUnicode)));
    return new FontFacts(ctx, dict);
  };
  const nothing = simple(simpleToUnicodeMap([['42', ''], ['0C', ''], ['0D', '000D']]));
  const reads = (font, known, code, unicode) => JSON.stringify(readSimple(font, known, code, unicode));
  const as = (unicode, unread = false) => JSON.stringify({ unicode, unread });
  // A code its ToUnicode map gives nothing is nothing, where pdf.js reads it as the code's letter.
  eq([reads({}, [nothing], 0x42, 'B'), reads({}, [nothing], 0x0C, '\f'), reads({}, [nothing], 0x41, 'A')], [as(''), as(''), as('A')], 'mapped to nothing');
  // Fonts that can't be told apart and read it differently: the page is listed.
  eq(reads({}, [nothing, simple(null)], 0x42, 'B'), as('B', true), 'two fonts that read it otherwise');
  // A control code a map gives is meant; one named by its code reads as that; one under a name
  // PDFBox doesn't know, or none, is unread.
  eq(reads({}, [nothing], 0x0D, '\r'), as('\r'), 'a control code the map gives');
  eq(reads({ differences: new Map([[12, 'uni000C']]) }, [], 12, '\f'), as('\f'), 'uni000C');
  eq(reads({ differences: new Map([[5, 'uni0009']]) }, [simple(null)], 5, '\u{5}'), as('\t'), 'a name of another code');
  eq(reads({ defaultEncoding: Object.assign([], { 9: 'controlHT' }) }, [], 9, '\t'), as('\t'), 'a name of its encoding');
  eq([reads({ differences: new Map([[12, 'a12']]) }, [], 12, '\f'), reads({}, [], 12, '\f')], [as('\f', true), as('\f', true)], 'no name PDFBox knows');
});

await test('a match gets one box per line', () => {
  const g = (l, t, r, bt, across = true) => ({ left: l, top: t, right: r, bottom: bt, across });
  const boxes = R.boxesFor(3, [g(100, 100, 110, 112), g(110, 100, 120, 112), g(125, 100, 140, 112), g(50, 116, 70, 128)], 600, 800);
  assert(boxes.length === 2, 'two lines');
  const pad = R.TEXT_MARGIN * 12;
  assertBox(box(3, (100 - pad) / 600, (100 - pad) / 800, (140 + pad) / 600, (112 + pad) / 800), boxes[0], 'first line');
  assertBox(box(3, (50 - pad) / 600, (116 - pad) / 800, (70 + pad) / 600, (128 + pad) / 800), boxes[1], 'second line');
  const down = R.boxesFor(0, [0, 1, 2, 3].map((i) => g(300, 200 + 10 * i, 312, 210 + 10 * i, false)), 600, 800);
  assert(down.length === 1, 'one line down the page');
  assertBox(box(0, (300 - pad) / 600, (200 - pad) / 800, (312 + pad) / 600, (240 + pad) / 800), down[0], 'down the page');
  assert(R.boxesFor(0, [g(50, 100, 60, 110), g(400, 100, 410, 110)], 600, 800).length === 2, 'far apart');
});

await test('addresses are also read with their escapes as letters', () => {
  eq(R.addressForms('mailto:john.smith@example.org'), ['mailto:john.smith@example.org'], 'plain');
  assert(R.addressForms('https://example.org/team/Ana%20Silva').includes('https://example.org/team/Ana Silva'), 'space');
  assert(R.addressForms('?who=Jos%C3%A9').includes('?who=José'), 'accent');
  assert(R.addressForms('%D7%A9%D7%9C%D7%95%D7%9D').includes('שלום'), 'Hebrew');
  const forms = R.addressForms('100%+sure?to=jane+doe%2Bwork%zz%4');
  assert(forms.includes('100%+sure?to=jane+doe+work%zz%4'), 'plus kept');
  assert(forms.includes('100% sure?to=jane doe+work%zz%4'), 'plus as space');
});

await test('areas moved and moved back are where they were', () => {
  const m = [0, 2, -3, 0, 400, 10];
  const area = [0.25, 0, 0.5, 1];
  const moved = R.mapped(m, area);
  [397, 10.5, 400, 11].forEach((v, i) => assert(near(moved[i], v, 1e-4), 'mapped'));
  R.mapped(R.inverted(m), moved).forEach((v, i) => assert(near(v, area[i], 1e-4), 'inverted'));
  assert(R.inverted([1, 2, 2, 4, 0, 0]) === null, 'squashed flat');
  eq(R.intersection([0, 0, 10, 8], [5, 5, 20, 20]), [5, 5, 10, 8], 'intersection');
  assert(R.intersection([0, 0, 10, 10], [10, 0, 20, 10]) === null, 'touching edges');
  assert(R.inside([199.5, 0, 300, 200.5], [200, 0, 400, 200], 1), 'inside with slack');
  assert(!R.inside([0, 0, 200, 200], [200, 0, 400, 200], 1), 'outside');
});

await test('right-to-left text is read in reading order', () => {
  // Drawn left to right as PDF makers draw it: each word's last letter first, the second word left.
  const drawn = [...'םלוע'].concat([null], [...'םולש']).map((c) => (c === null ? null : { unicode: c }));
  const read = readingOrder(drawn).map(([g]) => (g === null ? ' ' : g.unicode)).join('');
  eq(read, 'שלום עולם', 'Hebrew');
  const latin = [{ unicode: 'a' }, null, { unicode: 'b' }];
  eq(readingOrder(latin).map(([g]) => g?.unicode ?? ' ').join(''), 'a b', 'left to right stays');
});

await test('file names', () => {
  eq(redactedName('Report.pdf'), 'Report_redacted', 'suffix');
  eq(redactedName(''), 'Usugami_redacted', 'blank');
  eq(sanitize('a/b:c.pdf', 'Redacted'), 'a_b_c', 'illegal characters');
  eq(sanitize('CON', 'Redacted'), 'CON_', 'Windows device');
  eq(sanitize('  ..  ', 'Redacted'), 'Redacted', 'fallback');
  assert(new TextEncoder().encode(redactedName('é'.repeat(300) + '.pdf')).length <= 200, 'long names are cut');
  assert(redactedName('é'.repeat(300)).endsWith('_redacted'), 'but keep their suffix');
});

// ---- Fixtures ----

/** A PNG of `width` × `height` pixels, all `color` ([r, g, b]), or each from color(x, y). */
function png(width, height, color) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const c = typeof color === 'function' ? color(x, y) : color;
      rows.set(c, y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const RED = rgb(1, 0, 0);

/**
 * Writes `text` at (x, y), with the word SECRET in red and the rest black, so a picture of the page
 * shows whether every bit of it is covered. Returns the glyphs written: { page, char, x, y, red }.
 */
function write(page, pageIndex, font, text, x, y, size = 14) {
  const glyphs = [];
  let at = x;
  for (const part of text.split(/(SECRET)/)) {
    if (!part) continue;
    page.drawText(part, { x: at, y, size, font, color: part === 'SECRET' ? RED : rgb(0, 0, 0) });
    for (let k = 0; k < part.length; k++) {
      glyphs.push({ page: pageIndex, char: part[k], x: at + font.widthOfTextAtSize(part.slice(0, k), size), y, red: part === 'SECRET' });
    }
    at += font.widthOfTextAtSize(part, size);
  }
  return glyphs;
}

const str = (s) => PDFString.of(s);

/**
 * A Chinese, Japanese or Korean font as TCPDF, FPDF, iText and older Acrobat write them (the app's
 * TestPdfs.cjkFont): a made-up name, no font file and no ToUnicode map, every glyph 1000 units
 * wide, reaching 0.12 em below the baseline and 0.88 em above it. Returns its reference.
 * `toUnicode` is a ToUnicode map's text (or a name), `more` more entries of the descendant font
 * (W, DW2, W2...).
 */
function cjkFont(doc, encoding, ordering, supplement, { subtype = 'CIDFontType0', name = 'Usugami-Test', registry = 'Adobe', toUnicode, more = {} } = {}) {
  const ctx = doc.context;
  const descriptor = ctx.obj({ Type: 'FontDescriptor', FontName: name, Flags: 6, FontBBox: [0, -120, 1000, 880], ItalicAngle: 0, Ascent: 880, Descent: -120, CapHeight: 700, StemV: 80 });
  const descendant = ctx.obj({
    Type: 'Font', Subtype: subtype, BaseFont: name, FontDescriptor: descriptor, DW: 1000,
    CIDSystemInfo: { Registry: str(registry), Ordering: str(ordering), Supplement: supplement }, ...more,
  });
  const font = ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: `${name}-${encoding}`, Encoding: encoding, DescendantFonts: [descendant] });
  if (toUnicode instanceof PDFName) font.set(PDFName.of('ToUnicode'), toUnicode);
  else if (toUnicode) font.set(PDFName.of('ToUnicode'), ctx.register(ctx.stream(toUnicode)));
  return ctx.register(font);
}

/** An A4 page added to `doc` that draws `content`, with `fonts` and `xobjects` (references) by name. */
function rawPage(doc, fonts, content, xobjects = {}) {
  const ctx = doc.context;
  const page = doc.addPage([595.28, 841.89]);
  const resources = ctx.obj({ Font: ctx.obj({}) });
  for (const [k, v] of Object.entries(fonts)) resources.lookup(PDFName.of('Font')).set(PDFName.of(k), v);
  if (Object.keys(xobjects).length) resources.set(PDFName.of('XObject'), ctx.obj(xobjects));
  page.node.set(PDFName.of('Resources'), resources);
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
  return page;
}

/** A line of 20-point text in `font` at (x, y): the character codes `hex`. Every glyph of the test fonts is 20 points wide. */
const cjkLine = (font, x, y, hex) => `BT /${font} 20 Tf ${x} ${y} Td <${hex}> Tj ET\n`;

/**
 * Four pages, the word SECRET (in red) on all but page 3, and the same word hidden in every place
 * a PDF can keep text besides its pages (as the app's device test):
 * 1. A4, upright: text, a form drawing FORMSECRET and an image, both listed in resources it shares
 *    with page 3; a sticky note, a green square comment, a filled-in form field, private
 *    application data and a thumbnail
 * 2. A4, turned clockwise (/Rotate 90), so its text runs down the page as shown
 * 3. A4, upright, without the word: shares page 1's resources and draws its own image, and has a
 *    form field of its own; it is never redacted. The word is only in an attached file (with its
 *    pop-up and a reply to it) and the details of a digital signature
 * 4. A4 with a crop box that leaves a 100-point border off on every side
 * Also: the document information, XMP metadata, a bookmark, named destinations, an attached file,
 * JavaScript (also run on opening), tags with alternate text and ActualText, and /DSS.
 */
async function secrets() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const shared = ctx.register(ctx.obj({}));
  const pages = [0, 1, 2, 3].map(() => doc.addPage([595.28, 841.89]));
  const [first, turned, plain, cropped] = pages;
  first.node.set(PDFName.of('Resources'), shared);
  plain.node.set(PDFName.of('Resources'), shared);
  turned.setRotation(degrees(90));
  cropped.setCropBox(100, 100, 595.28 - 200, 841.89 - 200);
  const glyphs = [];
  glyphs.push(...write(first, 0, helv, 'Public heading', 72, 760));
  glyphs.push(...write(first, 0, helv, 'The agent SECRET met them.', 72, 700));
  glyphs.push(...write(first, 0, helv, 'Lunch at Café José with Jane', 72, 660));
  glyphs.push(...write(first, 0, helv, 'Doe and nobody else.', 72, 640));
  const form = ctx.register(ctx.stream(
    'BT /F1 12 Tf 5 15 Td (FORM) Tj 1 0 0 rg (SECRET) Tj 0 g ( drawn in a form) Tj ET',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 40], Resources: { Font: { F1: helv.ref } } },
  ));
  const formName = first.node.newXObject('Fm', form);
  first.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 72, 560), drawObject(formName), popGraphicsState());
  first.drawImage(await doc.embedPng(png(37, 23, [200, 120, 40])), { x: 72, y: 450, width: 74, height: 46 });
  glyphs.push(...write(turned, 1, helv, 'TOP SECRET on a turned page', 150, 420));
  glyphs.push(...write(plain, 2, helv, 'Unredacted page text stays.', 72, 700));
  plain.drawImage(await doc.embedPng(png(41, 29, [40, 120, 200])), { x: 72, y: 500, width: 82, height: 58 });
  glyphs.push(...write(cropped, 3, helv, 'A SECRET inside the crop box', 150, 420));

  // Comments: a sticky note and a green square, on page 1.
  const annots = (page) => {
    let a = page.node.lookup(PDFName.of('Annots'));
    if (!a) {
      a = ctx.obj([]);
      page.node.set(PDFName.of('Annots'), a);
    }
    return a;
  };
  annots(first).push(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [500, 700, 520, 720], Contents: str('SECRET note') })));
  const squareLook = ctx.register(ctx.stream('0 0.6 0 rg 0 0.6 0 RG 0 0 80 60 re B', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 60] }));
  annots(first).push(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [400, 100, 480, 160], C: [0, 0.6, 0], IC: [0, 0.6, 0], AP: { N: squareLook } })));

  // Form fields: one on page 1, one on page 3.
  const acro = doc.getForm();
  const name = acro.createTextField('name');
  name.setText('SECRET field value');
  name.addToPage(first, { x: 72, y: 300, width: 250, height: 24, font: helv, borderWidth: 0 });
  const keep = acro.createTextField('keepme');
  keep.setText('public value');
  keep.addToPage(plain, { x: 72, y: 300, width: 250, height: 24, font: helv, borderWidth: 0 });

  // On page 3: a file attached as a comment, with its pop-up and a reply…
  const payroll = ctx.register(ctx.flateStream('SECRET payroll', { Type: 'EmbeddedFile' }));
  const attachment = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'FileAttachment', Rect: [500, 600, 520, 620], Contents: str('payroll.txt'),
    FS: { Type: 'Filespec', F: str('payroll.txt'), EF: { F: payroll } },
  }));
  const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [400, 500, 550, 580], Parent: attachment }));
  ctx.lookup(attachment).set(PDFName.of('Popup'), popup);
  const reply = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [530, 600, 550, 620], Contents: str('Is this the latest?'), IRT: attachment }));
  annots(plain).push(attachment);
  annots(plain).push(popup);
  annots(plain).push(reply);
  // …and an invisible digital signature, with its signer's certificates kept for the catalog.
  const signature = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: str('Signature1'), Rect: [0, 0, 0, 0], P: plain.ref, F: 132,
    V: { Type: 'Sig', Name: str('SECRET signer'), Reason: str('SECRET reason'), Location: str('SECRET place'), Contents: PDFHexString.fromText('SECRET cert') },
  }));
  annots(plain).push(signature);
  acro.acroForm.dict.lookup(PDFName.of('Fields')).push(signature);
  acro.acroForm.dict.set(PDFName.of('SigFlags'), PDFNumber.of(3));
  doc.catalog.set(PDFName.of('DSS'), ctx.obj({ Certs: [ctx.register(ctx.stream('SECRET cert'))] }));
  // Private application data and a thumbnail.
  const privateData = ctx.obj({ Usugami: { Private: str('SECRET private') } });
  first.node.set(PDFName.of('PieceInfo'), privateData);
  doc.catalog.set(PDFName.of('PieceInfo'), privateData);
  first.node.set(PDFName.of('Thumb'), ctx.register(ctx.stream(new Uint8Array(30 * 42).fill(128), { Width: 30, Height: 42, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })));

  doc.setTitle('SECRET title');
  doc.setAuthor('SECRET author');
  doc.setKeywords(['SECRET']);
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(ctx.stream('<x:xmpmeta xmlns:x="adobe:ns:meta/"><dc>SECRET xmp</dc></x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })));
  const outlines = ctx.register(ctx.obj({ Type: 'Outlines', Count: 1 }));
  const item = ctx.register(ctx.obj({ Title: str('SECRET chapter'), Parent: outlines, Dest: [first.ref, PDFName.of('Fit')] }));
  ctx.lookup(outlines).set(PDFName.of('First'), item);
  ctx.lookup(outlines).set(PDFName.of('Last'), item);
  doc.catalog.set(PDFName.of('Outlines'), outlines);
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  const dest = (page) => ctx.obj([page.ref, PDFName.of('Fit')]);
  const notes = ctx.register(ctx.flateStream('SECRET attachment', { Type: 'EmbeddedFile' }));
  doc.catalog.set(PDFName.of('Names'), ctx.obj({
    Dests: {
      Kids: [
        ctx.register(ctx.obj({ Names: [str('SECRETDEST'), dest(first), str('keep'), dest(plain)], Limits: [str('SECRETDEST'), str('keep')] })),
        ctx.register(ctx.obj({ Names: [str('zz'), dest(plain)], Limits: [str('zz'), str('zz')] })),
      ],
    },
    EmbeddedFiles: { Names: [str('notes.txt'), { Type: 'Filespec', F: str('notes.txt'), EF: { F: notes } }] },
    JavaScript: { Names: [str('hello'), { S: 'JavaScript', JS: str("app.alert('SECRET script');") }] },
  }));
  doc.catalog.set(PDFName.of('OpenAction'), ctx.obj({ S: 'JavaScript', JS: str("app.alert('SECRET on opening');") }));
  const tags = ctx.register(ctx.obj({ Type: 'StructTreeRoot' }));
  const element = ctx.register(ctx.obj({ Type: 'StructElem', S: 'P', P: tags, Pg: first.ref, ActualText: str('SECRET actual text'), Alt: str('SECRET alternate text') }));
  ctx.lookup(tags).set(PDFName.of('K'), ctx.obj([element]));
  doc.catalog.set(PDFName.of('StructTreeRoot'), tags);
  doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));
  return { bytes: await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), glyphs };
}

// ---- Reading PDFs back (in Node, with pdf-lib and zlib, independently of the engine) ----

/** Every string, name and decoded stream reachable from the trailer, as text. */
async function everything(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const texts = [];
  const seen = new Set();
  const pending = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter(Boolean);
  while (pending.length) {
    let item = pending.pop();
    if (item instanceof PDFRef) item = ctx.lookup(item);
    if (!item || seen.has(item)) continue;
    seen.add(item);
    if (item instanceof PDFString || item instanceof PDFHexString) {
      texts.push(item.decodeText());
      texts.push(Buffer.from(item.asBytes()).toString('latin1'));
    } else if (item instanceof PDFName) texts.push(item.decodeText());
    else if (item instanceof PDFArray) pending.push(...item.asArray());
    else if (item instanceof PDFDict || item instanceof PDFStream) {
      const dict = item instanceof PDFStream ? item.dict : item;
      for (const [k, v] of dict.entries()) {
        texts.push(k.decodeText());
        pending.push(v);
      }
      if (item instanceof PDFRawStream) {
        let data;
        try {
          data = decodePDFRawStream(item).decode();
        } catch {
          data = item.contents;
        }
        texts.push(Buffer.from(data).toString('latin1'));
        texts.push(Buffer.from(data).swap16 ? utf16(data) : '');
      }
    }
  }
  return texts;
}

const utf16 = (data) => {
  const b = Buffer.from(data.length % 2 ? data.slice(0, -1) : data);
  return b.swap16().toString('utf16le');
};

/** The file's own bytes, and every stream in it inflated, and its hex strings decoded, as text. */
function rawTexts(bytes) {
  const raw = Buffer.from(bytes).toString('latin1');
  const texts = [raw];
  let at = raw.indexOf('stream');
  while (at >= 0) {
    let start = at + 6;
    if (raw.startsWith('\r\n', start)) start += 2;
    else if (raw[start] === '\n') start += 1;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const data = inflateSync(Buffer.from(bytes.subarray(start, end)), { finishFlush: 2 });
      texts.push(data.toString('latin1'), utf16(data));
    } catch {
      // Not deflated: its raw bytes are already searched.
    }
    at = raw.indexOf('stream', end + 9);
  }
  for (const m of raw.matchAll(/<([0-9A-Fa-f\s]{8,})>/g)) {
    const hex = m[1].replace(/\s/g, '');
    const data = Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex');
    texts.push(data.toString('latin1'), utf16(data));
  }
  return texts;
}

const leaksOf = (texts, word) => texts.filter((t) => t.toLowerCase().includes(word.toLowerCase()));

// ---- In the page ----

/** Calls an engine function in the page, with Uint8Arrays anywhere in the arguments and result. */
async function call(page, url, name, ...args) {
  const enc = (v) => {
    if (v instanceof Uint8Array) return { __b64: Buffer.from(v).toString('base64') };
    if (Array.isArray(v)) return v.map(enc);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]));
    return v;
  };
  const result = await page.evaluate(async ({ src, name, args }) => {
    const dec = (v) => {
      if (v && typeof v === 'object' && '__b64' in v) return Uint8Array.from(atob(v.__b64), (c) => c.charCodeAt(0));
      if (Array.isArray(v)) return v.map(dec);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
      return v;
    };
    const out = (v) => {
      if (v instanceof Uint8Array) {
        let s = '';
        for (let i = 0; i < v.length; i += 0x8000) s += String.fromCharCode(...v.subarray(i, i + 0x8000));
        return { __b64: btoa(s) };
      }
      if (Array.isArray(v)) return v.map(out);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, out(x)]));
      return v;
    };
    const mod = await import(src);
    try {
      return { ok: out(await mod[name](...dec(args))) };
    } catch (e) {
      return { error: { name: e?.name, message: e?.message, key: e?.key, wrong: e?.wrong } };
    }
  }, { src: new URL(ENGINE, url).href, name, args: args.map(enc) });
  const dec = (v) => {
    if (v && typeof v === 'object' && '__b64' in v) return new Uint8Array(Buffer.from(v.__b64, 'base64'));
    if (Array.isArray(v)) return v.map(dec);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
    return v;
  };
  if (result.error) {
    const e = new Error(`${result.error.name}: ${result.error.key ?? result.error.message}`);
    Object.assign(e, result.error);
    throw e;
  }
  return dec(result.ok);
}

/**
 * Draws page `index` of `bytes` with pdf.js in the page and reads it back: its size in pixels,
 * how many pixels are the red of the word SECRET, whether each of `boxes` (fractions) is solid
 * black, the colours at `points` ([x, y] pixels), its text, and its pixels' checksum. `scale` is
 * pixels per point, or `exact` [w, h] pixels for the whole page as shown.
 */
async function look(page, url, bytes, index, { scale = 1, exact, boxes = [], points = [], password } = {}) {
  return page.evaluate(async ({ src, b64, index, scale, exact, boxes, points, password }) => {
    const { openPdfJs } = await import(src);
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const pdf = await openPdfJs(data, { password });
    try {
      const pg = await pdf.getPage(index + 1);
      const base = pg.getViewport({ scale: 1 });
      const width = exact ? exact[0] : Math.floor(base.width * scale);
      const height = exact ? exact[1] : Math.floor(base.height * scale);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      await pg.render({ canvasContext: context, canvas, viewport: base, transform: [width / base.width, 0, 0, height / base.height, 0, 0] }).promise;
      const pixels = context.getImageData(0, 0, width, height).data;
      let red = 0;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 150 && pixels[i + 1] < 110 && pixels[i + 2] < 110) red++;
        sum = (sum * 31 + pixels[i] + pixels[i + 1] * 7 + pixels[i + 2] * 13) >>> 0;
      }
      const black = boxes.map((b) => {
        const l = Math.floor(b.left * width) + 1;
        const r = Math.floor(b.right * width) - 1;
        const t = Math.floor(b.top * height) + 1;
        const bt = Math.floor(b.bottom * height) - 1;
        for (let y = t; y < bt; y++) for (let x = l; x < r; x++) {
          const i = (y * width + x) * 4;
          if (pixels[i] > 40 || pixels[i + 1] > 40 || pixels[i + 2] > 40) return false;
        }
        return true;
      });
      const colours = points.map(([x, y]) => Array.from(pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 3)));
      const content = await pg.getTextContent();
      const text = content.items.map((i) => i.str).join(' ');
      const items = content.items.map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5], width: i.width }));
      return { width, height, red, black, colours, text, items, sum };
    } finally {
      await pdf.loadingTask.destroy();
    }
  }, { src: new URL('app/js/lib/pdfjs.js', url).href, b64: Buffer.from(bytes).toString('base64'), index, scale, exact, boxes, points, password });
}

/** pdf-lib's reading of a PDF, for its structure. */
const load = (bytes, password) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false, ...(password ? { password } : {}) });

/** The images a page draws directly: [{ width, height, filter, colorSpace, stream }]. */
function imagesOn(doc, index) {
  const page = doc.getPages()[index];
  const xobjects = page.node.Resources()?.lookup(PDFName.of('XObject'));
  if (!(xobjects instanceof PDFDict)) return [];
  return xobjects.entries().map(([, ref]) => doc.context.lookup(ref)).filter((s) => s instanceof PDFStream && s.dict.lookup(PDFName.of('Subtype'))?.asString() === '/Image')
    .map((s) => ({
      width: s.dict.lookup(PDFName.of('Width'))?.asNumber(),
      height: s.dict.lookup(PDFName.of('Height'))?.asNumber(),
      filter: s.dict.lookup(PDFName.of('Filter'))?.asString(),
      colorSpace: s.dict.lookup(PDFName.of('ColorSpace'))?.asString?.(),
      size: s.contents?.length,
      stream: s,
    }));
}

function contentOf(doc, index) {
  const contents = doc.getPages()[index].node.lookup(PDFName.of('Contents'));
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  return Buffer.concat(streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()))).toString('latin1');
}

const boxList = (found) => found.map((f) => f.box);

/** searchText's matches, each the boxes of one match, in order: [[box, ...], ...]. */
const matchesOf = (search) => [...new Set(search.found.map((f) => f.match))].map((m) => search.found.filter((f) => f.match === m).map((f) => f.box));

const A4 = [595.28, 841.89];

/**
 * Asserts that `box` (fractions of an upright A4 page) covers the cells of the 20-point glyphs drawn
 * from x0 to x1 along the baseline y (in points, y up), and reaches no more than 8 points beyond them
 * (the app's CjkTextDeviceTest.assertCovers).
 */
function assertCovers(what, b, x0, x1, y) {
  const [width, height] = A4;
  const left = b.left * width;
  const right = b.right * width;
  const top = (1 - b.top) * height;
  const bottom = (1 - b.bottom) * height;
  // The test fonts reach 0.12 em below the baseline and 0.88 em above it.
  const [low, high] = [y - 2.4, y + 17.6];
  const shown = `${what}: ${left.toFixed(1)} to ${right.toFixed(1)} across, ${bottom.toFixed(1)} to ${top.toFixed(1)} up`;
  assert(left <= x0 + 0.1 && right >= x1 - 0.1 && bottom <= low + 0.1 && top >= high - 0.1, `${shown} covers ${x0} to ${x1}, ${low} to ${high}`);
  assert(left >= x0 - 8 && right <= x1 + 8 && bottom >= low - 8 && top <= y + 28, `${shown} reaches no more than 8 points beyond them`);
}

/**
 * Asserts that `box`, on a page shown shownWidth × shownHeight points big, covers the shown area from
 * x0 to x1 across and y0 to y1 down from the top, and reaches no more than 8 points beyond it.
 */
function assertCoversShown(what, b, shownWidth, shownHeight, x0, x1, y0, y1) {
  const [left, right, top, bottom] = [b.left * shownWidth, b.right * shownWidth, b.top * shownHeight, b.bottom * shownHeight];
  const shown = `${what}: ${left.toFixed(1)} to ${right.toFixed(1)} across, ${top.toFixed(1)} to ${bottom.toFixed(1)} down`;
  assert(left <= x0 + 0.1 && right >= x1 - 0.1 && top <= y0 + 0.1 && bottom >= y1 - 0.1, `${shown} covers ${x0} to ${x1}, ${y0} to ${y1}`);
  assert(left >= x0 - 8 && right <= x1 + 8 && top >= y0 - 8 && bottom <= y1 + 8, `${shown} reaches no more than 8 points beyond it`);
}

/**
 * searchText as the screen calls it: on a PdfSource from core/pdfdoc.js (pdf.js reads its view,
 * without its password), and its found entries.
 */
async function searchInSource(page, url, bytes, query, password) {
  return page.evaluate(async ({ src, pdfdoc, b64, query, password }) => {
    const engine = await import(src);
    const { openPdf } = await import(pdfdoc);
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const source = await openPdf({ name: 's.pdf', type: 'application/pdf', size: data.length, lastModified: 0, bytes: data }, { ask: false, password });
    try {
      return await engine.searchText(source, query);
    } finally {
      source.close();
    }
  }, { src: new URL(ENGINE, url).href, pdfdoc: new URL('app/js/core/pdfdoc.js', url).href, b64: Buffer.from(bytes).toString('base64'), query, password });
}

// ---- The engine in a browser ----

async function run(browser, { viewport } = {}) {
  await withPage(async (page, url) => {
    await page.goto(url + 'robots.txt');
    console.log(`Engine in ${browser}`);
    const { bytes: secretBytes, glyphs } = await secrets();
    const source = { name: 'secrets.pdf', bytes: secretBytes };

    await test('find text boxes every match and nothing else', async () => {
      const found = await call(page, url, 'findText', source, 'secret');
      const matches = [...new Set(found.map((f) => f.match))].map((m) => found.filter((f) => f.match === m));
      // Page 1: SECRET, FORMSECRET (drawn inside a form) and the filled-in form field; page 2 and
      // page 4 once each. One line each.
      eq(matches.map((m) => m.length), [1, 1, 1, 1, 1], 'one line each');
      eq(matches.map((m) => m[0].pageIndex), [0, 0, 0, 1, 3], 'pages');
      const inside = (g, rect) => g.x >= rect.x && g.x <= rect.x + rect.width && g.y >= rect.y && g.y <= rect.y + rect.height;
      for (const g of glyphs) {
        const rects = found.filter((f) => f.pageIndex === g.page).map((f) => f.rect);
        // The glyph's origin, a hair into it.
        const point = { x: g.x + 0.3, y: g.y + 0.3 };
        if (g.red) assert(rects.some((r) => inside(point, r)), `'${g.char}' of SECRET at ${g.x}, ${g.y} on page ${g.page + 1} is boxed`);
        else if (g.char.trim()) assert(!rects.some((r) => inside(point, r)), `'${g.char}' at ${g.x}, ${g.y} on page ${g.page + 1} isn't boxed`);
      }
      // Redacted with those boxes, not a speck of the red word is left on any page.
      const result = await call(page, url, 'redactPdf', source, found);
      await saveOutput('redact_find.pdf', result.bytes);
      for (const index of [0, 1, 3]) {
        assert((await look(page, url, secretBytes, index, { scale: 2 })).red > 0, `page ${index + 1} shows the word to begin with`);
        const left = (await look(page, url, result.bytes, index, { scale: 2 })).red;
        assert(left === 0, `${left} red pixels left on page ${index + 1}`);
      }
    });

    await test('find text matches across lines, ignoring case and accents', async () => {
      const jane = await call(page, url, 'findText', source, 'jane   DOE');
      eq(jane.map((f) => f.match), [0, 0], 'one match on two lines');
      assert(jane.every((f) => f.pageIndex === 0), 'page 1');
      assert(jane[1].box.top > jane[0].box.bottom - 0.005, 'the second box is lower');
      assert((await call(page, url, 'findText', source, 'cafe jose')).length === 1, 'cafe jose');
      assert((await call(page, url, 'findText', source, 'nowhere to be found')).length === 0, 'nothing');
      assert((await call(page, url, 'findText', source, '   ')).length === 0, 'blank');
    });

    // A redaction of page 1 by Find text and a box over its image, of pages 2 and 4 by Find text.
    const found = await call(page, url, 'findText', source, 'SECRET');
    const overImage = R.between(0, 60 / 595.28, 1 - 506 / 841.89, 160 / 595.28, 1 - 440 / 841.89);
    const boxes = [...boxList(found), overImage];
    const redacted = await call(page, url, 'redactPdf', source, { boxes: boxes.map((b) => ({ pageIndex: b.page, box: b })) });
    await saveOutput('redact_secrets.pdf', redacted.bytes);

    await test('the result is named and counted', () => {
      eq(redacted.name, 'secrets_redacted.pdf', 'name');
      eq(redacted.type, 'application/pdf', 'type');
      eq(redacted.pageCount, 4, 'pages');
      eq(redacted.redactedPages, [0, 1, 3], 'redacted pages');
    });

    await test('redacted text is gone from the whole file', async () => {
      assert(leaksOf(await everything(secretBytes), 'secret').length > 0, 'the source has the word');
      assert(leaksOf(rawTexts(secretBytes), 'secret').length > 0, "the source's bytes have the word");
      for (let index = 0; index < 4; index++) {
        const { text } = await look(page, url, redacted.bytes, index);
        assert(!/secret/i.test(text), `page ${index + 1} reads "${text}"`);
        // Redacted pages are pictures: they have no text at all.
        if (index !== 2) assert(!text.trim(), `page ${index + 1} has text: ${text}`);
      }
      const leaks = leaksOf(await everything(redacted.bytes), 'secret');
      assert(!leaks.length, `still in the file: ${leaks.map((l) => l.slice(0, 80))}`);
      const raw = leaksOf(rawTexts(redacted.bytes), 'secret');
      assert(!raw.length, `still in the file's bytes: ${raw.map((l) => l.slice(0, 200))}`);
    });

    await test('pages keep their size and turn, and the boxes are black where placed', async () => {
      const before = await load(secretBytes);
      const after = await load(redacted.bytes);
      for (let i = 0; i < 4; i++) {
        const a = before.getPages()[i];
        const b = after.getPages()[i];
        eq(b.getRotation().angle, a.getRotation().angle, `turn of page ${i + 1}`);
        const mb = (p) => Object.values(p.getMediaBox()).map((v) => Math.round(v * 100));
        const cb = (p) => Object.values(p.getCropBox()).map((v) => Math.round(v * 100));
        eq(mb(b), mb(a), `media box of page ${i + 1}`);
        eq(cb(b), cb(a), `crop box of page ${i + 1}`);
      }
      // A redacted page is one picture, as big as the page shown, at 200 dpi, and nothing else.
      const frames = await call(page, url, 'pageFrames', source);
      for (const i of [0, 1, 3]) {
        const images = imagesOn(after, i);
        eq(images.length, 1, `one picture on page ${i + 1}`);
        const [w, h] = R.pixelSize(frames[i].shownWidth, frames[i].shownHeight);
        eq([images[0].width, images[0].height], [w, h], `picture size on page ${i + 1}`);
        const node = after.getPages()[i].node;
        for (const key of ['Annots', 'Thumb', 'PieceInfo']) assert(!node.has(PDFName.of(key)), `no ${key} on page ${i + 1}`);
        const shot = await look(page, url, redacted.bytes, i, { exact: [w, h], boxes: boxes.filter((b) => b.page === i) });
        shot.black.forEach((black, k) => assert(black, `box ${k + 1} on page ${i + 1} is black`));
      }
      // What isn't boxed still shows, comments included: the green square on page 1 became part
      // of the picture, and the heading is still there.
      const page1 = await look(page, url, redacted.bytes, 0, { points: [[440, 842 - 130], ...[80, 100, 120, 140].map((x) => [x, 842 - 765])] });
      const [green, ...heading] = page1.colours;
      assert(green[1] > 120 && green[0] < 60, `the green square is drawn: ${green}`);
      assert(heading.some((c) => c[0] < 160), `the heading still shows: ${JSON.stringify(heading)}`);
    });

    await test('pages without boxes stay as they were', async () => {
      const before = await load(secretBytes);
      const after = await load(redacted.bytes);
      eq(contentOf(after, 2), contentOf(before, 2), 'content of page 3');
      eq((await look(page, url, redacted.bytes, 2)).text, (await look(page, url, secretBytes, 2)).text, 'text of page 3');
      // Its own image is untouched; the image and form only page 1 drew are emptied, though page 3
      // still lists them in the resources it shares with page 1.
      const widths = imagesOn(after, 2).map((i) => i.width);
      assert(widths.includes(41), `page 3's image stays: ${widths}`);
      assert(!widths.includes(37), `page 1's image is gone: ${widths}`);
      const form = after.getForm();
      eq(form.getTextField('keepme').getText(), 'public value', 'its field keeps its value');
      assert(!form.getFields().some((f) => f.getName() === 'name'), "page 1's field is gone");
      eq((await look(page, url, redacted.bytes, 2)).sum, (await look(page, url, secretBytes, 2)).sum, 'page 3 looks the same');
    });

    await test('metadata, bookmarks, tags, attachments and scripts are removed', async () => {
      const doc = await load(redacted.bytes);
      const info = doc.context.trailerInfo.Info && doc.context.lookup(doc.context.trailerInfo.Info);
      if (info) for (const key of ['Title', 'Author', 'Keywords', 'Subject']) assert(!info.has(PDFName.of(key)), `Info has no ${key}`);
      for (const key of ['Metadata', 'Outlines', 'StructTreeRoot', 'MarkInfo', 'OpenAction', 'PieceInfo', 'DSS', 'PageMode']) {
        assert(!doc.catalog.has(PDFName.of(key)), `catalog has no ${key}`);
      }
      const names = doc.catalog.lookup(PDFName.of('Names'));
      eq(names.keys().map((k) => k.asString()), ['/Dests'], 'only named destinations stay');
      const all = (await everything(redacted.bytes)).join('\n');
      assert(!all.includes('SECRETDEST'), 'the destination to the redacted page goes');
      assert(all.includes('keep') && all.includes('zz'), 'those to page 3 stay');
      const acro = doc.catalog.lookup(PDFName.of('AcroForm'));
      assert(!acro.has(PDFName.of('SigFlags')), 'no signature flags');
    });

    await test('pages keeping what a box hides out of sight become pictures too', async () => {
      // Pages cut from one scanned spread: each draws the whole scan (red on the left, blue on the
      // right) and its crop shows one half. Pages 1 and 2 share one content stream, which also
      // writes SECRET on the left; pages 3 and 4 each have their own. Page 5 draws a logo page 1
      // also drew, where it shows: it stays as it was.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const scan = await doc.embedPng(png(2, 1, (x) => (x === 0 ? [255, 0, 0] : [0, 0, 255])));
      const logo = await doc.embedPng(png(4, 4, [0, 255, 0]));
      const resources = ctx.register(ctx.obj({ Font: { F1: helv.ref }, XObject: { Scan: scan.ref, Logo: logo.ref } }));
      const stream = (text) => ctx.register(ctx.stream(text));
      const scanned = 'q 400 0 0 200 0 0 cm /Scan Do Q';
      const logoOps = 'q 20 0 0 20 150 150 cm /Logo Do Q';
      const sharedContent = stream(`${scanned} ${logoOps} BT /F1 14 Tf 20 100 Td (SECRET) Tj ET`);
      for (const [left, content] of [[0, sharedContent], [200, sharedContent], [0, stream(scanned)], [200, stream(scanned)], [0, stream(logoOps)]]) {
        const p = doc.addPage([400, 200]);
        p.setMediaBox(left, 0, 200, 200);
        p.node.set(PDFName.of('Resources'), resources);
        p.node.set(PDFName.of('Contents'), content);
      }
      const bytes = await doc.save();
      const result = await call(page, url, 'redactPdf', { name: 'spread.pdf', bytes }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }], 2: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      await saveOutput('redact_spread.pdf', result.bytes);
      eq(result.picturedPages, [0, 1, 2, 3], 'pages 2 and 4 become pictures too');
      assert(!leaksOf(await everything(result.bytes), 'secret').length, 'the word is gone');
      const out = await load(result.bytes);
      eq(contentOf(out, 4), logoOps, 'page 5 keeps its own content');
      // No image left in the file has any of the red half: pages 2 and 4 are pictures of their blue half.
      for (const index of [1, 3]) {
        const [colour] = (await look(page, url, result.bytes, index, { points: [[100, 100]] })).colours;
        assert(colour[2] > 200 && colour[0] < 60, `page ${index + 1} still shows blue: ${colour}`);
        assert((await look(page, url, result.bytes, index)).red === 0, `page ${index + 1} shows no red`);
      }
      assert(!(await anImageIsRed(page, url, result.bytes)), 'an image keeps the red half');
    });

    await test('an image under a box does not stay for a hidden stamp', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const photo = await doc.embedPng(png(4, 4, [255, 0, 0]));
      const p1 = doc.addPage([200, 200]);
      p1.node.set(PDFName.of('Resources'), ctx.obj({ XObject: { Photo: photo.ref } }));
      p1.node.set(PDFName.of('Contents'), ctx.register(ctx.stream('q 200 0 0 200 0 0 cm /Photo Do Q')));
      const look2 = ctx.register(ctx.stream('q 50 0 0 50 0 0 cm /Photo Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 50], Resources: { XObject: { Photo: photo.ref } } }));
      const p2 = doc.addPage([200, 200]);
      p2.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [20, 20, 70, 70], F: 2, AP: { N: look2 } }))]));
      const result = await call(page, url, 'redactPdf', { name: 'stamped.pdf', bytes: await doc.save() }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      eq(result.picturedPages, [0, 1], 'page 2 becomes a picture');
      assert(!(await anImageIsRed(page, url, result.bytes)), 'the photo stays in the file');
    });

    await test("shared patterns and soft masks of a redacted page go", async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const fonts = ctx.obj({ F1: helv.ref });
      const pattern = ctx.register(ctx.stream('BT /F1 12 Tf 2 10 Td (SECRET) Tj ET', {
        Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 120, 30], XStep: 120, YStep: 30, Resources: { Font: fonts },
      }));
      const mask = ctx.register(ctx.stream('BT /F1 30 Tf 60 300 Td (SECRET) Tj ET', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], Group: { S: 'Transparency' }, Resources: { Font: fonts },
      }));
      const pagesTree = doc.catalog.lookup(PDFName.of('Pages'));
      pagesTree.set(PDFName.of('Resources'), ctx.obj({ Font: fonts, Pattern: { P1: pattern }, ExtGState: { G1: { SMask: { S: 'Luminosity', G: mask } } } }));
      for (const content of ['q /Pattern cs /P1 scn 50 600 360 120 re f Q q /G1 gs 0 g 50 200 400 200 re f Q', 'BT /F1 14 Tf 50 700 Td (Public) Tj ET']) {
        const p = doc.addPage([595, 842]);
        p.node.delete(PDFName.of('Resources'));
        p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
      }
      const bytes = await doc.save();
      eq(leaksOf(await everything(bytes), 'secret').length >= 2, true, 'the source has the word twice');
      const result = await call(page, url, 'redactPdf', { name: 'patterns.pdf', bytes }, { 0: [{ left: 0.05, top: 0.05, right: 0.95, bottom: 0.95 }] });
      assert(!leaksOf(await everything(result.bytes), 'secret').length, 'still in the file');
      assert((await look(page, url, result.bytes, 1)).text.includes('Public'), 'page 2 keeps its text');
    });

    await test('find text finds what comments say', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const p1 = doc.addPage([595, 842]);
      write(p1, 0, helv, 'Meeting with John Smith', 72, 700);
      const p2 = doc.addPage([595, 842]);
      p2.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [500, 700, 520, 720], Contents: str('Call John\nSmith about it') }))]));
      // A highlight by John Smith: its page goes too, but what it marks isn't blacked out.
      const p3 = doc.addPage([595, 842]);
      p3.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [72, 400, 472, 600], T: str('John Smith'), QuadPoints: [72, 600, 472, 600, 72, 400, 472, 400] }))]));
      const input = { name: 'commented.pdf', bytes: await doc.save() };
      const hits = await call(page, url, 'findText', input, 'john smith');
      eq(hits.map((h) => h.pageIndex), [0, 1, 2], 'pages');
      const mark = hits[2].box;
      assert(near(mark.right - mark.left, R.MIN_SIZE, 1e-6) && near(mark.bottom - mark.top, R.MIN_SIZE, 1e-6), 'a small box at the highlight');
      // The note's box covers the note.
      const note = hits[1].rect;
      assert(note.x <= 500.01 && note.y <= 700.01 && note.x + note.width >= 519.99 && note.y + note.height >= 719.99, `the note is covered: ${JSON.stringify(note)}`);
      const result = await call(page, url, 'redactPdf', input, hits);
      assert(!leaksOf(await everything(result.bytes), 'smith').length, 'Smith is gone');
    });

    await test('find text finds link addresses and hidden field values', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const p1 = doc.addPage([595, 842]);
      write(p1, 0, helv, 'Email me', 72, 700);
      p1.node.set(PDFName.of('Annots'), ctx.obj([
        ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 695, 152, 715], A: { S: 'URI', URI: str('mailto:john.smith@example.org') } })),
        // A name with a space is in a web address only as an escape.
        ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 650, 152, 670], A: { S: 'URI', URI: str('https://example.org/team/Ana%20Silva') } })),
      ]));
      const p2 = doc.addPage([595, 842]);
      const contact = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: str('contact'), V: str('John Smith'), Rect: [72, 600, 272, 620], F: 2, P: p2.ref }));
      const office = ctx.register(ctx.obj({
        Type: 'Annot', Subtype: 'Widget', FT: 'Ch', Ff: 131072, T: str('office'), Opt: [[str('a1'), str('Ana Silva')], [str('b2'), str('Bo Chen')]],
        V: str('b2'), Rect: [72, 500, 272, 520], F: 2, P: p2.ref,
      }));
      p2.node.set(PDFName.of('Annots'), ctx.obj([contact, office]));
      const former = ctx.register(ctx.obj({ FT: 'Tx', T: str('former'), V: str('Ana Silva') }));
      doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [contact, office, former] }));
      const input = { name: 'addresses.pdf', bytes: await doc.save() };
      const smith = await call(page, url, 'findText', input, 'smith');
      eq(smith.map((h) => h.pageIndex), [0, 1], 'smith pages');
      for (const h of smith) assert(near(h.box.right - h.box.left, R.MIN_SIZE, 1e-6), 'small boxes');
      const silva = await call(page, url, 'findText', input, 'ana silva');
      // The field on no page gets no box: Redact takes it out, told what was looked for.
      eq(silva.map((h) => h.pageIndex), [0, 1], 'ana silva pages');
      const result = await call(page, url, 'redactPdf', input, [...smith, ...silva], { searched: ['smith', 'ana silva'] });
      const all = await everything(result.bytes);
      assert(!leaksOf(all, 'smith').length && !leaksOf(all, 'silva').length, `gone: ${[...leaksOf(all, 'smith'), ...leaksOf(all, 'silva')]}`);
    });

    await test('letter-spaced words, hyphen breaks, several fonts, ligatures and fake bold are found', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const times = await doc.embedFont(StandardFonts.TimesRoman);
      const courier = await doc.embedFont(StandardFonts.Courier);
      const liberation = await doc.embedFont(await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)), { subset: true });
      const p = doc.addPage([595, 842]);
      // A heading in spaced capitals, set with character spacing.
      p.pushOperators(setCharacterSpacing(6));
      p.drawText('JANE DOE', { x: 72, y: 760, size: 18, font: times });
      p.pushOperators(setCharacterSpacing(0));
      p.drawText('Write to jane.smith-', { x: 72, y: 700, size: 12, font: courier });
      p.drawText('jones@example.com today.', { x: 72, y: 686, size: 12, font: courier });
      p.drawText('Wałęsa met Łódź officials', { x: 72, y: 640, size: 12, font: liberation });
      p.drawText('The confidential file', { x: 72, y: 600, size: 12, font: times });
      // Bold made by drawing the words twice, a hair apart, as some PDF makers do.
      p.drawText('Fake Bold Name', { x: 72, y: 560, size: 12, font: times });
      p.drawText('Fake Bold Name', { x: 72.3, y: 560, size: 12, font: times });
      const input = { name: 'fonts.pdf', bytes: await doc.save() };
      const texts = await call(page, url, 'readPageTexts', input);
      const jane = await call(page, url, 'findText', input, 'Jane Doe');
      eq(jane.length, 1, `letter-spaced Jane Doe in "${texts[0]}"`);
      const address = await call(page, url, 'findText', input, 'jane.smith-jones@example.com');
      eq(address.map((f) => f.match), [0, 0], 'the address across the hyphen break, one box a line');
      eq((await call(page, url, 'findText', input, 'walesa')).length, 1, 'Walesa in an embedded font');
      eq((await call(page, url, 'findText', input, 'LODZ OFFICIALS')).length, 1, 'Łódź officials');
      eq((await call(page, url, 'findText', input, 'confidential')).length, 1, 'confidential');
      eq((await call(page, url, 'findText', input, 'bold name')).length, 1, 'words drawn twice count once');
      // Boxes hug their line: a 12-point line's box is about 20 points tall.
      const line = (await call(page, url, 'findText', input, 'today'))[0].rect;
      assert(line.height > 12 && line.height < 24, `the box is a line tall: ${line.height}`);
      assert(line.y < 686 && line.y + line.height > 686 + 8, 'around the baseline');
    });

    await test('right-to-left text drawn left to right is found as typed', async () => {
      const arial = await readFile('C:/Windows/Fonts/arial.ttf').catch(() => null);
      if (!arial) {
        console.log('    (skipped: no font with Hebrew letters)');
        return;
      }
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const font = await doc.embedFont(arial, { subset: true });
      const p = doc.addPage([595, 842]);
      // As PDF makers draw it: each word's last letter first, and the second word left of the first.
      let x = 72;
      for (const word of ['עולם', 'שלום']) {
        for (const c of [...word].reverse()) {
          p.drawText(c, { x, y: 700, size: 20, font });
          x += font.widthOfTextAtSize(c, 20);
        }
        x += 12;
      }
      const end = x - 12;
      const hits = await call(page, url, 'findText', { name: 'hebrew.pdf', bytes: await doc.save() }, 'שלום עולם');
      eq(hits.length, 1, 'one box over both words');
      assert(hits[0].rect.x < 73 && hits[0].rect.x + hits[0].rect.width > end - 1, `from the left word to the right one: ${JSON.stringify(hits[0].rect)}`);
    });

    await test('a box hides all of what it is placed over, on a page of no whole size', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const p = doc.addPage([300, 400.9]);
      p.drawRectangle({ x: 100, y: 10, width: 100, height: 20, color: RED });
      const rect = { x: 100, y: 10, width: 100, height: 20 };
      const result = await call(page, url, 'redactPdf', { name: 'fractional.pdf', bytes: await doc.save() }, { 0: [rect] });
      const [w, h] = R.pixelSize(300, 400.9);
      eq((await look(page, url, result.bytes, 0, { exact: [w, h] })).red, 0, 'no red pixels left');
    });

    await test('text pages stay lossless and photos become JPEG', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const text = doc.addPage([595, 842]);
      for (let line = 0; line < 40; line++) text.drawText(`Line ${line} of plain text, the kind most pages have.`, { x: 72, y: 780 - 18 * line, size: 11, font: helv });
      const photo = doc.addPage([595, 842]);
      // Like a photo: smooth colours with fine grain (mulberry32, so it is the same every time).
      let seed = 7;
      const random = () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const grain = (v) => Math.max(0, Math.min(255, Math.round(v + random() * 20 - 10)));
      // As many pixels as the redacted page has, so the grain stays as fine as in a real photo.
      const [pw, ph] = R.pixelSize(595, 842);
      photo.drawImage(await doc.embedPng(png(pw, ph, (x, y) => [grain((x * 255) / pw), grain((y * 255) / ph), grain(128)])), { x: 0, y: 0, width: 595, height: 842 });
      const result = await call(page, url, 'redactPdf', { name: 'photo.pdf', bytes: await doc.save() }, { 0: [{ left: 0.1, top: 0.1, right: 0.3, bottom: 0.12 }], 1: [{ left: 0.1, top: 0.1, right: 0.3, bottom: 0.2 }] });
      const out = await load(result.bytes);
      const [textImage] = imagesOn(out, 0);
      eq(textImage.filter, '/FlateDecode', 'the text page is lossless');
      eq(textImage.colorSpace, '/DeviceGray', 'a black-and-white page is stored in grey');
      assert(textImage.size < 400000, `the text page takes ${textImage.size} bytes`);
      eq(imagesOn(out, 1)[0].filter, '/DCTDecode', 'the photo page is a JPEG');
    });

    await test('protected PDFs are redacted without their password', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      write(doc.addPage([595, 842]), 0, helv, 'A SECRET behind a password', 72, 700);
      doc.encrypt({ userPassword: 'test123', ownerPassword: 'owner456' });
      const bytes = await doc.save();
      let error = null;
      try {
        await call(page, url, 'findText', { name: 'locked.pdf', bytes }, 'secret');
      } catch (e) {
        error = e;
      }
      assert(error?.name === 'PasswordError' && !error.wrong, `a password is asked for: ${error?.message}`);
      error = null;
      try {
        await call(page, url, 'redactPdf', { name: 'locked.pdf', bytes, password: 'nope' }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      } catch (e) {
        error = e;
      }
      assert(error?.name === 'PasswordError' && error.wrong, `a wrong password is told: ${error?.message}`);
      const input = { name: 'locked.pdf', bytes, password: 'test123' };
      const hits = await call(page, url, 'findText', input, 'secret');
      eq(hits.length, 1, 'found behind the password');
      const result = await call(page, url, 'redactPdf', input, hits);
      const out = await load(result.bytes);
      assert(!out.isEncrypted, 'the result has no password');
      assert((await look(page, url, result.bytes, 0)).red === 0, 'no red left');
      // The app's own test PDF with a password.
      const asset = await readFile(join(root, '..', 'pdfer', 'app', 'src', 'androidTest', 'assets', 'protected.pdf')).catch(() => null);
      if (asset) {
        const b = { left: 0, top: 0, right: 1, bottom: 0.5 };
        const r = await call(page, url, 'redactPdf', { name: 'protected.pdf', bytes: new Uint8Array(asset), password: 'test123' }, { 0: [b] });
        assert(!(await load(r.bytes)).isEncrypted, 'protected.pdf has no password after');
        const frames = await call(page, url, 'pageFrames', { bytes: r.bytes });
        const [w, h] = R.pixelSize(frames[0].shownWidth, frames[0].shownHeight);
        assert((await look(page, url, r.bytes, 0, { exact: [w, h], boxes: [b] })).black[0], 'its box is black');
      }
    });

    await test('damaged files fail with a clear message', async () => {
      const junk = new TextEncoder().encode('%PDF-1.7\nthis is not really a PDF at all\n%%EOF');
      for (const [name, args] of [['findText', ['secret']], ['redactPdf', [{ 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] }]]]) {
        let error = null;
        try {
          await call(page, url, name, { name: 'junk.pdf', bytes: junk }, ...args);
        } catch (e) {
          error = e;
        }
        assert(error?.name === 'UserError' && ['redact_find_failed', 'pdf_import_failed'].includes(error.key), `${name}: ${error?.message}`);
      }
      // Files without pages to speak of: no catalog, a page tree without /Kids. A UserError, never
      // a TypeError or a stack overflow.
      const handMade = (objects) => {
        let text = '%PDF-1.4\n';
        for (const [n, source] of Object.entries(objects)) text += `${n} 0 obj\n${source}\nendobj\n`;
        return new TextEncoder().encode(`${text}trailer\n<< /Root 1 0 R /Size 20 >>\n%%EOF\n`);
      };
      const shows = (text) => {
        const s = `BT /F1 14 Tf 20 100 Td (${text}) Tj ET`;
        return `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
      };
      const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
      const leaf = (parent, contents, size = '0 0 200 300') => `<< /Type /Page${parent ? ` /Parent ${parent} 0 R` : ''} /MediaBox [${size}] /Contents ${contents} 0 R /Resources << /Font << /F1 8 0 R >> >> >>`;
      const broken = {
        'no catalog': new TextEncoder().encode('%PDF-1.4 nothing else'),
        'no /Kids': handMade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Count 1 >>' }),
      };
      // Page trees pdf-lib reads otherwise than viewers do, which the app mends when it opens a PDF
      // (PdfToolsEngine.inspect): a tree that loops, a lone page in the tree's place, a page
      // without its type, a tree that miscounts. Redacted like any other, the pages as shown.
      const mended = {
        'a looping page tree': [1, handMade({
          1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
          3: leaf(2, 9), 4: '<< /Type /Pages /Parent 2 0 R /Kids [2 0 R] /Count 1 >>', 8: font, 9: shows('SECRET loop'),
        })],
        'a lone page': [1, handMade({ 1: '<< /Type /Catalog /Pages 3 0 R >>', 3: leaf(0, 9, '0 0 200 200'), 8: font, 9: shows('SECRET lone') })],
        'a page without its type': [2, handMade({
          1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
          3: leaf(2, 9).replace('/Type /Page ', ''), 5: leaf(2, 10), 8: font, 9: shows('SECRET untyped'), 10: shows('second page'),
        })],
        'a tree that miscounts': [2, handMade({
          1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 5 >>',
          3: leaf(2, 9), 5: leaf(2, 10), 8: font, 9: shows('SECRET first'), 10: shows('second page'),
        })],
      };
      const b64 = (bytes) => Buffer.from(bytes).toString('base64');
      const outcome = await page.evaluate(async ({ src, pdfdoc, files }) => {
        const engine = await import(src);
        const { openPdf } = await import(pdfdoc);
        const out = {};
        for (const [name, encoded] of Object.entries(files)) {
          const bytes = () => Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
          const said = async (work) => {
            try {
              const result = await work();
              if (Array.isArray(result)) return `${result.length} found`;
              if (result?.bytes) {
                let s = '';
                for (let i = 0; i < result.bytes.length; i += 0x8000) s += String.fromCharCode(...result.bytes.subarray(i, i + 0x8000));
                return { pageCount: result.pageCount, picturedPages: result.picturedPages, b64: btoa(s) };
              }
              return 'done';
            } catch (e) {
              return `${e.name}: ${e.key ?? e.message}`;
            }
          };
          const boxes = { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
          // As the screen gives it (a PdfSource: its view mended) and as a plain FileItem.
          let source = null;
          try {
            source = await openPdf({ name: 'd.pdf', type: 'application/pdf', size: 1, lastModified: 0, bytes: bytes() }, { ask: false });
          } catch {
            // The screen says it is damaged.
          }
          out[name] = {
            redacted: await said(() => engine.redactPdf({ name: 'd.pdf', bytes: bytes() }, boxes)),
            frames: await said(() => engine.pageFrames({ bytes: bytes() })),
            found: await said(() => engine.findText({ bytes: bytes() }, 'secret')),
            texts: await engine.readPageTexts({ bytes: bytes() }).catch((e) => `${e.name}: ${e.key ?? e.message}`),
            fromSource: source ? await said(() => engine.redactPdf(source, boxes)) : null,
            foundInSource: source ? await said(() => engine.findText(source, 'secret')) : null,
          };
          source?.close();
        }
        return out;
      }, {
        src: new URL(ENGINE, url).href,
        pdfdoc: new URL('app/js/core/pdfdoc.js', url).href,
        files: Object.fromEntries([...Object.entries(broken), ...Object.entries(mended).map(([k, [, v]]) => [k, v])].map(([k, v]) => [k, b64(v)])),
      });
      for (const name of Object.keys(broken)) {
        const { redacted, frames, found, fromSource } = outcome[name];
        eq(redacted, 'UserError: pdf_import_failed', `${name}: Redact says the PDF is damaged`);
        assert(fromSource === null || fromSource === 'UserError: pdf_import_failed', `${name}: from the screen too: ${fromSource}`);
        assert(/^UserError: pdf_import_failed$|^\d+ found$/.test(frames), `${name}: page frames: ${frames}`);
        assert(/^UserError: redact_find_failed$|^0 found$/.test(found), `${name}: Find text: ${found}`);
      }
      for (const [name, [pages]] of Object.entries(mended)) {
        const { redacted, frames, found, texts, fromSource, foundInSource } = outcome[name];
        eq(frames, `${pages} found`, `${name}: its pages as viewers show them`);
        eq(found, '1 found', `${name}: Find text finds the word once`);
        eq(foundInSource, '1 found', `${name}: also from the screen's PdfSource`);
        eq(texts.length, pages, `${name}: each page's text`);
        assert(/secret/i.test(texts[0]), `${name}: page 1 says SECRET: ${texts[0]}`);
        for (const [how, result] of [['as a FileItem', redacted], ['from the screen', fromSource]]) {
          assert(typeof result === 'object' && result, `${name} ${how}: redacted, not ${result}`);
          eq([result.pageCount, result.picturedPages], [pages, [0]], `${name} ${how}: every page kept, page 1 a picture`);
          const bytes = Buffer.from(result.b64, 'base64');
          assert(!leaksOf(await everything(bytes), 'secret').length, `${name} ${how}: SECRET is gone from the file`);
          const doc = await load(bytes);
          eq(doc.getPageCount(), pages, `${name} ${how}: a sound page tree`);
          if (pages > 1) assert((await look(page, url, bytes, 1)).text.includes('second page'), `${name} ${how}: page 2 stays as it was`);
        }
      }
    });

    await test('Usugami\'s own mark: searched and drawn as the preview shows the PDF, without it', async () => {
      // A PDF Usugami made before, with its mark, opened as the screen opens it. The app finds and
      // draws from its view, without the mark (PdfToolsEngine.previewView), and the new PDF gets
      // the mark the setting asks for once it is made, so an old one isn't kept in the pictures.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage([595, 842]).drawText('Top SECRET words here', { x: 72, y: 700, size: 18, font: helv });
      doc.addPage([595, 842]).drawText('Second page public', { x: 72, y: 700, size: 18, font: helv });
      const r = await page.evaluate(async ({ b64, app }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const { markPdf } = await import(app + 'js/engine/page-mark.js');
        const { openPdf } = await import(app + 'js/core/pdfdoc.js');
        const { openPdfJs } = await import(app + 'js/lib/pdfjs.js');
        const E = await import(app + 'js/engine/redact.js');
        const marked = await markPdf(bytes, { size: 100, opacity: 100 });
        /** Dark pixels in the bottom-right corner (where the mark is) of page `index` drawn at 1 px a point. */
        const corner = async (pdfBytes, index) => {
          const pdf = await openPdfJs(pdfBytes);
          try {
            const pg = await pdf.getPage(index + 1);
            const vp = pg.getViewport({ scale: 1 });
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(vp.width);
            canvas.height = Math.round(vp.height);
            const cx = canvas.getContext('2d');
            await pg.render({ canvasContext: cx, canvas, viewport: vp, background: '#ffffff' }).promise;
            const d = cx.getImageData(Math.floor(canvas.width * 0.6), Math.floor(canvas.height * 0.9), Math.floor(canvas.width * 0.4), Math.floor(canvas.height * 0.1)).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i] < 128 && d[i + 1] < 128 && d[i + 2] < 128) n++;
            return n;
          } finally {
            await pdf.loadingTask.destroy();
          }
        };
        const item = { name: 'marked.pdf', type: 'application/pdf', size: marked.length, lastModified: 0, bytes: marked };
        const source = await openPdf(item, { ask: false });
        const boxes = [{ pageIndex: 0, box: { page: 0, left: 0.1, top: 0.15, right: 0.5, bottom: 0.2 } }];
        try {
          const out = await E.redactPdf(source, boxes);
          const plain = await E.redactPdf(item, boxes);
          return {
            hasView: source.hasView,
            markedCorner: await corner(marked, 0),
            foundMark: (await E.findText(source, 'usugami')).length,
            foundMarkPlain: (await E.findText(item, 'usugami')).length,
            foundText: (await E.findText(source, 'secret')).length,
            texts: await E.readPageTexts(item),
            redactedCorner: await corner(out.bytes, 0),
            keptCorner: await corner(out.bytes, 1),
            plainCorner: await corner(plain.bytes, 0),
          };
        } finally {
          source.close();
        }
      }, { b64: Buffer.from(await doc.save()).toString('base64'), app: new URL('app/', url).href });
      assert(r.hasView, 'the screen shows a view without the mark');
      assert(r.markedCorner > 100, `the mark is there to begin with: ${r.markedCorner}`);
      eq([r.foundMark, r.foundMarkPlain, r.foundText], [0, 0, 1], 'the mark isn\'t found; the page\'s own words are');
      assert(r.texts.every((t) => !/usugami/i.test(t)), `the text read has no mark: ${JSON.stringify(r.texts)}`);
      eq([r.redactedCorner, r.keptCorner, r.plainCorner], [0, 0, 0], 'no old mark in the redacted picture, on the page kept, or from a FileItem');
    });

    await test('a change of font or size starts the letter widths again (PDFTextStripper)', async () => {
      // 'INVOICE' in 40 pt bold, then 'No 4521' in 9 pt with no space between them, 1.5 to 4 points
      // after. PDFBox reads a word break where the gap is wider than 0.3 of the small letters'
      // own average width (1.95 pt): in all but the first row.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const bold = await doc.embedFont(StandardFonts.HelveticaBold);
      const regular = await doc.embedFont(StandardFonts.Helvetica);
      const p = doc.addPage([595, 842]);
      const gaps = [1.5, 2.2, 2.6, 3.0, 4.0];
      gaps.forEach((gap, i) => {
        const y = 760 - 60 * i;
        p.drawText('INVOICE', { x: 40, y, size: 40, font: bold });
        // pdf.js's width of INVOICE at 40 pt.
        p.drawText('No 4521', { x: 40 + 164.48 + gap, y, size: 9, font: regular });
      });
      const input = { name: 'invoice.pdf', bytes: await doc.save() };
      const [text] = await call(page, url, 'readPageTexts', input);
      eq(text, 'INVOICENo 4521 INVOICE No 4521 INVOICE No 4521 INVOICE No 4521 INVOICE No 4521', 'words told apart after the size changes');
      const found = await call(page, url, 'findText', input, 'invoice no');
      eq(new Set(found.map((f) => f.match)).size, 4, 'four of five rows found');
      eq(found.map((f) => Math.round(f.rect.y)).sort((a, b) => b - a).filter((y, i, all) => all.indexOf(y) === i).length, 4, 'one row each');
      assert(found.every((f) => f.rect.y < 760 - 30), 'not the first row');
    });

    await test('previews let pdf.js free the page once drawn', async () => {
      // A large scan on each page: pdf.js keeps a drawn page's decoded images until the page is
      // cleaned up, which a phone scrolling through a scan can't afford.
      const r = await page.evaluate(async ({ src, app }) => {
        const { renderPreview } = await import(src);
        const { openPdfJs } = await import(app + 'js/lib/pdfjs.js');
        const { PDFDocument } = await import(app + 'js/lib/pdf-lib.js');
        const canvas = document.createElement('canvas');
        canvas.width = 1200;
        canvas.height = 1700;
        const cx = canvas.getContext('2d');
        cx.fillStyle = '#c8b4a0';
        cx.fillRect(0, 0, 1200, 1700);
        cx.fillStyle = '#202020';
        for (let y = 40; y < 1700; y += 60) cx.fillRect(80, y, 1000, 20);
        const jpeg = new Uint8Array(await (await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.8))).arrayBuffer());
        const doc = await PDFDocument.create();
        const image = await doc.embedJpg(jpeg);
        for (let i = 0; i < 3; i++) doc.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
        const pdf = await openPdfJs(await doc.save());
        try {
          const kept = [];
          for (let i = 0; i < 3; i++) {
            const shown = await renderPreview(pdf, i, 200, { pixelRatio: 1 });
            const pg = await pdf.getPage(i + 1);
            kept.push({ states: pg._intentStates.size, images: [...pg.objs].filter(([, data]) => data?.bitmap || data?.data).length, drawn: shown.width });
          }
          return kept;
        } finally {
          await pdf.loadingTask.destroy();
        }
      }, { src: new URL(ENGINE, url).href, app: new URL('app/', url).href });
      for (const [i, k] of r.entries()) eq([k.states, k.images, k.drawn], [0, 0, 200], `page ${i + 1}: nothing kept once drawn`);
    });

    await test('cancelling stops the work', async () => {
      const outcome = await page.evaluate(async ({ src, b64 }) => {
        const { redactPdf, findText } = await import(src);
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const results = [];
        for (const stopAt of [1, 2, 3]) {
          const controller = new AbortController();
          let calls = 0;
          try {
            await redactPdf({ name: 'c.pdf', bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.5, bottom: 0.2 }], 1: [{ left: 0.1, top: 0.1, right: 0.5, bottom: 0.2 }] }, {
              signal: controller.signal,
              onProgress: () => { if (++calls === stopAt) controller.abort(); },
            });
            results.push('finished');
          } catch (e) {
            results.push(e.name);
          }
        }
        const controller = new AbortController();
        controller.abort();
        try {
          await findText({ bytes }, 'secret', { signal: controller.signal });
          results.push('finished');
        } catch (e) {
          results.push(e.name);
        }
        // It still works afterwards.
        const after = await redactPdf({ name: 'c.pdf', bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.5, bottom: 0.2 }] });
        results.push(after.pageCount);
        return results;
      }, { src: new URL(ENGINE, url).href, b64: Buffer.from(secretBytes).toString('base64') });
      eq(outcome, ['CancelledError', 'CancelledError', 'CancelledError', 'CancelledError', 4], 'cancelled each time');
    });

    await test('adding found boxes skips those already there', async () => {
      const hits = await call(page, url, 'findText', source, 'secret');
      const first = await call(page, url, 'addFound', [], hits);
      eq([first.added, first.matches, first.pages], [5, 5, [0, 1, 3]], 'first search');
      const again = await call(page, url, 'addFound', first.boxes, hits);
      eq([again.added, again.boxes.length], [0, 5], 'searched again');
      const many = await call(page, url, 'addFound', Array.from({ length: R.MAX_BOXES }, (_, i) => R.makeBox(0, 0, 0, 0.01, 0.01 + i * 1e-4)), hits);
      assert(many.tooMany && many.added === 0, 'too many');
    });

    await test('Type 3 fonts, invisible text and vertical writing are found', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      // A Type 3 font whose letters a, b and c are each a block 500 units wide.
      const block = ctx.register(ctx.stream('500 0 0 0 500 700 d1 0 0 500 700 re f'));
      const type3 = ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 500, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        CharProcs: { a: block, b: block, c: block }, Encoding: { Type: 'Encoding', Differences: [97, 'a', 'b', 'c'] },
        FirstChar: 97, LastChar: 99, Widths: [500, 500, 500], Resources: {},
      }));
      // Letters stacked down the page: an embedded font written top to bottom (Identity-V).
      const liberation = await doc.embedFont(await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)));
      const p = doc.addPage([595, 842]);
      p.node.set(PDFName.of('Resources'), ctx.obj({ Font: { T3: type3, F1: helv.ref } }));
      p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream('BT /T3 20 Tf 72 700 Td (abcab) Tj ET BT 3 Tr /F1 12 Tf 72 600 Td (HIDDEN OCR TEXT) Tj ET')));
      p.drawText('VERTICAL', { x: 400, y: 700, size: 12, font: liberation });
      await doc.flush();
      ctx.lookup(liberation.ref).set(PDFName.of('Encoding'), PDFName.of('IdentityV'.replace('V', '-V')));
      const input = { name: 'fonts3.pdf', bytes: await doc.save() };
      const type3Hits = await call(page, url, 'findText', input, 'bca');
      eq(type3Hits.length, 1, 'Type 3 text');
      const r = type3Hits[0].rect;
      // b, c and a are blocks from 82 to 112 points, 0 to 14 points above the baseline.
      assert(r.x < 82 && r.x > 75 && r.x + r.width > 112 && r.x + r.width < 119, `along the glyphs: ${JSON.stringify(r)}`);
      assert(r.y < 700 && r.y + r.height > 714, `around the glyphs: ${JSON.stringify(r)}`);
      eq((await call(page, url, 'findText', input, 'ocr text')).length, 1, 'invisible text, as OCR layers are');
      const vertical = await call(page, url, 'findText', input, 'tic');
      eq(vertical.length, 1, 'vertical text');
      const v = vertical[0].rect;
      assert(v.height > v.width * 1.5, `a box down the page: ${JSON.stringify(v)}`);
      assert(v.x < 400 && v.x + v.width > 400 && v.y + v.height < 700, `below where it starts: ${JSON.stringify(v)}`);
    });

    await test('forms that draw themselves and damaged content do not stop redaction', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const loopRef = ctx.nextRef();
      ctx.assign(loopRef, ctx.stream('q 0.5 0 0 0.5 10 10 cm /Me Do Q BT /F1 12 Tf 5 5 Td (SECRET loop) Tj ET', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200], Resources: { XObject: { Me: loopRef }, Font: { F1: helv.ref } },
      }));
      const resources = ctx.register(ctx.obj({ XObject: { Loop: loopRef }, Font: { F1: helv.ref } }));
      const p1 = doc.addPage([400, 400]);
      p1.node.set(PDFName.of('Resources'), resources);
      p1.node.set(PDFName.of('Contents'), ctx.register(ctx.stream('q 1 0 0 1 50 50 cm /Loop Do Q')));
      const p2 = doc.addPage([400, 400]);
      // A page that can't be read keeps all its resources list (it might draw any), so it has its own.
      p2.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: helv.ref } }));
      // Content that isn't deflated as it says: it can't be read.
      p2.node.set(PDFName.of('Contents'), ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'FlateDecode' }), new TextEncoder().encode('not deflated at all ) ] >> {'))));
      const p3 = doc.addPage([400, 400]);
      p3.node.set(PDFName.of('Contents'), ctx.register(ctx.stream('BT /F1 12 Tf 10 10 Td (Stays) ) ] } { Tj ET <<>> [ (unclosed')));
      p3.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: helv.ref } }));
      const input = { name: 'loops.pdf', bytes: await doc.save() };
      const hits = await call(page, url, 'findText', input, 'secret');
      assert(hits.length >= 1 && hits.every((h) => h.pageIndex === 0), `found on page 1: ${hits.length}`);
      const result = await call(page, url, 'redactPdf', input, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      eq(result.pageCount, 3, 'all pages kept');
      eq(result.picturedPages, [0], 'only page 1 is a picture');
      assert(!leaksOf(await everything(result.bytes), 'secret loop').length, 'the form is emptied');
    });

    await test('frames and previews for the screen', async () => {
      const frames = await call(page, url, 'pageFrames', source);
      eq(frames.map((f) => [Math.round(f.shownWidth), Math.round(f.shownHeight), f.rotation]), [[595, 842, 0], [842, 595, 90], [595, 842, 0], [395, 642, 0]], 'frames');
      const preview = await page.evaluate(async ({ src, pdfjs, b64 }) => {
        const { renderPreview } = await import(src);
        const { openPdfJs } = await import(pdfjs);
        const pdf = await openPdfJs(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
        const canvas = await renderPreview(pdf, 1, 300, { pixelRatio: 2 });
        // The note on page 1 (an annotation) and the field's value are drawn in the preview too.
        const first = await renderPreview(pdf, 0, 595, { pixelRatio: 1 });
        const data = first.getContext('2d').getImageData(440, 842 - 130, 1, 1).data;
        await pdf.loadingTask.destroy();
        return { tag: canvas.tagName, width: canvas.width, height: canvas.height, css: canvas.style.width, frame: canvas.frame, green: Array.from(data) };
      }, { src: new URL(ENGINE, url).href, pdfjs: new URL('app/js/lib/pdfjs.js', url).href, b64: Buffer.from(secretBytes).toString('base64') });
      eq([preview.tag, preview.width, preview.height, preview.css], ['CANVAS', 600, Math.round((600 * 595.28) / 841.89), '300px'], 'a turned page drawn sideways');
      eq(preview.frame.rotation, 90, 'with its frame');
      assert(preview.green[1] > 120 && preview.green[0] < 60, `annotations are drawn: ${preview.green}`);
    });

    // ---- Chinese, Japanese and Korean (the app's CjkTextDeviceTest), with fonts that have a
    // made-up name, no font file and no ToUnicode map ----

    await test('find text reads CJK fonts that have no ToUnicode map', async () => {
      // As TCPDF, FPDF, iText and older Acrobat and Distiller write them, one line in each: the
      // encodings of Japanese, Simplified and Traditional Chinese and Korean, a Unicode one,
      // Identity-H with a CJK collection, and a TrueType font.
      const lines = [
        [['90ms-RKSJ-H', 'Japan1', 2], '938C8B9E9373'], // 東京都
        [['GBKp-EUC-H', 'GB1', 2], 'B1B1BEA9CAD0'], // 北京市
        [['ETen-B5-H', 'CNS1', 0], 'A578A55FA5AB'], // 台北市
        [['KSCms-UHC-H', 'Korea1', 1], 'BCADBFEFBDC3'], // 서울시
        [['UniGB-UTF16-H', 'GB1', 5], '53174EAC5E02'], // 北京市
        [['Identity-H', 'Japan1', 6], '0C6606980C4E'], // 東京都, as Adobe-Japan1 CIDs
        [['90msp-RKSJ-H', 'Japan1', 2, { subtype: 'CIDFontType2' }], '938C8B9E9373'], // 東京都
      ];
      const baseline = (line) => 700 - 40 * line;
      const doc = await PDFDocument.create({ updateMetadata: false });
      const fonts = Object.fromEntries(lines.map(([font], i) => [`C${i + 1}`, cjkFont(doc, ...font)]));
      rawPage(doc, fonts, lines.map(([, hex], i) => cjkLine(`C${i + 1}`, 72, baseline(i), hex)).join(''));
      const bytes = await doc.save();
      for (const [query, expected] of [['東京都', [0, 5, 6]], ['北京市', [1, 4]], ['台北市', [2]], ['서울시', [3]]]) {
        const search = await call(page, url, 'searchText', { bytes }, query);
        eq(search.unread, [], `${query}: no page left unread`);
        const matches = matchesOf(search);
        assert(matches.every((m) => m.length === 1), `${query}: one box for each match`);
        const boxes = matches.map((m) => m[0]).sort((a, b) => a.top - b.top);
        eq(boxes.length, expected.length, `${query}: found on lines ${expected.map((l) => l + 1)}`);
        boxes.forEach((b, k) => assertCovers(`${query} on line ${expected[k] + 1}`, b, 72, 132, baseline(expected[k])));
      }
      eq(await call(page, url, 'readPageTexts', { bytes }), ['東京都 北京市 台北市 서울시 北京市 東京都 東京都'.normalize('NFKD')], 'the page as read');
      // A font whose encoding is a CMap of the PDF's own that builds on a named one (usecmap), as
      // some PDFs carry them, beside the same font with the named one.
      const built = await PDFDocument.create({ updateMetadata: false });
      const own = cjkFont(built, 'UniJIS-UTF16-H', 'Japan1', 6);
      const cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/UniJIS-UTF16-H usecmap\n' +
        '/CMapName /Usugami-Test-H def\n/CMapType 1 def\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
      built.context.lookup(own).set(PDFName.of('Encoding'), built.context.register(built.context.stream(cmap, { Type: 'CMap' })));
      rawPage(built, { C1: own, C2: cjkFont(built, '90ms-RKSJ-H', 'Japan1', 2) }, cjkLine('C1', 72, 700, '67714EAC90FD') + cjkLine('C2', 72, 660, '938C8B9E9373'));
      const usecmap = await call(page, url, 'searchText', { bytes: await built.save() }, '東京都');
      eq(usecmap.unread, [], 'a CMap of its own: no page left unread');
      eq(matchesOf(usecmap).map((m) => m.length), [1, 1], 'a CMap of its own: found, and beside it');
      assertCovers('東京都 in a CMap of its own', matchesOf(usecmap)[0][0], 72, 132, 700);
      // Latin letters and digits in those encodings (a byte each), after the ideographs, as such
      // PDFs give a year, a name or a number: read as the app reads them, through the CJK tables.
      const latin = [
        [['90ms-RKSJ-H', 'Japan1', 2], `938C8B9E${hexOf('2024 Tokyo')}`], // 東京2024 Tokyo
        [['GBK-EUC-H', 'GB1', 2], `B1B1BEA9${hexOf('Beijing 100')}`], // 北京Beijing 100
        [['ETen-B5-H', 'CNS1', 0], `A578A55F${hexOf('Taipei')}`], // 台北Taipei
        [['KSCms-UHC-H', 'Korea1', 1], `BCADBFEF${hexOf('Seoul 02')}`], // 서울Seoul 02
        [['EUC-H', 'Japan1', 1], `C5ECB5FE${hexOf('ABC')}`], // 東京ABC
        [['90msp-RKSJ-H', 'Japan1', 2, { subtype: 'CIDFontType2' }], hexOf('Invoice 123')], // Latin alone, as TCPDF writes it
      ];
      const ascii = await PDFDocument.create({ updateMetadata: false });
      rawPage(ascii, Object.fromEntries(latin.map(([font], i) => [`C${i + 1}`, cjkFont(ascii, ...font)])), latin.map(([, hex], i) => cjkLine(`C${i + 1}`, 72, baseline(i), hex)).join(''));
      const asciiBytes = await ascii.save();
      eq(await call(page, url, 'readPageTexts', { bytes: asciiBytes }), ['東京2024 Tokyo 北京Beijing 100 台北Taipei 서울Seoul 02 東京ABC Invoice 123'.normalize('NFKD')], 'Latin letters and digits, as the app reads them');
      // Each glyph of the test fonts is 20 points wide.
      for (const [query, line, x0, x1] of [['2024', 0, 112, 192], ['tokyo', 0, 212, 312], ['東京2024', 0, 72, 192], ['beijing 100', 1, 112, 332],
        ['taipei', 2, 112, 232], ['seoul 02', 3, 112, 272], ['abc', 4, 112, 172], ['invoice 123', 5, 72, 292]]) {
        const search = await call(page, url, 'searchText', { bytes: asciiBytes }, query);
        eq(search.unread, [], `${query}: no page left unread`);
        const matches = matchesOf(search);
        eq(matches.map((m) => m.length), [1], `${query}: one match, one box`);
        assertCovers(query, matches[0][0], x0, x1, baseline(line));
      }
      // The app's own check (CjkTextDeviceTest.formsSetInCjkFontsAreJoinedAndFlattenedAsTheyAre):
      // form fields set in a 90ms-RKSJ-H TrueType font and a UniJIS-UTF16-H one, their values set
      // and no look made for them (NeedAppearances), as some apps fill forms. Viewers draw the
      // values, and Find text finds them where they are drawn.
      const form = await PDFDocument.create({ updateMetadata: false });
      const formPage = form.addPage(A4);
      const formFonts = { Mincho: cjkFont(form, '90ms-RKSJ-H', 'Japan1', 2, { subtype: 'CIDFontType2' }), Kozuka: cjkFont(form, 'UniJIS-UTF16-H', 'Japan1', 6) };
      const widgets = [['a', '/Mincho 12 Tf 0 g', '123'], ['b', '/Kozuka 12 Tf 0 g', '456']].map(([name, da, value], i) => form.context.register(form.context.obj({
        Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: str(name), DA: str(da), V: str(value), Rect: [72, 700 - 60 * i, 322, 724 - 60 * i], F: 4, P: formPage.ref,
      })));
      formPage.node.set(PDFName.of('Annots'), form.context.obj(widgets));
      form.catalog.set(PDFName.of('AcroForm'), form.context.obj({ Fields: widgets, NeedAppearances: true, DR: { Font: formFonts } }));
      const formBytes = await form.save();
      eq(await call(page, url, 'readPageTexts', { bytes: formBytes }), ['123 456'], 'the values as they are drawn');
      for (const [query, i] of [['123', 0], ['456', 1]]) {
        const search = await call(page, url, 'searchText', { bytes: formBytes }, query);
        eq([search.found.map((f) => f.pageIndex), search.unread], [[0], []], `${query}: found on page 1, which is read`);
        const b = search.found[0].box;
        const [left, right, top, bottom] = [b.left * A4[0], b.right * A4[0], (1 - b.top) * A4[1], (1 - b.bottom) * A4[1]];
        assert(left >= 68 && right <= 326 && bottom >= 696 - 60 * i && top <= 728 - 60 * i && right - left >= 30, `${query} is boxed where its field shows it: ${[left, right, bottom, top].map((v) => v.toFixed(1))}`);
      }
    });

    await test('find text reads codes a ToUnicode map leaves out through the CJK tables', async () => {
      // Japan1 CIDs (Identity-H) for 東京都, with a ToUnicode map that gives only 東: the app reads
      // the others through Adobe-Japan1's table, where pdf.js reads their codes.
      const doc = await PDFDocument.create({ updateMetadata: false });
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Japan1', 6, { toUnicode: toUnicodeMap([['0C66', '6771']]) }) }, cjkLine('C1', 72, 600, '0C6606980C4E'));
      // A deliberate difference: a ToUnicode map with no mappings, which the app (PDFBox) takes for
      // an identity one, reading each code as the character with it (౦ژ౎, nothing like the page),
      // and pdf.js for none, reading the codes through the table: the text as shown is found here.
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Japan1', 6, { toUnicode: emptyToUnicode('Adobe-Identity-UCS') }) }, cjkLine('C1', 72, 600, '0C6606980C4E'));
      // The same codes in a font of no CJK collection, the map giving 東 only: nothing reads the others.
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Identity', 0, { toUnicode: toUnicodeMap([['0C66', '6771']]) }) }, cjkLine('C1', 72, 600, '0C6606980C4E'));
      const bytes = await doc.save();
      eq(await call(page, url, 'readPageTexts', { bytes }), ['東京都', '東京都', '東'], 'what each page reads as');
      for (const query of ['東京都', '京都']) {
        const search = await call(page, url, 'searchText', { bytes }, query);
        eq([search.found.map((f) => f.pageIndex), search.unread], [[0, 1], [2]], `${query}: found where the tables read it, the page they can't read listed`);
        const at = query === '東京都' ? 72 : 92;
        assertCovers(query, search.found[0].box, at, 132, 600);
      }
    });

    await test('find text matches CJK as it is written', async () => {
      // Words wrapped onto the next line at any character, a name with a space in it, full-width
      // and half-width letters, and a Korean word wrapped inside it.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const fonts = { C1: cjkFont(doc, '90ms-RKSJ-H', 'Japan1', 2), C2: cjkFont(doc, 'KSCms-UHC-H', 'Korea1', 1) };
      rawPage(doc, fonts, cjkLine('C1', 72, 700, '938C8B9E') + // 東京, wrapped…
        cjkLine('C1', 72, 670, '9373') + // …都 on the next line
        cjkLine('C1', 72, 620, '8E529363814091BE9859') + // 山田　太郎, with an ideographic space
        cjkLine('C1', 72, 570, '826082618262') + // ＡＢＣ
        cjkLine('C1', 72, 520, 'B6DE') + // ｶﾞ, half-width: two glyphs
        cjkLine('C2', 72, 450, 'BCADBFEF') + // 서울, wrapped…
        cjkLine('C2', 72, 420, 'BDC3')); // …시
      const bytes = await doc.save();
      const found = async (query) => {
        const search = await call(page, url, 'searchText', { bytes }, query);
        eq(search.unread, [], `${query}: no page left unread`);
        const matches = matchesOf(search);
        eq(matches.length, 1, `${query}: one match`);
        return matches[0];
      };
      const tokyo = await found('東京都');
      eq(tokyo.length, 2, '東京都: a box on each line');
      assertCovers('東京', tokyo[0], 72, 112, 700);
      assertCovers('都', tokyo[1], 72, 92, 670);
      for (const query of ['山田太郎', '山田 太郎', '山田　太郎']) assertCovers(query, (await found(query))[0], 72, 172, 620);
      assertCovers('abc', (await found('abc'))[0], 72, 132, 570);
      assertCovers('ガ', (await found('ガ'))[0], 72, 112, 520);
      assertCovers('ｶﾞ', (await found('ｶﾞ'))[0], 72, 112, 520);
      const seoul = await found('서울시');
      eq(seoul.length, 2, '서울시: a box on each line');
      assertCovers('서울', seoul[0], 72, 112, 450);
      assertCovers('시', seoul[1], 72, 92, 420);
      // A space typed between Korean letters matches the line break between them too.
      eq(matchesOf(await call(page, url, 'searchText', { bytes }, '서울 시')).length, 1, '서울 시');
      // A break beside Japanese is crossed wherever it is, on to the next line's first letter too.
      const matches = async (query) => matchesOf(await call(page, url, 'searchText', { bytes }, query)).map((m) => m.length);
      eq(await matches('都山'), [2], 'a Japanese word wrapped at any character: a box on each line');
      eq(await matches('cガ'), [2], 'beside kana, a break is crossed');
      eq(await matches('abcd'), [], 'nothing more than what is there');
    });

    await test('find text finds writing down the page', async () => {
      // Japanese written down the page in two columns, as a vertical font draws it: a word down a
      // column is found with one box over its cells, digits in a column are part of its word, and
      // a word wrapped into the next column gets a box in each. On a page turned a quarter, the
      // column lies on its side and gets one box along it. Korean down the page with room between
      // two words and no space glyph is found with the space typed and without it.
      const columns = 'BT /V1 20 Tf 500 400 Td <67714EAC90FD00320030003200345E74> Tj ET\n' + // 東京都2024年, down from y 400 at x 490 to 510
        'BT /V1 20 Tf 470 400 Td <6E2F533A> Tj ET\n'; // 港区, down from y 400 at x 460 to 480
      const doc = await PDFDocument.create({ updateMetadata: false });
      const v1 = cjkFont(doc, 'UniJIS-UCS2-V', 'Japan1', 6);
      rawPage(doc, { V1: v1 }, columns);
      rawPage(doc, { V1: v1 }, columns).setRotation(degrees(90));
      // 서울 down from y 400, then 6 points of room (more than a quarter of a letter), then 특별시 down to y 294.
      rawPage(doc, { K1: cjkFont(doc, 'UniKS-UCS2-V', 'Korea1', 1) }, 'BT /K1 20 Tf 500 400 Td <C11CC6B8> Tj ET\nBT /K1 20 Tf 500 354 Td <D2B9BCC4C2DC> Tj ET\n');
      const bytes = await doc.save();
      const [width, height] = A4;
      const upright = async (query) => {
        const search = await call(page, url, 'searchText', { bytes }, query);
        eq(search.unread, [], `${query}: no page left unread`);
        return matchesOf(search).filter((m) => m[0].page === 0);
      };
      // y down from the top of the shown page for a cell from `from` down to `to` (in points, y up).
      const down = (from, to) => [height - from, height - to];
      const tokyo = await upright('東京都');
      eq(tokyo.length, 1, '東京都: one match');
      eq(tokyo[0].length, 1, '東京都: one box');
      assertCoversShown('東京都', tokyo[0][0], width, height, 490, 510, ...down(400, 340));
      assert((tokyo[0][0].right - tokyo[0][0].left) * width <= 30, '東京都 is not wider than its column');
      const withYear = await upright('京都2024');
      eq(withYear.length, 1, '京都2024: one match');
      assertCoversShown('京都2024', withYear[0][0], width, height, 490, 510, ...down(380, 260));
      const minato = await upright('港区');
      eq(minato.length, 1, '港区: one match');
      assertCoversShown('港区', minato[0][0], width, height, 460, 480, ...down(400, 360));
      const wrapped = await upright('年港');
      eq(wrapped.length, 1, '年港: one match');
      eq(wrapped[0].length, 2, '年港: a box in each column');
      assertCoversShown('年', wrapped[0][0], width, height, 490, 510, ...down(260, 240));
      assertCoversShown('港', wrapped[0][1], width, height, 460, 480, ...down(400, 380));
      // Turned a quarter, the page is shown 842 × 595 and the column runs across it, 490 to 510 from the top.
      const turned = matchesOf(await call(page, url, 'searchText', { bytes }, '東京都')).filter((m) => m[0].page === 1);
      eq(turned.length, 1, '東京都 on the turned page: one match');
      assertCoversShown('東京都 turned', turned[0][0], height, width, 340, 400, 490, 510);
      for (const query of ['서울 특별시', '서울특별시']) {
        const search = await call(page, url, 'searchText', { bytes }, query);
        eq(search.unread, [], `${query}: no page left unread`);
        const seoul = matchesOf(search).filter((m) => m[0].page === 2);
        eq(seoul.length, 1, `${query}: one match`);
        assertCoversShown(query, seoul[0][0], width, height, 490, 510, ...down(400, 294));
      }
      eq(await call(page, url, 'readPageTexts', { bytes }), ['東京都2024年 港区', '東京都2024年 港区', '서울 특별시'.normalize('NFKD')], 'each column a line, its letters one word');
    });

    await test('find text tells which pages it could not read', async () => {
      // A page is listed when a glyph on it reads as no letters or when a font on it can't be
      // loaded; what can be read is searched all the same. A big bracket of TeX's maths fonts,
      // which PDFBox and pdf.js read by its name, lists no page; a glyph at a control code that
      // reads as a space, under a name neither knows, does.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const secretName = (p) => p.drawText('SECRET NAME', { x: 72, y: 700, size: 14, font: helv });
      const beijing = cjkLine('C1', 72, 600, '53174EAC5E02'); // 北京市
      const later = cjkLine('C2', 72, 560, '6771'); // 東
      const bracketFont = (code, glyph) => ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type1', BaseFont: 'Usugami-Test-Math', FirstChar: code, LastChar: code, Widths: [500],
        Encoding: { Type: 'Encoding', Differences: [code, PDFName.of(glyph)] },
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'Usugami-Test-Math', Flags: 4, FontBBox: [0, -120, 1000, 880], ItalicAngle: 0, Ascent: 880, Descent: -120, CapHeight: 700, StemV: 80 },
      }));
      // 1: Chinese read.
      rawPage(doc, { C1: cjkFont(doc, 'UniGB-UCS2-H', 'GB1', 2) }, beijing);
      // 2: the same, then a line in a font that names a CMap the app (PDFBox) doesn't have, and pdf.js does.
      rawPage(doc, { C1: cjkFont(doc, 'UniGB-UCS2-H', 'GB1', 2), C2: cjkFont(doc, 'UniJIS2004-UTF16-H', 'Japan1', 6) }, beijing + later);
      // 3: glyphs of a font with no ToUnicode map and a character collection of its own, and SECRET NAME.
      secretName(rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Identity', 0) }, cjkLine('C1', 72, 600, '000100020003')));
      // 4: a Chinese character outside the first plane.
      rawPage(doc, { C1: cjkFont(doc, 'UniJIS-UTF16-H', 'Japan1', 6) }, cjkLine('C1', 72, 600, 'D842DFB7'));
      // 5: a form placed on the page in that font, before SECRET NAME.
      const form = ctx.register(ctx.stream(later, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, ...A4], Resources: { Font: { C2: cjkFont(doc, 'UniJIS2004-UTF16-H', 'Japan1', 6) } } }));
      secretName(rawPage(doc, {}, 'q /Fm Do Q\n', { Fm: form }));
      // 6: a big bracket of a maths font, at code 0.
      rawPage(doc, { M1: bracketFont(0, 'parenleftbig') }, 'BT /M1 20 Tf 72 600 Td <00> Tj ET\n');
      // 7: "fi" of an old TeX font at code 12, a form feed, under a name neither knows.
      rawPage(doc, { M1: bracketFont(12, 'a12') }, 'BT /M1 20 Tf 72 600 Td <0C> Tj ET\n');
      // 8: a composite font with no descendant, which can't be loaded at all, before SECRET NAME.
      const broken = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Usugami-Broken', Encoding: 'Identity-H' }));
      secretName(rawPage(doc, { B1: broken }, cjkLine('B1', 72, 600, '0001')));
      // 9: a font naming a CMap that doesn't exist anywhere.
      rawPage(doc, { C1: cjkFont(doc, 'Usugami-Nowhere-H', 'Japan1', 6) }, beijing);
      // 10: a ToUnicode map that gives one glyph U+FFFD, "no character", and another nothing at all.
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Identity', 0, { toUnicode: toUnicodeMap([['0001', '5317'], ['0002', 'FFFD'], ['0003', '4EAC'], ['0004', '']]) }) }, cjkLine('C1', 72, 600, '000100020003'));
      // 11: one that leaves a code out (a font of no CJK collection, so nothing else reads it).
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Identity', 0, { toUnicode: toUnicodeMap([['0001', '5317'], ['0003', '5E02']]) }) }, cjkLine('C1', 72, 600, '000100020003'));
      // 12: one that maps a glyph to no letters, read as nothing: the page counts as read.
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Identity', 0, { toUnicode: toUnicodeMap([['0001', '5317'], ['0002', ''], ['0003', '4EAC'], ['0004', '5E02']]) }) }, cjkLine('C1', 72, 600, '0001000200030004'));
      const bytes = await doc.save();
      const texts = await call(page, url, 'readPageTexts', { bytes });
      // pdf.js has the UniJIS2004 CMaps and names 𠮷 from its CJK table, where the app's PDFBox
      // doesn't: pages 2, 4 and 5 are read here, and listed in the app.
      // On page 11 the glyph left out leaves room between the other two, as in the app.
      eq(texts, ['北京市', '北京市 東', 'SECRET NAME', '𠮷', '東 SECRET NAME', '(', '', 'SECRET NAME', '', '北\u{FFFD}京', '北 市', '北京市'], 'what each page reads as');
      const unreadPages = [2, 6, 7, 8, 9, 10];
      const chinese = await call(page, url, 'searchText', { bytes }, '北京市');
      eq(chinese.found.map((f) => f.pageIndex), [0, 1, 11], 'Found on the pages read, and where a glyph that reads as no letters is left out');
      eq(chinese.unread, unreadPages, 'the pages listed');
      const secret = await call(page, url, 'searchText', { bytes }, 'secret name');
      eq(secret.found.map((f) => f.pageIndex), [2, 4, 7], 'Found on pages with text that couldn\'t be read');
      eq(secret.unread, unreadPages, 'listed whatever is found');
      // Listed whatever is found, nothing included.
      eq((await call(page, url, 'searchText', { bytes }, 'nowhere in it')).unread, unreadPages, 'also when nothing is found');
      eq(await call(page, url, 'searchText', { bytes }, '   '), { found: [], unread: [] }, 'a blank query reads nothing');
      // As the screen asks (a PdfSource: pdf.js reads its view, pdf-lib the PDF once needed).
      const fromSource = await searchInSource(page, url, bytes, '北京市');
      eq([fromSource.found.map((f) => f.pageIndex), fromSource.unread], [[0, 1, 11], unreadPages], 'the same from the screen\'s PdfSource');
      // findText gives the matches alone, as before.
      const found = await call(page, url, 'findText', { bytes }, '北京市');
      assert(Array.isArray(found) && found.length === 3 && found.every((f) => f.rect && f.box), 'findText gives the found boxes');
    });

    await test('a composite TrueType font with no ToUnicode map is read through its own cmap', async () => {
      // PDFBox reads a glyph of such a font (Identity-H, no CJK collection) back through the
      // embedded font's cmap (PDFBOX-5324), where pdf.js reads its glyph number as a character.
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const ctx = doc.context;
      const noto = await doc.embedFont(await readFile(join(root, 'site', 'app', 'fonts', 'NotoSans-Regular.ttf')), { subset: false });
      const p = doc.addPage([595, 842]);
      p.drawText('The agent SECRET met them', { x: 72, y: 700, size: 18, font: noto });
      const p2 = doc.addPage([595, 842]);
      p2.drawText('Second SECRET page', { x: 72, y: 700, size: 18, font: noto });
      await doc.flush();
      const type0 = ctx.lookup(noto.ref);
      type0.delete(PDFName.of('ToUnicode'));
      const descendant = ctx.lookup(type0.lookup(PDFName.of('DescendantFonts')).get(0));
      eq(descendant.lookup(PDFName.of('Subtype'))?.asString(), '/CIDFontType2', 'pdf-lib wrote a composite TrueType font');
      // On page 2 also the same glyph numbers in a composite font with no font program to read by.
      const plain = ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type0', BaseFont: 'Usugami-Plain', Encoding: 'Identity-H',
        DescendantFonts: [ctx.register(ctx.obj({
          Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'Usugami-Plain', DW: 600,
          CIDSystemInfo: { Registry: str('Adobe'), Ordering: str('Identity'), Supplement: 0 },
          FontDescriptor: { Type: 'FontDescriptor', FontName: 'Usugami-Plain', Flags: 4, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80 },
        }))],
      }));
      const gids = noto.encodeText('PLAIN').toString().replace(/[<>]/g, '');
      p2.node.lookup(PDFName.of('Resources')).lookup(PDFName.of('Font')).set(PDFName.of('P1'), plain);
      p2.node.addContentStream(ctx.register(ctx.stream(`BT /P1 18 Tf 72 600 Td <${gids}> Tj ET`)));
      const bytes = await doc.save();
      const search = await call(page, url, 'searchText', { bytes }, 'secret');
      eq(search.found.map((f) => f.pageIndex), [0, 1], 'found through the cmap');
      eq(search.unread, [1], 'the page with glyphs no map names is listed');
      const texts = await call(page, url, 'readPageTexts', { bytes });
      eq(texts[0], 'The agent SECRET met them', 'read as the app reads it');
      assert(texts[1].startsWith('Second SECRET page') && !/plain/i.test(texts[1]), `the glyphs nothing names are left out: ${texts[1]}`);
      // The boxes are where the word is drawn.
      const r = search.found[0].rect;
      const at = 72 + noto.widthOfTextAtSize('The agent ', 18);
      const to = 72 + noto.widthOfTextAtSize('The agent SECRET', 18);
      assert(r.x <= at + 0.5 && r.x >= at - 6 && r.x + r.width >= to - 0.5 && r.x + r.width <= to + 6, `over SECRET: ${JSON.stringify(r)}`);
      // Its codes taken to glyphs by a CIDToGIDMap of its own (CIDs 1 to 6 for the glyphs of
      // SECRET), as PDFBox takes them before reading the cmap; and a composite TrueType font that
      // isn't embedded, which the app reads with one of the phone's fonts (some letters, though not
      // those shown), as pdf.js does: neither lists its page.
      const mapped = await PDFDocument.create({ updateMetadata: false });
      mapped.registerFontkit(fontkit);
      const font = await mapped.embedFont(await readFile(join(root, 'site', 'app', 'fonts', 'NotoSans-Regular.ttf')), { subset: false });
      mapped.addPage([595, 842]).drawText('x', { x: 10, y: 10, size: 1, font });
      await mapped.flush();
      const mctx = mapped.context;
      const embedded = mctx.lookup(mctx.lookup(font.ref).lookup(PDFName.of('DescendantFonts')).get(0));
      const fontFile = embedded.lookup(PDFName.of('FontDescriptor')).get(PDFName.of('FontFile2'));
      const gidsOf = (text) => font.encodeText(text).toString().replace(/[<>]/g, '').match(/..../g).map((h) => parseInt(h, 16));
      const table = Buffer.alloc(2 * 7);
      gidsOf('SECRET').forEach((gid, i) => table.writeUInt16BE(gid, 2 * (i + 1)));
      const composite = (name, more) => mctx.register(mctx.obj({
        Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H',
        DescendantFonts: [mctx.register(mctx.obj({
          Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name, DW: 600,
          CIDSystemInfo: { Registry: str('Adobe'), Ordering: str('Identity'), Supplement: 0 },
          FontDescriptor: mctx.obj({ Type: 'FontDescriptor', FontName: name, Flags: 4, FontBBox: [0, -250, 1000, 950], ItalicAngle: 0, Ascent: 950, Descent: -250, CapHeight: 700, StemV: 80, ...(more.file ? { FontFile2: more.file } : {}) }),
          ...(more.map ? { CIDToGIDMap: mctx.register(mctx.stream(table)) } : {}),
        }))],
      }));
      rawPage(mapped, { M1: composite('Usugami-Mapped', { file: fontFile, map: true }) }, 'BT /M1 18 Tf 72 700 Td <000100020003000400050006> Tj ET\n');
      rawPage(mapped, { M1: composite('Usugami-Substitute', {}) }, 'BT /M1 18 Tf 72 700 Td <004100420043> Tj ET\n');
      mapped.removePage(0);
      const mappedBytes = await mapped.save();
      eq((await call(page, url, 'readPageTexts', { bytes: mappedBytes }))[0], 'SECRET', 'through its CIDToGIDMap and the cmap');
      const inMapped = await call(page, url, 'searchText', { bytes: mappedBytes }, 'secret');
      eq([inMapped.found.map((f) => f.pageIndex), inMapped.unread], [[0], []], 'found, and neither page listed');
    });

    await test('find text reads simple fonts as the app reads them', async () => {
      // Glyphs at control codes and glyphs a ToUnicode map gives no letters (the reviewed cases of
      // the app's PDFBox): a form feed or a tab named by its code (uni000C) is read, and white
      // space; code 1 named uni0001 is no letter; a code mapped to nothing is nothing, where pdf.js
      // reads its letter; and of those on a page only the first is kept, as PDFBox keeps them
      // (taking a later one for the first drawn again), so the room of a later one reads as a gap.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const font = (differences, toUnicode) => ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type1', BaseFont: 'Usugami-Test-Math', FirstChar: 0, LastChar: 255, Widths: Array(256).fill(500),
        Encoding: { Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: differences.map((x) => (typeof x === 'string' ? PDFName.of(x) : x)) },
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'Usugami-Test-Math', Flags: 4, FontBBox: [0, -120, 1000, 880], ItalicAngle: 0, Ascent: 880, Descent: -120, CapHeight: 700, StemV: 80 },
        ...(toUnicode ? { ToUnicode: ctx.register(ctx.stream(toUnicode)) } : {}),
      }));
      const line = (hex) => `BT /M1 20 Tf 72 600 Td <${hex}> Tj ET\n`;
      rawPage(doc, { M1: font([12, 'uni000C']) }, line('41420C4344'));
      rawPage(doc, { M1: font([9, 'uni0009']) }, line('4142094344'));
      rawPage(doc, { M1: font([1, 'uni0001']) }, line('4142014344'));
      rawPage(doc, { M1: font([], simpleToUnicodeMap([['42', '']])) }, line('414243'));
      rawPage(doc, { M1: font([12, 'a12'], simpleToUnicodeMap([['0C', '']])) }, line('41420C4344'));
      rawPage(doc, { M1: font([], simpleToUnicodeMap([['41', ''], ['05', '']])) }, line('584159055A'));
      const bytes = await doc.save();
      eq(await call(page, url, 'readPageTexts', { bytes }), ['AB CD', 'AB CD', 'ABCD', 'AC', 'ABCD', 'XY Z'], 'what each page reads as (the app\'s)');
      const found = async (query) => {
        const search = await call(page, url, 'searchText', { bytes }, query);
        eq(search.unread, [2], `${query}: only the page with code 1 is listed`);
        return search.found.map((f) => f.pageIndex);
      };
      eq(await found('ab cd'), [0, 1], 'ab cd');
      eq(await found('abcd'), [2, 4], 'abcd');
      eq(await found('ac'), [3], 'ac');
      eq(await found('xy z'), [5], 'xy z');
    });

    await test('find text measures writing down the page as the app does', async () => {
      // A vertical font's own steps down the column and its glyphs' own widths and origins: a DW2
      // of 1000 and -1200 (each glyph's origin 1 em above it, a step of 1.2 em), and half-width
      // digits (W 500, W2 -1000 250 880: half an em wide, their origin a quarter em across).
      const doc = await PDFDocument.create({ updateMetadata: false });
      rawPage(doc, { V1: cjkFont(doc, 'UniJIS-UCS2-V', 'Japan1', 6, { more: { DW2: [1000, -1200] } }) }, 'BT /V1 20 Tf 500 400 Td <67714EAC90FD> Tj ET\n'); // 東京都
      rawPage(doc, { V1: cjkFont(doc, 'UniJIS-UCS2-V', 'Japan1', 6, { more: { W: [1, 230, 500], W2: [1, 230, -1000, 250, 880] } }) }, 'BT /V1 20 Tf 500 400 Td <67714EAC0032003000320034> Tj ET\n'); // 東京2024
      const bytes = await doc.save();
      const [width, height] = A4;
      const down = (from, to) => [height - from, height - to];
      const only = async (query, pageIndex) => {
        const search = await call(page, url, 'searchText', { bytes }, query);
        eq(search.unread, [], `${query}: no page left unread`);
        const matches = matchesOf(search).filter((m) => m[0].page === pageIndex);
        eq(matches.map((m) => m.length), [1], `${query}: one match, one box`);
        return matches[0][0];
      };
      // Steps of 24 points down from y 400, across 490 to 510.
      assertCoversShown('東京都', await only('東京都', 0), width, height, 490, 510, ...down(400, 328));
      assertCoversShown('京都', await only('京都', 0), width, height, 490, 510, ...down(376, 328));
      // Digits 10 points wide, 495 to 505, in steps of 20 points down from y 360.
      assertCoversShown('2024', await only('2024', 1), width, height, 495, 505, ...down(360, 280));
      assertCoversShown('東京2024', await only('東京2024', 1), width, height, 490, 510, ...down(400, 280));
      // Each glyph where PDFBox places it (pageGlyphs's column): its cell, its horizontal origin.
      const columns = await page.evaluate(async ({ glyphs, pdfjs, b64 }) => {
        const { pageGlyphs } = await import(glyphs);
        const { openPdfJs } = await import(pdfjs);
        const pdf = await openPdfJs(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { fontExtraProperties: true });
        try {
          const out = [];
          for (const n of [1, 2]) {
            const round = ([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
            out.push((await pageGlyphs(await pdf.getPage(n))).map((g) => ({ unicode: g.unicode, origin: round(g.column.origin), cell: g.column.cell.map(round) })));
          }
          return out;
        } finally {
          await pdf.loadingTask.destroy();
        }
      }, { glyphs: new URL('app/js/engine/redact/glyphs.js', url).href, pdfjs: new URL('app/js/lib/pdfjs.js', url).href, b64: Buffer.from(bytes).toString('base64') });
      const cell = (x0, x1, top, bottom) => [[x0, bottom], [x1, bottom], [x0, top], [x1, top]];
      eq(columns[0].map((g) => [g.unicode, g.origin, g.cell]), [['東', [490, 380], cell(490, 510, 400, 376)], ['京', [490, 356], cell(490, 510, 376, 352)], ['都', [490, 332], cell(490, 510, 352, 328)]], 'with a DW2');
      eq(columns[1].slice(2, 4).map((g) => [g.unicode, g.origin, g.cell]), [['2', [495, 342.4], cell(495, 505, 360, 340)], ['0', [495, 322.4], cell(495, 505, 340, 320)]], 'half-width digits');
    });

    await test('find text lists what it can\'t read of composite fonts, and reads the rest', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const secretName = (p) => p.drawText('SECRET NAME', { x: 72, y: 700, size: 14, font: helv });
      const secret = '005300450043005200450054';
      // 1: a ToUnicode map that is Identity-H by name, which isn't one: PDFBox reads each code as the character with it.
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Identity', 0, { toUnicode: PDFName.of('Identity-H') }) }, cjkLine('C1', 72, 600, secret));
      // 2: two fonts of one name, kind and widths, one with a map that gives code 1 nothing, the
      // other with none: which drew code 1 can't be told, and one would leave it unread.
      rawPage(doc, {
        T1: cjkFont(doc, 'Identity-H', 'Identity', 0, { name: 'Usugami-Twin', toUnicode: toUnicodeMap([['0001', '']]) }),
        T2: cjkFont(doc, 'Identity-H', 'Identity', 0, { name: 'Usugami-Twin' }),
      }, cjkLine('T1', 72, 600, '0001') + cjkLine('T2', 72, 560, '0001'));
      // 3: SECRET NAME on a page pdf.js fails to read (made so below: pdf.js reads past almost anything).
      secretName(rawPage(doc, {}, ''));
      // 4: SECRET NAME.
      secretName(rawPage(doc, {}, ''));
      const bytes = await doc.save();
      const result = await page.evaluate(async ({ engine, pdfjs, b64 }) => {
        const E = await import(engine);
        const { openPdfJs } = await import(pdfjs);
        const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        // pdf.js's pages share one prototype: the third page's operators fail while this runs.
        const probe = await openPdfJs(data);
        const proto = Object.getPrototypeOf(await probe.getPage(1));
        await probe.loadingTask.destroy();
        const own = proto.getOperatorList;
        proto.getOperatorList = function (...args) {
          return this.pageNumber === 3 ? Promise.reject(new Error('Unreadable page')) : own.apply(this, args);
        };
        try {
          return {
            secret: await E.searchText({ bytes: data }, 'secret'),
            name: await E.searchText({ bytes: data }, 'secret name'),
          };
        } finally {
          proto.getOperatorList = own;
        }
      }, { engine: new URL(ENGINE, url).href, pdfjs: new URL('app/js/lib/pdfjs.js', url).href, b64: Buffer.from(bytes).toString('base64') });
      eq([result.secret.found.map((f) => f.pageIndex), result.secret.unread], [[0, 3], [1, 2]], 'read by an Identity-H ToUnicode name; the twins and the page that fails listed, the others searched');
      eq([result.name.found.map((f) => f.pageIndex), result.name.unread], [[3], [1, 2]], 'and the page that fails has none of its matches given');
      eq((await call(page, url, 'readPageTexts', { bytes }))[0], 'SECRET', 'Identity-H by name');
    });

    await test('CJK text in comments, behind a password, and gone once redacted', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const font = cjkFont(doc, 'UniJIS-UCS2-H', 'Japan1', 6);
      const p = rawPage(doc, { C1: font }, cjkLine('C1', 72, 700, '5C7175303000592A90CE') + // 山田　太郎
        cjkLine('C1', 72, 660, '30D530A130A430EB')); // ファイル
      rawPage(doc, { C1: cjkFont(doc, 'Identity-H', 'Identity', 0) }, cjkLine('C1', 72, 600, '0C66'));
      // A sticky note whose text no page shows.
      p.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({
        Type: 'Annot', Subtype: 'Text', Rect: [400, 400, 420, 420], Contents: PDFHexString.fromText('連絡先：鈴木　一郎'), F: 4,
      }))]));
      doc.encrypt({ userPassword: 'test123', ownerPassword: 'owner456' });
      const bytes = await doc.save();
      let error = null;
      try {
        await call(page, url, 'searchText', { bytes }, '山田太郎');
      } catch (e) {
        error = e;
      }
      assert(error?.name === 'PasswordError' && !error.wrong, `a password is asked for: ${error?.message}`);
      const input = { name: 'cjk.pdf', bytes, password: 'test123' };
      const search = await call(page, url, 'searchText', input, '山田 太郎');
      eq([matchesOf(search).length, search.unread], [1, [1]], 'found behind the password, the other page listed');
      assertCovers('山田　太郎', matchesOf(search)[0][0], 72, 172, 700);
      eq((await searchInSource(page, url, bytes, 'ファイル', 'test123')).unread, [1], 'from the screen\'s PdfSource too');
      const inNote = matchesOf(await call(page, url, 'searchText', input, '鈴木一郎'));
      eq(inNote.length, 1, 'what a comment says, without its space');
      // Redacted with those boxes, the name can't be found again anywhere, and the page is a picture.
      const both = [...search.found, ...(await call(page, url, 'findText', input, '鈴木一郎'))];
      const result = await call(page, url, 'redactPdf', input, both);
      eq(result.picturedPages, [0], 'page 1 is a picture');
      eq((await call(page, url, 'searchText', { bytes: result.bytes }, '山田太郎')).found.length, 0, 'the name is gone');
      eq((await call(page, url, 'searchText', { bytes: result.bytes }, '鈴木')).found.length, 0, 'the comment is gone');
      const out = await load(result.bytes);
      assert(!out.isEncrypted, 'the result has no password');
      eq((await call(page, url, 'searchText', { bytes: result.bytes }, '東')).unread, [1], 'the page left as it was is still listed');
    });

    await test('it lets the browser paint between pages (core/dom.js yieldToUI)', async () => {
      const r = await page.evaluate(async ({ src, b64 }) => {
        const { findText, redactPdf } = await import(src);
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        // yieldToUI lets the page in with a message task (MessageChannel), or with scheduler.yield()
        // where an older version did: either is counted.
        let yields = 0;
        const target = globalThis.scheduler;
        const before = target ? Object.getOwnPropertyDescriptor(target, 'yield') : undefined;
        if (typeof target?.yield === 'function') {
          const own = target.yield.bind(target);
          target.yield = () => { yields++; return own(); };
        }
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (...args) {
          yields++;
          return post.apply(this, args);
        };
        let frames = 0;
        let running = true;
        const frame = () => { frames++; if (running) requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
        try {
          const found = await findText({ bytes }, 'secret');
          const afterFind = yields;
          const out = await redactPdf({ name: 's.pdf', bytes }, found);
          return { afterFind, yields, frames, pages: out.picturedPages.length };
        } finally {
          running = false;
          MessagePort.prototype.postMessage = post;
          if (before) Object.defineProperty(target, 'yield', before);
          else if (target) delete target.yield;
        }
      }, { src: new URL(ENGINE, url).href, b64: Buffer.from(secretBytes).toString('base64') });
      assert(r.afterFind >= 4, `Find text yields after each of the 4 pages: ${r.afterFind}`);
      assert(r.yields >= r.afterFind + 1 + r.pages, `Redact yields after each pictured page: ${JSON.stringify(r)}`);
      assert(r.frames >= 1, `frames are drawn meanwhile: ${r.frames}`);
    });
  }, { viewport, browser });
}

/** Whether any image in the PDF, wherever it is kept, has a red pixel (decoded by pdf.js's rendering of it alone). */
async function anImageIsRed(page, url, bytes) {
  const doc = await load(bytes);
  const ctx = doc.context;
  const images = [];
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFStream && obj.dict.lookup(PDFName.of('Subtype'))?.asString() === '/Image') images.push(obj);
  }
  for (const image of images) {
    // Each image on a page of its own, drawn over the whole page.
    const one = await PDFDocument.create({ updateMetadata: false });
    const ref = one.context.register(PDFRawStream.of(image.dict.clone(one.context), image.contents));
    const p = one.addPage([100, 100]);
    p.node.set(PDFName.of('Resources'), one.context.obj({ XObject: { I: ref } }));
    p.node.set(PDFName.of('Contents'), one.context.register(one.context.stream('q 100 0 0 100 0 0 cm /I Do Q')));
    if ((await look(page, url, await one.save(), 0)).red > 0) return true;
  }
  return false;
}

await run('chromium');
await run('firefox', { viewport: { width: 1366, height: 900 } });
await run('webkit');
console.log(`${passed} checks passed.`);
