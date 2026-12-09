// The vendored libraries (site/app/vendor, made by tools/vendor.mjs): that they are what
// npm run vendor makes from node_modules, that every license file they point at is there, the
// change made to Tesseract's Hindi data, the fonts tokens.css names, and that THIRD_PARTY_NOTICES.md
// has a row for each download badge. Node, and one Chromium page for the Devanagari font: what a
// screen in Hindi is drawn in, and that one in English never downloads it.
//
//   node tests/vendor.test.mjs
import { readFile, readdir, mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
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
  for (const [name, text] of [['LICENSE_QUICKJS.txt', 'QuickJS.txt'], ['LICENSE_PDFJS_QUICKJS.txt', 'pdf.js.quickjs.txt']]) {
    const shipped = await readFile(join(vendor, 'pdfjs/wasm', name), 'utf8');
    assert(shipped === await readFile(join(root, 'licenses', text), 'utf8'), `${name} is licenses/${text}`);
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
    'noto-sans-devanagari/LICENSE.txt']) {
    assert(all.includes(f), `${f} is there`);
  }
  // Each is the package's own text, unchanged.
  for (const [f, from] of [['fontkit/LICENSE.txt', '@cantoo/fontkit/LICENSE'], ['fflate/LICENSE.txt', 'fflate/LICENSE'],
    ['pdfjs/LICENSE.txt', 'pdfjs-dist/LICENSE'], ['pdfjs/cmaps/LICENSE.txt', 'pdfjs-dist/cmaps/LICENSE'],
    ['tesseract/core/LICENSE.txt', 'tesseract.js-core/LICENSE'], ['libheif/LICENSE.txt', 'libheif-js/LICENSE'],
    ['material-icons/LICENSE.txt', '@material-design-icons/svg/LICENSE'], ['roboto/LICENSE.txt', '@fontsource/roboto/LICENSE'],
    ['noto-sans-devanagari/LICENSE.txt', '@fontsource/noto-sans-devanagari/LICENSE']]) {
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
  const unknown = ['classify_misfit_junk_penalty', 'merge_fragments_in_matrix'];
  // Every text language of the app (OcrLanguage), as lib/tesseract.js names them.
  const { OCR_LANGS } = await import(pathToFileURL(join(root, 'site/app/js/lib/tesseract.js')).href);
  const codes = [...new Set(Object.values(OCR_LANGS).flatMap((c) => c.split('+')))].sort();
  const vendored = (await readdir(join(vendor, 'tesseract/lang'))).map((f) => f.replace('.traineddata.gz', '')).sort();
  assert(JSON.stringify(codes) === JSON.stringify(vendored), `lib/tesseract.js reads ${codes}, vendor has ${vendored}`);
  assert(codes.length === 7, `seven languages' data: ${codes}`);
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
});

// The screens' fonts: folder, @font-face family, file name and unicode-range of each.
const SCREEN_FONTS = [
  { dir: 'roboto', pkg: '@fontsource/roboto', family: '"Roboto"', file: /^roboto-latin-(\d+)-normal\.woff2$/, range: /^U\+0000-00FF,/ },
  { dir: 'noto-sans-devanagari', pkg: '@fontsource/noto-sans-devanagari', family: '"Usugami Devanagari"', file: /^noto-sans-devanagari-devanagari-(\d+)-normal\.woff2$/, range: /^U\+0900-097F,/ },
];

await test('Fonts: tokens.css\'s @font-face rules name the vendored files; Roboto is kept at install, the Devanagari font only in Hindi', async () => {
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
      named.push(m[2]);
    }
    assert(JSON.stringify(named.sort()) === JSON.stringify(files), `${font.family}'s @font-face rules name ${named}`);
  }
  assert(rules.length === 6, `six @font-face rules: ${rules.length}`);
  // Roboto first everywhere; the Devanagari family only in --u-font for Hindi.
  const fontLines = [...css.matchAll(/([^{}]*)\{[^}]*?--u-font:\s*([^;]+);/g)].map((m) => [m[1].trim(), m[2]]);
  assert(fontLines.length === 2, `--u-font set twice: ${JSON.stringify(fontLines)}`);
  for (const [selector, value] of fontLines) {
    assert(value.startsWith('"Roboto",'), `Roboto first in ${selector}`);
    assert(value.includes('"Usugami Devanagari"') === (selector === ':root:lang(hi)'), `the Devanagari font only under :root:lang(hi): ${selector} { --u-font: ${value} }`);
  }
  for (const f of ['400', '500', '700']) assert(sw.includes(`  'vendor/roboto/roboto-latin-${f}-normal.woff2',\n`), `sw.js's SHELL keeps Roboto ${f}, so the app has it offline`);
  // Not in SHELL (an English visit would download it), kept as data once used.
  const shell = sw.match(/\nconst SHELL = \[([\s\S]*?)\n\];/)?.[1];
  assert(shell?.includes("'vendor/roboto/") && !shell.includes('noto-sans-devanagari'), 'the Devanagari font is not in sw.js\'s SHELL');
  assert(sw.includes("rest.startsWith('vendor/noto-sans-devanagari/')"), 'sw.js\'s isData keeps the Devanagari font across versions');
});

await test('Open-source licenses: every row\'s purpose text is defined, and Roboto shows the font\'s own version', async () => {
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
  for (const [name, font] of [['Roboto', SCREEN_FONTS[0]], ['Noto Sans Devanagari', SCREEN_FONTS[1]]]) {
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
