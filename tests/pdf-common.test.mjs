// Loading and saving PDFs (site/app/js/engine/pdf-common.js and the pdf-lib wrapper,
// site/app/js/lib/pdf-lib.js), with Node only, no browser:
// - an object pdf-lib can't read (a number with an exponent or two minus signs, an uncompressed
//   stream whose data says "stream") is read again when the PDF is opened, so the tools see
//   into it and nothing it refers to is dropped when the PDF is saved;
// - one unreadable object in an object stream doesn't lose the objects after it (pages);
// - what an object that stays unreadable refers to is kept;
// - saving takes time in proportion to the number of objects.
//
//   node tests/pdf-common.test.mjs
import { deflateSync } from 'node:zlib';
import { assert } from './harness.mjs';
import { loadPdf, savePdf } from '../site/app/js/engine/pdf-common.js';
import {
  PDFDocument, PDFDict, PDFName, PDFRef, PDFNumber, PDFRawStream, PDFInvalidObject, PDFArray, pdfLibMended,
} from '../site/app/js/lib/pdf-lib.js';
import { UserError } from '../site/app/js/core/errors.js';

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

await test('the pdf-lib wrapper\'s two replacements are in place', async () => {
  assert(pdfLibMended, 'pdf-lib has changed: site/app/js/lib/pdf-lib.js replaces PDFCrossRefStream.appendEntry and PDFObjectStreamParser.parseIntoContext, which must be looked at again');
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

console.log(`pdf-common: ${count} tests passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
