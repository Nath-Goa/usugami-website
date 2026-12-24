// The app shell: Home, search, routes and Back (with the unsaved-work question), Settings and
// appearance, Recent files, files shared to the app, the manifest, the service worker (offline),
// and layouts at phone and desktop sizes in Chromium, Firefox and WebKit.
//   node tests/shell.test.mjs            everything
//   node tests/shell.test.mjs --quick    Chromium only, no screenshots
//   node tests/shell.test.mjs --browser firefox   the screens' tests in another browser
//   node tests/shell.test.mjs --only "service worker"   only the tests whose names include that
import { withPage, assert, runInPage, saveOutput, seedLanguage, root } from './harness.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { words, matches, search } from '../site/app/js/core/search.js';
import * as names from '../site/app/js/core/names.js';
import { kindOfShared, chosenKind, sortShared, SHARE_TARGETS, opensInReader, shortcutStep, SHORTCUTS } from '../site/app/js/core/share-inbox.js';
import { TOOLS, SECTIONS, SHOWN_SECTIONS, CONVERTERS, MOVED_TOOLS, MOVED_PARAMS, PDF_TOOLS } from '../site/app/js/core/tools.js';
import common from '../site/app/locales/en/common.js';
import commonFr from '../site/app/locales/fr/common.js';
import commonDe from '../site/app/locales/de/common.js';
import commonHi from '../site/app/locales/hi/common.js';
import commonIt from '../site/app/locales/it/common.js';
import commonAr from '../site/app/locales/ar/common.js';
import kit from '../site/app/locales/en/kit.js';
import reader from '../site/app/locales/en/reader.js';
import splitEn from '../site/app/locales/en/split.js';
import splitFr from '../site/app/locales/fr/split.js';

const quick = process.argv.includes('--quick');
const browserArg = process.argv.indexOf('--browser');
/** The browser the screens' tests run in (Home's layout is checked in all three). */
const BROWSER = browserArg > 0 ? process.argv[browserArg + 1] : 'chromium';
const onlyArg = process.argv.indexOf('--only');
const ONLY = onlyArg > 0 ? process.argv[onlyArg + 1] : null;
const log = (s) => console.log('  ' + s);
let failures = 0;

async function test(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  const started = Date.now();
  try {
    await fn();
    console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n${e.stack || e}`);
  }
}

const eq = (actual, expected, message) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  assert(a === b, `${message}: ${a} should be ${b}`);
};

const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1366, height: 800 };

/** Opens the app at `hash` and waits until it has started. */
async function openApp(page, url, hash = '') {
  await page.goto(url + 'app/' + hash);
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
}

/** Waits until the screen showing is `route` (data-route on .screen). */
async function onScreen(page, route, tool) {
  const sel = `#app > .screen[data-route="${route}"]` + (tool ? `[data-tool="${tool}"]` : '') + ':not([aria-busy])';
  await page.waitForSelector(sel, { timeout: 15000 });
}

const hashOf = (page) => page.evaluate(() => location.hash);

/** Puts a file of `size` bytes on Recent files, as a tool's Save does. */
const addRecent = (page, name, size, type = 'application/pdf') => page.evaluate(async ([n, s, t]) => {
  const { addRecent: add } = await import('./js/core/recent.js');
  await add({ name: n, type: t, bytes: new Uint8Array(s).fill(7) });
}, [name, size, type]);

/** A tool screen standing in for the real ones, served in place of js/tools/<id>/index.js. */
const FAKE_TOOL = `
export async function mount(ctx) {
  const state = { unsaved: false, steps: [] };
  window.__tool = { id: ctx.tool.id, params: ctx.params, files: ctx.files ? ctx.files.map((f) => f.name) : null, from: ctx.from, mounted: (window.__tool?.mounted ?? 0) + 1 };
  window.__toolState = state;
  const h1 = document.createElement('h1');
  h1.textContent = 'Fake ' + ctx.tool.id;
  const back = document.createElement('button');
  back.textContent = 'Leave';
  back.className = 'fake-back';
  back.onclick = () => ctx.back();
  const step = document.createElement('button');
  step.textContent = 'Result';
  step.className = 'fake-step';
  step.onclick = () => ctx.pushStep('result');
  ctx.root.append(h1, back, step);
  return {
    unmount() { window.__unmounts = (window.__unmounts ?? 0) + 1; },
    hasUnsavedWork: () => state.unsaved,
    discardQuestion: () => state.question ?? null,
    onStep(s) { state.steps.push(s); },
    // As Images to PDF: files shared while it shows join it (when a test asks for it).
    ...(window.__fakeReceives ? { receiveFiles(files) { (window.__received ??= []).push(...files.map((f) => f.name)); } } : {}),
  };
}`;

async function fakeTools(page) {
  await page.route('**/app/js/tools/**/index.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_TOOL }));
}

async function makePdf(pages = 1) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([300, 400]).drawText('Page ' + (i + 1), { x: 40, y: 300, size: 20 });
  return new Uint8Array(await doc.save());
}

/** Hands files to share-inbox.js's receiveFiles in the page, as a share does ({ name, type, bytes }). */
const receiveOn = (page, files) => page.evaluate(async (list) => {
  const { receiveFiles } = await import('./js/core/share-inbox.js');
  await receiveFiles(list.map((f) => new File([new Uint8Array(f.bytes)], f.name, { type: f.type })));
}, files.map((f) => ({ ...f, bytes: Array.from(f.bytes) })));
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ZIP_HEAD = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]);
const go = (page, path, options) => page.evaluate(async ([p, o]) => (await import('./js/core/router.js')).navigate(p, o ?? {}), [path, options ?? null]);

// ---------------------------------------------------------------------------------------------
// The algorithms, as the app's unit tests check them (ToolSearchTest, FileNamesTest, SharedFilesTest).

await test('search folds words and finds tools as ToolSearch does', async () => {
  eq(words('Shrink images, keep text sharp'), ['shrink', 'images', 'keep', 'text', 'sharp'], 'words');
  eq(words('Documents (.docx), converted'), ['documents', 'docx', 'converted'], 'punctuation');
  eq(words('Réduire l’image'), ['reduire', 'l', 'image'], 'accents');
  eq(words('e-book; EBOOK'), ['e', 'book', 'ebook'], 'hyphen');
  eq(words('ÉTÉ Niño FRANÇAIS'), ['ete', 'nino', 'francais'], 'capitals');
  eq(words('ﬁle ＰＤＦ'), ['file', 'pdf'], 'ligatures');
  eq(words('  ,.-  '), [], 'nothing');
  eq(words('पेज हटाएं'), ['पेज', 'हटाएं'], 'devanagari');
  eq(words('फाइल'), words('फ़ाइल'), 'nukta');
  eq(words('कागज'), words('क़ागज'), 'precomposed nukta');
  eq(words('मिलाएं'), words('मिलाएँ'), 'candrabindu');
  eq(words('क्‍षमा'), ['क्षमा'], 'zero-width joiner');
  for (const [q, text] of [['MERGE', 'Merge PDF'], ['resume', 'Résumé'], ['présentation', 'presentation, slides'], ['imagenes', 'Imágenes a PDF'], ['PAGINA', 'Numerar páginas'], ['Ôter', 'retirer, effacer, ôter']]) {
    assert(matches(q, text), `"${q}" matches "${text}"`);
  }
  const compress = 'Compress PDF Shrink images, keep text sharp reduce size';
  assert(matches('size reduce', compress) && matches('  red   si ', compress) && matches('comp', compress), 'any order, prefixes');
  assert(!matches('reduce colour', compress) && !matches('press', compress) && !matches('   ', compress) && !matches(',.;', compress), 'every word must begin a word');
  const english = [
    ['Images to PDF', 'JPGs and PNGs to PDF, with text recognition', 'photo, picture, JPEG, scan, camera, gallery'],
    ['Merge PDF', 'Combine files and arrange individual pages', 'join, combine, append, put together'],
    ['Split PDF', 'Extract pages or split into smaller files', 'separate, cut, divide, extract'],
    ['Reorganize PDF', 'Move, turn, delete and add pages', 'reorder, rearrange, rotate, turn, flip, delete, remove, erase, discard'],
    ['Add page numbers', 'Number pages at the top or bottom', 'numbering, pagination, footer, header'],
    ['Compress PDF', 'Shrink images, keep text sharp', 'shrink, reduce size, smaller, optimize, file size'],
  ];
  const find = (list, q) => search(list, q, (x) => x[0], (x) => `${x[1]} ${x[2]}`).map((x) => x[0]);
  eq(find(english, 'join'), ['Merge PDF'], 'keyword');
  eq(find(english, 'Put Together'), ['Merge PDF'], 'two keywords');
  // Words for turning and removing pages find Reorganize PDF.
  for (const word of ['rotate', 'turn', 'delete', 'remove']) eq(find(english, word), ['Reorganize PDF'], word);
  eq(find(english, 'zebra'), [], 'none');
  eq(find(english, 'images'), ['Images to PDF', 'Compress PDF'], 'by name first');
  eq(find(english, 'page'), ['Add page numbers', 'Merge PDF', 'Split PDF', 'Reorganize PDF'], 'by name, then the rest in order');
  eq(find(english, 'pdf'), ['Images to PDF', 'Merge PDF', 'Split PDF', 'Reorganize PDF', 'Compress PDF'], 'every tool named PDF, in order');
  const french = [
    ['Images en PDF', 'JPG et PNG en PDF, avec reconnaissance de texte', 'photo, scanner, numériser, appareil photo, galerie'],
    ['Fusionner des PDF', 'Combiner des fichiers et organiser les pages', 'assembler, combiner, joindre, réunir, regrouper'],
    ['Compresser un PDF', 'Réduire les images, garder le texte net', 'alléger, réduire, taille, plus petit, poids'],
  ];
  eq(find(french, 'REUNIR'), ['Fusionner des PDF'], 'french');
  eq(find(french, 'réduire la taille'), [], 'every word must match');
  const hindi = [
    ['PDF मर्ज करें', 'फ़ाइलें मिलाएं और अलग-अलग पेज क्रम में लगाएं', 'जोड़ें, मिलाएँ, एक फ़ाइल, merge, combine, join'],
    ['पेज हटाएं', 'जिन पेजों की ज़रूरत नहीं, उन्हें हटाएं', 'मिटाएं, निकालें, delete, remove'],
    ['PDF कंप्रेस करें', 'इमेज छोटी करें, टेक्स्ट साफ़ रखें', 'छोटा करें, साइज़ घटाएं, compress, shrink, reduce size'],
  ];
  eq(find(hindi, 'जोडें'), ['PDF मर्ज करें'], 'hindi without nukta');
  eq(find(hindi, 'पेज'), ['पेज हटाएं', 'PDF मर्ज करें'], 'hindi');
  eq(find(hindi, 'पज'), [], 'vowel signs are part of a word');
  // Arabic as people type it (ToolSearchTest.keywordsInArabicAsPeopleTypeThem): without vowel marks, with one alef
  // for أ إ آ, ي for ى, ه for ة, and a word also counts without its article "ال".
  const arabic = [
    ['دمج ملفات PDF', 'ادمج الملفات ورتّب كل صفحة', 'ضم، جمع، إلحاق، ضمّ'],
    ['ضغط PDF', 'صغّر الصور وأبقِ النص واضحًا', 'تصغير، تقليص حجم الملف، أصغر'],
    ['أرقام الصفحات', 'رقّم الصفحات في أعلى الصفحة أو أسفلها', 'ترقيم، تذييل، ترويسة'],
  ];
  eq(find(arabic, 'ضـغط'), ['ضغط PDF'], 'the tatweel is left out');
  eq(find(arabic, 'ارقام'), ['أرقام الصفحات'], 'one alef for أ');
  eq(find(arabic, 'أَرقام'), ['أرقام الصفحات'], 'vowel marks are left out');
  eq(find(arabic, 'الحاق'), ['دمج ملفات PDF'], 'one alef for إ');
  eq(find(arabic, 'ضم'), ['دمج ملفات PDF'], 'ضمّ with its shadda is ضم');
  eq(find(arabic, 'اصغر'), ['ضغط PDF'], 'one alef for أ, in a keyword');
  eq(find(arabic, 'صفحه'), ['دمج ملفات PDF', 'أرقام الصفحات'], 'ta marbuta and ha are one letter');
  eq(find(arabic, 'واضحا'), ['ضغط PDF'], 'the tanween is left out');
  eq(find(arabic, 'ملفات PDF'), ['دمج ملفات PDF'], 'a bare noun and a Latin word');
  eq(find(arabic, 'ملف'), ['دمج ملفات PDF', 'ضغط PDF'], 'a word also counts without its article ال (الملفات, الملف)');
  eq(find(arabic, 'صور'), ['ضغط PDF'], 'الصور');
  eq(find(arabic, 'صفحات'), ['أرقام الصفحات'], 'الصفحات');
  eq(find(arabic, 'حذف'), [], 'another word is none of them');
  eq(words('أ إ آ'), ['ا', 'ا', 'ا'], 'the three alefs');
  eq(words('على صفحة'), ['علي', 'صفحه'], 'alef maqsura and ta marbuta');
  eq(words('ضم، جمع'), ['ضم', 'جمع'], 'the Arabic comma separates words');
  eq(words('ٱلكتاب'), ['الكتاب'], 'alef wasla');
  // Tools found by the words of their batch card in Italian and Arabic (ToolSearchTest.keywordsForBatch).
  const batchWords = [
    [[['Unisci PDF', 'Combina i file e riordina le singole pagine', 'unisci, unire, combina, accoda, metti assieme'], ['Comprimi PDF', 'Riduci le immagini, mantieni il testo nitido', 'riduci, riduci dimensioni, rimpicciolisci, ottimizza, dimensione file, email, batch, molti, diversi, vari, multipli, in blocco, in serie, in una volta']], ['batch', 'molti', 'diversi', 'in blocco', 'in serie', 'in una volta']],
    [[['دمج ملفات PDF', 'جمع الملفات معًا وترتيب كل صفحة على حدة', 'ضم, دمج, جمع, إلحاق, ربط, توحيد, ضم الملفات, merge, join, combine'], ['ضغط ملف PDF', 'تصغير الصور مع إبقاء النص واضحًا', 'ضغط, تصغير, تقليل الحجم, أصغر, تحسين, حجم الملف, بريد إلكتروني, compress, shrink, email, دفعة, دفعات, عدة, كثير, متعدد, متعددة, جماعي, بالجملة, معا, batch, many, several, multiple, bulk']], ['دفعة', 'عدة', 'كثير', 'متعددة', 'بالجملة', 'batch']],
  ];
  for (const [tools, queries] of batchWords) for (const q of queries) eq(find(tools, q), [tools[1][0]], `"${q}" finds the one tool that has the batch words`);
});

await test('file names as FileNames.kt makes them', async () => {
  eq(names.sanitizeName('  Holiday  ', 'x'), 'Holiday', 'trim');
  eq(names.sanitizeName('Holiday.PDF', 'x'), 'Holiday', 'extension');
  eq(names.sanitizeName(String.raw`a/b\c:d*e?f"g<h>i`, 'x'), 'a_b_c_d_e_f_g_h_i', 'illegal characters');
  eq(names.sanitizeName('tab\tnew', 'x'), 'tab_new', 'control characters');
  eq(['   ', '...', '.pdf'].map((n) => names.sanitizeName(n, 'x')), ['x', 'x', 'x'], 'fallback');
  eq(names.sanitizeName('Reçu été 📷', 'x'), 'Reçu été 📷', 'unicode kept');
  eq(['name. ', 'Report.pdf.', 'Report.pdf . '].map((n) => names.sanitizeName(n, 'x')), ['name', 'Report', 'Report'], 'trailing dots');
  const long = names.sanitizeName('📷'.repeat(100), 'x');
  assert(names.utf8Size(long) <= 200 && Array.from(long).length === 50, 'emoji cut whole');
  eq(names.sanitizeName('a'.repeat(300), 'x').length, 200, '200 bytes');
  eq(names.sanitizeName('é'.repeat(67), 'x'), 'é'.repeat(66), 'accents stay with their letter');
  eq(names.withSuffix('क'.repeat(67), '_redacted', 'x'), 'क'.repeat(63) + '_redacted', 'suffix kept whole');
  eq(names.withSuffixes('क'.repeat(67), ['_1_1-9', '_10_91-100'], 'x'), ['क'.repeat(63) + '_1_1-9', 'क'.repeat(63) + '_10_91-100'], 'suffixes');
  eq(['CON', 'nul.pdf', 'Aux.notes', 'com1', 'LPT9 .old', 'Console', 'COM10', 'My CON'].map((n) => names.sanitizeName(n, 'x')),
    ['CON_', 'nul_', 'Aux_.notes', 'com1_', 'LPT9_ .old', 'Console', 'COM10', 'My CON'], 'windows devices');
  eq([names.baseName('IMG_1234.jpg'), names.baseName('archive.tar.gz'), names.baseName('.hidden'), names.baseName('noext')], ['IMG_1234', 'archive.tar', '.hidden', 'noext'], 'baseName');
  eq(names.uniqueNames(['Report', 'Report.pdf', ' report ', 'Notes', '', '...', 'a/b'], 'Compressed'), ['Report', 'Report (2)', 'report (3)', 'Notes', 'Compressed', 'Compressed (2)', 'a_b'], 'uniqueNames');
  eq(names.uniqueNames(['a', 'a (2)', 'a'], 'x'), ['a', 'a (2)', 'a (3)'], 'uniqueNames twice');
  eq(['img10.jpg', 'IMG2.jpg', 'img1.jpg', 'b.png', 'A.png', 'img02.jpg', 'img2b.jpg'].sort(names.naturalCompare), ['A.png', 'b.png', 'img1.jpg', 'IMG2.jpg', 'img02.jpg', 'img2b.jpg', 'img10.jpg'], 'natural order');
  eq(names.defaultPdfName(new Date(2026, 9, 31, 17, 21, 4)), 'Usugami_20261031_172104', 'default name');
  eq([names.withPdfExtension('a'), names.withPdfExtension('b.PDF')], ['a.pdf', 'b.PDF'], 'withPdfExtension');
});

await test('shared files are routed as SharedFiles.kt routes them', async () => {
  const k = kindOfShared;
  eq([k('application/pdf'), k('application/x-pdf'), k('image/jpeg'), k('image/heic'), k('application/msword'), k('application/vnd.ms-powerpoint'), k('application/epub+zip'), k('application/vnd.ms-excel'), k('text/plain'), k(null)],
    ['pdf', 'pdf', 'image', 'image', 'docx', 'pptx', 'epub', 'xlsx', 'other', 'other'], 'by type');
  eq([k(' Application/PDF '), k('application/pdf; name="Report.pdf"'), k('APPLICATION/EPUB+ZIP')], ['pdf', 'pdf', 'epub'], 'case and parameters');
  eq([k('application/octet-stream', 'Book.epub'), k('application/zip', 'Report.DOCX'), k('*/*', 'Talk.pptx'), k(null, 'scan.final.pdf'), k(null, 'IMG_1234.JPG'), k(null, 'old.doc'), k(null, 'old.xls'), k(null, 'notes.txt'), k(null, 'README'), k('application/pdf', 'photo.jpg')],
    ['epub', 'docx', 'pptx', 'pdf', 'image', 'docx', 'xlsx', 'other', 'other', 'pdf'], 'by name');
  eq([k(null, '1000000033', 'image/*'), k('application/octet-stream', 'download', 'application/pdf'), k(null, 'download', '*/*'), k('application/pdf', null, 'image/*'), k(null, 'Book.epub', 'image/*')],
    ['image', 'pdf', 'other', 'pdf', 'epub'], 'share type last');
  eq([chosenKind(['pdf']), chosenKind(['docx', 'pdf', 'docx', 'other']), chosenKind(['image', 'image', 'pdf', 'epub', 'other', 'other', 'other']), chosenKind(['other', 'epub'])], ['pdf', 'docx', 'image', 'epub'], 'most');
  eq([chosenKind(['image', 'pdf']), chosenKind(['docx', 'pdf', 'docx', 'pdf']), chosenKind(['epub', 'image']), chosenKind(['pptx', 'docx', 'epub']), chosenKind(['epub', 'pptx']), chosenKind(['xlsx', 'epub'])],
    ['pdf', 'pdf', 'image', 'docx', 'pptx', 'epub'], 'ties');
  eq([chosenKind([]), chosenKind(['other', 'other'])], [null, null], 'none');
  const files = ['a.pdf', 'b.jpg', 'c.pdf', 'notes.txt', 'd.docx'];
  const sorted = sortShared(files, files.map((n) => k(null, n)), (n) => n);
  eq(sorted, { kind: 'pdf', taken: ['a.pdf', 'c.pdf'], unsupported: ['notes.txt'], otherKind: ['b.jpg', 'd.docx'], target: '/choose' }, 'sortShared');
  // Where each kind opens: Word, PowerPoint, EPUB and Excel files Documents to PDF's own address, not
  // a converter's old one: the screen showing is told by its address, so files shared while Documents
  // to PDF shows join its list (receiveFiles) instead of opening the screen afresh.
  eq(SHARE_TARGETS, { pdf: '/choose', image: '/tool/images', docx: '/tool/documents', pptx: '/tool/documents', epub: '/tool/documents', xlsx: '/tool/documents' }, 'targets');
  assert(Object.values(SHARE_TARGETS).every((path) => path === '/choose' || TOOLS[path.replace('/tool/', '')]), 'every target is a tool or Choose a tool');
});

await test('the registry: Home\'s sections as the app\'s, Read and annotate in place of Edit PDF, the tools for PDFs; the two functions of Print', async () => {
  // [icon, accepts, name key]: the app's HomeScreen.kt icons; the reader opens documents as well as PDFs.
  const added = {
    reader: ['menu_book', 'reader', 'tool_reader'], 'page-layout': ['view_quilt', 'pdf', 'tool_page_layout'],
    'document-info': ['info', 'pdf', 'tool_document_info'], 'from-pdf': ['image', 'pdf', 'tool_pdf_to_images_or_text'],
  };
  const icons = await readFile(join(root, 'site', 'app', 'js', 'core', 'icons.js'), 'utf8');
  for (const [id, [icon, accepts, title]] of Object.entries(added)) {
    const tool = TOOLS[id];
    eq([tool?.id, tool?.icon, tool?.accepts, tool?.module, tool?.title, !!tool?.multiple, !!tool?.batch], [id, icon, accepts, `tools/${id}/index.js`, title, false, false], `${id} in TOOLS`);
    assert(icons.includes(`
  ${icon}: '`), `${icon} (${id}'s icon) is in icons.js`);
  }
  // HomeScreen.kt's sections, tool by tool: Edit PDF is no tool of Home's any more.
  eq(SECTIONS.map((s) => [s.id, s.tools]), [
    ['view', ['reader']],
    ['create', ['images', 'documents']],
    ['organize', ['merge', 'split', 'reorganize', 'page-layout']],
    ['edit', ['fill-form', 'sign', 'page-numbers', 'watermark']],
    ['optimize', ['compress', 'protect', 'redact', 'flatten', 'document-info']],
    ['from-pdf', ['from-pdf']],
  ], 'the sections and their tools, in the app\'s order');
  eq(SHOWN_SECTIONS.length, SECTIONS.length, 'every section shows');
  // Edit PDF became the reader's Annotate: its address leads there, and its words find the reader.
  eq([TOOLS.edit, MOVED_TOOLS.edit, MOVED_PARAMS.edit], [undefined, 'reader', { annotate: '1' }], 'Edit PDF leads to the reader in Annotate');
  eq(TOOLS.reader.alsoFoundBy, ['web_tool_edit', 'web_tool_edit_detail', 'web_search_keywords_edit'], 'the reader is found by Edit PDF\'s words (EditPdfWords)');
  for (const key of TOOLS.reader.alsoFoundBy) assert(typeof common[key] === 'string', `${key} in common.js`);
  // Compress PDF has Black and white now: the app's keywords, no web twin.
  eq([common.web_search_keywords_compress, common.search_keywords_compress.includes('grayscale')], [undefined, true], 'Compress PDF\'s own keywords');
  // The tools for PDFs (Choose a tool): every section's but Create PDF's, the reader first.
  eq(PDF_TOOLS, SECTIONS.filter((s) => s.id !== 'create').flatMap((s) => s.tools), 'PDF_TOOLS');
  for (const key of ['scan_id_card', 'print', 'print_file', 'print_failed', 'msg_no_printing', 'web_print_failed', 'web_msg_no_printing', 'copy_text', 'web_result_heading_text_many', 'shortcut_discard_files',
    'reader_open_waits', 'reader_open_discard_changes', 'reader_open_discard_body', 'reader_open_discard_files', 'files_discard_title', 'share_discard_body_files', 'files_discard_shared_body']) assert(typeof common[key] === 'string', `${key} in common.js`);
  // Print (core/print.js, C3): canPrint() and printPdf(file), which the result fills in (it needs
  // the page, so its source is read here, not imported).
  const print = await readFile(join(root, 'site', 'app', 'js', 'core', 'print.js'), 'utf8');
  assert(/export (async )?function canPrint\(/.test(print) && /export (async )?function printPdf\(/.test(print), 'print.js exports canPrint and printPdf');
});

await test('files opened with the installed app, and the launcher shortcuts, as OpenedFiles and ShortcutRules (ShortcutRulesTest)', async () => {
  // One PDF, Word, PowerPoint, Excel or EPUB file opens in the reader; images and several files are a share.
  for (const kind of ['pdf', 'docx', 'pptx', 'xlsx', 'epub']) eq(opensInReader([kind]), true, `one ${kind}`);
  eq([opensInReader(['image']), opensInReader(['pdf', 'pdf']), opensInReader(['other']), opensInReader([])], [false, false, false, false], 'not the reader\'s');
  eq(Object.entries(SHORTCUTS), [['scan', '/tool/scan'], ['images', '/tool/images'], ['merge', '/tool/merge'], ['compress', '/tool/compress']], 'the four shortcuts, in order');
  const targets = Object.keys(SHORTCUTS);
  const scene = (place, o = {}) => ({ place, working: false, waiting: false, unsaved: false, editorIdle: false, ...o });
  const steps = (sc) => targets.map((target) => shortcutStep(target, sc));
  const all = (step) => targets.map(() => step);
  for (const place of ['home', 'choose-tool', 'editor', 'tool']) {
    for (const unsaved of [false, true]) {
      for (const editorIdle of [false, true]) {
        // A job under way refuses every shortcut, whatever else.
        for (const waiting of [false, true]) eq(steps(scene(place, { working: true, waiting, unsaved, editorIdle })), all('busy'), `${place} working`);
        // Files waiting or a question showing: the app only comes to the front.
        eq(steps(scene(place, { waiting: true, unsaved, editorIdle })), all('stay'), `${place} waiting`);
      }
    }
  }
  // A PDF tool asks first over unsaved work, and opens the shortcut's tool over saved work.
  eq(steps(scene('tool', { unsaved: true })), all('ask'), 'tool, unsaved');
  eq(steps(scene('tool')), all('open'), 'tool');
  // The editor: Images stays; Scan adds a photo only on the plain list; Merge and Compress open over it.
  eq(steps(scene('editor', { editorIdle: true })), ['add-photo', 'stay', 'open', 'open'], 'editor, idle');
  eq(steps(scene('editor')), ['stay', 'stay', 'open', 'open'], 'editor, busy with a page');
  // Home and Choose a tool open the tool, also with stray flags only a tool or the editor reads.
  for (const place of ['home', 'choose-tool']) {
    eq(steps(scene(place)), all('open'), place);
    eq(steps(scene(place, { unsaved: true, editorIdle: true })), all('open'), `${place}, stray flags`);
  }
});

await test('common strings hold every tool, section and Home string', async () => {
  for (const tool of Object.values(TOOLS)) {
    for (const key of [tool.title, tool.detail, tool.keywords]) assert(typeof common[key] === 'string', `${key} in common.js`);
  }
  for (const c of Object.values(CONVERTERS)) {
    for (const key of [c.title, c.detail, c.keywords]) assert(typeof common[key] === 'string', `${key} in common.js`);
  }
  for (const tool of Object.values(TOOLS)) {
    for (const c of tool.alsoFoundAs ?? []) assert(CONVERTERS[c], `${tool.id} stands for ${c}, a converter`);
    for (const key of tool.alsoFoundBy ?? []) assert(typeof common[key] === 'string', `${key} in common.js`);
  }
  for (const s of SECTIONS) assert(common[s.heading], `${s.heading} in common.js`);
  // In the app's order (HomeScreen.kt's HomeSections), View first and Convert from PDF last.
  eq(SECTIONS.map((s) => s.heading), ['home_section_view', 'home_section_create', 'home_section_organize', 'home_section_edit', 'home_section_optimize', 'home_section_from_pdf'], 'sections in the app\'s order');
  eq(SECTIONS.find((s) => s.id === 'create').tools, ['images', 'documents'], 'Create PDF: Images to PDF, then Documents to PDF');
  for (const old of ['word', 'powerpoint', 'excel', 'epub']) eq([TOOLS[old], MOVED_TOOLS[old]], [undefined, 'documents'], `${old} is a converter behind Documents to PDF`);
  for (const key of ['pdf_import_failed', 'search_keywords_batch', 'web_home_subtitle', 'home_search_none', 'tool_discard_title', 'recent_clear_body', 'share_several_hint']) assert(common[key], key);
  eq(common.home_search_results, { one: '{1} tool found', other: '{1} tools found' }, 'plural');
  // Copied from strings.xml exactly.
  const xml = await readFile(join(root, '..', 'pdfer', 'app', 'src', 'main', 'res', 'values', 'strings.xml'), 'utf8').catch(() => null);
  if (xml) {
    for (const [key, value] of Object.entries(common)) {
      if (typeof value !== 'string' || key.startsWith('web_') || key === 'pdf_import_failed') continue;
      const m = xml.match(new RegExp(`<string name="${key}"[^>]*>([\\s\\S]*?)</string>`));
      assert(m, `${key} is in strings.xml`);
      const android = m[1].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/%(\d)\$[sd]/g, '{$1}').replace(/%[sd]/g, '{1}');
      eq(value, android, `${key} as in strings.xml`);
    }
  }
});

await test('file names: Kotlin\'s whitespace, unique, and the same as engine/organize.js\'s fileNames', async () => {
  // Kotlin's trim() and isWhitespace (FileNames.kt): no-break and ideographic spaces and line
  // separators go too; a control character at an end isn't trimmed but becomes '_'.
  eq(names.sanitizeName('\u00a0Report\u00a0', 'x'), 'Report', 'no-break spaces trimmed');
  eq(names.sanitizeName('\u202fReport\u2007.pdf', 'x'), 'Report', 'narrow no-break spaces');
  eq(names.sanitizeName('\u2028Notes\u3000', 'x'), 'Notes', 'line separator and ideographic space');
  eq(names.sanitizeName('\u0001Report', 'x'), '_Report', 'control character at the start');
  eq(names.sanitizeName('\u001cReport\u001f', 'x'), 'Report', 'Java whitespace among the control characters');
  // FileNames.unique, withSuffix with room to spare, and the app's names for them.
  eq([names.unique('a', new Set(['b'])), names.unique('a', new Set(['A'])), names.unique('a', ['a', 'a (2)'])], ['a', 'a (2)', 'a (3)'], 'unique');
  assert(names.unique === names.uniqueName && names.sanitize === names.sanitizeName, 'the app\'s names');
  const split = names.withSuffix('a'.repeat(200), '_split', 'x', 10);
  eq(split, 'a'.repeat(184) + '_split', 'spare');
  eq(names.withSuffixes(split, ['_1_1-9', '_10_91-100'], 'x'), [split + '_1_1-9', split + '_10_91-100'], 'Split\'s parts');
  eq(names.withSuffix(' ... ', '_split', 'x'), 'x_split', 'blank base');
  eq(Object.keys(names.fileNames).sort(), ['baseName', 'sanitize', 'unique', 'uniqueNames', 'withSuffix', 'withSuffixes'], 'fileNames');
  // FileNames.listed (FileNamesTest): all when few, one more listed rather than counted, else the
  // first three; listOfNames and namesArg as NameList.kt words them.
  eq(names.listedNames([]), { listed: [], more: 0 }, 'listed: none');
  eq(names.listedNames(['a', 'b', 'c', 'd']), { listed: ['a', 'b', 'c', 'd'], more: 0 }, 'listed: four');
  const many = Array.from({ length: 250 }, (_, i) => `File ${i + 1}.txt`);
  eq(names.listedNames(many), { listed: ['File 1.txt', 'File 2.txt', 'File 3.txt'], more: 247 }, 'listed: many');
  eq(names.listOfNames(['a.pdf', 'b.pdf']), 'a.pdf, b.pdf', 'listOfNames: few');
  eq(names.namesArg(['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']), 'a.pdf, b.pdf, c.pdf, d.pdf', 'namesArg: four');
  eq(names.namesArg(many), { key: 'names_and_more', count: 247, args: ['File 1.txt, File 2.txt, File 3.txt', 247] }, 'namesArg: many');
  {
    const { loadStrings } = await import('../site/app/js/core/i18n.js');
    const common = (await import('../site/app/locales/en/common.js')).default;
    eq(common.names_and_more, { one: '{1} and {2} more', other: '{1} and {2} more' }, 'names_and_more (strings.xml)');
    await loadStrings('common').catch(() => {});
    const worded = names.listOfNames(many);
    // Node can't load the strings files as the page does: then the key comes back.
    if (worded !== 'names_and_more') eq(worded, 'File 1.txt, File 2.txt, File 3.txt and 247 more', 'listOfNames: many');
  }
  // engine/organize.js has its own port (fileNames): both give the same names.
  const { fileNames } = await import('../site/app/js/engine/organize.js');
  const inputs = ['\u00a0Report\u00a0', '\u0001Report', '\u2028a', ' Report\u202f.pdf', '\u001cX\u001f', '  Holiday  ', 'Report.pdf . ',
    'CON', 'LPT9 .old', 'क'.repeat(67), '📷'.repeat(100), 'é'.repeat(67), ' ... ', '', 'a/b', '\u3000x\u3000', 'Été', 'a'.repeat(300)];
  for (const input of inputs) {
    for (const [fn, args] of [
      ['sanitize', [input, 'x']], ['withSuffix', [input, '_split', 'x']], ['withSuffix', [input, '_redacted', 'x', 10]],
      ['withSuffixes', [input, ['_1_1-9', '_10_91-100'], 'x']], ['baseName', [input]], ['unique', [input, new Set([input.toUpperCase(), input + ' (2)'])]],
    ]) {
      eq(names.fileNames[fn](...args), fileNames[fn](...args), `${fn}(${JSON.stringify(args)}) as organize.js`);
    }
  }
});

/** The paths in sw.js's SHELL, its strings of every language in LANGUAGES included. */
async function shellPaths() {
  const sw = await readFile(join(root, 'site', 'app', 'sw.js'), 'utf8');
  const shell = new Set([...sw.matchAll(/^ {2}'([^']+)',/gm)].map((m) => m[1]));
  const codes = JSON.parse(sw.match(/^const LANGUAGES = (\[[^\]]*\]);/m)[1].replace(/'/g, '"'));
  assert(/\.\.\.LANGUAGES\.flatMap\(\(code\) => \[`locales\/\$\{code\}\/common\.js`, `locales\/\$\{code\}\/kit\.js`, `locales\/\$\{code\}\/mark\.js`\]\)/.test(sw), 'SHELL keeps each language\'s common, kit and mark strings');
  for (const code of codes) for (const ns of ['common', 'kit', 'mark']) shell.add(`locales/${code}/${ns}.js`);
  return { shell, codes, sw };
}

/** Every module `entries` import statically, themselves included (paths relative to site/app/). */
async function importGraph(entries) {
  const app = join(root, 'site', 'app');
  const seen = new Set();
  const visit = async (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const text = await readFile(join(app, rel), 'utf8');
    for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm)) {
      const next = new URL(m[1] ?? m[2], 'http://x/' + rel).pathname.slice(1);
      await visit(next);
    }
  };
  for (const entry of entries) await visit(entry);
  return seen;
}

await test('the service worker keeps at install every module the app starts with and its screens import', async () => {
  const app = join(root, 'site', 'app');
  const { shell, codes } = await shellPaths();
  const { readdir } = await import('node:fs/promises');
  const screens = (await readdir(join(app, 'js', 'screens'))).filter((f) => f.endsWith('.js')).map((f) => 'js/screens/' + f);
  const seen = await importGraph(['js/main.js', ...screens]);
  eq([...seen].filter((f) => !shell.has(f)), [], 'imported at start but not in sw.js SHELL');
  // What the modules kept in SHELL import must be kept too (output.js's result-mark.js and
  // mark-layout.js), or they fail offline; and the style sheets they load (mark.css).
  const kept = [...shell].filter((f) => f.endsWith('.js') && f.startsWith('js/'));
  const closure = await importGraph(kept);
  eq([...closure].filter((f) => !shell.has(f)), [], 'imported by a module in SHELL but not in SHELL');
  for (const rel of kept) {
    const text = await readFile(join(app, rel), 'utf8');
    // Not in comments (dom.js's own example).
    for (const m of text.matchAll(/^(?!\s*(?:\*|\/\/)).*ensureCss\(new URL\('([^']+\.css)', import\.meta\.url\)\)/gm)) {
      const css = new URL(m[1], 'http://x/' + rel).pathname.slice(1);
      assert(shell.has(css), `SHELL has ${css} (loaded by ${rel})`);
    }
  }
  for (const f of ['index.html', 'css/app.css', 'css/mark.css', 'locales/en/common.js', 'locales/en/kit.js', 'locales/en/mark.js', 'js/core/result-mark.js', 'js/engine/mark-layout.js', 'js/engine/mark-glyphs.js']) assert(shell.has(f), 'SHELL has ' + f);
  // Every language the app comes in opens offline in it.
  const { LANGUAGES } = await import('../site/app/locales/languages.js');
  eq(codes, LANGUAGES.map((l) => l.code), "sw.js's LANGUAGES are locales/languages.js's");
  // Every path kept exists, so none is quietly missing offline.
  const { existsSync } = await import('node:fs');
  eq([...shell].filter((f) => f !== './' && !existsSync(join(app, f))), [], 'SHELL paths that are not on the site');
});

await test('index.html preloads every module Home starts with, and only those', async () => {
  const app = join(root, 'site', 'app');
  const html = await readFile(join(app, 'index.html'), 'utf8');
  const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]);
  const graph = await importGraph(['js/main.js', 'js/screens/home.js', 'locales/en/common.js', 'locales/en/kit.js', 'locales/en/mark.js']);
  eq([...graph].filter((f) => !preloads.includes(f)), [], 'Home\'s start modules without a modulepreload link in app/index.html');
  eq(preloads.filter((f) => !graph.has(f)), [], 'modulepreload links for modules Home doesn\'t start with');
  eq(preloads.length, new Set(preloads).size, 'each preloaded once');
  // A strict Content-Security-Policy first in <head>, and no referrer sent to other sites.
  const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
  assert(/<meta charset="utf-8">\s*<meta http-equiv="Content-Security-Policy" content="default-src 'self';/.test(head), 'CSP meta right after the charset');
  assert(head.includes('<meta name="referrer" content="no-referrer">'), 'referrer policy no-referrer');
});

await test('icons: the generated set names its source and license, and has every icon the code uses', async () => {
  const source = await readFile(join(root, 'site', 'app', 'js', 'core', 'icons.js'), 'utf8');
  const head = source.slice(0, 1200);
  for (const part of ["Google's Material Icons", 'Round', '@material-design-icons/svg', 'Apache License, Version 2.0']) assert(head.includes(part), 'header names ' + part);
  const have = new Set([...source.matchAll(/^ {2}([a-z0-9_]+): '/gm)].map((m) => m[1]));
  // Every name given to an icon anywhere in site/app/js (icon('x'), icon: 'x', iconName: 'x', ...).
  const { readdir } = await import('node:fs/promises');
  const missing = new Set();
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['lib', 'vendor'].includes(entry.name)) await walk(p);
      } else if (entry.name.endsWith('.js') && entry.name !== 'icons.js') {
        const text = await readFile(p, 'utf8');
        for (const m of text.matchAll(/\b\w*[iI]con\w*(?:\(\s*|\s*[:=]\s*)['"`]([a-z0-9_]+)['"`]/g)) {
          if (!have.has(m[1])) missing.add(`${m[1]} (${p.slice(root.length + 1)})`);
        }
      }
    }
  };
  await walk(join(root, 'site', 'app', 'js'));
  eq([...missing], [], 'icons used but not in core/icons.js (run node tools/build-icons.mjs --js)');
});

// ---------------------------------------------------------------------------------------------
// In the browsers.

const browsers = quick ? ['chromium'] : ['chromium', 'firefox', 'webkit'];
for (const browser of browsers) {
  for (const [label, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
    await test(`${browser} ${label}: Home shows every tool in its section, no outside requests, no horizontal scroll`, async () => {
      await withPage(async (page, url) => {
        await openApp(page, url);
        await onScreen(page, 'home');
        const sections = await page.$$eval('.home-sections section', (els) => els.map((s) => ({
          heading: s.querySelector('h2').textContent,
          tools: Array.from(s.querySelectorAll('.ui-list-title'), (c) => c.textContent),
        })));
        // A section with no tool yet (View, Convert from PDF) doesn't show.
        eq(sections, SHOWN_SECTIONS.map((s) => ({ heading: common[s.heading], tools: s.tools.map((id) => common[TOOLS[id].title]) })), 'sections');
        assert(await page.isVisible('.scan-card'), 'scan card');
        eq(await page.textContent('.home-subtitle'), common.web_home_subtitle, 'subtitle');
        eq(await page.$eval('h1', (e) => e.textContent), 'Usugami', 'title');
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
        eq(await page.$eval('#app > .screen h1', (e) => e === document.activeElement), true, 'focus on the heading');
        if (!quick) {
          for (const scheme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: scheme });
            await page.waitForTimeout(400);
            await saveOutput(`shell-home-${browser}-${label}-${scheme}.png`, await page.screenshot({ fullPage: label === 'phone' }));
          }
        }
        if (label === 'desktop') {
          // As on a phone: one column at most 592 px wide, centred, each section one sheet of rows.
          const box = await page.$eval('.home-page', (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.left + r.width / 2)]; });
          eq(box, [592, Math.round(DESKTOP.width / 2)], 'Home 592 px wide, centred');
          // "/" goes to the search field.
          await page.locator('body').press('/');
          eq(await page.evaluate(() => document.activeElement?.id), 'home-search', '/ focuses search');
        }
      }, { browser, viewport });
    });
  }
}

await test('Home: its blocks in order, one sheet of rows a section, the Scan block on its under-sheets, and the ID card button', async () => {
  await withPage(async (page, url) => {
    await fakeTools(page);
    await openApp(page, url);
    await onScreen(page, 'home');
    // The wordmark bar with Settings, then the subtitle, Scan document, Recent files (none yet), the
    // search well, the sections.
    eq(await page.$eval('.ui-topbar', (b) => [b.classList.contains('ui-topbar--wordmark'), b.querySelector('h1').textContent, Array.from(b.querySelectorAll('.ui-topbar-actions button'), (x) => x.getAttribute('aria-label'))]),
      [true, 'Usugami', ['Settings']], 'the wordmark bar with Settings');
    const blocks = await page.$eval('.home-page', (p) => Array.from(p.querySelectorAll('.home-subtitle, .home-scan, .home-recent, .home-search, .home-results, .home-sections'), (e) => [e.className.split(' ')[0], !e.hidden]));
    eq(blocks, [['home-subtitle', true], ['home-scan', true], ['home-recent', false], ['home-search', true], ['home-results', false], ['home-sections', true]], 'blocks in order');
    // Each section a heading over ONE sheet holding its rows, with hairlines between them.
    const sections = await page.$$eval('.home-sections > section', (els) => els.map((s) => {
      const sheets = s.querySelectorAll(':scope > .ui-surface');
      return [s.querySelector(':scope > h2.ui-section-heading')?.textContent, sheets.length, sheets[0]?.classList.contains('ui-divided'), sheets[0]?.querySelectorAll(':scope > .ui-list-item').length];
    }));
    eq(sections, SHOWN_SECTIONS.map((s) => [common[s.heading], 1, true, s.tools.length]), 'one divided sheet of rows a section');
    // A tool row: the 24 px icon, the name over its line, the whole row one button, 56 px at least.
    const row = await page.$eval('.home-sections [data-tool-card="merge"]', (r) => [r.querySelectorAll('button').length, Math.round(r.getBoundingClientRect().height) >= 56, r.querySelector('.ui-list-title').textContent]);
    eq(row, [1, true, common.tool_merge], 'a tool row');
    // Scan document: lilac, on two under-sheets, the name and line one heading, its three buttons.
    eq(await page.$eval('.home-scan', (b) => [
      !!b.querySelector('.ui-stack[data-sheets="2"] > .scan-card.ui-surface--lilac'),
      b.querySelector('h2.scan-card-heading').textContent.replace(/\s+/g, ' ').trim(),
      Array.from(b.querySelectorAll('button'), (x) => x.textContent.trim()),
    ]), [true, `${common.scan_title} ${common.scan_detail}`, [common.add_from_camera, common.scan_upload, common.scan_id_card]], 'the Scan block');
    const tops = await page.$$eval('.scan-card-buttons > .ui-btn', (els) => els.map((e) => [Math.round(e.getBoundingClientRect().top), Math.round(e.getBoundingClientRect().height)]));
    eq(tops[0], tops[1], 'Take photo and Upload images side by side, as tall as each other');
    // Much larger text on a narrow phone: the buttons go one above the other.
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await page.waitForSelector('.home-scan .scan-card-buttons.is-stacked');
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.waitForSelector('.home-scan .scan-card-buttons:not(.is-stacked)');
    // The ID card's quiet button: 4 px under the two, in the block's own colour (onLilac).
    eq(await page.$eval('.home-scan .scan-card-id', (b) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--u-on-lilac)';
      document.body.append(probe);
      const onLilac = getComputedStyle(probe).color;
      probe.remove();
      const buttons = b.parentElement.querySelector('.scan-card-buttons').getBoundingClientRect();
      return [Math.round(b.getBoundingClientRect().top - buttons.bottom), getComputedStyle(b).color === onLilac];
    }), [4, true], 'the ID card button: 4 px under the two, in onLilac');
    // "ID card: both sides on one page" opens the images tool's card flow (C6).
    await page.click('.home-scan .scan-card-id');
    await onScreen(page, 'tool', 'scan');
    eq([await hashOf(page), await page.evaluate(() => window.__tool.params.card)], ['#/tool/scan', '1'], 'the ID card flow: its address and card=1');
  }, { browser: BROWSER, viewport: PHONE });
});

await test('screen changes: one screen in the page, the new one slides over the old, Back slides it away; none under reduced motion', async () => {
  for (const reduced of [false, true]) {
    await withPage(async (page, url) => {
      if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
      // The layer of the screen left holds its picture in a closed shadow root: the test keeps a
      // handle on each such root as it is made, to read the picture's animations.
      await page.addInitScript(() => {
        const attach = Element.prototype.attachShadow;
        window.__layerRoots = new WeakMap();
        Element.prototype.attachShadow = function (options) {
          const shadow = attach.call(this, options);
          window.__layerRoots.set(this, shadow);
          return shadow;
        };
      });
      await openApp(page, url);
      await onScreen(page, 'home');
      // Watches the page while a change runs: how many screens, the layer of the one left, its classes.
      const watch = () => page.evaluate(() => {
        window.__seen = { screens: 0, layers: 0, over: false, under: false, inert: true, layerOver: false, layerUnder: false, slideIn: null, undim: null, layerBg: null, dimBg: null, dim: null, slideOut: null };
        // An element's own animation's keyframe at `offset` (0, its "from"; 1, its "to").
        const frame = (e, offset, prop) => e?.getAnimations().map((a) => a.effect.getKeyframes()).find((k) => k.length)?.find((k) => k.offset === offset)?.[prop] ?? null;
        const look = () => {
          const seen = window.__seen;
          seen.screens = Math.max(seen.screens, document.querySelectorAll('.screen').length);
          const layers = document.querySelectorAll('.screen-leaving');
          seen.layers = Math.max(seen.layers, layers.length);
          for (const l of layers) {
            seen.inert &&= l.inert && l.getAttribute('aria-hidden') === 'true';
            seen.layerOver ||= l.classList.contains('is-over');
            seen.layerUnder ||= l.classList.contains('is-under');
            // The picture inside the layer's closed root (caught as it was made, by the init script).
            const scroller = window.__layerRoots?.get(l)?.querySelector('.screen-leaving-scroller');
            if (l.classList.contains('is-under')) seen.dim ??= frame(scroller, 1, 'opacity');
            if (l.classList.contains('is-over')) seen.slideOut ??= frame(scroller, 1, 'transform');
            if (l.classList.contains('is-under') && seen.layerBg === null) {
              seen.layerBg = getComputedStyle(l).backgroundColor;
              const probe = document.createElement('div');
              probe.style.background = 'var(--u-screen-dim)';
              document.body.append(probe);
              seen.dimBg = getComputedStyle(probe).backgroundColor;
              probe.remove();
            }
          }
          const over = document.querySelector('.screen.screen-over');
          const under = document.querySelector('.screen.screen-under');
          seen.over ||= !!over;
          seen.under ||= !!under;
          seen.slideIn ??= frame(over, 0, 'transform');
          seen.undim ??= frame(under, 0, 'opacity');
        };
        window.__watch?.disconnect();
        window.__watch = new MutationObserver(look);
        window.__watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      });
      await watch();
      await page.click('.ui-topbar button[aria-label="Settings"]');
      await onScreen(page, 'settings');
      // The screen left is no part of the page: nothing finds its rows.
      eq(await page.$$eval('.home-sections, .scan-card', (els) => els.length), 0, `${reduced}: nothing of Home is found`);
      await page.waitForTimeout(800);
      let seen = await page.evaluate(() => window.__seen);
      const after = await page.evaluate(() => [document.querySelectorAll('.screen').length, document.querySelectorAll('.screen-leaving').length, !!document.querySelector('.screen-over, .screen-under')]);
      eq(after, [1, 0, false], `${reduced}: one screen once the change is over`);
      if (reduced) eq([seen.screens, seen.layers, seen.over], [1, 0, false], 'reduced motion: no slide, no picture of the screen left');
      else {
        eq([seen.screens, seen.layers, seen.over, seen.layerUnder, seen.inert], [1, 1, true, true, true], 'forward: the new screen comes over the old, which takes no input');
        // From the end edge (the right in English), while the one under it fades to 0.88 over screenDim.
        eq(seen.slideIn, 'translateX(100%)', 'forward: the new screen slides in from the end edge');
        eq([Number(seen.dim), seen.layerBg], [0.88, seen.dimBg], 'forward: the screen left fades to 0.88 over screenDim');
      }
      await watch();
      await page.goBack();
      await onScreen(page, 'home');
      await page.waitForTimeout(800);
      seen = await page.evaluate(() => window.__seen);
      if (reduced) eq([seen.layers, seen.under], [0, false], 'reduced motion: Back at once');
      else {
        eq([seen.screens, seen.layers, seen.under, seen.layerOver], [1, 1, true, true], 'back: the screen left slides away over Home');
        // Out by the end edge, while Home comes back from 0.88.
        eq([seen.slideOut, Number(seen.undim)], ['translateX(100%)', 0.88], 'back: the screen left slides out by the end edge; Home comes back from 0.88');
      }
      eq(await page.evaluate(() => document.querySelectorAll('.screen, .screen-leaving').length), 1, `${reduced}: one screen after Back`);
    }, { browser: BROWSER, viewport: PHONE });
  }
});

await test('search finds tools by name, keyword and accent-free text, and Back clears it', async () => {
  await withPage(async (page, url) => {
    await fakeTools(page);
    await openApp(page, url);
    const results = async () => page.$$eval('.home-results .ui-list-title, .home-results .scan-card-title', (els) => els.map((e) => e.textContent));
    const type = async (q) => {
      await page.fill('#home-search', q);
      await page.waitForTimeout(50);
    };
    await type('merge');
    eq(await results(), ['Merge PDF'], 'by name');
    eq(await page.textContent('.home-results-count'), '1 tool found', 'count');
    assert(await page.isHidden('.home-sections'), 'sections hidden');
    // Scan document leaves the top as a section (it closes upwards on the ui spring).
    await page.waitForSelector('.home-scan', { state: 'hidden' });
    await type('join');
    eq(await results(), ['Merge PDF'], 'by keyword');
    await type('MÉRGÉ');
    eq(await results(), ['Merge PDF'], 'case and accents');
    await type('scan');
    eq(await results(), ['Scan document', 'Images to PDF'], 'scan card first, found by name');
    assert(await page.isVisible('.home-results .scan-card button'), 'scan card with its buttons');
    // Scan document is a block of its own: it comes first whatever its rank, as in the app (here
    // Images to PDF is found by its name, Scan document by its line).
    await type('images');
    eq(await results(), ['Scan document', 'Images to PDF', 'PDF to images or text', 'Compress PDF'], 'scan card first, whatever its rank');
    await type('document');
    eq(await results(), ['Scan document', 'Documents to PDF', 'Document info', 'Read and annotate', 'Images to PDF'], 'by name, then by keyword, Scan document first');
    // The tools for several files, Documents to PDF among them (its converters are).
    await type('batch');
    eq(await results(), ['Documents to PDF', 'Add page numbers', 'Add watermark', 'Compress PDF', 'Protect PDF', 'Flatten PDF'], 'batch');
    await type('several');
    eq((await results()).length, 6, 'several');
    for (const q of ['password', 'unlock', 'encrypt', 'remove password']) {
      await type(q);
      eq(await results(), ['Protect PDF'], `"${q}" finds Protect PDF`);
    }
    // Documents to PDF stands for the four converters: their names, lines and keywords find it.
    for (const q of ['word', 'PowerPoint to PDF', 'excel', 'epub', 'docx', 'slides', 'spreadsheet', 'ebook', 'novel', 'office']) {
      await type(q);
      // "word" also begins PDF to images or text's "words", as in the app.
      eq(await results(), q === 'word' ? ['Documents to PDF', 'PDF to images or text'] : ['Documents to PDF'], `"${q}" finds Documents to PDF`);
    }
    // Edit PDF's name, line and words find Read and annotate, whose Annotate it became (EditPdfWords).
    for (const q of ['edit', 'Edit PDF', 'annotate', 'highlight', 'markup', 'shapes and pictures']) {
      await type(q);
      eq(await results(), ['Read and annotate'], `"${q}" finds Read and annotate`);
    }
    // The new tools by their words: cropping (Scan document crops its photos too), metadata.
    await type('crop');
    eq(await results(), ['Scan document', 'Page layout'], '"crop" finds Page layout');
    await type('metadata');
    eq(await results(), ['Document info'], '"metadata" finds Document info');
    await type('zebra');
    eq(await page.textContent('.home-results-count'), 'No tools match "zebra"', 'none');
    // A tool opened from the results, then Back: the results are as they were.
    await type('split');
    await page.click('.home-results .ui-list-main');
    await onScreen(page, 'tool', 'split');
    await page.goBack();
    await onScreen(page, 'home');
    eq(await page.inputValue('#home-search'), 'split', 'query kept');
    eq(await results(), ['Split PDF'], 'results kept');
    // Back clears the search first, as in the app.
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('#home-search').value === '');
    assert(await page.isVisible('.home-sections'), 'sections back');
    // Turning and deleting pages are Reorganize PDF's work now, as in the app: its words find it.
    for (const word of ['rotate', 'turn', 'delete', 'remove', 'sideways']) {
      await type(word);
      // "remove" also finds Protect PDF ("remove password") and Document info ("remove info"), after Reorganize PDF.
      eq(await results(), word === 'remove' ? ['Reorganize PDF', 'Protect PDF', 'Document info'] : ['Reorganize PDF'], `"${word}" finds Reorganize PDF`);
    }
    // Compress PDF's Black and white: the app's own keywords find it. Words for a card or passport
    // find Scan document, which scans them as pages.
    await type('grayscale');
    eq(await results(), ['Compress PDF'], '"grayscale" finds Compress PDF');
    await type('passport');
    eq(await results(), ['Scan document'], 'a passport is scanned');
    // Escape clears it too.
    await type('rotate');
    await page.press('#home-search', 'Escape');
    eq(await page.inputValue('#home-search'), '', 'escape clears');
  }, { browser: BROWSER });
});

await test('routes, Back, files handed over, and the unsaved-work question', async () => {
  await withPage(async (page, url, context) => {
    await fakeTools(page);
    await openApp(page, url);
    // A tool card opens the tool's module.
    await page.click('.home-sections .ui-list-main:has-text("Images to PDF")');
    await onScreen(page, 'tool', 'images');
    eq(await hashOf(page), '#/tool/images', 'hash');
    eq(await page.evaluate(() => window.__tool), { id: 'images', params: {}, files: null, from: null, mounted: 1 }, 'ctx');
    eq(await page.evaluate(() => document.activeElement?.textContent), 'Fake images', 'focus on the heading');
    await page.goBack();
    await onScreen(page, 'home');
    eq(await page.evaluate(() => window.__unmounts), 1, 'unmounted');
    // Documents to PDF picks Word, PowerPoint, Excel and EPUB files together, several at once, and
    // opens with them (the tool sorts them by kind), as the app's card does.
    const documentsCard = '.home-sections [data-tool-card="documents"] .ui-list-main';
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click(documentsCard)]);
    eq(chooser.isMultiple(), true, 'several at once');
    const accept = await chooser.element().getAttribute('accept');
    for (const a of ['.docx', '.pptx', '.xlsx', '.epub', DOCX, 'application/epub+zip']) assert(accept.includes(a), `the picker offers ${a}: ${accept}`);
    assert(!accept.includes('application/pdf') && !accept.includes('image/'), `no PDFs or images: ${accept}`);
    await chooser.setFiles([{ name: 'Letter.docx', mimeType: DOCX, buffer: Buffer.from(ZIP_HEAD) }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }]);
    await onScreen(page, 'tool', 'documents');
    eq(await hashOf(page), '#/tool/documents', 'Documents to PDF');
    eq(await page.evaluate(() => [window.__tool.id, window.__tool.files]), ['documents', ['Letter.docx', 'notes.txt']], 'the files picked, for the tool to sort');
    await page.goBack();
    await onScreen(page, 'home');
    eq(await page.evaluate(() => document.activeElement?.closest('[data-tool-card]')?.dataset.toolCard), 'documents', 'back on its card');
    // None of these kinds: Home stays, and says so.
    const [none] = await Promise.all([page.waitForEvent('filechooser'), page.click(documentsCard)]);
    const mounted = await page.evaluate(() => window.__tool.mounted);
    await none.setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }]);
    const unsupported = common.share_unsupported.one.replace('{2}', 'notes.txt');
    await page.waitForFunction((text) => [...document.querySelectorAll('.ui-snackbar-text')].some((e) => e.textContent === text), unsupported);
    await page.waitForTimeout(200);
    eq([['', '#/'].includes(await hashOf(page)), await page.evaluate(() => window.__tool.mounted)], [true, mounted], 'Home stays');
    await page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()));
    // Cancelled: nothing happens.
    const [cancelled] = await Promise.all([page.waitForEvent('filechooser'), page.click(documentsCard)]);
    await cancelled.setFiles([]);
    await page.waitForTimeout(300);
    eq([['', '#/'].includes(await hashOf(page)), await page.evaluate(() => window.__tool.mounted)], [true, mounted], 'nothing picked: Home stays');
    // Home's scroll position comes back.
    await page.evaluate(() => window.scrollTo(0, 400));
    const y = await page.evaluate(() => window.scrollY);
    // Clicked without scrolling it into view first.
    await page.evaluate(() => Array.from(document.querySelectorAll('.home-sections .ui-list-main')).find((b) => b.textContent.includes('Compress PDF')).click());
    await onScreen(page, 'tool', 'compress');
    await page.click('.fake-back');
    await onScreen(page, 'home');
    await page.waitForTimeout(50);
    eq(await page.evaluate(() => window.scrollY), y, 'scroll restored');
    // navigate() hands files to the tool.
    await page.evaluate(async () => {
      const { navigate } = await import('./js/core/router.js');
      await navigate('/tool/scan', { files: [{ name: 'a.jpg', type: 'image/jpeg', size: 1, lastModified: 0, bytes: new Uint8Array([1]) }] });
    });
    await onScreen(page, 'tool', 'scan');
    eq(await page.evaluate(() => [window.__tool.files, window.__tool.params]), [['a.jpg'], { start: 'scan' }], 'files and params');
    // Unsaved work: Back asks; Keep stays, Discard leaves.
    await page.evaluate(() => { window.__toolState.unsaved = true; });
    await page.goBack();
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await page.textContent('dialog[open] .ui-dialog-title'), common.tool_discard_title, 'question');
    await page.click('dialog[open] button:has-text("Keep")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    eq(await hashOf(page), '#/tool/scan', 'kept');
    assert(await page.isVisible('#app .screen[data-tool="scan"]'), 'still on the tool');
    await page.click('.fake-back');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    await page.click('dialog[open] button:has-text("Discard")');
    await onScreen(page, 'home');
    assert(['', '#/'].includes(await hashOf(page)), 'left after discarding');
    // A tool's inner step: Back returns to the step before, staying in the tool.
    await page.click('.home-sections .ui-list-main:has-text("Split PDF")');
    await onScreen(page, 'tool', 'split');
    await page.click('.fake-step');
    await page.goBack();
    await page.waitForFunction(() => window.__toolState.steps.length === 1);
    eq(await page.evaluate(() => window.__toolState.steps), [null], 'onStep(null)');
    eq(await hashOf(page), '#/tool/split', 'still in the tool');
    await page.click('.fake-step');
    await page.click('.fake-back');
    await onScreen(page, 'home');
    // An unknown address shows Home.
    await page.goto(url + 'app/#/nowhere');
    await onScreen(page, 'home');
    eq(await hashOf(page), '#/', 'unknown address');
    // The addresses of Rotate PDF and Delete pages, whose work Reorganize PDF took over, lead to
    // it, and those of Word, PowerPoint, Excel and EPUB to PDF to Documents to PDF; Back from there
    // doesn't come round to it again.
    for (const [old, other, now] of [['rotate', 'delete-pages', 'reorganize'], ['delete-pages', 'rotate', 'reorganize'], ['word', 'excel', 'documents'], ['epub', 'powerpoint', 'documents']]) {
      await page.goto(url + 'app/#/tool/' + old + '?x=1');
      await onScreen(page, 'tool', now);
      eq(await hashOf(page), `#/tool/${now}?x=1`, `#/tool/${old} leads to ${now}`);
      eq(await page.evaluate(() => [window.__tool.id, window.__tool.params.x]), [now, '1'], 'the tool opened, with the address\'s parameters');
      // Followed again while that tool shows (a bookmark): no second entry of the same screen.
      const mounted = await page.evaluate(() => window.__tool.mounted);
      const length = await page.evaluate(() => history.length);
      await page.goto(url + 'app/#/tool/' + other);
      await page.waitForFunction((hash) => location.hash === hash, `#/tool/${now}?x=1`);
      await page.waitForTimeout(300);
      eq([await hashOf(page), await page.evaluate(() => window.__tool.mounted)], [`#/tool/${now}?x=1`, mounted], 'the same screen, under its own address');
      // The entry gone back over stays ahead (Forward); Back from the screen's own leaves it.
      eq(await page.evaluate(() => history.length), length + 1, 'one entry gone back over');
      await page.goBack();
      await onScreen(page, 'home');
    }
    eq(await page.evaluate(async () => {
      const { parsePath } = await import('./js/core/router.js');
      return [parsePath('/tool/rotate')?.path, parsePath('/tool/delete-pages')?.id, parsePath('/tool/nothing'), parsePath('/tool/powerpoint')?.path, parsePath('/tool/excel')?.id,
        parsePath('/tool/reader?annotate=1')?.id, parsePath('/tool/page-layout')?.path, parsePath('/tool/document-info')?.id, parsePath('/tool/from-pdf')?.path,
        parsePath('/tool/edit'), parsePath('/tool/edit?annotate=0&x=1')?.query];
    }), ['/tool/reorganize', 'reorganize', null, '/tool/documents', 'documents', 'reader', '/tool/page-layout', 'document-info', '/tool/from-pdf',
      { path: '/tool/reader', name: 'tool', id: 'reader', query: { annotate: '1' }, moved: true }, { annotate: '0', x: '1' }], 'parsePath');
    // Edit PDF's address (bookmarks, the Edit PDF page's button) opens the reader in Annotate.
    await page.goto(url + 'app/#/tool/edit');
    await onScreen(page, 'tool', 'reader');
    eq([await hashOf(page), await page.evaluate(() => [window.__tool.id, window.__tool.params.annotate])], ['#/tool/reader?annotate=1', ['reader', '1']], '#/tool/edit leads to the reader in Annotate');
    await page.goBack();
    await onScreen(page, 'home');
    // Opened straight at an address (a new tab), the back arrow leads up.
    const tab = await context.newPage();
    await tab.goto(url + 'app/#/settings/about/licenses');
    await onScreen(tab, 'licenses');
    await tab.click('.ui-topbar-nav');
    await onScreen(tab, 'about');
    eq(await hashOf(tab), '#/settings/about', 'up to About');
    await tab.click('.ui-topbar-nav');
    await onScreen(tab, 'settings');
    await tab.click('.ui-topbar-nav');
    await onScreen(tab, 'home');
    await tab.close();
  }, { browser: BROWSER });
});

await test('a tool screen that is missing or fails to load says so, with a way back', async () => {
  await withPage(async (page, url) => {
    await page.route('**/app/js/tools/redact/index.js', (route) => route.fulfill({ status: 404, body: 'Not found' }));
    await page.route('**/app/js/tools/sign/index.js', (route) => route.abort('internetdisconnected'));
    await openApp(page, url, '#/tool/redact');
    await page.waitForSelector('.shell-problem');
    eq(await page.textContent('.shell-problem p'), "Redact PDF isn't available in the web app yet.", 'missing');
    await page.click('.shell-problem button');
    await onScreen(page, 'home');
    await page.goto(url + 'app/#/tool/sign');
    await page.waitForSelector('.shell-problem');
    assert((await page.textContent('.shell-problem p')).startsWith("Couldn't load Sign PDF."), 'network');
    assert(await page.isVisible('.shell-problem button:has-text("Try again")'), 'try again');
  }, { ignoreProblems: true, browser: BROWSER });
});

await test('feedback: the search stays private, and only editable drafts leave Settings, About or Home', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    const ask = async (label) => {
      const action = page.getByRole('button', { name: label, exact: true });
      assert(await action.isVisible(), label);
      await action.click();
      const dialog = page.getByRole('alertdialog');
      const links = await dialog.locator('a').evaluateAll((els) => els.map((a) => [a.href, a.target, a.rel]));
      eq(links.length, 2, 'email and public discussion');
      const mail = new URL(links[0][0]);
      const thread = new URL(links[1][0]);
      const draft = "I'd like to use Usugami to…";
      eq([mail.protocol, mail.pathname, [...mail.searchParams]], ['mailto:', 'support@usugami.com',
        [['subject', 'A tool for Usugami'], ['body', draft]]], 'no search, attachment or other recipient');
      eq([thread.origin, thread.pathname, [...thread.searchParams], ...links[1].slice(1)],
        ['https://github.com', '/Nath-Goa/usugami/discussions/new',
          [['category', 'ideas'], ['title', 'A tool for Usugami'], ['body', draft]], '_blank', 'noopener noreferrer'], 'public Ideas draft');
      assert((await dialog.textContent()).includes('GitHub Discussions (public)'), 'public is explicit');
      assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && d.querySelector('.ui-dialog-body').scrollWidth <= d.querySelector('.ui-dialog-body').clientWidth + 1), 'fits on a narrow screen');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    };
    const privateName = 'zqprivate.pdf&cc=other@example.org';
    await page.fill('#home-search', privateName);
    await ask('Ask for this tool');
    eq(await page.inputValue('#home-search'), privateName, 'cancelling leaves search alone');
    await page.fill('#home-search', 'make a PDF smaller to email');
    eq(await page.locator('.home-results .ui-list-title').allTextContents(), ['Compress PDF'], 'a job finds the tool');
    assert(!await page.getByText('Ask for this tool').count(), 'no prompt with matches');
    await page.click('.ui-topbar button[aria-label="Settings"]');
    await onScreen(page, 'settings');
    await ask("Tell us what's missing");
    await page.click('.ui-list-main:has-text("About Usugami")');
    await onScreen(page, 'about');
    await ask("Tell us what's missing");
  }, { browser: BROWSER, viewport: { width: 320, height: 640 } });
});

await test('feedback: find the tool by the task in each language', async () => {
  const jobs = {
    en: ['sign a form', 'make a PDF smaller to email'],
    fr: ['signer un formulaire', 'réduire pour envoyer par mail'],
    es: ['firmar un formulario', 'reducir para enviar por correo'],
    hi: ['फ़ॉर्म पर साइन', 'ईमेल के लिए छोटा'],
    de: ['Formular unterschreiben', 'für den Versand verkleinern'],
    pt: ['assinar formulário', 'reduzir para enviar por email'],
    id: ['tanda tangan formulir', 'perkecil untuk kirim email'],
    it: ['firmare un modulo', 'ridurre per inviare via email'],
    ar: ['توقيع نموذج', 'تصغير للإرسال بالبريد'],
  };
  const missing = [];
  for (const [language, [sign, shrink]] of Object.entries(jobs)) {
    const strings = (await import('../site/app/locales/' + language + '/common.js')).default;
    if (!matches(sign, strings.search_keywords_sign)) missing.push(sign);
    if (!matches(shrink, strings.search_keywords_compress)) missing.push(shrink);
  }
  eq(missing, [], 'missing jobs');
});

await test('Settings: Appearance changes the theme at once and is kept; Language; About; licenses', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    await page.click('.ui-topbar button[aria-label="Settings"]');
    await onScreen(page, 'settings');
    const items = await page.$$eval('.settings-list .ui-list-title', (els) => els.map((e) => e.textContent.trim()));
    eq(items, ['Language', 'Appearance', "Tell us what's missing", 'Source code on GitHub (opens in a new tab)', 'Donate', 'About Usugami'], 'rows');
    await page.click('.ui-list-main:has-text("Appearance")');
    await page.waitForSelector('dialog[open] [role="radiogroup"]');
    eq(await page.$$eval('dialog[open] .ui-radio-row', (els) => els.map((e) => [e.textContent, e.querySelector('input[type="radio"]').checked])),
      [['System default', true], ['Light', false], ['Dark', false]], 'choices: radio rows');
    eq(await page.$eval('dialog[open] [role="radiogroup"]', (g) => g.getAttribute('aria-label')), 'Appearance', 'the group is named');
    await page.click('dialog[open] .ui-radio-row:has-text("Dark")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    eq(await page.getAttribute('html', 'data-theme'), 'dark', 'dark at once');
    eq(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(20, 19, 24)', 'dark background');
    assert((await page.textContent('.settings-list')).includes('Dark'), 'row says Dark');
    eq(await page.evaluate(() => JSON.parse(localStorage.getItem('usugami.settings')).appearance), 'dark', 'saved');
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    eq(await page.getAttribute('html', 'data-theme'), 'dark', 'kept after reload');
    // With the keyboard: Light.
    await page.focus('.ui-list-main:has-text("Appearance")');
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog[open] [role="radiogroup"]');
    eq(await page.evaluate(() => document.activeElement.closest('.ui-radio-row')?.textContent), 'Dark', 'focus on the choice made');
    // An arrow key moves the choice and the dialog stays; Enter chooses it.
    await page.keyboard.press('ArrowUp');
    // Longer than the dialog's way out (150 ms): a dialog that closed would be gone by now.
    await page.waitForTimeout(300);
    eq(await page.evaluate(() => [
      !!document.querySelector('dialog[open]:not(.is-closing) [role="radiogroup"]'),
      document.querySelector('dialog[open] input:checked')?.closest('.ui-radio-row')?.textContent ?? null,
      document.documentElement.dataset.theme,
    ]), [true, 'Light', 'dark'], 'an arrow key only moves: the dialog stays, Light marked, the theme still dark');
    await page.keyboard.press('Enter');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    eq(await page.getAttribute('html', 'data-theme'), 'light', 'light');
    eq(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(241, 236, 250)', 'light background');
    // System default follows the device.
    await page.click('.ui-list-main:has-text("Appearance")');
    await page.click('dialog[open] .ui-radio-row:has-text("System default")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    eq(await page.getAttribute('html', 'data-theme'), null, 'system');
    // Language: the app's nine (AppLanguage.kt), in its order, each named in its own language and
    // marked as such (Arabic as right to left); English chosen.
    await page.click('.ui-list-main:has-text("Language")');
    eq(await page.$$eval('dialog[open] .ui-radio-row', (els) => els.map((e) => [e.textContent, e.querySelector('[lang]')?.lang, e.querySelector('[lang][dir]')?.dir, e.querySelector('input[type="radio"]').checked])),
      [['English', 'en', 'ltr', true], ['Français', 'fr', 'ltr', false], ['Español', 'es', 'ltr', false], ['हिन्दी', 'hi', 'ltr', false], ['Deutsch', 'de', 'ltr', false], ['Português (Brasil)', 'pt', 'ltr', false],
        ['Bahasa Indonesia', 'id', 'ltr', false], ['Italiano', 'it', 'ltr', false], ['العربية', 'ar', 'rtl', false]],
      'languages, each in its own language');
    await page.click('dialog[open] button:has-text("Cancel")');
    // About and its links.
    await page.click('.ui-list-main:has-text("About Usugami")');
    await onScreen(page, 'about');
    assert((await page.textContent('.about-header')).includes('Version 4.4.0'), 'version: the Android app\'s it follows');
    // Space.gap (12 px) before and after the privacy sheet.
    eq(await page.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      return [Math.round(box('.about-privacy').top - box('.about-header').bottom), Math.round(box('.about-list').top - box('.about-privacy').bottom)];
    }), [12, 12], 'About: 12 px between the header, the privacy sheet and the rows');
    const links = await page.$$eval('#app a[href]', (els) => els.map((a) => [a.textContent.replace(' (opens in a new tab)', '').trim(), new URL(a.href).pathname.replace(/^\/usugami-website/, '') || a.href, a.target]));
    const hrefs = Object.fromEntries(links.map(([text, href]) => [text.split(/\s{2,}|(?<=[a-z])(?=github)/)[0], href]));
    assert(Object.values(hrefs).includes('/privacy/'), 'privacy policy ../privacy/: ' + JSON.stringify(links));
    assert(Object.values(hrefs).includes('/download/'), 'Get the Android app ../download/');
    const all = await page.$$eval('#app a[href]', (els) => els.map((a) => a.href));
    assert(all.includes('https://github.com/Nath-Goa/usugami-website') && all.includes('https://github.com/Nath-Goa/usugami'), 'source links');
    await page.click('.ui-list-main:has-text("Open-source licenses")');
    await onScreen(page, 'licenses');
    const text = await page.textContent('.licenses-list');
    for (const part of ['pdf-lib', 'fontkit', 'fflate', 'PDF.js', 'Tesseract.js', 'Tesseract trained data', 'libheif', 'Noto Sans', 'Material Icons', 'Tesseract.js core', 'GNU General Public License v3.0 or later']) {
      assert(text.includes(part), `licenses name ${part}`);
    }
    assert(text.includes('6.5.438'), 'versions from vendor/VERSIONS.json');
    // Each license text the site serves is there, as text the browser shows (not a download).
    const local = await page.$$eval('.licenses-list a', (els) => els.map((a) => a.href).filter((h) => h.startsWith(location.origin)));
    for (const href of local) {
      const res = await page.request.get(href);
      eq(res.status(), 200, href);
      assert((res.headers()['content-type'] ?? '').startsWith('text/'), `${href} is served as text, not ${res.headers()['content-type']}`);
    }
  }, { browser: BROWSER });
});

await test('Settings: Delete saved signature shows only while one is stored, deletes it, the switch and nothing else', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url, '#/settings');
    const row = page.locator('.settings-list button', { hasText: 'Delete saved signature' });
    const titles = () => page.$$eval('.settings-list .ui-list-title', (els) => els.map((e) => e.textContent.trim()));
    const without = await titles();
    eq(await row.count(), 0, 'no row without a stored signature');
    // As Sign PDF leaves them, with another setting beside the switch.
    const leave = (value) => page.evaluate((v) => {
      localStorage.setItem('usugami.settings', JSON.stringify({ language: 'en', appearance: 'light', 'sign.keep': true }));
      localStorage.setItem('usugami.signature', v);
    }, value);
    const reopen = async () => {
      await page.reload();
      await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
      await onScreen(page, 'settings');
    };
    await leave('{"version":1,"ink":"red","strokes":[[1,2]]}');
    await reopen();
    eq([await row.count(), await page.evaluate(() => localStorage.getItem('usugami.signature'))], [0, null], 'a damaged one: no row, and it is deleted');
    await leave('{"version":1,"ink":"black","strokes":[[1,2,30,40]]}');
    await reopen();
    const at = without.indexOf('Appearance') + 1;
    eq(await titles(), [...without.slice(0, at), 'Delete saved signature', ...without.slice(at)], 'the row is after Appearance');
    await row.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.ui-snackbar-text')].some((e) => e.textContent === 'Saved signature deleted.'));
    eq(await row.count(), 0, 'the row goes');
    eq(await titles(), without, 'the other rows as before');
    assert(await page.evaluate((next) => document.activeElement?.textContent.includes(next), without[at]), 'the focus moves to the next row');
    eq(await page.evaluate(() => [localStorage.getItem('usugami.signature'), JSON.parse(localStorage.getItem('usugami.settings'))]),
      [null, { language: 'en', appearance: 'light', 'sign.keep': false }], 'the copy and the switch, the other settings kept');
  });
});

await test('Donate: the steps and the Buy me a coffee button, GitHub Sponsors on a page of its own, and Back', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    await page.click('.ui-topbar button[aria-label="Settings"]');
    await onScreen(page, 'settings');
    eq(await page.locator('.ui-list-main:has-text("Donate") .ui-list-detail').count(), 0, 'the row has no second line');
    await page.click('.ui-list-main:has-text("Donate")');
    await onScreen(page, 'donate');
    eq(await hashOf(page), '#/settings/donate', 'address');
    eq(await page.title(), 'Donate – Usugami', 'the tab names the screen');
    eq(await page.textContent('.donate-intro'), common.donate_intro, 'intro');
    const steps = () => page.$$eval('.donate-step', (els) => els.map((e) => [e.querySelector('.donate-step-number').textContent, e.querySelector('.donate-step-text').textContent]));
    eq(await steps(), [['1', common.donate_coffee_step_open], ['2', common.donate_coffee_step_amount], ['3', common.donate_coffee_step_message], ['4', common.donate_coffee_step_pay]], 'four steps');
    eq(await page.textContent('.donate-step-address'), 'buymeacoffee.com/usugami', 'the address the button opens');
    // The button is a link of the page's own, in Buy Me a Coffee's colours: nothing comes from its site.
    const link = (sel) => page.$eval(sel, (a) => [a.tagName, a.href, a.target, a.rel, a.textContent.trim(), a.querySelector('svg')?.dataset.icon]);
    eq(await link('.donate-coffee'), ['A', 'https://buymeacoffee.com/usugami', '_blank', 'noopener noreferrer', 'Buy me a coffee (opens in a new tab)', 'coffee'], 'the Buy me a coffee button');
    eq(await page.$$eval('#app a[href]', (els) => els.length), 1, 'one link, in the first step');
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      eq(await page.$eval('.donate-coffee', (a) => [getComputedStyle(a).backgroundColor, getComputedStyle(a).color]), ['rgb(255, 221, 0)', 'rgb(0, 0, 0)'], `yellow with black words in ${scheme}`);
    }
    await page.emulateMedia({ colorScheme: 'light' });
    assert(await page.$eval('.donate-coffee', (a) => a.getBoundingClientRect().height >= 48), 'at least 48 px to tap');
    eq(await page.textContent('.donate-thanks'), 'Thank you!', 'thanks');
    eq(await page.$$eval('script[src], link[href]:not([rel="canonical"]), img[src], iframe', (els) => els.map((e) => e.src || e.href).filter((u) => !u.startsWith(location.origin))), [], 'nothing from another site');
    // The other way to donate, quieter, with steps of its own.
    eq(await page.$eval('.donate-other', (b) => [b.tagName, b.classList.contains('ui-btn--text'), b.textContent]), ['BUTTON', true, common.donate_github_instead], 'the way to GitHub Sponsors is a text button');
    await page.click('.donate-other');
    await onScreen(page, 'sponsors');
    eq(await hashOf(page), '#/settings/donate/github', 'address');
    eq(await page.textContent('.ui-topbar-title'), 'GitHub Sponsors', 'title');
    eq(await page.textContent('.donate-intro'), common.donate_github_intro, 'intro');
    eq(await steps(), [['1', common.donate_github_step_open], ['2', common.donate_github_step_sponsor], ['3', common.donate_github_step_amount], ['4', common.donate_github_step_pay]], 'four steps');
    eq(await page.textContent('.donate-step-address'), 'github.com/Nath-Goa/usugami', 'the page with the Sponsor button');
    eq(await link('.donate-open'), ['A', 'https://github.com/Nath-Goa/usugami', '_blank', 'noopener noreferrer', 'Open GitHub (opens in a new tab)', 'open_in_new'], 'Open GitHub');
    eq(await page.$$eval('.donate-other', (els) => els.length), 0, 'no way on from GitHub Sponsors');
    // Back from GitHub Sponsors is Donate, and back from Donate is Settings.
    await page.click('.ui-topbar-nav');
    await onScreen(page, 'donate');
    await page.goBack();
    await onScreen(page, 'settings');
    eq(await hashOf(page), '#/settings', 'back in Settings');
    // With the keyboard: Enter on the row, then on the way to GitHub Sponsors.
    await page.focus('.ui-list-main:has-text("Donate")');
    await page.keyboard.press('Enter');
    await onScreen(page, 'donate');
    await page.focus('.donate-other');
    await page.keyboard.press('Enter');
    await onScreen(page, 'sponsors');
    // Opened straight at its address (a new tab), the back arrow leads up.
    const tab = await page.context().newPage();
    await tab.goto(url + 'app/#/settings/donate/github');
    await onScreen(tab, 'sponsors');
    await tab.click('.ui-topbar-nav');
    await onScreen(tab, 'donate');
    eq(await hashOf(tab), '#/settings/donate', 'up to Donate');
    await tab.click('.ui-topbar-nav');
    await onScreen(tab, 'settings');
    await tab.close();
  }, { browser: BROWSER });
});

/** Where the floating "Buy me a coffee" button is and what it says, or null while it is hidden. */
const coffeeFloat = (page) => page.evaluate(() => {
  const a = document.querySelector('a.coffee-float');
  if (!a || a.hidden || getComputedStyle(a).display === 'none') return null;
  const r = a.getBoundingClientRect();
  const words = a.querySelector('.ui-btn-label').getBoundingClientRect();
  const style = getComputedStyle(a);
  const root = document.documentElement;
  return {
    href: a.href, target: a.target, rel: a.rel, name: a.textContent.trim(), icon: a.querySelector('svg')?.dataset.icon,
    position: style.position, colors: [style.backgroundColor, style.color],
    right: Math.round(root.clientWidth - r.right), bottom: Math.round(root.clientHeight - r.bottom),
    top: r.top, left: r.left, width: Math.round(r.width), height: Math.round(r.height), wordsWidth: Math.round(words.width),
    // What a tap in its middle reaches.
    tappable: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('a') === a,
    marked: root.classList.contains('has-coffee-float'),
  };
});

await test('Buy me a coffee stays at the bottom corner of the app\'s own screens, and keeps out of the tools and of Donate', async () => {
  await withPage(async (page, url) => {
    await fakeTools(page);
    await openApp(page, url);
    for (let i = 0; i < 30; i++) await addRecent(page, `Scan_${String(i).padStart(2, '0')}.pdf`, 1000);
    // On a phone: a round button with the cup alone, its words still its name.
    const home = await coffeeFloat(page);
    assert(home, 'shown on Home');
    eq([home.href, home.target, home.rel, home.name, home.icon], ['https://buymeacoffee.com/usugami', '_blank', 'noopener noreferrer', 'Buy me a coffee (opens in a new tab)', 'coffee'], 'an ordinary link to Usugami\'s page');
    eq([home.position, home.right, home.bottom, home.width, home.height], ['fixed', 16, 16, 56, 56], 'round, 16 px from the bottom corner');
    eq(home.colors, ['rgb(255, 221, 0)', 'rgb(0, 0, 0)'], 'Buy Me a Coffee\'s yellow with a black cup');
    assert(home.wordsWidth <= 1, `the words are hidden on a phone (${home.wordsWidth} px)`);
    assert(home.tappable && home.marked, 'nothing covers it, and the page knows it shows');
    eq(await page.evaluate(() => [...document.querySelectorAll('a[href], button')].filter((e) => e.getClientRects().length).pop()?.className), 'coffee-float', 'the last stop for Tab');
    eq(await page.$$eval('script[src], link[href]:not([rel="canonical"]), img[src], iframe', (els) => els.map((e) => e.src || e.href).filter((u) => !u.startsWith(location.origin))), [], 'nothing from another site');
    // It stays as the screen scrolls, and the end of each screen's content clears it.
    for (const [hash, route] of [['#/', 'home'], ['#/recent', 'recent'], ['#/settings', 'settings'], ['#/settings/about', 'about'], ['#/settings/about/licenses', 'licenses']]) {
      await page.goto(url + 'app/' + hash);
      await onScreen(page, route);
      await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
      const at = await coffeeFloat(page);
      assert(at, `shown on ${route}`);
      eq([at.right, at.bottom, at.tappable], [16, 16, true], `${route}: still at the corner at the end of the screen`);
      const contentEnd = await page.evaluate(() => {
        const main = document.querySelector('#app [data-main]');
        return main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
      });
      assert(contentEnd <= at.top + 0.5, `${route}: its content ends at ${contentEnd}, under the button (top ${at.top})`);
    }
    // A control reached with Tab isn't left under it: the last row of Recent files.
    await page.goto(url + 'app/#/recent');
    await onScreen(page, 'recent');
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    const lastRow = await page.evaluate(async () => {
      const buttons = [...document.querySelectorAll('#app [data-main] button')];
      const last = buttons[buttons.length - 1];
      last.focus();
      // WebKit scrolls to what took the focus a frame later.
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      const r = last.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, right: r.right, focused: document.activeElement === last };
    });
    const onRecent = await coffeeFloat(page);
    assert(lastRow.bottom <= onRecent.top || lastRow.right <= onRecent.left, `the focused row's button (${JSON.stringify(lastRow)}) is under the button (${onRecent.top}, ${onRecent.left})`);
    // A snackbar shows above it on a phone.
    await page.evaluate(async () => (await import('./js/core/ui.js')).snackbar('A message'));
    await page.waitForSelector('.ui-snackbar.is-shown');
    await page.waitForTimeout(400);
    const snack = await page.$eval('.ui-snackbar', (n) => n.getBoundingClientRect().bottom);
    assert(snack <= onRecent.top, `the snackbar (bottom ${snack}) lies over the button (top ${onRecent.top})`);
    await page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()));
    // Not where files are being worked on, nor where it leads, and back again afterwards.
    const hiddenOn = async (where) => eq([await coffeeFloat(page), await page.evaluate(() => document.documentElement.classList.contains('has-coffee-float'))], [null, false], `hidden on ${where}`);
    for (const [path, route, tool] of [['/tool/split', 'tool', 'split'], ['/settings/donate', 'donate'], ['/settings/donate/github', 'sponsors']]) {
      await go(page, path);
      await onScreen(page, route, tool);
      await hiddenOn(path);
    }
    // A PDF shared to the app: Choose a tool.
    await receiveOn(page, [{ name: 'Report.pdf', type: 'application/pdf', bytes: await makePdf() }]);
    await onScreen(page, 'choose');
    await hiddenOn('Choose a tool');
    await go(page, '/settings');
    await onScreen(page, 'settings');
    assert(await coffeeFloat(page), 'back on Settings');
    // Under a dialog it can't be reached.
    await page.click('.ui-list-main:has-text("Appearance")');
    await page.waitForSelector('dialog[open] [role="radiogroup"]');
    eq((await coffeeFloat(page)).tappable, false, 'under the dialog');
    await page.click('dialog[open] button:has-text("Cancel")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    if (!quick) {
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(url + 'app/#/');
        await onScreen(page, 'home');
        await page.waitForTimeout(400);
        await saveOutput(`shell-coffee-phone-${scheme}.png`, await page.screenshot());
      }
    }
  }, { viewport: PHONE, browser: BROWSER });
  // On a wider window: the whole button, with its words, and a snackbar passes beside it.
  await withPage(async (page, url) => {
    await openApp(page, url);
    const home = await coffeeFloat(page);
    assert(home, 'shown on Home');
    eq([home.position, home.right, home.bottom, home.tappable], ['fixed', 16, 16, true], 'at the bottom corner');
    assert(home.wordsWidth > 80 && home.width > home.wordsWidth + 40 && home.height >= 48, `the cup and its words (${home.width} x ${home.height}, words ${home.wordsWidth})`);
    await page.evaluate(async () => (await import('./js/core/ui.js')).snackbar('A message'));
    await page.waitForSelector('.ui-snackbar.is-shown');
    await page.waitForTimeout(400);
    const snack = await page.$eval('.ui-snackbar', (n) => { const r = n.getBoundingClientRect(); return { right: r.right, bottom: Math.round(document.documentElement.clientHeight - r.bottom) }; });
    assert(snack.right <= home.left && snack.bottom === 12, `the snackbar passes beside it, at its usual height (${JSON.stringify(snack)}, button from ${home.left})`);
    if (!quick) {
      await page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()));
      await page.waitForTimeout(400);
      await saveOutput('shell-coffee-desktop-light.png', await page.screenshot());
    }
  }, { viewport: DESKTOP, browser: BROWSER });
  // Between the two, a snackbar would reach it: it shows above.
  await withPage(async (page, url) => {
    await openApp(page, url);
    const home = await coffeeFloat(page);
    assert(home.wordsWidth > 80 && home.height >= 48, 'the whole button from 600 px');
    await page.evaluate(async () => (await import('./js/core/ui.js')).snackbar('A message'));
    await page.waitForSelector('.ui-snackbar.is-shown');
    await page.waitForTimeout(400);
    const snack = await page.$eval('.ui-snackbar', (n) => n.getBoundingClientRect().bottom);
    assert(snack <= home.top, `the snackbar (bottom ${snack}) lies over the button (top ${home.top})`);
  }, { viewport: { width: 768, height: 800 }, browser: BROWSER });
});

await test('Recent files: added, listed newest first (at most 50), opened (a PDF in the reader), printed, removed and cleared', async () => {
  await withPage(async (page, url) => {
    await fakeTools(page);
    await page.route('**/app/js/core/output.js', (route) => route.fulfill({
      status: 200,
      contentType: 'text/javascript',
      body: 'export async function openFile(f) { window.__opened = [f.name, f.bytes.length]; } export async function share(files) { if (window.__shareFails) throw Object.assign(new Error("web_share_failed"), { name: "UserError", key: "web_share_failed", args: [] }); window.__shared = files.map((f) => f.name); }',
    }));
    // Print, as core/print.js offers it: only while the browser can print; Cancel says nothing.
    await page.route('**/app/js/core/print.js', (route) => route.fulfill({
      status: 200,
      contentType: 'text/javascript',
      body: 'export function canPrint() { return !window.__noPrint; } export async function printPdf(f) { if (window.__printCancelled) throw Object.assign(new Error("cancelled"), { name: "CancelledError" }); if (window.__printFails) throw Object.assign(new Error("print_failed"), { name: "UserError", key: "print_failed" }); window.__printed = [f.name, f.bytes.length]; }',
    }));
    // A browser that can share files (Share then shows in a row's menu).
    await page.addInitScript(() => {
      navigator.share = async () => {};
      navigator.canShare = () => true;
    });
    await openApp(page, url);
    const add = (name, size) => addRecent(page, name, size);
    assert(await page.isHidden('.home-recent') || !(await page.$('.home-recent .recent-row')), 'no recent files at first');
    await add('One.pdf', 1500);
    await add('Two.pdf', 2500);
    await add('Three.pdf', 960000);
    await add('Four.pdf', 10);
    await page.waitForFunction(() => document.querySelectorAll('.home-recent .recent-row').length === 3 && document.querySelector('.home-recent .recent-name').textContent === 'Four.pdf');
    const homeRows = await page.$$eval('.home-recent .recent-name', (els) => els.map((e) => e.textContent));
    eq(homeRows, ['Four.pdf', 'Three.pdf', 'Two.pdf'], 'Home shows the last three, newest first');
    const detail = await page.textContent('.home-recent .recent-row:nth-child(2) .recent-detail');
    assert(/ · 0\.96 MB$/.test(detail), 'details: time · size: ' + detail);
    // The same file saved again moves up rather than showing twice.
    await add('Two.pdf', 2500);
    await page.waitForFunction(() => document.querySelector('.home-recent .recent-name')?.textContent === 'Two.pdf');
    eq((await runInPage(page, url, 'app/js/core/recent.js', 'listRecent')).length, 4, 'not twice');
    // See all.
    await page.click('.home-recent button:has-text("See all")');
    await onScreen(page, 'recent');
    eq(await page.$$eval('.recent-list .recent-name', (els) => els.map((e) => e.textContent)), ['Two.pdf', 'Four.pdf', 'Three.pdf', 'One.pdf'], 'all of them');
    // Times and sizes in tabular figures; the web's storage note 12 px under the sheet.
    eq(await page.evaluate(() => [
      getComputedStyle(document.querySelector('.recent-list .recent-detail')).fontVariantNumeric,
      Math.round(document.querySelector('.recent-note').getBoundingClientRect().top - document.querySelector('.recent-list').getBoundingClientRect().bottom),
    ]), ['tabular-nums', 12], 'tabular details; the note 12 px under the sheet');
    // A PDF opens in the reader, and Back comes back to the list, on its row (RecentFileActions.open).
    await page.click('.recent-row:has-text("Three.pdf") .recent-open');
    await onScreen(page, 'tool', 'reader');
    eq(await page.evaluate(() => [window.__tool.files, window.__tool.from, location.hash]), [['Three.pdf'], '/recent', '#/tool/reader'], 'the PDF in the reader, from the list');
    await page.goBack();
    await onScreen(page, 'recent');
    eq(await page.evaluate(() => document.activeElement?.closest('.recent-row')?.querySelector('.recent-name').textContent), 'Three.pdf', 'back on the list, the focus on its row');
    // Opened from the list but left for Home (not by Back to the list, as the reader's Tools and
    // then Choose a tool's Back): Home's focus doesn't go to that row, which wasn't tapped on Home.
    await page.click('.recent-row:has-text("Three.pdf") .recent-open');
    await onScreen(page, 'tool', 'reader');
    await go(page, '/');
    await onScreen(page, 'home');
    eq(await page.evaluate(() => document.activeElement?.closest('.recent-row')?.querySelector('.recent-name').textContent ?? null), null, 'Home: not on the row tapped in Recent files');
    await go(page, '/recent');
    await onScreen(page, 'recent');
    // Print from a PDF's menu, with its bytes; Cancel and a failure as on the result screen.
    await page.click('.recent-row:has-text("Two.pdf") .recent-menu');
    eq(await page.$$eval('.ui-menu button', (els) => els.map((b) => b.textContent.trim())), [common.open, common.share, common.print, common.recent_remove], 'the menu: Open, Share, Print, Remove from list');
    await page.click('.ui-menu button:has-text("Print")');
    await page.waitForFunction(() => window.__printed);
    eq(await page.evaluate(() => window.__printed), ['Two.pdf', 2500], 'printed with its bytes');
    await page.evaluate(() => { window.__printCancelled = true; });
    await page.click('.recent-row:has-text("Two.pdf") .recent-menu');
    await page.click('.ui-menu button:has-text("Print")');
    await page.waitForTimeout(300);
    eq(await page.$$eval('.ui-snackbar-text', (els) => els.length), 0, 'Cancel says nothing');
    await page.evaluate(() => { window.__printCancelled = false; window.__printFails = true; });
    await page.click('.recent-row:has-text("Two.pdf") .recent-menu');
    await page.click('.ui-menu button:has-text("Print")');
    await page.waitForSelector('.ui-snackbar-text');
    eq(await page.textContent('.ui-snackbar-text'), common.web_print_failed, 'a failure says so, in the web\'s words');
    await page.evaluate(() => { window.__printFails = false; document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()); });
    // Where the browser can't print, no Print.
    await page.evaluate(() => { window.__noPrint = true; });
    await page.click('.recent-row:has-text("Two.pdf") .recent-menu');
    eq(await page.$$eval('.ui-menu button', (els, print) => els.some((b) => b.textContent.includes(print)), common.print), false, 'no Print where the browser can\'t print');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ui-menu', { state: 'detached' });
    await page.evaluate(() => { window.__noPrint = false; });
    // Share and remove from a row's menu.
    await page.click('.recent-row:has-text("One.pdf") .recent-menu');
    await page.click('.ui-menu button:has-text("Share")');
    await page.waitForFunction(() => window.__shared);
    eq(await page.evaluate(() => window.__shared), ['One.pdf'], 'shared');
    // A share that fails says so in the kit's own words, not the bare "an unexpected error occurred".
    await page.evaluate(() => { window.__shareFails = true; });
    await page.click('.recent-row:has-text("One.pdf") .recent-menu');
    await page.click('.ui-menu button:has-text("Share")');
    await page.waitForSelector('.ui-snackbar-text');
    eq(await page.textContent('.ui-snackbar-text'), kit.web_share_failed, 'a failed share says why');
    await page.evaluate(() => { window.__shareFails = false; document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()); });
    // Each row is named by what it shows (its name, then when and how large), no other label.
    const named = await page.$eval('.recent-row:has-text("Three.pdf") .recent-open', (b) => [b.getAttribute('aria-label'), b.querySelector('[aria-hidden="true"].recent-text') === null, b.textContent]);
    eq([named[0], named[1]], [null, true], 'no aria-label over the visible text');
    assert(named[2].startsWith('Three.pdf') && named[2].includes('0.96 MB'), 'its text names it: ' + named[2]);
    await page.click('.recent-row:has-text("One.pdf") .recent-menu');
    await page.click('.ui-menu button:has-text("Remove from list")');
    await page.waitForFunction(() => document.querySelectorAll('.recent-list .recent-row').length === 3);
    eq(await runInPage(page, url, 'app/js/core/recent.js', 'getRecentBytes', 'nope'), null, 'unknown id');
    // Removed with the keyboard: the focus goes to the row now in its place.
    const before = await page.$$eval('.recent-list .recent-name', (els) => els.map((e) => e.textContent));
    await page.focus('.recent-row:nth-child(2) .recent-menu');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ui-menu');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.recent-list .recent-row').length === 2);
    await page.waitForFunction(() => document.activeElement?.closest('.recent-row'));
    eq(await page.evaluate(() => [document.activeElement.classList.contains('recent-open'), document.activeElement.closest('.recent-row').querySelector('.recent-name').textContent]), [true, before[2]], 'the focus on the row now in its place');
    // Clear list, a text button as in the app, asks first.
    eq(await page.$$eval('.ui-topbar-actions button', (els) => els.map((b) => [b.textContent.trim(), !!b.querySelector('svg')])), [['Clear list', false]], 'Clear list is a text button');
    await page.click('.ui-topbar button:has-text("Clear list")');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await page.textContent('dialog[open] .ui-dialog-title'), 'Clear the list?', 'asks');
    eq(await page.$$eval('dialog[open] .ui-btn--danger', (els) => els.map((b) => b.textContent.trim())), [common.recent_clear], 'its Clear list in the danger colour');
    await page.click('dialog[open] button:has-text("Cancel")');
    eq(await page.$$eval('.recent-list .recent-row', (els) => els.length), 2, 'kept');
    await page.click('.ui-topbar button:has-text("Clear list")');
    await page.click('dialog[open] button:has-text("Clear list")');
    await page.waitForSelector('.recent-empty:not([hidden])');
    eq(await page.textContent('.recent-empty'), common.recent_empty, 'empty');
    eq(await runInPage(page, url, 'app/js/core/recent.js', 'listRecent'), [], 'cleared');
    // Each row has the icon of its file's kind (FileIcon): a ZIP file, an image, a text file, a PDF.
    await addRecent(page, 'Pages.zip', 20, 'application/zip');
    await addRecent(page, 'Page 1.png', 20, 'image/png');
    await addRecent(page, 'Text.txt', 20, 'text/plain');
    await addRecent(page, 'Five.pdf', 20);
    await page.waitForFunction(() => document.querySelectorAll('.recent-list .recent-row').length === 4);
    eq(await page.$$eval('.recent-list .recent-row', (els) => els.map((r) => [r.querySelector('.recent-name').textContent, r.querySelector('.ui-list-icon [data-icon]')?.dataset.icon])),
      [['Five.pdf', 'picture_as_pdf'], ['Text.txt', 'text_snippet'], ['Page 1.png', 'image'], ['Pages.zip', 'folder_zip']], 'the icon of each kind of file');
    // A file that isn't a PDF opens as the result's Open opens it, with its bytes; it has no Print.
    await page.click('.recent-row:has-text("Pages.zip") .recent-open');
    await page.waitForFunction(() => window.__opened);
    eq([await page.evaluate(() => window.__opened), await hashOf(page)], [['Pages.zip', 20], '#/recent'], 'a ZIP file opened with its bytes, the list staying');
    await page.click('.recent-row:has-text("Pages.zip") .recent-menu');
    eq(await page.$$eval('.ui-menu button', (els, print) => els.some((b) => b.textContent.includes(print)), common.print), false, 'no Print for a ZIP file');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ui-menu', { state: 'detached' });
    // At most 50, the oldest going first.
    await page.evaluate(async () => {
      const { addRecent } = await import('./js/core/recent.js');
      for (let i = 1; i <= 55; i++) await addRecent({ name: `F${i}.pdf`, type: 'application/pdf', bytes: new Uint8Array([i]) });
    });
    const list = await runInPage(page, url, 'app/js/core/recent.js', 'listRecent');
    eq([list.length, list[0].name, list[49].name], [50, 'F55.pdf', 'F6.pdf'], 'at most 50');
    // A file whose copy is gone says so and offers to take it off the list.
    await page.evaluate(async () => {
      const db = await new Promise((r) => { const q = indexedDB.open('usugami'); q.onsuccess = () => r(q.result); });
      const { listRecent } = await import('./js/core/recent.js');
      const [first] = await listRecent();
      await new Promise((r) => { const tx = db.transaction('recentBytes', 'readwrite'); tx.objectStore('recentBytes').delete(first.id); tx.oncomplete = r; });
      db.close();
    });
    await page.click('.recent-list .recent-row:first-child .recent-open');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await page.textContent('dialog[open] .ui-dialog-title'), common.recent_lost_title, 'lost');
    await page.click('dialog[open] button:has-text("Remove from list")');
    await page.waitForFunction(() => document.querySelectorAll('.recent-list .recent-row').length === 49);
  }, { browser: BROWSER });
});

await test('Recent files: files saved within the same millisecond are listed in the order they were saved, newest first', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    const names = await page.evaluate(async () => {
      const { addRecent: add, listRecent } = await import('./js/core/recent.js');
      const real = Date.now;
      Date.now = () => 1_800_000_000_000;
      try {
        for (const n of ['First.pdf', 'Second.pdf', 'Third.pdf', 'Fourth.pdf']) await add({ name: n, type: 'application/pdf', bytes: new Uint8Array(10).fill(n.length) });
      } finally {
        Date.now = real;
      }
      return (await listRecent()).map((f) => f.name);
    });
    eq(names, ['Fourth.pdf', 'Third.pdf', 'Second.pdf', 'First.pdf'], 'newest first, though the clock stood still');
  }, { browser: BROWSER });
});

/**
 * In the page: storage that takes `window.__room` bytes of copies, each kept file counting 100. With
 * `window.__stall` set, the refusal of a too-large file that everything has made room for is held
 * back until `window.__go`, the transaction staying open, so that what is asked for meanwhile comes
 * between making room and writing back.
 */
const fullStorage = (page, room = 400) => page.evaluate((room) => {
  window.__room = room;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, ...rest) {
    if (!(value instanceof Uint8Array)) return put.call(this, value, ...rest);
    const store = this;
    const count = store.count();
    const written = put.call(store, value, ...rest);
    count.onsuccess = () => {
      const tooLarge = value.length > window.__room;
      if (!tooLarge && (count.result + 1) * 100 <= window.__room) return;
      const refuse = () => store.transaction.abort();
      if (!(tooLarge && count.result === 0 && window.__stall)) return refuse();
      window.__stalled = true;
      const wait = () => { store.count().onsuccess = () => (window.__go ? refuse() : wait()); };
      wait();
    };
    return written;
  };
  const abort = IDBTransaction.prototype.abort;
  IDBTransaction.prototype.abort = function () {
    abort.call(this);
    Object.defineProperty(this, 'error', { value: new DOMException('full', 'QuotaExceededError') });
  };
}, room);

/** In the page: saves a file of `size` bytes named `name` on Recent files. */
const keep = (page, name, size = 100) => page.evaluate(async ([name, size]) => {
  const { addRecent: add } = await import('./js/core/recent.js');
  return add({ name, type: 'application/pdf', bytes: new Uint8Array(size).fill(name.charCodeAt(0)) });
}, [name, size]);

/** The list as shown with each copy's size, and every row and copy in the database. */
const recentState = (page) => page.evaluate(async () => {
  const { listRecent, getRecentBytes } = await import('./js/core/recent.js');
  const listed = [];
  for (const f of await listRecent()) listed.push(`${f.name} ${(await getRecentBytes(f.id))?.length ?? null}`);
  const db = await new Promise((resolve) => { const q = indexedDB.open('usugami'); q.onsuccess = () => resolve(q.result); });
  const all = (store, what) => new Promise((resolve) => { const q = db.transaction(store).objectStore(store)[what](); q.onsuccess = () => resolve(q.result); });
  const rows = (await all('recent', 'getAll')).map((f) => (f.held ? `${f.name} held` : f.name)).sort();
  const copies = (await all('recentBytes', 'getAllKeys')).length;
  db.close();
  return { listed, rows, copies };
});
const kept = (...names) => ({ listed: names.map((n) => `${n} 100`), rows: [...names].sort(), copies: names.length });

await test('Recent files: storage full makes room by the oldest, but a file that never fits takes nothing off the list', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    for (const n of ['a.pdf', 'b.pdf', 'c.pdf']) await keep(page, n);
    await fullStorage(page);
    eq(await keep(page, 'big.pdf', 5000), null, 'not listed');
    eq(await recentState(page), kept('c.pdf', 'b.pdf', 'a.pdf'), 'as they were');
    await page.evaluate(() => { window.__room = 300; });
    assert(await keep(page, 'd.pdf'), 'listed once room is made');
    eq(await recentState(page), kept('d.pdf', 'c.pdf', 'b.pdf'), 'the oldest gone for good');
  }, { browser: BROWSER });
});

for (const [what, secondTab, act, left] of [
  ['Remove', false, 'remove', ['c.pdf', 'a.pdf']],
  ['Remove in another tab', true, 'remove', ['c.pdf', 'a.pdf']],
  ['Clear list', false, 'clear', []],
]) {
  await test(`Recent files: ${what} while a save that doesn't fit has made room: what was removed stays removed`, async () => {
    await withPage(async (page, url, context) => {
      await openApp(page, url);
      for (const n of ['a.pdf', 'b.pdf', 'c.pdf']) await keep(page, n);
      const other = secondTab ? await context.newPage() : page;
      if (secondTab) await openApp(other, url);
      // The id taken while it is listed, and the database open, as on a screen showing the list.
      const id = await other.evaluate(async () => (await (await import('./js/core/recent.js')).listRecent()).find((f) => f.name === 'b.pdf').id);
      await fullStorage(page);
      await page.evaluate(() => { window.__stall = true; });
      const saving = keep(page, 'big.pdf', 5000);
      await page.waitForFunction(() => window.__stalled);
      // Asked for now; it gets its turn when the open transaction ends.
      await other.evaluate(async ([act, id]) => {
        const recent = await import('./js/core/recent.js');
        window.__removing = act === 'clear' ? recent.clearRecent() : recent.removeRecent(id);
      }, [act, id]);
      await page.evaluate(() => { window.__go = true; });
      eq(await saving, null, 'the large file is not listed');
      await other.evaluate(() => window.__removing);
      eq(await recentState(page), kept(...left), 'what stays');
    }, { browser: BROWSER });
  });
}

await test('Recent files: Remove just as a file\'s copy is taken to make room: it is not held, and stays removed', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    for (const n of ['a.pdf', 'b.pdf', 'c.pdf']) await keep(page, n);
    await fullStorage(page);
    // The oldest is removed between the deleting of its copy and the marking of its row.
    await page.evaluate(async () => {
      const recent = await import('./js/core/recent.js');
      const id = (await recent.listRecent()).find((f) => f.name === 'a.pdf').id;
      const del = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function (key) {
        if (this.name === 'recentBytes' && key === id && !window.__removing) window.__removing = recent.removeRecent(id);
        return del.call(this, key);
      };
    });
    eq(await keep(page, 'big.pdf', 5000), null, 'the large file is not listed');
    eq(await page.evaluate(() => window.__removing), true, 'removed');
    eq(await recentState(page), kept('c.pdf', 'b.pdf'), 'what stays');
  }, { browser: BROWSER });
});

await test('Recent files: a row left held by a page closed during a save is not listed or opened, and the next save deletes it', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    await keep(page, 'a.pdf');
    await page.evaluate(async () => {
      const db = await new Promise((resolve) => { const q = indexedDB.open('usugami'); q.onsuccess = () => resolve(q.result); });
      await new Promise((resolve) => {
        const tx = db.transaction('recent', 'readwrite');
        tx.objectStore('recent').put({ id: 'gone', name: 'closed.pdf', type: 'application/pdf', size: 100, savedAt: Date.now(), held: 'closed-tab' });
        tx.oncomplete = resolve;
      });
      db.close();
    });
    eq(await recentState(page), { listed: ['a.pdf 100'], rows: ['a.pdf', 'closed.pdf held'], copies: 1 }, 'not listed');
    eq(await page.evaluate(async () => (await import('./js/core/recent.js')).getRecentBytes('gone')), null, 'not opened');
    await keep(page, 'b.pdf');
    eq(await recentState(page), kept('b.pdf', 'a.pdf'), 'deleted');
  }, { browser: BROWSER });
});

await test('Recent files without storage: kept for the visit, nothing breaks', async () => {
  await withPage(async (page, url) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('blocked', 'SecurityError'); } });
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });
    });
    await openApp(page, url);
    await page.evaluate(async () => {
      const { addRecent } = await import('./js/core/recent.js');
      await addRecent({ name: 'Kept.pdf', type: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) });
    });
    await page.waitForSelector('.home-recent .recent-row');
    eq(await page.textContent('.home-recent .recent-name'), 'Kept.pdf', 'listed in memory');
  }, { browser: BROWSER });
});

await test('Recent files: a copy with a password is listed as locked, a flag and nothing more; no Print for it', async () => {
  await withPage(async (page, url) => {
    await fakeTools(page);
    await page.route('**/app/js/core/print.js', (route) => route.fulfill({
      status: 200,
      contentType: 'text/javascript',
      body: 'export function canPrint() { return true; } export async function printPdf() {} export async function forgetPrinted() {}',
    }));
    await openApp(page, url);
    const r = await page.evaluate(async () => {
      const recent = await import('./js/core/recent.js');
      // An entry as the version before stored it: no `locked`.
      await recent.listRecent();
      const db = await new Promise((done) => { const q = indexedDB.open('usugami'); q.onsuccess = () => done(q.result); });
      const tx = (stores, mode, fn) => new Promise((done) => { const t = db.transaction(stores, mode); const out = fn(t); t.oncomplete = () => done(out.result); });
      await tx(['recent', 'recentBytes'], 'readwrite', (t) => {
        t.objectStore('recentBytes').put(new Uint8Array([37, 80, 68, 70]), 'old');
        return t.objectStore('recent').put({ id: 'old', name: 'Old.pdf', type: 'application/pdf', size: 4, savedAt: 1 });
      });
      const locked = { name: 'Locked.pdf', type: 'application/pdf', bytes: new Uint8Array([1, 2, 3]), hasPassword: true, password: 'hunter2' };
      const id = await recent.addRecent(locked);
      const again = await recent.addRecent(locked);
      const plain = await recent.addRecent({ name: 'Plain.pdf', type: 'application/pdf', bytes: new Uint8Array([4, 5]) });
      const stored = await tx(['recent'], 'readonly', (t) => t.objectStore('recent').getAll());
      const listed = await recent.listRecent();
      const version = db.version;
      db.close();
      return {
        ids: [typeof id, id === again, plain !== id, await recent.addRecent({ name: '', bytes: new Uint8Array(1) })],
        keys: Object.fromEntries(stored.map((f) => [f.name, Object.keys(f).sort().join()])),
        flags: Object.fromEntries(stored.map((f) => [f.name, f.locked ?? null])),
        listed: Object.fromEntries(listed.map((f) => [f.name, f.locked ?? null])),
        version,
      };
    });
    eq(r.ids, ['string', true, true, null], 'the entry\'s id, the same when it moves up, null when not listed');
    const fields = 'id,name,savedAt,size,type';
    eq([r.keys['Locked.pdf'], r.keys['Plain.pdf'], r.keys['Old.pdf']], ['id,locked,name,savedAt,size,type', fields, fields], 'one new field, on a locked entry only');
    eq([r.flags['Locked.pdf'], r.listed['Locked.pdf'], r.listed['Plain.pdf'], r.listed['Old.pdf'], r.version], [true, true, null, null, 1], 'a boolean; an old entry is not locked; the same database');
    await page.waitForFunction(() => document.querySelectorAll('.home-recent .recent-row').length === 3);
    const menuOf = async (name) => {
      await page.click(`.home-recent .recent-row:has-text("${name}") .recent-menu`);
      const items = await page.$$eval('.ui-menu [role="menuitem"]', (els) => els.map((e) => e.textContent.trim()));
      await page.keyboard.press('Escape');
      await page.waitForSelector('.ui-menu', { state: 'detached' });
      return items;
    };
    for (const [name, printed] of [['Locked.pdf', false], ['Plain.pdf', true], ['Old.pdf', true]]) {
      const items = await menuOf(name);
      assert(items.includes('Print') === printed && items.includes('Open') && items.includes('Remove from list'), `${name}: ${items.join(', ')}`);
    }
    // Open goes the ordinary way: the reader, which asks for the password.
    await page.click('.home-recent .recent-row:has-text("Locked.pdf") .recent-open');
    await onScreen(page, 'tool', 'reader');
    eq(await page.evaluate(() => window.__tool.files), ['Locked.pdf'], 'opened in the reader');
  }, { browser: BROWSER });
});

await test('files shared to the app: PDFs to Choose a tool, images and documents to their tool, others named', async () => {
  const pdf1 = await makePdf(1);
  const pdf2 = await makePdf(3);
  await withPage(async (page, url) => {
    await fakeTools(page);
    await openApp(page, url);
    const receive = (files) => page.evaluate(async (list) => {
      const { receiveFiles } = await import('./js/core/share-inbox.js');
      await receiveFiles(list.map((f) => new File([new Uint8Array(f.bytes)], f.name, { type: f.type })));
    }, files.map((f) => ({ ...f, bytes: Array.from(f.bytes) })));
    // One PDF: every PDF tool.
    await receive([{ name: 'Report.pdf', type: 'application/pdf', bytes: pdf1 }]);
    await onScreen(page, 'choose');
    await page.waitForSelector('.choose-tools:not([hidden]) section');
    eq(await page.textContent('.ui-file-name'), 'Report.pdf', 'file listed');
    await page.waitForFunction(() => /1 page · /.test(document.querySelector('.ui-file-detail')?.textContent ?? ''));
    const one = await page.$$eval('.choose-tools section', (els) => els.map((s) => Array.from(s.querySelectorAll('.ui-list-title'), (c) => c.textContent)));
    // As the app lists them (ShareScreen.takesShared): Read and annotate too, never Create PDF.
    eq(await page.$$eval('.choose-tools section', (els) => els.map((s) => s.querySelector('h2').textContent)), [common.home_section_view, common.home_section_organize, common.home_section_edit, common.home_section_optimize, common.home_section_from_pdf], "Home's headings but Create PDF");
    eq(one, [['Read and annotate'], ['Merge PDF', 'Split PDF', 'Reorganize PDF', 'Page layout'], ['Fill PDF form', 'Sign PDF', 'Add page numbers', 'Add watermark'], ['Compress PDF', 'Protect PDF', 'Redact PDF', 'Flatten PDF', 'Document info'], ['PDF to images or text']], 'every PDF tool');
    // A tool opened from here gets the PDFs, and goes back here.
    await page.click('.choose-tools .ui-list-main:has-text("Split PDF")');
    await onScreen(page, 'tool', 'split');
    eq(await page.evaluate(() => [window.__tool.files, window.__tool.from]), [['Report.pdf'], '/choose'], 'tool from Choose a tool');
    await page.click('.fake-back');
    await onScreen(page, 'choose');
    eq(await page.textContent('.ui-file-name'), 'Report.pdf', 'still there');
    // Leaving Choose a tool lets the PDFs go.
    await page.click('.ui-topbar-nav');
    await onScreen(page, 'home');
    // Several PDFs, with an image and a text file: the PDFs, naming the others.
    await receive([
      { name: 'a.pdf', type: 'application/pdf', bytes: pdf1 },
      { name: 'photo.jpg', type: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]) },
      { name: 'b.pdf', type: '', bytes: pdf2 },
      { name: 'notes.txt', type: 'text/plain', bytes: new Uint8Array([104, 105]) },
    ]);
    await onScreen(page, 'choose');
    await page.waitForSelector('.choose-tools:not([hidden]) section');
    eq(await page.$$eval('.ui-file-name', (els) => els.map((e) => e.textContent)), ['a.pdf', 'b.pdf'], 'the PDFs');
    eq(await page.textContent('.choose-hint'), common.share_several_hint, 'hint');
    const several = await page.$$eval('.choose-tools section', (els) => els.map((s) => Array.from(s.querySelectorAll('.ui-list-title'), (c) => c.textContent)));
    eq(several, [['Merge PDF'], ['Add page numbers', 'Add watermark'], ['Compress PDF', 'Protect PDF', 'Flatten PDF']], 'tools for several');
    const snacks = await page.$$eval('.ui-snackbar-text', (els) => els.map((e) => e.textContent));
    const queued = snacks.join(' | ');
    assert(queued.includes("Usugami can't open notes.txt, so it was left out.") || queued.includes('photo.jpg was left out'), 'messages: ' + queued);
    // Removing every PDF leaves the screen.
    await page.click('.ui-file-card:has-text("a.pdf") button[aria-label="Remove a.pdf"]');
    await page.click('.ui-file-card:has-text("b.pdf") button[aria-label="Remove b.pdf"]');
    await onScreen(page, 'home');
    // Files dropped on Home open the same way.
    await page.evaluate((bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], 'Dropped.pdf', { type: 'application/pdf' }));
      const target = document.querySelector('.home-page');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    }, Array.from(pdf1));
    await onScreen(page, 'choose');
    await page.waitForSelector('.choose-tools:not([hidden]) section');
    eq(await page.textContent('.ui-file-name'), 'Dropped.pdf', 'dropped PDF');
    await page.click('.ui-topbar-nav');
    await onScreen(page, 'home');
    // Images open Images to PDF; Word files Documents to PDF.
    await receive([{ name: 'p.png', type: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]) }]);
    await onScreen(page, 'tool', 'images');
    eq(await page.evaluate(() => window.__tool.files), ['p.png'], 'images');
    await receive([{ name: 'Letter.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]) }]);
    await onScreen(page, 'tool', 'documents');
    eq(await page.evaluate(() => [window.__tool.files, window.__tool.params, location.hash]), [['Letter.docx'], {}, '#/tool/documents'], 'documents');
    // A tool with unsaved work asks first; Keep makes the files wait until the user leaves.
    await page.evaluate(() => { window.__toolState.unsaved = true; });
    const pending = receive([{ name: 'Talk.pptx', type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]) }]);
    await page.waitForSelector('dialog[open] .ui-dialog-body');
    eq(await page.textContent('dialog[open] .ui-dialog-body'), common.share_discard_changes, 'asks');
    await page.click('dialog[open] button:has-text("Keep")');
    await pending;
    assert(await page.isVisible('#app .screen[data-tool="documents"]'), 'stays');
    eq(await page.evaluate(() => window.__tool.files), ['Letter.docx'], 'with its files');
    await page.evaluate(() => { window.__toolState.unsaved = false; });
    await page.click('.fake-back');
    await page.waitForFunction(() => window.__tool?.files?.[0] === 'Talk.pptx');
    await onScreen(page, 'tool', 'documents');
    eq(await page.evaluate(() => window.__tool.files), ['Talk.pptx'], 'opened once the user left');
  }, { browser: BROWSER });
});

await test('the manifest is valid, with icons, share target and file handlers, all relative', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    const href = await page.$eval('link[rel="manifest"]', (l) => l.href);
    const res = await page.request.get(href);
    eq(res.status(), 200, 'served');
    const m = await res.json();
    eq([m.name, m.short_name, m.start_url, m.scope, m.display, m.id], ['Usugami', 'Usugami', './', './', 'standalone', './'], 'basics');
    assert(/^#[0-9a-f]{6}$/i.test(m.theme_color) && /^#[0-9a-f]{6}$/i.test(m.background_color), 'colours');
    const css = await readFile(join(root, 'site', 'assets', 'css', 'tokens.css'), 'utf8');
    assert(css.toLowerCase().includes(m.background_color.toLowerCase()), 'colours from the tokens');
    const sizes = m.icons.map((i) => `${i.sizes} ${i.purpose}`);
    for (const s of ['192x192 any', '512x512 any', '512x512 maskable']) assert(sizes.includes(s), 'icon ' + s);
    const urls = [...m.icons.map((i) => i.src), m.share_target.action, ...m.file_handlers.map((f) => f.action), m.start_url, m.scope,
      ...m.shortcuts.flatMap((s) => [s.url, ...(s.icons ?? []).map((i) => i.src)])];
    for (const u of urls) assert(!u.startsWith('/') && !/^[a-z]+:/i.test(u), 'relative: ' + u);
    for (const i of m.icons) {
      const r = await page.request.get(new URL(i.src, href).href);
      eq(r.status(), 200, i.src);
      if (i.type === 'image/png') {
        const dims = await page.evaluate(async (src) => { const img = new Image(); img.src = src; await img.decode(); return `${img.naturalWidth}x${img.naturalHeight}`; }, new URL(i.src, href).href);
        eq(dims, i.sizes, 'icon size ' + i.src);
      }
    }
    eq([m.share_target.method, m.share_target.enctype], ['POST', 'multipart/form-data'], 'share target');
    // Only files, of the kinds Usugami opens, as the app's share filters: no text or links.
    eq(Object.keys(m.share_target.params), ['files'], 'shares take files only');
    const accept = m.share_target.params.files[0].accept;
    for (const a of ['application/pdf', 'image/jpeg', '.docx', '.pptx', '.xlsx', '.epub']) assert(accept.includes(a), 'share accepts ' + a);
    const handled = Object.values(m.file_handlers[0].accept).flat();
    for (const ext of ['.pdf', '.jpg', '.png', '.heic', '.docx', '.pptx', '.xlsx', '.epub']) assert(handled.includes(ext), 'opens ' + ext);
    // The launcher shortcuts, as the app's (AppShortcuts.kt): Scan, Images, Merge and Compress, with
    // the app's short and long labels, each opening the app at ./?shortcut=<id> (share-inbox.js).
    eq(m.shortcuts.map((x) => [x.short_name, x.name, x.url]), [
      [common.shortcut_scan, common.scan_title, './?shortcut=scan'],
      [common.web_shortcut_images, common.tool_images, './?shortcut=images'],
      [common.shortcut_merge, common.tool_merge, './?shortcut=merge'],
      [common.shortcut_compress, common.tool_compress, './?shortcut=compress'],
    ], 'the launcher shortcuts');
    for (const i of m.shortcuts.flatMap((x) => x.icons ?? [])) eq((await page.request.get(new URL(i.src, href).href)).status(), 200, 'shortcut icon ' + i.src);
    // Turning pages is Reorganize PDF's work, and editing the reader's Annotate: the description says so.
    assert(!/\brotate\b|\bedit\b/i.test(m.description) && /annotate/.test(m.description), 'the description: ' + m.description);
    // The page's icons and colours.
    for (const sel of ['link[rel="icon"][type="image/svg+xml"]', 'link[rel="apple-touch-icon"]', 'meta[name="theme-color"][media*="dark"]']) assert(await page.$(sel), sel);
    const apple = await page.$eval('link[rel="apple-touch-icon"]', (l) => l.href);
    eq(await page.evaluate(async (src) => { const img = new Image(); img.src = src; await img.decode(); return img.naturalWidth; }, apple), 180, 'apple-touch-icon');
    // The service worker's version line, which the deploy workflow replaces.
    const sw = await readFile(join(root, 'site', 'app', 'sw.js'), 'utf8');
    assert(sw.split('\n').includes("const VERSION = 'dev';"), 'VERSION line');
  });
});

/** Waits until the service worker controls the page. */
const swControls = (page) => page.evaluate(async () => {
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  }
});

await test('the service worker registers, serves the app offline, and receives shared files', async () => {
  const pdf = await makePdf(2);
  if (BROWSER === 'firefox') {
    // Playwright's request routing, which the harness uses to stop outside requests, makes Firefox
    // bypass service workers; so Firefox is checked without it.
    const { firefox } = await import('playwright');
    const { startServer } = await import('../tools/serve.mjs');
    const server = await startServer({ prefix: 'usugami-website' });
    const browser = await firefox.launch();
    try {
      const context = await browser.newContext({ serviceWorkers: 'allow' });
      await seedLanguage(context);
      const page = await context.newPage();
      await openApp(page, server.url);
      await swControls(page);
      await page.reload();
      await page.waitForSelector('html[data-ready="true"]');
      await context.setOffline(true);
      await page.reload();
      await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
      eq(await page.$$eval('.home-sections .ui-list-item', (els) => els.length), SHOWN_SECTIONS.flatMap((s) => s.tools).length, 'Home offline in Firefox');
    } finally {
      await browser.close();
      await server.close();
    }
    return;
  }
  await withPage(async (page, url, context) => {
    await openApp(page, url);
    await swControls(page);
    // Opened once more online, so what it uses is kept as it is used.
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await onScreen(page, 'home');
    eq(await page.$$eval('.home-sections .ui-list-item', (els) => els.length), SHOWN_SECTIONS.flatMap((s) => s.tools).length, 'Home offline');
    await page.click('.ui-topbar button[aria-label="Settings"]');
    await onScreen(page, 'settings');
    await context.setOffline(false);
    // Share target: the files are kept and the app picks them up.
    const redirected = await page.evaluate(async (bytes) => {
      const form = new FormData();
      form.append('files', new File([new Uint8Array(bytes)], 'Shared.pdf', { type: 'application/pdf' }));
      const res = await fetch(new URL('share-target', document.baseURI), { method: 'POST', body: form });
      return res.url;
    }, Array.from(pdf));
    assert(/\?share=\d+-/.test(redirected), 'redirected with the share: ' + redirected);
    await page.goto(redirected);
    await onScreen(page, 'choose');
    await page.waitForFunction(() => /2 pages · /.test(document.querySelector('.ui-file-detail')?.textContent ?? ''));
    eq(await page.textContent('.ui-file-name'), 'Shared.pdf', 'shared PDF on Choose a tool');
    eq(await page.evaluate(() => location.search), '', 'address cleaned');
    eq(await page.evaluate(async () => (await (await caches.open('usugami-share')).keys()).length), 0, 'share cache emptied');
    // Offline, only the app's own page is answered with the shell: at another address under
    // app/ its relative files would load nothing (a blank screen).
    await context.setOffline(true);
    const other = await context.newPage();
    const deep = await other.goto(url + 'app/a/b/c').then((r) => r?.status() ?? 0, () => 0);
    assert(deep !== 200 || !(await other.$('#app')), 'no shell at app/a/b/c offline (' + deep + ')');
    await other.close();
    await page.goto(url + 'app/?x=1');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await context.setOffline(false);
  }, { serviceWorkers: 'allow', browser: BROWSER });
});

await test('the service worker: a tool opened online, but never given a PDF, opens one offline', async () => {
  // Firefox bypasses service workers under the harness's request routing.
  if (BROWSER === 'firefox') return;
  const pdf = await makePdf(2);
  await withPage(async (page, url, context) => {
    await openApp(page, url);
    await swControls(page);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await page.evaluate(() => { location.hash = '#/tool/merge'; });
    await page.waitForSelector('.screen[data-tool="merge"]:not([aria-busy]) .ui-empty');
    // What the screen loads ahead is kept once it has arrived.
    // Polled in the page: waitForFunction doesn't wait for an async predicate (a promise is truthy).
    const missing = await page.evaluate(async (files) => {
      const started = Date.now();
      for (;;) {
        const left = [];
        for (const f of files) if (!(await caches.match(new URL(f, document.baseURI), { ignoreVary: true }))) left.push(f);
        if (!left.length || Date.now() - started > 30000) return left;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }, ['vendor/pdfjs/pdf.worker.min.mjs', 'vendor/pdf-lib/pdf-lib.esm.min.js', 'js/engine/page-mark.js', 'js/engine/redact/kinds.js', 'js/engine/flatten/encodings.js']);
    eq(missing, [], 'kept by opening the screen');
    await context.setOffline(true);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.screen[data-tool="merge"] .ui-empty')]);
    await chooser.setFiles({ name: 'Offline.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) });
    await page.waitForFunction(() => document.querySelector('.screen[data-tool="merge"]').innerText.includes('Offline.pdf') || document.querySelector('.ui-snackbar'), null, { timeout: 30000 });
    eq(await page.$$eval('.ui-snackbar-text', (n) => n.map((x) => x.textContent)), [], 'nothing said');
    await context.setOffline(false);
  }, { serviceWorkers: 'allow', browser: BROWSER });
});

await test('what a first visit used before the service worker had taken control is kept once it has, and works offline', async () => {
  if (BROWSER !== 'chromium') return;
  await withPage(async (page, url, context) => {
    // The worker registers late, as on a first visit: the page is used for a while without it.
    await context.addInitScript(() => {
      const register = ServiceWorkerContainer.prototype.register;
      ServiceWorkerContainer.prototype.register = function (...args) {
        return new Promise((resolve, reject) => setTimeout(() => register.apply(this, args).then(resolve, reject), 6000));
      };
    });
    await openApp(page, url);
    await go(page, '/tool/split');
    await onScreen(page, 'tool', 'split');
    await page.waitForSelector('#app .screen[data-tool="split"] .ui-empty');
    eq(await page.evaluate(() => !!navigator.serviceWorker.controller), false, 'Split PDF was opened before the worker controlled the page');
    await swControls(page);
    await waitKept(page, ['js/tools/split/index.js']);
    // The app asks for what was loaded one file after another (main.js's keepWhatLoaded): the
    // connection goes only once the last of them is kept, the tool's style sheets and pdf.js too.
    let missing;
    for (let i = 0; i < 200; i++) {
      missing = await page.evaluate(async () => {
        const scope = new URL('./', document.baseURI).href;
        const out = [];
        for (const e of performance.getEntriesByType('resource')) {
          if (e.name.startsWith(scope) && !/[?#]/.test(e.name) && !(await caches.match(e.name))) out.push(e.name.slice(scope.length));
        }
        return out;
      });
      if (!missing.length) break;
      await page.waitForTimeout(100);
    }
    eq(missing, [], 'all that was loaded is kept');
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await go(page, '/tool/split');
    await page.waitForSelector('#app .screen[data-tool="split"] .ui-empty, #app .screen[data-tool="split"] .shell-problem');
    eq(await page.$eval('#app .screen[data-tool="split"]', (s) => s.querySelector('.shell-problem')?.textContent ?? ''), '', 'Split PDF opens offline');
    await context.setOffline(false);
  }, { serviceWorkers: 'allow', browser: BROWSER });
});

await test('the service worker after a deploy: one version\'s code only, the tools used before fetched again for it', async () => {
  if (BROWSER !== 'chromium') return;
  // Two versions of the site, served by a small server in front of the site's: sw.js's VERSION
  // and a marker in some files differ. (Playwright's routing doesn't see a service worker's own
  // requests, so it can't stand in for them.) Version b's Split PDF also imports a module version
  // a didn't have, and version a still had Rotate PDF, which Reorganize PDF has since taken over,
  // and Edit PDF, which became the reader's Annotate (its module gone from version b).
  let version = 'a';
  const marked = ['js/screens/settings.js', 'js/tools/split/index.js', 'js/core/output.js'];
  const { startServer } = await import('../tools/serve.mjs');
  const { createServer } = await import('node:http');
  const site = await startServer({ prefix: 'usugami-website' });
  const front = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://x').pathname;
      const own = path.endsWith('/app/js/tools/split/new-in-b.js') ? (version === 'b' ? 'export const b = 1;\n' : null)
        : path.endsWith('/app/js/tools/rotate/index.js') ? (version === 'a' ? 'export async function mount() {}\n' : null)
          : path.endsWith('/app/js/tools/edit/index.js') && version === 'b' ? null
            : undefined;
      if (own !== undefined) {
        res.writeHead(own === null ? 404 : 200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' });
        res.end(own ?? '');
        return;
      }
      const upstream = await fetch(new URL(req.url, site.url).href);
      let body = Buffer.from(await upstream.arrayBuffer());
      if (path.endsWith('/app/sw.js')) body = Buffer.from(body.toString('utf8').replace("const VERSION = 'dev';", `const VERSION = '${version}';`));
      else if (marked.some((m) => path.endsWith('/app/' + m))) body = Buffer.from(body.toString('utf8') + `\n// BUILD-${version}\n`);
      if (version === 'b' && path.endsWith('/app/js/tools/split/index.js')) body = Buffer.from(body.toString('utf8') + "import './new-in-b.js';\n");
      const headers = { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-cache' };
      if (upstream.headers.get('location')) headers.location = upstream.headers.get('location');
      res.writeHead(upstream.status, headers);
      res.end(body);
    } catch {
      res.writeHead(502);
      res.end();
    }
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${front.address().port}/usugami-website/`;
  const pw = await import('playwright');
  const browser = await pw.chromium.launch();
  const problems = [];
  try {
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    await seedLanguage(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push('page error: ' + e.message));
    await openApp(page, url);
    await swControls(page);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await go(page, '/settings');
    await onScreen(page, 'settings');
    // Split PDF is opened, as a visitor would; Rotate PDF's code is only fetched (this site's own
    // router already leads its address to Reorganize PDF).
    await go(page, '/tool/split');
    await page.waitForSelector('#app .screen[data-tool="split"] .ui-empty');
    await go(page, '/settings');
    await onScreen(page, 'settings');
    await page.evaluate(() => Promise.all(['js/tools/rotate/index.js', 'js/tools/edit/index.js'].map((p) => fetch(p).then((r) => r.text()))));
    await waitKept(page, ['js/tools/split/index.js', 'locales/en/split.js', 'js/tools/rotate/index.js', 'js/tools/edit/index.js']);
    const before = await page.evaluate(async () => (await caches.keys()).sort());
    assert(before.includes('usugami-shell-a') && before.includes('usugami-code-a'), 'version a kept: ' + before);
    // Version b is published: the next visit installs it.
    version = 'b';
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
    for (let i = 0; ; i++) {
      const keys = await page.evaluate(() => caches.keys());
      if (keys.includes('usugami-shell-b') && keys.includes('usugami-code-b') && !keys.includes('usugami-shell-a') && !keys.includes('usugami-code-a')) break;
      if (i > 150) throw new Error('version b not installed: ' + keys);
      await page.waitForTimeout(200);
    }
    const code = await page.evaluate(async () => (await (await caches.open('usugami-code-b')).keys()).map((r) => new URL(r.url).pathname));
    assert(code.some((p) => p.endsWith('/js/tools/split/index.js')), 'the tool used before is fetched again for b: ' + code.join(', '));
    // What it imports now is kept with it; Rotate PDF's visitor gets Reorganize PDF and all it loads.
    const wanted = ['js/tools/split/new-in-b.js', 'js/tools/reorganize/index.js', 'js/tools/reorganize/reorganize.css',
      'js/tools/merge/merge.css', 'js/tools/merge/page-list.js', 'js/engine/page-choice.js', 'locales/en/reorganize.js',
      // Edit PDF's visitor gets the reader, its Annotate panel and their strings (sw.js's TAKEN_OVER).
      'js/tools/reader/index.js', 'js/tools/reader/reader.css', 'js/tools/edit/panel.js', 'locales/en/reader.js', 'locales/en/edit.js'];
    eq(wanted.filter((p) => !code.some((c) => c.endsWith('/app/' + p))), [], 'kept for b with what it imports');
    const runtimeCode = await page.evaluate(async () => (await (await caches.open('usugami-runtime')).keys()).map((r) => r.url).filter((u) => /\/app\/(js|css|locales)\//.test(u)));
    eq(runtimeCode, [], 'no code in the runtime cache');
    // Offline, every file comes from version b.
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    const markers = await page.evaluate((list) => Promise.all(list.map((p) => fetch(p).then((r) => r.text()).then((t) => t.match(/BUILD-(\w)/)?.[1] ?? null))), marked);
    eq(markers, ['b', 'b', 'b'], 'offline: all of version b');
    // The tools open offline: Split PDF with its new module, Rotate PDF's old address, and Edit
    // PDF's, which leads to the reader in Annotate.
    for (const [path, tool] of [['/tool/split', 'split'], ['/tool/rotate', 'reorganize'], ['/tool/edit', 'reader']]) {
      await go(page, path);
      await onScreen(page, 'tool', tool);
      const screen = `#app .screen[data-tool="${tool}"]`;
      await page.waitForSelector(`${screen} .ui-empty, ${screen} .shell-problem, ${screen} [data-main]`);
      eq(await page.$eval(screen, (s) => s.querySelector('.shell-problem')?.textContent ?? ''), '', `${tool} opens offline`);
      await go(page, '/');
      await onScreen(page, 'home');
    }
    await context.setOffline(false);
  } finally {
    await browser.close();
    front.closeAllConnections?.();
    await new Promise((r) => front.close(r));
    await site.close();
  }
  eq(problems, [], 'no page errors');
});

/**
 * The site behind a small server of the test's own, in a browser of its own, as the test above
 * does: `answer(path, req)` may give a status to fail a request with, 'drop' to cut the
 * connection, 'hang' to keep it open and never answer, or 'slow' to send the headers at once and
 * the body 5 s later with `// late` at its end; `stamp()` is the VERSION sw.js is served with;
 * `cache` the Cache-Control of every answer. `asked` counts the requests for each path under app/.
 */
async function withFront({ answer = () => null, stamp = () => 'dev', cache = 'no-cache' }, fn) {
  const { startServer } = await import('../tools/serve.mjs');
  const { createServer } = await import('node:http');
  const site = await startServer({ prefix: 'usugami-website' });
  const asked = new Map();
  const front = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://x').pathname;
      const inApp = path.split('/app/')[1];
      if (inApp !== undefined) asked.set(inApp, (asked.get(inApp) ?? 0) + 1);
      const failing = answer(path, req);
      if (failing === 'drop') {
        req.socket.destroy();
        return;
      }
      if (failing === 'hang') return;
      if (failing === 'slow') {
        const upstream = await fetch(new URL(req.url, site.url).href);
        const body = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' });
        res.write(body.subarray(0, 100));
        setTimeout(() => res.end(Buffer.concat([body.subarray(100), Buffer.from('\n// late\n')])), 5000);
        return;
      }
      if (failing) {
        res.writeHead(failing, { 'cache-control': 'no-store' });
        res.end();
        return;
      }
      const upstream = await fetch(new URL(req.url, site.url).href, { redirect: 'manual' });
      let body = Buffer.from(await upstream.arrayBuffer());
      if (path.endsWith('/app/sw.js')) body = Buffer.from(body.toString('utf8').replace("const VERSION = 'dev';", `const VERSION = '${stamp()}';`));
      const headers = { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': path.endsWith('/app/sw.js') ? 'no-cache' : cache };
      if (upstream.headers.get('location')) headers.location = upstream.headers.get('location');
      res.writeHead(upstream.status, headers);
      res.end(body);
    } catch {
      res.writeHead(502);
      res.end();
    }
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${front.address().port}/usugami-website/`;
  const pw = await import('playwright');
  const browser = await pw.chromium.launch();
  const problems = [];
  try {
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    await seedLanguage(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push('page error: ' + e.message));
    await fn({ page, context, url, asked, port: front.address().port });
  } finally {
    await browser.close();
    front.closeAllConnections?.();
    await new Promise((r) => front.close(r));
    await site.close();
  }
  eq(problems, [], 'no page errors');
}

/** Asks the browser to look for a new service worker, and waits until its install has ended either way. */
async function updateWorker(page) {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update().catch(() => {});
    for (let i = 0; registration.installing && i < 300; i++) await new Promise((r) => setTimeout(r, 100));
  });
}

await test('a deploy that arrives while the connection or the server fails: the version kept stays whole and opens offline, and the next visit installs the new one', async () => {
  if (BROWSER !== 'chromium') return;
  // What fails once version b is published: every file but sw.js (the connection drops), every
  // file answered 503 (the server fails), or one file of the shell alone.
  const ways = {
    drop: (path) => (path.endsWith('/app/sw.js') ? null : 'drop'),
    503: (path) => (path.endsWith('/app/sw.js') ? null : 503),
    one: (path) => (path.endsWith('/app/js/core/ui.js') ? 503 : null),
  };
  for (const [way, failing] of Object.entries(ways)) {
    let version = 'a';
    let broken = false;
    await withFront({ stamp: () => version, answer: (path) => (broken ? failing(path) : null) }, async ({ page, context, url }) => {
      await openApp(page, url);
      await swControls(page);
      await page.reload();
      await page.waitForSelector('html[data-ready="true"]');
      // A tool used before, kept for version a.
      await go(page, '/tool/split');
      await page.waitForSelector('#app .screen[data-tool="split"] .ui-empty');
      await go(page, '/');
      await onScreen(page, 'home');
      await waitKept(page, ['js/tools/split/index.js', 'locales/en/split.js']);
      const kept = (name) => page.evaluate(async (n) => ((await caches.has(n)) ? (await (await caches.open(n)).keys()).length : -1), name);
      // Its screen loads Split's engine meanwhile (tools/split/frame.js), whose modules are kept as
      // they arrive: counted once all have arrived and the count has stopped growing. A module
      // arriving later, while only one file of version b fails, was kept for version a after the
      // count, and the copy seemed to have changed.
      await page.evaluate((src) => import(src), new URL('app/js/engine/organize.js', url).href);
      let codeA = await kept('usugami-code-a');
      for (let same = 0; same < 5; same++) {
        await page.waitForTimeout(100);
        const now = await kept('usugami-code-a');
        if (now !== codeA) same = -1;
        codeA = now;
      }
      const shellA = await kept('usugami-shell-a');
      assert(shellA > 40 && codeA > 0, `${way}: version a kept (${shellA} and ${codeA} files)`);
      // Version b is published, and can't be fetched whole.
      version = 'b';
      broken = true;
      await updateWorker(page);
      eq([await kept('usugami-shell-a'), await kept('usugami-code-a')], [shellA, codeA], `${way}: version a's copy is still whole after the update that failed`);
      // Offline, the app opens as before, and so does the tool used before.
      await context.setOffline(true);
      await page.reload();
      await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
      eq(await page.$$eval('.home-sections .ui-list-item', (els) => els.length), SHOWN_SECTIONS.flatMap((s) => s.tools).length, `${way}: Home offline after the update that failed`);
      await go(page, '/tool/split');
      await page.waitForSelector('#app .screen[data-tool="split"] .ui-empty, #app .screen[data-tool="split"] .shell-problem');
      eq(await page.$eval('#app .screen[data-tool="split"]', (s) => s.querySelector('.shell-problem')?.textContent ?? ''), '', `${way}: Split PDF opens offline after the update that failed`);
      await go(page, '/');
      await onScreen(page, 'home');
      await context.setOffline(false);
      // The connection is back: the next look for an update installs version b, whole.
      broken = false;
      await updateWorker(page);
      for (let i = 0; ; i++) {
        const keys = await page.evaluate(() => caches.keys());
        if (keys.includes('usugami-shell-b') && !keys.includes('usugami-shell-a') && !keys.includes('usugami-code-a')) break;
        if (i > 150) throw new Error(`${way}: version b not installed once the connection is back: ${keys}`);
        await page.waitForTimeout(200);
      }
      assert(await kept('usugami-shell-b') >= shellA, `${way}: version b's shell is whole`);
      const codeB = await page.evaluate(async () => (await (await caches.open('usugami-code-b')).keys()).map((r) => new URL(r.url).pathname));
      assert(codeB.some((path) => path.endsWith('/js/tools/split/index.js')), `${way}: the tool used before is kept for b: ${codeB.join(', ')}`);
    });
  }
});

await test('online, the service worker asks the server for code rather than the browser\'s HTTP cache, which the host lets answer for ten minutes', async () => {
  if (BROWSER !== 'chromium') return;
  await withFront({ cache: 'max-age=600' }, async ({ page, url, asked }) => {
    await openApp(page, url);
    await swControls(page);
    // The page has loaded every file once, so the HTTP cache holds each for ten minutes more. The
    // next visit, with the worker in charge, still asks the server for each.
    const files = ['js/core/ui.js', 'js/main.js', 'css/app.css'];
    await page.goto('about:blank');
    for (const path of files) asked.set(path, 0);
    await openApp(page, url);
    eq(files.map((path) => asked.get(path)), [1, 1, 1], 'the visit asks the server once for each file');
    // Data that is the same for every version is left to the HTTP cache.
    const font = 'fonts/NotoSans-Regular.ttf';
    await page.evaluate((path) => fetch(path).then((r) => r.arrayBuffer()), font);
    await page.evaluate((path) => fetch(path).then((r) => r.arrayBuffer()), font);
    eq(asked.get(font), 1, 'a font is asked for once');
  });
});

await test('a connection that is up but gives nothing: a file with a copy kept gets it after a few seconds and the app opens; a slow answer that has begun is not cut', async () => {
  if (BROWSER !== 'chromium') return;
  let hangs = () => false;
  let slow = () => false;
  await withFront({ answer: (path) => (hangs(path) ? 'hang' : slow(path) ? 'slow' : null) }, async ({ page, url }) => {
    await openApp(page, url);
    await swControls(page);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    const used = ['js/tools/split/index.js', 'fonts/NotoSans-Regular.ttf'];
    const timed = (list) => page.evaluate(async (paths) => {
      const start = performance.now();
      // No answer in 15 s counts as none (the page would wait for ever).
      const got = await Promise.all(paths.map((p) => Promise.race([fetch(p).then((r) => r.text()).catch((e) => 'ERR ' + e.message),
        new Promise((resolve) => setTimeout(() => resolve('NO ANSWER'), 15000))])));
      return { ms: performance.now() - start, got };
    }, list);
    await go(page, '/tool/split');
    await page.waitForSelector('#app .screen[data-tool="split"] .ui-empty');
    await go(page, '/');
    await onScreen(page, 'home');
    const online = (await timed(used)).got;
    await waitKept(page, [...used, 'locales/en/split.js']);
    // Headers at once and the rest of the body 5 s later: the network's answer, whole.
    slow = (path) => path.endsWith('/app/js/core/names.js');
    const late = await timed(['js/core/names.js']);
    assert(late.ms >= 4500 && late.got[0].endsWith('\n// late\n'), `a slow answer is waited for, not cut (${Math.round(late.ms)} ms)`);
    // A tool's module and a font (code and data) whose requests get no answer: their copies.
    hangs = (path) => used.some((p) => path.endsWith('/app/' + p));
    const kept = await timed(used);
    assert(kept.ms > 3000 && kept.ms < 8000, `copies after the wait (${Math.round(kept.ms)} ms)`);
    eq(kept.got.map((t) => t.length), online.map((t) => t.length), 'the copies of the tool and the font');
    // Nothing answers any more: the app opens from its copy, in one wait (not one a level of
    // imports), and its other files come from the copies at once.
    hangs = () => true;
    const start = Date.now();
    await page.goto(url + 'app/', { timeout: 20000 });
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    const opened = Date.now() - start;
    log(`slow answer ${Math.round(late.ms)} ms, copies ${Math.round(kept.ms)} ms, the app opened in ${opened} ms`);
    assert(opened < 7000, `the app opens in ${opened} ms`);
    eq(await page.$$eval('.home-sections .ui-list-item', (els) => els.length), SHOWN_SECTIONS.flatMap((s) => s.tools).length, 'Home');
    const after = await timed(used);
    assert(after.ms < 2000, `files with copies at once on the page opened from the copy (${Math.round(after.ms)} ms)`);
    await go(page, '/tool/split');
    await page.waitForSelector('#app .screen[data-tool="split"] .ui-empty, #app .screen[data-tool="split"] .shell-problem');
    eq(await page.$eval('#app .screen[data-tool="split"]', (s) => s.querySelector('.shell-problem')?.textContent ?? ''), '', 'Split PDF opens');
    // The connection is back, though the requests the copies answered for are still unanswered
    // there: the next page asks the network again at once (they were cancelled, not left to hold
    // up the same address for the browser's own timeout).
    hangs = () => false;
    slow = () => false;
    const again = Date.now();
    await page.goto(url + 'app/', { timeout: 20000 });
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    const reopened = Date.now() - again;
    assert(reopened < 2500, `the next page asks the network again, and is not held up by a request left hanging (${reopened} ms)`);
  });
});

await test('the share target takes nothing from a form on another site', async () => {
  if (BROWSER !== 'chromium') return;
  const { createServer } = await import('node:http');
  const pdf = await makePdf(1);
  let target = '';
  // Another site (another host name is another origin): its page posts a file to the share target
  // by itself, as a visitor following a link to it would have it do.
  const other = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Other site</title>
<form method="post" enctype="multipart/form-data" action="${target}"><input type="file" name="files"></form>
<script>
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array(${JSON.stringify(Array.from(pdf))})], 'From another site.pdf', { type: 'application/pdf' }));
  document.querySelector('input').files = data.files;
  document.querySelector('form').submit();
</script>`);
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  try {
    await withFront({}, async ({ page, url }) => {
      target = url + 'app/share-target';
      await openApp(page, url);
      await swControls(page);
      await page.goto(`http://localhost:${other.address().port}/`);
      await page.waitForURL((u) => u.href.startsWith(url + 'app/'), { timeout: 20000 });
      await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
      await onScreen(page, 'home');
      eq(await page.evaluate(() => location.search), '', 'no share in the address');
      eq(await page.evaluate(async () => ((await caches.has('usugami-share')) ? (await (await caches.open('usugami-share')).keys()).length : 0)), 0, 'nothing of it is kept');
      // The same form on the app's own site is taken, as a share from the system is.
      await page.evaluate(async (bytes) => {
        const form = new FormData();
        form.append('files', new File([new Uint8Array(bytes)], 'Shared.pdf', { type: 'application/pdf' }));
        const answer = await fetch(new URL('share-target', document.baseURI), { method: 'POST', body: form });
        location.href = answer.url;
      }, Array.from(pdf));
      await onScreen(page, 'choose');
      await page.waitForFunction(() => document.querySelector('.ui-file-name')?.textContent === 'Shared.pdf');
    });
  } finally {
    other.closeAllConnections?.();
    await new Promise((r) => other.close(r));
  }
});

await test('an address with a % that is no percent-escape leads Home, at start and while the app is open', async () => {
  await withPage(async (page, url) => {
    for (const hash of ['#/tool/split%', '#/%E0%A4%A', '#/settings%zz']) {
      await openApp(page, url, hash);
      await onScreen(page, 'home');
      eq(await hashOf(page), '#/', `${hash} leads Home`);
      await page.goto('about:blank');
    }
    // A query that can't be decoded doesn't keep a tool from opening.
    await openApp(page, url, '#/tool/merge?x=%');
    await onScreen(page, 'tool', 'merge');
    // Typed into the address bar while a screen shows.
    await go(page, '/settings');
    await onScreen(page, 'settings');
    await page.evaluate(() => { location.hash = '#/tool/split%'; });
    await onScreen(page, 'home');
    eq(await page.evaluate(async () => (await import('./js/core/router.js')).hashPath('#/settings/about')), '/settings/about', 'an address is decoded as before');
    eq(await page.evaluate(async () => (await import('./js/core/router.js')).hashPath('#/a%20b')), '/a b', 'percent-escapes are decoded');
    eq(await page.evaluate(async () => (await import('./js/core/router.js')).hashPath('')), '/', 'no address is Home\'s');
  }, { viewport: PHONE, browser: BROWSER });
});

await test('Recent files go on being listed after the browser closes their database (the site\'s data cleared while the app is open)', async () => {
  if (BROWSER !== 'chromium') return;
  await withPage(async (page, url, context) => {
    await openApp(page, url);
    await addRecent(page, 'First.pdf', 1500);
    const names = () => page.evaluate(async () => (await (await import('./js/core/recent.js')).listRecent()).map((f) => f.name));
    eq(await names(), ['First.pdf'], 'listed');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'indexeddb' });
    await cdp.detach();
    await addRecent(page, 'Second.pdf', 2500);
    await addRecent(page, 'Third.pdf', 3500);
    eq(await names(), ['Third.pdf', 'Second.pdf'], 'files saved after the data was cleared are listed, without a reload');
  }, { viewport: PHONE });
});

await test('a screen words its own discard question, for Back and leaving; a new language keeps unsaved work', async () => {
  await withPage(async (page, url) => {
    await fakeTools(page);
    const setLanguage = (code) => page.evaluate(async (c) => (await import('./js/core/i18n.js')).setLanguage(c), code);
    const go = (path) => page.evaluate(async (p) => (await import('./js/core/router.js')).navigate(p), path);
    await openApp(page, url);
    await go('/tool/split');
    await onScreen(page, 'tool', 'split');
    // The screen's own question, with its own buttons.
    await page.evaluate(() => {
      window.__toolState.unsaved = true;
      window.__toolState.question = { title: 'Discard these pages?', message: 'They are not saved yet.', confirm: 'Throw away', dismiss: 'Hold on' };
    });
    const asked = async () => {
      await page.waitForSelector('dialog[open] .ui-dialog-title');
      const q = await page.evaluate(() => [
        document.querySelector('dialog[open] .ui-dialog-title').textContent,
        document.querySelector('dialog[open] .ui-dialog-body')?.textContent,
        Array.from(document.querySelectorAll('dialog[open] button'), (b) => b.textContent.trim()).sort(),
      ]);
      await page.click('dialog[open] button:has-text("Hold on")');
      await page.waitForSelector('dialog[open]', { state: 'detached' });
      return q;
    };
    const expected = ['Discard these pages?', 'They are not saved yet.', ['Hold on', 'Throw away']];
    await page.click('.fake-back');
    eq(await asked(), expected, 'leaving asks the screen\'s question');
    await page.goBack();
    eq(await asked(), expected, 'the browser\'s Back asks it too');
    eq(await hashOf(page), '#/tool/split', 'kept');
    // Without one, the generic question.
    await page.evaluate(() => { window.__toolState.question = null; });
    await page.click('.fake-back');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await page.textContent('dialog[open] .ui-dialog-title'), common.tool_discard_title, 'generic question');
    await page.click('dialog[open] button:has-text("Keep")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    // A new language while there is unsaved work: the screen isn't drawn again (its work stays).
    await setLanguage('fr');
    eq(await page.evaluate(() => [document.documentElement.lang, window.__tool.mounted, window.__unmounts ?? 0]), ['fr', 1, 0], 'not mounted again with unsaved work');
    assert(await page.isVisible('#app .screen[data-tool="split"]'), 'still showing');
    // Without unsaved work, it is drawn again in the new language.
    await page.evaluate(() => { window.__toolState.unsaved = false; });
    await setLanguage('en');
    await page.waitForFunction(() => window.__tool.mounted === 2);
    await onScreen(page, 'tool', 'split');
    // A tool handed files isn't drawn again either (that would lose them).
    await page.evaluate(async () => {
      const { navigate } = await import('./js/core/router.js');
      await navigate('/tool/scan', { files: [{ name: 'a.jpg', type: 'image/jpeg', size: 1, lastModified: 0, bytes: new Uint8Array([1]) }] });
    });
    await onScreen(page, 'tool', 'scan');
    const unmounts = await page.evaluate(() => window.__unmounts ?? 0);
    await setLanguage('fr');
    eq(await page.evaluate(() => [window.__tool.id, window.__tool.files, window.__unmounts ?? 0]), ['scan', ['a.jpg'], unmounts], 'files kept');
    // The next screen shows in the new language.
    await go('/');
    await onScreen(page, 'home');
    eq(await page.textContent('.home-subtitle'), commonFr.web_home_subtitle, 'Home in the new language');
    // Discarding with the screen's question leaves.
    await go('/tool/split');
    await onScreen(page, 'tool', 'split');
    await page.evaluate(() => {
      window.__toolState.unsaved = true;
      window.__toolState.question = { title: 'Discard these images?', message: 'Gone.', confirm: 'Throw away', dismiss: 'Hold on' };
    });
    await page.click('.fake-back');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    await page.click('dialog[open] button:has-text("Throw away")');
    await onScreen(page, 'home');
  }, { browser: BROWSER });
});

await test('Home: Take photo goes through the photo flow, Upload images through the crop screens; the picker opens within the tap', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await withPage(async (page, url) => {
    await fakeTools(page);
    // Records each file picker opened, and whether it was opened during the tap itself.
    await page.addInitScript(() => {
      const click = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function () {
        if (this.type === 'file') (window.__pickers ??= []).push({ inTap: window.event?.type === 'click', capture: this.getAttribute('capture'), multiple: this.multiple });
        return click.call(this);
      };
    });
    await openApp(page, url);
    const [photo] = await Promise.all([page.waitForEvent('filechooser'), page.click('.scan-card button:has-text("Take photo")')]);
    await photo.setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
    await onScreen(page, 'tool', 'scan');
    eq(await page.evaluate(() => [window.__tool.files, window.__tool.params]), [['photo.png'], { start: 'scan', camera: '1' }], 'the photo flow');
    await page.click('.fake-back');
    await onScreen(page, 'home');
    const [upload] = await Promise.all([page.waitForEvent('filechooser'), page.click('.scan-card button:has-text("Upload images")')]);
    await upload.setFiles([{ name: 'a.png', mimeType: 'image/png', buffer: png }, { name: 'b.png', mimeType: 'image/png', buffer: png }]);
    await onScreen(page, 'tool', 'scan');
    eq(await page.evaluate(() => [window.__tool.files, window.__tool.params]), [['a.png', 'b.png'], { start: 'scan' }], 'the crop screens');
    eq(await page.evaluate(() => window.__pickers), [
      { inTap: true, capture: 'environment', multiple: false },
      { inTap: true, capture: null, multiple: true },
    ], 'pickers opened within the tap');
  }, { browser: BROWSER });
});

await test('images shared while Scan document or Images to PDF shows join it, with no question', async () => {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
  await withPage(async (page, url) => {
    await fakeTools(page);
    await page.addInitScript(() => { window.__fakeReceives = true; });
    await openApp(page, url);
    const receive = (name) => page.evaluate(async ([n, bytes]) => {
      const { receiveFiles } = await import('./js/core/share-inbox.js');
      await receiveFiles([new File([new Uint8Array(bytes)], n, { type: 'image/png' })]);
    }, [name, png]);
    for (const id of ['scan', 'images']) {
      await page.evaluate(async (tool) => {
        const { navigate } = await import('./js/core/router.js');
        await navigate('/tool/' + tool, { files: [{ name: 'first.png', type: 'image/png', size: 1, lastModified: 0, bytes: new Uint8Array([1]) }] });
      }, id);
      await onScreen(page, 'tool', id);
      await page.evaluate(() => { window.__toolState.unsaved = true; window.__received = []; });
      const mounted = await page.evaluate(() => window.__tool.mounted);
      await receive(id + '.png');
      eq(await page.evaluate(() => [window.__received, window.__tool.mounted, !!document.querySelector('dialog[open]')]), [[id + '.png'], mounted, false], id + ' took them');
      assert(await page.isVisible(`#app .screen[data-tool="${id}"]`), 'still on ' + id);
      await page.evaluate(() => { window.__toolState.unsaved = false; });
    }
  }, { browser: BROWSER });
});

await test('lib wrappers: pdf.js takes more options and is freed by its loading task; Tesseract takes errorHandler and config', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([300, 400]).drawText('Hi', { x: 40, y: 300, size: 20, font });
  const pdf = Array.from(await doc.save());
  await withPage(async (page, url) => {
    await openApp(page, url);
    const fonts = await page.evaluate(async (bytes) => {
      const { openPdfJs } = await import('./js/lib/pdfjs.js');
      const input = new Uint8Array(bytes);
      const out = [];
      for (const more of [{}, { fontExtraProperties: true, data: new Uint8Array([1, 2, 3]) }]) {
        const d = await openPdfJs(input, more);
        const p = await d.getPage(1);
        const name = Object.keys((await p.getTextContent()).styles)[0];
        await p.getOperatorList();
        // fontExtraProperties keeps a font's details (its name, widths...) for the page. The font
        // can arrive a moment after the operator list (Firefox): commonObjs calls back once it has.
        const fontObj = await new Promise((resolve) => p.commonObjs.get(name, resolve));
        out.push({ pages: d.numPages, extra: 'widths' in fontObj, destroy: typeof d.destroy, kept: input.length === bytes.length });
        await d.loadingTask.destroy();
        out.at(-1).destroyed = d.loadingTask.destroyed;
      }
      return out;
    }, pdf);
    eq(fonts, [
      { pages: 1, extra: false, destroy: 'undefined', kept: true, destroyed: true },
      { pages: 1, extra: true, destroy: 'undefined', kept: true, destroyed: true },
    ], 'options passed through; its own copy of the bytes always; loadingTask.destroy()');
    const ocr = await page.evaluate(async () => {
      const { createOcrWorker } = await import('./js/lib/tesseract.js');
      const errors = [];
      const worker = await createOcrWorker('en', { errorHandler: (e) => errors.push(String(e)), config: { tessedit_char_whitelist: '0123456789' } });
      const c = document.createElement('canvas');
      c.width = 800;
      c.height = 200;
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, 800, 200);
      g.fillStyle = '#000';
      g.font = '48px sans-serif';
      g.fillText('PAGE 2019', 40, 120);
      const text = (await worker.recognize(c)).data.text;
      let rejected = null;
      try {
        await worker.recognize(new Uint8Array([1, 2, 3, 4, 5]));
      } catch (e) {
        rejected = String(e);
      }
      await new Promise((r) => setTimeout(r, 200));
      await worker.terminate();
      return { text, rejected, errors };
    });
    // The config holds from the start: only digits are read.
    assert(/2019/.test(ocr.text) && !/[A-Za-z]/.test(ocr.text), 'config: digits only: ' + JSON.stringify(ocr.text));
    // A failed job rejects its promise and goes to errorHandler, not to an uncaught error (which
    // would fail this test as a page error).
    assert(ocr.rejected && ocr.errors.length === 1 && ocr.errors[0] === ocr.rejected, 'errorHandler: ' + JSON.stringify(ocr));
  }, {
    browser: BROWSER,
    // What Tesseract's image reader (Leptonica) logs about the bytes that aren't an image.
    allowConsole: [/findFileFormatStream|pixReadStream|pixRead|Image file \/input cannot be read/],
  });
});

await test('About and Open-source licenses: notices and source code linked; every vendored package, the fonts and the icons listed', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url, '#/settings/about');
    await onScreen(page, 'about');
    const about = await page.$$eval('#app a[href]', (els) => els.map((a) => a.href));
    for (const href of ['https://github.com/Nath-Goa/usugami-website', 'https://github.com/Nath-Goa/usugami-website/blob/main/THIRD_PARTY_NOTICES.md']) assert(about.includes(href), 'About links ' + href);
    await page.click('.ui-list-main:has-text("Open-source licenses")');
    await onScreen(page, 'licenses');
    const links = await page.$$eval('#app a[href]', (els) => els.map((a) => [a.href, a.target]));
    for (const href of ['https://github.com/Nath-Goa/usugami-website', 'https://github.com/Nath-Goa/usugami-website/blob/main/THIRD_PARTY_NOTICES.md']) {
      assert(links.some(([h, target]) => h === href && target === '_blank'), 'licenses link ' + href);
    }
    const covered = await page.evaluate(async () => {
      const { THIRD_PARTY, packagesOf } = await import('./js/screens/licenses.js');
      const versions = await (await fetch('vendor/VERSIONS.json')).json();
      return {
        missing: Object.keys(versions).filter((name) => !THIRD_PARTY.some((p) => packagesOf(p).includes(name))),
        licenses: THIRD_PARTY.map((p) => p.license).join(' | '),
      };
    });
    eq(covered.missing, [], 'every package in vendor/VERSIONS.json is listed');
    assert(covered.licenses.includes('SIL Open Font License 1.1') && covered.licenses.includes('Apache License 2.0'), 'fonts (OFL) and icons (Apache-2.0)');
    const text = await page.textContent('.licenses-list');
    assert(text.includes('Material Icons 0.14.15') || /Material Icons\s*\d/.test(text), 'icons with their version: ' + text.slice(-400));
    assert(text.includes('based in part on the work of the Independent JPEG Group'), 'the IJG notice');
    // Every license text is served with the site as text the browser shows (not a download),
    // and links to other sites don't tell them where the visitor came from.
    const texts = await page.evaluate(async () => {
      const { THIRD_PARTY } = await import('./js/screens/licenses.js');
      return Promise.all(THIRD_PARTY.map(async (p) => {
        const res = await fetch(new URL(p.text, document.baseURI));
        return [p.name, res.status, res.headers.get('content-type') ?? ''];
      }));
    });
    eq(texts.filter(([, status, type]) => status !== 200 || !/^text\//.test(type)), [], 'license texts served as text');
    eq(await page.$$eval('#app a[target="_blank"]', (els) => els.filter((a) => !/\bnoreferrer\b/.test(a.rel)).map((a) => a.href)), [], 'new-tab links with noreferrer');
  }, { browser: BROWSER });
});

await test('the license texts open offline once Open-source licenses has been opened', async () => {
  if (BROWSER !== 'chromium') return;
  await withPage(async (page, url, context) => {
    await openApp(page, url);
    await swControls(page);
    await go(page, '/settings/about/licenses');
    await onScreen(page, 'licenses');
    const texts = await page.evaluate(async () => [...new Set((await import('./js/screens/licenses.js')).THIRD_PARTY.map((p) => p.text))]);
    assert(texts.length >= 10 && texts.includes('fonts/OFL.txt'), 'the license texts: ' + texts);
    await waitKept(page, texts);
    await context.setOffline(true);
    // Each opens in a tab of its own, as its link does.
    const opened = [];
    for (const text of texts) {
      const tab = await context.newPage();
      const response = await tab.goto(url + 'app/' + text).catch(() => null);
      opened.push([text, response?.status() ?? 0, (await tab.textContent('body').catch(() => '') ?? '').length > 500]);
      await tab.close();
    }
    eq(opened.filter(([, status, shown]) => status !== 200 || !shown), [], 'license texts offline');
    await context.setOffline(false);
  }, { serviceWorkers: 'allow', browser: BROWSER });
});

/** Waits until the caches of what is kept on first use (code, and data) hold every one of `paths` (relative to app/). */
async function waitKept(page, paths) {
  for (let i = 0; i < 100; i++) {
    const missing = await page.evaluate(async (list) => {
      const urls = new Set();
      for (const name of await caches.keys()) {
        if (name !== 'usugami-runtime' && !name.startsWith('usugami-code-')) continue;
        for (const r of await (await caches.open(name)).keys()) urls.add(r.url);
      }
      return list.filter((p) => !urls.has(new URL(p, document.baseURI).href));
    }, paths);
    if (!missing.length) return;
    if (i === 99) throw new Error('not kept: ' + missing.join(', '));
    await page.waitForTimeout(100);
  }
}

/** Reads a line of text with text recognition, as Images to PDF does; 'ERR <key>' when it can't. */
const readText = (page) => page.evaluate(async () => {
  const { createRecognizer } = await import('./js/engine/ocr.js');
  const c = document.createElement('canvas');
  c.width = 800;
  c.height = 200;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 800, 200);
  g.fillStyle = '#000';
  g.font = '48px sans-serif';
  g.fillText('Hello offline world', 40, 120);
  try {
    const recognizer = await createRecognizer('en');
    try {
      return (await recognizer.recognize(c)).text.trim();
    } finally {
      recognizer.terminate();
    }
  } catch (e) {
    return 'ERR ' + (e.key ?? e.message);
  }
});

/** Files fetched on first use (fonts, a tool, a library), with their sizes or what went wrong. */
const FIRST_USE = ['fonts/NotoSans-Regular.ttf', 'fonts/NotoSansDevanagari-Regular.ttf', 'js/tools/split/index.js', 'vendor/pdfjs/pdf.min.mjs'];
const fetchAll = (page, paths) => page.evaluate((list) => Promise.all(list.map((p) => fetch(p).then(
  (r) => (r.ok ? r.arrayBuffer().then((b) => b.byteLength) : 'HTTP ' + r.status),
  (e) => 'ERR ' + e.message))), paths);

/**
 * Text recognition, fonts, a tool module and a library used once online work offline afterwards:
 * the service worker keeps them as they are first fetched, not when it installs. `goOffline()`
 * cuts the page off from the site.
 */
async function firstUseOffline(page, appUrl, goOffline) {
  await openApp(page, appUrl);
  await swControls(page);
  const shell = await page.evaluate(async () => {
    const name = (await caches.keys()).find((n) => n.startsWith('usugami-shell-'));
    return (await (await caches.open(name)).keys()).map((r) => r.url);
  });
  assert(!shell.some((u) => /\/(vendor\/tesseract|fonts|js\/tools)\//.test(u)), 'not kept at install: ' + shell.filter((u) => /tesseract|fonts|tools/.test(u)).join(', '));
  eq(await readText(page), 'Hello offline world', 'read online');
  const sizes = await fetchAll(page, FIRST_USE);
  assert(sizes.every((s) => typeof s === 'number'), 'fetched online: ' + sizes);
  const ocrFiles = await page.evaluate(async () => {
    const { filesFor } = await import('./js/engine/ocr/loader.js');
    return (await filesFor('en')).map((f) => f.url);
  });
  await waitKept(page, [...FIRST_USE, ...ocrFiles]);
  const kept = await page.evaluate(async () => (await (await caches.open('usugami-runtime')).keys()).map((r) => r.url));
  assert(!kept.some((u) => u.includes('fra.traineddata')), 'only what was used is kept');
  await goOffline();
  await page.reload();
  await page.waitForSelector('html[data-ready="true"]', { timeout: 30000 });
  eq(await readText(page), 'Hello offline world', 'read offline');
  eq(await fetchAll(page, FIRST_USE), sizes, 'fonts, the tool and the library offline');
}

await test('the service worker keeps what is fetched on first use: text recognition, fonts and tools work offline afterwards', async () => {
  if (BROWSER === 'chromium') {
    await withPage(async (page, url, context) => {
      await firstUseOffline(page, url, () => context.setOffline(true));
    }, { serviceWorkers: 'allow', browser: BROWSER });
    // Opened once and then offline: everything the app loads at start was kept when the worker
    // installed (or as it was used), so it starts offline the very next time.
    await withPage(async (page, url, context) => {
      await openApp(page, url);
      await swControls(page);
      const loaded = await page.evaluate(() => [location.href, ...performance.getEntriesByType('resource').map((e) => e.name)]
        .filter((u) => u.startsWith(location.origin + '/')).map((u) => u.split('#')[0]));
      const kept = await page.evaluate(async () => {
        const urls = [];
        for (const name of await caches.keys()) urls.push(...(await (await caches.open(name)).keys()).map((r) => r.url));
        return urls;
      });
      eq([...new Set(loaded)].filter((u) => !kept.includes(u) && !kept.includes(u.replace(/index\.html$/, ''))), [], 'loaded at start but not kept');
      await context.setOffline(true);
      await page.reload();
      await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
      eq(await page.$$eval('.home-sections .ui-list-item', (els) => els.length), SHOWN_SECTIONS.flatMap((s) => s.tools).length, 'Home offline after one visit');
    }, { serviceWorkers: 'allow', browser: BROWSER });
    return;
  }
  // Firefox and WebKit: Playwright's request routing (which the harness uses) bypasses service
  // workers in Firefox, and its offline switch doesn't reach them, so the site's server is stopped
  // instead: nothing can come from it any more.
  const pw = await import('playwright');
  const { startServer } = await import('../tools/serve.mjs');
  const server = await startServer({ prefix: 'usugami-website' });
  const browser = await pw[BROWSER].launch();
  const problems = [];
  try {
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    await seedLanguage(context);
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push('page error: ' + e.message));
    await firstUseOffline(page, server.url, () => new Promise((done) => {
      server.server.close(done);
      server.server.closeAllConnections();
    }));
  } finally {
    await browser.close();
    server.server.closeAllConnections();
    server.server.close();
  }
  eq(problems, [], 'no page errors');
});

await test('Back closes an open dialog or menu first, and answers the discard question as Keep; titles and landmarks', async () => {
  await withPage(async (page, url) => {
    await fakeTools(page);
    await openApp(page, url);
    eq(await page.title(), 'Usugami: free PDF tools in your browser', 'Home: the tab names Usugami and what it is');
    eq(await page.title(), await page.evaluate(() => fetch('index.html').then((r) => r.text()).then((h) => new DOMParser().parseFromString(h, 'text/html').title)), 'Home: the same title as index.html\'s <title>');
    // Settings: Back while Appearance is open closes it, and Settings stays.
    await go(page, '/settings');
    await onScreen(page, 'settings');
    eq(await page.title(), 'Settings – Usugami', 'the tab names the screen');
    await page.click('.settings-list :text("Appearance")');
    await page.waitForSelector('dialog[open] .choice-list');
    // The choices aren't read as the dialog's description.
    eq(await page.$eval('dialog[open]', (d) => d.getAttribute('aria-describedby')), null, 'no aria-describedby over the choices');
    await page.goBack();
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await onScreen(page, 'settings');
    eq(await hashOf(page), '#/settings', 'Back closed the dialog only');
    await page.goBack();
    await onScreen(page, 'home');
    // Recent files: Back while a row's menu is open closes it; the screen works on.
    await addRecent(page, 'Menu.pdf', 100);
    await go(page, '/recent');
    await onScreen(page, 'recent');
    // Every shell screen has one main landmark, where the skip link leads.
    eq(await page.$$eval('#app main, #app [role="main"]', (els) => els.map((e) => e.id)), ['content'], 'one main landmark, id content');
    await page.focus('.skip-link');
    await page.keyboard.press('Enter');
    assert(await page.evaluate(() => !!document.activeElement.closest('main, [role="main"]')), 'the skip link puts the focus in the main content');
    await page.click('.recent-row .recent-menu');
    await page.waitForSelector('.ui-menu');
    await page.goBack();
    await page.waitForSelector('.ui-menu', { state: 'detached' });
    eq([await hashOf(page), await page.$('.ui-menu-scrim')], ['#/recent', null], 'Back closed the menu and its scrim');
    await page.click('.ui-topbar button:has-text("Clear list")');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    await page.goBack();
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    eq(await hashOf(page), '#/recent', 'Clear list still works; Back closed its question');
    // A menu left open when the screen changes otherwise goes with it.
    await page.click('.recent-row .recent-menu');
    await page.waitForSelector('.ui-menu');
    await go(page, '/');
    await onScreen(page, 'home');
    eq(await page.$$('.ui-menu, .ui-menu-scrim').then((l) => l.length), 0, 'no menu over the next screen');
    // The discard question: Back again answers Keep, and the history stays in step.
    await go(page, '/tool/split');
    await onScreen(page, 'tool', 'split');
    eq(await page.title(), 'Split PDF – Usugami', 'a tool names itself');
    await page.evaluate(() => { window.__toolState.unsaved = true; });
    const unmounts = await page.evaluate(() => window.__unmounts ?? 0);
    await page.goBack();
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    await page.goBack();
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await page.waitForTimeout(200);
    eq([await hashOf(page), await page.evaluate(() => window.__unmounts ?? 0)], ['#/tool/split', unmounts], 'Back during the question: Keep, the tool stays');
    await page.goBack();
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await hashOf(page), '#/tool/split', 'asked again');
    await page.click('dialog[open] button:has-text("Discard")');
    await onScreen(page, 'home');
    assert(['', '#/'].includes(await hashOf(page)), 'Discard goes Home, not out of the app');
    // Back from a tool opened from Home puts the focus back on its card.
    await page.focus('.home-sections [data-tool-card="compress"] .ui-list-main');
    await page.keyboard.press('Enter');
    await onScreen(page, 'tool', 'compress');
    await page.goBack();
    await onScreen(page, 'home');
    eq(await page.evaluate(() => document.activeElement?.closest('[data-tool-card]')?.dataset.toolCard), 'compress', 'the focus is back on the card');
    // "/" goes to the search only while no control has the focus.
    await page.keyboard.press('/');
    eq(await page.evaluate(() => document.activeElement?.closest('[data-tool-card]')?.dataset.toolCard), 'compress', '"/" on a card leaves the focus there');
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('/');
    eq(await page.evaluate(() => document.activeElement?.id), 'home-search', '"/" with nothing focused goes to the search');
  }, { browser: BROWSER, viewport: DESKTOP });
});

await test('files shared open in place of the screen showing, worded as the app asks; more shares join those waiting', async () => {
  const pdf1 = await makePdf(1);
  await withPage(async (page, url) => {
    await fakeTools(page);
    await openApp(page, url);
    // From an empty tool: Documents to PDF opens in its place, and Back leads Home.
    await go(page, '/tool/split');
    await onScreen(page, 'tool', 'split');
    await receiveOn(page, [{ name: 'Letter.docx', type: DOCX, bytes: ZIP_HEAD }]);
    await onScreen(page, 'tool', 'documents');
    await page.click('.fake-back');
    await onScreen(page, 'home');
    // From Settings, PDFs: Choose a tool, then Back: Home.
    await go(page, '/settings');
    await onScreen(page, 'settings');
    await receiveOn(page, [{ name: 'First.pdf', type: 'application/pdf', bytes: pdf1 }]);
    await onScreen(page, 'choose');
    await page.waitForSelector('.choose-tools:not([hidden]) section');
    // More PDFs shared while Choose a tool shows join those listed.
    await receiveOn(page, [{ name: 'Second.pdf', type: 'application/pdf', bytes: pdf1 }]);
    await page.waitForFunction(() => document.querySelectorAll('.ui-file-name').length === 2);
    await page.waitForSelector('.choose-tools:not([hidden]) .choose-hint');
    eq(await page.$$eval('.ui-file-name', (els) => els.map((e) => e.textContent)), ['First.pdf', 'Second.pdf'], 'added to the list');
    await page.click('.ui-topbar-nav');
    await onScreen(page, 'home');
    // From a tool's result, not saved: the app's "Discard this PDF?"; Keep, then a second share
    // joins with no question; leaving opens both together.
    await go(page, '/tool/compress');
    await onScreen(page, 'tool', 'compress');
    await page.click('.fake-step');
    await page.evaluate(() => { window.__toolState.unsaved = true; });
    const first = receiveOn(page, [{ name: 'Letter.docx', type: DOCX, bytes: ZIP_HEAD }]);
    await page.waitForSelector('dialog[open] .ui-dialog-body');
    eq([await page.textContent('dialog[open] .ui-dialog-title'), await page.textContent('dialog[open] .ui-dialog-body')], [common.pdf_discard_title, common.share_discard_body], 'asked about the PDF made');
    await page.click('dialog[open] button:has-text("Keep")');
    await first;
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await receiveOn(page, [{ name: 'Memo.docx', type: DOCX, bytes: ZIP_HEAD }]);
    await page.waitForTimeout(300);
    eq(await page.$('dialog[open]'), null, 'no second question');
    await page.evaluate(() => { window.__toolState.unsaved = false; });
    await page.click('.fake-back');
    await onScreen(page, 'tool', 'documents');
    eq(await page.evaluate(() => window.__tool.files), ['Letter.docx', 'Memo.docx'], 'both open together');
    // Images shared over a result: the app's own words for images.
    await page.evaluate(() => { window.__toolState.unsaved = true; });
    await page.click('.fake-step');
    const images = receiveOn(page, [{ name: 'p.png', type: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]) }]);
    await page.waitForSelector('dialog[open] .ui-dialog-body');
    eq(await page.textContent('dialog[open] .ui-dialog-body'), common.pdf_discard_shared_body, 'images over a PDF made');
    await page.click('dialog[open] button:has-text("Discard")');
    await images;
    await onScreen(page, 'tool', 'images');
    // Opened in place of Documents to PDF and its result step: Back is Home.
    await page.click('.fake-back');
    await onScreen(page, 'home');
  }, { browser: BROWSER });
});

await test('opened with the installed app: a file in the reader (waiting for a job, asking over work), several as a share; the launcher shortcuts; Home\'s Read and annotate and Recent rows', async () => {
  const pdf1 = await makePdf(1);
  await withPage(async (page, url) => {
    await fakeTools(page);
    // An installed app's launch queue, handed what the browser would hand it; the launch that opened
    // the page (a shortcut's address) is handed over too, as Chromium does.
    await page.addInitScript(() => {
      const launched = new URL(location.href).searchParams.has('shortcut') ? [{ files: [], targetURL: location.href }] : [];
      // (A moment later, once the shortcut's screen has opened from the address.)
      const queue = { setConsumer(fn) { window.__consume = fn; setTimeout(() => { for (const p of launched) fn(p); }, 300); } };
      Object.defineProperty(window, 'launchQueue', { value: queue, configurable: true });
    });
    const openWith = (files) => page.evaluate((list) => window.__consume({
      files: list.map((f) => ({ getFile: async () => new File([new Uint8Array(f.bytes)], f.name, { type: f.type }) })),
      targetURL: new URL('./', location.href).href,
    }), files.map((f) => ({ ...f, bytes: Array.from(f.bytes) })));
    const shortcut = (id) => page.evaluate((s) => window.__consume({ files: [], targetURL: new URL('./?shortcut=' + s, location.href).href }), id);
    const snack = (text) => page.waitForFunction((x) => [...document.querySelectorAll('.ui-snackbar-text')].some((e) => e.textContent === x), text);
    const noSnacks = () => page.evaluate(() => document.querySelectorAll('.ui-snackbar').forEach((n) => n.dismiss?.()));
    // A job under way: its progress dialog shows.
    const job = (on) => page.evaluate((x) => {
      if (!x) return document.querySelector('.test-job')?.remove();
      const d = document.createElement('dialog');
      d.className = 'ui-dialog ui-dialog--progress test-job';
      document.body.append(d);
      d.show();
    }, on);
    const toolNow = () => page.evaluate(() => [window.__tool.id, window.__tool.files, location.hash]);

    // Started by the Merge shortcut: Merge PDF opens once (the launch queue hands the same launch
    // over again), the address loses its ?shortcut, and Back leads Home.
    await openApp(page, url, '?shortcut=merge');
    await onScreen(page, 'tool', 'merge');
    await page.waitForTimeout(300);
    eq([await page.evaluate(() => [window.__tool.mounted, location.search])], [[1, '']], 'the shortcut opened Merge PDF once, and left the address');
    await page.goBack();
    await onScreen(page, 'home');

    // One PDF opened with the app: the reader, as the app's Open with.
    await openWith([{ name: 'Opened.pdf', type: 'application/pdf', bytes: pdf1 }]);
    await onScreen(page, 'tool', 'reader');
    eq(await toolNow(), ['reader', ['Opened.pdf'], '#/tool/reader'], 'a PDF opened: the reader');
    // Another file opened while the reader has work not saved: asked in the words for a file opened.
    // Keep: it waits until the reader is left, and then shows.
    await page.evaluate(() => { window.__toolState.unsaved = true; });
    const asking = openWith([{ name: 'Second.pdf', type: 'application/pdf', bytes: pdf1 }]);
    await page.waitForSelector('dialog[open] .ui-dialog-body');
    eq([await page.textContent('dialog[open] .ui-dialog-title'), await page.textContent('dialog[open] .ui-dialog-body')], [common.tool_discard_title, common.reader_open_discard_changes], 'asked about a file opened');
    await page.click('dialog[open] button:has-text("Keep")');
    await asking;
    eq(await toolNow(), ['reader', ['Opened.pdf'], '#/tool/reader'], 'kept');
    await page.evaluate(() => { window.__toolState.unsaved = false; });
    await page.click('.fake-back');
    await page.waitForFunction(() => window.__tool?.files?.[0] === 'Second.pdf');
    await onScreen(page, 'tool', 'reader');
    // Opened while a job is under way: it waits for the job to end, saying so once.
    await job(true);
    const waiting = openWith([{ name: 'Third.docx', type: DOCX, bytes: ZIP_HEAD }]);
    await snack(common.reader_open_waits);
    await page.waitForTimeout(400);
    eq(await toolNow(), ['reader', ['Second.pdf'], '#/tool/reader'], 'the job goes on');
    await job(false);
    await waiting;
    await page.waitForFunction(() => window.__tool?.files?.[0] === 'Third.docx');
    eq(await toolNow(), ['reader', ['Third.docx'], '#/tool/reader'], 'a Word file opened once the job ended: the reader');
    await noSnacks();
    // Several files at once are a share: PDFs go to Choose a tool.
    await openWith([{ name: 'a.pdf', type: 'application/pdf', bytes: pdf1 }, { name: 'b.pdf', type: 'application/pdf', bytes: pdf1 }]);
    await onScreen(page, 'choose');
    await page.waitForFunction(() => document.querySelectorAll('.ui-file-name').length === 2);
    await page.click('.ui-topbar-nav');
    await onScreen(page, 'home');
    // Opened over a result not saved: the question speaks of the PDF made, or, over a result that
    // holds no PDF (images, text), of what was just made (the app's notPdf). Discard: the reader.
    const resultIcons = (names) => page.evaluate((list) => {
      document.querySelector('.test-result')?.remove();
      const box = document.createElement('div');
      box.className = 'ui-result test-result';
      box.innerHTML = list.map((n) => `<span class="ui-result-icon"><svg data-icon="${n}"></svg></span>`).join('');
      document.querySelector('#app > .screen').append(box);
    }, names);
    for (const [icons, title, body, name] of [
      [['picture_as_pdf'], common.pdf_discard_title, common.reader_open_discard_body, 'OverPdf.pdf'],
      [['image', 'image'], common.files_discard_title, common.reader_open_discard_files, 'OverImages.pdf'],
    ]) {
      await go(page, '/tool/compress');
      await onScreen(page, 'tool', 'compress');
      await page.click('.fake-step');
      await resultIcons(icons);
      await page.evaluate(() => { window.__toolState.unsaved = true; });
      const over = openWith([{ name, type: 'application/pdf', bytes: pdf1 }]);
      // (A wrong question fails the test below, not the whole file once the page closes under it.)
      over.catch(() => {});
      await page.waitForSelector('dialog[open] .ui-dialog-body');
      eq([await page.textContent('dialog[open] .ui-dialog-title'), await page.textContent('dialog[open] .ui-dialog-body')], [title, body], `asked over a result of ${icons[0]}`);
      await page.click('dialog[open] button:has-text("Discard")');
      await over;
      await page.waitForFunction((n) => window.__tool?.files?.[0] === n, name);
      eq(await toolNow(), ['reader', [name], '#/tool/reader'], 'discarded: the file opened in the reader');
    }
    await go(page, '/');
    await onScreen(page, 'home');

    // A shortcut over a tool's work not saved: asked in the shortcut's words; Keep stays, Discard
    // opens the shortcut's tool in its place, whose Back leads Home.
    await go(page, '/tool/split');
    await onScreen(page, 'tool', 'split');
    await page.evaluate(() => { window.__toolState.unsaved = true; });
    const kept = shortcut('compress');
    await page.waitForSelector('dialog[open] .ui-dialog-body');
    eq([await page.textContent('dialog[open] .ui-dialog-title'), await page.textContent('dialog[open] .ui-dialog-body')], [common.tool_discard_title, common.shortcut_discard_changes], 'a shortcut asks over unsaved work');
    await page.click('dialog[open] button:has-text("Keep")');
    await kept;
    eq((await toolNow())[0], 'split', 'Keep: the tool stays');
    const discarded = shortcut('compress');
    await page.waitForSelector('dialog[open] .ui-dialog-body');
    await page.click('dialog[open] button:has-text("Discard")');
    await discarded;
    await onScreen(page, 'tool', 'compress');
    // A job under way: the shortcut says so and does nothing.
    await job(true);
    await shortcut('merge');
    await snack(common.shortcut_busy);
    eq((await toolNow())[0], 'compress', 'busy: the tool stays');
    await job(false);
    await noSnacks();
    await page.goBack();
    await onScreen(page, 'home');
    // In the editor: Images and Scan bring the app to the front only (a photo needs a tap on the
    // web); Merge asks over its images first, in the editor's own words.
    await go(page, '/tool/images');
    await onScreen(page, 'tool', 'images');
    const mounted = await page.evaluate(() => window.__tool.mounted);
    await shortcut('images');
    await shortcut('scan');
    await page.waitForTimeout(300);
    eq([await page.evaluate(() => window.__tool.mounted), (await toolNow())[0], await page.$('dialog[open]')], [mounted, 'images', null], 'Images and Scan over the editor: it stays');
    await page.evaluate(() => { window.__toolState.unsaved = true; window.__toolState.question = { title: 'Discard these images?', message: 'Your images go.' }; });
    const merged = shortcut('merge');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await page.textContent('dialog[open] .ui-dialog-title'), 'Discard these images?', "the editor's own question");
    await page.click('dialog[open] button:has-text("Discard")');
    await merged;
    await onScreen(page, 'tool', 'merge');
    await page.goBack();
    await onScreen(page, 'home');

    // Home's Read and annotate: one file of the reader's kinds, then the reader; another kind stays Home.
    const readerRow = '.home-sections [data-tool-card="reader"] .ui-list-main';
    const [wrong] = await Promise.all([page.waitForEvent('filechooser'), page.click(readerRow)]);
    eq(wrong.isMultiple(), false, 'one file');
    const accept = await wrong.element().getAttribute('accept');
    for (const a of ['application/pdf', '.pdf', '.docx', '.pptx', '.xlsx', '.epub']) assert(accept.includes(a), `the picker offers ${a}: ${accept}`);
    await wrong.setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }]);
    await snack(reader.reader_cant_open.replace('{1}', 'notes.txt'));
    eq(['', '#/'].includes(await hashOf(page)), true, 'another kind: Home stays');
    await noSnacks();
    const [right] = await Promise.all([page.waitForEvent('filechooser'), page.click(readerRow)]);
    await right.setFiles([{ name: 'Report.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf1) }]);
    await onScreen(page, 'tool', 'reader');
    eq(await toolNow(), ['reader', ['Report.pdf'], '#/tool/reader'], 'the file picked, in the reader');
    await page.goBack();
    await onScreen(page, 'home');
    eq(await page.evaluate(() => document.activeElement?.closest('[data-tool-card]')?.dataset.toolCard), 'reader', 'back on its row');
    // A PDF of Home's Recent files: the reader, and back on its row.
    await addRecent(page, 'Saved.pdf', 40);
    await page.waitForSelector('.home-recent .recent-row');
    await page.click('.home-recent .recent-row:has-text("Saved.pdf") .recent-open');
    await onScreen(page, 'tool', 'reader');
    eq(await page.evaluate(() => [window.__tool.files, window.__tool.from]), [['Saved.pdf'], null], 'a recent PDF in the reader, from Home');
    await page.goBack();
    await onScreen(page, 'home');
    eq(await page.evaluate(() => document.activeElement?.closest('.recent-row')?.querySelector('.recent-name')?.textContent), 'Saved.pdf', 'back on its recent row');
  }, { browser: BROWSER });
});

await test('the first launch: asked in the browser\'s language, then on to the address and the files shared meanwhile; the choice kept over the browser\'s after a reload; web strings fall back to the app\'s translation', async () => {
  const pdf1 = await makePdf(1);
  await withPage(async (page, url) => {
    await fakeTools(page);
    // A browser set to German.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'languages', { get: () => ['de-DE', 'de'] });
      Object.defineProperty(navigator, 'language', { get: () => 'de-DE' });
    });
    // French as after an update of the app's strings, before the web's own wording of two of them
    // (web_home_subtitle, web_tool_documents_detail) is translated: the app's translation stands in.
    const { web_home_subtitle: _s, web_tool_documents_detail: _d, ...appOnly } = commonFr;
    await page.route('**/app/locales/fr/common.js', (route) => route.fulfill({
      status: 200, contentType: 'text/javascript', body: 'export default ' + JSON.stringify(appOnly) + ';',
    }));
    await page.goto(url + 'app/#/tool/split');
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'language');
    eq(await page.evaluate(() => [document.documentElement.lang, document.querySelector('.language-title').textContent]), ['de', commonDe.language_title], 'asked in the browser\'s language');
    // A file shared during the choice waits for it.
    await receiveOn(page, [{ name: 'Wait.pdf', type: 'application/pdf', bytes: pdf1 }]);
    await page.waitForTimeout(200);
    await onScreen(page, 'language');
    await page.click('.language-page .ui-list-main:has-text("Français")');
    await onScreen(page, 'choose');
    eq(await page.textContent('.ui-file-name'), 'Wait.pdf', 'the file shared meanwhile opens after the choice');
    await page.click('.ui-topbar-nav');
    await onScreen(page, 'home');
    eq(await page.evaluate(() => document.documentElement.lang), 'fr', 'French, though the browser is German');
    eq(await page.textContent('.home-subtitle'), commonFr.home_subtitle, 'Home subtitle from the app\'s translation');
    assert((await page.textContent('.home-sections')).includes(commonFr.tool_documents_detail), 'Documents to PDF\'s line from the app\'s translation');
    await page.evaluate(async () => (await import('./js/core/i18n.js')).setLanguage('en'));
    await onScreen(page, 'home');
    eq(await page.textContent('.home-subtitle'), common.web_home_subtitle, 'English: the web wording');
    // The choice outlives a reload, over the browser's German, and isn't asked again.
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'home');
    eq(await page.evaluate(() => document.documentElement.lang), 'en', 'English after a reload');
    // Opened at an address on a first launch, that screen shows once the language is chosen, in it.
    await page.evaluate(() => localStorage.removeItem('usugami.settings'));
    await page.goto(url + 'app/index.html#/tool/merge?card=1');
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'language');
    await page.click('.language-page .ui-list-main:has-text("Deutsch")');
    await onScreen(page, 'tool', 'merge');
    assert(new URL(page.url()).hash === '#/tool/merge?card=1', 'the address\'s query is kept through the language screen: ' + page.url());
    eq(await page.evaluate(() => document.documentElement.lang), 'de', 'German');
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'tool', 'merge');
    eq(await page.evaluate(() => [document.documentElement.lang, document.title]), ['de', commonDe.tool_merge + ' – Usugami'], 'German and the same screen after a reload');
  }, { browser: BROWSER, firstLaunch: true });
});

await test('Italian and Arabic: a browser set to either starts in it, the nine languages are all reachable on the first launch at 360 x 640, a language chosen outlives a reload, text recognition starts on Italian in Italian and on English in Arabic, numbers are 0-9', async () => {
  if (BROWSER !== 'chromium') return;
  const startsIn = async (locales, expected) => withPage(async (page, url) => {
    await page.addInitScript((tags) => {
      Object.defineProperty(navigator, 'languages', { get: () => tags });
      Object.defineProperty(navigator, 'language', { get: () => tags[0] });
    }, locales);
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'language');
    eq(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir, document.querySelector('.language-title').textContent]), expected, `a browser set to ${locales} is asked in its language`);
  }, { browser: BROWSER, firstLaunch: true });
  await startsIn(['it-IT', 'it'], ['it', 'ltr', commonIt.language_title]);
  await startsIn(['ar-EG', 'ar'], ['ar', 'rtl', commonAr.language_title]);
  await withPage(async (page, url) => {
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'language');
    // All nine, in the app's order, each in its own language; the last is reachable on a small screen.
    eq(await page.$$eval('.language-page .ui-list-main', (els) => els.map((e) => [e.textContent.trim(), e.querySelector('[lang]')?.lang])),
      [['English', 'en'], ['Français', 'fr'], ['Español', 'es'], ['हिन्दी', 'hi'], ['Deutsch', 'de'], ['Português (Brasil)', 'pt'], ['Bahasa Indonesia', 'id'], ['Italiano', 'it'], ['العربية', 'ar']], 'nine languages');
    const last = page.locator('.language-page .ui-list-main').last();
    await last.scrollIntoViewIfNeeded();
    const box = await last.boundingBox();
    assert(box.y >= 0 && box.y + box.height <= 640 && box.height >= 48, `the ninth row is on screen and 48 px tall: ${JSON.stringify(box)}`);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(sideways <= 0, 'the first launch does not scroll sideways: ' + sideways);

    // Italian chosen: left to right, its own words, text recognition starts on Italian; kept after a reload.
    await page.click('.language-page .ui-list-main:has-text("Italiano")');
    await onScreen(page, 'home');
    const state = () => page.evaluate(async () => {
      const i18n = await import('./js/core/i18n.js');
      const ocr = await import('./js/engine/ocr/languages.js');
      const text = [i18n.formatSize(2400000), i18n.formatNumber(1234567.5), i18n.formatDate(Date.UTC(2026, 11, 12), { dateStyle: 'medium', timeZone: 'UTC' }), i18n.tp('page_count', 3)].join(' | ');
      return {
        lang: document.documentElement.lang, dir: document.documentElement.dir, subtitle: document.querySelector('.home-subtitle').textContent,
        ocr: ocr.defaultOcrLanguage(i18n.getLanguage()), text, saved: JSON.parse(localStorage.getItem('usugami.settings')).language,
      };
    });
    let now = await state();
    eq([now.lang, now.dir, now.subtitle, now.ocr, now.saved], ['it', 'ltr', commonIt.web_home_subtitle, 'it', 'it'], 'Italian');
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'home');
    now = await state();
    eq([now.lang, now.dir, now.ocr], ['it', 'ltr', 'it'], 'Italian after a reload');

    // Arabic chosen in Settings: right to left, text recognition starts on English (nothing reads Arabic), numbers 0-9.
    await go(page, '/settings');
    await onScreen(page, 'settings');
    await page.click('.settings-list .ui-list-main >> nth=0');
    const arabicRow = page.locator('dialog[open] .ui-radio-row:has-text("العربية")');
    await arabicRow.scrollIntoViewIfNeeded();
    await arabicRow.click();
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await go(page, '/');
    await onScreen(page, 'home');
    now = await state();
    eq([now.lang, now.dir, now.subtitle, now.ocr, now.saved], ['ar', 'rtl', commonAr.web_home_subtitle, 'en', 'ar'], 'Arabic');
    assert(/[0-9]/.test(now.text) && !/[\u0660-\u0669\u06F0-\u06F9]/.test(now.text), 'numbers, a size and a date are written 0-9: ' + now.text);
    assert(now.text.includes('2.4'), 'the size has its decimal point: ' + now.text);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    await onScreen(page, 'home');
    now = await state();
    eq([now.lang, now.dir, now.ocr], ['ar', 'rtl', 'en'], 'Arabic after a reload');
  }, { viewport: { width: 360, height: 640 }, browser: BROWSER, firstLaunch: true });
});

await test('a screen\'s own question with plain buttons; Choose a tool left while a password is asked; installed: storage kept', async () => {
  // A PDF with a password (test123), made by the kit's tests' fixture when there is one.
  const { existsSync } = await import('node:fs');
  const lockedPath = join(root, 'tests', 'fixtures', 'flatten-locked.pdf');
  const locked = existsSync(lockedPath) ? Array.from(await readFile(lockedPath)) : null;
  await withPage(async (page, url) => {
    await fakeTools(page);
    // Running installed (its own window): the app asks the browser to keep its storage.
    await page.addInitScript(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = (q) => (q === '(display-mode: standalone)' ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : real(q));
      window.__persist = 0;
      if (navigator.storage) navigator.storage.persist = async () => { window.__persist++; return true; };
    });
    await openApp(page, url);
    await page.waitForFunction(() => window.__persist > 0, null, { timeout: 5000 }).catch(() => {});
    eq(await page.evaluate(() => (navigator.storage ? window.__persist > 0 : true)), true, 'storage.persist() asked for, installed');
    // A screen's own question can have plain buttons (destructive: false); the generic one a red Discard.
    await go(page, '/tool/images');
    await onScreen(page, 'tool', 'images');
    await page.evaluate(() => {
      window.__toolState.unsaved = true;
      window.__toolState.question = { title: 'Discard these images?', message: 'Not affected.', destructive: false };
    });
    await page.click('.fake-back');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await page.$$eval('dialog[open] .ui-btn--danger', (els) => els.length), 0, 'no destructive colour');
    await page.click('dialog[open] button:has-text("Keep")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await page.evaluate(() => { window.__toolState.question = null; });
    await page.click('.fake-back');
    await page.waitForSelector('dialog[open] .ui-dialog-title');
    eq(await page.$$eval('dialog[open] .ui-btn--danger', (els) => els.map((b) => b.textContent.trim())), [common.discard], 'the generic question\'s Discard in red');
    await page.click('dialog[open] button:has-text("Discard")');
    await onScreen(page, 'home');
    if (!locked) return;
    // Choose a tool asking for a shared PDF's password: leaving takes the question with it.
    await receiveOn(page, [{ name: 'Locked.pdf', type: 'application/pdf', bytes: locked }]);
    await onScreen(page, 'choose');
    await page.waitForSelector('dialog[open] input[type="password"]');
    await go(page, '/');
    await onScreen(page, 'home');
    await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 5000 });
    // Back while it is asked: the question closes (as Android's Back), Choose a tool goes too
    // (with no PDF left to choose a tool for).
    await receiveOn(page, [{ name: 'Locked.pdf', type: 'application/pdf', bytes: locked }]);
    await onScreen(page, 'choose');
    await page.waitForSelector('dialog[open] input[type="password"]');
    await page.goBack();
    await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 5000 });
    await onScreen(page, 'home');
  }, { browser: BROWSER });
});

await test('long work: yieldToUI lets timers run and the page paint; announcements wait for a modal dialog to close', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    const r = await page.evaluate(async () => {
      const { yieldToUI } = await import('./js/core/dom.js');
      let frames = 0;
      let worstFrame = 0;
      let lastF = performance.now();
      let run = true;
      const f = () => { frames++; const now = performance.now(); worstFrame = Math.max(worstFrame, now - lastF); lastF = now; if (run) requestAnimationFrame(f); };
      requestAnimationFrame(f);
      let ticks = 0;
      const timer = setInterval(() => { ticks++; }, 10);
      const t0 = performance.now();
      // 2 s of work in 30 ms slices, yielding between them, as an engine does between pages.
      while (performance.now() - t0 < 2000) {
        const s = performance.now();
        while (performance.now() - s < 30) Math.sqrt(Math.random());
        await yieldToUI();
      }
      run = false;
      clearInterval(timer);
      // Many quick yields cost little (no 4 ms clamp). Not measured in Playwright's WebKit on
      // Windows, whose run loop takes 15 ms for any task (yieldToUI races a timer there).
      const t1 = performance.now();
      for (let i = 0; i < 500; i++) await yieldToUI();
      const fastLoop = typeof globalThis.scheduler !== 'undefined';
      return { frames, worstFrame, ticks, quick: performance.now() - t1, fastLoop };
    });
    assert(r.frames >= 15 && r.ticks >= 10, 'frames and timers keep coming: ' + JSON.stringify(r));
    assert(!r.fastLoop || r.quick < 1500, '500 quick yields: ' + JSON.stringify(r));
    // A snackbar said while a progress dialog is open is announced once it has gone.
    const said = await page.evaluate(async () => {
      const ui = await import('./js/core/ui.js');
      const region = () => document.getElementById('announcer');
      const dialog = ui.progressDialog({ title: 'Working', delay: 0 });
      const log = [];
      const watch = new MutationObserver(() => {
        if (region()?.textContent) log.push({ text: region().textContent, modal: !!document.querySelector('dialog[open]') });
      });
      ui.snackbar('Something went wrong');
      await new Promise((r) => setTimeout(r, 0));
      if (region()) watch.observe(region(), { childList: true, characterData: true, subtree: true });
      await dialog.close();
      await new Promise((r) => setTimeout(r, 600));
      watch.disconnect();
      return log;
    });
    assert(said.length && said.every((s) => !s.modal) && said.at(-1).text === 'Something went wrong', 'announced after the dialog: ' + JSON.stringify(said));
  }, { browser: BROWSER });
});

await test('Contrast themes and the keyboard: shell parts keep their outlines; Tab doesn\'t hide controls under the bars', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    await page.emulateMedia({ forcedColors: 'active' });
    const borders = await page.evaluate(() => ['.scan-card', '.home-search .ui-field-outline'].map((s) => getComputedStyle(document.querySelector(s)).borderTopWidth));
    eq(borders.every((w) => parseFloat(w) >= 1), true, 'scan card and search bar outlined: ' + borders);
    await page.emulateMedia({ forcedColors: 'none' });
    const padding = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop));
    assert(padding >= 64, 'scrolled clear of the top bar: ' + padding);
  }, { browser: BROWSER });
});

await test('pdf.js: one worker for every PDF, and nothing kept by a PDF that failed to open', async () => {
  const pdf1 = Array.from(await makePdf(1));
  await withPage(async (page, url) => {
    await openApp(page, url);
    const pdfWorkers = () => page.workers().filter((w) => w.url().includes('pdf.worker')).length;
    const pages = await page.evaluate(async (bytes) => {
      const { openPdfJs } = await import('./js/lib/pdfjs.js');
      window.__docs = [];
      for (let i = 0; i < 10; i++) window.__docs.push(await openPdfJs(new Uint8Array(bytes)));
      return window.__docs.map((d) => d.numPages);
    }, pdf1);
    eq(pdfWorkers(), 1, 'ten PDFs open, one pdf.js worker');
    const result = await page.evaluate(async (bytes) => {
      const { openPdfJs } = await import('./js/lib/pdfjs.js');
      const pdf = new Uint8Array(bytes);
      for (const d of window.__docs) await d.loadingTask.destroy();
      const failed = [];
      for (let i = 0; i < 3; i++) {
        try {
          await openPdfJs(new TextEncoder().encode('not a PDF at all ' + i));
          failed.push('opened');
        } catch (e) {
          failed.push(e.name);
        }
      }
      // Still works after failures.
      const again = await openPdfJs(pdf);
      const n = again.numPages;
      await again.loadingTask.destroy();
      return { failed, n };
    }, pdf1);
    eq(pages, Array(10).fill(1), 'ten PDFs opened');
    eq(result.failed.every((n) => n === 'InvalidPDFException'), true, 'failures: ' + result.failed);
    eq(result.n, 1, 'opens again after failures');
    await page.waitForTimeout(300);
    const workers = page.workers().filter((w) => w.url().includes('pdf.worker'));
    assert(workers.length <= 1, `one pdf.js worker for all of them, none left by the failures (${workers.length})`);
  }, { browser: BROWSER });
});

await test('no horizontal scrolling at 320 px on any shell screen, light and dark', async () => {
  await withPage(async (page, url) => {
    await openApp(page, url);
    await addRecent(page, 'A very long file name that goes on and on without any spaces_at_all_1234567890.pdf', 5);
    for (const [hash, route] of [['#/', 'home'], ['#/recent', 'recent'], ['#/settings', 'settings'], ['#/settings/about', 'about'], ['#/settings/about/licenses', 'licenses'], ['#/settings/donate', 'donate'], ['#/settings/donate/github', 'sponsors']]) {
      await page.goto(url + 'app/' + hash);
      await onScreen(page, route);
      await page.waitForTimeout(150);
      const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert(sw <= iw, `${route}: scrollWidth ${sw} > ${iw}`);
      if (!quick) {
        for (const scheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme: scheme });
          await saveOutput(`shell-${route}-320-${scheme}.png`, await page.screenshot({ fullPage: true }));
        }
        await page.emulateMedia({ colorScheme: 'light' });
      }
    }
    await page.goto(url + 'app/');
    await onScreen(page, 'home');
    await page.fill('#home-search', 'pdf');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'search results');
  }, { viewport: { width: 320, height: 640 }, browser: BROWSER });
});

/**
 * What doesn't fit the window: the page scrolling sideways; a text cut short (an ellipsis, or
 * overflow hidden across or down, as Devanagari's taller letters would be); a text out of the
 * window, unless a row that scrolls on purpose holds it (Images to PDF's chips); and a string's
 * key showing in place of its text.
 */
const unfit = (page) => page.evaluate(() => {
  const found = [];
  const root = document.documentElement;
  if (root.scrollWidth > innerWidth) found.push(`the page scrolls sideways (${root.scrollWidth} > ${innerWidth})`);
  const inScroller = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth) return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll('#app *, dialog[open] *')) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (el.closest('.visually-hidden, .screen-leaving')) continue;
    const cs = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    // Not drawn, or drawn for screen readers only (1 px).
    if (box.width <= 1 || box.height <= 1 || cs.visibility === 'hidden') continue;
    const text = el.textContent.trim().slice(0, 40);
    if (el.scrollWidth > el.clientWidth + 1 && (cs.textOverflow === 'ellipsis' || /hidden|clip/.test(cs.overflowX))) found.push(`cut: "${text}" (${el.scrollWidth} > ${el.clientWidth})`);
    else if (cs.display !== 'inline' && el.scrollHeight > el.clientHeight + 2 && /hidden|clip/.test(cs.overflowY)) found.push(`cut below: "${text}" (${el.scrollHeight} > ${el.clientHeight})`);
    else if ((box.right > innerWidth + 1 || box.left < -1) && !inScroller(el)) found.push(`out of the window: "${text}"`);
    if (!el.children.length && /^(web_)?[a-z]+(_[a-z0-9]+)+$/.test(text)) found.push(`a key: ${text}`);
  }
  return found;
});

await test('German and Hindi at 320 px: Home, Settings, Images to PDF with its counted button, and the result fit; Hindi chosen in Settings outlives a reload', async () => {
  // One engine is enough for the words' widths; the other browsers check 320 px in English above.
  if (BROWSER !== 'chromium') return;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await withPage(async (page, url, context) => {
    await seedLanguage(context, { language: 'de' });
    const open = async (hash, route, tool) => {
      // A new page load each time, so a screen's unsaved work never asks first.
      await page.goto('about:blank');
      await page.goto(url + 'app/' + hash);
      await page.waitForSelector('html[data-ready="true"]');
      await onScreen(page, route, tool);
      await page.waitForTimeout(150);
    };
    for (const [lang, strings] of [['de', commonDe], ['hi', commonHi]]) {
      const fits = async (where) => {
        const found = await unfit(page);
        assert(!found.length, `${lang}, ${where}: ${found.join('; ')}`);
      };
      if (lang === 'hi') {
        // Chosen as a person does, in Settings; then the app opens in it.
        await open('#/settings', 'settings');
        await page.click('.settings-list .ui-list-main >> nth=0');
        await page.click('dialog[open] .ui-radio-row:has-text("हिन्दी")');
        await page.waitForSelector('dialog[open]', { state: 'detached' });
      }
      await open('#/', 'home');
      eq(await page.evaluate(() => [document.documentElement.lang, document.querySelector('.home-subtitle').textContent]), [lang, strings.web_home_subtitle], `Home in ${lang}`);
      await fits('Home');
      await open('#/settings', 'settings');
      await fits('Settings');
      // Images to PDF: two images, its two buttons side by side, the Create sheet with its three
      // compression levels and, one PDF per image, the main button counted; then the result.
      await open('#/tool/images', 'tool', 'images');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.images-empty-buttons .ui-btn').first().click()]);
      await chooser.setFiles([{ name: 'Eins.png', mimeType: 'image/png', buffer: png }, { name: 'Zwei.png', mimeType: 'image/png', buffer: png }]);
      await page.waitForSelector('.images-convert-button:not([disabled])');
      await fits('Images to PDF');
      await page.locator('.images-convert-button').click();
      await page.waitForSelector('dialog[open] .images-sheet');
      // Once the sheet has come up (images-ui.test.mjs's openSheet waits as long).
      await page.waitForTimeout(300);
      // One PDF per image (the choice is kept: from the second language on it is already made).
      const merge = page.locator('dialog[open] .ui-switch-row [role="switch"]').first();
      if (await merge.getAttribute('aria-checked') === 'true') await merge.click();
      await page.waitForFunction(() => /2/.test(document.querySelector('dialog[open] .images-create-button')?.textContent ?? ''));
      await fits('the Create PDF sheet');
      await page.locator('dialog[open] .images-create-button').click();
      await page.waitForSelector('.ui-result', { timeout: 30000 });
      await page.waitForTimeout(300);
      await fits('the result');
    }
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]');
    eq(await page.evaluate(() => document.documentElement.lang), 'hi', 'Hindi after a reload');
  }, { viewport: { width: 320, height: 640 }, firstLaunch: true, browser: BROWSER });
});

await test('two tabs: the language a tab shows, chosen again in its Settings, is the one the next load comes in', async () => {
  // Each tab keeps the language it started in; Settings saves what is chosen even when it is the
  // one showing, as the other tab may have saved another.
  if (BROWSER !== 'chromium') return;
  await withPage(async (a, url, context) => {
    const b = await context.newPage();
    for (const tab of [a, b]) {
      await openApp(tab, url, '#/settings');
      await onScreen(tab, 'settings');
    }
    const choose = async (tab, name) => {
      await tab.click('.settings-list .ui-list-main >> nth=0');
      await tab.click(`dialog[open] .ui-radio-row:has-text("${name}")`);
      await tab.waitForSelector('dialog[open]', { state: 'detached' });
    };
    await choose(a, 'Français');
    await a.waitForFunction(() => document.documentElement.lang === 'fr');
    eq(await b.evaluate(() => document.documentElement.lang), 'en', 'the other tab still in English');
    await choose(b, 'English');
    await b.reload();
    await b.waitForSelector('html[data-ready="true"]');
    await onScreen(b, 'settings');
    eq(await b.evaluate(() => [document.documentElement.lang, document.querySelector('#app > .screen h1').textContent]), ['en', 'Settings'], 'English, as chosen, after a reload');
  }, { viewport: PHONE, browser: BROWSER });
});

await test('a language chosen offline: its screens from what was kept at install, a tool used before in English shows its own words in English (no keys), and an offline reload keeps the language', async () => {
  if (BROWSER !== 'chromium') return;
  await withPage(async (page, url, context) => {
    await openApp(page, url);
    await swControls(page);
    // Split used once, online, in English: its code and English strings are kept.
    await go(page, '/tool/split');
    await onScreen(page, 'tool', 'split');
    await page.evaluate(async () => {
      const wanted = ['locales/en/split.js', 'js/tools/split/index.js'].map((p) => new URL(p, document.baseURI).href);
      for (let i = 0; i < 200; i++) {
        const kept = await Promise.all(wanted.map(async (u) => { for (const n of await caches.keys()) if (await (await caches.open(n)).match(u)) return true; return false; }));
        if (kept.every(Boolean)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('Split not kept');
    });
    await context.setOffline(true);
    await go(page, '/settings');
    await onScreen(page, 'settings');
    await page.click('.settings-list .ui-list-main >> nth=0');
    await page.click('dialog[open] .ui-radio-row:has-text("Français")');
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    await onScreen(page, 'settings');
    eq(await page.evaluate(() => [document.documentElement.lang, document.querySelector('#app > .screen h1').textContent]), ['fr', commonFr.settings], 'Settings in French, offline');
    // Split's French strings were never fetched: French where the app's common strings speak,
    // English for Split's own words, and never a key.
    await go(page, '/tool/split');
    await onScreen(page, 'tool', 'split');
    const shown = await page.evaluate(() => document.querySelector('#app > .screen').innerText);
    assert(shown.includes(commonFr.tool_split) && shown.includes(splitEn.pdf_split_action), 'French and Split\'s own English: ' + JSON.stringify(shown));
    eq((await unfit(page)).filter((p) => p.startsWith('a key')), [], 'no keys');
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await onScreen(page, 'tool', 'split');
    eq(await page.evaluate(() => [document.documentElement.lang, document.title]), ['fr', commonFr.tool_split + ' – Usugami'], 'French after an offline reload');
    // Back online, the next opening of Split fetches its French strings: a file that failed is not
    // remembered as failed for the rest of the visit.
    await context.setOffline(false);
    await go(page, '/');
    await onScreen(page, 'home');
    await go(page, '/tool/split');
    await onScreen(page, 'tool', 'split');
    const online = await page.evaluate(() => document.querySelector('#app > .screen').innerText);
    assert(online.includes(splitFr.pdf_split_action) && !online.includes(splitEn.pdf_split_action), 'Split in French once online again: ' + JSON.stringify(online));
  }, {
    serviceWorkers: 'allow', browser: BROWSER,
    // Split's French strings, which can't be fetched offline (the app goes on in English for them).
    allowConsole: [/^Failed to load resource: net::ERR_(FAILED|INTERNET_DISCONNECTED)$/],
  });
});

if (!quick) {
  await test('screenshots of the other screens at phone and desktop sizes', async () => {
    for (const [label, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
      await withPage(async (page, url) => {
        await openApp(page, url);
        for (let i = 0; i < 4; i++) await addRecent(page, i === 3 ? 'Usugami_PDFs.zip' : `Scan_2026110${i}.pdf`, 1000 * (i + 1) ** 3, i === 3 ? 'application/zip' : 'application/pdf');
        for (const scheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme: scheme });
          for (const [hash, route] of [['#/', 'home'], ['#/recent', 'recent'], ['#/settings', 'settings'], ['#/settings/about', 'about'], ['#/settings/about/licenses', 'licenses'], ['#/settings/donate', 'donate'], ['#/settings/donate/github', 'sponsors']]) {
            await page.goto(url + 'app/' + hash);
            await onScreen(page, route);
            await page.waitForTimeout(400);
            await saveOutput(`shell-${route}-${label}-${scheme}.png`, await page.screenshot({ fullPage: label === 'phone' }));
          }
          await page.goto(url + 'app/#/');
          await onScreen(page, 'home');
          await page.fill('#home-search', 'pages');
          await page.waitForTimeout(400);
          await saveOutput(`shell-search-${label}-${scheme}.png`, await page.screenshot());
        }
      }, { viewport });
    }
  });
}

if (failures) {
  console.log(`\n${failures} shell test(s) failed.`);
  process.exit(1);
}
console.log('\nAll shell tests passed.');
