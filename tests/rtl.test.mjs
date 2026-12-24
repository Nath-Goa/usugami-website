// Right to left (Arabic): what must turn round does, and what must not does not. The first language
// written right to left in the web app; the Android app's rules are in ui/Unmirrored.kt, TurnIcon.kt
// and the AutoMirrored icons (read here from the app as released, APP_TAG of harness.mjs).
//   node tests/rtl.test.mjs            everything (the geometry checks also in Firefox and WebKit)
//   node tests/rtl.test.mjs --quick    Chromium only
//   node tests/rtl.test.mjs --only=<words in a check's name>   that check only
// Each check is for a way the layout, the numbers or the order of the letters went wrong, and is
// shown to fail without the part it guards (each was run with that part taken out).
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { PDFDocument, StandardFonts, rgb, PDFName, decodePDFRawStream } from '@cantoo/pdf-lib';
import { withPage, assert, appRepo, APP_TAG } from './harness.mjs';
import ar from '../site/app/locales/ar/common.js';
import { LANGUAGES } from '../site/app/locales/languages.js';

const quick = process.argv.includes('--quick');
const ENGINES = quick ? ['chromium'] : ['chromium', 'firefox', 'webkit'];
let failures = 0;
let passed = 0;
/** The browser the check now running opens its pages in (see test()). */
let engine = 'chromium';

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);

/** Runs a check in Chromium, and with `all` in Firefox and WebKit too (unless --quick). */
async function test(name, fn, { all = false } = {}) {
  if (only && !name.includes(only)) return;
  for (const e of all ? ENGINES : ['chromium']) {
    engine = e;
    const label = e === 'chromium' ? name : `${name} [${e}]`;
    const started = Date.now();
    try {
      await fn();
      passed++;
      console.log(`ok   ${label} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    } catch (err) {
      failures++;
      console.log(`FAIL ${label}\n${err.stack || err}`);
    }
  }
}

const near = (a, b, eps, message) => assert(Math.abs(a - b) <= eps, `${message}: ${a} should be ${b} (±${eps})`);

// ---- Helpers ----

/** Runs fn with the app opened in `language` (written into its settings before it starts, unless one is saved). */
function inLanguage(language, fn, opts = {}) {
  return withPage(async (page, url, context) => {
    await context.addInitScript((l) => {
      try {
        if (location.pathname.includes('/app/') && localStorage.getItem('usugami.settings') === null) localStorage.setItem('usugami.settings', JSON.stringify({ language: l, appearance: 'light' }));
      } catch { /* no storage */ }
    }, language);
    await fn(page, url, context);
  }, { firstLaunch: true, browser: engine, ...opts });
}

/** The box of `locator` once it has stopped moving (a screen slides in while it opens). */
async function settledBox(locator) {
  let last = null;
  for (let i = 0; i < 40; i++) {
    const box = await locator.boundingBox();
    if (box && last && Math.abs(box.x - last.x) < 0.01 && Math.abs(box.y - last.y) < 0.01) return box;
    last = box;
    await locator.page().waitForTimeout(100);
  }
  throw new Error('the element did not settle');
}

const b64 = (bytes) => Buffer.from(bytes).toString('base64');

/** A PDF of `pages` A4 pages: a blue box top left, a line of words, and words bottom right, so left and right are told apart. */
async function samplePdf(pages = 3) {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date('2026-01-02T03:04:05Z'));
  doc.setModificationDate(new Date('2026-01-02T03:04:05Z'));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([595, 842]);
    p.drawRectangle({ x: 40, y: 700, width: 200, height: 60, color: rgb(0.8, 0.9, 1) });
    p.drawText(`Page ${i + 1} Left top`, { x: 50, y: 730, size: 18, font });
    p.drawText('Right bottom words 123', { x: 360, y: 60, size: 14, font });
    for (let k = 0; k < 12; k++) p.drawText(`Line ${k + 1} of the sample text on page ${i + 1}`, { x: 50, y: 660 - k * 20, size: 11, font });
  }
  return Buffer.from(await doc.save());
}

/** Opens tool `id` in the page with `files` ({ name, bytes }) handed to it, as Choose a tool does. */
async function openTool(page, url, id, files, query = '') {
  await page.goto(url + 'app/#/');
  await page.waitForSelector('html[data-ready="true"]');
  await page.evaluate(async ({ id, query, files }) => {
    const { navigate } = await import('./js/core/router.js');
    const made = files.map((f) => {
      const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      return { name: f.name, type: f.type || 'application/pdf', size: bytes.length, lastModified: 0, bytes };
    });
    await navigate(`/tool/${id}${query}`, { files: made, force: true });
  }, { id, query, files: files.map((f) => ({ name: f.name, type: f.type, data: b64(f.bytes) })) });
}

/** Where the elements matching `selector` are: [{ left, right, top, bottom, width, height }]. */
const rects = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((n) => {
  const r = n.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
}));

const ARABIC_INDIC = /[٠-٩۰-۹]/;
const ISOLATES = /[⁦-⁩]/;

// ---- The checks ----

/** The Android app's AutoMirrored icons, as the web's snake_case names, or null where the app's repository isn't here. */
function appMirroredIcons() {
  try {
    const out = execFileSync('git', ['-C', appRepo, 'grep', '-h', '-o', '-E', 'Icons\\.AutoMirrored\\.Rounded\\.[A-Za-z0-9]+', APP_TAG, '--', 'app/src/main/java'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 24 });
    return [...new Set(out.split('\n').map((l) => l.trim().replace(/^.*Rounded\./, '')).filter(Boolean))]
      .map((n) => n.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase());
  } catch {
    return null;
  }
}

async function checkFirstPaint() {
  // 1. <html dir lang> is set when the page's <body> appears, before the app's modules have run, for a saved
  //    language: Arabic right to left, English left to right; and it stays through a reload and a change.
  const seen = () => {
    try {
      new MutationObserver(() => {
        if (document.body && !window.__firstPaint) window.__firstPaint = { dir: document.documentElement.dir, lang: document.documentElement.lang };
      }).observe(document, { childList: true, subtree: true });
    } catch { /* no document yet */ }
  };
  for (const [language, dir] of [['ar', 'rtl'], ['en', 'ltr'], ['it', 'ltr']]) {
    await inLanguage(language, async (page, url, context) => {
      await context.addInitScript(seen);
      await page.goto(url + 'app/');
      await page.waitForSelector('html[data-ready="true"]');
      const first = await page.evaluate(() => window.__firstPaint);
      assert(first?.dir === dir && first?.lang === language, `${language}: dir and lang at first paint are ${JSON.stringify(first)}, not ${dir} ${language}`);
      assert(await page.evaluate(() => document.documentElement.dir) === dir, `${language}: dir after start`);
    });
  }
  // The inline script's list of right-to-left languages is languages.js's.
  const html = readFileSync(new URL('../site/app/index.html', import.meta.url), 'utf8');
  const listed = /\[([^\]]*)\]\.indexOf\(saved\.language\) >= 0 \? 'rtl'/.exec(html)?.[1];
  assert(listed !== undefined, 'index.html sets dir for the languages it lists');
  const inScript = [...listed.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort();
  const inLanguages = LANGUAGES.filter((l) => l.dir === 'rtl').map((l) => l.code).sort();
  assert(JSON.stringify(inScript) === JSON.stringify(inLanguages), `index.html lists ${inScript} as right to left, languages.js ${inLanguages}`);
  // A language chosen in Settings is kept through a reload, and the direction goes back with the language.
  await inLanguage('ar', async (page, url) => {
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    await page.evaluate(async () => { await (await import('./js/core/i18n.js')).setLanguage('en'); });
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    assert(await page.evaluate(() => [document.documentElement.dir, document.documentElement.lang].join()) === 'ltr,en', 'English kept through a reload');
    // Its back arrow is drawn the English way again, not left turned round.
    await page.goto(url + 'app/#/settings');
    await page.waitForSelector('.ui-topbar svg[data-icon="arrow_back"]');
    assert(await page.$eval('.ui-topbar svg[data-icon="arrow_back"]', (s) => getComputedStyle(s).transform) === 'none', 'English: the back arrow is not mirrored');
    await page.evaluate(async () => { await (await import('./js/core/i18n.js')).setLanguage('ar'); });
    await page.waitForFunction(() => document.documentElement.dir === 'rtl');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.ui-topbar svg[data-icon="arrow_back"]')).transform !== 'none');
  });
}

async function checkMirroredIcons() {
  // 2. The icons that turn round are the app's AutoMirrored ones (not its turn icons, not the page numbers' list icon),
  //    and drawn so: the back arrow mirrored in Arabic, the turn and list icons not.
  const app = appMirroredIcons();
  await inLanguage('ar', async (page, url) => {
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    const turned = await page.evaluate(async () => {
      const { icon, iconNames } = await import('./js/core/icons.js');
      const names = iconNames();
      const result = {};
      for (const n of names) {
        const svg = icon(n);
        document.body.append(svg);
        result[n] = { cls: svg.classList.contains('icon-mirrored'), transform: getComputedStyle(svg).transform };
        svg.remove();
      }
      return result;
    });
    const mirrored = Object.keys(turned).filter((n) => turned[n].cls).sort();
    for (const n of mirrored) assert(turned[n].transform !== 'none', `${n} is mirrored in Arabic`);
    for (const n of ['rotate_left', 'rotate_right', 'format_list_numbered', 'west', 'east', 'north', 'south', 'keyboard_arrow_down', 'keyboard_arrow_up', 'check', 'search']) {
      assert(!turned[n].cls && turned[n].transform === 'none', `${n} is not mirrored in Arabic`);
    }
    if (app === null) {
      console.log('     (the app\'s repository isn\'t here: its AutoMirrored list is not compared)');
      assert(['arrow_back', 'arrow_forward', 'undo', 'redo'].every((n) => mirrored.includes(n)), 'the arrows are mirrored');
      return;
    }
    const wanted = app.filter((n) => !['rotate_left', 'rotate_right'].includes(n));
    for (const n of wanted) assert(mirrored.includes(n), `the app mirrors ${n}: so does the web`);
    // The web's own two: Annotate's chevrons for the previous and next page.
    const extra = mirrored.filter((n) => !wanted.includes(n));
    assert(JSON.stringify(extra) === JSON.stringify(['chevron_left', 'chevron_right']), `mirrored beyond the app's: ${extra}`);
  });
  // The turn icons of Reorganize, drawn: not turned round in Arabic.
  await inLanguage('ar', async (page, url) => {
    await openTool(page, url, 'reorganize', [{ name: 'Sample.pdf', bytes: await samplePdf(2) }]);
    await page.waitForSelector('.reorganize-page .ui-page-tile .ui-page, .ui-page-tile .ui-page', { timeout: 30000 });
    await page.locator('.ui-page-tile .ui-page').first().click();
    await page.waitForSelector('.reorganize-bar svg[data-icon="rotate_left"]', { state: 'visible' });
    for (const name of ['rotate_left', 'rotate_right']) {
      assert(await page.$eval(`.reorganize-bar svg[data-icon="${name}"]`, (s) => getComputedStyle(s).transform) === 'none', `${name} in Reorganize is drawn as it is`);
    }
  });
}

async function checkNoOverflow() {
  // 3. No screen's first view runs sideways in Arabic: the page does not scroll across, and nothing of it lies outside the window.
  const routes = ['/', '/settings', '/recent', '/settings/about', '/settings/about/licenses', '/settings/donate', '/settings/donate/github', '/choose', '/language',
    '/tool/reader', '/tool/images', '/tool/scan', '/tool/documents', '/tool/merge', '/tool/split', '/tool/reorganize', '/tool/page-layout', '/tool/fill-form', '/tool/sign', '/tool/page-numbers',
    '/tool/watermark', '/tool/compress', '/tool/protect', '/tool/redact', '/tool/flatten', '/tool/document-info', '/tool/from-pdf'];
  for (const width of [360, 412]) {
    await inLanguage('ar', async (page, url) => {
      const bad = [];
      for (const route of routes) {
        await page.goto(url + 'app/#' + route);
        await page.waitForSelector('html[data-ready="true"]');
        // The screen slides in over 360 ms, and a slow browser takes longer: measure once every animation that ends has ended.
        await page.waitForTimeout(60);
        await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
        const m = await page.evaluate(() => {
          const over = document.documentElement.scrollWidth - innerWidth;
          const outside = [...document.querySelectorAll('body *')].filter((e) => {
            const b = e.getBoundingClientRect();
            if (!(b.width > 0) || getComputedStyle(e).position === 'fixed' || e.closest('[aria-hidden="true"], .ui-fade-edges, .screen-leaving')) return false;
            return b.right > innerWidth + 1 || b.left < -1;
          }).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}`);
          return { over, outside: [...new Set(outside)].slice(0, 4), dir: getComputedStyle(document.documentElement).direction };
        });
        if (m.dir !== 'rtl' || m.over > 0 || m.outside.length) bad.push(`${route} at ${width}: ${JSON.stringify(m)}`);
      }
      assert(!bad.length, 'sideways overflow in Arabic:\n' + bad.join('\n'));
    }, { viewport: { width, height: 800 } });
  }
}

async function checkDigits() {
  // 4. Every number is written 0-9 in Arabic, whatever the browser's region: the screens, file sizes, page counts and dates.
  await inLanguage('ar', async (page, url) => {
    const texts = [];
    const read = async (label) => { texts.push([label, await page.evaluate(() => document.body.innerText + '\n' + [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join('\n'))]); };
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    await read('home');
    const pdf = await samplePdf(3);
    await openTool(page, url, 'document-info', [{ name: 'Sample.pdf', bytes: pdf }]);
    await page.waitForSelector('.docinfo-page, .document-info-page, .ui-file-card, .ui-card, .ui-sheet', { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1500);
    await read('document info (size, pages, dates)');
    await openTool(page, url, 'merge', [{ name: 'One.pdf', bytes: pdf }, { name: 'Two.pdf', bytes: pdf }]);
    await page.waitForTimeout(1500);
    await read('merge (counts and sizes)');
    for (const [label, text] of texts) assert(!ARABIC_INDIC.test(text), `${label}: an Arabic-Indic digit on the screen: ${text.match(ARABIC_INDIC)?.[0]}`);
    // And there are digits: the check would pass on an empty screen.
    assert(/[0-9]/.test(texts[1][1]) && /[0-9]/.test(texts[2][1]), 'the screens show numbers');
  }, { locale: undefined });
  // A browser of an Arabic region (whose own default digits are Arabic-Indic) writes 0-9 too.
  await withPage(async (page, url, context) => {
    await context.addInitScript(() => { try { if (localStorage.getItem('usugami.settings') === null) localStorage.setItem('usugami.settings', JSON.stringify({ language: 'ar' })); } catch { /* none */ } });
    await openTool(page, url, 'document-info', [{ name: 'Sample.pdf', bytes: await samplePdf(3) }]);
    await page.waitForTimeout(1500);
    const text = await page.evaluate(() => document.body.innerText);
    assert(!ARABIC_INDIC.test(text) && /[0-9]/.test(text), 'ar-EG browser: digits 0-9 only');
  }, { firstLaunch: true });
}

async function checkIsolation() {
  // 5. A Latin file name inside Arabic text sits between isolation marks (so it keeps its order and doesn't reorder
  //    what is round it), in Arabic only; and the marks reach no file name, no tab title, no saved file.
  const pdf = await samplePdf(2);
  const names = {};
  for (const language of ['ar', 'en']) {
    await inLanguage(language, async (page, url) => {
      await openTool(page, url, 'sign', [{ name: 'Report (final).pdf', bytes: pdf }]);
      await page.waitForSelector('.ui-file-card, .ui-card', { timeout: 30000 });
      await page.waitForTimeout(800);
      names[language] = await page.evaluate(() => ({
        labels: [...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')),
        title: document.title,
        field: document.querySelector('.sign-name input')?.value,
        text: document.body.innerText,
      }));
    });
  }
  const withName = names.ar.labels.filter((l) => l.includes('Report (final).pdf'));
  assert(withName.length > 0, 'a label names the file (Remove Report (final).pdf)');
  assert(withName.every((l) => l.includes('⁨Report (final).pdf⁩')), `in Arabic the name is isolated: ${withName}`);
  assert(!names.en.labels.some((l) => ISOLATES.test(l)), 'English has no isolation marks');
  assert(!ISOLATES.test(names.ar.title), `the tab's title has none: ${JSON.stringify(names.ar.title)}`);
  assert(!ISOLATES.test(names.ar.field ?? ''), 'nor the file name field');
  assert(names.ar.field === 'Report (final)_signed', `the file name field: ${names.ar.field}`);
}

async function checkSlide() {
  // 6. A tool comes in over the screen from the end edge: from the left in Arabic, from the right in English.
  for (const [language, first] of [['ar', 'screen-slide-in-rtl'], ['en', 'screen-slide-in']]) {
    await inLanguage(language, async (page, url) => {
      await page.goto(url + 'app/');
      await page.waitForSelector('html[data-ready="true"]');
      await page.evaluate(() => {
        window.__slides = [];
        new MutationObserver(() => {
          for (const a of document.getAnimations()) if (/screen-slide-in/.test(a.animationName ?? '') && !window.__slides.includes(a.animationName)) {
            window.__slides.push(a.animationName);
            window.__slideFrom = getComputedStyle(a.effect.target).transform;
          }
        }).observe(document.body, { childList: true, subtree: true, attributes: true });
      });
      await page.goto(url + 'app/#/settings');
      await page.waitForFunction(() => window.__slides.length > 0, null, { timeout: 5000 });
      const got = await page.evaluate(() => ({ names: window.__slides, from: window.__slideFrom }));
      assert(got.names[0] === first, `${language}: the slide is ${got.names}, not ${first}`);
      const x = Number(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,\s*(-?[\d.]+)/.exec(got.from)?.[1] ?? 0);
      assert(language === 'ar' ? x <= 0 : x >= 0, `${language}: it starts at x ${x}`);
    }, { viewport: { width: 412, height: 800 } });
  }
}

async function checkMenus() {
  // 7. A menu opens under its button at its start edge (the right in Arabic) when that fits, else at the other, and stays in the window.
  const pdf = await samplePdf(2);
  await inLanguage('ar', async (page, url) => {
    await openTool(page, url, 'reader', [{ name: 'Sample.pdf', bytes: pdf }]);
    await page.waitForSelector('.reader-bar .ui-topbar-actions .ui-icon-btn');
    const more = page.locator('.reader-bar .ui-topbar-actions .ui-icon-btn').last();
    const anchor = await settledBox(more);
    assert(anchor.x < 100, `the menu button is at the end, the left (${anchor.x})`);
    await more.click();
    await page.waitForSelector('.ui-menu');
    await page.waitForTimeout(700);
    const [menu] = await rects(page, '.ui-menu');
    assert(menu.left >= 0 && menu.right <= 412, `the menu is in the window: ${menu.left} to ${menu.right}`);
    near(menu.left, anchor.x, 6, 'the menu starts at the button, which is at the left edge');
    await page.keyboard.press('Escape');
  });
  // A button at the right, in Arabic (Images to PDF's options, the first at the start): its menu is lined up with the button's right edge.
  await inLanguage('ar', async (page, url) => {
    await openTool(page, url, 'images', [{ name: 'photo.webp', type: 'image/webp', bytes: readFileSync(new URL('./fixtures/images/clear.webp', import.meta.url)) }]);
    await page.waitForSelector('.images-options .ui-chip, .images-page .ui-chip', { timeout: 30000 });
    // The first two options: the menu is wider than the second's button, so the side it lines up with shows.
    for (const which of [0, 1]) {
      const chip = page.locator('.ui-chip').nth(which);
      const box = await settledBox(chip);
      assert(box.x + box.width > 412 * 0.5, `option ${which + 1} is at the right: ${box.x + box.width}`);
      await chip.click();
      await page.waitForSelector('.ui-menu');
      await page.waitForTimeout(700);
      const [menu] = await rects(page, '.ui-menu');
      assert(menu.left >= 0 && menu.right <= 412, 'the option menu is in the window');
      near(menu.right, box.x + box.width, 3, `the menu of option ${which + 1} ends where its button ends, at the right`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.ui-menu', { state: 'detached' });
    }
  });
}

/** The x of each arrow button of `row` (a selector), by the icon it has: { west, north, south, east }. */
const arrowsAt = (page, row) => page.$$eval(`${row} button`, (bs) => Object.fromEntries(bs.map((b) => [b.querySelector('svg')?.dataset.icon, b.getBoundingClientRect().left])));

/** Opens Sign with `pdf`, draws a signature with the mouse and takes it to the page; waits for `ready` (a selector) there. */
async function placeSignature(page, url, pdf, ready) {
  await openTool(page, url, 'sign', [{ name: 'Sample.pdf', bytes: pdf }]);
  await page.waitForSelector('.sign-card--draw', { timeout: 30000 });
  await page.click('.sign-card--draw');
  const pad = await page.locator('.sign-pad-canvas').boundingBox();
  await page.mouse.move(pad.x + pad.width * 0.2, pad.y + pad.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(pad.x + pad.width * 0.5, pad.y + pad.height * 0.3, { steps: 6 });
  await page.mouse.move(pad.x + pad.width * 0.8, pad.y + pad.height * 0.6, { steps: 6 });
  await page.mouse.up();
  await page.click('.sign-pad-done');
  await page.waitForSelector(ready, { timeout: 30000 });
  await page.waitForTimeout(600);
}

/** West, north, south, east stand in that order from the left, in any language (Unmirrored.kt). */
function assertArrowsKeepSides(at, where) {
  const order = ['west', 'north', 'south', 'east'];
  assert(order.every((n) => typeof at[n] === 'number'), `${where}: the four arrows are there: ${JSON.stringify(at)}`);
  assert(order.every((n, i) => i === 0 || at[order[i - 1]] < at[n]), `${where}: the arrows left to right are west, north, south, east: ${JSON.stringify(at)}`);
}

async function checkNudges() {
  // 8. The four arrows that move something on a page keep west on the left and east on the right in Arabic, and the
  //    button that points right moves the thing right (the page is not turned round either).
  const pdf = await samplePdf(2);
  const photo = { name: 'photo.webp', type: 'image/webp', bytes: readFileSync(new URL('./fixtures/images/clear.webp', import.meta.url)) };
  for (const language of ['ar', 'en']) {
    await inLanguage(language, async (page, url) => {
      // Crop (Images to PDF): the chosen handle moves right with the arrow that points right.
      await openTool(page, url, 'images', [photo]);
      await page.waitForSelector('svg[data-icon="crop"]', { timeout: 30000 });
      await page.waitForTimeout(800);
      await page.locator('svg[data-icon="crop"]').first().locator('xpath=ancestor::button').click();
      await page.waitForSelector('.images-crop-nudges button', { timeout: 30000 });
      await page.waitForTimeout(1000);
      assertArrowsKeepSides(await arrowsAt(page, '.images-crop-nudges'), `${language} crop`);
      const handles = () => page.$$eval('.images-crop-handle', (n) => n.map((e) => e.getBoundingClientRect().left));
      const before = await handles();
      await page.locator('.images-crop-nudges svg[data-icon="west"]').locator('xpath=ancestor::button').click();
      const afterWest = await handles();
      await page.locator('.images-crop-nudges svg[data-icon="east"]').locator('xpath=ancestor::button').click();
      await page.locator('.images-crop-nudges svg[data-icon="east"]').locator('xpath=ancestor::button').click();
      const afterEast = await handles();
      assert(afterEast.some((x, i) => x > afterWest[i] + 0.5), `${language} crop: the arrow that points right moves the handle right: ${afterWest} then ${afterEast}`);
      assert(!afterWest.some((x, i) => x > before[i] + 0.5), `${language} crop: the arrow that points left moves nothing right`);
    });
    await inLanguage(language, async (page, url) => {
      // Redact: a box drawn on the page, moved right by the arrow that points right.
      await openTool(page, url, 'redact', [{ name: 'Sample.pdf', bytes: pdf }]);
      await page.waitForSelector('.redact-sheet', { timeout: 30000 });
      await page.waitForTimeout(1200);
      const sheet = await page.locator('.redact-sheet').boundingBox();
      await page.mouse.move(sheet.x + sheet.width * 0.1, sheet.y + sheet.height * 0.1);
      await page.mouse.down();
      await page.mouse.move(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.15, { steps: 5 });
      await page.mouse.up();
      await page.waitForSelector('.redact-box.is-chosen:not(.is-draft)');
      assertArrowsKeepSides(await arrowsAt(page, '.redact-arrows'), `${language} redact`);
      const left = () => page.$eval('.redact-box.is-chosen:not(.is-draft)', (b) => b.getBoundingClientRect().left);
      const x0 = await left();
      await page.locator('.redact-arrows svg[data-icon="east"]').locator('xpath=ancestor::button').click();
      const x1 = await left();
      assert(x1 > x0 + 0.5, `${language} redact: the arrow that points right moves the box right: ${x0} to ${x1}`);
      await page.locator('.redact-arrows svg[data-icon="west"]').locator('xpath=ancestor::button').click();
      await page.locator('.redact-arrows svg[data-icon="west"]').locator('xpath=ancestor::button').click();
      assert(await left() < x0 - 0.5, `${language} redact: the arrow that points left moves it left`);
    });
    await inLanguage(language, async (page, url) => {
      // Annotate: a shape added and chosen, moved right.
      await openTool(page, url, 'reader', [{ name: 'Sample.pdf', bytes: pdf }], '?annotate=1');
      await page.waitForSelector('.reader-annotate .edit-frame.is-drawn', { timeout: 30000 });
      await page.waitForTimeout(500);
      await page.locator('.edit-tools button').nth(3).click();
      await page.locator('[role="menuitem"]').first().click();
      await page.waitForSelector('.edit-nudges button');
      await page.waitForTimeout(600);
      assertArrowsKeepSides(await arrowsAt(page, '.edit-nudges'), `${language} annotate`);
      const left = () => page.$eval('.edit-nodes button, .edit-nodes [data-id]', (b) => b.getBoundingClientRect().left).catch(() => null);
      const x0 = await left();
      await page.locator('.edit-nudges svg[data-icon="east"]').locator('xpath=ancestor::button').click();
      await page.locator('.edit-nudges svg[data-icon="east"]').locator('xpath=ancestor::button').click();
      const x1 = await left();
      assert(x0 !== null && x1 > x0 + 0.5, `${language} annotate: the arrow that points right moves the shape right: ${x0} to ${x1}`);
    });
    await inLanguage(language, async (page, url) => {
      // Sign: a signature drawn with the mouse, placed, moved.
      await placeSignature(page, url, pdf, '.sign-nudges button');
      assertArrowsKeepSides(await arrowsAt(page, '.sign-nudges'), `${language} sign`);
      const left = () => page.$eval('.sign-mark', (b) => b.getBoundingClientRect().left);
      const x0 = await left();
      await page.locator('.sign-nudges svg[data-icon="east"]').locator('xpath=ancestor::button').click();
      await page.waitForTimeout(400);
      assert(await left() > x0 + 0.5, `${language} sign: the arrow that points right moves the signature right`);
    });
  }
}

/** Clicks the button holding the icon `name` (the first one, or the first inside `within`). */
const clickIcon = (page, name, within = '') => page.locator(`${within} svg[data-icon="${name}"]`.trim()).first().locator('xpath=ancestor::button').click();

async function checkStamp() {
  // 9. Page numbers put the same number in the same place on the page whatever the language: Bottom left is the
  //    page's bottom left in Arabic too, and the PDF made is the same one (the page is never mirrored).
  const pdf = await samplePdf(2);
  const tails = {};
  for (const language of ['ar', 'en']) {
    for (const spot of ['bottom-left', 'top-right']) {
      await inLanguage(language, async (page, url) => {
        await openTool(page, url, 'page-numbers', [{ name: 'Sample.pdf', bytes: pdf }]);
        await page.waitForSelector(`.page-numbers-spot--${spot}`, { timeout: 30000 });
        await page.waitForTimeout(600);
        const place = await page.$eval(`.page-numbers-spot--${spot}`, (e) => e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2);
        const grid = await page.$eval('.page-numbers-spot--bottom-left', (e) => e.parentElement.getBoundingClientRect().left + e.parentElement.getBoundingClientRect().width / 2);
        assert(spot === 'bottom-left' ? place < grid : place > grid, `${language}: the spot "${spot}" is on the ${spot.endsWith('left') ? 'left' : 'right'} of the grid`);
        await page.click(`.page-numbers-spot--${spot}`);
        await page.click('.ui-bottombar .ui-btn--filled');
        await page.waitForSelector('.ui-result-heading', { timeout: 60000 });
        const [download] = await Promise.all([page.waitForEvent('download'), page.click(`.ui-result-actions button:has-text("${(language === 'ar' ? ar : (await import('../site/app/locales/en/common.js')).default).save_to_downloads}")`)]);
        const doc = await PDFDocument.load(await readFile(await download.path()));
        const contents = doc.getPage(0).node.get(PDFName.of('Contents'));
        const refs = contents.asArray ? contents.asArray() : [contents];
        const last = doc.context.lookup(refs[refs.length - 1]);
        tails[`${language} ${spot}`] = Buffer.from(decodePDFRawStream(last).decode()).toString('latin1');
      });
    }
  }
  for (const spot of ['bottom-left', 'top-right']) {
    assert(tails[`ar ${spot}`] === tails[`en ${spot}`], `the number is put in the same place in Arabic and English (${spot})`);
    assert(/1 0 0 -1 [\d.]+ [\d.]+ Tm/.test(tails[`ar ${spot}`]), 'the number is placed by a text matrix');
  }
  assert(tails['ar bottom-left'] !== tails['ar top-right'], 'two spots give two places');
}

async function checkZoomed() {
  // 10. A page zoomed in Annotate and in Redact scrolls to its right edge, and zooming keeps the point in the middle
  //     where it was (a scroller that runs right to left does neither for a page set from its left).
  const pdf = await samplePdf(2);
  const fraction = (page, vp, sheet) => page.evaluate(([v, sh]) => {
    const a = document.querySelector(v).getBoundingClientRect();
    const b = document.querySelector(sh).getBoundingClientRect();
    return (a.left + a.width / 2 - b.left) / b.width;
  }, [vp, sheet]);
  const edges = (page, vp, sheet) => page.evaluate(([v, sh]) => {
    const el = document.querySelector(v);
    const sheetEl = document.querySelector(sh);
    el.scrollLeft = 0;
    const atZero = { vp: el.getBoundingClientRect().left, left: sheetEl.getBoundingClientRect().left };
    el.scrollLeft = 1e6;
    const atEnd = { vp: el.getBoundingClientRect().right, right: sheetEl.getBoundingClientRect().right };
    return { over: el.scrollWidth - el.clientWidth, direction: getComputedStyle(el).direction, atZero, atEnd };
  }, [vp, sheet]);
  for (const language of ['ar', 'en']) {
    await inLanguage(language, async (page, url) => {
      await openTool(page, url, 'redact', [{ name: 'Sample.pdf', bytes: pdf }]);
      await page.waitForSelector('.redact-sheet.is-ready, .redact-sheet', { timeout: 30000 });
      await page.waitForTimeout(1200);
      const before = await fraction(page, '.redact-viewport', '.redact-sheet');
      // The zoom buttons show only in a wide window; the screen's own handle zooms the same way.
      await page.evaluate(async () => (await import('./js/core/router.js')).currentHandle().redact.setZoom(3));
      await page.waitForTimeout(300);
      const after = await fraction(page, '.redact-viewport', '.redact-sheet');
      near(after, before, 0.03, `${language} redact: zooming keeps the page's middle where it was`);
      const e = await edges(page, '.redact-viewport', '.redact-sheet');
      assert(e.over > 40, `${language} redact: a zoomed page is wider than its frame: ${e.over}`);
      assert(e.direction === 'ltr', `${language} redact: the page's frame is read left to right`);
      near(e.atZero.left, e.atZero.vp, 4, `${language} redact: scrolled home the page's left edge is at the frame's`);
      near(e.atEnd.right, e.atEnd.vp, 4, `${language} redact: scrolled to the end the page's right edge is at the frame's`);
    });
    await inLanguage(language, async (page, url) => {
      await openTool(page, url, 'reader', [{ name: 'Sample.pdf', bytes: pdf }], '?annotate=1');
      await page.waitForSelector('.edit-viewport', { timeout: 30000 });
      await page.waitForTimeout(1200);
      const before = await fraction(page, '.edit-viewport', '.edit-sheet');
      for (let i = 0; i < 3; i++) { await clickIcon(page, 'zoom_in'); await page.waitForTimeout(250); }
      const after = await fraction(page, '.edit-viewport', '.edit-sheet');
      near(after, before, 0.03, `${language} annotate: zooming keeps the page's middle where it was`);
      const e = await edges(page, '.edit-viewport', '.edit-sheet');
      assert(e.over > 40, `${language} annotate: a zoomed page is wider than its frame: ${e.over}`);
      near(e.atZero.left, e.atZero.vp, 4, `${language} annotate: scrolled home the page's left edge is at the frame's`);
      near(e.atEnd.right, e.atEnd.vp, 4, `${language} annotate: scrolled to the end the page's right edge is at the frame's`);
    });
  }
}

async function checkStrip() {
  // 11. A row of pages starts at the right in Arabic, the arrow that points right goes to the page before, End
  //     brings the last page into view (right to left scrollLeft runs down from 0), and the row fades at its far end.
  const pdf = await samplePdf(14);
  for (const language of ['ar', 'en']) {
    await inLanguage(language, async (page, url) => {
      await openTool(page, url, 'redact', [{ name: 'Sample.pdf', bytes: pdf }]);
      await page.waitForSelector('.redact-strip .redact-strip-page', { timeout: 30000 });
      await page.waitForTimeout(800);
      const geometry = () => page.evaluate(() => {
        const strip = document.querySelector('.redact-strip').getBoundingClientRect();
        const item = (i) => document.querySelectorAll('.redact-strip-page')[i].getBoundingClientRect();
        const last = document.querySelectorAll('.redact-strip-page').length - 1;
        return { strip: [strip.left, strip.right], first: [item(0).left, item(0).right], last: [item(last).left, item(last).right], overflow: document.querySelector('.redact-strip').scrollWidth - document.querySelector('.redact-strip').clientWidth };
      });
      const g = await geometry();
      assert(g.overflow > 100, 'fourteen pages are wider than the row');
      if (language === 'ar') {
        assert(g.first[1] <= g.strip[1] + 1 && g.first[1] >= g.strip[1] - 24, `ar: the first page is at the right end of the row: ${g.first} in ${g.strip}`);
      } else {
        assert(g.first[0] >= g.strip[0] - 1 && g.first[0] <= g.strip[0] + 24, `en: the first page is at the left end of the row: ${g.first} in ${g.strip}`);
      }
      const checked = () => page.$$eval('.redact-strip-page', (b) => b.findIndex((x) => x.getAttribute('aria-checked') === 'true'));
      await page.locator('.redact-strip-page').nth(1).click();
      await page.waitForTimeout(300);
      assert(await checked() === 1, 'page 2 is chosen');
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(200);
      assert(await checked() === (language === 'ar' ? 0 : 2), `${language}: ArrowRight goes to the page ${language === 'ar' ? 'before' : 'after'}`);
      await page.keyboard.press('End');
      await page.waitForTimeout(500);
      assert(await checked() === 13, `${language}: End chooses the last page`);
      const h = await geometry();
      assert(h.last[0] >= h.strip[0] - 1 && h.last[1] <= h.strip[1] + 1, `${language}: the last page is in view in the row: ${h.last} in ${h.strip}`);
      // Back towards the first, one at a time: each page chosen is brought into view, the row scrolling by as much as it must.
      const inView = () => page.evaluate(() => {
        const strip = document.querySelector('.redact-strip').getBoundingClientRect();
        const item = document.querySelector('.redact-strip-page[aria-checked="true"]').getBoundingClientRect();
        return item.left >= strip.left - 1 && item.right <= strip.right + 1;
      });
      for (let i = 12; i >= 3; i--) {
        await page.keyboard.press(language === 'ar' ? 'ArrowRight' : 'ArrowLeft');
        await page.waitForTimeout(120);
        assert(await checked() === i, `${language}: page ${i + 1} is chosen`);
        assert(await inView(), `${language}: page ${i + 1} is in view in the row`);
      }
    });
    // Choosing a page from outside the row scrolls the row, and only the row, in a short window where the row is below the fold.
    await inLanguage(language, async (page, url) => {
      await openTool(page, url, 'redact', [{ name: 'Sample.pdf', bytes: pdf }]);
      await page.waitForSelector('.redact-strip .redact-strip-page', { timeout: 30000 });
      await page.waitForTimeout(800);
      const scrolled = () => page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => e.scrollTop > 0).map((e) => e.className || e.tagName).concat(window.scrollY > 0 ? ['window'] : []));
      assert((await scrolled()).length === 0, `${language}: opening a PDF scrolls only the row, not the page: ${await scrolled()}`);
      const stripTop = await page.$eval('.redact-strip', (e) => e.getBoundingClientRect().top);
      assert(stripTop > 320, `the row is below the fold of a short window: ${stripTop}`);
      await page.$eval('.redact-strip', (e) => e.setSelected(10, { scroll: true }));
      await page.waitForTimeout(300);
      const after = await scrolled();
      assert(after.length === 0, `${language}: only the row scrolls, not the page: ${after}`);
      assert(await page.$eval('.redact-strip', (e) => Math.abs(e.scrollLeft) > 100), `${language}: the row scrolled to page 11`);
    }, { viewport: { width: 412, height: 320 } });
    // Sign's row of pages: a mouse wheel scrolls it towards its end, which is the left in Arabic.
    await inLanguage(language, async (page, url) => {
      await placeSignature(page, url, pdf, '.sign-strip .sign-strip-thumb');
      const strip = page.locator('.sign-strip');
      await strip.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      assert(await strip.evaluate((e) => e.scrollWidth - e.clientWidth) > 100, 'the pages are wider than the row');
      // The row is at its far end (the last page is chosen): take it home first.
      await strip.evaluate((e) => { e.scrollLeft = 0; });
      // A wheel event made by hand (mobile WebKit has no mouse wheel to use); the row does the scrolling itself.
      await strip.evaluate((e) => e.dispatchEvent(new WheelEvent('wheel', { deltaY: 150, bubbles: true, cancelable: true })));
      await page.waitForTimeout(300);
      const at = await strip.evaluate((e) => e.scrollLeft);
      assert(language === 'ar' ? at < -50 : at > 50, `${language}: the wheel scrolls towards the end of the row: ${at}`);
    });
  }
}

async function checkSlider() {
  // 12. A slider is mirrored as a whole in Arabic: its low end at the right, and the blue fill ends where the thumb is.
  const pdf = await samplePdf(1);
  for (const language of ['ar', 'en']) {
    await inLanguage(language, async (page, url) => {
      await placeSignature(page, url, pdf, '.sign-size .ui-slider-input');
      const input = page.locator('.sign-size .ui-slider-input');
      await input.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      const rail = await page.locator('.sign-size .ui-slider-rail').boundingBox();
      const max = Number(await input.getAttribute('max'));
      // A value a quarter of the way up the range, set as a person's touch would.
      await input.evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, Math.round(max / 4));
      const fill = await page.locator('.sign-size .ui-slider-fill').boundingBox();
      if (language === 'ar') near(fill.x + fill.width, rail.x + rail.width, 1.5, 'ar: the fill starts at the right end of the rail');
      else near(fill.x, rail.x, 1.5, 'en: the fill starts at the left end of the rail');
      near(fill.width / rail.width, 0.25, 0.04, `${language}: the fill is a quarter of the rail`);
      // Pressed where the fill ends, the thumb is there: the value stays a quarter.
      const edge = language === 'ar' ? fill.x : fill.x + fill.width;
      const box = await input.boundingBox();
      await input.evaluate((el) => { el.value = el.max; });
      await page.mouse.click(edge, box.y + box.height / 2);
      const value = Number(await input.inputValue());
      near(value / max, 0.25, 0.08, `${language}: the thumb is where the fill ends`);
      // And a press at the right end of the rail is the low end in Arabic, the high end in English.
      await page.mouse.click(rail.x + rail.width - 2, box.y + box.height / 2);
      const atRight = Number(await input.inputValue());
      assert(language === 'ar' ? atRight <= max * 0.05 : atRight >= max * 0.95, `${language}: the right end of the slider is the ${language === 'ar' ? 'low' : 'high'} end: ${atRight} of ${max}`);
    });
  }
}

async function checkPageList() {
  // 13. Page lists are typed and read left to right, and the Arabic digits and comma work end to end: "١، ٣-٥" is
  //     pages 1, 3, 4 and 5 (Reorganize), and the field starts at its right edge in Arabic.
  const pdf = await samplePdf(6);
  for (const language of ['ar', 'en']) {
    await inLanguage(language, async (page, url) => {
      await openTool(page, url, 'reorganize', [{ name: 'Sample.pdf', bytes: pdf }]);
      await page.waitForSelector('.reorganize-pages-field input', { timeout: 30000 });
      await page.waitForSelector('.ui-page-tile', { timeout: 30000 });
      const field = page.locator('.reorganize-pages-field input');
      assert(await field.getAttribute('dir') === 'ltr', `${language}: the page list is read left to right`);
      const align = await field.evaluate((el) => getComputedStyle(el).textAlign);
      assert(language === 'ar' ? align === 'right' : align !== 'right', `${language}: the page list is aligned ${align}`);
      await field.fill('\u0661\u060C \u0663-\u0665');
      await page.waitForTimeout(500);
      const chosen = await page.$$eval('.ui-page-tile', (tiles) => tiles.map((t, i) => (t.classList.contains('is-selected') ? i + 1 : 0)).filter(Boolean));
      assert(JSON.stringify(chosen) === '[1,3,4,5]', `${language}: "\u0661\u060C \u0663-\u0665" chooses pages 1, 3, 4 and 5: ${JSON.stringify(chosen)}`);
      // The suffix of the file name field (".pdf") is read as Latin text, not turned round ("pdf.").
      const suffixes = await page.$$eval('.ui-field-suffix', (els) => els.map((e) => getComputedStyle(e).direction));
      assert(suffixes.length > 0 && suffixes.every((d) => d === 'ltr'), `${language}: ".pdf" is read left to right: ${suffixes}`);
    });
  }
  // Go to page takes the digits an Arabic keyboard types: "\u0662" is page 2.
  await inLanguage('ar', async (page, url) => {
    await openTool(page, url, 'reader', [{ name: 'Sample.pdf', bytes: pdf }]);
    await page.waitForSelector('.reader-pill', { timeout: 30000 });
    await page.waitForTimeout(800);
    await page.click('.reader-pill');
    const field = page.locator('input[inputmode="numeric"]');
    await field.fill('\u0662');
    assert(await field.inputValue() === '2', `the Arabic digit is read as 2: ${await field.inputValue()}`);
  });
}

async function checkUserNames() {
  // 14. A file name is the user's own text: in Arabic a Latin name reads left to right (its start in view, cut at its end)
  //     and an Arabic one right to left; the screens' own titles keep the page's direction; English is not touched.
  const pdf = await samplePdf(2);
  const latin = 'Report Q3 2026.pdf';
  const long = 'A very long quarterly financial report for the year 2026 final version.pdf';
  const arabic = '\u062A\u0642\u0631\u064A\u0631 2026.pdf';
  /** What the first letter of each element matching `selector` is like: its attributes, direction and where its first letter is in the box. */
  const read = (page, selector) => page.$$eval(selector, (els) => els.map((e) => {
    const r = document.createRange();
    r.setStart(e.firstChild, 0);
    r.setEnd(e.firstChild, 1);
    return { name: e.textContent, dir: e.getAttribute('dir'), direction: getComputedStyle(e).direction, first: r.getBoundingClientRect().left, left: e.getBoundingClientRect().left, cut: e.scrollWidth > e.clientWidth };
  }));
  for (const language of ['ar', 'en']) {
    await inLanguage(language, async (page, url) => {
      await openTool(page, url, 'merge', [latin, long, arabic].map((name) => ({ name, bytes: pdf })));
      await page.waitForSelector('.merge-file-name', { timeout: 30000 });
      await page.waitForTimeout(600);
      const rows = await read(page, '.merge-file-name');
      assert(rows.length === 3, `${language}: three files are listed: ${rows.length}`);
      for (const row of rows) {
        if (language === 'en') {
          assert(row.dir === null && row.direction === 'ltr', `en: ${row.name} is left as it was: ${JSON.stringify(row)}`);
        } else if (row.name === arabic) {
          assert(row.dir === 'auto' && row.direction === 'rtl', `ar: an Arabic name reads right to left: ${JSON.stringify(row)}`);
        } else {
          assert(row.dir === 'auto' && row.direction === 'ltr', `ar: a Latin name reads left to right: ${JSON.stringify(row)}`);
          assert(row.first >= row.left - 0.5, `ar: the start of ${row.name} is in view (cut at its end, not its start): ${JSON.stringify(row)}`);
        }
      }
      if (language === 'ar') {
        assert(rows.find((r) => r.name === long).cut, 'the long name does not fit its row, so it is cut');
        // The screen's own title is not the user's text: it keeps the page's direction.
        assert(await page.$eval('.ui-topbar-title', (e) => e.getAttribute('dir')) === null, 'a tool\'s title has no dir of its own');
      }
    }, { viewport: { width: 360, height: 800 } });
  }
  // The top bar of the reader and a file card (Split) show the name the same way.
  await inLanguage('ar', async (page, url) => {
    await openTool(page, url, 'reader', [{ name: long, bytes: pdf }]);
    await page.waitForSelector('.reader-bar .ui-topbar-title', { timeout: 30000 });
    const [title] = await read(page, '.reader-bar .ui-topbar-title');
    assert(title.direction === 'ltr' && title.first >= title.left - 0.5, `ar: the reader's title is the file's name, read left to right: ${JSON.stringify(title)}`);
    await openTool(page, url, 'split', [{ name: long, bytes: pdf }]);
    await page.waitForSelector('.ui-file-name', { timeout: 30000 });
    const [card] = await read(page, '.ui-file-name');
    assert(card.direction === 'ltr' && card.first >= card.left - 0.5, `ar: a file card's name is read left to right: ${JSON.stringify(card)}`);
  }, { viewport: { width: 360, height: 800 } });
}

async function checkAboutNames() {
  // 15. Latin names and signs inside the Arabic screens read in their own order: About's "Usugami\u2122" keeps the mark
  //     after the name, the copyright line and the licence line read "\u00A9 2026 Nathan Kumtakar" (not turned round),
  //     and a licence's Latin lines end with their full stop at the right of the last word.
  await inLanguage('ar', async (page, url) => {
    /** The left edge of each letter of the first text node of `selector`. */
    const lefts = (selector, within) => page.evaluate(({ selector, within }) => {
      const root = document.querySelector(selector);
      const e = within ? root.querySelector(within) : root;
      const node = e.firstChild;
      const r = document.createRange();
      return [...node.data].map((ch, i) => { r.setStart(node, i); r.setEnd(node, i + 1); return [ch, Math.round(r.getBoundingClientRect().left)]; });
    }, { selector, within });
    await page.goto(url + 'app/#/settings/about');
    await page.waitForSelector('.about-name');
    await page.waitForTimeout(500);
    const name = await lefts('.about-name');
    const mark = name.find(([ch]) => ch === '\u2122');
    assert(mark && mark[1] > name[0][1], `About: the trademark sign is after the name: ${JSON.stringify(name)}`);
    const copyright = await lefts('.about-copyright');
    assert(copyright[0][0] === '\u00A9' && copyright[0][1] < copyright[copyright.length - 1][1], `About: the copyright line reads left to right: ${JSON.stringify(copyright)}`);
    await page.goto(url + 'app/#/settings/about/licenses');
    await page.waitForSelector('.license--own .license-meta');
    await page.waitForTimeout(500);
    const own = await lefts('.license--own .license-meta span');
    assert(own[0][0] === '\u00A9' && own[0][1] < own[own.length - 1][1], `Licenses: Usugami's copyright reads left to right: ${JSON.stringify(own)}`);
    // A line of English (lang="en", from another project's licence) is a left-to-right paragraph: its full stop is at its end.
    const others = await page.$$eval('.license-meta[lang="en"]', (els) => els.map((e) => [e.textContent.slice(0, 12), getComputedStyle(e).direction]));
    assert(others.length >= 5 && others.every(([, d]) => d === 'ltr'), `Licenses: the credit lines in English read left to right: ${JSON.stringify(others)}`);
  }, { viewport: { width: 360, height: 800 } });
}

async function checkMissingStrings() {
  // 16. When the language's own strings can't be loaded the screens are English, and the page reads left to right
  //     with them (an English sentence is not turned round); they come back right to left with the language's strings.
  const read = (page) => page.evaluate(() => [document.documentElement.lang, document.documentElement.dir, getComputedStyle(document.body).direction, document.querySelector('.ui-topbar-title')?.textContent].join('|'));
  const lost = /ERR_FAILED|Failed to load resource|Failed to fetch dynamically imported module/;
  await inLanguage('ar', async (page, url) => {
    await page.route('**/locales/ar/common.js', (route) => route.abort());
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    const [lang, dir, direction, title] = (await read(page)).split('|');
    assert(lang === 'en' && dir === 'ltr' && direction === 'ltr', `Arabic saved, its strings missing: lang ${lang}, dir ${dir}, direction ${direction} (title "${title}")`);
    assert(/[A-Za-z]/.test(await page.evaluate(() => document.body.innerText)), 'the screens are in English');
    await page.unroute('**/locales/ar/common.js');
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    assert((await read(page)).startsWith('ar|rtl|rtl|'), `with the strings back it is Arabic again: ${await read(page)}`);
  }, { allowConsole: [lost] });
  // Choosing Arabic while its strings can't be fetched: the same.
  await inLanguage('en', async (page, url) => {
    await page.route('**/locales/ar/*.js', (route) => route.abort());
    await page.goto(url + 'app/#/settings');
    await page.waitForSelector('html[data-ready="true"]');
    await page.evaluate(async () => { await (await import('./js/core/i18n.js')).setLanguage('ar'); });
    const [lang, dir, direction] = (await read(page)).split('|');
    assert(lang === 'en' && dir === 'ltr' && direction === 'ltr', `choosing Arabic with its strings missing: lang ${lang}, dir ${dir}, direction ${direction}`);
  }, { allowConsole: [lost] });
}

// ---- Run ----

await test('dir and lang at first paint, kept through a reload and a change', checkFirstPaint);
await test('the mirrored icons are the app\'s', checkMirroredIcons);
await test('no sideways overflow on the first screens in Arabic', checkNoOverflow, { all: true });
await test('numbers are 0-9 in Arabic', checkDigits);
await test('a Latin name in Arabic text is isolated, and nowhere else', checkIsolation, { all: true });
await test('a tool slides in from the end edge', checkSlide, { all: true });
await test('menus open at the start edge and stay in the window', checkMenus, { all: true });
await test('the four arrows keep their sides and move things the way they point', checkNudges, { all: true });
await test('page numbers stamp the same place in Arabic as in English', checkStamp);
await test('a zoomed page scrolls to its right edge and zooming keeps the middle', checkZoomed, { all: true });
await test('a row of pages starts at the right, and its keys and scrolling follow', checkStrip, { all: true });
await test('a slider is mirrored as a whole', checkSlider);
await test('page lists are left to right and read Arabic digits', checkPageList);
await test('a file name is read in its own direction, and only a file name', checkUserNames, { all: true });
await test('Latin names and signs inside the Arabic screens read in their own order', checkAboutNames, { all: true });
await test('missing language strings leave English left to right, and Arabic comes back right to left', checkMissingStrings, { all: true });

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);

