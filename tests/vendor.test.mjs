// The vendored libraries (site/app/vendor, made by tools/vendor.mjs): that they are what
// npm run vendor makes from node_modules, that every license file they point at is there, the
// change made to Tesseract's Hindi data, the fonts tokens.css names, and that THIRD_PARTY_NOTICES.md
// has a row for each download badge. Node, and Chromium pages for the Devanagari and Arabic fonts:
// what a screen in Hindi or Arabic is drawn in, and that no other language downloads them.
//
//   node tests/vendor.test.mjs
import { readFile, readdir, mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { join, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { assert, root, withPage } from './harness.mjs';

const started = Date.now();
let count = 0;
async function test(name, fn) {
  const t = Date.now();
  await fn();
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}

const vendor = join(root, 'site/app/vendor');
const nm = join(root, 'node_modules');
const require = createRequire(import.meta.url);
const vendorScript = join(root, 'tools/vendor.mjs');

async function files(dir, base = '') {
  const out = [];
  for (const e of await readdir(join(dir, base), { withFileTypes: true })) {
    const p = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await files(dir, p));
    else out.push(p);
  }
  return out.sort();
}

/** A .traineddata file's entries (tesseract's tessdatamanager.cpp format), null where absent. */
function entries(data) {
  const n = data.readInt32LE(0);
  const offsets = Array.from({ length: n }, (_, i) => Number(data.readBigInt64LE(4 + 8 * i)));
  return offsets.map((o, i) => {
    if (o < 0) return null;
    const next = offsets.slice(i + 1).find((x) => x >= 0) ?? data.length;
    return data.subarray(o, next);
  });
}
const traineddata = async (path) => gunzipSync(await readFile(path));

await test('every license file a vendored script points at is next to it', async () => {
  let pointers = 0;
  for (const f of await files(vendor)) {
    if (!/\.(m?js)$/.test(f)) continue;
    const text = await readFile(join(vendor, f), 'utf8');
    for (const [, name] of text.matchAll(/For license information please see (\S+?\.LICENSE\.txt)/g)) {
      pointers++;
      assert(existsSync(join(vendor, dirname(f), name)), `${f} points at ${name}, which is missing`);
    }
  }
  // tesseract.esm.min.js, worker.min.js and fontkit.esm.min.js.
  assert(pointers >= 3, `pointers found: ${pointers}`);
  for (const name of ['tesseract.min.js.LICENSE.txt', 'worker.min.js.LICENSE.txt']) {
    const shipped = await readFile(join(vendor, 'tesseract', name));
    assert(shipped.equals(await readFile(join(nm, 'tesseract.js/dist', name))), `${name} as tesseract.js publishes it`);
  }
});

await test('fontkit\'s license file covers every package esbuild bundles into it', async () => {
  const result = await build({
    entryPoints: [join(nm, '@cantoo/fontkit/dist/browser-module.mjs')],
    absWorkingDir: root,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    metafile: true,
    outfile: join(root, '.tmp/fontkit-check.js'),
    logLevel: 'silent',
  });
  const packages = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    const m = input.match(/^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//);
    if (m) packages.add(m[1]);
  }
  assert(packages.size >= 5, `bundled packages: ${[...packages]}`);
  const text = await readFile(join(vendor, 'fontkit/fontkit.esm.min.js.LICENSE.txt'), 'utf8');
  for (const dir of packages) {
    const { name, version } = require(join(root, dir, 'package.json'));
    assert(text.includes(`\n${name} ${version}\n`), `${name} ${version} has a section`);
  }
  for (const part of ['Unicode', 'Apache License', 'Copyright (c) 2014-present Devon Govett']) {
    assert(text.includes(part), `includes ${part}`);
  }
  const bundle = await readFile(join(vendor, 'fontkit/fontkit.esm.min.js'), 'utf8');
  assert(bundle.startsWith('/*! For license information please see fontkit.esm.min.js.LICENSE.txt */'), 'the bundle points at it');
});

await test('PDF.js\'s QuickJS build has its licenses next to it', async () => {
  const wasm = await readdir(join(vendor, 'pdfjs/wasm'));
  assert(wasm.includes('quickjs-eval.wasm') && wasm.includes('quickjs-eval.js'), 'QuickJS files');
  // pdfjs-dist 6.5 ships both texts itself; an older one ships none, and npm run vendor copies
  // the ones in licenses/ instead.
  for (const [name, text] of [['LICENSE_QUICKJS.txt', 'QuickJS.txt'], ['LICENSE_PDFJS_QUICKJS.txt', 'pdf.js.quickjs.txt']]) {
    const shipped = await readFile(join(vendor, 'pdfjs/wasm', name), 'utf8');
    const own = join(root, 'node_modules/pdfjs-dist/wasm', name.replace(/\.txt$/, ''));
    const expected = existsSync(own) ? own : join(root, 'licenses', text);
    assert(shipped === await readFile(expected, 'utf8'), `${name} is ${relative(root, expected)}`);
  }
});

await test('every license text is served with an extension browsers show (.txt or .md), none bare', async () => {
  // GitHub Pages and tools/serve.mjs serve a file without an extension as
  // application/octet-stream, which browsers download instead of showing.
  const all = await files(vendor);
  const licenses = all.filter((f) => /^(?:licen[cs]e|copying)/i.test(f.split('/').pop()));
  const bare = licenses.filter((f) => !/\.(?:txt|md)$/i.test(f));
  assert(!bare.length, `license files without .txt or .md: ${bare}`);
  // The ones the app's Open-source licenses screen links to (js/screens/licenses.js).
  for (const f of ['pdf-lib/LICENSE.md', 'fontkit/LICENSE.txt', 'fflate/LICENSE.txt', 'pdfjs/LICENSE.txt',
    'tesseract/LICENSE.md', 'tesseract/core/LICENSE.txt', 'libheif/LICENSE.txt', 'material-icons/LICENSE.txt', 'roboto/LICENSE.txt',
    'noto-sans-devanagari/LICENSE.txt', 'noto-sans-arabic/LICENSE.txt']) {
    assert(all.includes(f), `${f} is there`);
  }
  // Each is the package's own text, unchanged.
  for (const [f, from] of [['fontkit/LICENSE.txt', '@cantoo/fontkit/LICENSE'], ['fflate/LICENSE.txt', 'fflate/LICENSE'],
    ['pdfjs/LICENSE.txt', 'pdfjs-dist/LICENSE'], ['pdfjs/cmaps/LICENSE.txt', 'pdfjs-dist/cmaps/LICENSE'],
    ['tesseract/core/LICENSE.txt', 'tesseract.js-core/LICENSE'], ['libheif/LICENSE.txt', 'libheif-js/LICENSE'],
    ['material-icons/LICENSE.txt', '@material-design-icons/svg/LICENSE'], ['roboto/LICENSE.txt', '@fontsource/roboto/LICENSE'],
    ['noto-sans-devanagari/LICENSE.txt', '@fontsource/noto-sans-devanagari/LICENSE'],
    ['noto-sans-arabic/LICENSE.txt', '@fontsource/noto-sans-arabic/LICENSE']]) {
    assert((await readFile(join(vendor, f))).equals(await readFile(join(nm, from))), `${f} is ${from}`);
  }
});

await test('THIRD_PARTY_NOTICES.md section 9 has a row for each badge in site/assets/img/badges/, and none for a file that is not there', async () => {
  const notices = await readFile(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const section = notices.slice(notices.indexOf('\n## 9. '), notices.indexOf('\n## 10. '));
  assert(section.includes('### Download badges'), 'section 9 has the Download badges');
  const badges = (await readdir(join(root, 'site/assets/img/badges'))).sort();
  assert(badges.length >= 3, `badges: ${badges}`);
  const rows = [...section.matchAll(/^\| `([^`]+\.(?:png|webp|svg|jpe?g))` \|/gm)].map((m) => m[1]).sort();
  for (const name of badges) assert(rows.includes(name), `site/assets/img/badges/${name} has no row in section 9 of THIRD_PARTY_NOTICES.md`);
  for (const name of rows) assert(badges.includes(name), `section 9 has a row for ${name}, which is not in site/assets/img/badges/`);
  // The trademarks of the badges' owners, as Download's credits say them.
  const words = section.replace(/\s+/g, ' ');
  for (const line of ['Google Play and the Google Play logo are trademarks of Google LLC', 'GitHub and the GitHub logo are trademarks of GitHub, Inc.']) assert(words.includes(line), `section 9 should say: ${line}`);
});

await test('the language data names no settings the engine lacks, and is otherwise unchanged', async () => {
  // Hindi's data names two settings the engine lacks, Italian's one that makes it look for a file
  // (ita.special-words) the data doesn't come with: each a console error when a worker starts.
  const unknown = ['classify_misfit_junk_penalty', 'merge_fragments_in_matrix', 'user_words_suffix'];
  // Every text language of the app (OcrLanguage), as lib/tesseract.js names them.
  const { OCR_LANGS } = await import(pathToFileURL(join(root, 'site/app/js/lib/tesseract.js')).href);
  const codes = [...new Set(Object.values(OCR_LANGS).flatMap((c) => c.split('+')))].sort();
  const vendored = (await readdir(join(vendor, 'tesseract/lang'))).map((f) => f.replace('.traineddata.gz', '')).sort();
  assert(JSON.stringify(codes) === JSON.stringify(vendored), `lib/tesseract.js reads ${codes}, vendor has ${vendored}`);
  // English, French, Spanish, Hindi, German, Portuguese, Indonesian and Italian. Arabic is an app
  // language that no model of the app reads, so it has none.
  assert(codes.length === 8 && codes.includes('ita') && !codes.includes('ara'), `eight languages' data, Italian among them, no Arabic: ${codes}`);
  for (const lang of codes) {
    const ours = entries(await traineddata(join(vendor, `tesseract/lang/${lang}.traineddata.gz`)));
    const theirs = entries(await traineddata(join(nm, `@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`)));
    assert(ours.length === theirs.length, `${lang}: ${ours.length} entries`);
    for (let i = 1; i < ours.length; i++) {
      assert((ours[i] === null) === (theirs[i] === null), `${lang}: entry ${i} present in both or neither`);
      assert(!ours[i] || ours[i].equals(theirs[i]), `${lang}: entry ${i} unchanged`);
    }
    if (!theirs[0]) {
      assert(!ours[0], `${lang}: no config`);
      continue;
    }
    const before = theirs[0].toString('utf8').split('\n');
    const after = ours[0].toString('utf8').split('\n');
    const settings = (ls) => ls.filter((l) => l.trim() && !l.startsWith('#'));
    const expected = settings(before).filter((l) => !unknown.includes(l.split(/\s+/)[0]));
    assert(JSON.stringify(settings(after)) === JSON.stringify(expected), `${lang}: every other setting kept, in order: ${settings(after)}`);
    // Only whole lines were taken out.
    let k = 0;
    for (const l of before) if (k < after.length && l === after[k]) k++;
    assert(k === after.length, `${lang}: the config is the original with lines removed`);
  }
  const hin = (await traineddata(join(vendor, 'tesseract/lang/hin.traineddata.gz'))).toString('latin1');
  assert(!/classify_misfit_junk_penalty|merge_fragments_in_matrix/.test(hin), 'Hindi data no longer names them');
  const ita = (await traineddata(join(vendor, 'tesseract/lang/ita.traineddata.gz'))).toString('latin1');
  assert(!/user_words_suffix/.test(ita), 'Italian data no longer names the user words file it lacks');
  // The package's own file does name it: the change is made by npm run vendor, not by the package.
  assert((await traineddata(join(nm, '@tesseract.js-data/ita/4.0.0_best_int/ita.traineddata.gz'))).toString('latin1').includes('user_words_suffix special-words'), 'the package\'s Italian data names it');
});

// The screens' fonts: folder, @font-face family, file name and unicode-range of each, and for the
// two that belong to one language the html lang whose --u-font alone may name the family.
const SCREEN_FONTS = [
  { dir: 'roboto', pkg: '@fontsource/roboto', family: '"Roboto"', file: /^roboto-latin-(\d+)-normal\.woff2$/, range: /^U\+0000-00FF,/ },
  { dir: 'noto-sans-devanagari', pkg: '@fontsource/noto-sans-devanagari', family: '"Usugami Devanagari"', file: /^noto-sans-devanagari-devanagari-(\d+)-normal\.woff2$/, range: /^U\+0900-097F,/, lang: 'hi' },
  // Its range stays inside the Arabic blocks (and the joiners): Latin letters and digits are Roboto's.
  { dir: 'noto-sans-arabic', pkg: '@fontsource/noto-sans-arabic', family: '"Usugami Arabic"', file: /^noto-sans-arabic-arabic-(\d+)-normal\.woff2$/, range: /^U\+0600-06FF,/, lang: 'ar',
    within: [[0x0600, 0x08FF], [0x200C, 0x200E], [0xFB50, 0xFDFF], [0xFE70, 0xFEFC]] },
];

/** The code point ranges of a unicode-range value, as [from, to] pairs. */
const codePointRanges = (value) => value.split(',').map((part) => {
  const [, from, to] = part.trim().match(/^U\+([0-9A-F]+)(?:-([0-9A-F]+))?$/i) ?? [];
  return [parseInt(from, 16), parseInt(to ?? from, 16)];
});

await test('Fonts: tokens.css\'s @font-face rules name the vendored files; Roboto is kept at install, the Devanagari font only in Hindi, the Arabic font only in Arabic', async () => {
  const css = (await readFile(join(root, 'site/assets/css/tokens.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  const prop = (rule, name) => rule.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`))?.[1].trim();
  const sw = await readFile(join(root, 'site/app/sw.js'), 'utf8');
  for (const font of SCREEN_FONTS) {
    const files = (await readdir(join(vendor, font.dir))).filter((f) => f.endsWith('.woff2')).sort();
    assert(JSON.stringify(files.map((f) => f.match(font.file)?.[1])) === '["400","500","700"]', `${font.dir}: vendored ${files}`);
    for (const f of files) {
      assert((await readFile(join(vendor, font.dir, f))).equals(await readFile(join(nm, font.pkg, 'files', f))), `${f} is the package's file, unchanged`);
    }
    const named = [];
    for (const rule of rules.filter((r) => prop(r, 'font-family') === font.family)) {
      assert(prop(rule, 'font-display') === 'swap', `font-display ${prop(rule, 'font-display')}`);
      assert(prop(rule, 'font-style') === 'normal', `font-style ${prop(rule, 'font-style')}`);
      const src = prop(rule, 'src');
      const m = src.match(/^url\("\.\.\/\.\.\/app\/vendor\/([^/"]+)\/([^/"]+)"\) format\("woff2"\)$/);
      assert(m && m[1] === font.dir && font.file.test(m[2]), `src: ${src}`);
      assert(prop(rule, 'font-weight') === m[2].match(font.file)[1], `${m[2]} is weight ${prop(rule, 'font-weight')}`);
      // Only the letters the files have: other letters fall through to the next fonts in --u-font.
      assert(font.range.test(prop(rule, 'unicode-range') ?? ''), `${m[2]} has its unicode-range: ${prop(rule, 'unicode-range')}`);
      for (const [from, to] of font.within ? codePointRanges(prop(rule, 'unicode-range')) : []) {
        assert(font.within.some(([a, b]) => from >= a && to <= b), `${m[2]}'s unicode-range names U+${from.toString(16)}-${to.toString(16)}, outside the font's own letters`);
      }
      named.push(m[2]);
    }
    assert(JSON.stringify(named.sort()) === JSON.stringify(files), `${font.family}'s @font-face rules name ${named}`);
  }
  assert(rules.length === 9, `nine @font-face rules (three fonts, three weights): ${rules.length}`);
  // Roboto first everywhere; each language's own family only in --u-font for its language.
  const fontLines = [...css.matchAll(/([^{}]*)\{[^}]*?--u-font:\s*([^;]+);/g)].map((m) => [m[1].trim(), m[2]]);
  assert(JSON.stringify(fontLines.map(([selector]) => selector)) === JSON.stringify([':root', ':root:lang(hi)', ':root:lang(ar)']),
    `--u-font set three times, for every language, for Hindi and for Arabic: ${JSON.stringify(fontLines)}`);
  for (const [selector, value] of fontLines) {
    assert(value.startsWith('"Roboto",'), `Roboto first in ${selector}`);
    for (const font of SCREEN_FONTS.filter((f) => f.lang)) {
      assert(value.includes(font.family) === (selector === `:root:lang(${font.lang})`), `${font.family} only under :root:lang(${font.lang}): ${selector} { --u-font: ${value} }`);
    }
  }
  for (const f of ['400', '500', '700']) assert(sw.includes(`  'vendor/roboto/roboto-latin-${f}-normal.woff2',\n`), `sw.js's SHELL keeps Roboto ${f}, so the app has it offline`);
  // Not in SHELL (an English visit would download it), kept as data once used.
  const shell = sw.match(/\nconst SHELL = \[([\s\S]*?)\n\];/)?.[1];
  assert(shell?.includes("'vendor/roboto/") && !shell.includes('noto-sans-devanagari') && !shell.includes('noto-sans-arabic'), 'neither the Devanagari nor the Arabic font is in sw.js\'s SHELL');
  assert(!shell.includes('.traineddata'), 'no language data is in sw.js\'s SHELL');
  assert(sw.includes("rest.startsWith('vendor/noto-sans-devanagari/')"), 'sw.js\'s isData keeps the Devanagari font across versions');
  assert(sw.includes("rest.startsWith('vendor/noto-sans-arabic/')"), 'sw.js\'s isData keeps the Arabic font across versions');
});

await test('Open-source licenses: every row\'s purpose text is defined, and each screen font shows the font\'s own version', async () => {
  const source = await readFile(join(root, 'site/app/js/screens/licenses.js'), 'utf8');
  // t() gives a missing key back as text, so the screen would print it. The screen's strings are
  // locales/en/common.js's (tests/strings.test.mjs only sees keys written as t('...') calls).
  const { default: common } = await import(pathToFileURL(join(root, 'site/app/locales/en/common.js')).href);
  const purposes = [...source.matchAll(/purpose:\s*'([^']+)'/g)].map((m) => m[1]);
  assert(purposes.length >= 11, `rows with a purpose: ${purposes.length}`);
  const missing = purposes.filter((key) => common[key] == null);
  assert(!missing.length, `the licenses screen would print these keys as text; define them in site/app/locales/en/common.js: ${missing}`);
  // The screen gives each font's own version (Roboto 3.015), not its @fontsource package's
  // (5.3.0): the files' name tables say it. The row still covers the package, so
  // vendor/VERSIONS.json is all listed.
  const { create } = require('@cantoo/fontkit');
  for (const [name, font] of [['Roboto', SCREEN_FONTS[0]], ['Noto Sans Devanagari', SCREEN_FONTS[1]], ['Noto Sans Arabic', SCREEN_FONTS[2]]]) {
    const row = source.match(new RegExp(`name: '${name}',[^\\n]*`))?.[0] ?? '';
    const shown = row.match(/fixedVersion: '([^']+)'/)?.[1];
    assert(shown, `the ${name} row gives the font's version itself: ${row}`);
    assert(row.includes(`packages: ['${font.pkg}']`), `the ${name} row covers ${font.pkg}`);
    for (const f of (await readdir(join(vendor, font.dir))).filter((x) => x.endsWith('.woff2'))) {
      const file = create(await readFile(join(vendor, font.dir, f)));
      assert(file.version?.match(/^Version (\d+\.\d+)/)?.[1] === shown, `${f} says "${file.version}", the screen "${shown}"`);
      assert(String(file['OS/2'].usWeightClass) === f.match(font.file)[1], `${f}: weight ${file['OS/2'].usWeightClass}`);
    }
  }
});

// A screen in Hindi (the html element's lang, as core/i18n.js sets it) draws Devanagari in the
// vendored font, in the weight asked; one in English draws the language screen's हिन्दी with the
// device's fonts and never downloads it. The app is in English here (until Hindi is switched on in
// locales/languages.js), so the lang is set as i18n.js would.
await test('Chromium: Hindi screens are drawn in the vendored Devanagari font; English ones never download it', async () => {
  await withPage(async (page, url) => {
    const fontRequests = [];
    page.on('request', (r) => { if (r.url().includes('/vendor/noto-sans-devanagari/')) fontRequests.push(r.url().split('/').pop()); });
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    // A row title and a row detail, as on the language screen and Settings (500 and 400).
    const show = () => page.evaluate(async () => {
      document.getElementById('font-probe')?.remove();
      const probe = document.createElement('div');
      probe.id = 'font-probe';
      for (const [id, type, text] of [['probe-title', 'title-medium', 'हिन्दी'], ['probe-detail', 'body-medium', 'भाषा चुनें']]) {
        const p = document.createElement('p');
        p.id = id;
        p.style.font = `var(--u-type-${type})`;
        p.textContent = text;
        probe.append(p);
      }
      document.body.append(probe);
      await document.fonts.ready;
      return [...document.fonts].filter((f) => f.family.replace(/"/g, '') === 'Usugami Devanagari').map((f) => `${f.weight} ${f.status}`).sort();
    });
    const client = await page.context().newCDPSession(page);
    await client.send('DOM.enable');
    await client.send('CSS.enable');
    /** The fonts Chromium drew an element's text in: [family, from a web font]. */
    const drawnIn = async (selector) => {
      const { root } = await client.send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId });
      return fonts.map((f) => [f.familyName, f.isCustomFont]);
    };
    assert(await page.evaluate(() => document.documentElement.lang) === 'en', 'the app opens in English');
    const english = await show();
    assert(english.length === 3 && english.every((s) => s.endsWith('unloaded')), `English: the faces stay unloaded: ${english}`);
    const englishFonts = await drawnIn('#probe-title');
    assert(!englishFonts.some(([name, custom]) => custom && /Devanagari/.test(name)), `English: हिन्दी in the device's fonts: ${JSON.stringify(englishFonts)}`);
    assert(fontRequests.length === 0, `English: no request for the font: ${fontRequests}`);
    await page.evaluate(() => { document.documentElement.lang = 'hi'; });
    const hindi = await show();
    assert(hindi.includes('400 loaded') && hindi.includes('500 loaded'), `Hindi: the faces used are loaded: ${hindi}`);
    for (const [selector, family] of [['#probe-title', 'Noto Sans Devanagari Medium'], ['#probe-detail', 'Noto Sans Devanagari']]) {
      // Roboto may draw the space between words; every Devanagari letter is the site's font, in
      // the weight asked (the files' own names).
      const fonts = (await drawnIn(selector)).filter(([name]) => !/^Roboto\b/.test(name));
      assert(fonts.length === 1 && fonts[0][0] === family && fonts[0][1] === true, `Hindi: ${selector} drawn in ${JSON.stringify(fonts)}, not ${family} from the site`);
    }
    assert(JSON.stringify([...new Set(fontRequests)].sort()) === JSON.stringify(['noto-sans-devanagari-devanagari-400-normal.woff2', 'noto-sans-devanagari-devanagari-500-normal.woff2']),
      `Hindi: the two weights used, from this site: ${fontRequests}`);
  });
});

await test('The Arabic font draws the Arabic alphabet, its punctuation and the joiners, in each weight', async () => {
  const { create } = require('@cantoo/fontkit');
  const wanted = [];
  for (let c = 0x0621; c <= 0x063A; c++) wanted.push(c);   // hamza to ghain
  for (let c = 0x0641; c <= 0x064A; c++) wanted.push(c);   // feh to yeh
  // The vowel marks, the comma, semicolon and question mark, the percent sign, and the joiners the
  // app's strings carry (U+200C, U+200E).
  wanted.push(0x064B, 0x064C, 0x064D, 0x064E, 0x064F, 0x0650, 0x0651, 0x0652, 0x060C, 0x061B, 0x061F, 0x066A, 0x200C, 0x200E);
  for (const weight of [400, 500, 700]) {
    const font = create(await readFile(join(vendor, 'noto-sans-arabic', `noto-sans-arabic-arabic-${weight}-normal.woff2`)));
    const missing = wanted.filter((c) => !font.hasGlyphForCodePoint(c)).map((c) => 'U+' + c.toString(16));
    assert(!missing.length, `weight ${weight} lacks ${missing}`);
    // Digits and Latin letters are Roboto's: the Arabic cut doesn't carry them.
    assert(!font.hasGlyphForCodePoint(0x31) && !font.hasGlyphForCodePoint(0x61), `weight ${weight} is the Arabic cut only`);
  }
});

// Hindi and Arabic share the app's "joined" type (Type.kt): every size and weight kept, no letter
// spacing (their letters join) and taller lines. Hindi's values are the ones it had before Arabic
// came, frozen here: sharing the rule must not move a pixel of Hindi.
await test('Type: Hindi\'s sizes, lines and spacing are as they were, Arabic has the same, other languages keep theirs', async () => {
  const css = (await readFile(join(root, 'site/assets/css/tokens.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
    selectors: selectors.split(',').map((x) => x.trim()),
    declarations: [...body.matchAll(/(--u-[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  }));
  /** The custom properties an html element of `lang` has from tokens.css's own rules, as written. */
  const resolved = (lang) => {
    const out = {};
    for (const b of blocks) {
      if (b.selectors.some((x) => x === ':root' || x === `:root:lang(${lang})`)) for (const [name, value] of b.declarations) out[name] = value;
    }
    return out;
  };
  const joined = {
    display: '400 1.875rem/2.5rem', headline: '400 1.5rem/2.125rem', 'headline-medium': '500 1.625rem/2.25rem',
    'title-large': '500 1.25rem/1.875rem', 'title-medium': '500 1rem/1.625rem', 'title-small': '500 0.9375rem/1.5rem',
    'body-large': '400 1rem/1.625rem', 'body-medium': '400 0.875rem/1.5rem', 'body-small': '400 0.8125rem/1.375rem',
    'label-large': '500 0.875rem/1.375rem', 'label-medium': '500 0.75rem/1.25rem', 'label-small': '500 0.6875rem/1.125rem',
    section: '500 1.0625rem/1.625rem',
  };
  for (const lang of ['hi', 'ar']) {
    const r = resolved(lang);
    for (const [name, value] of Object.entries(joined)) {
      assert(r[`--u-type-${name}`] === `${value} var(--u-font)`, `${lang}: --u-type-${name} is ${r[`--u-type-${name}`]}`);
      assert(r[`--u-track-${name}`] === '0', `${lang}: --u-track-${name} is ${r[`--u-track-${name}`]}`);
    }
  }
  const base = resolved('en');
  assert(base['--u-type-display'] === '400 1.875rem/2.25rem var(--u-font)' && base['--u-track-display'] !== '0', `other languages keep the tracked type: ${base['--u-type-display']}, ${base['--u-track-display']}`);
  for (const lang of ['fr', 'de', 'it']) assert(JSON.stringify(resolved(lang)) === JSON.stringify(base), `${lang} has the base tokens and nothing of Hindi's or Arabic's`);
});

/** The fonts Chromium drew an element's text in, as [family name, from a web font]. */
async function platformFonts(page) {
  const client = await page.context().newCDPSession(page);
  await client.send('DOM.enable');
  await client.send('CSS.enable');
  return async (selector) => {
    const { root } = await client.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { fonts } = await client.send('CSS.getPlatformFontsForNode', { nodeId });
    return fonts.map((f) => [f.familyName, f.isCustomFont]);
  };
}

// The app in Arabic draws Arabic letters in the vendored Noto Sans Arabic (Latin letters and digits
// stay in Roboto, as on Android), and loads a weight only when it paints in it. Every other
// language leaves the files alone, also where the word العربية is on screen (Settings' language
// dialog, the language list), and a language screen in Arabic uses them from the first paint.
await test('Chromium: Arabic screens are drawn in the vendored Arabic font, Latin letters and digits in Roboto; English and Hindi screens never download it', async () => {
  await withPage(async (page, url) => {
    const requests = [];
    page.on('request', (r) => { if (r.url().includes('/vendor/noto-sans-arabic/')) requests.push(r.url().split('/').pop()); });
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    const faces = () => page.evaluate(() => [...document.fonts].filter((f) => f.family.replace(/"/g, '') === 'Usugami Arabic').map((f) => `${f.weight} ${f.status}`).sort());
    const drawnIn = await platformFonts(page);
    // English: Settings' language dialog lists العربية, the language screen too.
    await page.evaluate(() => { location.hash = '#/settings'; });
    await page.waitForSelector('#app > .screen[data-route="settings"]:not([aria-busy])');
    await page.click('.settings-list .ui-list-main >> nth=0');
    await page.waitForSelector('dialog[open] .ui-radio-row:has-text("العربية")');
    await page.evaluate(() => document.fonts.ready);
    const inDialog = await drawnIn('dialog[open] [lang="ar"]');
    assert(!inDialog.some(([name, custom]) => custom || /Noto Sans Arabic/.test(name)), `English: العربية in Settings' dialog is in the device's fonts: ${JSON.stringify(inDialog)}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog', { state: 'detached' });
    await page.evaluate(() => { location.hash = '#/language'; });
    await page.waitForSelector('#app > .screen[data-route="language"]:not([aria-busy])');
    await page.evaluate(() => document.fonts.ready);
    const listed = await drawnIn('.language-page [lang="ar"]');
    assert(!listed.some(([name, custom]) => custom || /Noto Sans Arabic/.test(name)), `English: العربية in the device's fonts: ${JSON.stringify(listed)}`);
    assert((await faces()).every((s) => s.endsWith('unloaded')), `English: the Arabic faces stay unloaded: ${await faces()}`);
    assert(requests.length === 0, `English: no request for the font: ${requests}`);

    // Home has no Arabic on it: only what a probe puts there is drawn.
    await page.evaluate(() => { location.hash = '#/'; });
    await page.waitForSelector('#app > .screen[data-route="home"]:not([aria-busy])');
    await page.waitForFunction(() => !document.querySelector('.screen-leaving'));
    // A probe is a row title (500), a row detail (400) and Latin letters with digits.
    const show = async (lang, rows) => {
      await page.evaluate(async ([lang, rows]) => {
        document.documentElement.lang = lang;
        document.getElementById('font-probe')?.remove();
        const probe = document.createElement('div');
        probe.id = 'font-probe';
        for (const [id, type, text] of rows) {
          const p = document.createElement('p');
          p.id = id;
          p.style.font = `var(--u-type-${type})`;
          p.textContent = text;
          probe.append(p);
        }
        document.body.append(probe);
        probe.getBoundingClientRect();
        await document.fonts.ready;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await document.fonts.ready;
      }, [lang, rows]);
    };
    const arabic = [['probe-title', 'title-medium', 'اللغة'], ['probe-detail', 'body-medium', 'اختر لغة التطبيق']];
    await show('hi', arabic);
    assert(requests.length === 0, `Hindi: no request for the font: ${requests}`);
    assert(!(await drawnIn('#probe-title')).some(([name, custom]) => custom || /Noto Sans Arabic/.test(name)), `Hindi: Arabic letters in the device's fonts: ${JSON.stringify(await drawnIn('#probe-title'))}`);
    // Arabic with nothing but Latin letters and digits: Roboto draws them, the Arabic font stays unasked.
    await show('ar', [['probe-latin', 'title-medium', 'Usugami 12.5 MB PDF']]);
    assert(requests.length === 0, `Arabic, Latin letters and digits only: no request for the font: ${requests}`);
    assert((await drawnIn('#probe-latin')).every(([name]) => /^Roboto\b/.test(name)), `Arabic: Latin letters and digits in Roboto: ${JSON.stringify(await drawnIn('#probe-latin'))}`);
    // Arabic letters: the two weights that paint, from this site, once each.
    await show('ar', [...arabic, ['probe-mixed', 'body-medium', 'ملف PDF بحجم 12.5 MB']]);
    assert(JSON.stringify([...requests].sort()) === JSON.stringify(['noto-sans-arabic-arabic-400-normal.woff2', 'noto-sans-arabic-arabic-500-normal.woff2']),
      `Arabic: the two weights used, once each, from this site: ${requests}`);
    for (const [selector, family] of [['#probe-title', 'Noto Sans Arabic Medium'], ['#probe-detail', 'Noto Sans Arabic']]) {
      const fonts = (await drawnIn(selector)).filter(([name]) => !/^Roboto\b/.test(name));
      assert(fonts.length === 1 && fonts[0][0] === family && fonts[0][1] === true, `Arabic: ${selector} drawn in ${JSON.stringify(fonts)}, not ${family} from the site`);
    }
    const mixed = await drawnIn('#probe-mixed');
    assert(mixed.some(([name, custom]) => custom && name === 'Noto Sans Arabic') && mixed.some(([name]) => /^Roboto\b/.test(name)),
      `Arabic: a line of Arabic, Latin letters and digits is drawn in both fonts: ${JSON.stringify(mixed)}`);
  });

  // A browser set to Arabic: the first launch's language screen is in Arabic and uses the font from its first paint.
  await withPage(async (page, url) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'languages', { get: () => ['ar-EG', 'ar'] });
      Object.defineProperty(navigator, 'language', { get: () => 'ar-EG' });
    });
    const requests = [];
    page.on('request', (r) => { if (r.url().includes('/vendor/noto-sans-arabic/')) requests.push(r.url().split('/').pop()); });
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    await page.waitForSelector('#app > .screen[data-route="language"]:not([aria-busy])');
    assert(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir]).then((x) => x.join()) === 'ar,rtl', 'the first launch is in Arabic');
    await page.evaluate(() => document.fonts.ready);
    const drawnIn = await platformFonts(page);
    const title = await drawnIn('.language-title');
    assert(title.some(([name, custom]) => custom && /^Noto Sans Arabic/.test(name)), `the language screen's title is in the site's Arabic font: ${JSON.stringify(title)}`);
    assert(requests.length >= 1 && new Set(requests).size === requests.length && requests.every((f) => /^noto-sans-arabic-arabic-(400|500|700)-normal\.woff2$/.test(f)),
      `each weight painted is requested once, from this site: ${requests}`);
    // Hindi's font is no part of it.
    assert(await page.evaluate(() => [...document.fonts].filter((f) => f.family.replace(/"/g, '') === 'Usugami Devanagari').every((f) => f.status === 'unloaded')), 'Arabic: the Devanagari faces stay unloaded');
  }, { firstLaunch: true });
});

// The same asking in Firefox and WebKit (unicode-range and a language-only family are every
// engine's to honour): English never asks for the Arabic font, Arabic letters under lang="ar" do.
for (const browser of ['firefox', 'webkit']) {
  await test(`${browser}: the Arabic font is asked for only by Arabic letters on a screen in Arabic`, async () => {
    await withPage(async (page, url) => {
      const requests = [];
      page.on('request', (r) => { if (r.url().includes('/vendor/noto-sans-arabic/')) requests.push(r.url().split('/').pop()); });
      await page.goto(url + 'app/');
      await page.waitForSelector('html[data-ready="true"]');
      const show = async (lang, text) => {
        await page.evaluate(async ([lang, text]) => {
          document.documentElement.lang = lang;
          document.getElementById('font-probe')?.remove();
          const p = document.createElement('p');
          p.id = 'font-probe';
          p.style.font = 'var(--u-type-body-medium)';
          p.textContent = text;
          document.body.append(p);
          p.getBoundingClientRect();
          await document.fonts.ready;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          await document.fonts.ready;
        }, [lang, text]);
      };
      await show('en', 'اختر لغة التطبيق');
      assert(requests.length === 0, `${browser}: English, no request for the font: ${requests}`);
      await show('ar', 'Usugami 12.5 MB PDF');
      assert(requests.length === 0, `${browser}: Arabic with Latin letters and digits only, no request: ${requests}`);
      await show('ar', 'اختر لغة التطبيق');
      assert(JSON.stringify(requests) === '["noto-sans-arabic-arabic-400-normal.woff2"]', `${browser}: Arabic letters, the weight painted: ${requests}`);
    }, { browser });
  });
}

// With the service worker: its install keeps neither the Arabic font nor Italian's data (an English
// visit would download them), and each is kept, as data that outlives a version of the site
// (usugami-runtime), when it is first used.
await test('Chromium, with the service worker: the Arabic font and Italian\'s data are kept when first used, not when it installs', async () => {
  await withPage(async (page, url) => {
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    });
    const kept = () => page.evaluate(async () => {
      const found = [];
      for (const name of await caches.keys()) {
        for (const r of await (await caches.open(name)).keys()) found.push([name.replace(/-dev$/, ''), r.url.replace(/^.*\/app\//, '')]);
      }
      return found;
    });
    // The install is done once the shell holds the strings of the last language (Arabic's).
    for (let i = 0; ; i++) {
      if ((await kept()).some(([cache, file]) => cache === 'usugami-shell' && file === 'locales/ar/common.js')) break;
      assert(i < 200, 'the service worker kept the shell');
      await page.waitForTimeout(100);
    }
    const mine = (list) => list.filter(([, file]) => /^vendor\/(noto-sans-arabic\/|tesseract\/lang\/ita\.)/.test(file));
    assert(mine(await kept()).length === 0, `the install keeps neither: ${JSON.stringify(mine(await kept()))}`);
    // The app in Arabic draws a screen: the font's weights it paints are fetched, and kept as data.
    await page.evaluate(async () => {
      document.documentElement.lang = 'ar';
      const p = document.createElement('p');
      p.style.font = 'var(--u-type-body-medium)';
      p.textContent = 'اختر لغة التطبيق';
      document.body.append(p);
      await document.fonts.ready;
    });
    for (let i = 0; ; i++) {
      const found = mine(await kept());
      if (found.length) {
        assert(found.every(([cache, file]) => cache === 'usugami-runtime' && /^vendor\/noto-sans-arabic\/noto-sans-arabic-arabic-400-normal\.woff2$/.test(file)), `the font weight painted, in the data cache: ${JSON.stringify(found)}`);
        break;
      }
      assert(i < 100, 'the font was kept when used');
      await page.waitForTimeout(100);
    }
    // Reading in Italian: its data, as data too.
    await page.evaluate(async () => {
      document.documentElement.lang = 'en';
      const { createRecognizer } = await import('./js/engine/ocr.js');
      (await createRecognizer('it')).terminate();
    });
    for (let i = 0; ; i++) {
      const found = mine(await kept()).filter(([, file]) => file.startsWith('vendor/tesseract/'));
      if (found.length) {
        assert(found.every(([cache, file]) => cache === 'usugami-runtime' && file === 'vendor/tesseract/lang/ita.traineddata.gz'), `Italian's data, in the data cache: ${JSON.stringify(found)}`);
        break;
      }
      assert(i < 100, 'Italian\'s data was kept when used');
      await page.waitForTimeout(100);
    }
  }, { serviceWorkers: 'allow' });
});

await test('site/app/vendor is what npm run vendor makes from node_modules', async () => {
  const out = await mkdtemp(join(tmpdir(), 'usugami-vendor-'));
  try {
    const r = spawnSync(process.execPath, [vendorScript, '--out', out], { encoding: 'utf8' });
    assert(r.status === 0, `npm run vendor failed: ${r.stderr}`);
    const made = await files(out);
    const committed = await files(vendor);
    assert(JSON.stringify(made) === JSON.stringify(committed),
      `the same files: missing ${made.filter((f) => !committed.includes(f))}, extra ${committed.filter((f) => !made.includes(f))}`);
    for (const f of made) {
      let a = await readFile(join(out, f));
      let b = await readFile(join(vendor, f));
      // gzip's bytes can differ between zlib builds; what they unpack to can't.
      if (f.endsWith('.gz')) [a, b] = [gunzipSync(a), gunzipSync(b)];
      assert(a.equals(b), `${f} is the same (run npm run vendor)`);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

await test('vendor.mjs --out refuses to empty a folder that isn\'t vendor output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'usugami-not-vendor-'));
  try {
    await mkdir(join(dir, 'sub'));
    await writeFile(join(dir, 'sub', 'keep.txt'), 'keep');
    const r = spawnSync(process.execPath, [vendorScript, '--out', dir], { encoding: 'utf8' });
    assert(r.status === 1 && /not deleting it/.test(r.stderr), `refused: ${r.status} ${r.stderr}`);
    assert(existsSync(join(dir, 'sub', 'keep.txt')), 'its files are still there');
    const bad = spawnSync(process.execPath, [vendorScript, '--outt', dir], { encoding: 'utf8' });
    assert(bad.status === 2 && /Unknown argument/.test(bad.stderr), `unknown argument: ${bad.status} ${bad.stderr}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

console.log(`${count} tests passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
