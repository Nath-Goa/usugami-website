// Read and annotate, the reader (js/tools/reader/: index.js, view.js, select.js, annotate.js,
// open.js, preview.js), driven as a person would: by touch at phone size (Chromium), by mouse and keys
// at desktop size, and the main cases in Firefox and WebKit. A PDF handed over and one picked, the
// page pill's words and what a screen reader hears, Go to page, zoom (double tap, pinch, Ctrl and the
// wheel, keys, the zoom buttons), Find text (found, Next and Previous, nothing found, the cap of 2000,
// from the page showing, the bar of pages searched, Back and Escape closing it), the More menu by
// case, Print cancelled saying nothing, a Word file made into a PDF with its note and Save as PDF, a
// PDF with a password, the file kept while the app is open, Tools, the preview (openPreview) closed
// by Back, and 320 px. Text selected (a long press, a handle dragged onto the next page and held at
// the foot, a mouse drag) and copied (Copy, Ctrl+C, Copy the text of this page), Annotate in the
// reader (Back to reading on its page, what was added drawn, Save PDF, More, discard, the next PDF),
// and a real tool's result opened in the preview.
//
// Run with: node tests/reader-ui.test.mjs   (--quick: Chromium only, no screenshots)
// Screenshots go to .tmp/reader-ui/screens/ to be looked at.
import { readFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { withPage, assert, root, fixture } from './harness.mjs';
import { PDFDocument, StandardFonts, rgb } from '../site/app/vendor/pdf-lib/pdf-lib.esm.min.js';
import { unzipSync } from '../site/app/js/lib/fflate.js';
import { stripJpeg } from '../site/app/js/engine/images/jpeg.js';

const QUICK = process.argv.includes('--quick');
const shots = join(root, '.tmp', 'reader-ui', 'screens');
await mkdir(shots, { recursive: true });
const appAssets = join(root, '..', 'pdfer', 'app', 'src', 'androidTest', 'assets');
const exists = (p) => access(p).then(() => true, () => false);
const started = Date.now();

// A phone's window under its browser's bars: the pages area well clear of the half-page line.
const PHONE = { width: 412, height: 860 };
const DESKTOP = { width: 1366, height: 900 };

// The English the screen should show (strings.xml).
const S = {
  findText: 'Find text',
  more: 'More',
  close: 'Close search',
  previous: 'Previous match',
  next: 'Next match',
  goToPage: 'Go to page',
  go: 'Go',
  field: (n) => `Page number, 1 to ${n}`,
  none: "Nothing found. Text in scans and pictures can't be searched.",
  capped: 'Showing the first 2000 matches. Try a longer phrase.',
  converting: 'Making a PDF of this file to show it…',
  note: (name) => `This is ${name} as Usugami lays it out as a PDF. It may look different in the app that made it.`,
  saveAsPdf: 'Save as PDF',
  tools: 'Tools',
  openElsewhere: 'Open with another app',
  share: 'Share',
  print: 'Print',
  cantOpen: (name) => `Usugami can't open ${name}. It opens PDF, Word, Excel, PowerPoint and EPUB files.`,
  opening: 'Opening…',
  ready: 'Your PDF is ready',
  wrongPassword: "That password didn't open the PDF.",
  pick: 'Choose a file',
};

// ---------------------------------------------------------------------------------------------
// Fixtures, made with pdf-lib: each page says "PAGE n" and "the quick brown fox jumps".

async function makePdf(count, { landscapeAt = [2], words = (i) => 'the quick brown fox jumps' } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < count; i++) {
    const page = doc.addPage(landscapeAt.includes(i) ? [842, 595] : [595, 842]);
    page.drawRectangle({ x: 40, y: 40, width: page.getWidth() - 80, height: 100, color: rgb(0.85, 0.88, 1) });
    page.drawText(`PAGE ${i + 1}`, { x: 60, y: page.getHeight() - 120, size: 48, font });
    page.drawText(words(i), { x: 60, y: page.getHeight() - 200, size: 18, font });
  }
  return doc.save();
}

/** A PDF with 2100 matches of "ab": 3 pages of 35 lines of 20. */
async function makeCapped() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 3; p++) {
    const page = doc.addPage([595, 842]);
    for (let line = 0; line < 35; line++) page.drawText(Array(20).fill('ab').join(' '), { x: 30, y: 800 - line * 22, size: 14, font });
  }
  return doc.save();
}

async function fixtures() {
  const report = await makePdf(12);
  const long = await makePdf(80, { landscapeAt: [] });
  const capped = await makeCapped();
  let locked;
  const protectedPath = join(appAssets, 'protected.pdf');
  if (await exists(protectedPath)) {
    locked = { bytes: new Uint8Array(await readFile(protectedPath)), password: 'test123' };
  } else {
    const doc = await PDFDocument.load(await makePdf(3, { landscapeAt: [] }));
    await doc.encrypt({ userPassword: 'test123', ownerPassword: 'owner123' });
    locked = { bytes: await doc.save(), password: 'test123' };
  }
  const docx = new Uint8Array(await fixture('docx/report.docx'));
  // A page with no text: only a picture of a page (a rectangle here), as a scan is.
  const scanDoc = await PDFDocument.create();
  scanDoc.addPage([595, 842]).drawRectangle({ x: 60, y: 300, width: 400, height: 400, color: rgb(0.2, 0.2, 0.2) });
  const scan = await scanDoc.save();
  return { report, long, capped, locked, docx, scan };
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

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Opens the app at Home (once), then hands `name` to the reader as Home and Recent files will. */
async function handOver(page, url, name, bytes, type = 'application/pdf') {
  if (!page.url().includes('/app/')) {
    await page.goto(url + 'app/#/');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  }
  await page.evaluate(async ({ name, b64, type }) => {
    const { navigate } = await import(new URL('js/core/router.js', location.href).href);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await navigate('/');
    await navigate('/tool/reader', { files: [{ name, type, size: bytes.length, lastModified: 0, bytes }] });
  }, { name, b64: Buffer.from(bytes).toString('base64'), type });
}

/** Waits for the pages to show, their first picture drawn, and the screen to be in place (it slides in). */
async function pagesShown(page) {
  await page.waitForSelector('.reader .reader-page canvas.reader-picture', { timeout: 30000 });
  await page.waitForFunction(() => Math.abs(document.querySelector('.reader-area')?.getBoundingClientRect().left ?? 1) < 0.5);
}

const state = (page) => page.evaluate(() => document.querySelector('.reader')?.readerView?.debug());
const pill = (page) => page.evaluate(() => {
  const p = document.querySelector('.reader-pill');
  return p ? { text: p.textContent, spoken: p.getAttribute('aria-label') } : null;
});
const title = (page) => page.evaluate(() => document.querySelector('.reader-bar .ui-topbar-title')?.textContent ?? null);

/** Waits for a snackbar saying `text` and puts it away, so the next one shows at once. */
async function snack(page, text) {
  await page.waitForFunction((t) => [...document.querySelectorAll('.ui-snackbar.is-shown .ui-snackbar-text')].some((n) => n.textContent === t), text, { timeout: 30000 });
  await page.evaluate((t) => {
    for (const n of document.querySelectorAll('.ui-snackbar')) if (n.querySelector('.ui-snackbar-text')?.textContent === t) n.dismiss();
  }, text);
  checks++;
}
const dismissSnacks = (page) => page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()));

/** A tap on a phone, a click with the mouse on a computer. */
async function press(page, selector, { touch }) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  if (touch) await target.tap(); else await target.click();
}

/** The More menu's items, then the menu closed. */
async function menuItems(page, { touch }) {
  await press(page, `.reader-bar .ui-icon-btn[aria-label="${S.more}"]`, { touch });
  await page.waitForSelector('.ui-menu .ui-menu-item');
  const items = await page.evaluate(() => [...document.querySelectorAll('.ui-menu .ui-menu-item')].map((b) => b.textContent.trim()));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.ui-menu', { state: 'detached' });
  return items;
}

/** What the More menu should list for a PDF opened as it is, as this browser can share and print. */
async function plainMenu(page) {
  const [canShare, canPrint] = await page.evaluate(async () => {
    const out = await import(new URL('js/core/output.js', location.href).href);
    const print = await import(new URL('js/core/print.js', location.href).href);
    return [out.canShareFiles([{ name: 'a.pdf', bytes: new Uint8Array(4), type: 'application/pdf' }]), print.canPrint()];
  });
  return [...(canShare ? [S.share] : []), ...(canPrint ? [S.print] : []), S.tools, S.goToPage, S.openElsewhere];
}

async function openFind(page, { touch }) {
  await press(page, `.reader-bar .ui-icon-btn[aria-label="${S.findText}"]`, { touch });
  await page.waitForSelector('.reader-findbar .reader-find-field input');
}

/** Types `query` into Find text's field and searches; waits for the search to end. */
async function search(page, query) {
  await page.fill('.reader-findbar .reader-find-field input', query);
  await page.press('.reader-findbar .reader-find-field input', 'Enter');
  await page.waitForFunction(() => {
    const s = document.querySelector('.reader')?.readerView?.debug();
    return s && !s.found.searching;
  }, null, { timeout: 30000 });
}
const findCount = (page) => page.evaluate(() => {
  const c = document.querySelector('.reader-find-count');
  return c && !c.hidden ? { text: c.firstChild.textContent, spoken: c.lastChild.textContent } : null;
});

async function goToPage(page, n, { touch }) {
  await press(page, '.reader-pill', { touch });
  await page.waitForSelector('dialog[open] .ui-field-input');
  const go = 'dialog[open] .ui-dialog-actions .ui-btn:last-child';
  ok(await page.evaluate(() => document.activeElement?.matches('dialog[open] .ui-field-input')), 'Go to page: the field has the focus');
  ok(await page.$eval(go, (b) => b.disabled), 'Go is off while the field is empty');
  await page.fill('dialog[open] .ui-field-input', String(n));
  await page.click(go);
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.waitForTimeout(100);
}

async function shot(page, name) {
  if (!QUICK) await page.screenshot({ path: join(shots, name + '.png') });
}

// ---------------------------------------------------------------------------------------------
// The tests

async function testPhone(page, url, fx) {
  const touch = true;
  await handOver(page, url, 'Report.pdf', fx.report);
  await pagesShown(page);
  eq(await title(page), 'Report.pdf', 'the bar says the file\'s name');
  eq(await pill(page), { text: '1 of 12', spoken: 'Page 1 of 12' }, 'the pill');
  eq(await page.evaluate(() => document.querySelector('.reader-bar').classList.contains('ui-topbar--line')), true, 'the hairline always');
  eq(await page.evaluate(() => [...document.querySelectorAll('.reader-bar .ui-topbar-actions .ui-icon-btn')].map((b) => b.getAttribute('aria-label'))),
    [S.findText, 'Annotate', S.more], 'Find text, Annotate and More');
  // Only the pages near the view are in the page.
  const inPage = await page.evaluate(() => document.querySelectorAll('.reader-page').length);
  ok(inPage >= 2 && inPage < 12, `only the pages near the view are made (${inPage})`);
  // Pages are as wide as the screen less 8 px each side, 8 px apart, 8 px above the first.
  const geo = await page.evaluate(() => {
    const [a, b] = [...document.querySelectorAll('.reader-page')].sort((x, y) => x.offsetTop - y.offsetTop);
    const area = document.querySelector('.reader-scroll').getBoundingClientRect();
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return { left: ra.left - area.left, right: area.right - ra.right, top: ra.top - area.top, gap: rb.top - ra.bottom };
  });
  ok(Math.abs(geo.left - 8) < 0.6 && Math.abs(geo.right - 8) < 0.6 && Math.abs(geo.top - 8) < 0.6 && Math.abs(geo.gap - 8) < 0.6, `the page's margins: ${JSON.stringify(geo)}`);
  await shot(page, 'phone-open');

  // The menu for a PDF opened as it is.
  eq(await menuItems(page, { touch }), await plainMenu(page), 'More for a PDF');

  // Go to page: digits only, Go on only for a page of the PDF.
  await press(page, '.reader-pill', { touch });
  await page.waitForSelector('dialog[open] .ui-field-input');
  eq(await page.$eval('dialog[open] .ui-field-label', (l) => l.textContent), S.field(12), 'the field\'s label');
  const go = 'dialog[open] .ui-dialog-actions .ui-btn:last-child';
  eq(await page.$eval(go, (b) => b.textContent), S.go, 'Go');
  await page.fill('dialog[open] .ui-field-input', '13');
  ok(await page.$eval(go, (b) => b.disabled), 'Go is off for 13 of 12');
  await page.fill('dialog[open] .ui-field-input', '0');
  ok(await page.$eval(go, (b) => b.disabled), 'Go is off for 0');
  await page.fill('dialog[open] .ui-field-input', 'x5');
  eq(await page.inputValue('dialog[open] .ui-field-input'), '5', 'digits only');
  await page.press('dialog[open] .ui-field-input', 'Enter');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.waitForTimeout(100);
  eq(await pill(page), { text: '5 of 12', spoken: 'Page 5 of 12' }, 'went to page 5');
  eq((await state(page)).page, 4, 'page 5 shows');
  // The last page can't come to the top: the pill still says it.
  await goToPage(page, 12, { touch });
  eq((await pill(page)).text, '12 of 12', 'went to the last page');

  // Zoom: a double tap zooms to 2.5 about the spot, another back to the screen's width.
  await goToPage(page, 2, { touch });
  const area = await page.$eval('.reader-scroll', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.touchscreen.tap(area.x + 100, area.y + 200);
  await page.waitForTimeout(80);
  await page.touchscreen.tap(area.x + 100, area.y + 200);
  await page.waitForFunction(() => Math.abs(document.querySelector('.reader').readerView.debug().zoom - 2.5) < 0.001, null, { timeout: 5000 });
  checks++;
  // The sharp part of the page showing, drawn once the pages stop.
  await page.waitForSelector('.reader-page canvas.reader-tile', { timeout: 15000 });
  checks++;
  // Each page's edge stays 1 px on the screen at any zoom.
  const edge = await page.$eval('.reader-page', (p) => parseFloat(getComputedStyle(p, '::before').top));
  ok(Math.abs(edge * 2.5 + 1) < 0.05, `the edge at 2.5: ${edge} px outside the page before the zoom`);
  await shot(page, 'phone-zoomed');
  await page.touchscreen.tap(area.x + 100, area.y + 200);
  await page.waitForTimeout(80);
  await page.touchscreen.tap(area.x + 100, area.y + 200);
  await page.waitForFunction(() => document.querySelector('.reader').readerView.debug().zoom === 1, null, { timeout: 5000 });
  checks++;

  // Two fingers zoom out; several pages then show: "1-3 of 12".
  await goToPage(page, 1, { touch });
  const cdp = await page.context().newCDPSession(page);
  const cx = area.x + area.w / 2;
  const cy = area.y + area.h / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 150, y: cy, id: 1 }, { x: cx + 150, y: cy, id: 2 }] });
  for (let k = 1; k <= 6; k++) {
    const d = 150 - k * 20;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(200);
  const pinched = await state(page);
  ok(pinched.zoom === 0.5, `pinched to the least zoom: ${pinched.zoom}`);
  const several = await pill(page);
  ok(/^1-\d+ of 12$/.test(several.text) && /^Pages 1 to \d+ of 12$/.test(several.spoken), `several pages: ${JSON.stringify(several)}`);
  // Zoomed out, the pages are centred.
  const centred = await page.evaluate(() => {
    const area = document.querySelector('.reader-scroll').getBoundingClientRect();
    const p = [...document.querySelectorAll('.reader-page')].find((e) => e.getBoundingClientRect().top >= area.top);
    const r = p.getBoundingClientRect();
    return Math.abs((r.left - area.left) - (area.right - r.right));
  });
  ok(centred < 1, `centred zoomed out (${centred})`);
  await shot(page, 'phone-zoomed-out');
  await page.touchscreen.tap(cx, cy);
  await page.waitForTimeout(80);
  await page.touchscreen.tap(cx, cy);
  await page.waitForFunction(() => document.querySelector('.reader').readerView.debug().zoom === 1, null, { timeout: 5000 });

  // Find text: from the page showing.
  await goToPage(page, 5, { touch });
  await openFind(page, { touch });
  ok(await page.evaluate(() => document.activeElement?.matches('.reader-find-field input')), 'the field takes the focus');
  eq(await page.$eval('.reader-find-field input', (i) => i.placeholder), 'Find in this file', 'the placeholder');
  eq(await findCount(page), null, 'no count before a search');
  await search(page, 'fox');
  eq(await findCount(page), { text: '5 of 12', spoken: 'Match 5 of 12' }, 'the match on the page showing first');
  eq(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true, 'a touch screen');
  ok(await page.evaluate(() => document.activeElement?.matches('.reader-find-field input')) === false, 'the keyboard closes on a touch screen');
  eq(await page.evaluate(() => document.querySelectorAll('.reader-match.is-current').length), 1, 'the match marked');
  ok(await page.evaluate(() => document.querySelectorAll('.reader-match').length) >= 2, 'the other matches drawn');
  await shot(page, 'phone-find');
  await press(page, `.reader-findbar .ui-icon-btn[aria-label="${S.next}"]`, { touch });
  eq((await findCount(page)).text, '6 of 12', 'Next');
  await page.waitForTimeout(100);
  eq((await state(page)).page, 5, 'the pages follow the match');
  await press(page, `.reader-findbar .ui-icon-btn[aria-label="${S.previous}"]`, { touch });
  await press(page, `.reader-findbar .ui-icon-btn[aria-label="${S.previous}"]`, { touch });
  eq((await findCount(page)).text, '4 of 12', 'Previous');
  // Nothing found.
  await search(page, 'zebra');
  await snack(page, S.none);
  eq(await findCount(page), null, 'no count');
  // Back closes the search, not the reader.
  await page.goBack();
  await page.waitForSelector('.reader-findbar', { state: 'detached' });
  ok(await page.evaluate(() => location.hash) === '#/tool/reader', 'still in the reader');
  eq(await page.evaluate(() => document.querySelectorAll('.reader-match').length), 0, 'the matches went');
  ok(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')) === S.findText, 'the focus back on Find text');
  // The arrow closes it too.
  await openFind(page, { touch });
  await search(page, 'fox');
  await press(page, `.reader-findbar .ui-icon-btn[aria-label="${S.close}"]`, { touch });
  await page.waitForSelector('.reader-findbar', { state: 'detached' });
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => location.hash), '#/tool/reader', 'still in the reader after the arrow');

  // Kept while the app is open: Home, then the reader's address, shows it again at its page.
  await goToPage(page, 7, { touch });
  await page.evaluate(() => { location.hash = '#/'; });
  await page.waitForSelector('#app .screen[data-route="home"]:not([aria-busy])');
  await page.evaluate(() => { location.hash = '#/tool/reader'; });
  await pagesShown(page);
  await page.waitForTimeout(150);
  eq(await title(page), 'Report.pdf', 'the file kept');
  eq((await pill(page)).text, '7 of 12', 'at its page');

  // Tools: Choose a tool, with the PDF in it.
  await press(page, `.reader-bar .ui-icon-btn[aria-label="${S.more}"]`, { touch });
  await page.click(`.ui-menu .ui-menu-item:has-text("${S.tools}")`);
  await page.waitForSelector('#app .screen[data-route="choose"]:not([aria-busy]) .choose-files');
  ok((await page.textContent('.choose-files')).includes('Report.pdf'), 'Choose a tool lists the PDF');
}

async function testCapped(page, url, fx, { touch }) {
  await handOver(page, url, 'Many.pdf', fx.capped);
  await pagesShown(page);
  await openFind(page, { touch });
  await search(page, 'ab');
  await snack(page, S.capped);
  eq(await findCount(page), { text: '1 of 2000', spoken: 'Match 1 of 2000' }, 'the first 2000 kept');
}

async function testWord(page, url, fx, { touch }) {
  // Use the choice saved by Documents to PDF, even though the reader opens no options.
  await page.evaluate(async () => (await import('./js/core/settings.js')).setSetting('office.compressPictures', false));
  await handOver(page, url, 'report.docx', fx.docx, DOCX);
  await page.waitForSelector(`dialog[open] .ui-dialog-title:has-text("${S.converting}")`, { timeout: 15000 });
  checks++;
  await pagesShown(page);
  eq(await title(page), 'report.docx', 'the bar says the document\'s name');
  eq(await page.textContent('.reader-note-text'), S.note('report.docx'), 'the note');
  eq(await page.textContent('.reader-note .reader-note-save'), S.saveAsPdf, 'the note\'s Save as PDF');
  eq(await menuItems(page, { touch }), [S.saveAsPdf, S.tools, S.goToPage], 'More for a document shown as a PDF');
  await shot(page, (touch ? 'phone' : 'desktop') + '-word');
  // Save as PDF: a result named after the document; Back to editing returns to the reader.
  await press(page, '.reader-note .reader-note-save', { touch });
  await page.waitForSelector(`text=${S.ready}`);
  const jpeg = stripJpeg(unzipSync(fx.docx)['word/media/image1.jpg']);
  const original = await page.$eval('.ui-result', async (result, encoded) => {
    const { PDFDocument } = await import('./js/lib/pdf-lib.js');
    const pdf = await PDFDocument.load(result.files[0].bytes);
    const expected = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    return pdf.context.enumerateIndirectObjects().some(([, stream]) =>
      stream.contents?.length === expected.length && expected.every((b, i) => b === stream.contents[i]));
  }, Buffer.from(jpeg).toString('base64'));
  ok(original, 'Save as PDF keeps the original JPEG when document compression is off');
  await page.evaluate(async () => (await import('./js/core/settings.js')).setSetting('office.compressPictures', undefined));
  ok((await page.textContent('#app .screen')).includes('report.pdf'), 'the result is report.pdf');
  await page.goBack();
  await page.waitForSelector('.reader .reader-note');
  ok(await page.evaluate(() => location.hash) === '#/tool/reader', 'back in the reader');
  await pagesShown(page);
}

async function testPassword(page, url, fx, { touch }) {
  await handOver(page, url, 'protected.pdf', fx.locked.bytes);
  await page.waitForSelector('dialog[open] input[type="password"]');
  await page.fill('dialog[open] input[type="password"]', 'nope');
  await page.press('dialog[open] input[type="password"]', 'Enter');
  await page.waitForSelector(`dialog[open] .ui-field-support:has-text("${S.wrongPassword}")`);
  checks++;
  await page.fill('dialog[open] input[type="password"]', fx.locked.password);
  await page.press('dialog[open] input[type="password"]', 'Enter');
  await pagesShown(page);
  eq(await title(page), 'protected.pdf', 'opened with its password');
  // Cancel leaves the reader.
  await handOver(page, url, 'protected.pdf', fx.locked.bytes);
  await page.waitForSelector('dialog[open] input[type="password"]');
  await press(page, 'dialog[open] .ui-dialog-actions .ui-btn:first-child', { touch });
  await page.waitForSelector('#app .screen[data-route="home"]:not([aria-busy])');
  checks++;
}

async function testPreview(page, url, fx) {
  await handOver(page, url, 'Report.pdf', fx.report);
  await pagesShown(page);
  await page.evaluate(async (b64) => {
    const { openPreview } = await import(new URL('js/tools/reader/preview.js', location.href).href);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    window.previewClosed = false;
    openPreview({ name: 'Report_split.pdf', bytes, type: 'application/pdf' }).closed.then(() => { window.previewClosed = true; });
  }, Buffer.from(fx.report).toString('base64'));
  await page.waitForSelector('dialog.reader-preview[open] .reader-page canvas.reader-picture', { timeout: 30000 });
  eq(await page.textContent('dialog.reader-preview .reader-bar .ui-topbar-title'), 'Report_split.pdf', 'the preview\'s bar');
  eq(await page.evaluate(() => document.querySelectorAll('dialog.reader-preview .reader-bar .ui-topbar-actions .ui-icon-btn').length), 2, 'Find text and More, no Annotate');
  await page.click(`dialog.reader-preview .ui-icon-btn[aria-label="${S.more}"]`);
  await page.waitForSelector('dialog.reader-preview .ui-menu .ui-menu-item');
  eq(await page.evaluate(() => [...document.querySelectorAll('.ui-menu .ui-menu-item')].map((b) => b.textContent.trim())), [S.goToPage, S.openElsewhere], 'More in a preview');
  await page.keyboard.press('Escape');
  // Find text in the preview; Back closes the search first, then the preview.
  await page.click(`dialog.reader-preview .ui-icon-btn[aria-label="${S.findText}"]`);
  await search(page, 'fox');
  await page.goBack();
  await page.waitForSelector('dialog.reader-preview .reader-findbar', { state: 'detached' });
  ok(await page.$('dialog.reader-preview[open]') !== null, 'Back closed the search, not the preview');
  await page.goBack();
  await page.waitForFunction(() => window.previewClosed === true);
  ok(await page.$('dialog.reader-preview') === null, 'Back closed the preview');
  eq(await page.evaluate(() => location.hash), '#/tool/reader', 'the screen under it stays');
  eq(await title(page), 'Report.pdf', 'the reader under it as it was');
}

async function testNarrow(page, url, fx) {
  await handOver(page, url, 'A file with a rather long name to fit.pdf', fx.report);
  await pagesShown(page);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  ok(wide <= 320, `no sideways scroll at 320 px (${wide})`);
  await openFind(page, { touch: true });
  await search(page, 'fox');
  const fits = await page.evaluate(() => {
    const bar = document.querySelector('.reader-findbar').getBoundingClientRect();
    return [...document.querySelectorAll('.reader-findbar button, .reader-findbar input, .reader-find-count')]
      .every((e) => { const r = e.getBoundingClientRect(); return r.right <= bar.right + 0.5 && r.left >= bar.left - 0.5; });
  });
  ok(fits, 'Find text\'s bar fits at 320 px');
  await shot(page, 'narrow-find');
}

async function testDesktop(page, url, fx) {
  const touch = false;
  // Opened at its address with nothing: the picker.
  await page.goto(url + 'app/#/tool/reader');
  await page.waitForSelector('html[data-ready="true"]');
  await page.waitForSelector('#app .screen[data-tool="reader"]:not([aria-busy]) .ui-empty');
  ok((await page.textContent('.ui-empty')).includes(S.pick), 'the picker');
  const chooser = page.waitForEvent('filechooser');
  await page.click('.ui-empty');
  await (await chooser).setFiles({ name: 'Report.pdf', mimeType: 'application/pdf', buffer: Buffer.from(fx.report) });
  await pagesShown(page);
  eq(await title(page), 'Report.pdf', 'the PDF picked');
  // Ctrl and the wheel zoom about the pointer.
  const area = await page.$eval('.reader-scroll', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.move(area.x + 300, area.y + 300);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await page.waitForTimeout(100);
  const wheeled = await state(page);
  ok(wheeled.zoom > 1.3, `Ctrl and the wheel zoomed in (${wheeled.zoom})`);
  await page.waitForSelector('.reader-page canvas.reader-tile', { timeout: 15000 });
  checks++;
  // Keys: Ctrl+0 back to the screen's width, Ctrl+= and Ctrl+- by steps.
  await page.focus('.reader-scroll');
  await page.keyboard.press('Control+0');
  eq((await state(page)).zoom, 1, 'Ctrl+0');
  await page.keyboard.press('Control+Equal');
  eq((await state(page)).zoom, 2.5, 'Ctrl+=');
  await page.keyboard.press('Control+Minus');
  eq((await state(page)).zoom, 1, 'Ctrl+-');
  await page.keyboard.press('Control+Minus');
  eq((await state(page)).zoom, 0.5, 'Ctrl+- again');
  // The zoom buttons show for the keyboard.
  await page.keyboard.press('Control+0');
  await page.focus('.reader-zoom .ui-icon-btn[aria-label="Zoom in"]');
  ok(await page.$eval('.reader-zoom', (z) => z.getBoundingClientRect().width > 40), 'Zoom in shows when focused');
  await page.keyboard.press('Enter');
  eq((await state(page)).zoom, 2.5, 'Zoom in');
  // A double click: back to the screen's width.
  await page.mouse.dblclick(area.x + 300, area.y + 300);
  await page.waitForFunction(() => document.querySelector('.reader').readerView.debug().zoom === 1, null, { timeout: 5000 });
  checks++;
  // Ctrl+F opens Find text.
  await page.focus('.reader-scroll');
  await page.keyboard.press('Control+f');
  await page.waitForSelector('.reader-findbar');
  await search(page, 'quick brown');
  eq((await findCount(page)).text, '1 of 12', 'found with the keyboard');
  // With a keyboard the focus stays in the field after Enter, and Escape closes the search.
  ok(await page.evaluate(() => document.activeElement?.matches('.reader-find-field input')), 'the focus stays in the field');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.reader-findbar', { state: 'detached', timeout: 5000 });
  eq(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), S.findText, 'Escape: the focus back on Find text');
  eq(await page.evaluate(() => location.hash), '#/tool/reader', 'Escape: still in the reader');
  // Escape with the focus elsewhere in the search: on Next.
  await page.keyboard.press('Control+f');
  await page.waitForSelector('.reader-findbar');
  await search(page, 'fox');
  await page.focus(`.reader-findbar .ui-icon-btn[aria-label="${S.next}"]`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.reader-findbar', { state: 'detached', timeout: 5000 });
  checks++;
  await shot(page, 'desktop');
  // A file of a kind the reader doesn't open.
  await handOver(page, url, 'notes.txt', Buffer.from('milk, eggs'), 'text/plain');
  await snack(page, S.cantOpen('notes.txt'));
}

/** A long PDF: the bar of pages searched while Find text runs, and Print's Cancel saying nothing. */
async function testLong(page, url, fx) {
  const touch = false;
  await handOver(page, url, 'Long.pdf', fx.long);
  await pagesShown(page);
  await openFind(page, { touch });
  // Every change of the bar of pages searched, from Enter to the end of the search.
  await page.evaluate(() => {
    const bar = document.querySelector('.reader-searching');
    window.searchingSeen = [];
    const note = () => window.searchingSeen.push({ hidden: bar.hidden, now: bar.getAttribute('aria-valuenow') });
    new MutationObserver(note).observe(bar, { attributes: true, attributeFilter: ['hidden', 'aria-valuenow'] });
  });
  await search(page, 'fox');
  eq((await findCount(page)).text, '1 of 80', 'all 80 pages searched');
  const seen = await page.evaluate(() => window.searchingSeen);
  const shownAt = seen.filter((s) => !s.hidden).map((s) => Number(s.now));
  ok(shownAt.length > 0, `the bar shows while the pages are searched: ${JSON.stringify(seen)}`);
  ok(shownAt.every((v) => v >= 0 && v < 100), `the bar's value is the share of pages searched: ${JSON.stringify(shownAt)}`);
  ok(shownAt.some((v) => v > 0), `the bar moves on as the pages are searched: ${JSON.stringify(shownAt)}`);
  ok(await page.$eval('.reader-searching', (b) => b.hidden), 'the bar goes once the search ends');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.reader-findbar', { state: 'detached', timeout: 5000 });

  // Print, then Cancel while the pages are made ready: nothing printed, nothing said.
  ok((await plainMenu(page)).includes(S.print), 'Print offered in Chromium');
  await dismissSnacks(page);
  await page.evaluate(() => { window.printedIt = false; window.print = () => { window.printedIt = true; }; });
  await press(page, `.reader-bar .ui-icon-btn[aria-label="${S.more}"]`, { touch });
  await page.click(`.ui-menu .ui-menu-item:has-text("${S.print}")`);
  await page.waitForSelector('dialog[open] .ui-btn:has-text("Cancel")', { timeout: 10000 });
  await page.click('dialog[open] .ui-btn:has-text("Cancel")');
  await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 10000 });
  await page.waitForTimeout(1000);
  eq(await page.evaluate(() => [...document.querySelectorAll('.ui-snackbar .ui-snackbar-text')].map((n) => n.textContent)), [], 'Print cancelled: no message');
  eq(await page.evaluate(() => window.printedIt), false, 'Print cancelled: nothing printed');
}

async function testOtherBrowser(page, url, fx, browser) {
  const touch = false;
  await handOver(page, url, 'Report.pdf', fx.report);
  await pagesShown(page);
  eq(await pill(page), { text: '1 of 12', spoken: 'Page 1 of 12' }, `${browser}: the pill`);
  await goToPage(page, 4, { touch });
  eq((await pill(page)).text, '4 of 12', `${browser}: Go to page`);
  await openFind(page, { touch });
  await search(page, 'fox');
  eq(await findCount(page), { text: '4 of 12', spoken: 'Match 4 of 12' }, `${browser}: Find text`);
  await page.goBack();
  await page.waitForSelector('.reader-findbar', { state: 'detached' });
  await page.focus('.reader-scroll');
  await page.keyboard.press('Control+Equal');
  eq((await state(page)).zoom, 2.5, `${browser}: zoom by keys`);
  await page.waitForSelector('.reader-page canvas.reader-tile', { timeout: 20000 });
  checks++;
  await page.keyboard.press('Control+0');
  // Text selected with the mouse, and Copy.
  await goToPage(page, 1, { touch });
  const from = await at(page, 0, 91, 194);
  const to = await at(page, 0, 212, 194);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(to[0], to[1], { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('.reader-copy:not([hidden])');
  eq((await selection(page)).start, { page: 0, glyph: 8 }, `${browser}: a mouse drag selects`);
  await page.click('.reader-copy');
  await snack(page, 'Text copied');
  ok(await selection(page) === null, `${browser}: Copy lets go`);
  await testWord(page, url, fx, { touch });
}

// ---------------------------------------------------------------------------------------------
// Text selected and copied, Annotate in the reader, and a result's Open (round three, wave 2)

/** Where page `i`'s point (x, y), in points from its top-left corner, is on the screen. */
const at = (page, i, x, y) => page.evaluate(([i, x, y]) => document.querySelector('.reader').readerView.clientPoint(i, x, y), [i, x, y]);
const selection = async (page) => (await state(page))?.selection ?? null;
// The system's clipboard on Windows gives line breaks back as CR LF.
const clipboard = async (page) => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');

/** A finger held still on (x, y) long enough to be a long press. */
async function longPress(page, cdp, [x, y]) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/**
 * A finger dragged from `from` to `to`, held still there a moment before it lifts (lifted while
 * moving, Chromium flings, and its next tap only stops the fling: no click).
 */
async function touchDrag(page, cdp, from, to, steps = 12) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1], id: 2 }] });
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from[0] + (to[0] - from[0]) * k, y: from[1] + (to[1] - from[1]) * k, id: 2 }] });
  }
  await page.waitForTimeout(150);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to[0], y: to[1], id: 2 }] });
  await page.waitForTimeout(150);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** The centre of handle `k` (0: the start's, 1: the end's) on the screen. */
async function handle(page, k) {
  const box = await page.locator('.reader-handle').nth(k).boundingBox();
  return [box.x + box.width / 2, box.y + box.height / 2];
}

// The report's lines (makePdf): "PAGE n" 48 pt, baseline 120 pt from the top; "the quick brown fox
// jumps" 18 pt, baseline 200 pt down; "quick" from x 90 to 132 (glyphs 8 to 12, after "PAGE1" and "the").
const QUICK_AT = [105, 194];
const PAGE_DIGIT_AT = [220, 104];

async function testSelectPhone(page, url, fx, context) {
  const cdp = await context.newCDPSession(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Tall enough for page 2's first line to show clear of the edge where a handle scrolls the pages.
  await page.setViewportSize({ width: PHONE.width, height: 1000 });
  await handOver(page, url, 'Report.pdf', fx.report);
  await pagesShown(page);
  ok(await page.locator('.reader-actions').isHidden(), 'no action bar while nothing is selected');

  // A long press on a word selects it: its box on the page, a handle at each end, Copy on the bar.
  await longPress(page, cdp, await at(page, 0, ...QUICK_AT));
  await page.waitForSelector('.reader-copy:not([hidden])');
  eq(await selection(page), { start: { page: 0, glyph: 8 }, end: { page: 0, glyph: 12 }, dragging: false }, 'a long press selects "quick"');
  eq(await page.locator('.reader-page[aria-label="Page 1 of 12"] .reader-selected').count(), 1, 'one box, on its line');
  eq(await page.locator('.reader-handle:not([hidden])').count(), 2, 'a handle at each end');
  const copy = await page.locator('.reader-copy').boundingBox();
  ok(Math.abs(copy.width - 96) < 0.6, `Copy is 96 px wide (${copy.width})`);
  eq(await page.locator('.reader-copy').textContent(), 'Copy', 'Copy says so');
  // The handles hang 12 px under the word's ends, 18 px round.
  const word = await at(page, 0, 90, 0);
  const start = await handle(page, 0);
  ok(Math.abs(start[0] - word[0]) < 2, `the start handle under the word's start (${start[0]} vs ${word[0]})`);
  const dot = await page.locator('.reader-handle-dot').first().boundingBox();
  ok(Math.abs(dot.width - 18) < 0.6, 'the handle is 18 px round');

  // The end handle dragged onto page 2's "PAGE 2": the selection runs over two pages.
  const end = await handle(page, 1);
  const glyphEnd = await at(page, 0, 129.5, 194);
  const target = await at(page, 1, ...PAGE_DIGIT_AT);
  await touchDrag(page, cdp, end, [end[0] + target[0] - glyphEnd[0], end[1] + target[1] - glyphEnd[1]]);
  await page.waitForFunction(() => document.querySelector('.reader').readerView.debug().selection?.end.page === 1);
  eq(await selection(page), { start: { page: 0, glyph: 8 }, end: { page: 1, glyph: 4 }, dragging: false }, 'the end handle dragged onto the next page');
  ok(await page.locator('.reader-page[aria-label="Page 2 of 12"] .reader-selected').count() === 1, 'page 2 marked too');

  // Copy: the text as PDF to images or text writes it, the pages' parts a line apart; then let go.
  await page.locator('.reader-copy').tap();
  await snack(page, 'Text copied');
  eq(await clipboard(page), 'quick brown fox jumps\nPAGE 2', 'Copy copies the selection');
  ok(await selection(page) === null && await page.locator('.reader-actions').isHidden(), 'Copy lets go, and the bar goes');
  eq(await page.locator('.reader-selected').count(), 0, 'no box left');

  // A tap elsewhere lets go; a long press on blank paper selects nothing and says nothing.
  await longPress(page, cdp, await at(page, 0, ...QUICK_AT));
  await page.waitForSelector('.reader-copy:not([hidden])');
  await page.touchscreen.tap(...(await at(page, 0, 400, 500)));
  await page.waitForFunction(() => document.querySelector('.reader').readerView.debug().selection === null);
  checks++;
  await longPress(page, cdp, await at(page, 0, 400, 500));
  await page.waitForTimeout(400);
  ok(await selection(page) === null && !(await page.$('.ui-snackbar')), 'blank paper of a page with text: nothing');

  // A page without text says so.
  await handOver(page, url, 'Scan.pdf', fx.scan);
  await pagesShown(page);
  await longPress(page, cdp, await at(page, 0, 200, 300));
  await snack(page, 'This page has no text to select. If it is a scan, PDF to images or text can read it.');
  ok(await selection(page) === null, 'nothing selected');

  // A handle held near the foot of the pages scrolls them, and its end follows onto later pages.
  await page.setViewportSize(PHONE);
  await handOver(page, url, 'Report.pdf', fx.report);
  await pagesShown(page);
  await longPress(page, cdp, await at(page, 0, ...QUICK_AT));
  await page.waitForSelector('.reader-copy:not([hidden])');
  const before = (await state(page)).listTop;
  const foot = await page.evaluate(() => document.querySelector('.reader-area').getBoundingClientRect().bottom);
  const h1 = await handle(page, 1);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: h1[0], y: h1[1], id: 3 }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: h1[0], y: h1[1] + (foot - 10 - h1[1]) * i / 8, id: 3 }] });
  await page.waitForTimeout(1200);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const after = await state(page);
  ok(after.listTop > before + 200, `held at the foot, the pages scroll (${before} → ${after.listTop})`);
  ok(after.selection.end.page >= 1, `and the end follows onto a later page (page ${after.selection.end.page + 1})`);
  await page.locator('.reader-copy').click();
  await snack(page, 'Text copied');
  ok((await clipboard(page)).startsWith('quick brown fox jumps\nPAGE 2'), 'Copy takes every page between');
}

async function testSelectDesktop(page, url, fx, context) {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await handOver(page, url, 'Report.pdf', fx.report);
  await pagesShown(page);
  // A mouse dragged from "quick" to "fox": the glyphs between, the handles at the ends. The code
  // that reads a page's text comes late: a drag let go before it is there selects all the same.
  await page.route('**/engine/reader/text.js', async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  const from = await at(page, 0, 91, 194);
  const to = await at(page, 0, 212, 194);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(to[0], to[1], { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('.reader-copy:not([hidden])');
  const s = await selection(page);
  eq([s.start, s.end.page, s.dragging], [{ page: 0, glyph: 8 }, 0, false], 'a mouse drag selects from where it went down, also let go before the text was read');
  // Ctrl+C copies it (a web extra), as Copy does.
  await page.keyboard.press('Control+c');
  await snack(page, 'Text copied');
  eq(await clipboard(page), 'quick brown fox', 'Ctrl+C copies the selection');
  ok(await selection(page) === null, 'and lets go');
  // A click lets go; so does Escape, before anything else it closes.
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(to[0], to[1], { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('.reader-copy:not([hidden])');
  await openFind(page, { touch: false });
  await page.keyboard.press('Escape');
  ok(await selection(page) === null && await page.isVisible('.reader-findbar'), 'Escape lets go first, Find text stays open');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.reader-findbar', { state: 'detached' });
  checks++;
  // The screen reader's "Copy the text of this page", on the keyboard: the page showing, whole.
  await page.focus('.reader-zoom .ui-icon-btn[aria-label="Copy the text of this page"]');
  ok(await page.isVisible('.reader-zoom .ui-icon-btn[aria-label="Copy the text of this page"]'), 'Copy the text of this page shows while focused');
  await page.keyboard.press('Enter');
  await snack(page, 'Text copied');
  eq(await clipboard(page), 'PAGE 1\nthe quick brown fox jumps', 'the whole page copied');
}

async function testAnnotate(page, url, fx) {
  const touch = true;
  await handOver(page, url, 'Report.pdf', fx.report);
  await pagesShown(page);
  // Annotate opens on the page showing.
  await goToPage(page, 3, { touch });
  await press(page, '.reader-bar .ui-icon-btn[aria-label="Annotate"]', { touch });
  await page.waitForSelector('.reader-annotate .edit-frame.is-drawn', { timeout: 30000 });
  const handle = () => page.evaluate(async () => (await import(new URL('js/core/router.js', location.href).href)).currentHandle());
  const inspect = () => page.evaluate(async () => (await import(new URL('js/core/router.js', location.href).href)).currentHandle().inspect());
  void handle;
  eq((await inspect()).page, 2, 'Annotate opens on page 3, the page showing');
  eq(await page.textContent('.reader-annotate .ui-topbar-title'), 'Annotate', 'its bar');
  eq(await page.getAttribute('.reader-annotate .ui-topbar-nav', 'aria-label'), 'Back to reading', 'its arrow');
  ok(await page.evaluate(() => document.querySelector('.reader-annotate-bar').classList.contains('ui-topbar--line')), 'the hairline always');
  eq(await page.textContent('.reader-save-note'), 'Saving makes a new PDF with what you added. The file you opened stays as it is.', 'the save note');
  eq(await page.inputValue('.reader-annotate .edit-name input'), 'Report_annotated', 'File name');
  ok(await page.locator('.reader-annotate .ui-bottombar').isHidden(), 'no Save PDF before anything is added');
  eq(await page.evaluate(() => history.state?.step), 'annotate', 'Annotate is a step of the history');

  // Something added: Save PDF; Back to reading on the same page, what was added drawn on it.
  await page.locator('.edit-tool', { hasText: 'Shape' }).tap();
  await page.getByRole('menuitem', { name: 'Filled rectangle', exact: true }).tap();
  await page.waitForSelector('.reader-annotate .ui-bottombar:not([hidden])');
  checks++;
  await press(page, '.reader-annotate .ui-topbar-nav', { touch });
  await page.waitForSelector('.reader .reader-page canvas.reader-picture');
  eq([(await state(page)).page, (await pill(page)).text], [2, '3-4 of 12'], 'back to reading on page 3, at the top (the landscape page 3 leaves room for 4)');
  ok(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Annotate'), 'the focus back on Annotate');
  await page.waitForFunction(() => {
    const c = document.querySelector('.reader-page[aria-label="Page 3 of 12"] canvas.reader-ink-picture--ink');
    return c && c.width > 0;
  });
  checks++;
  ok(await page.evaluate(() => !document.querySelector('.reader-page[aria-label="Page 2 of 12"] canvas.reader-ink-picture--ink')?.width), 'nothing drawn on another page');
  ok(await page.locator('.reader-actions').getByRole('button', { name: 'Save PDF', exact: true }).isVisible(), 'Save PDF under the pages');
  // More leaves out what would give the file without the rectangle.
  eq(await menuItems(page, { touch }), [S.tools, S.goToPage], 'More while what was added can be saved');
  // Text selected: Copy over Save PDF, 8 px apart.
  const cdp = await page.context().newCDPSession(page);
  await longPress(page, cdp, await at(page, 2, ...QUICK_AT));
  await page.waitForSelector('.reader-copy:not([hidden])');
  const [c, sv] = await Promise.all([page.locator('.reader-copy').boundingBox(), page.locator('.reader-save .ui-btn').boundingBox()]);
  ok(Math.abs(sv.y - (c.y + c.height) - 8) < 1, `Copy over Save PDF, 8 px apart (${sv.y - c.y - c.height})`);
  // Annotate lets go of it.
  await press(page, '.reader-bar .ui-icon-btn[aria-label="Annotate"]', { touch });
  await page.waitForSelector('.reader-annotate .edit-frame.is-drawn');
  ok((await inspect()).items.length === 1, 'Annotate again: the rectangle is there');
  // Annotate turned to the next page: reading comes back on that page, not the one it opened on.
  await press(page, '.reader-annotate .edit-pagenav .ui-icon-btn:last-child', { touch });
  await page.waitForFunction(() => document.querySelector('.reader-annotate .edit-nav-label')?.textContent === 'Page 4 of 12');
  eq((await inspect()).page, 3, 'Annotate on page 4');
  await page.goBack();
  await page.waitForSelector('.reader .reader-page canvas.reader-picture');
  ok(await selection(page) === null, "Annotate let go of the selection; the browser's Back returned to reading");
  eq((await state(page)).page, 3, 'reading again on page 4, where Annotate ended');

  // Save PDF from the reading screen: the result; Back to editing returns to reading.
  await press(page, '.reader-actions .ui-btn', { touch });
  await page.waitForSelector('.ui-result', { timeout: 30000 });
  eq(await page.evaluate(() => document.querySelector('.ui-result').files.map((f) => f.name)), ['Report_annotated.pdf'], 'named as File name said');
  await page.goBack();
  await page.waitForSelector('.ui-result', { state: 'detached' });
  await page.waitForSelector('.reader .reader-page canvas.reader-picture');
  ok(await page.locator('.reader-actions .ui-btn').isVisible(), 'back to reading, Save PDF still there');

  // Leaving asks first; Discard leaves; the next PDF has nothing of it.
  await press(page, '.reader-bar .ui-topbar-nav', { touch });
  await page.waitForSelector('dialog[open]');
  eq(await page.textContent('dialog[open] .ui-dialog-title'), 'Discard your changes?', 'asked first');
  await press(page, 'dialog[open] .ui-btn:has-text("Discard")', { touch });
  await page.waitForSelector('.screen[data-route="home"]:not([aria-busy])');
  await handOver(page, url, 'Other.pdf', fx.report);
  await pagesShown(page);
  await goToPage(page, 3, { touch });
  await page.waitForTimeout(300);
  ok(await page.locator('.reader-actions').isHidden(), 'another PDF: nothing to save');
  ok(await page.evaluate(() => !document.querySelector('.reader-page[aria-label="Page 3 of 12"] canvas.reader-ink-picture--ink')?.width), 'another PDF: nothing drawn');
  eq(await menuItems(page, { touch }), await plainMenu(page), 'another PDF: More as for any PDF');

  // A document shown as a PDF: its note's Save as PDF goes while what was added can be saved.
  await handOver(page, url, 'report.docx', fx.docx, DOCX);
  await page.waitForSelector('.reader-note', { timeout: 60000 });
  await pagesShown(page);
  ok(await page.isVisible('.reader-note .reader-note-save'), "the note's Save as PDF");
  await press(page, '.reader-bar .ui-icon-btn[aria-label="Annotate"]', { touch });
  await page.waitForSelector('.reader-annotate .edit-frame.is-drawn', { timeout: 30000 });
  eq(await page.inputValue('.reader-annotate .edit-name input'), 'report_annotated', 'named after the document');
  await page.locator('.edit-tool', { hasText: 'Shape' }).tap();
  await page.getByRole('menuitem', { name: 'Arrow', exact: true }).tap();
  await press(page, '.reader-annotate .ui-topbar-nav', { touch });
  await page.waitForSelector('.reader-note');
  ok(await page.isHidden('.reader-note .reader-note-save'), "the note's Save as PDF hides");
  ok(!(await menuItems(page, { touch })).includes(S.saveAsPdf), 'and More has none');
  await press(page, '.reader-bar .ui-topbar-nav', { touch });
  await press(page, 'dialog[open] .ui-btn:has-text("Discard")', { touch });
  await page.waitForSelector('.screen[data-route="home"]:not([aria-busy])');
}

async function testResultOpen(page, url, fx, context) {
  const touch = true;
  // Split PDF's result, from the real tool: Open shows the PDF in the preview.
  await page.goto(url + 'app/#/');
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  await page.evaluate(async (b64) => {
    const { navigate } = await import(new URL('js/core/router.js', location.href).href);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await navigate('/tool/split', { files: [{ name: 'Report.pdf', type: 'application/pdf', size: bytes.length, lastModified: 0, bytes }] });
  }, Buffer.from(fx.report).toString('base64'));
  await page.waitForSelector('.split-field .ui-field-input', { timeout: 30000 });
  await page.fill('.split-field .ui-field-input', '3,1');
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch });
  await page.waitForSelector('.ui-result', { timeout: 60000 });
  await page.locator('.ui-result').getByRole('button', { name: 'Open', exact: true }).tap();
  await page.waitForSelector('dialog.reader-preview[open] .reader-page canvas.reader-picture', { timeout: 30000 });
  eq(await page.textContent('dialog.reader-preview .reader-bar .ui-topbar-title'), 'Report_p3,1.pdf', 'the preview shows the result');
  eq(await page.evaluate(() => document.querySelector('dialog.reader-preview .reader').readerView.debug().pill), '1-2 of 2', 'its two pages (the first landscape)');
  // Text is selected in a preview too; Back lets go of it first, then closes the preview.
  const cdp = await context.newCDPSession(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await longPress(page, cdp, await page.evaluate((p) => document.querySelector('dialog.reader-preview .reader').readerView.clientPoint(0, ...p), QUICK_AT));
  await page.waitForSelector('dialog.reader-preview .reader-copy:not([hidden])');
  checks++;
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('dialog.reader-preview .reader')?.readerView.debug().selection === null);
  ok(await page.$('dialog.reader-preview[open]') !== null, 'Back let go of the selection, the preview stays');
  await page.goBack();
  await page.waitForSelector('dialog.reader-preview', { state: 'detached' });
  ok(await page.isVisible('.ui-result'), 'Back closed the preview: the result is still there');
  eq(await page.evaluate(() => [location.hash, history.state?.step]), ['#/tool/split', 'result'], 'on the result step of Split PDF');
  ok(await page.evaluate(() => document.activeElement?.textContent.includes('Open')), 'the focus back on Open');

  // A file opened with the app while the preview shows: once the result is discarded, the new
  // screen takes its place and the preview goes with the result.
  await page.locator('.ui-result').getByRole('button', { name: 'Open', exact: true }).tap();
  await page.waitForSelector('dialog.reader-preview[open] .reader-page canvas.reader-picture', { timeout: 30000 });
  await page.evaluate(async (b64) => {
    const { receiveFiles } = await import(new URL('js/core/share-inbox.js', location.href).href);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    receiveFiles([new File([bytes], 'Other.pdf', { type: 'application/pdf' })], { opened: true });
  }, Buffer.from(fx.report).toString('base64'));
  const discard = page.locator('dialog[open]:not(.reader-preview)').getByRole('button', { name: 'Discard', exact: true });
  await discard.waitFor();
  await discard.tap();
  await page.waitForSelector('#app .reader-bar .ui-topbar-title:text-is("Other.pdf")', { timeout: 30000 });
  await page.waitForSelector('dialog.reader-preview', { state: 'detached', timeout: 5000 }).catch(() => {});
  ok(await page.$('dialog.reader-preview') === null, "the result's preview closed with the result");
  eq(await page.evaluate(() => location.hash), '#/tool/reader', 'the reader showing the file opened');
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

console.log('Phone (412 px, touch), Chromium');
await withPage(async (page, url) => {
  await step('a PDF handed over: pages, pill, Go to page, zoom, Find text, kept, Tools', () => testPhone(page, url, fx));
  await step('2000 matches at most', () => testCapped(page, url, fx, { touch: true }));
  await step('a Word file shown as a PDF, Save as PDF', () => testWord(page, url, fx, { touch: true }));
  await step('a password', () => testPassword(page, url, fx, { touch: true }));
  await step('the preview, closed by Back', () => testPreview(page, url, fx));
}, { viewport: PHONE });

console.log('Text and Annotate, phone (412 px, touch), Chromium');
await withPage(async (page, url, context) => {
  await step('text selected by a long press, a handle dragged onto the next page, Copy, a tap letting go, a page without text', () => testSelectPhone(page, url, fx, context));
  await step('Annotate: on the page showing, Back to reading, drawn on the pages, Save PDF, More, discard, the next PDF, a document', () => testAnnotate(page, url, fx));
  await step("Split PDF's result: Open in the preview, Back letting go, then closing it", () => testResultOpen(page, url, fx, context));
}, { viewport: PHONE });

console.log('320 px, Chromium');
await withPage(async (page, url) => {
  await step('320 px', () => testNarrow(page, url, fx));
}, { viewport: { width: 320, height: 640 } });

console.log('Desktop (1366 px, mouse and keyboard), Chromium');
await withPage(async (page, url) => {
  await step('the picker, the wheel, keys, double click, Ctrl+F, a file of another kind', () => testDesktop(page, url, fx));
  await step('a long PDF: the bar of pages searched, Print cancelled', () => testLong(page, url, fx));
}, { viewport: DESKTOP, mobile: false });
await withPage(async (page, url, context) => {
  await step('text selected with the mouse, Ctrl+C, Escape, Copy the text of this page', () => testSelectDesktop(page, url, fx, context));
}, { viewport: DESKTOP, mobile: false });

if (!QUICK) {
  for (const browser of ['firefox', 'webkit']) {
    console.log(`Desktop, ${browser}`);
    await withPage(async (page, url) => {
      await step(`${browser}: pill, Go to page, Find text, zoom, a Word file`, () => testOtherBrowser(page, url, fx, browser));
    }, { browser, viewport: DESKTOP, mobile: false });
  }
}

console.log(`reader-ui: ${passed} groups, ${checks} checks passed in ${((Date.now() - started) / 1000).toFixed(0)} s`);
