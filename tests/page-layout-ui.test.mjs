// Page layout's screen (js/tools/page-layout/, on the one-PDF host): driven as a person would, by
// touch at phone size and by mouse and keyboard at desktop size, with the PDFs made read back (the
// crop boxes set, and only on the pages asked for; the sheets, their number and size for 2, 4, 6
// and 9 a sheet, as the first sheet's preview showed them). Also: the button's words and when it is
// on, the choices kept for one PDF only, a password, a one-page PDF, 320 px.
// Run with: node tests/page-layout-ui.test.mjs   (--quick: Chromium only, no screenshots)
// Screenshots go to .tmp/page-layout/ to be looked at.
import { readFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { withPage, assert, root } from './harness.mjs';
import { PDFDocument, PDFName, StandardFonts, rgb, degrees } from '../site/app/vendor/pdf-lib/pdf-lib.esm.min.js';
import * as G from '../site/app/js/engine/layout/geometry.js';

const QUICK = process.argv.includes('--quick');
const shots = join(root, '.tmp', 'page-layout');
await mkdir(shots, { recursive: true });
const exists = (p) => access(p).then(() => true, () => false);

const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1366, height: 900 };

// The English the screen shows (strings.xml).
const S = {
  title: 'Page layout',
  crop: 'Crop PDF',
  save: 'Save PDF',
  pageShown: (n) => `Page ${n} with the crop box`,
  keeps: (w, h) => `Keeps ${w}% of the width and ${h}% of the height`,
  sheetsMade: (n) => `Your PDF will have ${n} sheet${n === 1 ? '' : 's'}.`,
  perSheet: (n) => `${n} pages per sheet`,
  range: (n) => `Pages must be between 1 and ${n}.`,
  noPassword: 'The new PDF has no password.',
};

// ---------------------------------------------------------------------------------------------
// The PDFs, made with pdf-lib

/** `count` pages saying "PAGE n"; the sizes given by `size(i)`, a page turned a quarter at each of `turned`. */
async function makePdf(count, { size = () => [595, 842], turned = [] } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < count; i++) {
    const [w, h] = size(i);
    const page = doc.addPage([w, h]);
    if (turned.includes(i)) page.setRotation(degrees(90));
    page.drawRectangle({ x: 30, y: 30, width: w - 60, height: h - 60, color: rgb(0.2, 0.3, 0.9), opacity: 0.3 });
    page.drawText(`PAGE ${i + 1}`, { x: 60, y: h - 120, size: 48, font });
  }
  return doc.save();
}

async function fixtures() {
  // Four A4 pages, the second turned a quarter (it shows landscape).
  const report = await makePdf(4, { turned: [1] });
  const letter = await makePdf(1, { size: () => [612, 792] });
  const locked = await PDFDocument.load(await makePdf(2));
  await locked.encrypt({ userPassword: 'test123', ownerPassword: 'owner123' });
  return { report, letter, locked: { bytes: await locked.save(), password: 'test123' } };
}

const asFile = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const fromB64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

// ---------------------------------------------------------------------------------------------
// Checks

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
function near(actual, expected, eps, what) {
  assert(Math.abs(actual - expected) <= eps, `${what}: expected ${expected} (±${eps}), got ${actual}`);
  checks++;
}
function nearBox(actual, expected, eps, what) {
  assert(actual && expected && actual.length === expected.length && actual.every((v, i) => Math.abs(v - expected[i]) <= eps),
    `${what}: expected ${JSON.stringify(expected)} (±${eps}), got ${JSON.stringify(actual)}`);
  checks++;
}

/** Each page's own /CropBox as [left, bottom, right, top], or null where the page has none of its own. */
async function cropBoxes(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((p) => {
    if (!p.node.get(PDFName.of('CropBox'))) return null;
    const b = p.getCropBox();
    return [b.x, b.y, b.x + b.width, b.y + b.height];
  });
}

/** Each sheet's size, [width, height]. */
async function sheetSizes(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((p) => {
    const { width, height } = p.getMediaBox();
    return [Math.round(width * 100) / 100, Math.round(height * 100) / 100];
  });
}

/** The crop box `share` gives an upright or turned A4 page (595 × 842), as the engine works it out. */
const expectedBox = (share, rotation = 0, [w, h] = [595, 842]) => G.pageBox(new G.PageFrame(0, 0, w, h, rotation), share, [0, 0, w, h]);

// ---------------------------------------------------------------------------------------------
// Driving the app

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
  await page.goto(url + 'app/#/tool/page-layout');
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  await arrive(page, '#app .screen[data-tool="page-layout"]:not([aria-busy]) .onepdf .ui-empty');
}

async function press(page, selector, { touch }) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  if (touch) await target.tap(); else await target.click();
}

async function pick(page, file, { touch, another = false }) {
  const target = another ? '.onepdf-another' : '.onepdf .ui-empty';
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, target, { touch })]);
  await chooser.setFiles(file);
}

/** Waits for `name` to be open, its page drawn and its pages' sizes read. */
async function chosen(page, name) {
  await page.waitForFunction((n) => document.querySelector('.onepdf-card .ui-file-name')?.textContent === n, name, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.onepdf-main[aria-busy]'));
  await page.waitForSelector('.layout-editor.is-drawn', { timeout: 20000 });
  await pollLayout(page, (s) => !!s.sizes);
  checks++;
}

/** The screen's test handle (index.js's `layout`): fn(layout, arg) in the page. */
async function layout(page, fn, arg) {
  const handle = await page.evaluateHandle(async () => (await import('./js/core/router.js')).currentHandle().layout);
  try {
    return await handle.evaluate(fn, arg);
  } finally {
    await handle.dispose();
  }
}
const state = (page) => layout(page, (l) => l.state());

async function pollLayout(page, test, what = 'the screen') {
  const started = Date.now();
  for (;;) {
    const s = await state(page);
    if (test(s)) return s;
    if (Date.now() - started > 20000) throw new Error(`${what} never got there: ${JSON.stringify(s)}`);
    await page.waitForTimeout(50);
  }
}

const mainButton = (page) => page.locator('.onepdf > .ui-bottombar .ui-btn');

/** Presses the main button and waits for the result screen; returns its files. */
async function runTool(page, { touch }) {
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch });
  await page.waitForSelector('.ui-result', { timeout: 60000 });
  const files = await page.evaluate(() => {
    const b64 = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
      return btoa(s);
    };
    return document.querySelector('.ui-result').files.map((f) => ({ name: f.name, pageCount: f.pageCount, passwordRemoved: !!f.passwordRemoved, b64: b64(f.bytes) }));
  });
  return files.map((f) => ({ ...f, bytes: fromB64(f.b64) }));
}

async function backToEditing(page, { touch }) {
  await press(page, '.ui-result .ui-topbar-nav', { touch });
  await page.waitForSelector('.ui-result', { state: 'detached' });
  await page.waitForSelector('.onepdf');
  checks++;
}

async function snack(page, text) {
  await page.waitForFunction((want) => [...document.querySelectorAll('.ui-snackbar-text')].some((n) => n.textContent === want), text, { timeout: 15000 });
  await page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((s) => s.dismiss?.()));
  await page.waitForFunction(() => !document.querySelector('.ui-snackbar'), null, { timeout: 5000 });
  checks++;
}

/** Where the page shown in the crop editor is on screen, the editor scrolled into the middle first. */
async function pageRect(page) {
  await page.evaluate(() => document.querySelector('.layout-editor-frame').scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(50);
  return layout(page, (l) => l.editor.pageRect());
}
const at = (r, fx, fy) => ({ x: r.x + fx * r.width, y: r.y + fy * r.height });

async function mouseDrag(page, from, to, steps = 8) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

/** A one-finger drag with real touch events (Chromium). */
async function touchDrag(page, from, to, steps = 8) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await send('touchStart', [{ x: from.x, y: from.y, id: 1 }]);
  for (let i = 1; i <= steps; i++) {
    await send('touchMove', [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, id: 1 }]);
  }
  await send('touchEnd', []);
  await cdp.detach();
}

const crop = async (page) => (await state(page)).crop;
const segment = (track, label) => `.${track} .ui-segment:has-text("${label}")`;
const stepButton = (label) => `.layout-sides .ui-icon-btn[aria-label="${label}"]`;

async function checkNoSideways(page, what) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 0, `${what}: nothing scrolls sideways (${overflow} px)`);
}

async function themes(page, name) {
  if (QUICK) return;
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Pages per sheet with `n` a sheet: run, the sheets read back against the grid the preview showed. */
async function sheetsFor(page, n, { touch, paper, pages }) {
  await press(page, segment('layout-counts', String(n)), { touch });
  const s = await pollLayout(page, (x) => x.perSheet === n);
  const shown = await layout(page, (l) => l.preview.grid);
  const want = G.grid(n, paper, s.sizes);
  eq(shown, want, `${n} a sheet: the preview's sheet is the one the engine makes`);
  const sheets = Math.ceil(pages / n);
  eq(await page.textContent('.layout-made'), S.sheetsMade(sheets), `${n} a sheet: the count line`);
  const [file] = await runTool(page, { touch });
  eq(file.pageCount, sheets, `${n} a sheet: sheets made`);
  const sizes = await sheetSizes(file.bytes);
  const r = (v) => Math.round(v * 100) / 100;
  eq(sizes, Array(sheets).fill([r(want.width), r(want.height)]), `${n} a sheet: each sheet's size`);
  await backToEditing(page, { touch });
  return file;
}

// ---------------------------------------------------------------------------------------------
// The strings: the app's keys and English, none redefining common.js's or kit.js's

async function testStrings() {
  const xmlPath = join(root, '..', 'pdfer', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  const common = (await import('../site/app/locales/en/common.js')).default;
  const kit = (await import('../site/app/locales/en/kit.js')).default;
  const strings = (await import('../site/app/locales/en/page-layout.js')).default;
  for (const key of Object.keys(strings)) ok(!(key in common) && !(key in kit), `${key} isn't redefined`);
  const keys = Object.keys(strings).filter((k) => k.startsWith('layout_'));
  if (await exists(xmlPath)) {
    const xml = await readFile(xmlPath, 'utf8');
    const app = [...new Set([...xml.matchAll(/<(?:string|plurals) name="(layout_[a-z_]+)"/g)].map((m) => m[1]))];
    eq(keys.sort(), app.sort(), 'every layout_ key of the app, and no other');
  } else {
    console.log('strings.xml not found: the key list is not compared');
  }
  eq(Object.keys(strings).filter((k) => !k.startsWith('layout_')).sort(), ['pdf_layout_crop_action', 'web_layout_pages_field', 'web_pdf_page_layout_action'], 'the two buttons and the pages field');
}

// ---------------------------------------------------------------------------------------------
// By touch at phone size

async function testPhone(page, url, fx) {
  const touch = true;
  await openTool(page, url);
  eq(await page.textContent('.ui-topbar-title'), S.title, 'title');
  eq(await mainButton(page).textContent(), S.save, 'the tool\'s own words without a PDF');
  ok(await mainButton(page).isDisabled(), 'off without a PDF');
  await pick(page, asFile('Report.pdf', fx.report), { touch });
  await chosen(page, 'Report.pdf');
  eq(await page.inputValue('.onepdf-name .ui-field-input'), 'Report_layout', 'the name');
  eq(await mainButton(page).textContent(), S.crop, 'Crop PDF');
  ok(await mainButton(page).isDisabled(), 'off while the box is the whole page');
  eq(await page.getAttribute('.layout-editor-frame', 'aria-label'), S.pageShown(1), 'the editor, for a screen reader');
  eq(await page.textContent('.layout-editor [hidden]'), S.keeps(100, 100), 'what it keeps');
  ok(await page.isDisabled(stepButton('Crop less off the left')) && !(await page.isDisabled(stepButton('Crop more off the left'))), 'a side at the edge can only go in');
  ok(await page.isDisabled('.layout-whole'), 'Whole page off');
  await themes(page, 'crop-phone');

  // A touch away from the handles scrolls the screen, and leaves the box as it is.
  let r = await pageRect(page);
  const scrolled = await page.evaluate(() => window.scrollY);
  await touchDrag(page, at(r, 0.5, 0.6), at(r, 0.5, 0.25));
  await page.waitForTimeout(300);
  ok(await page.evaluate((y) => window.scrollY > y + 30, scrolled), 'a touch on the page away from the handles scrolls');
  eq(await crop(page), G.WHOLE, 'and moves nothing');

  // The top-left corner, then the bottom-right one, dragged by touch.
  r = await pageRect(page);
  await touchDrag(page, at(r, 0, 0), at(r, 0.1, 0.2));
  r = await pageRect(page);
  await touchDrag(page, at(r, 1, 1), at(r, 0.9, 0.8));
  let box = await crop(page);
  near(box.left, 0.1, 0.01, 'left');
  near(box.top, 0.2, 0.01, 'top');
  near(box.right, 0.9, 0.01, 'right');
  near(box.bottom, 0.8, 0.01, 'bottom');
  eq(await page.textContent('.layout-editor [hidden]'), S.keeps(Math.round((box.right - box.left) * 100), Math.round((box.bottom - box.top) * 100)), 'what it keeps now');
  ok(!(await mainButton(page).isDisabled()), 'Crop PDF on once the box crops something');
  ok(!(await page.isDisabled('.layout-whole')), 'Whole page on');

  // A side's bar: only that side moves.
  r = await pageRect(page);
  await touchDrag(page, at(r, (box.left + box.right) / 2, box.top), at(r, (box.left + box.right) / 2 + 0.2, box.top + 0.05));
  const was = box;
  box = await crop(page);
  near(box.top, was.top + 0.05, 0.01, 'the top bar moves the top');
  eq([box.left, box.right, box.bottom], [was.left, was.right, was.bottom], 'and nothing else');

  // The strip chooses the page shown, not the pages cropped; the turned page shows landscape.
  await press(page, '.layout-strip .redact-strip-page[data-index="1"]', { touch });
  eq(await page.getAttribute('.layout-editor-frame', 'aria-label'), S.pageShown(2), 'page 2 shown');
  // The page before keeps its shape until page 2 is drawn, then the frame takes page 2's.
  for (let i = 0; (await layout(page, (l) => l.editor.pictureOf)) !== 1; i++) {
    ok(i < 200, 'page 2 drawn');
    await page.waitForTimeout(50);
  }
  const frame = await page.locator('.layout-editor-frame').boundingBox();
  ok(frame.width > frame.height, 'the turned page shows landscape');
  eq(await crop(page), box, 'the box stays');

  // Every page cropped, the turned one where it shows.
  const [file] = await runTool(page, { touch });
  eq(file.name, 'Report_layout.pdf', 'file name');
  eq(file.pageCount, 4, 'pages');
  const boxes = await cropBoxes(file.bytes);
  [0, 90, 0, 0].forEach((rotation, i) => nearBox(boxes[i], expectedBox(box, rotation), 0.01, `page ${i + 1}'s crop box`));
  await backToEditing(page, { touch });

  // Back to editing: the choices are as they were.
  let s = await state(page);
  eq([s.mode, s.crop, s.pageShown], ['crop', box, 1], 'the choices kept after the result');
  eq(await mainButton(page).textContent(), S.crop, 'still Crop PDF');

  // Pages per sheet: Save PDF, always on; 4 a sheet read back.
  await press(page, segment('layout-modes', 'Pages per sheet'), { touch });
  eq(await mainButton(page).textContent(), S.save, 'Save PDF');
  ok(!(await mainButton(page).isDisabled()), 'Save PDF on');
  eq(await page.getAttribute(segment('layout-counts', '4'), 'aria-label'), S.perSheet(4), '"4" is heard as "4 pages per sheet"');
  await page.waitForSelector('.layout-slot.has-picture');
  await themes(page, 'sheets-phone');
  await sheetsFor(page, 4, { touch, paper: 'A4', pages: 4 });
  eq((await state(page)).perSheet, 4, '4 a sheet kept after the result');

  // Another PDF starts with the first choices: nothing of this one's leaks into it. A one-page
  // US Letter PDF: no strip, no Pages to crop; the paper follows its page until one is tapped.
  await pick(page, asFile('Letter.pdf', fx.letter), { touch, another: true });
  await chosen(page, 'Letter.pdf');
  s = await state(page);
  eq([s.mode, s.crop, s.pageShown, s.somePages, s.pagesText, s.perSheet, s.paper, s.border],
    ['crop', G.WHOLE, 0, false, '', 2, null, false], 'the next PDF starts with the first choices');
  eq(await page.inputValue('.onepdf-name .ui-field-input'), 'Letter_layout', 'its own name');
  eq(await mainButton(page).textContent(), S.crop, 'Crop PDF again');
  ok(await mainButton(page).isDisabled(), 'and off');
  ok(!(await page.$('.layout-strip')) && !(await page.$('.layout-pages')), 'one page: no strip, no Pages to crop');
  await press(page, segment('layout-modes', 'Pages per sheet'), { touch });
  eq(await page.getAttribute(segment('layout-papers', 'US Letter'), 'aria-checked'), 'true', 'US Letter, as the first page');
  await sheetsFor(page, 2, { touch, paper: 'LETTER', pages: 1 });
  await press(page, segment('layout-papers', 'A4'), { touch });
  eq((await state(page)).paper, 'A4', 'A4 tapped');
  await sheetsFor(page, 2, { touch, paper: 'A4', pages: 1 });
}

// ---------------------------------------------------------------------------------------------
// By mouse and keys at desktop size

async function testDesktop(page, url, fx) {
  const touch = false;
  await openTool(page, url);
  await pick(page, asFile('Report.pdf', fx.report), { touch });
  await chosen(page, 'Report.pdf');

  // The step buttons by keyboard: each press a step; at its limit a button keeps the focus.
  await page.focus(stepButton('Crop more off the left'));
  for (let i = 0; i < 5; i++) await page.keyboard.press('Space');
  near((await crop(page)).left, 0.05, 1e-6, 'five steps in');
  ok(!(await mainButton(page).isDisabled()), 'Crop PDF on');
  await page.focus(stepButton('Crop less off the left'));
  for (let i = 0; i < 10 && (await crop(page)).left > 0; i++) await page.keyboard.press('Enter');
  eq((await crop(page)).left, 0, 'back at the edge');
  eq(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Crop less off the left', 'the focus stays on the button that reached its limit');
  eq(await page.getAttribute(stepButton('Crop less off the left'), 'aria-disabled'), 'true', 'which is marked off');
  await page.keyboard.press('Space');
  eq((await crop(page)).left, 0, 'pressing it again does nothing');
  await page.keyboard.press('Tab');
  eq(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Crop more off the left', 'Tab goes on');
  ok(await page.isDisabled(stepButton('Crop less off the left')), 'and the button left behind is off');
  ok(await mainButton(page).isDisabled(), 'Crop PDF off at the whole page again');

  // The sides dragged with the mouse; Whole page puts it back and keeps the focus.
  let r = await pageRect(page);
  await mouseDrag(page, at(r, 0, 0.5), at(r, 0.25, 0.5));
  r = await pageRect(page);
  await mouseDrag(page, at(r, 1, 0.5), at(r, 0.75, 0.5));
  let box = await crop(page);
  near(box.left, 0.25, 0.01, 'left side dragged');
  near(box.right, 0.75, 0.01, 'right side dragged');
  eq([box.top, box.bottom], [0, 1], 'top and bottom stay');
  await page.focus('.layout-whole');
  await page.keyboard.press('Enter');
  eq(await crop(page), G.WHOLE, 'Whole page');
  eq(await page.evaluate(() => document.activeElement?.classList.contains('layout-whole')), true, 'the focus stays on Whole page');
  ok(await mainButton(page).isDisabled(), 'Crop PDF off');
  r = await pageRect(page);
  await mouseDrag(page, at(r, 1, 1), at(r, 0.6, 0.7));
  box = await crop(page);

  // Page 3 shown by the strip's arrow keys; Some pages by the track's: the field starts with it.
  await page.focus('.layout-strip .redact-strip-page[aria-checked="true"]');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  eq((await state(page)).pageShown, 2, 'page 3 shown');
  eq(await page.evaluate(() => document.activeElement?.dataset.index), '2', 'the focus with it');
  await page.focus(segment('layout-some', 'All pages'));
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.layout-pages-field:visible');
  eq(await page.inputValue('.layout-pages-field .ui-field-input'), '3', 'Some pages starts with the page shown');
  await page.fill('.layout-pages-field .ui-field-input', '');
  ok(await mainButton(page).isDisabled(), 'off with no pages typed');
  await page.fill('.layout-pages-field .ui-field-input', '9');
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch });
  await snack(page, S.range(4));
  ok(!(await page.$('.ui-result')), 'nothing made');
  await page.fill('.layout-pages-field .ui-field-input', '4,2');
  const [file] = await runTool(page, { touch });
  const boxes = await cropBoxes(file.bytes);
  eq([boxes[0], boxes[2]], [null, null], 'pages 1 and 3 untouched');
  nearBox(boxes[1], expectedBox(box, 90), 0.01, 'page 2 (turned) cropped where it shows');
  nearBox(boxes[3], expectedBox(box, 0), 0.01, 'page 4 cropped');
  await backToEditing(page, { touch });
  eq(await page.evaluate(() => document.activeElement?.closest('.ui-bottombar') != null), true, 'back on the button');

  // Some pages back to All: every page.
  await press(page, segment('layout-some', 'All pages'), { touch });
  const [all] = await runTool(page, { touch });
  ok((await cropBoxes(all.bytes)).every(Boolean), 'All pages: every page cropped');
  await backToEditing(page, { touch });

  // Pages per sheet: 2, 6 and 9 read back (4 at phone size); the border's lines on the sheet.
  await press(page, segment('layout-modes', 'Pages per sheet'), { touch });
  await sheetsFor(page, 2, { touch, paper: 'A4', pages: 4 });
  await sheetsFor(page, 6, { touch, paper: 'A4', pages: 4 });
  await press(page, '.layout-border .ui-switch-row', { touch });
  ok(await page.evaluate(() => document.querySelector('.layout-sheet').classList.contains('has-border')), 'the preview shows the border');
  const bordered = await sheetsFor(page, 9, { touch, paper: 'A4', pages: 4 });
  eq(await strokes(page, bordered.bytes), [4], 'a line round each of the four pages');
  await press(page, '.layout-border .ui-switch-row', { touch });
  const plain = await sheetsFor(page, 9, { touch, paper: 'A4', pages: 4 });
  eq(await strokes(page, plain.bytes), [0], 'no lines without the border');
  await themes(page, 'sheets-desktop');

  // Back to Crop: its words and its box, as left.
  await press(page, segment('layout-modes', 'Crop'), { touch });
  eq(await mainButton(page).textContent(), S.crop, 'Crop PDF again');
  eq((await state(page)).crop, box, 'the box kept across the modes');
  await themes(page, 'crop-desktop');

  // A PDF with a password: asked for; the PDF made has none.
  await pick(page, asFile('Locked.pdf', fx.locked.bytes), { touch, another: true });
  await page.waitForSelector('dialog[open] input[type="password"]');
  await page.fill('dialog[open] input[type="password"]', fx.locked.password);
  await press(page, 'dialog[open] .ui-btn:has-text("Open PDF")', { touch });
  await chosen(page, 'Locked.pdf');
  await page.click(stepButton('Crop more off the top'));
  const [unlocked] = await runTool(page, { touch });
  ok(unlocked.passwordRemoved, 'told the password went');
  eq(await page.textContent('.ui-result-note'), S.noPassword, 'says the new PDF has no password');
  const out = await PDFDocument.load(unlocked.bytes, { updateMetadata: false });
  ok(!out.isEncrypted, 'saved without a password');
  nearBox((await cropBoxes(unlocked.bytes))[0], expectedBox(G.cropShare(0, 0.01, 1, 1)), 0.01, 'its page cropped');
}

/** How many lines each sheet strokes, by pdf.js's reading of it. */
async function strokes(page, bytes) {
  return page.evaluate(async (b64) => {
    const { openPdfJs, pdfjsLib } = await import(new URL('js/lib/pdfjs.js', location.href).href);
    const doc = await openPdfJs(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const list = await (await doc.getPage(i)).getOperatorList();
      const { OPS } = pdfjsLib;
      const stroking = (op) => op === OPS.stroke || op === OPS.closeStroke;
      // pdf.js 6 folds the painting into constructPath, its first argument.
      out.push(list.fnArray.filter((op, k) => stroking(op) || (op === OPS.constructPath && stroking(list.argsArray[k]?.[0]))).length);
    }
    await doc.loadingTask.destroy();
    return out;
  }, Buffer.from(bytes).toString('base64'));
}

// ---------------------------------------------------------------------------------------------
// 320 px

async function testNarrow(page, url, fx) {
  await openTool(page, url);
  await pick(page, asFile('Report.pdf', fx.report), { touch: true });
  await chosen(page, 'Report.pdf');
  await checkNoSideways(page, 'Crop at 320 px');
  const frame = await page.locator('.layout-editor-frame').boundingBox();
  ok(frame.width <= 320 - 32 + 0.5, `the page fits (${frame.width} px)`);
  await press(page, segment('layout-modes', 'Pages per sheet'), { touch: true });
  await page.waitForSelector('.layout-slot');
  await checkNoSideways(page, 'Pages per sheet at 320 px');
  if (!QUICK) await page.screenshot({ path: join(shots, 'sheets-320.png'), fullPage: true });
}

// ---------------------------------------------------------------------------------------------
// The same, shorter, in Firefox and WebKit (a mouse: Playwright's touch here is taps only)

async function testOtherBrowser(page, url, fx, browser) {
  await openTool(page, url);
  await pick(page, asFile('Report.pdf', fx.report), { touch: false });
  await chosen(page, 'Report.pdf');
  const r = await pageRect(page);
  await mouseDrag(page, at(r, 0, 0), at(r, 0.2, 0.1));
  const box = await crop(page);
  near(box.left, 0.2, 0.01, `${browser}: left`);
  near(box.top, 0.1, 0.01, `${browser}: top`);
  const [file] = await runTool(page, { touch: false });
  const boxes = await cropBoxes(file.bytes);
  [0, 90, 0, 0].forEach((rotation, i) => nearBox(boxes[i], expectedBox(box, rotation), 0.01, `${browser}: page ${i + 1}'s crop box`));
  await backToEditing(page, { touch: false });
  await press(page, segment('layout-modes', 'Pages per sheet'), { touch: false });
  await sheetsFor(page, 4, { touch: false, paper: 'A4', pages: 4 });
}

// ---------------------------------------------------------------------------------------------

const fx = await fixtures();
let passed = 0;
const step = async (name, fn) => {
  const t0 = performance.now();
  await fn();
  passed++;
  console.log(`  ok ${name} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
};

await step('strings', () => testStrings());
console.log('Phone (360 px, touch), Chromium');
await withPage(async (page, url) => {
  await step('crop by touch, pages per sheet, the next PDF', () => testPhone(page, url, fx));
}, { viewport: PHONE });
await withPage(async (page, url) => {
  await step('320 px', () => testNarrow(page, url, fx));
}, { viewport: { width: 320, height: 640 } });

console.log('Desktop (1366 px, mouse and keyboard), Chromium');
await withPage(async (page, url) => {
  await step('crop by mouse and keys, some pages, 2, 6 and 9 a sheet, a password', () => testDesktop(page, url, fx));
}, { viewport: DESKTOP, mobile: false });

if (!QUICK) {
  for (const browser of ['firefox', 'webkit']) {
    console.log(`Desktop, ${browser}`);
    await withPage(async (page, url) => {
      await step(`${browser}: crop and 4 a sheet`, () => testOtherBrowser(page, url, fx, browser));
    }, { browser, viewport: DESKTOP, mobile: false });
  }
}

console.log(`page-layout-ui: ${passed} groups, ${checks} checks passed`);
