// The UI kit (core/ui.js, files.js, pdfdoc.js, pagegrid.js, output.js, batch.js): its components
// mounted in a page and driven with clicks, keys and touches, at phone and desktop sizes, plus a
// look in Firefox and WebKit. Run with: node tests/kit.test.mjs
// Screenshots go to .tmp/kit/screens/ to be looked at.
import { readFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { withPage, assert, root } from './harness.mjs';
import { PDFDocument, PDFName, PDFNumber, PDFDict, rgb, degrees, StandardFonts } from '../site/app/vendor/pdf-lib/pdf-lib.esm.min.js';
import { zipSync, unzipSync, strToU8 } from '../site/app/vendor/fflate/fflate.esm.js';

const shots = join(root, '.tmp', 'kit', 'screens');
await mkdir(shots, { recursive: true });
// The Android app's test images, beside this repository; tests that need them skip without them.
const appAssets = join(root, '..', 'pdfer', 'app', 'src', 'androidTest', 'assets');

const exists = (p) => access(p).then(() => true, () => false);
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1366, height: 900 };

// ---------------------------------------------------------------------------------------------
// Fixtures

async function makePdf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([p.w, p.h]);
    if (p.color) page.drawRectangle({ x: p.w * 0.1, y: p.h * 0.1, width: p.w * 0.8, height: p.h * 0.8, color: p.color });
    if (p.text) page.drawText(p.text, { x: 20, y: p.h - 60, size: Math.min(48, p.w / 4), font, color: rgb(0, 0, 0) });
    if (p.rotate) page.setRotation(degrees(p.rotate));
  }
  return doc.save();
}

async function fixtures() {
  const plain = await makePdf([
    { w: 595, h: 842, color: rgb(1, 0, 0), text: 'One' },
    { w: 842, h: 595, color: rgb(0, 0.6, 0), text: 'Two', rotate: 90 },
    { w: 612, h: 792, color: rgb(0, 0, 1), text: 'Three' },
  ]);
  // A4, then A4 landscape: a page of another shape after the first.
  const mixed = await makePdf([{ w: 595, h: 842, color: rgb(0.2, 0.3, 0.9) }, { w: 842, h: 595, color: rgb(0.2, 0.6, 0.2) }]);
  const hues = [rgb(0.9, 0.2, 0.2), rgb(0.2, 0.6, 0.2), rgb(0.2, 0.3, 0.9), rgb(0.9, 0.7, 0.1)];
  const many = await makePdf(Array.from({ length: 60 }, (_, i) => ({ w: 300, h: 400, color: hues[i % 4], text: String(i + 1) })));
  const encDoc = await PDFDocument.create();
  encDoc.addPage([300, 400]).drawRectangle({ x: 0, y: 0, width: 300, height: 400, color: rgb(1, 0, 0) });
  encDoc.addPage([300, 400]);
  await encDoc.encrypt({ userPassword: 'test123', ownerPassword: 'owner123' });
  const encrypted = await encDoc.save();
  const protectedPdf = (await exists(join(appAssets, 'protected.pdf'))) ? new Uint8Array(await readFile(join(appAssets, 'protected.pdf'))) : null;
  const certificate = (await exists(join(appAssets, 'certificate.pdf'))) ? new Uint8Array(await readFile(join(appAssets, 'certificate.pdf'))) : null;
  const damaged = strToU8('%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 9 0 R >> endobj\ngarbage that is not a PDF at all\n%%EOF');

  const ct = (main, extra = '') => strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${extra}<Default Extension="xml" ContentType="application/xml"/><Override PartName="/main.xml" ContentType="${main}"/></Types>`);
  const docx = zipSync({
    '[Content_Types].xml': ct('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
      // An embedded chart's workbook is listed too; only the main part counts.
      '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>'),
    'word/document.xml': strToU8('<w:document/>'),
    'word/embeddings/chart.xlsx': strToU8('x'),
  });
  const pptx = zipSync({ '[Content_Types].xml': ct('application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'), 'ppt/presentation.xml': strToU8('<p/>') });
  const xlsx = zipSync({ '[Content_Types].xml': ct('application/vnd.ms-excel.sheet.macroEnabled.main+xml'), 'xl/workbook.xml': strToU8('<w/>') });
  const epub = zipSync({ mimetype: [strToU8('application/epub+zip'), { level: 0 }], 'META-INF/container.xml': strToU8('<container/>'), 'OEBPS/book.opf': strToU8('<package/>') });
  const bare = zipSync({ 'word/document.xml': strToU8('<w:document/>') });
  // The main part named only by [Content_Types].xml (no word/document.xml): compressed, then stored.
  const wordCt = ct('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml');
  const onlyTypes = zipSync({ '[Content_Types].xml': wordCt, 'main.xml': strToU8('<w:document/>') });
  const onlyTypesStored = zipSync({ '[Content_Types].xml': [wordCt, { level: 0 }], 'main.xml': strToU8('<w:document/>') });
  const other = zipSync({ 'notes.txt': strToU8('hello') });
  const images = {};
  for (const n of ['clear.webp', 'photo.webp', 'drawing.bmp', 'drawing.gif', 'turned.avif', 'turned.heic']) {
    const p = join(appAssets, 'images', n);
    if (await exists(p)) images[n] = new Uint8Array(await readFile(p));
  }
  return { plain, mixed, many, encrypted, protectedPdf, certificate, damaged, docx, pptx, xlsx, epub, bare, onlyTypes, onlyTypesStored, other, images, miscounted: await miscountedPdf(), marked: await markedPdf(), scan: await scanPdf() };
}

/** A PNG of `w` x `h` pixels, stripes of colour (a stand-in for a scanned page). */
function stripesPng(w, h) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      raw[row + 1 + x * 3] = (x * 7 + y) & 255;
      raw[row + 2 + x * 3] = (y * 3) & 255;
      raw[row + 3 + x * 3] = ((x ^ y) * 5) & 255;
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Four A4 pages, each one large picture, as a scanned PDF is. */
async function scanPdf() {
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(stripesPng(1240, 1754));
  for (let i = 0; i < 4; i++) doc.addPage([595, 842]).drawImage(png, { x: 0, y: 0, width: 595, height: 842 });
  return doc.save();
}

/** Three pages (red, green, blue) under a page tree that says it holds five: the tools find three. */
async function miscountedPdf() {
  const doc = await PDFDocument.create();
  for (const color of [rgb(1, 0, 0), rgb(0, 0.6, 0), rgb(0, 0, 1)]) {
    doc.addPage([300, 400]).drawRectangle({ x: 0, y: 0, width: 300, height: 400, color });
  }
  doc.catalog.lookup(PDFName.of('Pages'), PDFDict).set(PDFName.of('Count'), PDFNumber.of(5));
  return doc.save({ useObjectStreams: false });
}

/**
 * A red page carrying Usugami's mark as PageMark.kt adds it: a "q" stream before the page's own
 * content and one after it that draws the mark's form (here a black square in the bottom-right
 * corner, x 190-290, y 10-110), each marked /UsugamiMark, and the form in the page's resources.
 */
async function markedPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  page.drawRectangle({ x: 0, y: 0, width: 300, height: 400, color: rgb(1, 0, 0) });
  const ctx = doc.context;
  const N = (s) => PDFName.of(s);
  const form = ctx.register(ctx.stream('0 g 0 0 1 1 re f\n', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], UsugamiMark: true }));
  const before = ctx.register(ctx.stream('q\n', { UsugamiMark: true }));
  const was = page.node.get(N('Contents'));
  const marker = ctx.obj({ Size: 10, Opacity: 100, Matrix: [100, 0, 0, 100, 190, 10], Name: N('UsugamiMark'), MadeXObjects: true });
  if (was) marker.set(N('Was'), was);
  const after = ctx.register(ctx.stream('Q\nq\n/Artifact <</Type /Pagination /Subtype /Watermark>> BDC\n100 0 0 100 190 10 cm\n/UsugamiMark Do\nEMC\nQ\n', { UsugamiMark: marker }));
  const own = was ? (was.asArray ? was.asArray() : [was]) : [];
  page.node.set(N('Contents'), ctx.obj([before, ...own, after]));
  const resources = page.node.Resources() ?? ctx.obj({});
  resources.set(N('XObject'), ctx.obj({ UsugamiMark: form }));
  page.node.set(N('Resources'), resources);
  return doc.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------------------------
// The test page: the site's styles and the kit, with the shell's strings loaded as at start.

const TEST_PAGE = `<!doctype html>
<html lang="en" dir="ltr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kit test</title>
<link rel="stylesheet" href="../assets/css/tokens.css">
<link rel="stylesheet" href="css/app.css">
<link rel="stylesheet" href="css/components.css">
</head><body><div id="root" class="page"></div>
<script type="module">
  const { initI18n, loadStrings } = await import('./js/core/i18n.js');
  await initI18n();
  await loadStrings('kit');
  const names = ['ui', 'files', 'pdfdoc', 'pagegrid', 'output', 'print', 'batch', 'errors', 'dom', 'i18n', 'icons'];
  const mods = await Promise.all(names.map((n) => import('./js/core/' + n + '.js')));
  window.kit = Object.fromEntries(names.map((n, i) => [n, mods[i]]));
  window.fx = {};
  window.log = [];
  window.bytesOf = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  window.b64Of = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  window.mount = (node) => { const r = document.getElementById('root'); r.replaceChildren(node); return node; };
  window.snacks = () => [...document.querySelectorAll('.ui-snackbar .ui-snackbar-text')].map((n) => n.textContent);
  window.kitReady = true;
</script></body></html>`;

async function openKit(page, url) {
  await page.route('**/app/kit-test.html', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: TEST_PAGE }));
  await page.goto(url + 'app/kit-test.html');
  await page.waitForFunction(() => window.kitReady === true);
}

async function put(page, fx) {
  for (const [k, v] of Object.entries(fx)) {
    if (v instanceof Uint8Array) await page.evaluate(([k, s]) => { window.fx[k] = window.bytesOf(s); }, [k, b64(v)]);
  }
  for (const [k, v] of Object.entries(fx.images ?? {})) await page.evaluate(([k, s]) => { window.fx['img_' + k] = window.bytesOf(s); }, [k, b64(v)]);
}

/** Waits until the snackbars on screen include one containing `text`. */
async function snackWith(page, text, timeout = 15000) {
  await page.waitForFunction((t) => window.snacks().some((s) => s.includes(t)), text, { timeout });
}

async function clearSnacks(page) {
  await page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()));
  await page.waitForTimeout(200);
}

const check = (name, cond, detail = '') => assert(cond, name + (detail ? ` (${detail})` : ''));

// ---------------------------------------------------------------------------------------------
// files.js

async function testFiles(page, fx) {
  // fflate is loaded only once a ZIP comes: files.js tells Office files and EPUBs apart without it
  // where it can (names, stored entries), and with it for files read by toFileItems.
  const zipLoaded = () => page.evaluate(() => performance.getEntriesByType('resource').some((e) => /vendor\/fflate\//.test(e.name)));
  check('fflate is not loaded at start', !(await zipLoaded()));
  // Nor pdf.js: pdfdoc.js loads it when a PDF is first opened (a tool shows without waiting for it).
  check('pdf.js is not loaded until a PDF is opened', !(await page.evaluate(() => performance.getEntriesByType('resource').some((e) => /pdf\.min\.mjs/.test(e.name)))));
  const kinds = () => page.evaluate(() => {
    const { fileKind } = kit.files;
    return { onlyTypes: fileKind({ name: 'x.bin', bytes: fx.onlyTypes }), onlyTypesStored: fileKind({ name: 'x.bin', bytes: fx.onlyTypesStored }), docx: fileKind({ name: 'r.zip', bytes: fx.docx }), epub: fileKind({ name: 'b.zip', bytes: fx.epub }) };
  });
  let z = await kinds();
  check('without fflate: names and stored entries tell', z.onlyTypes === 'other' && z.onlyTypesStored === 'docx' && z.docx === 'docx' && z.epub === 'epub', JSON.stringify(z));
  const viaItems = await page.evaluate(async () => (await kit.files.toFileItems([new File([fx.onlyTypes], 'x.bin')])).map((i) => kit.files.fileKind(i)));
  check('a ZIP read by toFileItems loads fflate and is told by its [Content_Types].xml', viaItems.join() === 'docx' && (await zipLoaded()), viaItems.join());
  z = await kinds();
  check('with fflate: compressed [Content_Types].xml read too', z.onlyTypes === 'docx' && z.onlyTypesStored === 'docx' && z.docx === 'docx' && z.epub === 'epub', JSON.stringify(z));

  const r = await page.evaluate(() => {
    const { fileKind, imageType, kindOfType, kindOfName, chosenKind } = kit.files;
    const k = (name, bytes, type = '') => fileKind({ name, type, bytes });
    const s = (t) => new TextEncoder().encode(t);
    const cat = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { out.set(x, i); i += x.length; } return out; };
    const ftyp = (major, ...compat) => {
      const size = 16 + 4 * compat.length;
      return cat(new Uint8Array([0, 0, 0, size]), s('ftyp' + major), new Uint8Array(4), s(compat.join('')), new Uint8Array(8));
    };
    const latin = (str) => Uint8Array.from(str, (c) => c.charCodeAt(0));
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0]);
    const out = {
      pdf: k('x.bin', fx.plain),
      pdfJunk: k('noname', cat(s('junk before the header\n'), fx.plain)),
      pdfAsPng: k('p.png', fx.plain, 'image/png'),
      pngNamedPdf: k('photo.pdf', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])),
      docx: k('report.zip', fx.docx),
      pptx: k('deck.bin', fx.pptx),
      xlsx: k('x', fx.xlsx),
      epub: k('book.zip', fx.epub),
      bare: k('noct.zip', fx.bare),
      otherZip: k('stuff.zip', fx.other),
      otherZipNamedDocx: k('a.docx', fx.other),
      damagedZip: k('b.pptx', cat(new Uint8Array([0x50, 0x4b, 3, 4]), s('garbage'))),
      oleDoc: k('old.doc', ole), oleXls: k('old.xls', ole), olePpt: k('old.ppt', ole), oleType: k('x', ole, 'application/msword'),
      text: k('notes.txt', s('hello')), textPdfName: k('x.pdf', s('hello')),
      byType: k('download', s('???'), 'application/epub+zip'),
      empty: k('', new Uint8Array(0)),
      // ImageFileTypeTest.picturesAreToldByTheirFirstBytes
      jpeg: imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])),
      png: imageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])),
      webp: imageType(latin('RIFF\0\0\0\0WEBPVP8 ')),
      gif: imageType(latin('GIF89a\u0001\0')),
      bmp: imageType(latin('BM\0\0\0\0\0\0\0\0' + '6\0\0\0(\0\0\0')),
      heic: imageType(ftyp('heic', 'mif1', 'heic')),
      mif1: imageType(ftyp('mif1', 'mif1')),
      avif: imageType(ftyp('avif', 'avif', 'mif1', 'miaf', 'MA1B')),
      avifCompat: imageType(ftyp('mif1', 'mif1', 'avif')),
      // ImageFileTypeTest.otherFilesAreNone
      none: [imageType(new Uint8Array(0)), imageType(ftyp('isom', 'isom', 'iso2', 'mp41')), imageType(latin('RIFF\0\0\0\0WAVEfmt ')),
        imageType(s('BMW cars and other things')), imageType(latin('II*\0\u0008\0\0\0')), imageType(cat(new Uint8Array([0x7f, 0xff, 0xff, 0xff]), s('ftypisom')))],
      heifKind: k('IMG_1.HEIC', ftyp('heic', 'mif1', 'heic')),
      // SharedFilesTest
      types: [kindOfType('application/pdf'), kindOfType('application/x-pdf'), kindOfType('image/jpeg'), kindOfType('image/heic'),
        kindOfType('application/vnd.openxmlformats-officedocument.wordprocessingml.document'), kindOfType('application/vnd.ms-word.document.macroEnabled.12'),
        kindOfType('application/msword'), kindOfType('application/vnd.openxmlformats-officedocument.presentationml.presentation'),
        kindOfType('application/vnd.ms-powerpoint'), kindOfType('application/epub+zip'),
        kindOfType('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), kindOfType('application/vnd.ms-excel'),
        kindOfType('text/plain'), kindOfType(null), kindOfType(' Application/PDF '), kindOfType('application/pdf; name="Report.pdf"'),
        kindOfType('APPLICATION/EPUB+ZIP'), kindOfType('application/octet-stream')],
      names: [kindOfName('Book.epub'), kindOfName('Report.DOCX'), kindOfName('Talk.pptx'), kindOfName('scan.final.pdf'), kindOfName('IMG_1234.JPG'),
        kindOfName('old.doc'), kindOfName('Budget.XLSX'), kindOfName('old.xls'), kindOfName('notes.txt'), kindOfName('README')],
      chosen: [chosenKind(['pdf']), chosenKind(['docx', 'pdf', 'docx', 'other']), chosenKind(['image', 'image', 'pdf', 'epub', 'other', 'other', 'other']),
        chosenKind(['other', 'epub']), chosenKind(['image', 'pdf']), chosenKind(['docx', 'pdf', 'docx', 'pdf']), chosenKind(['epub', 'image']),
        chosenKind(['pptx', 'docx', 'epub']), chosenKind(['epub', 'pptx']), chosenKind(['xlsx', 'epub']), chosenKind([]), chosenKind(['other', 'other'])],
      real: Object.fromEntries(Object.keys(fx).filter((n) => n.startsWith('img_')).map((n) => [n, [k(n.slice(4).replace(/\.\w+$/, ''), fx[n]), imageType(fx[n])]])),
    };
    return out;
  });
  const want = {
    pdf: 'pdf', pdfJunk: 'pdf', pdfAsPng: 'pdf', pngNamedPdf: 'image', docx: 'docx', pptx: 'pptx', xlsx: 'xlsx', epub: 'epub', bare: 'docx',
    otherZip: 'other', otherZipNamedDocx: 'docx', damagedZip: 'pptx', oleDoc: 'docx', oleXls: 'xlsx', olePpt: 'pptx', oleType: 'docx',
    text: 'other', textPdfName: 'pdf', byType: 'epub', empty: 'other',
    jpeg: 'jpeg', png: 'png', webp: 'webp', gif: 'gif', bmp: 'bmp', heic: 'heif', mif1: 'heif', avif: 'avif', avifCompat: 'avif', heifKind: 'image',
  };
  for (const [key, value] of Object.entries(want)) check(`fileKind/imageType ${key}`, r[key] === value, `got ${r[key]}`);
  check('imageType of other files is null', r.none.every((x) => x === null), JSON.stringify(r.none));
  check('kindOfType', JSON.stringify(r.types) === JSON.stringify(['pdf', 'pdf', 'image', 'image', 'docx', 'docx', 'docx', 'pptx', 'pptx', 'epub', 'xlsx', 'xlsx', null, null, 'pdf', 'pdf', 'epub', null]), JSON.stringify(r.types));
  check('kindOfName', JSON.stringify(r.names) === JSON.stringify(['epub', 'docx', 'pptx', 'pdf', 'image', 'docx', 'xlsx', 'xlsx', null, null]), JSON.stringify(r.names));
  check('chosenKind', JSON.stringify(r.chosen) === JSON.stringify(['pdf', 'docx', 'image', 'epub', 'pdf', 'pdf', 'image', 'docx', 'pptx', 'epub', null, null]), JSON.stringify(r.chosen));
  const realWant = { img_clear: 'webp', img_photo: 'webp', img_drawing: null };
  for (const [n, [kind, type]] of Object.entries(r.real)) {
    check(`app test image ${n} is an image`, kind === 'image', kind);
    if (n.includes('avif')) check('turned.avif is AVIF', type === 'avif', type);
    if (n.includes('heic')) check('turned.heic is HEIF', type === 'heif', type);
    if (n.includes('bmp')) check('drawing.bmp is BMP', type === 'bmp', type);
    if (n.includes('gif')) check('drawing.gif is GIF', type === 'gif', type);
    if (n.includes('webp')) check(`${n} is WebP`, type === 'webp', type);
  }
  void realWant;

  // Images: the picker offers Images to PDF's types, HEIC, HEIF and AVIF among them, after image/*.
  const imageAccept = await page.evaluate(() => kit.files.ACCEPT.image);
  check('ACCEPT.image names HEIC, HEIF and AVIF', imageAccept.startsWith('image/*,') && ['image/heic', 'image/heif', 'image/avif', '.heic', '.heif', '.avif', '.jpg', 'image/webp'].every((x) => imageAccept.split(',').includes(x)), imageAccept);
  await testPick(page, fx);
}

/**
 * pickFiles through the real <input type=file> (the browser's file chooser): the accept list,
 * several files, the camera and, with `cancel`, a cancelled pick.
 */
async function testPick(page, fx, { cancel = true } = {}) {
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.id = 'pick';
    b.textContent = 'pick';
    b.onclick = () => { window.picked = kit.files.pickFiles(window.pickOptions); };
    document.body.prepend(b);
  });
  // One file, as most tools pick.
  await page.evaluate(() => { window.pickOptions = { accept: 'pdf' }; });
  let [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick')]);
  check('pickFiles one', !chooser.isMultiple());
  await chooser.setFiles([{ name: 'Only.pdf', mimeType: 'application/pdf', buffer: Buffer.from(fx.plain) }]);
  let picked = await page.evaluate(async () => (await window.picked).map((f) => ({ name: f.name, size: f.size, kind: kit.files.fileKind(f) })));
  check('a file picked through the input arrives', picked.length === 1 && picked[0].name === 'Only.pdf' && picked[0].size === fx.plain.length && picked[0].kind === 'pdf', JSON.stringify(picked));

  await page.evaluate(() => { window.pickOptions = { accept: 'pdf', multiple: true }; });
  [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick')]);
  check('pickFiles multiple', chooser.isMultiple());
  const accept = await chooser.element().evaluate((i) => i.accept);
  check('pickFiles accept for pdf', accept.includes('application/pdf') && accept.includes('.pdf'), accept);
  await chooser.setFiles([
    { name: 'One.pdf', mimeType: 'application/pdf', buffer: Buffer.from(fx.plain) },
    { name: 'Two.docx', mimeType: '', buffer: Buffer.from(fx.docx) },
  ]);
  picked = await page.evaluate(async () => (await window.picked).map((f) => ({ name: f.name, type: f.type, size: f.size, isBytes: f.bytes instanceof Uint8Array, kind: kit.files.fileKind(f), first: f.bytes[0] })));
  check('pickFiles gives FileItems', picked.length === 2 && picked[0].name === 'One.pdf' && picked[0].isBytes && picked[0].size === fx.plain.length && picked[0].first === 0x25, JSON.stringify(picked));
  check('a FileItem without a type gets its kind\'s', picked[1].type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' && picked[1].kind === 'docx', JSON.stringify(picked[1]));
  // The camera; cancelled: nothing.
  await page.evaluate(() => { window.pickOptions = { accept: 'image', multiple: false, capture: 'environment' }; });
  [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick')]);
  const cam = await chooser.element().evaluate((i) => ({ capture: i.getAttribute('capture'), accept: i.accept, multiple: i.multiple }));
  check('capture opens the camera', cam.capture === 'environment' && cam.accept === 'image/*' && !cam.multiple, JSON.stringify(cam));
  if (cancel) {
    await chooser.setFiles([]);
    const none = await page.evaluate(async () => (await window.picked).length);
    check('a cancelled pick gives no files', none === 0);
  } else {
    await chooser.setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]) }]);
    const one = await page.evaluate(async () => (await window.picked).map((f) => f.type));
    check('a photo picked arrives', one.join() === 'image/png', one.join());
  }
  // A cancel followed late by the files (Firefox, as Playwright drives it, on a busy page sends
  // change up to half a second after cancel): the files still arrive.
  await page.evaluate(() => { window.pickOptions = { accept: 'pdf' }; });
  [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick')]);
  await chooser.element().evaluate((i) => i.dispatchEvent(new Event('cancel')));
  await page.evaluate(() => { const end = performance.now() + 800; while (performance.now() < end) { /* busy */ } });
  await chooser.setFiles([{ name: 'Late.pdf', mimeType: 'application/pdf', buffer: Buffer.from(fx.plain) }]);
  picked = await page.evaluate(async () => (await window.picked).map((f) => f.name));
  check('files that come late after a cancel are taken', picked.join() === 'Late.pdf', picked.join());
  // EPUB: "binary data" offered too on Android, as the app's picker (some providers don't know EPUB).
  await page.evaluate(() => { window.pickOptions = { accept: 'epub' }; });
  [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick')]);
  const epubAccept = await chooser.element().evaluate((i) => i.accept);
  await chooser.setFiles([{ name: 'book.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(fx.epub) }]);
  await page.evaluate(async () => { await window.picked; });
  await page.evaluate(() => Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36' }));
  [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#pick')]);
  const androidAccept = await chooser.element().evaluate((i) => i.accept);
  await chooser.setFiles([{ name: 'book.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(fx.epub) }]);
  picked = await page.evaluate(async () => (await window.picked).map((f) => f.name + ':' + kit.files.fileKind(f)));
  await page.evaluate(() => delete navigator.userAgent);
  check('the EPUB picker offers binary data on Android only', !epubAccept.includes('octet-stream') && epubAccept.includes('application/epub+zip')
    && androidAccept.split(',').includes('application/octet-stream') && androidAccept.includes('.epub'), `${epubAccept} | ${androidAccept}`);
  check('an e-book picked as binary data is an EPUB by its content', picked.join() === 'book.bin:epub', picked.join());
  const leftover = await page.evaluate(() => document.querySelectorAll('input[type=file]').length);
  check('the picker input is removed', leftover === 0);
  await page.evaluate(() => document.getElementById('pick').remove());
}

// ---------------------------------------------------------------------------------------------
// ui.js

async function testControls(page) {
  // Segmented buttons: a radio group, arrow keys choose.
  await page.evaluate(() => {
    window.log = [];
    const { segmented, chips, dropdown, switchRow, slider, textField, button } = kit.ui;
    const wrap = document.createElement('div');
    wrap.id = 'controls';
    window.seg = segmented({ label: 'Compression', value: 'rec', options: [{ value: 'less', label: 'Less' }, { value: 'rec', label: 'Recommended' }, { value: 'ext', label: 'Extreme' }], onChange: (v) => log.push('seg:' + v) });
    window.chip = chips({ label: 'Look', value: 'a', options: [{ value: 'a', label: 'Original' }, { value: 'b', label: 'Grayscale' }], onChange: (v) => log.push('chip:' + v) });
    window.drop = dropdown({ label: 'Page size', value: 'fit', options: [{ value: 'fit', label: 'Fit (same as image)', short: 'Fit' }, { value: 'a4', label: 'A4' }, { value: 'letter', label: 'US Letter' }], onChange: (v) => log.push('drop:' + v) });
    window.sw = switchRow({ label: 'Merge all images into one PDF', detail: 'One PDF with a page for each image', checked: true, onChange: (v) => log.push('sw:' + v) });
    window.sl = slider({ label: 'Opacity', min: 10, max: 100, step: 5, value: 50, format: (v) => v + '%', onChange: (v) => log.push('sl:' + v) });
    window.tf = textField({ label: 'File name', value: 'Report', suffix: '.pdf', helper: 'A helper', onInput: (v) => log.push('tf:' + v), onEnter: (v) => log.push('enter:' + v) });
    window.btns = [button({ label: 'Filled', icon: 'add' }), button({ label: 'Tonal', variant: 'tonal' }), button({ label: 'Outlined', variant: 'outlined' }), button({ label: 'Text', variant: 'text', disabled: true })];
    wrap.append(seg, chip, drop, sw, sl, tf, ...btns);
    mount(wrap);
  });
  let s = await page.evaluate(() => [...seg.querySelectorAll('[role=radio]')].map((b) => b.getAttribute('aria-checked') + b.tabIndex));
  check('segmented starts on its value, one tab stop', JSON.stringify(s) === JSON.stringify(['false-1', 'true0', 'false-1']), JSON.stringify(s));
  await page.click('#controls .ui-segment >> text=Less');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  s = await page.evaluate(() => ({ v: seg.value, log: log.slice(), focused: document.activeElement.textContent, role: seg.getAttribute('role') }));
  check('segmented by click and keys', s.v === 'ext' && s.log.join() === 'seg:less,seg:rec,seg:ext' && s.focused === 'Extreme' && s.role === 'radiogroup', JSON.stringify(s));
  await page.evaluate(() => seg.setValue('less'));
  check('segmented setValue tells nobody', await page.evaluate(() => seg.value === 'less' && log.length === 3));

  await page.click('#controls .ui-chip--filter >> text=Grayscale');
  s = await page.evaluate(() => ({ v: chip.value, checked: [...chip.querySelectorAll('[role=radio]')].map((b) => b.getAttribute('aria-checked')) }));
  check('chips choose', s.v === 'b' && s.checked.join() === 'false,true', JSON.stringify(s));

  // Dropdown chip: "Page size: Fit", a menu with the choice checked.
  check('dropdown shows the short value', (await page.textContent('#controls .ui-dropdown')).trim() === 'Page size: Fit');
  await page.click('#controls .ui-dropdown');
  let m = await page.evaluate(() => ({
    items: [...document.querySelectorAll('.ui-menu [role=menuitemradio]')].map((b) => b.textContent + ':' + b.getAttribute('aria-checked')),
    focused: document.activeElement.textContent, expanded: drop.getAttribute('aria-expanded'),
  }));
  check('dropdown menu', m.items.join('|') === 'Fit (same as image):true|A4:false|US Letter:false' && m.focused === 'Fit (same as image)' && m.expanded === 'true', JSON.stringify(m));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  m = await page.evaluate(() => ({ text: drop.textContent.trim(), log: log.slice(-1)[0], menu: !!document.querySelector('.ui-menu'), focus: document.activeElement === drop, expanded: drop.getAttribute('aria-expanded') }));
  check('dropdown chosen with keys', m.text === 'Page size: US Letter' && m.log === 'drop:letter' && !m.menu && m.focus && m.expanded === 'false', JSON.stringify(m));
  await page.click('#controls .ui-dropdown');
  await page.keyboard.press('Escape');
  check('Escape closes the menu, focus back', await page.evaluate(() => !document.querySelector('.ui-menu') && document.activeElement === drop));
  await page.click('#controls .ui-dropdown');
  await page.mouse.click(5, 770);
  check('a tap outside closes the menu', await page.evaluate(() => !document.querySelector('.ui-menu') && log.slice(-1)[0] === 'drop:letter'));
  // Where the menu goes sideways, as the app's DropdownMenu: its start at the button's start; near
  // the window's end, its end at the button's end (not 8 px from the window's edge); mirrored right
  // to left.
  m = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const at = (css, dir) => {
      const b = kit.ui.button({ label: 'Sort', variant: 'text' });
      b.style.cssText = 'position:fixed;top:100px;' + css;
      if (dir) b.dir = dir;
      document.body.append(b);
      const h = kit.ui.menu(b, [{ label: 'Name, A to Z' }, { label: 'Date taken, newest first' }]);
      const r = b.getBoundingClientRect();
      const s = h.el.getBoundingClientRect();
      const out = { start: Math.round(s.left - r.left), end: Math.round(s.right - r.right), origin: h.el.style.getPropertyValue('--ui-menu-origin') };
      h.close();
      b.remove();
      return out;
    };
    return { vw, left: at('left:16px'), right: at('right:52px'), rtlRight: at('right:16px', 'rtl'), rtlLeft: at('left:52px', 'rtl') };
  });
  check('a menu lines up with its button\'s start, or near the end with its end', m.left.start === 0 && m.right.end === 0 && m.right.start < 0 && m.rtlRight.end === 0 && m.rtlLeft.start === 0 && m.rtlLeft.end > 0
    && m.left.origin === 'top left' && m.right.origin === 'top right' && m.rtlRight.origin === 'top right' && m.rtlLeft.origin === 'top left', JSON.stringify(m));
  await page.evaluate(() => drop.setDisabled(true, 'Same as image'));
  check('dropdown off, with its note', await page.evaluate(() => drop.disabled && drop.textContent.trim() === 'Page size: Same as image'));

  // Switch: the whole row flips it, Space too.
  await page.click('#controls .ui-switch-label');
  s = await page.evaluate(() => ({ c: sw.checked, aria: sw.switch.getAttribute('aria-checked'), role: sw.switch.getAttribute('role'), name: document.getElementById(sw.switch.getAttribute('aria-labelledby')).textContent }));
  check('switch row flips', !s.c && s.aria === 'false' && s.role === 'switch' && s.name === 'Merge all images into one PDF', JSON.stringify(s));
  await page.keyboard.press('Space');
  check('Space flips the focused switch', await page.evaluate(() => sw.checked && log.slice(-2).join() === 'sw:false,sw:true'));
  await page.evaluate(() => sw.setLabel('One PDF per image'));
  s = await page.evaluate(() => ({ shown: sw.querySelector('.ui-switch-label').textContent, name: document.getElementById(sw.switch.getAttribute('aria-labelledby')).textContent, c: sw.checked }));
  check('switch row setLabel renames the switch', s.shown === 'One PDF per image' && s.name === 'One PDF per image' && s.c, JSON.stringify(s));

  // 48 px to tap: the segments fill the 48 px track (the thumb is 40 of it), and chips (40 px pills
  // 8 px apart) on wrapped rows each their own 48 px.
  s = await page.evaluate(() => {
    const at = (x, y) => document.elementFromPoint(x, y)?.closest('.ui-segment, .ui-chip');
    // Room around it, as a screen leaves (here the chips under it would reach up to it).
    seg.style.margin = '16px 0';
    const b = seg.querySelector('.ui-segment');
    const r = b.getBoundingClientRect();
    const track = seg.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const segTaps = [at(cx, track.top + 1.5) === b, at(cx, track.bottom - 1.5) === b, track.height];
    seg.style.margin = '';
    const narrow = kit.ui.chips({ label: 'Mode', value: 'a', options: ['Every page', 'Page ranges', 'Odd and even pages', 'Every N pages', 'Size'].map((label, i) => ({ value: 'abcde'[i], label })) });
    narrow.style.width = '220px';
    document.getElementById('controls').prepend(narrow);
    const list = [...narrow.querySelectorAll('.ui-chip')];
    const rows = [...new Set(list.map((c) => Math.round(c.getBoundingClientRect().top)))];
    const second = list.find((c) => Math.round(c.getBoundingClientRect().top) === rows[1]);
    const first = list[0].getBoundingClientRect();
    const sr = second.getBoundingClientRect();
    const out = {
      seg: segTaps,
      rows: rows.length, gap: Math.round(sr.top - first.bottom), pill: Math.round(first.height),
      chipTaps: [at(first.left + 8, first.bottom + 3) === list[0], at(sr.left + 8, sr.top - 3) === second],
    };
    narrow.remove();
    return out;
  });
  check('segmented buttons are 48 px to tap', s.seg[0] && s.seg[1] && s.seg[2] >= 48, JSON.stringify(s));
  check('wrapped chip rows are 48 px apart, each chip tapped on its own', s.rows >= 2 && s.pill === 40 && s.gap === 8 && s.chipTaps.every(Boolean), JSON.stringify(s));

  // Slider: keys move it, and a screen reader hears the formatted value.
  await page.focus('#controls .ui-slider-input');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  s = await page.evaluate(() => ({ v: sl.value, text: sl.input.getAttribute('aria-valuetext'), shown: sl.querySelector('.ui-slider-value').textContent, log: log.slice(-1)[0], type: sl.input.type }));
  check('slider', s.v === 60 && s.text === '60%' && s.shown === '60%' && s.log === 'sl:60' && s.type === 'range', JSON.stringify(s));

  // Text field: floating label, suffix, helper, error.
  await page.click('#controls .ui-field-input');
  await page.keyboard.press('End');
  await page.keyboard.type(' 2');
  await page.keyboard.press('Enter');
  s = await page.evaluate(() => ({ v: tf.value, log: log.slice(-2), suffix: getComputedStyle(tf.querySelector('.ui-field-suffix')).opacity, label: document.querySelector(`label[for="${tf.input.id}"]`).textContent, desc: tf.input.getAttribute('aria-describedby') }));
  check('text field typing and Enter', s.v === 'Report 2' && s.log.join() === 'tf:Report 2,enter:Report 2' && s.suffix === '1' && s.label === 'File name' && s.desc.split(' ').length === 2, JSON.stringify(s));
  // Browse mode reads the field once: its name, no suffix or label again after it; the suffix is
  // said in the description, "(.pdf)".
  s = await page.evaluate(() => ({
    hidden: tf.querySelector('.ui-field-suffix').getAttribute('aria-hidden'),
    said: document.getElementById(tf.input.getAttribute('aria-describedby').split(' ')[0]).textContent,
    labelFirst: !!(tf.querySelector('.ui-field-label').compareDocumentPosition(tf.input) & Node.DOCUMENT_POSITION_FOLLOWING),
  }));
  const snap = await page.locator('#controls .ui-field').first().ariaSnapshot();
  check('text field: suffix and label not read again after it', s.hidden === 'true' && s.said === '(.pdf)' && s.labelFirst && !/\.pdf/.test(snap) && (snap.match(/File name/g) ?? []).length === 1, JSON.stringify({ ...s, snap }));
  await page.evaluate(() => tf.setError('Use page numbers such as 1,3-5.'));
  s = await page.evaluate(() => ({ inv: tf.input.getAttribute('aria-invalid'), support: tf.querySelector('.ui-field-support').textContent, live: tf.querySelector('.ui-field-support').getAttribute('aria-live') }));
  check('text field error', s.inv === 'true' && s.support === 'Use page numbers such as 1,3-5.' && s.live === 'polite', JSON.stringify(s));
  await page.evaluate(() => tf.setError(null));
  check('text field error cleared, helper back', await page.evaluate(() => !tf.input.hasAttribute('aria-invalid') && tf.querySelector('.ui-field-support').textContent === 'A helper'));
  check('buttons are real buttons', await page.evaluate(() => btns.every((b) => b.tagName === 'BUTTON' && b.type === 'button') && btns[3].disabled));
}

async function testDialogs(page, { wide }) {
  await page.evaluate(() => {
    window.log = [];
    const opener = kit.ui.button({ label: 'Open dialog' });
    opener.id = 'opener';
    mount(opener);
  });
  // Alert dialog: focus inside, Tab stays inside, Escape dismisses, the focus goes back.
  await page.focus('#opener');
  await page.evaluate(() => { window.answer = kit.ui.alertDialog({ title: 'Start over?', message: 'Not saved yet.', confirm: 'Start over', dismiss: 'Cancel' }); });
  let d = await page.evaluate(() => {
    const dlg = document.querySelector('dialog.ui-dialog[open]');
    return { role: dlg?.getAttribute('role'), modal: dlg?.matches(':modal'), focused: document.activeElement.textContent, label: document.getElementById(dlg.getAttribute('aria-labelledby')).textContent };
  });
  check('alert dialog opens with the focus inside', d.role === 'alertdialog' && d.modal && d.focused === 'Start over' && d.label === 'Start over?', JSON.stringify(d));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  d = await page.evaluate(() => ({ inside: !!document.activeElement.closest('dialog'), text: document.activeElement.textContent }));
  check('Tab stays in the dialog', d.inside, JSON.stringify(d));
  await page.keyboard.press('Escape');
  d = await page.evaluate(async () => ({ answer: await window.answer, focus: document.activeElement.id, open: !!document.querySelector('dialog[open]') }));
  check('Escape dismisses, focus returns', d.answer === false && d.focus === 'opener' && !d.open, JSON.stringify(d));
  await page.evaluate(() => { window.answer = kit.ui.alertDialog({ title: 'Remove?', message: 'Gone for good.', confirm: 'Remove', dismiss: 'Keep', destructive: true }); });
  check('a destructive dialog starts on the safe button', (await page.evaluate(() => document.activeElement.textContent)) === 'Keep');
  // Measured once the dialog has grown in (it opens from 0.9).
  const sized = () => page.waitForTimeout(400).then(() => page.evaluate(() => {
    const q = (s) => document.querySelector('dialog[open] ' + s).getBoundingClientRect();
    return { w: Math.round(q('.ui-alert').width), gap: Math.round(q('.ui-dialog-actions').top - q(document.querySelector('dialog[open] .ui-dialog-body') ? '.ui-dialog-body' : '.ui-dialog-title').bottom) };
  }));
  const withMessage = await sized();
  await page.click('dialog[open] .ui-btn:has-text("Remove")');
  check('confirm resolves true', await page.evaluate(() => window.answer) === true);
  await page.waitForTimeout(250);
  // A question with no message (the app's AlertDialog with no text): as wide as its title and
  // buttons (280 px at least), the buttons the title's 16 px under it; one with a message as before.
  await page.evaluate(() => { window.answer = kit.ui.alertDialog({ title: 'Discard your changes?', confirm: 'Discard', dismiss: 'Keep', destructive: true }); });
  const bare = await sized();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.answer);
  await page.waitForTimeout(250);
  check('a dialog with no message fits its content, its buttons 16 px under the title', bare.w >= 280 && bare.w < 300 && bare.gap === 16
    && withMessage.gap === 24 && withMessage.w === (wide ? 560 : 280), JSON.stringify({ bare, withMessage }));
  // A message that is controls (Settings' list of choices) isn't read out whole as the description.
  await page.evaluate(() => {
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    list.textContent = 'System default Light Dark';
    window.answer = kit.ui.alertDialog({ title: 'Appearance', message: list, confirm: 'Cancel', describe: false });
  });
  d = await page.evaluate(() => ({ desc: document.querySelector('dialog.ui-dialog[open]').getAttribute('aria-describedby') }));
  check('describe: false leaves the dialog without a description', d.desc === null, JSON.stringify(d));
  // Back closes the dialog on top first (the router asks closeTopOverlay), as Android's does.
  d = await page.evaluate(async () => ({ closed: kit.ui.closeTopOverlay(), answer: await window.answer, again: kit.ui.closeTopOverlay() }));
  check('closeTopOverlay dismisses the dialog on top, then finds nothing', d.closed === true && d.answer === false && d.again === false, JSON.stringify(d));
  await page.waitForTimeout(250);

  // Bottom sheet: from the bottom at every width, at most 640 px wide and centred.
  await page.evaluate(() => {
    const { bottomSheet, button, switchRow } = kit.ui;
    window.sheet = bottomSheet({
      title: 'Create PDF',
      content: [switchRow({ label: 'Merge all images into one PDF', checked: true }), kit.ui.textField({ label: 'File name', value: 'Usugami_20261109', suffix: '.pdf' })],
      actions: [button({ label: 'Create PDF' })],
      onClose: () => log.push('sheet closed'),
    });
  });
  // Measured once it has slid in: a slow machine can still be sliding it after a fixed wait.
  await page.evaluate(() => Promise.all(sheet.el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await page.waitForTimeout(100);
  const box = await page.evaluate(() => { const r = sheet.el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, vh: innerHeight, handle: getComputedStyle(sheet.el.querySelector('.ui-sheet-handle')).display }; });
  if (wide) check('on wide screens the sheet is at the bottom too, 640 px wide and centred', Math.abs(box.bottom - box.vh) < 2 && Math.round(box.right - box.left) === 640 && Math.abs((box.left + box.right) / 2 - box.vw / 2) < 2 && box.handle !== 'none', JSON.stringify(box));
  else check('sheet comes from the bottom on phones', Math.abs(box.bottom - box.vh) < 2 && box.left === 0 && box.handle !== 'none', JSON.stringify(box));
  await page.screenshot({ path: join(shots, `sheet-${wide ? 'desktop' : 'phone'}.png`) });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Escape closes the sheet', await page.evaluate(() => !document.querySelector('dialog[open]') && log.includes('sheet closed')));
  if (!wide) {
    // Its handle is a button for screen readers on touch screens (no Escape there), out of the
    // Tab order, so the focus still starts on the sheet's first control.
    await page.evaluate(() => { window.sheet = kit.ui.bottomSheet({ title: 'Handle', content: [kit.ui.switchRow({ label: 'One', checked: true })], onClose: () => log.push('handle closed') }); });
    await page.waitForTimeout(350);
    d = await page.evaluate(() => {
      const hb = sheet.el.querySelector('.ui-sheet-handle');
      const r = hb.getBoundingClientRect();
      return { tag: hb.tagName, name: hb.getAttribute('aria-label'), tab: hb.tabIndex, w: r.width, focus: document.activeElement.getAttribute('role') };
    });
    check('the sheet handle is a Close button', d.tag === 'BUTTON' && d.name === 'Close' && d.tab === -1 && d.w >= 48 && d.focus === 'switch', JSON.stringify(d));
    await page.evaluate(() => sheet.el.querySelector('.ui-sheet-handle').click());
    await page.waitForTimeout(300);
    check('the handle closes the sheet', await page.evaluate(() => !document.querySelector('dialog[open]') && log.includes('handle closed')));
    // Back (closeTopOverlay) closes a sheet too.
    await page.evaluate(() => { window.sheet = kit.ui.bottomSheet({ title: 'Back', content: 'Body', onClose: () => log.push('back closed') }); });
    await page.waitForTimeout(100);
    check('closeTopOverlay closes a sheet', await page.evaluate(() => kit.ui.closeTopOverlay()));
    await page.waitForTimeout(300);
    check('the sheet is gone after Back', await page.evaluate(() => !document.querySelector('dialog[open]') && log.includes('back closed')));

    // Swiping the handle down closes it.
    await page.evaluate(() => { window.sheet = kit.ui.bottomSheet({ title: 'Swipe me', content: 'Body', onClose: () => log.push('swiped') }); });
    await page.waitForTimeout(350);
    const h = await page.evaluate(() => { const r = sheet.el.querySelector('.ui-sheet-head').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 10 }; });
    await page.mouse.move(h.x, h.y);
    await page.mouse.down();
    // Down past a third of its height, staying on the screen.
    const room = await page.evaluate(() => innerHeight - 4);
    await page.mouse.move(h.x, Math.min(room, h.y + 60), { steps: 6 });
    await page.mouse.move(h.x, Math.min(room, h.y + 110), { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(350);
    check('swiping the sheet down closes it', await page.evaluate(() => log.includes('swiped')));
  }

  // Progress dialog: only after its delay; Cancel says "Cancelling…".
  // With no line to show, just the bar: no empty slot (and gap) under it, as the app's for one PDF.
  d = await page.evaluate(() => {
    const one = kit.ui.progressDialog({ title: 'Working on your PDF…', delay: 0 });
    const body = one.el.querySelector('.ui-dialog-body');
    const bar = body.querySelector('.ui-progress');
    const r = { room: body.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom, text: getComputedStyle(one.el.querySelector('.ui-progress-text')).display };
    one.update(null, 'PDF 1 of 2');
    r.label = getComputedStyle(one.el.querySelector('.ui-progress-label')).color === getComputedStyle(body).color;
    r.textAfter = getComputedStyle(one.el.querySelector('.ui-progress-text')).display;
    one.close();
    return r;
  });
  check('progress dialog without lines is its bar alone; "PDF 1 of 2" in the dialog text colour', Math.abs(d.room) < 0.5 && d.text === 'none' && d.textAfter !== 'none' && d.label, JSON.stringify(d));
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await page.evaluate(() => {
    window.pd = kit.ui.progressDialog({ title: 'Working on your PDFs…', onCancel: () => log.push('cancel') });
    pd.update(0.25, 'PDF 2 of 5', 'Report.pdf');
  });
  const early = await page.evaluate(() => getComputedStyle(document.querySelector('.ui-progress-dialog')).visibility);
  await page.waitForTimeout(500);
  d = await page.evaluate(() => {
    const surf = document.querySelector('.ui-progress-dialog');
    return { vis: getComputedStyle(surf).visibility, label: surf.querySelector('.ui-progress-label').textContent, live: surf.querySelector('.ui-progress-label').getAttribute('aria-live'), detail: surf.querySelector('.ui-progress-detail').textContent, now: surf.querySelector('[role=progressbar]').getAttribute('aria-valuenow') };
  });
  check('progress dialog waits, then shows', early === 'hidden' && d.vis === 'visible' && d.label === 'PDF 2 of 5' && d.live === 'polite' && d.detail === 'Report.pdf' && d.now === '25', JSON.stringify({ early, ...d }));
  // Cancel takes the focus once the dialog shows (it can't while the dialog is invisible).
  check('Cancel has the focus once the progress dialog shows', await page.evaluate(() => document.activeElement?.textContent === 'Cancel' && !!document.activeElement.closest('.ui-progress-dialog')));
  // A third line (the page being made), not read out; the others stay as they are.
  await page.evaluate(() => pd.update(0.5, undefined, undefined, 'Page 3'));
  d = await page.evaluate(() => {
    const step = document.querySelector('.ui-progress-dialog .ui-progress-step');
    return { step: step.textContent, hidden: step.hidden, live: step.getAttribute('aria-live'), label: document.querySelector('.ui-progress-label').textContent };
  });
  check('progress dialog: a step line under the others, not live', d.step === 'Page 3' && !d.hidden && d.live === null && d.label === 'PDF 2 of 5', JSON.stringify(d));
  await page.evaluate(() => pd.setStep(null));
  check('setStep(null) hides it', await page.evaluate(() => document.querySelector('.ui-progress-step').hidden));
  check('closeTopOverlay leaves the progress dialog', await page.evaluate(() => !kit.ui.closeTopOverlay() && !!document.querySelector('dialog[open]:not(.is-closing)')));
  if (!wide) await page.screenshot({ path: join(shots, 'progress-phone.png') });
  await page.keyboard.press('Escape');
  check('Escape doesn\'t cancel work', await page.evaluate(() => !!document.querySelector('dialog[open]') && !log.includes('cancel')));
  await page.click('dialog[open] .ui-btn:has-text("Cancel")');
  d = await page.evaluate(() => ({ log: log.slice(), btn: document.querySelector('.ui-progress-dialog .ui-btn').textContent, off: document.querySelector('.ui-progress-dialog .ui-btn').disabled }));
  check('Cancel', d.log.includes('cancel') && d.btn === 'Cancelling…' && d.off, JSON.stringify(d));
  await page.evaluate(() => pd.close());
  await page.waitForTimeout(250);

  // Snackbars: one at a time, announced, with an action.
  await page.evaluate(() => {
    window.s1 = kit.ui.snackbar('Saved', { duration: 600 });
    window.s2 = kit.ui.snackbar('Saved to Downloads as Report.pdf', { action: 'Undo', onAction: () => log.push('undo') });
  });
  await page.waitForTimeout(120);
  d = await page.evaluate(() => ({ shown: window.snacks(), announced: document.getElementById('announcer')?.textContent }));
  check('one snackbar at a time, announced', d.shown.join('|') === 'Saved' && d.announced === 'Saved', JSON.stringify(d));
  await page.waitForTimeout(1000);
  check('the next one follows', (await page.evaluate(() => window.snacks())).join('|') === 'Saved to Downloads as Report.pdf');
  await page.click('.ui-snackbar-action');
  check('snackbar action', await page.evaluate(async () => (await s2.result) === 'action' && log.includes('undo')));
  await page.waitForTimeout(250);

  // Password dialog on its own: wrong says so, Open PDF is off while empty.
  await page.evaluate(() => { window.pw = kit.ui.passwordDialog({ fileName: 'statement.pdf', wrong: true }); });
  d = await page.evaluate(() => {
    const dlg = document.querySelector('dialog[open]');
    return { body: dlg.querySelector('.ui-dialog-body p').textContent, err: dlg.querySelector('.ui-field-support').textContent, type: dlg.querySelector('input').type, focus: document.activeElement === dlg.querySelector('input'), ok: [...dlg.querySelectorAll('.ui-btn')].map((b) => b.textContent + ':' + b.disabled).join() };
  });
  check('password dialog', d.body === '"statement.pdf" is protected. Enter its password to continue.' && d.err === "That password didn't open the PDF." && d.type === 'password' && d.focus && d.ok === 'Cancel:false,Open PDF:true', JSON.stringify(d));
  await page.keyboard.type('x');
  d = await page.evaluate(() => ({ err: document.querySelector('dialog[open] .ui-field-support').textContent, ok: document.querySelector('dialog[open] .ui-dialog-actions .ui-btn:last-child').disabled }));
  check('typing clears the error and allows Open PDF', d.err === '' && !d.ok, JSON.stringify(d));
  await page.keyboard.press('Enter');
  check('Enter gives the password', (await page.evaluate(() => window.pw)) === 'x');
  await page.waitForTimeout(250);

  // A long file name in a snackbar wraps inside the bar, at phone width.
  await page.evaluate(() => { window.longSnack = kit.ui.snackbar('Saved to Downloads as PXL_20261109_153012345.PORTRAIT_compressed.pdf'); });
  await page.waitForTimeout(400);
  d = await page.evaluate(() => {
    const bar = window.longSnack.getBoundingClientRect();
    const text = window.longSnack.querySelector('.ui-snackbar-text').getBoundingClientRect();
    return { bar: [bar.left, bar.right], text: [text.left, text.right] };
  });
  check('a long name in a snackbar stays inside it', d.text[0] >= d.bar[0] - 0.5 && d.text[1] <= d.bar[1] + 0.5, JSON.stringify(d));
  await page.evaluate(() => window.longSnack.dismiss());
  await page.waitForTimeout(250);

  if (!wide) {
    // 400 % zoom (320 x 256): the password dialog scrolls whole, its field in view.
    const size = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 256 });
    await page.evaluate(() => { window.pw = kit.ui.passwordDialog({ fileName: 'statement.pdf' }); });
    await page.waitForTimeout(400);
    d = await page.evaluate(() => {
      const input = document.querySelector('dialog[open] input');
      const r = input.getBoundingClientRect();
      const body = document.querySelector('dialog[open] .ui-dialog-body');
      return { top: r.top, bottom: r.bottom, vh: innerHeight, body: body.clientHeight, bodyScroll: body.scrollHeight, focus: document.activeElement === input };
    });
    check('a very short window: the password field is in view', d.top >= 0 && d.bottom <= d.vh && d.body >= d.bodyScroll - 1 && d.focus, JSON.stringify(d));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    await page.setViewportSize(size);
  }
}

async function testCardsAndDrop(page) {
  await page.evaluate(() => {
    window.log = [];
    const { card, listItem, fileCard, emptyState, sectionHeading, topBar } = kit.ui;
    const c = document.createElement('div');
    c.id = 'cards';
    window.bar = topBar({ title: 'Split PDF', onBack: () => log.push('back'), actions: [{ icon: 'undo', label: 'Undo', onClick: () => log.push('undo') }], menu: [{ label: 'Sort A to Z', onClick: () => log.push('sort') }] });
    const canvas = document.createElement('canvas');
    canvas.width = 58; canvas.height = 78;
    const g = canvas.getContext('2d'); g.fillStyle = '#d00'; g.fillRect(0, 0, 58, 78);
    window.fc = fileCard({ name: 'A rather long file name for a report that wraps.pdf', detail: '3 pages · 619 kB', thumbnail: new Promise((r) => setTimeout(() => r(canvas), 50)), onRemove: () => log.push('remove') });
    window.empty = emptyState({ icon: 'add', title: 'Choose PDF', detail: 'You can choose several at once.', onClick: () => log.push('pick'), onFiles: (items) => log.push('dropped:' + items.map((i) => i.name).join('+')), accept: 'pdf' });
    c.append(bar, sectionHeading('Organize'), card({ icon: 'splitscreen', title: 'Split PDF', detail: 'Extract pages or split into smaller files', onClick: () => log.push('card') }),
      listItem({ icon: 'language', title: 'Language', detail: 'English', onClick: () => log.push('list') }), fc, empty);
    mount(c);
  });
  await page.click('#cards .ui-card-main');
  await page.click('#cards .ui-list-main');
  await page.click('#cards [aria-label="Remove A rather long file name for a report that wraps.pdf"]');
  await page.click('#cards [aria-label="Back"]');
  await page.click('#cards [aria-label="Undo"]');
  await page.click('#cards [aria-label="More options"]');
  await page.click('.ui-menu >> text=Sort A to Z');
  await page.click('#cards .ui-empty');
  let r = await page.evaluate(() => ({ log: log.join(), thumb: !!fc.querySelector('.ui-file-thumb canvas'), h1: bar.querySelector('h1').textContent }));
  check('cards, list items, file card, top bar and empty state', r.log === 'card,list,remove,back,undo,sort,pick' && r.thumb && r.h1 === 'Split PDF', JSON.stringify(r));

  // Dropping files: those of the kind asked for are taken, the others named.
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([fx.plain], 'Good.pdf', { type: 'application/pdf' }));
    dt.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    empty.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
    window.over = empty.classList.contains('is-dragover');
    // Lilac while files are held over it: its secondary text in onLilacVariant, not onSurfaceVariant.
    const probe = document.createElement('i');
    probe.style.color = 'var(--u-on-lilac-variant)';
    empty.append(probe);
    window.overDetail = [...empty.querySelectorAll('.ui-empty-detail, .ui-empty-drop')].map((n) => getComputedStyle(n).color === getComputedStyle(probe).color);
    probe.remove();
    empty.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => log.some((l) => l.startsWith('dropped:')));
  await snackWith(page, "Usugami can't open notes.txt, so it was left out.");
  r = await page.evaluate(() => ({ over: window.over, overDetail: window.overDetail, after: empty.classList.contains('is-dragover'), log: log.slice(-1)[0] }));
  check('drop zone', r.over && !r.after && r.log === 'dropped:Good.pdf', JSON.stringify(r));
  check('drop zone: secondary text on lilac in onLilacVariant', r.overDetail.length > 0 && r.overDetail.every(Boolean), JSON.stringify(r.overDetail));
  await clearSnacks(page);
  // Pasting a file while it shows.
  await page.evaluate(() => {
    document.activeElement?.blur();
    const dt = new DataTransfer();
    dt.items.add(new File([fx.plain], 'Pasted.pdf', { type: 'application/pdf' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => log.includes('dropped:Pasted.pdf'));

  // A zone taken off the page for a while (a result screen in its place, with no zone of its own)
  // takes a paste again once it is back: a paste meanwhile finds nothing and loses nothing.
  await page.evaluate(() => {
    const cards = document.getElementById('cards');
    window.away = document.createElement('div');
    window.away.id = 'away';
    cards.replaceWith(window.away);
    window.cardsShelved = cards;
    window.pasteNamed = (name) => {
      const dt = new DataTransfer();
      dt.items.add(new File([fx.plain], name, { type: 'application/pdf' }));
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    };
    window.pasteNamed('While away.pdf');
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    window.away.replaceWith(window.cardsShelved);
    window.pasteNamed('Back again.pdf');
  });
  await page.waitForFunction(() => log.includes('dropped:Back again.pdf'), null, { timeout: 3000 }).catch(() => {});
  r = await page.evaluate(() => ({ back: log.includes('dropped:Back again.pdf'), away: log.includes('dropped:While away.pdf') }));
  check('a zone back on the page takes a paste again', r.back && !r.away, JSON.stringify(r));

  // A drop zone inside another: the inner one takes the files, and the outer one lets go of its
  // highlight too (Merge's empty card on its page).
  r = await page.evaluate(() => {
    window.log = [];
    const outer = document.createElement('div');
    outer.id = 'outer';
    const inner = kit.ui.emptyState({ title: 'Add PDFs', onFiles: (items) => log.push('inner:' + items.length), accept: 'pdf' });
    outer.append(inner);
    kit.ui.dropZone(outer, { accept: 'pdf', onFiles: (items) => log.push('outer:' + items.length) });
    document.getElementById('cards').append(outer);
    const dt = new DataTransfer();
    dt.items.add(new File([fx.plain], 'Nested.pdf', { type: 'application/pdf' }));
    inner.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
    const during = [outer.classList.contains('is-dragover'), inner.classList.contains('is-dragover')];
    inner.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    return { during, after: [outer.classList.contains('is-dragover'), inner.classList.contains('is-dragover')] };
  });
  await page.waitForFunction(() => log.length >= 1);
  await page.waitForTimeout(100);
  const nestedLog = await page.evaluate(() => log.join());
  check('nested drop zones: the inner takes the files, both let go', r.during.every(Boolean) && !r.after[0] && !r.after[1] && nestedLog === 'inner:1', JSON.stringify({ ...r, nestedLog }));

  // A menu left open when the screen goes (Back) is taken away with it.
  await page.click('#cards [aria-label="More options"]');
  r = await page.evaluate(() => ({ open: !!document.querySelector('.ui-menu'), closed: kit.ui.closeMenu(), left: !!document.querySelector('.ui-menu, .ui-menu-scrim'), again: kit.ui.closeMenu() }));
  check('closeMenu takes the menu and its scrim away', r.open && r.closed && !r.left && !r.again, JSON.stringify(r));
  await page.click('#cards [aria-label="More options"]');
  r = await page.evaluate(() => ({ closed: kit.ui.closeTopOverlay(), left: !!document.querySelector('.ui-menu, .ui-menu-scrim'), focus: document.activeElement?.getAttribute('aria-label') }));
  check('closeTopOverlay closes an open menu first, focus back on its button', r.closed && !r.left && r.focus === 'More options', JSON.stringify(r));
}

// ---------------------------------------------------------------------------------------------
// pdfdoc.js

async function testPdfDoc(page, fx) {
  let r = await page.evaluate(async () => {
    const src = await kit.pdfdoc.openPdf({ name: 'plain.pdf', type: 'application/pdf', size: fx.plain.length, bytes: fx.plain });
    window.plainSrc = src;
    const sizes = [await src.pageSize(0), await src.pageSize(1), await src.pageSize(2)];
    const c = await src.thumbnail(0, 100);
    const px = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
    const corner = c.getContext('2d').getImageData(1, 1, 1, 1).data;
    const turned = await src.thumbnail(1, 100);
    const t0 = performance.now();
    const again = await src.thumbnail(0, 100);
    const cachedMs = performance.now() - t0;
    const doc = await src.pdfjs();
    return {
      count: src.pageCount, password: src.password, name: src.name, size: src.size, sizes, w: c.width, h: c.height, dpr: devicePixelRatio,
      center: [...px], corner: [...corner], turned: [turned.width, turned.height], cachedMs, same: again !== c && again.width === c.width, numPages: doc.numPages,
    };
  });
  check('openPdf counts pages', r.count === 3 && r.password === '' && r.name === 'plain.pdf' && r.numPages === 3, JSON.stringify(r));
  check('pageSize with rotation', r.sizes[0].width === 595 && r.sizes[0].height === 842 && r.sizes[0].rotation === 0
    && r.sizes[1].rotation === 90 && r.sizes[1].width === 595 && r.sizes[1].height === 842 && r.sizes[1].viewWidth === 842, JSON.stringify(r.sizes));
  check('thumbnail at the screen density, fitting its box', r.w <= Math.round(100 * r.dpr) && r.h <= Math.round(100 * 4 / 3 * r.dpr) + 1 && r.h > r.w, `${r.w}x${r.h} @${r.dpr}`);
  check('thumbnail drawn by pdf.js (red in the middle, white paper)', r.center[0] > 200 && r.center[1] < 60 && r.center[2] < 60 && r.corner.every((v) => v > 240), JSON.stringify([r.center, r.corner]));
  check('a turned page is drawn turned', r.turned[1] > r.turned[0], JSON.stringify(r.turned));
  check('thumbnails are cached, each a canvas of its own', r.cachedMs < 30 && r.same, String(r.cachedMs));

  r = await page.evaluate(async () => {
    const ac = new AbortController();
    const p = plainSrc.thumbnail(2, 300, { signal: ac.signal });
    ac.abort();
    try { await p; return 'drawn'; } catch (e) { return e.name; }
  });
  check('a thumbnail no longer wanted is dropped', r === 'CancelledError', r);

  // pdf.js keeps nothing of a page drawn (its operator list, its decoded images, full size for a
  // scanned page) once the thumbnail is made: the pages are cleaned up.
  r = await page.evaluate(async () => {
    const src = await kit.pdfdoc.openPdf({ name: 'scan.pdf', bytes: fx.scan });
    for (let i = 0; i < src.pageCount; i++) await src.thumbnail(i, 112);
    await src.render(0, { cssWidth: 300 });
    const doc = await src.pdfjs();
    const kept = [];
    for (let i = 0; i < src.pageCount; i++) {
      const p = await doc.getPage(i + 1);
      kept.push(p._intentStates?.size ?? 0);
    }
    src.close();
    return { pages: src.pageCount, kept };
  });
  check('drawn pages keep nothing in pdf.js', r.pages === 4 && r.kept.every((n) => n === 0), JSON.stringify(r));

  // A PDF with a password: asked for, a wrong one said in the dialog, the right one opens it.
  for (const [label, key, pw] of [['pdf-lib encrypted', 'encrypted', 'test123'], ['the app\'s protected.pdf', 'protectedPdf', 'test123']]) {
    if (!(await page.evaluate((k) => !!fx[k], key))) continue;
    await page.evaluate((k) => { window.opening = kit.pdfdoc.openPdf({ name: 'statement.pdf', type: 'application/pdf', size: fx[k].length, bytes: fx[k] }); }, key);
    await page.waitForSelector('dialog[open] input[type=password]');
    check(`${label}: password asked`, (await page.textContent('dialog[open] .ui-dialog-title')) === 'PDF password');
    await page.fill('dialog[open] input[type=password]', 'wrong');
    await page.click('dialog[open] .ui-btn:has-text("Open PDF")');
    await page.waitForFunction(() => document.querySelector('dialog[open] .ui-field-support')?.textContent === "That password didn't open the PDF.");
    const still = await page.evaluate(() => ({ open: !!document.querySelector('dialog[open]'), invalid: document.querySelector('dialog[open] input').getAttribute('aria-invalid') }));
    check(`${label}: a wrong password says so and asks again`, still.open && still.invalid === 'true', JSON.stringify(still));
    await page.fill('dialog[open] input[type=password]', pw);
    await page.keyboard.press('Enter');
    r = await page.evaluate(async () => {
      const src = await window.opening;
      const c = await src.thumbnail(0, 80);
      const px = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
      const out = { count: src.pageCount, password: src.password, px: [...px], dialog: !!document.querySelector('dialog[open]') };
      src.close();
      return out;
    });
    check(`${label}: the right password opens it`, r.password === pw && r.count >= 1 && !r.dialog, JSON.stringify(r));
    if (key === 'encrypted') check('its pages are drawn', r.px[0] > 200 && r.px[1] < 60, JSON.stringify(r.px));
  }
  // Cancel: null.
  await page.evaluate(() => { window.opening = kit.pdfdoc.openPdf({ name: 'locked.pdf', bytes: fx.encrypted }); });
  await page.waitForSelector('dialog[open] input[type=password]');
  await page.click('dialog[open] .ui-btn:has-text("Cancel")');
  check('cancelling the password gives null', (await page.evaluate(() => window.opening)) === null);
  r = await page.evaluate(async () => {
    const out = {};
    try { await kit.pdfdoc.openPdf({ name: 'locked.pdf', bytes: fx.encrypted }, { ask: false }); } catch (e) { out.noAsk = e.name + ':' + e.wrong; }
    try { await kit.pdfdoc.openPdf({ name: 'locked.pdf', bytes: fx.encrypted }, { ask: false, password: 'nope' }); } catch (e) { out.wrong = e.name + ':' + e.wrong; }
    out.given = (await kit.pdfdoc.openPdf({ name: 'locked.pdf', bytes: fx.encrypted }, { password: 'test123' }))?.pageCount;
    try { await kit.pdfdoc.openPdf({ name: 'bad.pdf', bytes: fx.damaged }); } catch (e) { out.damaged = e.key; }
    try { await kit.pdfdoc.openPdf({ name: 'empty.pdf', bytes: new Uint8Array(0) }); } catch (e) { out.empty = e.key; }
    if (fx.certificate) try { await kit.pdfdoc.openPdf({ name: 'cert.pdf', bytes: fx.certificate }); out.cert = 'opened'; } catch (e) { out.cert = e.key; }
    return out;
  });
  check('ask: false throws PasswordError', r.noAsk === 'PasswordError:false' && r.wrong === 'PasswordError:true', JSON.stringify(r));
  check('a password given opens it', r.given === 2, JSON.stringify(r));
  check('a damaged PDF fails clearly', r.damaged === 'pdf_import_failed' && r.empty === 'pdf_import_failed', JSON.stringify(r));
  if (fx.certificate) check('a certificate-locked PDF says so', r.cert === 'pdf_certificate_unsupported', JSON.stringify(r));

  // Several: one at a time, failures named together.
  await page.evaluate(() => {
    window.many = kit.pdfdoc.openPdfs([
      { name: 'a.pdf', bytes: fx.plain }, { name: 'bad.pdf', bytes: fx.damaged }, { name: 'locked.pdf', bytes: fx.encrypted }, { name: 'worse.pdf', bytes: new Uint8Array([1, 2, 3]) },
    ]);
  });
  await page.waitForSelector('dialog[open] input[type=password]');
  await page.click('dialog[open] .ui-btn:has-text("Cancel")');
  r = await page.evaluate(async () => { const m = await window.many; return { sources: m.sources.map((s) => s.name), failed: m.failed.map((f) => f.item.name) }; });
  check('openPdfs', r.sources.join() === 'a.pdf' && r.failed.join() === 'bad.pdf,worse.pdf', JSON.stringify(r));
  await snackWith(page, "bad.pdf, worse.pdf: Couldn't open these PDFs. They may be damaged or unsupported.");
  await clearSnacks(page);
  // Many: the first three named and the others counted (NameList.kt), so the message stays short.
  await page.evaluate(() => kit.pdfdoc.reportFileProblems(['1.pdf', '2.pdf', '3.pdf', '4.pdf', '5.pdf', '6.pdf'].map((name) => ({ name, error: new Error('x') }))));
  await snackWith(page, "1.pdf, 2.pdf, 3.pdf and 3 more: Couldn't open these PDFs. They may be damaged or unsupported.");
  await clearSnacks(page);
}

/**
 * openPdf as the app's inspect and previewView: the item's own password first, a password question
 * closed with the screen, the view (page tree mended, Usugami's mark off) while `bytes` stay the
 * original, close() through pdf.js's loading task, and thumbnails drawn with alpha.
 */
async function testPdfDocMore(page, fx) {
  const pageMark = await exists(join(root, 'site', 'app', 'js', 'engine', 'page-mark.js'));
  const asked = [];
  const onRequest = (req) => { if (req.url().includes('page-mark.js')) asked.push(req.url()); };
  page.on('request', onRequest);

  // A plain PDF: no copy, its own bytes shown, the mark's module never fetched.
  let r = await page.evaluate(async () => {
    const item = { name: 'plain.pdf', bytes: fx.plain };
    const src = await kit.pdfdoc.openPdf(item);
    const doc = await src.pdfjs();
    const out = { count: src.pageCount, hasView: src.hasView, same: src.bytes === item.bytes && src.viewBytes === item.bytes, viewPassword: src.viewPassword, numPages: doc.numPages };
    // close(): pdf.js 6 frees a document through its loading task (it has no destroy()).
    const waiting = src.thumbnail(2, 400).then(() => 'drawn', (e) => e.name);
    src.close();
    src.close();
    out.closed = src.closed;
    out.destroyed = doc.loadingTask.destroyed;
    out.waiting = await waiting;
    out.after = await src.thumbnail(0, 50).then(() => 'drawn', (e) => e.name);
    out.pdfjs = await src.pdfjs().then(() => 'open', () => 'rejected');
    out.noDestroy = typeof doc.destroy;
    return out;
  });
  check('a plain PDF is shown as it is', r.count === 3 && !r.hasView && r.same && r.viewPassword === '' && r.numPages === 3, JSON.stringify(r));
  check('close() frees pdf.js through its loading task', r.closed && r.destroyed === true && r.noDestroy === 'undefined', JSON.stringify(r));
  check('after close(), nothing is drawn', ['CancelledError', 'drawn'].includes(r.waiting) && r.after === 'CancelledError' && r.pdfjs === 'rejected', JSON.stringify(r));

  // Thumbnails on a canvas with alpha (no coloured text fringes in Chromium), white paper.
  r = await page.evaluate(async () => {
    const src = await kit.pdfdoc.openPdf({ name: 'plain.pdf', bytes: fx.plain });
    const c = await src.render(0, { cssWidth: 80 });
    const g = c.getContext('2d');
    const out = { alpha: g.getContextAttributes?.().alpha ?? null, corner: [...g.getImageData(1, 1, 1, 1).data] };
    const thumb = await src.thumbnail(0, 80);
    out.thumbCorner = [...thumb.getContext('2d').getImageData(1, 1, 1, 1).data];
    src.close();
    return out;
  });
  check('pages are drawn on a canvas with alpha, on white', (r.alpha === true || r.alpha === null) && r.corner.every((v) => v > 240) && r.thumbCorner[3] === 255, JSON.stringify(r));

  // The item's own password (Choose a tool's) is tried first: no question.
  r = await page.evaluate(async () => {
    const src = await kit.pdfdoc.openPdf({ name: 'shared.pdf', bytes: fx.encrypted, password: 'test123' });
    const out = { password: src?.password, count: src?.pageCount, dialog: !!document.querySelector('dialog[open]') };
    src?.close();
    return out;
  });
  check('the item\'s password opens it without asking', r.password === 'test123' && r.count === 2 && !r.dialog, JSON.stringify(r));
  // A wrong one: asked, saying so.
  await page.evaluate(() => { window.opening = kit.pdfdoc.openPdf({ name: 'shared.pdf', bytes: fx.encrypted, password: 'not it' }); });
  await page.waitForSelector('dialog[open] input[type=password]');
  r = await page.evaluate(() => document.querySelector('dialog[open] .ui-field-support').textContent);
  check('a wrong item password asks again, saying so', r === "That password didn't open the PDF.", r);
  await page.fill('dialog[open] input[type=password]', 'test123');
  await page.keyboard.press('Enter');
  r = await page.evaluate(async () => { const src = await window.opening; const out = src?.password; src?.close(); return out; });
  check('then the right one opens it', r === 'test123', String(r));

  // Leaving the screen (its signal aborted) takes the question away.
  await page.evaluate(() => {
    window.ac = new AbortController();
    window.opening = kit.pdfdoc.openPdf({ name: 'locked.pdf', bytes: fx.encrypted }, { signal: ac.signal });
  });
  await page.waitForSelector('dialog[open] input[type=password]');
  await page.evaluate(() => ac.abort());
  r = await page.evaluate(async () => ({ result: await window.opening, open: !!document.querySelector('dialog[open]') }));
  check('aborting closes the password dialog with null', r.result === null && !r.open, JSON.stringify(r));
  // Also while a password is being tried.
  await page.evaluate(() => {
    window.ac = new AbortController();
    window.opening = kit.pdfdoc.openPdf({ name: 'locked.pdf', bytes: fx.encrypted }, { signal: ac.signal });
  });
  await page.waitForSelector('dialog[open] input[type=password]');
  await page.fill('dialog[open] input[type=password]', 'test123');
  await page.evaluate(() => { document.querySelector('dialog[open] .ui-dialog-actions .ui-btn:last-child').click(); ac.abort(); });
  r = await page.evaluate(async () => ({ result: await window.opening, open: !!document.querySelector('dialog[open]') }));
  check('aborting while trying a password gives null too', r.result === null && !r.open, JSON.stringify(r));

  // A page tree that miscounts: the pages counted as the tools count them, drawn from a mended copy,
  // and `bytes` still the PDF as picked.
  r = await page.evaluate(async () => {
    const item = { name: 'miscounted.pdf', bytes: fx.miscounted };
    const src = await kit.pdfdoc.openPdf(item);
    const doc = await src.pdfjs();
    const c = await src.thumbnail(2, 60);
    const px = [...c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data];
    const out = { count: src.pageCount, numPages: doc.numPages, hasView: src.hasView, original: src.bytes === item.bytes, copy: src.viewBytes !== item.bytes && src.viewBytes.length > 0, px };
    src.close();
    return out;
  });
  check('a miscounted page tree: the pages the tools find', r.count === 3 && r.numPages === 3 && r.hasView && r.original && r.copy, JSON.stringify(r));
  check('its last page drawn from the mended copy', r.px[2] > 200 && r.px[0] < 60, JSON.stringify(r.px));

  if (pageMark) {
    r = await page.evaluate(async () => {
      const item = { name: 'marked.pdf', bytes: fx.marked };
      const src = await kit.pdfdoc.openPdf(item);
      const c = await src.thumbnail(0, 100);
      const g = c.getContext('2d');
      const at = (fx_, fy) => [...g.getImageData(Math.floor(c.width * fx_), Math.floor(c.height * fy), 1, 1).data];
      const out = { hasView: src.hasView, original: src.bytes === item.bytes, corner: at(0.8, 0.85), middle: at(0.5, 0.4) };
      src.close();
      return out;
    });
    check('Usugami\'s mark is taken off the view', r.hasView && r.original && r.corner[0] > 200 && r.corner[1] < 60 && r.middle[0] > 200, JSON.stringify(r));
  } else {
    console.log('    (engine/page-mark.js isn\'t there yet: the mark is left on, untested)');
  }
  page.off('request', onRequest);
  check('the mark\'s module is fetched only for a PDF naming it', pageMark || !asked.length, asked.join());
}

/** The kit's smaller additions: text actions, labels, snackbars over bottom bars, batch names. */
async function testKitMore(page, { wide, timing = false }) {
  // A top bar action with words and no icon is a text button.
  await page.evaluate(() => {
    window.log = [];
    window.tbar = kit.ui.topBar({ title: 'Recent files', onBack: () => {}, actions: [{ label: 'Clear list', onClick: () => log.push('clear') }, { icon: 'undo', label: 'Undo', onClick: () => log.push('undo') }] });
    mount(tbar);
  });
  let r = await page.evaluate(() => {
    const [text, undo] = tbar.actions;
    const box = text.getBoundingClientRect();
    return { text: text.textContent, isText: text.classList.contains('ui-btn--text') && !text.classList.contains('ui-icon-btn'), name: text.getAttribute('aria-label'), undo: undo.classList.contains('ui-icon-btn') && undo.getAttribute('aria-label'), h: box.height, inBar: tbar.contains(text) };
  });
  check('a top bar action without an icon is a text button', r.text === 'Clear list' && r.isText && r.name === null && r.undo === 'Undo' && r.h >= 40 && r.inBar, JSON.stringify(r));
  await page.click('.ui-topbar-text');
  await page.evaluate(() => { tbar.actions[0].disabled = true; });
  await page.click('.ui-topbar-text', { force: true });
  check('its click, and off when disabled', (await page.evaluate(() => log.join())) === 'clear');

  // textField.setLabel: the floating label changes, the text stays.
  r = await page.evaluate(() => {
    const f = kit.ui.textField({ label: 'Pages', value: '1-3' });
    mount(f);
    f.setLabel('Page ranges');
    return { label: f.querySelector('.ui-field-label').textContent, value: f.value, labelFor: document.querySelector(`label[for="${f.input.id}"]`).textContent };
  });
  check('textField setLabel', r.label === 'Page ranges' && r.value === '1-3' && r.labelFor === 'Page ranges', JSON.stringify(r));

  // Snackbars show above a bottom bar on screen, without the screen doing anything, and come down
  // when it goes.
  await clearSnacks(page);
  await page.evaluate(() => {
    const { bottomBar, button, topBar } = kit.ui;
    const screen = document.createElement('div');
    screen.style.cssText = 'display:flex;flex-direction:column;min-height:100vh';
    const body = document.createElement('div');
    body.style.flex = '1';
    body.textContent = 'Content';
    window.bbar = bottomBar(button({ label: 'Split PDF' }));
    screen.append(topBar({ title: 'Split PDF' }), body, bbar);
    mount(screen);
    window.scrollTo(0, 0);
    window.liftSnack = kit.ui.snackbar('Above the bar', { duration: 8000 });
  });
  await page.waitForTimeout(450);
  const place = () => page.evaluate(() => {
    const s = liftSnack.getBoundingClientRect();
    const b = bbar.isConnected ? bbar.getBoundingClientRect() : null;
    return { snack: Math.round(s.bottom), bar: b && Math.round(b.top), vh: document.documentElement.clientHeight };
  });
  r = await place();
  check('a snackbar shows above the bottom bar', r.bar > r.vh / 2 && r.snack <= r.bar - 12 && r.snack >= r.bar - 20, JSON.stringify(r));
  if (!wide) await page.screenshot({ path: join(shots, 'snackbar-over-bar-phone.png') });
  await page.evaluate(() => bbar.remove());
  await page.waitForTimeout(700);
  r = await place();
  check('and comes down once the bar goes', r.snack >= r.vh - 20 && r.snack <= r.vh - 12, JSON.stringify(r));
  // A screen's own --snackbar-offset still lifts it, the higher of the two winning.
  await page.evaluate(() => document.documentElement.style.setProperty('--snackbar-offset', '120px'));
  await page.waitForTimeout(100);
  r = await place();
  check('--snackbar-offset still works', Math.abs(r.vh - 12 - 120 - r.snack) <= 2, JSON.stringify(r));
  await page.evaluate(() => { document.documentElement.style.removeProperty('--snackbar-offset'); liftSnack.dismiss(); });
  await page.waitForTimeout(250);

  // pageGrid: refresh(indexes) redraws only those pages; a redraw with nothing new changes nothing.
  r = await page.evaluate(async () => {
    window.calls = [];
    const never = () => new Promise(() => {});
    window.rg = kit.pagegrid.pageGrid({ count: 20, thumbnail: never, label: (i) => { calls.push(i); return String(i + 1); } });
    mount(rg);
    calls.length = 0;
    rg.refresh([2, 5]);
    const some = calls.slice();
    calls.length = 0;
    rg.refresh(7);
    const one = calls.slice();
    calls.length = 0;
    rg.refresh();
    const all = calls.length;
    const mo = new MutationObserver(() => {});
    mo.observe(rg, { subtree: true, childList: true, attributes: true, characterData: true });
    rg.refresh();
    const changes = mo.takeRecords().length;
    mo.disconnect();
    rg.destroy();
    return { some, one, all, changes };
  });
  check('refresh(indexes) redraws only those pages', r.some.join() === '2,5' && r.one.join() === '7' && r.all === 20, JSON.stringify(r));
  check('a redraw with nothing new touches nothing', r.changes === 0, JSON.stringify(r));

  // The 'delete' look's sign is made once per page and kept.
  r = await page.evaluate(() => {
    window.marked = new Set([1]);
    window.dg = kit.pagegrid.pageGrid({ count: 6, thumbnail: () => new Promise(() => {}), selectable: true, selected: marked, selectedStyle: 'delete', onToggle: (i) => (marked.has(i) ? marked.delete(i) : marked.add(i)) });
    mount(dg);
    const before = [...dg.querySelectorAll('.ui-page-delete-sign')];
    dg.querySelectorAll('.ui-page')[3].click();
    marked.add(4);
    dg.refresh([4]);
    dg.refresh();
    const after = [...dg.querySelectorAll('.ui-page-delete-sign')];
    const checked = [...dg.querySelectorAll('.ui-page')].map((b) => b.getAttribute('aria-checked')).join();
    dg.destroy();
    return { n: before.length, same: before.length === after.length && before.every((s, i) => s === after[i]), checked };
  });
  check('the delete look\'s signs are kept, not made anew', r.n === 6 && r.same && r.checked === 'false,true,false,true,true,false', JSON.stringify(r));

  // Thousands of pages: a redraw where little changes is quick.
  r = await page.evaluate(() => {
    const big = kit.pagegrid.pageGrid({ count: 3000, thumbnail: () => new Promise(() => {}), selectable: true, selected: new Set([0]), selectedStyle: 'delete' });
    mount(big);
    let t0 = performance.now();
    big.refresh();
    const same = performance.now() - t0;
    t0 = performance.now();
    big.setSelected(new Set(Array.from({ length: 3000 }, (_, i) => i)));
    const every = performance.now() - t0;
    t0 = performance.now();
    big.refresh([5, 6]);
    const two = performance.now() - t0;
    big.destroy();
    return { same: Math.round(same), every: Math.round(every), two: +two.toFixed(2) };
  });
  console.log(`    3000 pages: redraw ${r.same} ms unchanged, ${r.every} ms all chosen, ${r.two} ms two pages`);
  if (timing) check('redrawing 3000 pages with nothing new is quick', r.same < 100 && r.two < 10, JSON.stringify(r));

  // One page chosen at a time: a listbox of options, keyboard-usable.
  await page.evaluate(() => {
    window.log = [];
    window.one = new Set([0]);
    window.sg = kit.pagegrid.pageGrid({
      count: 8, thumbnail: () => new Promise(() => {}), selectable: 'single', selected: one, ariaLabel: 'Pages',
      onToggle: (i) => { one.clear(); one.add(i); log.push('one:' + i); },
      reorderable: true, onMove: (a, b) => log.push(`move:${a}>${b}`),
    });
    mount(sg);
  });
  const single = () => page.evaluate(() => ({
    role: sg.getAttribute('role'), name: sg.getAttribute('aria-label'),
    options: [...sg.querySelectorAll('.ui-page')].map((b) => b.getAttribute('role') + ':' + b.getAttribute('aria-selected')),
    wraps: [...new Set([...sg.querySelectorAll('.ui-page-tile')].map((w) => w.getAttribute('role')))].join(),
    shownChildren: [...sg.children].filter((c) => !c.hidden).every((c) => c.getAttribute('role') === 'none'),
    moves: sg.querySelectorAll('.ui-page-move').length,
    desc: document.getElementById(sg.querySelector('.ui-page').getAttribute('aria-describedby'))?.textContent,
    focus: document.activeElement?.getAttribute('aria-label'),
    log: log.slice(),
  }));
  r = await single();
  check('single choice: a listbox of options', r.role === 'listbox' && r.name === 'Pages' && r.options[0] === 'option:true' && r.options.slice(1).every((o) => o === 'option:false')
    && r.wraps === 'none' && r.shownChildren && r.moves === 0 && r.desc === 'To move it, press Ctrl and an arrow key, or drag it.', JSON.stringify(r));
  await page.click('.ui-page-tile:nth-child(4) .ui-page');
  r = await single();
  check('tapping a page chooses it alone', r.options[2] === 'option:true' && r.options.filter((o) => o === 'option:true').length === 1 && r.log.join() === 'one:2', JSON.stringify(r));
  await page.keyboard.press('ArrowRight');
  r = await single();
  check('arrow keys move the focus, not the choice', r.focus === 'Page 4' && r.options[2] === 'option:true' && r.options[3] === 'option:false', JSON.stringify(r));
  await page.keyboard.press('Space');
  r = await single();
  check('Space chooses the focused page', r.options[3] === 'option:true' && r.options[2] === 'option:false' && r.log.at(-1) === 'one:3', JSON.stringify(r));
  await page.keyboard.press('Control+ArrowLeft');
  r = await single();
  check('Ctrl+arrow still moves it', r.log.at(-1) === 'move:3>2', JSON.stringify(r));
  await page.evaluate(() => sg.destroy());

  // batchList: each "File name" is named after its file, as its Remove button is.
  r = await page.evaluate(() => {
    const items = [{ id: 1, name: 'alpha.pdf' }, { id: 2, name: 'beta.pdf' }];
    const list = kit.batch.batchList({ items, nameOf: (id) => 'n' + id, onRename: () => {}, onRemove: () => {} });
    mount(list);
    const names = () => [...list.querySelectorAll('.ui-field-input')].map((i) => i.getAttribute('aria-label'));
    const first = names();
    list.setItems([{ id: 1, name: 'alpha.pdf' }, { id: 2, name: 'beta (2).pdf' }]);
    return { first, then: names(), label: list.querySelector('.ui-field-label').textContent };
  });
  check('each file name field is named after its file', r.first.join('|') === 'File name for alpha.pdf|File name for beta.pdf' && r.then[1] === 'File name for beta (2).pdf' && r.label === 'File name', JSON.stringify(r));
}

// ---------------------------------------------------------------------------------------------
// pagegrid.js

async function gridSetup(page, { selectable = false, count = 60, rotation = false } = {}) {
  await page.evaluate(async ({ selectable, count, rotation }) => {
    window.log = [];
    window.gridSrc ??= await kit.pdfdoc.openPdf({ name: 'many.pdf', bytes: fx.many });
    window.order = Array.from({ length: count }, (_, i) => i);
    window.sel = new Set();
    window.thumbsAsked = new Set();
    window.grid = kit.pagegrid.pageGrid({
      count,
      thumbnail: (i, w, o) => { thumbsAsked.add(order[i]); return gridSrc.thumbnail(order[i], w, o); },
      label: (i) => String(order[i] + 1),
      selectable,
      selected: sel,
      onToggle: (i) => { if (sel.has(i)) sel.delete(i); else sel.add(i); log.push('toggle:' + i); },
      reorderable: true,
      onMove: (from, to) => { const [x] = order.splice(from, 1); order.splice(to, 0, x); log.push(`move:${from}>${to}`); },
      onMoveStart: () => log.push('start'),
      onMoveEnd: (a, b) => log.push(`end:${a}>${b}`),
      rotation: rotation ? (i) => (order[i] === 0 ? 90 : 0) : undefined,
      ariaLabel: 'Pages',
    });
    const wrap = document.createElement('div');
    wrap.append(grid);
    mount(wrap);
    window.scrollTo(0, 0);
  }, { selectable, count, rotation });
  await page.waitForFunction(() => document.querySelectorAll('.ui-pagegrid canvas').length >= 3);
}

const domOrder = (page) => page.evaluate(() => [...grid.querySelectorAll('.ui-page-label')].map((l) => Number(l.textContent) - 1));
const modelOrder = (page) => page.evaluate(() => window.order.slice());

async function tileCenter(page, i) {
  // Tiles that were moved last glide into place first (longer on a busy machine): measured only
  // once no tile is still moving and every tile is drawn in its own place, else a drag starts on
  // the wrong page. Both are needed: as a glide ends, WebKit can call its animation finished while
  // the tile still measures part of the way back. Measured in the same look. Only the tiles' own
  // animations: Firefox never ends the fades inside tiles that are off screen and not drawn.
  const centre = await page.waitForFunction((i) => {
    if (grid.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && a.effect?.target?.matches('.ui-page-tile'))) return null;
    const g = grid.getBoundingClientRect();
    const tiles = [...grid.querySelectorAll('.ui-page-tile')];
    const home = tiles.every((t) => {
      const r = t.getBoundingClientRect();
      return Math.abs(r.left - (g.left + grid.clientLeft + t.offsetLeft)) < 1.5 && Math.abs(r.top - (g.top + grid.clientTop + t.offsetTop)) < 1.5;
    });
    if (!home) return null;
    const r = tiles[i].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, i, { timeout: 5000 });
  return centre.jsonValue();
}

async function testPageGrid(page, { wide }) {
  await gridSetup(page, { selectable: true, rotation: true });
  await page.waitForTimeout(500);
  let r = await page.evaluate(() => ({ canvases: grid.querySelectorAll('canvas').length, asked: thumbsAsked.size, tiles: grid.querySelectorAll('.ui-page-tile').length, role: grid.getAttribute('role') }));
  check('only the pages near the screen are drawn', r.tiles === 60 && r.canvases > 0 && r.canvases < 60 && r.asked < 60 && r.role === 'list', JSON.stringify(r));
  // Tiles off screen skip layout, given the height a tile on screen has; the list holds only its
  // items (the move hint is a hidden description).
  r = await page.evaluate(() => {
    const tiles = grid.querySelectorAll('.ui-page-tile');
    const hint = grid.querySelector('.ui-visually-hidden');
    const desc = document.getElementById(tiles[0].querySelector('.ui-page').getAttribute('aria-describedby'));
    return {
      cv: getComputedStyle(tiles[59]).contentVisibility, est: parseFloat(grid.style.getPropertyValue('--ui-tile-h')), real: tiles[0].getBoundingClientRect().height,
      last: tiles[59].getBoundingClientRect().height, hintHidden: hint.hidden, desc: desc?.textContent,
      children: [...grid.children].every((c) => c.hidden || c.getAttribute('role') === 'listitem'),
    };
  });
  check('tiles off screen: content-visibility, sized as one on screen', (r.cv === 'auto' || r.cv === undefined) && Math.abs(r.est - r.real) <= 1 && Math.abs(r.last - r.real) <= 1, JSON.stringify(r));
  check('the move hint: a hidden description, the list only items', r.hintHidden && r.desc === 'To move it, press Ctrl and an arrow key, or drag it.' && r.children, JSON.stringify(r));
  r = await page.evaluate(() => {
    const g = kit.pagegrid.pageGrid({ count: 3, thumbnail: () => new Promise(() => {}), selectable: true, selected: new Set() });
    document.body.append(g);
    const out = { hint: [...g.children].filter((c) => !c.hidden && c.getAttribute('role') !== 'listitem').length, text: g.innerText.includes('To move it'), desc: g.querySelector('.ui-page').hasAttribute('aria-describedby') };
    g.destroy();
    g.remove();
    return out;
  });
  check('a grid whose pages can\'t move says nothing of moving them', r.hint === 0 && !r.text && !r.desc, JSON.stringify(r));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction(() => grid.querySelectorAll('.ui-page-tile')[59].querySelector('canvas'), null, { timeout: 8000 });
  r = await page.evaluate(() => ({ first: !!grid.querySelectorAll('.ui-page-tile')[0].querySelector('canvas'), last: !!grid.querySelectorAll('.ui-page-tile')[59].querySelector('canvas') }));
  check('scrolling draws the pages reached and lets the far ones go', r.last && !r.first, JSON.stringify(r));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => grid.querySelectorAll('.ui-page-tile')[0].querySelector('canvas'));
  r = await page.evaluate(() => ({ turn: grid.querySelectorAll('.ui-page-turn')[0].style.transform, other: grid.querySelectorAll('.ui-page-turn')[1].style.transform }));
  check('a turned page is shown turned', r.turn.includes('rotate(90deg)') && r.other.startsWith('rotate(0deg)'), JSON.stringify(r));
  // Chosen pages framed, and the pictures faded in, for the screenshot.
  await page.evaluate(() => { sel.add(3); grid.refresh(); });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `grid-${wide ? 'desktop' : 'phone'}.png`) });
  await page.evaluate(() => { sel.delete(3); grid.refresh(); });

  // Choosing.
  await page.click('.ui-page-tile:nth-child(3) .ui-page');
  r = await page.evaluate(() => ({ log: log.slice(), checked: grid.querySelectorAll('.ui-page')[1].getAttribute('aria-checked'), role: grid.querySelectorAll('.ui-page')[1].getAttribute('role'), name: grid.querySelectorAll('.ui-page')[1].getAttribute('aria-label') }));
  check('tapping a page chooses it', r.log.join() === 'toggle:1' && r.checked === 'true' && r.role === 'checkbox' && r.name === 'Page 2', JSON.stringify(r));

  // Keyboard: arrows move the focus, Ctrl+arrows move the page.
  await page.focus('.ui-page-tile:nth-child(2) .ui-page');
  await page.keyboard.press('ArrowRight');
  r = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  check('arrow keys move the focus', r === 'Page 2', r);
  await page.keyboard.press('Control+ArrowRight');
  r = { dom: await domOrder(page), model: await modelOrder(page), focus: await page.evaluate(() => document.activeElement.getAttribute('aria-label')) };
  check('Ctrl+Right moves the page later', r.model.slice(0, 4).join() === '0,2,1,3' && r.dom.slice(0, 4).join() === r.model.slice(0, 4).join() && r.focus === 'Page 3', JSON.stringify({ ...r, dom: r.dom.slice(0, 5), model: r.model.slice(0, 5) }));
  await page.waitForTimeout(120);
  check('the move is announced', (await page.evaluate(() => document.getElementById('announcer').textContent)) === 'Moved to place 3 of 60');
  await page.keyboard.press('Control+Home');
  r = await modelOrder(page);
  check('Ctrl+Home moves it first', r.slice(0, 4).join() === '1,0,2,3', r.slice(0, 4).join());
  // The move buttons of the page focused.
  r = await page.evaluate(() => {
    const t = grid.querySelectorAll('.ui-page-tile')[0];
    return [...t.querySelectorAll('.ui-page-move')].map((b) => b.getAttribute('aria-label') + ':' + b.disabled);
  });
  check('move buttons say which page they move', r.join() === 'Move page 1 earlier:true,Move page 1 later:false', r.join());
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  r = { model: await modelOrder(page), focus: await page.evaluate(() => document.activeElement.getAttribute('aria-label')) };
  check('the later button moves it, keeping the focus', r.model.slice(0, 3).join() === '0,1,2' && r.focus === 'Move page 2 later', JSON.stringify(r));

  // Mouse: drag page 1 onto page 4's place.
  await page.evaluate(() => { window.scrollTo(0, 0); log = []; });
  // The tiles moved last glide into place first.
  await page.waitForTimeout(400);
  const a = await tileCenter(page, 0);
  const b = await tileCenter(page, 3);
  // WebKit (Playwright 1.66) can press where the pointer was before the move: wait until the grid
  // has seen the pointer over the first page.
  await page.evaluate(() => {
    window.pointedAt = -1;
    if (window.watchingPointer) return;
    window.watchingPointer = true;
    grid.addEventListener('pointerover', (e) => {
      const tile = e.target.closest?.('.ui-page-tile');
      window.pointedAt = tile ? [...grid.querySelectorAll('.ui-page-tile')].indexOf(tile) : -1;
    });
  });
  await page.mouse.move(a.x, a.y);
  await page.waitForFunction(() => window.pointedAt === 0, null, { timeout: 2000 }).catch(() => {});
  await page.mouse.down();
  await page.mouse.move(a.x + 10, a.y + 2, { steps: 2 });
  await page.mouse.move(b.x, b.y, { steps: 12 });
  const lifted = await page.evaluate(() => !!grid.querySelector('.ui-page-tile.is-dragging'));
  await page.mouse.up();
  await page.waitForTimeout(300);
  r = { model: await modelOrder(page), dom: await domOrder(page), log: await page.evaluate(() => log.slice()) };
  check('dragging with a mouse moves the page', lifted && r.model.slice(0, 5).join() === '1,2,3,0,4' && r.dom.slice(0, 5).join() === '1,2,3,0,4', JSON.stringify({ lifted, ...r, model: r.model.slice(0, 6), dom: r.dom.slice(0, 6) }));
  check('one drag start and end', r.log[0] === 'start' && r.log[r.log.length - 1] === 'end:0>3' && !r.log.some((l) => l.startsWith('toggle')), JSON.stringify(r.log));
  // Let go outside the grid, a drag gives the grid no click of its own to swallow: a page clicked
  // straight after is still chosen (only the click that ends a drag is eaten, not the next press).
  await page.waitForTimeout(400);
  await page.evaluate(() => { log = []; });
  const c = await tileCenter(page, 1);
  const outside = await page.evaluate(() => {
    for (const [x, y] of [[4, 4], [innerWidth - 4, 4], [4, innerHeight - 4], [innerWidth - 4, innerHeight - 4]]) {
      if (!grid.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    return null;
  });
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 10, c.y + 2, { steps: 2 });
  await page.mouse.move(outside.x, outside.y, { steps: 6 });
  await page.mouse.up();
  const d = await tileCenter(page, 2);
  await page.mouse.click(d.x, d.y);
  r = await page.evaluate(() => log.slice());
  check('a page clicked straight after a drag let go outside the grid is chosen', !!outside && r.includes('start') && r.some((l) => l.startsWith('toggle:')), JSON.stringify({ outside, log: r }));
  // The 'delete' look: a page marked fades behind a delete sign, framed in the error colour.
  await page.evaluate(() => {
    window.marked = new Set([1]);
    window.dgrid = kit.pagegrid.pageGrid({ count: 6, thumbnail: (i, w, o) => gridSrc.thumbnail(i, w, o), selectable: true, selected: marked, selectedStyle: 'delete', onToggle: (i) => (marked.has(i) ? marked.delete(i) : marked.add(i)) });
    mount(dgrid);
  });
  await page.waitForTimeout(500);
  r = await page.evaluate(() => {
    const tiles = dgrid.querySelectorAll('.ui-page-tile');
    const sign = (t) => getComputedStyle(t.querySelector('.ui-page-delete-sign')).opacity;
    return { marked: sign(tiles[1]), kept: sign(tiles[0]), faded: getComputedStyle(tiles[1].querySelector('.ui-page-picture')).opacity, checked: tiles[1].querySelector('.ui-page').getAttribute('aria-checked') };
  });
  check('the delete look', r.marked === '1' && r.kept === '0' && r.faded === '0.4' && r.checked === 'true', JSON.stringify(r));
  await page.screenshot({ path: join(shots, `grid-delete-${wide ? 'desktop' : 'phone'}.png`) });
  await page.evaluate(() => mount(grid));
  check('no page stays lifted', await page.evaluate(() => !grid.querySelector('.is-dragging') && [...grid.querySelectorAll('.ui-page-tile')].every((t) => !t.style.transform || t.style.transform === 'none' || t.style.transform === '')));
}

/** Touch: a long press lifts the page, a quick swipe scrolls instead. Chromium only (CDP). */
async function testTouchReorder(page) {
  await gridSetup(page, { count: 60 });
  const client = await page.context().newCDPSession(page);
  const touch = (type, x, y) => client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  await page.evaluate(() => { window.scrollTo(0, 0); log = []; });
  let a = await tileCenter(page, 0);
  let b = await tileCenter(page, 4);
  await touch('touchStart', a.x, a.y);
  await page.waitForTimeout(650);
  const lifted = await page.evaluate(() => !!grid.querySelector('.ui-page-tile.is-dragging'));
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', a.x + ((b.x - a.x) * i) / 10, a.y + ((b.y - a.y) * i) / 10);
    await page.waitForTimeout(16);
  }
  await touch('touchEnd');
  await page.waitForTimeout(300);
  let r = { model: await modelOrder(page), log: await page.evaluate(() => log.slice()) };
  check('a long press and drag moves the page', lifted && r.model.slice(0, 6).join() === '1,2,3,4,0,5' && r.log[0] === 'start' && r.log.at(-1) === 'end:0>4', JSON.stringify({ lifted, model: r.model.slice(0, 7), log: r.log }));

  // A quick swipe scrolls, it doesn't move a page.
  await page.evaluate(() => { log = []; });
  a = await tileCenter(page, 7);
  const before = await page.evaluate(() => window.scrollY);
  await touch('touchStart', a.x, a.y);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', a.x, a.y - i * 30);
    await page.waitForTimeout(16);
  }
  await touch('touchEnd');
  await page.waitForTimeout(400);
  r = { scrolled: await page.evaluate(() => window.scrollY), log: await page.evaluate(() => log.slice()) };
  check('a swipe scrolls the grid, moving nothing', r.scrolled > before && !r.log.length, JSON.stringify({ before, ...r }));

  // A tap whose lifting is handled late (the page busy drawing) after the long press timer lifted
  // the page is still a tap: its click gets through. A real long press keeps the click back.
  const lateLift = (heldMs) => page.evaluate(async (heldMs) => {
    window.scrollTo(0, 0);
    const button = grid.querySelectorAll('.ui-page')[2];
    const box = button.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, pointerId: 41, pointerType: 'touch', isPrimary: true, bubbles: true };
    let clicks = 0;
    const count = () => { clicks++; };
    window.addEventListener('click', count);
    button.dispatchEvent(new PointerEvent('pointerdown', at));
    // An event's time is when it was made: made now, it is a finger lifted now.
    const early = heldMs ? null : new PointerEvent('pointerup', at);
    await new Promise((r) => setTimeout(r, 600));
    const lifted = !!grid.querySelector('.ui-page-tile.is-dragging');
    button.dispatchEvent(early ?? new PointerEvent('pointerup', at));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: at.clientX, clientY: at.clientY }));
    window.removeEventListener('click', count);
    await new Promise((r) => setTimeout(r, 450));
    return { lifted, clicks, still: !!grid.querySelector('.ui-page-tile.is-dragging') };
  }, heldMs);
  r = await lateLift(0);
  check('a tap handled after the long press time is still a tap', r.lifted && r.clicks === 1 && !r.still, JSON.stringify(r));
  r = await lateLift(600);
  check('a long press keeps its click back', r.lifted && r.clicks === 0 && !r.still, JSON.stringify(r));

  // Held near the bottom of the screen, the page scrolls the grid along.
  await page.evaluate(() => { window.scrollTo(0, 0); log = []; });
  a = await tileCenter(page, 1);
  const vh = await page.evaluate(() => innerHeight);
  await touch('touchStart', a.x, a.y);
  await page.waitForTimeout(650);
  await touch('touchMove', a.x, vh - 60);
  await touch('touchMove', a.x, vh - 15);
  await page.waitForTimeout(900);
  const scrolled = await page.evaluate(() => window.scrollY);
  await touch('touchEnd');
  await page.waitForTimeout(300);
  const model = await modelOrder(page);
  check('dragging to the edge scrolls', scrolled > 100 && model.indexOf(2) > 4, JSON.stringify({ scrolled, at: model.indexOf(2) }));
  await client.detach();
}

// ---------------------------------------------------------------------------------------------
// output.js

async function readDownload(dl) {
  return new Uint8Array(await readFile(await dl.path()));
}

/** Stubs the browser's pickers and share sheet, keeping what is written. */
async function stubPickers(page, { share = true } = {}) {
  await page.evaluate((share) => {
    window.written = {};
    window.folderFiles = { 'Report_split_1.pdf': new Uint8Array([1]) };
    const writable = (name, store) => ({
      async write(b) { store[name] = new Uint8Array(b); },
      async close() {}, async abort() {},
    });
    window.showSaveFilePicker = async ({ suggestedName }) => ({ name: suggestedName, createWritable: async () => writable(suggestedName, written) });
    const dir = {
      name: 'Docs',
      async getFileHandle(n, o = {}) {
        if (!(n in folderFiles) && !o.create) throw new DOMException('no', 'NotFoundError');
        if (!(n in folderFiles)) folderFiles[n] = new Uint8Array(0);
        return { name: n, createWritable: async () => writable(n, folderFiles) };
      },
      async isSameEntry(o) { return o === dir; },
    };
    window.showDirectoryPicker = async () => dir;
    if (share) {
      window.shared = [];
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d) => Array.isArray(d?.files) });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { shared.push(d.files.map((f) => f.name + ':' + f.size)); } });
    }
  }, share);
}

/**
 * The reader's preview (tools/reader/preview.js, C4's openPreview) as a stand-in, so the result's
 * Open is tested on its own: it notes what it was asked to show, or fails while window.previewFails.
 */
async function stubPreview(page) {
  await page.route('**/js/tools/reader/preview.js', (route) => route.fulfill({
    contentType: 'text/javascript; charset=utf-8',
    body: `export function openPreview(file, options) {
      if (window.previewFails) throw new Error('No preview here');
      window.previewed = { name: file.name, size: file.bytes.length, focus: options?.returnFocus?.textContent ?? null };
      return { closed: Promise.resolve(), close() {} };
    }`,
  }));
}

/**
 * Images and text files made (PDF to images or text): the headline, the icon and size of each, no
 * watermark and no Print; the Text card's lines, Show more and less, Copy and its three messages;
 * the notes; Open in a tab for what isn't a PDF.
 */
async function testResultKinds(page) {
  await stubPreview(page);
  await stubPickers(page);
  let r = await page.evaluate(() => {
    const jpg = (n) => ({ name: `Report_p${n}.jpg`, bytes: new Uint8Array(1500 * n), type: 'image/jpeg' });
    const shown = [];
    const look = (files, more = {}) => {
      const screen = kit.output.showResult(document.getElementById('root'), { files, zipName: 'Report_images', onStartOver: () => {}, ...more });
      const iconOf = (li) => li.querySelector('.ui-result-icon svg').innerHTML;
      const out = {
        heading: screen.querySelector('.ui-result-heading').textContent,
        icons: [...screen.querySelectorAll('.ui-result-file')].map((li) => ['picture_as_pdf', 'image', 'text_snippet'].find((n) => kit.icons.icon(n).innerHTML === iconOf(li))),
        details: [...screen.querySelectorAll('.ui-result-details')].map((d) => d.textContent),
        mark: !!screen.querySelector('.ui-mark'),
        print: [...screen.querySelectorAll('button')].filter((b) => /^Print/.test(b.getAttribute('aria-label') || b.textContent.trim())).length,
        buttons: [...screen.querySelectorAll('.ui-result-actions .ui-btn, .ui-result-actions .ui-list-main')].map((b) => b.textContent),
        rowButtons: [...screen.querySelectorAll('.ui-result-file')].map((li) => [...li.querySelectorAll('.ui-result-row-buttons .ui-btn')].map((b) => b.textContent).join('/')),
        // The headline's 28 px still makes room for the seal; nothing comes between it and the files.
        // (As laid out: the arrival moves them meanwhile.)
        gap: screen.querySelector('.ui-result-files').offsetTop - screen.querySelector('.ui-result-heading').offsetTop - screen.querySelector('.ui-result-heading').offsetHeight,
      };
      shown.push(screen);
      return out;
    };
    const one = look([jpg(1)]);
    const many = look([jpg(1), jpg(2), jpg(3)]);
    const text = look([{ name: 'Report.txt', bytes: new TextEncoder().encode('Hello'), type: 'text/plain' }], { text: 'Hello' });
    const texts = look([{ name: 'a.txt', bytes: new Uint8Array(3), type: 'text/plain' }, { name: 'b.txt', bytes: new Uint8Array(4), type: 'text/plain' }]);
    for (const s of shown) s.destroy();
    return { one, many, text, texts };
  });
  check('an image: its headline, icon and size alone, no watermark, no Print', r.one.heading === 'Your image is ready' && r.one.icons.join() === 'image'
    && /^1[.,]5\s?kB$/.test(r.one.details[0]) && !r.one.mark && r.one.print === 0 && r.one.buttons.join('|') === 'Open|Share|Save to Downloads|Save as…' && r.one.gap === 28, JSON.stringify(r.one));
  check('images: their headline, each its own Open, Share and Save, no watermark above them', r.many.heading === 'Your images are ready' && r.many.icons.join() === 'image,image,image'
    && !r.many.mark && r.many.print === 0 && r.many.rowButtons[0] === 'Open/Share/Save' && r.many.details.every((d) => !/page/.test(d)) && r.many.gap === 28, JSON.stringify(r.many));
  check('text files: their headlines and icon', r.text.heading === 'Your text file is ready' && r.text.icons.join() === 'text_snippet' && r.texts.heading === 'Your text files are ready'
    && !r.text.mark && !r.texts.mark && r.text.print === 0, JSON.stringify([r.text, r.texts]));

  // The Text card (ResultTextCard): "Text" and Copy; 12 lines, then Show more; opened, all of the
  // beginning shown, "This is the beginning…" when the file has more, and Show less.
  const lines = Array.from({ length: 3000 }, (_, i) => `Line ${i + 1} of the text, with some words to fill it`);
  r = await page.evaluate((long) => {
    window.copied = [];
    window.clipboardFails = false;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s) => { if (window.clipboardFails) throw new DOMException('no', 'NotAllowedError'); window.copied.push(s); } } });
    window.textResult = kit.output.showResult(document.getElementById('root'), {
      files: [{ name: 'Report.txt', bytes: new TextEncoder().encode(long), type: 'text/plain' }],
      text: long, notes: ['Pages 2 and 5 have no text.', 'Form fields and comments were left out.'], onStartOver: () => {},
    });
    return true;
  }, lines.join('\n') + '\n');
  await page.waitForFunction(() => !document.querySelector('.ui-result-text-toggle')?.hidden);
  const card = () => page.evaluate(() => {
    const c = document.querySelector('.ui-result-text-card');
    const body = c.querySelector('.ui-result-text-body');
    const lh = parseFloat(getComputedStyle(body).lineHeight);
    const pad = parseFloat(getComputedStyle(body).paddingTop);
    return {
      title: c.querySelector('.ui-result-text-title').textContent,
      copy: [c.querySelector('.ui-result-text-copy').textContent, c.querySelector('.ui-result-text-copy').getAttribute('aria-label')],
      lines: Math.round((body.clientHeight - pad) / lh),
      chars: body.textContent.length,
      more: !c.querySelector('.ui-result-text-more').hidden,
      toggle: c.querySelector('.ui-result-text-toggle').hidden ? null : [c.querySelector('.ui-result-text-toggle').textContent, c.querySelector('.ui-result-text-toggle').getAttribute('aria-expanded')],
      after: !!(document.querySelector('.ui-result-files').compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING),
      gap: c.offsetTop - document.querySelector('.ui-result-files').offsetTop - document.querySelector('.ui-result-files').offsetHeight,
      notes: [...document.querySelectorAll('.ui-result-note > p')].map((p) => p.textContent),
      notesAfter: !!(c.compareDocumentPosition(document.querySelector('.ui-result-note')) & Node.DOCUMENT_POSITION_FOLLOWING),
      select: getComputedStyle(body).userSelect,
    };
  });
  r = await card();
  check('the Text card: its title, Copy, the first 12 lines and Show more', r.title === 'Text' && r.copy.join('|') === 'Copy|Copy the text' && r.lines === 12
    && !r.more && JSON.stringify(r.toggle) === '["Show more","false"]' && r.after && r.gap === 12 && r.select === 'none', JSON.stringify(r));
  check('the notes, each a paragraph, under the card', r.notes.join('|') === 'Pages 2 and 5 have no text.|Form fields and comments were left out.' && r.notesAfter, JSON.stringify(r.notes));
  await page.click('.ui-result-text-toggle');
  await page.waitForTimeout(400);
  r = await card();
  // 20,000 characters at most, cut at a line break.
  check('Show more: the beginning, and that the file has more', r.lines > 12 && r.chars <= 20000 && r.chars > 19900 && r.more
    && JSON.stringify(r.toggle) === '["Show less","true"]', JSON.stringify({ ...r, notes: undefined }));
  await page.click('.ui-result-text-toggle');
  await page.waitForTimeout(400);
  r = await card();
  check('Show less', r.lines === 12 && !r.more && r.toggle[0] === 'Show more', JSON.stringify(r));
  // resultTextPreview cuts as the engine's textPreview does.
  r = await page.evaluate(async () => {
    const { textPreview } = await import('./js/engine/from-pdf/export.js');
    const cases = ['short\n', 'x'.repeat(20001), 'a\n'.repeat(15000), 'x'.repeat(19999) + '😀' + 'y', 'é'.repeat(20000)];
    return cases.map((c) => kit.output.resultTextPreview(c).text === textPreview(c).replace(/\n+$/, '') && kit.output.resultTextPreview(c).whole === (c.length <= 20000));
  });
  check('the card\'s beginning is the engine\'s textPreview', r.every(Boolean), JSON.stringify(r));
  // Copy: all of the text, and says so; a text too long, and a clipboard that says no.
  await page.click('.ui-result-text-copy');
  await snackWith(page, 'Text copied');
  check('Copy puts all of the text on the clipboard', await page.evaluate((n) => window.copied.length === 1 && window.copied[0].length === n, lines.join('\n').length + 1));
  await clearSnacks(page);
  await page.evaluate(() => { window.clipboardFails = true; });
  await page.click('.ui-result-text-copy');
  await snackWith(page, 'Couldn\'t copy the text. Open, share or save the file instead.');
  await clearSnacks(page);
  await page.evaluate(() => {
    window.textResult.destroy();
    const huge = 'word '.repeat(40001);
    window.textResult = kit.output.showResult(document.getElementById('root'), { files: [{ name: 'Huge.txt', bytes: new Uint8Array(10), type: 'text/plain' }], text: huge });
  });
  await page.click('.ui-result-text-copy');
  await snackWith(page, 'This text is too long to copy in one go. Open, share or save the file instead.');
  await clearSnacks(page);
  // A short text: no Show more, but 12 px under it; nothing said of more.
  r = await page.evaluate(async () => {
    window.textResult.destroy();
    window.textResult = kit.output.showResult(document.getElementById('root'), { files: [{ name: 'Short.txt', bytes: new Uint8Array(5), type: 'text/plain' }], text: 'Hello\nworld\n' });
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const c = document.querySelector('.ui-result-text-card');
    return { body: c.querySelector('.ui-result-text-body').textContent, toggle: c.querySelector('.ui-result-text-toggle').hidden, more: c.querySelector('.ui-result-text-more').hidden, space: c.querySelector('.ui-result-text-space').getBoundingClientRect().height };
  });
  check('a short text shows whole', r.body === 'Hello\nworld' && r.toggle && r.more && r.space === 12, JSON.stringify(r));
  // Open: a text file (or an image) in a tab, not the PDF preview.
  await page.evaluate(() => { window.previewed = null; window.realOpen = window.open; window.open = (u, target) => { window.opened = [u, target]; return {}; }; });
  await page.click('.ui-result-actions >> text=Open');
  await page.waitForFunction(() => window.opened);
  r = await page.evaluate(async () => { const [u] = window.opened; const blob = await (await fetch(u)).blob(); window.open = window.realOpen; window.opened = null; return { type: blob.type, previewed: window.previewed }; });
  check('a text file opens in a tab', r.type === 'text/plain' && !r.previewed, JSON.stringify(r));
  await page.evaluate(() => window.textResult.destroy());
  await page.screenshot({ path: join(shots, 'result-text-phone.png'), fullPage: false });
}

/**
 * Print (core/print.js) where the browser prints the page: shown only while canPrint(); the PDF's
 * pages drawn into the print-only layer, each a sheet of its page's size, the job named after the
 * file; all of it gone once the print screen closes; a PDF that can't be read says so; Cancel.
 */
async function testPrint(page, fx, { pdfCheck = false } = {}) {
  await page.evaluate(() => {
    window.realPrint = window.print;
    window.printed = null;
    window.print = () => {
      const layer = document.querySelector('.ui-print-layer');
      window.printed = {
        pictures: [...layer.querySelectorAll('img')].map((i) => [i.naturalWidth > 100, i.style.width, i.style.height, i.style.page || '']),
        style: layer.querySelector('style').textContent, title: document.title, on: document.documentElement.classList.contains('is-printing'),
        hidden: layer.getAttribute('aria-hidden'), shown: getComputedStyle(layer).display,
      };
    };
  });
  let r = await page.evaluate(() => kit.output.showResult(document.getElementById('root'), {
    files: [{ name: 'Report_signed.pdf', bytes: fx.plain, type: 'application/pdf', pageCount: 3 }], onStartOver: () => {},
  }) && [...document.querySelectorAll('.ui-result-actions .ui-list-main')].map((b) => b.textContent));
  check('Print: a row for one PDF where the browser prints', r.join('|').endsWith('Print'), JSON.stringify(r));
  const title = await page.title();
  await page.click('.ui-result-actions .ui-list-main:has-text("Print")');
  await page.waitForFunction(() => window.printed, null, { timeout: 20000 });
  r = await page.evaluate(() => window.printed);
  // fx.plain: A4, A4 landscape turned upright, US Letter.
  check('Print draws each page as a picture, the job named after the PDF', r.pictures.length === 3 && r.pictures.every((p) => p[0])
    && r.pictures.map((p) => p.slice(1, 3).join(' ')).join('|') === '595pt 842pt|595pt 842pt|612pt 792pt'
    && /@page \{ size: 595pt 842pt; margin: 0; \}/.test(r.style) && /@page ui-print-1 \{ size: 612pt 792pt; margin: 0; \}/.test(r.style)
    && r.title === 'Report_signed' && r.on && r.hidden === 'true' && r.shown === 'none', JSON.stringify(r));
  // What print shows: the pictures alone, each its sheet.
  await page.emulateMedia({ media: 'print' });
  r = await page.evaluate(() => ({ layer: getComputedStyle(document.querySelector('.ui-print-layer')).display, root: getComputedStyle(document.getElementById('root')).display }));
  check('print shows the pages alone', r.layer === 'block' && r.root === 'none', JSON.stringify(r));
  if (pdfCheck) {
    // Chromium's own print of it: three sheets, each its page's size (named pages).
    const pdf = Buffer.from(await page.pdf({ preferCSSPageSize: true })).toString('latin1');
    const boxes = [...pdf.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/g)].map((m) => `${Math.round(m[1])}x${Math.round(m[2])}`);
    check('the sheets printed: one a page, each its size', boxes.join('|') === '595x842|595x842|612x792', boxes.join('|'));
  }
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  r = await page.evaluate(() => ({ layer: !!document.querySelector('.ui-print-layer'), on: document.documentElement.classList.contains('is-printing'), title: document.title }));
  check('once the print screen closes, the layer goes and the title comes back', !r.layer && !r.on && r.title === title, JSON.stringify(r));

  if (pdfCheck) {
    // What is printed on each sheet, not only the sheet's size: a landscape page after a portrait
    // one fills its own sheet (100vw and 100vh, the first sheet's, printed it at 70 %).
    await page.evaluate(() => {
      window.printed = null;
      kit.output.showResult(document.getElementById('root'), { files: [{ name: 'Mixed.pdf', bytes: fx.mixed, type: 'application/pdf', pageCount: 2 }] });
    });
    await page.click('.ui-result-actions .ui-list-main:has-text("Print")');
    await page.waitForFunction(() => window.printed, null, { timeout: 20000 });
    await page.emulateMedia({ media: 'print' });
    const printedPdf = b64(await page.pdf({ preferCSSPageSize: true }));
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    r = await page.evaluate(async (s) => {
      const { openPdfJs } = await import('./js/lib/pdfjs.js');
      const doc = await openPdfJs(window.bytesOf(s), {});
      const out = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const pg = await doc.getPage(n);
        const vp = pg.getViewport({ scale: 0.5 });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width);
        c.height = Math.round(vp.height);
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: g, viewport: vp }).promise;
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
        for (let y = 0; y < c.height; y++) {
          for (let x = 0; x < c.width; x++) {
            const i = (y * c.width + x) * 4;
            if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
          }
        }
        // The coloured box, as fractions of the sheet: 0.1 to 0.9 each way when the page fills it.
        const sheet = pg.getViewport({ scale: 1 });
        out.push([Math.round(sheet.width), Math.round(sheet.height), ...[x0 / c.width, y0 / c.height, (x1 + 1) / c.width, (y1 + 1) / c.height].map((v) => Math.round(v * 100) / 100)]);
      }
      await doc.loadingTask?.destroy();
      return out;
    }, printedPdf);
    const fills = (p) => Math.abs(p[2] - 0.1) <= 0.02 && Math.abs(p[3] - 0.1) <= 0.02 && Math.abs(p[4] - 0.9) <= 0.02 && Math.abs(p[5] - 0.9) <= 0.02;
    check('each page fills its own sheet, a landscape one after a portrait one too', r.length === 2 && r[0][0] === 595 && r[1][0] === 842 && r.every(fills), JSON.stringify(r));
  }

  // A PDF that can't be read: the web app's own words (no phone).
  await page.evaluate(() => kit.output.showResult(document.getElementById('root'), {
    files: [{ name: 'Broken.pdf', bytes: fx.damaged, type: 'application/pdf', pageCount: 1 }],
  }));
  await page.click('.ui-result-actions .ui-list-main:has-text("Print")');
  await snackWith(page, 'Couldn\'t send this PDF to print. It may have been moved or deleted, or the device\'s storage may be full.');
  await clearSnacks(page);
  // Cancel while the pages are drawn (a long PDF): nothing printed, nothing said. The first page's
  // picture is held until Cancel is tapped, so the dialog stays however fast the browser draws.
  await page.evaluate(() => {
    window.printed = null;
    window.realToBlob = HTMLCanvasElement.prototype.toBlob;
    window.blobGate = new Promise((resolve) => { window.releaseBlobs = resolve; });
    HTMLCanvasElement.prototype.toBlob = function (...args) { window.blobGate.then(() => window.realToBlob.apply(this, args)); };
  });
  await page.evaluate(() => kit.output.showResult(document.getElementById('root'), {
    files: [{ name: 'Long.pdf', bytes: fx.many, type: 'application/pdf', pageCount: 60 }],
  }));
  await page.click('.ui-result-actions .ui-list-main:has-text("Print")');
  await page.waitForSelector('dialog[open].is-shown .ui-btn:has-text("Cancel")', { timeout: 10000 });
  r = await page.evaluate(() => [document.querySelector('dialog[open] .ui-dialog-title').textContent, document.querySelector('dialog[open] .ui-progress-label').textContent]);
  check('drawing the pages says so, with the pages drawn', r[0] === 'Getting the pages ready to print…' && /^\d+ of 60 pages$/.test(r[1]), JSON.stringify(r));
  await page.click('dialog[open] .ui-btn:has-text("Cancel")');
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.realToBlob; window.releaseBlobs(); });
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  await page.waitForTimeout(300);
  r = await page.evaluate(() => ({ printed: window.printed, layer: !!document.querySelector('.ui-print-layer'), snacks: window.snacks() }));
  check('Cancel: nothing printed or said', !r.printed && !r.layer && !r.snacks.length, JSON.stringify(r));

  // Where the browser can't print: no Print anywhere.
  r = await page.evaluate(() => {
    window.print = undefined;
    const can = kit.print.canPrint();
    const one = kit.output.showResult(document.getElementById('root'), { files: [{ name: 'A.pdf', bytes: fx.plain, type: 'application/pdf', pageCount: 3 }] });
    const rows = [...one.querySelectorAll('.ui-result-actions .ui-list-main')].map((b) => b.textContent);
    one.destroy();
    const many = kit.output.showResult(document.getElementById('root'), { files: [1, 2].map((n) => ({ name: `P${n}.pdf`, bytes: fx.plain, type: 'application/pdf', pageCount: 3 })) });
    const own = [...many.querySelectorAll('.ui-result-row-buttons .ui-btn')].map((b) => b.getAttribute('aria-label'));
    many.destroy();
    const glyph = kit.output.showResult(document.getElementById('root'), { files: [1, 2].map((n) => ({ name: `P${n}.pdf`, bytes: fx.plain, type: 'application/pdf', pageCount: 3 })), wording: 'images' });
    const ends = [...glyph.querySelectorAll('.ui-result-file button')].map((b) => b.getAttribute('aria-label'));
    const clear = parseFloat(getComputedStyle(glyph.querySelector('.ui-result-text')).paddingInlineEnd);
    glyph.destroy();
    window.print = window.realPrint;
    return { can, rows, own, ends, clear, back: kit.print.canPrint() };
  });
  check('no printing: no Print row or buttons', !r.can && r.back && !r.rows.includes('Print') && !r.own.some((l) => /^Print/.test(l)) && r.ends.join('|') === 'Open P1.pdf|Open P2.pdf' && r.clear === 8, JSON.stringify(r));
}

async function testOutput(page, fx, { wide }) {
  // ZipArchive's names and the ZIP file itself.
  let r = await page.evaluate(() => {
    const { entryNames, zipFileName, savedPercent } = kit.output;
    return {
      a: entryNames(['a.pdf', 'A.pdf', 'b.pdf', 'a.pdf', 'a (2).pdf']),
      b: entryNames(['notes', 'Notes']),
      c: entryNames(['../../x.pdf', 'a\\b.pdf', '  ']),
      zipName: [zipFileName('Report_split'), zipFileName('  '), zipFileName('Report.pdf'), zipFileName('a/b')],
      pct: [savedPercent(1000, 380), savedPercent(1000, 995), savedPercent(1000, 1200), savedPercent(0, 10)],
    };
  });
  check('entryNames (ZipArchiveTest)', r.a.join('|') === 'a.pdf|A (2).pdf|b.pdf|a (3).pdf|a (2) (2).pdf' && r.b.join('|') === 'notes|Notes (2)' && r.c.join('|') === '.._.._x.pdf|a_b.pdf|file', JSON.stringify(r));
  check('ZIP names', r.zipName.join('|') === 'Report_split.zip|Usugami.zip|Report.zip|a_b.zip', r.zipName.join('|'));
  check('savedPercent (Compressor)', JSON.stringify(r.pct) === JSON.stringify([62, null, null, null]), JSON.stringify(r.pct));
  r = await page.evaluate(async () => {
    const big = new Uint8Array(1_500_000); for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
    const files = [{ name: 'Report_split_1_1-1.pdf', bytes: big }, { name: 'रिपोर्ट_1.pdf', bytes: new Uint8Array([1, 2, 3]) }, { name: 'Reçu été.pdf', bytes: new Uint8Array(0) }, { name: 'scan.pdf', bytes: new Uint8Array([9]) }, { name: 'Scan.pdf', bytes: new Uint8Array([8]) }];
    const seen = [];
    const zip = await kit.output.zipFilesAsync(files, 'Report_split', { onProgress: (p) => seen.push(p) });
    const sync = kit.output.zipFiles(files, 'Report_split');
    const ac = new AbortController();
    let cancelled = null;
    try { await kit.output.zipFilesAsync(files, 'x', { signal: ac.signal, onProgress: () => ac.abort() }); } catch (e) { cancelled = e.name; }
    const last = seen.at(-1);
    return {
      name: zip.name, type: zip.type, b64: b64Of(zip.bytes), same: b64Of(sync.bytes).length === b64Of(zip.bytes).length,
      last: [last.files, last.totalFiles, last.bytes, last.totalBytes, last.fraction], total: files.reduce((s, f) => s + f.bytes.length, 0) * 2,
      monotonic: seen.every((p, i) => !i || (p.bytes >= seen[i - 1].bytes && p.files >= seen[i - 1].files)), cancelled,
    };
  });
  check('zipFilesAsync progress counts every byte twice and every file', r.monotonic && r.last.join() === `5,5,${r.total},${r.total},1`, JSON.stringify(r.last));
  check('zipping can be cancelled', r.cancelled === 'CancelledError', r.cancelled);
  const zipBytes = Buffer.from(r.b64, 'base64');
  const entries = unzipSync(new Uint8Array(zipBytes));
  check('ZIP entries in order with unique names, UTF-8', Object.keys(entries).join('|') === 'Report_split_1_1-1.pdf|रिपोर्ट_1.pdf|Reçu été.pdf|scan.pdf|Scan (2).pdf' && r.name === 'Report_split.zip' && r.type === 'application/zip', Object.keys(entries).join('|'));
  check('ZIP data intact', entries['Report_split_1_1-1.pdf'].length === 1_500_000 && entries['Report_split_1_1-1.pdf'][1000] === ((1000 * 31) & 255) && entries['Scan (2).pdf'][0] === 8 && entries['Reçu été.pdf'].length === 0);
  // Stored, with sizes and checksum in each local header (method 0, flag 0x800, no data descriptor).
  check('ZIP entries stored', zipBytes.readUInt32LE(0) === 0x04034b50 && zipBytes.readUInt16LE(8) === 0 && zipBytes.readUInt16LE(6) === 0x0800 && zipBytes.readUInt32LE(22) === 1_500_000);

  // One PDF: Open, Share, Save to Downloads, Save as, Print. Open's preview is the reader's
  // (tools/reader/preview.js): a stand-in here, which fails while window.previewFails is set.
  await stubPreview(page);
  await stubPickers(page);
  await page.evaluate(() => {
    window.log = [];
    window.result = kit.output.showResult(document.getElementById('root'), {
      files: [{ name: 'Report_compressed.pdf', bytes: fx.plain, type: 'application/pdf', originalSize: fx.plain.length * 4 }],
      onBack: () => log.push('back'), onStartOver: () => log.push('start over'), passwordRemoved: true,
    });
  });
  await page.waitForFunction(() => document.querySelector('.ui-result-details')?.textContent.includes('3 pages'));
  r = await page.evaluate(() => ({
    title: document.querySelector('.ui-topbar-title').textContent, back: document.querySelector('.ui-topbar [aria-label="Back to editing"]') != null,
    heading: document.querySelector('.ui-result-heading').textContent, focus: document.activeElement.className,
    // Open and Share, then the rows of the sheet of ways to save.
    buttons: [...document.querySelectorAll('.ui-result-actions .ui-btn, .ui-result-actions .ui-list-main')].map((b) => b.textContent),
    details: document.querySelector('.ui-result-details').textContent, extra: document.querySelector('.ui-result-extra')?.textContent,
    note: document.querySelector('.ui-result-note')?.textContent, unsaved: document.querySelector('.ui-result-unsaved').textContent,
    start: document.querySelector('.ui-result-startover')?.textContent,
    // Its content is the page's one main landmark, where Skip to content leads.
    mains: [...document.querySelectorAll('main, [role="main"]')].map((m) => (m.contains(document.querySelector('.ui-result-heading')) ? m.id : 'other')),
  }));
  check('result screen: its content is the main landmark', r.mains.join('|') === 'content', JSON.stringify(r.mains));
  check('result screen for one PDF', r.title === 'Done' && r.back && r.heading === 'Your PDF is ready' && r.focus === 'ui-result-heading'
    && r.buttons.join('|') === 'Open|Share|Save to Downloads|Save as…|Print' && r.start === 'Start over', JSON.stringify(r));
  check('its details', /^3 pages · \d/.test(r.details) && /^Compressed from .+ \(75% smaller\)$/.test(r.extra) && r.note === 'The new PDF has no password.'
    && r.unsaved.startsWith('Not saved yet.'), JSON.stringify(r));
  // The look (ResultScreen.kt): the file on a top sheet lying on its three pages, the seal across
  // its top edge (16 px in from its end, 22 px above it, 44 px, for the eye only), the watermark's
  // card under the one file, the ways to save as rows of one sheet, each 52 px at least. Once
  // its arrival is over.
  await page.waitForFunction(() => !document.querySelector('.ui-result.is-arriving'));
  r = await page.evaluate(() => {
    const li = document.querySelector('.ui-result-file');
    const seal = li.querySelector('.ui-result-seal');
    const rows = [...document.querySelectorAll('.ui-result-actions .ui-list-item')];
    const fan = (which) => getComputedStyle(li, which);
    return {
      sheets: li.dataset.sheets, stack: li.classList.contains('ui-stack'),
      fanned: [fan('::before'), fan('::after')].map((s) => s.content !== 'none' && s.rotate !== 'none' && parseFloat(s.rotate) < 0),
      seal: [li.clientWidth - seal.offsetLeft - seal.offsetWidth, -seal.offsetTop, seal.offsetWidth, seal.querySelector('svg').getAttribute('aria-hidden')],
      fill: getComputedStyle(li.querySelector('.ui-result-sheet')).backgroundColor,
      markAfter: !!(document.querySelector('.ui-result-files').compareDocumentPosition(document.querySelector('.ui-mark')) & Node.DOCUMENT_POSITION_FOLLOWING),
      rows: rows.map((n) => n.getBoundingClientRect().height >= 52),
      oneSheet: rows.every((n) => n.parentElement === rows[0].parentElement) && rows[0].parentElement.matches('.ui-surface.ui-divided'),
      clear: parseFloat(getComputedStyle(li.querySelector('.ui-result-text')).paddingInlineEnd),
    };
  });
  check('the file on its pages, the seal, the card under it, rows of one sheet', r.sheets === '2' && r.stack && r.fanned.every(Boolean)
    && JSON.stringify(r.seal) === JSON.stringify([16, 22, 44, 'true']) && r.fill === 'rgb(255, 255, 255)' && r.markAfter
    && r.rows.length === 3 && r.rows.every(Boolean) && r.oneSheet && r.clear === 44, JSON.stringify(r));
  await page.screenshot({ path: join(shots, `result-one-${wide ? 'desktop' : 'phone'}.png`), fullPage: true });
  // Open shows the PDF in the reader's preview, which gives the focus back to Open.
  await page.click('.ui-result-actions >> text=Open');
  await page.waitForFunction(() => window.previewed);
  r = await page.evaluate(() => window.previewed);
  check('Open shows the PDF in the reader\'s preview', r.name === 'Report_compressed.pdf' && r.size === fx.plain.length && r.focus === 'Open', JSON.stringify(r));
  // Where the preview can't load, the browser's tab: Open always does something.
  await page.evaluate(() => { window.previewFails = true; window.previewed = null; });
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('.ui-result-actions >> text=Open')]);
  await popup.close();
  // What the tab was opened on: the PDF itself, as a PDF.
  await page.evaluate(() => { window.realOpen = window.open; window.open = (u, target) => { window.opened = [u, target]; return {}; }; });
  await page.click('.ui-result-actions >> text=Open');
  await page.waitForFunction(() => window.opened);
  r = await page.evaluate(async () => { const [u, target] = window.opened; const blob = await (await fetch(u)).blob(); window.open = window.realOpen; window.opened = null; window.previewFails = false; return { u, target, type: blob.type, size: blob.size, previewed: window.previewed }; });
  check('Open shows the PDF in a new tab when the preview can\'t open', r.u.startsWith('blob:') && r.target === '_blank' && r.type === 'application/pdf' && r.size === fx.plain.length && !r.previewed, JSON.stringify(r));
  await page.click('.ui-result-actions >> text=Share');
  check('Share hands the PDF over', (await page.evaluate(() => JSON.stringify(window.shared))) === JSON.stringify([[`Report_compressed.pdf:${fx.plain.length}`]]));
  // Start over asks first while not saved.
  await page.click('.ui-result-startover');
  await page.waitForSelector('dialog[open]');
  check('Start over asks while unsaved', (await page.textContent('dialog[open] .ui-dialog-title')) === 'Start over?');
  await page.click('dialog[open] .ui-btn:has-text("Cancel")');
  await page.waitForTimeout(200);
  // Pressed with the keyboard: the row is off while it saves, and the focus comes back to it.
  await page.focus('.ui-result-actions .ui-list-main:has-text("Save to Downloads")');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  const got = await readDownload(dl);
  check('Save to Downloads: right name and bytes', dl.suggestedFilename() === 'Report_compressed.pdf' && Buffer.compare(Buffer.from(got), Buffer.from(fx.plain)) === 0, dl.suggestedFilename());
  // A PDF tool's wording (PdfToolsViewModel.saveToDownloads), for one PDF too.
  await snackWith(page, 'Saved to Downloads');
  check('Save to Downloads says so as the PDF tools do', (await page.evaluate(() => window.snacks())).includes('Saved to Downloads'), JSON.stringify(await page.evaluate(() => window.snacks())));
  await page.waitForFunction(() => [...document.querySelectorAll('.ui-result-actions .ui-list-main')].some((b) => b.textContent === 'Save to Downloads' && !b.disabled), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  r = await page.evaluate(() => ({ focus: document.activeElement?.textContent, tag: document.activeElement?.tagName }));
  check('the focus stays on Save to Downloads while and after it saves', r.focus === 'Save to Downloads' && r.tag === 'BUTTON', JSON.stringify(r));
  await page.waitForTimeout(100);
  r = await page.evaluate(() => ({ hidden: document.querySelector('.ui-result-unsaved').hidden, saved: result.isSaved() }));
  check('saved: the note goes', r.hidden && r.saved, JSON.stringify(r));
  await page.click('.ui-result-actions >> text=Save as…');
  await snackWith(page, 'Saved');
  check('Save as writes the bytes', await page.evaluate(() => written['Report_compressed.pdf']?.length === fx.plain.length));
  const recent = await page.evaluate(async () => (await (await import('./js/core/recent.js')).listRecent()).map((f) => f.name));
  check('saved files go on Recent files', recent.filter((n) => n === 'Report_compressed.pdf').length >= 1, JSON.stringify(recent));
  await page.click('.ui-result-startover');
  check('Start over once saved doesn\'t ask', await page.evaluate(() => log.includes('start over') && !document.querySelector('dialog[open]')));
  await page.click('.ui-topbar [aria-label="Back to editing"]');
  check('Back', await page.evaluate(() => log.includes('back')));
  await clearSnacks(page);

  // The arrival plays once per result, as it first shows (the headline, the file, its pages, the
  // seal); the same result shown again is at rest at once, and so is every result with reduced
  // motion. Its controls are there from the first frame.
  r = await page.evaluate(async () => {
    const files = [{ name: 'Arrives.pdf', bytes: fx.plain, type: 'application/pdf', pageCount: 3 }];
    const one = kit.output.showResult(document.getElementById('root'), { files, onStartOver: () => {} });
    const first = one.classList.contains('is-arriving');
    const names = ['.ui-result-heading', '.ui-result-file', '.ui-result-seal'].map((s) => getComputedStyle(one.querySelector(s)).animationName);
    const tick = getComputedStyle(one.querySelector('.ui-seal-tick')).animationName;
    const usable = [...one.querySelectorAll('.ui-result-actions button, .ui-result-startover')].every((b) => !b.disabled && b.getClientRects().length);
    await new Promise((res) => setTimeout(res, 900));
    const after = one.classList.contains('is-arriving');
    one.destroy();
    const again = kit.output.showResult(document.getElementById('root'), { files });
    const second = again.classList.contains('is-arriving');
    again.destroy();
    return { first, names, tick, usable, after, second };
  });
  check('the arrival plays once per result', r.first && r.names[0].includes('ui-arrive-rise') && r.names[1].includes('ui-arrive-land') && r.names[2].includes('ui-arrive-seal')
    && r.tick === 'ui-arrive-tick' && r.usable && !r.after && !r.second, JSON.stringify(r));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  r = await page.evaluate(() => {
    const s = kit.output.showResult(document.getElementById('root'), { files: [{ name: 'Still.pdf', bytes: fx.plain, type: 'application/pdf', pageCount: 3 }] });
    const out = { arriving: s.classList.contains('is-arriving'), seal: getComputedStyle(s.querySelector('.ui-result-seal')).opacity, fan: getComputedStyle(s.querySelector('.ui-result-file'), '::after').animationName };
    s.destroy();
    return out;
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  check('with reduced motion the result shows at rest at once', !r.arriving && r.seal === '1' && r.fan === 'none', JSON.stringify(r));

  // Several PDFs: Share all, Save to Downloads, Save to folder…, ZIP, and each its own buttons.
  const parts = await page.evaluate(() => [1, 2, 3].map((n) => ({ name: `Report_split_${n}.pdf`, bytes: fx.plain.slice(), type: 'application/pdf', pageCount: n })));
  await page.evaluate((parts) => {
    window.log = [];
    window.parts = parts.map((p) => ({ ...p, bytes: fx.plain }));
    window.result = kit.output.showResult(document.getElementById('root'), { files: window.parts, zipName: 'Report_split', onStartOver: () => log.push('start over') });
  }, parts);
  r = await page.evaluate(() => ({
    heading: document.querySelector('.ui-result-heading').textContent,
    buttons: [...document.querySelectorAll('.ui-result-actions .ui-btn, .ui-result-actions .ui-list-main')].map((b) => b.textContent),
    rows: [...document.querySelectorAll('.ui-result-file')].map((li) => [...li.querySelectorAll('.ui-result-row-buttons .ui-btn')].map((b) => b.getAttribute('aria-label')).join('/')),
    details: [...document.querySelectorAll('.ui-result-details')].map((d) => d.textContent.split(' · ')[0]),
  }));
  check('result screen for several PDFs', r.heading === 'Your PDFs are ready' && r.buttons.join('|') === 'Share all|Save to Downloads|Save to folder…|Share or save as ZIP'
    && r.rows[0] === 'Open Report_split_1.pdf/Share Report_split_1.pdf/Save Report_split_1.pdf/Print Report_split_1.pdf' && r.details.join() === '1 page,2 pages,3 pages', JSON.stringify(r));
  // Slices of one top sheet: round only at the top of the first and the bottom of the last; the
  // first lies on two sheets and carries the seal; the watermark's card above them.
  r = await page.evaluate(() => {
    const sheets = [...document.querySelectorAll('.ui-result-sheet')].map((s) => getComputedStyle(s));
    const lis = [...document.querySelectorAll('.ui-result-file')];
    return {
      corners: sheets.map((s) => [s.borderTopLeftRadius, s.borderBottomLeftRadius].join(' ')),
      tops: sheets.map((s) => s.borderTopWidth),
      sheets: lis.map((li) => li.dataset.sheets ?? '-').join(),
      seals: lis.map((li) => li.querySelectorAll('.ui-result-seal').length).join(),
      markFirst: !!(document.querySelector('.ui-mark').compareDocumentPosition(document.querySelector('.ui-result-files')) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  check('several: slices of one sheet, the first on two sheets with the seal, the card above', r.corners.join('|') === '16px 0px|0px 0px|0px 16px'
    && r.tops.every((w) => w === '1px') && r.sheets === '2,-,-' && r.seals === '1,0,0' && r.markFirst, JSON.stringify(r));
  await page.screenshot({ path: join(shots, `result-many-${wide ? 'desktop' : 'phone'}.png`), fullPage: true });
  // One file on its own: Save offers Downloads and Save as.
  await page.click('[aria-label="Save Report_split_2.pdf"]');
  check('a file\'s own Save offers both', (await page.evaluate(() => [...document.querySelectorAll('.ui-menu .ui-menu-item')].map((b) => b.textContent).join('|'))) === 'Save to Downloads|Save as…');
  const [one] = await Promise.all([page.waitForEvent('download'), page.click('.ui-menu >> text=Save to Downloads')]);
  check('a file saved on its own', one.suggestedFilename() === 'Report_split_2.pdf');
  // A file's own Save names it (saveOneToDownloads).
  await snackWith(page, 'Saved to Downloads as Report_split_2.pdf');
  await page.waitForFunction(() => !document.querySelectorAll('.ui-result-saved')[1].hidden);
  check('it is marked saved, the others not', await page.evaluate(() => [...document.querySelectorAll('.ui-result-saved')].map((s) => s.hidden).join() === 'true,false,true' && !result.isSaved()));
  await clearSnacks(page);
  await page.click('.ui-result-actions >> text=Save to folder…');
  // The PDF tools say "Saved" (PdfToolsViewModel.saveToFolder).
  await page.waitForFunction(() => window.snacks().includes('Saved'));
  r = await page.evaluate(() => Object.keys(folderFiles));
  check('Save to folder: a name taken gets (1)', r.join('|') === 'Report_split_1.pdf|Report_split_1 (1).pdf|Report_split_2.pdf|Report_split_3.pdf', r.join('|'));
  await page.click('.ui-result-actions >> text=Save to folder…');
  await page.waitForTimeout(300);
  r = await page.evaluate(() => Object.keys(folderFiles));
  check('saving into the same folder again copies nothing twice', r.length === 4, r.join('|'));
  check('all saved', await page.evaluate(() => result.isSaved()));
  // ZIP: Share ZIP, Save ZIP to Downloads, Save ZIP as….
  await page.click('.ui-result-actions >> text=Share or save as ZIP');
  check('the ZIP menu', (await page.evaluate(() => [...document.querySelectorAll('.ui-menu .ui-menu-item')].map((b) => b.textContent).join('|'))) === 'Share ZIP|Save ZIP to Downloads|Save ZIP as…');
  const [zdl] = await Promise.all([page.waitForEvent('download'), page.click('.ui-menu >> text=Save ZIP to Downloads')]);
  const zip = unzipSync(await readDownload(zdl));
  check('ZIP named after the run, with every PDF', zdl.suggestedFilename() === 'Report_split.zip' && Object.keys(zip).join('|') === 'Report_split_1.pdf|Report_split_2.pdf|Report_split_3.pdf'
    && Buffer.compare(Buffer.from(zip['Report_split_3.pdf']), Buffer.from(fx.plain)) === 0, zdl.suggestedFilename() + ' ' + Object.keys(zip).join('|'));
  await page.click('.ui-result-actions >> text=Share or save as ZIP');
  await page.click('.ui-menu >> text=Share ZIP');
  await page.waitForFunction(() => window.shared.length >= 1);
  check('Share ZIP', (await page.evaluate(() => window.shared.at(-1)[0])).startsWith('Report_split.zip:'));
  await page.click('.ui-result-actions >> text=Share all');
  check('Share all', (await page.evaluate(() => window.shared.at(-1).length)) === 3);
  await clearSnacks(page);
  // Images to PDF's wording (MainViewModel): the count of PDFs, to Downloads and to the folder.
  await page.evaluate(() => {
    window.folderFiles = {};
    window.result = kit.output.showResult(document.getElementById('root'), { files: window.parts.map((p) => ({ ...p })), zipName: 'Images', wording: 'images' });
  });
  // Each of its PDFs has Open and Print buttons of its own at the end of its row (FileRow), no
  // Share or Save; the seal lies above them, so the first row's details keep no room for it.
  r = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.ui-result-file')].map((li) => [...li.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')).join('/')),
    clear: parseFloat(getComputedStyle(document.querySelector('.ui-result-text')).paddingInlineEnd),
  }));
  check('Images to PDF: each PDF its Open and Print', r.rows.join('|') === 'Open Report_split_1.pdf/Print Report_split_1.pdf|Open Report_split_2.pdf/Print Report_split_2.pdf|Open Report_split_3.pdf/Print Report_split_3.pdf'
    && r.clear === 0, JSON.stringify(r));
  await Promise.all([page.waitForEvent('download'), page.click('.ui-result-actions >> text=Save to Downloads')]);
  await snackWith(page, 'Saved 3 PDFs to Downloads');
  await clearSnacks(page);
  await page.click('.ui-result-actions >> text=Save to folder…');
  await snackWith(page, 'Saved 3 PDFs to the folder');
  await clearSnacks(page);

  // A folder as Chromium's are: it refuses (TypeError) a name with a character that doesn't show
  // or that starts with "~". Here its storage is also full when the third file is written, once.
  await page.evaluate(() => {
    window.folderFiles = {};
    window.failWrites = 1;
    const refused = (n) => /[\p{Cf}\p{Cc}\p{Noncharacter_Code_Point}]/u.test(n) || n.startsWith('~');
    const dir = {
      name: 'Docs',
      async getFileHandle(n, o = {}) {
        if (refused(n)) throw new TypeError('Name is not allowed.');
        if (!(n in folderFiles) && !o.create) throw new DOMException('no', 'NotFoundError');
        if (!(n in folderFiles)) folderFiles[n] = new Uint8Array(0);
        return {
          name: n,
          createWritable: async () => ({
            async write(b) {
              if (n.startsWith('Notes') && window.failWrites-- > 0) throw new DOMException('full', 'QuotaExceededError');
              folderFiles[n] = new Uint8Array(b);
            },
            async close() {}, async abort() {},
          }),
        };
      },
      async removeEntry(n) { delete folderFiles[n]; },
      async isSameEntry(o) { return o === dir; },
    };
    window.showDirectoryPicker = async () => dir;
    const named = ['Invoice.pdf', 'گزارش‌ها.pdf', 'Notes.pdf', '~draft.pdf', 'Last‎.pdf'].map((name) => ({ ...window.parts[0], name }));
    window.result = kit.output.showResult(document.getElementById('root'), { files: named, zipName: 'Report' });
  });
  await page.click('.ui-result-actions >> text=Save to folder…');
  await snackWith(page, 'Couldn\'t save the PDF. Check that there is enough free storage.');
  r = await page.evaluate(() => ({ files: Object.entries(folderFiles).map(([n, b]) => `${n}:${b.length > 0}`), saved: result.isSaved() }));
  check('Save to folder: a name the folder refuses is saved without what it refuses, and the file that couldn\'t be written leaves no empty file',
    r.files.join('|') === 'Invoice.pdf:true|گزارشها.pdf:true' && !r.saved, JSON.stringify(r));
  await clearSnacks(page);
  await page.click('.ui-result-actions >> text=Save to folder…');
  await page.waitForFunction(() => window.snacks().includes('Saved'));
  r = await page.evaluate(() => ({ files: Object.entries(folderFiles).map(([n, b]) => `${n}:${b.length > 0}`), saved: result.isSaved() }));
  check('saving into that folder again adds only what the save that failed didn\'t reach',
    r.files.join('|') === 'Invoice.pdf:true|گزارشها.pdf:true|Notes.pdf:true|_draft.pdf:true|Last.pdf:true' && r.saved, JSON.stringify(r));
  await clearSnacks(page);

  // Without share or pickers (Firefox, say): what the browser can do, and nothing else.
  await page.evaluate(() => {
    delete window.showSaveFilePicker; delete window.showDirectoryPicker;
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    window.showSaveFilePicker = undefined; window.showDirectoryPicker = undefined;
    kit.output.showResult(document.getElementById('root'), { files: window.parts, zipName: 'Report_split' });
  });
  r = await page.evaluate(() => ({
    buttons: [...document.querySelectorAll('.ui-result-actions .ui-btn')].map((b) => b.textContent),
    saves: [...document.querySelectorAll('.ui-result-actions .ui-list-main')].map((b) => b.textContent),
    rows: [...document.querySelectorAll('.ui-result-file')][0].querySelectorAll('.ui-result-row-buttons .ui-btn').length,
  }));
  // No Share all (nothing to share with), so no main button: the rows alone.
  check('only what the browser can do', !r.buttons.length && r.saves.join('|') === 'Save to Downloads|Share or save as ZIP' && r.rows === 3, JSON.stringify(r));
  const [direct] = await Promise.all([page.waitForEvent('download'), page.click('[aria-label="Save Report_split_1.pdf"]')]);
  check('Save goes straight to Downloads without a picker', direct.suggestedFilename() === 'Report_split_1.pdf');
  await clearSnacks(page);

  // Hundreds of PDFs (Split, every page): the first rows at once, the others a batch at a time,
  // all there in the end, each with its pages counted.
  r = await page.evaluate(async () => {
    // Only the last one's pages are left to count (with pdf.js).
    const files = Array.from({ length: 260 }, (_, i) => ({ name: `Part_${i + 1}.pdf`, bytes: fx.plain, type: 'application/pdf', ...(i < 259 ? { pageCount: 3 } : {}) }));
    window.result = kit.output.showResult(document.getElementById('root'), { files, zipName: 'Parts' });
    const atOnce = document.querySelectorAll('.ui-result-file').length;
    const t0 = performance.now();
    while (document.querySelectorAll('.ui-result-file').length < 260 && performance.now() - t0 < 10000) await new Promise((res) => setTimeout(res, 50));
    const rows = [...document.querySelectorAll('.ui-result-file')];
    return { atOnce, all: rows.length, last: rows.at(-1).querySelector('.ui-result-name').textContent, saveButtons: document.querySelectorAll('.ui-result-row-buttons [aria-label^="Save "]').length, files: result.files.length };
  });
  check('hundreds of rows: a screenful at once, then all of them', r.atOnce > 0 && r.atOnce < 260 && r.all === 260 && r.last === 'Part_260.pdf' && r.saveButtons === 260 && r.files === 260, JSON.stringify(r));
  await page.waitForFunction(() => /^3 pages/.test(document.querySelectorAll('.ui-result-details')[259]?.textContent ?? ''), null, { timeout: 20000 });
  await page.evaluate(() => result.destroy());

  // A ZIP opened from Recent files is downloaded, and the list stays as it is (the app's open
  // only shows a file).
  r = await page.evaluate(async () => {
    const recent = await import('./js/core/recent.js');
    await recent.clearRecent?.();
    const zip = { name: 'Old.zip', bytes: new Uint8Array([0x50, 0x4b, 5, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), type: 'application/zip' };
    await recent.addRecent({ ...zip, size: zip.bytes.length });
    await new Promise((res) => setTimeout(res, 20));
    await recent.addRecent({ name: 'New.pdf', bytes: fx.plain, type: 'application/pdf', size: fx.plain.length });
    const before = (await recent.listRecent()).map((f) => f.name + '@' + f.savedAt);
    window.zipToOpen = zip;
    return { before, hasClear: typeof recent.clearRecent === 'function' };
  });
  const [zdown] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => kit.output.openFile(window.zipToOpen))]);
  await page.waitForTimeout(300);
  const after = await page.evaluate(async () => (await (await import('./js/core/recent.js')).listRecent()).map((f) => f.name + '@' + f.savedAt));
  check('a ZIP opened is downloaded without going on Recent files again', zdown.suggestedFilename() === 'Old.zip'
    && JSON.stringify(after.filter((n) => /^(Old\.zip|New\.pdf)@/.test(n))) === JSON.stringify(r.before.filter((n) => /^(Old\.zip|New\.pdf)@/.test(n))), JSON.stringify({ before: r.before, after }));
}

// ---------------------------------------------------------------------------------------------
// batch.js

async function testBatch(page) {
  // BatchChoicesTest, in the page.
  let r = await page.evaluate(() => {
    const { BatchChoices } = kit.batch;
    const start = new BatchChoices([], 1).following([10, 20, 30]);
    const out = {};
    out.a = [start.files.map((f) => f.id).join(), start.files.map((f) => f.choice).join(), start.files.map((f) => f.name).join(), start.common, start.choiceOf(99), start.nameOf(99)];
    const extreme = start.withAll(2);
    const oneLess = extreme.withChoice(20, 0);
    const added = oneLess.following([10, 20, 30, 40]);
    out.b = [extreme.files.map((f) => f.choice).join(), extreme.common, oneLess.files.map((f) => f.choice).join(), oneLess.common, added.choiceOf(40), added.choiceOf(20),
      added.withAll(1).files.map((f) => f.choice).join(), oneLess.withChoice(99, 1).equals(oneLess)];
    const each = start.withChoice(10, 2).withChoice(20, 2).withChoice(30, 2);
    const left = start.withChoice(10, 0).following([10]);
    out.c = [each.common, each.following([10, 20, 30, 40]).choiceOf(40), each.following([10, 20, 30, 40]).common, left.all, left.following([10, 50]).choiceOf(50)];
    const chosen = start.withName(30, 'Thirty').withChoice(30, 0);
    const next = chosen.following([30, 10]);
    out.d = [next.files.map((f) => f.id).join(), next.nameOf(30), next.choiceOf(30), next.nameOf(20), next.following([30, 10, 20]).nameOf(20), next.following([30, 10, 10]) === next, chosen.following([]).equals(new BatchChoices([], 1))];
    const named = start.withName(10, ' my report.pdf ');
    out.e = [named.nameOf(10), named.withName(10, null).nameOf(10), named.withName(99, 'x').equals(named)];
    const packed = start.withAll(2).withChoice(20, 0).withName(10, 'Été / notes').withName(30, '');
    out.f = [BatchChoices.from(JSON.parse(JSON.stringify(packed))).equals(packed), BatchChoices.from(null, 2).equals(new BatchChoices([], 2)), BatchChoices.from({ files: [{ id: 1 }], all: 1 }).equals(new BatchChoices([], 0))];
    return out;
  });
  check('BatchChoices: files added start with the choice for all', JSON.stringify(r.a) === JSON.stringify(['10,20,30', '1,1,1', ',,', 1, 1, null]), JSON.stringify(r.a));
  check('BatchChoices: choice for all, then one of its own', JSON.stringify(r.b) === JSON.stringify(['2,2,2', 2, '2,0,2', null, 2, 0, '1,1,1,1', true]), JSON.stringify(r.b));
  check('BatchChoices: a file added takes the choice the others all have', JSON.stringify(r.c) === JSON.stringify([2, 2, 2, 0, 0]), JSON.stringify(r.c));
  check('BatchChoices: following', JSON.stringify(r.d) === JSON.stringify(['30,10', 'Thirty', 0, null, null, true, true]), JSON.stringify(r.d));
  check('BatchChoices: names as typed', JSON.stringify(r.e) === JSON.stringify([' my report.pdf ', null, true]), JSON.stringify(r.e));
  check('BatchChoices: kept and taken back', r.f.every(Boolean), JSON.stringify(r.f));

  // The list: a card per file, its own level, its name with .pdf.
  await page.evaluate(() => {
    window.log = [];
    window.names = { 1: 'alpha_compressed', 2: 'beta_compressed', 3: 'gamma_compressed' };
    window.levels = { 1: 1, 2: 1, 3: 2 };
    window.items = [{ id: 1, name: 'alpha.pdf', detail: '3 pages · 2.4 kB' }, { id: 2, name: 'beta.pdf', detail: '1 page · 1.9 kB' }, { id: 3, name: 'gamma.pdf', detail: '7 pages · 619 kB' }];
    window.blist = kit.batch.batchList({
      items,
      nameOf: (id) => names[id],
      onRename: (id, n) => { names[id] = n; log.push(`rename:${id}:${n}`); },
      onRemove: (id) => { log.push('remove:' + id); items = items.filter((i) => i.id !== id); blist.setItems(items); },
      onAdd: () => log.push('add'),
      choice: { label: 'Compression', options: [{ value: 0, label: 'Less' }, { value: 1, label: 'Recommended' }, { value: 2, label: 'Extreme' }], valueOf: (id) => levels[id], onChange: (id, v) => { levels[id] = v; log.push(`level:${id}:${v}`); } },
    });
    mount(blist);
  });
  r = await page.evaluate(() => ({
    cards: [...blist.querySelectorAll('.ui-file-card')].map((c) => c.querySelector('.ui-file-name').textContent + '|' + c.querySelector('.ui-file-detail').textContent),
    fields: [...blist.querySelectorAll('.ui-field-input')].map((i) => i.value), suffix: blist.querySelector('.ui-field-suffix').textContent,
    label: blist.querySelector('.ui-field-label').textContent, chosen: [...blist.querySelectorAll('.ui-segmented')].map((s) => s.value).join(),
    group: document.getElementById(blist.querySelector('.ui-segmented').getAttribute('aria-labelledby')).textContent,
    add: blist.querySelector('.ui-batch-add').textContent,
  }));
  check('batch list', r.cards[0] === 'alpha.pdf|3 pages · 2.4 kB' && r.fields.join() === 'alpha_compressed,beta_compressed,gamma_compressed' && r.suffix === '.pdf'
    && r.label === 'File name' && r.chosen === '1,1,2' && r.group === 'Compression' && r.add === 'Add PDFs', JSON.stringify(r));
  await page.screenshot({ path: join(shots, 'batch-phone.png'), fullPage: true });
  await page.fill('.ui-batch-item:nth-child(3) .ui-field-input', 'My gamma');
  await page.click('.ui-batch-item:nth-child(2) .ui-segment >> text=Less');
  await page.click('[aria-label="Remove alpha.pdf"]');
  r = await page.evaluate(() => ({
    log: log.slice(-3), fields: [...blist.querySelectorAll('.ui-field-input')].map((i) => i.value), focus: document.activeElement.getAttribute('aria-label'),
  }));
  check('renaming, a level of its own, removing keeps what is typed', r.log.join('|') === 'rename:3:My gamma|level:2:0|remove:1' && r.fields.join() === 'beta_compressed,My gamma' && r.focus === 'Remove beta.pdf', JSON.stringify(r));
  await page.click('.ui-batch-add');
  check('Add PDFs', await page.evaluate(() => log.at(-1) === 'add'));
  await page.evaluate(() => { levels[2] = 2; levels[3] = 2; blist.refreshChoices(); });
  check('refreshChoices', (await page.evaluate(() => [...blist.querySelectorAll('.ui-segmented')].map((s) => s.value).join())) === '2,2');
  // Typing in a card's name while PDFs are added (and the list is laid out again with the same
  // cards) goes on in that field: the card is never taken out of the page.
  await page.click('.ui-batch-item:nth-child(2) .ui-field-input');
  await page.keyboard.press('End');
  await page.keyboard.type('ab');
  await page.evaluate(() => {
    blist.setItems(items);
    items = [...items, { id: 4, name: 'delta.pdf', detail: '1 page · 1 kB' }];
    names[4] = 'delta_compressed';
    blist.setItems(items);
  });
  await page.keyboard.type(' cd');
  r = await page.evaluate(() => ({
    focus: document.activeElement.getAttribute('aria-label'), cards: blist.querySelectorAll('.ui-file-card').length,
    value: blist.querySelectorAll('.ui-field-input')[1].value, log: log.filter((l) => l.startsWith('remove')).length,
  }));
  check('adding PDFs while a name is typed keeps the focus in it', r.focus === 'File name for gamma.pdf' && r.cards === 3 && r.value === 'My gammaab cd' && r.log === 1, JSON.stringify(r));
  // A card added before the others, and one taken away, leave the field typed in where it is.
  await page.evaluate(() => {
    items = [{ id: 5, name: 'first.pdf', detail: '1 page · 1 kB' }, ...items.filter((i) => i.id !== 2)];
    names[5] = 'first_compressed';
    blist.setItems(items);
  });
  await page.keyboard.type('!');
  r = await page.evaluate(() => ({
    focus: document.activeElement.getAttribute('aria-label'), order: [...blist.querySelectorAll('.ui-file-name')].map((n) => n.textContent).join(),
  }));
  check('cards added before and removed around the field keep its focus', r.focus === 'File name for gamma.pdf' && r.order === 'first.pdf,gamma.pdf,delta.pdf'
    && (await page.evaluate(() => names[3])) === 'My gammaab cd!', JSON.stringify(r));

  // runBatch: "PDF 2 of 4" and the name, failures named, the others still made.
  await page.evaluate(() => {
    const { UserError } = kit.errors;
    window.runs = kit.batch.runBatch([{ name: 'a.pdf' }, { name: 'b.pdf' }, { name: 'c.pdf' }, { name: 'd.pdf' }, { name: 'e.pdf' }], async (item, i, { onProgress, signal }) => {
      onProgress(1, 2);
      await new Promise((r) => setTimeout(r, i === 1 ? 900 : 60));
      if (signal.aborted) return null;
      if (item.name === 'c.pdf' || item.name === 'e.pdf') throw new UserError('pdf_certificate_unsupported');
      if (item.name === 'd.pdf') throw new Error('boom');
      return { name: item.name.replace('.pdf', '_done.pdf'), bytes: new Uint8Array([i]), type: 'application/pdf' };
    });
  });
  await page.waitForFunction(() => document.querySelector('.ui-progress-label')?.textContent === 'PDF 2 of 5' && getComputedStyle(document.querySelector('.ui-progress-dialog')).visibility === 'visible');
  r = await page.evaluate(() => ({ title: document.querySelector('.ui-progress-dialog .ui-dialog-title').textContent, name: document.querySelector('.ui-progress-detail').textContent, now: Number(document.querySelector('.ui-progress-dialog [role=progressbar]').getAttribute('aria-valuenow')) }));
  check('runBatch progress', r.title === 'Working on your PDFs…' && r.name === 'b.pdf' && r.now >= 20 && r.now <= 40, JSON.stringify(r));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'batch-progress-phone.png') });
  r = await page.evaluate(async () => { const x = await window.runs; return { out: x.outputs.map((o) => o.name), failed: x.failures.map((f) => f.item.name), cancelled: x.cancelled }; });
  check('runBatch makes the others', r.out.join() === 'a_done.pdf,b_done.pdf' && r.failed.join() === 'c.pdf,d.pdf,e.pdf' && !r.cancelled, JSON.stringify(r));
  await snackWith(page, 'c.pdf, e.pdf: These PDFs are locked with a certificate (digital ID). Usugami can only open PDFs locked with a password.');
  await snackWith(page, "Couldn't process d.pdf. Check the file and free storage.", 15000);
  await clearSnacks(page);
  // Cancel: nothing made.
  await page.evaluate(() => {
    window.runs = kit.batch.runBatch([{ name: 'a.pdf' }, { name: 'b.pdf' }], async (item, i, { signal }) => {
      await new Promise((resolve, reject) => { const t = setTimeout(resolve, 5000); signal.addEventListener('abort', () => { clearTimeout(t); reject(new kit.errors.CancelledError()); }); });
      return { name: item.name, bytes: new Uint8Array(1) };
    });
  });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.ui-progress-dialog')).visibility === 'visible');
  await page.click('dialog[open] .ui-btn:has-text("Cancel")');
  r = await page.evaluate(async () => { const x = await window.runs; return { out: x.outputs.length, cancelled: x.cancelled, open: !!document.querySelector('dialog[open]:not(.is-closing)') }; });
  check('Cancel stops the batch with nothing made', r.out === 0 && r.cancelled && !r.open, JSON.stringify(r));
  // onProgress(done, null): how many isn't known yet (a Word document's pages): no end for one
  // file, this file's start for several. onStep: the third line, cleared for the next file.
  r = await page.evaluate(async () => {
    const seen = [];
    const look = () => {
      const bar = document.querySelector('.ui-progress-dialog [role=progressbar]');
      const step = document.querySelector('.ui-progress-dialog .ui-progress-step');
      return { endless: bar.classList.contains('is-indeterminate'), now: bar.getAttribute('aria-valuenow'), step: step.hidden ? null : step.textContent };
    };
    await kit.batch.runBatch([{ name: 'w.docx' }], async (item, i, { onProgress, onStep }) => {
      onProgress(3, null);
      onStep('Page 3');
      seen.push(look());
      return { name: 'w.pdf', bytes: new Uint8Array(1) };
    }, { delay: 0 });
    await new Promise((res) => setTimeout(res, 250));
    await kit.batch.runBatch([{ name: 'a.docx' }, { name: 'b.docx' }], async (item, i, { onProgress, onStep }) => {
      seen.push(look());
      onProgress(2, null);
      if (i === 0) onStep('Page 2');
      seen.push(look());
      return { name: item.name + '.pdf', bytes: new Uint8Array(1) };
    }, { delay: 0 });
    return seen;
  });
  check('runBatch: a count not known yet, and the step line', JSON.stringify(r) === JSON.stringify([
    { endless: true, now: null, step: 'Page 3' },
    { endless: false, now: '0', step: null }, { endless: false, now: '0', step: 'Page 2' },
    { endless: false, now: '50', step: null }, { endless: false, now: '50', step: null },
  ]), JSON.stringify(r));
  await page.waitForTimeout(250);

  // One file works as the tools do for one: its own message.
  r = await page.evaluate(async () => {
    const x = await kit.batch.runBatch([{ name: 'only.pdf' }], async () => { throw new kit.errors.UserError('pdf_import_failed'); }, { delay: 0 });
    return { failed: x.failures.length, title: null };
  });
  await snackWith(page, "Couldn't open that PDF. It may be damaged or unsupported.");
  check('one file failing says why', r.failed === 1);
  await clearSnacks(page);
  r = await page.evaluate(async () => {
    const x = await kit.batch.runBatch([{ name: 'x.pdf' }, { name: 'y.pdf' }], async () => { throw new kit.errors.UserError('page_numbers_all_skipped'); }, { named: { page_numbers_all_skipped: 'batch_failed' } });
    return x.failures.length;
  });
  await snackWith(page, "Couldn't process 2 files: x.pdf, y.pdf. Check the files and free storage.");
  check('named failures together', r === 2);
  await clearSnacks(page);
}

// ---------------------------------------------------------------------------------------------
// Tab never leaves the focus under the sticky top bar or bottom bar (WCAG 2.2 Focus Not Obscured).

async function testFocusClear(page) {
  await page.evaluate(() => {
    const screen = document.createElement('div');
    const page = document.createElement('div');
    page.className = 'page';
    for (let i = 0; i < 24; i++) page.append(kit.ui.button({ label: 'Button ' + (i + 1), variant: 'outlined' }), document.createElement('br'));
    screen.append(kit.ui.topBar({ title: 'Merge PDF', onBack: () => {} }), page, kit.ui.bottomBar(kit.ui.button({ label: 'Merge PDFs' })));
    mount(screen);
    window.scrollTo(0, 0);
    document.querySelector('.ui-topbar button').focus();
  });
  const hidden = [];
  // From the back arrow: 24 buttons, then the bar's button.
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const r = await page.evaluate(() => {
      const f = document.activeElement.getBoundingClientRect();
      const top = document.querySelector('.ui-topbar').getBoundingClientRect();
      const bottom = document.querySelector('.ui-bottombar').getBoundingClientRect();
      const inBar = document.activeElement.closest('.ui-topbar, .ui-bottombar');
      return { name: document.activeElement.tagName + ':' + document.activeElement.textContent.slice(0, 30), under: !inBar && (f.top < top.bottom - 1 || f.bottom > bottom.top + 1) };
    });
    if (r.under) hidden.push(r.name);
  }
  check('Tab never leaves the focus under the top or bottom bar', hidden.length === 0, hidden.join(', '));
  await page.evaluate(() => window.scrollTo(0, 0));
}

// ---------------------------------------------------------------------------------------------
// Desktops: the action bar's content is centred and at most 480 px wide (as the app's ActionBar;
// --ui-column is no longer read), and the empty state has one width whatever the column a tool
// gives it.

async function testDesktopColumns(page) {
  const r = await page.evaluate(() => {
    const screen = document.createElement('div');
    screen.style.setProperty('--ui-column', '640px');
    const wide = document.createElement('div');
    wide.style.width = '1056px';
    wide.append(kit.ui.emptyState({ title: 'Choose PDF', onClick: () => {} }));
    const set = kit.ui.bottomBar(kit.ui.button({ label: 'Compress PDF' }));
    screen.append(wide, set);
    mount(screen);
    const box = (el) => el.getBoundingClientRect();
    const b = box(set.querySelector('.ui-btn'));
    return { button: [b.left, b.right, b.height], bar: [box(set).left, box(set).right, box(set).height], empty: box(wide.querySelector('.ui-empty')).width };
  });
  const middle = (r.bar[0] + r.bar[1]) / 2;
  check('the main button is centred in the action bar, 480 px wide at most', Math.abs(r.button[1] - r.button[0] - 480) <= 1 && Math.abs((r.button[0] + r.button[1]) / 2 - middle) <= 1
    && r.button[2] === 52 && r.bar[2] === 76, JSON.stringify(r));
  check('the empty state is 640 px wide at most on desktops', r.empty <= 640.5, JSON.stringify(r));
}

// ---------------------------------------------------------------------------------------------
// Memory (Chromium, through the DevTools protocol): a screen taken off the page without being
// cleaned up (its drop zone not detached, its result screen not destroyed, unsaved) is let go
// with everything it holds, and top bars don't pile up listeners on the document.

async function testMemory(page) {
  const cdp = await page.context().newCDPSession(page);
  const scrollListeners = async () => {
    const { result } = await cdp.send('Runtime.evaluate', { expression: 'document' });
    const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
    await cdp.send('Runtime.releaseObject', { objectId: result.objectId });
    return listeners.filter((l) => l.type === 'scroll').length;
  };
  const before = await scrollListeners();
  await page.evaluate(async () => {
    const big = new Uint8Array(32 * 1024 * 1024);
    big[1] = 1;
    const screen = document.createElement('div');
    const holder = document.createElement('div');
    const src = await kit.pdfdoc.openPdf({ name: 'many.pdf', bytes: fx.many });
    const grid = kit.pagegrid.pageGrid({ count: src.pageCount, thumbnail: (i, w, o) => src.thumbnail(i, w, o), selectable: true, selected: new Set() });
    screen.append(
      kit.ui.topBar({ title: 'Compress PDF', onBack: () => big.length }),
      kit.ui.segmented({ label: 'Level', value: 1, options: [{ value: 0, label: 'Less' }, { value: 1, label: 'Recommended' }], onChange: () => big.length }),
      kit.ui.emptyState({ title: 'Choose PDF', onFiles: () => big.length }),
      grid, holder);
    mount(screen);
    kit.output.showResult(holder, { files: [{ name: 'Kept.pdf', bytes: big, type: 'application/pdf', pageCount: 1 }], onBack: () => big.length });
    holder.prepend(kit.ui.topBar({ title: 'Done', onBack: () => big.length }));
    window.leftScreen = new WeakRef(screen);
    window.leftBytes = new WeakRef(big);
    window.leftSrc = src;
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => window.scrollTo(0, 40));
  const during = await scrollListeners();
  await page.evaluate(() => {
    // Left as a screen is when the router moves on: taken off the page, nothing more.
    document.getElementById('root').replaceChildren();
    window.leftSrc.close();
    window.leftSrc = null;
  });
  await page.waitForTimeout(400);
  for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(100);
  for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage');
  const alive = await page.evaluate(() => ({ screen: !!window.leftScreen.deref(), bytes: !!window.leftBytes.deref() }));
  check('a screen left without cleaning up is let go, with what it held', !alive.screen && !alive.bytes, JSON.stringify(alive));
  check('top bars share one scroll listener', during <= before + 1 && (await scrollListeners()) <= before + 1, JSON.stringify({ before, during }));
  await cdp.detach();
}

// ---------------------------------------------------------------------------------------------
// The kit's newer parts: sheets, rows and notes, the tool button, check boxes, radio rows, the
// search field, the busy ring, the edge fade, the centred slider, the press feedback, the sizes.

async function testParts(page) {
  let r = await page.evaluate(() => {
    window.log = [];
    const { sheet, divider, note, wellNote, listItem, toolButton, checkboxRow, radioRows, searchField, busyRing } = kit.ui;
    const wrap = document.createElement('div');
    wrap.id = 'parts';
    window.plain = sheet({ divided: true, content: [listItem({ icon: 'language', title: 'Language', detail: 'English', onClick: () => log.push('row') }), listItem({ icon: 'brightness_medium', title: 'Appearance', detail: 'System default', onClick: () => {} })] });
    window.grouped = sheet({ group: true, label: 'Watermark', padded: true, content: note('A note') });
    window.press = sheet({ variant: 'lilac', onClick: () => log.push('sheet'), content: 'Scan document' });
    window.line = divider({ inset: 56 });
    window.well = wellNote('Title: Report', { label: 'Document info' });
    window.draw = toolButton({ icon: 'edit', label: 'Draw', toggle: true, onClick: () => log.push('draw') });
    window.copy = toolButton({ icon: 'content_copy', label: 'Copy', onClick: () => log.push('copy') });
    window.box = checkboxRow({ label: 'Apply to all pages', checked: false, onChange: (v) => log.push('box:' + v) });
    window.radios = radioRows({ label: 'Appearance', value: 'system', options: [{ value: 'system', label: 'System default' }, { value: 'light', label: 'Light' }, { value: 'fr', label: 'Français', lang: 'fr' }], onChange: (v) => log.push('radio:' + v) });
    window.search = searchField({ placeholder: 'Search tools', clearLabel: 'Clear search', onInput: (v) => log.push('search:' + v) });
    window.busy = busyRing({ label: 'Working' });
    wrap.append(plain, grouped, press, line, well, draw, copy, box, radios, search, busy);
    mount(wrap);
    const role = (n) => n.getAttribute('role');
    return {
      plain: [plain.tagName, role(plain), plain.querySelectorAll('.ui-list-main').length],
      grouped: [role(grouped), grouped.getAttribute('aria-label')],
      press: [press.tagName, press.type, role(press), press.classList.contains('ui-surface--lilac')],
      line: [line.getAttribute('aria-hidden'), line.tagName],
      well: [role(well), well.getAttribute('aria-label')],
      tools: [draw.getAttribute('aria-pressed'), copy.hasAttribute('aria-pressed'), draw.textContent],
      box: [box.tagName, box.input.type, box.checked],
      radios: [role(radios), [...radios.querySelectorAll('input')].map((i) => i.type + ':' + i.checked).join(), radios.querySelector('[lang="fr"]')?.textContent],
      search: [search.input.type, search.input.getAttribute('aria-label'), search.clearButton.hidden, search.clearButton.getAttribute('aria-label')],
      busy: [role(busy), busy.getAttribute('aria-label')],
    };
  });
  const want = {
    plain: ['DIV', null, 2], grouped: ['group', 'Watermark'], press: ['BUTTON', 'button', null, true], line: ['true', 'DIV'], well: ['group', 'Document info'],
    tools: ['false', false, 'Draw'], box: ['LABEL', 'checkbox', false], radios: ['radiogroup', 'radio:true,radio:false,radio:false', 'Français'],
    search: ['search', 'Search tools', true, 'Clear search'], busy: ['status', 'Working'],
  };
  check('sheets, notes, tool buttons, check box, radio rows, search field and busy ring: roles and names', JSON.stringify(r) === JSON.stringify(want), JSON.stringify(r));

  // Using them.
  await page.click('#parts .ui-check-row');
  await page.click('#parts .ui-tool-btn >> nth=0');
  await page.evaluate(() => draw.setPressed(true));
  await page.click('#parts .ui-radio-row >> nth=1');
  await page.focus('#parts .ui-radio-input >> nth=1');
  await page.keyboard.press('ArrowDown');
  await page.click('#parts .ui-surface--clickable');
  await page.click('#parts .ui-field--search input');
  await page.keyboard.type('pdf');
  r = await page.evaluate(() => ({ log: log.join(), box: box.checked, value: radios.value, draw: draw.getAttribute('aria-pressed'), clear: search.clearButton.hidden }));
  check('the check box, a tool, the radio rows (arrow keys too), a clickable sheet, the search field', r.log === 'box:true,draw,radio:light,radio:fr,sheet,search:p,search:pd,search:pdf' && r.box && r.value === 'fr' && r.draw === 'true' && !r.clear, JSON.stringify(r));
  await page.click('#parts [aria-label="Clear search"]');
  r = await page.evaluate(() => ({ last: log.at(-1), value: search.value, hidden: search.clearButton.hidden, focus: document.activeElement === search.input }));
  check('Clear search empties the field and keeps the focus in it', r.last === 'search:' && r.value === '' && r.hidden && r.focus, JSON.stringify(r));

  // The press feedback: there at once; a button keeps it until its scale has landed (140 ms), a
  // row lets go as the finger lifts; nothing for what is off.
  r = await page.evaluate(() => {
    const { button, listItem } = kit.ui;
    window.pb = button({ label: 'Press me' });
    window.off = button({ label: 'Off', disabled: true });
    window.prow = listItem({ title: 'Row', onClick: () => {} });
    document.getElementById('parts').append(pb, off, prow);
    return true;
  });
  const centre = async (sel) => page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, sel);
  let p = await centre('#parts > .ui-btn:not(:disabled)');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const down = await page.evaluate(() => pb.classList.contains('is-pressed'));
  await page.mouse.up();
  const justAfter = await page.evaluate(() => pb.classList.contains('is-pressed'));
  await page.waitForTimeout(200);
  const later = await page.evaluate(() => pb.classList.contains('is-pressed'));
  p = await centre('#parts > .ui-list-item .ui-list-main');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const rowDown = await page.evaluate(() => prow.querySelector('.ui-list-main').classList.contains('is-pressed'));
  await page.mouse.up();
  const rowUp = await page.evaluate(() => prow.querySelector('.ui-list-main').classList.contains('is-pressed'));
  p = await centre('#parts > .ui-btn:disabled');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const offDown = await page.evaluate(() => off.classList.contains('is-pressed'));
  await page.mouse.up();
  check('press: at once, a button held until its scale lands, a row let go at once, nothing when off', down && justAfter && !later && rowDown && !rowUp && !offDown, JSON.stringify({ down, justAfter, later, rowDown, rowUp, offDown }));

  // Paper parts press the same way: Enter on a page tile, a swatch, the blank sheet or a clickable
  // empty state tints it; the page pill is held, as a button, until its scale lands.
  await page.evaluate(() => {
    const mk = (tag, cls, text) => Object.assign(document.createElement(tag), { type: 'button', className: cls, textContent: text });
    const holder = document.createElement('div');
    holder.id = 'paper-press';
    holder.append(mk('button', 'ui-page', '1'), mk('button', 'ui-swatch', 'Red'), mk('button', 'ui-blank', 'Blank'), mk('button', 'ui-page-pill', '3 / 6'),
      kit.ui.emptyState({ icon: 'add', title: 'Choose PDFs', onClick: () => {} }));
    document.getElementById('parts').append(holder);
  });
  const paperPress = {};
  for (const sel of ['.ui-page', '.ui-swatch', '.ui-blank', '.ui-empty', '.ui-page-pill']) {
    await page.focus(`#paper-press ${sel}`);
    await page.keyboard.down('Enter');
    paperPress[sel] = await page.evaluate((s) => document.querySelector(`#paper-press ${s}`).classList.contains('is-pressed'), sel);
    await page.keyboard.up('Enter');
  }
  p = await centre('#paper-press .ui-page-pill');
  let pillHeld = false;
  let pillLater = true;
  // Read right after the click: a machine too busy to answer in time reads it late, so tried again.
  for (let attempt = 0; attempt < 3 && !(pillHeld && !pillLater); attempt++) {
    await page.waitForTimeout(200);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.up();
    pillHeld = await page.evaluate(() => document.querySelector('#paper-press .ui-page-pill').classList.contains('is-pressed'));
    await page.waitForTimeout(200);
    pillLater = await page.evaluate(() => document.querySelector('#paper-press .ui-page-pill').classList.contains('is-pressed'));
  }
  // Gone again, and the page back at its top, for the checks after this.
  await page.evaluate(() => { document.getElementById('paper-press').remove(); document.activeElement?.blur(); scrollTo(0, 0); });
  check('press: paper parts too, the page pill held until its scale lands', Object.values(paperPress).every(Boolean) && pillHeld && !pillLater, JSON.stringify({ paperPress, pillHeld, pillLater }));

  // The edge fade: only at a side with more beyond it.
  r = await page.evaluate(async () => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;overflow-x:auto;width:300px';
    for (let i = 0; i < 6; i++) row.append(kit.ui.dropdown({ label: 'Page size', value: 'a4', options: [{ value: 'a4', label: 'A4' }] }));
    document.getElementById('parts').append(row);
    const stop = kit.ui.fadeEdges(row);
    const read = () => [row.style.getPropertyValue('--fade-start'), row.style.getPropertyValue('--fade-end')].join();
    const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const atStart = read();
    row.scrollLeft = 40;
    await frame();
    const middle = read();
    row.scrollLeft = row.scrollWidth;
    await frame();
    const atEnd = read();
    row.style.width = '4000px';
    await frame();
    const fits = read();
    stop();
    return { atStart, middle, atEnd, fits, mask: getComputedStyle(row).maskImage !== 'none' || getComputedStyle(row).webkitMaskImage !== 'none' };
  });
  check('the edge fade shows only where more lies beyond', r.atStart === '0,1' && r.middle === '1,1' && r.atEnd === '1,0' && r.fits === '0,0', JSON.stringify(r));

  // The centred slider fills from the middle to the thumb, either way.
  r = await page.evaluate(() => {
    const s = kit.ui.slider({ label: 'Brightness', min: -100, max: 100, value: -50, centered: true });
    document.getElementById('parts').append(s);
    const read = () => [s.style.getPropertyValue('--ui-from'), s.style.getPropertyValue('--ui-to')].join();
    const left = read();
    s.setValue(50);
    const right = read();
    s.setValue(0);
    return { left, right, middle: read(), fill: s.querySelector('.ui-slider-fill').getBoundingClientRect().width };
  });
  check('the centred slider', r.left === '0.25,0.5' && r.right === '0.5,0.75' && r.middle === '0.5,0.5' && r.fill === 0, JSON.stringify(r));

  // The sizes of the app's parts (dp as px).
  r = await page.evaluate(() => {
    const { button, iconButton, segmented, chips, dropdown, switchRow, textField, topBar, bottomBar, slider } = kit.ui;
    const parts = {
      primary: button({ label: 'Merge PDFs' }), paper: button({ label: 'Add PDFs', variant: 'outlined' }), quiet: button({ label: 'Cancel', variant: 'text' }),
      icon: iconButton({ icon: 'close', label: 'Remove' }), seg: segmented({ label: 'L', value: 0, options: [{ value: 0, label: 'Less' }, { value: 1, label: 'More' }] }),
      chip: chips({ label: 'Mode', value: 0, options: [{ value: 0, label: 'Every page' }] }), drop: dropdown({ label: 'Page size', value: 0, options: [{ value: 0, label: 'A4' }] }),
      sw: switchRow({ label: 'Black and white', detail: 'Turn colors into shades of gray' }), field: textField({ label: 'File name', value: 'x', suffix: '.pdf' }),
      bar: topBar({ title: 'Merge PDF', onBack: () => {} }), foot: bottomBar(button({ label: 'Merge PDFs' })), sl: slider({ label: 'Size', value: 0 }),
    };
    const box = document.createElement('div');
    box.append(...Object.values(parts));
    document.getElementById('parts').append(box);
    const h = (n) => Math.round(n.getBoundingClientRect().height);
    const w = (n) => Math.round(n.getBoundingClientRect().width);
    const thumb = parts.seg.querySelector('.ui-segmented-thumb').getBoundingClientRect();
    const segBox = parts.seg.getBoundingClientRect();
    const title = parts.bar.querySelector('.ui-topbar-title').getBoundingClientRect();
    return {
      primary: h(parts.primary), paper: h(parts.paper), quiet: [h(parts.quiet), h(parts.quiet.querySelector('.ui-btn-pill'))], icon: [w(parts.icon), h(parts.icon)],
      seg: [h(parts.seg), Math.round(thumb.height), Math.round(thumb.top - segBox.top)], chip: h(parts.chip.querySelector('.ui-chip')), drop: h(parts.drop),
      sw: [h(parts.sw) >= 56, w(parts.sw.switch), h(parts.sw.switch)], field: h(parts.field.querySelector('.ui-field-box')),
      bar: [h(parts.bar), Math.round(title.left - parts.bar.getBoundingClientRect().left)], foot: h(parts.foot), sl: h(parts.sl.querySelector('.ui-slider-input')),
    };
  });
  const sizes = { primary: 52, paper: 52, quiet: [48, 40], icon: [48, 48], seg: [48, 40, 4], chip: 40, drop: 40, sw: [true, 52, 32], field: 56, bar: [60, 56], foot: 76, sl: 48 };
  check('the parts are the app\'s sizes', JSON.stringify(r) === JSON.stringify(sizes), JSON.stringify(r));

  // The top bar's hairline follows the scroll over the first 12 px; 'always' and 'never'.
  r = await page.evaluate(async () => {
    const box = document.createElement('div');
    box.style.cssText = 'height:200px;overflow:auto';
    const bar = kit.ui.topBar({ title: 'Recent files' });
    const tall = document.createElement('div');
    tall.style.height = '1000px';
    box.append(bar, tall);
    document.getElementById('parts').append(box);
    const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const line = () => getComputedStyle(bar, '::after').opacity;
    await frame();
    const rest = line();
    box.scrollTop = 6;
    box.dispatchEvent(new Event('scroll'));
    await frame();
    const half = line();
    box.scrollTop = 40;
    box.dispatchEvent(new Event('scroll'));
    await frame();
    const full = line();
    const always = kit.ui.topBar({ title: 'Reader', line: 'always' });
    const never = kit.ui.topBar({ title: 'Crop', line: 'never' });
    document.getElementById('parts').append(always, never);
    return { rest, half, full, always: getComputedStyle(always, '::after').opacity, never: getComputedStyle(never, '::after').display };
  });
  check('the top bar\'s hairline', r.rest === '0' && r.half === '0.5' && r.full === '1' && r.always === '1' && r.never === 'none', JSON.stringify(r));

  // The segmented track's thumb: under the choice, gone with no choice.
  r = await page.evaluate(async () => {
    const s = kit.ui.segmented({ label: 'Level', value: 2, options: [0, 1, 2].map((v) => ({ value: v, label: 'L' + v })) });
    document.getElementById('parts').append(s);
    const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const thumb = s.querySelector('.ui-segmented-thumb');
    await frame();
    await new Promise((res) => setTimeout(res, 300));
    const under = (i) => Math.abs(thumb.getBoundingClientRect().left - s.querySelectorAll('.ui-segment')[i].getBoundingClientRect().left) < 1.5;
    const first = under(2);
    s.setValue(null);
    await frame();
    const none = s.classList.contains('is-empty');
    s.setValue(0);
    await frame();
    await new Promise((res) => setTimeout(res, 300));
    return { first, none, back: under(0) && !s.classList.contains('is-empty') };
  });
  check('the segmented thumb', r.first && r.none && r.back, JSON.stringify(r));

  // A chip reached with Tab in a row that fades at its edges comes whole into view, clear of the
  // fade (the browser scrolls a focused thing only when none of it shows).
  await page.evaluate(() => {
    const row = document.createElement('div');
    row.id = 'fade-row';
    row.style.cssText = 'display:flex;gap:8px;width:300px;overflow-x:auto';
    for (let i = 0; i < 5; i++) row.append(kit.ui.button({ label: 'Chip ' + i, variant: 'outlined', cls: 'fade-chip' }));
    for (const b of row.children) b.style.cssText = 'flex:none;width:120px';
    document.getElementById('parts').append(row);
    window.stopFade = kit.ui.fadeEdges(row);
    row.children[1].focus();
  });
  await page.keyboard.press('Tab');
  r = await page.evaluate(() => {
    const row = document.getElementById('fade-row');
    const a = document.activeElement.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    const out = { focused: document.activeElement.textContent, scrolled: Math.round(row.scrollLeft), endGap: Math.round(box.right - a.right), startGap: Math.round(a.left - box.left) };
    window.stopFade();
    row.remove();
    return out;
  });
  check('a chip reached with Tab comes into view, clear of the fade', r.focused === 'Chip 2' && r.scrolled > 0 && r.endGap >= 44 && r.startGap >= 0, JSON.stringify(r));

  // A sheet's hairline edge, and a list of slices', is drawn inside it and takes no room (the app's
  // Modifier.border): the sheet is as tall as its rows, and its rows start at its edge.
  r = await page.evaluate(() => {
    const row = (h) => { const d = document.createElement('div'); d.style.height = h + 'px'; return d; };
    const s = kit.ui.sheet({ divided: true, content: [row(78), row(78)] });
    const list = document.createElement('ul');
    list.className = 'ui-slices';
    list.append(...[64, 64, 64].map((h) => { const li = document.createElement('li'); li.append(row(h)); return li; }));
    document.getElementById('parts').append(s, list);
    const edge = (n) => getComputedStyle(n, '::after').borderTopWidth;
    const out = {
      sheet: s.getBoundingClientRect().height, rowAt: s.firstElementChild.getBoundingClientRect().top - s.getBoundingClientRect().top, sheetEdge: edge(s),
      list: list.getBoundingClientRect().height, liAt: list.firstElementChild.getBoundingClientRect().left - list.getBoundingClientRect().left, listEdge: edge(list),
    };
    s.remove();
    list.remove();
    return out;
  });
  check('a sheet and a list of slices are as tall as their rows, the hairline drawn inside', r.sheet === 156 && r.rowAt === 0 && r.sheetEdge === '1px'
    && r.list === 192 && r.liAt === 0 && r.listEdge === '1px', JSON.stringify(r));

  // A label a fraction of a pixel too wide for its segment shrinks; it doesn't end in "…" (the
  // whole pixels of scrollWidth and clientWidth called 'Halb deckend', 70.19 px in 70, fitting).
  r = await page.evaluate(async () => {
    const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const box = document.createElement('div');
    box.style.width = '600px';
    const s = kit.ui.segmented({ label: 'Opacity', value: 0, options: [{ value: 0, label: 'Halb deckend' }] });
    box.append(s);
    document.getElementById('parts').append(box);
    const label = s.querySelector('.ui-segment-label');
    const range = document.createRange();
    range.selectNodeContents(label);
    await frame();
    const text = range.getBoundingClientRect().width;
    // How much narrower a full label's box is than the track.
    label.textContent = 'Halb deckend Halb deckend Halb deckend Halb deckend';
    box.style.width = '200px';
    await frame();
    label.style.fontSize = '';
    const sides = 200 - label.getBoundingClientRect().width;
    label.textContent = 'Halb deckend';
    range.selectNodeContents(label);
    box.style.width = (text + sides - 0.3) + 'px';
    await frame();
    await frame();
    const after = { size: label.style.fontSize, text: range.getBoundingClientRect().width, box: label.getBoundingClientRect().width };
    // Given room again (a phone turned), it grows back: only its box changed size, not the text.
    box.style.width = (text + sides + 40) + 'px';
    await frame();
    await frame();
    after.grown = label.style.fontSize;
    // One that fits keeps its size.
    const roomy = kit.ui.segmented({ label: 'Opacity', value: 0, options: [{ value: 0, label: 'Halb deckend' }] });
    box.replaceChildren(roomy);
    box.style.width = (text + sides + 0.5) + 'px';
    await frame();
    await frame();
    const fits = roomy.querySelector('.ui-segment-label').style.fontSize;
    box.remove();
    return { full: text, sides, ...after, fits };
  });
  check('a label a fraction too wide shrinks, and grows back with room; one that fits keeps its size', r.size !== '' && parseFloat(r.size) < 14 && r.text <= r.box + 0.02 && r.grown === '' && r.fits === '', JSON.stringify(r));
}

// ---------------------------------------------------------------------------------------------
// Paper and its ornaments (Sheet.kt, Stack.kt, PageGrids.kt): the seal, the page-number badge, a
// tile at rest, chosen and lifted, real paper, a file thumbnail with its pages fanned under it, the
// fanned stack under a sheet, the dashed blank sheet, colour swatches and the page pill.

async function testPaper(page) {
  let r = await page.evaluate(() => {
    const { seal, pageNumberBadge, stackCount } = kit.pagegrid;
    const s = seal({ size: 44 });
    const b = pageNumberBadge(3);
    mount(document.createElement('div')).append(s, b);
    const tick = s.querySelector('.ui-seal-tick');
    b.setNumber(12);
    return {
      seal: [s.getAttribute('aria-hidden'), Math.round(s.getBoundingClientRect().width), getComputedStyle(tick).strokeLinecap, getComputedStyle(tick).strokeLinejoin, tick.getAttribute('d'),
        getComputedStyle(s.querySelector('.ui-seal-disc')).fill, getComputedStyle(tick).stroke],
      badge: [b.querySelector('[aria-hidden="true"]').textContent, b.querySelector('.ui-visually-hidden').textContent, Math.round(b.getBoundingClientRect().height),
        getComputedStyle(b).backgroundColor, getComputedStyle(b).color, getComputedStyle(b).fontVariantNumeric],
      counts: [0, 1, 2, 3, 40, null].map(stackCount).join(),
    };
  });
  check('the seal and the page-number badge', JSON.stringify(r.seal) === JSON.stringify(['true', 44, 'round', 'round', 'M29 52 L44 67 L72 36', 'rgb(74, 63, 107)', 'rgb(255, 255, 255)'])
    && JSON.stringify(r.badge) === JSON.stringify(['12', 'Page 12', 20, 'rgb(74, 63, 107)', 'rgb(244, 239, 252)', 'tabular-nums']) && r.counts === '0,0,1,2,2,0', JSON.stringify(r));

  // A grid's tiles: sheet with a hairline at rest; chosen, lilac with a 2 px primary edge, its
  // number in primary and the seal in its page's corner; the page as real paper 6 px in; 8 px apart.
  r = await page.evaluate(async () => {
    window.sel2 = new Set([1]);
    window.pg = kit.pagegrid.pageGrid({
      count: 4, thumbnail: () => new Promise(() => {}), selectable: true, selected: sel2, seal: true, ariaLabel: 'Pages',
      onToggle: (i) => (sel2.has(i) ? sel2.delete(i) : sel2.add(i)), reorderable: true, moveButtons: false,
    });
    mount(pg);
    await new Promise((res) => setTimeout(res, 300));
    const tiles = [...pg.querySelectorAll('.ui-page-tile')];
    const look = (t) => { const p = t.querySelector('.ui-page'); return [getComputedStyle(p).backgroundColor, getComputedStyle(p, '::after').boxShadow]; };
    const pic = tiles[0].querySelector('.ui-page-picture');
    const tile = tiles[0].getBoundingClientRect();
    const pr = pic.getBoundingClientRect();
    const sealBox = tiles[1].querySelector('.ui-page-seal').getBoundingClientRect();
    const pic1 = tiles[1].querySelector('.ui-page-picture').getBoundingClientRect();
    return {
      rest: look(tiles[0]), chosen: look(tiles[1]),
      seals: tiles.map((t) => (t.querySelector('.ui-page-seal') ? getComputedStyle(t.querySelector('.ui-page-seal')).opacity : '-')).join(),
      sealAt: [Math.round(pic1.right - sealBox.right), Math.round(sealBox.top - pic1.top), Math.round(sealBox.width)],
      paper: [getComputedStyle(pic).backgroundColor, getComputedStyle(pic).boxShadow.includes('0px 0px 0px 1px'), Math.round(pr.left - tile.left), Math.round(pr.top - tile.top), getComputedStyle(pic).borderTopLeftRadius],
      gap: Math.round(tiles[1].getBoundingClientRect().left - tile.right),
      radius: getComputedStyle(tiles[0].querySelector('.ui-page')).borderTopLeftRadius,
      shadow: getComputedStyle(tiles[0]).boxShadow,
      labels: [getComputedStyle(tiles[0].querySelector('.ui-page-label')).color, getComputedStyle(tiles[1].querySelector('.ui-page-label')).color],
    };
  });
  check('tiles: at rest, chosen with the seal, the page as paper', r.rest[0] === 'rgb(251, 250, 254)' && /1px inset/.test(r.rest[1]) && r.chosen[0] === 'rgb(232, 222, 248)'
    && r.chosen[1].startsWith('rgb(74, 63, 107)') && /2px inset/.test(r.chosen[1]) && r.seals === '-,1,-,-' && JSON.stringify(r.sealAt) === '[4,4,20]'
    && JSON.stringify(r.paper) === JSON.stringify(['rgb(255, 255, 255)', true, 6, 6, '2px']) && r.gap === 8 && r.radius === '12px' && r.shadow === 'none'
    && r.labels.join('|') === 'rgb(27, 25, 36)|rgb(74, 63, 107)', JSON.stringify(r));
  // The focus ring lies 2 px further in than the chosen edge.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Tab');
  r = await page.evaluate(() => ({ name: document.activeElement.getAttribute('aria-label'), offset: getComputedStyle(document.activeElement).outlineOffset, style: getComputedStyle(document.activeElement).outlineStyle }));
  check('a tile\'s focus ring, just inside the chosen edge', r.name === 'Page 1' && r.offset === '-4px' && r.style === 'solid', JSON.stringify(r));
  // Lifted while dragged: larger, the top sheet, the lift's shadow; let go, at rest again.
  const t3 = await page.evaluate(() => { const b = pg.querySelectorAll('.ui-page-tile')[2].getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
  await page.mouse.move(t3.x, t3.y);
  await page.mouse.down();
  await page.mouse.move(t3.x + 12, t3.y + 4, { steps: 3 });
  // The lift is a transition: read it once it has run (a slow machine takes longer than a fixed wait).
  await page.waitForFunction(() => getComputedStyle(pg.querySelector('.ui-page-tile.is-dragging')).scale === '1.04', null, { timeout: 5000 }).catch(() => {});
  const lifted = await page.evaluate(() => {
    const t = pg.querySelector('.ui-page-tile.is-dragging');
    return t && { scale: getComputedStyle(t).scale, shadow: getComputedStyle(t).boxShadow !== 'none', fill: getComputedStyle(t.querySelector('.ui-page')).backgroundColor };
  });
  await page.mouse.up();
  await page.waitForFunction(() => { const t = pg.querySelectorAll('.ui-page-tile')[2]; return ['none', '1'].includes(getComputedStyle(t).scale) && getComputedStyle(t).boxShadow === 'none'; }, null, { timeout: 5000 }).catch(() => {});
  const settled = await page.evaluate(() => { const t = pg.querySelectorAll('.ui-page-tile')[2]; return { scale: getComputedStyle(t).scale, shadow: getComputedStyle(t).boxShadow }; });
  check('a tile held to be moved lifts, and settles once let go', lifted?.scale === '1.04' && lifted.shadow && lifted.fill === 'rgb(255, 255, 255)'
    && (settled.scale === 'none' || settled.scale === '1') && settled.shadow === 'none', JSON.stringify({ lifted, settled }));
  await page.evaluate(() => pg.destroy());

  // A file thumbnail: its first page as real paper, 44 x 58, white in both themes, its other pages
  // fanned under it (one sheet for two pages, two for more), rising 4.5 and 9 px.
  r = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 44, height: 58 });
    const items = [{ id: 1, name: 'three.pdf', detail: '3 pages · 2 kB', pages: 3, thumbnail: canvas }, { id: 2, name: 'two.pdf', detail: '2 pages · 1 kB', pages: 2 }, { id: 3, name: 'one.pdf', detail: '1 page · 1 kB', pages: 1 }];
    const list = kit.batch.batchList({ items, nameOf: () => 'x', onRename: () => {}, onRemove: () => {} });
    mount(list);
    const thumbs = [...list.querySelectorAll('.ui-file-thumb')];
    const box = thumbs[0].getBoundingClientRect();
    const turn = (n, w) => parseFloat(getComputedStyle(n, w).rotate);
    const before = thumbs.map((n) => n.dataset.sheets ?? '-').join();
    const angles = [turn(thumbs[0], '::after'), turn(thumbs[0], '::before')];
    const card = getComputedStyle(list.querySelector('.ui-file-card'));
    list.setItems(items.map((i) => (i.id === 1 ? { ...i, pages: 2 } : i)));
    return { size: [box.width, box.height], fill: getComputedStyle(thumbs[0]).backgroundColor, before, after: thumbs.map((n) => n.dataset.sheets ?? '-').join(), angles,
      card: [card.paddingTop, card.borderTopLeftRadius, card.isolation, card.rowGap] };
  });
  const want = [Math.atan2(-4.5, 44), Math.atan2(-9, 44)].map((a) => (a * 180) / Math.PI);
  check('a file thumbnail on its pages', JSON.stringify(r.size) === '[44,58]' && r.fill === 'rgb(255, 255, 255)' && r.before === '2,1,-' && r.after === '1,1,-'
    && r.angles.every((a, i) => Math.abs(a - want[i]) < 0.05) && JSON.stringify(r.card) === JSON.stringify(['16px', '16px', 'isolate', '8px']), JSON.stringify(r));

  // A file card of its own (Compress, Reorganize, Split) fans the pages the same way, from `pages`
  // or setPages(n) once they are counted; unknown or one page, no sheets.
  r = await page.evaluate(() => {
    const sheets = (c) => c.querySelector('.ui-file-thumb').dataset.sheets ?? '-';
    const c = kit.ui.fileCard({ name: 'six.pdf', detail: '6 pages · 708 kB', pages: 6, size: 'small' });
    mount(c);
    const out = [sheets(c), parseFloat(getComputedStyle(c.querySelector('.ui-file-thumb'), '::after').rotate)];
    c.setPages(2); out.push(sheets(c));
    c.setPages(1); out.push(sheets(c));
    c.setPages(undefined); out.push(sheets(c));
    out.push(sheets(kit.ui.fileCard({ name: 'new.pdf' })));
    return out;
  });
  check('a file card fans its pages', r[0] === '2' && Math.abs(r[1] - want[0]) < 0.05 && r.slice(2).join() === '1,-,-,-', JSON.stringify(r));

  // The fanned stack under a sheet: turned by atan(rise / width) for rises of 8 and 16 px.
  r = await page.evaluate(() => {
    const stack = document.createElement('div');
    stack.className = 'ui-stack';
    stack.style.cssText = 'width:300px;margin-top:24px';
    stack.append(kit.ui.sheet({ variant: 'lilac', padded: true, content: 'Scan document' }));
    mount(stack);
    const one = parseFloat(getComputedStyle(stack, '::after').rotate);
    const two = parseFloat(getComputedStyle(stack, '::before').rotate);
    stack.dataset.sheets = '1';
    return { one, two, single: getComputedStyle(stack, '::before').content, z: getComputedStyle(stack, '::after').zIndex };
  });
  check('the fanned stack under a sheet', Math.abs(r.one - (Math.atan2(-8, 300) * 180) / Math.PI) < 0.05 && Math.abs(r.two - (Math.atan2(-16, 300) * 180) / Math.PI) < 0.05
    && r.single === 'none' && r.z === '-1', JSON.stringify(r));

  // The dashed blank sheet, the swatches and the page pill.
  r = await page.evaluate(() => {
    const box = document.createElement('div');
    const blank = Object.assign(document.createElement('button'), { className: 'ui-blank', type: 'button' });
    blank.style.cssText = 'width:150px;aspect-ratio:0.85';
    blank.append(kit.icons.icon('add', { size: 32 }), Object.assign(document.createElement('span'), { className: 'ui-blank-label', textContent: 'Add more' }));
    const pic = Object.assign(document.createElement('div'), { className: 'ui-blank ui-blank--picture' });
    const group = Object.assign(document.createElement('div'), { className: 'ui-swatches' });
    group.setAttribute('role', 'radiogroup');
    for (const [name, c, on] of [['Gray', '#808080', false], ['Red', '#e53935', true]]) {
      const b = Object.assign(document.createElement('button'), { className: 'ui-swatch', type: 'button' });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(on));
      b.setAttribute('aria-label', name);
      b.style.setProperty('--ui-swatch', c);
      b.append(Object.assign(document.createElement('span'), { className: 'ui-swatch-disc' }));
      b.firstChild.append(kit.icons.icon('check', { size: 24 }));
      group.append(b);
    }
    const pill = Object.assign(document.createElement('button'), { className: 'ui-page-pill', type: 'button', textContent: '3 of 12' });
    box.append(blank, pic, group, pill);
    mount(box);
    const dash = getComputedStyle(blank, '::after');
    const mask = dash.maskImage && dash.maskImage !== 'none' ? dash.maskImage : dash.webkitMaskImage;
    const sw = [...group.children];
    const size = (n) => [Math.round(n.getBoundingClientRect().width), Math.round(n.getBoundingClientRect().height)].join('x');
    return {
      blank: [getComputedStyle(blank).backgroundColor, getComputedStyle(blank).borderTopLeftRadius, /data:image\/svg\+xml/.test(mask), dash.backgroundColor, size(pic)],
      swatch: [size(sw[0]), size(sw[0].firstChild), getComputedStyle(sw[0].firstChild).backgroundColor, /2px inset/.test(getComputedStyle(sw[1], '::before').boxShadow),
        getComputedStyle(sw[0], '::before').boxShadow.startsWith('rgba(0, 0, 0, 0)'), Math.round(sw[1].getBoundingClientRect().left - sw[0].getBoundingClientRect().right)],
      pill: [Math.round(pill.getBoundingClientRect().height), getComputedStyle(pill).backgroundColor, getComputedStyle(pill).fontVariantNumeric],
    };
  });
  check('the dashed blank sheet, colour swatches and the page pill', r.blank[0] === 'rgba(0, 0, 0, 0)' && r.blank[1] === '16px' && r.blank[2] && /^rgba\(74, 63, 107, 0\.2[34]/.test(r.blank[3]) && r.blank[4] === '88x112'
    && JSON.stringify(r.swatch) === JSON.stringify(['52x52', '38x38', 'rgb(128, 128, 128)', true, true, 4]) && JSON.stringify(r.pill) === JSON.stringify([36, 'rgb(74, 63, 107)', 'tabular-nums']), JSON.stringify(r));
}

// ---------------------------------------------------------------------------------------------
// The kit's demo page, to look at beside the app's pictures, light and dark: a Compress PDF screen
// as the app lays it out, Settings' sheet, then every other part.

async function gallery(page, name) {
  await page.evaluate(() => {
    const { topBar, segmented, chips, dropdown, switchRow, slider, textField, button, card, fileCard, emptyState, sectionHeading, listItem, linearProgress, iconButton, bottomBar,
      sheet, divider, note, wellNote, toolButton, checkboxRow, radioRows, searchField, busyRing, fadeEdges } = kit.ui;
    // A screen of its own, as the app's screens are laid out: the full width, content at most 560 px.
    document.getElementById('root').className = '';
    const g = document.createElement('div');
    g.style.cssText = 'display:flex;flex-direction:column;gap:12px;box-sizing:border-box;max-width:592px;margin:0 auto;padding:8px 16px 16px';
    const row = (...n) => { const d = document.createElement('div'); d.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center'; d.append(...n); return d; };
    const thumb = document.createElement('canvas');
    thumb.width = 116; thumb.height = 156;
    const c = thumb.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, 116, 156); c.fillStyle = '#b3261e'; c.fillRect(14, 20, 88, 10); c.fillStyle = '#888'; for (let y = 40; y < 140; y += 12) c.fillRect(14, y, 88, 4);
    const heading = sectionHeading('Compression');
    heading.style.margin = '12px 0 -2px';
    const options = row(...['Page size: A4', 'Orientation: Portrait', 'Margin: No margin'].map((s) => {
      const [label, value] = s.split(': ');
      return dropdown({ label, value, options: [{ value, label: value }] });
    }));
    options.style.flexWrap = 'nowrap';
    options.style.overflowX = 'auto';
    options.style.marginInline = '-16px';
    options.style.paddingInline = '16px';
    fadeEdges(options);
    const inside = (...n) => { const d = document.createElement('div'); d.style.padding = '16px 16px 12px'; d.style.display = 'flex'; d.style.flexDirection = 'column'; d.style.gap = '12px'; d.append(...n); return d; };
    const hint = note('Text and drawings stay sharp. Images are reduced where it saves space.');
    hint.style.padding = '0';
    g.append(
      sheet({ divided: true, inset: 0, content: [
        listItem({ leading: Object.assign(thumb.cloneNode(), { style: 'width:44px;height:58px;background:#fff;box-shadow:0 0 0 1px rgb(0 0 0 / 0.129);border-radius:2px' }), title: 'annual-report.pdf', detail: '6 pages · 708 kB', trailing: iconButton({ icon: 'close', label: 'Remove annual-report.pdf' }) }),
        listItem({ icon: 'add', title: 'Add PDFs', action: 'primary', onClick: () => {} }),
      ] }),
      heading,
      sheet({ content: [inside(segmented({ label: 'Compression', value: 1, options: [{ value: 0, label: 'Less' }, { value: 1, label: 'Recommended' }, { value: 2, label: 'Extreme' }] }), hint), divider(), switchRow({ label: 'Black and white', detail: 'Turn colors into shades of gray' })] }),
      textField({ label: 'File name', value: 'annual-report_compressed', suffix: '.pdf' }),
      sectionHeading('Settings'),
      sheet({ divided: true, content: [
        listItem({ icon: 'language', title: 'Language', detail: 'English', onClick: () => {} }),
        listItem({ icon: 'brightness_medium', title: 'Appearance', detail: 'System default', onClick: () => {} }),
        listItem({ icon: 'code', title: 'Source code on GitHub', detail: 'github.com/Nath-Goa/usugami', onClick: () => {}, trailing: (() => { const g = iconButton({ icon: 'open_in_new', label: '' }).querySelector('svg'); g.setAttribute('width', '20'); g.setAttribute('height', '20'); return g; })() }),
        listItem({ icon: 'info_outline', title: 'About Usugami', detail: 'Version, privacy policy and licenses', onClick: () => {} }),
      ] }),
      sectionHeading('Everything else'),
      searchField({ placeholder: 'Search tools', clearLabel: 'Clear search' }),
      options,
      note('Long-press a page and drag to reorder'),
      sheet({ variant: 'lilac', padded: true, content: 'A lilac sheet: the Scan block, something chosen.' }),
      sheet({ padded: true, content: [chips({ label: 'Mode', value: 'b', options: [{ value: 'a', label: 'Selected pages' }, { value: 'b', label: 'Custom ranges' }, { value: 'c', label: 'Fixed chunks' }, { value: 'd', label: 'Every page' }] })] }),
      sheet({ content: [switchRow({ label: 'Merge all images into one PDF', detail: 'One PDF with a page for each image', checked: true }), checkboxRow({ label: 'Apply to all pages', checked: true }), checkboxRow({ label: 'Not chosen' })] }),
      sheet({ padded: true, content: [slider({ label: 'Opacity', min: 10, max: 100, value: 40, format: (v) => v + '%' }), slider({ label: 'Brightness', min: -100, max: 100, value: 30, centered: true, format: (v) => String(v) })] }),
      sheet({ padded: true, content: radioRows({ label: 'Appearance', value: 'system', options: [{ value: 'system', label: 'System default' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }] }) }),
      textField({ label: 'Pages', value: '1,3-', error: 'Use page numbers such as 1,3-5.' }),
      textField({ label: 'Password', type: 'password', helper: 'A helper line under the well' }),
      wellNote('Title: Annual report 2026'),
      linearProgress({ value: 0.4 }),
      linearProgress({ value: null }),
      row(busyRing({ label: 'Working' }), toolButton({ icon: 'edit', label: 'Draw', toggle: true, pressed: true }), toolButton({ icon: 'title', label: 'Text' }), iconButton({ icon: 'undo', label: 'Undo' }), iconButton({ icon: 'crop', label: 'Crop', variant: 'paper' })),
      row(button({ label: 'Tonal', variant: 'tonal', icon: 'share' }), button({ label: 'Add PDFs', variant: 'outlined' }), button({ label: 'Start over', variant: 'text', icon: 'restart_alt' }), button({ label: 'Clear list', variant: 'text', tone: 'danger' }), button({ label: 'Off', disabled: true }), button({ label: 'Off', variant: 'outlined', disabled: true })),
      card({ icon: 'splitscreen', title: 'Split PDF', detail: 'Extract pages or split into smaller files', onClick: () => {} }),
      (() => { const ul = document.createElement('ul'); ul.className = 'ui-slices'; for (const n of ['One.pdf', 'Two.pdf', 'Three.pdf']) { const li = document.createElement('li'); li.append(listItem({ icon: 'picture_as_pdf', title: n, detail: '6:56 PM · 567 kB', onClick: () => {} })); ul.append(li); } return ul; })(),
      emptyState({ icon: 'add', title: 'Choose PDFs', detail: 'You can choose several at once.', onClick: () => {}, onFiles: () => {}, accept: 'pdf' }),
      fileCard({ name: 'Quarterly report with a long name.pdf', detail: '12 pages · 2.4 MB', thumbnail: thumb.cloneNode(), onRemove: () => {} }),
    );
    const screen = document.createElement('div');
    screen.append(topBar({ title: 'Compress PDF', onBack: () => {}, actions: [{ icon: 'undo', label: 'Undo' }], menu: [{ label: 'x' }] }), g, bottomBar(button({ label: 'Compress PDF' })));
    mount(screen);
  });
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(shots, `gallery-${name}-${scheme}.png`), fullPage: true });
  }
  // Pages sit on white in both themes, as the app's PdfThumbnail.
  await page.emulateMedia({ colorScheme: 'dark' });
  const paper = await page.evaluate(() => getComputedStyle(document.querySelector('.ui-file-thumb')).backgroundColor);
  check('the thumbnail box of a file is white in the dark theme too', paper === 'rgb(255, 255, 255)', paper);
  await page.emulateMedia({ colorScheme: 'light' });
  // Nothing sticks out sideways at this width.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`no sideways scroll at ${name}`, overflow <= 0, String(overflow));
  // Touch targets: buttons are at least 48 px to tap (40 px drawn, 4 px more each side).
  const small = await page.evaluate(() => [...document.querySelectorAll('.ui-icon-btn')].filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 48).length);
  check('icon buttons are 48 px', small === 0, String(small));

  // No animation when the system asks for none: every transition of the kit is 0, and what runs
  // without end stands still.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const still = await page.evaluate(() => {
    const longest = (n) => Math.max(0, ...getComputedStyle(n).transitionDuration.split(',').map((d) => parseFloat(d) || 0));
    const sels = ['.ui-btn', '.ui-icon-btn > .icon', '.ui-segmented-thumb', '.ui-segment', '.ui-chip', '.ui-switch-thumb', '.ui-switch', '.ui-field-label', '.ui-fade-edges', '.ui-progress-bar', '.ui-tool-pill', '.ui-radio', '.ui-checkbox'];
    const moving = sels.filter((s) => document.querySelector(s) && longest(document.querySelector(s)) > 0);
    const endless = [...document.querySelectorAll('.ui-progress.is-indeterminate .ui-progress-bar, .ui-busy > svg, .ui-busy circle')].filter((n) => getComputedStyle(n).animationName !== 'none').length;
    return { moving, endless };
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  check('reduced motion: nothing moves', still.moving.length === 0 && still.endless === 0, JSON.stringify(still));

  // Windows contrast themes drop shadows and fills: outlines and the choice are drawn another way.
  if (page.context().browser().browserType().name() === 'chromium') {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.waitForTimeout(100);
    const f = await page.evaluate(() => {
      const css = (sel) => getComputedStyle(document.querySelector(sel));
      const segs = [...document.querySelectorAll('.ui-segment')];
      const on = getComputedStyle(segs.find((s) => s.classList.contains('is-selected'))).backgroundColor;
      const off = getComputedStyle(segs.find((s) => !s.classList.contains('is-selected'))).backgroundColor;
      return {
        on, off, filled: css('.ui-btn--filled').borderTopWidth, outlined: css('.ui-btn--outlined').borderTopWidth,
        empty: css('.ui-empty').borderTopWidth, file: css('.ui-file-card').borderTopWidth, segmented: css('.ui-segmented').borderTopWidth,
        chip: getComputedStyle(document.querySelector('.ui-chip--filter.is-selected')).backgroundColor,
        // A contrast theme paints even a transparent border: rows and quiet buttons have none at rest.
        rings: [...document.querySelectorAll('.ui-list-main, .ui-menu-item, .ui-card-main, .ui-switch-row, .ui-check-row, .ui-radio-row')]
          .filter((n) => !n.matches(':focus-visible, :has(:focus-visible)')).map((n) => getComputedStyle(n, '::after').borderTopWidth),
        quiet: css('.ui-btn--text').borderTopWidth,
      };
    });
    // The focused row's ring is there all the same.
    await page.locator('button.ui-list-main:visible').first().focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    f.focusedRing = await page.evaluate(() => document.activeElement.matches('.ui-list-main:focus-visible') ? getComputedStyle(document.activeElement, '::after').borderTopWidth : document.activeElement.outerHTML.slice(0, 120));
    await page.screenshot({ path: join(shots, `gallery-${name}-forced.png`), fullPage: true });
    await page.emulateMedia({ forcedColors: 'none' });
    check('forced colours: the chosen segment stands out, outlines are borders', f.on !== f.off && ['filled', 'outlined', 'empty', 'file', 'segmented'].every((k) => parseFloat(f[k]) >= 1) && f.chip === f.on, JSON.stringify(f));
    check('forced colours: no ring at rest on rows or quiet buttons, a ring on the focused row', f.rings.length > 0 && f.rings.every((w) => w === '0px') && f.quiet === '0px' && f.focusedRing === '2px', JSON.stringify({ rings: [...new Set(f.rings)], n: f.rings.length, quiet: f.quiet, focused: f.focusedRing }));
  }
}

// ---------------------------------------------------------------------------------------------
// The result screen's protected files, warning and forget()

/**
 * A PDF with a password (Protect PDF's) is never read, the mark on or off: its bytes here can't be
 * read by anyone, and name the mark, so that any attempt would load pdf.js or pdf-lib. Run on a
 * page of its own, where nothing else has loaded them.
 */
async function testProtected(page) {
  const readers = [];
  page.on('request', (q) => { if (/vendor\/(pdfjs|pdf-lib)\/|lib\/(pdfjs|pdf-lib)\.js|engine\/page-mark\.js|reader\/preview\.js/.test(q.url())) readers.push(q.url()); });
  await stubPickers(page);
  await page.evaluate(() => {
    window.print = () => { window.log.push('print'); };
    window.open = (u) => { window.log.push('tab ' + u.slice(0, 5)); return {}; };
  });
  for (const on of [false, true]) {
    for (const count of [1, 3]) {
      const what = `mark ${on ? 'on' : 'off'}, ${count} file(s)`;
      let r = await page.evaluate(async ([on, count]) => {
        const { setMarkOn } = await import('./js/core/result-mark.js');
        setMarkOn(on);
        window.log = [];
        const bytes = () => new TextEncoder().encode('%PDF-1.7\n/UsugamiMark nothing here can be read');
        // The first says its page count, the others don't: neither is counted.
        const files = Array.from({ length: count }, (_, i) => ({ name: `Locked${i}.pdf`, bytes: bytes(), type: 'application/pdf', hasPassword: true, ...(i === 0 ? { pageCount: 2 } : {}) }));
        const screen = window.result = kit.output.showResult(document.getElementById('root'), { files, zipName: 'Protected_PDFs' });
        const shown = await screen.ready;
        await new Promise((res) => setTimeout(res, 200));
        return {
          card: !!screen.querySelector('.ui-mark'), same: shown.every((f, i) => f === files[i]), dialog: !!document.querySelector('dialog[open]'),
          print: [...screen.querySelectorAll('button')].filter((b) => /^Print/.test(b.getAttribute('aria-label') || b.textContent.trim())).length,
          details: [...screen.querySelectorAll('.ui-result-details')].map((d) => d.textContent),
        };
      }, [on, count]);
      check(`protected (${what}): no card, no Print, not counted`, !r.card && r.same && !r.dialog && !r.print
        && /^2 pages · /.test(r.details[0]) && r.details.slice(1).every((d) => !/page/.test(d)), JSON.stringify(r));
      // Open: a tab of the browser's, not the preview.
      await page.click(count === 1 ? '.ui-result-actions >> text=Open' : '.ui-result-row-buttons >> text=Open >> nth=0');
      await page.waitForFunction(() => window.log.includes('tab blob:'));
      const downloads = [];
      const took = (d) => downloads.push(d.suggestedFilename());
      page.on('download', took);
      await page.click('.ui-result-actions .ui-list-main:has-text("Save to Downloads")');
      // Every file's, one after another: the last says it is done.
      await snackWith(page, 'Saved to Downloads');
      page.off('download', took);
      r = await page.evaluate(async () => {
        const { printPdf } = await import('./js/core/print.js');
        const { drawFirstPage } = await import('./js/core/result-mark.js');
        const file = result.files[0];
        const print = await printPdf(file).then(() => 'printed', (e) => e.key);
        await kit.output.share([file]);
        return { print, drawn: await drawFirstPage(file), shared: shared.length, log: window.log };
      });
      check(`protected (${what}): downloads and shares, print and the preview page refused`, downloads.join() === ['Locked0.pdf', 'Locked1.pdf', 'Locked2.pdf'].slice(0, count).join()
        && r.print === 'print_failed' && r.drawn === null && r.shared > 0 && !r.log.includes('print'), JSON.stringify({ ...r, downloads }));
      await clearSnacks(page);
      await page.evaluate(() => result.destroy());
    }
  }
  check('protected: pdf.js, pdf-lib, the mark and the preview were never loaded', !readers.length, readers.join(' '));
  await page.evaluate(async () => (await import('./js/core/result-mark.js')).setMarkOn(false));
}

/** showResult's warning: its place, what reads it out, its button, right to left. */
async function testWarning(page) {
  await stubPickers(page);
  const TEXT = 'Fonts in this PDF may still give letters away.';
  const show = (count, mark) => page.evaluate(async ([count, mark, text]) => {
    const { setMarkOn } = await import('./js/core/result-mark.js');
    setMarkOn(mark);
    window.log = [];
    window.said = [];
    window.files = Array.from({ length: count }, (_, i) => ({ name: `Redacted${i}.pdf`, bytes: fx.plain, type: 'application/pdf', pageCount: 3 }));
    window.showIt = () => {
      const screen = window.result = kit.output.showResult(document.getElementById('root'), {
        files, onBack: () => {}, warning: { text, action: 'Redo', onAction: () => log.push('redo') },
      });
      const el = screen.querySelector('.ui-result-alert-text');
      window.atOnce = el.textContent;
      new MutationObserver(() => said.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
      return screen;
    };
    await showIt().ready;
  }, [count, mark, TEXT]);
  const filled = () => page.waitForFunction((t) => document.querySelector('.ui-result-alert-text').textContent === t, TEXT);

  for (const count of [1, 2]) {
    await show(count, true);
    await filled();
    await page.waitForTimeout(400);
    await page.waitForFunction(() => !document.querySelector('.ui-result.is-arriving'));
    const r = await page.evaluate(() => {
      const [alert, list, card] = ['.ui-result-alert', '.ui-result-files', '.ui-mark'].map((s) => result.querySelector(s));
      const box = (n) => n.getBoundingClientRect();
      const text = alert.querySelector('.ui-result-alert-text');
      const red = document.createElement('span');
      red.style.color = 'var(--u-error)';
      alert.append(red);
      const error = getComputedStyle(red).color;
      red.remove();
      return {
        afterList: list.nextElementSibling === alert, cardAfterAlert: !!(alert.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING),
        below: box(alert).top >= box(list).bottom, aboveActions: box(alert).bottom <= box(result.querySelector('.ui-result-actions')).top,
        live: [text.getAttribute('aria-live'), text.getAttribute('aria-atomic'), alert.getAttribute('aria-live')],
        icon: [getComputedStyle(alert.querySelector('.icon')).color === error, alert.querySelector('.icon').getAttribute('aria-hidden')],
        atOnce: window.atOnce, said: window.said, announcer: document.getElementById('announcer')?.textContent ?? '',
        button: alert.querySelector('button').type + ':' + alert.querySelector('button').textContent,
      };
    });
    check(`warning (${count} file(s)): right after the files, ${count === 1 ? 'before the card' : 'under the card and the files'}`,
      r.afterList && r.cardAfterAlert === (count === 1) && r.below && r.aboveActions, JSON.stringify(r));
    check('warning: a polite region filled once, the error glyph, a real button', r.live.join() === 'polite,true,' && r.icon.join() === 'true,true'
      && r.atOnce === '' && r.said.length === 1 && r.said[0] === TEXT && !r.announcer.includes(TEXT) && r.button === 'button:Redo', JSON.stringify(r));
    // Its sheet keeps the sheets' own distance to what follows, the card under one file, either way round.
    for (const dir of count === 1 ? ['ltr', 'rtl'] : []) {
      const gaps = await page.evaluate((dir) => {
        document.documentElement.dir = dir;
        const box = (s) => result.querySelector(s).getBoundingClientRect();
        const probe = document.createElement('div');
        probe.style.height = 'var(--u-space-gap)';
        result.append(probe);
        const gap = probe.getBoundingClientRect().height;
        probe.remove();
        const out = { gap, above: box('.ui-result-alert').top - box('.ui-result-files').bottom, below: box('.ui-mark').top - box('.ui-result-alert').bottom };
        document.documentElement.dir = 'ltr';
        return out;
      }, dir);
      check(`warning (${dir}): as far from the card under it as from the file above`, gaps.gap > 0 && Math.abs(gaps.below - gaps.gap) < 0.6 && Math.abs(gaps.above - gaps.gap) < 0.6, JSON.stringify(gaps));
    }
    // The keyboard reaches it: after the files' own buttons, before the card (one file) and the saves.
    const order = await page.evaluate(() => {
      const all = [...result.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]')];
      const at = all.indexOf(result.querySelector('.ui-result-alert button'));
      return { at, card: all.findIndex((n) => n.closest('.ui-mark')), save: all.findIndex((n) => n.closest('.ui-result-actions')), row: all.findLastIndex((n) => n.closest('.ui-result-files')) };
    });
    check('warning: its place in the tab order', order.at > order.row && order.at < order.save && (count === 1 ? order.at < order.card : order.card < order.at), JSON.stringify(order));
    await page.focus('.ui-result-alert button');
    await page.keyboard.press('Enter');
    check('warning: the button works from the keyboard', await page.evaluate(() => log.join()) === 'redo');
    // The same result shown again: the words are there at once, and nothing changes to be read.
    const again = await page.evaluate(async () => {
      result.destroy();
      window.said = [];
      await showIt().ready;
      await new Promise((res) => setTimeout(res, 300));
      return { atOnce: window.atOnce, said: window.said.length, now: result.querySelector('.ui-result-alert-text').textContent };
    });
    check('warning: not read out again when the result shows again', again.atOnce === TEXT && again.now === TEXT && again.said === 0, JSON.stringify(again));
    await page.evaluate(() => result.destroy());
  }

  // Off while the result is saving, and while the mark changes it.
  await show(1, false);
  await filled();
  const button = '.ui-result-alert button';
  await page.evaluate(() => {
    window.showSaveFilePicker = () => new Promise((resolve, reject) => { window.closePicker = () => reject(new DOMException('no', 'AbortError')); });
  });
  await page.click('.ui-result-actions .ui-list-main:has-text("Save as")');
  const busy = await page.isDisabled(button);
  await page.evaluate(() => closePicker());
  await page.waitForFunction((s) => !document.querySelector(s).disabled, button);
  const marking = await page.evaluate(async (s) => {
    const { setMarkOn } = await import('./js/core/result-mark.js');
    setMarkOn(true);
    await new Promise((res) => setTimeout(res, 20));
    return document.querySelector(s).disabled;
  }, button);
  await page.waitForFunction((s) => !document.querySelector(s).disabled, button);
  check('warning: its button waits while saving and marking', busy && marking, JSON.stringify({ busy, marking }));

  // Right to left: the glyph at the right, the button under the words' right edge.
  const rtl = await page.evaluate(() => {
    document.documentElement.dir = 'rtl';
    const alert = result.querySelector('.ui-result-alert');
    const [glyph, text, act] = ['.icon', '.ui-result-alert-text', 'button'].map((s) => alert.querySelector(s).getBoundingClientRect());
    document.documentElement.dir = 'ltr';
    return { glyph: glyph.left >= text.right, button: Math.abs(act.right - text.right) <= 1 };
  });
  check('warning: mirrored right to left', rtl.glyph && rtl.button, JSON.stringify(rtl));
  await page.screenshot({ path: join(shots, 'result-warning-phone.png'), fullPage: true });
  await page.evaluate(async () => {
    result.destroy();
    (await import('./js/core/result-mark.js')).setMarkOn(false);
  });
}

/**
 * forget(): three saved versions of a result, marked and not, a ZIP of two, the tabs, the preview
 * and the print of it; afterwards nothing the app holds gives it back.
 */
async function testForget(page) {
  await stubPickers(page);
  await page.evaluate(async () => {
    window.recent = await import('./js/core/recent.js');
    window.mark = await import('./js/core/result-mark.js');
    await recent.clearRecent();
    window.otherId = await recent.addRecent({ name: 'Other.pdf', bytes: fx.mixed, type: 'application/pdf' });
    window.urls = [];
    const make = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { const u = make(b); urls.push(u); return u; };
    window.print = () => { window.printed = true; };
    window.realOpen = window.open;
    window.open = () => ({});
    window.alive = async () => {
      const out = [];
      for (const u of urls) out.push(await fetch(u).then(() => true, () => false));
      return out.filter(Boolean).length;
    };
    window.stored = () => new Promise((resolve) => {
      const q = indexedDB.open('usugami');
      q.onsuccess = () => {
        const tx = q.result.transaction(['recent', 'recentBytes']);
        const a = tx.objectStore('recent').getAll();
        const b = tx.objectStore('recentBytes').getAllKeys();
        tx.oncomplete = () => { q.result.close(); resolve({ names: a.result.map((f) => f.name), keys: b.result }); };
      };
    });
    mark.setMarkOn(true);
    window.first = { name: 'Redacted.pdf', bytes: fx.plain.slice(), type: 'application/pdf', pageCount: 3 };
    window.result = kit.output.showResult(document.getElementById('root'), {
      files: [first], onBack: () => {}, warning: { text: 'Leaks', action: 'Redo', onAction: () => {} },
    });
    await result.ready;
  });
  const listed = (n) => page.waitForFunction(async (n) => (await recent.listRecent()).length === n, n);
  const save = () => Promise.all([page.waitForEvent('download'), page.click('.ui-result-actions .ui-list-main:has-text("Save to Downloads")')]);
  // Marked, downloaded; unmarked, saved as; marked again (another size), saved into the folder.
  await save();
  await listed(2);
  await page.evaluate(async () => { mark.setMarkOn(false); });
  await page.waitForFunction(() => result.files[0] === first && !result.querySelector('.ui-result-alert button').disabled);
  await page.click('.ui-result-actions .ui-list-main:has-text("Save as")');
  await listed(3);
  await page.evaluate(() => { mark.setMarkStyle({ size: 80, opacity: 80 }); mark.setMarkOn(true); });
  await page.waitForFunction(() => result.files[0] !== first && !result.querySelector('.ui-result-alert button').disabled);
  await save();
  await listed(4);
  // A tab, the preview (kept open) and a print of it.
  await page.click('.ui-result-actions .ui-list-main:has-text("Print")');
  await page.waitForFunction(() => window.printed && document.querySelector('.ui-print-layer'));
  await page.evaluate(() => { kit.output.openFile(result.files[0]); });
  await page.click('.ui-result-actions >> text=Open');
  await page.waitForSelector('dialog.reader-preview .reader-page, dialog.reader-preview canvas');
  let r = await page.evaluate(async () => {
    window.held = [first, result.files[0]];
    const before = { urls: urls.length, alive: await alive(), stored: await stored() };
    await result.forget();
    return {
      before, alive: await alive(), stored: await stored(), otherId,
      held: held.map((f) => f.bytes.length), shown: result.files.length, preview: !!document.querySelector('dialog.reader-preview'),
      layer: !!document.querySelector('.ui-print-layer'), printing: document.documentElement.classList.contains('is-printing'),
      off: [...result.querySelectorAll('.ui-result-actions button, .ui-result-alert button, .ui-mark input')].every((b) => b.disabled || b.closest('[inert]')),
      saved: result.isSaved(),
    };
  });
  check('forget(): there was something to forget', r.before.urls >= 4 && r.before.alive >= 4 && r.before.stored.names.length === 4 && r.before.stored.keys.length === 4, JSON.stringify(r.before));
  check('forget(): every URL revoked, the downloads\' too', r.alive === 0, String(r.alive));
  check('forget(): Recent files and its copies hold only the other file', r.stored.names.join() === 'Other.pdf' && r.stored.keys.join() === r.otherId, JSON.stringify(r.stored));
  check('forget(): no bytes left on the files, the preview and the print layer gone, nothing to press', r.held.join() === '0,0' && !r.shown && !r.preview && !r.layer && !r.printing && r.off && r.saved, JSON.stringify(r));

  // The same file objects shown again give nothing back, and a second call is harmless.
  r = await page.evaluate(async () => {
    await result.forget();
    result.destroy();
    return { bytes: first.bytes.length, stored: (await stored()).names };
  });
  check('forget(): twice is as once', r.bytes === 0 && r.stored.join() === 'Other.pdf', JSON.stringify(r));

  // Several files: their ZIP (downloaded and listed) and its "ready to share" message go too; so
  // does an entry listed by a screen that showed the same result before; a save under way is waited for.
  await page.evaluate(async () => {
    mark.setMarkOn(false);
    window.urls = [];
    window.parts = [1, 2].map((n) => ({ name: `Part${n}.pdf`, bytes: (n === 1 ? fx.plain : fx.mixed).slice(), type: 'application/pdf', pageCount: 2 }));
    window.showParts = () => kit.output.showResult(document.getElementById('root'), { files: parts, zipName: 'Parts' });
    window.result = showParts();
  });
  await save();
  await listed(3);
  await page.evaluate(() => {
    result.destroy();
    window.result = showParts();
    Object.defineProperty(navigator, 'share', { configurable: true, value: async () => { throw new DOMException('late', 'NotAllowedError'); } });
  });
  // Clicked in the page: a message at the bottom may lie over the row, and it is to stay.
  const zipMenu = async (item) => {
    await page.$eval('.ui-result-actions .ui-list-main:has-text("ZIP")', (b) => b.click());
    await page.locator(`.ui-menu >> text=${item}`).dispatchEvent('click');
  };
  await Promise.all([page.waitForEvent('download'), zipMenu('Save ZIP to Downloads')]);
  await listed(4);
  await clearSnacks(page);
  await zipMenu('Share ZIP');
  // Any message before it is put away, so it is the one showing (they come one at a time).
  await page.waitForFunction(() => {
    const all = [...document.querySelectorAll('.ui-snackbar')];
    for (const n of all) if (!n.textContent.includes('ZIP file is ready')) n.dismiss?.();
    return all.some((n) => n.textContent.includes('ZIP file is ready'));
  });
  // A "Save as" whose writing is still going when forget() is called.
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      name: 'Slow.zip',
      createWritable: async () => ({ write: () => new Promise((res) => { window.finishWrite = res; }), async close() {}, async abort() {} }),
    });
  });
  await zipMenu('Save ZIP as');
  await page.waitForFunction(() => window.finishWrite);
  check('forget(): the ZIP file\'s message is up beforehand', (await page.evaluate(() => snacks())).some((s) => s.includes('ZIP')));
  r = await page.evaluate(async () => {
    let done = false;
    const forgetting = result.forget().then(() => { done = true; });
    await new Promise((res) => setTimeout(res, 100));
    const waited = !done;
    finishWrite();
    await forgetting;
    return { waited, alive: await alive(), stored: (await stored()).names, bytes: parts.map((p) => p.bytes.length) };
  });
  await page.waitForTimeout(300);
  const snacks = await page.evaluate(() => snacks());
  check('forget(): several files, their ZIP and earlier saves leave; a save under way is waited for', r.waited && r.alive === 0 && r.stored.join() === 'Other.pdf'
    && r.bytes.join() === '0,0' && !snacks.some((s) => s.includes('ZIP')), JSON.stringify({ ...r, snacks }));
  await clearSnacks(page);

  // The browser's own viewer: the hidden frame and its URL go too.
  r = await page.evaluate(async () => {
    result.destroy();
    window.urls = [];
    Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: true });
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { mobile: false, brands: [{ brand: 'Chromium' }] } });
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentDocument', { configurable: true, get: () => ({ contentType: 'application/pdf' }) });
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { configurable: true, get: () => ({ focus() {}, print() {} }) });
    const file = { name: 'Framed.pdf', bytes: fx.plain.slice(), type: 'application/pdf', pageCount: 3 };
    window.result = kit.output.showResult(document.getElementById('root'), { files: [file] });
    // Headless Chromium has no viewer to load into a frame: the load is told for it.
    const loads = new MutationObserver(() => document.querySelector('.ui-print-frame')?.dispatchEvent(new Event('load')));
    loads.observe(document.body, { childList: true });
    await (await import('./js/core/print.js')).printPdf(file);
    loads.disconnect();
    const before = { frame: !!document.querySelector('.ui-print-frame'), alive: await alive() };
    await result.forget();
    const after = { frame: !!document.querySelector('.ui-print-frame'), alive: await alive() };
    result.destroy();
    delete HTMLIFrameElement.prototype.contentDocument;
    return { before, after };
  });
  check('forget(): the print frame and its URL', r.before.frame && r.before.alive === 1 && !r.after.frame && r.after.alive === 0, JSON.stringify(r));
}

// ---------------------------------------------------------------------------------------------

const fx = await fixtures();
let passed = 0;
// KIT_STEPS=pdfdoc,grid runs only the steps whose names contain one of those words (for working on one part).
const only = process.env.KIT_STEPS?.split(',').map((s) => s.trim()).filter(Boolean);
const step = async (name, fn) => {
  if (only && !only.some((s) => name.includes(s))) return;
  const t0 = performance.now();
  await fn();
  passed++;
  console.log(`  ok ${name} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
};

if (!process.env.KIT_ONLY_OTHERS) {
console.log('Phone (360 px), Chromium');
await withPage(async (page, url) => {
  await openKit(page, url);
  await put(page, fx);
  await step('files', () => testFiles(page, fx));
  await step('controls', () => testControls(page));
  await step('sheets, rows and the newer parts', () => testParts(page));
  await step('dialogs', () => testDialogs(page, { wide: false }));
  await step('cards and drop', () => testCardsAndDrop(page));
  await step('pdfdoc', () => testPdfDoc(page, fx));
  await step('pdfdoc: view, passwords, close', () => testPdfDocMore(page, fx));
  await step('kit additions', () => testKitMore(page, { wide: false, timing: true }));
  await step('page grid', () => testPageGrid(page, { wide: false }));
  await step('touch reordering', () => testTouchReorder(page));
  await step('paper, tiles, the stack and the seal', () => testPaper(page));
  await step('output', () => testOutput(page, fx, { wide: false }));
  await step('result: images and text', () => testResultKinds(page));
  await step('print', () => testPrint(page, fx, { pdfCheck: true }));
  await step('memory', () => testMemory(page));
  await step('focus clear of the bars', () => testFocusClear(page));
  await step('batch', () => testBatch(page));
  await step('gallery', () => gallery(page, 'phone'));
}, { viewport: PHONE });

console.log('Phone (360 px), Chromium: protected files, the warning, forget()');
for (const [name, fn] of [['result: protected', testProtected], ['result: warning', testWarning], ['result: forget', testForget]]) {
  await withPage(async (page, url) => {
    await openKit(page, url);
    await put(page, fx);
    await step(name, () => fn(page));
  // forget()'s test fetches the URLs it revoked: the browser says so on the console.
  }, { viewport: PHONE, allowConsole: fn === testForget ? [/ERR_FILE_NOT_FOUND/] : [] });
}

console.log('Desktop (1366 px), Chromium');
await withPage(async (page, url) => {
  await openKit(page, url);
  await put(page, fx);
  await step('dialogs', () => testDialogs(page, { wide: true }));
  await step('kit additions', () => testKitMore(page, { wide: true, timing: true }));
  await step('page grid', () => testPageGrid(page, { wide: true }));
  await step('output', () => testOutput(page, fx, { wide: true }));
  await step('desktop columns', () => testDesktopColumns(page));
  await step('gallery', () => gallery(page, 'desktop'));
}, { viewport: DESKTOP, mobile: false });

}
for (const browser of ['firefox', 'webkit']) {
  console.log(`Phone (360 px), ${browser}`);
  await withPage(async (page, url) => {
    await openKit(page, url);
    await put(page, fx);
    await step(`${browser}: controls`, () => testControls(page));
    await step(`${browser}: sheets, rows and the newer parts`, () => testParts(page));
    // Firefox (as Playwright drives it) sends cancel before change when files are chosen.
    await step(`${browser}: picking files`, () => testPick(page, fx, { cancel: browser === 'firefox' }));
    await step(`${browser}: dialogs`, () => testDialogs(page, { wide: false }));
    await step(`${browser}: pdfdoc`, () => testPdfDoc(page, fx));
    await step(`${browser}: pdfdoc: view, passwords, close`, () => testPdfDocMore(page, fx));
    await step(`${browser}: kit additions`, () => testKitMore(page, { wide: false }));
    await step(`${browser}: page grid`, () => testPageGrid(page, { wide: false }));
    await step(`${browser}: paper, tiles, the stack and the seal`, () => testPaper(page));
    await step(`${browser}: result: images and text`, () => testResultKinds(page));
    await step(`${browser}: print`, () => testPrint(page, fx));
    await step(`${browser}: gallery`, () => gallery(page, `phone-${browser}`));
    if (browser === 'firefox') await step(`${browser}: focus clear of the bars`, () => testFocusClear(page));
  }, { browser, viewport: PHONE });
}

console.log(`kit: ${passed} groups passed`);
