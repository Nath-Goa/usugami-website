// Loading and saving PDFs (site/app/js/engine/pdf-common.js and the pdf-lib wrapper,
// site/app/js/lib/pdf-lib.js), with Node only, no browser:
// - an object pdf-lib can't read (a number with an exponent or two minus signs, an uncompressed
//   stream whose data says "stream") is read again when the PDF is opened, so the tools see
//   into it and nothing it refers to is dropped when the PDF is saved;
// - one unreadable object in an object stream doesn't lose the objects after it (pages);
// - what an object that stays unreadable refers to is kept;
// - saving takes time in proportion to the number of objects;
// - a PDF saved with a password (saveProtected) has nothing readable in it without the password,
//   and everything in it with the password; nothing is written when that can't be promised.
//
//   node tests/pdf-common.test.mjs
import { deflateSync } from 'node:zlib';
import { assert, fixture } from './harness.mjs';
import { loadPdf, savePdf, saveProtected } from '../site/app/js/engine/pdf-common.js';
import { viewerPages } from '../site/app/js/engine/flatten/pages.js';
import {
  PDFDocument, PDFDict, PDFName, PDFRef, PDFNumber, PDFRawStream, PDFInvalidObject, PDFArray, PDFString,
  PDFHexString, PDFWriter, PDFStreamWriter, PDFObjectParser, PDFSecurity, PDFCrossRefStream, PDFObjectStreamParser,
  pdfLibMended, pdfLibIsMended,
} from '../site/app/js/lib/pdf-lib.js';
import { PasswordError, UserError } from '../site/app/js/core/errors.js';
import { walk, longStrings, readableIn, differences, asLiteral } from './pdf-walk.mjs';

const started = Date.now();
let count = 0;
async function test(name, fn) {
  const t = Date.now();
  // pdf-lib says on the console each time it meets an object it can't read: not news here.
  const warn = console.warn;
  console.warn = () => {};
  try {
    await fn();
  } finally {
    console.warn = warn;
  }
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}
const eq = (actual, expected, message) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  assert(a === b, `${message}: ${a} should be ${b}`);
};
const latin1 = (text) => Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
const N = (name) => PDFName.of(name);

/**
 * A PDF written by hand: `objects` maps an object number to its text (or to bytes), in the order
 * given; object 1 is the catalog. A classic cross-reference table, as old writers make.
 */
function pdfOf(objects, { version = '1.4' } = {}) {
  const parts = [latin1(`%PDF-${version}\n%\xe2\xe3\xcf\xd3\n`)];
  let at = parts[0].length;
  const offsets = new Map();
  for (const [number, body] of objects) {
    offsets.set(number, at);
    const bytes = [latin1(`${number} 0 obj\n`), typeof body === 'string' ? latin1(body) : body, latin1('\nendobj\n')];
    for (const b of bytes) {
      parts.push(b);
      at += b.length;
    }
  }
  const size = Math.max(...offsets.keys()) + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) xref += offsets.has(n) ? `${String(offsets.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
  parts.push(latin1(`${xref}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const stream = (dict, data) => {
  const bytes = typeof data === 'string' ? latin1(data) : data;
  const out = new Uint8Array(dict.length + 8 + bytes.length + 11);
  out.set(latin1(`${dict}\nstream\n`));
  out.set(bytes, dict.length + 8);
  out.set(latin1('\nendstream'), dict.length + 8 + bytes.length);
  return out;
};

/** A page whose content draws the form /Fm, and the form's own font; `form` is the form's object text or bytes. */
const withForm = (form, more = []) => pdfOf([
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /XObject << /Fm 5 0 R >> >> /Contents 4 0 R >>'],
  [4, stream('<< /Length 9 >>', 'q /Fm Do Q')],
  [5, form],
  [6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ...more,
]);

/** The text of every object of the PDF `bytes` as saved: what is, and isn't, in the file. */
async function saved(bytes) {
  const doc = await loadPdf(bytes);
  const out = await savePdf(doc, { objectStreams: false });
  return { doc, out, text: Buffer.from(out).toString('latin1') };
}

await test('the pdf-lib wrapper\'s five replacements are in place', async () => {
  assert(pdfLibMended && pdfLibIsMended(), 'pdf-lib has changed: site/app/js/lib/pdf-lib.js replaces PDFCrossRefStream.appendEntry, PDFObjectStreamParser.parseIntoContext, PDFWriter.encrypt, PDFObjectParser.parseDictOrStream and PDFObjectParser.parseString, which must be looked at again');
});

await test('an object with a number viewers read and PDF doesn\'t have (1.0E-4, 6.1e-17, --5) is read when the PDF is opened', async () => {
  const form = stream('<< /Type /XObject /Subtype /Form /BBox [0 0 100 --5] /Matrix [1.0E-4 0 0 1 6.1e-17 0] /Resources << /Font << /F1 6 0 R >> >> /PieceInfo << /App << /Note (1e-05 stays text) /Hex <1e05> /Scale 2.5E+3 >> >> /Length 30 >>',
    'BT /F1 12 Tf (1e-05 too) Tj ET');
  // pdf-lib alone keeps the form as bytes it can't read.
  const raw = await PDFDocument.load(withForm(form), { updateMetadata: false, throwOnInvalidObject: false });
  assert(raw.context.lookup(PDFRef.of(5, 0)) instanceof PDFInvalidObject, 'pdf-lib can\'t read the form by itself');
  const { doc, text } = await saved(withForm(form));
  const read = doc.context.lookup(PDFRef.of(5, 0));
  assert(read instanceof PDFRawStream, 'the form is read as a stream');
  eq(read.dict.lookup(N('BBox'), PDFArray).asArray().map((v) => v.asNumber()), [0, 0, 100, -5], 'two minus signs are one');
  eq(read.dict.lookup(N('Matrix'), PDFArray).asArray().map((v) => v.asNumber()), [0.0001, 0, 0, 1, 6.1e-17, 0], 'numbers with an exponent');
  const app = read.dict.lookup(N('PieceInfo'), PDFDict).lookup(N('App'), PDFDict);
  eq([app.lookup(N('Note')).asString(), app.lookup(N('Hex')).asString(), app.lookup(N('Scale'), PDFNumber).asNumber()], ['1e-05 stays text', '1e05', 2500], 'strings are left as they are');
  eq(Buffer.from(read.contents).toString('latin1'), 'BT /F1 12 Tf (1e-05 too) Tj ET', 'the stream\'s data is untouched');
  assert(text.includes('/BaseFont /Helvetica'), 'the font only the form uses is still in the saved PDF');
  assert(!/[0-9][eE][-+]?[0-9]+ 0 0 1/.test(text), 'the saved PDF writes the numbers the PDF way');
});

await test('an uncompressed stream whose length is a reference and whose data says "stream" is read by its length', async () => {
  const data = 'BT /F1 12 Tf (Upstream approved) Tj ET';
  const form = stream('<< /Type /XObject /Subtype /Form /BBox [0 0 100 50] /Resources << /Font << /F1 6 0 R >> >> /Length 7 0 R >>', data);
  const bytes = withForm(form, [[7, String(data.length)]]);
  const raw = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  assert(raw.context.lookup(PDFRef.of(5, 0)) instanceof PDFInvalidObject, 'pdf-lib can\'t read the form by itself');
  const { doc, text } = await saved(bytes);
  const read = doc.context.lookup(PDFRef.of(5, 0));
  assert(read instanceof PDFRawStream, 'the form is read as a stream');
  eq(Buffer.from(read.contents).toString('latin1'), data, 'all of its data, and no more');
  assert(text.includes('/BaseFont /Helvetica'), 'its font is still in the saved PDF');
});

await test('what an object that stays unreadable refers to is kept when the PDF is saved', async () => {
  // A key without a value: no viewer's way of reading it is certain, so it stays as it is written.
  const form = stream('<< /Type /XObject /Subtype /Form /BBox [0 0 100 50] /Resources << /Font << /F1 6 0 R >> >> /Odd /Length 30 >>', 'BT /F1 12 Tf (still here!!) Tj ET');
  const { doc, text } = await saved(withForm(form));
  assert(doc.context.lookup(PDFRef.of(5, 0)) instanceof PDFInvalidObject, 'the form stays as its bytes');
  assert(text.includes('/BaseFont /Helvetica'), 'the font it refers to is still in the saved PDF');
  assert(text.includes('(still here!!)'), 'and so is the form');
});

await test('a page with a damaged byte in its dictionary, which viewers pass over, isn\'t left out', async () => {
  // A key without its slash, a font name broken in two, something else in an array.
  const odd = [
    '<< /Type /Page /Parent 2 0 R oResources << >> /MediaBox [0 0 310 200] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F-7 98 6 0 R >> >> /MediaBox [0 0 310 200] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [ \xb0 0 0 310 200 ] >>',
  ];
  for (const page of odd) {
    const bytes = pdfOf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>'],
      [4, page],
      [5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] >>'],
    ]);
    const { doc, out } = await saved(bytes);
    eq(doc.getPageCount(), 3, `${page}: every page is there`);
    eq((await loadPdf(out)).getPageCount(), 3, `${page}: and in the PDF saved`);
  }
  // Not where the damage is in what the page draws: it isn't written back as a blank page.
  const blank = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 310 200] /Contents [8 . R] >>';
  const bytes = pdfOf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [4 0 R] /Count 1 >>'],
    [4, blank],
  ]);
  assert(!((await loadPdf(bytes)).context.lookup(PDFRef.of(4)) instanceof PDFDict), 'a damaged content entry is not guessed at');
});

await test('pages under a tree node without its type, and a page with no size anywhere, can be drawn on', async () => {
  const bytes = pdfOf([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Kids [7 0 R] /Count 2 >>'],
    [7, '<< /Parent 2 0 R /Kids [3 0 R 4 0 R] /Count 2 >>'],
    [3, '<< /Parent 7 0 R /MediaBox [0 0 300 200] >>'],
    [4, '<< /Type /Page /Parent 7 0 R >>'],
  ]);
  const doc = await loadPdf(bytes);
  const pages = viewerPages(doc);
  // What the tools ask of a page: each walks the page's parents.
  eq(pages.map((p) => [p.getSize().width, p.getRotation().angle]), [[300, 0], [612, 0]], 'sizes; US Letter where there is none');
  eq(doc.getPages().length, 2, 'pdf-lib finds the same pages');
});

/** A three-page PDF whose page objects are in an object stream, after an object written `odd`. */
function inObjectStream(odd) {
  const members = [
    [10, `<< /Producer (Test) /Scale ${odd} >>`],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>'],
    [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 310 200] >>'],
    [5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] >>'],
  ];
  let offset = 0;
  const head = [];
  for (const [number, body] of members) {
    head.push(`${number} ${offset}`);
    offset += body.length + 1;
  }
  const first = head.join(' ').length + 1;
  const content = deflateSync(Buffer.from(`${head.join(' ')}\n${members.map(([, body]) => body).join('\n')}\n`, 'latin1'));
  return pdfOf([
    [1, '<< /Type /Catalog /Pages 2 0 R /PieceInfo 10 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>'],
    [6, stream(`<< /Type /ObjStm /N ${members.length} /First ${first} /Filter /FlateDecode /Length ${content.length} >>`, content)],
  ], { version: '1.5' });
}

await test('one unreadable object in an object stream doesn\'t lose the objects after it', async () => {
  for (const odd of ['1.0E-4', 'True']) {
    const bytes = inObjectStream(odd);
    const { doc, out } = await saved(bytes);
    eq(doc.getPageCount(), 3, `${odd}: every page is there`);
    const again = await loadPdf(out);
    eq(again.getPages().map((p) => p.getWidth()), [300, 310, 320], `${odd}: and in the PDF saved`);
    const piece = doc.context.lookup(PDFRef.of(10, 0));
    if (odd === '1.0E-4') eq(piece.lookup(N('Scale'), PDFNumber).asNumber(), 0.0001, 'the object with the number is read too');
    else assert(piece instanceof PDFInvalidObject, 'the object that can\'t be read stays as its bytes');
  }
});

await test('a PDF whose object stream can\'t be read at all, with objects missing for it, is refused', async () => {
  const good = inObjectStream('1');
  // The stream's data damaged: nothing in it can be read, and the pages are in it.
  const text = Buffer.from(good).toString('latin1');
  const at = text.indexOf('stream\n', text.indexOf('/ObjStm')) + 7;
  const damaged = good.slice();
  damaged.fill(0x41, at, at + 20);
  let refused = null;
  const warn = console.warn;
  try {
    await loadPdf(damaged);
  } catch (e) {
    refused = e;
  } finally {
    console.warn = warn;
  }
  assert(refused instanceof UserError && refused.key === 'pdf_import_failed', `refused as a PDF that can't be opened: ${refused}`);
});

await test('saving takes time in proportion to the number of objects', async () => {
  const make = async (objects) => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage([200, 200]);
    const ctx = doc.context;
    const kids = [];
    for (let i = 0; i < objects; i++) kids.push(ctx.register(ctx.obj({ S: 'P', K: i })));
    doc.catalog.set(N('Notes'), ctx.register(ctx.obj(kids)));
    return doc;
  };
  const time = async (objects) => {
    let best = Infinity;
    for (let run = 0; run < 2; run++) {
      const doc = await make(objects);
      const t = performance.now();
      await savePdf(doc);
      best = Math.min(best, performance.now() - t);
    }
    return best;
  };
  await time(2000);
  const small = await time(25000);
  const large = await time(100000);
  // Four times the objects: about four times the time. (pdf-lib by itself: about sixteen.)
  assert(large < small * 9, `100,000 objects took ${Math.round(large)} ms, 25,000 took ${Math.round(small)} ms`);
});

// ---------------------------------------------------------------------------------------------
// Saving with a password.

const PASSWORD = 'open sesame 42';
const S = (text) => PDFString.of(text);
const load = (bytes, password) => loadPdf(bytes, { password, unmark: false });
const protect = async (bytes, password = PASSWORD, sourcePassword) => saveProtected(await load(bytes, sourcePassword), password);
const rejection = async (promise) => {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  return null;
};
const isFailure = (e) => e instanceof UserError && e.key === 'pdf_process_failed' && e.message === 'pdf_process_failed' && !e.cause;

/**
 * Protects `bytes` and checks the whole document: nothing of it can be read without the password,
 * all of it is there with it. `sourcePassword`: the source's own.
 */
async function proof(name, bytes, { sourcePassword, atLeast = 1 } = {}) {
  const source = walk(await load(bytes, sourcePassword));
  assert(longStrings(source).length >= atLeast, `${name}: ${longStrings(source).length} strings to look for, expected ${atLeast}`);
  const out = await protect(bytes, PASSWORD, sourcePassword);
  eq(readableIn(out, source), [], `${name}: strings readable without the password`);
  const file = Buffer.from(out);
  for (const [path, data] of source.streams) {
    // The data as it was, or the start of it, is nowhere in the file.
    if (data.length >= 16) assert(!file.includes(data.subarray(0, 16)), `${name}: the data of ${path} is readable`);
  }
  const again = walk(await load(out, PASSWORD));
  eq(differences(source, again), [], `${name}: the same strings and streams with the password`);
  for (const wrong of [undefined, 'open sesame 43']) {
    const e = await rejection(load(out, wrong));
    assert(e instanceof PasswordError, `${name}: with ${wrong}: ${e}`);
  }
  return out;
}

const save = (doc, objectStreams) => doc.save({ useObjectStreams: objectStreams, addDefaultPage: false, updateFieldAppearances: false });
const newDoc = () => PDFDocument.create({ updateMetadata: false });

async function formSource(objectStreams) {
  const doc = await newDoc();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  const name = form.createTextField('applicant.fullname');
  name.setText('Marker Ada Lovelace (née Byron) \\ 1815');
  name.addToPage(page, { x: 10, y: 300, width: 300, height: 30 });
  const list = form.createDropdown('applicant.country');
  list.setOptions(['Marker Ruritania', 'Marker Zubrowka']);
  list.select('Marker Zubrowka');
  list.addToPage(page, { x: 10, y: 250, width: 300, height: 30 });
  form.createCheckBox('applicant.agrees').addToPage(page, { x: 10, y: 200, width: 20, height: 20 });
  page.drawText('Marker words drawn on the page', { x: 10, y: 100, size: 12 });
  doc.setTitle('Marker form title');
  doc.setAuthor('Marker form author');
  return doc.save({ useObjectStreams: objectStreams, addDefaultPage: false });
}

async function notesSource(objectStreams) {
  const doc = await newDoc();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;
  page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 20, 20], Contents: S('Marker comment in the margin'), T: PDFHexString.fromText('Marker reviewer'), NM: S('note-0001'), M: S('D:20260101000000Z') })));
  page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 30, 20, 50], A: { S: 'URI', URI: S('https://marker.invalid/secret-link') } })));
  const outlines = ctx.nextRef();
  const item = ctx.register(ctx.obj({ Title: PDFHexString.fromText('Marker bookmark été'), Parent: outlines, Dest: [page.ref, 'Fit'] }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  doc.catalog.set(N('Outlines'), outlines);
  doc.catalog.set(N('PageLabels'), ctx.obj({ Nums: [0, { P: S('Marker-prefix-') }] }));
  await doc.attach(latin1('Marker data of the attached file'), 'marker-attachment.txt', { mimeType: 'text/plain', description: 'Marker description of the file' });
  doc.addJavaScript('marker-script-name', 'app.alert("Marker script")');
  doc.setSubject('Marker subject');
  doc.setKeywords(['Marker keyword']);
  // An object that is a string by itself, and one that is an array of them.
  doc.catalog.set(N('MarkerOne'), ctx.register(S('Marker string that is an object')));
  doc.catalog.set(N('MarkerMany'), ctx.register(ctx.obj([S('Marker string in an array'), [PDFHexString.fromText('Marker nested')]])));
  return save(doc, objectStreams);
}

const XMP = "<x:xmpmeta xmlns:x='adobe:ns:meta/'>MarkerXmp-77</x:xmpmeta>";

async function pictureSource(objectStreams) {
  const doc = await newDoc();
  const page = doc.addPage([400, 400]);
  const ctx = doc.context;
  const image = ctx.register(ctx.stream(Uint8Array.from({ length: 64 }, (_, i) => i % 4), {
    Type: 'XObject', Subtype: 'Image', Width: 8, Height: 8, BitsPerComponent: 8,
    ColorSpace: ['Indexed', 'DeviceRGB', 3, S('PALETTEmarker')],
  }));
  page.node.setXObject(N('Im0'), image);
  page.node.addContentStream(ctx.register(ctx.stream('q 100 0 0 100 0 0 cm /Im0 Do Q BI /W 1 /H 1 /CS [/I /RGB 0 (INLINEmarker)] /BPC 8 ID \0 EI')));
  doc.catalog.set(N('Lang'), S('en-MARKER-lang'));
  doc.catalog.set(N('Metadata'), ctx.register(ctx.stream(XMP, { Type: 'Metadata', Subtype: 'XML' })));
  doc.setTitle('Marker picture title');
  return save(doc, objectStreams);
}

for (const [name, make] of [['a form with values', formSource], ['comments, bookmarks, a file, a script', notesSource], ['an Indexed palette, XMP, a language', pictureSource]]) {
  await test(`protected: ${name}, from a source with and without object streams`, async () => {
    for (const objectStreams of [true, false]) await proof(`${name} (${objectStreams ? 'with' : 'without'} object streams)`, await make(objectStreams), { atLeast: 3 });
  });
}

await test('protected: the repository\'s own PDFs', async () => {
  for (const file of ['redact/libreoffice-letter.pdf', 'redact/cairo-cid-v1.pdf', 'redact/inter-type1.pdf', 'redact/split-subsets-order.pdf']) {
    await proof(file, new Uint8Array(await fixture(file)), { atLeast: 0 });
  }
});

await test('protected: files that had a password already (RC4, AES-128 and AES-256 from other writers, and our own)', async () => {
  for (const file of ['flatten-locked.pdf', 'flatten-locked-rc4.pdf']) await proof(file, new Uint8Array(await fixture(file)), { sourcePassword: 'secret' });
  await proof('metadata_in_clear.pdf', new Uint8Array(await fixture('metadata_in_clear.pdf')), { sourcePassword: 'old128', atLeast: 3 });
  const locked = await protect(await notesSource(true), 'the first one');
  const out = await proof('protected twice', locked, { sourcePassword: 'the first one', atLeast: 8 });
  assert(await rejection(load(out, 'the first one')) instanceof PasswordError, 'the old password is gone');
});

/** A file written by hand with what other writers may do: a later generation, a trailer that holds /Info itself. */
function oddSource() {
  const bytes = pdfOf([
    [1, '<< /Type /Catalog /Pages 2 0 R /Named 4 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'],
    [4, '(Marker object that is a string)'],
    [5, '[ (Marker generation three) ]'],
  ]);
  const text = Buffer.from(bytes).toString('latin1')
    .replace('5 0 obj', '5 3 obj')
    .replace('/Named 4 0 R', '/Named 4 0 R /Old 5 3 R')
    .replace('/Root 1 0 R', '/Root 1 0 R /Info << /Title (Marker title in the trailer) >>');
  return latin1(text);
}

await test('protected: a later generation, and a trailer that holds /Info itself', async () => {
  const out = await proof('by hand', oddSource(), { atLeast: 3 });
  eq((await load(out, PASSWORD)).getTitle(), 'Marker title in the trailer', 'the title');
});

await test('protected: a string object that no object stream takes is encrypted', async () => {
  const doc = await load(await notesSource(true));
  const ctx = doc.context;
  // Of a later generation: written by itself.
  const ref = PDFRef.of(ctx.largestObjectNumber + 1, 2);
  ctx.assign(ref, S('Marker string of generation two'));
  doc.catalog.set(N('MarkerTwo'), ref);
  const out = await saveProtected(doc, PASSWORD);
  assert(Buffer.from(out).includes(`${ref.objectNumber} 2 obj\n<`), 'written by itself');
  assert(!Buffer.from(out).includes('Marker string of generation two'), 'not readable');
  const again = await load(out, PASSWORD);
  eq(Buffer.from(again.context.lookup(again.catalog.get(N('MarkerTwo'))).asBytes()).toString(), 'Marker string of generation two', 'read back');
});

await test('protected: what two objects share (a page\'s resources) is encrypted once', async () => {
  const doc = await newDoc();
  const ctx = doc.context;
  const shared = ctx.obj({ Note: S('Marker shared by both'), Deeper: { List: [S('Marker shared deeper')] } });
  // One held by two page leaves (written by themselves), and by an object in an object stream.
  const first = doc.addPage([100, 100]);
  const second = doc.addPage([100, 100]);
  first.node.set(N('PieceInfo'), shared);
  second.node.set(N('PieceInfo'), shared);
  doc.catalog.set(N('Twice'), ctx.register(ctx.obj({ Held: shared, Again: shared })));
  // And a top-level object held directly as well.
  const own = ctx.obj({ Note: S('Marker top-level and direct') });
  doc.catalog.set(N('Own'), ctx.register(own));
  second.node.set(N('Direct'), own);
  const out = await saveProtected(doc, PASSWORD);
  const found = walk(await load(out, PASSWORD));
  const values = [...found.strings.values()].map(String).filter((v) => v.startsWith('Marker')).sort();
  eq(values, [...Array(4).fill('Marker shared by both'), ...Array(4).fill('Marker shared deeper'), ...Array(2).fill('Marker top-level and direct')], 'each reads as it was');
  eq(readableIn(out, found), [], 'and none without the password');
});

/** As signing leaves it, but for the signature itself: bytes a certificate could be. */
async function signedSource() {
  const contents = Buffer.alloc(512);
  contents.write('0\x82Marker certificate: CN=Marker Signer, O=Marker Company, mail=marker@example.invalid ', 'latin1');
  for (let i = 90; i < 400; i++) contents[i] = (i * 73 + 41) & 0xff;
  const doc = await newDoc();
  const page = doc.addPage([200, 200]);
  const ctx = doc.context;
  const sig = ctx.register(ctx.obj({
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', Name: S('Marker Signer'), Reason: S('Marker reason for signing'),
    ByteRange: [0, 100, 1126, 100], Contents: PDFHexString.fromBytes(contents),
  }));
  const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: S('Signature1'), V: sig, Rect: [0, 0, 0, 0], F: 132, P: page.ref }));
  page.node.addAnnot(widget);
  doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget], SigFlags: 3 }));
  return { bytes: await save(doc, true), contents };
}

await test('protected: a signature\'s /Contents is encrypted like every other string', async () => {
  const { bytes, contents } = await signedSource();
  const out = await proof('signed', bytes, { atLeast: 4 });
  const file = Buffer.from(out);
  const lower = file.toString('latin1').toLowerCase();
  for (let i = 0; i + 16 <= contents.length; i++) {
    const run = contents.subarray(i, i + 16);
    if (run.every((b) => b === 0)) continue;
    assert(!file.includes(run) && !lower.includes(run.toString('hex')), `16 bytes of the signature are readable at ${i}`);
  }
});

await test('protected: a PDF/A is protected, also PDF/A-1', async () => {
  for (const part of [1, 2]) {
    const doc = await newDoc();
    doc.addPage([100, 100]);
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>${part}</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description></rdf:RDF></x:xmpmeta>`;
    doc.catalog.set(N('Metadata'), doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));
    doc.setTitle('Marker archived');
    const bytes = await save(doc, false);
    const refusing = await load(bytes);
    let refused = false;
    try {
      refusing.encrypt({ userPassword: 'x', algorithm: 'AES-256' });
    } catch {
      refused = true;
    }
    assert(refused, 'pdf-lib itself refuses (so saveProtected goes round it)');
    await proof(`PDF/A-${part}`, bytes);
  }
});

await test('protected: the encryption dictionary is AES-256, V 5, R 6, with every permission', async () => {
  const out = await protect(await notesSource(true));
  const doc = await PDFDocument.load(out, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const ref = doc.context.trailerInfo.Encrypt;
  const dict = doc.context.lookup(ref, PDFDict);
  const get = (d, k) => d.lookup(N(k));
  eq(['Filter', 'V', 'R', 'Length', 'StmF', 'StrF', 'P'].map((k) => String(get(dict, k))), ['/Standard', '5', '6', '256', '/StdCF', '/StdCF', '-4'], 'the handler');
  const std = get(get(dict, 'CF'), 'StdCF');
  eq(['CFM', 'Length', 'AuthEvent'].map((k) => String(get(std, k))), ['/AESV3', '32', '/DocOpen'], 'the crypt filter');
  eq(['U', 'O', 'UE', 'OE', 'Perms'].map((k) => get(dict, k).asBytes().length), [48, 48, 32, 32, 16], 'the entries\' lengths');
  assert(get(dict, 'EncryptMetadata') === undefined, 'metadata is encrypted');
  const text = Buffer.from(out).toString('latin1');
  eq([text.match(/\/Filter \/Standard\b/g)?.length, new Set(text.match(/\/Encrypt \d+ \d+ R/g)).size, text.includes('/EncryptMetadata')], [1, 1, false], 'one encryption dictionary');
  assert(text.startsWith('%PDF-1.7'), 'the version that has AES-256');
  assert(!/\/Prev\b/.test(text.slice(text.lastIndexOf('/XRef'))) && text.split('startxref').length === 2, 'one whole file, nothing appended');
});

/** The salts, the /ID and every IV that can be seen in a protected file. */
async function randomValues(out) {
  const doc = await PDFDocument.load(out, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const dict = ctx.lookup(ctx.trailerInfo.Encrypt, PDFDict);
  const hexOf = (b) => Buffer.from(b).toString('hex');
  const id = Buffer.from(out).toString('latin1').match(/\/ID \[ <([0-9A-Fa-f]{32})>/)[1];
  const values = [`id ${id}`];
  for (const k of ['U', 'O']) {
    const bytes = dict.lookup(N(k)).asBytes();
    values.push(`salt ${hexOf(bytes.subarray(32, 40))}`, `salt ${hexOf(bytes.subarray(40, 48))}`);
  }
  // Read from the file itself: each stream's data begins with its IV, as does each string written
  // by itself.
  const text = Buffer.from(out).toString('latin1');
  // (The cross-reference stream is the one that is never encrypted.)
  for (const m of text.matchAll(/\nstream\n/g)) {
    if (text.slice(text.lastIndexOf(' obj\n', m.index), m.index).includes('/XRef')) continue;
    values.push(`iv ${hexOf(Buffer.from(text.slice(m.index + 8, m.index + 24), 'latin1'))}`);
  }
  const trailerless = text.replace(/\/ID \[[^\]]*\]/g, '').replace(/<<\s*\/Filter \/Standard[\s\S]*?endobj/, '');
  for (const m of trailerless.matchAll(/<([0-9A-Fa-f]{64,})>/g)) values.push(`iv ${m[1].slice(0, 32).toLowerCase()}`);
  return values;
}

await test('protected: two saves of one file with one password share no IV, salt or /ID', async () => {
  const source = await formSource(true);
  const [a, b] = [await randomValues(await protect(source)), await randomValues(await protect(source))];
  assert(a.filter((v) => v.startsWith('iv ')).length >= 8, `IVs seen: ${a.length}`);
  const all = [...a, ...b].map((v) => v.split(' ')[1]);
  eq(all.filter((v, i) => all.indexOf(v) !== i), [], 'none twice');
});

await test('protected: the random values come from crypto.getRandomValues', async () => {
  const source = await formSource(true);
  const doc = await load(source);
  const real = globalThis.crypto.getRandomValues;
  const math = Math.random;
  // Each value the number of the call that gave it: what was written must have come from here.
  let calls = 0;
  globalThis.crypto.getRandomValues = (a) => a.fill(++calls);
  Math.random = () => { throw new Error('Math.random'); };
  let out;
  try {
    out = await saveProtected(doc, PASSWORD);
  } finally {
    globalThis.crypto.getRandomValues = real;
    Math.random = math;
  }
  const values = await randomValues(out);
  const filled = values.filter((v) => !/ ([0-9a-f]{2})\1+$/i.test(v));
  eq(filled, [], 'every IV, salt and the /ID');
  eq(values.length - new Set(values.map((v) => v.split(' ')[1])).size, 0, 'a new call for each');
});

await test('protected: with one of the five replacements taken away, nothing is written', async () => {
  const source = await notesSource(true);
  for (const [owner, method] of [[PDFCrossRefStream, 'appendEntry'], [PDFObjectStreamParser, 'parseIntoContext'], [PDFWriter, 'encrypt'], [PDFObjectParser, 'parseDictOrStream'], [PDFStreamWriter, 'encrypt'], [PDFObjectParser, 'parseString']]) {
    const doc = await load(source);
    const own = Object.hasOwn(owner.prototype, method);
    const mended = owner.prototype[method];
    owner.prototype[method] = function other() {};
    let e;
    try {
      assert(!pdfLibIsMended(), `${owner.name}.${method}: noticed`);
      e = await rejection(saveProtected(doc, PASSWORD));
    } finally {
      if (own) owner.prototype[method] = mended;
      else delete owner.prototype[method];
    }
    assert(isFailure(e), `${owner.name}.${method}: ${e}`);
    assert(!doc.context.security, 'before anything is encrypted');
  }
  assert(pdfLibIsMended(), 'all back');
});

await test('protected: an object pdf-lib can\'t read refuses the PDF, one nothing refers to doesn\'t', async () => {
  const odd = '<< /Marker (not to be written readable) /Odd >>';
  const refused = withForm(stream('<< /Type /XObject /Subtype /Form /BBox [0 0 100 50] /Odd /Length 2 >>', 'qQ'));
  const e = await rejection(protect(refused));
  assert(isFailure(e), `refused: ${e}`);
  const inStream = await load(inObjectStream('True'));
  assert(inStream.context.lookup(PDFRef.of(10, 0)) instanceof PDFInvalidObject, 'unreadable, and the catalog refers to it');
  assert(isFailure(await rejection(saveProtected(inStream, PASSWORD))), 'refused also from an object stream');
  const unused = withForm(stream('<< /Type /XObject /Subtype /Form /BBox [0 0 100 50] /Length 2 >>', 'qQ'), [[9, odd]]);
  const out = await protect(unused);
  assert(!Buffer.from(out).includes('not to be written'), 'dropped with the other objects nothing refers to');
});

await test('protected: an empty password, a second save and any failure give pdf_process_failed and no more', async () => {
  const source = await notesSource(true);
  for (const password of ['', undefined, null, 42]) assert(isFailure(await rejection(saveProtected(await load(source), password))), `password ${password}`);
  const doc = await load(source);
  await saveProtected(doc, PASSWORD);
  assert(isFailure(await rejection(saveProtected(doc, PASSWORD))), 'the same document again');
  const broken = await load(source);
  broken.context.header = { getVersionString: () => { throw new Error(`words with ${PASSWORD}`); } };
  const said = [];
  const real = { ...console };
  for (const k of ['log', 'warn', 'error', 'info', 'debug']) console[k] = (...args) => said.push(args);
  let e;
  try {
    e = await rejection(saveProtected(broken, PASSWORD));
  } finally {
    Object.assign(console, real);
  }
  assert(isFailure(e) && !`${e.stack}${JSON.stringify(e)}`.includes(PASSWORD), `no words of the library's: ${e?.stack}`);
  eq(said, [], 'nothing on the console');
});

await test('protected: a clear crypt filter of the source is not carried over', async () => {
  const doc = await newDoc();
  doc.addPage([100, 100]);
  const ctx = doc.context;
  doc.catalog.set(N('Metadata'), ctx.register(ctx.stream(XMP, { Type: 'Metadata', Subtype: 'XML', Filter: ['Crypt'], DecodeParms: [{ Type: 'CryptFilterDecodeParms', Name: 'Identity' }] })));
  const out = await protect(await save(doc, true));
  assert(!Buffer.from(out).includes('MarkerXmp') && !Buffer.from(out).includes('/Crypt'), 'encrypted, and says so');
  const read = (await load(out, PASSWORD)).catalog.lookup(N('Metadata'));
  eq([Buffer.from(read.contents).toString('latin1'), read.dict.has(N('Filter')), read.dict.has(N('DecodeParms'))], [XMP, false, false], 'as it was');
});

// Made with qpdf --force-R5: revision 5 takes the password as UTF-8, as revision 6 does.
await test('a revision 5 file opens with a password beyond ASCII, the user\'s or the owner\'s', async () => {
  const bytes = new Uint8Array(await fixture('locked-r5.pdf'));
  for (const password of ['pässwort 7', 'Schlüssel']) eq((await load(bytes, password)).getTitle(), 'Revision five', password);
  for (const password of ['passwort 7', 'pÃ¤sswort 8', 'Schlussel']) assert((await rejection(load(bytes, password))) instanceof PasswordError, `${password} is wrong`);
});

await test('an encrypted file keeps its details, and metadata left in the clear reads as written', async () => {
  // Our own output has a cross-reference stream: its trailer names /Info.
  const out = await protect(await notesSource(true));
  eq((await load(out, PASSWORD)).getSubject(), 'Marker subject', 'the details of a file with a cross-reference stream');
  const clear = await load(new Uint8Array(await fixture('metadata_in_clear.pdf')), 'old128');
  const xmp = clear.catalog.lookup(N('Metadata'));
  assert(Buffer.from(xmp.contents).toString('latin1').startsWith("<x:xmpmeta xmlns:x='adobe:ns:meta/'>XmpMarker-91bc"), `the XMP: ${Buffer.from(xmp.contents).toString('latin1').slice(0, 40)}`);
});

// ---------------------------------------------------------------------------------------------
// Reading literal strings of a PDF with a password.

// Every byte value, and what a literal string treats specially. In UTF-16 text such bytes are
// letters: U+0628 and U+0629 end in "(" and ")", U+0928 in "(", U+5C0F and U+5C71 begin with "\".
const HARD = [
  Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
  ...['a\rb', 'a\nb', 'a\r\nb', 'a\\1b \\053', 'ends in \\', 'a ) b ( c', '(((', '\\)', 'a\\b (c'].map((t) => Buffer.from(t, 'latin1')),
];
const LETTERS = '\u0628\u0629 \u0928 \u5c0f\u5c71';

/** A PDF with the strings above, locked with "lit" by `algorithm`, each string written by itself. */
async function lockedSource(algorithm) {
  const doc = await newDoc();
  const page = doc.addPage([200, 200]);
  const ctx = doc.context;
  doc.setTitle(LETTERS);
  doc.catalog.set(N('Probe'), ctx.obj(HARD.map((b) => PDFHexString.fromBytes(b))));
  const outlines = ctx.nextRef();
  const item = ctx.register(ctx.obj({ Title: PDFHexString.fromText(LETTERS), Parent: outlines, Dest: [page.ref, 'Fit'] }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  doc.catalog.set(N('Outlines'), outlines);
  const field = doc.getForm().createTextField('answer');
  field.addToPage(page, { x: 10, y: 10, width: 180, height: 30 });
  field.acroField.dict.set(N('V'), PDFHexString.fromText(LETTERS));
  ctx.security = PDFSecurity.create(ctx, { userPassword: 'lit', ownerPassword: 'lit', algorithm, allowWeakCryptography: true }).encrypt();
  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
}

/** The strings above as `bytes` gives them, read as the tools read them. */
async function hardStrings(bytes, password) {
  const doc = await load(bytes, password);
  const bookmark = doc.catalog.lookup(N('Outlines'), PDFDict).lookup(N('First'), PDFDict);
  return {
    probe: doc.catalog.lookup(N('Probe'), PDFArray).asArray().map((v) => Buffer.from(v.asBytes()).toString('hex')),
    texts: [doc.getTitle(), bookmark.lookup(N('Title')).decodeText(), doc.getForm().getTextField('answer').getText()],
  };
}
const EXPECTED = { probe: HARD.map((b) => b.toString('hex')), texts: [LETTERS, LETTERS, LETTERS] };

for (const [algorithm, v] of [['AES-256', 5], ['AES-128', 4], ['RC4-128', 2]]) {
  await test(`a password-protected source (V ${v}, ${algorithm}) with literal strings: read, saved and protected with the same bytes`, async () => {
    const locked = await lockedSource(algorithm);
    assert(Buffer.from(locked).toString('latin1').includes(`/V ${v}\n`), 'the handler');
    for (const form of ['octal', 'raw']) {
      const source = asLiteral(locked, form);
      assert(/\/Probe \[ \(/.test(Buffer.from(source).toString('latin1')), `${form}: written as literals`);
      eq(await hardStrings(source, 'lit'), EXPECTED, `${form}: read`);
      for (const objectStreams of [true, false]) {
        const plain = await savePdf(await load(source, 'lit'), { objectStreams });
        eq(await hardStrings(plain), EXPECTED, `${form}: saved without the password`);
      }
      eq(await hardStrings(await saveProtected(await load(source, 'lit'), PASSWORD), PASSWORD), EXPECTED, `${form}: protected`);
    }
  });
}

await test('a literal string that isn\'t decrypted by itself stays as it is written', async () => {
  // As written in a file: escapes of every kind, brackets that need none, a CR.
  const written = 'a\\(b\\) (c) \\\\ \\101\\n \r end';
  const value = (doc) => doc.catalog.get(N('Probe')).asString();
  const plain = pdfOf([
    [1, `<< /Type /Catalog /Pages 2 0 R /Probe (${written}) >>`],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'],
  ]);
  eq(value(await load(plain)), written, 'no password');
  // With a password, in an object stream: decrypted with the stream, not by itself.
  const doc = await newDoc();
  doc.addPage([100, 100]);
  const ref = doc.context.register(doc.context.obj({ Probe: S(written) }));
  doc.catalog.set(N('Held'), ref);
  const locked = await saveProtected(doc, 'lit');
  assert(!Buffer.from(locked).includes(`${ref.objectNumber} 0 obj`), 'in an object stream');
  const again = await load(locked, 'lit');
  eq(again.catalog.lookup(N('Held'), PDFDict).get(N('Probe')).asString(), written, 'in an object stream of an encrypted source');
});

console.log(`pdf-common: ${count} tests passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
