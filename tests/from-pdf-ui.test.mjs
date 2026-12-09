// PDF to images or text (js/tools/from-pdf/index.js on the one-PDF host): driven in the app as a
// person would, by touch at phone size and by mouse and keys at desktop size, with what it makes
// read back (the images' names, sizes, formats and what they show; the text; the ZIP), and the
// things that go wrong between runs and PDFs (choices kept or not for the next PDF, a name hint
// that follows what is typed, pages typed wrongly, text recognition that can't start).
// Run with: node tests/from-pdf-ui.test.mjs   (--quick: Chromium only, no screenshots;
// --others: Firefox and WebKit only)
// Screenshots go to .tmp/from-pdf-ui/screens/ to be looked at.
import { readFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { withPage, assert, root } from './harness.mjs';
import { PDFDocument, rgb, StandardFonts } from '../site/app/vendor/pdf-lib/pdf-lib.esm.min.js';
import { unzipSync } from '../site/app/vendor/fflate/fflate.esm.js';

const QUICK = process.argv.includes('--quick');
const OTHERS = process.argv.includes('--others');
const shots = join(root, '.tmp', 'from-pdf-ui', 'screens');
await mkdir(shots, { recursive: true });
const exists = (p) => access(p).then(() => true, () => false);

const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1366, height: 900 };

// The English the screen should show (strings.xml).
const S = {
  title: 'PDF to images or text',
  convertTo: 'Convert to',
  images: 'Images',
  text: 'Text',
  pages: 'Pages',
  pagesHint: 'Leave empty for all pages. Or type some, such as 1,3,5-8, or tap the previews.',
  all: 'To convert: all pages',
  some: (n, of) => `To convert: ${n} of ${of}`,
  format: 'Format',
  jpgSummary: 'Smaller files. Best for photos and scans.',
  pngSummary: 'Sharpest text and drawings. Larger files.',
  size: 'Image size',
  sizeSummary: {
    small: 'Fine on a screen, smallest files (100 dpi)',
    medium: 'Sharp on a screen and in print (200 dpi)',
    large: 'Best for printing and zooming in, largest files (300 dpi)',
  },
  nameHint: (n) => `Each image adds its page number: ${n}`,
  toImages: 'Convert to images',
  toText: 'Convert to text',
  textNote: 'You get the text of the pages, in reading order, to copy or to save as a .txt file.',
  readScans: 'Read pages without text',
  readScansDetail: 'Scanned pages are read with text recognition.',
  language: 'Text language: English',
  imagesReady: 'Your images are ready',
  imageReady: 'Your image is ready',
  textReady: 'Your text file is ready',
  range: (n) => `Pages must be between 1 and ${n}.`,
  noneOff: 'These pages have no text that can be copied. Turn on "Read pages without text" to read them.',
  noneFound: 'No text was found on these pages.',
  noTextOff: (p) => `Page ${p} has no text that can be copied, so it was left out.`,
  noTextFound: (p) => `No text was found on page ${p}.`,
  scansRead: (p) => `Page ${p} was read with text recognition, which can make mistakes.`,
  forms: "Text in form fields and comments isn't included. To include what the pages show of it, use Flatten PDF first.",
  reduced: (p) => `Page ${p} is very large, so its image has fewer pixels than this size gives.`,
  ocrTitle: "Text recognition isn't available",
  ocrDownload: "Text recognition couldn't be downloaded. Check your internet connection and try again.",
  ocrRetry: 'To get only the text that can be copied, turn off "Read pages without text" and try again.',
  noPassword: 'The new PDF has no password.',
  copied: 'Text copied',
};

// ---------------------------------------------------------------------------------------------
// Fixtures, made with pdf-lib. Report: five pages of 288 × 144 points, each a block of its own
// colour with "PAGE n" on it, but the fourth only a drawing (no text). At 100, 200 and 300 dpi a
// page is 400 × 200, 800 × 400 and 1200 × 600 pixels.

const HUES = [[220, 40, 40], [40, 160, 60], [40, 70, 220], [230, 180, 20], [150, 40, 170]];
const W = 288;
const H = 144;

async function makeReport(count = 5, { label = 'PAGE', noTextAt = [3] } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < count; i++) {
    const page = doc.addPage([W, H]);
    const [r, g, b] = HUES[i % HUES.length];
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(r / 255, g / 255, b / 255) });
    if (!noTextAt.includes(i)) page.drawText(`${label} ${i + 1}`, { x: 20, y: 20, size: 18, font, color: rgb(1, 1, 1) });
  }
  return doc.save();
}

async function fixtures() {
  const report = await makeReport();
  const other = await makeReport(3, { label: 'OTHER', noTextAt: [] });
  const single = await makeReport(1, { label: 'ONE', noTextAt: [] });
  // A form with a filled-in field: its text isn't in the file, and the result says so.
  const formDoc = await PDFDocument.create();
  const formFont = await formDoc.embedFont(StandardFonts.Helvetica);
  const formPage = formDoc.addPage([W, H]);
  formPage.drawText('Typed text', { x: 20, y: 100, size: 14, font: formFont });
  const field = formDoc.getForm().createTextField('who');
  field.setText('Filled in');
  field.addToPage(formPage, { x: 20, y: 20, width: 200, height: 30 });
  const form = await formDoc.save();
  // A poster too big for its pixels at the size chosen (5000 points square: 6944 at 100 dpi).
  const posterDoc = await PDFDocument.create();
  posterDoc.addPage([5000, 5000]).drawRectangle({ x: 0, y: 0, width: 5000, height: 5000, color: rgb(0.2, 0.5, 0.8) });
  const poster = await posterDoc.save();
  // Long enough to be cancelled while it is made.
  const longDoc = await PDFDocument.create();
  const longFont = await longDoc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 60; i++) longDoc.addPage([595, 842]).drawText(`Long page ${i + 1}`, { x: 60, y: 700, size: 40, font: longFont });
  const long = await longDoc.save();
  // Locked with a password.
  const lockedDoc = await PDFDocument.load(await makeReport(2, { label: 'LOCKED', noTextAt: [] }));
  let locked = null;
  if (typeof lockedDoc.encrypt === 'function') {
    await lockedDoc.encrypt({ userPassword: 'test123', ownerPassword: 'owner123' });
    locked = await lockedDoc.save();
  } else {
    const p = join(root, '..', 'pdfer', 'app', 'src', 'androidTest', 'assets', 'protected.pdf');
    if (await exists(p)) locked = new Uint8Array(await readFile(p));
  }
  return { report, other, single, form, poster, long, locked };
}

const asFile = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const fromB64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

// ---------------------------------------------------------------------------------------------
// What the images are, read in Node: the JPEG's frame or the PNG's header.

function imageInfo(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    return { format: 'png', width: dv.getUint32(16), height: dv.getUint32(20), colourType: bytes[25] };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      const length = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { format: 'jpg', height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] };
      }
      i += 2 + length;
    }
  }
  return { format: 'unknown' };
}

// ---------------------------------------------------------------------------------------------
// Driving the app

let checks = 0;
function eq(actual, expected, what) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${what}: expected ${e}, got ${a}`);
  checks++;
}
function ok(condition, what) {
  assert(condition, what);
  checks++;
}

async function arrive(page, selector) {
  const discard = 'dialog[open] .ui-btn:has-text("Discard")';
  await page.waitForSelector(`${selector}, ${discard}`, { timeout: 20000 });
  if (await page.$(discard)) await page.click(discard);
  await page.waitForSelector(selector, { timeout: 20000 });
}

async function openTool(page, url) {
  if (page.url().includes('/app/')) {
    await page.evaluate(() => { location.hash = '#/'; });
    await arrive(page, '#app .screen[data-route="home"]:not([aria-busy])');
  }
  await page.goto(url + 'app/#/tool/from-pdf');
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  await arrive(page, '#app .screen[data-tool="from-pdf"]:not([aria-busy]) .onepdf');
}

async function press(page, selector, { touch }) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  if (touch) await target.tap(); else await target.click();
}

async function pick(page, file, { touch }) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, '.ui-empty', { touch })]);
  await chooser.setFiles(file);
}

/** "Choose another PDF" from the file sheet's foot. */
async function pickAnother(page, file, { touch }) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, '.onepdf-another', { touch })]);
  await chooser.setFiles(file);
}

async function chosen(page, name) {
  await page.waitForFunction((n) => document.querySelector('.onepdf-card .ui-file-name')?.textContent === n, name, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.onepdf-main[aria-busy]') && document.querySelector('.from-pdf-options'));
  checks++;
}

const mainButton = (page) => page.locator('.onepdf > .ui-bottombar .ui-btn');

async function typeInto(page, selector, text) {
  const input = page.locator(selector);
  await input.fill('');
  if (text) await input.fill(text);
}

const PAGES = '.from-pdf-pages .ui-field-input';
const NAME = '.from-pdf-name .ui-field-input';

/** The segment named `label` in the track after `heading`'s words. */
const segment = (label) => `.from-pdf-options .ui-segment:has-text("${label}")`;

async function snack(page, text) {
  await page.waitForFunction((want) => [...document.querySelectorAll('.ui-snackbar-text')].some((n) => n.textContent === want), text, { timeout: 30000 });
  await page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((s) => s.dismiss?.()));
  await page.waitForFunction(() => !document.querySelector('.ui-snackbar'), null, { timeout: 5000 });
  checks++;
}

/** What the form shows now. */
const form = (page) => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const shown = (el) => !!el && !el.closest('[hidden]') && !el.closest('.is-collapsed');
  const checkedIn = (track) => track?.querySelector('.ui-segment[aria-checked="true"]')?.textContent ?? null;
  const tracks = [...document.querySelectorAll('.from-pdf-options .ui-segmented')];
  const name = q('.from-pdf-name');
  return {
    kind: checkedIn(tracks[0]),
    format: checkedIn(tracks[1]),
    size: checkedIn(tracks[2]),
    pagesField: !!q('.from-pdf-pages'),
    pages: q('.from-pdf-pages .ui-field-input')?.value ?? null,
    count: q('.from-pdf-count')?.textContent ?? null,
    chosenTiles: [...document.querySelectorAll('.from-pdf-picker .ui-page[aria-checked="true"]')].map((e) => e.closest('.ui-page-tile').tile.index + 1),
    tiles: document.querySelectorAll('.from-pdf-picker .ui-page').length,
    imagesShown: shown(q('.from-pdf-images')),
    textShown: shown(q('.from-pdf-text')),
    summaries: [...document.querySelectorAll('.from-pdf-images .ui-note')].map((n) => n.textContent),
    readScans: q('.from-pdf-scans-sheet .ui-switch-row [role="switch"]')?.getAttribute('aria-checked') ?? null,
    languageShown: shown(q('.from-pdf-language')),
    language: q('.from-pdf-language .ui-dropdown')?.textContent ?? null,
    name: name?.querySelector('.ui-field-input').value ?? null,
    suffix: name?.querySelector('.ui-field-suffix')?.textContent ?? null,
    hint: shown(q('.from-pdf-name-hint .ui-note')) ? q('.from-pdf-name-hint .ui-note').textContent : null,
    hostName: !!q('.onepdf-name'),
    button: document.querySelector('.onepdf > .ui-bottombar .ui-btn').textContent,
    buttonOff: document.querySelector('.onepdf > .ui-bottombar .ui-btn').disabled,
  };
});

/** Presses the main button and waits for the result; returns its files (bytes as Uint8Array). */
async function runTool(page, { touch }) {
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch });
  await page.waitForSelector('.ui-result', { timeout: 120000 });
  return resultFiles(page);
}

async function resultFiles(page) {
  const files = await page.evaluate(() => {
    const b64 = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
      return btoa(s);
    };
    return document.querySelector('.ui-result').files.map((f) => ({ name: f.name, type: f.type, b64: b64(f.bytes) }));
  });
  return files.map((f) => ({ name: f.name, type: f.type, bytes: fromB64(f.b64) }));
}

/** The result screen's words: heading, files' names, notes, whether the watermark's card is there, the Text card's text. */
const resultShows = (page) => page.evaluate(() => ({
  heading: document.querySelector('.ui-result-heading')?.textContent,
  names: [...document.querySelectorAll('.ui-result-files .ui-result-name')].map((n) => n.textContent),
  details: [...document.querySelectorAll('.ui-result-files .ui-result-details')].map((n) => n.textContent),
  notes: [...document.querySelectorAll('.ui-result-note > p')].map((p) => p.textContent),
  mark: !!document.querySelector('.ui-result .ui-mark-row'),
  card: document.querySelector('.ui-result-text-card .ui-result-text-body')?.textContent ?? null,
}));

async function backToEditing(page, { touch }) {
  await press(page, '.ui-result .ui-topbar-nav', { touch });
  await page.waitForSelector('.ui-result', { state: 'detached' });
  await page.waitForSelector('.onepdf');
  checks++;
}

/** The colour at the middle of each image, as the browser decodes it. */
const middles = (page, files) => page.evaluate(async (list) => {
  const out = [];
  for (const { b64, type } of list) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const c = canvas.getContext('2d');
    c.drawImage(bitmap, 0, 0);
    // Right of the middle, clear of the page's words.
    out.push([...c.getImageData(Math.floor(bitmap.width * 0.8), Math.floor(bitmap.height * 0.5), 1, 1).data.slice(0, 3)]);
  }
  return out;
}, files.map((f) => ({ b64: Buffer.from(f.bytes).toString('base64'), type: f.type })));

const near = (a, b, tol = 24) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

async function checkNoSideways(page, what) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 0, `${what}: nothing scrolls sideways (${overflow} px)`);
}

async function shot(page, name, { full = false } = {}) {
  if (QUICK) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: full });
}

async function themes(page, name) {
  if (QUICK) return;
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await shot(page, `${name}-${scheme}`, { full: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** A clipboard that keeps what is written to it. */
const stubClipboard = (page) => page.evaluate(() => {
  window.copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s) => { window.copied.push(s); } } });
});

// ---------------------------------------------------------------------------------------------
// The strings: the app's keys and English (strings.xml), none defined in another file

async function testStrings() {
  const xmlPath = join(root, '..', 'pdfer', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  const mine = (await import('../site/app/locales/en/from-pdf.js')).default;
  const others = await Promise.all(['common', 'kit', 'images'].map(async (n) => (await import(`../site/app/locales/en/${n}.js`)).default));
  for (const key of Object.keys(mine)) ok(others.every((o) => !(key in o)), `from-pdf: ${key} is defined in one file only`);
  if (!(await exists(xmlPath))) {
    console.log('strings.xml not found: app-string comparison skipped');
    return;
  }
  const { parseStringsXml } = await import('../tools/import-strings.mjs');
  const parsed = parseStringsXml(await readFile(xmlPath, 'utf8'));
  const app = parsed.strings ?? parsed;
  const get = (k) => (app instanceof Map ? app.get(k) : app[k]);
  for (const [key, text] of Object.entries(mine)) {
    if (key.startsWith('web_')) continue;
    eq(text, get(key), `from-pdf: ${key} as strings.xml has it`);
  }
  // The screen and the engine use every one of them.
  const used = (await readFile(join(root, 'site/app/js/tools/from-pdf/index.js'), 'utf8')) +
    (await readFile(join(root, 'site/app/js/engine/from-pdf/export.js'), 'utf8')) + (await readFile(join(root, 'site/app/js/engine/from-pdf.js'), 'utf8'));
  for (const key of Object.keys(mine)) ok(used.includes(`'${key}'`), `from-pdf: ${key} is used`);
}

// ---------------------------------------------------------------------------------------------
// The whole tool, by touch at phone size or by mouse and keys at desktop size

async function testTool(page, url, fx, { touch, wide, browser }) {
  const size = `${browser}-${wide ? 'desktop' : 'phone'}`;
  await openTool(page, url);
  eq(await page.textContent('.ui-topbar-title'), S.title, 'title');
  ok(await mainButton(page).isDisabled(), 'the button is off without a PDF');

  await pick(page, asFile('Report.pdf', fx.report), { touch });
  await chosen(page, 'Report.pdf');
  let f = await form(page);
  eq([f.kind, f.format, f.size], [S.images, 'JPG', 'Medium'], 'Images, JPG and Medium at first');
  eq([f.pagesField, f.pages, f.count, f.tiles, f.chosenTiles], [true, '', S.all, 5, []], 'all pages, none framed');
  eq(f.summaries, [S.jpgSummary, S.sizeSummary.medium], 'what JPG and Medium mean');
  eq([f.name, f.suffix, f.hint, f.hostName], ['Report', '.jpg', S.nameHint('Report_p3.jpg'), false], 'its own name field, with the example');
  eq([f.button, f.buttonOff], [S.toImages, false], 'Convert to images, on');
  eq(await page.textContent('.from-pdf-options .ui-section-heading'), S.convertTo, 'Convert to heading');
  eq(await page.textContent('.from-pdf-pages .ui-field-label'), S.pages, 'Pages field');
  ok((await page.textContent('.from-pdf-pages')).includes(S.pagesHint), 'its hint');
  await checkNoSideways(page, 'the form');
  await themes(page, `form-images-${size}`);

  // Typed pages are framed, the count says how many; a tap adds a page in page order.
  await typeInto(page, PAGES, '5,1');
  f = await form(page);
  eq([f.count, f.chosenTiles], [S.some(2, 5), [1, 5]], 'typed pages framed and counted');
  eq(f.hint, S.nameHint('Report_p3.jpg'), 'the example is still the third page');
  await press(page, '.from-pdf-picker .ui-page[aria-label="Page 3"]', { touch });
  f = await form(page);
  eq([f.pages, f.count, f.chosenTiles], ['1,3,5', S.some(3, 5), [1, 3, 5]], 'a tap writes the pages in page order');
  await press(page, '.from-pdf-picker .ui-page[aria-label="Page 1"]', { touch });
  eq((await form(page)).pages, '3,5', 'a tap takes a page out');
  // Text that can't be read: none counted, and a tap leaves it alone.
  await typeInto(page, PAGES, '2-');
  await press(page, '.from-pdf-picker .ui-page[aria-label="Page 4"]', { touch });
  f = await form(page);
  eq([f.pages, f.count, f.chosenTiles], ['2-', S.some(0, 5), []], 'half-typed pages left alone by a tap');
  // A page past the end: said, nothing made.
  await typeInto(page, PAGES, '9');
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch });
  await snack(page, S.range(5));
  ok(!(await page.$('.ui-result')), 'nothing made');

  // The name: the example follows what is typed, its ending the format.
  await typeInto(page, NAME, 'Summer trip');
  eq((await form(page)).hint, S.nameHint('Summer trip_p3.jpg'), 'the example follows the name typed');

  // JPG, Medium, pages 5,1 and 3: three images in page order, named after their pages.
  await typeInto(page, PAGES, '5,1,3');
  let files = await runTool(page, { touch });
  eq(files.map((x) => x.name), ['Summer trip_p1.jpg', 'Summer trip_p3.jpg', 'Summer trip_p5.jpg'], 'images named after their pages, in page order');
  eq(files.map((x) => x.type), ['image/jpeg', 'image/jpeg', 'image/jpeg'], 'JPEGs');
  eq(files.map((x) => imageInfo(x.bytes)), Array(3).fill({ format: 'jpg', height: 400, width: 800 }), '200 dpi: 800 × 400');
  const colours = await middles(page, files);
  ok(near(colours[0], HUES[0]) && near(colours[1], HUES[2]) && near(colours[2], HUES[4]), `each image shows its own page: ${JSON.stringify(colours)}`);
  let r = await resultShows(page);
  eq([r.heading, r.notes, r.mark, r.card], [S.imagesReady, [], false, null], 'images: their heading, no watermark card, no notes');
  eq(r.names, files.map((x) => x.name), 'the images listed');
  ok(r.details.length === 3 && r.details.every((d) => /^[\d.,]+ (B|kB|MB)$/.test(d)), `an image's size alone, no page count: ${JSON.stringify(r.details)}`);
  ok(!(await page.textContent('.ui-result')).includes(S.noPassword), 'nothing said of a password');
  await shot(page, `result-images-${size}`, { full: true });
  // The ZIP of them all, named as the images are together.
  await press(page, '.ui-result-actions .ui-list-main:has-text("Share or save as ZIP")', { touch });
  const [zip] = await Promise.all([page.waitForEvent('download'), press(page, '.ui-menu-item:has-text("Save ZIP to Downloads")', { touch })]);
  // Chromium on Linux makes the name's spaces underscores, on Windows it keeps them.
  ok(['Summer trip_images.zip', 'Summer_trip_images.zip'].includes(zip.suggestedFilename()), `the ZIP is named after the images (${zip.suggestedFilename()})`);
  const entries = unzipSync(new Uint8Array(await readFile(await zip.path())));
  eq(Object.keys(entries), ['Summer trip_p1.jpg', 'Summer trip_p3.jpg', 'Summer trip_p5.jpg'], 'the images in the ZIP');
  eq([...entries['Summer trip_p3.jpg']].length, files[1].bytes.length, 'each stored as it is');
  await backToEditing(page, { touch });
  f = await form(page);
  eq([f.pages, f.name, f.kind], ['5,1,3', 'Summer trip', S.images], 'back from the result, the choices are as they were');

  // Every format at every size, read back (one page: the second).
  await typeInto(page, PAGES, '2');
  const sizes = { Small: [400, 200], Medium: [800, 400], Large: [1200, 600] };
  for (const format of ['JPG', 'PNG']) {
    await press(page, segment(format), { touch });
    for (const [label, [w, h]] of Object.entries(sizes)) {
      await press(page, segment(label), { touch });
      f = await form(page);
      eq([f.format, f.size, f.suffix], [format, label, `.${format.toLowerCase()}`], `${format} ${label} chosen`);
      eq(f.summaries, [format === 'JPG' ? S.jpgSummary : S.pngSummary, S.sizeSummary[label.toLowerCase()]], `${format} ${label}: what they mean`);
      files = await runTool(page, { touch });
      eq(files.map((x) => x.name), [`Summer trip_p2.${format.toLowerCase()}`], `${format} ${label}: named`);
      const info = imageInfo(files[0].bytes);
      eq([info.format, info.width, info.height], [format.toLowerCase(), w, h], `${format} ${label}: its pixels`);
      if (format === 'PNG') eq(info.colourType, 2, 'PNG: red, green and blue, no alpha');
      ok(near((await middles(page, files))[0], HUES[1]), `${format} ${label}: shows page 2`);
      eq((await resultShows(page)).heading, S.imageReady, 'one image: its heading');
      await backToEditing(page, { touch });
    }
  }
  eq((await form(page)).hint, S.nameHint('Summer trip_p3.png'), 'the example ends as PNG');

  // Text: its own label, ending, note, switch and language; the example goes.
  await press(page, segment(S.text), { touch });
  await page.waitForTimeout(300);
  f = await form(page);
  eq([f.kind, f.imagesShown, f.textShown, f.button, f.suffix, f.hint, f.name], [S.text, false, true, S.toText, '.txt', null, 'Summer trip'], 'Text: its options, label and ending; the name kept');
  eq([f.readScans, f.languageShown, f.language], ['true', true, S.language], 'Read pages without text on, in English');
  eq(await page.textContent('.from-pdf-text-note'), S.textNote, 'the note');
  await themes(page, `form-text-${size}`);
  // Off: the language goes. Text of pages 1 to 4, the fourth having none.
  await press(page, '.from-pdf-scans-sheet .ui-switch-row', { touch });
  await page.waitForTimeout(300);
  f = await form(page);
  eq([f.readScans, f.languageShown], ['false', false], 'off, no language');
  await typeInto(page, PAGES, '1-4');
  await stubClipboard(page);
  files = await runTool(page, { touch });
  eq(files.map((x) => [x.name, x.type]), [['Summer trip.txt', 'text/plain']], 'one text file');
  const text = new TextDecoder().decode(files[0].bytes);
  eq(text, 'PAGE 1\n\nPAGE 2\n\nPAGE 3\n', 'the text of the pages with text');
  r = await resultShows(page);
  eq([r.heading, r.notes, r.mark, r.card], [S.textReady, [S.noTextOff(4)], false, 'PAGE 1\n\nPAGE 2\n\nPAGE 3'], 'the text result: card, and why page 4 is left out');
  ok(r.details.length === 1 && /^[\d.,]+ (B|kB|MB)$/.test(r.details[0]), `the text file's size alone: ${JSON.stringify(r.details)}`);
  await press(page, '.ui-result-text-copy', { touch });
  await snack(page, S.copied);
  eq(await page.evaluate(() => window.copied), [text], 'Copy copies all of the text');
  await shot(page, `result-text-${size}`, { full: true });
  await backToEditing(page, { touch });
  // Only the page without text, the switch off: said, nothing made.
  await typeInto(page, PAGES, '4');
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch });
  await snack(page, S.noneOff);
  ok(!(await page.$('.ui-result')), 'no text, nothing made');

  // Another PDF: what to make is kept, the pages and the name start again.
  await pickAnother(page, asFile('Other.pdf', fx.other), { touch });
  await chosen(page, 'Other.pdf');
  f = await form(page);
  eq([f.kind, f.readScans, f.pages, f.name, f.count, f.tiles, f.chosenTiles, f.button], [S.text, 'false', '', 'Other', S.all, 3, [], S.toText],
    'the next PDF: Text and the switch kept, its own pages and name');
  files = await runTool(page, { touch });
  eq(new TextDecoder().decode(files[0].bytes), 'OTHER 1\n\nOTHER 2\n\nOTHER 3\n', 'all of the next PDF\'s pages, not the last one\'s');
  eq(files[0].name, 'Other.txt', 'named after it');
  await backToEditing(page, { touch });
  await press(page, segment(S.images), { touch });
  f = await form(page);
  eq([f.format, f.size, f.hint], ['PNG', 'Large', S.nameHint('Other_p3.png')], 'the format and size kept too');

  // A PDF of one page has no pages to choose from.
  await pickAnother(page, asFile('Single.pdf', fx.single), { touch });
  await chosen(page, 'Single.pdf');
  f = await form(page);
  eq([f.pagesField, f.tiles, f.hint], [false, 0, S.nameHint('Single_p1.png')], 'one page: no pages field, the example is page 1');
  files = await runTool(page, { touch });
  eq(files.map((x) => x.name), ['Single_p1.png'], 'its one image');
  await backToEditing(page, { touch });
  await checkNoSideways(page, 'the form, at the end');
  if (!wide) {
    // The narrowest phone: Text's options too.
    await page.setViewportSize({ width: 320, height: 700 });
    await checkNoSideways(page, 'images at 320 px');
    await press(page, segment(S.text), { touch });
    await page.waitForTimeout(300);
    await checkNoSideways(page, 'text at 320 px');
    await page.setViewportSize(PHONE);
  }
}

// ---------------------------------------------------------------------------------------------
// Desktop only: the keyboard, the notes, a password, Cancel, and text recognition

async function testMore(page, url, fx, { browser, realOcr }) {
  await openTool(page, url);
  await pick(page, asFile('Report.pdf', fx.report), { touch: false });
  await chosen(page, 'Report.pdf');

  // The tracks are radio groups: arrow keys choose; the label and ending follow.
  await page.focus('.from-pdf-kind-sheet .ui-segment[aria-checked="true"]');
  await page.keyboard.press('ArrowRight');
  let f = await form(page);
  eq([f.kind, f.button, f.suffix], [S.text, S.toText, '.txt'], 'Text by the arrow key');
  await page.keyboard.press('ArrowLeft');
  eq((await form(page)).kind, S.images, 'Images again');
  // The ending changes while the name is being typed: what was typed and the focus stay.
  await page.focus(NAME);
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  eq(await page.evaluate(() => document.activeElement === document.querySelector('.from-pdf-name .ui-field-input')), true, 'the focus stays in the name');
  eq((await form(page)).hint, S.nameHint('ReportX_p3.jpg'), 'the example follows each key');
  const describedBy = await page.evaluate(() => document.querySelector('.from-pdf-name .ui-field-input').getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id)?.textContent));
  ok(describedBy.includes('(.jpg)') && describedBy.includes(S.nameHint('ReportX_p3.jpg')), `the field is described by its ending and the example: ${JSON.stringify(describedBy)}`);

  // The main button by the keyboard.
  await typeInto(page, PAGES, '2');
  await typeInto(page, NAME, 'Keys');
  await page.focus('.onepdf > .ui-bottombar .ui-btn');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.ui-result', { timeout: 60000 });
  eq((await resultFiles(page)).map((x) => x.name), ['Keys_p2.jpg'], 'made from the keyboard');
  await page.goBack();
  await page.waitForSelector('.ui-result', { state: 'detached' });
  eq((await form(page)).name, 'Keys', 'the browser\'s Back returns to the form as it was');

  // A filled-in form: its field's text isn't in the file, and the note says so.
  await pickAnother(page, asFile('Form.pdf', fx.form), { touch: false });
  await chosen(page, 'Form.pdf');
  await press(page, segment(S.text), { touch: false });
  let files = await runTool(page, { touch: false });
  eq(new TextDecoder().decode(files[0].bytes), 'Typed text\n', 'the page\'s own text');
  eq((await resultShows(page)).notes, [S.forms], 'the form fields note');
  await backToEditing(page, { touch: false });

  // A poster too big for its pixels: fewer pixels, and said.
  await pickAnother(page, asFile('Poster.pdf', fx.poster), { touch: false });
  await chosen(page, 'Poster.pdf');
  await press(page, segment(S.images), { touch: false });
  await press(page, segment('JPG'), { touch: false });
  await press(page, segment('Small'), { touch: false });
  files = await runTool(page, { touch: false });
  const info = imageInfo(files[0].bytes);
  ok(info.width * info.height <= 12_000_000 && info.width === info.height && info.width < 6944, `the poster's pixels capped: ${JSON.stringify(info)}`);
  eq((await resultShows(page)).notes, [S.reduced(1)], 'the note of the large page');
  await backToEditing(page, { touch: false });

  // Cancel while the images are made: the working dialog says which image, and nothing is made.
  await pickAnother(page, asFile('Long.pdf', fx.long), { touch: false });
  await chosen(page, 'Long.pdf');
  await press(page, segment('Large'), { touch: false });
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch: false });
  await page.waitForFunction(() => /^Image \d+ of 60$/.test(document.querySelector('.ui-progress-step')?.textContent ?? ''), null, { timeout: 30000 });
  checks++;
  await page.click('.ui-dialog--progress .ui-btn');
  await page.waitForSelector('.ui-dialog--progress', { state: 'detached', timeout: 30000 });
  await page.waitForTimeout(300);
  ok(!(await page.$('.ui-result')), 'cancelled: no result');
  eq(await page.evaluate(() => [...document.querySelectorAll('.ui-snackbar-text')].map((n) => n.textContent)), [], 'cancelled: nothing said');
  ok(!(await mainButton(page).isDisabled()), 'the button is on again');
  await press(page, segment('Medium'), { touch: false });

  // The example follows the pages chosen too: a name too long for 200 bytes is cut to leave room
  // for the longest page number made ("_p60" of all 60 pages: 196 kept; "_p3" alone: 197).
  const longName = 'Long name '.repeat(30);
  await typeInto(page, NAME, longName);
  const cut = (kept) => S.nameHint(`${longName.slice(0, kept)}_p3.jpg`);
  eq((await form(page)).hint, cut(196), 'all 60 pages: cut for page 60\'s number');
  await typeInto(page, PAGES, '3');
  eq((await form(page)).hint, cut(197), 'page 3 alone typed: one more character kept');
  await press(page, '.from-pdf-picker .ui-page[aria-label="Page 10"]', { touch: false });
  f = await form(page);
  eq([f.pages, f.hint], ['3,10', cut(196)], 'page 10 tapped: cut again for its number');
  await typeInto(page, PAGES, '');
  eq((await form(page)).hint, cut(196), 'cleared: as with all pages');
  await typeInto(page, NAME, 'Long');

  // A PDF with a password: opened with it, and the images say nothing of a password.
  if (fx.locked) {
    await pickAnother(page, asFile('Locked.pdf', fx.locked), { touch: false });
    await page.waitForSelector('dialog[open] input[type="password"]');
    await page.fill('dialog[open] input[type="password"]', 'test123');
    await page.keyboard.press('Enter');
    await chosen(page, 'Locked.pdf');
    files = await runTool(page, { touch: false });
    eq(files.map((x) => x.name), ['Locked_p1.jpg', 'Locked_p2.jpg'], 'the locked PDF\'s pages');
    ok(!(await page.textContent('.ui-result')).includes(S.noPassword), 'images: nothing said of a password');
    await backToEditing(page, { touch: false });
  }

  if (!realOcr) return;
  // Text recognition that can't be downloaded: nothing is made, a dialog says why and how to go on.
  const scan = await scannedPdf(page);
  await pickAnother(page, asFile('Scan.pdf', scan), { touch: false });
  await chosen(page, 'Scan.pdf');
  await press(page, segment(S.text), { touch: false });
  f = await form(page);
  eq(f.readScans, 'true', 'Read pages without text is on for a new tool');
  await page.route('**/vendor/tesseract/**', (route) => route.abort());
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch: false });
  await page.waitForSelector('dialog[open][role="alertdialog"] .ui-dialog-title', { timeout: 60000 });
  eq(await page.textContent('dialog[open] .ui-dialog-title'), S.ocrTitle, 'the dialog\'s title');
  eq(await page.$$eval('dialog[open] .from-pdf-ocr-problem p', (ps) => ps.map((p) => p.textContent)), [S.ocrDownload, S.ocrRetry], 'why, and how to go on');
  ok(!(await page.$('.ui-dialog--progress')), 'the working dialog has gone first');
  await page.click('dialog[open] .ui-btn');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  ok(!(await page.$('.ui-result')), 'nothing made');
  ok(await page.evaluate(() => document.activeElement === document.querySelector('.onepdf > .ui-bottombar .ui-btn')), 'the focus back on the button');
  await page.unroute('**/vendor/tesseract/**');
  // With it: the scanned page read, the drawing found to have no text.
  files = await runTool(page, { touch: false });
  const read = new TextDecoder().decode(files[0].bytes);
  ok(/Invoice number 48213/.test(read), `the scanned page read: ${JSON.stringify(read)}`);
  eq((await resultShows(page)).notes, [S.noTextFound(2), S.scansRead(1)], 'the notes of what was read');
  await backToEditing(page, { touch: false });
  // Only the drawing: nothing found, said.
  await typeInto(page, PAGES, '2');
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch: false });
  await snack(page, S.noneFound);
}

/** A PDF of a scanned page (a picture of typed text) and a page with only a drawing. */
async function scannedPdf(page) {
  const typed = await PDFDocument.create();
  const helv = await typed.embedFont(StandardFonts.Helvetica);
  const p = typed.addPage([595, 842]);
  p.drawText('Invoice number 48213', { x: 72, y: 700, size: 28, font: helv });
  const b64 = await page.evaluate(async (data) => {
    const { pdfToImages } = await import(new URL('js/engine/from-pdf.js', location.href).href);
    const out = await pdfToImages({ name: 'typed.pdf', bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) }, { format: 'png', size: 'medium' });
    let s = '';
    const u8 = out.files[0].bytes;
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(s);
  }, Buffer.from(await typed.save()).toString('base64'));
  const scan = await PDFDocument.create();
  const image = await scan.embedPng(fromB64(b64));
  scan.addPage([595, 842]).drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  scan.addPage([595, 842]).drawRectangle({ x: 100, y: 100, width: 300, height: 300, color: rgb(0.8, 0.3, 0.3) });
  return scan.save();
}

// ---------------------------------------------------------------------------------------------

const fx = await fixtures();
const started = Date.now();
const runs = [];
await testStrings();
const blocked = [/Failed to load resource/, /net::ERR_FAILED/, /tesseract/i];
if (!OTHERS) {
  runs.push(['chromium phone', () => withPage((page, url) => testTool(page, url, fx, { touch: true, wide: false, browser: 'chromium' }), { viewport: PHONE })]);
  runs.push(['chromium desktop', () => withPage(async (page, url) => {
    await testTool(page, url, fx, { touch: false, wide: true, browser: 'chromium' });
    await testMore(page, url, fx, { browser: 'chromium', realOcr: true });
  }, { viewport: DESKTOP, allowConsole: blocked })]);
}
if (!QUICK) {
  for (const browser of ['firefox', 'webkit']) {
    runs.push([`${browser} desktop`, () => withPage(async (page, url) => {
      await testTool(page, url, fx, { touch: false, wide: true, browser });
      await testMore(page, url, fx, { browser, realOcr: false });
    }, { browser, viewport: DESKTOP })]);
  }
}
for (const [name, run] of runs) {
  const t0 = Date.now();
  await run();
  console.log(`ok ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
console.log(`All from-pdf UI tests passed: ${checks} checks in ${((Date.now() - started) / 1000).toFixed(0)} s.`);
