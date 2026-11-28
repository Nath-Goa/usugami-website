// The ID card's page (engine/images/id-card.js): where a card's sides go (the app's IdCardLayoutTest),
// which images share a page (PageGroupsTest), how many pixels a side keeps (Compressor.scaleFor with
// its detail), and the page itself as the app's IdCardDeviceTest checks it, end to end: PDFs made from
// synthetic card sides, from the app's test images and from the app's screenshots the site carries,
// read back with pdf-lib and pdf.js and rendered. And a card's page among the others in
// buildImagesPdf (IdCardDeviceTest's main case), once build-pdf.js puts a card's sides on one page.
//
//   node tests/id-card.test.mjs              all, in Chromium, then a part in Firefox and WebKit
//   node tests/id-card.test.mjs layout       only the tests whose names contain "layout"
//   BROWSERS=firefox,webkit node tests/id-card.test.mjs   every test in those browsers
import { withPage, fixture } from './harness.mjs';

const filters = process.argv.slice(2);
const tests = [];
const test = (name, fn, { browsers = ['chromium'] } = {}) => tests.push({ name, fn, browsers });
const ALL = { browsers: ['chromium', 'firefox', 'webkit'] };

const b64 = (bytes) => Buffer.from(bytes).toString('base64');

/** The app's screenshots as the site carries them (site/assets/img/screenshots), from the site's root. */
const SCREENSHOTS = ['assets/img/screenshots/home.png', 'assets/img/screenshots/home.webp'];

// ---------------------------------------------------------------------------------------------
// Helpers that run in the page. Defined here as a function so Node checks their syntax; its source
// is evaluated in the page, with the modules under test passed in.

function pageHelpers(m) {
  const assert = (condition, message) => {
    if (!condition) throw new Error('Assertion failed: ' + message);
  };
  const near = (a, b, eps, message) => assert(Math.abs(a - b) <= eps, `${message}: ${a} is not ${b} (±${eps})`);
  const equal = (a, b, message) => assert(Object.is(a, b) || a === b, `${message}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`);
  const mm = (v) => (v * 72) / 25.4;

  /** A seeded random number generator (mulberry32): nextInt(from, until). */
  function random(seed) {
    let s = seed >>> 0;
    const next = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { next, nextInt: (from, until) => from + Math.floor(next() * (until - from)) };
  }

  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  const fromB64 = (s) => {
    const text = atob(s);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  };

  async function jpegOf(c, quality = 0.92) {
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', quality));
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function pngOf(c) {
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function decodeImage(bytes) {
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const c = canvas(bitmap.width, bitmap.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    return g.getImageData(0, 0, c.width, c.height);
  }

  /**
   * A card's side (IdCardDeviceTest.cardSide), `width` x `height` (the app's 1712 x 1080 by default)
   * in `paper`: a photo box, lines of print and a band at the foot, all with a fine grain, so that a
   * copy shrunk for the page is smaller than the picture. `marks` puts a red square at the top-left
   * and a blue one at the bottom-right, to tell which way up it is drawn.
   */
  function cardSide({ paper = [205, 222, 240], seed = 1, width = 1712, height = 1080, marks = false, grain = 14 } = {}) {
    const c = canvas(width, height);
    const g = c.getContext('2d', { willReadFrequently: true });
    const u = width / 1712;
    const v = height / 1080;
    g.fillStyle = `rgb(${paper.join(',')})`;
    g.fillRect(0, 0, width, height);
    g.fillStyle = 'rgb(90,100,120)';
    g.fillRect(80 * u, 160 * v, 440 * u, 560 * v);
    g.fillStyle = 'rgb(40,40,50)';
    for (let line = 0; line < 6; line++) g.fillRect(620 * u, (200 + line * 90) * v, (880 - line * 60) * u, 30 * v);
    g.fillRect(0, 880 * v, width, 120 * v);
    if (marks) {
      g.fillStyle = 'rgb(220,30,30)';
      g.fillRect(40 * u, 40 * v, 200 * u, 200 * v);
      g.fillStyle = 'rgb(30,60,220)';
      g.fillRect(width - 240 * u, height - 240 * v, 200 * u, 200 * v);
    }
    if (grain > 0) {
      const img = g.getImageData(0, 0, width, height);
      const rnd = random(seed);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = rnd.nextInt(-grain, grain + 1);
        img.data[i] += n;
        img.data[i + 1] += n;
        img.data[i + 2] += n;
      }
      g.putImageData(img, 0, 0);
    }
    return c;
  }

  /** `c` turned a quarter anticlockwise: the picture as stored for EXIF orientation 6 to show `c`. */
  function storedForExif6(c) {
    const out = canvas(c.height, c.width);
    const g = out.getContext('2d');
    g.translate(0, out.height);
    g.rotate(-Math.PI / 2);
    g.drawImage(c, 0, 0);
    return out;
  }

  /**
   * A photo of a card lying on a plain, dark desk, as the prompt asks: `width` x `height`, the card
   * `cardWidth` pixels across, ID-1's shape with its rounded corners, turned `angle` degrees.
   * Returns the photo and the card's corners (fractions, clockwise from its top-left).
   */
  async function cardPhoto({ width = 1600, height = 1200, cardWidth = 1150, angle = 4, paper = [214, 226, 238], seed = 3 } = {}) {
    const c = canvas(width, height);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = 'rgb(44,41,40)';
    g.fillRect(0, 0, width, height);
    const ch = (cardWidth * 53.98) / 85.6;
    const r = (angle * Math.PI) / 180;
    g.save();
    g.translate(width / 2, height / 2);
    g.rotate(r);
    g.drawImage(cardSide({ paper, seed, width: Math.round(cardWidth), height: Math.round(ch), grain: 0 }), -cardWidth / 2, -ch / 2, cardWidth, ch);
    // The corners rounded as a card's (3.18 mm): the desk shows there.
    const radius = (cardWidth * 3.18) / 85.6;
    g.fillStyle = 'rgb(44,41,40)';
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const cx = sx * (cardWidth / 2 - radius);
      const cy = sy * (ch / 2 - radius);
      g.beginPath();
      g.moveTo(sx * cardWidth / 2, sy * ch / 2);
      g.lineTo(sx * cardWidth / 2, cy);
      g.arc(cx, cy, radius, sx > 0 ? (sy > 0 ? 0 : -Math.PI / 2) : (sy > 0 ? Math.PI / 2 : Math.PI), sx > 0 ? (sy > 0 ? Math.PI / 2 : 0) : (sy > 0 ? Math.PI : (3 * Math.PI) / 2), sx * sy < 0);
      g.closePath();
      g.fill();
    }
    g.restore();
    const img = g.getImageData(0, 0, width, height);
    const rnd = random(seed);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = rnd.nextInt(-6, 7);
      img.data[i] += n;
      img.data[i + 1] += n;
      img.data[i + 2] += n;
    }
    g.putImageData(img, 0, 0);
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
      const dx = (sx * cardWidth) / 2;
      const dy = (sy * ch) / 2;
      return { x: (width / 2 + dx * Math.cos(r) - dy * Math.sin(r)) / width, y: (height / 2 + dx * Math.sin(r) + dy * Math.cos(r)) / height };
    });
    return { bytes: await jpegOf(c, 0.92), width, height, corners };
  }

  /** Each page's facts, read with pdf-lib: its box, its images by name, where each is drawn, its details. */
  async function pdfFacts(bytes) {
    const { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFArray } = m.pdflib;
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    const name = (v) => (v ? v.toString() : null);
    const pages = doc.getPages().map((p) => {
      const box = p.node.MediaBox().asArray().map((n) => n.asNumber());
      const resources = p.node.Resources();
      const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
      const images = {};
      for (const [key, ref] of xobjects?.entries() ?? []) {
        const stream = doc.context.lookup(ref);
        const dict = stream.dict;
        const parms = dict.lookup(PDFName.of('DecodeParms'));
        const parm = (k) => parms?.lookup(PDFName.of(k))?.asNumber?.() ?? null;
        images[key.toString().slice(1)] = {
          width: dict.lookup(PDFName.of('Width')).asNumber(),
          height: dict.lookup(PDFName.of('Height')).asNumber(),
          bpc: dict.lookup(PDFName.of('BitsPerComponent')).asNumber(),
          colorSpace: name(dict.lookup(PDFName.of('ColorSpace'))),
          filter: name(dict.lookup(PDFName.of('Filter'))),
          parms: parms ? Object.fromEntries(['K', 'Columns', 'Rows', 'Predictor', 'Colors', 'BitsPerComponent', 'ColorTransform'].map((k) => [k, parm(k)]).filter(([, v]) => v != null)) : null,
          data: stream.contents,
        };
      }
      const contents = p.node.Contents();
      const streams = contents ? (contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents]) : [];
      const text = streams.map((s) => (s instanceof PDFRawStream ? new TextDecoder('latin1').decode(s.contents) : '')).join('\n');
      const draws = [...text.matchAll(/q\n([-\d. ]+) cm\n\/(Im\d+) Do\nQ\n/g)].map((d) => ({ name: d[2], matrix: d[1].split(' ').map(Number) }));
      const procSet = resources.lookupMaybe(PDFName.of('ProcSet'), PDFArray)?.asArray().map(String) ?? null;
      return { box, images, draws, content: text, procSet };
    });
    const info = (k) => {
      const v = doc.getInfoDict().lookup(PDFName.of(k));
      return v?.decodeText ? v.decodeText() : v?.toString() ?? null;
    };
    return {
      pages,
      title: doc.getTitle(),
      producer: doc.getProducer(),
      creator: doc.getCreator(),
      created: info('CreationDate'),
      modified: info('ModDate'),
      infoKeys: doc.getInfoDict().keys().map((k) => k.toString()),
      encrypted: doc.isEncrypted,
    };
  }

  /** The rectangle (points, from the bottom-left) that a `cm` matrix maps the unit square onto. */
  function rectOf(matrix) {
    const [a, b, c, d, e, f] = matrix;
    const xs = [e, a + e, c + e, a + c + e];
    const ys = [f, b + f, d + f, b + d + f];
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  /** Page `n` of `bytes` rendered by pdf.js `width` pixels wide, on white; `k` is pixels per point. */
  async function renderPage(bytes, n, width) {
    const doc = await m.pdfjs.openPdfJs(bytes);
    try {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: width / base.width });
      const c = canvas(Math.round(viewport.width), Math.round(viewport.height));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, canvas: c, viewport }).promise;
      const img = ctx.getImageData(0, 0, c.width, c.height);
      img.k = width / base.width;
      img.pageHeight = base.height;
      return img;
    } finally {
      await doc.loadingTask.destroy();
    }
  }

  /** The rendered colour at the point (s across, t down, 0 to 1) of the rectangle `r` (points) on `img`. */
  function colourIn(img, r, s, t) {
    const x = Math.floor((r.x + s * r.w) * img.k);
    const y = Math.floor((img.pageHeight - (r.y + r.h) + t * r.h) * img.k);
    const i = (y * img.width + x) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
  }

  const isColour = (rgb, want, eps, message) => {
    for (let i = 0; i < 3; i++) assert(Math.abs(rgb[i] - want[i]) <= eps, `${message}: ${rgb.join(',')} is not ${want.join(',')} (±${eps})`);
  };

  /** The text pdf.js reads on page `n`: each item's string and where it starts (points from the bottom-left). */
  async function pdfText(bytes, n = 1) {
    const doc = await m.pdfjs.openPdfJs(bytes);
    try {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      return content.items.filter((it) => it.str.trim() !== '').map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5] }));
    } finally {
      await doc.loadingTask.destroy();
    }
  }

  /** What `promise` rejects with (an error if it resolves). */
  async function rejection(promise, message) {
    try {
      await promise;
    } catch (e) {
      return e;
    }
    throw new Error(`Assertion failed: ${message}: it did not fail`);
  }

  /** A JPEG side `paper`-coloured, with the app's print, ready for the engine. */
  async function jpegSide(name, opts = {}) {
    return { name, bytes: await jpegOf(cardSide(opts), opts.quality ?? 0.92) };
  }

  return {
    assert, near, equal, mm, random, canvas, fromB64, jpegOf, pngOf, decodeImage, cardSide, storedForExif6,
    cardPhoto, pdfFacts, rectOf, renderPage, colourIn, isColour, pdfText, rejection, jpegSide,
  };
}

/** Loads the modules and helpers into the page as window.T. */
async function setUp(page, url) {
  await page.route(url + '__id-card.html', (r) => r.fulfill({ body: '<!doctype html><meta charset="utf-8"><title>id-card</title><body></body>', contentType: 'text/html' }));
  await page.goto(url + '__id-card.html');
  await page.evaluate(async ({ base, src }) => {
    const imp = (p) => import(new URL(p, base).href);
    const mods = {
      card: await imp('app/js/engine/images/id-card.js'),
      layout: await imp('app/js/engine/images/page-layout.js'),
      build: await imp('app/js/engine/images/build-pdf.js'),
      crop: await imp('app/js/engine/images/crop.js'),
      decode: await imp('app/js/engine/images/decode.js'),
      jpeg: await imp('app/js/engine/images/jpeg.js'),
      ocrLayer: await imp('app/js/engine/ocr/text-layer.js'),
      common: await imp('app/js/engine/pdf-common.js'),
      errors: await imp('app/js/core/errors.js'),
      pdflib: await imp('app/js/lib/pdf-lib.js'),
      pdfjs: await imp('app/js/lib/pdfjs.js'),
    };
    // eslint-disable-next-line no-eval
    window.T = { ...mods, ...(0, eval)('(' + src + ')')(mods) };
  }, { base: url, src: pageHelpers.toString() });
}

// ---------------------------------------------------------------------------------------------
// IdCardLayoutTest

test('layout: two sides of a card at their real size', (page) => page.evaluate(() => {
  const { card: C, layout: L, near, mm } = window.T;
  const a4 = { pageSize: 'a4', orientation: 'portrait', margin: 'none' };
  const card = mm(85.6);
  const A4 = L.PAGE_SIZES.a4;
  const [front, back] = C.idCardLayout([[1011, 638], [1011, 638]], a4);
  for (const side of [front, back]) {
    near(side.pageWidth, A4.shortSide, 0.01, 'page width');
    near(side.pageHeight, A4.longSide, 0.01, 'page height');
    near(side.imageWidth, card, 0.01, 'width'); // 242.65
    near(side.imageHeight, (card * 638) / 1011, 0.01, 'height'); // 153.12
    near(side.imageX, (A4.shortSide - card) / 2, 0.01, 'x'); // 176.31
  }
  const height = (card * 638) / 1011;
  const content = 2 * height + mm(10);
  near(front.imageY, A4.longSide - (A4.longSide - content) / 2 - height, 0.01, 'front y'); // 435.12
  near(back.imageY, (A4.longSide - content) / 2, 0.01, 'back y'); // 253.65
  // As much space above the front as below the back, and 10 mm (28.35 pt) between them.
  near(front.imageTop, back.imageY, 0.01, 'centred down');
  near(front.imageY - (back.imageY + back.imageHeight), mm(10), 0.01, 'gap');
}));

test('layout: one side is in the middle of the page', (page) => page.evaluate(() => {
  const { card: C, near, mm } = window.T;
  const [side] = C.idCardLayout([[1011, 638]], { pageSize: 'a4', orientation: 'portrait', margin: 'none' });
  near(side.imageX, side.pageWidth - side.imageX - side.imageWidth, 0.01, 'centred across');
  near(side.imageY, side.imageTop, 0.01, 'centred down');
  near(side.imageWidth, mm(85.6), 0.01, 'width');
}));

test('layout: an upright side is the card\'s length high', (page) => page.evaluate(() => {
  const { card: C, near, mm } = window.T;
  const [side] = C.idCardLayout([[638, 1011]], { pageSize: 'a4', orientation: 'portrait', margin: 'none' });
  near(side.imageHeight, mm(85.6), 0.01, 'height');
  near(side.imageWidth, (mm(85.6) * 638) / 1011, 0.01, 'width');
}));

test('layout: sides cropped at a slant are still a card, each in its own proportions', (page) => page.evaluate(() => {
  const { card: C, near, mm } = window.T;
  // Ratios 1.50 and 1.70: on average a card's. Both get the card's long edge.
  const [front, back] = C.idCardLayout([[1500, 1000], [1700, 1000]], { pageSize: 'a4' });
  const card = mm(85.6);
  near(front.imageWidth, card, 0.01, 'front width');
  near(back.imageWidth, card, 0.01, 'back width');
  near(front.imageHeight, (card * 1000) / 1500, 0.01, 'front height');
  near(back.imageHeight, (card * 1000) / 1700, 0.01, 'back height');
}));

test('layout: squarer sides are a passport\'s page', (page) => page.evaluate(() => {
  const { card: C, near, mm } = window.T;
  const [front, back] = C.idCardLayout([[1250, 880], [1250, 880]], { pageSize: 'a4' });
  near(front.imageWidth, mm(125), 0.01, 'front width'); // 354.33
  near(back.imageWidth, mm(125), 0.01, 'back width');
  near(front.imageHeight, (mm(125) * 880) / 1250, 0.01, 'height');
}));

test('layout: what does not fit inside the margins shrinks as one', (page) => page.evaluate(() => {
  const { card: C, layout: L, near, assert, mm } = window.T;
  const [front, back] = C.idCardLayout([[1250, 880], [1250, 880]], { pageSize: 'a5', orientation: 'portrait', margin: 'big' });
  const inside = L.PAGE_SIZES.a5.shortSide - 2 * L.MARGINS.big;
  // The width is what limits: both shrunk by one factor, to the margins' width.
  const scale = inside / mm(125);
  assert(scale < 1, 'shrunk');
  for (const side of [front, back]) {
    near(side.imageWidth, inside, 0.01, 'width');
    near(side.imageHeight, ((mm(125) * 880) / 1250) * scale, 0.01, 'height');
    near(side.imageX, L.MARGINS.big, 0.01, 'x');
    assert(side.imageY >= L.MARGINS.big - 0.01, 'above the bottom margin');
    assert(side.imageTop >= L.MARGINS.big - 0.01, 'below the top margin');
  }
  // Still centred down the page, the gap shrunk by the same factor.
  near(front.imageTop, back.imageY, 0.01, 'centred down');
  near(front.imageY - (back.imageY + back.imageHeight), mm(10) * scale, 0.01, 'gap');
}));

test('layout: only landscape turns the page', (page) => page.evaluate(() => {
  const { card: C, layout: L, near } = window.T;
  const sides = [[1011, 638], [1011, 638]];
  const A4 = L.PAGE_SIZES.a4;
  const [landscape] = C.idCardLayout(sides, { pageSize: 'a4', orientation: 'landscape' });
  near(landscape.pageWidth, A4.longSide, 0.01, 'landscape width');
  near(landscape.pageHeight, A4.shortSide, 0.01, 'landscape height');
  // Auto is portrait for a card's page, wide as its sides are.
  for (const orientation of ['auto', 'portrait']) {
    const [p] = C.idCardLayout(sides, { pageSize: 'a4', orientation });
    near(p.pageWidth, A4.shortSide, 0.01, `${orientation} width`);
    near(p.pageHeight, A4.longSide, 0.01, `${orientation} height`);
  }
  // A front alone held across is wider than tall: Images to PDF's Auto turns such a page, a card's
  // page stays portrait (IdCardLayout: only Landscape turns it).
  const across = [[1011, 638]];
  const own = L.computeLayout(1011, 638, { pageSize: 'a4', orientation: 'auto' });
  near(own.pageWidth, A4.longSide, 0.01, 'Images to PDF\'s Auto turns a picture held across');
  for (const pageSize of ['a4', 'letter', 'a5']) {
    const [p] = C.idCardLayout(across, { pageSize, orientation: 'auto', margin: 'small' });
    near(p.pageWidth, L.PAGE_SIZES[pageSize].shortSide, 0.01, `${pageSize}: a front alone on Auto, width`);
    near(p.pageHeight, L.PAGE_SIZES[pageSize].longSide, 0.01, `${pageSize}: a front alone on Auto, height`);
  }
}));

test('layout: a back wider than the front makes the content as wide as the back', (page) => page.evaluate(() => {
  const { card: C, layout: L, near, assert, mm } = window.T;
  // An upright front and a back held across (IdCardLayout: the content is as wide as its widest side).
  const sides = [[638, 1011], [1011, 638]];
  const card = mm(85.6);
  const narrow = (card * 638) / 1011;
  const onPage = (side, at) => assert(side.imageX >= -1e-9 && side.imageX + side.imageWidth <= side.pageWidth + 1e-9, `${at}: on the page`);
  const [front, back] = C.idCardLayout(sides, { pageSize: 'fit', margin: 'none' });
  near(front.pageWidth, card, 0.01, 'Fit: as wide as the back');
  near(front.pageHeight, card + narrow + mm(10), 0.01, 'Fit: both sides and the gap');
  near(front.imageHeight, card, 0.01, 'the front the card\'s length high');
  near(front.imageWidth, narrow, 0.01, 'the front\'s width');
  near(front.imageX, (card - narrow) / 2, 0.01, 'the front centred');
  near(back.imageX, 0, 0.01, 'the back from edge to edge');
  near(back.imageWidth, card, 0.01, 'the back at its real size');
  onPage(front, 'Fit: front');
  onPage(back, 'Fit: back');
  // With a margin in proportion to the content's narrower edge, here its width.
  const m = (L.MARGINS.small / L.PAGE_SIZES.a4.shortSide) * card;
  const [f, b] = C.idCardLayout(sides, { pageSize: 'fit', margin: 'small' });
  near(f.pageWidth, card + 2 * m, 0.01, 'Fit with a margin: width');
  near(b.imageX, m, 0.01, 'Fit with a margin: the back at the margin');
  onPage(f, 'Fit with a margin: front');
  onPage(b, 'Fit with a margin: back');
  // A passport's page upright, then one across, on A5 with the big margin: too tall, so both sides
  // and the gap shrink by one factor, the back still inside the margins and centred across.
  const A5 = L.PAGE_SIZES.a5;
  const big = L.MARGINS.big;
  const long = mm(125);
  const short = (long * 880) / 1250;
  const scale = Math.min(1, (A5.shortSide - 2 * big) / long, (A5.longSide - 2 * big) / (long + short + mm(10)));
  assert(scale < 1, 'shrunk');
  const [pf, pb] = C.idCardLayout([[880, 1250], [1250, 880]], { pageSize: 'a5', margin: 'big' });
  near(pf.imageHeight, long * scale, 0.01, 'passport: the front shrunk');
  near(pf.imageWidth, short * scale, 0.01, 'passport: the front in its shape');
  near(pb.imageWidth, long * scale, 0.01, 'passport: the back shrunk by the same factor');
  near(pb.imageHeight, short * scale, 0.01, 'passport: the back in its shape');
  near(pb.imageX, (A5.shortSide - long * scale) / 2, 0.01, 'passport: the back centred across');
  assert(pb.imageX >= big - 1e-6 && pb.imageX + pb.imageWidth <= A5.shortSide - big + 1e-6, 'passport: the back inside the margins');
  near(pf.imageY - (pb.imageY + pb.imageHeight), mm(10) * scale, 0.01, 'passport: the gap shrunk with them');
  near(pf.imageTop, pb.imageY, 0.01, 'passport: centred down');
}));

test('layout: Fit pages are the sides and the gap plus the margin', (page) => page.evaluate(() => {
  const { card: C, layout: L, near, mm } = window.T;
  const sides = [[1011, 638], [1011, 638]];
  const card = mm(85.6);
  const height = (card * 638) / 1011;
  const contentH = 2 * height + mm(10);
  const [front, back] = C.idCardLayout(sides, { pageSize: 'fit', margin: 'none' });
  near(front.pageWidth, card, 0.01, 'width');
  near(front.pageHeight, contentH, 0.01, 'height');
  near(front.imageX, 0, 0.01, 'x');
  near(front.imageTop, 0, 0.01, 'top');
  near(back.imageY, 0, 0.01, 'back y');
  // With a margin, in proportion to the content as Fit pages have it; sides at their real size.
  const m = (L.MARGINS.small / L.PAGE_SIZES.a4.shortSide) * card;
  const [small] = C.idCardLayout(sides, { pageSize: 'fit', orientation: 'landscape', margin: 'small' });
  near(small.pageWidth, card + 2 * m, 0.01, 'width with margin');
  near(small.pageHeight, contentH + 2 * m, 0.01, 'height with margin');
  near(small.imageX, m, 0.01, 'x with margin');
  near(small.imageTop, m, 0.01, 'top with margin');
  near(small.imageWidth, card, 0.01, 'real size');
}));

test('layout: a strip on a Fit page stays within the page limits', (page) => page.evaluate(() => {
  const { card: C, layout: L, near, assert } = window.T;
  for (const sides of [[[3000, 16]], [[3000, 16], [3000, 16]], [[16, 3000]]]) {
    const placed = C.idCardLayout(sides, { pageSize: 'fit' });
    for (const side of placed) {
      const at = JSON.stringify(side);
      assert(side.pageWidth >= L.MIN_PAGE_SIDE && side.pageWidth <= L.MAX_PAGE_SIDE, at);
      assert(side.pageHeight >= L.MIN_PAGE_SIDE && side.pageHeight <= L.MAX_PAGE_SIDE, at);
      // On the page and centred on it.
      assert(side.imageX >= 0 && side.imageY >= 0 && side.imageTop >= -1e-9, at);
      near(side.imageX, side.pageWidth - side.imageX - side.imageWidth, 0.01, at);
    }
    near(placed[0].imageTop, placed[placed.length - 1].imageY, 0.01, 'centred down');
  }
}));

test('layout: a card has one or two sides; settings are checked', (page) => page.evaluate(() => {
  const { card: C, assert } = window.T;
  const throws = (fn, what) => {
    try {
      fn();
    } catch (e) {
      assert(e instanceof RangeError, `${what}: a RangeError, not ${e}`);
      return;
    }
    throw new Error(`${what}: no error`);
  };
  throws(() => C.idCardLayout([], {}), 'no side');
  throws(() => C.idCardLayout([[1011, 638], [1011, 638], [1011, 638]], {}), 'three sides');
  throws(() => C.idCardLayout([[1011, 0]], {}), 'a side without height');
  throws(() => C.idCardLayout([[-5, 10]], {}), 'a negative size');
  throws(() => C.idCardLayout('front', {}), 'not a list');
  throws(() => C.idCardLayout([[1011, 638]], { pageSize: 'b5' }), 'unknown page size');
  throws(() => C.idCardLayout([[1011, 638]], { orientation: 'sideways' }), 'unknown orientation');
  throws(() => C.idCardLayout([[1011, 638]], { margin: 'huge' }), 'unknown margin');
}));

test('layout: the sides\' average shape decides; sizes as objects too', (page) => page.evaluate(() => {
  const { card: C, near, mm } = window.T;
  // A card's front (1.58) and a square back: 1.29 on average, a passport's page; each keeps its shape.
  const [front, back] = C.idCardLayout([[1011, 638], [1000, 1000]], { pageSize: 'a4' });
  near(front.imageWidth, mm(125), 0.01, 'front at a passport\'s size');
  near(back.imageWidth, mm(125), 0.01, 'square back as wide');
  near(back.imageHeight, mm(125), 0.01, 'and as high');
  near(front.imageHeight, (mm(125) * 638) / 1011, 0.01, 'front in its own shape');
  // 1.585 and 1.3 average 1.44: a passport's; 1.585 and 1.4 average 1.49: a card's.
  near(C.idCardLayout([[1011, 638], [1300, 1000]], {})[0].imageWidth, mm(125), 0.01, '1.44 on average');
  near(C.idCardLayout([[1011, 638], [1400, 1000]], {})[0].imageWidth, mm(85.6), 0.01, '1.49 on average');
  // Exactly MIN_CARD_RATIO is a card's.
  near(C.idCardLayout([[1480, 1000]], {})[0].imageWidth, mm(85.6), 0.01, 'at the ratio');
  near(C.idCardLayout([[1479, 1000]], {})[0].imageWidth, mm(125), 0.01, 'just under it');
  // { width, height } as [width, height].
  const a = C.idCardLayout([[1011, 638], [638, 1011]], { pageSize: 'letter', margin: 'small' });
  const b = C.idCardLayout([{ width: 1011, height: 638 }, { width: 638, height: 1011 }], { pageSize: 'letter', margin: 'small' });
  near(JSON.stringify(a).length, JSON.stringify(b).length, 0, 'the same layout');
  for (let i = 0; i < 2; i++) for (const k of Object.keys(a[i])) near(a[i][k], b[i][k], 1e-9, k);
}));

test('layout: every paper size, orientation and margin keeps the sides inside the margins, centred', (page) => page.evaluate(() => {
  const { card: C, layout: L, near, assert, mm } = window.T;
  const shapes = {
    card: [[1011, 638], [1011, 638]],
    passport: [[1250, 880], [880, 1250]],
    upright: [[638, 1011]],
    mixed: [[1011, 638], [600, 900]],
    'wide back': [[638, 1011], [1011, 638]],
    'wide passport back': [[880, 1250], [1250, 880]],
    across: [[1011, 638]],
  };
  for (const pageSize of ['a4', 'letter', 'legal', 'a3', 'a5']) {
    for (const orientation of L.ORIENTATIONS) {
      for (const margin of Object.keys(L.MARGINS)) {
        for (const [shape, sides] of Object.entries(shapes)) {
          const at = `${pageSize} ${orientation} ${margin} ${shape}`;
          const placed = C.idCardLayout(sides, { pageSize, orientation, margin });
          const m = L.MARGINS[margin];
          const size = L.PAGE_SIZES[pageSize];
          const [w, h] = orientation === 'landscape' ? [size.longSide, size.shortSide] : [size.shortSide, size.longSide];
          for (const side of placed) {
            near(side.pageWidth, w, 1e-9, `${at}: page width`);
            near(side.pageHeight, h, 1e-9, `${at}: page height`);
            assert(side.imageX >= m - 1e-6 && side.imageX + side.imageWidth <= w - m + 1e-6, `${at}: inside across`);
            assert(side.imageY >= m - 1e-6 && side.imageTop >= m - 1e-6, `${at}: inside down`);
            near(side.imageX, w - side.imageX - side.imageWidth, 1e-6, `${at}: centred across`);
            near(side.imageTop, h - side.imageY - side.imageHeight, 1e-9, `${at}: imageTop`);
          }
          near(placed[0].imageTop, placed[placed.length - 1].imageY, 1e-6, `${at}: centred down`);
          // Never larger than the real size; the gap shrinks as the sides do.
          const real = Math.max(...placed.map((s) => Math.max(s.imageWidth, s.imageHeight)));
          assert(real <= mm(125) + 1e-6, `${at}: no larger than real`);
          if (placed.length === 2) {
            // 1.58 and 1.5 on average for the mixed sides: a card's; 1.42 for the passport's.
            const ratio = sides.reduce((n, [w, h]) => n + Math.max(w, h) / Math.min(w, h), 0) / sides.length;
            const scale = Math.max(placed[0].imageWidth, placed[0].imageHeight) / (ratio >= C.MIN_CARD_RATIO ? mm(85.6) : mm(125));
            near(placed[0].imageY - (placed[1].imageY + placed[1].imageHeight), mm(10) * scale, 1e-6, `${at}: gap`);
          }
        }
      }
    }
  }
}));

// ---------------------------------------------------------------------------------------------
// Compressor.scaleFor with the detail

test('compression: a side keeps twice the level\'s pixels for the card\'s width, never enlarged', (page) => page.evaluate(() => {
  const { card: C, layout: L, equal, near, assert, mm } = window.T;
  const card = mm(85.6);
  const pixels = (compression, w = 1712, h = 1080) => L.scaledSize(w, h, C.cardScaleFor(w, card, compression)).join('x');
  // The app's IdCardDeviceTest: 1011 pixels of 1712, twice Recommended's 150 dpi over 85.6 mm.
  equal(pixels('recommended'), '1011x638', 'Recommended');
  equal(pixels('less'), '1348x850', 'Less (200 dpi)');
  equal(pixels('extreme'), '674x425', 'Extreme (100 dpi)');
  equal(C.DETAIL, 2, 'detail');
  near(C.cardScaleFor(1712, card, 'recommended', 1), C.cardScaleFor(1712, card, 'recommended') / 2, 1e-12, 'detail 1');
  // A side smaller than that is kept as it is.
  equal(C.cardScaleFor(600, card, 'recommended'), 1, 'never enlarged');
  try {
    C.cardScaleFor(1712, card, 'max');
    throw new Error('no error');
  } catch (e) {
    assert(e instanceof RangeError, 'unknown compression');
  }
}));

// ---------------------------------------------------------------------------------------------
// PageGroupsTest

test('groups: images of one card next to each other are one page; a third starts a new one', (page) => page.evaluate(() => {
  const { card: C, equal } = window.T;
  const pages = (...cards) => JSON.stringify(C.cardPages(cards, (x) => x));
  equal(pages(0, 7, 7, 0, 9), '[[0],[7,7],[0],[9]]', 'a card between pages');
  equal(pages(), '[]', 'nothing');
  equal(pages(7, 7, 7), '[[7,7],[7]]', 'a third image');
}));

test('groups: only neighbours share a page', (page) => page.evaluate(() => {
  const { card: C, equal } = window.T;
  const pages = (...cards) => JSON.stringify(C.cardPages(cards, (x) => x));
  // Two cards one after the other, and the sides of one card parted by an ordinary image.
  equal(pages(7, 7, 8, 8), '[[7,7],[8,8]]', 'two cards');
  equal(pages(7, 0, 7), '[[7],[0],[7]]', 'parted');
  // Ordinary images never share a page.
  equal(pages(0, 0), '[[0],[0]]', 'ordinary images');
  // By default an image's `card`: none, null and 0 are no card.
  const items = [{ id: 1 }, { id: 2, card: 5 }, { id: 3, card: 5 }, { id: 4, card: null }, { id: 5, card: 0 }, { id: 6, card: 9 }];
  equal(JSON.stringify(C.cardPages(items).map((p) => p.map((i) => i.id))), '[[1],[2,3],[4],[5],[6]]', 'by card');
}));

test('groups: a card\'s back goes right after its front; others at the end', (page) => page.evaluate(() => {
  const { card: C, equal } = window.T;
  const img = (name, card) => ({ name, card });
  const names = (list) => list.map((i) => i.name).join();
  const front = img('front', 7);
  const pageItem = img('page', 0);
  const other = img('other card', 9);
  const back = img('back', 7);
  // Other images came in after the front; the back still goes right after it.
  equal(names(C.withAddedImage([front, pageItem, other], back)), 'front,back,page,other card', 'after its front');
  // After the last image of its card, at the end of the list too.
  equal(names(C.withAddedImage([pageItem, front], back)), 'page,front,back', 'at the end');
  // An image without a card, or whose card has no image yet, goes at the end.
  equal(names(C.withAddedImage([front, pageItem], img('new', 0))), 'front,page,new', 'no card');
  equal(names(C.withAddedImage([front, pageItem], img('new card', 3))), 'front,page,new card', 'a new card');
  equal(names(C.withAddedImage([], img('first', 0))), 'first', 'the first');
  // The list given is left as it was.
  const list = [front, pageItem];
  C.withAddedImage(list, back);
  equal(names(list), 'front,page', 'unchanged');
  equal(names(C.withAddedImage([1, 7, 2].map((n) => ({ name: String(n), n })), { name: 'b', n: 7 }, (x) => x.n)), '1,7,b,2', 'by a card function');
}));

// ---------------------------------------------------------------------------------------------
// The card's page: IdCardDeviceTest and more

test('PDF: both sides go on one page at the card\'s size (IdCardDeviceTest)', (page) => page.evaluate(async () => {
  const { card: C, assert, near, equal, mm, jpegSide, pdfFacts, rectOf, renderPage, colourIn, isColour } = window.T;
  const front = await jpegSide('ID_card_20261112_101500', { paper: [205, 222, 240], seed: 1 });
  const back = await jpegSide('ID_card_20261112_101530', { paper: [236, 228, 210], seed: 2 });
  const progress = [];
  const files = await C.buildIdCardPdf([front, back], { pageSize: 'a4', orientation: 'portrait', margin: 'small', compression: 'recommended' }, {
    onProgress: (done, total) => progress.push(`${done}/${total}`),
  });
  equal(files.length, 1, 'one PDF');
  const [file] = files;
  equal(file.name, 'ID_card_20261112_101500.pdf', 'named after the front');
  equal(file.type, 'application/pdf', 'type');
  equal(file.pageCount, 1, 'one page');
  // The progress counts images, as it always has.
  equal(progress.join(), '0/2,2/2', 'progress');
  equal(file.originalSize, front.bytes.length + back.bytes.length, 'original size');
  equal(file.images.map((i) => i.page).join(), '0,0', 'both on the first page');
  assert(file.images[0].item === front && file.images[1].item === back, 'the sides, front first');

  const facts = await pdfFacts(file.bytes);
  equal(facts.pages.length, 1, 'one page');
  const p = facts.pages[0];
  equal(p.box.join(' '), '0 0 595.2756 841.8898', 'A4');
  equal(p.procSet.join(' '), '/PDF /ImageB /ImageC', 'ProcSet');
  // The front is drawn first.
  equal(p.draws.map((d) => d.name).join(), 'Im0,Im1', 'drawn in order');
  equal(Object.keys(p.images).sort().join(), 'Im0,Im1', 'two images');
  const rects = p.draws.map((d) => rectOf(d.matrix));
  rects.forEach((r, i) => {
    near(r.w, mm(85.6), 0.5, `side ${i}: width on the page`);
    near(r.x + r.w / 2, p.box[2] / 2, 0.5, `side ${i}: centred across`);
    near(r.h, (mm(85.6) * 1080) / 1712, 0.5, `side ${i}: height`);
    const im = p.images[p.draws[i].name];
    assert(im.width >= 1010 && im.width <= 1012, `side ${i}: shrunk to ${im.width} pixels`);
    equal(im.filter, '/DCTDecode', `side ${i}: a JPEG`);
    equal(im.colorSpace, '/DeviceRGB', `side ${i}: in colour`);
  });
  // The front lies above the back (PDF's y grows upwards), the pair centred down the page.
  assert(rects[0].y > rects[1].y + rects[1].h, 'front above back');
  near(p.box[3] - (rects[0].y + rects[0].h), rects[1].y, 0.5, 'centred down');
  near(rects[0].y - (rects[1].y + rects[1].h), mm(10), 0.5, 'the gap');
  // Drawn where it says, each side its own: the paper of each at its top right, white in the gap.
  const img = await renderPage(file.bytes, 1, 600);
  isColour(colourIn(img, rects[0], 0.95, 0.07), [205, 222, 240], 22, 'front paper');
  isColour(colourIn(img, rects[1], 0.95, 0.07), [236, 228, 210], 22, 'back paper');
  isColour(colourIn(img, rects[0], 0.2, 0.9), [40, 40, 50], 30, 'front band');
  const gap = { x: rects[1].x, y: rects[1].y + rects[1].h, w: rects[1].w, h: rects[0].y - (rects[1].y + rects[1].h) };
  isColour(colourIn(img, gap, 0.5, 0.5), [255, 255, 255], 3, 'the gap is blank');
  isColour(colourIn(img, { x: 0, y: 0, w: p.box[2], h: p.box[3] }, 0.5, 0.04), [255, 255, 255], 3, 'above the front is blank');
}), ALL);

test('PDF: a card with its front alone is in the middle of the page (No back side)', (page) => page.evaluate(async () => {
  const { card: C, near, equal, mm, jpegSide, pdfFacts, rectOf } = window.T;
  const front = await jpegSide('ID_card_20261112_101500');
  const [file] = await C.buildIdCardPdf([front], {});
  const p = (await pdfFacts(file.bytes)).pages[0];
  equal(p.draws.map((d) => d.name).join(), 'Im0', 'one image');
  equal(file.images.length, 1, 'one image listed');
  const r = rectOf(p.draws[0].matrix);
  near(r.w, mm(85.6), 0.5, 'width');
  near(r.x, p.box[2] - r.x - r.w, 0.5, 'centred across');
  near(r.y, p.box[3] - r.y - r.h, 0.5, 'centred down');
  equal(p.box.join(' '), '0 0 595.2756 841.8898', 'A4 portrait by default');
}));

test('PDF: each side is stored as its look needs, at the card\'s pixels', (page) => page.evaluate(async () => {
  const { card: C, assert, equal, jpegSide, pdfFacts, renderPage, rectOf, colourIn } = window.T;
  const front = { ...(await jpegSide('front', { seed: 4 })), look: 'black_white' };
  const back = { ...(await jpegSide('back', { paper: [236, 228, 210], seed: 5 })), look: 'grayscale' };
  const [file] = await C.buildIdCardPdf([front, back], {});
  const p = (await pdfFacts(file.bytes)).pages[0];
  const bw = p.images.Im0;
  equal(bw.bpc, 1, 'black and white: a bit a pixel');
  equal(bw.colorSpace, '/DeviceGray', 'black and white: grey');
  assert(bw.filter === '/CCITTFaxDecode' || bw.filter === '/FlateDecode', `black and white: ${bw.filter}`);
  assert(bw.width >= 1010 && bw.width <= 1012, `black and white at ${bw.width} pixels`);
  const gray = p.images.Im1;
  equal(gray.filter, '/DCTDecode', 'grayscale: a JPEG');
  equal(gray.colorSpace, '/DeviceGray', 'grayscale: one component');
  assert(gray.width >= 1010 && gray.width <= 1012, `grayscale at ${gray.width} pixels`);
  // Black and white makes the paper white and keeps the print black; grayscale has no colour left.
  const img = await renderPage(file.bytes, 1, 600);
  const rects = p.draws.map((d) => rectOf(d.matrix));
  const paper = colourIn(img, rects[0], 0.95, 0.07);
  assert(paper.every((v) => v > 230), `black and white paper ${paper}`);
  const band = colourIn(img, rects[0], 0.5, 0.9);
  assert(band.every((v) => v < 60), `black and white band ${band}`);
  const grey = colourIn(img, rects[1], 0.95, 0.07);
  assert(Math.max(...grey) - Math.min(...grey) <= 3, `grayscale paper ${grey}`);

  // Colour looks as colour JPEGs; brightness alone counts as a look; each side keeps its own.
  const [colour] = await C.buildIdCardPdf([
    { ...front, look: 'enhanced' },
    { ...back, look: 'original', brightness: 30 },
  ], { compression: 'less' });
  const q = (await pdfFacts(colour.bytes)).pages[0];
  for (const name of ['Im0', 'Im1']) {
    equal(q.images[name].filter, '/DCTDecode', `${name}: a JPEG`);
    equal(q.images[name].colorSpace, '/DeviceRGB', `${name}: in colour`);
    // Less keeps 200 dpi, twice over: 1348 pixels across the card.
    assert(Math.abs(q.images[name].width - 1348) <= 1, `${name} at ${q.images[name].width} pixels`);
  }
  const brighter = colourIn(await renderPage(colour.bytes, 1, 600), q.draws.map((d) => rectOf(d.matrix))[1], 0.95, 0.07);
  assert(brighter[2] > 225, `brightness raised the back's paper: ${brighter}`);
}), ALL);

test('PDF: the original JPEG is kept when smaller, its metadata left out; a small PNG losslessly', (page) => page.evaluate(async () => {
  const { card: C, assert, equal, near, mm, canvas, jpegOf, pngOf, pdfFacts, rectOf, jpeg } = window.T;
  // A small, plain side: its own JPEG is smaller than a copy at Recommended's quality.
  const c = canvas(506, 319);
  const g = c.getContext('2d');
  g.fillStyle = 'rgb(200,215,235)';
  g.fillRect(0, 0, 506, 319);
  g.fillStyle = 'rgb(60,70,90)';
  g.fillRect(30, 60, 120, 160);
  const original = jpeg.withExifOrientation(await jpegOf(c, 0.4), 1);
  const [file] = await C.buildIdCardPdf([{ name: 'front.jpg', bytes: original }], {});
  const p = (await pdfFacts(file.bytes)).pages[0];
  const kept = p.images.Im0;
  const stripped = jpeg.stripJpeg(original);
  equal(kept.data.length, stripped.length, 'the original, stripped');
  assert(kept.data.every((b, i) => b === stripped[i]), 'byte for byte');
  assert(kept.data.length < original.length, 'its EXIF left out');
  equal(`${kept.width}x${kept.height}`, '506x319', 'not enlarged');
  // Drawn at the card's size whatever its pixels.
  near(rectOf(p.draws[0].matrix).w, mm(85.6), 0.5, 'card width');

  // A small PNG of flat colours is kept without loss, a grey one in grey.
  const flat = (colour) => {
    const p = canvas(160, 101);
    const f = p.getContext('2d');
    f.fillStyle = 'rgb(236,236,236)';
    f.fillRect(0, 0, 160, 101);
    f.fillStyle = colour;
    f.fillRect(10, 10, 40, 30);
    return pngOf(p);
  };
  const [png] = await C.buildIdCardPdf([{ name: 'front.png', bytes: await flat('rgb(180,30,40)') }, { name: 'back.png', bytes: await flat('rgb(60,60,60)') }], {});
  const q = (await pdfFacts(png.bytes)).pages[0];
  for (const [name, colours] of [['Im0', 3], ['Im1', 1]]) {
    equal(q.images[name].filter, '/FlateDecode', `${name}: Flate`);
    equal(q.images[name].parms.Predictor, 15, `${name}: PNG predictors`);
    equal(q.images[name].parms.Colors, colours, `${name}: colours`);
    equal(`${q.images[name].width}x${q.images[name].height}`, '160x101', `${name}: as it is`);
  }
  equal(q.images.Im1.colorSpace, '/DeviceGray', 'grey PNG stored grey');

  // A PNG is kept losslessly only when it isn't shrunk (PdfExporter.loadPage: scale >= 1): this one,
  // the app's 1712 x 1080 in two colours with lines of print, is smaller than its JPEG at the card's
  // pixels, and still goes in as that JPEG, 1011 x 638.
  const lines = canvas(1712, 1080);
  const l = lines.getContext('2d');
  l.fillStyle = 'rgb(255,255,255)';
  l.fillRect(0, 0, 1712, 1080);
  l.fillStyle = 'rgb(30,40,120)';
  for (let y = 40; y < 1040; y += 24) l.fillRect(40, y, 1632, 10);
  const big = await pngOf(lines);
  const [shrunk] = await C.buildIdCardPdf([{ name: 'lines.png', bytes: big }], {});
  const s = (await pdfFacts(shrunk.bytes)).pages[0].images.Im0;
  equal(s.filter, '/DCTDecode', 'shrunk PNG: a JPEG');
  equal(`${s.width}x${s.height}`, '1011x638', 'shrunk PNG: at the card\'s pixels');
  assert(big.length <= s.data.length, `the PNG (${big.length} bytes) is no larger than its JPEG (${s.data.length}): only its shrinking makes it a JPEG`);
}));

test('PDF: turned sides: EXIF orientation and the user\'s turn', (page) => page.evaluate(async () => {
  const { card: C, assert, near, equal, mm, cardSide, storedForExif6, jpegOf, jpeg, pdfFacts, rectOf, renderPage, colourIn, isColour } = window.T;
  const visual = cardSide({ marks: true, seed: 6 });
  // Stored on its side, with EXIF saying to turn it a quarter clockwise: it shows as a card across.
  const exif6 = { name: 'turned.jpg', bytes: jpeg.withExifOrientation(await jpegOf(storedForExif6(visual)), 6) };
  // Stored as it shows, turned a quarter clockwise by the user: upright, the card's length high.
  const turned = { name: 'user.jpg', bytes: await jpegOf(visual), rotation: 90 };
  const [file] = await C.buildIdCardPdf([exif6, turned], {});
  const p = (await pdfFacts(file.bytes)).pages[0];
  const [a, b] = p.draws.map((d) => rectOf(d.matrix));
  near(a.w, mm(85.6), 0.5, 'EXIF: across');
  near(a.h, (mm(85.6) * 1080) / 1712, 0.5, 'EXIF: its height');
  near(b.h, mm(85.6), 0.5, 'turned: the card\'s length high');
  near(b.w, (mm(85.6) * 1080) / 1712, 0.5, 'turned: its width');
  near(b.x + b.w / 2, p.box[2] / 2, 0.5, 'turned: centred across');
  // Upright: red at the top-left of the front, blue at its bottom-right; turned, red at the top-right.
  const img = await renderPage(file.bytes, 1, 600);
  isColour(colourIn(img, a, 0.08, 0.13), [220, 30, 30], 40, 'EXIF: red top-left');
  isColour(colourIn(img, a, 0.92, 0.87), [30, 60, 220], 40, 'EXIF: blue bottom-right');
  isColour(colourIn(img, b, 0.87, 0.08), [220, 30, 30], 40, 'turned: red top-right');
  isColour(colourIn(img, b, 0.13, 0.92), [30, 60, 220], 40, 'turned: blue bottom-left');
  // The user's turn is the PDF's to make.
  equal(file.images[1].placement.transform.a, 0, 'turned by the PDF');
  // Each side shrunk for the width it is drawn at (PdfExporter.writeCard: scaleFor(item.shownWidth,
  // places[i].imageWidth)): the front, across, keeps 1011 pixels across of its 1712, whichever way the
  // browser decodes it; the back, upright and so 153 pt wide, keeps 638 across as shown, 1011 x 638 as
  // stored (the user's turn left to the PDF), not the 1603 x 1011 the front's width would give.
  const sorted = (im) => [im.width, im.height].sort((x, y) => x - y).join('x');
  equal(sorted(p.images.Im0), '638x1011', 'EXIF: shrunk for its width');
  equal(`${p.images.Im1.width}x${p.images.Im1.height}`, '1011x638', 'turned: shrunk for its own width');
  // A small photo on its side whose own JPEG is kept: the PDF turns it by its EXIF orientation.
  const small = cardSide({ width: 506, height: 319, marks: true, grain: 0 });
  const kept = { name: 'small.jpg', bytes: jpeg.withExifOrientation(await jpegOf(storedForExif6(small), 0.4), 6) };
  const stripped = jpeg.stripJpeg(kept.bytes);
  const isOriginal = (im) => im.data.length === stripped.length && im.data.every((x, i) => x === stripped[i]);
  const [again] = await C.buildIdCardPdf([kept], {});
  const q = (await pdfFacts(again.bytes)).pages[0];
  equal(`${q.images.Im0.width}x${q.images.Im0.height}`, '319x506', 'kept as stored');
  assert(isOriginal(q.images.Im0), 'kept: the original JPEG');
  equal(again.images[0].placement.transform.a, 0, 'EXIF: turned by the PDF');
  const r = rectOf(q.draws[0].matrix);
  near(r.w, mm(85.6), 0.5, 'kept: across');
  const shown = await renderPage(again.bytes, 1, 600);
  isColour(colourIn(shown, r, 0.08, 0.13), [220, 30, 30], 45, 'kept: red top-left');
  isColour(colourIn(shown, r, 0.92, 0.87), [30, 60, 220], 45, 'kept: blue bottom-right');
  // Turned a quarter clockwise by the user as well: still its own JPEG as stored, the PDF making
  // both turns: upright, the card's length high, red at its top-right and blue at its bottom-left.
  const [both] = await C.buildIdCardPdf([{ ...kept, rotation: 90 }], {});
  const t = (await pdfFacts(both.bytes)).pages[0];
  equal(`${t.images.Im0.width}x${t.images.Im0.height}`, '319x506', 'kept and turned: as stored');
  assert(isOriginal(t.images.Im0), 'kept and turned: the original JPEG');
  const u = rectOf(t.draws[0].matrix);
  near(u.h, mm(85.6), 0.5, 'kept and turned: the card\'s length high');
  near(u.w, (mm(85.6) * 319) / 506, 0.5, 'kept and turned: its width');
  const upright = await renderPage(both.bytes, 1, 600);
  isColour(colourIn(upright, u, 0.87, 0.08), [220, 30, 30], 45, 'kept and turned: red top-right');
  isColour(colourIn(upright, u, 0.13, 0.92), [30, 60, 220], 45, 'kept and turned: blue bottom-left');
}), ALL);

test('PDF: a passport\'s pages at 125 mm; shrunk as one to fit A5 with a big margin', (page) => page.evaluate(async () => {
  const { card: C, near, equal, mm, jpegSide, pdfFacts, rectOf, layout: L } = window.T;
  const sides = [await jpegSide('passport', { width: 1250, height: 880, seed: 7 }), await jpegSide('visa', { width: 1250, height: 880, seed: 8 })];
  const [a4] = await C.buildIdCardPdf(sides, {});
  const p = (await pdfFacts(a4.bytes)).pages[0];
  for (const d of p.draws) near(rectOf(d.matrix).w, mm(125), 0.5, `${d.name} at 125 mm`);
  // 125 mm at 300 dpi is more than its 1250 pixels: kept as it is.
  equal(p.images.Im0.width, 1250, 'not enlarged');
  // A passport's pages photographed larger: decoded no smaller than 125 mm needs, then shrunk to
  // twice Recommended's 150 dpi over 125 mm, as the app (a decode sized for 85.6 mm would leave 1200 x 850).
  const large = [await jpegSide('passport', { width: 2400, height: 1700, seed: 25 }), await jpegSide('visa', { width: 2400, height: 1700, seed: 26 })];
  const want = L.scaledSize(2400, 1700, C.cardScaleFor(2400, mm(125), 'recommended')).join('x');
  equal(want, '1476x1046', 'the app\'s pixels for 125 mm');
  const [photographed] = await C.buildIdCardPdf(large, {});
  const g = (await pdfFacts(photographed.bytes)).pages[0];
  for (const name of ['Im0', 'Im1']) {
    equal(`${g.images[name].width}x${g.images[name].height}`, want, `${name}: a passport's pixels`);
    equal(g.images[name].filter, '/DCTDecode', `${name}: a JPEG`);
  }
  for (const d of g.draws) near(rectOf(d.matrix).w, mm(125), 0.5, `${d.name}: photographed, at 125 mm`);
  const [a5] = await C.buildIdCardPdf(sides, { pageSize: 'a5', margin: 'big' });
  const q = (await pdfFacts(a5.bytes)).pages[0];
  const inside = L.PAGE_SIZES.a5.shortSide - 2 * L.MARGINS.big;
  const [front, back] = q.draws.map((d) => rectOf(d.matrix));
  near(front.w, inside, 0.5, 'front within the margins');
  near(back.w, inside, 0.5, 'back within the margins');
  near(front.x, L.MARGINS.big, 0.5, 'at the margin');
  near(front.y - (back.y + back.h), (mm(10) * inside) / mm(125), 0.5, 'the gap shrunk with them');
  equal(q.box.join(' '), '0 0 419.5276 595.2756', 'A5');
}));

test('PDF: Fit pages, landscape, Auto and every paper size; a back wider than the front', (page) => page.evaluate(async () => {
  const { card: C, build, assert, near, equal, mm, jpegSide, pdfFacts, rectOf, layout: L } = window.T;
  const sides = [await jpegSide('front', { width: 1011, height: 638, seed: 9 }), await jpegSide('back', { width: 1011, height: 638, seed: 10 })];
  const card = mm(85.6);
  const height = (card * 638) / 1011;
  const [fit] = await C.buildIdCardPdf(sides, { pageSize: 'fit' });
  const f = (await pdfFacts(fit.bytes)).pages[0];
  near(f.box[2], card, 0.001, 'Fit: the card\'s width');
  near(f.box[3], 2 * height + mm(10), 0.001, 'Fit: both sides and the gap');
  const [front, back] = f.draws.map((d) => rectOf(d.matrix));
  near(front.y + front.h, f.box[3], 0.01, 'Fit: the front at the top');
  near(back.y, 0, 0.01, 'Fit: the back at the bottom');
  const [margin] = await C.buildIdCardPdf(sides, { pageSize: 'fit', margin: 'big' });
  const m = (L.MARGINS.big / L.PAGE_SIZES.a4.shortSide) * card;
  near((await pdfFacts(margin.bytes)).pages[0].box[2], card + 2 * m, 0.001, 'Fit: the margin in proportion');
  const [landscape] = await C.buildIdCardPdf(sides, { orientation: 'landscape' });
  equal((await pdfFacts(landscape.bytes)).pages[0].box.join(' '), '0 0 841.8898 595.2756', 'landscape');
  const [auto] = await C.buildIdCardPdf(sides, { orientation: 'auto' });
  equal((await pdfFacts(auto.bytes)).pages[0].box.join(' '), '0 0 595.2756 841.8898', 'Auto is portrait');
  // A front alone held across, wider than tall: Images to PDF's Auto would turn its page, a card's not.
  const [alone] = await C.buildIdCardPdf([sides[0]], { orientation: 'auto' });
  equal((await pdfFacts(alone.bytes)).pages[0].box.join(' '), '0 0 595.2756 841.8898', 'Auto is portrait for a front alone held across');
  const [letter] = await C.buildIdCardPdf([sides[0]], { pageSize: 'letter', orientation: 'auto', margin: 'big' });
  equal((await pdfFacts(letter.bytes)).pages[0].box.join(' '), '0 0 612 792', 'and on US Letter');
  const [own] = await build.buildImagesPdf([sides[0]], { orientation: 'auto' });
  equal((await pdfFacts(own.bytes)).pages[0].box.join(' '), '0 0 841.8898 595.2756', 'Images to PDF\'s Auto turns it');

  // An upright front and a back held across: the page as wide as the back, both sides on it, each
  // shrunk for the width it is drawn at.
  const mixed = [await jpegSide('front', { width: 1080, height: 1712, seed: 23 }), await jpegSide('back', { width: 1712, height: 1080, seed: 24 })];
  const [wide] = await C.buildIdCardPdf(mixed, { pageSize: 'fit', margin: 'small' });
  const w = (await pdfFacts(wide.bytes)).pages[0];
  const mFit = (L.MARGINS.small / L.PAGE_SIZES.a4.shortSide) * card;
  near(w.box[2], card + 2 * mFit, 0.001, 'Fit: as wide as the back, with the margin');
  near(w.box[3], card + (card * 1080) / 1712 + mm(10) + 2 * mFit, 0.001, 'Fit: both sides, the gap and the margin high');
  const [wf, wb] = w.draws.map((d) => rectOf(d.matrix));
  for (const [r, what] of [[wf, 'front'], [wb, 'back']]) {
    assert(r.x >= -0.01 && r.x + r.w <= w.box[2] + 0.01, `Fit: the ${what} on the page`);
    near(r.x + r.w / 2, w.box[2] / 2, 0.01, `Fit: the ${what} centred across`);
  }
  near(wf.h, card, 0.01, 'the front the card\'s length high');
  near(wb.w, card, 0.01, 'the back the card\'s length wide');
  equal(`${w.images.Im0.width}x${w.images.Im0.height}`, '638x1011', 'the front keeps 1011 pixels down');
  equal(`${w.images.Im1.width}x${w.images.Im1.height}`, '1011x638', 'the back keeps 1011 pixels across');
  for (const [pageSize, box] of [['letter', '612 792'], ['legal', '612 1008'], ['a3', '841.8898 1190.5512']]) {
    const [file] = await C.buildIdCardPdf(sides, { pageSize });
    const q = (await pdfFacts(file.bytes)).pages[0];
    equal(q.box.slice(2).join(' '), box, pageSize);
    for (const d of q.draws) near(rectOf(d.matrix).w, card, 0.01, `${pageSize}: real size`);
  }
}));

test('PDF: sides handed over as pixels (a cropped page, a picture made when the page is)', (page) => page.evaluate(async () => {
  const { card: C, near, equal, mm, cardSide, pdfFacts, rectOf } = window.T;
  let made = 0;
  const sides = [
    { name: 'front', source: cardSide({ seed: 11 }) },
    { name: 'back', source: async () => { made++; return createImageBitmap(cardSide({ seed: 12, paper: [236, 228, 210] })); }, look: 'grayscale' },
  ];
  const [file] = await C.buildIdCardPdf(sides, {});
  equal(made, 1, 'the picture made once');
  equal(file.originalSize, 0, 'no file bytes');
  const p = (await pdfFacts(file.bytes)).pages[0];
  for (const d of p.draws) near(rectOf(d.matrix).w, mm(85.6), 0.5, `${d.name}: card width`);
  equal(p.images.Im1.colorSpace, '/DeviceGray', 'its look');
  // As ImageData too.
  const data = cardSide({ seed: 13 }).getContext('2d').getImageData(0, 0, 1712, 1080);
  const [again] = await C.buildIdCardPdf([{ name: 'front', source: data }], {});
  equal((await pdfFacts(again.bytes)).pages[0].images.Im0.width, 1011, 'ImageData shrunk');
}));

test('PDF: onPage gets each side, where it sits and its original; a text layer for each side', (page) => page.evaluate(async () => {
  const { card: C, assert, near, equal, jpegSide, pdfText, rectOf, pdfFacts, ocrLayer } = window.T;
  const front = await jpegSide('front', { seed: 14 });
  const back = await jpegSide('back', { seed: 15, paper: [236, 228, 210] });
  const seen = [];
  const words = ['QUARTZ', 'MARBLE'];
  const [file] = await C.buildIdCardPdf([front, back], { margin: 'small' }, {
    onPage: async (doc, pdfPage, info) => {
      const picture = await info.render();
      seen.push({ index: info.index, side: info.side, item: info.item, width: info.width, height: info.height, picture: `${picture.width}x${picture.height}`, g: info.geometry, tl: info.toPage(0, 0), br: info.toPage(1, 1) });
      // A word read in the middle of each side, as text recognition would add it (IdCardOcrCheck).
      const line = { text: words[info.side], corners: [{ x: 600, y: 480 }, { x: 1100, y: 480 }, { x: 1100, y: 600 }, { x: 600, y: 600 }] };
      const written = await ocrLayer.addTextLayer(doc, pdfPage, { lines: [line] }, info.placement, info.width, info.height);
      equal(written, 1, 'a line written');
    },
  });
  equal(seen.length, 2, 'once for each side');
  equal(seen.map((s) => `${s.index}:${s.side}`).join(), '0:0,0:1', 'the page and the side');
  assert(seen[0].item === front && seen[1].item === back, 'the sides as given');
  for (const s of seen) {
    equal(`${s.width}x${s.height}`, '1712x1080', 'the original\'s size');
    // The original, not the PDF's smaller copy.
    equal(s.picture, '1712x1080', 'rendered at full size');
    near(s.tl[0], s.g.imageX, 1e-6, 'top-left x');
    near(s.tl[1], s.g.imageY + s.g.imageHeight, 1e-6, 'top-left y');
    near(s.br[0], s.g.imageX + s.g.imageWidth, 1e-6, 'bottom-right x');
    near(s.br[1], s.g.imageY, 1e-6, 'bottom-right y');
  }
  // Each word over its own side.
  const rects = (await pdfFacts(file.bytes)).pages[0].draws.map((d) => rectOf(d.matrix));
  const text = await pdfText(file.bytes);
  for (const [i, word] of words.entries()) {
    const item = text.find((t) => t.str.includes(word));
    assert(item, `${word} in ${JSON.stringify(text)}`);
    const r = rects[i];
    assert(item.x >= r.x && item.x <= r.x + r.w && item.y >= r.y && item.y <= r.y + r.h, `${word} at ${item.x},${item.y} over side ${i} ${JSON.stringify(r)}`);
  }
}));

test('PDF: names and details; no password, as every PDF Usugami makes', (page) => page.evaluate(async () => {
  const { card: C, assert, equal, jpegSide, pdfFacts, pdfjs } = window.T;
  const side = await jpegSide('ID_card_20261112_101500.jpg', { seed: 16 });
  const created = new Date(Date.UTC(2026, 10, 12, 12, 0, 0));
  const [file] = await C.buildIdCardPdf([side], { name: 'My card', created });
  equal(file.name, 'My card.pdf', 'as typed');
  const facts = await pdfFacts(file.bytes);
  equal(facts.title, 'My card', 'title');
  equal(facts.producer, 'Usugami', 'producer');
  equal(facts.creator, 'Usugami', 'creator');
  assert(facts.created && facts.created.startsWith('D:20261112'), `created ${facts.created}`);
  equal(facts.created, facts.modified, 'modified as created');
  equal(facts.infoKeys.sort().join(), '/CreationDate,/Creator,/ModDate,/Producer,/Title', 'nothing else');
  equal(facts.encrypted, false, 'no password');
  const doc = await pdfjs.openPdfJs(file.bytes);
  equal(doc.numPages, 1, 'pdf.js opens it without a password');
  await doc.loadingTask.destroy();
  equal((await C.buildIdCardPdf([side], {}))[0].name, 'ID_card_20261112_101500.pdf', 'after the front, without its ending');
  equal((await C.buildIdCardPdf([side], { name: 'a/b:c*.pdf' }))[0].name, 'a_b_c_.pdf', 'made safe');
  equal((await C.buildIdCardPdf([{ ...side, name: '' }], {}))[0].name, 'Usugami.pdf', 'a blank name');
  equal((await C.buildIdCardPdf([side], { name: '   ' }))[0].name, 'Usugami.pdf', 'a blank name typed');
}));

test('PDF: addCardPage puts the card\'s page after the pages a document has', (page) => page.evaluate(async () => {
  const { card: C, assert, near, equal, mm, jpegSide, rectOf, pdfFacts, common } = window.T;
  const doc = await common.createPdf();
  doc.addPage([300, 300]);
  const sides = [await jpegSide('front', { seed: 17 }), await jpegSide('back', { seed: 18 })];
  const indexes = [];
  const { page: added, placements } = await C.addCardPage(doc, sides, { pageSize: 'letter', compression: 'extreme' }, { onPage: (d, p, info) => indexes.push(info.index) });
  equal(doc.getPageCount(), 2, 'one page added');
  assert(doc.getPage(1) === added, 'at the end');
  equal(indexes.join(), '1,1', 'its index in the document');
  equal(placements.length, 2, 'where each side went');
  const facts = await pdfFacts(await common.savePdf(doc));
  const q = facts.pages[1];
  equal(q.box.join(' '), '0 0 612 792', 'US Letter');
  for (const [i, d] of q.draws.entries()) {
    near(rectOf(d.matrix).w, mm(85.6), 0.5, 'real size');
    near(rectOf(d.matrix).y, placements[i].geometry.imageY, 1e-3, 'where it says');
    // Extreme keeps 100 dpi, twice over: 674 pixels across.
    near(q.images[d.name].width, 674, 1, 'Extreme');
  }
}));

// ---------------------------------------------------------------------------------------------
// A card's page among the others in buildImagesPdf (IdCardDeviceTest.bothSidesGoOnOnePageAtTheCardsSize).
// They run once build-pdf.js puts a card's sides on one page (it then uses id-card.js: see
// docs/api/id-card.md, "In buildImagesPdf"); until then they say they are skipped.

const SKIPPED = Symbol('skipped');

/** Whether build-pdf.js, as the site serves it, uses id-card.js for a card's page. */
const buildPdfHasCards = (page, url) => page.evaluate(async (base) => {
  const source = await (await fetch(new URL('app/js/engine/images/build-pdf.js', base))).text();
  return /from '\.\/id-card\.js'/.test(source);
}, url);

const cardsInBuildPdf = (name, fn, options) => test(name, async (page, url) => {
  if (!(await buildPdfHasCards(page, url))) {
    console.log('  note: build-pdf.js does not put a card\'s sides on one page yet');
    return SKIPPED;
  }
  return fn(page, url);
}, options);

/** An ordinary page and a card's two sides (card 7), as the app's IdCardDeviceTest has them. */
async function pageAndCard() {
  const { cardSide, jpegOf, jpegSide } = window.T;
  const pageItem = { name: 'Page.jpg', bytes: await jpegOf(cardSide({ width: 1240, height: 1754, paper: [246, 245, 240], seed: 30 })) };
  const front = { ...(await jpegSide('ID_card_20261112_101500', { paper: [205, 222, 240], seed: 1 })), card: 7 };
  const back = { ...(await jpegSide('ID_card_20261112_101530', { paper: [236, 228, 210], seed: 2 })), card: 7 };
  return { pageItem, front, back, settings: { pageSize: 'a4', orientation: 'portrait', margin: 'small', compression: 'recommended' } };
}

cardsInBuildPdf('Images to PDF: a page, then a card\'s front and back: two pages, the card\'s sides on the second (IdCardDeviceTest)', (page) => page.evaluate(async (src) => {
  const { build, assert, near, equal, mm, pdfFacts, rectOf } = window.T;
  // eslint-disable-next-line no-eval
  const { pageItem, front, back, settings } = await (0, eval)('(' + src + ')')();
  const items = [pageItem, front, back];
  let progress = [];
  const files = await build.buildImagesPdf(items, { ...settings, name: 'Documents' }, { onProgress: (done) => progress.push(done) });
  equal(files.length, 1, 'one PDF');
  const [merged] = files;
  equal(merged.name, 'Documents.pdf', 'named as typed');
  equal(merged.pageCount, 2, 'two pages');
  equal(merged.images.map((i) => i.page).join(), '0,1,1', 'each image\'s page');
  assert(merged.images.length === 3 && merged.images.every((i, k) => i.item === items[k]), 'the images in order');
  // The progress counts images, as it always has: the app's 1, 3, after the web app's 0.
  equal(progress.join(), '0,1,3', 'progress');
  equal(merged.originalSize, items.reduce((n, i) => n + i.bytes.length, 0), 'original size');
  const facts = await pdfFacts(merged.bytes);
  equal(facts.pages.length, 2, 'two pages in the PDF');
  equal(Object.keys(facts.pages[0].images).length, 1, 'one image on the first');
  const card = facts.pages[1];
  equal(Object.keys(card.images).sort().join(), 'Im0,Im1', 'two on the second');
  equal(card.draws.map((d) => d.name).join(), 'Im0,Im1', 'the front drawn first');
  equal(card.box.join(' '), '0 0 595.2756 841.8898', 'A4');
  const rects = card.draws.map((d) => rectOf(d.matrix));
  rects.forEach((r, i) => {
    near(r.w, mm(85.6), 0.5, `side ${i}: width on the page`);
    near(r.x + r.w / 2, card.box[2] / 2, 0.5, `side ${i}: centred across`);
    const im = card.images[card.draws[i].name];
    assert(im.width >= 1010 && im.width <= 1012, `side ${i}: shrunk to ${im.width} pixels`);
  });
  // The front lies above the back (PDF's y grows upwards), the pair centred down the page.
  assert(rects[0].y > rects[1].y + rects[1].h, 'front above back');
  near(card.box[3] - (rects[0].y + rects[0].h), rects[1].y, 0.5, 'centred down');

  // One PDF per page: the card's is one PDF, named after its front.
  progress = [];
  const single = await build.buildImagesPdf(items, { ...settings, merge: false }, { onProgress: (done) => progress.push(done) });
  equal(single.map((f) => f.name).join(), 'Page.pdf,ID_card_20261112_101500.pdf', 'named after each page\'s first image');
  equal(single.map((f) => f.pageCount).join(), '1,1', 'a page each');
  equal(single[1].images.map((i) => i.page).join(), '0,0', 'both sides on the card\'s page');
  equal(single[1].originalSize, front.bytes.length + back.bytes.length, 'the card\'s original size');
  equal(progress.join(), '0,1,3', 'progress');
  const alone = await pdfFacts(single[1].bytes);
  equal(alone.pages.length, 1, 'the card\'s PDF: one page');
  equal(Object.keys(alone.pages[0].images).length, 2, 'the card\'s PDF: two images');
}, pageAndCard.toString()), ALL);

cardsInBuildPdf('Images to PDF: a card alone, a front alone, sides parted, onPage for each side; without a card, as before', (page) => page.evaluate(async (src) => {
  const { build, card: C, assert, near, equal, mm, pdfFacts, rectOf } = window.T;
  // eslint-disable-next-line no-eval
  const { pageItem, front, back, settings } = await (0, eval)('(' + src + ')')();
  const created = new Date(Date.UTC(2026, 10, 12, 12, 0, 0));
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const imagesPerPage = async (bytes) => (await pdfFacts(bytes)).pages.map((p) => Object.keys(p.images).length).join();

  // A card alone is one page: one PDF named as typed, with merge off too, the very PDF buildIdCardPdf makes.
  const alone = await build.buildImagesPdf([front, back], { ...settings, merge: false, name: 'Card', created });
  equal(alone.map((f) => `${f.name} ${f.pageCount}`).join(), 'Card.pdf 1', 'one PDF of one page');
  const [made] = await C.buildIdCardPdf([front, back], { ...settings, name: 'Card', created });
  assert(same(alone[0].bytes, made.bytes), 'the same bytes as buildIdCardPdf');
  equal((await build.buildImagesPdf([front, back], settings))[0].name, 'ID_card_20261112_101500.pdf', 'named after the front');

  // The front alone (No back side) among pages: a card's page of its own, the side in its middle.
  const [one] = await build.buildImagesPdf([pageItem, front], settings);
  equal(one.pageCount, 2, 'front alone: two pages');
  const p = (await pdfFacts(one.bytes)).pages[1];
  equal(p.box.join(' '), '0 0 595.2756 841.8898', 'front alone: A4 portrait');
  equal(Object.keys(p.images).join(), 'Im0', 'front alone: one image');
  const r = rectOf(p.draws[0].matrix);
  near(r.w, mm(85.6), 0.5, 'front alone: at the card\'s size');
  near(r.x, p.box[2] - r.x - r.w, 0.5, 'front alone: centred across');
  near(r.y, p.box[3] - r.y - r.h, 0.5, 'front alone: centred down');

  // Only neighbours share a page: two cards one after the other, and a card's sides parted by a page.
  const other = [{ ...front, card: 8 }, { ...back, card: 8 }];
  const [two] = await build.buildImagesPdf([front, back, ...other], settings);
  equal(`${two.pageCount} ${two.images.map((i) => i.page).join()}`, '2 0,0,1,1', 'two cards');
  equal(await imagesPerPage(two.bytes), '2,2', 'two cards: two sides a page');
  const [parted] = await build.buildImagesPdf([front, pageItem, back], settings);
  equal(`${parted.pageCount} ${parted.images.map((i) => i.page).join()}`, '3 0,1,2', 'parted sides');
  equal(await imagesPerPage(parted.bytes), '1,1,1', 'parted sides: a page each');

  // onPage once for each image once its page is drawn, a card's sides with its page's index and side.
  const seen = [];
  await build.buildImagesPdf([pageItem, front, back], settings, { onPage: (doc, pdfPage, info) => seen.push(`${info.index}:${info.side ?? '-'}:${info.item.name}`) });
  equal(seen.join(), '0:-:Page.jpg,1:0:ID_card_20261112_101500,1:1:ID_card_20261112_101530', 'onPage');

  // Images without a card (0 or null) make the same PDFs as images without the field, a page each.
  const plain = [pageItem, { name: front.name, bytes: front.bytes, look: 'grayscale', rotation: 90 }];
  for (const card of [0, null]) {
    const marked = plain.map((item) => ({ ...item, card }));
    for (const merge of [true, false]) {
      const opts = { ...settings, merge, created, name: merge ? 'Same' : undefined };
      const a = await build.buildImagesPdf(plain, opts);
      const b = await build.buildImagesPdf(marked, opts);
      const at = `card ${card}, merge ${merge}`;
      equal(b.map((f) => `${f.name} ${f.pageCount}`).join(), a.map((f) => `${f.name} ${f.pageCount}`).join(), `${at}: names and pages`);
      equal(b.length, merge ? 1 : 2, `${at}: PDFs`);
      b.forEach((f, k) => assert(same(f.bytes, a[k].bytes), `${at}: the same bytes`));
      equal(b.flatMap((f) => f.images.map((i) => i.page)).join(), merge ? '0,1' : '0,0', `${at}: each image's page`);
    }
  }
}, pageAndCard.toString()));

test('end to end: a card photographed on a dark desk is found, cropped and placed at its size', (page) => page.evaluate(async () => {
  const { card: C, crop, assert, near, equal, mm, cardPhoto, pdfFacts, rectOf, errors } = window.T;
  const sides = [];
  for (const [i, opts] of [{ angle: 4, seed: 3 }, { angle: -3, seed: 4, paper: [236, 228, 210] }].entries()) {
    const photo = await cardPhoto(opts);
    const image = { name: `ID_card_side${i}.jpg`, bytes: photo.bytes, format: 'jpeg', type: 'image/jpeg', width: photo.width, height: photo.height };
    const outline = await crop.findPageOnImage(image);
    const start = crop.startingCorners(outline);
    assert(start.foundPage, `side ${i}: the card is found (the crop screen says card_crop_found)`);
    start.corners.forEach((c, k) => {
      near(c.x, photo.corners[k].x, 0.02, `side ${i}: corner ${k} x`);
      near(c.y, photo.corners[k].y, 0.02, `side ${i}: corner ${k} y`);
    });
    const page = await crop.cropImage(image, start.corners);
    const ratio = page.width / page.height;
    near(ratio, 85.6 / 53.98, 0.06, `side ${i}: cropped to a card's shape`);
    sides.push({ name: image.name, bytes: page.bytes, look: 'enhanced' });
  }
  // Corners that don't make a page aren't cropped (the crop screen says card_crop_not_a_card).
  const photo = await cardPhoto();
  const image = { name: 'x.jpg', bytes: photo.bytes, format: 'jpeg', width: photo.width, height: photo.height };
  const line = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.105 }, { x: 0.1, y: 0.105 }];
  equal(crop.isUsable(line, photo.width, photo.height), false, 'a sliver is not a page');
  const e = await window.T.rejection(crop.cropImage(image, line), 'a sliver');
  assert(e instanceof errors.UserError && e.key === 'crop_not_a_page', `crop_not_a_page, not ${e}`);

  const [file] = await C.buildIdCardPdf(sides, {});
  const p = (await pdfFacts(file.bytes)).pages[0];
  for (const [i, d] of p.draws.entries()) {
    const r = rectOf(d.matrix);
    near(r.w, mm(85.6), 0.5, `side ${i}: 85.6 mm wide`);
    near(r.h, mm(53.98), mm(53.98) * 0.06, `side ${i}: about 54 mm high`);
  }
}));

test('real files: the app\'s test images and screenshots as sides, stored as Images to PDF stores them', async (page, url) => {
  const names = ['photo.webp', 'drawing.gif', 'drawing.bmp', 'clear.webp', 'turned.avif'];
  const files = {};
  for (const name of names) files[name] = b64(await fixture('images/' + name));
  const out = await page.evaluate(async ({ files, base, screenshots }) => {
    const { card: C, build, decode, assert, near, equal, mm, fromB64, pdfFacts, rectOf, layout: L } = window.T;
    const log = [];
    for (const [name, data] of Object.entries(files)) {
      if (name.endsWith('.avif') && !(await decode.canDecodeAvif())) {
        log.push(`${name}: skipped (no AVIF here)`);
        continue;
      }
      const item = { name, bytes: fromB64(data) };
      const [card] = await C.buildIdCardPdf([item], {});
      const side = (await pdfFacts(card.bytes)).pages[0];
      // Images to PDF on a Fit page keeps such a small picture whole too: the same choice.
      const [own] = await build.buildImagesPdf([item], { pageSize: 'fit' });
      const alone = (await pdfFacts(own.bytes)).pages[0];
      const a = side.images.Im0;
      const b = alone.images.Im0;
      equal(`${a.filter} ${a.colorSpace} ${a.width}x${a.height}`, `${b.filter} ${b.colorSpace} ${b.width}x${b.height}`, `${name}: stored as Images to PDF stores it`);
      const r = rectOf(side.draws[0].matrix);
      const long = Math.max(r.w, r.h);
      assert(Math.abs(long - mm(85.6)) < 0.5 || Math.abs(long - mm(125)) < 0.5, `${name}: at a card's or a passport's size (${long})`);
      // Its shape as Images to PDF shows the picture.
      const shown = rectOf(alone.draws[0].matrix);
      near(r.w / r.h, shown.w / shown.h, 0.01, `${name}: its shape`);
      log.push(`${name}: ${a.filter} ${a.width}x${a.height}, ${r.w.toFixed(1)} x ${r.h.toFixed(1)} pt`);
    }
    // The app's Home screenshot as the site carries it, a PNG and a WebP of a phone's screen: upright,
    // the card's length high, shrunk for the width that gives and stored as a JPEG (the PNG) and in
    // black and white (the WebP). Their pixels are the files' own, read as they decode.
    const shots = [];
    for (const path of screenshots) {
      const bytes = new Uint8Array(await (await fetch(new URL(path, base))).arrayBuffer());
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const [w, h] = [bitmap.width, bitmap.height];
      bitmap.close();
      assert(h / w >= C.MIN_CARD_RATIO && h > 1011, `${path}: a tall screenshot (${w} x ${h})`);
      // Drawn 85.6 mm high, so (85.6 mm x w / h) wide, at twice Recommended's 150 dpi.
      const pixels = L.scaledSize(w, h, C.cardScaleFor(w, (mm(85.6) * w) / h, 'recommended')).join('x');
      shots.push({ name: path.split('/').pop(), bytes, size: `${w} x ${h}`, pixels });
    }
    const [file] = await C.buildIdCardPdf([{ name: shots[0].name, bytes: shots[0].bytes }, { name: shots[1].name, bytes: shots[1].bytes, look: 'black_white' }], {});
    const p = (await pdfFacts(file.bytes)).pages[0];
    equal(`${p.images.Im0.width}x${p.images.Im0.height}`, shots[0].pixels, `${shots[0].name}: shrunk for the card`);
    equal(p.images.Im0.filter, '/DCTDecode', `${shots[0].name}: as a JPEG`);
    equal(`${p.images.Im1.width}x${p.images.Im1.height}`, shots[1].pixels, `${shots[1].name}: shrunk for the card`);
    equal(p.images.Im1.bpc, 1, `${shots[1].name}: in black and white`);
    for (const d of p.draws) near(rectOf(d.matrix).h, mm(85.6), 0.5, 'the card\'s length high');
    for (const s of shots) log.push(`${s.name} (${s.size}): ${s.pixels}`);
    log.push(`the screenshots' page: ${(file.bytes.length / 1024).toFixed(0)} KB`);
    return log;
  }, { files, base: url, screenshots: SCREENSHOTS });
  for (const line of out) console.log(`  ${line}`);
});

test('damaged and unreadable sides are named; the wrong things are refused; cancelling stops', async (page) => {
  const locked = b64(await fixture('flatten-locked.pdf'));
  const heic = b64(await fixture('images/turned.heic'));
  await page.evaluate(async ({ locked, heic }) => {
    const { card: C, errors, assert, equal, jpegSide, fromB64, rejection, common } = window.T;
    const front = await jpegSide('Front.jpg', { seed: 19 });
    const unreadable = async (back, what) => {
      const e = await rejection(C.buildIdCardPdf([front, back], {}), what);
      assert(e instanceof errors.UserError, `${what}: a UserError, not ${e}`);
      equal(e.key, 'msg_image_unreadable', `${what}: the key`);
      equal(e.args.join(), back.name, `${what}: names the side`);
    };
    await unreadable({ name: 'Back.jpg', bytes: Uint8Array.from({ length: 500 }, (_, i) => (i * 37) & 255) }, 'garbage');
    await unreadable({ name: 'Empty.jpg', bytes: new Uint8Array(0) }, 'empty');
    await unreadable({ name: 'Nothing.jpg' }, 'no bytes');
    await unreadable({ name: 'Cut.jpg', bytes: front.bytes.slice(0, 120) }, 'a JPEG cut before its picture');
    // A PDF is not a picture: a password-protected one, and one Usugami could open.
    await unreadable({ name: 'Locked.pdf', bytes: fromB64(locked) }, 'a password-protected PDF');
    const plain = await common.createPdf();
    plain.addPage();
    await unreadable({ name: 'Plain.pdf', bytes: await plain.save() }, 'a PDF');
    await unreadable({ name: 'Gone.png', source: () => null }, 'a picture that is not there');
    // HEIC goes in once Images to PDF has decoded it (decode.js importImage); as it comes, Chromium can't.
    await unreadable({ name: 'Photo.heic', bytes: fromB64(heic) }, 'HEIC as it comes');
    // The front named when it is the one that can't be read.
    const e = await rejection(C.buildIdCardPdf([{ name: 'Bad front.jpg', bytes: new Uint8Array(10) }, front], {}), 'a bad front');
    equal(e.args.join(), 'Bad front.jpg', 'names the front');

    // Mistakes in the call: RangeError, which the screen reports as an unexpected error.
    const range = async (sides, settings, what) => {
      const r = await rejection(C.buildIdCardPdf(sides, settings), what);
      assert(r instanceof RangeError, `${what}: a RangeError, not ${r}`);
    };
    await range([], {}, 'no side');
    await range([front, front, front], {}, 'three sides');
    await range([{ ...front, look: 'sepia' }], {}, 'an unknown look');
    await range([{ ...front, brightness: 101 }], {}, 'brightness out of range');
    await range([front], { compression: 'max' }, 'an unknown compression');
    await range([front], { pageSize: 'b5' }, 'an unknown page size');
    const doc = await common.createPdf();
    const r = await rejection(C.addCardPage(doc, [front], { orientation: 'sideways' }), 'addCardPage: an unknown orientation');
    assert(r instanceof RangeError, 'addCardPage checks its settings');
    equal(doc.getPageCount(), 0, 'nothing added');

    // Cancelled before, at the start, and while a side's look is made.
    const before = new AbortController();
    before.abort();
    const progress = [];
    const c1 = await rejection(C.buildIdCardPdf([front], {}, { signal: before.signal, onProgress: (d) => progress.push(d) }), 'cancelled before');
    assert(c1 instanceof errors.CancelledError, `cancelled before: ${c1}`);
    equal(progress.length, 0, 'no progress');
    const start = new AbortController();
    const c2 = await rejection(C.buildIdCardPdf([front, front], {}, { signal: start.signal, onProgress: () => start.abort() }), 'cancelled at the start');
    assert(c2 instanceof errors.CancelledError, `cancelled at the start: ${c2}`);
    const big = await jpegSide('Big.jpg', { width: 3400, height: 2145, seed: 20 });
    const during = new AbortController();
    setTimeout(() => during.abort(), 30);
    const c3 = await rejection(C.buildIdCardPdf([{ ...big, look: 'black_white' }, { ...big, look: 'super_enhanced' }], { compression: 'less' }, { signal: during.signal }), 'cancelled during');
    assert(c3 instanceof errors.CancelledError, `cancelled during: ${c3}`);
    const c4 = await rejection(C.addCardPage(doc, [front], {}, { signal: before.signal }), 'addCardPage cancelled');
    assert(c4 instanceof errors.CancelledError, `addCardPage cancelled: ${c4}`);
    equal(doc.getPageCount(), 0, 'nothing added when cancelled');
  }, { locked, heic });
});

test('large photos: two 12-megapixel sides are shrunk to the card\'s pixels, quickly', (page) => page.evaluate(async () => {
  const { card: C, assert, equal, jpegSide, pdfFacts } = window.T;
  const sides = [await jpegSide('front', { width: 4368, height: 2756, seed: 21, quality: 0.9 }), await jpegSide('back', { width: 4368, height: 2756, seed: 22, quality: 0.9, paper: [236, 228, 210] })];
  // A frame now and then while the page is made.
  let frames = 0;
  let running = true;
  const tick = () => { frames++; if (running) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const started = performance.now();
  const [file] = await C.buildIdCardPdf(sides, {});
  const took = performance.now() - started;
  running = false;
  // Decoded smaller for the card, but text is read from the original at its full size.
  const rendered = [];
  await C.buildIdCardPdf([sides[0]], {}, { onPage: async (doc, pdfPage, info) => {
    const picture = await info.render({ maxSide: 5000 });
    rendered.push(`${picture.width}x${picture.height}`);
  } });
  equal(rendered.join(), '4368x2756', 'the original read in full');
  const p = (await pdfFacts(file.bytes)).pages[0];
  equal(`${p.images.Im0.width}x${p.images.Im0.height}`, '1011x638', 'the front shrunk');
  equal(`${p.images.Im1.width}x${p.images.Im1.height}`, '1011x638', 'the back shrunk');
  assert(file.bytes.length < 600_000, `small: ${file.bytes.length} bytes`);
  console.log(`two ${(4368 * 2756 / 1e6).toFixed(0)} MP sides: ${took.toFixed(0)} ms, ${frames} frames, ${(file.bytes.length / 1024).toFixed(0)} KB`);
  assert(took < 30000, `took ${took} ms`);
}));

// ---------------------------------------------------------------------------------------------

// BROWSERS=firefox,webkit runs every chosen test in those browsers instead.
const only = process.env.BROWSERS ? process.env.BROWSERS.split(',') : null;
const browsers = only ?? ['chromium', 'firefox', 'webkit'];
let failed = 0;
const begun = Date.now();
for (const browser of browsers) {
  const chosen = tests.filter((t) => (only || t.browsers.includes(browser)) && (!filters.length || filters.some((f) => t.name.includes(f))));
  if (!chosen.length) continue;
  await withPage(async (page, url) => {
    page.setDefaultTimeout(180000);
    page.on('console', (msg) => { if (msg.type() === 'log') console.log(`  [${browser}] ${msg.text()}`); });
    await setUp(page, url);
    for (const t of chosen) {
      const started = Date.now();
      try {
        const result = await t.fn(page, url);
        console.log(`${result === SKIPPED ? 'skip' : 'ok  '} ${browser}: ${t.name} (${Date.now() - started} ms)`);
      } catch (e) {
        failed++;
        console.log(`FAIL ${browser}: ${t.name}\n     ${String(e.message ?? e).split('\n').slice(0, 6).join('\n     ')}`);
      }
    }
  }, { browser, viewport: { width: 1366, height: 900 }, mobile: false });
}
console.log(`(${((Date.now() - begun) / 1000).toFixed(0)} s)`);
if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log('All passed.');
