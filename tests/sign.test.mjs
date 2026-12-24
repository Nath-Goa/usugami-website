// Sign PDF (engine/sign.js and js/tools/sign/). Ports SignatureLayoutTest.kt, the signature cases
// of PdfEditingDeviceTest.kt, PageEditsDeviceTest.kt (a signature over form fields and comments)
// and EditorsMultiClickDeviceTest.kt (Clear and Done while a stroke is being drawn). Results are
// read back with pdf-lib (structure), pdf.js (images placed, text) and by rendering the pages and
// finding the ink's pixels. The screen is driven with a mouse and with touch, at phone and desktop
// sizes, light and dark, and screenshots go to tests/output/sign-*.png.
//
//   node tests/sign.test.mjs            everything
//   node tests/sign.test.mjs --quick    Chromium only, no screenshots
//   node tests/sign.test.mjs --other    Firefox and WebKit only
//   node tests/sign.test.mjs --back     only the result step and leaving while a password is asked for
//   node tests/sign.test.mjs --geometry only the form's measures at 412 px and the pad's size
//   node tests/sign.test.mjs --saved    only "Keep my signature in this browser"
import {
  PDFDocument, PDFName, PDFArray, PDFDict, PDFRawStream, PDFString, StandardFonts, rgb, degrees, decodePDFRawStream,
} from '@cantoo/pdf-lib';
import { withPage, assert, saveOutput, fixture, chooserFromKeyboard } from './harness.mjs';
import * as S from '../site/app/js/engine/sign.js';

const quick = process.argv.includes('--quick');
const A4 = [595.28, 841.89];
let checks = 0;

function check(condition, message) {
  assert(condition, message);
  checks++;
}

function near(actual, expected, tolerance, message) {
  check(Math.abs(actual - expected) <= tolerance, `${message}: expected ${expected} ± ${tolerance}, got ${actual}`);
}

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const fromB64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

// -----------------------------------------------------------------------------------------------
// SignatureLayoutTest.kt (and Signature.kt's model), in Node: the layout needs no browser.

function layoutTests() {
  const a4 = [595, 842];
  const landscape = [842, 595];
  const area = (e, a, m) => {
    near(a.x, e.x, 0.01, `${m} x`);
    near(a.y, e.y, 0.01, `${m} y`);
    near(a.width, e.width, 0.01, `${m} width`);
    near(a.height, e.height, 0.01, `${m} height`);
  };
  const onPage = (p, [w, h], aspect) => {
    const a = S.pdfArea(p, w, h, aspect);
    const slack = 0.01;
    return a.x >= -slack && a.y >= -slack && a.x + a.width <= w + slack && a.y + a.height <= h + slack;
  };

  // inkBoundsCoverEveryStrokeAndThePen
  area({ x: 95, y: 145, width: 310, height: 120 }, S.inkBounds([[100, 200, 300, 150], [250, 260, 260, 240], [400, 180]], 10), 'Two strokes and a dot');
  area({ x: 495.5, y: 245.5, width: 9, height: 9 }, S.inkBounds([[500, 250]]), 'A dot is as big as the pen');
  // inkBoundsFollowTheSmoothedCurve
  area({ x: 0, y: 0, width: 200, height: 200 / 3 }, S.inkBounds([[0, 0, 100, 100, 200, 0]], 0), 'The bend peaks two thirds of the way down');
  area({ x: 10, y: 10, width: 30, height: 30 }, S.inkBounds([[10, 10, 20, 20, 30, 30, 40, 40]], 0), 'Points along a line give the line');
  // nothingDrawnHasNoBounds
  check(S.inkBounds([]) === null && S.inkBounds([[]]) === null, 'Nothing drawn has no bounds');

  // startsInTheLowerRight
  {
    const [w, h] = a4;
    const p = S.defaultPlacement(w, h, 3);
    const a = S.pdfArea(p, w, h, 3);
    near(a.width, 0.32 * 595, 0.01, 'Default width is a third of the shorter side');
    near(a.height, a.width / 3, 0.01, 'Default height');
    near(w - a.x - a.width, 0.08 * 595, 0.01, 'Right margin');
    near(a.y, 0.08 * 595, 0.01, 'Bottom margin');
    check(p.centerX > 0.5 && p.centerY > 0.5, 'Lower right');
  }
  // aTallSignatureStartsSmallerSoItIsNotHuge
  {
    const a = S.pdfArea(S.defaultPlacement(595, 842, 1), 595, 842, 1);
    near(a.height, 0.12 * 842, 0.01, 'A square signature is 12% of the page tall');
    near(a.width, a.height, 0.01, 'and as wide');
  }
  // landscapePagesUseTheShorterSide
  {
    const [w, h] = landscape;
    const a = S.pdfArea(S.defaultPlacement(w, h, 3), w, h, 3);
    near(a.width, 0.32 * 595, 0.01, 'Landscape width uses the shorter side');
    near(a.y, 0.08 * 595, 0.01, 'Landscape margin');
  }
  // widthGoesFromHalfAnInchToTheWholePage
  {
    const wide = S.widthRange(595, 842, 3);
    near(wide[0], 36 / 595, 0.0001, 'Half an inch at the smallest');
    near(wide[1], 1, 0.0001, 'The whole page at the largest');
    near(S.widthRange(595, 842, 0.5)[1], (842 * 0.5) / 595, 0.0001, 'A tall signature is limited by the height');
    const tiny = S.widthRange(30, 10, 1);
    near(tiny[0], tiny[1], 0.0001, 'A tiny page has one size');
  }
  // aNarrowSignatureNeedNotBeAsTallAsThePage
  {
    const aspect = 0.029;
    const r = S.widthRange(595, 842, aspect);
    near(r[1], (842 * aspect) / 595, 0.0001, 'A stroke down is as tall as the page at most');
    near((r[0] * 595) / aspect, 36, 0.01, 'and half an inch tall at least');
    const placed = S.defaultPlacement(595, 842, aspect);
    check(S.heightShare(placed.width, 595, 842, aspect) < 0.5, 'A stroke down starts less than half the page tall');
  }
  // clampKeepsTheSignatureOnThePage
  for (const pageSize of [a4, landscape, [300, 300], [100, 40]]) {
    for (const aspect of [0.3, 1, 4, 12]) {
      for (const wanted of [
        { centerX: 0.5, centerY: 0.5, width: 0.3 },
        { centerX: -1, centerY: 2, width: 0.4 },
        { centerX: 1.2, centerY: -0.3, width: 5 },
        { centerX: 0.99, centerY: 0.99, width: 0 },
      ]) {
        const p = S.clampPlacement(wanted, pageSize[0], pageSize[1], aspect);
        check(onPage(p, pageSize, aspect), `${JSON.stringify(wanted)} with aspect ${aspect} is on the ${pageSize} page as ${JSON.stringify(p)}`);
        const [lo, hi] = S.widthRange(pageSize[0], pageSize[1], aspect);
        check(p.width >= lo - 1e-9 && p.width <= hi + 1e-9, 'Width in range');
      }
      check(onPage(S.defaultPlacement(pageSize[0], pageSize[1], aspect), pageSize, aspect), 'Default placement is on the page');
    }
  }
  // clampLeavesAPlacementThatFitsAlone
  {
    const p = { centerX: 0.4, centerY: 0.7, width: 0.25 };
    check(JSON.stringify(S.clampPlacement(p, 595, 842, 3)) === JSON.stringify(p), 'A placement that fits is left alone');
  }
  // pdfAreaMeasuresFromTheBottom
  area({ x: 150 - 60, y: 600 - 30, width: 120, height: 60 }, S.pdfArea({ centerX: 0.25, centerY: 0.25, width: 0.2 }, 600, 800, 2), 'pdfArea from the bottom');
  // imageIsPrintSharpButLimited
  check(S.pixels(180, 72).join() === '750,300', '2.5 by 1 inch at 300 dpi');
  check(S.pixels(842, 280).join() === '2400,798', 'Kept to 2400 pixels');
  check(S.pixels(0.01, 0.01).join() === '1,1', 'At least one pixel');
  let threw = false;
  try { S.widthRange(0, 10, 1); } catch (e) { threw = e instanceof RangeError; }
  check(threw, 'Sizes must be positive');

  // Signature.kt's model
  const sig = new S.Signature([[10, 10, 20, 20]], 'blue');
  check(!sig.isEmpty && sig.pointCount === 2 && sig.ink === 'blue', 'A stroke of two points');
  const more = sig.plus([30, 30]);
  check(more.strokes.length === 2 && sig.strokes.length === 1, 'plus makes a new signature');
  check(more.withInk('black').ink === 'black' && more.ink === 'blue', 'withInk');
  check(more.cleared().isEmpty && more.cleared().ink === 'blue', 'cleared keeps the ink');
  check(new S.Signature([], 'red').ink === 'black', 'An unknown ink is black');
  check(S.Signature.from({ strokes: [[1, 2]], ink: 'blue' }).pointCount === 1 && S.Signature.from(null) === null, 'from');
  check(JSON.stringify(S.Signature.from(sig.toJSON())) === JSON.stringify(sig), 'toJSON and back');
  check(new S.Signature([[0, 0, 100, 0]]).aspect > 10 && new S.Signature().aspect === 1, 'aspect');
  check(S.inkColor('black') === '#000000' && S.inkColor('blue') === '#1a3c9c', 'The inks');
  const paths = S.signaturePathData([[0, 0, 10, 10, 20, 0], [5, 5]]);
  check(paths.line === 'M0 0Q10 10 15 5L20 0' && paths.dots.startsWith('M0.5 5a4.5'), `SVG paths: ${JSON.stringify(paths)}`);
  // PageFrame: shown sizes and the matrix to the page's own coordinates.
  const f90 = S.frameOf(0, 0, 595, 842, 90);
  check(f90.shownWidth === 842 && f90.shownHeight === 595 && f90.matrix.join() === '0,1,-1,0,595,0', 'A page turned a quarter');
  const f270 = S.frameOf(10, 20, 100, 200, 270);
  check(f270.matrix.join() === '0,-1,1,0,10,220', 'A page turned three quarters');
  check(S.pageArea([0, 1, -1, 0, 100, 0], 10, 20, 30, 40).join() === '40,10,80,40', 'pageArea');
}

// -----------------------------------------------------------------------------------------------
// Fixtures (pdf-lib in Node)

/** A wave above a line, and a dot, in pad units (PdfEditingDeviceTest's signature). */
function wave(ink = 'blue') {
  const first = [];
  for (let i = 0; i < 40; i++) first.push(120 + 9 * i, 250 - 80 * Math.sin(0.4 * i));
  return { strokes: [first, [150, 360, 500, 372, 820, 355], [860, 140]], ink };
}

/** Four pages: A4, A4 turned a quarter, A4 cropped, and landscape A4 turned three quarters. */
async function mixedPages({ background = false, caption = true } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const boxes = [A4, A4, A4, [A4[1], A4[0]]];
  boxes.forEach(([w, h], i) => {
    const p = doc.addPage([w, h]);
    if (background) p.drawRectangle({ x: 0, y: 0, width: w, height: h, color: rgb(1, 0, 0) });
    if (caption) p.drawText(`CAPTION ${'ABCD'[i]}`, { x: w / 2 - 40, y: h / 2, size: 14, font });
    // A thin gray frame, so the pages aren't blank (and no black ink is mistaken for text).
    else p.drawRectangle({ x: 20, y: 20, width: w - 40, height: h - 40, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 1 });
    if (i === 1) p.setRotation(degrees(90));
    if (i === 2) p.setCropBox(100, 100, w - 200, h - 200);
    if (i === 3) p.setRotation(degrees(270));
  });
  return doc.save();
}

/** A form (PageEditsDeviceTest's formPdf): fields name, city and agree (ticked), a red square comment, a note with its popup and a link. */
async function formPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage(A4);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Application', { x: 60, y: 760, size: 18, font });
  const form = doc.getForm();
  const name = form.createTextField('name');
  name.setText('Jane Doe');
  name.addToPage(page, { x: 70, y: 600, width: 260, height: 24, font });
  const city = form.createTextField('city');
  city.setText('Lyon');
  city.addToPage(page, { x: 70, y: 560, width: 260, height: 24, font });
  const agree = form.createCheckBox('agree');
  agree.addToPage(page, { x: 70, y: 300, width: 18, height: 18 });
  agree.check();
  const ctx = doc.context;
  const square = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [350, 400, 500, 500], C: [1, 0, 0], IC: [1, 0, 0], F: 4, Border: [0, 0, 2],
  }));
  const note = ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [520, 700, 540, 720], Contents: PDFString.of('A note'), F: 4 });
  const noteRef = ctx.register(note);
  const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [540, 600, 590, 700], Parent: noteRef }));
  note.set(PDFName.of('Popup'), popup);
  const link = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [60, 100, 200, 120], Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://example.org/') },
  }));
  const annots = page.node.lookup(PDFName.of('Annots'), PDFArray);
  annots.push(square);
  annots.push(noteRef);
  annots.push(popup);
  annots.push(link);
  return doc.save({ updateFieldAppearances: true });
}

/** The decoded content of each page of `bytes`. */
async function pageContents(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((p) => {
    const c = p.node.Contents();
    const list = c instanceof PDFArray ? Array.from({ length: c.size() }, (_, i) => c.lookup(i)) : [c];
    return Buffer.concat(list.filter(Boolean).map((s) => Buffer.from(s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents()))).toString('latin1');
  });
}

// -----------------------------------------------------------------------------------------------
// In the page: the engine, pdf.js reading back, rendering and finding ink.

async function sign(page, url, bytes, options, { password, name = 'in.pdf', abort = false } = {}) {
  return page.evaluate(async ({ base, data, options, password, name, abort }) => {
    const { signPdf } = await import(base + 'app/js/engine/sign.js');
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const controller = new AbortController();
    if (abort) controller.abort();
    try {
      const out = await signPdf({ name, bytes, password }, options, { signal: controller.signal });
      let s = '';
      for (let i = 0; i < out.bytes.length; i += 0x8000) s += String.fromCharCode(...out.bytes.subarray(i, i + 0x8000));
      return { name: out.name, type: out.type, pageCount: out.pageCount, data: btoa(s) };
    } catch (e) {
      return { error: e.name, key: e.key, wrong: e.wrong };
    }
  }, { base: url, data: b64(bytes), options, password, name, abort });
}

/** Signs and returns the bytes, failing the test on an error. */
async function signed(page, url, bytes, options, extra) {
  const r = await sign(page, url, bytes, options, extra);
  check(!r.error, `signPdf failed: ${JSON.stringify(r)}`);
  return { ...r, bytes: fromB64(r.data) };
}

/**
 * Reads `bytes` back with pdf.js: for each page in `pages`, its size as shown, its text, the
 * matrices images are drawn with, and (with `scale`) the box and count of pixels of each `kinds`
 * ('blue', 'black', 'red', 'ink' = blue or black) when rendered on white.
 */
async function readBack(page, url, bytes, pages, { scale = 0, kinds = [], regions = [] } = {}) {
  return page.evaluate(async ({ base, data, pages, scale, kinds, regions }) => {
    const { openPdfJs, pdfjsLib } = await import(base + 'app/js/lib/pdfjs.js');
    const { OPS } = pdfjsLib;
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const doc = await openPdfJs(bytes);
    const tests = {
      blue: (r, g, b) => b - r > 40 && b > 90,
      black: (r, g, b) => r < 80 && g < 80 && b < 80,
      red: (r, g, b) => r > 200 && g < 70 && b < 70,
      ink: (r, g, b) => (b - r > 40 && b > 90) || (r < 80 && g < 80 && b < 80),
    };
    const mul = (m, n) => [
      m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
      m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
      m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
    ];
    const out = { pageCount: doc.numPages, pages: {} };
    try {
      for (const index of pages) {
        const p = await doc.getPage(index + 1);
        const vp1 = p.getViewport({ scale: 1 });
        const text = (await p.getTextContent()).items.map((i) => i.str).join(' ');
        const ops = await p.getOperatorList();
        const images = [];
        let ctm = [1, 0, 0, 1, 0, 0];
        const stack = [];
        for (let i = 0; i < ops.fnArray.length; i++) {
          const fn = ops.fnArray[i];
          if (fn === OPS.save) stack.push(ctm);
          else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
          else if (fn === OPS.transform) ctm = mul(ops.argsArray[i], ctm);
          else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) images.push(ctm);
        }
        const info = { width: vp1.width, height: vp1.height, rotate: p.rotate, view: p.view, text, images, found: {} };
        if (scale) {
          const vp = p.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(vp.width);
          canvas.height = Math.round(vp.height);
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await p.render({ canvas, viewport: vp, background: '#ffffff' }).promise;
          const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          info.canvas = [canvas.width, canvas.height];
          for (const kind of kinds) {
            const test = tests[kind];
            let minX = Infinity; let minY = Infinity; let maxX = -1; let maxY = -1; let count = 0;
            for (let y = 0; y < canvas.height; y++) {
              for (let x = 0; x < canvas.width; x++) {
                const o = (y * canvas.width + x) * 4;
                if (!test(px[o], px[o + 1], px[o + 2])) continue;
                count++;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
              }
            }
            info.found[kind] = { count, minX, minY, maxX, maxY };
          }
          info.regions = regions.map(({ kind, x0, y0, x1, y1 }) => {
            let count = 0; let total = 0;
            for (let y = Math.max(0, Math.round(y0)); y < Math.min(canvas.height, Math.round(y1)); y++) {
              for (let x = Math.max(0, Math.round(x0)); x < Math.min(canvas.width, Math.round(x1)); x++) {
                const o = (y * canvas.width + x) * 4;
                total++;
                if (tests[kind](px[o], px[o + 1], px[o + 2])) count++;
              }
            }
            return { count, total };
          });
        }
        out.pages[index] = info;
      }
    } finally {
      doc.loadingTask.destroy();
    }
    return out;
  }, { base: url, data: b64(bytes), pages, scale, kinds, regions });
}

/** The page frame the engine reads with pdf-lib, for each page of `bytes`. */
async function frames(page, url, bytes) {
  return page.evaluate(async ({ base, data }) => {
    const { pageFrame } = await import(base + 'app/js/engine/sign.js');
    const { loadPdf } = await import(base + 'app/js/engine/pdf-common.js');
    const doc = await loadPdf(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
    return doc.getPages().map((_, i) => pageFrame(doc, i));
  }, { base: url, data: b64(bytes) });
}

const corner = (m, u, v) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
const toPage = (f, x, y) => corner(f.matrix, x, y);

// -----------------------------------------------------------------------------------------------
// The engine

async function engineTests(page, url) {
  const source = await mixedPages();
  const sig = wave('blue');
  const aspect = S.Signature.from(sig).aspect;
  const fr = await frames(page, url, source);
  const before = await pageContents(source);
  // The frame read with pdf-lib is the page pdf.js shows, turned and cropped.
  const shown = await readBack(page, url, source, [0, 1, 2, 3]);
  for (let i = 0; i < 4; i++) {
    near(fr[i].shownWidth, shown.pages[i].width, 0.01, `Page ${i + 1} shown width as pdf.js`);
    near(fr[i].shownHeight, shown.pages[i].height, 0.01, `Page ${i + 1} shown height as pdf.js`);
    check(fr[i].rotation === shown.pages[i].rotate, `Page ${i + 1} rotation as pdf.js`);
  }

  // A page that lacks its /Type is a page to the preview, which pdf-lib's own getPage skips: the
  // signature still goes on the page chosen.
  {
    const damaged = await PDFDocument.load(source);
    damaged.getPages()[0].node.delete(PDFName.of('Type'));
    const out = await signed(page, url, await damaged.save({ useObjectStreams: false }), { signature: sig, page: 0 });
    const pages = await readBack(page, url, out.bytes, [0, 1]);
    check(out.pageCount === 4 && pages.pageCount === 4, `Every page of the damaged PDF: ${out.pageCount}`);
    check(pages.pages[0].images.length === 1 && pages.pages[1].images.length === 0, 'Signed on the page chosen, not the one after');
  }

  // signatureGoesWhereThePreviewPutsIt: up and to the left, away from where a signature starts.
  const placement = { centerX: 0.3, centerY: 0.25, width: 0.35 };
  for (let index = 0; index < 4; index++) {
    const out = await signed(page, url, source, { signature: sig, page: index, placement, name: 'signed' });
    check(out.name === 'signed.pdf' && out.type === 'application/pdf' && out.pageCount === 4, `Output ${JSON.stringify([out.name, out.pageCount])}`);
    if (index === 1) await saveOutput('sign-engine-turned.pdf', out.bytes);
    const after = await pageContents(out.bytes);
    for (let i = 0; i < 4; i++) if (i !== index) check(after[i] === before[i], `Page ${i + 1} is unchanged when page ${index + 1} is signed`);
    const f = fr[index];
    const a = S.pdfArea(placement, f.shownWidth, f.shownHeight, aspect);
    const scale = 2;
    const back = await readBack(page, url, out.bytes, [0, 1, 2, 3], { scale, kinds: ['blue'] });
    check(back.pageCount === 4, 'Page count unchanged');
    for (let i = 0; i < 4; i++) {
      const imgs = back.pages[i].images;
      if (i !== index) {
        check(imgs.length === 0, `Page ${i + 1} has no signature`);
        check(back.pages[i].found.blue.count === 0, `Page ${i + 1} has no ink`);
        continue;
      }
      check(imgs.length === 1, `Page ${index + 1} has one picture, has ${imgs.length}`);
      // The picture's corners are the area's, the right way up on the page as shown.
      for (const [u, v, x, y] of [[0, 0, a.x, a.y], [1, 0, a.x + a.width, a.y], [0, 1, a.x, a.y + a.height]]) {
        const [px, py] = corner(imgs[0], u, v);
        const [ex, ey] = toPage(f, x, y);
        near(px, ex, 0.01, `Page ${index + 1} corner ${u},${v} x`);
        near(py, ey, 0.01, `Page ${index + 1} corner ${u},${v} y`);
      }
      check(back.pages[i].text.includes(`CAPTION ${'ABCD'[index]}`), `Page ${index + 1}'s text is kept`);
      // Rendered, the blue ink fills just that area of the page as shown (y down here).
      const ink = back.pages[i].found.blue;
      check(ink.count > 500, `Ink on page ${index + 1}: ${ink.count}`);
      const tol = 2 * scale;
      near(ink.minX, a.x * scale, tol, `Page ${index + 1} left`);
      near(ink.maxX + 1, (a.x + a.width) * scale, tol, `Page ${index + 1} right`);
      near(ink.minY, (f.shownHeight - a.y - a.height) * scale, tol, `Page ${index + 1} top`);
      near(ink.maxY + 1, (f.shownHeight - a.y) * scale, tol, `Page ${index + 1} bottom`);
    }
  }

  // signatureStartsInTheLowerRight
  for (let index = 0; index < 4; index++) {
    const out = await signed(page, url, source, { signature: sig, page: index, placement: null });
    check(out.name === 'Signed.pdf', `A blank name gives Signed.pdf, not ${out.name}`);
    const back = await readBack(page, url, out.bytes, [index], { scale: 1, kinds: ['blue'] });
    const { found: { blue }, canvas: [w, h] } = back.pages[index];
    check(blue.count > 0, `Ink on page ${index + 1}`);
    check(blue.minX > w / 2, `Page ${index + 1}: on the right`);
    check(blue.minY > (h * 3) / 4, `Page ${index + 1}: at the bottom`);
  }

  // signatureImageIsSharpSmallAndTrimmed
  {
    const alpha = await mixedPages();
    const out = await signed(page, url, alpha, { signature: sig, page: 1, placement: { centerX: 0.5, centerY: 0.5, width: 0.3 }, name: 'sharp' });
    const added = out.bytes.length - alpha.length;
    check(added < 40000, `The signature added ${added} bytes`);
    const doc = await PDFDocument.load(out.bytes, { updateMetadata: false });
    const images = [];
    doc.context.enumerateIndirectObjects().forEach(([, obj]) => {
      if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') images.push(obj);
    });
    const image = images.find((i) => i.dict.get(PDFName.of('SMask')));
    check(!!image, 'The picture has a soft mask');
    const mask = doc.context.lookup(image.dict.get(PDFName.of('SMask')));
    const w = image.dict.get(PDFName.of('Width')).asNumber();
    const h = image.dict.get(PDFName.of('Height')).asNumber();
    const f = (await frames(page, url, alpha))[1];
    const widthPoints = 0.3 * f.shownWidth;
    near(w, Math.round((widthPoints / 72) * 300), 1, '300 pixels per inch of its width');
    near(h, w / aspect, 1.5, 'As tall as its shape says');
    check(image.dict.get(PDFName.of('ColorSpace')).toString() === '/DeviceRGB', 'RGB');
    // Every pixel has the ink's colour; the soft mask's alpha alone draws the strokes.
    const colors = decodePDFRawStream(image).decode();
    check(colors.length === w * h * 3, 'One colour per pixel');
    let all = true;
    for (let i = 0; i < colors.length; i += 3) if (colors[i] !== 0x1a || colors[i + 1] !== 0x3c || colors[i + 2] !== 0x9c) { all = false; break; }
    check(all, "Every pixel has the ink's colour");
    check(mask.dict.get(PDFName.of('Width')).asNumber() === w && mask.dict.get(PDFName.of('ColorSpace')).toString() === '/DeviceGray', 'The mask is as wide, in gray');
    const a = decodePDFRawStream(mask).decode();
    check(a.length === w * h, 'One alpha per pixel');
    const inked = (x, y) => a[y * w + x] > 0;
    const nearEdge = [0, 1, 2];
    const anyX = (fn) => { for (let x = 0; x < w; x++) if (fn(x)) return true; return false; };
    const anyY = (fn) => { for (let y = 0; y < h; y++) if (fn(y)) return true; return false; };
    check(anyX((x) => nearEdge.some((d) => inked(x, d))), 'Trimmed at the top');
    check(anyX((x) => nearEdge.some((d) => inked(x, h - 1 - d))), 'Trimmed at the bottom');
    check(anyY((y) => nearEdge.some((d) => inked(d, y))), 'Trimmed at the left');
    check(anyY((y) => nearEdge.some((d) => inked(w - 1 - d, y))), 'Trimmed at the right');
    check(!inked(0, 0) && !inked(w - 1, h - 1), 'No ink in the corners');
    let clear = 0;
    for (const v of a) if (v === 0) clear++;
    check(clear > a.length / 2, 'Mostly see-through');
  }

  // See-through: the page under the signature still shows between its strokes.
  {
    const red = await mixedPages({ background: true });
    const box = { centerX: 0.5, centerY: 0.5, width: 0.6 };
    const out = await signed(page, url, red, { signature: wave('black'), page: 0, placement: box });
    const f = fr[0];
    const a = S.pdfArea(box, f.shownWidth, f.shownHeight, S.Signature.from(wave('black')).aspect);
    const scale = 1;
    const region = { x0: a.x * scale + 2, x1: (a.x + a.width) * scale - 2, y0: (f.shownHeight - a.y - a.height) * scale + 2, y1: (f.shownHeight - a.y) * scale - 2 };
    const back = await readBack(page, url, out.bytes, [0], { scale, kinds: ['black'], regions: [{ kind: 'red', ...region }, { kind: 'black', ...region }] });
    const [reds, blacks] = back.pages[0].regions;
    check(reds.count / reds.total > 0.6, `The red page shows through the signature: ${reds.count} of ${reds.total}`);
    check(blacks.count > 300, `and the black ink is drawn over it: ${blacks.count}`);
    await saveOutput('sign-engine-see-through.pdf', out.bytes);
  }

  // A dot alone is a round dot as big as the pen.
  {
    const r = await page.evaluate(async (base) => {
      const { renderSignature } = await import(base + 'app/js/engine/sign.js');
      const { width, height, alpha } = renderSignature({ strokes: [[500, 250]], ink: 'black' }, 90);
      const at = (x, y) => alpha[y * width + x];
      return { width, height, centre: at(45, 45), corner: at(2, 2), edge: at(45, 1) };
    }, url);
    check(r.width === 90 && r.height === 90 && r.centre > 250 && r.corner === 0 && r.edge > 0, `A round dot: ${JSON.stringify(r)}`);
  }

  // itemsAndSignaturesCoverTheFieldsAndCommentsUnderThem: over the ticked box, the box becomes part
  // of the page under the signature; the other fields and comments stay.
  {
    const form = await formPdf();
    const placement = { centerX: 79 / A4[0], centerY: (A4[1] - 309) / A4[1], width: 0.12 };
    const out = await signed(page, url, form, { signature: { strokes: [[100, 100, 300, 160, 500, 100]], ink: 'black' }, page: 0, placement, name: 'form_signed' });
    await saveOutput('sign-engine-form.pdf', out.bytes);
    const doc = await PDFDocument.load(out.bytes, { updateMetadata: false });
    const fields = doc.getForm().getFields().map((f) => f.getName());
    check(JSON.stringify(fields) === '["name","city"]', `The box under the signature left the form: ${JSON.stringify(fields)}`);
    const annots = doc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    const kinds = Array.from({ length: annots.size() }, (_, i) => doc.context.lookup(annots.get(i), PDFDict).get(PDFName.of('Subtype')).toString().slice(1));
    check(JSON.stringify(kinds) === '["Widget","Widget","Square","Text","Popup","Link"]', `Other annotations stay: ${JSON.stringify(kinds)}`);
    const back = await readBack(page, url, out.bytes, [0]);
    check(back.pages[0].text.includes('Jane Doe') || back.pages[0].images.length === 1, 'Read back');
    check(back.pages[0].images.length === 1, 'The signature is on the page');
  }

  // A password-protected PDF: asked for, and the signed PDF has none.
  {
    const locked = new Uint8Array(await fixture('flatten-locked.pdf'));
    const none = await sign(page, url, locked, { signature: sig, page: 0 });
    check(none.error === 'PasswordError' && !none.wrong, `A password is needed: ${JSON.stringify(none)}`);
    const wrong = await sign(page, url, locked, { signature: sig, page: 0 }, { password: 'guess' });
    check(wrong.error === 'PasswordError' && wrong.wrong, `A wrong password is said: ${JSON.stringify(wrong)}`);
    const out = await signed(page, url, locked, { signature: sig, page: 0 }, { password: 'secret' });
    const text = Buffer.from(out.bytes).toString('latin1');
    check(!/\/Encrypt\b/.test(text), 'The signed PDF has no password');
    const back = await readBack(page, url, out.bytes, [0]);
    check(back.pages[0].images.length === 1, 'Signed');
  }

  // Damaged files, nothing drawn, a page that isn't there, cancelling.
  {
    const damaged = await sign(page, url, new TextEncoder().encode('%PDF-1.7\nnot really a PDF'), { signature: sig, page: 0 });
    check(damaged.error === 'UserError' && damaged.key === 'pdf_import_failed', `A damaged PDF: ${JSON.stringify(damaged)}`);
    const empty = await sign(page, url, source, { signature: { strokes: [], ink: 'black' }, page: 0 });
    check(empty.error === 'UserError' && empty.key === 'pdf_process_failed', `Nothing drawn: ${JSON.stringify(empty)}`);
    const missing = await sign(page, url, source, { signature: sig, page: 4 });
    check(missing.error === 'UserError' && missing.key === 'pdf_process_failed', `No page 5: ${JSON.stringify(missing)}`);
    const cancelled = await sign(page, url, source, { signature: sig, page: 0 }, { abort: true });
    check(cancelled.error === 'CancelledError', `Cancelled: ${JSON.stringify(cancelled)}`);
    const named = await signed(page, url, source, { signature: sig, page: 0, name: ' Contract: final.pdf ' });
    check(named.name === 'Contract_ final.pdf', `Names are made safe: ${named.name}`);
  }

  // Odd page boxes: a crop box past the media box, boxes written backwards, rotations inherited,
  // negative or not a quarter turn, the media box inherited from the page tree.
  {
    const doc = await PDFDocument.create();
    const p1 = doc.addPage([400, 600]);
    p1.node.set(PDFName.of('CropBox'), doc.context.obj([-50, 100, 300, 900]));
    const p2 = doc.addPage([400, 600]);
    p2.node.set(PDFName.of('MediaBox'), doc.context.obj([400, 600, 0, 0]));
    p2.node.set(PDFName.of('Rotate'), doc.context.obj(-90));
    const p3 = doc.addPage([400, 600]);
    p3.node.set(PDFName.of('Rotate'), doc.context.obj(45));
    const p4 = doc.addPage([400, 600]);
    p4.node.delete(PDFName.of('MediaBox'));
    doc.catalog.lookup(PDFName.of('Pages'), PDFDict).set(PDFName.of('MediaBox'), doc.context.obj([0, 0, 300, 200]));
    doc.catalog.lookup(PDFName.of('Pages'), PDFDict).set(PDFName.of('Rotate'), doc.context.obj(180));
    for (let i = 0; i < 4; i++) {
      p1.drawText('x', { x: 10, y: 10, size: 1 });
    }
    const odd = await doc.save();
    const f = await frames(page, url, odd);
    const back = await readBack(page, url, odd, [0, 1, 2, 3]);
    for (let i = 0; i < 4; i++) {
      near(f[i].shownWidth, back.pages[i].width, 0.01, `Odd page ${i + 1} width as pdf.js`);
      near(f[i].shownHeight, back.pages[i].height, 0.01, `Odd page ${i + 1} height as pdf.js`);
      check(f[i].rotation === back.pages[i].rotate, `Odd page ${i + 1} rotation ${f[i].rotation} as pdf.js ${back.pages[i].rotate}`);
      check(JSON.stringify([f[i].left, f[i].bottom, f[i].left + f[i].width, f[i].bottom + f[i].height]) === JSON.stringify(back.pages[i].view), `Odd page ${i + 1} view ${JSON.stringify(back.pages[i].view)}`);
      const out = await signed(page, url, odd, { signature: sig, page: i, placement: { centerX: 0.5, centerY: 0.5, width: 0.5 } });
      const r = await readBack(page, url, out.bytes, [i], { scale: 1, kinds: ['blue'] });
      const { blue } = r.pages[i].found;
      const [cw, ch] = r.pages[i].canvas;
      near((blue.minX + blue.maxX + 1) / 2 / cw, 0.5, 0.02, `Odd page ${i + 1}: centred across`);
      near((blue.minY + blue.maxY + 1) / 2 / ch, 0.5, 0.02, `Odd page ${i + 1}: centred down`);
      near((blue.maxX + 1 - blue.minX) / cw, 0.5, 0.02, `Odd page ${i + 1}: half as wide`);
    }
  }
}

// -----------------------------------------------------------------------------------------------
// The screen

async function openTool(page, url) {
  await page.goto(url + 'app/#/tool/sign');
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  await page.waitForSelector('.screen[data-tool="sign"]:not([aria-busy])');
}

/**
 * Picks a PDF with the file chooser, or (`drop`) drops it on the screen as from a file manager.
 * Under Playwright, Firefox's file input says "cancel" before "change", so it drops there.
 */
async function pickPdf(page, name, bytes, { drop = false } = {}) {
  if (drop) {
    await page.evaluate(({ name, data }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: 'application/pdf' }));
      const target = document.querySelector('.sign-page .ui-empty');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, { name, data: b64(bytes) });
  } else {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.sign-page .ui-empty')]);
    await chooser.setFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  }
  await page.waitForSelector('.sign-signature');
}

/** Points along a wave across the pad, as fractions of it. */
function wavePoints(n = 24, y0 = 0.45, from = 0.15, to = 0.8) {
  return Array.from({ length: n + 1 }, (_, i) => [from + ((to - from) * i) / n, y0 - 0.15 * Math.sin((i / n) * Math.PI * 2)]);
}

async function mouseStroke(page, box, points, { up = true } = {}) {
  const at = ([fx, fy]) => [box.x + fx * box.width, box.y + fy * box.height];
  await page.mouse.move(...at(points[0]));
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(...at(p));
  if (up) await page.mouse.up();
}

async function touchStroke(cdp, box, points) {
  const at = ([fx, fy]) => ({ x: box.x + fx * box.width, y: box.y + fy * box.height, id: 1 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at(points[0])] });
  for (const p of points.slice(1)) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(p)] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function padBox(page) {
  await page.waitForSelector('.sign-pad-canvas');
  await page.waitForTimeout(350);
  return page.locator('.sign-pad-canvas').boundingBox();
}

/**
 * Scrolls the preview to the middle of the screen, clear of the bars, to touch it. The page and the
 * place open as a section (on the ui spring, 240 ms), the page growing as they do: it is scrolled
 * once they have settled.
 */
async function centrePreview(page) {
  await page.waitForFunction(() => document.querySelector('.sign-placement')?.classList.contains('is-settled'));
  await page.evaluate(() => document.querySelector('.sign-preview').scrollIntoView({ block: 'center', inline: 'center' }));
  await page.waitForTimeout(150);
}

/** Where the preview shows the signature, as shares of the page: its ink box and its centre. */
async function previewPlace(page) {
  await page.waitForTimeout(350);
  return page.evaluate(() => {
    const p = document.querySelector('.sign-preview').getBoundingClientRect();
    const ink = document.querySelector('.sign-mark-ink').getBoundingClientRect();
    return {
      left: (ink.left - p.left) / p.width, right: (ink.right - p.left) / p.width,
      top: (ink.top - p.top) / p.height, bottom: (ink.bottom - p.top) / p.height,
      centerX: ((ink.left + ink.right) / 2 - p.left) / p.width, centerY: ((ink.top + ink.bottom) / 2 - p.top) / p.height,
      width: ink.width / p.width,
    };
  });
}

/** The PDF the result screen shows. */
async function resultBytes(page) {
  await page.waitForSelector('.ui-result');
  const data = await page.evaluate(() => {
    const f = document.querySelector('.ui-result').files[0];
    let s = '';
    for (let i = 0; i < f.bytes.length; i += 0x8000) s += String.fromCharCode(...f.bytes.subarray(i, i + 0x8000));
    return { name: f.name, data: btoa(s) };
  });
  return { name: data.name, bytes: fromB64(data.data) };
}

/** The ink found on page `index` of `bytes`, as shares of the page as shown. */
async function inkShares(page, url, bytes, index, kind) {
  const r = await readBack(page, url, bytes, [index], { scale: 1.5, kinds: [kind] });
  const { found, canvas: [w, h] } = r.pages[index];
  const k = found[kind];
  return { count: k.count, left: k.minX / w, right: (k.maxX + 1) / w, top: k.minY / h, bottom: (k.maxY + 1) / h, pageCount: r.pageCount, images: r.pages[index].images.length };
}

function samePlace(ink, shown, message, tol = 0.012) {
  near(ink.left, shown.left, tol, `${message}: left`);
  near(ink.right, shown.right, tol, `${message}: right`);
  near(ink.top, shown.top, tol, `${message}: top`);
  near(ink.bottom, shown.bottom, tol, `${message}: bottom`);
}

async function noSideScroll(page, message) {
  const r = await page.evaluate(() => [document.scrollingElement.scrollWidth, document.scrollingElement.clientWidth]);
  check(r[0] <= r[1], `${message}: no sideways scroll (${r.join(' > ')})`);
}

async function shot(page, name, opts = {}) {
  if (quick) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `tests/output/sign-${name}.png`, ...opts });
}

/** Phone, touch: drawing, choosing pages, dragging, nudging, sizing, signing turned and cropped pages. */
async function phoneTests(browserName = 'chromium') {
  const source = await mixedPages();
  await withPage(async (page, url, context) => {
    await openTool(page, url);
    check(await page.locator('.sign-run').isDisabled(), 'Sign PDF is off without a PDF');
    await noSideScroll(page, 'Empty');
    await shot(page, 'phone-empty');
    await pickPdf(page, 'Contract.pdf', source);
    check(await page.locator('.sign-card--draw').count() === 1, '"Draw your signature" without a signature');
    check((await page.textContent('.sign-note')).includes("isn't a certified digital signature"), 'Says it is not a certified digital signature');
    check(await page.locator('.sign-place').count() === 0, 'Nothing to place before drawing');
    check(await page.locator('.sign-run').isDisabled(), 'Sign PDF is off without a signature');
    check(await page.inputValue('.sign-name input') === 'Contract_signed', 'The file name is the PDF\'s with _signed');

    // Drawing with a finger.
    await page.click('.sign-card--draw');
    const cdp = await context.newCDPSession(page);
    let box = await padBox(page);
    check((await page.textContent('.sign-pad-hint')).includes('finger'), 'A phone signs with a finger');
    check(await page.locator('.sign-pad-done').isDisabled() && await page.locator('.sign-pad-clear').isDisabled(), 'Done and Clear are off on an empty pad');
    await touchStroke(cdp, box, wavePoints());
    check(!await page.locator('.sign-pad-done').isDisabled(), 'Done once something is drawn');
    await touchStroke(cdp, box, [[0.2, 0.62], [0.5, 0.64], [0.85, 0.6]]);
    await touchStroke(cdp, box, [[0.9, 0.2]]);
    // A second finger is ignored while the first signs.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width * 0.3, y: box.y + box.height * 0.3, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width * 0.3, y: box.y + box.height * 0.3, id: 1 }, { x: box.x + box.width * 0.7, y: box.y + box.height * 0.2, id: 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + box.width * 0.4, y: box.y + box.height * 0.32, id: 1 }, { x: box.x + box.width * 0.75, y: box.y + box.height * 0.25, id: 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.click('.sign-swatch[data-ink="blue"]');
    check(await page.getAttribute('.sign-swatch[data-ink="blue"]', 'aria-checked') === 'true', 'Blue ink chosen');
    await shot(page, 'phone-pad');
    await page.click('.sign-pad-done');
    await page.waitForSelector('.sign-card--change');
    const kept = await page.evaluate(async (base) => (await import(base + 'app/js/tools/sign/index.js')).keptSignature(), url);
    check(kept && kept.strokes.length === 4 && kept.ink === 'blue', `Four strokes in blue (the second finger ignored): ${kept && kept.strokes.length}`);
    check(kept.strokes[0].length >= 20, 'The wave kept its points');
    check(await page.getAttribute('.sign-card--change', 'aria-label') === 'Change signature', 'The card changes the signature');
    // Smoothed as the app smooths it: the card shows the same curve.
    const d = await page.getAttribute('.sign-card-svg path', 'd');
    check(d.startsWith('M') && d.includes('Q'), 'Drawn as smooth curves');

    // The page strip starts on the last page; the preview shows it.
    await page.waitForSelector('.sign-preview-page canvas');
    check(await page.getAttribute('.sign-strip-page[aria-checked="true"]', 'aria-label') === 'Page 4', 'The last page is chosen first');
    check(await page.getAttribute('.sign-mark', 'aria-label') === 'Your signature on page 4', 'The preview says which page');
    check(!await page.locator('.sign-run').isDisabled(), 'Sign PDF is on');
    await noSideScroll(page, 'Editor');
    await shot(page, 'phone-editor', { fullPage: true });

    // Page 4 (landscape, turned three quarters): the signature where it starts out.
    await page.click('.sign-run');
    let out = await resultBytes(page);
    check(out.name === 'Contract_signed.pdf', `Saved as ${out.name}`);
    let ink = await inkShares(page, url, out.bytes, 3, 'blue');
    check(ink.pageCount === 4 && ink.images === 1 && ink.count > 100, `Signed page 4: ${JSON.stringify(ink)}`);
    await page.click('.ui-topbar-nav');
    await page.waitForSelector('.sign-preview-page canvas');
    let shown = await previewPlace(page);
    samePlace(ink, shown, 'Page 4 where it starts out');
    check(shown.left > 0.5 && shown.top > 0.75, 'It starts out in the lower right');

    // Page 2 (turned a quarter): dragged with a finger.
    await page.click('.sign-strip-page[aria-label="Page 2"]');
    await page.waitForFunction(() => document.querySelector('.sign-mark').getAttribute('aria-label').endsWith('page 2'));
    await centrePreview(page);
    const before2 = await previewPlace(page);
    const mark = await page.locator('.sign-mark').boundingBox();
    const preview = await page.locator('.sign-preview').boundingBox();
    check(preview.width > preview.height, 'Page 2 is shown sideways');
    const from = { x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 };
    const steps = [[0, 0], [-30, -10], [-80, -30], [-140, -60]];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
    for (const [dx, dy] of steps.slice(1)) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + dx, y: from.y + dy, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const dragged = await previewPlace(page);
    near(dragged.centerX - before2.centerX, -140 / preview.width, 0.01, 'Dragged left with the finger');
    near(dragged.centerY - before2.centerY, -60 / preview.height, 0.01, 'Dragged up with the finger');
    // Bigger, then nudged.
    await page.locator('.sign-size input').fill('70');
    const bigger = await previewPlace(page);
    check(bigger.width > dragged.width * 1.5, `The size slider makes it bigger: ${dragged.width} → ${bigger.width}`);
    await page.click('[aria-label="Move signature down"]');
    await page.click('[aria-label="Move signature right"]');
    const nudged = await previewPlace(page);
    near(nudged.centerY - bigger.centerY, 0.02, 0.003, 'Down a step');
    near(nudged.centerX - bigger.centerX, 0.02, 0.003, 'Right a step');
    await page.click('.sign-run');
    out = await resultBytes(page);
    ink = await inkShares(page, url, out.bytes, 1, 'blue');
    samePlace(ink, nudged, 'Page 2, turned, dragged, sized and nudged');
    await saveOutput('sign-phone-turned.pdf', out.bytes);

    // Page 3 (cropped): a tap moves it there; pushed against the top edge, Up turns off.
    await page.click('.ui-topbar-nav');
    await page.waitForSelector('.sign-preview-page canvas');
    await page.click('.sign-strip-page[aria-label="Page 3"]');
    await page.waitForFunction(() => document.querySelector('.sign-mark').getAttribute('aria-label').endsWith('page 3'));
    // Its size is kept from page 2, as a share of the page: smaller first, to fit where it goes.
    await page.locator('.sign-size input').fill('15');
    await centrePreview(page);
    const pv = await page.locator('.sign-preview').boundingBox();
    await page.touchscreen.tap(pv.x + pv.width * 0.3, pv.y + pv.height * 0.2);
    const tapped = await previewPlace(page);
    near(tapped.centerX, 0.3, 0.01, 'A tap puts it there across');
    near(tapped.centerY, 0.2, 0.01, 'and down');
    const upOff = async () => await page.locator('[aria-label="Move signature up"]').getAttribute('aria-disabled') === 'true';
    for (let i = 0; i < 20 && !await upOff(); i++) await page.click('[aria-label="Move signature up"]');
    const top = await previewPlace(page);
    check(await upOff(), 'Up is off against the top edge');
    check(!await page.locator('[aria-label="Move signature up"]').evaluate((b) => b.disabled), 'but stays in the focus order (aria-disabled, not disabled)');
    near(top.top, 0, 0.01, 'Against the top edge');
    await page.click('.sign-run');
    out = await resultBytes(page);
    ink = await inkShares(page, url, out.bytes, 2, 'blue');
    samePlace(ink, top, 'Page 3, cropped');
    await shot(page, 'phone-result');
    await saveOutput('sign-phone-cropped.pdf', out.bytes);

    // Back to editing keeps the choices; another PDF can be signed without drawing again.
    await page.click('.ui-topbar-nav');
    await page.waitForSelector('.sign-card--change');
    await page.click('.ui-file-card [aria-label^="Remove"]');
    await page.waitForSelector('.sign-page .ui-empty');
    const second = await PDFDocument.create();
    second.addPage(A4);
    second.addPage([300, 300]);
    await pickPdf(page, 'Second.pdf', await second.save());
    check(await page.locator('.sign-card--change').count() === 1, 'The signature is still there for another PDF');
    check(await page.getAttribute('.sign-strip-page[aria-checked="true"]', 'aria-label') === 'Page 2', 'Its last page is chosen');
    await page.click('.sign-run');
    out = await resultBytes(page);
    check(out.name === 'Second_signed.pdf', `Named after the second PDF: ${out.name}`);
    ink = await inkShares(page, url, out.bytes, 1, 'blue');
    check(ink.images === 1 && ink.pageCount === 2, 'The second PDF is signed too');

    // Leaving the tool and coming back keeps it; reloading the page forgets it.
    await page.click('.ui-topbar-nav');
    await page.waitForSelector('.sign-card--change');
    await page.evaluate(() => { location.hash = '#/'; });
    await page.waitForSelector('.screen[data-route="home"]:not([aria-busy])');
    await page.evaluate(() => { location.hash = '#/tool/sign'; });
    await page.waitForSelector('.screen[data-tool="sign"]:not([aria-busy])');
    await pickPdf(page, 'Third.pdf', source);
    check(await page.locator('.sign-card--change').count() === 1, 'Kept after leaving the tool');
    // Never written to storage.
    const stored = await page.evaluate(async () => {
      const ls = JSON.stringify({ ...localStorage });
      const ss = JSON.stringify({ ...sessionStorage });
      const dbs = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [];
      return { ls, ss, dbs };
    });
    check(!/strokes|signature/i.test(stored.ls + stored.ss), `Nothing in storage: ${stored.ls} ${stored.ss}`);
    check(!stored.dbs.some((n) => /sign/i.test(n)), `No database of signatures: ${stored.dbs}`);
    await page.reload();
    await page.waitForSelector('.screen[data-tool="sign"]:not([aria-busy])');
    await pickPdf(page, 'Third.pdf', source);
    check(await page.locator('.sign-card--draw').count() === 1, 'Gone after a reload');
    check(await page.evaluate(async (base) => (await import(base + 'app/js/tools/sign/index.js')).keptSignature(), url) === null, 'Nothing kept after a reload');
  }, { browser: browserName, viewport: { width: 360, height: 780 } });
}

/** Desktop, mouse and keyboard: drawing, Clear and Done mid-stroke, dragging, arrow keys. */
async function desktopTests() {
  const source = await mixedPages({ caption: false });
  await withPage(async (page, url) => {
    await openTool(page, url);
    await shot(page, 'desktop-empty');
    await pickPdf(page, 'Lease.pdf', source);
    await page.click('.sign-card--draw');
    let box = await padBox(page);
    check((await page.textContent('.sign-pad-hint')).includes('mouse'), 'A computer signs with a mouse too');
    // The pad is the whole screen on a computer too, on the ground; its column is the tool's.
    const surface = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { surface: r('.sign-pad-surface'), canvas: r('.sign-pad-canvas'), done: r('.sign-pad-done'), width: innerWidth, height: innerHeight };
    });
    near(surface.surface.width, surface.width, 0.5, 'The pad is as wide as the screen on a computer');
    near(surface.surface.height, surface.height, 0.5, 'and as tall');
    near(surface.surface.left + surface.surface.top, 0, 0.5, 'from its corner');
    near(surface.canvas.width, 560, 1, 'The pad to sign on is 560 px wide, the tool\'s column');
    near(surface.canvas.width / surface.canvas.height, 2, 0.02, 'and twice as wide as it is tall');
    near(surface.canvas.left, surface.width - surface.canvas.right, 1, 'and centred');
    near(surface.done.width, 480, 1, 'Done is 480 px wide, as the action bar\'s button');
    await mouseStroke(page, box, wavePoints());
    // Clear while a stroke is being drawn: the rest of it isn't drawn either (EditorsMultiClickDeviceTest).
    await mouseStroke(page, box, [[0.55, 0.5], [0.6, 0.52], [0.65, 0.5]], { up: false });
    await page.focus('.sign-pad-clear');
    await page.keyboard.press('Enter');
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5);
    await page.mouse.up();
    check(await page.locator('.sign-pad-done').isDisabled() && await page.locator('.sign-pad-clear').isDisabled(), 'Cleared mid-stroke stays empty');
    // Escape closes the pad and keeps no drawing.
    await mouseStroke(page, box, wavePoints());
    await page.keyboard.press('Escape');
    await page.waitForSelector('.sign-pad-dialog', { state: 'detached' });
    check(await page.locator('.sign-card--draw').count() === 1, 'Closing the pad keeps no signature');
    check(await page.evaluate(() => document.activeElement?.classList.contains('sign-card')), 'The focus returns to the card');
    // Done while a stroke is being drawn takes that stroke too.
    await page.click('.sign-card--draw');
    box = await padBox(page);
    await mouseStroke(page, box, wavePoints());
    await mouseStroke(page, box, [[0.2, 0.65], [0.5, 0.66], [0.8, 0.63]], { up: false });
    await shot(page, 'desktop-pad');
    await page.focus('.sign-pad-done');
    await page.keyboard.press('Enter');
    await page.mouse.up();
    await page.waitForSelector('.sign-card--change');
    const kept = await page.evaluate(async (base) => (await import(base + 'app/js/tools/sign/index.js')).keptSignature(), url);
    check(kept.strokes.length === 2 && kept.ink === 'black', `Done mid-stroke keeps both strokes: ${kept.strokes.length}`);
    await page.waitForSelector('.sign-preview-page canvas');
    await noSideScroll(page, 'Desktop editor');
    // One column, as the app's form: at most 560 px wide and centred, the page under the options.
    const layout = await page.evaluate(() => {
      const form = document.querySelector('.sign-body').getBoundingClientRect();
      const options = document.querySelector('.sign-card').getBoundingClientRect();
      const preview = document.querySelector('.sign-preview').getBoundingClientRect();
      return {
        width: form.width, left: form.left, right: innerWidth - form.right, optionsBottom: options.bottom, previewTop: preview.top,
        previewMiddle: (preview.left + preview.right) / 2, formMiddle: (form.left + form.right) / 2, previewHeight: preview.height,
      };
    });
    near(layout.width, 560, 1, 'The form is 560 px wide on a wide screen');
    near(layout.left, layout.right, 1, 'and centred');
    check(layout.previewTop > layout.optionsBottom, 'The page is under the signature, in the same column');
    near(layout.previewMiddle, layout.formMiddle, 1, 'and centred in it');
    check(layout.previewHeight <= 440 + 0.5, `The page is at most 440 px tall (${layout.previewHeight})`);
    await shot(page, 'desktop-editor');

    // Page 1, dragged with the mouse, then moved with the arrow keys.
    await page.click('.sign-strip-page[aria-label="Page 1"]');
    await page.waitForFunction(() => document.querySelector('.sign-mark').getAttribute('aria-label').endsWith('page 1'));
    await centrePreview(page);
    const start = await previewPlace(page);
    const mark = await page.locator('.sign-mark').boundingBox();
    const pv = await page.locator('.sign-preview').boundingBox();
    await page.mouse.move(mark.x + mark.width / 2, mark.y + mark.height / 2);
    await page.mouse.down();
    // A third of the page left and up (the page is 440 px tall at most, so by shares, not pixels).
    for (let i = 1; i <= 10; i++) await page.mouse.move(mark.x + mark.width / 2 - 0.03 * pv.width * i, mark.y + mark.height / 2 - 0.03 * pv.height * i);
    await page.mouse.up();
    const dragged = await previewPlace(page);
    near(dragged.centerX - start.centerX, -0.3, 0.005, 'Dragged left with the mouse');
    near(dragged.centerY - start.centerY, -0.3, 0.005, 'Dragged up with the mouse');
    check(await page.evaluate(() => document.activeElement?.classList.contains('sign-mark')), 'The signature has the focus after a drag');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    const keyed = await previewPlace(page);
    near(keyed.centerX - dragged.centerX, -0.04, 0.003, 'Two steps left with the arrow keys');
    near(keyed.centerY - dragged.centerY, -0.02, 0.003, 'One step up');
    // A click off the signature moves it there.
    await page.mouse.click(pv.x + pv.width * 0.7, pv.y + pv.height * 0.8);
    const clicked = await previewPlace(page);
    near(clicked.centerX, 0.7, 0.01, 'A click puts it there across');
    near(clicked.centerY, 0.8, 0.01, 'and down');
    await page.keyboard.press('Tab');
    await page.click('.sign-run');
    const out = await resultBytes(page);
    const ink = await inkShares(page, url, out.bytes, 0, 'black');
    samePlace(ink, clicked, 'Page 1, by mouse and keyboard', 0.008);
    check(!(await page.textContent('.ui-result')).includes('no password'), 'Nothing said of a password the PDF never had');
    await shot(page, 'desktop-result');

    // Another PDF dropped on the screen takes this one's place.
    await page.click('.ui-topbar-nav');
    await page.waitForSelector('.sign-card--change');
    const other = await PDFDocument.create();
    other.addPage([400, 400]);
    const otherBytes = await other.save();
    await page.evaluate(({ data }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'Dropped.pdf', { type: 'application/pdf' }));
      const target = document.querySelector('.sign-page');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, { data: b64(otherBytes) });
    await page.waitForFunction(() => document.querySelector('.ui-file-name')?.textContent === 'Dropped.pdf');
    check(await page.inputValue('.sign-name input') === 'Dropped_signed', 'The dropped PDF names the file');
    check(await page.locator('.sign-strip').count() === 0, 'One page: no page to choose');

    // A PDF with a password: asked for, and the result says the new PDF has none.
    await page.click('.ui-file-card [aria-label^="Remove"]');
    await page.waitForSelector('.sign-page .ui-empty');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.sign-page .ui-empty')]);
    await chooser.setFiles({ name: 'Locked.pdf', mimeType: 'application/pdf', buffer: await fixture('flatten-locked.pdf') });
    await page.waitForSelector('.ui-password input');
    await page.fill('.ui-password input', 'secret');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sign-preview-page canvas');
    await page.click('.sign-run');
    const locked = await resultBytes(page);
    check((await page.textContent('.ui-result')).includes('The new PDF has no password.'), 'The result says the new PDF has no password');
    const lockedInk = await inkShares(page, url, locked.bytes, 0, 'black');
    check(lockedInk.images === 1 && lockedInk.count > 50, 'The locked PDF is signed');
    check(!/\/Encrypt\b/.test(Buffer.from(locked.bytes).toString('latin1')), 'and has no password');
  }, { viewport: { width: 1366, height: 768 } });
}

/** Light and dark screenshots at both sizes, and 320 px without sideways scrolling. */
async function lookTests() {
  const source = await mixedPages();
  for (const [name, viewport] of [['phone', { width: 360, height: 780 }], ['desktop', { width: 1366, height: 768 }], ['narrow', { width: 320, height: 640 }]]) {
    for (const scheme of ['light', 'dark']) {
      if (quick && (scheme === 'dark' || name !== 'narrow')) continue;
      await withPage(async (page, url) => {
        await page.emulateMedia({ colorScheme: scheme });
        await openTool(page, url);
        await pickPdf(page, 'Look.pdf', source);
        await page.click('.sign-card--draw');
        const box = await padBox(page);
        await mouseStroke(page, box, wavePoints());
        await noSideScroll(page, `${name} ${scheme} pad`);
        if (name !== 'narrow') await shot(page, `${name}-pad-${scheme}`);
        await page.click('.sign-pad-done');
        await page.waitForSelector('.sign-preview-page canvas');
        await noSideScroll(page, `${name} ${scheme} editor`);
        if (name !== 'narrow') await shot(page, `${name}-editor-${scheme}`, { fullPage: name === 'phone' });
      }, { viewport });
    }
  }
}

/**
 * The form's measures at 412 px, as SignOptions.kt lays them out (1 dp is 1 px here): the host's
 * blocks 16 px apart, "Signature" 16 px above its sheet, the sheet of "Draw your signature" 56 px
 * tall and the one with a signature 12 px round its 72 px panel, the note 8 px under it, the
 * switch's sheet 16 px under that, then the section of the page and the place: 16 px under the
 * sheet, its items 16 px apart, tiles of 72 px 8 px apart, the hint 8 px under the page. The pad takes the whole screen.
 */
async function geometryTests() {
  const source = await mixedPages();
  await withPage(async (page, url) => {
    await openTool(page, url);
    await pickPdf(page, 'Measure.pdf', source);
    const rects = (list) => page.evaluate((sels) => Object.fromEntries(Object.entries(sels).map(([key, s]) => {
      const b = document.querySelector(s)?.getBoundingClientRect();
      return [key, b && { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }];
    })), list);
    const parts = {
      file: '.ui-file-card', section: '.sign-signature', title: '.sign-title', card: '.sign-card', row: '.sign-card-row', note: '.sign-note', keep: '.sign-keep',
      name: '.sign-name', body: '.sign-body', placement: '.sign-placement', ink: '.sign-card-ink', pagesHeading: '.sign-pages .ui-section-heading',
      tile: '.sign-strip-page', placeHeading: '.sign-place .ui-section-heading', preview: '.sign-preview', hint: '.sign-hint',
    };

    // "Draw your signature".
    let r = await rects(parts);
    near(r.body.width, 380, 0.5, 'The form is 412 px less 16 px at each side');
    check(await page.evaluate(() => getComputedStyle(document.querySelector('.sign-body')).rowGap) === '16px', 'The form\'s blocks are 16 px apart');
    near(r.section.top - r.file.bottom, 16, 0.5, 'The Signature block is 16 px under the file sheet');
    near(r.title.top - r.file.bottom, 24, 0.5, 'its heading 8 px further down');
    near(r.card.top - r.title.bottom, 16, 0.5, 'The heading is 16 px above its sheet');
    near(r.row.height, 56, 0.5, 'Draw your signature is a row 56 px tall');
    near(r.note.top - r.card.bottom, 8, 0.5, 'The note is 8 px under the sheet');
    near(r.name.top - r.section.bottom, 16, 0.5, 'The File name field is 16 px under the block');
    check(r.placement.height === 0, `Nothing of the page and the place before a signature (${r.placement.height} px)`);

    // The pad: the whole screen on the ground, at phone size too.
    await page.click('.sign-card--draw');
    const box = await padBox(page);
    const pad = await page.evaluate(() => {
      const q = (s) => document.querySelector(s).getBoundingClientRect();
      return { surface: q('.sign-pad-surface'), canvas: q('.sign-pad-canvas'), done: q('.sign-pad-done'), width: innerWidth, height: innerHeight };
    });
    near(pad.surface.width, pad.width, 0.5, 'The pad is as wide as the screen');
    near(pad.surface.height, pad.height, 0.5, 'and as tall');
    near(pad.canvas.left, 16, 0.5, 'The pad to sign on is 16 px from the side');
    near(pad.canvas.width, 380, 0.5, 'as wide as the screen\'s column');
    near(pad.canvas.width / pad.canvas.height, 2, 0.02, 'and twice as wide as it is tall');
    near(pad.done.width, 380, 0.5, 'Done fills the width of the column');
    check(await page.evaluate(() => getComputedStyle(document.querySelector('.sign-pad-ink-label')).fontSize) === '15px', 'Ink is in titleSmall, 15 px');

    // "Sign above the line": the guide line is drawn on the canvas 72 % of the way down, from 6 % to
    // 94 % of its width. Read back before anything is drawn over it, in the column at 10 %.
    const guide = await page.evaluate(() => {
      const c = document.querySelector('.sign-pad-canvas');
      const { width, height } = c;
      const ctx = c.getContext('2d');
      const column = ctx.getImageData(Math.round(width * 0.1), 0, 1, height).data;
      let weight = 0;
      let sum = 0;
      let rows = 0;
      let strongest = 0;
      for (let y = 0; y < height; y++) {
        const a = column[y * 4 + 3];
        if (!a) continue;
        rows++;
        weight += a;
        sum += (y + 0.5) * a;
        if (a > column[strongest * 4 + 3]) strongest = y;
      }
      const row = ctx.getImageData(0, strongest, width, 1).data;
      let first = -1;
      let last = -1;
      for (let x = 0; x < width; x++) if (row[x * 4 + 3]) { if (first < 0) first = x; last = x; }
      return { width, height, rows, at: weight ? sum / weight / height : null, left: first / width, right: (last + 1) / width };
    });
    check(guide.rows >= 1 && guide.rows <= 3, `There is one guide line, a pixel or two thick (${guide.rows} rows)`);
    near(guide.at, 0.72, 0.006, 'The guide line is 72 % of the way down the pad');
    near(guide.left, 0.06, 0.012, 'and starts 6 % in');
    near(guide.right, 0.94, 0.012, 'and ends 6 % short of the other side');

    // The Ink row: "Ink", 8 px, the kit's swatches of 52 px 4 px apart, the chosen one ringed in
    // primary (2 px along its edge), space, Clear at the end of the column.
    const primary = await tokenColour(page, '--u-primary', 'color');
    const inkRow = await page.evaluate(() => {
      const q = (e) => { const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
      const swatches = [...document.querySelectorAll('.sign-swatch')];
      return {
        label: q(document.querySelector('.sign-pad-ink-label')),
        swatches: swatches.map(q),
        clear: q(document.querySelector('.sign-pad-clear')),
        row: q(document.querySelector('.sign-pad-row')),
        rings: swatches.map((e) => getComputedStyle(e, '::before').boxShadow),
        checked: swatches.map((e) => e.getAttribute('aria-checked')),
      };
    });
    check(inkRow.swatches.length === 2, `Two ink swatches (${inkRow.swatches.length})`);
    for (const [i, s] of inkRow.swatches.entries()) {
      near(s.width, 52, 0.5, `Ink swatch ${i + 1} is 52 px wide`);
      near(s.height, 52, 0.5, `and 52 px tall`);
    }
    near(inkRow.swatches[0].left - inkRow.label.right, 8, 0.5, 'The first swatch is 8 px after "Ink"');
    near(inkRow.swatches[1].left - inkRow.swatches[0].right, 4, 0.5, 'the swatches 4 px apart');
    near(inkRow.clear.right, pad.canvas.left + pad.canvas.width, 0.5, 'and Clear is at the end of the column');
    near(inkRow.swatches[0].top - inkRow.row.top, 0, 0.5, 'The row is as tall as its swatches');
    check(inkRow.checked[0] === 'true' && inkRow.checked[1] === 'false', `Black is the ink chosen (${inkRow.checked})`);
    check(inkRow.rings[0] === `${primary} 0px 0px 0px 2px inset`, `The chosen swatch has a 2 px ring in primary (${inkRow.rings[0]})`);
    check(!inkRow.rings[1].includes(primary), `and the other has none (${inkRow.rings[1]})`);

    await mouseStroke(page, box, wavePoints());
    await page.click('.sign-pad-done');

    // With a signature: the sheet changes, and the page and the place open under the note.
    await page.waitForFunction(() => document.querySelector('.sign-placement')?.classList.contains('is-settled'));
    await page.waitForSelector('.sign-preview-page canvas');
    await page.waitForTimeout(300);
    r = await rects(parts);
    near(r.card.top - r.title.bottom, 16, 0.5, 'The heading is still 16 px above its sheet');
    near(r.ink.height, 72, 0.5, 'The signature is on a panel 72 px tall');
    near(r.ink.top - r.row.top, 12, 0.5, 'and 12 px from the top of its sheet');
    near(r.row.height, 96, 0.5, 'so the sheet is 12 px round it');
    near(r.note.top - r.card.bottom, 8, 0.5, 'The note is 8 px under the sheet');
    near(r.keep.top - r.note.bottom, 16, 0.5, 'The switch\'s sheet is 16 px under the note');
    near(r.pagesHeading.top - r.keep.bottom, 24, 0.5, 'Page to sign is 16 px (and its 8) under it');
    near(r.tile.top - r.pagesHeading.bottom, 16, 0.5, 'its tiles 16 px under it');
    near(r.placeHeading.top - r.tile.bottom, 24, 0.5, 'Place your signature 16 px (and its 8) under the tiles');
    near(r.preview.top - r.placeHeading.bottom, 16, 0.5, 'the page 16 px under it');
    near(r.hint.top - r.preview.bottom, 8, 0.5, 'and its hint 8 px under the page');
    near(r.preview.height, 440, 0.5, 'The page is 440 px tall at most');
    near(r.name.top - r.section.bottom, 16, 0.5, 'The File name field is 16 px under the block');
    const tiles = await page.evaluate(() => [...document.querySelectorAll('.sign-strip-page')].map((e) => e.getBoundingClientRect()));
    check(tiles.length === 4 && tiles.every((b) => Math.abs(b.width - 72) <= 0.5), `Four tiles, each 72 px wide: ${tiles.map((b) => b.width)}`);
    near(tiles[1].left - tiles[0].right, 8, 0.5, 'and 8 px apart');

    // The chosen tile (the last page: a signature usually goes at the end) is lilac with a 2 px edge
    // in primary and its number in primary; the others are the sheet's colour with the tile's 1 px
    // hairline edge.
    const lilac = await tokenColour(page, '--u-lilac', 'backgroundColor');
    const hairline = await tokenColour(page, '--u-hairline', 'color');
    const tileLook = await page.evaluate(() => [...document.querySelectorAll('.sign-strip-page')].map((e) => ({
      chosen: e.getAttribute('aria-checked') === 'true',
      background: getComputedStyle(e).backgroundColor,
      edge: getComputedStyle(e, '::after').boxShadow,
      number: getComputedStyle(e.querySelector('.sign-strip-number')).color,
    })));
    const last = tileLook.length - 1;
    check(tileLook.filter((t) => t.chosen).length === 1 && tileLook[last].chosen, 'The last page is the one tile chosen');
    check(tileLook[last].background === lilac, `The chosen tile is lilac (${tileLook[last].background}, not ${lilac})`);
    check(tileLook[last].edge === `${primary} 0px 0px 0px 2px inset`, `with a 2 px edge in primary (${tileLook[last].edge})`);
    check(tileLook[last].number === primary, `and its number in primary (${tileLook[last].number})`);
    for (const [i, t] of tileLook.entries()) {
      if (i === last) continue;
      check(t.background !== lilac, `Tile ${i + 1} is not lilac (${t.background})`);
      check(t.edge === `${hairline} 0px 0px 0px 1px inset`, `and has the 1 px hairline edge (${t.edge})`);
      check(t.number !== primary, `and its number is not in primary (${t.number})`);
    }

    // The Size and arrows sheet, 16 px under the page's hint (the column's gap): "Size" beside its
    // slider in 16 x 4 px, a hairline across, and the four arrows centred, 4 px above and below.
    const sheetRects = await rects({
      controls: '.sign-controls', size: '.sign-size', label: '.sign-size .ui-slider-label', control: '.sign-size .ui-slider-control',
      divider: '.sign-controls .ui-divider', nudges: '.sign-nudges',
    });
    for (const [name, rect] of Object.entries(sheetRects)) check(rect && rect.width > 0 && rect.height > 0, `The sheet has its ${name}`);
    const { controls, size: sizeBox, label, control, divider: line, nudges } = sheetRects;
    near(controls.top - r.hint.bottom, 16, 0.5, 'The Size and arrows sheet is 16 px under the hint');
    near(controls.width, 380, 0.5, 'and as wide as the column');
    near(sizeBox.left - controls.left, 16, 0.5, '"Size" is 16 px in from the sheet (whose edge takes no room)');
    near(controls.right - sizeBox.right, 16, 0.5, 'and the slider 16 px short of the other side');
    near(sizeBox.top - controls.top, 4, 0.5, 'The row is 4 px under the sheet\'s top (whose edge takes no room)');
    near(line.top - sizeBox.bottom, 4, 0.5, 'and 4 px above the hairline');
    near(sizeBox.height, 48, 0.5, 'the slider is 48 px tall');
    near(control.left - label.right, 16, 0.5, 'The slider is 16 px after "Size"');
    near(line.height, 1, 0.01, 'The hairline is 1 px thick');
    near(line.left - controls.left, 0, 0.5, 'and goes from edge to edge of the sheet');
    near(controls.right - line.right, 0, 0.5, 'to the other side');
    const lineColour = await page.evaluate(() => getComputedStyle(document.querySelector('.sign-controls .ui-divider')).backgroundColor);
    check(lineColour === hairline, `in the hairline colour (${lineColour}, not ${hairline})`);
    const arrows = await page.evaluate(() => [...document.querySelectorAll('.sign-nudges button')].map((e) => {
      const b = e.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
    }));
    check(arrows.length === 4 && arrows.every((b) => Math.abs(b.width - 48) <= 0.5 && Math.abs(b.height - 48) <= 0.5), `Four arrows, 48 px each: ${arrows.map((b) => `${b.width}x${b.height}`)}`);
    near(nudges.top - line.bottom, 0, 0.5, 'The arrows are under the hairline');
    near(arrows[0].top - nudges.top, 4, 0.5, 'and 4 px under it');
    near(nudges.bottom - arrows[0].bottom, 4, 0.5, 'and 4 px above the sheet\'s foot');
    near(controls.bottom - nudges.bottom, 0, 0.5, '(the sheet\'s edge takes no room)');
    near((arrows[0].left + arrows[3].right) / 2, (nudges.left + nudges.right) / 2, 0.5, 'The four arrows are centred');
    for (let i = 1; i < 4; i++) near(arrows[i].left - arrows[i - 1].right, 0, 0.5, `and arrow ${i + 1} touches the one before`);

    // The dashed frame round the signature: 4 px out of its ink, 1.5 px in the paper ink, dashes of
    // 6 and gaps of 4. Its figures, then its pixels along the top edge (a column dark where the
    // darkest of the three rows round the edge is).
    await centrePreview(page);
    const frame = await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      const b = (e) => { const x = e.getBoundingClientRect(); return { left: x.left, right: x.right, top: x.top, bottom: x.bottom, width: x.width, height: x.height }; };
      const svgEl = q('.sign-mark-frame');
      const rect = svgEl.querySelector('rect');
      const st = getComputedStyle(rect);
      const sv = getComputedStyle(svgEl);
      return {
        frame: b(svgEl), ink: b(q('.sign-mark-ink')), mark: b(q('.sign-mark')),
        dash: st.strokeDasharray, width: st.strokeWidth, stroke: st.stroke, fill: st.fill,
        shown: sv.display !== 'none' && sv.visibility === 'visible' && sv.opacity === '1',
        rectWidth: parseFloat(rect.getAttribute('width')), rectHeight: parseFloat(rect.getAttribute('height')),
      };
    });
    const paperInk = await tokenColour(page, '--u-paper-ink', 'color');
    check(frame.shown && frame.frame.width > 0, 'The dashed frame is there');
    near(frame.ink.left - frame.frame.left, 4, 0.5, 'The frame is 4 px out of the signature\'s ink on the left');
    near(frame.frame.right - frame.ink.right, 4, 0.5, 'on the right');
    near(frame.ink.top - frame.frame.top, 4, 0.5, 'above');
    near(frame.frame.bottom - frame.ink.bottom, 4, 0.5, 'and below');
    near(frame.rectWidth + 1.5, frame.frame.width, 0.5, 'its line is drawn right round that box (wide)');
    near(frame.rectHeight + 1.5, frame.frame.height, 0.5, 'and (tall)');
    check(frame.dash === '6px, 4px', `Its dashes are 6 and its gaps 4 (${frame.dash})`);
    check(frame.width === '1.5px', `its line 1.5 px thick (${frame.width})`);
    check(frame.stroke === paperInk && frame.fill === 'none', `in the paper ink, unfilled (${frame.stroke}, ${frame.fill})`);
    const top = Math.floor(frame.frame.top);
    const png = await page.screenshot({ clip: { x: Math.floor(frame.frame.left), y: top - 1, width: Math.ceil(frame.frame.width) + 1, height: 3 } });
    const dark = await page.evaluate(async (data) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const columns = [];
      for (let x = 0; x < canvas.width; x++) {
        let least = 255;
        for (let y = 0; y < canvas.height; y++) {
          const i = (y * canvas.width + x) * 4;
          least = Math.min(least, 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
        }
        columns.push(least < 140);
      }
      return columns;
    }, png.toString('base64'));
    // Along the straight part of the edge, without the corners: runs of dark and of light.
    const edge = dark.slice(3, dark.length - 4);
    const runs = [];
    for (const on of edge) {
      if (runs.length && runs[runs.length - 1].on === on) runs[runs.length - 1].length++;
      else runs.push({ on, length: 1 });
    }
    const whole = runs.slice(1, -1);
    const mean = (list) => list.reduce((s, x) => s + x.length, 0) / Math.max(1, list.length);
    const dashes = whole.filter((x) => x.on);
    const gaps = whole.filter((x) => !x.on);
    check(dashes.length >= Math.floor(edge.length / 10) - 2 && dashes.length <= Math.ceil(edge.length / 10) + 1, `The top edge is dashed: ${dashes.length} dashes along ${edge.length} px`);
    check(dashes.length > 0 && mean(dashes) >= 4.5 && mean(dashes) <= 6.5, `each about 6 px long (${mean(dashes).toFixed(1)})`);
    check(gaps.length > 0 && mean(gaps) >= 3.5 && mean(gaps) <= 5.5, `with gaps of about 4 px (${mean(gaps).toFixed(1)})`);
  }, { viewport: { width: 412, height: 915 }, mobile: false });
}

/** The colour a token comes to, as the browser writes it: `property` is a style property such as 'color' or 'backgroundColor'. */
function tokenColour(page, token, property) {
  return page.evaluate(([name, prop]) => {
    const probe = document.createElement('i');
    probe.style[prop] = `var(${name})`;
    document.body.append(probe);
    const value = getComputedStyle(probe)[prop];
    probe.remove();
    return value;
  }, [token, property]);
}

/** The browser's Back and Forward over the result step; leaving while a password is asked for. */
async function backTests(browser = 'chromium') {
  const source = await mixedPages();
  await withPage(async (page, url) => {
    await openTool(page, url);
    await pickPdf(page, 'Back.pdf', source, { drop: browser === 'firefox' });
    await page.click('.sign-card--draw');
    const box = await padBox(page);
    await mouseStroke(page, box, wavePoints());
    await page.click('.sign-pad-done');
    await page.waitForSelector('.sign-preview-page canvas');
    await page.click('.sign-run');
    await page.waitForSelector('.ui-result');
    check(await page.evaluate(() => history.state?.step) === 'result', 'The result is a step in the history');
    await page.goBack();
    await page.waitForSelector('.sign-card--change');
    check(await page.locator('.ui-result').count() === 0, "The browser's Back leaves the result");
    check(await page.evaluate(() => location.hash) === '#/tool/sign', 'Still on Sign PDF');
    check(await page.textContent('.ui-file-name') === 'Back.pdf', 'The PDF is kept');
    await page.goForward();
    await page.waitForSelector('.ui-result');
    check(true, 'Forward shows the result again');
    await page.click('.ui-result .ui-topbar-nav');
    await page.waitForSelector('.sign-card--change');
    check(await page.evaluate(() => history.state?.step ?? null) === null, "Back to editing takes the result's step back");
    // A locked PDF handed over from Home: the browser's Back while its password is asked for
    // closes the dialog with the screen.
    await page.evaluate(async () => (await import('./js/core/router.js')).navigate('/'));
    await page.waitForSelector('.screen[data-route="home"]:not([aria-busy])');
    await page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const { navigate } = await import('./js/core/router.js');
      await navigate('/tool/sign', { files: [{ name: 'Locked.pdf', type: 'application/pdf', size: bytes.length, lastModified: 0, bytes }] });
    }, b64(await fixture('flatten-locked.pdf')));
    await page.waitForSelector('dialog[open] .ui-password input');
    // As Android's Back, the first Back closes the dialog (the router does that now) and the next
    // leaves; either way no dialog stays behind.
    await page.goBack();
    await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 5000 });
    if (await page.evaluate(() => location.hash) === '#/tool/sign') await page.goBack();
    await page.waitForSelector('.screen[data-route="home"]:not([aria-busy])');
    await page.waitForTimeout(300);
    check(await page.locator('.screen[data-tool="sign"]').count() === 0 && !(await page.$('dialog[open]')), `${browser}: the password dialog went with the screen`);
  }, { browser, viewport: { width: 412, height: 860 } });
}

/** Firefox and WebKit: draw with the mouse, sign, read back. */
async function otherBrowsers() {
  const source = await mixedPages({ caption: false });
  for (const browser of ['firefox', 'webkit']) {
    await withPage(async (page, url) => {
      await openTool(page, url);
      await pickPdf(page, 'Other.pdf', source, { drop: browser === 'firefox' });
      await page.click('.sign-card--draw');
      const box = await padBox(page);
      await mouseStroke(page, box, wavePoints());
      await page.click('.sign-pad-done');
      await page.waitForSelector('.sign-preview-page canvas');
      await page.click('.sign-strip-page[aria-label="Page 2"]');
      await page.waitForTimeout(300);
      await centrePreview(page);
      const pv = await page.locator('.sign-preview').boundingBox();
      await page.mouse.click(pv.x + pv.width * 0.4, pv.y + pv.height * 0.4);
      const shown = await previewPlace(page);
      await page.click('.sign-run');
      const out = await resultBytes(page);
      const ink = await inkShares(page, url, out.bytes, 1, 'black');
      check(ink.images === 1, `${browser}: signed`);
      samePlace(ink, shown, `${browser}: where the preview showed it`, 0.015);
      await noSideScroll(page, browser);
    }, { browser, viewport: { width: 412, height: 860 }, mobile: false });
  }
}

// -----------------------------------------------------------------------------------------------

/** A PDF of `pages` A4 pages, each with a line of text: slow enough to sign that leaving mid-way can be tried. */
async function manyPages(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) doc.addPage(A4).drawText(`Page ${i + 1}`, { x: 60, y: 760, size: 14, font });
  return doc.save({ useObjectStreams: false });
}

// Review fixes: the screen is let go once left, one PDF's problem without its name, the size slider
// in whole percents, the move buttons keep the focus at the edge, the focus after a cancelled
// password, and leaving while signing closes the progress dialog at once.
async function reviewTests() {
  const bytes = await mixedPages();
  await withPage(async (page, url, context) => {
    await openTool(page, url);
    check((await page.locator('main[data-main]').count()) === 1, 'one main landmark');
    // One PDF that can't be opened: the reason alone, as the app says it.
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new TextEncoder().encode('not a PDF')], 'text.pdf', { type: 'application/pdf' }));
      const target = document.querySelector('.sign-page .ui-empty');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => [...document.querySelectorAll('.ui-snackbar-text')].some((e) => e.textContent === "Couldn't open that PDF. It may be damaged or unsupported."), null, { timeout: 10000 });
    check(true, 'one bad PDF is told about without its name');

    // A password asked for and cancelled: the focus is back on Choose PDF.
    const locked = await (async () => {
      const doc = await PDFDocument.load(bytes);
      await doc.encrypt({ userPassword: 'pw', ownerPassword: 'owner' });
      return doc.save({ useObjectStreams: false });
    })();
    const chooser = await chooserFromKeyboard(page, '.sign-page .ui-empty');
    await chooser.setFiles({ name: 'locked.pdf', mimeType: 'application/pdf', buffer: Buffer.from(locked) });
    await page.locator('dialog[open] input[type="password"]').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await page.waitForTimeout(200);
    check(await page.evaluate(() => document.activeElement?.classList.contains('ui-empty')), 'the password cancelled, the focus is on Choose PDF');

    // The size slider: one percent per arrow key, as it is read out.
    await pickPdf(page, 'in.pdf', bytes);
    await page.click('.sign-card--draw');
    const box = await padBox(page);
    await mouseStroke(page, box, wavePoints());
    await page.click('.sign-pad-done');
    await page.waitForSelector('.sign-size input');
    const size = page.locator('.sign-size input');
    await size.focus();
    await page.keyboard.press('Home');
    const w0 = (await previewPlace(page)).width;
    await page.keyboard.press('ArrowRight');
    check(await size.getAttribute('aria-valuetext') === '1%', `one arrow key is 1% (${await size.getAttribute('aria-valuetext')})`);
    check((await previewPlace(page)).width > w0, 'and the signature grows');

    // Pressed up to the top edge with the keyboard, Up keeps the focus.
    const up = page.locator('[aria-label="Move signature up"]');
    await up.focus();
    for (let i = 0; i < 80 && (await up.getAttribute('aria-disabled')) !== 'true'; i++) await page.keyboard.press('Enter');
    check((await up.getAttribute('aria-disabled')) === 'true', 'Up is off against the top edge');
    check(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Move signature up'), 'and keeps the focus');

  }, { viewport: { width: 412, height: 915 }, mobile: false });

  // Left for Home, the screen and its PDF can be let go. Waited for with locators only: an
  // ElementHandle (page.waitForSelector) would hold the screen itself.
  await withPage(async (page, url, context) => {
    await page.goto(url + 'app/#/tool/sign');
    await page.locator('.screen[data-tool="sign"]:not([aria-busy]) .ui-empty').waitFor();
    await page.evaluate((data) => {
      const b = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([b], 'in.pdf', { type: 'application/pdf' }));
      const target = document.querySelector('.sign-page .ui-empty');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, b64(bytes));
    await page.locator('.sign-signature').waitFor();
    await page.evaluate(() => { window.__signScreen = new WeakRef(document.querySelector('.screen[data-tool="sign"]')); });
    await page.evaluate(async () => (await import('./js/core/router.js')).navigate('/'));
    await page.locator('.screen[data-route="home"]:not([aria-busy])').waitFor();
    const cdp = await context.newCDPSession(page);
    let gone = false;
    for (let i = 0; i < 5 && !gone; i++) {
      await cdp.send('HeapProfiler.collectGarbage');
      await page.waitForTimeout(200);
      gone = await page.evaluate(() => window.__signScreen.deref() === undefined);
    }
    check(gone, 'the Sign screen is let go once left');
  }, { viewport: { width: 412, height: 915 }, mobile: false });

  // On a large monitor the main button is centred in the action bar, 480 px wide (the app's
  // ActionBar; the kit no longer lines it up with the column), before and after the preview shows.
  await withPage(async (page, url) => {
    await openTool(page, url);
    await pickPdf(page, 'in.pdf', bytes);
    const edges = () => page.evaluate(() => {
      const b = document.querySelector('.sign-run').getBoundingClientRect();
      const bar = document.querySelector('.sign-run').closest('.ui-bottombar').getBoundingClientRect();
      return { button: (b.left + b.right) / 2, column: (bar.left + bar.right) / 2, width: b.width };
    });
    let r = await edges();
    near(r.button, r.column, 1, 'Sign PDF is centred in the action bar');
    near(r.width, 480, 1, 'and 480 px wide');
    await page.click('.sign-card--draw');
    const box = await padBox(page);
    await mouseStroke(page, box, wavePoints());
    await page.click('.sign-pad-done');
    await page.waitForSelector('.sign-size input');
    r = await edges();
    near(r.button, r.column, 1, 'and still once the preview shows');
  }, { viewport: { width: 1920, height: 1000 } });

  // Leaving while a large PDF is signed: the progress dialog goes with the screen.
  const big = await manyPages(2500);
  await withPage(async (page, url) => {
    await openTool(page, url);
    await pickPdf(page, 'big.pdf', big);
    await page.click('.sign-card--draw');
    const box = await padBox(page);
    await mouseStroke(page, box, wavePoints());
    await page.click('.sign-pad-done');
    await page.waitForSelector('.sign-size input');
    await page.click('.sign-run');
    await page.waitForSelector('dialog.ui-dialog--progress[open]');
    await page.goBack().catch(() => {});
    // The router asks first while the PDF is being made: Discard.
    await page.locator('dialog[open]').getByRole('button', { name: 'Discard' }).click({ timeout: 5000 }).catch(() => {});
    const t0 = Date.now();
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 5000 });
    check(Date.now() - t0 < 1000, `the progress dialog went with the screen (${Date.now() - t0} ms)`);
  }, { viewport: { width: 412, height: 915 }, mobile: false });
}

// -----------------------------------------------------------------------------------------------
// "Keep my signature in this browser" (core/kept-signature.js; SavedSignatureDeviceTest.kt and the
// security decisions S1 to S9, L7 to L9, WP8 and WL6).

const KEY = 'usugami.signature';
const STORED = { version: 1, ink: 'blue', strokes: [[111.5, 222.25, 333.75, 244.5, 555, 266]] };
const FAILED = "Couldn't keep your signature in this browser. You can still use it now.";

const stored = (page) => page.evaluate((k) => localStorage.getItem(k), KEY);
const keepSetting = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('usugami.settings'))['sign.keep'] ?? null);
const inUse = (page) => page.evaluate(async () => (await import('./js/tools/sign/index.js')).keptSignature());
const keepSwitch = (page) => page.locator('.sign-keep [role="switch"]');
const switchOn = async (page) => (await keepSwitch(page).getAttribute('aria-checked')) === 'true';

/** Puts the switch and the stored value in storage (null: none), as an earlier visit left them. */
const leave = (page, keep, value) => page.evaluate(([k, keep, value]) => {
  let s;
  try { s = JSON.parse(localStorage.getItem('usugami.settings')) ?? {}; } catch { s = { language: 'en' }; }
  if (keep === null) delete s['sign.keep'];
  else s['sign.keep'] = keep;
  localStorage.setItem('usugami.settings', JSON.stringify(s));
  if (value === null) localStorage.removeItem(k);
  else localStorage.setItem(k, value);
}, [KEY, keep, value]);

async function openApp(page, url, hash = '') {
  await page.goto(url + 'app/' + hash);
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
}

async function reload(page) {
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  await page.waitForSelector('#app > .screen:not([aria-busy])');
}

/** Draws a wave on the pad and presses Done. */
async function drawOnPad(page, { blue = false, y = 0.45 } = {}) {
  await page.click('.sign-card');
  const box = await padBox(page);
  if (blue) await page.click('.sign-swatch >> nth=1');
  await mouseStroke(page, box, wavePoints(24, y));
  await page.click('.sign-pad-done');
  await page.waitForSelector('.sign-pad-dialog', { state: 'detached' });
  await page.waitForSelector('.sign-card--change');
}

const snack = (page, text) => page.waitForFunction((t) => [...document.querySelectorAll('.ui-snackbar-text')].some((e) => e.textContent === t), text, { timeout: 8000 });

/** Everything this site holds that a later visit, or another of its pages, could read. */
const holdings = (page) => page.evaluate(async () => {
  const text = async (v) => {
    if (v instanceof Blob) return v.text();
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return new TextDecoder('latin1').decode(v);
    if (v && typeof v === 'object') {
      const parts = [];
      for (const [k, x] of Object.entries(v)) parts.push(JSON.stringify(k) + ':' + await text(x));
      return '{' + parts.join(',') + '}';
    }
    return JSON.stringify(v) ?? '';
  };
  const out = [location.href, JSON.stringify(history.state), JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.cookie, window.name];
  const request = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  for (const { name } of await indexedDB.databases()) {
    const db = await request(indexedDB.open(name));
    for (const store of db.objectStoreNames) {
      out.push(await text(await request(db.transaction(store).objectStore(store).getAll())));
    }
    db.close();
  }
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const r of await cache.keys()) out.push(r.url, await (await cache.match(r)).text());
  }
  return out.join('\n');
});

/** What would give a signature away in a text: the stored form's words, or its first point. */
const traces = (signature) => ['"strokes"', String(signature.strokes[0][0]), String(signature.strokes[0][1])]
  // Whole numbers are too common to search for.
  .filter((t, i) => i === 0 || t.includes('.'));

async function savedTests() {
  const source = await mixedPages();
  // Off by default; nothing of a signature anywhere until the switch is on.
  await withPage(async (page, url) => {
    const said = [];
    page.on('console', (m) => said.push(m.text()));
    await openTool(page, url);
    await pickPdf(page, 'Contract.pdf', source);
    check(!(await switchOn(page)), 'the switch is off at first');
    check(await page.getByRole('switch', { name: 'Keep my signature in this browser' }).count() === 1, 'a switch, named by its label');
    const detail = await keepSwitch(page).evaluate((e) => document.getElementById(e.getAttribute('aria-describedby'))?.textContent);
    check(detail === 'It is kept in this browser, on this device only. Anyone who uses this browser profile can use it. Turning this off deletes it.', `described by the line under it: ${detail}`);
    check(await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      return q('.sign-note').nextElementSibling === q('.sign-keep') && q('.sign-keep').nextElementSibling === q('.sign-placement');
    }), 'between the note and the page choice');
    // Turned on and off again with nothing drawn: nothing stored.
    await keepSwitch(page).focus();
    await page.keyboard.press('Space');
    check(await switchOn(page) && await keepSetting(page) === true && await stored(page) === null, 'on by Space, with nothing to store');
    await page.keyboard.press('Enter');
    check(!(await switchOn(page)) && await keepSetting(page) === false, 'off by Enter');
    await drawOnPad(page);
    const mine = await inUse(page);
    await page.click('.sign-run');
    await page.waitForSelector('.ui-result');
    await page.locator('.ui-result').getByRole('button', { name: /Save|Download/ }).first().click();
    await page.waitForTimeout(600);
    let all = await holdings(page);
    check(await stored(page) === null && traces(mine).every((t) => !all.includes(t)), 'switch off: the drawing is nowhere, signed and saved or not');

    // On with one in use: stored at once, as it is, under one key and nowhere else.
    await page.goBack();
    await page.waitForSelector('.sign-keep');
    await keepSwitch(page).click();
    const value = JSON.parse(await stored(page));
    check(JSON.stringify(value) === JSON.stringify({ version: 1, ink: 'black', strokes: mine.strokes }), 'the one in use is stored when the switch goes on');
    check(Object.keys(value).join() === 'version,ink,strokes', 'version, ink and strokes, no more');
    all = await holdings(page);
    // As often as in the stored text itself (its JSON again, inside localStorage's): one copy.
    for (const t of traces(mine).slice(1)) check(all.split(t).length === (await stored(page)).split(t).length, `only one copy of ${t}`);
    check(all.split('\\"strokes\\"').length === 2 && !all.includes('"strokes":'), 'one stored signature');
    check(await page.evaluate((k) => Object.keys(localStorage).filter((x) => x !== k).every((x) => !localStorage.getItem(x).includes('strokes')), KEY), 'not in the settings or any other key');
    check(await keepSetting(page) === true, 'the switch is one of the settings');

    // Done replaces it; closing the pad does not.
    const first = await stored(page);
    await page.click('.sign-card');
    await mouseStroke(page, await padBox(page), wavePoints(12, 0.7));
    await page.click('.sign-pad-dialog .ui-topbar-nav');
    await page.waitForSelector('.sign-pad-dialog', { state: 'detached' });
    check(await stored(page) === first, 'a pad closed stores nothing');
    await page.click('.sign-card');
    await page.click('.sign-pad-clear');
    await mouseStroke(page, await padBox(page), wavePoints(12, 0.6));
    await page.click('.sign-swatch >> nth=1');
    check(await stored(page) === first, 'nothing is stored while drawing');
    await page.click('.sign-pad-done');
    await page.waitForSelector('.sign-pad-dialog', { state: 'detached' });
    const second = await stored(page);
    check(second !== first && JSON.parse(second).ink === 'blue', 'Done replaces the stored one');

    // There next time, in its ink.
    await reload(page);
    await pickPdf(page, 'Again.pdf', source);
    check(await page.locator('.sign-card--change').count() === 1 && await switchOn(page), 'there after a reload');
    check(JSON.stringify(await inUse(page)) === JSON.stringify({ strokes: JSON.parse(second).strokes, ink: 'blue' }), 'the same strokes, in blue');
    await page.waitForSelector('.sign-preview');

    // Off: gone before the click returns, and the drawing stays for the visit.
    const gone = await keepSwitch(page).evaluate((e, k) => { e.click(); return localStorage.getItem(k); }, KEY);
    check(gone === null && await keepSetting(page) === false, 'switch off removes the stored one at once');
    check(await page.locator('.sign-card--change').count() === 1 && await page.locator('.sign-run').isEnabled(), 'the drawing stays in use');
    await reload(page);
    await pickPdf(page, 'Later.pdf', source);
    check(await page.locator('.sign-card--draw').count() === 1, 'and is gone next time');

    // Settings' feedback links and the console never hold it.
    await keepSwitch(page).click();
    await drawOnPad(page);
    const kept = await inUse(page);
    await page.evaluate(() => { location.hash = '#/settings'; });
    await page.waitForSelector('.screen[data-route="settings"]:not([aria-busy])');
    await page.locator('.settings-list button', { hasText: "Tell us what's missing" }).click();
    await page.waitForSelector('.feedback-choices a');
    const links = await page.$$eval('.feedback-choices a', (els) => els.map((a) => a.href + ' ' + decodeURIComponent(a.href)).join(' '));
    for (const t of traces(kept)) check(!links.includes(t) && !said.join(' ').includes(t), `not in a feedback link or the console: ${t}`);
  });

  // The two half-states a page closed between the writes can leave, tidied at start.
  await withPage(async (page, url) => {
    await openApp(page, url);
    const good = JSON.stringify(STORED);
    for (const [keep, what] of [[false, 'switch off'], [null, 'no switch setting'], ['true', 'a switch that isn\'t true']]) {
      await leave(page, keep, good);
      await reload(page);
      check(await stored(page) === null, `${what}: a stored one is removed at start`);
    }
    await page.evaluate(([k, v]) => { localStorage.setItem('usugami.settings', '{broken'); localStorage.setItem(k, v); }, [KEY, good]);
    await reload(page);
    check(await stored(page) === null, 'damaged settings: a stored one is removed at start');
    await leave(page, true, null);
    await openTool(page, url);
    await reload(page);
    await pickPdf(page, 'in.pdf', source);
    check(await page.locator('.sign-card--draw').count() === 1 && await switchOn(page), 'switch on with nothing stored: Draw your signature, the switch on');
    // Turning on a switch that was off never brings back a copy left behind.
    await leave(page, false, null);
    await reload(page);
    await pickPdf(page, 'in.pdf', source);
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, good]);
    await keepSwitch(page).click();
    check(await stored(page) === null, 'a copy left with the switch off goes as the switch goes on');
  });

  // Anything that isn't exactly a signature is deleted, quietly.
  await withPage(async (page, url) => {
    await openApp(page, url);
    const v = (over) => JSON.stringify({ ...STORED, ...over });
    const points = (n) => Array.from({ length: n * 2 }, () => 1);
    const bad = {
      'not JSON': '{"version":1,',
      null: 'null',
      'a number': '7',
      'an array': '[1,2]',
      'an extra key': v({ name: 'x' }),
      'a key missing': JSON.stringify({ version: 1, ink: 'black' }),
      'an unknown version': v({ version: 2 }),
      'a version as text': v({ version: '1' }),
      'an unknown ink': v({ ink: 'red' }),
      'an inherited name as ink': v({ ink: 'toString' }),
      'no strokes': v({ strokes: [] }),
      'strokes not a list': v({ strokes: {} }),
      'an empty stroke': v({ strokes: [[1, 2], []] }),
      'an odd count': v({ strokes: [[1, 2, 3]] }),
      'a NaN written as null': v({ strokes: [[NaN, 2]] }),
      'a number as text': v({ strokes: [['1', 2]] }),
      'x of 1000.5': v({ strokes: [[1000.5, 2]] }),
      'y of 500.5': v({ strokes: [[1, 500.5]] }),
      'y of -1': v({ strokes: [[1, -1]] }),
      infinity: '{"version":1,"ink":"black","strokes":[[1e999,2]]}',
      '5,001 points': v({ strokes: [points(5000), [1, 2]] }),
      '500,000 characters': v({ strokes: [points(5000)] }) + ' '.repeat(500000),
      'a __proto__ key': '{"__proto__":{"polluted":1},"version":1,"ink":"black","strokes":[[1,2]]}',
      '__proto__ alone': '{"__proto__":{"version":1,"ink":"black","strokes":[[1,2]]}}',
      'constructor keys': '{"constructor":{"prototype":{"polluted":1}},"version":1,"ink":"black","strokes":[[1,2]]}',
    };
    for (const [what, value] of Object.entries(bad)) {
      await leave(page, true, value);
      await reload(page);
      check(await stored(page) === null, `${what}: deleted`);
      check(await page.evaluate(() => Object.prototype.polluted === undefined && ({}).version === undefined), `${what}: Object.prototype untouched`);
    }
    // Also when it turns up while the app is open; and text over the bound is never parsed.
    const read = await page.evaluate(async ([k, long]) => {
      const m = await import('./js/core/kept-signature.js');
      const parse = JSON.parse;
      let longest = 0;
      JSON.parse = (t, ...r) => { longest = Math.max(longest, String(t).length); return parse(t, ...r); };
      localStorage.setItem(k, long);
      const has = m.hasStoredSignature();
      JSON.parse = parse;
      return { has, longest, left: localStorage.getItem(k) };
    }, [KEY, bad['500,000 characters']]);
    check(!read.has && read.left === null && read.longest < 400000, `500,000 characters are not parsed (${read.longest})`);
    await leave(page, true, null);
    await reload(page);
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, bad['an unknown ink']]);
    await page.evaluate(() => { location.hash = '#/tool/sign'; });
    await page.waitForSelector('.screen[data-tool="sign"]:not([aria-busy])');
    await pickPdf(page, 'in.pdf', source);
    check(await page.locator('.sign-card--draw').count() === 1 && await switchOn(page) && await stored(page) === null, 'Sign PDF asks to draw, the switch stays on');

    // The limits are engine/signature.js's: its largest signature is read back, one more is not.
    const { INKS, MAX_POINTS, PAD_WIDTH, PAD_HEIGHT } = S;
    const limit = [
      ...Object.keys(INKS).map((ink) => [v({ ink }), true]),
      [v({ strokes: [points(MAX_POINTS)] }), true],
      [v({ strokes: Array.from({ length: MAX_POINTS }, () => [1, 2]) }), true],
      [v({ strokes: [points(MAX_POINTS + 1)] }), false],
      [v({ strokes: [[PAD_WIDTH, PAD_HEIGHT, 0, 0]] }), true],
      [v({ strokes: [[PAD_WIDTH + 0.001, 0]] }), false],
      [v({ strokes: [[0, PAD_HEIGHT + 0.001]] }), false],
    ];
    for (const [i, [value, good]] of limit.entries()) {
      await leave(page, true, value);
      await reload(page);
      check((await stored(page) === value) === good, `limit case ${i}: ${good ? 'kept' : 'deleted'}`);
    }
  });

  // Storing fails: the copy before goes too, the person is told, the drawing stays usable.
  for (const [what, only] of [['storage full', KEY], ['storage that takes nothing', null]]) {
    await withPage(async (page, url) => {
      await openTool(page, url);
      await pickPdf(page, 'in.pdf', source);
      await keepSwitch(page).click();
      await drawOnPad(page);
      check(await stored(page) !== null, `${what}: stored to begin with`);
      await page.evaluate((only) => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (only === null || k === only) throw new DOMException('full', 'QuotaExceededError');
          return set.call(this, k, v);
        };
      }, only);
      await drawOnPad(page, { y: 0.6 });
      await snack(page, FAILED);
      check(await stored(page) === null, `${what}: the copy stored before is removed`);
      check(await switchOn(page), `${what}: the switch stays on`);
      check(await page.locator('.sign-run').isEnabled(), `${what}: the drawing stays in use`);
      const failed = await page.evaluate(async () => {
        const m = await import('./js/core/kept-signature.js');
        return [m.setSignatureInUse(m.signatureInUse(), { confirmed: true }), m.setKeepSignature(true)];
      });
      check(failed.every((ok) => ok === false), `${what}: failure is reported (${failed})`);
      await page.click('.sign-run');
      await page.waitForSelector('.ui-result');
    });
  }

  // Full just as the switch goes off: the choice is saved once the copy has made room.
  await withPage(async (page, url) => {
    await openTool(page, url);
    await pickPdf(page, 'in.pdf', source);
    await keepSwitch(page).click();
    await drawOnPad(page);
    await page.evaluate((k) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, v) {
        if (key === 'usugami.settings' && this.getItem(k) !== null) throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, key, v);
      };
    }, KEY);
    await keepSwitch(page).click();
    check(await stored(page) === null && await keepSetting(page) === false, 'full: the copy and then the choice');
  });

  // Storage blocked altogether: the app works, and says it couldn't keep it.
  await withPage(async (page, url, context) => {
    await context.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });
    });
    await openTool(page, url);
    await pickPdf(page, 'in.pdf', source);
    await keepSwitch(page).click();
    await drawOnPad(page);
    await snack(page, FAILED);
    check(await switchOn(page) && await page.locator('.sign-run').isEnabled(), 'blocked: the switch on, the drawing usable');
  });

  // Right to left: the switch is at the left, its words at the right.
  await withPage(async (page, url) => {
    await openApp(page, url);
    await page.evaluate(() => localStorage.setItem('usugami.settings', JSON.stringify({ language: 'ar' })));
    await page.goto(url + 'app/#/tool/sign');
    await reload(page);
    await pickPdf(page, 'in.pdf', source);
    const at = await page.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      return { sw: box('.sign-keep [role="switch"]'), words: box('.sign-keep .ui-switch-label'), dir: document.documentElement.dir };
    });
    check(at.dir === 'rtl' && at.sw.right <= at.words.left + 1, 'the switch row mirrors right to left');
    await shot(page, 'phone-keep-rtl');
  });

  // Two tabs (WL6).
  await withPage(async (a, url, context) => {
    const b = await context.newPage();
    const problems = [];
    b.on('pageerror', (e) => problems.push(e.message));
    b.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    const both = async () => {
      await leave(a, false, null);
      await openTool(a, url);
      await reload(a);
      await pickPdf(a, 'a.pdf', source);
      await keepSwitch(a).click();
      await drawOnPad(a);
      await openTool(b, url);
      await reload(b);
      await pickPdf(b, 'b.pdf', source);
      await b.waitForSelector('.sign-preview');
    };
    await openTool(a, url);

    // (a) The switch off in A: A keeps its drawing, B forgets its own.
    await both();
    const mine = await inUse(a);
    await keepSwitch(b).focus();
    await keepSwitch(a).click();
    await b.waitForSelector('.sign-card--draw');
    check(JSON.stringify(await inUse(a)) === JSON.stringify(mine) && await a.locator('.sign-card--change').count() === 1, '(a) A keeps its drawing');
    check(await inUse(b) === null && !(await switchOn(b)), '(a) B forgets it, its switch off');
    check(await b.locator('.sign-mark, .sign-preview, .sign-card-svg').count() === 0 && await b.locator('.sign-run').isDisabled(), '(a) no picture of it stays in B');
    check(await b.evaluate(() => document.activeElement?.getAttribute('role') === 'switch'), '(a) B\'s focus stays where it was');
    // B, hearing of the switch, removes nothing itself: where B still sees the copy A is removing,
    // its removal would reach A as a deletion and take the drawing A keeps.
    await both();
    await b.evaluate(() => {
      const remove = Storage.prototype.removeItem;
      window.__removed = [];
      Storage.prototype.removeItem = function (key) { window.__removed.push(key); return remove.call(this, key); };
    });
    await keepSwitch(a).click();
    await b.waitForSelector('.sign-card--draw');
    check((await b.evaluate(() => window.__removed)).length === 0, '(a) B removes nothing on hearing the switch went off');

    // (b) Delete saved signature in A's Settings: both forget.
    await both();
    const bSettings = await context.newPage();
    await openApp(bSettings, url, '#/settings');
    const row = (p) => p.locator('.settings-list button', { hasText: 'Delete saved signature' });
    check(await row(bSettings).count() === 1, '(b) B\'s Settings shows the row');
    await row(bSettings).focus();
    await a.evaluate(() => { location.hash = '#/settings'; });
    await a.waitForSelector('.screen[data-route="settings"]:not([aria-busy])');
    await row(a).click();
    await snack(a, 'Saved signature deleted.');
    await row(bSettings).waitFor({ state: 'detached' });
    check(await bSettings.evaluate(() => /Tell us what/.test(document.activeElement?.textContent)), '(b) focus on B\'s row moves to the next');
    await b.waitForSelector('.sign-card--draw');
    check(await inUse(a) === null && await inUse(b) === null, '(b) both forget');
    check(await stored(a) === null && await keepSetting(a) === false && !(await switchOn(b)), '(b) the copy gone, both switches off');
    await a.evaluate(() => { location.hash = '#/tool/sign'; });
    await a.waitForSelector('.screen[data-tool="sign"]:not([aria-busy])');
    await pickPdf(a, 'a.pdf', source);
    check(await a.locator('.sign-card--draw').count() === 1 && !(await switchOn(a)), '(b) A asks to draw, its switch off');

    // (c) A new one confirmed in A does not replace B's.
    await both();
    const before = await inUse(b);
    await drawOnPad(a, { blue: true, y: 0.65 });
    await b.waitForTimeout(300);
    check(JSON.stringify(await inUse(b)) === JSON.stringify(before) && await b.locator('.sign-card--change').count() === 1, '(c) B keeps its own');
    check(await switchOn(b) && JSON.parse(await stored(b)).ink === 'blue', '(c) A\'s is the stored one');
    // A store that fails in A takes the copy, not what B holds.
    await a.evaluate((k) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, v) { if (key === k) throw new Error('full'); return set.call(this, key, v); };
    }, KEY);
    await drawOnPad(a, { y: 0.3 });
    await b.waitForTimeout(300);
    check(await stored(b) === null && JSON.stringify(await inUse(b)) === JSON.stringify(before), 'a failed store elsewhere leaves B\'s in use');
    // Then off in A, with nothing stored to remove: B forgets the one that was stored.
    await keepSwitch(a).click();
    await b.waitForSelector('.sign-card--draw');
    check(await inUse(b) === null, 'and off in A still takes it');

    // Turned on elsewhere: B's switch follows, and its Settings gains the row.
    await reload(a);
    await pickPdf(a, 'a.pdf', source);
    await keepSwitch(a).click();
    await drawOnPad(a);
    await b.waitForFunction(() => document.querySelector('.sign-keep [role="switch"]').getAttribute('aria-checked') === 'true');
    await row(bSettings).waitFor();
    check(await inUse(b) === null, 'B takes nothing into use by itself');

    // Storage cleared elsewhere.
    await reload(b);
    await pickPdf(b, 'b.pdf', source);
    check(await b.locator('.sign-card--change').count() === 1, 'B opens with the stored one');
    await bSettings.evaluate(() => localStorage.clear());
    await b.waitForSelector('.sign-card--draw');
    check(await inUse(b) === null, 'storage cleared in another tab: forgotten');

    // A page brought back by Back or Forward heard no storage events while it was away.
    await both();
    await b.evaluate((k) => {
      // Written by B itself, so no event tells it.
      const s = JSON.parse(localStorage.getItem('usugami.settings'));
      localStorage.setItem('usugami.settings', JSON.stringify({ ...s, 'sign.keep': false }));
      localStorage.removeItem(k);
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    }, KEY);
    await b.waitForSelector('.sign-card--draw');
    check(await inUse(b) === null && !(await switchOn(b)), 'back from the cache: forgotten, the switch off');
    check(await b.evaluate(() => JSON.parse(localStorage.getItem('usugami.settings'))['sign.keep'] === false), 'and the choice not written back');

    // A store that lands after the switch went off elsewhere (two tabs at once) is removed.
    await both();
    await keepSwitch(a).click();
    await b.waitForSelector('.sign-card--draw');
    await b.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify(STORED)]);
    await a.waitForFunction((k) => localStorage.getItem(k) === null, KEY);
    check(await stored(b) === null, 'a copy written with the switch off is removed by the other tab');

    // The pad open in B, on the signature A deletes: it closes, so Done can't bring it back.
    await both();
    await b.click('.sign-card');
    await padBox(b);
    await keepSwitch(a).click();
    await b.waitForSelector('.sign-pad-dialog', { state: 'detached' });
    await b.waitForSelector('.sign-card--draw');
    await b.waitForFunction(() => document.activeElement?.classList.contains('sign-card'));
    check(await inUse(b) === null, 'the pad on a deleted signature closes, and the focus is on the card');
    // Away for real: B hears none of A's events until it is shown again. Added before the app's
    // own listeners (it takes effect at B's next load), so that it can stop them.
    await b.addInitScript(() => window.addEventListener('storage', (e) => {
      if (window.__away && e.isTrusted) e.stopImmediatePropagation();
    }, true));
    const away = () => b.evaluate(() => { window.__away = true; });
    const back = () => b.evaluate(() => {
      window.__away = false;
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    // `both` reloads B, so the listener is added after it each time.
    const leftB = async () => {
      await both();
      await away();
    };
    const deleteInSettings = async () => {
      await a.evaluate(() => { location.hash = '#/settings'; });
      await a.waitForSelector('.screen[data-route="settings"]:not([aria-busy])');
      await row(a).click();
      await a.evaluate(() => { location.hash = '#/tool/sign'; });
      await a.waitForSelector('.screen[data-tool="sign"]:not([aria-busy])');
      await pickPdf(a, 'a.pdf', source);
      await keepSwitch(a).click();
    };

    // (a) Deleted, the switch on again, nothing stored.
    await leftB();
    await deleteInSettings();
    check(await inUse(b) !== null && await stored(b) === null && await keepSetting(b) === true, '(away a) B heard nothing');
    await back();
    await b.waitForSelector('.sign-card--draw');
    check(await inUse(b) === null && await switchOn(b), '(away a) deleted meanwhile: forgotten');

    // (b) Deleted, the switch on again, another stored.
    await leftB();
    const old = await inUse(b);
    await deleteInSettings();
    await drawOnPad(a, { blue: true, y: 0.65 });
    await back();
    await b.waitForSelector('.sign-card--draw');
    check(await inUse(b) === null, '(away b) the old one is not used');
    await b.evaluate(() => { location.hash = '#/'; });
    await b.waitForSelector('.screen[data-route="home"]:not([aria-busy])');
    await b.evaluate(() => { location.hash = '#/tool/sign'; });
    await b.waitForSelector('.screen[data-tool="sign"]:not([aria-busy])');
    await pickPdf(b, 'b.pdf', source);
    const next = await inUse(b);
    check(next.ink === 'blue' && JSON.stringify(next) !== JSON.stringify(old)
      && JSON.stringify(next.strokes) === JSON.stringify(JSON.parse(await stored(b)).strokes), '(away b) Sign PDF takes the new one');

    // (c) Nothing changed.
    await leftB();
    const same = await inUse(b);
    await back();
    await b.waitForTimeout(200);
    check(JSON.stringify(await inUse(b)) === JSON.stringify(same) && await b.locator('.sign-card--change').count() === 1, '(away c) still in use');

    // With storage that can't be read, nothing proves it is still wanted.
    await b.evaluate(() => {
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function () { throw new DOMException('blocked', 'SecurityError'); };
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      Storage.prototype.getItem = get;
    });
    await b.waitForSelector('.sign-card--draw');
    check(await inUse(b) === null, '(away) storage unreadable: forgotten');

    // (d) One that was never stored stays.
    await leave(a, false, null);
    await reload(a);
    await reload(b);
    await pickPdf(b, 'b.pdf', source);
    await drawOnPad(b);
    const own = await inUse(b);
    await back();
    await b.waitForTimeout(200);
    check(JSON.stringify(await inUse(b)) === JSON.stringify(own), '(away d) never stored: it stays');
    await leave(a, true, JSON.stringify(STORED));
    await back();
    await b.waitForTimeout(200);
    check(JSON.stringify(await inUse(b)) === JSON.stringify(own), '(away d) also with another stored since');
    check(problems.length === 0, `no errors in the second tab: ${problems}`);
  });
}

if (process.argv.includes('--saved')) {
  await savedTests();
  console.log(`saved: all ${checks} checks passed`);
  process.exit(0);
}

if (process.argv.includes('--geometry')) {
  await geometryTests();
  console.log(`geometry: all ${checks} checks passed`);
  process.exit(0);
}

if (process.argv.includes('--review')) {
  await reviewTests();
  console.log(`review: all ${checks} checks passed`);
  process.exit(0);
}

if (process.argv.includes('--other')) {
  await otherBrowsers();
  console.log(`sign (other browsers): all ${checks} checks passed`);
  process.exit(0);
}
if (process.argv.includes('--back')) {
  for (const browser of quick ? ['chromium'] : ['chromium', 'firefox', 'webkit']) await backTests(browser);
  console.log(`sign (Back): all ${checks} checks passed`);
  process.exit(0);
}
layoutTests();
console.log(`layout: ${checks} checks`);
await withPage(async (page, url) => {
  await page.goto(url + 'app/');
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  await engineTests(page, url);
});
console.log(`engine: ${checks} checks`);
await phoneTests();
console.log(`phone: ${checks} checks`);
await desktopTests();
console.log(`desktop: ${checks} checks`);
await geometryTests();
console.log(`geometry: ${checks} checks`);
await backTests();
console.log(`Back: ${checks} checks`);
await lookTests();
console.log(`looks: ${checks} checks`);
await reviewTests();
console.log(`review: ${checks} checks`);
await savedTests();
console.log(`saved: ${checks} checks`);
if (!quick) {
  await otherBrowsers();
  for (const browser of ['firefox', 'webkit']) await backTests(browser);
  console.log(`other browsers: ${checks} checks`);
}
console.log(`sign: all ${checks} checks passed`);
