// Read and annotate, the reader (js/tools/reader/: index.js, view.js, open.js, preview.js), driven
// as a person would: by touch at phone size (Chromium), by mouse and keys at desktop size, and the
// main cases in Firefox and WebKit. A PDF handed over and one picked, the page pill's words and
// what a screen reader hears, Go to page, zoom (double tap, pinch, Ctrl and the wheel, keys, the
// zoom buttons), Find text (found, Next and Previous, nothing found, the cap of 2000, from the page
// showing, the bar of pages searched, Back and Escape closing it), the More menu by case, Print
// cancelled saying nothing, a Word file made into a PDF with its note and
// Save as PDF, a PDF with a password, the file kept while the app is open, Tools, the preview
// (openPreview) closed by Back, and 320 px.
//
// Run with: node tests/reader-ui.test.mjs   (--quick: Chromium only, no screenshots)
// Screenshots go to .tmp/reader-ui/screens/ to be looked at.
import { readFile, mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { withPage, assert, root, fixture } from './harness.mjs';
import { PDFDocument, StandardFonts, rgb } from '../site/app/vendor/pdf-lib/pdf-lib.esm.min.js';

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
  return { report, long, capped, locked, docx };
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

/** Waits for the pages to show, their first picture drawn. */
async function pagesShown(page) {
  await page.waitForSelector('.reader .reader-page canvas.reader-picture', { timeout: 30000 });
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
  eq(await page.evaluate(() => document.querySelectorAll('.reader-bar .ui-topbar-actions .ui-icon-btn').length), 2, 'Find text and More, no Annotate yet');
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
  await testWord(page, url, fx, { touch });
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

console.log('320 px, Chromium');
await withPage(async (page, url) => {
  await step('320 px', () => testNarrow(page, url, fx));
}, { viewport: { width: 320, height: 640 } });

console.log('Desktop (1366 px, mouse and keyboard), Chromium');
await withPage(async (page, url) => {
  await step('the picker, the wheel, keys, double click, Ctrl+F, a file of another kind', () => testDesktop(page, url, fx));
  await step('a long PDF: the bar of pages searched, Print cancelled', () => testLong(page, url, fx));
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
