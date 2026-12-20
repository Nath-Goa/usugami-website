// PDF to images or text's engine (site/app/js/engine/from-pdf.js): pages drawn as JPG or PNG pictures
// as viewers show them (turned, cropped, with their filled-in fields), at the size chosen and no
// larger than the caps, named Report_p3.jpg; and the text of pages as one .txt file in reading
// order, a line of the page to a line of the file, an empty line between pages, with pages without
// text read by text recognition (a made-up one, and once the real one). Ported from the app's
// PageExportTest.kt (in Node) and PageExportDeviceTest.kt (in Chromium, Firefox and WebKit), with
// checks of our own: password-protected and damaged PDFs, Usugami's mark, accents drawn on their
// own, the PNG file itself, the page choice and the notes; and PDFBox's own readings (the app reads
// text with PDFBox) of PDFs made to try its rules for words, lines, accents, fonts' space widths and
// heights, and glyphs a font has no Unicode for. The PDFs are made up here with pdf-lib.
import { readFile } from 'node:fs/promises';
import { inflateSync, crc32 } from 'node:zlib';
import {
  PDFDocument, StandardFonts, PageSizes, degrees, rgb, PDFName, PDFArray, PDFDict, PDFString,
  decodePDFRawStream,
} from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { unzipSync } from 'fflate';
import { withPage, assert, runInPage } from './harness.mjs';
import * as X from '../site/app/js/engine/from-pdf/export.js';
import { markPdf } from '../site/app/js/engine/page-mark.js';
import { PageSelectionError } from '../site/app/js/engine/page-selection.js';

const ENGINE = 'app/js/engine/from-pdf.js';
const eq = (a, b, message) => assert(JSON.stringify(a) === JSON.stringify(b), `${message}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
const throwsWith = (fn, check, message) => {
  try {
    fn();
  } catch (e) {
    assert(check(e), `${message}: ${e?.name} ${e?.message}`);
    return;
  }
  throw new Error(`Assertion failed: ${message}: nothing was thrown`);
};
let passed = 0;
async function test(name, fn) {
  const started = performance.now();
  await fn();
  passed++;
  console.log(`  ok ${name} (${Math.round(performance.now() - started)} ms)`);
}
const startedAll = performance.now();

// ---- The app's unit tests (PageExportTest.kt), in Node ----

console.log('Sizes, names and text rules');

await test('image sizes follow the dpi within the caps', () => {
  const a4 = [595.28, 841.89];
  eq(X.pixelSize(...a4, X.IMAGE_SIZES.small), { width: 827, height: 1169, reduced: false }, 'small');
  eq(X.pixelSize(...a4, X.IMAGE_SIZES.medium), { width: 1654, height: 2339, reduced: false }, 'medium');
  eq(X.pixelSize(...a4, X.IMAGE_SIZES.large), { width: 2480, height: 3508, reduced: false }, 'large');

  // A0 at 300 dpi would be 9933 × 14043: as many pixels as the cap allows, in the page's shape.
  const a0 = X.pixelSize(2383.94, 3370.39, 300);
  assert(a0.reduced, 'A0 is reduced');
  const pixels = a0.width * a0.height;
  assert(pixels <= X.MAX_PIXELS && pixels > X.MAX_PIXELS * 0.999, `${pixels} pixels`);
  assert(Math.abs(a0.height - (a0.width * 3370.39) / 2383.94) <= 1, `${a0.width} × ${a0.height}`);

  // A strip 200 × 20000 points: the long side's cap holds.
  const strip = X.pixelSize(200, 20000, 300);
  assert(strip.reduced, 'the strip is reduced');
  eq(strip.height, X.MAX_SIDE, 'the strip\'s height');
  eq(strip.width, 81, 'the strip\'s width');

  // A page of a point, or less, still gets a pixel.
  eq(X.pixelSize(1, 1, 100), { width: 1, height: 1, reduced: false }, 'a point');
  eq(X.pixelSize(0.1, 0.1, 100), { width: 1, height: 1, reduced: false }, 'less than a point');
  eq(X.pixelSize(1, 100_000, 300), { width: 1, height: X.MAX_SIDE, reduced: true }, 'a thin page');
  for (const bad of [[0, 10], [10, -1], [NaN, 10], [Infinity, 10]]) {
    throwsWith(() => X.pixelSize(bad[0], bad[1], 100), (e) => e instanceof RangeError, `no size from ${bad}`);
  }

  // Each try after running out of memory has half the pixels, until the long side would be under 1000.
  const large = X.pixelSize(...a4, 300);
  const half = X.smaller(large);
  assert(half.reduced, 'the smaller one is reduced');
  const ratio = (half.width * half.height) / (large.width * large.height);
  assert(ratio <= 0.5 && ratio > 0.49, `${ratio}`);
  assert(Math.abs(half.height - (half.width * 841.89) / 595.28) <= 1, 'in the same shape');
  let size = large;
  let tries = 0;
  while (size) {
    assert(Math.max(size.width, size.height) >= X.MIN_LONG_SIDE, 'never under 1000 on the long side');
    size = X.smaller(size);
    tries++;
  }
  eq(tries, 4, '3508, 2480, 1753, 1239 on the long side');
  eq(X.smaller({ width: 700, height: 990, reduced: false }), null, 'too small to try smaller');
});

await test('images are named as Split names its pages', () => {
  eq(X.imageNames('Report', [0, 2, 9]), ['Report_p1', 'Report_p3', 'Report_p10'], 'Report');
  eq(X.imageNames('Report.pdf', [0, 2, 9]), ['Report_p1', 'Report_p3', 'Report_p10'], 'Report.pdf');
  eq(X.imageNames(' Report.JPG ', [0, 2, 9]), ['Report_p1', 'Report_p3', 'Report_p10'], 'Report.JPG');
  eq(X.imageNames('Report.jpeg', [0]), ['Report_p1'], 'Report.jpeg');
  eq(X.imageNames('', [0]), ['Usugami_p1'], 'blank');
  eq(X.imageNames('.png', [0]), ['Usugami_p1'], '.png');
  eq(X.imageNames('a/b:c', [1]), ['a_b_c_p2'], 'unsafe characters');

  // A long name is cut once, alike for all, so the images sort together.
  const long = X.imageNames('x'.repeat(300), [0, 9, 99]);
  const bases = new Set(long.map((n) => n.slice(0, n.lastIndexOf('_p'))));
  eq(bases.size, 1, 'one base');
  eq(long.map((n) => n.slice([...bases][0].length)), ['_p1', '_p10', '_p100'], 'their endings');
  assert(long.every((n) => Buffer.byteLength(n) <= 200), 'at most 200 bytes');

  eq(X.imagesName('Report'), 'Report_images', 'images name');
  eq(X.imagesName('Report.png'), 'Report_images', 'images name without .png');
  eq(X.imagesName('Report.PDF'), 'Report_images', 'images name without .PDF');
  eq(X.imagesName('  '), 'Usugami_images', 'images name when blank');
});

await test('a line is cleaned, and text is a letter or a digit', () => {
  eq(X.cleanLine('ﬁne ofﬁce'), 'fine office', 'ligatures');
  // The Arabic lam-alef ligature, in its final shape, is the two letters.
  eq(X.cleanLine('ﻻ'), 'لا', 'lam-alef');
  eq(X.cleanLine('a\u0007b\uFFFDc\td\uFFFC'), 'abc\td', 'controls');
  eq(X.cleanLine('  indented  \t '), '  indented', 'trimmed at the end only');
  eq(X.cleanLine('hyphen-'), 'hyphen-', 'a hyphen stays');
  // A byte order mark, which a ToUnicode map can put before each letter, isn't text.
  eq(X.cleanLine('a\uFEFFb'), 'ab', 'byte order mark');
  // A vowel mark's presentation form (fatha, U+FE76) is the mark on its letter, with no space between.
  eq(X.cleanLine('\u0643\uFE76'), '\u0643\u064E', 'fatha');
  // Only presentation forms change: "²", "½" and full-width letters stay as they are.
  eq(X.cleanLine('x² ½ ＡＢ'), 'x² ½ ＡＢ', 'other compatibility forms');
  // "Allah" after an alef doesn't get a second alef.
  eq(X.cleanLine('اﷲ'), 'الله', 'Allah');

  assert(!X.hasText(''), 'empty');
  assert(!X.hasText(' \n'), 'spaces');
  assert(!X.hasText('•—…'), 'punctuation');
  for (const t of ['a', '٣', '7', '東']) assert(X.hasText(t), t);

  const gap = (before, after) => X.wordGap(before.codePointAt(0), after.codePointAt(0));
  eq(gap('a', 'b'), ' ', 'a b');
  eq(gap('東', 'T'), ' ', '東 T');
  eq(gap('7', '年'), ' ', '7 年');
  eq(gap('東', '京'), '', '東京');
  eq(gap('。', 'あ'), '', '。あ');
  eq(gap('コ', 'ー'), '', 'コー');
  // Full-width punctuation, and half-width kana's long vowel mark.
  eq(gap('\u597D', '\uFF0C'), '', 'full-width comma after');
  eq(gap('\uFF0C', '\u4E16'), '', 'full-width comma before');
  eq(gap('\uFF7A', '\uFF70'), '', 'half-width kana');
  eq(gap('a', '\uFF0C'), ' ', 'Latin and a full-width comma');
  // Korean puts spaces between its words.
  eq(gap('한', '국'), ' ', 'Korean');
  eq(X.wordGap(-1, '東'.codePointAt(0)), ' ', 'nothing before');
});

await test('text file names, page lists and the preview', () => {
  eq(X.textBaseName('Report'), 'Report', 'Report');
  eq(X.textBaseName('Report.txt'), 'Report', 'Report.txt');
  eq(X.textBaseName('Report.TXT '), 'Report', 'Report.TXT');
  eq(X.textBaseName('Report.pdf'), 'Report', 'Report.pdf');
  eq(X.textBaseName(''), 'Usugami', 'blank');
  eq(X.textBaseName('.txt'), 'Usugami', '.txt');

  eq(X.pagesListed([6, 2, 4, 5, 4]), '3,5-7', 'listed');
  const odd = X.pagesListed(Array.from({ length: 200 }, (_, i) => i * 2));
  assert(odd.length <= 40, odd);
  assert(odd.startsWith('1,3,5,') && odd.endsWith(',…,399'), odd);

  eq(X.textPreview('short\ntext'), 'short\ntext', 'a short text');
  // Lines of 100 characters with their line breaks: cut at the last break within the limit.
  const lines = Array.from({ length: 300 }, () => `${'x'.repeat(99)}\n`).join('');
  const preview = X.textPreview(lines);
  assert(preview.length <= X.PREVIEW_CHARS, 'within the limit');
  eq(preview.length, 19_999, 'cut at a line break');
  assert(lines.startsWith(`${preview}\n`), 'its beginning');
  // One long line of emoji, each two chars, with the limit falling inside one: it is left out whole.
  const emoji = `a${'😀'.repeat(15_000)}`;
  const cut = X.textPreview(emoji);
  eq(cut.length, X.PREVIEW_CHARS - 1, 'cut before the emoji');
  const last = cut.charCodeAt(cut.length - 1);
  assert(!(last >= 0xd800 && last <= 0xdbff), 'not half an emoji');

  eq(X.PREVIEW_CHARS, 20_000, 'shown');
  eq(X.COPY_MAX_CHARS, 200_000, 'copied');
  assert(X.canCopy('x'.repeat(200_000)) && !X.canCopy('x'.repeat(200_001)), 'copied up to 200,000 characters');
});

await test('recognized lines come in reading order', () => {
  const box = (left, top, right, bottom) => [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
  const bottomFirst = [
    { text: 'third line', corners: box(0, 200, 400, 220) },
    { text: 'second line', corners: box(0, 100, 400, 120) },
    { text: '  first line ', corners: box(0, 0, 400, 20) },
  ];
  eq(X.textOfLines(bottomFirst), 'first line\nsecond line\nthird line\n', 'top first');

  // Two columns of four lines, given row by row: the left column, then the right one.
  const rows = [];
  for (let row = 0; row < 4; row++) {
    const top = row * 30;
    rows.push({ text: `left ${row + 1}`, corners: box(0, top, 200, top + 20) }, { text: `right ${row + 1}`, corners: box(300, top, 500, top + 20) });
  }
  eq(X.textOfLines(rows), [1, 2, 3, 4].map((n) => `left ${n}\n`).join('') + [1, 2, 3, 4].map((n) => `right ${n}\n`).join(''), 'columns');

  const empty = [
    { text: 'words', corners: box(0, 0, 200, 20) },
    { text: '   ', corners: box(0, 30, 200, 50) },
    { text: '\u0007\u0008', corners: box(0, 60, 200, 80) },
  ];
  eq(X.textOfLines(empty), 'words\n', 'empty lines dropped');
  eq(X.textOfLines([]), '', 'no lines');

  // A page photographed at a slant: its lines still come top first.
  const turn = (corners, angle) => corners.map(({ x, y }) => ({ x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) }));
  const slanted = bottomFirst.map((l) => ({ ...l, corners: turn(l.corners, 0.2) }));
  eq(X.textOfLines(slanted), 'first line\nsecond line\nthird line\n', 'slanted');
  // Pieces of one line, given right first: left to right.
  eq(X.textOfLines([{ text: 'world', corners: box(220, 0, 400, 20) }, { text: 'Hello', corners: box(0, 0, 200, 20) }]), 'Hello\nworld\n', 'pieces of a line');
});

await test('the pages chosen, as typed or tapped', () => {
  eq(X.exportPages('', 4), [0, 1, 2, 3], 'all while empty');
  eq(X.exportPages(' \t', 4), [0, 1, 2, 3], 'all while blank');
  eq(X.exportPages('5,1,3-4', 6), [0, 2, 3, 4], 'typed, in page order');
  eq(X.exportPages('2,2,2', 3), [1], 'each once');
  for (const [typed, key] of [['1-', 'pdf_pages_format'], ['9', 'pdf_pages_range'], ['4-2', 'pdf_pages_reversed']]) {
    throwsWith(() => X.exportPages(typed, 6), (e) => e instanceof PageSelectionError && e.key === key, `"${typed}" says ${key}`);
  }
  eq(X.chosenPages('', 6), [], 'none chosen while empty');
  eq(X.chosenPages('3-4', 6), [2, 3], 'chosen');
  eq(X.chosenPages('3-', 6), [], 'none while it can\'t be read');
  eq(X.tapPage('', 6, 4), '5', 'a tap chooses a page');
  eq(X.tapPage('5', 6, 1), '2,5', 'kept in page order');
  eq(X.tapPage('2-5', 6, 2), '2,4-5', 'a tap on a chosen page takes it away');
  eq(X.tapPage('2,', 6, 0), '2,', 'left as it is while it can\'t be read');
  eq(X.pagesLabel('', 12), { key: 'export_pages_all', args: [] }, 'all pages');
  eq(X.pagesLabel('1,3-4', 12), { key: 'export_pages_count', args: [3, 12] }, '3 of 12');
  eq(X.pagesLabel('1-', 12), { key: 'export_pages_count', args: [0, 12] }, 'none while it can\'t be read');
  eq(X.exampleImageName('Report', '', 12), 'Report_p3', 'the third page');
  eq(X.exampleImageName('Report', '', 2), 'Report_p2', 'the last of two');
  // Cut as the run's images are cut, for the longest page number among them.
  const long = 'y'.repeat(300);
  eq(X.exampleImageName(long, '', 1000), X.imageNames(long, [2, 999])[0], 'cut as the run cuts it');
  eq(X.exampleImageName(long, '1-9', 1000), X.imageNames(long, [2, 8])[0], 'cut for the pages typed');
  eq(X.defaultExportName({ name: 'Report.pdf' }), 'Report', 'the PDF\'s name');
  eq(X.defaultExportName({ name: 'a:b.pdf' }), 'a_b', 'made safe');
  eq(X.defaultExportName({}), 'Usugami', 'no name');
});

await test('the notes and the progress lines', () => {
  eq(X.exportNotes({ withoutText: [2, 3, 5], read: [], failed: [], formsOrComments: true }, { readScans: false }), [
    { key: 'export_no_text_off', count: 3, args: [3, '3-4,6'] },
    { key: 'export_forms_left_out', args: [] },
  ], 'switch off');
  eq(X.exportNotes({ withoutText: [5], read: [1, 2], failed: [7], formsOrComments: false }, { readScans: true }), [
    { key: 'export_no_text_found', count: 1, args: [1, '6'] },
    { key: 'export_ocr_failed_pages', count: 1, args: [1, '8'] },
    { key: 'export_scans_read', count: 2, args: [2, '2-3'] },
  ], 'switch on');
  eq(X.exportNotes({ reduced: [1] }), [{ key: 'export_images_reduced', count: 1, args: [1, '2'] }], 'images');
  eq(X.exportNotes({ withoutText: [], read: [], failed: [], formsOrComments: false }), [], 'nothing to say');
  eq(X.progressLines(1, 5, 'images'), [{ key: 'export_progress_image', args: [2, 5] }], 'images');
  eq(X.progressLines(0, 5, 'text'), [{ key: 'export_progress_text', args: [1, 5] }], 'text');
  eq(X.progressLines(1, 2, 'scans'), [{ key: 'export_progress_scans', args: [2, 2] }], 'scans');
  eq(X.progressLines(40, 100, 'download').map((l) => l.key), ['ocr_downloading', 'ocr_download_percent', 'ocr_download_note'], 'download');
});

// ---- PDFs to work on ----

const A4 = PageSizes.A4;

async function newDoc() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  return { doc, helv: await doc.embedFont(StandardFonts.Helvetica) };
}

/** The app's writeText: Helvetica 14 at (72, 700) unless told otherwise. */
function writeText(page, font, text, x = 72, y = 700, more = {}) {
  page.drawText(text, { x, y, size: 14, font, ...more });
}

/** An A4 page with a black square 100 points wide in its top-left corner. */
function squarePage(doc) {
  const page = doc.addPage(A4);
  page.drawRectangle({ x: 0, y: A4[1] - 100, width: 100, height: 100, color: rgb(0, 0, 0) });
  return page;
}

/** A page with a filled square on it: contents, but no text. */
function drawnPage(doc) {
  const page = doc.addPage(A4);
  page.drawRectangle({ x: 100, y: 100, width: 200, height: 200, color: rgb(0, 0, 0) });
  return page;
}

/** A Type 0 font naming a CJK encoding and collection, nothing embedded (the app's cjkFont). */
function cjkFont(doc, encoding, ordering, supplement) {
  const ctx = doc.context;
  const descriptor = ctx.obj({
    Type: 'FontDescriptor', FontName: 'Usugami-Test', Flags: 6, FontBBox: [0, -120, 1000, 880], ItalicAngle: 0,
    Ascent: 880, Descent: -120, CapHeight: 700, StemV: 80,
  });
  const descendant = ctx.obj({
    Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'Usugami-Test',
    CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of(ordering), Supplement: supplement },
    FontDescriptor: descriptor, DW: 1000,
  });
  return ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'Type0', BaseFont: `Usugami-Test-${encoding}`, Encoding: encoding,
    DescendantFonts: [ctx.register(descendant)],
  }));
}

/** Sets a page's content to `text`, its resources to `resources`. */
function setContent(doc, page, text, resources) {
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream(text)));
  if (resources) page.node.set(PDFName.of('Resources'), doc.context.obj(resources));
}

/** One of the standard 14 fonts, not embedded, in WinAnsi unless told otherwise. */
const standardFont = (doc, base, more = {}) => doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: base, Encoding: 'WinAnsiEncoding', ...more }));

/** A ToUnicode map with `body` (its bfchar and bfrange blocks). */
const toUnicodeMap = (doc, body) => doc.context.register(doc.context.stream(
  '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Usugami-UCS def /CMapType 2 def\n' +
  `1 begincodespacerange <0000> <FFFF> endcodespacerange\n${body}\nendcmap CMapName currentdict /CMap defineresource pop end end`));

// ---- The engine in a browser ----

/**
 * Runs `fn` of the engine in the page on `input`: { result, progress: [[stage, done, total]...],
 * error: { name, key, args, wrong, page, recognitionFailed, message } | null, ocr }. `spec`: abortAt
 * [stage, done] aborts as that progress is told; fake: a made-up text recognition, { lines:
 * [[text, top]...] or per picture [[[text, top]...]...], fail: [picture...] | 'all', gone: picture,
 * readyFails: key, wait: true (reads until cancelled, aborting the run as it starts to), download:
 * [[bytes, total]...] told as it gets ready }; abortAfterMs: aborts that long after the start;
 * abortWhileDrawing: as pdf.js starts drawing a page (its background or a filled shape), however
 * fast the browser draws;
 * canvasLimit: canvases of more pixels can't be made (for the rest of the page's life).
 */
async function run(page, url, fn, input, options = {}, spec = {}) {
  const enc = (bytes) => Buffer.from(bytes).toString('base64');
  const out = await page.evaluate(async ({ src, fn, input, options, spec }) => {
    const toB64 = (bytes) => {
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    };
    const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    if (spec.canvasLimit && !globalThis.__limited) {
      // A browser that can't make canvases of more than canvasLimit pixels, as one short of memory.
      const Real = globalThis.OffscreenCanvas;
      if (typeof Real === 'function') {
        globalThis.OffscreenCanvas = class extends Real {
          constructor(width, height) {
            if (width * height > globalThis.__limited) throw new RangeError('Canvas too large');
            super(width, height);
          }
        };
      }
      const create = Document.prototype.createElement;
      Document.prototype.createElement = function (name, ...more) {
        const made = create.call(this, name, ...more);
        if (String(name).toLowerCase() !== 'canvas') return made;
        const real = made.getContext.bind(made);
        made.getContext = (...args) => (made.width * made.height > globalThis.__limited ? null : real(...args));
        return made;
      };
    }
    if (spec.canvasLimit) globalThis.__limited = spec.canvasLimit;
    const mod = await import(src);
    const { UserError } = await import(new URL('../core/errors.js', src).href);
    const progress = [];
    const controller = new AbortController();
    if (spec.abortAfterMs) setTimeout(() => controller.abort(), spec.abortAfterMs);
    // The engine fills a new canvas white itself (one fillRect); pdf.js's own drawing comes after it.
    const drawn = [globalThis.CanvasRenderingContext2D, globalThis.OffscreenCanvasRenderingContext2D]
      .filter(Boolean).map((c) => [c.prototype, c.prototype.fill, c.prototype.fillRect]);
    const undraw = () => { for (const [p, fill, fillRect] of drawn) Object.assign(p, { fill, fillRect }); };
    if (spec.abortWhileDrawing) {
      let rects = 0;
      const drawing = () => { undraw(); controller.abort(); };
      for (const [p, fill, fillRect] of drawn) {
        p.fill = function (...args) { drawing(); return fill.apply(this, args); };
        p.fillRect = function (...args) { if (++rects === 2) drawing(); return fillRect.apply(this, args); };
      }
    }
    const ocr = { readied: 0, pictures: 0, sizes: [], terminated: 0, language: null };
    const hooks = {
      signal: controller.signal,
      onProgress: (done, total, stage) => {
        progress.push([stage, done, total]);
        if (spec.abortAt && spec.abortAt[0] === stage && spec.abortAt[1] === done) controller.abort();
      },
    };
    if (spec.fake) {
      const f = spec.fake;
      const line = ([text, top]) => ({ text, corners: [{ x: 100, y: top }, { x: 900, y: top }, { x: 900, y: top + 40 }, { x: 100, y: top + 40 }] });
      hooks.createRecognizer = async (language, ready) => {
        ocr.readied++;
        ocr.language = language;
        for (const [done, total] of f.download ?? []) ready.onProgress?.(done, total);
        if (f.readyFails) throw new UserError(f.readyFails);
        return {
          async recognize(picture, { signal } = {}) {
            const n = ocr.pictures++;
            ocr.sizes.push([picture.width, picture.height]);
            if (f.wait) {
              controller.abort();
              await new Promise((resolve, reject) => {
                if (signal?.aborted) reject(new Error('Cancelled'));
                signal?.addEventListener('abort', () => reject(new Error('Cancelled')));
              });
            }
            if (f.gone === n) throw new UserError('ocr_problem_failed');
            if (f.fail === 'all' || (Array.isArray(f.fail) && f.fail.includes(n))) throw new Error('Can\'t read this one');
            const lines = Array.isArray(f.lines?.[0]?.[0]) ? (f.lines[n] ?? []) : (f.lines ?? []);
            return { width: picture.width, height: picture.height, lines: lines.map(line) };
          },
          terminate() { ocr.terminated++; },
        };
      };
    }
    const decoded = { ...input, bytes: fromB64(input.bytes), ...(input.viewBytes ? { viewBytes: fromB64(input.viewBytes) } : {}) };
    try {
      const result = await mod[fn](decoded, options, hooks);
      const plain = (file) => ({ ...file, bytes: toB64(file.bytes) });
      if (result.files) result.files = result.files.map(plain);
      if (result.file) result.file = plain(result.file);
      return { result, progress, error: null, ocr };
    } catch (e) {
      return {
        result: null, progress, ocr,
        error: { name: e?.name, key: e?.key, args: e?.args, wrong: e?.wrong, page: e?.page, recognitionFailed: e?.recognitionFailed, message: String(e?.message ?? e) },
      };
    } finally {
      undraw();
    }
  }, {
    src: new URL(ENGINE, url).href, fn, options, spec,
    input: { ...input, bytes: enc(input.bytes), ...(input.viewBytes ? { viewBytes: enc(input.viewBytes) } : {}) },
  });
  const dec = (file) => ({ ...file, bytes: new Uint8Array(Buffer.from(file.bytes, 'base64')) });
  if (out.result?.files) out.result.files = out.result.files.map(dec);
  if (out.result?.file) out.result.file = dec(out.result.file);
  return out;
}

/** The result, or a failure naming the error. */
function ok(out, what) {
  assert(!out.error, `${what}: ${JSON.stringify(out.error)}`);
  return out.result;
}

const textOf = (file) => new TextDecoder().decode(file.bytes);

/**
 * An image file decoded in the page: { width, height, type, at: [[r, g, b, a] for each of `points`],
 * dark: whether each of `areas` ([left, top, right, bottom]) has a dark pixel, inked: how many of
 * each area's pixels aren't white (red, green and blue less than 740 together) }.
 */
async function look(page, file, points = [], areas = []) {
  return page.evaluate(async ({ b64, type, points, areas }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const px = (x, y) => Array.from(data.subarray((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 4));
    const sum = (x, y) => px(x, y).slice(0, 3).reduce((s, v) => s + v, 0);
    const dark = areas.map(([l, t, r, b]) => {
      for (let y = t; y < b; y++) for (let x = l; x < r; x++) if (sum(x, y) < 3 * 64) return true;
      return false;
    });
    const inked = areas.map(([l, t, r, b]) => {
      let n = 0;
      for (let y = t; y < b; y++) for (let x = l; x < r; x++) if (sum(x, y) < 740) n++;
      return n;
    });
    return { width: canvas.width, height: canvas.height, at: points.map(([x, y]) => px(x, y)), dark, inked };
  }, { b64: Buffer.from(file.bytes).toString('base64'), type: file.type, points, areas });
}

/** The first quantization table of a JPEG file (its DQT segment), or null. */
function quantization(bytes) {
  for (let i = 2; i + 4 <= bytes.length;) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xdb) return [...bytes.subarray(i + 4, i + 2 + length)];
    if (marker === 0xda) return null;
    i += 2 + length;
  }
  return null;
}

const isDark = ([r, g, b]) => r + g + b < 3 * 64;
const isLight = ([r, g, b]) => r + g + b > 3 * 200;

/** The chunks of a PNG file, their checksums checked: [{ type, data }]. */
function pngChunks(bytes) {
  const buf = Buffer.from(bytes);
  eq([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'the PNG signature');
  const chunks = [];
  for (let at = 8; at < buf.length;) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + length);
    eq(buf.readUInt32BE(at + 8 + length), crc32(buf.subarray(at + 4, at + 8 + length)), `the ${type} checksum`);
    chunks.push({ type, data });
    at += 12 + length;
  }
  return chunks;
}

async function engineChecks(browser, { viewport, realOcr = false } = {}) {
  await withPage(async (page, url) => {
    await page.goto(url + 'robots.txt');
    console.log(`Engine in ${browser}`);

    await test('images show pages as viewers do', async () => {
      const { doc } = await newDoc();
      squarePage(doc);
      squarePage(doc).setRotation(degrees(90));
      squarePage(doc).setCropBox(0, A4[1] / 2, A4[0], A4[1] / 2);
      const input = { name: 'squares.pdf', bytes: await doc.save() };
      const out = await run(page, url, 'pdfToImages', input, { pages: [0, 1, 2], format: 'jpg', size: 'small', name: 'X' });
      const result = ok(out, 'images');
      eq(result.files.map((f) => f.name), ['X_p1.jpg', 'X_p2.jpg', 'X_p3.jpg'], 'names');
      eq(result.files.map((f) => [f.type, f.pageCount, f.page]), [['image/jpeg', 1, 0], ['image/jpeg', 1, 1], ['image/jpeg', 1, 2]], 'types');
      eq(result.reduced, [], 'no page is too big at 100 dpi');
      eq(result.zipName, 'X_images', 'their ZIP\'s name');
      eq(out.progress, [['images', 0, 3], ['images', 1, 3], ['images', 2, 3]], 'progress before each page');
      // The shown sizes × 100 / 72: A4 upright, A4 turned (landscape), and the top half of A4.
      const [upright, turned, cropped] = await Promise.all(result.files.map((f) => look(page, f, [[30, 30]])));
      eq([upright, turned, cropped].map((l) => [l.width, l.height]), [[827, 1169], [1169, 827], [827, 585]], 'sizes');
      eq(result.files.map((f) => [f.width, f.height]), [[827, 1169], [1169, 827], [827, 585]], 'sizes told');
      assert(result.files.every((f) => f.bytes[0] === 0xff && f.bytes[1] === 0xd8), 'JPEG files');
      // At quality 90: the quantization table this browser's encoder makes at 0.9 (another quality makes another).
      const encoded = await page.evaluate(async (src) => {
        const { newCanvas, context2d, canvasToBlob } = await import(src);
        const canvas = newCanvas(64, 64);
        const context = context2d(canvas);
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, 64, 64);
        const out = {};
        for (const quality of [0.9, 0.4]) out[quality] = Array.from(new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality)).arrayBuffer()));
        return out;
      }, new URL('app/js/engine/images/canvas.js', url).href);
      const ninety = quantization(Uint8Array.from(encoded['0.9']));
      assert(ninety && JSON.stringify(ninety) !== JSON.stringify(quantization(Uint8Array.from(encoded['0.4']))), 'another quality, another table');
      assert(result.files.every((f) => JSON.stringify(quantization(f.bytes)) === JSON.stringify(ninety)), 'encoded at quality 90');
      const at = async (file, points) => (await look(page, file, points)).at;
      const [u1, u2, u3] = await at(result.files[0], [[30, 30], [797, 30], [30, 1139]]);
      assert(isDark(u1), 'the square is at the top left');
      assert(isLight(u2) && isLight(u3), 'the rest is white');
      // Turned a quarter clockwise, the page's top-left corner is at the top right.
      const [t1, t2, t3] = await at(result.files[1], [[1139, 30], [30, 30], [30, 797]]);
      assert(isDark(t1), 'the turned page\'s square is at the top right');
      assert(isLight(t2) && isLight(t3), 'the rest of the turned page is white');
      const [c1, c2, c3] = await at(result.files[2], [[30, 30], [797, 30], [30, 555]]);
      assert(isDark(c1), 'the crop box\'s top half keeps the square');
      assert(isLight(c2) && isLight(c3), 'the rest of the cropped page is white');
    });

    await test('a PNG of a protected PDF with a filled form', async () => {
      const { doc, helv } = await newDoc();
      const p = doc.addPage(A4);
      const form = doc.getForm();
      const field = form.createTextField('name');
      field.setText('Jane Example');
      field.addToPage(p, { x: 72, y: 600, width: 250, height: 24, font: helv, borderWidth: 0 });
      form.updateFieldAppearances(helv);
      doc.addPage([5000, 5000]);
      doc.encrypt({ userPassword: 'user', ownerPassword: 'owner' });
      const bytes = await doc.save();

      const missing = await run(page, url, 'pdfToImages', { name: 'Form.pdf', bytes }, { format: 'png' });
      eq([missing.error?.name, missing.error?.wrong], ['PasswordError', false], 'a password is needed');
      const wrong = await run(page, url, 'pdfToImages', { name: 'Form.pdf', bytes, password: 'nope' }, { format: 'png' });
      eq([wrong.error?.name, wrong.error?.wrong], ['PasswordError', true], 'a wrong password is told');

      const out = await run(page, url, 'pdfToImages', { name: 'Form.pdf', bytes, password: 'user' }, { pages: [0, 1], format: 'png', size: 'large', name: 'Form.pdf' });
      const result = ok(out, 'PNG');
      eq(result.files.map((f) => f.name), ['Form_p1.png', 'Form_p2.png'], 'names');
      const png = result.files[0];
      eq(png.type, 'image/png', 'type');
      // The colour type in the PNG's header: 2 is red, green and blue, without alpha.
      eq(png.bytes[25], 2, 'red, green and blue');
      eq(png.bytes[24], 8, '8 bits a sample');
      const chunks = pngChunks(png.bytes);
      eq(chunks.map((c) => c.type), ['IHDR', 'IDAT', 'IEND'], 'chunks');
      const raw = inflateSync(chunks[1].data);
      eq(raw.length, (2480 * 3 + 1) * 3508, 'a filter byte and three bytes a pixel, every row');
      assert([...Array(3508).keys()].every((y) => raw[y * (2480 * 3 + 1)] <= 4), 'a known filter on every row');
      // The "name" field, at 72, 600 to 322, 624 points, shows its value.
      const perPoint = 300 / 72;
      const area = [72 * perPoint, (A4[1] - 624) * perPoint, 322 * perPoint, (A4[1] - 600) * perPoint].map(Math.trunc);
      const decoded = await look(page, png, [[10, 10]], [area]);
      eq([decoded.width, decoded.height], [2480, 3508], 'size');
      assert(isLight(decoded.at[0]), 'white paper');
      assert(decoded.dark[0], 'the field\'s value is drawn');

      // 5000 points square at 300 dpi would be 20,833 pixels a side.
      eq(result.reduced, [1], 'the huge page is reduced');
      const huge = result.files[1];
      eq(huge.width, huge.height, 'square');
      assert(huge.width <= X.MAX_SIDE, 'within the side cap');
      const pixels = huge.width * huge.height;
      assert(pixels <= X.MAX_PIXELS && pixels > X.MAX_PIXELS * 0.99, `${pixels} pixels`);
      const hugeHeader = pngChunks(huge.bytes)[0].data;
      eq([hugeHeader.readUInt32BE(0), hugeHeader.readUInt32BE(4)], [huge.width, huge.height], 'its header says so');
    });

    await test('cancelling stops before the next page', async () => {
      const { doc, helv } = await newDoc();
      for (const word of ['ONE', 'TWO', 'THREE', 'FOUR']) writeText(doc.addPage(A4), helv, `PAGE ${word}`);
      const input = { name: 'four.pdf', bytes: await doc.save() };
      // Stopped as the third page is about to be drawn, with two pictures made.
      const out = await run(page, url, 'pdfToImages', input, { format: 'jpg', size: 'small' }, { abortAt: ['images', 2] });
      eq(out.error?.name, 'CancelledError', 'cancelled');
      eq(out.progress, [['images', 0, 4], ['images', 1, 4], ['images', 2, 4]], 'two pages were drawn');
      // Stopped while the second page is read: the third is stopped as it starts, before it is read.
      const text = await run(page, url, 'pdfToText', input, {}, { abortAt: ['text', 1] });
      eq(text.error?.name, 'CancelledError', 'text cancelled');
      eq(text.progress, [['text', 0, 4], ['text', 1, 4]], 'stopped on the second page');
      // Stopped while the first is read, before two pages without contents: stopped after the first of them.
      const { doc: gaps, helv: gapsFont } = await newDoc();
      writeText(gaps.addPage(A4), gapsFont, 'PAGE ONE');
      gaps.addPage(A4);
      gaps.addPage(A4);
      writeText(gaps.addPage(A4), gapsFont, 'PAGE FOUR');
      const blank = await run(page, url, 'pdfToText', { name: 'gaps.pdf', bytes: await gaps.save() }, {}, { abortAt: ['text', 0] });
      eq([blank.error?.name, blank.progress], ['CancelledError', [['text', 0, 4]]], 'stopped before the last page');
    });

    await test('names come from the PDF unless typed, and every page unless chosen', async () => {
      const { doc, helv } = await newDoc();
      for (let i = 1; i <= 3; i++) writeText(doc.addPage(A4), helv, `Page number ${i}`);
      const bytes = await doc.save();
      const images = ok(await run(page, url, 'pdfToImages', { name: 'Report.pdf', bytes }, { size: 'small' }), 'images');
      eq(images.files.map((f) => f.name), ['Report_p1.jpg', 'Report_p2.jpg', 'Report_p3.jpg'], 'named after the PDF, JPG by default');
      eq(images.zipName, 'Report_images', 'Report_images');
      const medium = ok(await run(page, url, 'pdfToImages', { name: 'Report.pdf', bytes }, { pages: [1] }), 'medium');
      eq([medium.files[0].width, medium.files[0].height], [1654, 2339], 'Medium by default');
      const text = ok(await run(page, url, 'pdfToText', { name: 'Report.pdf', bytes }, { pages: [0, 2] }), 'text');
      eq(text.file.name, 'Report.txt', 'Report.txt');
      eq(text.file.type, 'text/plain', 'type');
      eq(textOf(text.file), 'Page number 1\n\nPage number 3\n', 'the pages chosen');
      eq(text.text, textOf(text.file), 'the text given is the file\'s');
      const typed = ok(await run(page, url, 'pdfToText', { name: 'Report.pdf', bytes }, { name: ' Notes.TXT ' }), 'typed');
      eq(typed.file.name, 'Notes.txt', 'the name typed');
      for (const pages of [[], [2, 1], [0, 0], [3], [-1], [0.5]]) {
        const bad = await run(page, url, 'pdfToImages', { name: 'Report.pdf', bytes }, { pages });
        eq(bad.error?.name, 'RangeError', `pages ${JSON.stringify(pages)} are refused`);
      }
      // A page the tools count that pdf.js doesn't find (a damaged PDF whose view couldn't be made).
      const missing = await run(page, url, 'pdfToText', { name: 'Report.pdf', bytes, pageCount: 4 }, { pages: [3] });
      eq([missing.error?.name, missing.error?.key], ['UserError', 'pdf_process_failed'], 'a page pdf.js doesn\'t find');
      // All the images in one ZIP file, as the result screen makes it.
      const zip = await runInPage(page, url, 'app/js/core/output.js', 'zipFilesAsync', images.files, images.zipName);
      eq(zip.name, 'Report_images.zip', 'the ZIP file');
      const entries = unzipSync(zip.bytes);
      eq(Object.keys(entries), ['Report_p1.jpg', 'Report_p2.jpg', 'Report_p3.jpg'], 'its files');
      assert(Buffer.from(entries['Report_p2.jpg']).equals(Buffer.from(images.files[1].bytes)), 'as they are');
    });

    // A PDF of seven pages, as the app's test has it.
    const pagesPdf = await (async () => {
      const { doc, helv } = await newDoc();
      const one = doc.addPage(A4);
      writeText(one, helv, 'Hello world');
      writeText(one, helv, 'second-', 72, 680);
      // As PDFBox signs a PDF invisibly: a widget with no room on the page, which shows nothing.
      one.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 0, 0], F: 4 }))]));
      const two = doc.addPage(A4);
      two.setRotation(degrees(90));
      writeText(two, helv, 'Turned page');
      drawnPage(doc);
      // Only a form field: no contents of its own.
      const four = doc.addPage(A4);
      const field = doc.getForm().createTextField('name');
      field.setText('Field value');
      field.addToPage(four, { x: 72, y: 600, width: 250, height: 24, font: helv });
      doc.getForm().updateFieldAppearances(helv);
      const five = doc.addPage(A4);
      five.setCropBox(0, A4[1] / 2, A4[0], A4[1] / 2);
      writeText(five, helv, 'Upper line', 72, 700);
      writeText(five, helv, 'Lower line', 72, 200);
      doc.addPage(A4);
      const seven = doc.addPage(A4);
      writeText(seven, helv, 'Upright line');
      // Turned a quarter: it runs up the page from (300, 300).
      writeText(seven, helv, 'Sideways label', 300, 300, { rotate: degrees(90) });
      return { name: 'pages.pdf', bytes: await doc.save() };
    })();

    await test('text comes page after page in reading order', async () => {
      const check = await PDFDocument.load(pagesPdf.bytes);
      eq(check.getPages().map((p) => !!p.node.get(PDFName.of('Contents'))), [true, true, true, false, true, false, true], 'the pages with contents');
      const out = await run(page, url, 'pdfToText', pagesPdf, { pages: [0, 1, 2, 3, 4, 5], name: 'Report.pdf' });
      const result = ok(out, 'text');
      eq(result.file.name, 'Report.txt', 'name');
      assert(!(result.file.bytes[0] === 0xef && result.file.bytes[1] === 0xbb && result.file.bytes[2] === 0xbf), 'no byte order mark');
      eq(textOf(result.file), 'Hello world\nsecond-\n\nTurned page\n\nUpper line\n', 'the text');
      eq(result.file.pageCount, 3, 'three pages with text');
      eq(result.withoutText, [2, 3, 5], 'pages without text');
      eq(result.read, [], 'none read');
      eq(result.failed, [], 'none failed');
      assert(result.formsOrComments, 'page 4 has a form field');
      // Told of each page with contents, by its place among the pages chosen.
      eq(out.progress, [['text', 0, 6], ['text', 1, 6], ['text', 2, 6], ['text', 4, 6]], 'progress');

      // Without page 4, no page chosen has a form field or a comment (page 1's widget shows nothing).
      assert(!ok(await run(page, url, 'pdfToText', pagesPdf, { pages: [0, 4] }), 'two pages').formsOrComments, 'no form field shown');

      // The label turned a quarter is a line of its own, whole, after the line drawn before it.
      eq(textOf(ok(await run(page, url, 'pdfToText', pagesPdf, { pages: [6] }), 'sideways').file), 'Upright line\nSideways label\n', 'sideways');

      // With text recognition: the page drawn without text and the field's page are read, the
      // field's value with its page, so no note says it is left out; the page with nothing on it
      // isn't drawn for reading, and with only a page of text beside it, recognition isn't readied.
      const reading = await run(page, url, 'pdfToText', pagesPdf, { pages: [0, 1, 2, 3, 4, 5], readScans: true, language: 'fr' }, { fake: { lines: [['Read line', 100]] } });
      const recognised = ok(reading, 'recognised');
      eq(recognised.read, [2, 3], 'read');
      eq(recognised.withoutText, [5], 'without text');
      eq(reading.ocr.pictures, 2, 'two pictures read');
      eq(reading.ocr.language, 'fr', 'in the language chosen');
      eq(reading.ocr.terminated, 1, 'text recognition ended');
      assert(reading.ocr.sizes.every(([w, h]) => w > 1000 && h > 1000), `pages drawn for reading: ${JSON.stringify(reading.ocr.sizes)}`);
      // An A4 page, drawn as the recognizer reads it: 3000 pixels on its long side.
      eq(reading.ocr.sizes[0], [2122, 3000], 'drawn at the reading size');
      assert(!recognised.formsOrComments, 'the field is read with its page');
      eq(textOf(recognised.file), 'Hello world\nsecond-\n\nTurned page\n\nRead line\n\nRead line\n\nUpper line\n', 'the text read in its place');
      assert(reading.progress.some(([s, d, t]) => s === 'scans' && d === 0 && t === 2), 'reading pages is told');
      const unready = await run(page, url, 'pdfToText', pagesPdf, { pages: [0, 5], readScans: true }, { fake: { readyFails: 'ocr_problem_download' } });
      eq(ok(unready, 'unready').withoutText, [5], 'the empty page has no text');
      eq(unready.ocr.readied, 0, 'text recognition is never asked for');
    });

    await test('right-to-left lines read in order', async () => {
      const arial = await readFile('C:/Windows/Fonts/arial.ttf').catch(() => null);
      if (!arial) {
        console.log('    (skipped: no font with Hebrew letters)');
        return;
      }
      const { doc } = await newDoc();
      doc.registerFontkit(fontkit);
      const font = await doc.embedFont(arial, { subset: true });
      const p = doc.addPage(A4);
      // As most PDFs draw a line of Hebrew: word by word from the left, each word's last letter
      // first (a letter at a time, as fontkit would turn a run of Hebrew round itself).
      const drawn = (glyphs, y) => {
        let x = 72;
        for (const c of glyphs) {
          if (c === ' ') {
            x += 12;
            continue;
          }
          p.drawText(c, { x, y, size: 20, font });
          x += font.widthOfTextAtSize(c, 20);
        }
      };
      drawn([...[...'עולם'].reverse(), ' ', ...[...'שלום'].reverse()], 700);
      // A word in brackets, as drawn: its closing bracket at the left, as "(" (each bracket shows
      // mirrored in a line of Hebrew), its opening one at the right, as ")".
      drawn(['(', ...[...'שלום'].reverse(), ')'], 650);
      const result = ok(await run(page, url, 'pdfToText', { name: 'hebrew.pdf', bytes: await doc.save() }), 'Hebrew');
      // As PDFBox's handleDirectionality reads them (java.text.Bidi), the brackets mirrored back.
      eq(textOf(result.file), 'שלום עולם\n(שלום)\n', 'Hebrew');
    });

    await test('pages without text are read where there is recognition', async () => {
      const { doc, helv } = await newDoc();
      writeText(doc.addPage(A4), helv, 'Typed page');
      drawnPage(doc);
      writeText(doc.addPage(A4), helv, 'Last page');
      drawnPage(doc);
      const input = { name: 'scanned.pdf', bytes: await doc.save() };

      // Read bottom line first, as an engine may give them.
      const reading = await run(page, url, 'pdfToText', input, { pages: [0, 1, 2], readScans: true }, { fake: { lines: [['second scanned line', 300], ['First scanned line', 100]] } });
      const outcome = ok(reading, 'read');
      eq(textOf(outcome.file), 'Typed page\n\nFirst scanned line\nsecond scanned line\n\nLast page\n', 'the text');
      eq(outcome.read, [1], 'read');
      eq(outcome.withoutText, [], 'without text');
      eq(outcome.failed, [], 'failed');
      eq(outcome.file.pageCount, 3, 'pages with text');
      eq(reading.ocr.readied, 1, 'readied once');
      eq(reading.ocr.language, 'en', 'English unless chosen');
      eq(reading.progress, [['text', 0, 3], ['text', 1, 3], ['text', 2, 3], ['scans', 0, 1]], 'progress');
      // While text recognition downloads: per cent of 100.
      const downloading = await run(page, url, 'pdfToText', input, { pages: [0, 1], readScans: true }, { fake: { lines: [['Read', 100]], download: [[0, 800], [400, 800], [800, 800]] } });
      eq(downloading.progress.filter(([stage]) => stage === 'download'), [['download', 0, 100], ['download', 50, 100], ['download', 100, 100]], 'the download is told');
      // Pages that all have text never ask for text recognition.
      eq((await run(page, url, 'pdfToText', input, { pages: [0, 2], readScans: true }, { fake: { lines: [] } })).ocr.readied, 0, 'not readied');

      // It can't get ready: that goes up, and nothing is made.
      const unavailable = await run(page, url, 'pdfToText', input, { pages: [0, 1, 2], readScans: true }, { fake: { readyFails: 'ocr_problem_download' } });
      eq([unavailable.error?.name, unavailable.error?.key], ['UserError', 'ocr_problem_download'], 'not available');

      // It fails on page 2 and reads page 4: page 2 is named as failed, the text of the others kept.
      const partly = ok(await run(page, url, 'pdfToText', input, { readScans: true }, { fake: { fail: [0], lines: [['Read at last', 100]] } }), 'partly');
      eq(textOf(partly.file), 'Typed page\n\nLast page\n\nRead at last\n', 'the others kept');
      eq(partly.failed, [1], 'failed');
      eq(partly.read, [3], 'read');
      eq(partly.withoutText, [], 'without text');

      // Text recognition goes once it has read page 2: page 4 isn't read either.
      const gone = ok(await run(page, url, 'pdfToText', input, { readScans: true }, { fake: { gone: 1, lines: [['Read first', 100]] } }), 'gone');
      eq([gone.read, gone.failed], [[1], [3]], 'the page it went on fails');
      // Three pages without text: it reads the first, goes on the second, and the third isn't read either.
      const { doc: scans, helv: scansFont } = await newDoc();
      for (let i = 0; i < 3; i++) drawnPage(scans);
      writeText(scans.addPage(A4), scansFont, 'Typed page');
      const after = await run(page, url, 'pdfToText', { name: 'scans.pdf', bytes: await scans.save() }, { readScans: true }, { fake: { gone: 1, lines: [['Read first', 100]] } });
      const afterOutcome = ok(after, 'after it went');
      eq([afterOutcome.read, afterOutcome.failed, afterOutcome.withoutText], [[0], [1, 2], []], 'the pages after it fail too');
      eq(after.ocr.pictures, 2, 'no page is drawn for it after it went');
      eq(textOf(afterOutcome.file), 'Read first\n\nTyped page\n', 'what was read is kept');

      // It fails on every page of a PDF without text: no text found, as recognition failed.
      const never = await run(page, url, 'pdfToText', input, { pages: [1, 3], readScans: true }, { fake: { fail: 'all' } });
      eq([never.error?.key, never.error?.recognitionFailed], ['export_none_failed', true], 'recognition failed');
      // It reads nothing on them.
      const nothing = await run(page, url, 'pdfToText', input, { pages: [1, 3], readScans: true }, { fake: { lines: [] } });
      eq([nothing.error?.key, nothing.error?.recognitionFailed], ['export_none_found', false], 'nothing found');

      // Cancelled while a page is being read.
      const waiting = await run(page, url, 'pdfToText', input, { pages: [0, 1, 2], readScans: true }, { fake: { wait: true } });
      eq(waiting.error?.name, 'CancelledError', 'cancelled while reading');
      eq(waiting.ocr.terminated, 1, 'text recognition ended');
    });

    await test('no text at all is refused', async () => {
      const { doc } = await newDoc();
      drawnPage(doc);
      doc.addPage(A4);
      const refused = await run(page, url, 'pdfToText', { name: 'blank.pdf', bytes: await doc.save() });
      eq([refused.error?.name, refused.error?.key, refused.error?.recognitionFailed], ['UserError', 'export_none_off', false], 'refused');
    });

    await test('vertical writing comes out a column to a line', async () => {
      const { doc } = await newDoc();
      // 東京都2024年 down from y 400 at x 490 to 510, then 港区 down from y 400 at x 460 to 480.
      const columns = 'BT /F1 20 Tf 500 400 Td <67714EAC90FD00320030003200345E74> Tj ET\n' +
        'BT /F1 20 Tf 470 400 Td <6E2F533A> Tj ET\n' +
        // 서울 down from y 400 at x 430 to 450, then 6 points of room (0.3 of a letter), then 특별시.
        'BT /F2 20 Tf 440 400 Td <C11CC6B8> Tj ET\nBT /F2 20 Tf 440 354 Td <D2B9BCC4C2DC> Tj ET\n' +
        // 東京 down from y 400 at x 400 to 420, then 15 points of room (0.75 of a letter), then 大阪: two lines.
        'BT /F1 20 Tf 410 400 Td <67714EAC> Tj ET\nBT /F1 20 Tf 410 345 Td <5927962A> Tj ET\n';
      const f1 = cjkFont(doc, 'UniJIS-UCS2-V', 'Japan1', 6);
      const f2 = cjkFont(doc, 'UniKS-UCS2-V', 'Korea1', 1);
      for (const rotation of [0, 90]) {
        const p = doc.addPage(A4);
        p.setRotation(degrees(rotation));
        setContent(doc, p, columns, { Font: { F1: f1, F2: f2 } });
      }
      const read = textOf(ok(await run(page, url, 'pdfToText', { name: 'vertical.pdf', bytes: await doc.save() }), 'vertical').file);
      assert(read.endsWith('\n'), `ends with a line break: ${read}`);
      const pages = read.replace(/\n$/, '').split('\n\n');
      eq(pages.length, 2, `two pages: ${read}`);
      pages.forEach((text, i) => {
        const lines = text.split('\n');
        eq(lines.length, 5, `page ${i + 1}, a column to a line: ${read}`);
        eq(lines.slice(0, 2).map((l) => l.replaceAll(' ', '')), ['東京都2024年', '港区'], `page ${i + 1}: ${read}`);
        eq(lines[2], '서울 특별시', `page ${i + 1}, a space between the Korean words: ${read}`);
        eq(lines.slice(3), ['東京', '大阪'], `page ${i + 1}, more than half a letter apart: ${read}`);
      });
    });

    await test('an accent drawn on its own goes on its letter', async () => {
      const { doc, helv } = await newDoc();
      const p = doc.addPage(A4);
      // "Cafe" with an acute accent drawn over its e afterwards, as some typesetters do: within the
      // e; sticking out past it (more than 15% of the e under it); and one and a half of its heights
      // above it (PDFBox's height of a Helvetica glyph: half its box), where PDFBox no longer puts it
      // on the e, and it is a line of its own. PDFBox reads them so.
      const e = 72 + helv.widthOfTextAtSize('Caf', 14);
      writeText(p, helv, 'Cafe', 72, 700);
      writeText(p, helv, '´', e + 1.5, 700);
      writeText(p, helv, 'Cafe', 72, 650);
      writeText(p, helv, '´', e + 5, 650);
      writeText(p, helv, 'Cafe', 72, 600);
      writeText(p, helv, '´', e + 1.5, 600 + 1.5 * 0.578 * 14);
      const text = textOf(ok(await run(page, url, 'pdfToText', { name: 'accent.pdf', bytes: await doc.save() }), 'accent').file);
      eq(text.normalize('NFC'), 'Café\nCafé\nCafe\n´\n', 'é, as PDFBox reads them');
    });

    await test('words and lines as PDFBox reads them', async () => {
      const { doc } = await newDoc();
      const fonts = {
        H: standardFont(doc, 'Helvetica'),
        T: standardFont(doc, 'Times-Roman'),
        // Code 30 is a zero-width space here, code 31 the fi ligature.
        D: standardFont(doc, 'Helvetica', { Encoding: doc.context.obj({ Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: [30, 'uni200B', 'fi'] }) }),
      };
      setContent(doc, doc.addPage(A4), [
        // Words kept apart by kerning alone, no space shown: 3.6, 1.8, 1.596, 1.2 and 0.6 points, where
        // half Helvetica's space at 12 points is 1.668 and the average letter's part is about 2.
        'BT /H 12 Tf 72 780 Td [(Hello) -300 (world) -150 (wide) -133 (narrow) -100 (tight) -50 (x)] TJ ET',
        // Letter-spaced capitals.
        'BT /H 12 Tf 4 Tc 72 750 Td (SPACED) Tj 0 Tc ET',
        // A superscript and a subscript by text rise.
        'BT /H 12 Tf 72 720 Td (E = mc) Tj 5 Ts (2) Tj 0 Ts ( and H) Tj -3 Ts (2) Tj 0 Ts (O) Tj ET',
        // A heading, then small print 1.6 points after it, no space: a word of its own only once the
        // average letter starts again from the small print's.
        'BT /H 24 Tf 72 680 Td (Title) Tj /H 8 Tf [-200 (small)] TJ ET',
        // Lines 7, 6 and 5 points apart at 12 points: the last two run into the one before.
        'BT /H 12 Tf 72 640 Td (First line) Tj 0 -7 Td (Second line) Tj 0 -6 Td (Third line) Tj 0 -5 Td (Fourth line) Tj ET',
        // Fake bold: the word three times, a fraction of a point apart.
        'BT /T 12 Tf 72 590 Td (Bold) Tj ET BT /T 12 Tf 72.3 590 Td (Bold) Tj ET BT /T 12 Tf 72.3 590.3 Td (Bold) Tj ET',
        // The ligature, and a space at the end of the line: the line cleaned.
        'BT /D 12 Tf 72 560 Td (of\\037ce ) Tj ET',
        // A big star, far to the left, then a word with a superscript raised 8 points: the star's
        // height is left behind with its place, so the superscript is a line of its own.
        'BT /H 30 Tf 72 520 Td (*) Tj ET BT /H 12 Tf 130 520 Td (x) Tj 8 Ts /H 8 Tf (2) Tj 0 Ts ET',
        // A zero-width space drawn twice in one place: as wide as nothing, so no other glyph is
        // within nothing of it, and both are kept.
        'BT /D 12 Tf 72 480 Td (a) Tj ET BT /D 12 Tf 90 480 Td (\\036) Tj ET BT /D 12 Tf 90 480 Td (\\036b) Tj ET',
      ].join('\n'), { Font: fonts });
      const text = textOf(ok(await run(page, url, 'pdfToText', { name: 'rules.pdf', bytes: await doc.save() }), 'rules').file);
      eq(text, [
        'Hello world widenarrowtightx', 'S P A C E D', 'E = mc2 and H2O', 'Title small', 'First line',
        'Second lineThird lineFourth line', 'Bold', 'office', '* x', '2', 'a \u200B\u200Bb', '',
      ].join('\n'), 'as PDFBox 2.0.27 reads it');
    });

    await test('a font\'s own space width, shown or not', async () => {
      const { doc } = await newDoc();
      const ctx = doc.context;
      // A composite font whose ToUnicode map has a space (CID 3, 0.3 em wide), and digits 556 wide.
      const descriptor = ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'Usugami-Digits', Flags: 32, FontBBox: [0, -200, 1000, 800], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80 }));
      const composite = ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type0', BaseFont: 'Usugami-Digits', Encoding: 'Identity-H',
        DescendantFonts: [ctx.register(ctx.obj({
          Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Usugami-Digits', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
          FontDescriptor: descriptor, DW: 1000, W: [3, [300], 19, [556, 556]], CIDToGIDMap: 'Identity',
        }))],
        ToUnicode: toUnicodeMap(doc, '3 beginbfchar <0003> <0020> <0013> <0030> <0014> <0031> endbfchar'),
      }));
      // A Type 3 font (as Canva draws digits) with no space in its ToUnicode map nor its widths, only
      // a glyph procedure for code 32, 0.3 em wide.
      const proc = (text) => ctx.register(ctx.stream(text));
      const type3 = ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 556, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        FirstChar: 32, LastChar: 49, Widths: [0, ...Array(15).fill(0), 556, 556],
        Encoding: ctx.obj({ Type: 'Encoding', Differences: [32, 'space', 48, 'zero', 'one'] }),
        CharProcs: ctx.obj({ space: proc('300 0 d0'), zero: proc('556 0 d0 50 0 456 700 re f'), one: proc('556 0 d0 200 0 156 700 re f') }),
        Resources: ctx.obj({}),
        ToUnicode: toUnicodeMap(doc, '2 beginbfchar <30> <0030> <31> <0031> endbfchar'),
      }));
      // "10" at 40 points with 5.5 and then 6.3 points between the digits. PDFBox's word gap is half
      // the space, 6 points (less than 0.3 of the digits' width, 6.67): one word, then two. Taking a
      // quarter of an em for the space (5 points) would part both; the average width (11.1), neither.
      setContent(doc, doc.addPage(A4), [
        'BT /C 40 Tf 72 700 Td [<0014> -137.5 <0013>] TJ ET', 'BT /C 40 Tf 72 640 Td [<0014> -157.5 <0013>] TJ ET',
        'BT /G 40 Tf 72 580 Td [(1) -137.5 (0)] TJ ET', 'BT /G 40 Tf 72 520 Td [(1) -157.5 (0)] TJ ET',
      ].join('\n'), { Font: { C: composite, G: type3 } });
      const text = textOf(ok(await run(page, url, 'pdfToText', { name: 'spaces.pdf', bytes: await doc.save() }), 'spaces').file);
      eq(text, '10\n1 0\n10\n1 0\n', 'as PDFBox reads them');
    });

    await test('a glyph\'s height as PDFBox measures it', async () => {
      const { doc } = await newDoc();
      const ctx = doc.context;
      // A font whose box is 1.2 ems high but whose CapHeight is a quarter of an em: PDFBox takes the
      // smaller, 4 points at 16 points; a superscript 5 points up is then a line of its own.
      const descriptor = ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'UsugamiShort', Flags: 32, FontBBox: [-200, -250, 1200, 950], ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 250, StemV: 80 }));
      const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'UsugamiShort', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 126, Widths: Array(95).fill(500), FontDescriptor: descriptor }));
      setContent(doc, doc.addPage(A4), 'BT /S 16 Tf 72 700 Td (Area x) Tj 5 Ts /S 10 Tf (2) Tj 0 Ts /S 16 Tf ( and more) Tj ET', { Font: { S: font } });
      const text = textOf(ok(await run(page, url, 'pdfToText', { name: 'heights.pdf', bytes: await doc.save() }), 'heights').file);
      eq(text, 'Area x\n2\n and more\n', 'as PDFBox reads it');
    });

    await test('glyphs a ToUnicode map leaves out read as PDFBox reads them', async () => {
      const arial = await readFile('C:/Windows/Fonts/arial.ttf').catch(() => null);
      if (!arial) {
        console.log('    (skipped: no TrueType font to embed)');
        return;
      }
      const made = await newDoc();
      made.doc.registerFontkit(fontkit);
      const font = await made.doc.embedFont(arial, { subset: false });
      made.doc.addPage(A4).drawText('12 Rules to learn', { x: 72, y: 700, size: 20, font });
      const doc = await PDFDocument.load(await made.doc.save(), { updateMetadata: false });
      const ctx = doc.context;
      // Its ToUnicode map without the digits (glyphs 20 and 21 of Arial, the CIDs of 1 and 2): pdf.js
      // reads them as the characters with those codes, PDFBox through the font's own cmap.
      const fonts = doc.getPage(0).node.Resources().lookup(PDFName.of('Font'), PDFDict);
      const type0 = fonts.lookup(fonts.keys()[0], PDFDict);
      const map = Buffer.from(decodePDFRawStream(type0.lookup(PDFName.of('ToUnicode'))).decode()).toString('latin1');
      const without = map.replace(/<0014> <0031>\s*/g, '').replace(/<0015> <0032>\s*/g, '');
      assert(without.length < map.length - 20, 'the digits were in the map');
      type0.set(PDFName.of('ToUnicode'), ctx.register(ctx.stream(without)));
      // A composite font with neither a ToUnicode map nor a program: PDFBox reads its glyphs as
      // nothing (pdf.js as the characters with their codes), so the page has no text.
      const bare = ctx.register(ctx.obj({
        Type: 'Font', Subtype: 'Type0', BaseFont: 'Usugami-Bare', Encoding: 'Identity-H',
        DescendantFonts: [ctx.register(ctx.obj({
          Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'Usugami-Bare', CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 }, DW: 1000,
          FontDescriptor: ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'Usugami-Bare', Flags: 4, FontBBox: [0, -200, 1000, 800], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80 })),
        }))],
      }));
      setContent(doc, doc.addPage(A4), 'BT /B 20 Tf 72 700 Td <0041004200430044> Tj ET', { Font: { B: bare } });
      const result = ok(await run(page, url, 'pdfToText', { name: 'unicode.pdf', bytes: await doc.save() }), 'unicode');
      eq(textOf(result.file), '12 Rules to learn\n', 'the digits read through the font');
      eq(result.withoutText, [1], 'the page of glyphs that read as nothing has no text');
    });

    await test('Usugami\'s mark is neither text nor drawn', async () => {
      const { doc, helv } = await newDoc();
      writeText(doc.addPage(A4), helv, 'Only this');
      const marked = await markPdf(await doc.save(), { size: 20, opacity: 30 });
      assert(marked, 'marked');
      const text = ok(await run(page, url, 'pdfToText', { name: 'marked.pdf', bytes: marked }), 'marked');
      eq(textOf(text.file), 'Only this\n', 'the mark isn\'t read');
      // Read as it is (a view that kept it), the mark is outlines, as the app's: nothing of it is read.
      const kept = ok(await run(page, url, 'pdfToText', { name: 'marked.pdf', bytes: marked, viewBytes: marked }), 'kept');
      eq(textOf(kept.file), 'Only this\n', 'the mark kept is not text');
      // The mark's corner, bottom right: nothing drawn in it, where a view that kept the mark has it.
      const corner = [620, 1100, 827, 1169];
      const image = ok(await run(page, url, 'pdfToImages', { name: 'marked.pdf', bytes: marked }, { size: 'small' }), 'marked image');
      const keptImage = ok(await run(page, url, 'pdfToImages', { name: 'marked.pdf', bytes: marked, viewBytes: marked }, { size: 'small' }), 'kept image');
      const [clean, drawn] = await Promise.all([image, keptImage].map((r) => look(page, r.files[0], [], [corner])));
      eq(clean.inked[0], 0, 'no mark in the corner');
      assert(drawn.inked[0] > 50, `the mark, kept, shows there: ${drawn.inked[0]} pixels`);
    });

    await test('damaged and unreadable files', async () => {
      const notPdf = await run(page, url, 'pdfToText', { name: 'notes.pdf', bytes: new TextEncoder().encode('Just some words, not a PDF at all.') });
      eq([notPdf.error?.name, notPdf.error?.key], ['UserError', 'pdf_import_failed'], 'not a PDF');
      const images = await run(page, url, 'pdfToImages', { name: 'notes.pdf', bytes: new Uint8Array(0) });
      eq([images.error?.name, images.error?.key], ['UserError', 'pdf_import_failed'], 'an empty file');

      // A page whose content stream is broken half way: what comes before is read, and drawn.
      const { doc, helv } = await newDoc();
      writeText(doc.addPage(A4), helv, 'A good page');
      const broken = doc.addPage(A4);
      writeText(broken, helv, 'Before the damage');
      const font = broken.node.Resources().lookup(PDFName.of('Font'), PDFDict).keys()[0].asString();
      const contents = broken.node.Contents();
      const extra = doc.context.register(doc.context.stream(`BT ${font} 14 Tf 72 600 Td <4166 Tj ET ) ] >> q 1 0 0 1 cm 50 50 m BT ${font} ET Q Q Q ((`));
      broken.node.set(PDFName.of('Contents'), doc.context.obj([...(contents instanceof PDFArray ? contents.asArray() : [doc.context.getObjectRef(contents)]), extra]));
      const bytes = await doc.save();
      const read = ok(await run(page, url, 'pdfToText', { name: 'broken.pdf', bytes }), 'broken text');
      const text = textOf(read.file);
      assert(text.startsWith('A good page\n\nBefore the damage\n'), `the pages are read: ${JSON.stringify(text)}`);
      const drawn = ok(await run(page, url, 'pdfToImages', { name: 'broken.pdf', bytes }, { size: 'small' }), 'broken images');
      eq(drawn.files.length, 2, 'both pages drawn');

      // Cut short: read as far as it goes, or said to be unreadable, never anything else.
      const cut = await run(page, url, 'pdfToText', { name: 'cut.pdf', bytes: bytes.subarray(0, Math.floor(bytes.length * 0.6)) });
      assert(cut.error === null || (cut.error.name === 'UserError' && /^(pdf_import_failed|export_none_off)$/.test(cut.error.key)), `cut short: ${JSON.stringify(cut.error)}`);
    });

    await test('only form fields and comments the page shows are left out of the text', async () => {
      const { doc, helv } = await newDoc();
      const ctx = doc.context;
      const annotated = (annotation) => {
        const p = doc.addPage(A4);
        writeText(p, helv, 'Some text');
        p.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(ctx.obj({ Type: 'Annot', Rect: [100, 100, 200, 150], ...annotation }))]));
      };
      annotated({ Subtype: 'Link', Border: [0, 0, 0] });
      annotated({ Subtype: 'Square', F: 2, C: [1, 0, 0] });
      annotated({ Subtype: 'Square', F: 32, C: [1, 0, 0] });
      annotated({ Subtype: 'Square', C: [1, 0, 0], Contents: PDFString.of('A note') });
      const input = { name: 'notes.pdf', bytes: await doc.save() };
      const leftOut = async (pages) => ok(await run(page, url, 'pdfToText', input, { pages }), `pages ${pages}`).formsOrComments;
      assert(!(await leftOut([0])), 'a link isn\'t');
      assert(!(await leftOut([1])), 'a hidden comment isn\'t');
      assert(!(await leftOut([2])), 'a comment left out of view isn\'t');
      assert(await leftOut([3]), 'a comment shown is');
      assert(await leftOut([0, 1, 2, 3]), 'one of the pages');
    });

    await test('a page too big for memory gets fewer pixels, or can\'t be drawn', async () => {
      const { doc, helv } = await newDoc();
      writeText(doc.addPage(A4), helv, 'A big picture');
      const input = { name: 'big.pdf', bytes: await doc.save() };
      // A browser that can't make a canvas of 2480 × 3508 pixels: half the pixels, then.
      const fewer = ok(await run(page, url, 'pdfToImages', input, { size: 'large' }, { canvasLimit: 5_000_000 }), 'fewer');
      eq(fewer.reduced, [0], 'reduced');
      eq([fewer.files[0].width, fewer.files[0].height], [1753, 2480], 'half the pixels');
      eq((await look(page, fewer.files[0])).width, 1753, 'as the file has it');
      // 3508, 2480, 1753, then 1239 pixels on the long side; under 1000 is too small to try.
      const last = ok(await run(page, url, 'pdfToImages', input, { size: 'large' }, { canvasLimit: 2_000_000 }), 'last try');
      eq([last.files[0].width, last.files[0].height], [876, 1239], 'the last try');
      const none = await run(page, url, 'pdfToImages', input, { size: 'large' }, { canvasLimit: 1_000_000 });
      eq([none.error?.name, none.error?.key, none.error?.args, none.error?.page], ['UserError', 'export_page_failed', [1], 0], 'can\'t be drawn');
      // Text recognition can't draw it either: the page failed.
      const scan = await newDoc();
      drawnPage(scan.doc);
      const failed = await run(page, url, 'pdfToText', { name: 'scan.pdf', bytes: await scan.doc.save() }, { readScans: true }, { canvasLimit: 1_000_000, fake: { lines: [['Never', 100]] } });
      eq([failed.error?.key, failed.error?.recognitionFailed, failed.ocr.pictures], ['export_none_failed', true, 0], 'recognition failed');
      await page.goto(url + 'robots.txt');
    });

    await test('cancelling while a page is drawn or encoded', async () => {
      const { doc } = await newDoc();
      for (let i = 0; i < 3; i++) doc.addPage([5000, 5000]).drawRectangle({ x: 100, y: 100, width: 4800, height: 4800, color: rgb(0.2, 0.5, 0.8) });
      const started = performance.now();
      // Cancelled as the first page is drawn: a fixed wait can outlast the drawing in a fast browser.
      const out = await run(page, url, 'pdfToImages', { name: 'huge.pdf', bytes: await doc.save() }, { format: 'png', size: 'large' }, { abortWhileDrawing: true });
      eq(out.error?.name, 'CancelledError', 'cancelled');
      eq(out.progress, [['images', 0, 3]], 'during the first page');
      assert(performance.now() - started < 10_000, 'at once');
    });

    await test('the view a screen has is what is read and drawn', async () => {
      const { doc, helv } = await newDoc();
      writeText(doc.addPage(A4), helv, 'In the PDF itself');
      const own = await doc.save();
      const other = await newDoc();
      writeText(other.doc.addPage(A4), other.helv, 'In the view');
      // A PdfSource's view (core/pdfdoc.js): the copy the previews show, with its own password.
      const result = ok(await run(page, url, 'pdfToText', { name: 'source.pdf', bytes: own, viewBytes: await other.doc.save(), viewPassword: '' }), 'view');
      eq(textOf(result.file), 'In the view\n', 'the view is read');
    });

    if (realOcr) {
      await test('a scanned page is read with text recognition', async () => {
        // A page of text, drawn as a picture by the engine itself, then put in a PDF of its own.
        const { doc, helv } = await newDoc();
        const p = doc.addPage(A4);
        p.drawText('Invoice number 48213', { x: 72, y: 700, size: 28, font: helv });
        p.drawText('Thank you for your order', { x: 72, y: 640, size: 28, font: helv });
        const picture = ok(await run(page, url, 'pdfToImages', { name: 'typed.pdf', bytes: await doc.save() }, { format: 'png', size: 'medium' }), 'picture');
        const scan = await PDFDocument.create({ updateMetadata: false });
        const image = await scan.embedPng(picture.files[0].bytes);
        scan.addPage(A4).drawImage(image, { x: 0, y: 0, width: A4[0], height: A4[1] });
        const input = { name: 'scan.pdf', bytes: await scan.save() };
        const off = await run(page, url, 'pdfToText', input);
        eq(off.error?.key, 'export_none_off', 'no text without recognition');
        const out = await run(page, url, 'pdfToText', input, { readScans: true, language: 'en' });
        const result = ok(out, 'recognition');
        const text = textOf(result.file);
        assert(/Invoice number 48213/.test(text) && /Thank you for your order/.test(text), `read: ${JSON.stringify(text)}`);
        assert(text.indexOf('Invoice') < text.indexOf('Thank'), 'in reading order');
        eq(result.read, [0], 'read with text recognition');
        assert(out.progress.some(([stage]) => stage === 'scans'), 'reading is told');
      });
    }
  }, { viewport, browser });
}

await engineChecks('chromium', { realOcr: true });
await engineChecks('firefox', { viewport: { width: 1366, height: 900 } });
await engineChecks('webkit');
console.log(`${passed} checks passed in ${Math.round((performance.now() - startedAll) / 1000)} s.`);
