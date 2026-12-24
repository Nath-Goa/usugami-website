// Protect PDF (site/app/js/engine/protect.js), with Node only, no browser. The app's
// ProtectDeviceTest.kt, as far as it is about the engine, and what a browser adds: the password
// stays in the call, nothing is written when it can't be written whole, and a copy without a
// password reads as the source did.
//
//   node tests/protect.test.mjs
import { readFileSync } from 'node:fs';
import { assert, fixture, root } from './harness.mjs';
import { defaultProtectName, protectPdf, removePassword, signedPdf, protectNotes } from '../site/app/js/engine/protect.js';
import { loadPdf, saveProtected } from '../site/app/js/engine/pdf-common.js';
import { markPdf, hasMark, MarkStyle } from '../site/app/js/engine/page-mark.js';
import {
  PDFDocument, PDFDict, PDFName, PDFNumber, PDFString, PDFHexString, PDFSecurity, PDFWriter, PDFStreamWriter,
} from '../site/app/js/lib/pdf-lib.js';
import { PasswordError, UserError, CancelledError } from '../site/app/js/core/errors.js';
import { walk, differences, readableIn, asLiteral } from './pdf-walk.mjs';

const started = Date.now();
let count = 0;
async function test(name, fn) {
  const t = Date.now();
  await fn();
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}
const eq = (actual, expected, message) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  assert(a === b, `${message}: ${a} should be ${b}`);
};
const N = (name) => PDFName.of(name);
const latin1 = (text) => Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
const rejection = async (promise) => {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  return null;
};
const isFailure = (e) => e instanceof UserError && e.key === 'pdf_process_failed' && e.message === 'pdf_process_failed' && !e.cause;

const PASSWORD = 'correct horse';
const OLD = 'old secret 17';

const load = (bytes, password) => loadPdf(bytes, { password, unmark: false });
const save = (doc, objectStreams = true) => doc.save({ useObjectStreams: objectStreams, addDefaultPage: false, updateFieldAppearances: false });
const newDoc = () => PDFDocument.create({ updateMetadata: false });
const text = (bytes) => Buffer.from(bytes).toString('latin1');

/** A PDF of `pages` pages with a title, a bookmark, a note and a form answer. */
async function source({ pages = 3, objectStreams = true } = {}) {
  const doc = await newDoc();
  const ctx = doc.context;
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]).drawText(`Page ${i + 1}`, { x: 20, y: 100 });
  const [page] = doc.getPages();
  doc.setTitle('Marker title of the source');
  page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 20, 20], Contents: PDFString.of('Marker note in the margin') })));
  const outlines = ctx.nextRef();
  const item = ctx.register(ctx.obj({ Title: PDFHexString.fromText('Marker bookmark'), Parent: outlines, Dest: [page.ref, 'Fit'] }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  doc.catalog.set(N('Outlines'), outlines);
  const field = doc.getForm().createTextField('answer');
  field.setText('Marker form answer');
  field.addToPage(page, { x: 10, y: 10, width: 180, height: 30 });
  return save(doc, objectStreams);
}

const locked = async (bytes, password = OLD) => saveProtected(await load(bytes), password);

/** A PDF written by hand (objects: [number, text]), with a classic cross-reference table. */
function pdfOf(objects) {
  let out = '%PDF-1.6\n';
  const offsets = new Map();
  for (const [number, body] of objects) {
    offsets.set(number, out.length);
    out += `${number} 0 obj\n${body}\nendobj\n`;
  }
  const at = out.length;
  const size = Math.max(...offsets.keys()) + 1;
  out += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) out += offsets.has(n) ? `${String(offsets.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
  return latin1(`${out}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`);
}

/** A PDF whose catalog refers to an object pdf-lib can't read. */
const unreadable = () => pdfOf([
  [1, '<< /Type /Catalog /Pages 2 0 R /Odd 4 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'],
  [4, '<< /Marker (kept as bytes) /Odd >>'],
]);

/** A PDF signed as far as the file goes: a /ByteRange that leaves out just the /Contents. */
async function signed() {
  const room = 200;
  const doc = await newDoc();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const sig = ctx.register(ctx.obj({
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', Name: PDFString.of('Marker Signer'),
    ByteRange: [0, 1111111111, 2222222222, 3333333333], Contents: PDFHexString.of('A7'.repeat(room)),
  }));
  const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('Signature1'), V: sig, Rect: [0, 0, 0, 0], F: 132, P: page.ref }));
  page.node.addAnnot(widget);
  doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget], SigFlags: 3 }));
  const bytes = text(await save(doc, false));
  const gap = bytes.indexOf(`<${'A7'.repeat(room)}>`);
  const after = gap + 2 * room + 2;
  assert(gap > 0, 'the fixture has its /Contents');
  let out = bytes;
  for (const [place, value] of [[1111111111, gap], [2222222222, after], [3333333333, bytes.length - after]]) out = out.replace(String(place), String(value).padEnd(10, ' '));
  return latin1(out);
}

/** An input whose bytes say that they were asked for. */
function watched(bytes, extra = {}) {
  const input = { name: 'watched.pdf', ...extra, read: 0 };
  Object.defineProperty(input, 'bytes', { get: () => { input.read++; return bytes; }, enumerable: false });
  return input;
}

/** The entries of the /Encrypt dictionary as the file has them. */
async function encryption(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const dict = doc.context.trailerInfo.Encrypt && doc.context.lookup(doc.context.trailerInfo.Encrypt, PDFDict);
  if (!dict) return null;
  const std = dict.lookup(N('CF')).lookup(N('StdCF'));
  return [...['V', 'R', 'Length', 'P', 'StmF', 'StrF'].map((k) => String(dict.lookup(N(k)))), String(std.lookup(N('CFM'))), dict.lookup(N('EncryptMetadata')) === undefined];
}
const AES_256_R6 = ['5', '6', '256', '-4', '/StdCF', '/StdCF', '/AESV3', true];

/** Whether `bytes` opens with `password` and no other of these, and without one not at all. */
async function assertNeedsPassword(bytes, password, ...wrong) {
  for (const other of [undefined, '', ...wrong]) {
    const e = await rejection(load(bytes, other));
    assert(e instanceof PasswordError, `opened with ${JSON.stringify(other)}: ${e}`);
  }
  return load(bytes, password);
}

/** Runs `fn` with the calls that lead to a file noted in order. */
async function watchingSaves(fn) {
  const calls = [];
  const spied = [[PDFDocument.prototype, 'save'], [PDFDocument.prototype, 'flush'], [PDFStreamWriter.prototype, 'serializeToBuffer']];
  const originals = spied.map(([owner, name]) => [Object.hasOwn(owner, name), owner[name]]);
  spied.forEach(([owner, name], i) => {
    owner[name] = function spy(...args) {
      calls.push(name);
      return originals[i][1].apply(this, args);
    };
  });
  try {
    await fn(calls);
  } finally {
    spied.forEach(([owner, name], i) => {
      if (originals[i][0]) owner[name] = originals[i][1];
      else delete owner[name];
    });
  }
}

// ---------------------------------------------------------------------------------------------

await test('an empty password and each kind the rule refuses are refused before the PDF is read', async () => {
  const bytes = await source();
  const refused = [
    ['empty', ''], ['none', undefined], ['not a string', 42],
    ['too long', 'a'.repeat(128)], ['too long in UTF-8', 'é'.repeat(64)],
    ['a control character', 'tab\there'], ['an unprepared one', 'e\u0301'], ['an invisible one', 'a\u200bb'],
    ['mixed directions', '\u0633\u0644\u0627\u0645abc'], ['a right-to-left one ending in a digit', '\u0633\u0644\u0627\u06451'],
  ];
  for (const [what, password] of refused) {
    const input = watched(bytes);
    let progress = 0;
    const e = await rejection(protectPdf(input, { name: 'copy', password }, { onProgress: () => progress++ }));
    assert(isFailure(e), `${what}: ${e}`);
    eq([input.read, progress], [0, 0], `${what}: nothing read, nothing done`);
  }
  // The control: the same input is read with a password that passes.
  const input = watched(bytes);
  await protectPdf(input, { password: 'a'.repeat(127) });
  assert(input.read > 0, 'read');
});

await test('the copy opens with its password only, and is AES-256, V 5, R 6', async () => {
  const bytes = await source({ pages: 5 });
  const out = await protectPdf({ name: 'Report.pdf', bytes }, { password: PASSWORD });
  eq([out.name, out.type, out.pageCount, out.hasPassword, Object.keys(out).sort()], ['Report_protected.pdf', 'application/pdf', 5, true, ['bytes', 'hasPassword', 'name', 'pageCount', 'type']], 'the result');
  const doc = await assertNeedsPassword(out.bytes, PASSWORD, 'wrong', `${PASSWORD} `, PASSWORD.toUpperCase(), 'tab\there');
  eq(doc.getPageCount(), 5, 'pages');
  eq(await encryption(out.bytes), AES_256_R6, '/Encrypt');
  const before = walk(await load(bytes));
  eq(differences(before, walk(doc)), [], 'every string and stream as it was, the producer too');
  eq(readableIn(out.bytes, before), [], 'none readable without the password');
});

await test('passwords in other scripts open the copy', async () => {
  const bytes = await source({ pages: 1 });
  for (const password of ['open sesame', ' leading and trailing ', '   ', 'café', '\u092a\u093e\u0938\u0935\u0930\u094d\u0921', '\u0643\u0644\u0645\u0629\u0627\u0644\u0633\u0631', '\u{1F600}']) {
    const out = await protectPdf({ name: 'a.pdf', bytes }, { password });
    await assertNeedsPassword(out.bytes, password);
  }
});

await test('names are the app\'s', async () => {
  eq(defaultProtectName('Report.pdf', false), 'Report_protected', 'protected');
  eq(defaultProtectName('Report.pdf', true), 'Report_unlocked', 'unlocked');
  eq(defaultProtectName('Report_protected.pdf', false), 'Report_protected_protected', 'the ending again');
  eq(defaultProtectName('Report_unlocked.pdf', true), 'Report_unlocked_unlocked', 'the ending again');
  eq(defaultProtectName('', false), 'Usugami_protected', 'a blank name');
  eq(defaultProtectName(undefined, true), 'Usugami_unlocked', 'no name');
  eq(defaultProtectName('.hidden', false), 'hidden_protected', 'a dot file');
  const long = defaultProtectName(`${'é'.repeat(300)}.pdf`, false);
  assert(long.endsWith('_protected') && Buffer.byteLength(long) <= 200, `a long name is cut, not the ending: ${long.length}`);
  const bytes = await source({ pages: 1 });
  const protect = async (name) => (await protectPdf({ name: 'S.pdf', bytes }, { name, password: PASSWORD })).name;
  eq([await protect('copy'), await protect('a/b.PDF'), await protect(''), await protect('  . '), await protect(undefined)],
    ['copy.pdf', 'a_b.pdf', 'Protected.pdf', 'Protected.pdf', 'S_protected.pdf'], 'the name given');
  const lockedBytes = await locked(bytes);
  const remove = async (name) => (await removePassword({ name: 'S.pdf', bytes: lockedBytes, password: OLD }, { name })).name;
  eq([await remove('open'), await remove(''), await remove(undefined)], ['open.pdf', 'Unlocked.pdf', 'S_unlocked.pdf'], 'for a copy without one');
});

await test('metadata is encrypted, also from a source that leaves it in the clear', async () => {
  const bytes = new Uint8Array(await fixture('metadata_in_clear.pdf'));
  assert(text(bytes).includes('XmpMarker-91bc'), 'the control: there to be found');
  const out = await protectPdf({ name: 'm.pdf', bytes, password: 'old128' }, { password: PASSWORD });
  assert(!text(out.bytes).includes('XmpMarker-91bc') && !text(out.bytes).includes('ZebraTitle-7f3a'), 'not readable');
  const doc = await assertNeedsPassword(out.bytes, PASSWORD, 'old128');
  eq([doc.getTitle(), text(doc.catalog.lookup(N('Metadata')).contents).includes('XmpMarker-91bc')], ['ZebraTitle-7f3a', true], 'all there with the password');
  eq(await encryption(out.bytes), AES_256_R6, '/Encrypt');
});

await test('the source\'s bytes are never changed, whatever the run does', async () => {
  for (const bytes of [await locked(await source()), await locked(await source({ objectStreams: false })), await signed()]) {
    const copy = bytes.slice();
    const password = OLD;
    await protectPdf({ name: 's.pdf', bytes, password }, { password: PASSWORD });
    await removePassword({ name: 's.pdf', bytes, password });
    await signedPdf({ bytes, password });
    assert(Buffer.from(bytes).equals(Buffer.from(copy)), 'changed');
  }
});

await test('a PDF that has a password gets the new one, and the old one no longer opens it', async () => {
  const bytes = await locked(await source());
  const out = await protectPdf({ name: 'l.pdf', bytes, password: OLD }, { password: PASSWORD });
  const doc = await assertNeedsPassword(out.bytes, PASSWORD, OLD);
  eq(doc.getPageCount(), 3, 'pages');
  eq(await encryption(out.bytes), AES_256_R6, '/Encrypt');
  for (const password of [undefined, '', 'not it']) {
    const e = await rejection(protectPdf({ name: 'l.pdf', bytes, password }, { password: PASSWORD }));
    assert(e instanceof PasswordError, `the source's own is needed: ${e}`);
  }
});

/** What Remove password may change: it says Usugami made the file, as every tool does. */
const changed = (a, b) => differences(a, b).filter((d) => d !== 'strings Info/Producer');

await test('Remove password gives a plain PDF in which everything reads as in the source', async () => {
  for (const objectStreams of [true, false]) {
    const bytes = await locked(await source({ objectStreams }));
    const out = await removePassword({ name: 'l.pdf', bytes, password: OLD });
    eq([out.name, out.pageCount, out.type, 'hasPassword' in out], ['l_unlocked.pdf', 3, 'application/pdf', false], 'the result');
    assert(!text(out.bytes).includes('/Encrypt'), 'no /Encrypt');
    eq(await encryption(out.bytes), null, 'no encryption dictionary');
    const doc = await load(out.bytes);
    eq(changed(walk(await load(bytes, OLD)), walk(doc)), [], 'the same strings and streams');
    eq(doc.getPageCount(), 3, 'opens without a password');
  }
});

await test('a PDF that only restricts is copied without the restrictions', async () => {
  const doc = await load(await source());
  doc.context.security = PDFSecurity.create(doc.context, { ownerPassword: 'owner only', permissions: {}, algorithm: 'AES-256' }).encrypt();
  const bytes = await save(doc);
  assert(text(bytes).includes('/Encrypt'), 'the control: restricted');
  // The reader may give an empty string for "no password".
  for (const password of [undefined, '']) {
    const out = await removePassword({ name: 'r.pdf', bytes, password });
    assert(!text(out.bytes).includes('/Encrypt'), 'no restrictions');
    eq(changed(walk(await load(bytes)), walk(await load(out.bytes))), [], 'the same');
    const again = await protectPdf({ name: 'r.pdf', bytes, password }, { password: PASSWORD });
    await assertNeedsPassword(again.bytes, PASSWORD);
  }
});

await test('a PDF without a password is refused by Remove password', async () => {
  const bytes = await source();
  for (const password of [undefined, '']) {
    const e = await rejection(removePassword({ name: 'p.pdf', bytes, password }));
    assert(e instanceof UserError && e.key === 'protect_none', `${e}`);
  }
  await watchingSaves(async (calls) => {
    await rejection(removePassword({ name: 'p.pdf', bytes }));
    eq(calls, [], 'nothing written');
  });
  // As in the app, one opened with a password counts as having one.
  const out = await removePassword({ name: 'p.pdf', bytes, password: 'was asked for' });
  assert(!text(out.bytes).includes('/Encrypt'), 'plain');
});

// Arabic, Hindi and Chinese: in UTF-16 their bytes include "(", ")" and "\".
const LETTERS = '\u0628\u0629 \u0928 \u5c0f\u5c71';

await test('literal strings of an encrypted source keep their bytes (title, bookmark, form answer)', async () => {
  const doc = await load(await source());
  doc.setTitle(LETTERS);
  doc.catalog.lookup(N('Outlines'), PDFDict).lookup(N('First'), PDFDict).set(N('Title'), PDFHexString.fromText(LETTERS));
  doc.getForm().getTextField('answer').acroField.dict.set(N('V'), PDFHexString.fromText(LETTERS));
  const plain = await save(doc, false);
  const want = walk(await load(plain));
  const read = async (bytes, password) => {
    const d = await load(bytes, password);
    return [d.getTitle(), d.catalog.lookup(N('Outlines'), PDFDict).lookup(N('First'), PDFDict).lookup(N('Title')).decodeText(), d.getForm().getTextField('answer').getText()];
  };
  for (const algorithm of ['AES-256', 'AES-128']) {
    const d = await load(plain);
    d.context.security = PDFSecurity.create(d.context, { userPassword: OLD, ownerPassword: OLD, algorithm }).encrypt();
    const encrypted = await save(d, false);
    for (const form of ['octal', 'raw']) {
      const bytes = asLiteral(encrypted, form);
      assert(/\/Title \(/.test(text(bytes)), 'written as literals');
      const removed = await removePassword({ name: 's.pdf', bytes, password: OLD });
      eq(await read(removed.bytes), [LETTERS, LETTERS, LETTERS], `${algorithm} ${form}: removed`);
      eq(changed(want, walk(await load(removed.bytes))), [], `${algorithm} ${form}: removed, byte for byte`);
      const added = await protectPdf({ name: 's.pdf', bytes, password: OLD }, { password: PASSWORD });
      eq(await read(added.bytes, PASSWORD), [LETTERS, LETTERS, LETTERS], `${algorithm} ${form}: added`);
      eq(changed(want, walk(await load(added.bytes, PASSWORD))), [], `${algorithm} ${form}: added, byte for byte`);
    }
  }
});

await test('a signed PDF is said to be signed, and is protected like any other', async () => {
  const bytes = await signed();
  eq(await signedPdf({ bytes }), true, 'signed');
  eq(await signedPdf({ bytes: await source() }), false, 'not signed');
  eq(await signedPdf({ bytes: latin1('%PDF-1.7 damaged') }), false, 'damaged');
  eq(await signedPdf({ bytes: latin1('not a PDF at all') }), false, 'not a PDF');
  eq(await signedPdf({ bytes: undefined }), false, 'no bytes');
  const l = await locked(bytes);
  for (const password of [undefined, 'wrong']) eq(await signedPdf({ bytes: l, password }), false, `locked, ${password}`);
  const out = await protectPdf({ name: 's.pdf', bytes }, { password: PASSWORD });
  assert(!text(out.bytes).toUpperCase().includes('A7'.repeat(16)), 'the signature is not readable');
  eq((await assertNeedsPassword(out.bytes, PASSWORD)).getPageCount(), 1, 'opens');
  const aborted = new AbortController();
  aborted.abort();
  assert(await rejection(signedPdf({ bytes }, { signal: aborted.signal })) instanceof CancelledError, 'cancelled');
});

await test('a PDF/A is protected like any other', async () => {
  const doc = await newDoc();
  doc.addPage([100, 100]);
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>1</pdfaid:part></rdf:Description></rdf:RDF></x:xmpmeta>';
  doc.catalog.set(N('Metadata'), doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));
  const out = await protectPdf({ name: 'a.pdf', bytes: await save(doc, false) }, { password: PASSWORD });
  assert(!text(out.bytes).includes('pdfaid'), 'encrypted');
  await assertNeedsPassword(out.bytes, PASSWORD);
});

await test('an earlier watermark stays on a protected copy', async () => {
  const bytes = await markPdf(await source(), new MarkStyle());
  assert(hasMark(await load(bytes)), 'the control: marked');
  const out = await protectPdf({ name: 'm.pdf', bytes }, { password: PASSWORD });
  assert(hasMark(await load(out.bytes, PASSWORD)), 'still marked');
  // Remove password takes it off, as every tool does; the result screen puts it on again.
  const removed = await removePassword({ name: 'm.pdf', bytes: out.bytes, password: PASSWORD });
  assert(!hasMark(await load(removed.bytes)), 'taken off');
});


/** Makes `owner[name]` throw `error` while `fn` runs. */
async function failing(owner, name, error, fn) {
  const own = Object.hasOwn(owner, name);
  const original = owner[name];
  owner[name] = () => { throw error; };
  try {
    return await fn();
  } finally {
    if (own) owner[name] = original;
    else delete owner[name];
  }
}

await test('when the protected save fails there are no bytes at all, and no other save is tried', async () => {
  const bytes = await source();
  // After the document is encrypted in place: the writer gives up.
  await watchingSaves(async (calls) => {
    let out;
    const e = await rejection(failing(PDFStreamWriter.prototype, 'serializeToBuffer', new Error('the writer'), async () => {
      out = await protectPdf({ name: 'f.pdf', bytes }, { password: PASSWORD });
    }));
    assert(isFailure(e) && out === undefined, `${e}`);
    assert(!calls.includes('save'), `no plain save: ${calls}`);
  });
  // Before: a mend of pdf-lib's is missing.
  await watchingSaves(async (calls) => {
    const e = await rejection(failing(PDFWriter.prototype, 'encrypt', new Error('unmended'), () => protectPdf({ name: 'f.pdf', bytes }, { password: PASSWORD })));
    assert(isFailure(e), `${e}`);
    eq(calls.filter((c) => c !== 'flush'), [], 'nothing saved');
  });
});

await test('a PDF with an object pdf-lib can\'t read is refused, never written half-protected', async () => {
  await watchingSaves(async (calls) => {
    const e = await rejection(protectPdf({ name: 'u.pdf', bytes: unreadable() }, { password: PASSWORD }));
    assert(isFailure(e), `${e}`);
    assert(!calls.includes('save') && !calls.includes('serializeToBuffer'), `nothing saved: ${calls}`);
  });
});

/**
 * A PDF with an object holding the number `written`, which PDF doesn't have; `held`: a page refers
 * to it. `locking`: 'password', 'owner' or none. In an object stream or by itself.
 */
async function oddObject({ written = '1.0E-4', held = true, objectStreams = false, locking = 'password' } = {}) {
  const doc = await load(await source());
  const ctx = doc.context;
  const number = PDFNumber.of(5);
  number.stringValue = written;
  const ref = ctx.register(ctx.obj({ Scale: number, Note: PDFString.of('Marker in the odd object') }));
  if (held) doc.getPages()[1].node.set(N('PieceInfo'), ref);
  if (locking) {
    const passwords = locking === 'owner' ? { ownerPassword: OLD, permissions: {} } : { userPassword: OLD, ownerPassword: OLD };
    ctx.security = PDFSecurity.create(ctx, { ...passwords, algorithm: 'AES-256' }).encrypt();
  }
  return { bytes: await save(doc, objectStreams), number: ref.objectNumber };
}

await test('Remove password refuses a PDF with an object that would stay encrypted', async () => {
  for (const [locking, password] of [['password', OLD], ['owner', undefined]]) {
    const { bytes } = await oddObject({ locking });
    await watchingSaves(async (calls) => {
      let out;
      const e = await rejection((async () => { out = await removePassword({ name: 'o.pdf', bytes, password }); })());
      assert(isFailure(e) && out === undefined, `${locking}: ${e}`);
      assert(!calls.includes('save') && !calls.includes('serializeToBuffer'), `${locking}: nothing saved: ${calls}`);
    });
    assert(isFailure(await rejection(protectPdf({ name: 'o.pdf', bytes, password }, { password: PASSWORD }))), `${locking}: nor protected (WL2)`);
  }
});

await test('an unread object nothing refers to doesn\'t stop Remove password', async () => {
  const { bytes } = await oddObject({ held: false });
  const out = await removePassword({ name: 'o.pdf', bytes, password: OLD });
  eq([out.pageCount, text(out.bytes).includes('1.0E-4')], [3, false], 'dropped');
  await load(out.bytes);
});

await test('an unread object in an object stream is plain text and reads in the copy as in the source', async () => {
  for (const written of ['1.0E-4', 'True']) {
    const { bytes, number } = await oddObject({ written, objectStreams: true });
    assert(!text(bytes).includes(`\n${number} 0 obj`), `${written}: the control: in an object stream`);
    const read = async (data, password) => {
      const doc = await load(data, password);
      const object = doc.getPages()[1].node.lookup(N('PieceInfo'));
      // Readable now, or kept as the bytes it was written with.
      return object instanceof PDFDict
        ? [String(object.get(N('Scale'))), text(object.lookup(N('Note')).asBytes())]
        : text(object.data).trim();
    };
    const want = await read(bytes, OLD);
    assert(JSON.stringify(want).includes('Marker in the odd object'), `${written}: the control: ${JSON.stringify(want)}`);
    const out = await removePassword({ name: 'o.pdf', bytes, password: OLD });
    eq(await read(out.bytes), want, `${written}: as in the source`);
  }
});

await test('the same objects without a password are not for Remove password', async () => {
  for (const options of [{}, { held: false }, { objectStreams: true }]) {
    const { bytes } = await oddObject({ ...options, locking: null });
    const e = await rejection(removePassword({ name: 'o.pdf', bytes }));
    assert(e instanceof UserError && e.key === 'protect_none', `${JSON.stringify(options)}: ${e}`);
  }
});

await test('pages are counted as viewers count them, whatever /Count says, a damaged tree laid out again', async () => {
  const doc = await load(await source());
  const root = doc.catalog.lookup(N('Pages'), PDFDict);
  root.set(N('Count'), PDFNumber.of(7));
  // A page without its /Type, which viewers show and pdf-lib by itself leaves out.
  doc.getPages()[1].node.delete(N('Type'));
  const bytes = await save(doc);
  eq((await load(bytes)).getPageCount(), 2, 'the control: what pdf-lib says');
  const out = await protectPdf({ name: 'c.pdf', bytes }, { password: PASSWORD });
  eq(out.pageCount, 3, 'protected');
  const removed = await removePassword({ name: 'c.pdf', bytes: await locked(bytes), password: OLD });
  eq(removed.pageCount, 3, 'removed');
  for (const d of [await load(out.bytes, PASSWORD), await load(removed.bytes)]) {
    eq([String(d.catalog.lookup(N('Pages'), PDFDict).get(N('Count'))), d.getPageCount()], ['3', 3], 'the tree mended');
  }
});

await test('a page pdf-lib can\'t read is refused, not left out as the tree is mended', async () => {
  for (const locking of ['password', null]) {
    const doc = await load(await source());
    const odd = PDFNumber.of(5);
    odd.stringValue = 'True';
    doc.getPages()[1].node.set(N('Odd'), odd);
    if (locking) doc.context.security = PDFSecurity.create(doc.context, { userPassword: OLD, ownerPassword: OLD, algorithm: 'AES-256' }).encrypt();
    const bytes = await save(doc, false);
    const password = locking ? OLD : undefined;
    assert(isFailure(await rejection(protectPdf({ name: 'o.pdf', bytes, password }, { password: PASSWORD }))), `${locking}: protect`);
    if (locking) assert(isFailure(await rejection(removePassword({ name: 'o.pdf', bytes, password }))), 'remove');
  }
});

await test('a damaged PDF is said as every tool says it', async () => {
  for (const run of [(input) => protectPdf(input, { password: PASSWORD }), removePassword]) {
    const e = await rejection(run({ name: 'd.pdf', bytes: latin1('%PDF-1.7 damaged') }));
    assert(e instanceof UserError && (e.key === 'pdf_import_failed' || e.key === 'pdf_process_failed') && !e.cause, `${e}`);
  }
});

await test('a cancelled run throws CancelledError and gives nothing', async () => {
  const bytes = await source();
  const lockedBytes = await locked(bytes);
  const runs = [
    ['protect', (hooks, input = { name: 'c.pdf', bytes }) => protectPdf(input, { password: PASSWORD }, hooks)],
    ['remove', (hooks, input = { name: 'c.pdf', bytes: lockedBytes, password: OLD }) => removePassword(input, {}, hooks)],
  ];
  for (const [what, run] of runs) {
    const before = new AbortController();
    before.abort();
    const input = watched(bytes);
    assert(await rejection(run({ signal: before.signal }, input)) instanceof CancelledError, `${what}: before`);
    eq(input.read, 0, `${what}: nothing read`);
    // At each step the run reports, and while it saves.
    for (const at of [1, 2]) {
      const c = new AbortController();
      const e = await rejection(run({ signal: c.signal, onProgress: (done) => done === at && c.abort() }));
      assert(e instanceof CancelledError, `${what}: at step ${at}: ${e}`);
    }
    // While it saves, which can't be stopped: what was made is not given out.
    const during = new AbortController();
    const original = PDFStreamWriter.prototype.serializeToBuffer;
    const own = Object.hasOwn(PDFStreamWriter.prototype, 'serializeToBuffer');
    let saved = 0;
    PDFStreamWriter.prototype.serializeToBuffer = function cancelling(...args) {
      saved++;
      during.abort();
      return original.apply(this, args);
    };
    try {
      const e = await rejection(run({ signal: during.signal }));
      assert(e instanceof CancelledError, `${what}: while saving: ${e}`);
      eq(saved, 1, `${what}: it was saving`);
    } finally {
      if (own) PDFStreamWriter.prototype.serializeToBuffer = original;
      else delete PDFStreamWriter.prototype.serializeToBuffer;
    }
  }
});

await test('2,000 pages are protected, and the page gets its turns meanwhile', async () => {
  const doc = await newDoc();
  for (let i = 0; i < 2000; i++) doc.addPage([200, 200]).drawText(`Page ${i + 1}`, { x: 20, y: 100 });
  const bytes = await save(doc);
  const lockedBytes = await locked(bytes);
  for (const [what, run, password] of [
    ['protect', () => protectPdf({ name: 'big.pdf', bytes }, { password: PASSWORD }), PASSWORD],
    ['remove', () => removePassword({ name: 'big.pdf', bytes: lockedBytes, password: OLD }), undefined],
  ]) {
    let turns = 0;
    let running = true;
    const turn = () => { if (running) { turns++; setTimeout(turn, 0); } };
    setTimeout(turn, 0);
    const t = Date.now();
    const out = await run();
    running = false;
    console.log(`  ${what}: ${Date.now() - t} ms, ${turns} turns, ${out.bytes.length} bytes`);
    eq(out.pageCount, 2000, `${what}: pages`);
    assert(turns >= 20, `${what}: only ${turns} turns`);
    eq((await load(out.bytes, password)).getPageCount(), 2000, `${what}: opens`);
  }
});

await test('the messages for one PDF and for several', async () => {
  const none = new UserError('protect_none');
  const bad = new UserError('pdf_process_failed');
  eq(protectNotes([{ name: 'a.pdf', result: {} }]), [], 'made');
  eq(protectNotes([{ name: 'a.pdf', error: none }]), [{ key: 'protect_none', args: [] }], 'one without a password');
  eq(protectNotes([{ name: 'a.pdf', error: new UserError('pdf_import_failed') }]), [{ key: 'pdf_import_failed', args: [] }], 'one damaged');
  eq(protectNotes([{ name: 'a.pdf', error: new PasswordError(true) }]), [{ key: 'pdf_process_failed', args: [] }], 'one that failed otherwise');
  eq(protectNotes([{ name: 'a.pdf', error: new CancelledError() }]), [], 'cancelled');
  eq(protectNotes([{ name: 'a.pdf', error: none }, { name: 'b.pdf', result: {} }]),
    [{ key: 'file_problem', args: ['a.pdf', { key: 'protect_none', args: [] }] }], 'one of several');
  eq(protectNotes([{ name: 'a.pdf', error: bad }, { name: 'b.pdf', error: none }, { name: 'c.pdf', error: none }, { name: 'd.pdf', result: {} }]), [
    { key: 'file_problem', args: ['b.pdf, c.pdf', { key: 'protect_none_many', args: [] }] },
    { key: 'batch_failed', count: 1, args: [1, 'a.pdf'] },
  ], 'those without one first, then those that failed');
  const many = protectNotes(['a', 'b', 'c', 'd', 'e'].map((n) => ({ name: `${n}.pdf`, error: bad })));
  eq(many, [{ key: 'batch_failed', count: 5, args: [5, { key: 'names_and_more', count: 2, args: ['a.pdf, b.pdf, c.pdf', 2] }] }], 'many names');
  // Every key is a string the app has.
  const english = async (ns) => (await import(`../site/app/locales/en/${ns}.js`)).default;
  const strings = { ...await english('common'), ...await english('protect') };
  for (const key of ['protect_none', 'protect_none_many', 'file_problem', 'batch_failed', 'pdf_process_failed', 'pdf_import_failed', 'names_and_more']) assert(strings[key], `the string ${key}`);
});

// ---------------------------------------------------------------------------------------------
// The password stays in the call.

/** Every way `secret` could be written down: as text, or as the bytes of UTF-8 or UTF-16, or hex. */
function forms(secret) {
  const utf8 = Buffer.from(secret, 'utf8');
  const le = Buffer.from(secret, 'utf16le');
  const be = Buffer.from(le).swap16();
  return [secret, ...[utf8, le, be].flatMap((b) => [b.toString('latin1'), b.toString('hex')])];
}

/**
 * Everything `value` holds, its own properties and an error's words included: as JSON, and each
 * string as it is (JSON escapes the zero bytes of UTF-16).
 */
function serialise(value) {
  const seen = new Set();
  const asIs = [];
  const json = JSON.stringify(value, (key, v) => {
    asIs.push(key);
    if (v instanceof Uint8Array) {
      asIs.push(text(v));
      return text(v);
    }
    if (typeof v === 'string') asIs.push(v);
    if (typeof v === 'function') return String(v);
    if (typeof v !== 'object' || v === null) return v;
    if (seen.has(v)) return '(seen)';
    seen.add(v);
    if (v instanceof AbortSignal) return `signal ${String(v.reason)}`;
    if (v instanceof Error) {
      return { string: String(v), stack: v.stack, ...Object.fromEntries(Object.getOwnPropertyNames(v).map((k) => [k, v[k]])) };
    }
    return v;
  });
  return `${json}\n${asIs.join('\n')}`;
}

const holds = (haystack, secret) => {
  const lower = haystack.toLowerCase();
  return forms(secret).some((f) => haystack.includes(f) || lower.includes(f.toLowerCase()));
};

await test('neither password is in anything thrown, returned, reported or logged, nor in a file', async () => {
  const NEW = 'Zq7-Néw-पासवर्ड-9041';
  const WAS = 'Xv3-Öld-密码-7713';
  const WRONG = 'Wj5-wröng-5521';
  const secrets = [NEW, WAS, WRONG];
  const plain = await source();
  const was = await locked(plain, WAS);
  const said = [];
  const real = { ...console };
  for (const k of Object.keys(console)) if (typeof console[k] === 'function') console[k] = (...args) => said.push([k, args]);
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  process.stdout.write = process.stderr.write = (chunk) => said.push(['write', String(chunk)]) > 0;
  const results = [];
  const thrown = [];
  const reported = [];
  const hooks = (signal) => ({ signal, onProgress: (...args) => reported.push(args), onStep: (...args) => reported.push(args) });
  const run = async (promise) => {
    try {
      results.push(await promise);
    } catch (e) {
      thrown.push(e);
    }
  };
  const inputs = [];
  const input = (bytes, password, name = 'in.pdf') => {
    const made = { name, bytes, password };
    inputs.push(made);
    return made;
  };
  try {
    const aborted = new AbortController();
    aborted.abort();
    const midway = () => {
      const c = new AbortController();
      return { signal: c.signal, onProgress: (...args) => { reported.push(args); c.abort(); } };
    };
    // Success.
    await run(protectPdf(input(plain), { password: NEW }, hooks()));
    await run(protectPdf(input(was, WAS), { password: NEW }, hooks()));
    await run(removePassword(input(was, WAS), {}, hooks()));
    results.push(await signedPdf(input(was, WAS)), await signedPdf(input(was, WRONG)));
    // Each refusal.
    for (const refused of [`${NEW}\t`, NEW.repeat(8), `${NEW}\u0633`]) await run(protectPdf(input(was, WAS), { password: refused }, hooks()));
    for (const password of [WRONG, undefined]) await run(protectPdf(input(was, password), { password: NEW }, hooks()));
    await run(removePassword(input(was, WRONG), {}, hooks()));
    await run(removePassword(input(plain), {}, hooks()));
    // Damaged, cancelled, an unreadable object, and the library failing with the password in its words.
    await run(protectPdf(input(latin1('%PDF-1.7 damaged'), WAS), { password: NEW }, hooks()));
    await run(removePassword(input(latin1('nothing'), WAS), {}, hooks()));
    await run(protectPdf(input(was, WAS), { password: NEW }, hooks(aborted.signal)));
    await run(protectPdf(input(was, WAS), { password: NEW }, midway()));
    await run(removePassword(input(was, WAS), {}, midway()));
    await run(protectPdf(input(unreadable()), { password: NEW }, hooks()));
    for (const [owner, name] of [[PDFStreamWriter.prototype, 'serializeToBuffer'], [PDFWriter.prototype, 'encrypt'], [PDFDocument.prototype, 'flush']]) {
      await failing(owner, name, new Error(`words with ${NEW} and ${WAS}`), () => run(protectPdf(input(was, WAS), { password: NEW }, hooks())));
    }
    await failing(PDFDocument, 'load', new Error(`words with ${WAS}`), () => run(removePassword(input(was, WAS), {}, hooks())));
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
    Object.assign(console, real);
  }
  eq([results.length, thrown.length], [5, 17], 'every path ran');
  const notes = [protectNotes(thrown.map((error) => ({ name: 'in.pdf', error }))), ...thrown.map((error) => protectNotes([{ name: 'in.pdf', error }]))];
  const everything = [
    serialise({ results, thrown, reported, said, notes, regexp: [RegExp.input, RegExp.lastMatch] }),
    ...thrown.flatMap((e) => [String(e), String(e.stack)]),
  ].join('\n');
  for (const secret of secrets) {
    assert(!holds(everything, secret), `${secret} is written down`);
    for (const result of results) if (result?.bytes) assert(!holds(text(result.bytes), secret), `${secret} is in a file`);
  }
  // The control: the search finds what is there, in each form.
  for (const form of forms(NEW)) assert(holds(serialise({ a: [new Error('e', { cause: { b: `x${form}y` } })] }), NEW), `not found: ${JSON.stringify(form)}`);
  // Nothing of the module's own can hold one: no variable or collection outside a function.
  const code = readFileSync(`${root}/site/app/js/engine/protect.js`, 'utf8');
  assert(!/^(export )?(let|var)\b|new (Weak)?(Map|Set|Ref)\b|console\./m.test(code), 'the module keeps and logs nothing');
});

console.log(`protect: ${count} tests passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
