// The website pages (Home, Download, Privacy, the tool pages, 404), tools/check-site.mjs and
// tools/build-tool-pages.mjs.
//
//   node tests/site.test.mjs
//
// Each page is opened in the sub-folder (as on GitHub Pages) at 320, 412, 768 and 1280 px wide in
// Chromium, and at phone size in Firefox and WebKit (the tool pages, all made from one template, at
// 320 px in Chromium; two of them in the other runs): no errors or outside requests, no horizontal
// scrolling, every image loads, every internal link and #anchor resolves, headings in order, touch
// targets, the menu, the theme from the web app's settings, no Referer sent to other sites, Home's
// feature rows full and its screenshots as WebP (and how many bytes of images a phone loads),
// Download's code blocks, and screenshots (light and dark) in tests/output/. The 404 page is also
// opened through a proxy at usugami.com and github.io addresses. Before that, the checker is run
// on the website pages and on a site with mistakes, and the pages' content is checked: the links
// every footer must have (the website's source code and third-party notices), the canonical and
// Open Graph tags, the structured data, the sitemap and robots.txt, the tool pages being as
// tools/build-tool-pages.mjs makes them (Home linking to each tool's, and a page about one kind of
// file following its tool's), the mistakes in tools/tool-pages.mjs and in Home's cards the script
// refuses, Home's features in the web app's sections and order (core/tools.js's SECTIONS, with a
// note on each tool only the Android app has), what Home and Download must say, what the pages say of the Android app (its facts as of 4.5.1; with ../pdfer,
// compared with its README, version, changelog, languages and PRIVACY.md), and a Privacy page that
// describes every kind of browser storage the web app's code uses and exactly the tool choices it
// saves.
import { chromium } from 'playwright';
import { withPage, root, outputDir, APP_TAG } from './harness.mjs';
import { checkSite, stripJsComments } from '../tools/check-site.mjs';
import { startServer } from '../tools/serve.mjs';
import { buildToolPages, buttonLabel } from '../tools/build-tool-pages.mjs';
import { TOOL_PAGES } from '../tools/tool-pages.mjs';
import { TOOLS, MOVED_TOOLS, SECTIONS } from '../site/app/js/core/tools.js';
import common from '../site/app/locales/en/common.js';
import signStrings from '../site/app/locales/en/sign.js';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// The tool pages (usugami.com/merge-pdf/ and so on), as tools/build-tool-pages.mjs makes them.
const TOOL_PAGE_LIST = buildToolPages().pages;

const PAGES = [
  { name: 'home', path: '' },
  { name: 'download', path: 'download/' },
  { name: 'privacy', path: 'privacy/' },
  ...TOOL_PAGE_LIST.map((t) => ({ name: t.slug, path: `${t.slug}/`, tool: true })),
  // GitHub Pages serves 404.html for unknown addresses at any depth.
  { name: '404', path: 'no/such/page/here', status: 404 },
];

// The tool pages all come from one template: the smallest phone opens every one of them; the other
// runs open two, the tool's page and the page about one kind of file or job (variantOf) with the
// longest heading.
const longestHeading = (list) => list.reduce((a, b) => (TOOL_PAGES[b.id].h1.length > TOOL_PAGES[a.id].h1.length ? b : a));
const SAMPLE_TOOL_PAGES = new Set([TOOL_PAGE_LIST.filter((t) => !t.variantOf), TOOL_PAGE_LIST.filter((t) => t.variantOf)].filter((l) => l.length).map((l) => longestHeading(l).slug));
const pagesFor = (run) => (run.browser === 'chromium' && run.viewport.width === 320 ? PAGES : PAGES.filter((p) => !p.tool || SAMPLE_TOOL_PAGES.has(p.name)));

// The smallest phone, a common one, a tablet and a laptop; dark screenshots at 320, 412 and 1280.
const RUNS = [
  { browser: 'chromium', viewport: { width: 320, height: 640 } },
  { browser: 'chromium', viewport: { width: 412, height: 915 } },
  { browser: 'chromium', viewport: { width: 768, height: 1024 } },
  { browser: 'chromium', viewport: { width: 1280, height: 800 } },
  { browser: 'firefox', viewport: { width: 360, height: 740 } },
  { browser: 'webkit', viewport: { width: 360, height: 740 } },
];

/** The web app's languages (site/app/locales/languages.js): [{ code, dir }], in its order. */
function webLanguages() {
  const source = stripJsComments(readFileSync(join(root, 'site', 'app', 'locales', 'languages.js'), 'utf8'));
  const list = source.match(/LANGUAGES\s*=\s*\[[\s\S]*?\]/)?.[0] ?? '';
  return [...list.matchAll(/code:\s*'([^']+)'[^}]*?dir:\s*'(ltr|rtl)'/g)].map((m) => ({ code: m[1], dir: m[2] }));
}
/** English names of language codes, as Home writes them ("pt" is Portuguese, said "Brazilian Portuguese" for the Android app). */
const languageName = (code) => new Intl.DisplayNames(['en'], { type: 'language' }).of(code);

const SOURCE = 'https://github.com/Nath-Goa/usugami-website';
const NOTICES = 'https://github.com/Nath-Goa/usugami-website/blob/main/THIRD_PARTY_NOTICES.md';

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

// ---------- The checker on the website pages ----------

{
  const only = ['index.html', 'download', 'privacy', '404.html', 'assets', ...TOOL_PAGE_LIST.map((t) => t.slug)].map((p) => join(root, 'site', p));
  const { problems, files } = checkSite({ only, requireCsp: true });
  check(files.length >= 6 + TOOL_PAGE_LIST.length, `check-site saw only ${files.length} files`);
  check(!problems.length, 'check-site found problems in the website pages:\n' + problems.map((p) => `  ${p.file}:${p.line} ${p.message}`).join('\n'));
  console.log(`check-site: ${files.length} website files, ${problems.length} problems`);
}

// ---------- The checker on a site with mistakes ----------

await testChecker();

// ---------- What the pages must say ----------

checkContent();

// ---------- The tool pages' rules ----------

checkToolPageRules();
await checkToolPageLabels();

// ---------- The pages in browsers ----------

for (const run of RUNS) {
  const label = `${run.browser} ${run.viewport.width}x${run.viewport.height}`;
  const started = performance.now();
  const pages = pagesFor(run);
  await withPage(async (page, url, context) => {
    for (const p of pages) {
      if (p.status === 404) await check404(context, url, p, run, label);
      else await checkPage(page, url, p, run, label);
    }
    if (run.browser === 'chromium' && run.viewport.width === 320) {
      await checkMenu(page, url, label);
      await checkTheme(page, url, label);
    }
    if (run.browser !== 'chromium' || run.viewport.width === 320) await checkReferrer(page, url, context, label, pages);
    if (run.browser === 'chromium' && run.viewport.width === 412) await checkHomeBytes(page, url, label);
    if (run.browser === 'chromium' && run.viewport.width === 1280) {
      await checkWideNav(page, url, label);
      // The widths between the runs' where the feature cards change from two to three a row.
      for (const width of [720, 900, 1079, 1080, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(url, { waitUntil: 'load' });
        await checkFeatureRows(page, `chromium ${width}x800 home`);
      }
      await page.setViewportSize(run.viewport);
      await checkShortWindows(page, url);
    }
    if (run.browser === 'chromium' && [320, 412, 1280].includes(run.viewport.width)) await checkDarkScreenshots(page, url, pages);
    for (const p of pages) await screenshot(context, url, p, run);
  }, { browser: run.browser, viewport: run.viewport });
  console.log(`${label}: checked ${pages.length} pages in ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

// ---------- The 404 page on the real addresses ----------

await check404Hosts();

if (failures.length) {
  throw new Error(`${failures.length} problem${failures.length === 1 ? '' : 's'}:\n- ` + failures.join('\n- '));
}
console.log('site.test.mjs: all checks passed');

// ---------- Page checks ----------

async function checkPage(page, url, p, run, label) {
  const where = `${label} ${p.name}`;
  const res = await page.goto(url + p.path, { waitUntil: 'load' });
  check(res.status() === 200, `${where}: status ${res.status()}`);
  await checkLoaded(page, url, where, run);
  if (p.name === 'home') {
    // checkLoaded loaded every image: the screenshots come as WebP (PNG only as a fallback).
    const shots = await page.evaluate(() => [...document.querySelectorAll('picture img')].map((i) => i.currentSrc));
    check(shots.length === 7 && shots.every((s) => s.endsWith('.webp')), `${where}: screenshots not shown as WebP: ${shots.join(', ')}`);
    await checkFeatureRows(page, where);
  }
  if (p.tool || p.name === 'download' || p.name === 'home') {
    const drafts = await page.locator('[data-feedback] a').evaluateAll((links) => links.map((link) => {
      const u = new URL(link.href);
      return [u.protocol, u.hostname, u.pathname, [...u.searchParams]];
    }));
    const body = ['body', "I'd like to use Usugami to…"];
    const subject = 'A tool for Usugami';
    const expected = [
      ['mailto:', '', 'support@usugami.com', [['subject', subject], body]],
      ['https:', 'github.com', '/Nath-Goa/usugami/discussions/new', [['category', 'ideas'], ['title', subject], body]],
    ];
    check(JSON.stringify(drafts) === JSON.stringify(expected), where + ': missing or misdirected feedback drafts');
  }
  if (p.name === 'download') await checkDownloadBlocks(page, where);
}

/**
 * Home's feature groups (1, 2, 4, 4, 5, 4 and 12 cards) leave no row part filled: each row of cards
 * reaches both edges of its grid, at one, two or three cards to a row.
 */
async function checkFeatureRows(page, where) {
  const groups = await page.evaluate(() => [...document.querySelectorAll('.feature-grid')].map((grid) => {
    const g = grid.getBoundingClientRect();
    const rows = new Map();
    for (const li of grid.children) {
      const r = li.getBoundingClientRect();
      const top = Math.round(r.top);
      rows.set(top, [...(rows.get(top) ?? []), r]);
    }
    return {
      name: grid.closest('[aria-labelledby]')?.getAttribute('aria-labelledby'),
      rows: [...rows.values()].map((rs) => ({
        cards: rs.length,
        start: Math.min(...rs.map((r) => r.left)) - g.left,
        end: g.right - Math.max(...rs.map((r) => r.right)),
      })),
    };
  }));
  check(groups.length === 7, `${where}: ${groups.length} feature groups, expected 7`);
  for (const g of groups) {
    const gaps = g.rows.filter((r) => r.start > 1 || r.end > 1);
    check(!gaps.length, `${where}: ${g.name} has rows that don't fill the width (cards per row ${g.rows.map((r) => r.cards).join('+')}; gaps ${gaps.map((r) => `${r.start.toFixed(0)}/${r.end.toFixed(0)}px`).join(', ')})`);
  }
}

/**
 * Download: a code block that scrolls sideways can be focused (WebKit doesn't focus scrollers by
 * itself), the lines to paste wrap instead, and the Obtainium link's "(the main edition)" stays
 * whole, under the link's text when it doesn't fit beside it.
 */
async function checkDownloadBlocks(page, where) {
  const pres = await page.evaluate(() => [...document.querySelectorAll('pre')].map((pre) => {
    pre.focus();
    return {
      label: pre.getAttribute('aria-label') ?? pre.textContent.slice(0, 30),
      scrolls: pre.scrollWidth > pre.clientWidth + 1,
      paste: pre.classList.contains('select-all'),
      focusable: document.activeElement === pre && pre.tabIndex === 0,
      named: pre.getAttribute('role') === 'region' && !!pre.getAttribute('aria-label'),
    };
  }));
  for (const p of pres) {
    if (p.paste) check(!p.scrolls, `${where}: the lines to paste (${p.label}) scroll sideways instead of wrapping`);
    else if (p.scrolls) check(p.focusable && p.named, `${where}: code block "${p.label}" scrolls sideways but can't be focused or has no name`);
  }
  const note = await page.evaluate(() => {
    const n = document.querySelector('#obtainium .link-note');
    if (!n) return null;
    const r = n.getBoundingClientRect();
    return { height: r.height, line: parseFloat(getComputedStyle(n).lineHeight), left: r.left, textLeft: n.parentElement.getBoundingClientRect().left };
  });
  check(note, `${where}: no "(the main edition)" note in the Obtainium links`);
  if (note) {
    check(note.height < note.line * 1.5, `${where}: "(the main edition)" breaks over lines (${note.height.toFixed(0)}px tall)`);
    check(note.left >= note.textLeft - 0.5, `${where}: "(the main edition)" starts left of the link's text`);
  }
}

/** Links to other sites send no Referer (meta referrer no-referrer): try the footer's source link. */
async function checkReferrer(page, url, context, label, pages) {
  const seen = [];
  const handler = async (route) => {
    seen.push({ url: route.request().url(), referer: (await route.request().allHeaders()).referer ?? '' });
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title><p>stub</p>' });
  };
  await context.route('https://github.com/**', handler);
  try {
    for (const p of pages) {
      if (p.status) continue;
      await page.goto(url + p.path, { waitUntil: 'load' });
      await Promise.all([page.waitForURL(SOURCE), page.locator(`footer a[href="${SOURCE}"]`).click()]);
    }
  } finally {
    await context.unroute('https://github.com/**', handler);
  }
  const sent = seen.filter((s) => s.referer);
  check(seen.length >= 3 && !sent.length, `${label} referrer: ${seen.length} requests to github.com, with Referer: ${sent.map((s) => `${s.url} <- ${s.referer}`).join('; ')}`);
}

/**
 * Home on a phone, as a visitor scrolls through it: the images it downloads stay small (the
 * screenshots are WebP; as PNGs they are 605 KiB). The hidden hero pictures aren't downloaded.
 */
async function checkHomeBytes(page, url, label) {
  await page.goto(url, { waitUntil: 'load' });
  const images = await page.evaluate(async () => {
    for (let y = 0; y <= document.documentElement.scrollHeight; y += 400) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 30));
    }
    await Promise.all([...document.querySelectorAll('.shots img')].map((i) => i.decode().catch(() => {})));
    const sizes = new Map();
    for (const e of performance.getEntriesByType('resource')) {
      if (/\.(png|webp|jpe?g|svg|gif|avif)$/.test(new URL(e.name).pathname)) sizes.set(e.name, e.encodedBodySize);
    }
    return [...sizes];
  });
  const total = images.reduce((sum, [, size]) => sum + size, 0);
  check(images.some(([name]) => name.endsWith('.webp')) && !images.some(([name]) => /screenshots\/\w+\.png$/.test(name)), `${label} home: screenshots not loaded as WebP: ${images.map(([n]) => n.slice(url.length)).join(', ')}`);
  check(total > 50_000 && total < 170_000, `${label} home: ${(total / 1024).toFixed(0)} KiB of images on a phone, expected under 166 KiB (${images.map(([n, s]) => `${n.slice(url.length)} ${s}`).join(', ')})`);
  console.log(`${label} home: ${(total / 1024).toFixed(0)} KiB of images (${images.length} files)`);
}

/**
 * The 404 page at the site's real addresses, through a proxy: on usugami.com (and www) the site is
 * at the root, even for an address starting with the old sub-folder; on github.io it is in the
 * sub-folder. Its base, both stylesheets and its three buttons must work.
 */
async function check404Hosts() {
  const atRoot = await startServer({});
  const inFolder = await startServer({ prefix: 'usugami-website' });
  const cases = [
    [atRoot, 'http://usugami.com/usugami-website/app/x', 'http://usugami.com/'],
    [atRoot, 'http://usugami.com/usugami-website/download/', 'http://usugami.com/'],
    [atRoot, 'http://www.usugami.com/usugami-website/', 'http://www.usugami.com/'],
    [atRoot, 'http://usugami.com/nope/deeper', 'http://usugami.com/'],
    [inFolder, 'http://nath-goa.github.io/usugami-website/a/b/c', 'http://nath-goa.github.io/usugami-website/'],
  ];
  try {
    for (const server of [atRoot, inFolder]) {
      const origin = new URL(server.url).origin;
      const browser = await chromium.launch({ proxy: { server: origin } });
      try {
        const page = await browser.newPage();
        for (const [, address, base] of cases.filter(([s]) => s === server)) {
          const where = `404 at ${address}`;
          const res = await page.goto(address, { waitUntil: 'load' });
          check(res.status() === 404, `${where}: status ${res.status()}`);
          const info = await page.evaluate(() => ({
            base: document.baseURI,
            sheets: [...document.styleSheets].map((s) => { try { return s.cssRules.length; } catch { return 0; } }),
            background: getComputedStyle(document.body).backgroundColor,
            links: [...document.querySelectorAll('.btn-row a, .brand')].map((a) => a.href),
            skip: document.querySelector('.skip-link')?.href,
          }));
          check(info.base === base, `${where}: base is ${info.base}, expected ${base}`);
          check(info.sheets.length === 2 && info.sheets.every((n) => n > 0), `${where}: stylesheets didn't load (${info.sheets.join(', ')} rules)`);
          check(info.background !== 'rgba(0, 0, 0, 0)', `${where}: the page isn't styled`);
          check(info.links.length === 4 && info.links.every((l) => l.startsWith(base)), `${where}: links ${info.links.join(', ')}`);
          check(info.skip === address + '#main', `${where}: the skip link leads to ${info.skip}, expected ${address}#main`);
          for (const link of info.links) {
            const status = (await fetch(origin + new URL(link).pathname, { redirect: 'manual' })).status;
            check(status === 200, `${where}: ${link} answers ${status}`);
          }
        }
      } finally {
        await browser.close();
      }
    }
    console.log(`404 page: right root at ${cases.length} addresses on usugami.com and github.io`);
  } finally {
    await atRoot.close();
    await inFolder.close();
  }
}

/**
 * A full-page screenshot for review in tests/output/. WebKit's screenshots add a style element,
 * which the pages' Content-Security-Policy refuses (and reports): take those in a context that
 * bypasses it.
 */
async function screenshot(context, url, p, run) {
  const ctx = run.browser === 'webkit'
    ? await context.browser().newContext({ viewport: run.viewport, isMobile: true, hasTouch: true, bypassCSP: true })
    : context;
  const page = await ctx.newPage();
  await page.goto(url + p.path, { waitUntil: 'load' });
  await page.evaluate(async () => {
    for (const img of document.images) img.loading = 'eager';
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
  });
  await page.screenshot({ path: await outPath(`site-${p.name}-${run.browser}-${run.viewport.width}.png`), fullPage: true, caret: 'initial' });
  await page.close();
  if (ctx !== context) await ctx.close();
}

async function check404(context, url, p, run, label) {
  const where = `${label} 404`;
  // A second page, so the expected "404 Not Found" of the page itself isn't reported as an error;
  // outside requests are still caught by the harness (context-wide).
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/status of 404/.test(m.text()) && (!m.location().url || m.location().url === url + p.path)) return;
    errors.push(`console error: ${m.text()}`);
  });
  page.on('response', (r) => { if (r.status() >= 400 && r.url() !== url + p.path) errors.push(`${r.status()} for ${r.url()}`); });
  const res = await page.goto(url + p.path, { waitUntil: 'load' });
  check(res.status() === 404, `${where}: status ${res.status()}, expected 404`);
  // Links on the 404 page lead to the site's root, however deep the missing address was.
  const links = await page.evaluate(() => ({
    home: document.querySelector('.notfound a.btn-filled')?.href,
    brand: document.querySelector('.brand')?.href,
    download: [...document.querySelectorAll('.notfound a')].find((a) => a.href.endsWith('download/'))?.href,
    css: getComputedStyle(document.body).backgroundColor,
    base: document.baseURI,
  }));
  check(links.home === url, `${where}: home link is ${links.home}, expected ${url}`);
  check(links.brand === url, `${where}: brand link is ${links.brand}, expected ${url}`);
  check(links.download === url + 'download/', `${where}: download link is ${links.download}`);
  check(links.base === url, `${where}: base is ${links.base}, expected ${url}`);
  check(links.css !== 'rgba(0, 0, 0, 0)', `${where}: the stylesheet didn't load (no body background)`);
  await checkLoaded(page, url, where, run);
  // The skip link: followed with the keyboard, it stays on this address (a plain "#main" would lead to Home, because of the <base>).
  if (await page.locator('.skip-link').count()) {
    await page.locator('.skip-link').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.hash === '#main', null, { timeout: 5000 }).catch(() => {});
    const now = await page.evaluate(() => location.href);
    check(now === url + p.path + '#main', `${where}: the skip link leads to ${now}, expected ${url + p.path}#main`);
  }
  check(!errors.length, `${where}: ${errors.join('; ')}`);
  await page.close();
}

/** The checks every page gets. */
async function checkLoaded(page, url, where, run) {
  const info = await page.evaluate(async () => {
    // Load the lazy images too, then see that each one decoded.
    const imgs = [...document.images];
    for (const img of imgs) img.loading = 'eager';
    await Promise.all(imgs.map((img) => img.decode().catch(() => {})));
    const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => ({ level: Number(h.tagName[1]), text: h.textContent.trim() }));
    // A link to this very page (the 404 page's skip link has its address, which answers 404): its #anchor is looked for here.
    const anchors = [...document.querySelectorAll('a[href]')].map((a) => ({ href: a.href, raw: a.getAttribute('href'), own: a.href.split('#')[0] === location.href.split('#')[0] }));
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    const resources = [
      ...[...document.querySelectorAll('link[href]')].filter((l) => !/alternate|canonical/.test(l.rel)).map((l) => l.href),
      ...[...document.querySelectorAll('[src]')].map((e) => e.src),
    ];
    return {
      lang: document.documentElement.lang,
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.content,
      viewport: document.querySelector('meta[name="viewport"]')?.content,
      themeColor: document.querySelectorAll('meta[name="theme-color"]').length,
      icon: !!document.querySelector('link[rel="icon"]'),
      mains: document.querySelectorAll('main').length,
      // The skip link: the body's first child, leading to this very page's <main> (a <base> element
      // would send "#main" to another page: the 404 page has one).
      skip: (() => {
        const a = document.body.firstElementChild;
        const main = document.querySelector('main');
        return a?.matches('a.skip-link') ? { here: a.href === location.href.split('#')[0] + '#' + (main?.id ?? ''), main: main?.id } : null;
      })(),
      scrollWidth: document.documentElement.scrollWidth,
      width: document.documentElement.clientWidth,
      images: imgs.map((i) => ({ src: i.currentSrc || i.src, ok: i.complete && i.naturalWidth > 0, w: i.getAttribute('width'), h: i.getAttribute('height'), alt: i.getAttribute('alt') })),
      headings,
      anchors,
      ids,
      resources,
      cookie: document.cookie,
      stored: (() => { try { return localStorage.length; } catch { return 0; } })(),
    };
  });
  check(info.lang === 'en', `${where}: <html lang> is "${info.lang}"`);
  check(info.title && info.description, `${where}: missing title or meta description`);
  check(/width=device-width/.test(info.viewport || ''), `${where}: missing viewport meta`);
  check(info.themeColor >= 1 && info.icon, `${where}: missing theme-color or icon`);
  check(info.mains === 1, `${where}: ${info.mains} <main> elements`);
  check(info.skip?.main === 'main', `${where}: the body should start with a skip link (a.skip-link) to <main id="main">`);
  check(!info.skip || info.skip.here, `${where}: the skip link doesn't lead to #main of this page (a <base> element moves a "#main" link to another page)`);
  check(info.scrollWidth <= info.width, `${where}: scrolls sideways (${info.scrollWidth} > ${info.width})`);
  check(info.cookie === '', `${where}: sets a cookie`);
  check(info.stored === 0, `${where}: wrote to localStorage`);
  for (const img of info.images) {
    check(img.ok, `${where}: image didn't load: ${img.src}`);
    check(img.w && img.h, `${where}: image without width and height: ${img.src}`);
    check(img.alt !== null, `${where}: image without alt: ${img.src}`);
  }
  // Headings: one h1 first, and no level skipped on the way down.
  const levels = info.headings.map((h) => h.level);
  check(levels[0] === 1 && levels.filter((l) => l === 1).length === 1, `${where}: needs exactly one h1, first (${levels.join(',')})`);
  for (let i = 1; i < levels.length; i++) {
    check(levels[i] <= levels[i - 1] + 1, `${where}: heading "${info.headings[i].text}" (h${levels[i]}) skips a level after h${levels[i - 1]}`);
  }
  // Internal links and resources: each must load, and #anchors must exist on their page.
  const origin = new URL(url).origin;
  const targets = new Map();
  for (const a of info.anchors) {
    if (!a.href.startsWith(origin)) {
      check(!/^http:\/\//.test(a.href), `${where}: insecure link ${a.href}`);
      continue;
    }
    check(a.href.startsWith(url), `${where}: link ${a.raw} leaves the site's folder (${a.href})`);
    const u = new URL(a.href);
    const hash = decodeURIComponent(u.hash.slice(1));
    if (a.own) {
      if (hash && !hash.startsWith('/')) check(info.ids.includes(hash), `${where}: anchor #${hash} missing on this page`);
      continue;
    }
    u.hash = '';
    if (!targets.has(u.href)) targets.set(u.href, new Set());
    if (hash && !hash.startsWith('/')) targets.get(u.href).add(hash);
  }
  for (const r of info.resources) if (r.startsWith(origin) && !targets.has(r)) targets.set(r, new Set());
  for (const [target, hashes] of targets) {
    const res = await page.request.get(target);
    check(res.status() === 200, `${where}: ${target.slice(url.length) || './'} gives ${res.status()}`);
    if (!hashes.size) continue;
    const html = await res.text();
    for (const h of hashes) check(new RegExp(`\\sid="${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(html), `${where}: anchor #${h} missing on ${target.slice(url.length) || './'}`);
  }
  // On phones, the things people tap are at least 48 px tall.
  if (run.viewport.width < 600) {
    const small = await page.evaluate(() => [...document.querySelectorAll('.btn, .nav-menu > summary, .toc a, .footer-links a, .link-list a, .brand, .disclosure > summary, .feature-top:has(.feature-link)')]
      .filter((e) => e.offsetParent !== null && !e.closest('[hidden]'))
      .map((e) => ({ text: e.textContent.trim().slice(0, 40), h: e.getBoundingClientRect().height }))
      .filter((e) => e.h < 47.5));
    check(!small.length, `${where}: touch targets under 48 px: ${small.map((s) => `"${s.text}" ${s.h.toFixed(0)}px`).join(', ')}`);
  }
  await checkCoffee(page, where, run);
}

/**
 * The "Buy me a coffee" button: an ordinary link to Usugami's page there, in the footer, that
 * stays at the bottom corner of the window as the page scrolls: round with the cup alone on
 * phones and in windows under 480 px high, with its words in larger ones, at least 48 px to tap, and clear of the footer's last line
 * at the end of the page.
 */
async function checkCoffee(page, where, run) {
  const at = (top) => page.evaluate((y) => {
    scrollTo({ top: y === 'end' ? document.documentElement.scrollHeight : 0, behavior: 'instant' });
    const a = document.querySelector('a.coffee-float');
    if (!a) return null;
    const r = a.getBoundingClientRect();
    const style = getComputedStyle(a);
    const root = document.documentElement;
    return {
      href: a.getAttribute('href'), target: a.getAttribute('target'), name: a.textContent.trim(), inFooter: !!a.closest('footer'),
      icon: !!a.querySelector('svg[aria-hidden="true"]'), position: style.position, colors: `${style.color} on ${style.backgroundColor}`,
      right: Math.round(root.clientWidth - r.right), bottom: Math.round(root.clientHeight - r.bottom),
      top: r.top, width: r.width, height: r.height, words: a.querySelector('span').getBoundingClientRect().width,
      // What a tap in its middle reaches.
      tappable: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('a') === a,
      footerEnd: document.querySelector('.footer-grid').getBoundingClientRect().bottom,
    };
  }, top);
  const start = await at('start');
  check(start, `${where}: no "Buy me a coffee" button (a.coffee-float)`);
  if (!start) return;
  check(start.href === 'https://buymeacoffee.com/usugami' && start.target === null && start.name === 'Buy me a coffee' && start.icon && start.inFooter,
    `${where}: the coffee button should be a plain link to https://buymeacoffee.com/usugami in the footer, named "Buy me a coffee" with its cup: ${JSON.stringify(start)}`);
  check(start.position === 'fixed' && start.right === 16 && start.bottom === 16, `${where}: the coffee button isn't fixed 16 px from the bottom corner (${start.position}, ${start.right}, ${start.bottom})`);
  check(start.colors === 'rgb(0, 0, 0) on rgb(255, 221, 0)', `${where}: the coffee button should be black on Buy Me a Coffee's yellow: ${start.colors}`);
  check(start.width >= 47.5 && start.height >= 47.5, `${where}: the coffee button is ${start.width} x ${start.height}, under 48 px`);
  if (run.viewport.width < 600 || run.viewport.height < 480) check(start.words <= 1 && Math.abs(start.width - start.height) < 0.5, `${where}: on a phone the coffee button should be round, its words hidden (${start.width} x ${start.height}, words ${start.words})`);
  else check(start.words > 80 && start.width > start.words + 40, `${where}: from 600 x 480 px the coffee button should show its words (${start.width} wide, words ${start.words})`);
  check(start.tappable, `${where}: something covers the coffee button`);
  const end = await at('end');
  check(end.right === 16 && end.bottom === 16 && end.tappable, `${where}: the coffee button moved or is covered at the end of the page (${end.right}, ${end.bottom})`);
  check(end.footerEnd <= end.top + 0.5, `${where}: the footer's last line (${end.footerEnd}) is under the coffee button (${end.top})`);
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
}

/** Phones: the compact menu opens without JavaScript (<details>) and holds the four links. */
async function checkMenu(page, url, label) {
  const where = `${label} menu`;
  await page.goto(url, { waitUntil: 'load' });
  check(!(await page.locator('.nav-wide').isVisible()), `${where}: the wide navigation shows on a phone`);
  const summary = page.locator('.nav-menu > summary');
  check(await summary.isVisible(), `${where}: no menu button`);
  check((await summary.textContent()).includes('Menu'), `${where}: the menu button has no name`);
  await summary.click();
  const links = page.locator('.nav-menu .nav-list a');
  check(await links.count() === 4, `${where}: ${await links.count()} links in the menu`);
  check(await links.first().isVisible(), `${where}: menu links not shown after tapping Menu`);
  check(await page.locator('.nav-menu a[aria-current="page"]').textContent() === 'Home', `${where}: Home isn't marked as the current page`);
  await page.locator('.nav-menu .nav-list a', { hasText: 'Privacy' }).click();
  await page.waitForURL(url + 'privacy/');
  // Keyboard: the skip link comes first and leads to the content.
  await page.goto(url, { waitUntil: 'load' });
  await page.keyboard.press('Tab');
  check(await page.evaluate(() => document.activeElement?.classList.contains('skip-link')), `${where}: the first Tab doesn't reach the skip link`);
  await page.keyboard.press('Enter');
  check(await page.evaluate(() => location.hash === '#main'), `${where}: the skip link doesn't go to #main`);
  // The screenshots row scrolls sideways on its own, without the page scrolling.
  const row = await page.evaluate(() => {
    const ul = document.querySelector('.shots');
    return { scrolls: ul.scrollWidth > ul.clientWidth, page: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
  });
  check(row.scrolls && row.page, `${where}: the screenshots row should be swipeable on phones`);
}

async function checkWideNav(page, url, label) {
  const where = `${label} navigation`;
  await page.goto(url + 'download/', { waitUntil: 'load' });
  check(await page.locator('.nav-wide').isVisible(), `${where}: the navigation links are hidden on a wide screen`);
  check(!(await page.locator('.nav-menu').isVisible()), `${where}: the phone menu shows on a wide screen`);
  check(await page.locator('.nav-wide a[aria-current="page"]').textContent() === 'Download', `${where}: Download isn't marked as the current page`);
  // Wide screens can be touch screens too (a tablet held sideways): the same 48 px.
  const small = await page.evaluate(() => [...document.querySelectorAll('.nav-wide a, .footer-links a, .link-list a, .toc a, .btn')]
    .filter((e) => e.offsetParent !== null && !e.closest('[hidden]'))
    .map((e) => ({ text: e.textContent.trim().slice(0, 40), h: e.getBoundingClientRect().height }))
    .filter((e) => e.h < 47.5));
  check(!small.length, `${where}: targets under 48 px: ${small.map((s) => `"${s.text}" ${s.h.toFixed(0)}px`).join(', ')}`);
  // The editions line up row by row.
  const tops = await page.evaluate(() => [...document.querySelectorAll('.compare dl > div:nth-child(7)')].map((d) => Math.round(d.getBoundingClientRect().top)));
  check(tops.length === 3 && new Set(tops).size === 1, `${where}: the editions' rows don't line up (${tops.join(', ')})`);
}

/** The pages follow the theme chosen in the web app (localStorage usugami.settings), else the device. */
async function checkTheme(page, url, label) {
  const where = `${label} theme`;
  const bg = () => page.evaluate(() => [document.documentElement.dataset.theme || '', getComputedStyle(document.body).backgroundColor, document.querySelector('meta[name="theme-color"]').content]);
  await page.goto(url, { waitUntil: 'load' });
  await page.emulateMedia({ colorScheme: 'light' });
  check((await bg())[1] === 'rgb(241, 236, 250)', `${where}: light background is ${(await bg())[1]}`);
  await page.emulateMedia({ colorScheme: 'dark' });
  check((await bg())[1] === 'rgb(20, 19, 24)', `${where}: dark background is ${(await bg())[1]}`);
  // tokens.css's --u-page (the user's pages and page pictures, as the app's white PdfThumbnail box) stays white.
  const paper = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--u-page').trim().toLowerCase());
  check(await paper() === '#ffffff', `${where}: --u-page is ${await paper()} in dark mode, expected #ffffff`);

  await page.evaluate(() => localStorage.setItem('usugami.settings', JSON.stringify({ appearance: 'light', language: 'en' })));
  await page.reload({ waitUntil: 'load' });
  let [theme, color, meta] = await bg();
  check(theme === 'light' && color === 'rgb(241, 236, 250)' && meta === '#F1ECFA', `${where}: Light in the app's settings gave ${theme} ${color} ${meta}`);

  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => localStorage.setItem('usugami.settings', JSON.stringify({ appearance: 'dark', language: 'en' })));
  await page.goto(url + 'privacy/', { waitUntil: 'load' });
  [theme, color, meta] = await bg();
  check(theme === 'dark' && color === 'rgb(20, 19, 24)' && meta === '#141318', `${where}: Dark in the app's settings gave ${theme} ${color} ${meta}`);
  check(await paper() === '#ffffff', `${where}: --u-page is ${await paper()} with Dark chosen, expected #ffffff`);
  await page.screenshot({ path: await outPath(`site-privacy-chromium-${page.viewportSize().width}-dark-setting.png`), caret: 'initial' });

  for (const bad of ['not json', 'null', '{"appearance":"blue"}', '{"appearance":"system"}']) {
    await page.evaluate((v) => localStorage.setItem('usugami.settings', v), bad);
    await page.reload({ waitUntil: 'load' });
    [theme, color] = await bg();
    check(theme === '' && color === 'rgb(241, 236, 250)', `${where}: settings ${bad} gave ${theme} ${color}`);
  }
  await page.evaluate(() => localStorage.clear());
  await page.emulateMedia({ colorScheme: 'light' });
}

async function checkDarkScreenshots(page, url, pages) {
  await page.emulateMedia({ colorScheme: 'dark' });
  const width = page.viewportSize().width;
  for (const p of pages.filter((x) => !x.status)) {
    await page.goto(url + p.path, { waitUntil: 'load' });
    await page.evaluate(async () => {
      for (const img of document.images) img.loading = 'eager';
      await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    });
    await page.screenshot({ path: await outPath(`site-${p.name}-chromium-${width}-dark.png`), fullPage: true, caret: 'initial' });
    const colors = await page.$eval('a.coffee-float', (a) => `${getComputedStyle(a).color} on ${getComputedStyle(a).backgroundColor}`);
    check(colors === 'rgb(0, 0, 0) on rgb(255, 221, 0)', `${p.name} dark ${width}: the coffee button should be black on Buy Me a Coffee's yellow in the dark theme too: ${colors}`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/**
 * Short windows: under 480 px high (a phone held sideways, a laptop zoomed to 200%) the coffee
 * button is round, with the cup alone; and the Privacy page's sticky section list never has an
 * entry under it (the list stops being sticky in windows too short to hold it above the button).
 */
async function checkShortWindows(page, url) {
  const sizes = [{ width: 740, height: 400 }, { width: 683, height: 384 }, { width: 1280, height: 552 }, { width: 1280, height: 620 }, { width: 1080, height: 630 }, { width: 1280, height: 660 }, { width: 1080, height: 660 }, { width: 1366, height: 700 }];
  for (const size of sizes) {
    await page.setViewportSize(size);
    await page.goto(url + 'privacy/', { waitUntil: 'load' });
    const where = `chromium ${size.width}x${size.height} privacy`;
    for (const y of [800, 1500, 2600]) {
      const r = await page.evaluate((top) => {
        scrollTo({ top, behavior: 'instant' });
        const a = document.querySelector('a.coffee-float').getBoundingClientRect();
        if (!document.querySelector('.doc-toc a')) return { width: a.width, height: a.height, under: ['(no section list on this page)'] };
        const under = [...document.querySelectorAll('.doc-toc a')].filter((l) => {
          const b = l.getBoundingClientRect();
          return b.width && b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top;
        }).map((l) => l.textContent.trim());
        return { width: a.width, height: a.height, under };
      }, y);
      check(!r.under.length, `${where} at ${y}: section links under the coffee button: ${r.under.join(', ')}`);
      if (size.height < 480) check(Math.abs(r.width - 56) < 0.5 && Math.abs(r.height - 56) < 0.5, `${where}: in a window under 480 px high the coffee button should be round (${r.width} x ${r.height})`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

// ---------- Content ----------

/** The text of some HTML: no tags, comments, scripts or styles, spaces collapsed. */
function pageText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

/** The href of every link in some HTML, comments left out. */
function hrefs(html) {
  return [...html.replace(/<!--[\s\S]*?-->/g, ' ').matchAll(/<a\s[^>]*href="([^"]*)"/g)].map((m) => m[1]);
}

/** Checks what the pages must say and link to, from their files. */
function checkContent() {
  const read = (path) => readFileSync(join(root, 'site', path), 'utf8');
  const part = (html, re) => html.match(re)?.[0] ?? '';

  // The tool pages and the sitemap are as tools/build-tool-pages.mjs makes them: run it after
  // changing tools/tool-pages.mjs, or the parts of Download and Home it copies.
  {
    const stale = [...buildToolPages().files].filter(([path, text]) => !existsSync(join(root, 'site', path)) || read(path) !== text).map(([path]) => `site/${path}`);
    check(!stale.length, `out of date (run node tools/build-tool-pages.mjs): ${stale.join(', ')}`);
  }
  const pages = { home: read('index.html'), download: read('download/index.html'), privacy: read('privacy/index.html'), 404: read('404.html') };
  for (const t of TOOL_PAGE_LIST) if (existsSync(join(root, 'site', t.slug, 'index.html'))) pages[t.slug] = read(`${t.slug}/index.html`);

  // Every footer links to the website's source code and its third-party notices (only site/ is
  // deployed, and some licenses ask for their notices to be reachable from it), to the app's, and
  // to the app on Google Play.
  for (const [name, html] of Object.entries(pages)) {
    const links = hrefs(part(html, /<footer[\s\S]*?<\/footer>/));
    for (const l of [SOURCE, NOTICES, 'https://github.com/Nath-Goa/usugami', 'https://play.google.com/store/apps/details?id=io.github.nath_goa.usugami']) check(links.includes(l), `${name}: the footer doesn't link to ${l}`);
    // The "Buy me a coffee" button at the bottom corner of every page: a link, once.
    check(hrefs(html).filter((l) => /buymeacoffee\.com/.test(l)).join() === 'https://buymeacoffee.com/usugami', `${name}: needs one link to https://buymeacoffee.com/usugami (the coffee button)`);
    // Links to other sites don't tell them that the visitor came from Usugami.
    check(/<meta name="referrer" content="no-referrer">/.test(part(html, /<head>[\s\S]*?<\/head>/)), `${name}: no <meta name="referrer" content="no-referrer"> in the head`);
  }

  // The domain is linked: every page the sitemap lists (all but the 404 page) names its address on
  // https://usugami.com/ (canonical), gives link previews (Open Graph) its title, description and
  // the social preview image with its alt text, and says what it is for search results with
  // structured data: the site's name on Home, a breadcrumb from Home on the other pages (the web
  // app's page has none). robots.txt allows every page and names the sitemap.
  const robots = read('robots.txt');
  check(/^Sitemap: https:\/\/usugami\.com\/sitemap\.xml$/m.test(robots), 'robots.txt: no "Sitemap: https://usugami.com/sitemap.xml" line');
  check(/^User-agent: \*$/m.test(robots) && /^Disallow:\s*$/m.test(robots) && !/^Disallow:[ \t]*\S/m.test(robots), 'robots.txt: should let every page be indexed');
  const listed = [...read('sitemap.xml').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  const addresses = ['', 'app/', ...TOOL_PAGE_LIST.map((t) => `${t.slug}/`), 'download/', 'privacy/'].map((p) => `https://usugami.com/${p}`);
  check(JSON.stringify(listed) === JSON.stringify(addresses), `sitemap.xml lists ${listed.join(', ')}; expected ${addresses.join(', ')}`);
  // No two pages share a title, a description or a main heading: search results would show them as one.
  const said = { title: new Map(), description: new Map(), h1: new Map() };
  const sayOnce = (kind, text, name) => {
    if (!text) return;
    check(!said[kind].has(text), `${name}: has the same ${kind} as ${said[kind].get(text)}: "${text}"`);
    said[kind].set(text, name);
  };
  for (const address of addresses) {
    const path = address.slice('https://usugami.com/'.length);
    const name = path.replace(/\/$/, '') || 'home';
    if (!existsSync(join(root, 'site', path, 'index.html'))) { check(false, `${name}: site/${path}index.html is missing`); continue; }
    const head = part(read(`${path}index.html`), /<head>[\s\S]*?<\/head>/).replace(/<!--[\s\S]*?-->/g, ' ');
    const canonical = [...head.matchAll(/<link rel="canonical" href="([^"]*)">/g)].map((m) => m[1]);
    check(canonical.length === 1 && canonical[0] === address, `${name}: needs one <link rel="canonical" href="${address}">, has ${canonical.join(', ') || 'none'}`);
    const og = (p) => head.match(new RegExp(`<meta property="og:${p}" content="([^"]*)">`))?.[1];
    const title = head.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    const description = head.match(/<meta name="description" content="([^"]*)">/)?.[1] ?? '';
    check(title && title.length <= 65, `${name}: the title is ${title.length} characters; search results show about 60`);
    sayOnce('title', title, name);
    sayOnce('description', description, name);
    sayOnce('h1', pageText(part(read(`${path}index.html`), /<h1[\s>][\s\S]*?<\/h1>/)).trim(), name);
    check(description.length >= 50 && description.length <= 160, `${name}: the description is ${description.length} characters; search results show about 160`);
    check(og('url') === address, `${name}: og:url is ${og('url')}, expected ${address}`);
    check(og('title') === title, `${name}: og:title differs from the title`);
    check(og('description') === description, `${name}: og:description differs from the description`);
    check(og('image') === 'https://usugami.com/assets/img/social-preview.png', `${name}: og:image is ${og('image')}`);
    check(!!og('image:alt'), `${name}: no og:image:alt`);
    check(/<meta name="twitter:card" content="summary_large_image">/.test(head), `${name}: no twitter:card`);
    const data = [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } });
    if (path === 'app/') {
      check(!data.length, 'app: no structured data expected on the web app');
    } else if (path === '') {
      check(data.length === 1 && data[0]?.['@type'] === 'WebSite' && data[0].name === 'Usugami' && data[0].url === address, 'home: needs one WebSite structured data, named Usugami, with the url https://usugami.com/');
    } else {
      const items = data.length === 1 && data[0]?.['@type'] === 'BreadcrumbList' ? data[0].itemListElement : [];
      check(items.length === 2 && items[0].item === 'https://usugami.com/' && items[1].item === address && items.every((it, i) => it['@type'] === 'ListItem' && it.position === i + 1 && it.name),
        `${name}: needs one BreadcrumbList from https://usugami.com/ to ${address}`);
    }
  }
  check(existsSync(join(root, 'site', 'assets', 'img', 'social-preview.png')), 'og:image: site/assets/img/social-preview.png is missing');
  check(!/rel="canonical"|og:url|ld\+json/.test(pages[404].replace(/<!--[\s\S]*?-->/g, ' ')), '404: should have no canonical address, Open Graph address or structured data');
  // Without JavaScript, the 404 page's note leads to the home page on the domain, over HTTPS.
  check(hrefs(part(pages[404], /<noscript>\s*<p>[\s\S]*?<\/noscript>/)).includes('https://usugami.com/'), '404: the noscript note should link to https://usugami.com/');

  // Home: the web app first, then the Android app; the features as in the app's README; Download,
  // Privacy, and the website's source.
  {
    const main = part(pages.home, /<main[\s\S]*?<\/main>/);
    const hero = part(main, /<section class="hero"[\s\S]*?<\/section>/);
    check(hrefs(hero)[0] === 'app/', 'home: the first link in the hero should open the web app (app/)');
    check(pageText(hero).includes('Use Usugami in your browser'), 'home: the hero should offer the web app');
    const jobs = part(hero, /<ul class="quick-tasks"[\s\S]*?<\/ul>/);
    for (const [id, task] of [['compress', 'Make a PDF smaller to email'], ['fill-form', 'Fill a PDF form'], ['sign', 'Sign a form'], ['scan', 'Scan a document']]) {
      const link = part(jobs, new RegExp('<a href="app/#/tool/' + id + '">[\\s\\S]*?</a>'));
      check(TOOLS[id] && pageText(link).trim() === task, 'home: no direct tool link for ' + task);
    }
    const links = hrefs(main);
    for (const l of ['app/', 'download/', 'privacy/', SOURCE, NOTICES]) check(links.includes(l), `home: no link to ${l}`);
    const text = pageText(main);
    for (const words of ['Text recognition (OCR)', 'Recent files', 'Share to Usugami', 'never uploaded', 'never leave your device',
      'Usugami watermark', 'Off unless you turn it on', 'Translate PDF', 'Print']) {
      check(text.includes(words), `home: doesn't say "${words}"`);
    }
    checkHomeSections(main);
    // The service worker keeps the app's shell when installed and each tool's files as it is used
    // (site/app/sw.js), so the web app's card promises offline use only for tools used before.
    const webCard = pageText(part(main, /<article class="card way" aria-labelledby="way-web">[\s\S]*?<\/article>/));
    const offline = webCard.split(/(?<=\.)\s+/).filter((s) => /offline/i.test(s));
    check(offline.length && offline.every((s) => /\bused\b/.test(s)), `home: the web app's card should promise offline use only for the tools used once: "${offline.join(' ')}"`);
    // Languages: nine in the Android app (4.5.1) and in the web app (site/app/locales/languages.js,
    // which checkAppFacts compares with the app's locales_config.xml): the card names each of them,
    // and says which are written right to left.
    const webApp = webLanguages();
    const codes = webApp.map((l) => l.code);
    check(codes.includes('en'), `home: couldn't read the web app's languages (${codes.join(', ')})`);
    const englishOnly = codes.length === 1;
    check(text.includes('The web app is in English for now') === englishOnly,
      `home: the Languages card should ${englishOnly ? '' : 'no longer '}say the web app is in English for now (the web app has ${codes.join(', ')})`);
    const languagesCard = pageText(part(main, /<article class="card feature" aria-labelledby="f-languages">[\s\S]*?<\/article>/));
    for (const l of webApp) {
      check(languagesCard.includes(languageName(l.code)), `home: the Languages card doesn't name ${languageName(l.code)}, a language of the web app`);
      check(languagesCard.includes(`${languageName(l.code)} reads right to left`) === (l.dir === 'rtl'), `home: the Languages card should ${l.dir === 'rtl' ? '' : 'not '}say that ${languageName(l.code)} reads right to left`);
    }
    // Text recognition: Home's card and the text-recognition page name every language the web app
    // reads (engine/ocr/languages.js), as its Text language menu names them (locales/en/images.js).
    const ocrKeys = readFileSync(join(root, 'site', 'app', 'js', 'engine', 'ocr', 'languages.js'), 'utf8').match(/OCR_LANGUAGE_NAMES = \{([\s\S]*?)\}/)?.[1] ?? '';
    const imagesEn = readFileSync(join(root, 'site', 'app', 'locales', 'en', 'images.js'), 'utf8');
    const ocrNames = [...ocrKeys.matchAll(/'(ocr_[a-z]+)'/g)].map((m) => imagesEn.match(new RegExp(`\\b${m[1]}: '([^']+)'`))?.[1]);
    const ocrCard = pageText(part(main, /<article class="card feature" aria-labelledby="f-ocr">[\s\S]*?<\/article>/));
    check(ocrNames.length >= 8 && ocrNames.every(Boolean), `home: couldn't read the text languages (${ocrNames.join(', ')})`);
    // The languages the web app's screens come in and its text recognition does not read (Arabic): said so, by name.
    const readCodes = [...(readFileSync(join(root, 'site', 'app', 'js', 'engine', 'ocr', 'languages.js'), 'utf8').match(/OCR_LANGUAGES = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
    check(readCodes.length === ocrNames.length, `home: the text recognition languages (${readCodes.join(', ')}) and their names (${ocrNames.join(', ')}) differ in number`);
    const unread = codes.filter((code) => !readCodes.includes(code)).map(languageName);
    check(unread.includes('Arabic'), `home: couldn't tell which of the web app's languages text recognition doesn't read (${unread.join(', ')})`);
    for (const [where, words] of [['home: the text recognition card', ocrCard], ['ocr-pdf/', JSON.stringify(TOOL_PAGES.ocr)]]) {
      const left = ocrNames.filter((name) => !words.includes(name));
      check(!left.length, `${where} doesn't name ${left.join(', ')}, which the web app's text recognition reads`);
      for (const name of unread) check(words.includes(`${name} is not read`), `${where} doesn't say that ${name} is not read, which the web app's text recognition does not read`);
      for (const code of readCodes) check(!words.includes(`${languageName(code)} is not read`), `${where} says ${languageName(code)} is not read, which the web app's text recognition reads`);
    }
  }

  const guide = part(pages.download, /<section [^>]*id="editions"[\s\S]*?<ul class="editions compare">/);
  for (const [name, words] of [['Usugami Lite', 'smallest'], ['Usugami OCR', 'searchable'], ['Usugami.apk', 'translate']]) {
    check(pageText(guide).split(/\.(?=\s|$)/).some((line) => line.includes(name) && line.toLowerCase().includes(words)),
      'Download: missing help choosing ' + name + ' by task');
  }

  // Each tool's feature card on Home leads to its page (the name is the link), and each tool page
  // opens a tool the web app has, first thing in its hero, and links to Download and Privacy: by
  // the tool's address, or by the old address of a tool another took over (core/tools.js's
  // MOVED_TOOLS: Word to PDF's leads to Documents to PDF), whose button then names the tool it
  // opens. A page about one kind of file a tool takes (variantOf: JPG to PDF, of Images to PDF) has
  // no card on Home: it opens the tool that tool's page opens, and every tool page links to it.
  {
    const toolIds = new Set([...Object.keys(TOOLS), ...Object.keys(MOVED_TOOLS)]);
    check(toolIds.has('merge') && toolIds.has('documents') && Object.keys(TOOLS).length >= 13, `tool pages: couldn't read the web app's tools (${[...toolIds].join(', ')})`);
    for (const t of Object.values(TOOL_PAGES)) {
      if (t.variantOf === undefined) {
        check(new RegExp(`<h[34] id="f-${t.card}"><a class="feature-link" href="${t.slug}/">`).test(pages.home), `home: the feature card f-${t.card} should link to ${t.slug}/`);
      } else {
        const of = TOOL_PAGES[t.variantOf];
        check(!!of && of.variantOf === undefined, `${t.slug}: is a variant of "${t.variantOf}", which isn't a tool's page`);
        // By its tool's address, or by an old one that leads there (Edit PDF's, to the reader in Annotate).
        check(of?.opens === t.opens || of?.opens === MOVED_TOOLS[t.opens], `${t.slug}: should open the tool that ${of?.slug} opens (#/tool/${of?.opens}, or an old address leading to it), not #/tool/${t.opens}`);
        const at = TOOL_PAGE_LIST.findIndex((p) => p.id === t.id);
        const before = TOOL_PAGE_LIST.slice(0, at).reverse().find((p) => p.variantOf === null);
        check(before?.id === t.variantOf, `${t.slug}: should follow ${of?.slug} in the sitemap and More PDF tools, not ${before?.slug}`);
      }
      check(toolIds.has(t.opens), `${t.slug}: opens #/tool/${t.opens}, which the web app doesn't have`);
      // A page whose tool another took over opens that one, and its button names it.
      const takenOver = TOOLS[MOVED_TOOLS[t.opens]];
      if (takenOver && t.variantOf === undefined) {
        const open = `Open ${common[takenOver.title]}`;
        check(buttonLabel(t) === open, `${t.slug}: opens #/tool/${t.opens}, which leads to ${common[takenOver.title]}: its button should say "${open}", not "${buttonLabel(t)}"`);
      }
      const html = pages[t.slug];
      if (!html) continue;
      const main = part(html, /<main[\s\S]*?<\/main>/);
      const hero = part(main, /<section class="page-hero tool-hero"[\s\S]*?<\/section>/);
      check(hrefs(hero)[0] === `../app/#/tool/${t.opens}`, `${t.slug}: the first link in the hero should open the tool (../app/#/tool/${t.opens}), not ${hrefs(hero)[0]}`);
      check(pageText(hero).includes(buttonLabel(t)), `${t.slug}: the hero's button should say "${buttonLabel(t)}"`);
      for (const l of ['../download/', '../privacy/#on-the-web']) check(hrefs(main).includes(l), `${t.slug}: no link to ${l}`);
      check((main.match(/<h1[\s>]/g) ?? []).length === 1, `${t.slug}: needs exactly one h1`);
      check(/never leave your device|never uploaded|nothing is uploaded/i.test(pageText(main)), `${t.slug}: should say that files aren't uploaded`);
      for (const other of Object.values(TOOL_PAGES)) {
        if (other !== t) check(hrefs(main).includes(`../${other.slug}/`), `${t.slug}: "More PDF tools" doesn't link to ${other.slug}`);
      }
    }
  }

  // Download: GitHub releases, Obtainium and Usugami's F-Droid repository, as in the app's README.
  {
    const main = part(pages.download, /<main[\s\S]*?<\/main>/);
    const links = hrefs(main);
    const apk = 'https://github.com/Nath-Goa/usugami/releases/latest/download/';
    for (const l of [`${apk}Usugami.apk`, `${apk}Usugami-lite.apk`, `${apk}Usugami-ocr.apk`, 'https://github.com/Nath-Goa/usugami/releases',
      'https://nathank.me/usugami/', '../app/', SOURCE, NOTICES]) {
      check(links.includes(l), `download: no link to ${l}`);
    }
    const obtainium = links.filter((l) => l.startsWith('https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/'));
    check(new Set(obtainium).size === 3, `download: ${new Set(obtainium).size} different Obtainium links, expected one per edition`);
    const text = pageText(main);
    for (const words of ['https://nathank.me/usugami/fdroid/repo', '8D92FFB46DB5C052B334438D8E012974D3969A27EACFF4AEEE687B99A4760DA8',
      // F-Droid's Usugami is Usugami OCR, without Translate PDF (the app's README, since 4.0.0).
      'It serves Usugami, which is Usugami-ocr.apk (no Translate PDF, no internet permission and no Google code), and Usugami Lite',
      'Installing Usugami.apk over F-Droid’s Usugami makes it the main edition, with Translate PDF and the internet permission',
      '6F:4F:23:AD:E0:3E:63:6A:7C:C3:68:16:89:44:D0:CC:FC:81:32:EF:34:C5:0B:C5:A4:6B:0C:A4:CB:BD:F4:ED',
      // How to add the F-Droid repository, as on its own page (pdfer/fdroid/site/index.html).
      'Settings → Repositories → +', 'Then search for Usugami and install the app you want']) {
      check(text.includes(words), `download: doesn't say "${words}"`);
    }
    // One tap adds the repository in F-Droid, Droid-ify or Neo Store, with its fingerprint.
    check(links.includes('fdroidrepos://nathank.me/usugami/fdroid/repo?fingerprint=8D92FFB46DB5C052B334438D8E012974D3969A27EACFF4AEEE687B99A4760DA8'),
      'download: no "Add to F-Droid" link (fdroidrepos:// with the repository fingerprint)');
    // Code blocks: lines to paste wrap (select-all), and the others, which can scroll sideways on
    // phones, can be reached by keyboard and are named (Safari doesn't focus scrollers itself).
    for (const [, attrs] of main.matchAll(/<pre([^>]*)>/g)) {
      check(/class="select-all"/.test(attrs) || (/tabindex="0"/.test(attrs) && /role="region"/.test(attrs) && /aria-label="[^"]+"/.test(attrs)),
        `download: <pre${attrs}> should wrap (select-all) or have tabindex="0", role="region" and an aria-label`);
    }
  }

  checkAppFacts(pages, part);

  // Privacy: what the web app downloads and stores, and where.
  {
    const text = pageText(part(pages.privacy, /<section[^>]*aria-labelledby="on-the-web"[\s\S]*?<\/section>/));
    for (const words of ['about 5 to 8 MB', 'from this same website', 'never leave your device', 'Fonts work the same way', 'local storage',
      // The fonts the screens show Hindi and Arabic in (app/vendor/noto-sans-devanagari/ and noto-sans-arabic/) are downloaded once, from this site.
      'In Hindi, the web app also downloads the font its screens show Devanagari in', 'In Arabic it likewise downloads the font its screens show Arabic in',
      'Usugami watermark switch with its size and opacity', 'IndexedDB', 'Recent files', 'service worker', 'Shared files', 'clear this site’s data',
      // Files opened with the installed app (manifest file_handlers, launchQueue) reach it too.
      'share to it or open with it',
      // Open shows a PDF in the app's own preview or reader (core/output.js openResultFile, tools/reader/preview.js, screens/recent.js);
      // a browser tab only for another file, for "Open with another app" and where the preview can't load (openFile); a ZIP file is
      // saved; only Share hands a file to an app. Print draws the pages in the page (core/print.js); Copy writes the clipboard only when asked.
      'shows in the web app’s own preview or reader', 'opens the PDF in a new tab of your browser', 'A ZIP file is saved instead',
      'draws its pages in the page, on your device, and hands them to your browser’s print screen', 'puts text on your device’s clipboard, only when you use it',
      // The reader keeps its open file while the app is open (tools/reader/index.js `kept`); what Annotate adds goes with the reader.
      'Read and annotate is the exception', 'Annotate: the text, drawings',
      // PDF to images or text reads pages without text, its switch on at first (tools/from-pdf/index.js).
      'when “Read pages without text” is on while you make a text file in PDF to images or text',
      'an email draft to support@usugami.com or a public GitHub discussion',
      'The website and web app send nothing automatically',
      'your answers stay in the page’s memory while you edit',
      // Only tools used once work offline (sw.js).
      'each tool you have used',
      // A share reaches the app only through its service worker (manifest share_target, sw.js).
      'Without its service worker, your browser would send the shared files to this website']) {
      check(text.includes(words), `privacy: the web app's part doesn't say "${words}"`);
    }
    // The signature the web app can keep (core/kept-signature.js): off at first, where it is, who can read it and how it goes.
    for (const words of [`It is stored only if you turn on ${signStrings.web_sign_keep}, which is off at first`,
      'kept in your browser’s local storage, on your device. It is not encrypted and never sent anywhere',
      'Other websites can’t read it', 'Anyone who uses this browser profile can use it',
      'browser extensions you have allowed on this site can read it',
      `Turning the switch off, or ${common.settings_signature_delete} in Settings, deletes the stored signature, and so does clearing this site’s data`,
      'A PDF you sign holds your signature wherever that PDF is, including its copy on the Recent files list',
      'settings, a kept signature, Recent files and offline copies',
      // Passwords: the one Protect PDF adds (tools/protect, engine/protect.js, core/recent.js) and the one that opens a PDF.
      'the password you type to protect a PDF is kept only in the page’s memory', 'It is never stored, sent or listed, and Usugami can’t recover it',
      'notes only that it has a password', 'the password you type is kept only in the page’s memory while the web app uses that PDF', 'It is not stored or sent',
      // Redact PDF's redo (tools/redact/index.js).
      'the first version is removed from Recent files in this browser', 'A copy you already downloaded or shared is not taken back']) {
      check(pageText(part(pages.privacy, /<section[^>]*aria-labelledby="on-the-web"[\s\S]*?<\/section>/)).replace(/ ([,.;:)])/g, '$1').includes(words), `privacy: the web app's part doesn't say "${words}"`);
    }
    check(!text.includes('never saved in your browser’s storage'), 'privacy: the web app can keep the signature in browser storage, so the page can’t say it never does');
    check(!text.includes('When you share or open a file, it goes to the app you pick'), 'privacy: Open shows the file in a browser tab, not in an app the visitor picks');
    // The tools are named as the web app names them now, and no tool the web app has moved into another is (Edit PDF is Annotate, Word to PDF is Documents to PDF).
    for (const id of ['documents', 'page-numbers', 'watermark', 'reader', 'from-pdf', 'fill-form', 'sign', 'protect']) {
      check(text.includes(common[TOOLS[id].title]), `privacy: the web app's part doesn't name "${common[TOOLS[id].title]}", as the web app does`);
    }
    check(text.includes(`${common.appearance_system}, ${common.appearance_light} or ${common.appearance_dark}`), 'privacy: the Settings item should name the appearance choices as Settings does');
    for (const gone of Object.keys(MOVED_TOOLS).map((id) => common[`tool_${id.replace(/-/g, '_')}`] ?? common[`web_tool_${id.replace(/-/g, '_')}`]).filter(Boolean)) {
      check(!text.includes(gone), `privacy: the web app's part names "${gone}", which is a tool of its own no more (MOVED_TOOLS)`);
    }
    // Every button or switch the page names, in bold or between quotes, is one of the web app's own English strings (locales/en).
    {
      const strings = new Set();
      const dir = join(root, 'site', 'app', 'locales', 'en');
      for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
        for (const v of Object.values(new Function(`return ${readFileSync(join(dir, f), 'utf8').replace(/^[\s\S]*?export default/, '')}`)())) if (typeof v === 'string') strings.add(v);
      }
      const names = [...text.matchAll(/“([^”]+)”/g)].map((m) => m[1]);
      const bold = [...part(pages.privacy, /<h3 id="web-app"[\s\S]*?<h3 id="questions"/).matchAll(/<strong>([^<]+)<\/strong>/g)].map((m) => m[1]);
      check(bold.length >= 6 && names.length >= 3, `privacy: found ${bold.length} bold names and ${names.length} quoted names in the web app's part (is the scan broken?)`);
      for (const name of [...names.filter((n) => n !== 'Buy me a coffee'), ...bold]) {
        check(strings.has(name), `privacy: the web app's part names "${name}", which no string of the web app (locales/en) says`);
      }
    }
    // Every kind of browser storage the web app's own code uses (vendor/ aside) is described there, and every way it
    // hands a file or text on: the clipboard, the print screen, a new tab, Share.
    const kinds = [
      { re: /\blocalStorage\b/, words: 'local storage' },
      { re: /\bsessionStorage\b/, words: 'session storage' },
      { re: /\bindexedDB\b/, words: 'IndexedDB' },
      { re: /\bcaches\s*\.\s*(open|match|keys)\b/, words: 'service worker' },
      { re: /\bstorage\s*\.\s*getDirectory\b/, words: 'origin private file system' },
      { re: /\bnavigator\s*\.\s*clipboard\b/, words: 'clipboard' },
      { re: /\bwindow\s*\.\s*print\s*\(/, words: 'print screen' },
      { re: /\bwindow\s*\.\s*open\s*\(/, words: 'new tab' },
      { re: /\bnavigator\s*\.\s*share\s*\(/, words: 'the app you pick' },
    ];
    const used = new Map();
    const settingKeys = new Set();
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'vendor') walk(path);
        } else if (/\.m?js$/.test(e.name)) {
          const code = stripJsComments(readFileSync(path, 'utf8'));
          for (const k of kinds) if (k.re.test(code)) used.set(k.words, [...(used.get(k.words) ?? []), path.slice(root.length + 1)]);
          // A key given as it is, or by a constant of the same file (kept-signature.js's KEEP, 'sign.keep').
          const constants = Object.fromEntries([...code.matchAll(/\bconst\s+([A-Z_]+)\s*=\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
          for (const m of code.matchAll(/\bsetSetting\(\s*(?:'([^']+)'|([A-Z_]+)\b)/g)) {
            const key = m[1] ?? constants[m[2]];
            if (key) settingKeys.add(key);
          }
        }
      }
    };
    walk(join(root, 'site', 'app'));
    check(used.has('local storage') && used.has('IndexedDB'), 'privacy: the storage scan found no localStorage or IndexedDB in site/app (is the scan broken?)');
    for (const [words, files] of used) {
      check(text.includes(words), `privacy: the web app uses ${words} (${files.join(', ')}), but the Privacy page doesn't describe it`);
    }
    // The Settings item names exactly the tools' choices the web app saves (setSetting keys):
    // nothing it doesn't keep (the OCR text language lives in memory only), nothing left out.
    const settingsItem = pageText(part(part(pages.privacy, /<section[^>]*aria-labelledby="on-the-web"[\s\S]*?<\/section>/), /<li>Settings:[\s\S]*?<\/li>/));
    check(settingKeys.has('sign.keep'), `privacy: the setSetting scan found no sign.keep (is the scan broken?): ${[...settingKeys].join(', ')}`);
    check(settingKeys.has('images.pageSize'), `privacy: the setSetting scan found no images.pageSize (is the scan broken?): ${[...settingKeys].join(', ')}`);
    for (const [words, re] of [['page size', /pageSize/], ['orientation', /orientation/], ['margins', /margin/], ['one PDF or one per image', /\.merge$/],
      ['whether to compress pictures', /compressPictures/], ['compression level', /compression/], ['text language', /ocr|textLanguage/i], ['whether to keep your signature', /^sign\.keep$/]]) {
      const saved = [...settingKeys].some((k) => re.test(k));
      check(settingsItem.includes(words) === saved, `privacy: the Settings item ${saved ? 'should' : 'shouldn’t'} name "${words}" (the web app saves ${[...settingKeys].join(', ')})`);
    }
  }
  console.log(`content: footers, Home, Download, Privacy and ${TOOL_PAGE_LIST.length} tool pages say what they must, with the sitemap`);
}

/**
 * Home's "Everything Usugami does" is the web app's Home (core/tools.js's SECTIONS): Scan document
 * above the groups, then the sections in order, each with the section's heading and id, and its
 * tools' cards in order, named and described as the web app's Home names and describes them
 * (locales/en/common.js, the web_ twin of a line where there is one), each name a link to its page.
 * Any other card in a section is a tool only the Android app has: feature-android, its name not a
 * link, with a note that says the web app doesn't have it. Everywhere comes last.
 */
function checkHomeSections(main) {
  const features = main.match(/<section[^>]*id="features"[\s\S]*?<\/section>/)?.[0] ?? '';
  const text = (html) => pageText(html).trim();
  const lead = features.match(/<div class="feature-lead">([\s\S]*?)<\/article>/)?.[1] ?? '';
  check(/<article class="card feature feature-scan" aria-labelledby="f-scan">/.test(lead) && /<h3 id="f-scan"><a class="feature-link" href="scan-to-pdf\/">/.test(lead) && text(lead.match(/<h3[\s\S]*?<\/h3>/)?.[0] ?? '') === common.scan_title,
    `home: no card for ${common.scan_title} above the groups (div.feature-lead, its name an h3 linked to scan-to-pdf/)`);
  const groups = [...features.matchAll(/<div class="feature-group" role="group" aria-labelledby="group-([a-z-]+)">([\s\S]*?)<\/ul>\s*<\/div>/g)].map((m) => ({ id: m[1], html: m[2] }));
  const ids = groups.map((g) => g.id);
  const want = [...SECTIONS.map((sec) => sec.id), 'everywhere'];
  check(JSON.stringify(ids) === JSON.stringify(want), `home: the feature groups are ${ids.join(', ')}; the web app's Home has ${want.join(', ')}`);
  for (const sec of SECTIONS) {
    const g = groups.find((x) => x.id === sec.id);
    if (!g) continue;
    const heading = text(g.html.match(/<h3 class="group-title" id="group-[a-z-]+">[\s\S]*?<\/h3>/)?.[0] ?? '');
    check(heading === common[sec.heading], `home: the group ${sec.id} is called "${heading}", not "${common[sec.heading]}"`);
    const cards = [...g.html.matchAll(/<article class="card feature((?: [a-z-]+)*)" aria-labelledby="f-([a-z-]+)">([\s\S]*?)<\/article>/g)].map((m) => {
      const h4 = m[3].match(/<h4 id="f-[a-z-]+">([\s\S]*?)<\/h4>/)?.[1] ?? '';
      return { id: m[2], classes: m[1].trim().split(' '), linked: /<a class="feature-link" href="[^"]+">/.test(h4), name: text(h4), line: text(m[3].match(/<\/h4><p>([\s\S]*?)<\/p>/)?.[1] ?? ''), note: text(m[3].match(/<p class="feature-note">([\s\S]*?)<\/p>/)?.[1] ?? '') };
    });
    const linked = cards.filter((c) => c.linked);
    const names = sec.tools.map((id) => common[TOOLS[id].title]);
    check(JSON.stringify(linked.map((c) => c.name)) === JSON.stringify(names), `home: the group ${sec.id} links ${linked.map((c) => c.name).join(', ')}; the web app's Home has ${names.join(', ')}`);
    for (const id of sec.tools) {
      const c = linked.find((x) => x.name === common[TOOLS[id].title]);
      const line = common[`web_${TOOLS[id].detail}`] ?? common[TOOLS[id].detail];
      if (c) check(c.line === line, `home: the card ${c.name} says "${c.line}" under its name; the web app's Home says "${line}"`);
    }
    for (const c of cards.filter((x) => !x.linked)) {
      check(c.classes.includes('feature-android') && /The web app doesn’t have it\.$/.test(c.note),
        `home: the card ${c.name} (${sec.id}) isn't one of the web app's tools, so it should be a feature-android card whose note ends "The web app doesn’t have it."`);
    }
  }
}

/**
 * What the pages say of the Android app is what the app says of itself (4.5.1): the editions'
 * sizes, Usugami.apk's internet permission and why, ARM phones, the nine languages (both apps') and
 * the eight the text recognition reads, Translate PDF on Home and Download only, PDF to EPUB and PDF
 * to Word on Home only, the version, and the privacy policy (all of PRIVACY.md, with its effective
 * date). Old facts that 4.0.0 made untrue must not come back. With the app's repository next to
 * this one (../pdfer, or USUGAMI_APP_REPO on the developer’s machine), compare the APK links, version,
 * dates, languages, OCR models and policy with the files at APP_TAG. The signed release assets
 * supply the sizes in RELEASE_BYTES. With no repository or tag, the local comparisons report a skip.
 */
function checkAppFacts(pages, part) {
  const appRepo = resolve(process.env.USUGAMI_APP_REPO || join(root, '..', 'pdfer'));
  const appFileAt = (tag, ...path) => {
    try {
      return execFileSync('git', ['-C', appRepo, 'show', `${tag}:${path.join('/')}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
    } catch {
      return null;
    }
  };
  // What the pages say of the Android app is its release (APP_TAG), not its main branch. With no
  // repository, or no such tag, none of it is compared and a line says so (as strings.test.mjs does),
  // so a mistyped USUGAMI_APP_TAG is not a quiet pass; a tag that is there but lacks one of the files
  // is a wrong pin, and fails.
  const tagIsThere = appFileAt(APP_TAG, 'README.md') !== null;
  if (!tagIsThere) {
    console.log(`skip - the comparisons with the Android app (README.md, THIRD_PARTY_NOTICES.md, locales_config.xml, build.gradle.kts, CHANGELOG.md and PRIVACY.md): ${appRepo} or its tag ${APP_TAG} isn't here (it is on the maintainer's PC, not on GitHub's runners)`);
  }
  const appFile = (...path) => {
    if (!tagIsThere) return null;
    const text = appFileAt(APP_TAG, ...path);
    check(text !== null, `the app's tag ${APP_TAG} has no ${path.join('/')}, so it is not the release the pages follow: move APP_TAG in tests/harness.mjs to it`);
    return text;
  };
  // A file of the app's with its lines joined, a quote's "> " and its curly apostrophes as on the pages, to find a sentence in.
  const appSentences = (text) => text?.replace(/\r?\n(?:> ?)?/g, ' ').replace(/\s+/g, ' ').replace(/'/g, '’');
  const mainText = (html) => pageText(part(html, /<main[\s\S]*?<\/main>/));
  const home = mainText(pages.home);
  const download = mainText(pages.download);
  const privacy = mainText(pages.privacy);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Signed GitHub APKs at v4.5.1, checked 31 December 2026. Show decimal MB, rounded
  // to whole numbers for Usugami and Usugami OCR, with one decimal place for Lite.
  const RELEASE_BYTES = { 'Usugami.apk': 19789703, 'Usugami-lite.apk': 5317847, 'Usugami-ocr.apk': 16636696 };
  const sizes = Object.fromEntries(Object.entries(RELEASE_BYTES).map(([apk, bytes]) => [apk, apk === 'Usugami-lite.apk' ? (bytes / 1e6).toFixed(1) : String(Math.round(bytes / 1e6))]));
  check(JSON.stringify(sizes) === JSON.stringify({ 'Usugami.apk': '20', 'Usugami-lite.apk': '5.3', 'Usugami-ocr.apk': '17' }), `the sizes the release's bytes give: ${JSON.stringify(sizes)}`);
  // The tagged README lists the APK links. Sizes are published with the release assets.
  const readme = appFile('README.md');
  if (readme) {
    const row = readme.match(/^\| Download \|.*$/m)?.[0] ?? '';
    for (const apk of Object.keys(sizes)) {
      const link = 'https://github.com/Nath-Goa/usugami/releases/latest/download/' + apk;
      check(row.includes('[' + apk + '](' + link + ')') && hrefs(pages.download).includes(link),
        `Download and the Android README at ${APP_TAG} should both link to ${link}`);
    }
  }
  for (const [apk, mb] of Object.entries(sizes)) {
    const found = download.match(new RegExp(`${esc(apk)} ?, about ${esc(mb)} MB`, 'g')) ?? [];
    check(found.length >= 2, `download: should give ${apk} as about ${mb} MB in the comparison and in the GitHub links (found ${found.length})`);
  }
  for (const [card, mb] of [['e-main', sizes['Usugami.apk']], ['e-lite', sizes['Usugami-lite.apk']], ['e-ocr', sizes['Usugami-ocr.apk']]]) {
    const text = pageText(part(pages.home, new RegExp(`<article class="card edition[^"]*" aria-labelledby="${card}">[\\s\\S]*?</article>`)));
    check(text.includes(`About ${mb} MB`), `home: the edition card ${card} should say About ${mb} MB`);
  }
  // The hero's note on the Android app (copied into every tool page) is Usugami.apk's size.
  check(pageText(part(pages.home, /<ul class="cta-list">[\s\S]*?<\/ul>/)).includes(`Free, for Android 8.0 or newer, on Google Play or as an APK file (about ${sizes['Usugami.apk']} MB).`), `home: the hero should say "Free, for Android 8.0 or newer, on Google Play or as an APK file (about ${sizes['Usugami.apk']} MB)."`);
  check(!/\babout (?:19|5\.0|16) MB\b/i.test(download + home), `the pages give an edition's size as of 4.2.0 (about 19, 5.0 or 16 MB): ${(download + home).match(/\babout (?:19|5\.0|16) MB\b/i)?.[0]}`);

  // Usugami.apk has the internet permission, and why; Usugami Lite and Usugami OCR don't. A
  // sentence that says "no internet permission" is about Usugami Lite or Usugami OCR (or sits in
  // their edition cards), never about Usugami.apk or Usugami as a whole.
  const why = 'only so that Android’s download manager can fetch Translate PDF’s language packs';
  check(download.includes(`Internet permission Yes, ${why}. Usugami’s own code opens no connection.`), `download: Usugami’s Internet permission row should say "Yes, ${why}. Usugami’s own code opens no connection."`);
  check(home.includes(`Usugami.apk has it ${why}, and Usugami’s own code opens no connection`), `home: the No uploads point should say that Usugami.apk has the internet permission ${why}`);
  check(home.includes(`It has the internet permission ${why}`), `home: the Usugami edition card should say that it has the internet permission ${why}`);
  check(privacy.includes('Usugami (the main edition) has it only so that Android’s download manager can download Translate PDF’s language packs'), 'privacy: the policy should say why Usugami (the main edition) has the internet permission');
  const editionCards = /<article class="card edition" aria-labelledby="(?:e|ed)-(?:lite|ocr)">[\s\S]*?<\/article>/g;
  for (const [name, html] of Object.entries(pages)) {
    const sentences = pageText(part(html, /<main[\s\S]*?<\/main>/).replace(editionCards, ' ')).split(/(?<=[.;])\s+/);
    for (const s of sentences.filter((x) => /no internet permission/i.test(x))) {
      check(/Usugami Lite|Usugami OCR|Usugami-ocr\.apk|Usugami-lite\.apk/.test(s), `${name}: "no internet permission" said of something other than Usugami Lite or Usugami OCR: "${s.trim()}"`);
    }
  }

  // ARM phones for Usugami.apk and Usugami OCR; any Android 8.0 phone for Usugami Lite.
  for (const card of ['ed-main', 'ed-ocr']) {
    const text = pageText(part(pages.download, new RegExp(`<article class="card edition[^"]*" aria-labelledby="${card}">[\\s\\S]*?</article>`)));
    check(text.includes('Works on Android 8.0 or newer, ARM phones (virtually all phones)'), `download: the ${card} card should work on "Android 8.0 or newer, ARM phones (virtually all phones)"`);
  }
  check(download.includes('Usugami.apk and Usugami-ocr.apk need an ARM phone (virtually all phones are)'), 'download: the install steps should say that Usugami.apk and Usugami-ocr.apk need an ARM phone');

  // Languages: nine, in the Android app (4.5.1) and in the web app, and eight of them read by text
  // recognition in both (Arabic is read by neither). What differs stays said: the web app sets Arabic
  // in Noto Sans Arabic, the Android app uses the phone's fonts.
  check(home.includes('Languages Both the Android app and the web app come in nine languages: English, French, Spanish, Hindi, German, Brazilian Portuguese, Indonesian, Italian and Arabic. Arabic reads right to left in both: the screens turn round, and a PDF’s pages, crop handles and pictures stay as they are. The web app sets Arabic in Noto Sans Arabic, which it downloads from this website only once you choose Arabic; the Android app uses your phone’s fonts.'),
    'home: the Languages card should say that both apps come in nine languages (en fr es hi de pt id it ar), that Arabic reads right to left in both, and that the web app sets Arabic in Noto Sans Arabic where the Android app uses the phone’s fonts');
  check(!/seven (?:of|languages)|first seven|those and (?:in )?Italian/i.test(home + download), `the pages still count seven languages for the Android app: ${(home + download).match(/.{40}(?:seven (?:of|languages)|first seven|those and (?:in )?Italian).{40}/i)?.[0]}`);
  const readLanguages = 'English, French, Spanish, German, Portuguese, Indonesian and Italian';
  for (const [where, text, said] of [
    ['download: the note on internet access', download, `one model reads ${readLanguages}, and Hindi has a second one`],
    ['download: How Usugami OCR reads text', download, `then ${readLanguages} are read by PaddleOCR’s Latin-script model, and Hindi by its Devanagari model`],
    ['download: the Translate PDF languages', download, 'among them all nine of Usugami’s, Chinese, Japanese, Korean and Russian'],
    ['home: the text recognition card', home, 'searchable PDF in English, French, Spanish, Hindi, German, Portuguese, Indonesian or Italian, in the Android app and the web app. Hindi mode also keeps any English text. Arabic is not read in either, and with the app in Arabic, text recognition starts on English.'],
  ]) {
    check(text.includes(said), `${where} should say "${said}" (Android 4.5.1 reads Italian, not Arabic)`);
  }
  const readmeText = appSentences(readme);
  if (readmeText) {
    for (const said of [
      'Choose English, French, Spanish, Hindi, German, Brazilian Portuguese, Indonesian, Italian or Arabic on first launch or in Settings.',
      `${readLanguages} share one model. Hindi uses another and also reads English words and numbers.`,
      'Neither engine reads Arabic scans.',
      'Usugami OCR runs PaddleOCR’s line detector and both readers on the phone',
      'target from 59 languages. English is built in.',
    ]) {
      check(readmeText.includes(said), `Android README at ${APP_TAG} should confirm “${said}”`);
    }
  }
  const notices = appSentences(appFile('THIRD_PARTY_NOTICES.md'));
  if (notices) {
    check(notices.includes(`latin_PP-OCRv5_mobile_rec: reads ${readLanguages}`), 'Check the Latin OCR languages against the Android model list');
    check(notices.includes('devanagari_PP-OCRv5_mobile_rec: reads Hindi, and English words in Hindi text'), 'Check mixed Hindi and English recognition against the Android model list');
  }
  // The app's locales_config.xml lists the languages it comes in: the web app's, nine, in the same order
  // (the app's code for Portuguese is pt-BR and the old one for Indonesian "in").
  const localeCodes = (xml) => [...xml.matchAll(/<locale android:name="([^"]+)"/g)].map((m) => m[1]);
  const locales = appFile('app', 'src', 'main', 'res', 'xml', 'locales_config.xml');
  if (locales) {
    const app = localeCodes(locales).map((c) => (c.split('-')[0] === 'in' ? 'id' : c.split('-')[0]));
    const web = webLanguages().map((l) => l.code);
    check(app.length === 9 && JSON.stringify(app) === JSON.stringify(web), `the web app's languages (${web.join(' ')}) should be the app's at ${APP_TAG} (${app.join(' ')}), nine, in its order`);
  }

  // Translate PDF: a part of Home and of Download, and nowhere else (no tool page, not in the web
  // app). Each part says it is in Usugami.apk only, what it needs, and what it can't do.
  check(/<section class="section" id="translate-pdf" aria-labelledby="translate-title">/.test(pages.home), 'home: no Translate PDF part (section#translate-pdf)');
  check(/<h3 class="subhead" id="translate-pdf">Translate PDF \(Usugami\.apk only\)<\/h3>/.test(pages.download), 'download: no Translate PDF part (h3#translate-pdf)');
  const homePart = pageText(part(pages.home, /<section class="section" id="translate-pdf"[\s\S]*?<\/section>/));
  const downloadPart = pageText(part(pages.download, /<h3 class="subhead" id="translate-pdf">[\s\S]*?<\/details>/));
  for (const [name, text] of [['home', homePart], ['download', downloadPart]]) {
    for (const words of ['Usugami.apk', 'Usugami Lite and Usugami OCR don’t have it', 'Usugami OCR. The web app doesn’t have it either', 'about 40 MB', 'downloaded once',
      'After that, translating needs no internet', 'read with text recognition first', 'Hindi and Marathi', 'can change names of people, companies and places, and a lone number or year',
      'into the phone’s system log']) {
      check(text.includes(words), `${name}: the Translate PDF part doesn't say "${words}"`);
    }
  }
  check(homePart.includes('More about Translate PDF') && hrefs(part(pages.home, /<section class="section" id="translate-pdf"[\s\S]*?<\/section>/)).includes('download/#translate-pdf'), 'home: the Translate PDF part should link to download/#translate-pdf');
  for (const t of TOOL_PAGE_LIST) {
    if (pages[t.slug]) check(!/Translate PDF/.test(mainText(pages[t.slug])), `${t.slug}: names Translate PDF, which is in the Android app's Usugami.apk only (Home and Download say so)`);
  }
  check(!Object.values(TOOL_PAGES).some((t) => /translat/i.test(`${t.id} ${t.slug} ${t.name}`)), 'tool pages: Translate PDF has no tool page (it is not in the web app)');
  check(!/^\s*id: 'translate'/m.test(readFileSync(join(root, 'site', 'app', 'js', 'core', 'tools.js'), 'utf8')), 'the web app has a translate tool now: say so on Home and Download, and give it a tool page');
  // PDF to EPUB and PDF to Word (new in the Android app's 4.1.0, in all three editions): a
  // feature-android card each on Home that says so, and no tool page (not in the web app).
  for (const [id, name] of [['pdf-to-epub', 'PDF to EPUB'], ['pdf-to-word', 'PDF to Word']]) {
    const card = pageText(part(pages.home, new RegExp(`<article class="card feature feature-android" aria-labelledby="f-${id}">[\\s\\S]*?</article>`)));
    check(card.includes(name) && card.includes('Only in the Android app, in all three editions. The web app doesn’t have it.'), `home: no feature-android card for ${name} (#f-${id}) whose note says "Only in the Android app, in all three editions. The web app doesn’t have it."`);
    for (const t of TOOL_PAGE_LIST) {
      if (pages[t.slug]) check(!mainText(pages[t.slug]).includes(name), `${t.slug}: names ${name}, which only the Android app has (Home says so)`);
    }
  }
  check(!Object.values(TOOL_PAGES).some((t) => /pdf[- ]to[- ](?:epub|word)/i.test(`${t.id} ${t.slug} ${t.name}`)), 'tool pages: PDF to EPUB and PDF to Word have no tool page (they are not in the web app)');
  // Android 4.2.0: PDF to EPUB and PDF to Word keep a PDF’s web, e-mail and phone links as links, with
  // the app’s limits (its README, PDF to EPUB and PDF to Word, and CHANGELOG [4.2.0]).
  for (const [id, name, words] of [
    ['pdf-to-epub', 'PDF to EPUB', ['becomes a real link in the e-book', 'Links that jump to another place in the PDF keep their words as plain text (the bookmarks still make the table of contents)']],
    ['pdf-to-word', 'PDF to Word', ['becomes a blue, underlined hyperlink in Word’s Hyperlink style', 'and so do links that jump to another place in the PDF']],
  ]) {
    const card = pageText(part(pages.home, new RegExp(`<article class="card feature feature-android" aria-labelledby="f-${id}">[\\s\\S]*?</article>`)));
    for (const w of ['A PDF’s link to a web page, an e-mail address or a phone number', 'on the words it covers', 'Links on pages read with text recognition stay plain text', 'Usugami never opens a link itself', ...words]) {
      check(card.includes(w), `home: the ${name} card should say "${w}" (Android 4.2.0 keeps web, e-mail and phone links as links)`);
    }
    // The app has no note about links: a sentence that names links must not also say that notes say what was left out.
    check(!/links[^.]*notes say what was/i.test(card), `home: the ${name} card says in one sentence that links are left out and that notes say what was (the app has no note about links)`);
  }
  // Redact PDF: Black out the whole line follows the page’s lines (Android 4.2.0, the app’s README), as the web app does.
  if (pages['redact-pdf']) {
    const redact = mainText(pages['redact-pdf']);
    for (const w of ['whoever drew it', 'from the top edge to the bottom for writing in columns', 'both ways for a box on a heading and a column', 'as thick as you drew it', 'a box lower than its line leaves the part of the line above or below it readable', 'a box narrower than its column leaves the rest of that column readable']) {
      check(redact.includes(w), `redact-pdf: Black out the whole line should say "${w}" (Android 4.2.0 follows the writing under every box)`);
    }
  }
  check(!/title: 'tool_pdf_to_(?:epub|word)'/.test(readFileSync(join(root, 'site', 'app', 'js', 'core', 'tools.js'), 'utf8')), 'the web app has PDF to EPUB or PDF to Word now: make its card on Home a linked one, and give it a tool page');

  // Usugami is on Google Play (the owner said so on 1 December 2026, with Usugami 4.0.3): Download
  // and Home link to its listing and show Google's "Get it on Google Play" badge, Google's file at
  // the size of the other badges, and on Download it is the first of them. Download says which
  // edition the store has and that it can't be installed over an APK. The store's name is
  // "Google Play": no page says "Play Store", and none names the app bundle (.aab).
  const listing = 'https://play.google.com/store/apps/details?id=io.github.nath_goa.usugami';
  for (const name of ['home', 'download']) {
    check(hrefs(part(pages[name], /<main[\s\S]*?<\/main>/)).includes(listing), `${name}: doesn't link to Usugami on Google Play (${listing})`);
    check(new RegExp(`<a (?:class="[^"]*" )?href="${esc(listing)}"><img src="(?:\\.\\./)?assets/img/badges/get-it-on-google-play\\.png" width="646" height="250" alt="Get it on Google Play"></a>`).test(pages[name]),
      `${name}: no "Get it on Google Play" badge (646 by 250, as the other badges) linked to the listing`);
  }
  check(/<ul class="badges">\s*<li><a href="https:\/\/play\.google\.com\/store\/apps\/details\?id=io\.github\.nath_goa\.usugami">/.test(pages.download), 'download: the Google Play badge should be the first of the badges');
  check(download.includes('The Usugami there is the Usugami OCR edition'), 'download: should say that the Usugami on Google Play is the Usugami OCR edition');
  check(download.includes('can’t be installed over each other'), 'download: should say that Usugami from Google Play and Usugami.apk can’t be installed over each other');
  check(download.includes('Google Play and the Google Play logo are trademarks of Google LLC.'), 'download: the credits should say "Google Play and the Google Play logo are trademarks of Google LLC."');
  // Each edition card says whether it is on Google Play (only Usugami OCR is, linked to the
  // listing); a Google Play part (#google-play) comes first in "Google Play, GitHub, Obtainium and
  // F-Droid"; Install starts with Google Play; Verify gives both signing certificates.
  for (const [card, said] of [['ed-main', 'On Google Play No'], ['ed-lite', 'On Google Play No'], ['ed-ocr', 'On Google Play Yes: Usugami on Google Play is this edition, under the name Usugami']]) {
    const html = part(pages.download, new RegExp(`<article class="card edition[^"]*" aria-labelledby="${card}">[\\s\\S]*?</article>`));
    check(pageText(html).includes(said), `download: the ${card} card should say "${said}"`);
    if (card === 'ed-ocr') check(hrefs(html).includes(listing), 'download: the Usugami OCR card should link to Usugami on Google Play');
  }
  const playPart = part(pages.download, /<article class="card source" id="google-play" aria-labelledby="google-play-title">[\s\S]*?<\/article>/);
  check(/<div class="source-grid">\s*<article class="card source" id="google-play"/.test(pages.download), 'download: the Google Play part (#google-play) should be the first part of "Google Play, GitHub, Obtainium and F-Droid"');
  check(/<h2 id="get-title">Google Play, GitHub, Obtainium and F-Droid<\/h2>/.test(pages.download), 'download: the section #get should be called "Google Play, GitHub, Obtainium and F-Droid"');
  check(hrefs(playPart).includes(listing) && pageText(playPart).includes('Usugami on Google Play is Usugami OCR'), 'download: the Google Play part should say that Usugami on Google Play is Usugami OCR, and link to it');
  check(pageText(playPart).includes('can’t be installed over each other'), 'download: the Google Play part should say that it and an APK can’t be installed over each other');
  check(pageText(part(pages.download, /<section class="section" id="install"[\s\S]*?<\/section>/)).includes('From Google Play: open Usugami on Google Play on your phone and tap Install'), 'download: Install should start with "From Google Play: open Usugami on Google Play on your phone and tap Install."');
  const verifyText = pageText(part(pages.download, /<section class="section section-band" id="verify"[\s\S]*?<\/section>/));
  for (const words of ['Signing certificate SHA-256, APKs from GitHub, F-Droid and Obtainium 6F:4F:23:AD:E0:3E:63:6A:7C:C3:68:16:89:44:D0:CC:FC:81:32:EF:34:C5:0B:C5:A4:6B:0C:A4:CB:BD:F4:ED',
    'Signing certificate SHA-256, Usugami from Google Play 7B:E5:1C:5A:67:E3:F8:12:2F:76:09:55:6B:AC:20:EE:98:A3:7C:FE:03:35:A2:87:33:B3:8F:93:BC:98:F4:5C',
    'For Usugami from Google Play, paste these instead: io.github.nath_goa.usugami 7B:E5:1C:5A:67:E3:F8:12:2F:76:09:55:6B:AC:20:EE:98:A3:7C:FE:03:35:A2:87:33:B3:8F:93:BC:98:F4:5C']) {
    check(verifyText.includes(words), `download: Verify your download doesn't say "${words}"`);
  }
  for (const [name, html] of Object.entries(pages)) {
    // The Android app's policy is kept word for word, and it names the phone's Play Store app.
    const text = (name === 'privacy' ? html.replace(/<article class="prose" aria-labelledby="android-app">[\s\S]*?<\/article>/, ' ') : html).replace(/<!--[\s\S]*?-->/g, ' ');
    const hit = text.match(/Play Store|\.aab\b/);
    check(!hit, `${name}: says "${hit?.[0]}"; the store is called Google Play, and no page names the app bundle`);
  }
  // The privacy policy says "no analytics of its own": Google's libraries hand usage records to
  // Google Play services, which may send them to Google. The pages never say a bare "no analytics"
  // of the Android app (the Privacy page's web part says it of the website and the web app).
  for (const [name, text] of [['home', home], ['download', download]]) {
    check(!/\bno analytics\b(?! of its own)/i.test(text), `${name}: says "no analytics" without "of its own", which the app's policy doesn't say of the Android app`);
  }
  check(home.includes('No ads, no analytics of its own, no tracking, no accounts and no in-app purchases.'), 'home: the privacy point should say "No ads, no analytics of its own, no tracking, no accounts and no in-app purchases."');

  // The version on Download: the app's versionName, and the date of its release in CHANGELOG.md.
  const latest = download.match(/The latest version is (\d+\.\d+\.\d+) ?, from (\d{1,2} [A-Z][a-z]+ \d{4})/);
  check(latest?.[1] === '4.5.1' && latest?.[2] === '29 December 2026', `download: should say "The latest version is 4.5.1, from 29 December 2026" (says ${latest?.[0]})`);
  check(download.includes('You can now save the PDF you’re reading to Downloads (Android 10 or newer), protect PDFs with a password, fill more form fields and keep your signature on the phone for next time. If you can’t find a tool, you can ask for it from Home.'),
    'download: describe saving from the reader, password protection, more form fields, saved signatures and tool requests');
  const gradle = appFile('app', 'build.gradle.kts');
  if (gradle && latest) {
    const name = gradle.match(/versionName = "([^"]+)"/)?.[1];
    // The file is the tag's own, so its versionName is a release's: a release candidate
    // (4.1.0-rc.1) is not one, and Download goes on naming the last release until the app is released.
    if (name && !name.includes('-')) check(name === latest[1], `download: says the latest version is ${latest[1]}; the app's build.gradle.kts has ${name}`);
  }
  const changelog = appFile('CHANGELOG.md');
  if (changelog && latest) {
    const iso = changelog.match(new RegExp(`^## \\[${esc(latest[1])}\\] - (\\d{4})-(\\d{2})-(\\d{2})`, 'm'));
    const month = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const date = iso && `${Number(iso[3])} ${month[Number(iso[2]) - 1]} ${iso[1]}`;
    check(date === latest[2], `download: dates ${latest[1]} ${latest[2]}; the app's CHANGELOG.md has ${date}`);
  }

  // The privacy policy: its effective date, its Translate PDF section in both lists of sections,
  // and, with the app's repository at hand, every word of PRIVACY.md (quotes and apostrophes
  // curly on the page).
  const effective = pages.privacy.match(/<p class="meta">Effective date: (\d{1,2} [A-Z][a-z]+ \d{4})\. This is the privacy policy of the Android app/)?.[1];
  check(effective === '29 December 2026', `privacy: the Android app's policy should be effective from 29 December 2026 (says ${effective})`);
  const policyLink = `https://github.com/Nath-Goa/usugami/blob/v${latest?.[1]}/PRIVACY.md`;
  check(hrefs(pages.privacy).includes(policyLink), `Privacy should link to the release shown on Download (${policyLink})`);
  check(/<h3 id="translate-pdf" class="anchor-heading">Translate PDF \(Usugami, the main edition, only\)<\/h3>/.test(pages.privacy), 'privacy: no Translate PDF section (h3#translate-pdf)');
  for (const nav of [/<ul class="toc">[\s\S]*?<\/ul>/, /<nav class="doc-toc"[\s\S]*?<\/nav>/]) {
    check(hrefs(part(pages.privacy, nav)).includes('#translate-pdf'), `privacy: the list of sections (${nav.source.slice(1, 20)}) doesn't link to #translate-pdf`);
  }
  // The sidebar list links every section of the Android app's policy. (A section more may need the
  // sticky heights of site.css's .doc-toc raised: checkShortWindows tells.)
  {
    const sidebar = hrefs(part(pages.privacy, /<nav class="doc-toc"[\s\S]*?<\/nav>/));
    const unlisted = new Set();
    const sections = [...part(pages.privacy, /<article class="prose" aria-labelledby="android-app">[\s\S]*?<\/article>/).matchAll(/<h[23] id="([^"]+)"/g)].map((m) => m[1]);
    check(sections.length >= 10, `privacy: found only ${sections.length} sections in the Android app's policy (is the scan broken?)`);
    for (const id of sections.filter((s) => !unlisted.has(s))) {
      check(sidebar.includes(`#${id}`), `privacy: the sidebar list of sections doesn't link to #${id}`);
    }
  }
  const policy = appFile('PRIVACY.md');
  if (policy) {
    check(policy.match(/^Effective date: (.*)$/m)?.[1] === effective, `privacy: effective ${effective}; the app's PRIVACY.md says ${policy.match(/^Effective date: (.*)$/m)?.[1]}`);
    const plain = (s) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, '\'').replace(/&gt;/g, '>').replace(/\s+/g, ' ').replace(/ ([.,;:)])/g, '$1').replace(/\( /g, '(').trim();
    const fromApp = plain(policy.replace(/^Effective date: .*$/m, '').replace(/^#+ /gm, '').replace(/\*\*/g, '').replace(/^\s*- /gm, ''));
    const article = part(pages.privacy, /<article class="prose" aria-labelledby="android-app">[\s\S]*?<\/article>/)
      .replace(/<p class="eyebrow">[\s\S]*?<\/p>/, '').replace(/<p class="meta">[\s\S]*?<\/p>/, '');
    const onPage = plain(pageText(article));
    let at = 0;
    while (at < fromApp.length && fromApp[at] === onPage[at]) at++;
    check(onPage === fromApp, `privacy: the Android app's policy differs from the app's PRIVACY.md at "…${onPage.slice(Math.max(0, at - 40), at + 40)}…" (PRIVACY.md: "…${fromApp.slice(Math.max(0, at - 40), at + 40)}…")`);
  }

  // What 4.0.0 made untrue, on every page: the old sizes, "Four languages", Usugami-ocr.apk being
  // bigger than Usugami.apk, a 30 MB language pack, "works on most phones".
  for (const [name, html] of Object.entries(pages)) {
    const text = pageText(part(html, /<main[\s\S]*?<\/main>/));
    for (const re of [/\babout (?:3|2\.8|14|5\.1) MB\b/i, /\b5\.1 MB\b/, /\b30 MB\b/, /Four languages/, /bigger than Usugami\.apk/, /works on most phones/i]) {
      check(!re.test(text), `${name}: says "${text.match(re)?.[0]}", which isn't true of the Android app since 4.0.0`);
    }
  }
}

/**
 * What tools/build-tool-pages.mjs does with a page about one kind of file (variantOf), and the
 * mistakes in tools/tool-pages.mjs it refuses, tried on copies of the real pages.
 */
function checkToolPageRules() {
  const copy = () => Object.fromEntries(Object.entries(TOOL_PAGES).map(([id, t]) => [id, { ...t }]));
  const variantOf = (id, extra = {}) => {
    const { card, ...rest } = TOOL_PAGES[id];
    return { ...rest, id: 'try', slug: 'try-to-pdf', name: 'Try to PDF', variantOf: id, ...extra };
  };
  const cards = Object.values(TOOL_PAGES).filter((t) => t.variantOf === undefined);
  const [first, second] = cards;

  // The pages as they are, given by hand, come out the same.
  const real = buildToolPages();
  const again = buildToolPages({ toolPages: copy() });
  check(JSON.stringify([...again.files]) === JSON.stringify([...real.files]), 'tool pages: the pages differ when tools/tool-pages.mjs is passed in');

  // A variant of a tool that has none yet: right after its tool in the pages, the sitemap and More
  // PDF tools, under its tool's icon and group, with a button that opens its tool, and no card.
  {
    const lone = real.pages.findLast((p) => p.variantOf === null && !real.pages.some((v) => v.variantOf === p.id));
    const tool = TOOL_PAGES[lone.id];
    // Listed first, to show that the order comes from Home's cards and not from the list.
    const built = buildToolPages({ toolPages: { try: variantOf(tool.id), ...copy() } });
    const order = built.pages.map((p) => p.id);
    const at = order.indexOf('try');
    check(at > 0 && order[at - 1] === tool.id, `tool pages: a variant should follow its tool (${tool.id}), not ${order[at - 1]}`);
    check(JSON.stringify(order.filter((id) => id !== 'try')) === JSON.stringify(real.pages.map((p) => p.id)), 'tool pages: a variant shouldn\'t move the other pages');
    check(built.pages[at].variantOf === tool.id && built.pages[at - 1].variantOf === null, 'tool pages: the pages should say which tool they are a variant of');
    const locs = [...built.files.get('sitemap.xml').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    const expected = ['', 'app/', ...built.pages.map((p) => `${p.slug}/`), 'download/', 'privacy/'].map((path) => `https://usugami.com/${path}`);
    check(JSON.stringify(locs) === JSON.stringify(expected), `tool pages: the sitemap should list a variant after its tool: ${locs.join(', ')}`);
    const html = built.files.get('try-to-pdf/index.html') ?? '';
    const parent = built.files.get(`${tool.slug}/index.html`);
    const hero = (page) => page.match(/<section class="page-hero tool-hero"[\s\S]*?<\/section>/)?.[0] ?? '';
    const badge = (page) => hero(page).match(/<div class="tool-title">[\s\S]*?<p class="eyebrow">[^<]*<\/p>/)?.[0];
    check(!!badge(html) && badge(html) === badge(parent), 'tool pages: a variant should show its tool\'s icon and group');
    check(hrefs(hero(html))[0] === `../app/#/tool/${tool.opens}` && pageText(hero(html)).includes(buttonLabel(tool)), 'tool pages: a variant\'s button should open its tool');
    check(html.includes('<link rel="canonical" href="https://usugami.com/try-to-pdf/">'), 'tool pages: a variant should have a canonical address of its own');
    check(html.includes('<li><a href="./" aria-current="page">Try to PDF</a></li>'), 'tool pages: a variant should be marked as the current page in More PDF tools');
    const index = [...parent.matchAll(/<li><a href="(?:\.\.\/([a-z0-9-]+)\/|\.\/)"/g)].map((m) => m[1] ?? tool.slug);
    check(index[index.indexOf(tool.slug) + 1] === 'try-to-pdf', `tool pages: More PDF tools should list a variant after its tool: ${index.join(', ')}`);
    check(built.files.size === real.files.size + 1, `tool pages: one more file expected with a variant, got ${built.files.size - real.files.size}`);
  }

  // What the script refuses, each with a message that says what is wrong.
  const refuses = (what, pages, message) => {
    let said = null;
    try { buildToolPages({ toolPages: pages }); } catch (e) { said = e.message; }
    check(said !== null && message.test(said), `tool pages: ${what} should be refused with ${message}${said === null ? ', but the pages were built' : `, not "${said}"`}`);
  };
  refuses('a variant of a page there isn\'t', { ...copy(), try: variantOf(first.id, { variantOf: 'nothing' }) }, /variant of "nothing"/);
  refuses('a variant of a variant', { ...copy(), try: variantOf(first.id), again: variantOf(first.id, { id: 'again', slug: 'again-to-pdf', variantOf: 'try' }) }, /variant of "try"/);
  refuses('a page with a card and variantOf', { ...copy(), try: variantOf(first.id, { card: first.card }) }, /card or variantOf, not both/);
  refuses('a page with neither a card nor variantOf', { ...copy(), try: variantOf(first.id, { variantOf: undefined }) }, /try: card is missing/);
  refuses('a variant with an empty variantOf', { ...copy(), try: variantOf(first.id, { variantOf: '' }) }, /try: variantOf is missing/);
  refuses('two pages at one address', { ...copy(), try: variantOf(first.id, { slug: second.slug }) }, /same slug/);
  refuses('a page listed under another id', { ...copy(), other: variantOf(first.id) }, /listed as "other" has the id "try"/);
  refuses('two pages for one card', { ...copy(), try: { ...first, id: 'try', slug: 'try-to-pdf' } }, /same card/);
  refuses('a page that opens a tool without a page', { ...copy(), try: variantOf(first.id, { opens: 'nothing' }) }, /opens "nothing"/);
  refuses('a card Home doesn\'t have', { ...copy(), try: { ...first, id: 'try', slug: 'try-to-pdf', card: 'nothing' } }, /isn't in one of Home's feature groups/);
  {
    const pages = copy();
    delete pages[first.id];
    for (const [id, t] of Object.entries(pages)) if (t.variantOf === first.id || t.opens === first.id) delete pages[id];
    refuses('a card on Home without a page', pages, /has no tool page/);
  }
  // Home's cards as the script reads them, by their class list: the real Home changed in one place.
  {
    const home = readFileSync(join(root, 'site', 'index.html'), 'utf8');
    const tag = new RegExp(`<article class="card feature[^"]*" aria-labelledby="f-${first.card}">`);
    const link = new RegExp(`<(h[34]) id="f-${first.card}"><a class="feature-link" href="${first.slug}/">([^<]+)</a></\\1>`);
    check(tag.test(home) && link.test(home), `tool pages: couldn't find the card f-${first.card} on Home to try the script's rules`);
    const homeRefuses = (what, changed, message) => {
      let said = null;
      try { buildToolPages({ home: changed }); } catch (e) { said = e.message; }
      check(said !== null && message.test(said), `tool pages: ${what} should be refused with ${message}${said === null ? ', but the pages were built' : `, not "${said}"`}`);
    };
    homeRefuses('a card whose name isn\'t linked and that isn\'t feature-android', home.replace(link, `<$1 id="f-${first.card}">$2</$1>`), /has no link to a tool page and isn't marked feature-android/);
    homeRefuses('a feature-android card whose name is a link', home.replace(tag, `<article class="card feature feature-android" aria-labelledby="f-${first.card}">`), /only the Android app has \(feature-android\), so its name can't be a link/);
    homeRefuses('a card linking to another tool\'s page', home.replace(link, `<$1 id="f-${first.card}"><a class="feature-link" href="${second.slug}/">$2</a></$1>`), new RegExp(`links to "${second.slug}/", not to its tool page ${first.slug}/`));
    homeRefuses('a card the script can\'t read', home.replace(tag, `<article class="feature card" aria-labelledby="f-${first.card}">`), /couldn't read every card/);
  }
  console.log('tool pages: a variant follows its tool, and the script refuses 15 kinds of mistake');
}

/**
 * The tool pages name the web app's controls in <strong>: every bold word in their leads, steps,
 * features and questions (and the questions every page shares) must be a text the web app shows,
 * one of site/app/locales/en/*.js (a {1} in it stands for a number, as in "Convert 3 files to PDF"),
 * so a button renamed on a screen fails here until its pages follow. NOT_LABELS lists the bold
 * words that name no control (none today).
 */
async function checkToolPageLabels() {
  const NOT_LABELS = new Set([]);
  const { SHARED } = await import('../tools/tool-pages.mjs');
  const dir = new URL('../site/app/locales/en/', import.meta.url);
  const texts = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    for (const value of Object.values((await import(new URL(file, dir).href)).default)) {
      texts.push(...(typeof value === 'string' ? [value] : Object.values(value ?? {}).filter((v) => typeof v === 'string')));
    }
  }
  const plain = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A text with no letters of its own ("{1}") names nothing.
  const labels = texts.filter((s) => /\p{L}/u.test(s.replace(/\{\d\}/g, ''))).map((s) => new RegExp(`^${plain(s).split(/\{\d\}/).map(escape).join('\\d[\\d,.]*')}$`));
  const isLabel = (words) => NOT_LABELS.has(words) || labels.some((re) => re.test(words));
  check(labels.length > 500 && isLabel('Convert 3 files to PDF') && isLabel('Save as…') && !isLabel('Convert files to PDF') && !isLabel('3'),
    `tool pages: the labels from site/app/locales/en can't be read as expected (${labels.length} texts)`);
  const unknown = new Map();
  const read = (where, html) => {
    for (const [, inner] of String(html ?? '').matchAll(/<strong>([\s\S]*?)<\/strong>/g)) {
      const words = plain(inner);
      if (!isLabel(words)) unknown.set(words, [...(unknown.get(words) ?? []), where]);
    }
  };
  let pages = 0;
  for (const t of Object.values(TOOL_PAGES)) {
    pages++;
    read(`${t.slug} lead`, t.lead);
    t.steps.forEach((s, i) => read(`${t.slug} step ${i + 2}`, s.html));
    t.features.forEach((f, i) => read(`${t.slug} feature ${i + 1}`, f));
    t.faq.forEach((f, i) => { read(`${t.slug} question ${i + 1}`, f.q); read(`${t.slug} answer ${i + 1}`, f.a); });
  }
  SHARED.faq.forEach((f, i) => read(`shared answer ${i + 1}`, f.a));
  for (const [words, where] of unknown) {
    check(false, `tool pages: <strong>${words}</strong> isn't a text of the web app (site/app/locales/en): rename it as the screen shows it, or add it to NOT_LABELS in checkToolPageLabels if it names no control (${where.join(', ')})`);
  }
  console.log(`tool pages: the bold words of ${pages} pages are the web app's labels`);
}


async function outPath(name) {
  await mkdir(outputDir, { recursive: true });
  return join(outputDir, name);
}

// ---------- The checker itself ----------

async function testChecker() {
  const dir = await mkdtemp(join(tmpdir(), 'usugami-check-'));
  const site = join(dir, 'site');
  const put = async (path, text) => {
    await mkdir(join(site, path, '..'), { recursive: true });
    await writeFile(join(site, path), text);
  };
  const okScript = "console.log('hi')";
  const hash = createHash('sha256').update(okScript).digest('base64');
  try {
    await put('index.html', `<!doctype html><html lang="en"><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'sha256-${hash}'">
<link rel="stylesheet" href="style.css">
<link rel="stylesheet" href="//fonts.example.com/a.css">
<link rel="alternate" hreflang="fr" href="https://usugami.com/fr/">
<link rel="icon" href="Icon.PNG">
<script>${okScript}</script>
<script>console.log('changed')</script>
<!-- <img src="/commented-out.png"> -->
</head><body>
<img src="/root.png" alt="">
<script src="https://cdn.example.com/lib.js"></script>
<img srcset="ok.png 1x, https://img.example.com/b.png 2x" alt="">
<a href="https://github.com/Nath-Goa/usugami">fine</a>
<a href="missing/">missing</a>
<a href="docs/">folder without index</a>
<a href="#here" id="here">here</a>
<a href="#nowhere">nowhere</a>
<a href="page.html#sec">fine</a>
<a href="page.html#zzz">bad anchor</a>
<a href="app/#/tool/split">route</a>
<a href="ok.png" ping="https://track.example.com">ping</a>
<p id="here">duplicate</p>
<div style="background: url(/bg.png)"></div>
</body></html>`);
    await put('page.html', '<!doctype html><html lang="en"><body><h2 id="sec">Section</h2></body></html>');
    await put('icon.png', 'x');
    await put('ok.png', 'x');
    await put('docs/readme.txt', 'x');
    await put('app/index.html', '<!doctype html><html lang="en"><body><script type="module" src="./main.js"></script></body></html>');
    await put('app/ok.js', 'export const ok = 1;\n');
    await put('app/main.js', `// fetch('/commented-out') is only a comment
import { ok } from './ok.js';
import bad from 'https://esm.sh/x';
import missing from './missing.js';
import bare from 'pdf-lib';
const s = "// not a comment"; fetch('/api/data');
const w = new Worker('https://cdn.example.com/worker.js');
const f = new URL('../../outside.js', import.meta.url);
const g = new URL('ok.js', import.meta.url);
const folder = new URL('./', import.meta.url); const route = new URL('./share-target/', import.meta.url);
const t = \`\${'x'}\`; navigator.sendBeacon('x');
document.cookie = 'a=b';
gtag('config', 'G-1');
`);
    await put('app/vendor/lib.js', "fetch('https://default.example.com/data'); import('https://cdn.example.com/x.js');\n");
    await put('app/worker.js', "importScripts('//cdn.example.com/x.js', './ok.js');\n");
    await put('style.css', `/* url(/commented.png) */
@import url("https://fonts.googleapis.com/css2?family=Inter");
body { background: url(/bg.png); }
.a { background: url('ok.png'); }
.b { background: url(missing.png); }
.c { mask: url(#svg-mask); background: url(data:image/png;base64,AAAA); }
`);
    await put('app/manifest.webmanifest', JSON.stringify({ start_url: '/', scope: './', icons: [{ src: 'https://example.com/i.png' }, { src: '../ok.png' }], share_target: { action: './share' } }, null, 2));
    await put('CNAME', 'usugami.com\n');
    // Content-Security-Policy <meta>s that don't protect the page: after a <link>, without
    // default-src, letting other hosts in, sending reports away, or in <body>.
    await put('csp-bad.html', `<!doctype html><html><head><link rel="stylesheet" href="style.css">
<meta http-equiv="Content-Security-Policy" content="script-src 'self' https://cdn.example.com *; img-src data: http:; report-uri https://r.example.com/x">
</head><body></body></html>`);
    await put('csp-body.html', `<!doctype html><html><head></head><body>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'"></body></html>`);
    // Structured data for search engines: valid JSON, with its schema.org @context and an @type.
    await put('ld.html', `<!doctype html><html><head><script type="application/ld+json">{"@context": "https://schema.org", "@type": "WebSite", "name": "ok"}</script>
<script type="application/ld+json">{"@context": "https://schema.org", "@type": "WebSite",}</script>
<script type="application/ld+json">[{"@type": "BreadcrumbList"}]</script>
</head><body></body></html>`);

    const { problems } = checkSite({ siteDir: site });
    const text = problems.map((p) => `${p.file.split('/').slice(-2).join('/')}:${p.line} ${p.message}`);
    const expect = [
      [/CNAME.*CNAME file/],
      [/index\.html:4 .*outside resource "\/\/fonts\.example\.com/],
      [/index\.html:6 .*Icon\.PNG" differs in upper and lower case/],
      [/index\.html:8 .*Content-Security-Policy: add 'sha256-/],
      [/index\.html:11 .*root-relative URL "\/root\.png"/],
      [/index\.html:12 .*outside resource "https:\/\/cdn\.example\.com\/lib\.js"/],
      [/index\.html:13 .*outside resource "https:\/\/img\.example\.com\/b\.png"/],
      [/index\.html:15 .*"missing\/" not found/],
      [/index\.html:16 .*folder "docs\/" has no index\.html/],
      [/index\.html:18 .*anchor "#nowhere" not found/],
      [/index\.html:20 .*anchor "#zzz" not found in page\.html/],
      [/index\.html:22 .*ping.*tracking/],
      [/index\.html:23 .*id "here" is used more than once/],
      [/index\.html:24 .*root-relative URL "\/bg\.png"/],
      [/index\.html:24 .*style attribute.*Content-Security-Policy/],
      [/main\.js:3 .*outside resource "https:\/\/esm\.sh\/x"/],
      [/main\.js:4 .*"\.\/missing\.js" not found/],
      [/main\.js:5 .*bare import "pdf-lib"/],
      [/main\.js:6 .*root-relative URL "\/api\/data"/],
      [/main\.js:7 .*outside resource "https:\/\/cdn\.example\.com\/worker\.js"/],
      [/main\.js:8 .*points outside the site/],
      [/main\.js:\d+ .*tracking or cookies: "sendBeacon"/],
      [/main\.js:\d+ .*tracking or cookies: "document\.cookie"/],
      [/main\.js:\d+ .*tracking or cookies: "gtag\("/],
      [/worker\.js:1 .*outside resource "\/\/cdn\.example\.com\/x\.js"/],
      [/style\.css:2 .*CSS @import.*fonts\.googleapis\.com/],
      [/style\.css:3 .*root-relative URL "\/bg\.png"/],
      [/style\.css:5 .*"missing\.png" not found/],
      [/manifest\.webmanifest:\d+ .*start_url: root-relative/],
      [/manifest\.webmanifest:\d+ .*outside resource "https:\/\/example\.com\/i\.png"/],
      [/csp-bad\.html:1 .*<link> comes before the page's Content-Security-Policy/],
      [/csp-bad\.html:2 .*has no default-src/],
      [/csp-bad\.html:2 .*script-src allows "https:\/\/cdn\.example\.com"/],
      [/csp-bad\.html:2 .*script-src allows "\*"/],
      [/csp-bad\.html:2 .*img-src allows "http:"/],
      [/csp-bad\.html:2 .*report-uri sends reports/],
      [/csp-body\.html:2 .*is in <body>/],
      [/ld\.html:2 .*structured data \(ld\+json\) is not valid JSON/],
      [/ld\.html:3 .*structured data \(ld\+json\) needs "@context"/],
    ];
    for (const [re] of expect) check(text.some((t) => re.test(t)), `check-site missed ${re} in:\n    ${text.join('\n    ')}`);
    const wrong = [/share-target/, /commented/, /default\.example\.com/, /alternate/, /usugami\.com\/fr/, /github\.com\/Nath-Goa/, /#here" not found/, /#\/tool/, /ok\.js/, /\.\/share/, /svg-mask/, /data:image/, /"\.\/" /, /index\.html:7 /, /ld\.html:1 /];
    for (const re of wrong) check(!text.some((t) => re.test(t)), `check-site wrongly reported ${re}:\n    ${text.filter((t) => re.test(t)).join('\n    ')}`);
    check(text.length === expect.length, `check-site reported ${text.length} problems, expected ${expect.length}:\n    ${text.join('\n    ')}`);
    // As CI runs it (--require-csp): a page without a Content-Security-Policy <meta> is reported too.
    const noCsp = (r) => r.problems.filter((p) => /no Content-Security-Policy <meta>/.test(p.message)).map((p) => p.file.split('/').slice(-2).join('/'));
    check(noCsp(checkSite({ siteDir: site })).length === 0, 'without requireCsp, a page without a Content-Security-Policy is not reported');
    const required = noCsp(checkSite({ siteDir: site, requireCsp: true }));
    check(required.some((f) => /(^|\/)page\.html$/.test(f)) && required.includes('app/index.html'), `requireCsp reports page.html and app/index.html: ${required.join(', ')}`);

    // The command line prints a report and exits with 1 on problems, 0 on a clean site.
    const cli = spawnSync(process.execPath, [join(root, 'tools', 'check-site.mjs'), join(root, 'site', 'index.html')], { encoding: 'utf8', cwd: root });
    check(cli.status === 0 && /no problems/.test(cli.stdout), `check-site on site/index.html: exit ${cli.status}\n${cli.stdout}${cli.stderr}`);
    await rm(join(site, 'CNAME'));
    const bad = spawnSync(process.execPath, ['-e', `import('${new URL('../tools/check-site.mjs', import.meta.url).href}').then(({ checkSite }) => { const r = checkSite({ siteDir: ${JSON.stringify(site)} }); process.exit(r.problems.length ? 1 : 0); })`], { encoding: 'utf8' });
    check(bad.status === 1, `check-site API on the bad site should fail, got exit ${bad.status} ${bad.stderr}`);
    console.log(`check-site on a site with mistakes: ${text.length} problems found, as expected`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
