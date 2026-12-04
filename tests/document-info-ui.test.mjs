// Document info (js/tools/document-info/index.js on the one-PDF host): driven in the app as a person
// would, by touch at phone size and by mouse and keys at desktop size, with the PDFs it saves read
// back (the info that changed, the info that must not have, what Remove all info leaves), and the
// things that go wrong between steps and PDFs: a second PDF that inherits what was typed for the
// first, Remove all info that outlives its PDF, a value cut to fit that is saved cut by a change
// elsewhere, a field that takes a line break, a signed PDF's note left on the next PDF, a password.
// Run with: node tests/document-info-ui.test.mjs   (--quick: Chromium only, no screenshots;
// --others: Firefox and WebKit only)
// Screenshots go to .tmp/document-info-ui/screens/ to be looked at.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { withPage, assert, root } from './harness.mjs';
import {
  PDFDocument, PDFName, PDFString, PDFHexString, StandardFonts,
} from '../site/app/js/lib/pdf-lib.js';

const QUICK = process.argv.includes('--quick');
const OTHERS = process.argv.includes('--others');
const shots = join(root, '.tmp', 'document-info-ui', 'screens');
await mkdir(shots, { recursive: true });

const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1366, height: 900 };

// The English the screen should show (strings.xml).
const S = {
  title: 'Document info',
  hint: 'Separate keywords with commas.',
  cut: 'This is too long to show in full. If you change it, only what you see here is kept.',
  removeHint: 'Removes the title, author, subject, keywords, dates and app names, and the hidden info other apps keep in a PDF. Pages, comments, form fields and signatures are kept.',
  removing: 'All info will be removed when you save. You can still type a new title, author, subject or keywords.',
  signed: "This PDF is digitally signed. Saving makes a new PDF, and the signature won't be valid in it. Your original file isn't changed.",
  dropped: "Some extra info in this PDF couldn't be read, so the new PDF doesn't have it.",
  noPassword: 'The new PDF has no password.',
  notSet: 'Not set',
  willGo: 'Will be removed',
  failed: "Couldn't open that PDF. It may be damaged or unsupported.",
  discard: 'Discard your changes?',
  ready: 'Your PDF is ready',
};

// ---------------------------------------------------------------------------------------------
// Fixtures, made with pdf-lib.

const N = (k) => PDFName.of(k);
const str = (s) => PDFString.of(s);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join('');
const latin1 = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};
const latin1Bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const SAVE = { useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity };

/** A PDF of `pages` pages, its /Info made by `info` (an object of strings), `mutate(doc, ctx)` for the rest. */
async function makePdf(pages, info, mutate) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) doc.addPage([300, 400]).drawText(`Page ${i + 1}`, { x: 30, y: 350, size: 20, font });
  const ctx = doc.context;
  if (info) ctx.trailerInfo.Info = ctx.register(ctx.obj(Object.fromEntries(Object.entries(info).map(([k, v]) => [k, typeof v === 'string' ? str(v) : v]))));
  await mutate?.(doc, ctx);
  return doc.save(SAVE);
}

const packet = (inner) => `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${inner}</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;

const setXmp = (doc, ctx, text) => doc.catalog.set(N('Metadata'), ctx.register(ctx.stream(new TextEncoder().encode(text), { Type: 'Metadata', Subtype: 'XML' })));

/** Acrobat Distiller 5's packet: each text under three names (as the app's DocumentInfoTest has it). */
const DISTILLER = `<?xpacket begin='' id='W5M0MpCehiHzreSzNTczkc9d'?>
<x:xmpmeta xmlns:x='adobe:ns:meta/' x:xmptk='XMP toolkit 2.9.1-13, framework 1.6'>
<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#' xmlns:iX='http://ns.adobe.com/iX/1.0/'>
<rdf:Description about='' xmlns:pdf='http://ns.adobe.com/pdf/1.3/' pdf:Subject='Layoffs in Q3'>
<pdf:Producer>Acrobat Distiller 5.0.5 (Windows)</pdf:Producer>
<pdf:Author>Jane Doe</pdf:Author>
<pdf:Title>Secret merger plan</pdf:Title>
</rdf:Description>
<rdf:Description about='' xmlns:xap='http://ns.adobe.com/xap/1.0/'>
<xap:CreateDate>2003-05-06T10:11:12Z</xap:CreateDate>
<xap:Author>Jane Doe</xap:Author>
<xap:Title><rdf:Alt><rdf:li xml:lang='x-default'>Secret merger plan</rdf:li></rdf:Alt></xap:Title>
<xap:Description><rdf:Alt><rdf:li xml:lang='x-default'>Layoffs in Q3</rdf:li></rdf:Alt></xap:Description>
<xap:Keywords><rdf:Bag><rdf:li>merger</rdf:li></rdf:Bag></xap:Keywords>
</rdf:Description>
<rdf:Description about='' xmlns:dc='http://purl.org/dc/elements/1.1/'>
<dc:creator>Jane Doe</dc:creator>
<dc:title>Secret merger plan</dc:title>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end='w'?>`;

/** The AES-128 PDF of tests/docinfo.test.mjs (made by qpdf; user password "user"): its trailer is in a cross-reference stream. */
const LOCKED = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL09ialN0bSAvTGVuZ3RoIDI4OCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTiA0IC9GaXJzdCAyMSA+PgpzdHJlYW0KCF7mX/ZULZXZVk/62Bl2EwZkby0EI7Ak+ZQ/wvFsPEx6R+whjwd2kxnvz5WU0DGuUsjFAJVZCGXLNZUzZZ9NO5Mr+qDrCOFHWQhmQLkdjqu8TNvmrtXe69dlP56mfbBJ457FmukXNQWkBZT41onRvtP8j5tKzsA7573GjJWpaJb96Jdpjlcj9k+f/8ELy2kd0U4OSTSuAbFPSgcRlOBha7ripR/cpdv8SB2UCM97pTQf4vq2CDhp4HAmztTjO+y0smnXduU7z7ICw0ZPk/nvNVPpqaeSsndqlVaRm2ux+RVr/ELxhC22wO7kkrcIVCzZA8ZppbLcLxtO4XPtin3J86HJPqWdYasMjmbl0bXerM2UGduPBQ5UrgO0h3K8uzV0CmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTGVuZ3RoIDExMiA+PgpzdHJlYW0KALnKXaW342B52CDQxI0fzlaXaiCNAsiBYqkus23B/uVi3LSc1/ZtbtFumFDK3impVZxdBy85PXSih8wLo1kVOF/+UcZZCs5qJWS1Cfei9h7UkttzQCaCletYhIenIXX+5/iIYIJ2zNlJJS9mcmosXgplbmRzdHJlYW0KZW5kb2JqCjggMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVuIC9DRk0gL0FFU1YyIC9MZW5ndGggMTYgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAxMjggL08gPDBiYTM4MzVmODhmOTAzODhlNzRlNTQ1ODQxMjVjZTE0MmJlMGRlMjRjNmIwZDM3NzQ2ZTA3NWI4OTE3NTY2NzE+IC9PRSA8PiAvUCAtMTAyOCAvUiA0IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGVhNmUxMTZmZWIzZjExMTkzZDVkY2YxZWFlZjU4OTMyMDAyMTQ0Njk5MGI5ZTQxMTQwNzFhNGQ5MTA0OTg0YzE+IC9VRSA8PiAvViA0ID4+CmVuZG9iago5IDAgb2JqCjw8IC9UeXBlIC9YUmVmIC9MZW5ndGggNDIgL0ZpbHRlciAvRmxhdGVEZWNvZGUgL0RlY29kZVBhcm1zIDw8IC9Db2x1bW5zIDQgL1ByZWRpY3RvciAxMiA+PiAvVyBbIDEgMiAxIF0gL0luZm8gNiAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgMTAgL0lEIFs8MDMxNDI1MzY0NzU4Njk3YThiOWNhZGJlY2ZlMGYxMDI+PDMxNDE1OTI2NTM1ODk3OTMyMzg0NjI2NDMzODMyNzk1Pl0gL0VuY3J5cHQgOCAwIFIgPj4Kc3RyZWFtCnicY2IAAiZGBn4GJgYGQxDrEIjFwIhE/Gc8/JeJgXEHUILRhgEATD0E0gplbmRzdHJlYW0KZW5kb2JqCnN0YXJ0eHJlZgo5NTMKJSVFT0YK';

/** Marks `bytes`' first page as signed: a signature field whose value's /ByteRange covers the file but its /Contents. */
async function signedPdf() {
  const out = await makePdf(2, { Title: 'Signed contract' }, (doc, ctx) => {
    const sig = ctx.register(ctx.obj({
      Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', Name: str('Test'),
      ByteRange: [0, 1111111111, 2222222222, 3333333333], Contents: PDFHexString.of('A7'.repeat(64)),
    }));
    const page = doc.getPages()[0];
    const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: str('Signature1'), V: sig, Rect: [0, 0, 0, 0], F: 132, P: page.ref }));
    page.node.addAnnot(widget);
    doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget], SigFlags: 3 }));
  });
  const text = latin1(out);
  const gap = text.indexOf('<' + 'A7'.repeat(64));
  const after = text.indexOf('>', gap) + 1;
  let patched = text;
  for (const [placeholder, value] of [[1111111111, gap], [2222222222, after], [3333333333, out.length - after]]) {
    patched = patched.replace(String(placeholder), String(value).padEnd(10, ' '));
  }
  return latin1Bytes(patched);
}

const LONG_TITLE = 'abcdefghij'.repeat(250);

async function fixtures() {
  const report = await makePdf(3, {
    Title: 'Quarterly Report', Author: 'asha rao', Subject: 'Finance', Keywords: 'finance, report, q3',
    Creator: 'Microsoft Word', Producer: 'macOS Quartz PDFContext',
    CreationDate: "D:20261112153012+05'30'", ModDate: 'D:20261113090000Z', Department: 'SecretDept',
  }, (doc, ctx) => {
    setXmp(doc, ctx, packet('<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:rights><rdf:Alt><rdf:li xml:lang="x-default">SecretRights</rdf:li></rdf:Alt></dc:rights></rdf:Description>'));
    doc.getPages()[0].node.set(N('PieceInfo'), ctx.obj({ Test: ctx.obj({ Private: str('SecretPiece') }) }));
  });
  // No info at all.
  const other = await makePdf(2, null);
  const signed = await signedPdf();
  const xmp = await makePdf(1, null, (doc, ctx) => setXmp(doc, ctx, DISTILLER));
  // A packet that can't be read (a DOCTYPE): dropped when the PDF is saved, and the result says so.
  const badXmp = await makePdf(1, { Title: 'Has a packet' }, (doc, ctx) => setXmp(doc, ctx, '<!DOCTYPE x><x/>'));
  const long = await makePdf(1, { Title: LONG_TITLE, Author: 'Asha' });
  // A date that isn't one, and the same name twice (told apart by case only).
  const odd = await makePdf(1, { Title: 'Odd', CreationDate: 'yesterday', Creator: 'Same App', Producer: 'same app' });
  return { report, other, signed, xmp, badXmp, long, odd, locked: Uint8Array.from(Buffer.from(LOCKED, 'base64')) };
}

const asFile = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

/** What a PDF saved holds: its /Info as text, whether it has XMP, its pages, its bytes as text. */
async function inspect(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const dict = ctx.trailerInfo.Info ? ctx.lookup(ctx.trailerInfo.Info) : undefined;
  const info = {};
  if (dict) for (const [key, value] of dict.entries()) info[key.decodeText()] = value.decodeText ? value.decodeText() : String(value);
  const meta = doc.catalog.get(N('Metadata'));
  return {
    info, hasInfo: !!dict, hasXmp: !!meta, pages: doc.getPageCount(), encrypted: doc.isEncrypted,
    text: latin1(bytes), xmpText: meta ? latin1(ctx.lookup(meta).getContents()) : null,
  };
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

async function arrive(page, selector) {
  const discard = 'dialog[open] .ui-btn:has-text("Discard")';
  await page.waitForSelector(`${selector}, ${discard}`, { timeout: 20000 });
  if (await page.$(discard)) await page.click(discard);
  await page.waitForSelector(selector, { timeout: 20000 });
}

/** The site's address, from the page's own. */
const base = (page) => page.url().split('app/')[0];

/** The tool, from a fresh page. */
async function openTool(page, url) {
  await page.goto('about:blank');
  await page.goto(url + 'app/#/tool/document-info');
  await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
  await arrive(page, '#app .screen[data-tool="document-info"]:not([aria-busy]) .onepdf');
}

async function press(page, selector, { touch }) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  if (touch) await target.tap(); else await target.click();
}

async function pick(page, file, { touch }) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, '.ui-empty', { touch })]);
  await chooser.setFiles(file);
}

/** "Choose another PDF": asks first when the form has changes (`discard`: what is answered). */
async function pickAnother(page, file, { touch, discard = null }) {
  if (discard === null) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, '.onepdf-another', { touch })]);
    await chooser.setFiles(file);
    return;
  }
  await press(page, '.onepdf-another', { touch });
  await page.waitForSelector('dialog[open]');
  eq(await page.textContent('dialog[open] .ui-dialog-title'), S.discard, 'asks before it lets the changes go');
  if (!discard) {
    await press(page, 'dialog[open] .ui-btn:has-text("Keep")', { touch });
    await page.waitForSelector('dialog[open]', { state: 'detached' });
    return;
  }
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), press(page, 'dialog[open] .ui-btn:has-text("Discard")', { touch })]);
  await chooser.setFiles(file);
}

/** The PDF named `name` is on its sheet and its info is there (or said to be unreadable). */
async function loaded(page, name) {
  await page.waitForFunction((n) => document.querySelector('.onepdf-card .ui-file-name')?.textContent === n, name, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.onepdf-main[aria-busy]') && (document.querySelector('.docinfo-field') || document.querySelector('.docinfo-failed')), null, { timeout: 20000 });
  checks++;
}

const mainButton = (page) => page.locator('.onepdf > .ui-bottombar .ui-btn');
const field = (page, label) => page.getByRole('textbox', { name: label, exact: true });
const removeButton = (page) => page.getByRole('button', { name: 'Remove all info', exact: true });
const undoButton = (page) => page.getByRole('button', { name: 'Undo', exact: true });

/** What the form shows now. */
const form = (page) => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const fields = Object.fromEntries([...document.querySelectorAll('.docinfo-field')].map((f) => {
    const support = f.querySelector('.ui-field-support');
    return [f.querySelector('.ui-field-label').textContent, { value: f.querySelector('.ui-field-input').value, help: support && !support.hidden ? support.textContent : '' }];
  }));
  const rows = Object.fromEntries([...document.querySelectorAll('.docinfo-row')].map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent]));
  const name = q('.onepdf-name');
  return {
    fields,
    rows,
    signed: q('.docinfo-signed')?.textContent ?? null,
    removing: q('.docinfo-removing .docinfo-removing-text')?.textContent ?? null,
    removeButton: !!q('.docinfo-remove'),
    reading: !!q('.docinfo-reading'),
    failed: q('.docinfo-failed')?.textContent ?? null,
    name: name?.querySelector('.ui-field-input').value ?? null,
    suffix: name?.querySelector('.ui-field-suffix')?.textContent ?? null,
    button: q('.onepdf > .ui-bottombar .ui-btn').textContent,
    off: q('.onepdf > .ui-bottombar .ui-btn').disabled,
    card: q('.onepdf-card .ui-file-name')?.textContent ?? null,
    cardDetail: q('.onepdf-card .ui-file-detail')?.textContent ?? null,
  };
});

/** The value of each field, in order. */
const values = async (page) => Object.values((await form(page)).fields).map((f) => f.value);

/** What has the focus: a field's label or a button's words. */
const focused = (page) => page.evaluate(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return null;
  return a.closest('.docinfo-field')?.querySelector('.ui-field-label')?.textContent ?? a.textContent.trim();
});

async function typeInto(page, label, text) {
  const input = field(page, label);
  await input.fill(text);
}

async function runTool(page, { touch }) {
  await press(page, '.onepdf > .ui-bottombar .ui-btn', { touch });
  await page.waitForSelector('.ui-result', { timeout: 60000 });
  return resultFiles(page);
}

async function resultFiles(page) {
  const files = await page.evaluate(() => {
    const b64 = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
      return btoa(s);
    };
    return document.querySelector('.ui-result').files.map((f) => ({ name: f.name, type: f.type, passwordRemoved: !!f.passwordRemoved, b64: b64(f.bytes) }));
  });
  return files.map((f) => ({ name: f.name, type: f.type, passwordRemoved: f.passwordRemoved, bytes: Uint8Array.from(Buffer.from(f.b64, 'base64')) }));
}

const resultNotes = (page) => page.evaluate(() => [...document.querySelectorAll('.ui-result-note > p')].map((p) => p.textContent));

async function backToEditing(page, { touch }) {
  await press(page, '.ui-result .ui-topbar-nav', { touch });
  await page.waitForSelector('.ui-result', { state: 'detached' });
  await page.waitForSelector('.docinfo-field');
  checks++;
}

async function shot(page, name, { full = false } = {}) {
  if (QUICK) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: full });
}

async function themes(page, name) {
  if (QUICK) return;
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await shot(page, `${name}-${scheme}`, { full: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

const dateText = (page, millis) => page.evaluate((m) => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(m), millis);
const CREATED = Date.UTC(2026, 10, 12, 10, 0, 12);
const CHANGED = Date.UTC(2026, 10, 13, 9, 0, 0);

const REPORT = { Title: 'Quarterly Report', Author: 'asha rao', Subject: 'Finance', Keywords: 'finance, report, q3' };

// ---------------------------------------------------------------------------------------------
// The scenarios

/** One PDF with its info: what is read, what counts as a change, and a line break that never gets in. */
async function readingAndTyping(page, url, fx, { touch, wide, size, browser }) {
  await openTool(page, url);
  await pick(page, asFile('Report.pdf', fx.report), { touch });
  await loaded(page, 'Report.pdf');
  const first = await form(page);
  eq(Object.fromEntries(Object.entries(first.fields).map(([k, v]) => [k, v.value])), REPORT, `${browser} ${size}: the fields hold the PDF's info`);
  eq(first.fields.Keywords.help, S.hint, 'the keywords carry their hint');
  eq([first.fields.Title.help, first.fields.Author.help, first.fields.Subject.help], ['', '', ''], 'no note under the others');
  eq(first.rows.Created, await dateText(page, CREATED), 'Created is the date and time, as the PDF says it');
  eq(first.rows.Changed, await dateText(page, CHANGED), 'Changed too');
  eq(first.rows['Made with'], 'Microsoft Word · macOS Quartz PDFContext', 'Made with names both apps');
  eq([first.rows.Pages, first.rows['PDF version']], ['3', '1.7'], 'pages and version');
  ok(first.cardDetail.endsWith(first.rows['File size']), 'the file size is the sheet\'s');
  eq([first.name, first.suffix, first.button, first.off], ['Report_info', '.pdf', 'Save PDF', true], 'File name Report_info, Save PDF off until something differs');
  ok(first.removeButton && !first.removing && !first.signed && !first.reading, 'Remove all info offered, no note, nothing being read');
  eq(await removeButton(page).getAttribute('aria-describedby') !== null, true, 'Remove all info is described by what it does');
  eq(await page.textContent('.docinfo-hint'), S.removeHint, 'what Remove all info does');
  eq(await page.locator('.docinfo-about dt').count(), 6, 'six rows, each a term and its value');
  await themes(page, `info-${size}`);

  // What is typed and put back as it was is no change (a value is compared cleaned: a trailing space is none).
  await typeInto(page, 'Title', 'Quarterly Report  ');
  ok(await mainButton(page).isDisabled(), 'a space after the title is no change');
  await typeInto(page, 'Title', 'Quarterly Reports');
  ok(!(await mainButton(page).isDisabled()), 'a letter more is');
  await typeInto(page, 'Title', 'Quarterly Report');
  ok(await mainButton(page).isDisabled(), 'put back, it is off again');

  // A line break never gets in: pasted, it is a space; Enter moves on (Shift+Enter too).
  await typeInto(page, 'Subject', 'two\r\n\nlines\nhere');
  eq((await form(page)).fields.Subject.value, 'two lines here', 'line breaks pasted become one space each run');
  await field(page, 'Title').click();
  await page.keyboard.press('Enter');
  eq(await focused(page), 'Author', 'Enter in Title goes to Author');
  await page.keyboard.press('Enter');
  eq(await focused(page), 'Subject', 'Enter in Author goes to Subject');
  await page.keyboard.press('Shift+Enter');
  eq(await focused(page), 'Keywords', 'Shift+Enter in Subject goes to Keywords');
  await page.keyboard.press('Enter');
  // A phone's keyboard is closed by Done; a computer keeps the focus where it is.
  eq(await focused(page), touch ? null : 'Keywords', touch ? 'Done in Keywords closes the keyboard' : 'Enter in Keywords stays there');
  eq(await values(page), ['Quarterly Report', 'asha rao', 'two lines here', 'finance, report, q3'], 'no Enter left a line break behind');
  await typeInto(page, 'Subject', 'Finance');
  ok(await mainButton(page).isDisabled(), 'the PDF\'s own subject typed back: no change');

  // A text area grows to its lines and then scrolls: one line 56 px, each line more adds its height, three at most.
  const high = () => field(page, 'Title').evaluate((el) => ({ h: el.closest('.ui-field-box').getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight), scrolls: el.scrollHeight > el.clientHeight }));
  const one = await high();
  eq(Math.round(one.h), 56, 'one line is a well 56 px high, as the author field beside it');
  await typeInto(page, 'Title', 'word '.repeat(120));
  const many = await high();
  eq([Math.round(many.h), many.scrolls], [Math.round(one.h + 2 * many.line), true], 'the title stops at three lines and scrolls');
  await typeInto(page, 'Title', 'Quarterly Report');
  eq(Math.round((await high()).h), 56, 'and shrinks back');
  await checkNoSideways(page, `${browser} ${size}: the form`);
}

async function checkNoSideways(page, what) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(overflow <= 0, `${what}: nothing scrolls sideways (${overflow} px)`);
}

/** Remove all info and its Undo: what is kept for it, what is forgotten, where the focus goes. */
async function removingAndUndoing(page, { touch, size }) {
  // Typed first, then Remove all info: the title is emptied; what was typed is kept for Undo.
  await typeInto(page, 'Title', 'Draft');
  await press(page, '.docinfo-remove .ui-btn', { touch });
  const gone = await form(page);
  eq(Object.values(gone.fields).map((f) => f.value), ['', '', '', ''], `${size}: every field emptied`);
  eq(gone.removing, S.removing, 'the note takes the button\'s place');
  ok(!gone.removeButton, 'the button has gone');
  eq([gone.rows.Created, gone.rows.Changed, gone.rows['Made with']], [S.willGo, S.willGo, S.willGo], 'what goes says so');
  eq([gone.rows.Pages, gone.rows['PDF version']], ['3', '1.7'], 'what stays is shown');
  eq(gone.fields.Keywords.help, S.hint, 'the keywords keep their hint');
  eq(await focused(page), 'Undo', 'the focus moves to Undo, where the button was');
  ok(!(await mainButton(page).isDisabled()), 'Save is on');
  await themes(page, `removing-${size}`);
  // Typed after it is forgotten by Undo.
  await typeInto(page, 'Author', 'Someone');
  await press(page, 'role=button[name="Undo"]', { touch });
  const back = await form(page);
  eq(Object.values(back.fields).map((f) => f.value), ['Draft', 'asha rao', 'Finance', 'finance, report, q3'], 'Undo: the title as typed before, what was typed since forgotten');
  eq(back.rows.Created, await dateText(page, CREATED), 'the dates are back');
  ok(back.removeButton && !back.removing, 'the button is back');
  eq(await focused(page), 'Remove all info', 'the focus goes back to the button');
  ok(!(await mainButton(page).isDisabled()), 'the title typed still counts');
  await typeInto(page, 'Title', 'Quarterly Report');
  ok(await mainButton(page).isDisabled(), 'put back: off');
  // Nothing typed: Remove all info alone is a change, and Undo takes it back.
  await press(page, '.docinfo-remove .ui-btn', { touch });
  ok(!(await mainButton(page).isDisabled()), 'Remove all info alone turns Save on');
  await press(page, 'role=button[name="Undo"]', { touch });
  ok(await mainButton(page).isDisabled(), 'and Undo turns it off');
}

/** A second PDF starts clean, and the first one's choices don't follow it either way. */
async function secondPdf(page, fx, { touch, size, browser }) {
  await typeInto(page, 'Title', 'Draft');
  await press(page, '.docinfo-remove .ui-btn', { touch });
  // Kept: the PDF and what was done to it stay.
  await pickAnother(page, null, { touch, discard: false });
  let now = await form(page);
  ok(now.removing && now.card === 'Report.pdf' && !now.off, `${browser} ${size}: Keep leaves the PDF with its Remove all info`);
  // Discarded: the second PDF has its own info and nothing of the first's.
  await pickAnother(page, asFile('Other.pdf', fx.other), { touch, discard: true });
  await loaded(page, 'Other.pdf');
  now = await form(page);
  eq(Object.values(now.fields).map((f) => f.value), ['', '', '', ''], 'the second PDF has no info of the first\'s');
  eq([now.removing, now.removeButton, now.signed], [null, true, null], 'Remove all info is not chosen for it');
  eq([now.rows.Created, now.rows.Changed, now.rows['Made with'], now.rows.Pages], [S.notSet, S.notSet, S.notSet, '2'], 'a PDF with no info says Not set');
  eq([now.name, now.off], ['Other_info', true], 'its own file name, Save off');
  // Remove all info on a PDF that has nothing: "Not set" stays, and it can be saved (it is still a change).
  await press(page, '.docinfo-remove .ui-btn', { touch });
  eq([(await form(page)).rows.Created, (await form(page)).rows['Made with']], [S.notSet, S.notSet], 'a row with no value keeps Not set');
  await press(page, 'role=button[name="Undo"]', { touch });
  // Back to the first: nothing was kept for it, and nothing asks (nothing differs).
  await pickAnother(page, asFile('Report.pdf', fx.report), { touch });
  await loaded(page, 'Report.pdf');
  now = await form(page);
  eq(Object.values(now.fields).map((f) => f.value), Object.values(REPORT), 'the first PDF again: its own info, not what was typed');
  eq([now.removing, now.off, now.name], [null, true, 'Report_info'], 'not removing, Save off, its own name');
}

/** What is saved: the fields changed and no more; the result; back to the form as it was. */
async function savingAndRemoving(page, { touch, size, browser }) {
  await typeInto(page, 'Title', 'A new title');
  await typeInto(page, 'Author', '');
  await typeInto(page, 'Keywords', 'x, y;z');
  const [made] = await runTool(page, { touch });
  eq(await page.textContent('.ui-result-heading'), S.ready, 'the result');
  eq(made.name, 'Report_info.pdf', 'named as the field said');
  eq(await resultNotes(page), [], 'no note when nothing was dropped');
  const saved = await inspect(made.bytes);
  eq([saved.info.Title, 'Author' in saved.info, saved.info.Subject, saved.info.Keywords], ['A new title', false, 'Finance', 'x, y;z'], `${browser} ${size}: only the fields changed changed`);
  eq([saved.info.Creator, saved.info.Producer, saved.info.CreationDate, saved.info.ModDate, saved.info.Department],
    ['Microsoft Word', 'macOS Quartz PDFContext', "D:20261112153012+05'30'", 'D:20261113090000Z', 'SecretDept'], 'the apps, the dates and the PDF\'s own entry as they were');
  ok(saved.hasXmp && saved.xmpText.includes('SecretRights') && saved.xmpText.includes('A new title'), 'the XMP packet kept, with the new title in it');
  eq(saved.pages, 3, 'three pages');

  // Back: the form as it was left, and a second save goes the same way.
  await backToEditing(page, { touch });
  const again = await form(page);
  eq([again.fields.Title.value, again.fields.Author.value, again.fields.Keywords.value, again.off], ['A new title', '', 'x, y;z', false], 'back to the form as it was left');

  // Remove all info, then a title: the title is the only info the PDF has.
  await press(page, '.docinfo-remove .ui-btn', { touch });
  await typeInto(page, 'Title', 'Only this');
  const [bare] = await runTool(page, { touch });
  const left = await inspect(bare.bytes);
  eq(left.info, { Title: 'Only this' }, `${size}: Remove all info leaves the typed title alone`);
  ok(!left.hasXmp, 'no XMP packet');
  for (const secret of ['SecretDept', 'SecretRights', 'SecretPiece', 'Microsoft Word', 'macOS Quartz']) ok(!left.text.includes(secret), `no ${secret} in the file`);
  ok(!/PieceInfo/.test(left.text), 'no /PieceInfo');
  eq(left.pages, 3, 'its pages stay');
  await backToEditing(page, { touch });
}

/** Leaving with something typed asks; with nothing that differs it doesn't. */
async function leaving(page, fx, { touch }) {
  await openTool(page, base(page));
  await pick(page, asFile('Report.pdf', fx.report), { touch });
  await loaded(page, 'Report.pdf');
  await typeInto(page, 'Title', 'Typed');
  await press(page, '.onepdf .ui-topbar-nav', { touch });
  await page.waitForSelector('dialog[open]');
  eq(await page.textContent('dialog[open] .ui-dialog-title'), S.discard, 'leaving with a title typed asks');
  await press(page, 'dialog[open] .ui-btn:has-text("Keep")', { touch });
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  eq((await form(page)).fields.Title.value, 'Typed', 'Keep: the form is as it was');
  await typeInto(page, 'Title', 'Quarterly Report');
  await press(page, '.onepdf .ui-topbar-nav', { touch });
  await page.waitForSelector('#app .screen[data-route="home"]', { timeout: 10000 });
  checks++;
}

/** A signed PDF says so (and the next PDF doesn't); its save makes a new PDF. */
async function signedPdfs(page, fx, { touch }) {
  await openTool(page, base(page));
  await pick(page, asFile('Signed.pdf', fx.signed), { touch });
  await loaded(page, 'Signed.pdf');
  const f = await form(page);
  eq(f.signed, S.signed, 'a signed PDF says that saving breaks its signature');
  eq(f.fields.Title.value, 'Signed contract', 'and shows its info');
  await pickAnother(page, asFile('Other.pdf', fx.other), { touch });
  await loaded(page, 'Other.pdf');
  eq((await form(page)).signed, null, 'the next PDF has no such note');
}

/** A password asked for; the saved PDF has none, and the info of a trailer in a cross-reference stream is there. */
async function lockedPdf(page, fx, { touch }) {
  await openTool(page, base(page));
  await pick(page, asFile('Locked.pdf', fx.locked), { touch });
  await page.waitForSelector('dialog[open] input[type="password"]');
  await page.fill('dialog[open] input[type="password"]', 'user');
  await press(page, 'dialog[open] .ui-btn:has-text("Open PDF")', { touch });
  await loaded(page, 'Locked.pdf');
  const f = await form(page);
  eq([f.fields.Title.value, f.fields.Author.value], ['SecretTitle', 'SecretAuthor Renée'], 'the info of a locked PDF is read with its password');
  eq(f.rows.Pages, '1', 'one page');
  await typeInto(page, 'Title', 'Unlocked');
  const [made] = await runTool(page, { touch });
  ok(made.passwordRemoved, 'told the password went');
  eq(await resultNotes(page), [S.noPassword], 'says so');
  const saved = await inspect(made.bytes);
  eq([saved.encrypted, saved.info.Title, saved.info.Author, saved.info.Producer], [false, 'Unlocked', 'SecretAuthor Renée', 'SecretProducer'], 'no password, the new title, the rest as it was');
}

/** Info an XMP packet holds under another name is shown, and goes when its field is changed. */
async function xmpNames(page, fx, { touch }) {
  await openTool(page, base(page));
  await pick(page, asFile('Distiller.pdf', fx.xmp), { touch });
  await loaded(page, 'Distiller.pdf');
  eq(await values(page), ['Secret merger plan', 'Jane Doe', 'Layoffs in Q3', 'merger'], 'the fields show what the packet holds under its other names');
  await typeInto(page, 'Author', 'Anonymous');
  const [made] = await runTool(page, { touch });
  const saved = await inspect(made.bytes);
  ok(!saved.text.includes('Jane Doe'), 'the old author is in the file under no name');
  ok(saved.xmpText.includes('Anonymous') && saved.xmpText.includes('Secret merger plan'), 'the new author, and the title kept');
  eq(saved.info.Author, 'Anonymous', 'the new author is in /Info too');
}

/** An unreadable XMP packet is dropped, and the result says so. */
async function droppedPacket(page, fx, { touch }) {
  await openTool(page, base(page));
  await pick(page, asFile('Packet.pdf', fx.badXmp), { touch });
  await loaded(page, 'Packet.pdf');
  await typeInto(page, 'Title', 'Changed');
  const [made] = await runTool(page, { touch });
  eq(await resultNotes(page), [S.dropped], 'the result says some extra info was left out');
  const saved = await inspect(made.bytes);
  eq([saved.info.Title, saved.hasXmp], ['Changed', false], 'the packet is gone, the title is there');
}

/** A value too long for its field shows cut, and is saved whole unless it is touched. */
async function longTitle(page, fx, { touch, browser }) {
  await openTool(page, base(page));
  await pick(page, asFile('Long.pdf', fx.long), { touch });
  await loaded(page, 'Long.pdf');
  let f = await form(page);
  eq([f.fields.Title.value.length, f.fields.Title.help], [2000, S.cut], 'the title shows its first 2000 characters, with the note');
  ok(await mainButton(page).isDisabled(), 'nothing differs yet');
  // The title put back as it showed is no change (a value cut where it may end in a space is compared cleaned).
  await typeInto(page, 'Title', f.fields.Title.value);
  ok(await mainButton(page).isDisabled(), `${browser}: the title as shown, typed again, is no change`);
  // Another field changed: the long title stays whole.
  await typeInto(page, 'Author', 'Changed');
  const [kept] = await runTool(page, { touch });
  eq((await inspect(kept.bytes)).info.Title, LONG_TITLE, 'the title of 2500 characters is saved whole when it was not touched');
  await backToEditing(page, { touch });
  // The title touched: only what shows is kept.
  await field(page, 'Title').evaluate((el) => { el.focus(); el.setSelectionRange(0, 0); });
  await page.keyboard.type('Z');
  f = await form(page);
  eq([f.fields.Title.value.length, f.fields.Title.value[0]], [2000, 'Z'], 'a letter at the start pushes the end off: 2000 characters');
  const [cut] = await runTool(page, { touch });
  const title = (await inspect(cut.bytes)).info.Title;
  eq([title.length, title.startsWith('Zabc')], [2000, true], 'saved as it shows');
  await backToEditing(page, { touch });
  // Under Remove all info the note goes (nothing is kept of it).
  await press(page, '.docinfo-remove .ui-btn', { touch });
  eq((await form(page)).fields.Title.help, '', 'under Remove all info the title has no note about being cut');
  await press(page, 'role=button[name="Undo"]', { touch });
  eq((await form(page)).fields.Title.help, S.cut, 'and Undo brings it back');
}

/** A date that isn't one is shown as the PDF writes it; one name twice is one name. */
async function oddInfo(page, fx, { touch }) {
  await openTool(page, base(page));
  await pick(page, asFile('Odd.pdf', fx.odd), { touch });
  await loaded(page, 'Odd.pdf');
  const f = await form(page);
  eq([f.rows.Created, f.rows.Changed, f.rows['Made with']], ['yesterday', S.notSet, 'Same App'], 'a date that is no date as written, a missing one Not set, one name once');
  await press(page, '.docinfo-remove .ui-btn', { touch });
  eq((await form(page)).rows.Created, S.willGo, 'a date that is no date goes too');
}

/** Info that can't be read: said, the PDF stays on its sheet to be removed or replaced. */
async function unreadable(browser, fx, { touch }) {
  await withPage(async (page, url) => {
    // The engine's read of the info fails (as for a PDF pdf.js opens and pdf-lib can't).
    await page.route('**/engine/docinfo.js', async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        'export async function readDocumentInfo(input, options = {}, hooks = {}) {',
        'export async function readDocumentInfo(input, options = {}, hooks = {}) {\n  throw new UserError(\'pdf_import_failed\');',
      );
      await route.fulfill({ response, body });
    });
    await openTool(page, url);
    await pick(page, asFile('Report.pdf', fx.report), { touch });
    await loaded(page, 'Report.pdf');
    const f = await form(page);
    eq([f.failed, f.off, Object.keys(f.fields).length], [S.failed, true, 0], 'the unreadable info is said in the form, Save stays off');
    await page.waitForFunction((t) => [...document.querySelectorAll('.ui-snackbar-text')].some((n) => n.textContent === t), S.failed);
    checks++;
    // The sheet's × still takes the PDF away.
    await press(page, '.onepdf-card .ui-icon-btn', { touch });
    await page.waitForSelector('.ui-empty');
    checks++;
  }, { viewport: touch ? PHONE : DESKTOP, browser });
}

async function testTool(page, url, fx, opts) {
  const { size, full } = opts;
  await readingAndTyping(page, url, fx, opts);
  await removingAndUndoing(page, opts);
  await secondPdf(page, fx, opts);
  await savingAndRemoving(page, opts);
  console.log(`ok ${opts.browser} ${size}: read, typed, removed, saved`);
  if (!full) return;
  await leaving(page, fx, opts);
  await signedPdfs(page, fx, opts);
  await lockedPdf(page, fx, opts);
  await xmpNames(page, fx, opts);
  await droppedPacket(page, fx, opts);
  await longTitle(page, fx, opts);
  await oddInfo(page, fx, opts);
  console.log(`ok ${opts.browser} ${size}: signed, locked, packets, long values`);
}

// ---------------------------------------------------------------------------------------------

const fx = await fixtures();
const started = Date.now();
const runs = [];
if (!OTHERS) {
  runs.push(['chromium phone', () => withPage((page, url) => testTool(page, url, fx, { touch: true, wide: false, size: 'phone', browser: 'chromium', full: true }), { viewport: PHONE })]);
  runs.push(['chromium desktop', () => withPage((page, url) => testTool(page, url, fx, { touch: false, wide: true, size: 'desktop', browser: 'chromium', full: true }), { viewport: DESKTOP })]);
  runs.push(['chromium unreadable', () => unreadable('chromium', fx, { touch: false })]);
}
if (!QUICK) {
  for (const browser of ['firefox', 'webkit']) {
    runs.push([`${browser} desktop`, () => withPage((page, url) => testTool(page, url, fx, { touch: false, wide: true, size: 'desktop', browser, full: false }), { viewport: DESKTOP, browser })]);
  }
}
for (const [name, run] of runs) {
  const at = Date.now();
  await run();
  console.log(`${name}: ${Math.round((Date.now() - at) / 1000)} s`);
}
console.log(`document-info-ui: ${checks} checks passed in ${Math.round((Date.now() - started) / 1000)} s`);
