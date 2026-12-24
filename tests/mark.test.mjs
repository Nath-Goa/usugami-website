// The Usugami watermark (README: the result screen's "Usugami watermark", FAQ "Does Usugami put a
// watermark on my PDFs?"; CHANGELOG 4.0.1: the word as the banners write it, with the logo):
// - MarkStyle, MarkLayer and MarkLayout (engine/mark-layout.js, engine/mark-glyphs.js),
//   MarkLayoutTest.kt ported, in Node; the outlines the app's, when its repository is next to this one;
// - the engine (engine/page-mark.js, data/PageMark.kt), as PageMarkDeviceTest.kt checks it: put on
//   each page as shown, the word and the logo's shapes each filled in its colour and opacity,
//   together in a transparency group at the style's opacity; changed, taken off leaving each page as
//   it was; a mark an earlier version wrote as text or drew in grey drawn anew; the app's own
//   structure, so either app can take off the other's; tools reading a marked PDF without it (loadPdf);
// - read back in the browser with pdf.js: not text, in the bottom-right corner as shown, upright, in
//   the logo's purple, faded as a whole; gone once taken off;
// - the result screen's switch (core/output.js, core/result-mark.js) at phone and desktop width:
//   off at first, its sliders and preview, remembered after a reload, the PDFs saved and shared with
//   the mark, the files as made again once it is off; the preview drawn as pdf.js draws the PDF,
//   faded as a whole, in the light and dark themes; and Reorganize PDF in the app, turning a page
//   with the mark on.
//   node tests/mark.test.mjs           everything (Chromium, Firefox and WebKit)
//   node tests/mark.test.mjs --quick   Chromium only
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { withPage, assert, saveOutput, root } from './harness.mjs';
import {
  PDFDocument, PDFName, PDFArray, PDFDict, PDFStream, PDFBool, degrees, decodePDFRawStream,
} from '../site/app/vendor/pdf-lib/pdf-lib.esm.min.js';
import {
  MarkStyle, MarkLayer, MarkLayout, markStyle, sameMark, mayCarryMark, DEFAULT_SIZE, DEFAULT_OPACITY, MIN_OPACITY,
} from '../site/app/js/engine/mark-layout.js';
import * as MarkGlyphs from '../site/app/js/engine/mark-glyphs.js';
import { markPdf, unmarkPdf, unmark, carriesMark, hasMark } from '../site/app/js/engine/page-mark.js';
import { loadPdf, wasUnmarked, wasEncrypted } from '../site/app/js/engine/pdf-common.js';
import markStrings from '../site/app/locales/en/mark.js';

const quick = process.argv.includes('--quick');
let failures = 0;

async function test(name, fn) {
  const started = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n${e.stack || e}`);
  }
}

const eq = (actual, expected, message) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  assert(a === b, `${message}: ${a} should be ${b}`);
};
const near = (actual, expected, tolerance, message) => {
  assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} should be ${expected} ± ${tolerance}`);
};
const N = (s) => PDFName.of(s);
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const sameBytes = (a, b) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
const min = (xs) => xs.reduce((a, b) => Math.min(a, b), Infinity);
const max = (xs) => xs.reduce((a, b) => Math.max(a, b), -Infinity);

// ---------------------------------------------------------------------------------------------
// MarkLayoutTest.kt, in Node

// An A4 page as shown, in points.
const A4W = 595.28;
const A4H = 841.89;

await test('MarkLayout: sizes run from barely readable to half the page', () => {
  const smallest = MarkLayout.place(new MarkStyle({ size: 0 }), A4W, A4H);
  near(smallest.fontSize, 5.6, 0.1, 'smallest');
  const def = MarkLayout.place(new MarkStyle(), A4W, A4H);
  assert(def.fontSize >= 8.5 && def.fontSize <= 9.5, `About a 9 pt font, not ${def.fontSize}`);
  // At the largest, the mark starts on the page's middle.
  const largest = MarkLayout.place(new MarkStyle({ size: 100 }), A4W, A4H);
  near(largest.x, A4W / 2, 0.01, 'largest starts mid-page');
  // Each step up is bigger than the last, and the small end changes least.
  const sizes = Array.from({ length: 101 }, (_, i) => MarkLayout.widthShare(i));
  assert(sizes.every((s, i) => i === 0 || s > sizes[i - 1]), 'grows with each step');
  assert(sizes[1] - sizes[0] < sizes[100] - sizes[99], 'finest at the small end');
});

await test('MarkLayout: stays in the bottom-right corner', () => {
  for (const size of [0, 20, 60, 100]) {
    const place = MarkLayout.place(new MarkStyle({ size }), A4W, A4H);
    const f = place.fontSize;
    // The logo's right edge and the bottom of the word's "g" are a font size from the page's edges.
    near(place.x + f * MarkLayout.WIDTH, A4W - f * MarkLayout.MARGIN, 0.01, `right edge at ${size}`);
    near(place.y - f * MarkLayout.DESCENT, f * MarkLayout.MARGIN, 0.01, `bottom at ${size}`);
  }
  // On a page much wider than tall, the mark stays low on the page.
  const strip = MarkLayout.place(new MarkStyle({ size: 100 }), 2000, 100);
  near(strip.fontSize, 25, 0.01, 'a strip');
  let threw = false;
  try { MarkLayout.place(new MarkStyle(), 0, 100); } catch (e) { threw = e instanceof RangeError; }
  assert(threw, 'a page without width is refused');
});

/** Where `layer`'s contours start and close, and the points they pass, at `fontSize`. */
function traced(layer, fontSize = 1) {
  const t = { starts: 0, closes: 0, xs: [], ys: [] };
  const at = (...xy) => { for (let i = 0; i < xy.length; i += 2) { t.xs.push(xy[i]); t.ys.push(xy[i + 1]); } };
  layer.draw({
    moveTo: (x, y) => { at(x, y); t.starts++; },
    lineTo: (x, y) => at(x, y),
    quadTo: (x1, y1, x, y) => at(x1, y1, x, y),
    close: () => { t.closes++; },
  }, fontSize);
  return t;
}

/**
 * The mark is outlines, filled shapes: the word in Segoe UI Semibold as the banners set it, in the
 * logo's deep purple, then the logo in its colours to the word's right, all within the bounds the
 * layout keeps from the page's edges. The PDF's content draws the same contours, each closed, and
 * fills them, layer by layer.
 */
await test('MarkLayout: the mark is outlines within its bounds', () => {
  const layers = MarkLayout.LAYERS;
  assert(layers.every((l) => l instanceof MarkLayer), 'MarkLayers');
  eq(layers.map((l) => l.rgb), [0x4A3F6B, 0xE8DEF8, 0x4A3F6B, 0xFFFFFF, 0x4A3F6B], 'their colours');
  eq(layers.map((l) => l.alpha), [1, 1, 1, 0.55, 0.4], 'their opacities');
  const t = layers.map((l) => traced(l));
  // The word: U, s, u, m: one contour each; g, a, i: two. The circle, the disc and the sheet: one
  // each; the sheet's outline: a ring, two.
  eq(t.map((x) => x.starts), [10, 1, 1, 1, 2], 'contours');
  eq(t.map((x) => x.closes), t.map((x) => x.starts), 'each closed');
  near(min(t.map((x) => min(x.xs))), MarkLayout.INK_LEFT, 0.0001, 'left');
  near(max(t.map((x) => max(x.xs))), MarkLayout.INK_RIGHT, 0.0001, 'right');
  near(min(t.map((x) => min(x.ys))), -MarkLayout.DESCENT, 0.0001, 'bottom');
  near(max(t.map((x) => max(x.ys))), MarkLayout.INK_TOP, 0.0001, 'top');
  assert(MarkLayout.INK_LEFT > 0 && MarkLayout.INK_RIGHT <= MarkLayout.WIDTH, 'within its width');
  // The word is the "g" lowest; the logo is to its right, no lower, and reaches highest.
  const [word, ...logo] = t;
  near(min(word.ys), -MarkLayout.DESCENT, 0.0001, 'the word reaches lowest');
  assert(logo.every((x) => min(x.xs) > max(word.xs) && min(x.ys) > -MarkLayout.DESCENT), 'the logo to the word\'s right, no lower');
  near(max(logo[0].ys), MarkLayout.INK_TOP, 0.0001, 'the logo\'s circle reaches highest');
  // Segoe UI Semibold's letters, each 1/96 of the font size closer than the font sets them, as in
  // the banners: the word is 8170 of the font's 2048 units wide, its "i" the last 535, of which
  // its ink takes the first 409; the six gaps between the letters bring it 6 × 2048/96 back.
  near(max(word.xs), (8170 - 535 + 409 - (6 * 2048) / 96) / 2048, 0.0001, 'the word\'s width');
  // At a size, as the preview draws them: the same outlines, that much bigger.
  near(max(traced(layers[1], 12).xs), MarkLayout.INK_RIGHT * 12, 0.001, 'at 12');

  const pdf = MarkLayout.pdfMark().split('\n').filter((l) => l.length > 0);
  eq(pdf[0], '0.00048828125 0 0 0.00048828125 0 0 cm', 'in the font\'s units');
  eq(pdf.filter((l) => l.endsWith(' m')).length, t.reduce((a, x) => a + x.starts, 0), 'the contours start');
  eq(pdf.filter((l) => l === 'h').length, t.reduce((a, x) => a + x.closes, 0), 'and close');
  eq(pdf.filter((l) => l === 'f').length, layers.length, 'each layer filled');
  eq(pdf.filter((l) => l.endsWith(' rg')), ['0.2902 0.2471 0.4196 rg', '0.9098 0.8706 0.9725 rg', '0.2902 0.2471 0.4196 rg', '1 1 1 rg', '0.2902 0.2471 0.4196 rg'], 'the colours');
  // The sheet and its outline are painted at their own opacity, set by name.
  eq(pdf.filter((l) => l.endsWith(' gs')), ['/L3 gs', '/L4 gs'], 'the opacities, by name');
  eq(pdf[pdf.length - 1], 'Q', 'the last layer\'s state restored');
  // No text: nothing for a PDF's text search to find.
  assert(pdf.every((l) => !l.endsWith('Tj') && l !== 'BT'), 'no text');
  // The app's content to the last digit: its numbers worked out as the app's Floats are (compared
  // once with the app's own arithmetic, in Java, and kept here).
  eq(createHash('sha256').update(MarkLayout.pdfMark()).digest('hex'), '357d926a657f24b904e9280a8a024f04452269d62846456a19b0101f87da1f46', 'the app\'s content');
});

await test('MarkStyle: stays in its ranges', () => {
  const throws = (fn) => { try { fn(); return false; } catch (e) { return e instanceof RangeError; } };
  assert(throws(() => new MarkStyle({ size: 101 })), 'size 101');
  assert(throws(() => new MarkStyle({ opacity: 5 })), 'opacity 5');
  assert(throws(() => new MarkStyle({ size: 2.5 })), 'whole numbers only');
  assert(MarkStyle.of(150, 0).equals(new MarkStyle({ size: 100, opacity: 10 })), 'of() brings values into range');
  near(new MarkStyle().alpha, 0.3, 0.0001, 'alpha');
  eq([DEFAULT_SIZE, DEFAULT_OPACITY, MIN_OPACITY], [20, 30, 10], 'the app\'s defaults');
  eq(MarkStyle.of('35', null), new MarkStyle({ size: 35, opacity: 30 }), 'read from settings');
  eq(markStyle({ size: 40, opacity: 50 }), new MarkStyle({ size: 40, opacity: 50 }), 'a plain style');
  assert(markStyle(null) === null && sameMark(null, null) && !sameMark(null, new MarkStyle()), 'none');
});

// The outlines are the app's core/page/MarkGlyphs.kt as JavaScript, its numbers and outline strings
// unchanged: compared when the app's repository is next to this one (as tools/import-strings.mjs
// finds it), and, with tools/import-mark-glyphs.mjs, the file as that script writes it.
await test('mark-glyphs.js: the app\'s outlines', async () => {
  const kt = join(root, '..', 'pdfer', 'core', 'src', 'main', 'java', 'io', 'github', 'nath_goa', 'usugami', 'core', 'page', 'MarkGlyphs.kt');
  if (!existsSync(join(root, '..', 'pdfer'))) {
    console.log('  (the app\'s repository isn\'t next to this one: not compared)');
    return;
  }
  // With the app there, a missing file means it moved: a failure, not a skip.
  assert(existsSync(kt), `the app's repository is there, but not ${kt}`);
  const text = (await readFile(kt, 'utf8')).replace(/\r\n/g, '\n');
  for (const name of ['UNITS_PER_EM', 'ADVANCE', 'X_MIN', 'Y_MIN', 'X_MAX', 'Y_MAX']) {
    const m = text.match(new RegExp(`const val ${name} = (-?[0-9.]+)f?\\b`));
    eq(MarkGlyphs[name], Number(m?.[1]), `${name}`);
  }
  const layers = [...text.matchAll(/MarkLayer\((0x[0-9A-F]{6}), ([0-9.]+)f,\s*((?:"[^"]*"\s*\+?\s*)+),?\s*\),/g)].map((m) => ({
    rgb: Number(m[1]), alpha: Number(m[2]), outline: [...m[3].matchAll(/"([^"]*)"/g)].map((p) => p[1]).join(''),
  }));
  eq(layers.length, (text.match(/MarkLayer\(/g) || []).length, 'each of the app\'s layers read');
  eq(MarkGlyphs.LAYERS.map((l) => ({ rgb: l.rgb, alpha: l.alpha, outline: l.outline })), layers, 'the layers');
  const tool = join(root, 'tools', 'import-mark-glyphs.mjs');
  if (existsSync(tool)) {
    const { markGlyphsJs } = await import(new URL('../tools/import-mark-glyphs.mjs', import.meta.url).href);
    const file = (await readFile(join(root, 'site', 'app', 'js', 'engine', 'mark-glyphs.js'), 'utf8')).replace(/\r\n/g, '\n');
    assert(file === markGlyphsJs(text), 'mark-glyphs.js is as tools/import-mark-glyphs.mjs writes it (run node tools/import-mark-glyphs.mjs)');
  } else {
    console.log('  (tools/import-mark-glyphs.mjs isn\'t there: the file itself not compared)');
  }
});

// ---------------------------------------------------------------------------------------------
// Fixtures

/**
 * PageMarkDeviceTest's three pages: A4 upright, Letter turned a quarter clockwise with a crop box
 * smaller than the page, and a blank one with neither content nor resources. The first two share
 * their resources.
 */
async function pagesPdf({ objectStreams = false } = {}) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
  const shared = ctx.register(ctx.obj({ Font: { F1: font } }));
  const text = (s, x, y) => ctx.register(ctx.flateStream(`BT /F1 24 Tf ${x} ${y} Td (${s}) Tj ET`));
  const upright = doc.addPage([A4W, A4H]);
  upright.node.set(N('Resources'), shared);
  upright.node.set(N('Contents'), text('PAGE ONE', 72, 700));
  const turned = doc.addPage([612, 792]);
  turned.node.set(N('Resources'), shared);
  turned.node.set(N('Contents'), text('PAGE TWO', 100, 400));
  turned.setRotation(degrees(90));
  turned.setCropBox(50, 60, 500, 650);
  const blank = doc.addPage([A4W, A4H]);
  blank.node.delete(N('Resources'));
  blank.node.delete(N('Contents'));
  return doc.save({ useObjectStreams: objectStreams, addDefaultPage: false });
}

/** Pages upside down, turned left, and two that take their resources from the page tree. */
async function morePdf() {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
  const text = (s) => ctx.register(ctx.flateStream(`BT /F1 20 Tf 60 100 Td (${s}) Tj ET`));
  const pages = [
    { size: [400, 300], rotate: 180, text: 'UPSIDE' },
    { size: [300, 500], rotate: 270, text: 'LEFT', crop: [20, 30, 200, 400] },
    { size: [500, 500], text: 'INHERIT ONE', inherit: true },
    { size: [500, 500], text: 'INHERIT TWO', inherit: true },
  ];
  for (const p of pages) {
    const page = doc.addPage(p.size);
    page.node.set(N('Contents'), text(p.text));
    if (p.rotate) page.setRotation(degrees(p.rotate));
    if (p.crop) page.setCropBox(...p.crop);
    if (p.inherit) page.node.delete(N('Resources'));
    else page.node.set(N('Resources'), ctx.obj({ Font: { F1: font } }));
  }
  // The page tree holds the resources the last two take.
  const tree = ctx.lookup(doc.catalog.get(N('Pages')));
  tree.set(N('Resources'), ctx.register(ctx.obj({ Font: { F1: font } })));
  return doc.save({ useObjectStreams: false, addDefaultPage: false });
}

/** A page's content streams' bytes, decoded and joined. */
function contentOf(ctx, page) {
  const raw = ctx.lookup(page.get(N('Contents')));
  const list = raw instanceof PDFArray ? raw.asArray().map((r) => ctx.lookup(r)) : raw ? [raw] : [];
  return Buffer.concat(list.map((s) => Buffer.from(decodePDFRawStream(s).decode())));
}

/** What each page is (PageMarkDeviceTest.pages): its content's bytes, whether it has any, and its resources' names. */
async function pagesOf(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  return doc.getPages().map(({ node }) => {
    const resources = ctx.lookup(node.get(N('Resources')));
    const names = [];
    if (resources instanceof PDFDict) {
      for (const [key, value] of resources.entries()) {
        const inner = ctx.lookup(value);
        if (inner instanceof PDFDict && inner.keys().length) for (const k of inner.keys()) names.push(`${key.decodeText()}/${k.decodeText()}`);
        else names.push(key.decodeText());
      }
    }
    return { content: b64(contentOf(ctx, node)), hasContents: node.get(N('Contents')) !== undefined, resources: names.sort(), hasResources: node.has(N('Resources')) };
  });
}

/** A page as shown (PageFrame), from its crop box kept to its media box and its rotation. */
function frameOf(page) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const left = Math.max(media.x, crop.x);
  const bottom = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - left;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - bottom;
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const sideways = rotation === 90 || rotation === 270;
  return {
    left, bottom, width, height, rotation,
    shownWidth: sideways ? height : width,
    shownHeight: sideways ? width : height,
    /** The page's own coordinates of the shown point (x, y). */
    toPage(x, y) {
      switch (rotation) {
        case 90: return [left + width - y, bottom + x];
        case 180: return [left + width - x, bottom + height - y];
        case 270: return [left + y, bottom + height - x];
        default: return [left + x, bottom + y];
      }
    },
    /** The shown point (origin bottom-left, y up) of the page's own (x, y). */
    toShown(px, py) {
      const x = px - left;
      const y = py - bottom;
      switch (rotation) {
        case 90: return [y, width - x];
        case 180: return [width - x, height - y];
        case 270: return [height - y, x];
        default: return [x, y];
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The shapes filled on a page, as a PDF viewer draws them (PageMarkDeviceTest.fills): a small
// reader of content streams, enough for these PDFs (paths, colours, opacity, forms and transparency
// groups; text is no filled shape).

/** The tokens of content stream `text`: numbers, names, strings, and operators. */
function tokensOf(text) {
  const out = [];
  const space = (c) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0';
  const delimiter = (c) => '()<>[]{}/%'.includes(c);
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (space(c)) { i++; continue; }
    if (c === '%') { while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++; continue; }
    if (c === '(') {
      let depth = 1;
      let j = i + 1;
      for (; j < text.length && depth; j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === '(') depth++;
        else if (text[j] === ')') depth--;
      }
      out.push({ string: text.slice(i + 1, j - 1) });
      i = j;
      continue;
    }
    if (text.startsWith('<<', i) || text.startsWith('>>', i)) { out.push({ op: text.slice(i, i + 2) }); i += 2; continue; }
    if (c === '<') { const j = text.indexOf('>', i); out.push({ string: text.slice(i + 1, j) }); i = j + 1; continue; }
    if (c === '[' || c === ']') { out.push({ op: c }); i++; continue; }
    let j = i + 1;
    while (j < text.length && !space(text[j]) && !delimiter(text[j])) j++;
    const word = text.slice(i, j);
    i = j;
    if (c === '/') out.push({ name: word.slice(1) });
    else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) out.push({ num: Number(word) });
    else out.push({ op: word });
  }
  return out;
}

/** [a b c d e f] × [a b c d e f]: `m` applied first, then `n`. */
const times = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];

/**
 * The shapes filled on `page` (a pdf-lib page dictionary) of `doc`: the points of each one's
 * outline on the page, its colour's components and opacity, and the opacity of the transparency
 * group it is painted in (1 outside one). Inside a group, the opacity starts again at 1.
 * @returns {{ points: number[][], colour: number[], alpha: number, groupAlpha: number }[]}
 */
function fillsOn(doc, page) {
  const ctx = doc.context;
  const fills = [];
  let resources = page;
  for (let n = page; n; n = ctx.lookup(n.get(N('Parent')))) {
    const r = ctx.lookup(n.get(N('Resources')));
    if (r instanceof PDFDict) { resources = r; break; }
  }
  const entry = (res, kind, name) => {
    const all = res instanceof PDFDict ? ctx.lookup(res.get(N(kind))) : null;
    return all instanceof PDFDict ? ctx.lookup(all.get(N(name))) : undefined;
  };
  const numberOf = (v) => ctx.lookup(v)?.asNumber?.();
  const run = (text, res, start, depth) => {
    let state = start;
    const saved = [];
    let points = [];
    let operands = [];
    const tokens = tokensOf(text);
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k];
      if (t.op === '<<') {
        for (let open = 1; open && ++k < tokens.length;) open += tokens[k].op === '<<' ? 1 : tokens[k].op === '>>' ? -1 : 0;
        operands.push({ dict: true });
        continue;
      }
      if (t.op === '[') {
        while (++k < tokens.length && tokens[k].op !== ']');
        operands.push({ array: true });
        continue;
      }
      if (t.op === undefined) { operands.push(t); continue; }
      const v = operands.map((o) => o.num);
      const at = (x, y) => {
        const m = state.ctm;
        return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      };
      switch (t.op) {
        case 'q': saved.push(state); state = { ...state }; break;
        case 'Q': state = saved.pop() ?? state; break;
        case 'cm': state = { ...state, ctm: times(v, state.ctm) }; break;
        case 'gs': {
          const ca = numberOf(entry(res, 'ExtGState', operands[0].name)?.get(N('ca')));
          if (ca !== undefined) state = { ...state, alpha: ca };
          break;
        }
        case 'g': case 'rg': case 'k': case 'sc': case 'scn': state = { ...state, colour: v.filter((x) => x !== undefined) }; break;
        case 'm': case 'l': points.push(at(v[0], v[1])); break;
        case 'c': points.push(at(v[0], v[1]), at(v[2], v[3]), at(v[4], v[5])); break;
        case 'v': case 'y': points.push(at(v[0], v[1]), at(v[2], v[3])); break;
        case 're': points.push(at(v[0], v[1]), at(v[0] + v[2], v[1]), at(v[0] + v[2], v[1] + v[3]), at(v[0], v[1] + v[3])); break;
        case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*':
          fills.push({ points, colour: state.colour, alpha: state.alpha, groupAlpha: state.groupAlpha });
          points = [];
          break;
        case 'n': case 'S': case 's': points = []; break;
        case 'Do': {
          const form = entry(res, 'XObject', operands[0].name);
          if (!(form instanceof PDFStream) || ctx.lookup(form.dict.get(N('Subtype')))?.decodeText() !== 'Form' || depth > 8) break;
          const matrix = ctx.lookup(form.dict.get(N('Matrix')));
          let inner = { ...state, ctm: matrix instanceof PDFArray ? times(matrix.asArray().map(numberOf), state.ctm) : state.ctm };
          // A transparency group takes the opacity as a whole; inside it, it starts again at 1.
          if (form.dict.get(N('Group')) !== undefined) inner = { ...inner, groupAlpha: state.alpha, alpha: 1 };
          const formResources = ctx.lookup(form.dict.get(N('Resources')));
          run(Buffer.from(decodePDFRawStream(form).decode()).toString('latin1'), formResources instanceof PDFDict ? formResources : res, inner, depth + 1);
          break;
        }
        default:
      }
      operands = [];
    }
  };
  // A page's content streams are read as one, a break between each (a stream may end without one).
  const raw = ctx.lookup(page.get(N('Contents')));
  const streams = raw instanceof PDFArray ? raw.asArray().map((r) => ctx.lookup(r)) : raw ? [raw] : [];
  const text = streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')).join('\n');
  run(text, resources, { ctm: [1, 0, 0, 1, 0, 0], colour: [0], alpha: 1, groupAlpha: 1 }, 0);
  return fills;
}

/** The points of the word's outline (the mark's first layer), in font sizes from its baseline's start. */
const wordPoints = (() => {
  const points = [];
  MarkLayout.LAYERS[0].draw({
    moveTo: (x, y) => points.push([x, y]),
    lineTo: (x, y) => points.push([x, y]),
    quadTo: (x1, y1, x, y) => points.push([x1, y1], [x, y]),
    close: () => {},
  });
  return points;
})();

/** How many times each page of `bytes` shows the mark: the shapes filled, as many as the mark has. */
async function marksIn(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((p) => fillsOn(doc, p.node).length / MarkLayout.LAYERS.length);
}

// ---------------------------------------------------------------------------------------------
// The mark's objects, as the app's PageMark writes them

/** The form's box as the app writes it: round the mark's shapes, with room to spare. */
const MARK_BOX = [-0.0219, -0.3354, 5.3471, 0.9752];

/** The mark's parts on each page of `bytes`, as the app's PageMark writes them. */
async function markParts(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const num = (v) => ctx.lookup(v)?.asNumber?.();
  const nameOf = (v) => ctx.lookup(v)?.decodeText?.();
  const text = (s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1');
  const sub = (dict, ...keys) => keys.reduce((d, k) => (d instanceof PDFDict ? ctx.lookup(d.get(N(k))) : undefined), dict);
  return doc.getPages().map((page) => {
    const list = ctx.lookup(page.node.get(N('Contents')));
    const streams = list instanceof PDFArray ? list.asArray() : [page.node.get(N('Contents'))];
    const first = ctx.lookup(streams[0]);
    const last = ctx.lookup(streams[streams.length - 1]);
    const marker = last instanceof PDFStream ? ctx.lookup(last.dict.get(N('UsugamiMark'))) : null;
    const name = marker instanceof PDFDict ? ctx.lookup(marker.get(N('Name'))) : null;
    const resources = ctx.lookup(page.node.getInheritableAttribute?.(N('Resources')) ?? page.node.get(N('Resources')));
    const xObjects = resources instanceof PDFDict ? ctx.lookup(resources.get(N('XObject'))) : null;
    const formRef = name && xObjects instanceof PDFDict ? xObjects.get(name) : null;
    const form = formRef ? ctx.lookup(formRef) : null;
    const formResources = form ? ctx.lookup(form.dict.get(N('Resources'))) : null;
    const gs = sub(formResources, 'ExtGState', 'GS');
    const shapes = sub(formResources, 'XObject', 'Shapes');
    const group = shapes ? ctx.lookup(shapes.dict.get(N('Group'))) : null;
    return {
      page,
      frame: frameOf(page),
      count: streams.length,
      first: first ? text(first) : null,
      firstMarker: first instanceof PDFStream ? ctx.lookup(first.dict.get(N('UsugamiMark'))) === PDFBool.True : false,
      last: last ? text(last) : null,
      version: marker ? num(marker.get(N('Version'))) : null,
      size: marker ? num(marker.get(N('Size'))) : null,
      opacity: marker ? num(marker.get(N('Opacity'))) : null,
      matrix: marker ? ctx.lookup(marker.get(N('Matrix'))).asArray().map(num) : null,
      name: name ? name.decodeText() : null,
      was: marker ? marker.get(N('Was')) !== undefined : null,
      madeXObjects: marker ? ctx.lookup(marker.get(N('MadeXObjects'))) === PDFBool.True : null,
      madeResources: marker ? ctx.lookup(marker.get(N('MadeResources'))) === PDFBool.True : null,
      formTag: formRef ? String(formRef) : null,
      form: form ? {
        marker: ctx.lookup(form.dict.get(N('UsugamiMark'))) === PDFBool.True,
        subtype: nameOf(form.dict.get(N('Subtype'))),
        bbox: ctx.lookup(form.dict.get(N('BBox'))).asArray().map(num),
        content: text(form),
        resources: formResources.keys().map((k) => k.decodeText()).sort(),
        font: formResources.get(N('Font')) !== undefined,
      } : null,
      alpha: gs ? num(gs.get(N('ca'))) : null,
      shapes: shapes ? {
        marker: ctx.lookup(shapes.dict.get(N('UsugamiMark'))) === PDFBool.True,
        subtype: nameOf(shapes.dict.get(N('Subtype'))),
        filter: nameOf(shapes.dict.get(N('Filter'))),
        bbox: ctx.lookup(shapes.dict.get(N('BBox'))).asArray().map(num),
        group: group ? {
          type: nameOf(group.get(N('Type'))), s: nameOf(group.get(N('S'))), cs: nameOf(group.get(N('CS'))),
          isolated: ctx.lookup(group.get(N('I'))) === PDFBool.True,
        } : null,
        states: Object.fromEntries((sub(shapes.dict, 'Resources', 'ExtGState')?.keys() ?? []).map((k) => [k.decodeText(), num(sub(shapes.dict, 'Resources', 'ExtGState', k.decodeText()).get(N('ca')))])),
        content: text(shapes),
      } : null,
      fills: fillsOn(doc, page.node),
    };
  });
}

/**
 * Checks each page of `bytes` carries `style` once, in its corner as shown, as the app writes it:
 * the word and the logo's shapes, each filled in its colour and opacity, together in a group at the
 * style's opacity, where it goes on the page as shown, upright; and that it isn't text.
 */
async function checkMarked(bytes, style, label) {
  const parts = await markParts(bytes);
  const forms = new Set(parts.map((p) => p.formTag));
  eq(forms.size, 1, `${label}: one form for the whole PDF`);
  for (const [i, p] of parts.entries()) {
    const at = `${label} page ${i + 1}`;
    assert(p.firstMarker && p.first === 'q\n', `${at}: the state is saved first (${JSON.stringify(p.first)})`);
    assert(p.last.startsWith('Q\nq\n/Artifact <</Type /Pagination /Subtype /Watermark>> BDC\n'), `${at}: drawn last as a pagination artifact: ${p.last}`);
    assert(p.last.endsWith(` cm\n/${p.name} Do\nEMC\nQ\n`), `${at}: draws its form: ${p.last}`);
    eq([p.version, p.size, p.opacity], [3, style.size, style.opacity], `${at}: the mark's version and the style it says`);
    assert(p.name === 'UsugamiMark', `${at}: the form's name`);
    assert(p.form.marker && p.form.subtype === 'Form', `${at}: the form is marked`);
    eq(p.form.bbox, MARK_BOX, `${at}: the form's box`);
    eq(p.form.content, '/GS gs\n/Shapes Do\n', `${at}: the form draws the shapes at its opacity`);
    eq(p.form.resources, ['ExtGState', 'XObject'], `${at}: no font`);
    near(p.alpha, style.opacity / 100, 0.0001, `${at}: its opacity`);
    // The shapes, in a transparency group of their own, painted on nothing, then onto the page.
    eq({ ...p.shapes, content: undefined }, {
      marker: true, subtype: 'Form', filter: 'FlateDecode', bbox: MARK_BOX,
      group: { type: 'Group', s: 'Transparency', cs: 'DeviceRGB', isolated: true }, states: { L3: 0.55, L4: 0.4 },
    }, `${at}: the shapes' form`);
    eq(p.shapes.content, MarkLayout.pdfMark(), `${at}: the shapes`);
    // Where the word goes on the page as shown: its baseline's start, its size, upright.
    const place = MarkLayout.place(style, p.frame.shownWidth, p.frame.shownHeight);
    const [x, y] = p.frame.toPage(place.x, place.y);
    const [rx, ry] = p.frame.toPage(place.x + place.fontSize, place.y);
    const [ux, uy] = p.frame.toPage(place.x, place.y + place.fontSize);
    const m = p.matrix;
    near(m[4], x, 0.01, `${at}: x`);
    near(m[5], y, 0.01, `${at}: y`);
    near(m[0] + m[4], rx, 0.01, `${at}: runs right as shown (x)`);
    near(m[1] + m[5], ry, 0.01, `${at}: runs right as shown (y)`);
    near(m[2] + m[4], ux, 0.01, `${at}: stands up as shown (x)`);
    near(m[3] + m[5], uy, 0.01, `${at}: stands up as shown (y)`);
    // The matrix the content draws with is the one the marker keeps.
    const drawn = p.last.split('\n').find((l) => l.endsWith(' cm')).split(' ').slice(0, 6).map(Number);
    eq(drawn, m, `${at}: drawn where its marker says`);

    // As a viewer draws it (PageMarkDeviceTest.checkMarked): the mark once, each shape in its
    // colour and opacity, in a group at the style's opacity.
    eq(p.fills.length, MarkLayout.LAYERS.length, `${at}: has the mark once`);
    for (const [k, layer] of MarkLayout.LAYERS.entries()) {
      const fill = p.fills[k];
      eq(fill.colour.map((c) => Math.round(c * 255)), [layer.rgb >> 16, (layer.rgb >> 8) & 0xff, layer.rgb & 0xff], `${at} shape ${k + 1}: its colour`);
      near(fill.alpha, layer.alpha, 0.0001, `${at} shape ${k + 1}: its opacity`);
      near(fill.groupAlpha, style.alpha, 0.0001, `${at} shape ${k + 1}: the group's opacity`);
    }
    const f = place.fontSize;
    const shown = p.fills.flatMap((fill) => fill.points).map(([px, py]) => p.frame.toShown(px, py));
    // Its outlines reach as far as the mark's do, from where the word starts.
    near(min(shown.map((s) => s[0])), place.x + MarkLayout.INK_LEFT * f, 0.05, `${at}: its left`);
    near(max(shown.map((s) => s[0])), place.x + MarkLayout.INK_RIGHT * f, 0.05, `${at}: its right`);
    near(min(shown.map((s) => s[1])), place.y - MarkLayout.DESCENT * f, 0.05, `${at}: its bottom`);
    near(max(shown.map((s) => s[1])), place.y + MarkLayout.INK_TOP * f, 0.05, `${at}: its top`);
    // Upright as shown: its "U" starts where it does in the word.
    near(shown[0][0], place.x + wordPoints[0][0] * f, 0.05, `${at}: the "U" starts (x)`);
    near(shown[0][1], place.y + wordPoints[0][1] * f, 0.05, `${at}: the "U" starts (y)`);
    assert(max(shown.map((s) => s[0])) < p.frame.shownWidth, `${at}: the mark ends before the page's right edge`);
  }
  return parts;
}

/**
 * `bytes` marked in `style` by hand, as the Android app's PageMark writes it: `version` in the
 * markers (none for 0), and the form `form(ctx)` gives ({ content, dict, flate }). The matrix is
 * where the mark goes now, as the app works it out, with its numbers as COSFloat writes them.
 */
async function markByHand(bytes, style, version, form) {
  const doc = await PDFDocument.load(bytes);
  const ctx = doc.context;
  const made = form(ctx);
  const dict = { Type: 'XObject', Subtype: 'Form', UsugamiMark: true, ...made.dict };
  const formRef = ctx.register(made.flate ? ctx.flateStream(made.content, dict) : ctx.stream(made.content, dict));
  const before = ctx.register(ctx.stream('q\n', { UsugamiMark: true }));
  for (const p of doc.getPages()) {
    const was = p.node.get(N('Contents'));
    let resources = ctx.lookup(p.node.get(N('Resources')));
    const madeResources = !resources;
    if (!resources) { resources = ctx.obj({}); p.node.set(N('Resources'), resources); }
    let x = ctx.lookup(resources.get(N('XObject')));
    const madeX = !x;
    if (!x) { x = ctx.obj({}); resources.set(N('XObject'), x); }
    x.set(N('UsugamiMark'), formRef);
    const f = frameOf(p);
    const place = MarkLayout.place(style, f.shownWidth, f.shownHeight);
    const [ex, ey] = f.toPage(place.x, place.y);
    const [rx, ry] = f.toPage(place.x + place.fontSize, place.y);
    const [ux, uy] = f.toPage(place.x, place.y + place.fontSize);
    const m = [rx - ex, ry - ey, ux - ex, uy - ey, ex, ey].map((v) => Number(v.toFixed(4)));
    const marker = ctx.obj({ ...(version ? { Version: version } : {}), Size: style.size, Opacity: style.opacity, Matrix: m, Name: N('UsugamiMark') });
    if (was) marker.set(N('Was'), was);
    if (madeX) marker.set(N('MadeXObjects'), PDFBool.True);
    if (madeResources) marker.set(N('MadeResources'), PDFBool.True);
    const after = ctx.register(ctx.stream(`Q\nq\n/Artifact <</Type /Pagination /Subtype /Watermark>> BDC\n${m.join(' ')} cm\n/UsugamiMark Do\nEMC\nQ\n`, { UsugamiMark: marker }));
    const own = was ? [was] : [];
    p.node.set(N('Contents'), ctx.obj([before, ...own, after]));
  }
  return doc.save({ useObjectStreams: false });
}

/** The forms the Android app's PageMark wrote: the word as text (1.6.1), grey outlines (1.6.2 to 4.0.0), and now. */
const FORMS = {
  // The word written as text in Helvetica Bold, without a version: the app's 1.6.1, and this web app before 3.0.0.
  text: (style) => () => ({
    content: '/GS gs\n0.2 g\nBT\n/F 1 Tf\n(Usugami) Tj\nET\n',
    dict: {
      BBox: [0, -0.3, 4.323, 0.8],
      Resources: {
        Font: { F: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica-Bold', Encoding: 'WinAnsiEncoding' } },
        ExtGState: { GS: { Type: 'ExtGState', ca: style.alpha } },
      },
    },
  }),
  // The word's outlines filled in grey, version 2: the app's 1.6.2 to 4.0.0 (here a stand-in shape).
  grey: (style) => () => ({
    content: '/GS gs\n0.2 g\n0.00048828125 0 0 0.00048828125 0 0 cm\n160 0 m\n8000 0 l\n8000 1434 l\n160 1434 l\nh\nf\n',
    flate: true,
    dict: { BBox: [-0.0219, -0.3121, 4.2004, 0.8351], Resources: { ExtGState: { GS: { Type: 'ExtGState', ca: style.alpha } } } },
  }),
  // As the app's 4.0.1 writes it.
  now: (style) => (ctx) => ({
    content: '/GS gs\n/Shapes Do\n',
    dict: {
      BBox: MARK_BOX,
      Resources: {
        ExtGState: { GS: { Type: 'ExtGState', ca: style.alpha } },
        XObject: {
          Shapes: ctx.register(ctx.flateStream(MarkLayout.pdfMark(), {
            Type: 'XObject', Subtype: 'Form', BBox: MARK_BOX,
            Group: { Type: 'Group', S: 'Transparency', CS: 'DeviceRGB', I: true },
            Resources: { ExtGState: { L3: { Type: 'ExtGState', ca: 0.55 }, L4: { Type: 'ExtGState', ca: 0.4 } } },
            UsugamiMark: true,
          })),
        },
      },
    },
  }),
};

// ---------------------------------------------------------------------------------------------
// The engine, in Node

const base = await pagesPdf();
const more = await morePdf();

await test('engine: marks each page as shown, changes it and takes it off again', async () => {
  const before = await pagesOf(base);
  const style = new MarkStyle();
  const marked = await markPdf(base, style);
  assert(marked && mayCarryMark(marked) && !mayCarryMark(base), 'marked');
  const parts = await checkMarked(marked, style, 'default');
  eq(parts.map((p) => [p.was, p.madeXObjects, p.madeResources]), [[true, true, false], [true, false, false], [false, true, true]], 'what the marker keeps (the second page finds the XObjects the first, sharing its resources, made)');
  // Asked again, it is already there: nothing changes.
  eq(await markPdf(marked, { size: 20, opacity: 30 }), null, 'the same mark again');
  assert(carriesMark(await PDFDocument.load(marked), style), 'carries it');

  // At its largest, the mark starts on the middle of each page as shown; once, fully opaque.
  const largest = new MarkStyle({ size: 100, opacity: 100 });
  const big = await markPdf(marked, largest);
  const bigParts = await checkMarked(big, largest, 'largest');
  for (const p of bigParts) near(MarkLayout.place(largest, p.frame.shownWidth, p.frame.shownHeight).x, p.frame.shownWidth / 2, 0.01, 'mid-page');
  assert(!carriesMark(await PDFDocument.load(big), style), 'no longer the default');

  // Taken off, each page is as it was: the same content and resources, and nothing filled.
  const off = await markPdf(big, null);
  assert(off && !mayCarryMark(off), 'nothing of it is left');
  const after = await pagesOf(off);
  eq(after, before, 'each page as it was');
  assert(!after[2].hasResources, 'the blank page has no resources again');
  eq(await marksIn(off), [0, 0, 0], 'no shape drawn');
  eq(await markPdf(off, null), null, 'nothing to take off');
  const doc = await PDFDocument.load(off);
  assert(!hasMark(doc) && carriesMark(doc, null), 'no mark');
});

await test('engine: upside down, turned left, cropped, and resources from the page tree', async () => {
  const before = await pagesOf(more);
  const style = new MarkStyle({ size: 45, opacity: 60 });
  const marked = await markPdf(more, style);
  const parts = await checkMarked(marked, style, 'more');
  // The two pages sharing the tree's resources share one name for the form.
  eq(parts.map((p) => p.name), ['UsugamiMark', 'UsugamiMark', 'UsugamiMark', 'UsugamiMark'], 'names');
  eq(await pagesOf(await markPdf(marked, null)), before, 'as it was');
  // In the same PDF with object streams too.
  const packed = await pagesPdf({ objectStreams: true });
  const packedMarked = await markPdf(packed, style);
  await checkMarked(packedMarked, style, 'object streams');
  eq(await pagesOf(await markPdf(packedMarked, null)), await pagesOf(packed), 'object streams: as it was');
});

await test('engine: a page turned or cropped since it was marked gets it in its corner again', async () => {
  const style = new MarkStyle();
  const marked = await markPdf(base, style);
  for (const change of ['turn', 'crop']) {
    const doc = await PDFDocument.load(marked);
    if (change === 'turn') doc.getPage(0).setRotation(degrees(90));
    else doc.getPage(0).setCropBox(100, 100, 300, 300);
    const changed = await doc.save();
    assert(!carriesMark(await PDFDocument.load(changed), style), `${change}: no longer where it goes`);
    const again = await markPdf(changed, style);
    assert(again, `${change}: marked again`);
    await checkMarked(again, style, change);
  }
});

// PageMarkDeviceTest.aMarkWrittenAsTextIsTakenOffAndDrawnAnew, and the grey one: PDFs that already
// have an earlier mark get the new one when the watermark is next changed or turned on for them.
await test('engine: a mark written as text, or drawn in grey, is taken off as exactly, and asked for again, drawn anew', async () => {
  const before = await pagesOf(base);
  const style = new MarkStyle();
  for (const [kind, version, label] of [['text', 0, 'as text (the app\'s 1.6.1, the web app before 3.0.0)'], ['grey', 2, 'in grey (the app\'s 1.6.2 to 4.0.0)']]) {
    for (const wanted of [null, style]) {
      const old = await markByHand(base, style, version, FORMS[kind](style));
      const parts = await markParts(old);
      if (kind === 'text') assert(parts[0].form.content.includes('(Usugami) Tj') && parts[0].form.font, `${label}: the word is text`);
      const oldDoc = await PDFDocument.load(old);
      // Of the style asked for and where it goes, but an earlier version's.
      assert(hasMark(oldDoc) && !carriesMark(oldDoc, style), `${label}: not the mark asked for`);
      const out = await markPdf(old, wanted);
      assert(out, `${label}: changed`);
      if (wanted) {
        await checkMarked(out, style, label);
      } else {
        eq(await pagesOf(out), before, `${label}: taken off, the pages as they were`);
        assert(!mayCarryMark(out), `${label}: nothing of it left`);
      }
    }
  }
});

await test('engine: a name taken by another XObject, and a mark made by the Android app', async () => {
  // A page whose resources already have an XObject called UsugamiMark that isn't Usugami's.
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const theirs = ctx.register(ctx.stream('0 0 1 1 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
  const page = doc.addPage([300, 300]);
  page.node.set(N('Resources'), ctx.obj({ XObject: { UsugamiMark: theirs } }));
  page.node.set(N('Contents'), ctx.register(ctx.stream('/UsugamiMark Do')));
  const bytes = await doc.save({ useObjectStreams: false });
  const marked = await markPdf(bytes, new MarkStyle());
  const parts = await markParts(marked);
  eq(parts[0].name, 'UsugamiMark1', 'a name of its own');
  eq(parts[0].fills.length, 1 + MarkLayout.LAYERS.length, 'theirs drawn, then the mark');
  const off = await pagesOf(await markPdf(marked, null));
  eq(off, await pagesOf(bytes), 'theirs left in place');

  // As the Android app's 4.0.1 writes it with PDFBox: a direct array of what was there, floats as
  // COSFloat writes them.
  const style = new MarkStyle({ size: 30, opacity: 50 });
  const fromAndroid = await markByHand(base, style, 3, FORMS.now(style));
  await checkMarked(fromAndroid, style, 'the Android app\'s');
  const androidDoc = await PDFDocument.load(fromAndroid);
  assert(carriesMark(androidDoc, style), 'the web reads the Android app\'s mark as its own');
  eq(await markPdf(fromAndroid, style), null, 'already as asked');
  eq(await pagesOf(await markPdf(fromAndroid, null)), await pagesOf(base), 'the Android app\'s mark taken off, the pages as they were');
  assert(unmark(androidDoc) && !hasMark(androidDoc), 'unmark() in memory');
});

await test('engine: tools read a marked PDF without the mark (loadPdf); passwords', async () => {
  const marked = await markPdf(base, new MarkStyle({ size: 100 }));
  const doc = await loadPdf(marked);
  assert(wasUnmarked(doc) && !hasMark(doc), 'loaded without it');
  eq(await pagesOf(await doc.save({ useObjectStreams: false })), await pagesOf(base), 'the pages as they were');
  const kept = await loadPdf(marked, { unmark: false });
  assert(!wasUnmarked(kept) && hasMark(kept), 'unmark: false keeps it');
  const plain = await loadPdf(base);
  assert(!wasUnmarked(plain) && !wasEncrypted(plain), 'a PDF without it');
  // The previews' copy without it.
  const view = await unmarkPdf(marked);
  assert(view && !mayCarryMark(view), 'unmarkPdf');
  eq(await unmarkPdf(base), null, 'nothing to take off');

  // A PDF with a password, or only restricted by an owner password, can't be changed.
  for (const userPassword of ['secret', '']) {
    const locked = await PDFDocument.load(await markPdf(base, new MarkStyle()));
    locked.encrypt({ userPassword, ownerPassword: 'owner' });
    const lockedBytes = await locked.save();
    let err = null;
    try { await markPdf(lockedBytes, new MarkStyle({ size: 50 })); } catch (e) { err = e; }
    eq(err?.key, 'mark_failed', `can't be changed (user password ${JSON.stringify(userPassword)})`);
    // A tool opens it, decrypted, without the mark.
    const opened = await loadPdf(lockedBytes, userPassword ? { password: userPassword } : {});
    assert(wasEncrypted(opened) && wasUnmarked(opened) && !hasMark(opened), 'opened by a tool');
  }
});

await test('engine: quick enough on a long PDF', async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
  for (let i = 0; i < 600; i++) {
    const page = doc.addPage([A4W, A4H]);
    page.node.set(N('Resources'), ctx.obj({ Font: { F1: font } }));
    page.node.set(N('Contents'), ctx.register(ctx.flateStream(`BT /F1 12 Tf 72 700 Td (Page ${i + 1}) Tj ET`)));
  }
  const long = await doc.save();
  let started = performance.now();
  const marked = await markPdf(long, new MarkStyle());
  const markMs = performance.now() - started;
  started = performance.now();
  const off = await markPdf(marked, null);
  const offMs = performance.now() - started;
  console.log(`  600 pages: marked in ${markMs.toFixed(0)} ms, taken off in ${offMs.toFixed(0)} ms`);
  assert(markMs < 15000 && offMs < 15000, 'not held up');
  eq((await PDFDocument.load(off)).getPageCount(), 600, 'every page');
  // One form, with its shapes, for all of them: the PDF grows by the pages' own small streams.
  assert(marked.length - long.length < 600 * 400 + 20000, `small (${marked.length - long.length} bytes more)`);
});

await test('strings: the app\'s English', () => {
  eq(markStrings.mark_title, 'Usugami watermark', 'title');
  eq(markStrings.mark_detail, 'Adds a small "Usugami" in the corner of each page, to support the app.', 'detail');
  eq(markStrings.mark_adding, 'Adding the Usugami watermark…', 'adding');
  eq(markStrings.mark_working, 'Updating the watermark…', 'working');
  eq(markStrings.mark_failed, "Couldn't change the Usugami watermark. Check that there is enough free storage.", 'failed');
  eq(Object.keys(markStrings).sort(), ['mark_adding', 'mark_adjust', 'mark_detail', 'mark_failed', 'mark_percent', 'mark_preview_description', 'mark_title', 'mark_working', 'web_mark_opacity', 'web_mark_size'], 'every mark_ string');
});

// ---------------------------------------------------------------------------------------------
// In the browser: pdf.js draws the marks

const HELPERS = `(() => {
  const root = new URL('./', location.href);
  const mod = (p) => import(new URL(p, root).href);
  const toBytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const draw = async (doc, i, scale) => {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvas: c, viewport: vp, background: '#ffffff' }).promise;
    return c;
  };
  window.__mk = {
    toBytes, toB64, mod, draw,
    async mark(data, style) {
      const m = await mod('js/engine/page-mark.js');
      const out = await m.markPdf(toBytes(data), style);
      return out ? toB64(out) : null;
    },
    /** Each page: its size as shown, and its text. */
    async read(data) {
      const { openPdfJs } = await mod('js/lib/pdfjs.js');
      const doc = await openPdfJs(toBytes(data));
      const pages = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 1 });
        const tc = await page.getTextContent();
        pages.push({ width: vp.width, height: vp.height, text: tc.items.map((it) => it.str).join(' ') });
      }
      doc.loadingTask.destroy();
      return pages;
    },
    /**
     * Each page of afterData drawn at scale (as shown, y down), against beforeData: where pixels
     * changed, the darkest channel there, how many of them aren't in the purple's hue (blue clearly
     * above green), where the logo's lilac and the deep purple are, and the colours at samples
     * ([page index] = [[x, y], ...] in pixels).
     */
    async changes(beforeData, afterData, scale, samples = []) {
      const { openPdfJs } = await mod('js/lib/pdfjs.js');
      const a = await openPdfJs(toBytes(beforeData));
      const b = await openPdfJs(toBytes(afterData));
      const out = [];
      for (let i = 1; i <= a.numPages; i++) {
        const x = (await draw(a, i, scale)).getContext('2d', { willReadFrequently: true });
        const yc = await draw(b, i, scale);
        const w = yc.width, hgt = yc.height;
        const X = x.getImageData(0, 0, w, hgt).data;
        const Y = yc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, hgt).data;
        let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, n = 0, darkest = 255, grey = 0;
        let lilac = 0, lilacMinX = Infinity, dark = 0, darkMinX = Infinity;
        for (let p = 0; p < Y.length; p += 4) {
          const d = Math.max(Math.abs(X[p] - Y[p]), Math.abs(X[p + 1] - Y[p + 1]), Math.abs(X[p + 2] - Y[p + 2]));
          if (d <= 8) continue;
          const k = p / 4, px = k % w, py = Math.floor(k / w);
          const r = Y[p], g = Y[p + 1], bl = Y[p + 2];
          n++; minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
          darkest = Math.min(darkest, r, g, bl);
          if (255 - g >= 20 && bl - g < 0.1 * (255 - g)) grey++;
          if (r > 215 && bl > 235 && bl - g > 15) { lilac++; lilacMinX = Math.min(lilacMinX, px); }
          if (Math.max(r, g, bl) < 130) { dark++; darkMinX = Math.min(darkMinX, px); }
        }
        const at = (samples[i - 1] || []).map(([sx, sy]) => { const k = (Math.floor(sy) * w + Math.floor(sx)) * 4; return [Y[k], Y[k + 1], Y[k + 2]]; });
        out.push({ width: w, height: hgt, n, minX, minY, maxX, maxY, darkest, grey, lilac, lilacMinX, dark, darkMinX, at });
      }
      a.loadingTask.destroy(); b.loadingTask.destroy();
      return out;
    },
    /** Page i of data drawn at scale, the part [x, y, w, h] (pixels) of it, as a PNG (base64). */
    async picture(data, i, scale, [cx, cy, cw, ch]) {
      const { openPdfJs } = await mod('js/lib/pdfjs.js');
      const doc = await openPdfJs(toBytes(data));
      const c = await draw(doc, i, scale);
      doc.loadingTask.destroy();
      const part = document.createElement('canvas');
      part.width = Math.round(cw); part.height = Math.round(ch);
      part.getContext('2d').drawImage(c, -Math.round(cx), -Math.round(cy));
      return part.toDataURL('image/png').split(',')[1];
    },
  };
})()`;

/** Where the mark's outlines reach on a page shown `width` × `height` drawn at `scale` (pixels, y down). */
function inkBox(style, width, height, scale) {
  const place = MarkLayout.place(new MarkStyle(style), width, height);
  const f = place.fontSize;
  return {
    place,
    left: (place.x + MarkLayout.INK_LEFT * f) * scale,
    right: (place.x + MarkLayout.INK_RIGHT * f) * scale,
    top: (height - place.y - MarkLayout.INK_TOP * f) * scale,
    bottom: (height - place.y + MarkLayout.DESCENT * f) * scale,
    /** The pixel of the point (x, y) of the mark, in font units from the word's baseline's start. */
    at: (x, y) => [(place.x + (x / MarkGlyphs.UNITS_PER_EM) * f) * scale, (height - place.y - (y / MarkGlyphs.UNITS_PER_EM) * f) * scale],
  };
}

/**
 * A point of the logo's disc that nothing else lies over but the lilac circle under it, in font
 * units: between the disc's left edge and the sheet's outline, at the disc's middle height.
 */
const DISC_ONLY = [9205, 661];
/** The colour a mark faded as a whole shows there on white paper at `alpha`: the disc's, faded. */
const discFaded = (alpha) => [0x4A, 0x3F, 0x6B].map((c) => (1 - alpha) * 255 + alpha * c);
/** The colour it would show there were each shape faded on its own: the circle shows through. */
const discAlone = (alpha) => [[0xE8, 0x4A], [0xDE, 0x3F], [0xF8, 0x6B]].map(([circle, disc]) => (1 - alpha) * ((1 - alpha) * 255 + alpha * circle) + alpha * disc);

const nearColour = (actual, expected, tolerance, message) => {
  assert(actual.every((c, i) => Math.abs(c - expected[i]) <= tolerance), `${message}: ${JSON.stringify(actual)} should be ${JSON.stringify(expected.map((c) => Math.round(c)))} ± ${tolerance}`);
};

/** Checks the pixels a page's mark changed reach as far as its outlines do, in the purple's hue. */
function checkDrawn(c, box, at, { light }) {
  assert(c.n > 30, `${at}: drawn (${c.n} pixels)`);
  near(c.minX, box.left, 2, `${at}: its left`);
  near(c.maxX + 1, box.right, 2, `${at}: its right`);
  near(c.minY, box.top, 2, `${at}: its top`);
  near(c.maxY + 1, box.bottom, 2, `${at}: its bottom`);
  assert(c.minX > c.width / 2 && c.minY > c.height * 0.75, `${at}: in the bottom-right corner ${JSON.stringify(c)}`);
  assert(c.grey <= c.n * 0.005, `${at}: in the logo's purple, not grey (${c.grey} of ${c.n})`);
  if (light) assert(c.darkest >= 190, `${at}: faint (darkest ${c.darkest})`);
}

/** Checks a solid mark is upright as shown: the word's deep purple on the left, the logo's lilac only on the right. */
function checkUpright(c, box, at) {
  const logoFrom = box.left + ((8595 - 160) / (10745.96 - 160)) * (box.right - box.left);
  assert(c.lilac > 10 && c.lilacMinX >= logoFrom - 2, `${at}: the logo's lilac on the right (${c.lilac} from ${c.lilacMinX}, the logo from ${logoFrom})`);
  assert(c.dark > 10 && c.darkMinX < box.left + (box.right - box.left) * 0.2, `${at}: the word's purple on the left (from ${c.darkMinX})`);
}

async function browserEngineTests(browser) {
  await withPage(async (page, url) => {
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 30000 });
    await page.evaluate(HELPERS);
    const style = { size: 20, opacity: 30 };
    const marked = await page.evaluate(([d, s]) => window.__mk.mark(d, s), [b64(base), style]);
    const pages = await page.evaluate((d) => window.__mk.read(d), marked);
    assert(pages[0].text.includes('PAGE ONE') && pages[1].text.includes('PAGE TWO'), `${browser}: the pages' own text is there`);
    // Shapes, not text: a search doesn't find the word.
    assert(!pages.some((p) => p.text.includes('Usugami')), `${browser}: no "Usugami" in the text`);
    // Small and faint unless changed, in the bottom-right corner as shown, in the logo's purple.
    const scale = 2;
    const changed = await page.evaluate(([a, b, s]) => window.__mk.changes(a, b, s), [b64(base), marked, scale]);
    for (const [i, c] of changed.entries()) {
      checkDrawn(c, inkBox(style, pages[i].width, pages[i].height, scale), `${browser} page ${i + 1}`, { light: true });
    }
    // Faded as a whole, as the app's group does it: the disc shows the paper through it, not the
    // lilac circle under it.
    const wide = { size: 100, opacity: 30 };
    const wideMarked = await page.evaluate(([d, s]) => window.__mk.mark(d, s), [b64(base), wide]);
    const wideBox = inkBox(wide, A4W, A4H, scale);
    const [wideChanges] = await page.evaluate(([a, b, s, at]) => window.__mk.changes(a, b, s, [at]), [b64(base), wideMarked, scale, [wideBox.at(...DISC_ONLY)]]);
    checkDrawn(wideChanges, wideBox, `${browser} largest, faint`, { light: true });
    nearColour(wideChanges.at[0], discFaded(0.3), 3, `${browser}: the disc faded with the rest (each shape faded alone would be ${discAlone(0.3).map(Math.round)})`);
    // A look at it, as pdf.js draws it.
    const small = inkBox(style, A4W, A4H, 6);
    await saveOutput(`mark-page-${browser}-default.png`, Buffer.from(await page.evaluate(([d, b]) => window.__mk.picture(d, 1, 6, b), [marked, [small.left - 60, small.top - 40, small.right - small.left + 120, small.bottom - small.top + 80]]), 'base64'));
    await saveOutput(`mark-page-${browser}-largest.png`, Buffer.from(await page.evaluate(([d, b]) => window.__mk.picture(d, 1, 2, b), [wideMarked, [wideBox.left - 30, wideBox.top - 30, wideBox.right - wideBox.left + 60, wideBox.bottom - wideBox.top + 60]]), 'base64'));

    const solidStyle = { size: 100, opacity: 100 };
    const solid = await page.evaluate(([d, s]) => window.__mk.mark(d, s), [marked, solidStyle]);
    const solidChanges = await page.evaluate(([a, b]) => window.__mk.changes(a, b, 1), [b64(base), solid]);
    for (const [i, c] of solidChanges.entries()) {
      const box = inkBox(solidStyle, pages[i].width, pages[i].height, 1);
      assert(c.darkest <= 70 && c.minX >= c.width * 0.45, `${browser} page ${i + 1}: solid at its largest, from mid-page ${JSON.stringify(c)}`);
      checkUpright(c, box, `${browser} page ${i + 1}, solid`);
    }
    const off = await page.evaluate(([d]) => window.__mk.mark(d, null), [solid]);
    const offPages = await page.evaluate((d) => window.__mk.read(d), off);
    assert(!offPages.some((p) => p.text.includes('Usugami')), `${browser}: no trace in the text`);
    const same = await page.evaluate(([a, b]) => window.__mk.changes(a, b, 1), [b64(base), off]);
    eq(same.map((c) => c.n), [0, 0, 0], `${browser}: the pages look as they did once it is off`);
    // Turned and cropped pages of the second PDF too: in the corner as shown, upright.
    for (const s of [style, { size: 60, opacity: 100 }]) {
      const more2 = await page.evaluate(([d, st]) => window.__mk.mark(d, st), [b64(more), s]);
      const morePages = await page.evaluate((d) => window.__mk.read(d), more2);
      const moreChanges = await page.evaluate(([a, b, sc]) => window.__mk.changes(a, b, sc), [b64(more), more2, scale]);
      for (const [i, c] of moreChanges.entries()) {
        const box = inkBox(s, morePages[i].width, morePages[i].height, scale);
        const at = `${browser} turned page ${i + 1} at ${s.size}/${s.opacity}`;
        checkDrawn(c, box, at, { light: s.opacity < 50 });
        if (s.opacity === 100) checkUpright(c, box, at);
      }
    }
  }, { browser });
}

for (const browser of quick ? ['chromium'] : ['chromium', 'firefox', 'webkit']) {
  await test(`browser engine (${browser}): drawn by pdf.js`, () => browserEngineTests(browser));
}

// ---------------------------------------------------------------------------------------------
// The result screen

const TEST_PAGE = `<!doctype html>
<html lang="en" dir="ltr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mark test</title>
<link rel="stylesheet" href="../assets/css/tokens.css">
<link rel="stylesheet" href="css/app.css">
<link rel="stylesheet" href="css/components.css">
</head><body><div id="root" class="page"></div>
<script type="module">
  const { initI18n, loadStrings } = await import('./js/core/i18n.js');
  await initI18n();
  await loadStrings('kit', 'mark');
  window.output = await import('./js/core/output.js');
  window.settings = await import('./js/core/settings.js');
  window.marks = await import('./js/engine/mark-layout.js');
  window.fx = {};
  window.log = [];
  window.bytesOf = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  window.b64Of = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  window.snacks = () => [...document.querySelectorAll('.ui-snackbar .ui-snackbar-text')].map((n) => n.textContent);
  // Share: what was given, kept for the test.
  window.shared = [];
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }) => { for (const f of files) window.shared.push({ name: f.name, b64: b64Of(new Uint8Array(await f.arrayBuffer())) }); } });
  window.show = (names) => {
    const files = names.map((n) => ({ name: n + '.pdf', bytes: fx[n], type: 'application/pdf', pageCount: 3 }));
    window.made = files;
    window.result = output.showResult(document.getElementById('root'), {
      files, zipName: 'Marked', onBack: () => log.push('back'), onStartOver: () => log.push('start over'),
      onReady: (shown) => log.push('ready:' + shown.map((f) => f.bytes.length).join(',')),
    });
  };
  window.state = () => {
    const card = document.querySelector('.ui-mark');
    const sw = card?.querySelector('[role="switch"]');
    return {
      card: !!card, on: sw?.getAttribute('aria-checked') === 'true', open: card?.classList.contains('is-open'),
      expanded: card?.querySelector('.ui-mark-arrow')?.getAttribute('aria-expanded'),
      working: !!card?.querySelector('.ui-mark-working .ui-progress'),
      openDisabled: document.querySelector('.ui-result-actions .ui-btn')?.disabled,
      saved: result.isSaved(),
      unsavedShown: !document.querySelector('.ui-result-unsaved').hidden,
      carries: result.files.map((f) => marks.mayCarryMark(f.bytes)),
      same: result.files.map((f, i) => f.bytes === made[i].bytes),
    };
  };
  window.ready = true;
</script></body></html>`;

async function openTestPage(page, url) {
  await page.route('**/app/mark-test.html', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: TEST_PAGE }));
  await page.goto(url + 'app/mark-test.html');
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30000 });
}

const until = (page, fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });
const state = (page) => page.evaluate(() => window.state());
const shownBytes = async (page, i) => Buffer.from(await page.evaluate((k) => b64Of(result.files[k].bytes), i), 'base64');

async function resultScreenTests(browser, label, viewport) {
  await withPage(async (page, url) => {
    const tag = `${browser} ${label}`;
    await openTestPage(page, url);
    await page.evaluate(([a, b]) => { fx.a = bytesOf(a); fx.b = bytesOf(b); }, [b64(base), b64(more)]);

    // Off unless turned on: nothing is added, and the files are the files as made.
    await page.evaluate(() => show(['a']));
    await until(page, () => log.some((l) => l.startsWith('ready:')));
    let s = await state(page);
    assert(s.card && !s.on && !s.open && s.expanded === 'false', `${tag}: the switch, off, closed ${JSON.stringify(s)}`);
    eq([s.carries, s.same], [[false], [true]], `${tag}: nothing added while off`);
    // Under the one PDF it changes, above Open, Share and Save (as the app's ResultScreen: above the
    // files only when there are several).
    const order = await page.evaluate(() => {
      const y = (sel) => document.querySelector(sel).getBoundingClientRect().top;
      return [y('.ui-result-heading'), y('.ui-result-files'), y('.ui-mark'), y('.ui-result-actions')];
    });
    assert(order.every((v, i) => i === 0 || v > order[i - 1]), `${tag}: heading, file, switch, buttons ${order}`);
    eq(await page.evaluate(() => [document.querySelector('.ui-mark .ui-switch-label').textContent, document.querySelector('.ui-mark .ui-switch-detail').textContent,
      document.querySelector('.ui-mark-arrow').getAttribute('aria-label')]), [markStrings.mark_title, markStrings.mark_detail, markStrings.mark_adjust], `${tag}: its words`);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: no sideways scrolling`);

    // The arrow opens Size and Opacity, with the first page showing the mark; it doesn't flip the switch.
    await page.click('.ui-mark-arrow');
    s = await state(page);
    assert(s.open && s.expanded === 'true' && !s.on, `${tag}: opened, still off`);
    await until(page, () => document.querySelector('.ui-mark-page').getBoundingClientRect().height > 0);
    const panel = await page.evaluate(() => {
      const card = document.querySelector('.ui-mark');
      const sliders = [...card.querySelectorAll('.ui-slider')].map((el) => ({
        label: el.querySelector('label').textContent, value: el.querySelector('.ui-slider-value').textContent,
        min: el.querySelector('input').min, max: el.querySelector('input').max, disabled: el.querySelector('input').disabled,
      }));
      const box = card.querySelector('.ui-mark-page');
      const r = box.getBoundingClientRect();
      const sl = card.querySelector('.ui-mark-sliders').getBoundingClientRect();
      return { sliders, label: box.getAttribute('aria-label'), w: r.width, h: r.height, beside: sl.left > r.right - 1, below: sl.top >= r.bottom - 1 };
    });
    eq(panel.sliders, [
      { label: 'Size', value: '20%', min: '0', max: '100', disabled: true },
      { label: 'Opacity', value: '30%', min: '10', max: '100', disabled: true },
    ], `${tag}: the sliders, off while the mark is`);
    eq(panel.label, 'Page 1', `${tag}: the page without the mark said as such`);
    // A4 fits 150 × 200 by its height, as the app's preview.
    near(panel.h, 200, 1, `${tag}: the preview's height`);
    near(panel.w, 200 * A4W / A4H, 1, `${tag}: the page's shape`);
    // Beside each other where there is room, otherwise the page above the sliders.
    assert(viewport.width >= 840 ? panel.beside : panel.below, `${tag}: the panel's layout ${JSON.stringify(panel)}`);

    // Turned on: the PDF gets the mark, Open and the others wait meanwhile; the result isn't saved.
    await page.click('.ui-mark .ui-switch-text');
    s = await state(page);
    assert(s.on && s.working && s.openDisabled, `${tag}: on, the PDF changing ${JSON.stringify(s)}`);
    await until(page, () => !window.state().working && window.state().carries[0]);
    s = await state(page);
    assert(s.on && !s.openDisabled && s.carries[0] && !s.same[0], `${tag}: marked ${JSON.stringify(s)}`);
    eq(await page.evaluate(() => settings.getSetting('mark.on')), true, `${tag}: the switch remembered`);
    eq(await page.evaluate(() => document.querySelector('.ui-mark-page').getAttribute('aria-label')), markStrings.mark_preview_description, `${tag}: the preview says it has the mark`);
    eq(await marksIn(await shownBytes(page, 0)), [1, 1, 1], `${tag}: on every page`);
    if (viewport.width >= 840) await saveOutput(`mark-result-${browser}-${label}.png`, await page.screenshot({ fullPage: true }));

    // Saved and shared with the mark.
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.ui-result-actions >> text=Save to Downloads')]);
    const saved = await readFile(await dl.path());
    assert(mayCarryMark(saved), `${tag}: the PDF saved has the mark`);
    await until(page, () => window.state().saved);
    // Recent files keep what was saved.
    const recent = await page.evaluate(async () => {
      const r = await import(new URL('js/core/recent.js', location.href).href);
      const [last] = await r.listRecent();
      return last ? b64Of(await r.getRecentBytes(last.id)) : null;
    });
    assert(recent && sameBytes(Buffer.from(recent, 'base64'), saved), `${tag}: Recent files has the PDF saved, with the mark`);
    await page.click('.ui-result-actions >> text=Share');
    await until(page, () => window.shared.length === 1);
    const sharedBytes = Buffer.from(await page.evaluate(() => window.shared[0].b64), 'base64');
    assert(sameBytes(sharedBytes, saved), `${tag}: the PDF shared is the one saved`);

    // The size slider: the preview follows as it moves, the PDF changes once it is let go.
    const previewBefore = await page.evaluate(() => document.querySelector('.ui-mark-canvas').toDataURL());
    await page.focus('.ui-mark .ui-slider:nth-child(1) input');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    eq(await page.evaluate(() => document.querySelector('.ui-mark .ui-slider-value').textContent), '25%', `${tag}: size shown`);
    assert((await page.evaluate(() => document.querySelector('.ui-mark-canvas').toDataURL())) !== previewBefore, `${tag}: the preview follows`);
    await until(page, () => window.settings.getSetting('mark.size') === 25);
    await until(page, () => !window.state().working && !window.state().saved);
    s = await state(page);
    assert(!s.saved && s.unsavedShown, `${tag}: a copy saved before stays as it was: save again ${JSON.stringify(s)}`);
    let parts = await markParts(await shownBytes(page, 0));
    eq(parts.map((p) => p.size), [25, 25, 25], `${tag}: the new size`);
    // Opacity, faint to solid.
    await page.focus('.ui-mark .ui-slider:nth-child(2) input');
    await page.keyboard.press('End');
    await until(page, () => window.settings.getSetting('mark.opacity') === 100);
    await until(page, () => !window.state().working);
    parts = await markParts(await shownBytes(page, 0));
    eq(parts.map((p) => [p.size, p.opacity]), [[25, 100], [25, 100], [25, 100]], `${tag}: solid`);

    // Off again: the same PDF as made, byte for byte, without making it again.
    await page.click('.ui-mark [role="switch"]');
    await until(page, () => !window.state().working && window.state().same[0]);
    s = await state(page);
    assert(!s.on && !s.carries[0] && s.same[0], `${tag}: the PDF as made ${JSON.stringify(s)}`);
    const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('.ui-result-actions >> text=Save to Downloads')]);
    assert(sameBytes(await readFile(await dl2.path()), base), `${tag}: saved as made`);
    // Size and opacity are kept while it is off.
    eq(await page.evaluate(() => [...document.querySelectorAll('.ui-mark .ui-slider-value')].map((e) => e.textContent)), ['25%', '100%'], `${tag}: kept while off`);

    // Remembered after a reload: every PDF made afterwards gets the mark, several one after another.
    await page.evaluate(() => settings.setSetting('mark.on', true));
    await page.reload();
    await page.waitForFunction(() => window.ready === true);
    await page.evaluate(([a, b]) => { fx.a = bytesOf(a); fx.b = bytesOf(b); }, [b64(base), b64(more)]);
    await page.evaluate(() => show(['a', 'b']));
    await until(page, () => log.some((l) => l.startsWith('ready:')));
    s = await state(page);
    assert(s.on && s.carries.every(Boolean) && !s.saved, `${tag}: remembered, both marked at once ${JSON.stringify(s)}`);
    // Above several files, in reach however many there are.
    const above = await page.evaluate(() => {
      const y = (sel) => document.querySelector(sel).getBoundingClientRect().top;
      return [y('.ui-result-heading'), y('.ui-mark'), y('.ui-result-files'), y('.ui-result-actions')];
    });
    assert(above.every((v, i) => i === 0 || v > above[i - 1]), `${tag}: heading, switch, files, buttons ${above}`);
    eq(await page.evaluate(() => [...document.querySelectorAll('.ui-mark .ui-slider-value')].map((e) => e.textContent)), ['25%', '100%'], `${tag}: sliders remembered`);
    eq(await marksIn(await shownBytes(page, 1)), [1, 1, 1, 1], `${tag}: every page of the second`);
    // The ZIP file holds the PDFs as they show.
    await page.click('.ui-result-actions >> text=Share or save as ZIP');
    const [zip] = await Promise.all([page.waitForEvent('download'), page.click('.ui-menu >> text=Save ZIP to Downloads')]);
    const zipBytes = await readFile(await zip.path());
    eq(zipBytes.indexOf(Buffer.from('/UsugamiMark')) > 0, true, `${tag}: the ZIP file's PDFs have it`);
    await until(page, () => window.state().saved);
    // Off: both as made.
    await page.click('.ui-mark [role="switch"]');
    await until(page, () => !window.state().working && window.state().same.every(Boolean));
    s = await state(page);
    assert(!s.saved && s.unsavedShown, `${tag}: not saved once changed`);
    await page.evaluate(() => result.destroy());
  }, { browser, viewport });
}

for (const browser of quick ? ['chromium'] : ['chromium', 'firefox', 'webkit']) {
  for (const [label, viewport] of [['phone', { width: 412, height: 915 }], ['desktop', { width: 1280, height: 800 }]]) {
    await test(`result screen (${browser}, ${label})`, () => resultScreenTests(browser, label, viewport));
  }
}

// The page under the sliders shows the mark as the PDFs have it (MarkCard's MarkPage): the same
// outlines, faded as a whole, faint while the mark is off; white paper in the light and the dark
// theme. Drawn at a phone's density, 3 pixels to the CSS pixel, so the logo's parts can be told apart.
async function previewTests(browser) {
  await withPage(async (page, url) => {
    await openTestPage(page, url);
    await page.evaluate(() => Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => 3 }));
    const style = { size: 100, opacity: 30 };
    await page.evaluate(([a, s]) => {
      fx.a = bytesOf(a);
      settings.setSetting('mark.on', true);
      settings.setSetting('mark.size', s.size);
      settings.setSetting('mark.opacity', s.opacity);
      show(['a']);
    }, [b64(base), style]);
    await until(page, () => log.some((l) => l.startsWith('ready:')));
    await page.click('.ui-mark-arrow');
    // Drawn once the first page is: its own text shows at its top.
    const pageDrawn = () => {
      const c = document.querySelector('.ui-mark-canvas');
      if (!c?.width) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, Math.round(c.height / 4)).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 128) return true;
      return false;
    };
    await until(page, pageDrawn);
    /** The preview's pixels at the disc's point, and how far they are from pdf.js's picture of the PDF showing, in the mark's box. */
    const look = (point, compare) => page.evaluate(async ([pt, cmp]) => {
      const c = document.querySelector('.ui-mark-canvas');
      const w = c.width, hgt = c.height;
      const mine = c.getContext('2d').getImageData(0, 0, w, hgt).data;
      const px = (data, [x, y]) => { const k = (Math.floor(y) * w + Math.floor(x)) * 4; return [data[k], data[k + 1], data[k + 2]]; };
      const at = [pt[0] * w, pt[1] * hgt];
      const out = { width: w, height: hgt, at: px(mine, at) };
      if (!cmp) return out;
      const { openPdfJs } = await import(new URL('js/lib/pdfjs.js', location.href).href);
      const doc = await openPdfJs(result.files[0].bytes);
      const p = await doc.getPage(1);
      const vp = p.getViewport({ scale: w / p.getViewport({ scale: 1 }).width });
      const r = document.createElement('canvas');
      r.width = w; r.height = hgt;
      await p.render({ canvas: r, viewport: vp, background: '#ffffff' }).promise;
      doc.loadingTask.destroy();
      const theirs = r.getContext('2d').getImageData(0, 0, w, hgt).data;
      const [left, top, right, bottom] = cmp.map((v, i) => Math.round(v * (i % 2 ? hgt : w)));
      let n = 0, off = 0, sum = 0, ink = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const k = (y * w + x) * 4;
          const d = Math.max(Math.abs(mine[k] - theirs[k]), Math.abs(mine[k + 1] - theirs[k + 1]), Math.abs(mine[k + 2] - theirs[k + 2]));
          n++; sum += d; if (d > 24) off++;
          if (Math.min(theirs[k], theirs[k + 1], theirs[k + 2]) < 240) ink++;
        }
      }
      return { ...out, theirs: px(theirs, at), n, off, mean: sum / n, ink };
    }, [point, compare ?? null]);
    // In shares of the page's width and height, so they hold at any density.
    const box = inkBox(style, A4W, A4H, 1 / A4W);
    const [dx, dy] = box.at(...DISC_ONLY);
    const point = [dx, (dy * A4W) / A4H];
    const area = [box.left - 0.01, (box.top * A4W) / A4H - 0.01, box.right + 0.01, (box.bottom * A4W) / A4H + 0.01];
    const on = await look(point, area);
    eq([on.width, on.height], [Math.round(3 * 200 * A4W / A4H), 600], `${browser}: drawn at the density`);
    assert(on.ink > 500, `${browser}: the mark is in the box compared (${on.ink} pixels of ink)`);
    // As pdf.js draws the PDF, pixel for pixel but for the edges' smoothing.
    assert(on.off <= on.n * 0.02 && on.mean <= 2, `${browser}: the preview as the PDF shows ${JSON.stringify({ ...on, at: undefined })}`);
    nearColour(on.theirs, discFaded(0.3), 3, `${browser}: the PDF's disc faded with the rest`);
    nearColour(on.at, discFaded(0.3), 3, `${browser}: the preview's disc faded with the rest (each shape faded alone would be ${discAlone(0.3).map(Math.round)})`);
    await saveOutput(`mark-preview-${browser}-light.png`, await page.locator('.ui-mark').screenshot());

    // Off: the same mark, a quarter as strong, as the PDFs haven't it.
    await page.click('.ui-mark [role="switch"]');
    await until(page, () => !window.state().working && window.state().same[0]);
    nearColour((await look(point)).at, discFaded(0.3 * 0.25), 3, `${browser}: faint while off`);
    await page.click('.ui-mark [role="switch"]');
    await until(page, () => !window.state().working && window.state().carries[0]);

    // The dark theme: the card darkens, the page stays white paper with the same mark on it (drawn
    // again as the panel opens again).
    const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.emulateMedia({ colorScheme: 'dark' });
    const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert(dark !== light, `${browser}: the dark theme shows (${light}, then ${dark})`);
    await page.click('.ui-mark-arrow');
    await page.click('.ui-mark-arrow');
    const inDark = await look(point, area);
    nearColour(inDark.at, discFaded(0.3), 3, `${browser}: the same mark in the dark theme`);
    assert(inDark.off <= inDark.n * 0.02, `${browser}: as the PDF shows, in the dark theme`);
    await saveOutput(`mark-preview-${browser}-dark.png`, await page.locator('.ui-mark').screenshot());
    await page.evaluate(() => result.destroy());
  }, { browser, viewport: { width: 412, height: 915 } });
}

for (const browser of quick ? ['chromium'] : ['chromium', 'firefox', 'webkit']) {
  await test(`result screen: the preview as the PDFs have it, light and dark (${browser})`, () => previewTests(browser));
}

// Cancel while the PDFs just made get the mark goes back to editing, as cancelling the run; a PDF
// that can't be marked says so and stays as it is; a result shown again needs no work.
await test('result screen: cancelling, a failure, a result shown again (chromium)', async () => {
  await withPage(async (page, url) => {
    await openTestPage(page, url);
    // A long PDF.
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
    for (let i = 0; i < 1500; i++) {
      const p = doc.addPage([A4W, A4H]);
      p.node.set(N('Resources'), ctx.obj({ Font: { F1: font } }));
      p.node.set(N('Contents'), ctx.register(ctx.flateStream(`BT /F1 12 Tf 72 700 Td (Page ${i + 1}) Tj ET`)));
    }
    const long = await doc.save();
    await page.evaluate(([l, a]) => { fx.long = bytesOf(l); fx.a = bytesOf(a); settings.setSetting('mark.on', true); }, [b64(long), b64(base)]);
    // A slow phone: the dialog shows once the work has taken a while. Chrome's throttling isn't
    // proportional everywhere (on Windows, rate 60 makes DOM work some 650 times slower, so showing
    // the screen alone takes 40 s): 6, as a slow phone, and the dialog has to have shown.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    await page.evaluate(() => show(['long']));
    await page.waitForSelector('dialog[open].is-shown .ui-dialog-title', { timeout: 15000 });
    eq(await page.textContent('dialog[open] .ui-dialog-title'), markStrings.mark_adding, 'Adding the Usugami watermark…');
    // Cancel while the PDF is being marked (the dialog shows once that has taken 400 ms).
    assert(!(await page.evaluate(() => log.some((l) => l.startsWith('ready:')))), 'still being marked when Cancel is pressed');
    await page.evaluate(() => document.querySelector('dialog[open] .ui-btn').click());
    await until(page, () => log.includes('back'));
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    assert(!(await page.evaluate(() => log.some((l) => l.startsWith('ready:')))), 'not ready: it isn\'t the result');
    await page.evaluate(() => result.destroy());

    // A PDF pdf-lib can't read: left as it is, and said.
    await page.evaluate(() => { fx.bad = new TextEncoder().encode('%PDF-1.7\nnot really a PDF'); log.length = 0; show(['bad']); });
    await until(page, () => log.some((l) => l.startsWith('ready:')));
    await until(page, () => snacks().includes("Couldn't change the Usugami watermark. Check that there is enough free storage."));
    eq((await state(page)).same, [true], 'left as it is');
    await page.evaluate(() => result.destroy());

    // Shown again (Back to editing, then the result again): no work, no dialog.
    await page.evaluate(() => { log.length = 0; show(['a']); });
    await until(page, () => log.some((l) => l.startsWith('ready:')));
    const first = await page.evaluate(() => { window.firstFiles = result.files; return b64Of(result.files[0].bytes); });
    const again = await page.evaluate(() => {
      result.destroy();
      log.length = 0;
      window.result = output.showResult(document.getElementById('root'), { files: made, onBack: () => log.push('back'), onReady: () => log.push('ready:again') });
      return [log.join(), result.files[0] === firstFiles[0], !!document.querySelector('dialog[open]'), window.state().working];
    });
    eq(again, ['', true, false, false], 'the same version at once, ready just after');
    await until(page, () => log.includes('ready:again'));
    eq(await page.evaluate(() => b64Of(result.files[0].bytes)), first, 'the same bytes');

    // Several, shown again (the browser's Back, then Forward): each row says, opens and saves the
    // version showing, the one with the mark, as the app's rows act on the PdfFile shown.
    await page.evaluate(() => {
      result.destroy();
      log.length = 0;
      window.made = [
        { name: 'kept.pdf', bytes: fx.a, type: 'application/pdf', pageCount: 3, keptOriginal: true, originalSize: fx.a.length },
        { name: 'other.pdf', bytes: fx.a.slice(), type: 'application/pdf', pageCount: 3 },
      ];
      window.result = output.showResult(document.getElementById('root'), { files: made, onReady: () => log.push('ready:many') });
    });
    await until(page, () => log.includes('ready:many'));
    await page.evaluate(() => {
      result.destroy();
      log.length = 0;
      window.result = output.showResult(document.getElementById('root'), { files: made, onReady: () => log.push('ready:many again') });
    });
    await until(page, () => log.includes('ready:many again'));
    const rows = await page.evaluate(async () => {
      const { formatSize } = await import(new URL('js/core/i18n.js', location.href).href);
      return {
        sizes: [...document.querySelectorAll('.ui-result-details')].map((e) => e.textContent.split(' · ').pop()),
        want: result.files.map((f) => formatSize(f.bytes.length)),
        extras: [...document.querySelectorAll('.ui-result-extra')].map((e) => e.textContent),
        carries: result.files.map((f) => marks.mayCarryMark(f.bytes)),
      };
    });
    eq(rows.sizes, rows.want, 'shown again: each row gives the size of the PDF with the mark');
    assert(rows.carries.every(Boolean) && rows.extras.length === 0, `shown again: marked, and no "Already compact" for a PDF saved anew ${JSON.stringify(rows)}`);
    for (const name of ['other.pdf', 'kept.pdf']) {
      await page.click(`[aria-label="Save ${name}"]`);
      const [own] = await Promise.all([page.waitForEvent('download'), page.click('.ui-menu >> text=Save to Downloads')]);
      assert(own.suggestedFilename() === name && mayCarryMark(await readFile(await own.path())), `shown again: ${name}'s own Save gives it with the mark`);
    }
    await until(page, () => window.state().saved, null, 10000);
    await page.waitForTimeout(400);
    assert(await page.evaluate(() => document.querySelector('.ui-result-unsaved').hidden), 'shown again: saved one by one, the result is saved');
    // A setting changed in another tab is followed too.
    await page.evaluate(() => {
      localStorage.setItem('usugami.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('usugami.settings')), 'mark.on': false }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'usugami.settings' }));
    });
    await until(page, () => !window.state().on && window.state().same[0] && !window.state().working);
  });
});

// ---------------------------------------------------------------------------------------------
// In the app: Reorganize PDF with the mark on, turning one page (which Rotate PDF did before
// Reorganize PDF took its work over). Every page gets the mark, also those it only turns or
// leaves as they were; a PDF marked before isn't marked twice.

await test('Reorganize PDF turning a page, with the mark on (chromium)', async () => {
  await withPage(async (page, url) => {
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 30000 });
    await page.evaluate(() => localStorage.setItem('usugami.settings', JSON.stringify({ language: 'en', 'mark.on': true, 'mark.size': 40 })));
    const input = await markPdf(base, new MarkStyle({ size: 90, opacity: 80 }));
    await page.goto(url + 'app/#/tool/reorganize');
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 30000 });
    await page.waitForSelector('#app .screen[data-tool="reorganize"]:not([aria-busy]) .ui-empty', { timeout: 20000 });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.ui-empty')]);
    await chooser.setFiles({ name: 'Marked.pdf', mimeType: 'application/pdf', buffer: Buffer.from(input) });
    // Page 1 selected alone, then turned with the bar's button.
    await page.click('.reorganize-grid .ui-page[aria-label="Page 1"]', { timeout: 20000 });
    await page.click('.reorganize-bar .ui-icon-btn[aria-label="Rotate page 1 right"]');
    await page.click('.ui-bottombar .ui-btn');
    await page.waitForSelector('.ui-result .ui-mark', { timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('.ui-mark-working .ui-progress') && !document.querySelector('.ui-result-actions .ui-btn').disabled, null, { timeout: 30000 });
    eq(await page.getAttribute('.ui-mark [role="switch"]', 'aria-checked'), 'true', 'the switch is on');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.ui-result-actions >> text=Save to Downloads')]);
    const out = await readFile(await dl.path());
    const parts = await checkMarked(out, new MarkStyle({ size: 40 }), 'turned');
    eq(parts.map((p) => p.frame.rotation), [90, 90, 0], 'page 1 turned, the others as they were');
    eq(await marksIn(out), [1, 1, 1], 'once on each page, not twice');
  });
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nAll mark tests passed.');
