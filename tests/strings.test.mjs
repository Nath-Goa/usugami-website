// The web app's strings (site/app/locales/), with Node only, no browser:
// - every key is defined in exactly one locales/en/*.js file, and other languages follow it;
// - every literal key the code uses (t, tp, tWeb, new UserError) is defined;
// - tools/import-strings.mjs reads Android's strings.xml the way the app does;
// - when the Android app's repository is next to this one (../pdfer, not on GitHub's runners),
//   every app-named English string equals its strings.xml text as the app was released (its tag,
//   harness.mjs's APP_TAG, not its working tree), and its six translations (French, Spanish,
//   Hindi, German, Portuguese and Indonesian) import cleanly from it. Italian and Arabic are not
//   released yet: they, and the one key (ocr_italian) the app's main branch added to the seven
//   languages, are read from APP_TAG_NEXT, a commit of that branch; the main branch may add nothing
//   else to the seven before the release, or the test says so (NEXT_ADDED);
// - in every language folder: only keys English has, each in the file English has it in, the same
//   {1} {2} as English, every web_ string English has, a plural with "other" and every form its
//   language's plural rules pick, and no text that is just its key; tp() picks the right form for
//   0, 1, 2 and 1 000 000 in each language (and 3, 11, 100, 102 and 111 in Arabic); a browser set to
//   pt-PT, pt-BR, id-ID, the old "in", it-IT or ar-EG gets pt, id, it or ar; numbers and dates in
//   Arabic are asked of Intl with the digits 0-9.
//
//   node tests/strings.test.mjs
//   USUGAMI_APP_REPO=<folder> node tests/strings.test.mjs   the app's repository is elsewhere
//   USUGAMI_APP_TAG=<tag> node tests/strings.test.mjs       another release of the app
//   USUGAMI_APP_TAG_NEXT=<commit> node tests/strings.test.mjs   another commit for Italian and Arabic
import { readFile, readdir, mkdtemp, mkdir, writeFile, rm, cp } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { assert, root, appRepo, APP_TAG, APP_TAG_NEXT, releasedApp, releasedStringsXml } from './harness.mjs';
import { stripJsComments } from '../tools/check-site.mjs';
import {
  parseStringsXml, androidUnescape, androidToPlaceholders, placeholders, importLanguage, readLocale,
  writeLocale, compareLocales, checkTranslation, valuesFolder,
} from '../tools/import-strings.mjs';

const started = Date.now();
let count = 0;
async function test(name, fn) {
  const t = Date.now();
  await fn();
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}

const locales = join(root, 'site/app/locales');
const appJs = join(root, 'site/app/js');
// The Android app's strings as released (harness.mjs's appRepo and APP_TAG), laid out as its
// repository is, or null where the repository or the tag isn't here: the seven languages of the
// release, with the keys the app's main branch has added to them since (NEXT_ADDED); and Italian and
// Arabic, which are not released yet, from that branch (APP_TAG_NEXT).
const LANGS = ['en', 'fr', 'es', 'hi', 'de', 'pt', 'id'];
const NEXT_LANGS = ['it', 'ar'];
// The keys the main branch has added to the seven languages since APP_TAG: the Italian name of the
// text recognition language. When the app is released, APP_TAG_NEXT becomes that tag and this list goes.
const NEXT_ADDED = ['ocr_italian'];

/** An Android <string> or <plurals> element of `xml` by name, or null. */
function resourceElement(xml, name) {
  const m = new RegExp(`^[ \\t]*<(string|plurals)\\s+name="${name}"[^>]*?(?:/>|>[\\s\\S]*?</\\1>)[ \\t]*\\r?\\n?`, 'm').exec(xml);
  return m ? m[0] : null;
}

/** The released app folder (APP_TAG) with the NEXT_ADDED elements of APP_TAG_NEXT added to each strings.xml. */
async function releasedWithNextAdded(folders) {
  const dir = await releasedApp(folders);
  if (!dir) return null;
  for (const folder of folders) {
    const file = join(dir, 'app/src/main/res', folder, 'strings.xml');
    const next = releasedStringsXml(folder, APP_TAG_NEXT);
    if (next === null) return null;
    let xml = await readFile(file, 'utf8');
    for (const key of NEXT_ADDED) {
      const element = resourceElement(next, key);
      if (element === null) throw new Error(`${folder}/strings.xml at ${APP_TAG_NEXT} has no ${key}`);
      xml = xml.replace(/<\/resources>/, () => element.endsWith('\n') ? `${element}</resources>` : `${element}\n</resources>`);
    }
    await writeFile(file, xml);
  }
  return dir;
}

const released = await releasedWithNextAdded(LANGS.map(valuesFolder));
const next = released && await releasedApp(['values', ...NEXT_LANGS.map(valuesFolder)], APP_TAG_NEXT);
const appXml = released && join(released, 'app/src/main/res/values/strings.xml');

/** Every locales/<lang>/*.js file, as lang -> ns -> strings. */
async function allLocales() {
  const out = new Map();
  for (const e of await readdir(locales, { withFileTypes: true })) {
    if (e.isDirectory()) out.set(e.name, await readLocale(join(locales, e.name)));
  }
  return out;
}

async function jsFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await jsFiles(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out.sort();
}

const isString = (v) => typeof v === 'string';
const isPlural = (v) => v && typeof v === 'object' && !Array.isArray(v) && isString(v.other) && Object.values(v).every(isString);

const all = await allLocales();
const english = all.get('en');
/** key -> [namespaces that define it] in English. */
const definedIn = new Map();
for (const [ns, strings] of english) {
  for (const k of Object.keys(strings)) definedIn.set(k, [...(definedIn.get(k) ?? []), ns]);
}

await test('every English key is defined in exactly one locales/en file, as a string or a plural with "other"', async () => {
  assert(english.size >= 10, `namespaces: ${[...english.keys()]}`);
  for (const ns of ['common', 'kit', 'mark']) assert(english.has(ns), `${ns}.js (loaded at start) is there`);
  const twice = [...definedIn].filter(([, list]) => list.length > 1).map(([k, list]) => `${k} (${list.join(', ')})`);
  assert(!twice.length, `keys defined in more than one file: ${twice.join('; ')}`);
  assert(definedIn.size > 600, `keys: ${definedIn.size}`);
  for (const [ns, strings] of english) {
    for (const [k, v] of Object.entries(strings)) {
      assert(/^[a-z][a-z0-9_]*$/.test(k), `${ns}.js: key "${k}" is lower case with underscores`);
      assert(isString(v) || isPlural(v), `${ns}.js: ${k} is a string or { one, other... }: ${JSON.stringify(v)}`);
      const forms = isString(v) ? [v] : Object.values(v);
      for (const s of forms) assert(!/%(\d+\$)?[sd]/.test(s), `${ns}.js: ${k} uses {1}, not Android's %1$s: ${s}`);
      assert(!forms.includes(k), `${ns}.js: ${k} is just its own key`);
    }
  }
});

await test('other languages: each listed in locales/languages.js has a folder, with the keys where English has them', async () => {
  const { LANGUAGES } = await import(pathToFileURL(join(locales, 'languages.js')).href);
  assert(LANGUAGES[0]?.code === 'en', 'English comes first');
  for (const { code, name, dir } of LANGUAGES) {
    assert(name && (dir === 'ltr' || dir === 'rtl'), `${code}: a name and dir`);
    assert(all.get(code)?.has('common'), `locales/${code}/common.js exists`);
  }
  // The app's nine, in its order (AppLanguage.kt); Arabic is the one that reads right to left.
  assert(LANGUAGES.map((l) => l.code).join() === 'en,fr,es,hi,de,pt,id,it,ar', `the languages: ${LANGUAGES.map((l) => l.code)}`);
  assert(LANGUAGES.filter((l) => l.dir === 'rtl').map((l) => l.code).join() === 'ar', 'only Arabic is right to left');
  assert(LANGUAGES.find((l) => l.code === 'it').name === 'Italiano' && LANGUAGES.find((l) => l.code === 'ar').name === 'العربية', 'their own names');
  assert(all.size === LANGUAGES.length, `a folder in locales/ for each language: ${[...all.keys()]}`);
  // Each language has its own text for every string the web app makes up (web_), English standing in
  // for none: a string added to locales/en is translated in each language before it is shipped.
  const webKeys = [...definedIn.keys()].filter((k) => k.startsWith('web_'));
  assert(webKeys.length >= 118, `web_ strings: ${webKeys.length}`);
  for (const [lang, files] of all) {
    if (lang === 'en') continue;
    const have = new Set([...files.values()].flatMap((strings) => Object.keys(strings)));
    const lacking = webKeys.filter((k) => !have.has(k));
    assert(!lacking.length, `${lang}: web_ strings without a translation: ${lacking}`);
  }
  for (const [lang, files] of all) {
    if (lang === 'en') continue;
    const seen = new Map();
    for (const [ns, strings] of files) {
      assert(english.has(ns), `locales/${lang}/${ns}.js has no English file`);
      for (const [k, v] of Object.entries(strings)) {
        assert(!seen.has(k), `${lang}: ${k} is in ${seen.get(k)}.js and ${ns}.js`);
        seen.set(k, ns);
        assert(k in english.get(ns), `${lang}/${ns}.js: ${k} is in locales/en/${definedIn.get(k) ?? '(none)'}, not in ${ns}.js`);
        const why = checkTranslation(english.get(ns)[k], v);
        assert(!why, `${lang}/${ns}.js: ${k} ${why}`);
        assert(!(isString(v) ? [v] : Object.values(v)).includes(k), `${lang}/${ns}.js: ${k} is just its own key`);
      }
    }
  }
});

// The plural form each language's rules pick for 0, 1, 2 and 1 000 000 (CLDR's, written out here
// so that a wrong rule shows): French, Spanish, Portuguese and Italian have "many" for millions,
// Hindi and German no "many", Indonesian one form only; Arabic has six forms, so more counts are
// tried (COUNTS_OF): 3 is "few", 11 and 111 are "many", 100 and 102 "other".
const FORMS = {
  fr: ['one', 'one', 'other', 'many'],
  es: ['other', 'one', 'other', 'many'],
  pt: ['one', 'one', 'other', 'many'],
  hi: ['one', 'one', 'other', 'other'],
  de: ['other', 'one', 'other', 'other'],
  id: ['other', 'other', 'other', 'other'],
  it: ['other', 'one', 'other', 'many'],
  ar: ['zero', 'one', 'two', 'few', 'many', 'other', 'other', 'many', 'other'],
};
const COUNTS = [0, 1, 2, 1000000];
const COUNTS_OF = { ar: [0, 1, 2, 3, 11, 100, 102, 111, 1000000] };

await test('plurals: each language has the forms its rules pick, and tp() gives the right one for 0, 1, 2 and 1 000 000', async () => {
  // The app's own i18n.js and settings.js, in a folder with the real locales and a languages.js that
  // lists every language there is a folder for (the real one stays as it is until they are switched on).
  const dir = await mkdtemp(join(tmpdir(), 'usugami-i18n-'));
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    await writeFile(join(dir, 'package.json'), '{ "type": "module" }\n');
    await mkdir(join(dir, 'js/core'), { recursive: true });
    for (const f of ['i18n.js', 'settings.js']) await cp(join(appJs, 'core', f), join(dir, 'js/core', f));
    await cp(locales, join(dir, 'locales'), { recursive: true });
    const codes = ['en', ...[...all.keys()].filter((c) => c !== 'en')];
    for (const code of [...LANGS, ...NEXT_LANGS]) assert(codes.includes(code), `locales/${code} is there`);
    await writeFile(join(dir, 'locales/languages.js'), `export const LANGUAGES = ${JSON.stringify(codes.map((code) => ({ code, name: code, dir: 'ltr' })))};\n`);
    const i18n = await import(pathToFileURL(join(dir, 'js/core/i18n.js')).href);

    // A browser's language: the language alone, the first one we have, "in" for Indonesian.
    const browserGets = async (...tags) => {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: tags, language: tags[0] } });
      await i18n.initI18n();
      return i18n.getLanguage();
    };
    for (const [tags, want] of [
      [['pt-PT'], 'pt'], [['pt-BR'], 'pt'], [['id-ID'], 'id'], [['in'], 'id'], [['in-ID'], 'id'], [['id'], 'id'],
      [['zh-CN', 'pt-PT', 'en'], 'pt'], [['ja', 'in-ID'], 'id'], [['de-CH'], 'de'], [['es-419'], 'es'], [['hi-IN'], 'hi'],
      [['fr-CA', 'en'], 'fr'], [['en-GB', 'fr'], 'en'], [['nl', 'ja'], 'en'], [[], 'en'],
      [['it-IT'], 'it'], [['it-CH', 'en'], 'it'], [['ar-EG'], 'ar'], [['ar'], 'ar'], [['ar-SA', 'en'], 'ar'], [['fa', 'ar-AE'], 'ar'],
    ]) assert(await browserGets(...tags) === want, `a browser set to ${JSON.stringify(tags)} gets ${want}, not ${i18n.getLanguage()}`);

    for (const lang of codes.filter((c) => c !== 'en')) {
      const rules = new Intl.PluralRules(lang);
      const categories = new Set(rules.resolvedOptions().pluralCategories);
      // The forms the files have: every one the rules can pick (else a count falls back to "other"
      // and reads wrong), and none they never pick.
      const plurals = [];
      for (const [ns, strings] of all.get(lang)) {
        for (const [k, v] of Object.entries(strings)) if (!isString(v)) plurals.push([ns, k, v]);
      }
      assert(plurals.length > 40, `${lang}: plurals found: ${plurals.length}`);
      for (const [ns, k, v] of plurals) {
        assert(Object.keys(v).sort().join() === [...categories].sort().join(), `${lang}/${ns}.js: ${k} has ${Object.keys(v)}, the rules pick ${[...categories]}`);
      }
      const counts = COUNTS_OF[lang] ?? COUNTS;
      assert(FORMS[lang], `${lang}: its plural forms are written out in FORMS`);
      assert(counts.map((n) => rules.select(n)).join() === FORMS[lang].join(), `${lang}: this Node picks ${counts.map((n) => rules.select(n))} for ${counts}`);

      await i18n.setLanguage(lang);
      await i18n.loadStrings(...all.get(lang).keys());
      assert(i18n.getLanguage() === lang, `language ${lang} is shown`);
      for (const [ns, k, v] of plurals) {
        counts.forEach((n, i) => {
          const form = FORMS[lang][i];
          const want = v[form].replace(/\{(\d+)\}/g, (m, d) => [n, 'A', 'B'][Number(d) - 1] ?? m);
          const got = i18n.tp(k, n, n, 'A', 'B');
          assert(got === want, `${lang}/${ns}.js: tp('${k}', ${n}) is ${JSON.stringify(got)}, not the "${form}" form ${JSON.stringify(want)}`);
          assert(!/\{\d+\}/.test(got), `${lang}/${ns}.js: tp('${k}', ${n}) leaves a number out: ${got}`);
        });
      }
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    await rm(dir, { recursive: true, force: true });
  }
});

await test('numbers, sizes and dates are asked of Intl with the digits 0-9 in Arabic, and for the language alone in the others', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'usugami-i18n-'));
  const original = { number: Intl.NumberFormat, date: Intl.DateTimeFormat };
  const asked = [];
  try {
    await writeFile(join(dir, 'package.json'), '{ "type": "module" }\n');
    await mkdir(join(dir, 'js/core'), { recursive: true });
    for (const f of ['i18n.js', 'settings.js']) await cp(join(appJs, 'core', f), join(dir, 'js/core', f));
    await cp(locales, join(dir, 'locales'), { recursive: true });
    const codes = [...all.keys()];
    await writeFile(join(dir, 'locales/languages.js'), `export const LANGUAGES = ${JSON.stringify(codes.map((code) => ({ code, name: code, dir: 'ltr' })))};\n`);
    const i18n = await import(pathToFileURL(join(dir, 'js/core/i18n.js')).href);
    // The locale each Intl formatter is made for, as i18n.js asks.
    for (const [name, key] of [['NumberFormat', 'number'], ['DateTimeFormat', 'date']]) {
      Intl[name] = new Proxy(original[key], { construct(target, args, newTarget) { asked.push([key, args[0]]); return Reflect.construct(target, args, newTarget); } });
    }
    const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/;
    for (const lang of codes) {
      await i18n.setLanguage(lang);
      await i18n.loadStrings('common');
      asked.length = 0;
      const shown = [i18n.formatNumber(1234567.5), i18n.formatNumber(0.25, { style: 'percent' }), i18n.formatSize(2400000), i18n.formatSize(532), i18n.formatDate(Date.UTC(2026, 11, 12), { dateStyle: 'medium', timeZone: 'UTC' })];
      assert(asked.length >= 3 && new Set(asked.map((a) => a[0])).size === 2, `${lang}: formatters made: ${JSON.stringify(asked)}`);
      for (const [kind, locale] of asked) {
        assert(locale === (lang === 'ar' ? 'ar-u-nu-latn' : lang), `${lang}: a ${kind} format was made for ${JSON.stringify(locale)}`);
      }
      for (const text of shown) assert(!ARABIC_DIGITS.test(text), `${lang}: Arabic-Indic digits in ${JSON.stringify(text)}`);
      if (lang === 'ar') assert(shown.every((text) => /[0-9]/.test(text)), `ar: digits 0-9 in ${JSON.stringify(shown)}`);
    }
  } finally {
    Intl.NumberFormat = original.number;
    Intl.DateTimeFormat = original.date;
    await rm(dir, { recursive: true, force: true });
  }
});

await test('every literal key the code uses is defined (t, tp, tWeb, new UserError)', async () => {
  // Whole literal keys only: one built at run time (t('color_' + name)) can't be checked here.
  const calls = /(?<![\w$.])(t|tp|tWeb|hasString|new\s+UserError)\s*\(\s*(['"])([a-z][a-z0-9_]*)\2(?=\s*[,)])/g;
  const missing = [];
  let found = 0;
  for (const file of await jsFiles(appJs)) {
    const code = stripJsComments(await readFile(file, 'utf8'));
    for (const m of code.matchAll(calls)) {
      const [, fn, , key] = m;
      found++;
      // tWeb('x') shows web_x when there is one, else x; hasString('x') may ask about either.
      const ok = definedIn.has(key) || (/^(tWeb|hasString)$/.test(fn) && definedIn.has('web_' + key));
      if (!ok && fn !== 'hasString') missing.push(`${relative(root, file).split('\\').join('/')}: ${fn}('${key}')`);
    }
  }
  assert(found > 400, `literal keys found: ${found}`);
  assert(!missing.length, `keys used but defined in no locales/en file:\n  ${missing.join('\n  ')}`);
});

await test('import-strings reads Android strings as the app shows them', async () => {
  const cases = [
    ['Couldn\\\'t open it', 'Couldn\'t open it'],
    ['  two   words\n  here ', 'two words here'],
    ['"  kept   as is  "', '  kept   as is  '],
    ['a\\nb\\tc', 'a\nb\tc'],
    ['\\"quoted\\" \\\\ \\@ \\?', '"quoted" \\ @ ?'],
    ['caf\\u00e9', 'café'],
    ['line\\n  next', 'line\n next'],
    ['%1$d %%   x', '%1$d %%  x'],
  ];
  for (const [xml, shown] of cases) {
    const got = androidUnescape(xml);
    assert(got === shown, `${JSON.stringify(xml)} -> ${JSON.stringify(got)}, not ${JSON.stringify(shown)}`);
  }
  assert(androidToPlaceholders('%1$s of %2$d (%3$d%%)') === '{1} of {2} ({3}%)', 'positional');
  assert(androidToPlaceholders('%d of %d, %s') === '{1} of {2}, {3}', 'counted');
  assert(placeholders({ one: '{2}', other: '{1} files: {2}' }).join() === '1,2', 'placeholders of a plural');
  const { strings, untranslatable } = parseStringsXml(`<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools" xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
    <!-- <string name="commented">no</string> -->
    <string name="app_name" translatable="false">Usugami</string>
    <string name="amp">Word &amp; Excel &lt;3 &#8230;</string>
    <string name="markup">Open <b>%1$s</b> <xliff:g id="n">%2$d</xliff:g></string>
    <string name="cdata"><![CDATA[<b>&amp;</b>]]></string>
    <string name="empty"/>
    <plurals name="pages" tools:ignore="ImpliedQuantity">
        <item quantity="one">%d page</item>
        <item quantity="other">%d pages</item>
    </plurals>
</resources>`);
  assert(!strings.has('commented'), 'comments skipped');
  assert(untranslatable.has('app_name') && untranslatable.size === 1, 'translatable="false"');
  assert(strings.get('amp') === 'Word & Excel <3 …', strings.get('amp'));
  assert(strings.get('markup') === 'Open {1} {2}', strings.get('markup'));
  assert(strings.get('cdata') === '<b>&amp;</b>', strings.get('cdata'));
  assert(strings.get('empty') === '', 'empty');
  assert(JSON.stringify(strings.get('pages')) === '{"one":"{1} page","other":"{1} pages"}', JSON.stringify(strings.get('pages')));
  assert(checkTranslation('{1} of {2}', '{2} sur {1}') === null, 'reordered placeholders are fine');
  assert(checkTranslation('{1} of {2}', '{1} sur') !== null, 'a lost placeholder is reported');
  assert(checkTranslation({ one: '{2}', other: '{1}: {2}' }, { one: 'un : {2}', other: '{1} : {2}' }) === null, 'a plural form may leave the count out');
  assert(checkTranslation({ one: '{1}', other: '{1}' }, { one: '{1}' }) !== null, 'a plural needs "other"');
  assert(checkTranslation({ other: '{1}' }, { other: '{1} {2}' }) !== null, 'no placeholder English lacks');
});

await test('import-strings writes each key into its English file, keeps web_ translations, leaves bad ones out', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'usugami-strings-'));
  try {
    const res = join(dir, 'app/app/src/main/res');
    await mkdir(join(res, 'values'), { recursive: true });
    await mkdir(join(res, 'values-xx'), { recursive: true });
    await writeFile(join(res, 'values/strings.xml'), `<resources>
      <string name="app_name" translatable="false">Usugami</string>
      <string name="open_file">Open %1$s</string>
      <string name="ok">OK</string>
      <string name="split_it">Split %1$s into %2$d</string>
      <plurals name="page_count"><item quantity="one">%d page</item><item quantity="other">%d pages</item></plurals>
    </resources>`);
    await writeFile(join(res, 'values-xx/strings.xml'), `<resources>
      <string name="open_file">Ouvrir %1$s</string>
      <string name="ok">D\\'accord</string>
      <string name="split_it">Diviser %1$s</string>
      <plurals name="page_count"><item quantity="one">%d page</item><item quantity="many">%d de pages</item><item quantity="other">%d pages</item></plurals>
      <string name="unused">Pas utilisé</string>
    </resources>`);
    // ES modules, as site/app's are (else Node warns as it guesses).
    await writeFile(join(dir, 'package.json'), '{ "type": "module" }\n');
    const loc = join(dir, 'locales');
    await mkdir(join(loc, 'en'), { recursive: true });
    await mkdir(join(loc, 'xx'), { recursive: true });
    await writeFile(join(loc, 'en/common.js'), `export default { app_name: 'Usugami', open_file: 'Open {1}', ok: 'OK', web_hello: 'Hello', web_bye: 'Bye' };\n`);
    await writeFile(join(loc, 'en/split.js'), `export default { split_it: 'Split {1} into {2}', page_count: { one: '{1} page', other: '{1} pages' } };\n`);
    await writeFile(join(loc, 'xx/common.js'), `export default { web_hello: 'Bonjour', web_gone: 'Plus là', ok: 'Vieux' };\n`);
    const result = await importLanguage({ lang: 'xx', appDir: join(dir, 'app'), localesDir: loc });
    assert(JSON.stringify(Object.fromEntries(result.files)) === JSON.stringify({
      common: { open_file: 'Ouvrir {1}', ok: 'D\'accord', web_hello: 'Bonjour' },
      split: { page_count: { one: '{1} page', many: '{1} de pages', other: '{1} pages' } },
    }), JSON.stringify(Object.fromEntries(result.files)));
    assert(result.translated === 3, `translated: ${result.translated}`);
    assert(JSON.stringify(result.missing) === '["web_bye","split_it"]', `missing: ${result.missing}`);
    assert(JSON.stringify(result.untranslatable) === '["app_name"]', `untranslatable: ${result.untranslatable}`);
    assert(result.problems.length === 1 && /split_it uses \{1\} where English uses \{1,2\}/.test(result.problems[0]), result.problems.join('\n'));
    // Written and read back, the same; a second import keeps what the first wrote.
    await writeLocale(join(loc, 'xx'), 'xx', result.files);
    const back = await readLocale(join(loc, 'xx'));
    assert(!compareLocales(result.files, back).length, compareLocales(result.files, back).join('\n'));
    const text = await readFile(join(loc, 'xx/common.js'), 'utf8');
    assert(text.includes("ok: 'D\\'accord',") && text.startsWith('// common strings in "xx"'), text);
    const again = await importLanguage({ lang: 'xx', appDir: join(dir, 'app'), localesDir: loc });
    assert(!compareLocales(again.files, back).length, 'the same again');
    // English is the source: compared with values/, the one string that differs is reported.
    await writeFile(join(loc, 'en/common.js'), `export default { app_name: 'Usugami', open_file: 'Open {1}!', ok: 'OK', web_hello: 'Hello', web_bye: 'Bye' };\n`);
    const en = await importLanguage({ lang: 'en', appDir: join(dir, 'app'), localesDir: loc });
    const diff = compareLocales(en.files, await readLocale(join(loc, 'en')));
    assert(diff.length === 1 && diff[0].startsWith('common.js: open_file'), diff.join('\n'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

if (!released) {
  console.log(`skip - the comparisons with the Android app's strings.xml: ${appRepo} or its tag ${APP_TAG} isn't here (it is on the maintainer's PC, not on GitHub's runners)`);
} else {
  await test(`every app-named English string is the app's strings.xml text as released (${APP_TAG}), exactly (plurals too)`, async () => {
    const result = await importLanguage({ lang: 'en', appDir: released, localesDir: locales });
    assert(!result.problems.length, result.problems.join('\n'));
    const diff = compareLocales(result.files, english);
    assert(!diff.length, `differences from strings.xml (node tools/import-strings.mjs en --check):\n${diff.join('\n')}`);
    const appNamed = [...definedIn.keys()].filter((k) => !k.startsWith('web_')).length;
    assert(result.translated === appNamed && appNamed > 500, `app strings compared: ${result.translated} of ${appNamed}`);
  });

  await test('the app\'s six translations import with every placeholder in place (Indonesian from values-in)', async () => {
    assert(valuesFolder('id') === 'values-in' && valuesFolder('pt') === 'values-pt' && valuesFolder('en') === 'values', 'the resource folders');
    const { untranslatable } = parseStringsXml(await readFile(appXml, 'utf8'));
    for (const lang of ['fr', 'es', 'hi', 'de', 'pt', 'id']) {
      const result = await importLanguage({ lang, appDir: released, localesDir: locales, existingDir: join(tmpdir(), 'usugami-no-such-folder') });
      assert(!result.problems.length, `${lang}: ${result.problems.join('\n')}`);
      const app = result.missing.filter((k) => !k.startsWith('web_'));
      assert(!app.length, `${lang}: app strings not translated in the app: ${app}`);
      assert(result.untranslatable.every((k) => untranslatable.has(k)), `${lang}: left out only what the app doesn't translate`);
      assert(result.translated > 500, `${lang}: ${result.translated} strings`);
      for (const strings of result.files.values()) {
        for (const [k, v] of Object.entries(strings)) assert(isString(v) || isPlural(v), `${lang}: ${k} is a string or a plural with "other"`);
      }
    }
  });
}

if (!released || !next) {
  console.log(`skip - Italian and Arabic against the app's strings.xml: ${appRepo} or its commit ${APP_TAG_NEXT} isn't here`);
} else {
  await test(`the app's main branch (${APP_TAG_NEXT}) has added to the seven languages only ${NEXT_ADDED.join(', ')}, and changed none of their strings`, async () => {
    for (const lang of LANGS) {
      const folder = valuesFolder(lang);
      const was = parseStringsXml(releasedStringsXml(folder)).strings;
      const now = parseStringsXml(releasedStringsXml(folder, APP_TAG_NEXT)).strings;
      const added = [...now.keys()].filter((k) => !was.has(k));
      assert(added.join() === NEXT_ADDED.join(), `${folder}: the main branch has added ${added.join() || '(nothing)'} since ${APP_TAG}, not ${NEXT_ADDED.join()}: import it, then list it in NEXT_ADDED (or wait for the release)`);
      const gone = [...was.keys()].filter((k) => !now.has(k));
      assert(!gone.length, `${folder}: the main branch has dropped ${gone}`);
      const changed = [...was].filter(([k, v]) => JSON.stringify(now.get(k)) !== JSON.stringify(v)).map(([k]) => k);
      assert(!changed.length, `${folder}: the main branch has changed ${changed} since ${APP_TAG}`);
    }
  });

  await test(`every language's strings are what its strings.xml says: the seven as released plus ${NEXT_ADDED.join(', ')}, Italian and Arabic as of ${APP_TAG_NEXT}`, async () => {
    for (const [lang, appDir] of [...LANGS.filter((l) => l !== 'en').map((l) => [l, released]), ...NEXT_LANGS.map((l) => [l, next])]) {
      const result = await importLanguage({ lang, appDir, localesDir: locales });
      assert(!result.problems.length, `${lang}: ${result.problems.join('\n')}`);
      const app = result.missing.filter((k) => !k.startsWith('web_'));
      assert(!app.length, `${lang}: app strings not translated in the app: ${app}`);
      assert(result.translated > 700, `${lang}: ${result.translated} strings`);
      const diff = compareLocales(result.files, all.get(lang));
      assert(!diff.length, `${lang} differs from the app's ${valuesFolder(lang)}/strings.xml (node tools/import-strings.mjs ${lang} --check):\n${diff.slice(0, 20).join('\n')}`);
    }
  });

  await test('Italian and Arabic carry the app\'s plurals: Italian one, many and other; Arabic zero, one, two, few, many and other', async () => {
    for (const [lang, forms] of [['it', 'many,one,other'], ['ar', 'few,many,one,other,two,zero']]) {
      const result = await importLanguage({ lang, appDir: next, localesDir: locales, existingDir: join(tmpdir(), 'usugami-no-such-folder') });
      const plurals = [...result.files.values()].flatMap((strings) => Object.entries(strings)).filter(([, v]) => !isString(v));
      assert(plurals.length >= 44, `${lang}: plurals: ${plurals.length}`);
      for (const [k, v] of plurals) assert(Object.keys(v).sort().join() === forms, `${lang}: ${k} has ${Object.keys(v)}`);
    }
  });
}

if (released) await rm(released, { recursive: true, force: true });
if (next) await rm(next, { recursive: true, force: true });
console.log(`${count} tests passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
