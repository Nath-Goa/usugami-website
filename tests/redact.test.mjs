// Redact PDF's engine (site/app/js/engine/redact.js): what the boxes cover is gone from the whole
// file, not just hidden; pages without boxes stay as they were; sizes and turns are kept;
// metadata, bookmarks, tags, attachments, scripts and form fields that could repeat the hidden
// text are removed; Find text boxes the right words on upright, turned and cropped pages, in
// several fonts, letter-spaced and broken by a hyphen, on tilted lines, in Chinese, Japanese and
// Korean; fonts forget the letters only redacted pages showed, and pages that stay look and copy
// out as before. Ported from the app's RedactionTest.kt, AreasTest.kt and RedactionDeviceTest.kt.
// The PDFs are made up here with pdf-lib, but two that are LibreOffice Writer's own
// (tests/fixtures/redact/).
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
import { sanitize, redactedName } from '../site/app/js/engine/redact/names.js';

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

await test('a box along its whole line: across the page, or down it for writing that runs down (acrossPage)', () => {
  // Across: from the left edge of the page as shown to the right one, as thick as drawn.
  const drawn = R.makeBox(2, 0.3, 0.4, 0.5, 0.43);
  assertBox(box(2, 0, 0.4, 1, 0.43), R.acrossPage(drawn), 'across');
  assert(drawn.left === R.makeBox(2, 0.3, 0.4, 0.5, 0.43).left, 'the box itself stays as drawn');
  // A box Find text put over a line that runs down the page goes from the top edge to the bottom.
  const g = (l, t, r, bt, across) => ({ left: l, top: t, right: r, bottom: bt, across });
  const [column] = R.boxesFor(1, [0, 1, 2].map((i) => g(300, 200 + 10 * i, 312, 210 + 10 * i, false)), 600, 800);
  assert(column.down === true, 'a match down the page is a box down');
  const [row] = R.boxesFor(1, [g(100, 100, 110, 112, true), g(110, 100, 120, 112, true)], 600, 800);
  assert(!('down' in row), 'a match across the page is not');
  assertBox({ ...column, top: 0, bottom: 1 }, R.acrossPage(column), 'down');
  // Moved, resized, sized by its corner and packed, it stays one down.
  for (const [name, b] of [['moved', R.moved(column, 0.01, 0)], ['resized', R.resized(column, 0.01, 0.01)], ['corner', R.withCorner(column, 0.9, 0.9)],
    ['unpacked', R.unpack(R.pack([row, column]))[1]]]) assert(b.down === true, `${name}: still down`);
  assert(!('down' in R.unpack(R.pack([row, column]))[0]), 'the other unpacked: not down');
  // The smallest box, which Find text puts at a comment, link or field, hides no words: it stays.
  const mark = R.clamp(R.makeBox(0, 0.2, 0.2, 0.2, 0.2));
  eq(R.acrossPage(mark), mark, 'the smallest box');
  eq(R.acrossPage({ ...mark, down: true }), { ...mark, down: true }, 'the smallest box down');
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

/** One glyph for each character of `text`, as text extraction reads CJK text. */
function glyphsOf(builder, text, from = 0) {
  let index = from;
  for (const c of text) builder.glyph(index++, c);
  return builder;
}

await test('Chinese and Japanese are found across breaks of every kind', () => {
  // A word wrapped onto the next line at any character.
  const wrapped = glyphsOf(new PageTextBuilder(), '東京');
  wrapped.lineBreak();
  eq(glyphsOf(wrapped, '都', 2).build().find('東京都'), [[0, 1, 2]], 'wrapped');
  // A name with a space in it (U+3000, which reads as a space), found with and without one.
  const name = glyphsOf(new PageTextBuilder(), '山田\u3000太郎').build();
  eq(name.find('山田太郎'), [[0, 1, 3, 4]], 'without its space');
  eq(name.find('山田 太郎'), [[0, 1, 3, 4]], 'with a space');
  // A sliver of room between Japanese and a Latin word.
  const mixed = glyphsOf(new PageTextBuilder(), '東京');
  mixed.gap();
  eq(glyphsOf(mixed, 'Tower', 2).build().find('東京tower'), [range(0, 6)], 'beside a Latin word');
  eq(normalize('山田 太郎'), '山田太郎', 'a space between Japanese characters is dropped');
  eq(normalize('Windows 版'), 'Windows版', 'also beside one');
  eq(normalize('John  Smith'), 'John Smith', 'not between Latin words');
});

await test('Korean is found across a line break but not across a space', () => {
  const wrapped = glyphsOf(new PageTextBuilder(), '서울');
  wrapped.lineBreak();
  eq(glyphsOf(wrapped, '시', 2).build().find('서울시'), [[0, 1, 2]], 'wrapped');
  // Korean separates words with spaces: a typed space must match one.
  const spaced = glyphsOf(new PageTextBuilder(), '홍길 동').build();
  eq(spaced.find('홍길동'), [], 'not across a space');
  eq(spaced.find('홍길 동'), [[0, 1, 3]], 'with its space');
});

await test('full-width and half-width forms match', () => {
  eq(glyphsOf(new PageTextBuilder(), 'ＡＢＣ１２３').build().find('abc123'), [range(0, 5)], 'full-width letters and digits');
  // ｶﾞ is two glyphs, ガ one.
  eq(glyphsOf(new PageTextBuilder(), 'ｶﾞ').build().find('ガ'), [[0, 1]], 'half-width katakana');
  eq(glyphsOf(new PageTextBuilder(), 'ガ').build().find('ｶﾞ'), [[0]], 'typed half-width');
  eq(glyphsOf(new PageTextBuilder(), 'カ').build().find('ガ'), [], 'unvoiced is another letter');
});

await test('pages are listed as they are typed', () => {
  eq(R.pageList([2]), '3', 'one page');
  eq(R.pageList([1, 4, 5, 6]), '2, 5-7', 'a run');
  eq(R.pageList(Array.from({ length: 10 }, (_, i) => 2 * i), 8), '1, 3, 5, 7, 9, 11, 13, 15…', 'the first eight');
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

await test('a line at a slant gets a box for each few of its glyphs', () => {
  // 20 glyphs up a line at 45 degrees, each box 12 points square, 6 along and 6 up from the one before.
  const glyphs = Array.from({ length: 20 }, (_, i) => ({ left: 100 + 6 * i, top: 400 - 6 * i, right: 112 + 6 * i, bottom: 412 - 6 * i, across: true }));
  const boxes = R.boxesFor(0, glyphs, 600, 800);
  for (const [i, glyph] of glyphs.entries()) {
    assert(boxes.some((b) => b.left * 600 <= glyph.left && b.top * 800 <= glyph.top && b.right * 600 >= glyph.right && b.bottom * 800 >= glyph.bottom), `glyph ${i + 1} is boxed`);
  }
  // Each about a line's height thick, all of them a fraction of one box over the whole slant (126 points square).
  const pad = 2 * R.TEXT_MARGIN * 18;
  for (const b of boxes) assert((b.right - b.left) * 600 <= 18 + pad + 0.01 && (b.bottom - b.top) * 800 <= 18 + pad + 0.01, `a box ${JSON.stringify(b)} as thick as a line`);
  assert(boxes.reduce((sum, b) => sum + (b.right - b.left) * 600 * (b.bottom - b.top) * 800, 0) < 0.5 * 126 * 126, 'the boxes cover a fraction of the slant\'s square');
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

/** A stream's bytes with its filters undone. */
const decoded = (stream) => Buffer.from(decodePDFRawStream(stream).decode());

/**
 * The fonts of a PDF that pages set, wherever they are kept: [{ dict, name, letters, map }].
 * `letters` are those its /ToUnicode map gives, in the order of their codes (null without a map),
 * `map` the map's stream.
 */
async function fontsOf(bytes) {
  const doc = await load(bytes);
  const out = [];
  for (const [, dict] of doc.context.enumerateIndirectObjects()) {
    if (!(dict instanceof PDFDict) || dict.lookup(PDFName.of('Type'))?.asString?.() !== '/Font') continue;
    if (/CIDFontType/.test(dict.lookup(PDFName.of('Subtype'))?.asString?.() ?? '')) continue;
    const map = dict.lookup(PDFName.of('ToUnicode'));
    let letters = null;
    if (map instanceof PDFRawStream) {
      const text = decoded(map).toString('latin1');
      const utf16 = (hex) => (hex.match(/.{4}/g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
      const pairs = [];
      for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
        for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) pairs.push([parseInt(m[1], 16), utf16(m[2])]);
      }
      for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
          const low = parseInt(m[1], 16);
          const high = parseInt(m[2], 16);
          if (m[3] !== undefined) for (let c = low; c <= high; c++) pairs.push([c, String.fromCharCode(parseInt(m[3], 16) + c - low)]);
          else [...m[4].matchAll(/<([0-9A-Fa-f]+)>/g)].forEach((u, i) => pairs.push([low + i, utf16(u[1])]));
        }
      }
      letters = pairs.sort((a, b) => a[0] - b[0]).map(([, u]) => u).join('');
    }
    out.push({ dict, name: dict.lookup(PDFName.of('BaseFont'))?.asString?.() ?? '', subtype: dict.lookup(PDFName.of('Subtype'))?.asString?.(), letters, map });
  }
  return out;
}

/** The TrueType programs kept in a PDF: [{ glyphs, outlined (those with an outline), bytes }]. */
async function programsOf(bytes) {
  const doc = await load(bytes);
  const out = [];
  for (const [, dict] of doc.context.enumerateIndirectObjects()) {
    const file = dict instanceof PDFDict ? dict.lookup(PDFName.of('FontFile2')) : null;
    if (!(file instanceof PDFRawStream)) continue;
    const b = decoded(file);
    const tables = {};
    for (let i = 0; i < b.readUInt16BE(4); i++) tables[b.subarray(12 + 16 * i, 16 + 16 * i).toString('latin1')] = b.readUInt32BE(20 + 16 * i);
    const glyphs = b.readUInt16BE(tables.maxp + 4);
    const long = b.readInt16BE(tables.head + 50);
    const start = (g) => (long ? b.readUInt32BE(tables.loca + 4 * g) : 2 * b.readUInt16BE(tables.loca + 2 * g));
    let outlined = 0;
    for (let g = 0; g < glyphs; g++) if (start(g + 1) > start(g)) outlined++;
    // Its checksum is right: a viewer may refuse a font whose isn't.
    let sum = 0;
    for (let i = 0; i + 4 <= b.length; i += 4) sum = (sum + b.readUInt32BE(i)) >>> 0;
    out.push({ glyphs, outlined, bytes: b, sound: b.length % 4 === 0 && sum === 0xB1B0AFBA });
  }
  return out;
}

/** Page `index` as pdf.js shows it at twice its size and as it copies out: the same for the same page. */
async function sameAs(page, url, before, after, index) {
  const a = await look(page, url, before, index, { scale: 2 });
  const b = await look(page, url, after, index, { scale: 2 });
  return a.sum === b.sum && a.width === b.width && a.height === b.height && a.text === b.text && JSON.stringify(a.items) === JSON.stringify(b.items);
}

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

    await test('a page the page tree lists twice gets the boxes drawn on either', async () => {
      // /Kids [P P]: two pages on the screen, one page object in the file. One word is boxed on
      // the first, the other on the second.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const p = doc.addPage([595, 842]);
      p.drawText('SECRET', { x: 72, y: 700, size: 24, font: helv, color: RED });
      p.drawText('SECRET', { x: 72, y: 300, size: 24, font: helv, color: RED });
      const tree = doc.catalog.lookup(PDFName.of('Pages'));
      tree.lookup(PDFName.of('Kids')).push(p.ref);
      tree.set(PDFName.of('Count'), PDFNumber.of(2));
      const input = { name: 'twice.pdf', bytes: await doc.save() };
      eq((await call(page, url, 'pageFrames', input)).length, 2, 'two pages are shown');
      const upper = { x: 60, y: 690, width: 150, height: 40 };
      const lower = { x: 60, y: 290, width: 150, height: 40 };
      const result = await call(page, url, 'redactPdf', input, { 0: [upper], 1: [lower] });
      eq(result.pageCount, 2, 'still two pages');
      eq(result.redactedPages, [0, 1], 'both are redacted');
      for (const index of [0, 1]) {
        assert((await look(page, url, input.bytes, index)).red > 0, `page ${index + 1} shows the words to begin with`);
        const left = (await look(page, url, result.bytes, index, { scale: 2 })).red;
        assert(left === 0, `${left} red pixels left on page ${index + 1}`);
      }
      // A box on one of the two alone hides its word on both, the other word on neither.
      const one = await call(page, url, 'redactPdf', input, { 1: [lower] });
      const [w, h] = R.pixelSize(595, 842);
      for (const index of [0, 1]) {
        const shot = await look(page, url, one.bytes, index, { exact: [w, h], boxes: [R.rectToBox({ left: 0, bottom: 0, width: 595, height: 842, rotation: 0 }, index, lower)] });
        assert(shot.black[0] && shot.red > 0, `page ${index + 1}: the lower word is black, the upper one shows`);
      }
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

    await test('a picture a page that stays shows in a look named /P stays', async () => {
      // A check box whose states are named /P and /Off (names its maker chose): the state showing
      // draws the photo a redacted page shows too. /P leads up to a page elsewhere; here it names
      // the look, and the photo is what the page shows.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const photo = await doc.embedPng(png(4, 4, [255, 0, 0]));
      const p1 = doc.addPage([200, 200]);
      p1.node.set(PDFName.of('Resources'), ctx.obj({ XObject: { Photo: photo.ref } }));
      p1.node.set(PDFName.of('Contents'), ctx.register(ctx.stream('q 200 0 0 200 0 0 cm /Photo Do Q')));
      const on = ctx.register(ctx.stream('q 50 0 0 50 0 0 cm /Photo Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 50], Resources: { XObject: { Photo: photo.ref } } }));
      const off = ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 50] }));
      const p2 = doc.addPage([200, 200]);
      const box = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Btn', T: PDFString.of('agree'), V: 'P', AS: 'P', Rect: [20, 20, 70, 70], F: 4, P: p2.ref, AP: { N: { P: on, Off: off } } }));
      p2.node.set(PDFName.of('Annots'), ctx.obj([box]));
      doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [box] }));
      const bytes = await doc.save();
      const result = await call(page, url, 'redactPdf', { name: 'state-p.pdf', bytes }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      eq(result.picturedPages, [0], 'only page 1 becomes a picture');
      assert(await anImageIsRed(page, url, result.bytes), 'the photo page 2 shows is still in the file');
      assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2 looks as before');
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

    await test("a redacted page's photo goes though what a page that stays uses names the shared list", async () => {
      // A pattern, a soft mask and a Type 3 font of page 2 whose resources are the list both pages
      // share (as LibreOffice writes them) made page 2 count every picture of that list as its
      // own: page 1's photo stayed in the file. (A comment's look holding that list makes page 2 a
      // picture too, see hidden.js, so it isn't here: Reorganize's test has one.)
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const stream = (text, dict) => ctx.register(ctx.flateStream(text, dict));
      const image = (marker) => stream(marker.padEnd(32, '.'), { Type: 'XObject', Subtype: 'Image', Width: 16, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceGray' });
      const shared = ctx.nextRef();
      const cell = stream('q 12 0 0 12 0 0 cm /Kept Do Q', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 12, 12], XStep: 12, YStep: 12, Resources: shared });
      const group = stream('1 g 0 0 600 850 re f q 200 0 0 100 350 300 cm /Kept Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 850], Group: { S: 'Transparency', CS: 'DeviceGray' }, Resources: shared });
      const type3 = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 100, 100], FontMatrix: [0.01, 0, 0, 0.01, 0, 0], CharProcs: { a: stream('100 0 d0 q 100 0 0 100 0 0 cm /Kept Do Q') }, Encoding: { Type: 'Encoding', Differences: [97, 'a'] }, FirstChar: 97, LastChar: 97, Widths: [100], Resources: shared }));
      ctx.assign(shared, ctx.obj({
        Font: { T3: type3 }, XObject: { Kept: image('KEPT IMAGE'), Gone: image('GONE PHOTO') }, Pattern: { P1: cell },
        ExtGState: { GS1: { Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: group } } },
      }));
      const contents = ['q 200 0 0 100 100 300 cm /Gone Do Q', '/Pattern cs /P1 scn 100 450 200 100 re f q /GS1 gs 0 g 350 300 100 100 re f Q BT /T3 40 Tf 100 200 Td (a) Tj ET'];
      for (const content of contents) {
        const p = doc.addPage([595, 842]);
        p.node.set(PDFName.of('Resources'), shared);
        p.node.set(PDFName.of('Contents'), stream(content));
      }
      const bytes = await doc.save({ useObjectStreams: false });
      assert(leaksOf(await everything(bytes), 'gone photo').length, 'the source holds the photo');
      const result = await call(page, url, 'redactPdf', { name: 'named-list.pdf', bytes }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      eq(result.picturedPages, [0], 'only page 1 becomes a picture');
      const all = await everything(result.bytes);
      assert(!leaksOf(all, 'gone photo').length && leaksOf(all, 'kept image').length, "page 1's photo is gone, the picture page 2 paints with stays");
      assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2 looks and copies out the same');
    });

    if (browser === 'chromium') {
      await test('a long PDF whose pages share one list stays responsive while what its pages that stay draw is read', async () => {
        // 600 pages share one list, with a Type 3 font of 50 glyphs whose resources are that list
        // (LibreOffice). Its glyphs were read again for each page that stays, all in one go.
        const doc = await PDFDocument.create({ updateMetadata: false });
        const ctx = doc.context;
        const stream = (text, dict) => ctx.register(ctx.flateStream(text, dict));
        const shared = ctx.nextRef();
        const glyphs = Array.from({ length: 50 }, (_, i) => `g${i}`);
        const type3 = ctx.register(ctx.obj({
          Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], Resources: shared,
          CharProcs: Object.fromEntries(glyphs.map((g, i) => [g, stream(`${500 + i} 0 d0 ${i} 0 300 600 re f`)])),
          Encoding: { Type: 'Encoding', Differences: [33, ...glyphs] }, FirstChar: 33, LastChar: 82, Widths: glyphs.map((_, i) => 500 + i),
        }));
        const photo = stream('GONE PHOTO'.padEnd(32, '.'), { Type: 'XObject', Subtype: 'Image', Width: 16, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceGray' });
        ctx.assign(shared, ctx.obj({ Font: { T3: type3 }, XObject: { Gone: photo } }));
        for (let i = 0; i < 600; i++) {
          const p = doc.addPage([595, 842]);
          p.node.set(PDFName.of('Resources'), shared);
          p.node.set(PDFName.of('Contents'), stream(`${i === 0 ? 'q 200 0 0 100 100 300 cm /Gone Do Q ' : ''}BT /T3 12 Tf 72 700 Td (!"#$%) Tj ET`));
        }
        const bytes = await doc.save({ useObjectStreams: true });
        const result = await page.evaluate(async ({ src, b64 }) => {
          const mod = await import(src);
          let last = performance.now();
          let worst = 0;
          const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 10);
          const started = performance.now();
          const out = await mod.redactPdf({ name: 'long.pdf', bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }, { 0: [{ left: 0.1, top: 0.05, right: 0.6, bottom: 0.12 }] });
          clearInterval(timer);
          let text = '';
          for (let i = 0; i < out.bytes.length; i += 0x8000) text += String.fromCharCode(...out.bytes.subarray(i, i + 0x8000));
          return { seconds: (performance.now() - started) / 1000, worst, pdf: btoa(text) };
        }, { src: new URL(ENGINE, url).href, b64: Buffer.from(bytes).toString('base64') });
        console.log(`    600 pages redacted in ${result.seconds.toFixed(1)} s; longest pause ${Math.round(result.worst)} ms`);
        assert(!leaksOf(await everything(new Uint8Array(Buffer.from(result.pdf, 'base64'))), 'gone photo').length, "page 1's photo is gone");
        assert(result.worst < 1500, `the page stayed responsive (longest pause ${Math.round(result.worst)} ms)`);
      });
    }

    await test('whole lines: edge to edge on an upright, a turned and a cropped page, top to bottom down the page', async () => {
      // Find text's SECRET on page 1 (upright), 2 (turned: its line runs down the page as shown)
      // and 4 (cropped), each stretched along its line as Black out the whole line saves it.
      const onPage = (i) => found.filter((f) => f.pageIndex === i).map((f) => f.box);
      assert(onPage(1).length === 1 && onPage(1)[0].down === true, 'the turned page\'s match runs down the page');
      assert([0, 3].every((i) => onPage(i).every((b) => !b.down)), 'the others run across it');
      const lines = boxList(found).map(R.acrossPage);
      const whole = await call(page, url, 'redactPdf', source, { boxes: lines.map((b) => ({ pageIndex: b.page, box: b })) });
      const frames = await call(page, url, 'pageFrames', source);
      for (const i of [0, 1, 3]) {
        const [w, h] = R.pixelSize(frames[i].shownWidth, frames[i].shownHeight);
        const mine = lines.filter((b) => b.page === i);
        for (const b of mine) {
          if (b.down) eq([b.top, b.bottom], [0, 1], `page ${i + 1}: top to bottom`);
          else eq([b.left, b.right], [0, 1], `page ${i + 1}: left to right`);
        }
        const shot = await look(page, url, whole.bytes, i, { exact: [w, h], boxes: mine });
        shot.black.forEach((black, k) => assert(black, `the whole line ${k + 1} on page ${i + 1} is black to the page's edges`));
      }
      // The other words on SECRET's line went with it; the line under it stays.
      const p1 = await look(page, url, whole.bytes, 0, { scale: 1, points: [[80, Math.round(841.89 - 700 - 4)]] });
      assert(p1.colours[0].every((c) => c < 40), `"The agent", before SECRET on its line, is black: ${p1.colours[0]}`);
      // "Lunch at Café", 40 points lower, isn't all black there.
      const lunch = await look(page, url, whole.bytes, 0, { exact: R.pixelSize(frames[0].shownWidth, frames[0].shownHeight), boxes: [R.makeBox(0, 0.1, (841.89 - 668) / 841.89, 0.3, (841.89 - 652) / 841.89)] });
      assert(!lunch.black[0], 'the next line still shows');
    });

    await test('every page a picture: no page keeps a font, text, link or field; without it the pages without boxes stay', async () => {
      const one = boxList(found).filter((b) => b.page === 0).slice(0, 1);
      const all = await call(page, url, 'redactPdf', source, { boxes: one.map((b) => ({ pageIndex: 0, box: b })), everyPage: true });
      await saveOutput('redact_every_page.pdf', all.bytes);
      eq(all.redactedPages, [0], 'one page with boxes');
      eq(all.picturedPages, [0, 1, 2, 3], 'every page a picture');
      eq(all.fontsTelling, 0, 'no font left to tell anything');
      const doc = await load(all.bytes);
      const frames = await call(page, url, 'pageFrames', source);
      for (let i = 0; i < 4; i++) {
        const images = imagesOn(doc, i);
        eq(images.length, 1, `one picture on page ${i + 1}`);
        eq([images[0].width, images[0].height], R.pixelSize(frames[i].shownWidth, frames[i].shownHeight), `page ${i + 1} at 200 dpi`);
        const node = doc.getPages()[i].node;
        assert(!node.has(PDFName.of('Annots')), `no links, comments or fields on page ${i + 1}`);
        assert(!(node.Resources()?.lookup(PDFName.of('Font'))), `no font on page ${i + 1}`);
        eq((await look(page, url, all.bytes, i)).text.trim(), '', `no text on page ${i + 1}`);
      }
      assert(!leaksOf(rawTexts(all.bytes), 'Unredacted page text').length, "page 3's text is gone from the file");
      assert(!leaksOf(await everything(all.bytes), 'public value').length, "page 3's field is gone");
      // The same boxes without it: page 3, without boxes, keeps its text.
      const some = await call(page, url, 'redactPdf', source, { boxes: one.map((b) => ({ pageIndex: 0, box: b })) });
      eq(some.picturedPages, [0], 'only the page with boxes');
      assert((await look(page, url, some.bytes, 2)).text.includes('Unredacted page text stays.'), 'page 3 keeps its text');
    });

    await test('every page a picture: a font the form still lists is emptied too; the order a font numbers its letters in is told', async () => {
      // A font the pages show text with, which the form's own list (/AcroForm /DR) has too, as
      // LibreOffice lists every font of a PDF there, and a field no page shows that keeps the form.
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const ctx = doc.context;
      const own = await doc.embedFont(await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf', import.meta.url)), { subset: true });
      for (const text of ['Wolfgang Tifflinger', 'Terms for all']) {
        const p = doc.addPage([595, 842]);
        p.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: own.ref } }));
        p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`BT /F1 16 Tf 72 720 Td ${own.encodeText(text)} Tj ET`)));
      }
      const calc = ctx.register(ctx.obj({ T: str('total'), FT: 'Tx', V: str('42') }));
      doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [calc], DR: { Font: { F1: own.ref } }, DA: str('/F1 0 Tf 0 g') }));
      const bytes = await doc.save();
      const boxOne = { 0: [{ left: 0.1, top: 0.1, right: 0.6, bottom: 0.2 }] };
      const all = await call(page, url, 'redactPdf', { name: 'form-font.pdf', bytes }, { boxes: boxOne, everyPage: true });
      assert((await load(all.bytes)).catalog.has(PDFName.of('AcroForm')), 'the form is still there');
      eq((await programsOf(all.bytes)).length, 0, 'the font the pages showed is emptied, though the form lists it');
      assert((await fontsOf(all.bytes)).every((f) => f.letters === null), 'nor a map');
      const some = await call(page, url, 'redactPdf', { name: 'form-font.pdf', bytes }, boxOne);
      eq((await programsOf(some.bytes)).length, 1, 'without it the font stays for page 2 (and the form)');

      // LibreOffice's letter (page 1 山田太郎 様, page 2 太郎): its codes count up as the letters
      // first appear, and page 2 keeps 太郎's, so their numbers tell that page 1 showed them first.
      const letter = new Uint8Array(await readFile(join(root, 'tests', 'fixtures', 'redact', 'libreoffice-letter.pdf')));
      const name = await call(page, url, 'findText', { name: 'letter.pdf', bytes: letter }, '山田太郎');
      eq((await call(page, url, 'redactPdf', { name: 'letter.pdf', bytes: letter }, name)).fontsTelling, 1, 'the font that numbers its letters by first use is told');
      const pictured = await call(page, url, 'redactPdf', { name: 'letter.pdf', bytes: letter }, { boxes: name, everyPage: true });
      eq(pictured.fontsTelling, 0, 'with every page a picture it tells nothing');
      eq((await programsOf(pictured.bytes)).length, 0, 'and no font program is left');
      // Helvetica's codes are the letters' own: nothing told.
      eq(redacted.fontsTelling, 0, 'the secrets PDF has no such font');
    });

    await test('the order is told as the app finds it: a map listing a group\'s letters after the page\'s, codes counting up in any order', async () => {
      // The app's FontCleanupDeviceTest.aType1FontWhoseMapListsAGroupsLettersAfterThePagesIsCounted:
      // cairo lists a font's letters in the order it first used them, a group's after the page's.
      // Page 1 shows "ba", a group with "yx", then "dc", so the map lists b a d c y x; page 2 shows
      // "yb". The reading meets the group where it is drawn, so nothing rises, yet the map's order
      // tells. With the map in the codes' order nothing does.
      const made = async (order, texts = ['(ba)', '(yx)', '(dc)', '(yb)']) => {
        const doc = await PDFDocument.create({ updateMetadata: false });
        const ctx = doc.context;
        const hex = (code, digits) => code.toString(16).toUpperCase().padStart(digits, '0');
        const entries = [...order].map((c) => `<${hex(c.charCodeAt(0), 2)}> <${hex(c.charCodeAt(0), 4)}>`);
        const map = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${entries.length} beginbfchar\n${entries.join('\n')}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
        const helvetica = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding', ToUnicode: ctx.register(ctx.flateStream(map)) }));
        const fonts = ctx.obj({ F1: helvetica });
        const group = ctx.register(ctx.flateStream(`BT /F1 12 Tf 72 650 Td ${texts[1]} Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], Group: { S: 'Transparency' }, Resources: { Font: fonts } }));
        const one = doc.addPage([595, 842]);
        one.node.set(PDFName.of('Resources'), ctx.obj({ Font: fonts, XObject: { G: group } }));
        one.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(`BT /F1 12 Tf 72 700 Td ${texts[0]} Tj ET /G Do BT /F1 12 Tf 72 600 Td ${texts[2]} Tj ET`)));
        const two = doc.addPage([595, 842]);
        two.node.set(PDFName.of('Resources'), ctx.obj({ Font: fonts }));
        two.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(`BT /F1 12 Tf 72 700 Td ${texts[3]} Tj ET`)));
        return doc.save();
      };
      const pageOne = { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
      const told = async (bytes) => (await call(page, url, 'redactPdf', { name: 'cairo.pdf', bytes }, pageOne)).fontsTelling;
      eq(await told(await made('badcyx')), 1, 'the map in the order of first use: counted');
      eq(await told(await made('abcdxy')), 0, "the map in the codes' order: not counted");
      // Codes 1 to 6 (as LibreOffice numbers letters), shown 1 2, then the group's 5 6, then 3 4,
      // and 5 1 on page 2: they don't rise as shown, but count up from 1 with none left out.
      eq(await told(await made('', ['<0102>', '<0506>', '<0304>', '<0501>'])), 1, 'codes counting up from 1 in another order: counted');
      eq(await told(await made('', ['<0102>', '<0507>', '<0304>', '<0105>'])), 0, 'with one left out (6): not counted');
    });

    await test('fonts forget the letters only redacted pages showed', async () => {
      // A font cut down to the letters used, shared by the page redacted and a page that stays:
      // as pdf-lib embeds it (a composite font, each code a glyph of its TrueType program).
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const font = await doc.embedFont(await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)), { subset: true });
      doc.addPage([595, 842]).drawText('Wolfgang Tifflinger', { x: 72, y: 700, size: 20, font });
      doc.addPage([595, 842]).drawText('gnome', { x: 72, y: 700, size: 20, font });
      const bytes = await doc.save();
      const [before] = (await fontsOf(bytes)).filter((f) => f.letters);
      assert([...'WolfgangTifflinger', ...'gnome'].every((c) => before.letters.includes(c)), `the font's map has every letter to begin with: ${before.letters}`);
      const result = await call(page, url, 'redactPdf', { name: 'shared-font.pdf', bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.6, bottom: 0.2 }] });
      const [after] = (await fontsOf(result.bytes)).filter((f) => f.letters !== null);
      eq([...after.letters].sort().join(''), ' egmno', 'the map has the letters of the page that stays and the space, and no other');
      const [program] = await programsOf(result.bytes);
      const [whole] = await programsOf(bytes);
      assert(program.outlined < whole.outlined && program.outlined <= 6, `its glyphs are blank but those of g, n, o, m, e (and the one for no letter): ${program.outlined} of ${whole.outlined}`);
      assert(program.sound && program.glyphs === whole.glyphs, 'the program is whole, its checksum right');
      assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2 looks and copies out as before');
      assert((await look(page, url, result.bytes, 1)).text.includes('gnome'), 'and still says gnome');

      // LibreOffice Writer's own (tests/fixtures/redact/libreoffice-letter.pdf: page 1 says
      // 山田太郎 様, page 2 太郎): a one-byte TrueType font whose codes count up as the letters
      // first appear, so its map read 山田太郎様 in that order.
      const letter = new Uint8Array(await readFile(join(root, 'tests', 'fixtures', 'redact', 'libreoffice-letter.pdf')));
      assert((await fontsOf(letter))[0].letters.includes('山田太郎'), 'the map spells the name to begin with');
      const found = await call(page, url, 'findText', { name: 'letter.pdf', bytes: letter }, '山田太郎');
      eq(found.map((f) => f.pageIndex), [0], 'the name is found on page 1');
      const hidden = await call(page, url, 'redactPdf', { name: 'letter.pdf', bytes: letter }, found);
      const [left] = await fontsOf(hidden.bytes);
      eq([...left.letters.replace(/\s/g, '')].sort().join(''), '太郎', 'the map has the two letters page 2 shows');
      const [cut] = await programsOf(hidden.bytes);
      assert(cut.outlined <= 3 && cut.sound, `the other glyphs are blank: ${cut.outlined} of ${cut.glyphs} left`);
      assert(await sameAs(page, url, letter, hidden.bytes, 1), "the letter's page 2 looks and copies out as before");
      eq((await look(page, url, hidden.bytes, 1)).text.replace(/\s/g, ''), '太郎', 'and still says 太郎');
      // The space stays (codes 1 to 6 are 山田太郎 様): with 太郎 alone, which have one width, pdf.js
      // would take the font for a fixed-pitch one.
      const widthsOf = (font) => font.dict.lookup(PDFName.of('Widths')).asArray().map((w) => w.asNumber());
      eq(widthsOf(left), [0, 0, 0, 1000, 1000, 500, 0], 'the widths of 山, 田 and 様 are gone, those of 太郎 and the space stay');
    });

    await test('a font no page that stays shows text with is emptied, its glyphs and its map', async () => {
      // As ReportLab lists fonts: every page has the same list, also of fonts only one page uses.
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const own = await doc.embedFont(await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf', import.meta.url)), { subset: true });
      const shared = ctx.register(ctx.obj({ Font: { F1: helv.ref, F2: own.ref } }));
      const pageOf = (content) => {
        const p = doc.addPage([595, 842]);
        p.node.set(PDFName.of('Resources'), shared);
        p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
      };
      pageOf(`BT /F1 12 Tf 72 760 Td (Account holder:) Tj ET BT /F2 16 Tf 72 720 Td ${own.encodeText('Wolfgang Tifflinger')} Tj ET`);
      pageOf('BT /F1 12 Tf 72 760 Td (General terms that everybody may read.) Tj ET');
      const bytes = await doc.save();
      eq((await programsOf(bytes)).length, 1, 'a font program to begin with');
      const result = await call(page, url, 'redactPdf', { name: 'listed-font.pdf', bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.6, bottom: 0.2 }] });
      eq((await programsOf(result.bytes)).length, 0, 'no font program left');
      assert((await fontsOf(result.bytes)).every((f) => f.letters === null && f.name === '/Helvetica'), 'nor a map: plain fonts only');
      assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2 looks and copies out as before');
    });

    await test('a font that a page that stays names /P or /Parent is still that page\'s font', async () => {
      // Names a PDF's maker chose for a font. Elsewhere /P and /Parent lead up to a page or a
      // field, and aren't followed: here they are the way to the font the page's text is in.
      const doc = await PDFDocument.create({ updateMetadata: false });
      doc.registerFontkit(fontkit);
      const ctx = doc.context;
      const own = await doc.embedFont(await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf', import.meta.url)), { subset: true });
      const texts = ['Wolfgang Tifflinger', 'Terms for all', 'Read them well'];
      for (const [i, name] of ['F2', 'P', 'Parent'].entries()) {
        const p = doc.addPage([595, 842]);
        p.node.set(PDFName.of('Resources'), ctx.register(ctx.obj({ Font: { [name]: own.ref } })));
        p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`BT /${name} 16 Tf 72 720 Td ${own.encodeText(texts[i])} Tj ET`)));
      }
      const bytes = await doc.save();
      const result = await call(page, url, 'redactPdf', { name: 'named-p.pdf', bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.6, bottom: 0.2 }] });
      eq((await programsOf(result.bytes)).length, 1, 'the font program is still there');
      assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2, whose font is named /P, looks and copies out as before');
      assert(await sameAs(page, url, bytes, result.bytes, 2), 'page 3, whose font is named /Parent, looks and copies out as before');
      const letters = (await fontsOf(result.bytes)).map((f) => f.letters).find((l) => l !== null) ?? '';
      assert(!/[WTi]fg/.test(letters) && !letters.includes('W'), `the letters only page 1 showed are gone from the map: ${letters}`);
    });

    await test('fonts that are not fully understood are left whole', async () => {
      // A Type 1 program (LibreOffice's Inter, tests/fixtures/redact/inter-type1.pdf), which a second
      // page uses too: its map loses the letters gone, its program stays byte for byte.
      const inter = await load(await readFile(join(root, 'tests', 'fixtures', 'redact', 'inter-type1.pdf')));
      const first = inter.getPages()[0];
      const second = inter.addPage([595, 842]);
      second.node.set(PDFName.of('Resources'), first.node.get(PDFName.of('Resources')));
      second.node.set(PDFName.of('Contents'), inter.context.register(inter.context.stream('BT 72 700 Td /F1 18 Tf <010203> Tj ET')));
      const type1 = await inter.save();
      const program = (doc) => decoded([...doc.context.enumerateIndirectObjects()].map(([, o]) => (o instanceof PDFDict ? o.lookup(PDFName.of('FontFile')) : null)).find((f) => f instanceof PDFRawStream));
      const one = await call(page, url, 'redactPdf', { name: 'type1.pdf', bytes: type1 }, { 0: [{ left: 0.1, top: 0.02, right: 0.9, bottom: 0.1 }] });
      assert(program(await load(one.bytes)).equals(program(await load(type1))), 'the Type 1 program is the same, byte for byte');
      eq((await fontsOf(one.bytes))[0].letters, 'Sig ', 'its map has the three letters page 2 shows, and the space');
      assert(await sameAs(page, url, type1, one.bytes, 1), 'page 2 looks and copies out as before');

      // A one-byte TrueType font with a named encoding (WinAnsi): which glyph a code leads to
      // then goes by the letters' names and the program's Unicode table, as each viewer reads
      // them. Its program stays byte for byte; the widths of the letters gone are gone.
      {
        const doc = await PDFDocument.create({ updateMetadata: false });
        const ctx = doc.context;
        const ttf = await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url));
        const descriptor = ctx.register(ctx.obj({
          Type: 'FontDescriptor', FontName: 'LiberationSans', Flags: 32, FontBBox: [-544, -303, 1302, 980], ItalicAngle: 0, Ascent: 905, Descent: -212,
          CapHeight: 729, StemV: 80, FontFile2: ctx.register(ctx.flateStream(ttf, { Length1: ttf.length })),
        }));
        const font = ctx.register(ctx.obj({
          Type: 'Font', Subtype: 'TrueType', BaseFont: 'LiberationSans', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126,
          Widths: Array(95).fill(556), FontDescriptor: descriptor,
        }));
        for (const text of ['Wolfgang Tifflinger', 'gnome']) {
          const p = doc.addPage([595, 842]);
          p.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font } }));
          p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`BT /F1 20 Tf 72 700 Td (${text}) Tj ET`)));
        }
        const bytes = await doc.save();
        const result = await call(page, url, 'redactPdf', { name: 'winansi.pdf', bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.6, bottom: 0.2 }] });
        const [after] = await programsOf(result.bytes);
        assert(after.bytes.equals(ttf), 'a TrueType program with a named encoding is the same, byte for byte');
        const widths = (await fontsOf(result.bytes))[0].dict.lookup(PDFName.of('Widths')).asArray().map((w) => w.asNumber());
        const widthOf = (c) => widths[c.charCodeAt(0) - 32];
        eq([...'Wolfgang Tifflinger'].map(widthOf), [...'Wolfgang Tifflinger'].map((c) => ('gnome '.includes(c) ? 556 : 0)), 'the widths of W, l, f... are gone, those of g, n, o, e and the space stay');
        eq(widthOf('m'), 556, "so does m's, and those of letters no page shows");
        eq(widthOf('Z'), 556, 'Z');
        assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2 looks and copies out as before');
      }

      // A composite font whose codes aren't its glyphs' numbers (another CMap), and a page that
      // stays whose content has an operator the PDF format hasn't, too many numbers for one, or
      // a name that leads nowhere: in each case every font is as it was, map and all. Text a
      // form shows with the font its page set is read: the map keeps its letters, and loses the rest.
      const untouched = async (name, encoding, staying, letters = null) => {
        const doc = await PDFDocument.create({ updateMetadata: false });
        doc.registerFontkit(fontkit);
        const ctx = doc.context;
        const font = await doc.embedFont(await readFile(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)), { subset: true });
        const shared = ctx.register(ctx.obj({
          Font: { F1: font.ref },
          XObject: { Fm: ctx.register(ctx.stream(`BT 72 600 Td ${font.encodeText('gnome')} Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842] })) },
        }));
        for (const content of [`BT /F1 20 Tf 72 700 Td ${font.encodeText('Wolfgang Tifflinger')} Tj ET`, staying(font)]) {
          const p = doc.addPage([595, 842]);
          p.node.set(PDFName.of('Resources'), shared);
          p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
        }
        await doc.flush();
        if (encoding) ctx.lookup(font.ref).set(PDFName.of('Encoding'), PDFName.of(encoding));
        const bytes = await doc.save();
        const result = await call(page, url, 'redactPdf', { name: `${name}.pdf`, bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.6, bottom: 0.2 }] });
        const [before] = (await fontsOf(bytes)).filter((f) => f.letters);
        const [after] = (await fontsOf(result.bytes)).filter((f) => f.letters);
        assert(await sameAs(page, url, bytes, result.bytes, 1), `${name}: page 2 looks and copies out as before`);
        if (letters !== null) {
          eq([...after.letters].sort().join(''), letters, `${name}: the letters left in the map`);
          return;
        }
        assert(after && decoded(after.map).equals(decoded(before.map)), `${name}: the map is the same`);
        assert((await programsOf(result.bytes))[0].bytes.equals((await programsOf(bytes))[0].bytes), `${name}: the program is the same`);
      };
      const plain = (font) => `BT /F1 20 Tf 72 700 Td ${font.encodeText('gnome')} Tj ET`;
      await untouched('another CMap', 'UniJIS-UCS2-H', plain);
      await untouched('an unknown operator', null, (font) => `${plain(font)} 1 2 3 unknownop`);
      await untouched('too many operands', null, (font) => `${plain(font)} 0 0 0 0 rg`);
      await untouched('a name that leads nowhere', null, (font) => `${plain(font)} /F9 Do`);
      await untouched('a form that shows text with the font its page set', null, () => 'q BT /F1 20 Tf ET /Fm Do Q', ' egmno');
    });

    await test('a Type 3 font keeps the drawings of the glyphs a page that stays shows', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const proc = (letter) => ctx.register(ctx.stream(`500 0 0 0 500 700 d1 0 0 500 700 re f % SECRET${letter}`));
      const type3 = ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 500, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        CharProcs: { a: proc('a'), b: proc('b'), c: proc('c') }, Encoding: { Type: 'Encoding', Differences: [97, 'a', 'b', 'c'] },
        FirstChar: 97, LastChar: 99, Widths: [500, 500, 500], Resources: {},
      }));
      const shared = ctx.register(ctx.obj({ Font: { T3: type3 } }));
      for (const text of ['abcab', 'aa']) {
        const p = doc.addPage([595, 842]);
        p.node.set(PDFName.of('Resources'), shared);
        p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`BT /T3 20 Tf 72 700 Td (${text}) Tj ET`)));
      }
      const bytes = await doc.save();
      const result = await call(page, url, 'redactPdf', { name: 'type3.pdf', bytes }, { 0: [{ left: 0.1, top: 0.1, right: 0.6, bottom: 0.2 }] });
      const all = (await everything(result.bytes)).join('\n');
      assert(all.includes('SECRETa') && !all.includes('SECRETb') && !all.includes('SECRETc'), "a's drawing stays, b's and c's are gone");
      const out = await load(result.bytes);
      const font = out.getPages()[1].node.Resources().lookup(PDFName.of('Font')).lookup(PDFName.of('T3'));
      eq(font.lookup(PDFName.of('Widths')).asArray().map((w) => w.asNumber()), [500, 0, 0], 'their widths too');
      // Their codes stay listed, as .notdef: a shorter or an empty list is read otherwise.
      eq(font.lookup(PDFName.of('Encoding')).lookup(PDFName.of('Differences')).asArray().map((v) => v.toString()), ['97', '/a', '/.notdef', '/.notdef'], 'and their names');
      assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2 looks as before');
    });

    await test("a font's map is cut entry by entry, and left alone when it isn't understood", async () => {
      const cut = (text, gone) => page.evaluate(async ({ src, text, gone }) => {
        const { withoutCodes } = await import(src);
        return withoutCodes(text, (code) => gone.includes(code));
      }, { src: new URL('app/js/engine/redact/fonts.js', url).href, text, gone });
      const head = '/CIDInit /ProcSet findresource begin\n1 begincodespacerange <00> <FF> endcodespacerange\n';
      const map = `${head}3 beginbfchar\n<01> <0041>\n<02> <0042>\n<03> <D83DDE00>\nendbfchar\n2 beginbfrange\n<10> <14> <0061>\n<20> <22> [<0031> <0032> <0033>]\nendbfrange\nendcmap`;
      eq(await cut(map, [0x50]), { text: map, changed: false }, 'nothing to drop: as it was');
      eq((await cut(map, [0x02, 0x12, 0x21])).text, `${head}2 beginbfchar\n<01> <0041>\n<03> <D83DDE00>\nendbfchar\n4 beginbfrange\n<10> <11> <0061>\n<13> <14> <0064>\n<20> <20> [<0031>]\n<22> <22> [<0033>]\nendbfrange\nendcmap`, 'entries dropped, ranges cut in two');
      eq((await cut(map, [0x01, 0x02, 0x03])).text, `${head}\n2 beginbfrange\n<10> <14> <0061>\n<20> <22> [<0031> <0032> <0033>]\nendbfrange\nendcmap`, 'a section left empty goes');
      // Counting up past the last byte, another map to build on, something that is no entry: not understood.
      eq(await cut(`${head}1 beginbfrange\n<10> <14> <00FE>\nendbfrange`, [0x11]), null, 'a range that counts past its last byte');
      eq(await cut(`/Other usecmap\n${map}`, [0x01]), null, 'usecmap');
      eq(await cut(`${head}1 beginbfchar\n<01> /A\nendbfchar`, [0x01]), null, 'a name where a letter belongs');
      eq(await cut(`${head}beginbfchar\n<01> <0041>\nendbfchar`, [0x01]), null, 'a section without its count');
      // pdf.js drops a lone last digit where the format adds a 0: each reads such an entry its own way.
      eq(await cut(`${head}1 beginbfrange\n<41> <45> <00410>\nendbfrange`, [0x42]), null, 'a range counted up from an odd number of digits');
      eq(await cut(`${head}2 beginbfchar\n<41> <0041>\n<042> <0042>\nendbfchar`, [0x41]), null, 'a code of an odd number of digits');
      // pdf.js takes a map without entries for none, and reads the codes kept another way: the lowest code stays, without its letter.
      eq((await cut(map, [0x01, 0x02, 0x03, 0x10, 0x11, 0x12, 0x13, 0x14, 0x20, 0x21, 0x22])).text, `${head}1 beginbfchar\n<01> <FFFD>\nendbfchar\n\nendcmap`, 'a map that would be left without any entry');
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

    await test('a field or comment of a redacted page stays for nothing that still names it', async () => {
      // Page 1 is redacted; page 2 stays, and still leads to what was on page 1 in every way a PDF
      // can: a button that resets a field it lists, a link that hides a comment, a field whose
      // parent the form's own list doesn't have, and a field with a widget on no page.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const p1 = doc.addPage([595, 842]);
      const p2 = doc.addPage([595, 842]);
      write(p2, 1, helv, 'A page that stays', 72, 760);
      const look1 = (text) => ctx.register(ctx.stream(`BT /Helv 12 Tf 2 6 Td (${text}) Tj ET`, {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 24], Resources: { Font: { Helv: helv.ref } },
      }));
      const widget = (pg, y, text, more = {}) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, y, 372, y + 24], P: pg.ref, F: 4, AP: { N: look1(text) }, ...more }));
      // A field apart from its widget, which a Reset button on page 2 lists.
      const nameWidget = widget(p1, 700, 'SECRET one');
      const name = ctx.register(ctx.obj({ FT: 'Tx', T: str('name'), V: str('SECRET one'), Kids: [nameWidget] }));
      ctx.lookup(nameWidget).set(PDFName.of('Parent'), name);
      const reset = widget(p2, 700, 'Reset', { FT: 'Btn', Ff: 65536, T: str('reset'), A: { S: 'ResetForm', Fields: [name] } });
      // A comment a link on page 2 hides.
      const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [72, 600, 372, 640], Contents: str('SECRET two'), DA: str('/Helv 12 Tf 0 g') }));
      const hide = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 600, 152, 620], A: { S: 'Hide', T: note, H: true } }));
      // Two fields under one parent that the form's list doesn't have (it lists the two themselves).
      const street = widget(p1, 500, 'SECRET three', { FT: 'Tx', T: str('street'), V: str('SECRET three') });
      const city = widget(p2, 500, 'public city', { FT: 'Tx', T: str('city'), V: str('public city') });
      const address = ctx.register(ctx.obj({ T: str('address'), Kids: [street, city] }));
      for (const kid of [street, city]) ctx.lookup(kid).set(PDFName.of('Parent'), address);
      // A field with a widget on page 1, one on no page (its page was deleted) and one that is no more.
      const shown = widget(p1, 400, 'SECRET four');
      const orphan = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, 400, 372, 424], F: 4, AP: { N: look1('SECRET four') } }));
      const twice = ctx.register(ctx.obj({ FT: 'Tx', T: str('twice'), V: str('SECRET four'), Kids: [shown, orphan, PDFRef.of(9999)] }));
      for (const kid of [shown, orphan]) ctx.lookup(kid).set(PDFName.of('Parent'), twice);
      p1.node.set(PDFName.of('Annots'), ctx.obj([nameWidget, note, street, shown]));
      p2.node.set(PDFName.of('Annots'), ctx.obj([reset, hide, city]));
      doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [name, reset, street, city, twice], DR: { Font: { Helv: helv.ref } } }));
      const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
      eq(leaksOf(await everything(bytes), 'secret').length >= 8, true, 'the source has the words');
      const result = await call(page, url, 'redactPdf', { name: 'kept-alive.pdf', bytes }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      await saveOutput('redact_kept_alive.pdf', result.bytes);
      eq(result.picturedPages, [0], 'only page 1 is a picture');
      const leaks = [...leaksOf(await everything(result.bytes), 'secret'), ...leaksOf(rawTexts(result.bytes), 'secret')];
      assert(!leaks.length, `still in the file: ${leaks.map((l) => l.slice(0, 120))}`);
      // Page 2 is as it was: its button still resets, its link still hides, its field has its value.
      const out = await load(result.bytes);
      const annotations = out.getPages()[1].node.lookup(PDFName.of('Annots')).asArray().map((r) => out.context.lookup(r));
      eq(annotations.map((a) => a.lookup(PDFName.of('Subtype')).asString()), ['/Widget', '/Link', '/Widget'], "page 2's annotations");
      eq(annotations[0].lookup(PDFName.of('A')).lookup(PDFName.of('S')).asString(), '/ResetForm', 'the button still resets');
      eq(annotations[1].lookup(PDFName.of('A')).lookup(PDFName.of('S')).asString(), '/Hide', 'the link still hides');
      eq(annotations[2].lookup(PDFName.of('V')).decodeText(), 'public city', "page 2's field keeps its value");
      const parent = annotations[2].lookup(PDFName.of('Parent'));
      eq(parent.lookup(PDFName.of('Kids')).size(), 1, 'its parent has it alone');
      const names = out.catalog.lookup(PDFName.of('AcroForm')).lookup(PDFName.of('Fields')).asArray().map((r) => out.context.lookup(r).lookup(PDFName.of('T')).decodeText());
      eq(names, ['reset', 'city'], 'the fields left in the form');
      eq((await look(page, url, result.bytes, 1)).sum, (await look(page, url, bytes, 1)).sum, 'page 2 looks the same');
    });

    await test('what a redacted page lists as an annotation but is none stays whole', async () => {
      // A broken PDF: page 1 lists among its annotations page 2's font, the form itself, a widget
      // whose parent is the page tree, a comment page 2 lists too, and a widget of a field that a
      // widget of page 2 belongs to, although the field lists only page 1's.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const bold = await doc.embedFont(StandardFonts.HelveticaBold);
      const p1 = doc.addPage([595, 842]);
      const p2 = doc.addPage([595, 842]);
      write(p1, 0, helv, 'SECRET', 72, 760);
      write(p2, 1, bold, 'Bold text that stays', 72, 600);
      const kept = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, 700, 272, 724], P: p2.ref, FT: 'Tx', T: str('kept'), V: str('kept value') }));
      const form = ctx.register(ctx.obj({ Fields: [kept] }));
      doc.catalog.set(PDFName.of('AcroForm'), form);
      const stray = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, 500, 272, 524], Parent: doc.catalog.get(PDFName.of('Pages')) }));
      const both = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [500, 700, 520, 720], Contents: str('public note') }));
      const owner = ctx.register(ctx.obj({ FT: 'Tx', T: str('owner'), V: str('owner value') }));
      const gone = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, 400, 272, 424], P: p1.ref, Parent: owner }));
      const stays = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, 400, 272, 424], P: p2.ref, Parent: owner }));
      ctx.lookup(owner).set(PDFName.of('Kids'), ctx.obj([gone]));
      p1.node.set(PDFName.of('Annots'), ctx.obj([bold.ref, form, stray, both, gone]));
      p2.node.set(PDFName.of('Annots'), ctx.obj([kept, both, stays]));
      const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
      const result = await call(page, url, 'redactPdf', { name: 'not-annotations.pdf', bytes }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      await saveOutput('redact_not_annotations.pdf', result.bytes);
      const out = await load(result.bytes);
      eq(out.getPageCount(), 2, 'both pages stay');
      eq(out.catalog.lookup(PDFName.of('AcroForm')).lookup(PDFName.of('Fields')).lookup(0).lookup(PDFName.of('V')).decodeText(), 'kept value', 'the form keeps its field');
      const annotations = out.getPages()[1].node.lookup(PDFName.of('Annots')).asArray().map((r) => out.context.lookup(r));
      eq(annotations[1].lookup(PDFName.of('Contents')).decodeText(), 'public note', 'the comment both pages list stays whole');
      eq(annotations[2].lookup(PDFName.of('Parent'))?.lookup(PDFName.of('V'))?.decodeText(), 'owner value', "page 2's widget keeps its field");
      assert(await sameAs(page, url, bytes, result.bytes, 1), 'page 2 looks and copies out the same');
    });

    await test("a redacted page's field without a name keeps nothing a button of a page that stays could still reach", async () => {
      // A field above a widget of page 1 has no name, type or value of its own: only its tooltip,
      // default value and choices. A Reset button on page 2 lists it.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const p1 = doc.addPage([595, 842]);
      const p2 = doc.addPage([595, 842]);
      write(p2, 1, helv, 'A page that stays', 72, 760);
      const gone = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, 700, 372, 724], P: p1.ref, FT: 'Ch', T: str('choice') }));
      const field = ctx.register(ctx.obj({ TU: str('SECRET tooltip'), DV: str('SECRET default'), Opt: [str('SECRET option')], Kids: [gone] }));
      ctx.lookup(gone).set(PDFName.of('Parent'), field);
      const reset = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [72, 700, 372, 724], P: p2.ref, FT: 'Btn', Ff: 65536, T: str('reset'), A: { S: 'ResetForm', Fields: [field] } }));
      p1.node.set(PDFName.of('Annots'), ctx.obj([gone]));
      p2.node.set(PDFName.of('Annots'), ctx.obj([reset]));
      doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [field, reset] }));
      const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
      eq(leaksOf(rawTexts(bytes), 'secret').length > 0, true, 'the source has the words');
      const result = await call(page, url, 'redactPdf', { name: 'nameless.pdf', bytes }, { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] });
      const leaks = [...leaksOf(await everything(result.bytes), 'secret'), ...leaksOf(rawTexts(result.bytes), 'secret')];
      assert(!leaks.length, `still in the file: ${leaks.map((l) => l.slice(0, 120))}`);
      const out = await load(result.bytes);
      eq(out.getPages()[1].node.lookup(PDFName.of('Annots')).lookup(0).lookup(PDFName.of('A')).lookup(PDFName.of('S')).asString(), '/ResetForm', 'the button still resets');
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

    await test('text on a line that is not level is found: a scan askew, a watermark', async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const filler = ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'elit', 'sed', 'do', 'magna', 'aliqua', 'ut', 'enim', 'minim'];
      // The text layer of a scan lying 3 degrees askew, as OCR writes it (Usugami's too): each
      // word from its own point of its line's tilted baseline, invisible. The name is further
      // along on each line.
      const askew = doc.addPage([595, 842]);
      const angle = (3 * Math.PI) / 180;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      let layer = 'BT 3 Tr /F1 11 Tf\n';
      const lines = 8;
      for (let k = 0; k < lines; k++) {
        const words = [];
        for (let i = 0; i < k; i++) words.push(filler[(i + k) % filler.length]);
        words.push('Wolfgang', 'Tifflinger');
        while (helv.widthOfTextAtSize(words.join(' '), 11) < 440) words.push(filler[(words.length + k) % filler.length]);
        let along = 0;
        for (const word of words) {
          layer += `${cos.toFixed(5)} ${sin.toFixed(5)} ${(-sin).toFixed(5)} ${cos.toFixed(5)} ${(60 + along * cos).toFixed(2)} ${(760 - k * 40 + along * sin).toFixed(2)} Tm (${word}) Tj\n`;
          along += helv.widthOfTextAtSize(`${word} `, 11);
        }
      }
      askew.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: helv.ref } }));
      askew.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`${layer}ET`)));
      // A watermark written across the page, in red, over level text.
      const marked = doc.addPage([595, 842]);
      marked.drawText('Agreement with Wolfgang Tifflinger of Vienna.', { x: 72, y: 780, size: 12, font: helv });
      marked.drawText('Licensed to Wolfgang Tifflinger', { x: 120, y: 250, size: 28, font: helv, color: RED, rotate: degrees(45) });
      const input = { name: 'askew.pdf', bytes: await doc.save() };
      const found = await call(page, url, 'findText', input, 'wolfgang tifflinger');
      const matches = (index) => new Set(found.filter((f) => f.pageIndex === index).map((f) => f.match)).size;
      eq(matches(0), lines, 'the name on every line of the scan askew');
      eq(matches(1), 2, 'the name in the level text and in the watermark');
      // The box of the watermark covers it, from corner to corner.
      const whole = await call(page, url, 'findText', input, 'Licensed to Wolfgang Tifflinger');
      eq(new Set(whole.map((f) => f.match)).size, 1, 'the watermark, as one match');
      assert((await look(page, url, input.bytes, 1, { scale: 2 })).red > 1000, 'the watermark is red to begin with');
      const result = await call(page, url, 'redactPdf', input, whole);
      eq((await look(page, url, result.bytes, 1, { scale: 2 })).red, 0, 'no red left of the watermark');
    });

    await test('a character that shows nothing, written as a space that takes no room, splits no word', async () => {
      // As Chromium prints a soft hyphen inside a word (also a zero-width space or non-joiner): its
      // font's space, with the character in an /ActualText span, and the next letters start where
      // that space did.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      // Letter by letter: a string's width has the font's kerning in it, which Tj doesn't apply.
      const w = (text) => [...text].reduce((sum, c) => sum + helv.widthOfTextAtSize(c, 14), 0).toFixed(3);
      const unseen = '/Span <</ActualText <FEFF00AD>>> BDC ( ) Tj EMC';
      const p = doc.addPage([595, 842]);
      p.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: helv.ref } }));
      p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream([
        'BT /F1 14 Tf 1 0 0 1 72 700 Tm (Hello Wolf) Tj', unseen, `${w('Hello Wolf')} 0 Td (gang Tiff) Tj`, unseen, `${w('gang Tiff')} 0 Td (linger here) Tj ET`,
        // A line drawn from right to left, letter by letter: its space is a space.
        'BT /F1 14 Tf 1 0 0 1 300 600 Tm (X) Tj 1 0 0 1 286 600 Tm ( ) Tj 1 0 0 1 272 600 Tm (Y) Tj ET',
      ].join('\n'))));
      const input = { name: 'unseen.pdf', bytes: await doc.save() };
      const [text] = await call(page, url, 'readPageTexts', input);
      assert(text.startsWith('Hello Wolfgang Tifflinger here'), `read as "${text}"`);
      assert(/X Y$/.test(text), `the space between X and Y stays: "${text}"`);
      const found = await call(page, url, 'findText', input, 'Wolfgang Tifflinger');
      eq(found.length, 1, 'the name, in one box');
      const r = found[0].rect;
      const start = 72 + Number(w('Hello '));
      assert(r.x < start && r.x > start - 6 && r.x + r.width > start + Number(w('Wolfgang Tifflinger')), `over the whole name: ${JSON.stringify(r)}`);
    });

    await test('Chinese and Japanese are found across line ends and down the page; unread pages are named', async () => {
      // Letters are told apart by a ToUnicode map; they need no shapes. z is a glyph the font
      // gives no letter for (U+FFFD).
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const letters = { a: '山', b: '田', c: '太', d: '郎', e: '様', f: '氏', g: '名', ' ': ' ', z: '\uFFFD' };
      const map = Object.entries(letters).map(([code, text]) => `<${code.charCodeAt(0).toString(16)}> <${text.charCodeAt(0).toString(16).padStart(4, '0')}>`);
      const toUnicode = ctx.register(ctx.stream([
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def',
        '1 begincodespacerange <00> <FF> endcodespacerange', `${map.length} beginbfchar`, ...map, 'endbfchar endcmap end end',
      ].join('\n')));
      const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', FirstChar: 32, LastChar: 127, Widths: Array(96).fill(1000), ToUnicode: toUnicode }));
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const pageOf = (content) => {
        const p = doc.addPage([595, 842]);
        p.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font, F2: helv.ref } }));
        p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(content)));
      };
      pageOf([
        // 氏名山田 / 太郎様: the name wrapped at the end of a line.
        'BT /F1 20 Tf 72 760 Td (fgab) Tj 0 -30 Td (cde) Tj ET',
        // 山田 太郎, written with a space.
        'BT /F1 20 Tf 72 640 Td (ab cd) Tj ET',
        // Down the page, each letter set on its own, as Chromium prints vertical writing.
        'BT /F1 20 Tf 1 0 0 1 400 760 Tm (a) Tj 1 0 0 1 400 738 Tm (b) Tj 1 0 0 1 400 716 Tm (c) Tj 1 0 0 1 400 694 Tm (d) Tj ET',
      ].join('\n'));
      pageOf('BT /F1 20 Tf 72 760 Td (ab) Tj (z) Tj ET');
      pageOf('BT /F2 20 Tf 72 760 Td (Plain words) Tj ET');
      const input = { name: 'cjk.pdf', bytes: await doc.save() };
      const found = await call(page, url, 'findText', input, '山田太郎');
      const byMatch = [...new Set(found.map((f) => f.match))].map((m) => found.filter((f) => f.match === m));
      eq(byMatch.length, 3, `three matches in "${(await call(page, url, 'readPageTexts', input))[0]}"`);
      assert(found.every((f) => f.pageIndex === 0), 'all on page 1');
      eq(byMatch[0].map((f) => Math.round(f.rect.y / 30)), [25, 24], 'the wrapped name: a box on each of its two lines');
      eq(byMatch[1].length, 1, 'the name with a space: one box');
      assert(byMatch[2].every((f) => f.rect.x < 400 && f.rect.x + f.rect.width > 420) && Math.min(...byMatch[2].map((f) => f.rect.y)) < 694, `down the page: ${JSON.stringify(byMatch[2].map((f) => f.rect))}`);
      eq((await call(page, url, 'findText', input, '山田 太郎')).length, found.length, 'typed with a space, the same');
      // The pages with text it can't read come with the list.
      const unread = (query) => page.evaluate(async ({ src, b64, query }) => {
        const { findText } = await import(src);
        const hits = await findText({ bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }, query);
        return { count: hits.length, unread: hits.unread };
      }, { src: new URL(ENGINE, url).href, b64: Buffer.from(input.bytes).toString('base64'), query });
      // 山田: three times on page 1 (twice on a line, once down the page: two boxes), once on page 2.
      eq(await unread('山田'), { count: 5, unread: [1] }, 'page 2 has a glyph that reads as nothing');
      eq(await unread('  '), { count: 0, unread: [] }, 'nothing looked for');
    });

    await test('vowel signs and tone marks set on their letters stay in the text', async () => {
      // Thai as PDF makers draw it: a mark takes no room, and is set back over its letter, at
      // the letter's end, or a little past it for the second of two; some come from another
      // font. Letters and marks are told apart by a ToUnicode map here; they need no shapes.
      const doc = await PDFDocument.create({ updateMetadata: false });
      const ctx = doc.context;
      const letters = { a: 'ก', b: 'ด', c: 'ส', d: 'ข', e: 'น', h: 'ש', i: 'ל', j: 'ם' };
      const marks = { m: 'ี', n: 'ุ', o: '์', p: 'ั', k: 'ָ' };
      const hex4 = (text) => [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
      const map = Object.entries({ ...letters, ...marks, ' ': ' ' }).map(([code, text]) => `<${code.charCodeAt(0).toString(16)}> <${hex4(text)}>`);
      const toUnicode = ctx.register(ctx.stream([
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def',
        '1 begincodespacerange <00> <FF> endcodespacerange', `${map.length} beginbfchar`, ...map, 'endbfchar endcmap end end',
      ].join('\n')));
      const widths = Array.from({ length: 96 }, (_, k) => (String.fromCharCode(32 + k) in marks ? 0 : 500));
      const font = () => ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', FirstChar: 32, LastChar: 127, Widths: widths, ToUnicode: toUnicode }));
      const p = doc.addPage([595, 842]);
      p.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: font(), F2: font() } }));
      p.node.set(PDFName.of('Contents'), ctx.register(ctx.stream([
        // Marks set back over their letters.
        'BT /F1 20 Tf 72 700 Td [(c) 250 (n) -250 (d) (b) 250 (m) -250] TJ ET',
        // A mark from another font, a little past its letter's end.
        'BT /F1 20 Tf 72 660 Td (a) Tj /F2 20 Tf [-40 (p) 40] TJ /F1 20 Tf (e) Tj ET',
        // Two marks on one letter: one at its end, one a little further on.
        'BT /F1 20 Tf 72 620 Td (b) Tj (m) Tj [-90 (o) 90] TJ (c) Tj ET',
        // Hebrew with a point, drawn from left to right as PDF makers do: the last letter first.
        'BT /F1 20 Tf 72 580 Td [(j) (i) (h) 250 (k) -250] TJ ET',
      ].join('\n'))));
      const input = { name: 'marks.pdf', bytes: await doc.save() };
      const [text] = await call(page, url, 'readPageTexts', input);
      for (const [word, y] of [['สุขดี', 700], ['กัน', 660], ['ดี์ส', 620]]) {
        const found = await call(page, url, 'findText', input, word);
        eq(found.length, 1, `${word} in "${text}"`);
        assert(Math.abs(found[0].rect.y + found[0].rect.height / 2 - (y + 6)) < 8, `${word} is boxed on its line: ${JSON.stringify(found[0].rect)}`);
      }
      // A word without its mark is another word.
      eq((await call(page, url, 'findText', input, 'กน')).length, 0, 'กน is not กัน');
      // Hebrew points are mostly not typed: the word is found without them, as before.
      eq((await call(page, url, 'findText', input, 'שלם')).length, 1, `Hebrew typed without its point in "${text}"`);
    });

    await test('the box of a match covers the letters of a font with a matrix of its own', async () => {
      // LibreOffice embeds an OpenType (CFF) font as Type 1 with the font's own matrix (Inter has
      // 2048 units to the em), while its /FontBBox is in thousandths of an em as ever. The fixture
      // is LibreOffice Writer's PDF of one line in Inter, 18 pt, the name in red:
      // Signed by <font color="#ff0000">Élodie Kjeldgaard</font> today.
      const bytes = new Uint8Array(await readFile(join(root, 'tests', 'fixtures', 'redact', 'inter-type1.pdf')));
      const input = { name: 'inter.pdf', bytes };
      const found = await call(page, url, 'findText', input, 'Élodie Kjeldgaard');
      eq(found.length, 1, 'one match');
      assert((await look(page, url, bytes, 0, { scale: 3 })).red > 1000, 'the name is red to begin with');
      const result = await call(page, url, 'redactPdf', input, found);
      const left = (await look(page, url, result.bytes, 0, { scale: 3 })).red;
      assert(left === 0, `${left} red pixels of the name still show`);
      // Still a line's box: from under the j and the g to over the accent.
      assert(found[0].rect.height > 18 && found[0].rect.height < 36, `the box is a line tall: ${found[0].rect.height}`);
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
