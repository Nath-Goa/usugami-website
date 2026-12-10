// The look of the website pages (site/assets/css/site.css): the Android app 3.0.0's, as the web
// app's kit draws it, from the --u-* tokens of site/assets/css/tokens.css.
//
//   node tests/site-look.test.mjs
//
// From the files, with no browser: site.css reads only the --u-* tokens, its own --page-* values
// (defined at its top from --u-* tokens or plain lengths), --coffee, --on-coffee and --font-mono;
// it writes no colour of its own, no gradient, no shadow but the menu's, no hover that fills, no
// weight but 400, 500 and 700; and it has a block for Windows' contrast themes that gives buttons,
// sheets and chips an edge.
// In Chromium: the ground, a sheet and its edge, the primary button (its colours, 52 px, a pill) and
// the body text are the tokens' values in light, in dark and with Dark chosen in the web app; a
// button reached with Tab has the 2 px focus outline; Roboto is the font drawn; every text on Home,
// Download, Privacy, a tool page and the 404 page is at least 4.5:1 against what it lies on, light
// and dark (translucent fills composited), and no button there has a fill within 1.2:1 of what it
// lies on without an edge; printed with the dark theme on, every text on Home and a tool page is
// still at least 4.5:1 on the white page; a tool page's list of every tool leaves no hole under a
// group at 768 and 1280 px; Scan document's card lies on its two under-sheets, which
// show above it and not over it; on Download the Google Play badge is drawn at least as large as
// each other badge at 320, 412 and 1280 px, and at 1280 px Google Play and GitHub are side by side
// with Obtainium and F-Droid under them; under forced colours a button, a sheet and a chip have an
// edge and the current page is marked. In Firefox and WebKit, at 360 px: the tokens, Roboto and the
// under-sheets.
import { withPage, root } from './harness.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

const started = performance.now();
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };
const seconds = (t) => ((performance.now() - t) / 1000).toFixed(1);

const css = readFileSync(join(root, 'site', 'assets', 'css', 'site.css'), 'utf8');
const tokensCss = readFileSync(join(root, 'site', 'assets', 'css', 'tokens.css'), 'utf8');

// ---------- The tokens ----------

/** The custom properties declared in the first block that starts with `opener`. */
function block(text, opener) {
  const at = text.indexOf(opener);
  if (at < 0) throw new Error(`tokens.css: no block ${opener}`);
  const open = text.indexOf('{', at);
  const body = text.slice(open + 1, text.indexOf('}', open));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]));
}

const plain = stripComments(tokensCss);
const TOKENS = {
  light: block(plain, ':root {'),
  dark: { ...block(plain, ':root {'), ...block(plain, ':root[data-theme="dark"] {') },
};

/** A colour as [r, g, b, a] from #rgb, #rrggbb, rgb(r g b / a) or rgb(r, g, b) / rgba(r, g, b, a). */
function rgba(value) {
  const v = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (m) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1);
  }
  m = /^rgba?\(([^)]+)\)$/.exec(v);
  if (!m) throw new Error(`not a colour: ${value}`);
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

const same = (a, b) => a.slice(0, 3).every((x, i) => Math.abs(x - b[i]) <= 1) && Math.abs(a[3] - b[3]) <= 0.01;
const token = (theme, name) => rgba(TOKENS[theme][name]);

// ---------- From the files ----------

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * The style rules of a style sheet, each with its selector, its declarations and the at-rules it
 * sits in ("@media (forced-colors: active)" and so on).
 */
function rules(text) {
  const out = [];
  const walk = (src, at) => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf('{', i);
      if (open < 0) break;
      const head = src.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (depth && j < src.length) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      const body = src.slice(open + 1, j - 1);
      if (head.startsWith('@')) walk(body, [...at, head]);
      else {
        const decls = [...body.matchAll(/([\w-]+)\s*:\s*([^;]+)(?:;|$)/g)].map(([, prop, value]) => ({ prop: prop.toLowerCase(), value: value.trim() }));
        out.push({ selector: head, decls, at });
      }
      i = j;
    }
  };
  walk(stripComments(text), []);
  return out;
}

{
  const t = performance.now();
  const sheet = rules(css);
  const decls = sheet.flatMap((r) => r.decls.map((d) => ({ ...d, rule: r })));

  // The custom properties it reads, and those it defines.
  const read = new Set([...stripComments(css).matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]));
  const own = decls.filter((d) => d.prop.startsWith('--'));
  const allowed = (name) => /^--u-/.test(name) || /^--page-/.test(name) || ['--coffee', '--on-coffee', '--font-mono'].includes(name);
  const strays = [...read].filter((n) => !allowed(n));
  check(!strays.length, `site.css reads custom properties it shouldn't (old names?): ${strays.join(', ')}`);
  const missing = [...read].filter((n) => !n.startsWith('--page-') && !(n in TOKENS.light));
  check(!missing.length, `site.css reads tokens tokens.css doesn't define: ${missing.join(', ')}`);
  const pageDefined = new Set(own.map((d) => d.prop));
  const undefinedPage = [...read].filter((n) => n.startsWith('--page-') && !pageDefined.has(n));
  check(!undefinedPage.length, `site.css reads --page-* values it never defines: ${undefinedPage.join(', ')}`);
  for (const d of own) {
    check(/^--page-/.test(d.prop), `site.css defines ${d.prop} (in ${d.rule.selector}): only --page-* values are its own`);
    check(d.rule.selector === ':root', `site.css defines ${d.prop} in "${d.rule.selector}", not at :root`);
    check(/^var\(--u-[\w-]+\)$/.test(d.value) || /^\d+(\.\d+)?px$/.test(d.value), `${d.prop}: ${d.value} is neither a --u-* token nor a plain length`);
  }

  // No colour of its own: colours come from tokens (system colours only for the contrast themes).
  const NAMED = /\b(white|black|red|green|blue|yellow|orange|purple|pink|gray|grey|silver|maroon|navy|teal|olive|lime|aqua|fuchsia|gold|violet|indigo|brown|beige)\b/i;
  const SYSTEM = /\b(Canvas|CanvasText|ButtonText|ButtonFace|Highlight|HighlightText|GrayText|LinkText|Field|FieldText)\b/;
  for (const d of decls) {
    if (d.prop.startsWith('--')) continue;
    const where = `${d.rule.selector} { ${d.prop}: ${d.value} }`;
    check(!/#[0-9a-f]{3,8}\b/i.test(d.value) && !/\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\(/i.test(d.value) && !NAMED.test(d.value),
      `site.css writes a colour of its own: ${where}`);
    if (SYSTEM.test(d.value)) check(d.rule.at.some((a) => /forced-colors/.test(a)), `a system colour outside the contrast themes' block: ${where}`);
    check(!/gradient\(/i.test(d.value), `a gradient: ${where}`);
    check(!['text-shadow', 'backdrop-filter', '-webkit-backdrop-filter', 'filter'].includes(d.prop) && !/drop-shadow/.test(d.value), `a shadow, blur or filter: ${where}`);
    // Weights 400 and 500, and 700 for the few bold words (the carried Roboto has no others).
    const weights = d.prop === 'font-weight' ? [d.value] : d.prop === 'font' ? (d.value.match(/^\s*(\d{3})\b/) ?? []).slice(1) : [];
    for (const w of weights) check(['400', '500', '700'].includes(w), `font weight ${w}: ${where}`);
  }
  const shadows = decls.filter((d) => d.prop === 'box-shadow');
  check(shadows.length === 1 && shadows[0].value === 'var(--u-shadow-menu)' && /\.nav-menu/.test(shadows[0].rule.selector),
    `the menu's shadow should be the only one: ${shadows.map((d) => `${d.rule.selector} { box-shadow: ${d.value} }`).join('; ')}`);
  // No hover fills: a hover may only underline.
  for (const r of sheet.filter((x) => /:hover/.test(x.selector))) {
    const bad = r.decls.filter((d) => !d.prop.startsWith('text-decoration') && d.prop !== 'text-underline-offset');
    check(!bad.length, `a hover that does more than underline: ${r.selector} { ${bad.map((d) => `${d.prop}: ${d.value}`).join('; ')} }`);
  }
  // Windows' contrast themes drop fills: buttons, sheets and chips need edges there.
  const forced = sheet.filter((r) => r.at.some((a) => /forced-colors:\s*active/.test(a)));
  const edged = (sel) => forced.some((r) => r.selector.split(',').map((s) => s.trim()).includes(sel) && r.decls.some((d) => /^border(-color|-width|-style)?$/.test(d.prop)));
  for (const sel of ['.btn', '.card', '.pills li', '.toc a::before']) check(edged(sel), `no edge for ${sel} in the forced-colors block`);
  console.log(`site.css: ${sheet.length} rules, ${read.size} custom properties read, checked in ${seconds(t)} s`);
}

// ---------- In the browsers ----------

/** The colours that matter on Home, as computed in the page. */
const readColours = (page) => page.evaluate(() => {
  const s = (sel) => document.querySelector(sel);
  const cs = (sel) => getComputedStyle(s(sel));
  const sheet = cs('.way:not(.way-brand)');
  const btn = s('.hero .btn-filled');
  const r = btn.getBoundingClientRect();
  return {
    ground: getComputedStyle(document.body).backgroundColor,
    text: getComputedStyle(document.body).color,
    sheet: sheet.backgroundColor,
    edge: sheet.borderTopColor,
    edgeWidth: sheet.borderTopWidth,
    sheetRadius: sheet.borderTopLeftRadius,
    primary: getComputedStyle(btn).backgroundColor,
    onPrimary: getComputedStyle(btn).color,
    buttonHeight: r.height,
    buttonRadius: parseFloat(getComputedStyle(btn).borderTopLeftRadius),
    shadow: getComputedStyle(btn).boxShadow,
  };
});

function checkColours(c, theme, where) {
  const pairs = [['ground', '--u-ground'], ['text', '--u-on-surface'], ['sheet', '--u-sheet'], ['edge', '--u-hairline'], ['primary', '--u-primary'], ['onPrimary', '--u-on-primary']];
  for (const [key, name] of pairs) check(same(rgba(c[key]), token(theme, name)), `${where}: ${key} is ${c[key]}, expected ${name} ${TOKENS[theme][name]}`);
  check(c.edgeWidth === '1px' && c.sheetRadius === '16px', `${where}: a sheet's edge is ${c.edgeWidth} and its corners ${c.sheetRadius}, expected 1px and 16px`);
  check(c.buttonHeight >= 51.5 && c.buttonRadius >= c.buttonHeight / 2 && c.shadow === 'none', `${where}: the primary button is ${c.buttonHeight.toFixed(1)} px tall with ${c.buttonRadius} px corners and shadow ${c.shadow}; expected a pill at least 52 px tall, no shadow`);
}

/** The faces of Roboto the page loaded (a face loads only when text is drawn in it). */
const robotoFaces = (page) => page.evaluate(async () => {
  await document.fonts.ready;
  return [...document.fonts].filter((f) => f.family.replace(/["']/g, '') === 'Roboto' && f.status === 'loaded').map((f) => f.weight).sort();
});

/**
 * One pixel of the window, as [r, g, b], from a 1 x 1 screenshot. (A PNG of one pixel: whatever its
 * row's filter, the bytes after the filter byte are the pixel.)
 */
async function pixel(page, x, y) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 }, scale: 'css' });
  const colourType = png[25];
  const idat = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  check(colourType === 2 || colourType === 6, `screenshot PNG of colour type ${colourType}`);
  return [raw[1], raw[2], raw[3]];
}

/**
 * Scan document's card on Home: its fill where its edge is, under nothing (the under-sheets lie
 * under it, not over it), the first under-sheet just above its far top corner, the second above
 * that, and the ground higher up (nothing clips them and nothing else is drawn there).
 */
async function checkScanSheets(page, theme, where) {
  // Measured again until two frames agree: pictures above the card finishing their load, or its
  // reveal, move it a little on a busy machine, and the spots are taken from where it is.
  const measure = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const card = document.querySelector('.feature-scan');
    card.scrollIntoView({ block: 'center', behavior: 'instant' });
    const b = card.getBoundingClientRect();
    done({ left: b.left, right: b.right, top: b.top });
  }))));
  let r = await measure();
  for (let i = 0; i < 25; i++) {
    const again = await measure();
    const still = again.top === r.top && again.left === r.left && again.right === r.right;
    r = again;
    if (still) break;
    await page.waitForTimeout(100);
  }
  const near = (rgb, name) => rgb.every((v, i) => Math.abs(v - token(theme, name)[i]) <= 3);
  const x = Math.round(r.right - 24);
  const spots = [
    ['the card', Math.round((r.left + r.right) / 2), Math.round(r.top + 4), '--u-lilac'],
    ['the first under-sheet', x, Math.round(r.top - 4), '--u-fan-1'],
    ['the second under-sheet', x, Math.round(r.top - 11), '--u-fan-2'],
    ['the ground above them', x, Math.round(r.top - 22), '--u-ground'],
  ];
  for (const [what, px, py, name] of spots) {
    const rgb = await pixel(page, px, py);
    check(near(rgb, name), `${where}: Scan document's card: ${what} at ${px},${py} is rgb(${rgb.join(', ')}), expected ${name} ${TOKENS[theme][name]}`);
  }
}

/**
 * Every text on the page against what it lies on, at least 4.5:1: each element with text of its
 * own, its colour over the fills of it and its ancestors, composited from the ground up.
 */
const lowContrast = (page) => page.evaluate(() => {
  const parse = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const out = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg, script, style, noscript, template')) continue;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    if (!text) continue;
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1 || getComputedStyle(el).visibility !== 'visible') continue;
    const fills = [];
    for (let n = el; n; n = n.parentElement) fills.push(parse(getComputedStyle(n).backgroundColor));
    let ground = [255, 255, 255, 1];
    for (const f of fills.reverse()) if (f && f[3] > 0) ground = over(f, ground);
    const colour = over(parse(getComputedStyle(el).color), ground);
    const r = ratio(colour, ground);
    if (r < 4.5) out.push(`"${text.slice(0, 30)}" (${el.tagName.toLowerCase()}.${[...el.classList].join('.')}) ${r.toFixed(2)}:1`);
  }
  return out;
});

/**
 * Buttons that can hardly be told from what they lie on: a fill within 1.2:1 of the fill under it
 * and no edge (such as the tonal fill on the lilac sheet).
 */
const faintButtons = (page) => page.evaluate(() => {
  const parse = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c) => c.slice(0, 3).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const out = [];
  for (const el of document.querySelectorAll('.btn')) {
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue;
    const s = getComputedStyle(el);
    if (parseFloat(s.borderTopWidth) >= 1 && parse(s.borderTopColor)[3] > 0) continue;
    const fills = [];
    for (let n = el.parentElement; n; n = n.parentElement) fills.push(parse(getComputedStyle(n).backgroundColor));
    let ground = [255, 255, 255, 1];
    for (const f of fills.reverse()) if (f && f[3] > 0) ground = over(f, ground);
    const fill = over(parse(s.backgroundColor), ground);
    const [hi, lo] = [lum(fill), lum(ground)].sort((x, y) => y - x);
    const r = (hi + 0.05) / (lo + 0.05);
    if (r < 1.2) out.push(`"${el.textContent.trim().slice(0, 30)}" ${r.toFixed(2)}:1`);
  }
  return out;
});

/** The groups of a tool page's "every tool" list: none more than 40 px below what is above it. */
const toolIndexHoles = (page) => page.evaluate(() => {
  const index = document.querySelector('.tool-index');
  const top = index.getBoundingClientRect().top;
  // Measured by what a group draws, its title and its list, since a grid cell stretches to its row.
  const groups = [...index.children].map((g) => ({
    name: g.querySelector('h3').textContent,
    left: g.getBoundingClientRect().left,
    top: g.firstElementChild.getBoundingClientRect().top,
    bottom: g.lastElementChild.getBoundingClientRect().bottom,
  }));
  return groups.flatMap((g) => {
    const above = groups.filter((o) => o !== g && Math.abs(o.left - g.left) < 2 && o.bottom <= g.top + 1);
    const gap = g.top - (above.length ? Math.max(...above.map((o) => o.bottom)) : top);
    return gap > 40 ? [`${g.name} lies ${gap.toFixed(0)} px below what is above it`] : [];
  });
});

const PAGES = [['home', ''], ['download', 'download/'], ['privacy', 'privacy/'], ['tool page', 'merge-pdf/'], ['404', 'no/such/page']];

// Chromium, a phone: the tokens in three themes, focus, the font, contrast, the under-sheets, the
// badges at three widths and the sources two by two, and the contrast themes.
{
  const t = performance.now();
  await withPage(async (page, url) => {
    const where = 'chromium 412';
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(url, { waitUntil: 'load' });
    checkColours(await readColours(page), 'light', `${where} light`);
    const faces = await robotoFaces(page);
    check(faces.includes('400') && faces.includes('500'), `${where}: Roboto isn't the font drawn (faces loaded: ${faces.join(', ') || 'none'})`);
    await checkScanSheets(page, 'light', `${where} light`);

    // A button reached with Tab: 2 px of the focus colour, 1 px out from its pill.
    await page.evaluate(() => scrollTo(0, 0));
    let ring = null;
    for (let i = 0; i < 8 && !ring; i++) {
      await page.keyboard.press('Tab');
      ring = await page.evaluate(() => {
        const a = document.activeElement;
        if (!a?.matches('.btn')) return null;
        const s = getComputedStyle(a);
        return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset, text: a.textContent.trim() };
      });
    }
    check(ring, `${where}: Tab never reached a button on Home`);
    if (ring) check(ring.style === 'solid' && ring.width === '2px' && same(rgba(ring.color), token('light', '--u-focus')) && ring.offset === '1px',
      `${where}: "${ring.text}" reached with Tab has the outline ${ring.style} ${ring.width} ${ring.color} at ${ring.offset}, expected solid 2px ${TOKENS.light['--u-focus']} at 1px`);

    // Every text readable, in light and in dark.
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [name, path] of PAGES) {
        await page.goto(url + path, { waitUntil: 'load' });
        const low = await lowContrast(page);
        check(!low.length, `${where} ${scheme} ${name}: text under 4.5:1: ${low.slice(0, 8).join('; ')}${low.length > 8 ? ` and ${low.length - 8} more` : ''}`);
        const faint = await faintButtons(page);
        check(!faint.length, `${where} ${scheme} ${name}: a button hardly told from what it lies on: ${faint.join('; ')}`);
      }
    }

    // Printed with the dark theme on: every text still readable on the white page.
    await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
    for (const [name, path] of [['home', ''], ['tool page', 'merge-pdf/']]) {
      await page.goto(url + path, { waitUntil: 'load' });
      const low = await lowContrast(page);
      check(!low.length, `${where} print dark ${name}: text under 4.5:1: ${low.slice(0, 8).join('; ')}${low.length > 8 ? ` and ${low.length - 8} more` : ''}`);
    }
    await page.emulateMedia({ media: 'screen' });

    // Dark from the device, and Dark chosen in the web app with a light device.
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(url, { waitUntil: 'load' });
    checkColours(await readColours(page), 'dark', `${where} dark`);
    await checkScanSheets(page, 'dark', `${where} dark`);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.evaluate(() => localStorage.setItem('usugami.settings', JSON.stringify({ appearance: 'dark' })));
    await page.reload({ waitUntil: 'load' });
    checkColours(await readColours(page), 'dark', `${where} Dark chosen`);
    await page.evaluate(() => localStorage.clear());

    // A tool page's list of every tool: no hole under a short group beside Create PDF's long one.
    for (const width of [768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url + 'merge-pdf/', { waitUntil: 'load' });
      const holes = await toolIndexHoles(page);
      check(!holes.length, `chromium ${width} tool page: holes in the list of every tool: ${holes.join('; ')}`);
    }

    // Download: the Google Play badge never smaller than another; the four sources two by two.
    for (const width of [320, 412, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url + 'download/', { waitUntil: 'load' });
      const badges = await page.$$eval('.badges img', (imgs) => imgs.map((i) => ({ alt: i.alt, w: i.getBoundingClientRect().width, h: i.getBoundingClientRect().height })));
      const play = badges.find((b) => /Google Play/.test(b.alt));
      check(play && badges.length >= 3 && badges.every((b) => play.w >= b.w - 0.5 && play.h >= b.h - 0.5),
        `chromium ${width} download: the Google Play badge is drawn smaller than another: ${badges.map((b) => `${b.alt} ${b.w.toFixed(0)}x${b.h.toFixed(0)}`).join(', ')}`);
    }
    const box = await page.evaluate(() => Object.fromEntries(['google-play', 'github', 'obtainium', 'fdroid'].map((id) => {
      const r = document.getElementById(id).getBoundingClientRect();
      return [id, { left: r.left, right: r.right, top: r.top, bottom: r.bottom }];
    })));
    const g = box['google-play'];
    check(Math.abs(g.top - box.github.top) < 1 && g.right <= box.github.left && Math.abs(box.obtainium.top - box.fdroid.top) < 1 && box.obtainium.right <= box.fdroid.left &&
      box.obtainium.top >= Math.max(g.bottom, box.github.bottom) - 1 && Math.abs(box.obtainium.left - g.left) < 1,
      `chromium 1280 download: Google Play and GitHub should be side by side, Obtainium and F-Droid under them: ${JSON.stringify(box)}`);

    // Windows' contrast themes: edges where the fills were, and the current page marked.
    await page.emulateMedia({ colorScheme: 'light', forcedColors: 'active' });
    const edges = await page.evaluate(() => {
      const edge = (el, pseudo) => {
        const s = getComputedStyle(el, pseudo);
        return { width: parseFloat(s.borderTopWidth), style: s.borderTopStyle, color: s.borderTopColor };
      };
      const current = document.querySelector('.nav-wide a[aria-current="page"]');
      const other = document.querySelector('.nav-wide a:not([aria-current])');
      return {
        button: edge(document.querySelector('.btn-tonal')),
        sheet: edge(document.querySelector('.card')),
        chip: edge(document.querySelector('.toc a'), '::before'),
        marked: getComputedStyle(current).backgroundColor !== getComputedStyle(other).backgroundColor,
      };
    });
    for (const [what, e] of Object.entries(edges).filter(([k]) => k !== 'marked')) {
      check(e.width >= 1 && e.style === 'solid' && rgba(e.color)[3] > 0, `chromium 1280 forced colours: the ${what} has no edge (${e.width}px ${e.style} ${e.color})`);
    }
    check(edges.marked, 'chromium 1280 forced colours: the current page (Download) isn\'t marked in the navigation');
  // The 404 page's own "404 Not Found" is let through (a file that fails to load fails the colours).
  }, { viewport: { width: 412, height: 915 }, allowConsole: [/status of 404/] });
  console.log(`chromium: tokens in three themes, focus, Roboto, contrast and buttons on ${PAGES.length} pages, print in dark, the tool list, under-sheets, badges, sources, forced colours in ${seconds(t)} s`);
}

// Firefox and WebKit, at a phone's width: the tokens, the font and the under-sheets.
for (const browser of ['firefox', 'webkit']) {
  const t = performance.now();
  await withPage(async (page, url) => {
    const where = `${browser} 360`;
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(url, { waitUntil: 'load' });
    checkColours(await readColours(page), 'light', where);
    const faces = await robotoFaces(page);
    check(faces.includes('400') && faces.includes('500'), `${where}: Roboto isn't the font drawn (faces loaded: ${faces.join(', ') || 'none'})`);
    await checkScanSheets(page, 'light', where);
  // WebKit's screenshots add a style element, which the pages' Content-Security-Policy refuses and
  // reports (check-site.mjs sees to it that the pages themselves have no inline style).
  }, { browser, viewport: { width: 360, height: 740 }, allowConsole: browser === 'webkit' ? [/^Refused to apply a stylesheet because its hash/] : [] });
  console.log(`${browser}: tokens, Roboto, under-sheets in ${seconds(t)} s`);
}

if (failures.length) {
  throw new Error(`${failures.length} problem${failures.length === 1 ? '' : 's'}:\n- ` + failures.join('\n- '));
}
console.log(`site-look.test.mjs: all checks passed in ${seconds(started)} s`);
