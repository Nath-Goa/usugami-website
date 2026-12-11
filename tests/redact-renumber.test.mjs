// Redact PDF numbers again the fonts that number their letters by first use (the app's
// FontRenumbering, 4.1.0; site/app/js/engine/redact/renumber.js and its hook in fonts.js): a page
// that stays no longer says by its codes and glyphs in which order a redacted page showed its
// letters. Ported from the app's FontCleanupDeviceTest (the numbering-again cases), with the
// LibreOffice fixture the app uses; cairo's two kinds, which the app tested on the desktop only,
// with fonts made here from Liberation Sans as cairo and pdf-lib write them.
//
// The engine's steps run in Node first (the fonts step needs no browser): each kind numbered
// again, two PDFs that differ only in the redacted page's letters giving the very same font and
// strings, every refusal leaving the font as it is without numbering again, a stop at every step,
// a second PDF after a first. Then Redact PDF whole in Chromium, Firefox and WebKit: each page
// that stays draws pixel for pixel and copies out as before in pdf.js, and the saved file holds
// neither the old program nor the old strings; in Chromium a long document's time.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@cantoo/fontkit';
import { withPage, runInPage, assert, root } from './harness.mjs';
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFStream, PDFNumber, PDFString, PDFHexString, decodePDFRawStream,
} from '../site/app/js/lib/pdf-lib.js';
import { ContentReader, contentStreams } from '../site/app/js/engine/redact/content.js';
import { forgetFonts, mapLetters } from '../site/app/js/engine/redact/fonts.js';
import { ticker } from '../site/app/js/engine/cleanup.js';
import * as renumber from '../site/app/js/engine/redact/renumber.js';

const ENGINE = 'app/js/engine/redact.js';
const N = (name) => PDFName.of(name);
const eq = (a, b, message) => assert(JSON.stringify(a) === JSON.stringify(b), `${message}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
let passed = 0;
async function test(name, fn) {
  const started = performance.now();
  await fn();
  passed++;
  console.log(`  ok ${name} (${Math.round(performance.now() - started)} ms)`);
}

// ---- The PDFs ----

const LIBERATION = join(root, 'node_modules', 'pdfjs-dist', 'standard_fonts', 'LiberationSans-Regular.ttf');
const letterBytes = new Uint8Array(await readFile(join(root, 'tests', 'fixtures', 'redact', 'libreoffice-letter.pdf')));
const liberation = new Uint8Array(await readFile(LIBERATION));
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');
const decoded = (stream) => (stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents());

/** A PDF whose pages each show `texts[i]` with Liberation Sans as pdf-lib embeds it: a composite font cut down to the letters, numbered as first used. */
async function composite(texts, { rotate = {}, change } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(liberation, { subset: true });
  texts.forEach((text, i) => {
    const page = doc.addPage([595, 842]);
    if (rotate[i]) page.setRotation({ type: 'degrees', angle: rotate[i] });
    if (text) page.drawText(text, { x: 72, y: 700, size: 20, font });
    else page.drawRectangle({ x: 72, y: 600, width: 200, height: 100 });
  });
  await change?.(doc);
  return doc.save();
}

/** `program` with only its tables `keep` says to keep, laid out again. */
function tablesKept(program, keep) {
  const b = Buffer.from(program);
  const all = Array.from({ length: b.readUInt16BE(4) }, (_, i) => ({ tag: b.subarray(12 + 16 * i, 16 + 16 * i).toString('latin1'), sum: b.readUInt32BE(16 + 16 * i), offset: b.readUInt32BE(20 + 16 * i), length: b.readUInt32BE(24 + 16 * i) }));
  const tables = all.filter((t) => keep(t.tag));
  const head = Buffer.alloc(12 + 16 * tables.length);
  b.copy(head, 0, 0, 4);
  head.writeUInt16BE(tables.length, 4);
  const power = 2 ** Math.floor(Math.log2(tables.length));
  head.writeUInt16BE(16 * power, 6);
  head.writeUInt16BE(Math.log2(power), 8);
  head.writeUInt16BE(16 * tables.length - 16 * power, 10);
  const parts = [head];
  let at = head.length;
  tables.forEach((t, i) => {
    head.write(t.tag, 12 + 16 * i, 'latin1');
    head.writeUInt32BE(t.sum, 16 + 16 * i);
    head.writeUInt32BE(at, 20 + 16 * i);
    head.writeUInt32BE(t.length, 24 + 16 * i);
    const data = Buffer.concat([b.subarray(t.offset, t.offset + t.length), Buffer.alloc((4 - (t.length % 4)) % 4)]);
    parts.push(data);
    at += data.length;
  });
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * A PDF whose pages each show `texts[i]` with a TrueType font that names its letters by
 * WinAnsiEncoding, as cairo writes one: Liberation Sans whole (but its layout tables, which no
 * viewer of a PDF reads; `gsub` keeps that one), its /ToUnicode map listing the letters in the
 * order the pages first show them, and a tag before its name. `spaceName`: code 32 named so by
 * /Differences instead.
 */
async function named(texts, { gsub = false, spaceName = null } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const read = fontkit.create(Buffer.from(liberation));
  const scale = 1000 / read.unitsPerEm;
  const program = tablesKept(liberation, (tag) => !['FFTM', 'GDEF', 'GPOS', 'kern', ...(gsub ? [] : ['GSUB'])].includes(tag));
  const widths = [];
  for (let code = 32; code <= 126; code++) widths.push(Math.round(read.glyphForCodePoint(code).advanceWidth * scale));
  const order = [...new Set(texts.join(''))];
  const hex = (n, digits) => n.toString(16).toUpperCase().padStart(digits, '0');
  const map = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${order.length} beginbfchar\n${order.map((c) => `<${hex(c.charCodeAt(0), 2)}> <${hex(c.charCodeAt(0), 4)}>`).join('\n')}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
  const bbox = [read.bbox.minX, read.bbox.minY, read.bbox.maxX, read.bbox.maxY].map((n) => Math.round(n * scale));
  const descriptor = ctx.obj({
    Type: 'FontDescriptor', FontName: 'CAIROA+LiberationSans', Flags: 32, FontBBox: bbox, ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 1409, StemV: 80,
    FontFile2: ctx.register(ctx.flateStream(program, { Length1: program.length })),
  });
  const font = ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'CAIROA+LiberationSans', FirstChar: 32, LastChar: 126, Widths: widths,
    Encoding: spaceName ? { Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: [32, spaceName] } : 'WinAnsiEncoding',
    FontDescriptor: ctx.register(descriptor), ToUnicode: ctx.register(ctx.flateStream(map)),
  }));
  const resources = ctx.register(ctx.obj({ Font: { F1: font } }));
  for (const text of texts) {
    const page = doc.addPage([595, 842]);
    page.node.set(N('Resources'), resources);
    page.node.set(N('Contents'), ctx.register(ctx.flateStream(`BT /F1 20 Tf 72 700 Td (${text}) Tj ET`)));
  }
  return doc.save();
}

// ---- Reading what came out ----

/** The fonts pages set: [{ dict, subtype, name, program, map, widths }], each part as bytes or text. */
function fontsIn(doc) {
  const out = [];
  for (const [, dict] of doc.context.enumerateIndirectObjects()) {
    if (!(dict instanceof PDFDict) || dict.lookup(N('Type'))?.toString() !== '/Font') continue;
    const subtype = dict.lookup(N('Subtype'))?.toString();
    if (/CIDFontType/.test(subtype)) continue;
    const descendants = dict.lookup(N('DescendantFonts'));
    const holder = descendants instanceof PDFArray ? descendants.lookup(0) : dict;
    const file = holder.lookup(N('FontDescriptor'))?.lookup(N('FontFile2'));
    const map = dict.lookup(N('ToUnicode'));
    out.push({
      dict, subtype, name: dict.lookup(N('BaseFont'))?.toString(),
      program: file instanceof PDFStream ? decoded(file) : null,
      map: map instanceof PDFStream ? latin1(decoded(map)) : null,
      widths: `${dict.lookup(N('FirstChar')) ?? ''} ${dict.lookup(N('LastChar')) ?? ''} ${dict.lookup(N('Widths')) ?? ''} ${holder === dict ? '' : holder.lookup(N('W'))}`,
    });
  }
  return out;
}

/** The one font of `doc` of `subtype` (/TrueType or /Type0). */
const fontOf = (doc, subtype) => fontsIn(doc).find((f) => f.subtype === subtype);

/** What can tell the order in a font: its program, map and widths, its name but for the tag. */
const stateOf = (font) => ({ program: Buffer.from(font.program).toString('base64'), map: font.map, widths: font.widths, name: font.name.replace(/^\/[A-Z]{6}\+/, '/') });

/** Page `index`'s content, its streams decoded in a row. */
const contentOf = (doc, index) => contentStreams(doc.context, doc.getPages()[index].node).map((s) => latin1(decoded(s))).join('\n');

/**
 * `bytes` after fonts.js's forgetFonts as Redact PDF calls it, the pages `going` going (each
 * first changed by `change(doc)`), numbering again unless `renumber` is false; `tick` as the
 * engine's ticker. Gives { told, doc }.
 */
async function forget(bytes, { going = [0], renumber: on = true, change, tick } = {}) {
  const doc = await load(bytes);
  await change?.(doc);
  const reader = new ContentReader(doc);
  const nodes = doc.getPages().map((p) => p.node);
  const told = await forgetFonts(reader, nodes, new Set(going), tick ?? (async () => {}), { telling: true, namedFieldFonts: true, stretches: true, renumber: on ? renumber : null });
  return { told, doc };
}

/** The glyph outline (an SVG path, by fontkit) and width each of `codes` of a one-byte TrueType font draws through its (1, 0) table. */
function drawn(program, codes) {
  const read = fontkit.create(Buffer.from(program));
  const table = read.cmap;
  return codes.map((code) => {
    const glyph = read.getGlyph(table.getGlyph?.(code) ?? read._cmapProcessor.lookup(code));
    return `${glyph.advanceWidth} ${glyph.path.toSVG()}`;
  });
}

/** The glyph outlines and widths of glyphs `ids` of a TrueType program, by fontkit. */
function outlines(program, ids) {
  const read = fontkit.create(Buffer.from(program));
  return ids.map((id) => {
    const glyph = read.getGlyph(id);
    return `${glyph.advanceWidth} ${glyph.path.toSVG()}`;
  });
}

/** The codes a page's strings show (hex strings of `digits` digits a code), in order. */
const codesShown = (content, digits) => [...content.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)].flatMap((m) => m[1].match(new RegExp(`.{${digits}}`, 'g')).map((h) => parseInt(h, 16)));

/** What `codes` copy out as by `map` (a /ToUnicode map's text, 2 or 4 digits a code). */
function copiedOut(map, codes, digits) {
  const letters = mapLetters(map, digits);
  return codes.map((code) => {
    const hex = letters.get(code);
    return hex ? String.fromCharCode(...hex.match(/.{4}/g).map((h) => parseInt(h, 16))) : '?';
  }).join('');
}

/**
 * The LibreOffice letter with its font's codes and glyphs in another order, as if its pages had
 * shown its letters in another order: code c becomes codes[c], glyph g becomes glyphs[g], in the
 * program (its one (1, 0) table, format 0; glyf, loca, hmtx), /Widths, /ToUnicode and the strings
 * of both pages. Everything else is as it was.
 */
async function letterInAnotherOrder(codes, glyphs) {
  const doc = await load(letterBytes);
  const ctx = doc.context;
  const { dict: font } = fontOf(doc, '/TrueType');
  const descriptor = font.lookup(N('FontDescriptor'));
  const b = Buffer.from(decoded(descriptor.lookup(N('FontFile2'))));
  const tables = {};
  for (let i = 0; i < b.readUInt16BE(4); i++) tables[b.subarray(12 + 16 * i, 16 + 16 * i).toString('latin1')] = { at: 12 + 16 * i, offset: b.readUInt32BE(20 + 16 * i), length: b.readUInt32BE(24 + 16 * i) };
  const count = b.readUInt16BE(tables.maxp.offset + 4);
  const long = b.readInt16BE(tables.head.offset + 50);
  const metrics = b.readUInt16BE(tables.hhea.offset + 34);
  const start = (g) => tables.glyf.offset + (long ? b.readUInt32BE(tables.loca.offset + 4 * g) : 2 * b.readUInt16BE(tables.loca.offset + 2 * g));
  const old = Array.from({ length: count }, (_, g) => {
    const bytes = b.subarray(start(g), start(g + 1));
    assert(bytes.length === 0 || bytes.readInt16BE(0) >= 0, 'the letter\'s glyphs have outlines of their own');
    return { bytes, advance: b.readUInt16BE(tables.hmtx.offset + 4 * Math.min(g, metrics - 1)), bearing: g < metrics ? b.readInt16BE(tables.hmtx.offset + 4 * g + 2) : b.readInt16BE(tables.hmtx.offset + 4 * metrics + 2 * (g - metrics)) };
  });
  const placed = new Array(count);
  old.forEach((glyph, g) => { placed[glyphs[g] ?? g] = glyph; });
  const glyf = Buffer.concat(placed.map((g) => Buffer.concat([g.bytes, Buffer.alloc((4 - (g.bytes.length % 4)) % 4)])));
  const loca = Buffer.alloc(4 * (count + 1));
  let at = 0;
  placed.forEach((g, i) => { loca.writeUInt32BE(at, 4 * i); at += (g.bytes.length + 3) & ~3; });
  loca.writeUInt32BE(at, 4 * count);
  const hmtx = Buffer.alloc(4 * count);
  placed.forEach((g, i) => { hmtx.writeUInt16BE(g.advance, 4 * i); hmtx.writeInt16BE(g.bearing, 4 * i + 2); });
  const cmap = Buffer.from(b.subarray(tables.cmap.offset, tables.cmap.offset + tables.cmap.length));
  const sub = cmap.readUInt32BE(8);
  assert(cmap.readUInt16BE(sub) === 0, 'a format 0 table');
  const was = [...cmap.subarray(sub + 6, sub + 262)];
  for (let code = 0; code < 256; code++) cmap[sub + 6 + (codes[code] ?? code)] = glyphs[was[code]] ?? was[code];
  const fresh = { glyf, loca, hmtx, cmap };
  const head = Buffer.from(b.subarray(tables.head.offset, tables.head.offset + tables.head.length));
  head.writeInt16BE(1, 50);
  fresh.head = head;
  const hhea = Buffer.from(b.subarray(tables.hhea.offset, tables.hhea.offset + tables.hhea.length));
  hhea.writeUInt16BE(count, 34);
  fresh.hhea = hhea;
  const names = Object.keys(tables);
  const dir = Buffer.from(b.subarray(0, 12 + 16 * names.length));
  const parts = [dir];
  let offset = dir.length;
  for (const name of names) {
    const data = fresh[name] ?? b.subarray(tables[name].offset, tables[name].offset + tables[name].length);
    dir.writeUInt32BE(offset, tables[name].at + 8);
    dir.writeUInt32BE(data.length, tables[name].at + 12);
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    parts.push(padded);
    offset += padded.length;
  }
  const program = new Uint8Array(Buffer.concat(parts));
  descriptor.set(N('FontFile2'), ctx.register(ctx.flateStream(program, { Length1: program.length })));
  const widths = font.lookup(N('Widths')).asArray();
  const moved = [...widths];
  widths.forEach((w, code) => { moved[codes[code] ?? code] = w; });
  font.set(N('Widths'), ctx.obj(moved));
  const map = latin1(decoded(font.lookup(N('ToUnicode'))));
  const remapped = map.replace(/<([0-9A-F]{2})> <([0-9A-F]{4})>/g, (_, code, letter) => `<${(codes[parseInt(code, 16)] ?? parseInt(code, 16)).toString(16).toUpperCase().padStart(2, '0')}> <${letter}>`);
  font.set(N('ToUnicode'), ctx.register(ctx.flateStream(remapped)));
  for (const page of doc.getPages()) {
    const content = contentStreams(ctx, page.node).map((s) => latin1(decoded(s))).join('\n');
    const recoded = content.replace(/<([0-9A-Fa-f]+)>Tj/g, (_, hex) => `<${hex.match(/../g).map((h) => (codes[parseInt(h, 16)] ?? parseInt(h, 16)).toString(16).toUpperCase().padStart(2, '0')).join('')}>Tj`);
    page.node.set(N('Contents'), ctx.register(ctx.flateStream(recoded)));
  }
  return doc.save();
}

/** Adds `text` (content operators) to the end of page `index`'s content, in a stream of its own. */
function addContent(doc, index, text) {
  const ctx = doc.context;
  const node = doc.getPages()[index].node;
  const parts = contentStreams(ctx, node).map((s) => ctx.getObjectRef(s));
  node.set(N('Contents'), ctx.obj([...parts, ctx.register(ctx.flateStream(text))]));
}

/** The letter's font, its name in page 2's list and its reference. */
function letterFont(doc) {
  const resources = doc.getPages()[1].node.Resources();
  const fonts = resources.lookup(N('Font'));
  const [key, ref] = fonts.entries()[0];
  return { resources, fonts, key: key.decodeText(), ref };
}

/**
 * The LibreOffice letter as a font whose space has no width in /Widths (code 5, the map's space,
 * is listed as 0), so the width of a space is the advance of the glyph code 32 leads to, its
 * program patched in place: glyph 0 is wider than the last glyph, and the (1, 0) table leads
 * code 32 to glyph `leads` (0 as it does) of its 7.
 */
async function letterWithoutSpace(leads = 0) {
  const doc = await load(letterBytes);
  const ctx = doc.context;
  const { dict: font } = fontOf(doc, '/TrueType');
  const descriptor = font.lookup(N('FontDescriptor'));
  const b = Buffer.from(decoded(descriptor.lookup(N('FontFile2'))));
  const at = (tag) => {
    for (let i = 0; i < b.readUInt16BE(4); i++) if (b.toString('latin1', 12 + 16 * i, 16 + 16 * i) === tag) return b.readUInt32BE(20 + 16 * i);
    throw new Error(`no ${tag} table`);
  };
  assert(b.readUInt16BE(at('maxp') + 4) === 7 && b.readUInt16BE(at('hhea') + 34) === 7, 'the letter has seven glyphs, each with its own metrics');
  assert(b.readUInt16BE(at('hmtx') + 24) === 2048, 'its last glyph is 2048 wide');
  b.writeUInt16BE(1500, at('hmtx'));
  b[at('cmap') + 12 + 6 + 32] = leads;
  descriptor.set(N('FontFile2'), ctx.register(ctx.flateStream(new Uint8Array(b), { Length1: b.length })));
  const widths = font.lookup(N('Widths')).asArray().map((w) => w.asNumber());
  assert(widths[5] === 500 && mapLetters(latin1(decoded(font.lookup(N('ToUnicode')))), 2).get(5) === '0020', 'code 5 is the space, 500 wide');
  widths[5] = 0;
  font.set(N('Widths'), ctx.obj(widths));
  return doc.save();
}

// ---- In Node ----

console.log('Numbering fonts again, the engine in Node');

await test("the map's letters are written again in the order of their codes (the app's FontForgettingTest)", () => {
  const head = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n';
  // cairo writes its entries in the order of first use, in lower case.
  const cairo = `${head}2 beginbfchar\n<44> <0044>\n<65> <0065>\nendbfchar\n\n1 beginbfrange\n<20> <21> <0020>\nendbfrange\n1 beginbfrange\n<30> <31> [<0030> <d83dde00>]\nendbfrange\nendcmap`;
  const letters = mapLetters(cairo, 2);
  eq([...letters.keys()], [0x44, 0x65, 0x20, 0x21, 0x30, 0x31], 'read in the order written');
  eq(renumber.withLetters(cairo, 2, new Map([[0x44, '0044'], [0x20, '0020'], [0x31, 'D83DDE00']])),
    `${head}3 beginbfchar\n<20> <0020>\n<31> <D83DDE00>\n<44> <0044>\nendbfchar\nendcmap`, 'one bfchar section in the place of all of them, codes rising');
  const many = renumber.withLetters(cairo, 4, new Map(Array.from({ length: 150 }, (_, i) => [i + 1, '0041'])));
  eq(many.match(/\d+ beginbfchar/g), ['100 beginbfchar', '50 beginbfchar'], 'a hundred to a section');
  assert(many.includes('<0096> <0041>'), 'four digits a code');
  assert(renumber.withLetters(cairo, 2, new Map()) === null, 'no letters: nothing');
  assert(renumber.withLetters(`${head}endcmap`, 2, new Map([[1, '0041']])) === null, 'no section: nothing');
  assert(renumber.withLetters(`${head}1 beginbfchar\n<01> <0041>\nendbfchar\n/X def\n1 beginbfchar\n<02> <0042>\nendbfchar`, 2, new Map([[1, '0041']])) === null, 'something between two sections: nothing');
});

await test("libreoffice's font is numbered again, so the page that stays tells nothing of the order", async () => {
  // The app's libreOfficesFontIsNumberedAgainSoThePageThatStaysTellsNothingOfTheOrder. LibreOffice
  // numbers 山田太郎 様 1, 2, 3, 4...: page 2's 太郎 keeps 3 and 4, which say that page 1 showed two
  // letters first. Numbered again, page 2's codes and glyphs follow its own letters' order.
  const told = await forget(letterBytes, { renumber: false });
  eq(told.told, 1, 'without numbering again, the font tells');
  const { told: telling, doc } = await forget(letterBytes);
  eq(telling, 0, 'numbered again, it no longer does');
  const font = fontOf(doc, '/TrueType');
  const content = contentOf(doc, 1);
  const codes = codesShown(content, 2);
  eq(copiedOut(font.map, codes, 2), '太郎', 'page 2 copies out 太郎');
  const glyphs = fontkit.create(Buffer.from(font.program)).numGlyphs;
  assert(glyphs <= 4, `only those glyphs are left, glyph 0 and one for the space: ${glyphs}`);
  eq(font.dict.lookup(N('LastChar')).asNumber(), glyphs - 1, 'the codes are 1 to the number of letters left: no slot is empty');
  assert(/^\/[A-Z]{6}\+IPAGothic$/.test(font.name) && !font.name.startsWith('/BAAAAA+'), `the tag before the name is a new one: ${font.name}`);
  // Each code page 2 shows draws, through the new program's own table, the glyph it drew.
  const before = (await load(letterBytes));
  eq(drawn(font.program, codes), drawn(fontOf(before, '/TrueType').program, codesShown(contentOf(before, 1), 2)), 'the same outlines and widths, by fontkit');
  assert(codes.every((code) => code >= 1 && code <= 3), `page 2's codes are among the three left: ${codes}`);
});

await test('two letters that differ only in the order the redacted page showed its letters come out the same', async () => {
  // As if page 1 had shown 太郎 first: codes 3 4 1 2 become 1 2 3 4, and the glyphs too.
  const other = await letterInAnotherOrder({ 1: 3, 2: 4, 3: 1, 4: 2 }, { 1: 4, 2: 5, 3: 1, 4: 2, 5: 6, 6: 3 });
  const a = await forget(letterBytes);
  const b = await forget(other);
  eq([a.told, b.told], [0, 0], 'neither tells');
  const fa = fontOf(a.doc, '/TrueType');
  const fb = fontOf(b.doc, '/TrueType');
  assert(contentOf(await load(other), 1) !== contentOf(await load(letterBytes), 1), 'page 2 shows other codes to begin with');
  assert(Buffer.compare(Buffer.from(fa.program), Buffer.from(fb.program)) === 0, 'the same program, byte for byte');
  eq([fb.map, fb.widths, fb.name], [fa.map, fa.widths, fa.name], 'the same map, widths and name');
  eq(contentOf(b.doc, 1), contentOf(a.doc, 1), "the same strings on page 2");
});

await test("a composite font as pdf-lib (and cairo) writes one is numbered again: /W, the map, the glyphs and page 2's strings", async () => {
  const bytes = await composite(['Wolfgang Tifflinger', 'gnome']);
  eq((await forget(bytes, { renumber: false })).told, 1, 'without numbering again, the font tells');
  const { told, doc } = await forget(bytes);
  eq(told, 0, 'numbered again, it no longer does');
  const font = fontOf(doc, '/Type0');
  const codes = codesShown(contentOf(doc, 1), 4);
  eq(copiedOut(font.map, codes, 4), 'gnome', 'page 2 copies out gnome');
  eq(new Set(codes).size, 5, 'five codes');
  assert(Math.max(...codes) <= 6, `numbered from 1, the space among them: ${codes}`);
  assert(/^ \s*\[ 0 \[ [\d. ]+\] \]$/.test(font.widths.replace(/^ +/, ' ')), `/W is one run from code 0: ${font.widths}`);
  const before = await load(bytes);
  eq(outlines(font.program, codes), outlines(fontOf(before, '/Type0').program, codesShown(contentOf(before, 1), 4)), 'each code draws the glyph its old one drew');
  // Two PDFs that differ only in page 1's letters.
  const other = await forget(await composite(['Rudolf Bergmann', 'gnome']));
  eq(other.told, 0, 'the other neither');
  const fo = fontOf(other.doc, '/Type0');
  assert(Buffer.compare(Buffer.from(fo.program), Buffer.from(font.program)) === 0, 'the same program, byte for byte');
  eq([fo.map, fo.widths], [font.map, font.widths], 'the same map and widths');
  eq(contentOf(other.doc, 1).replace(/\/F1-\d+/g, '/F'), contentOf(doc, 1).replace(/\/F1-\d+/g, '/F'), "the same strings on page 2");
});

await test('a font that names its letters (cairo\'s WinAnsi TrueType) keeps its codes; its glyphs and map are written again', async () => {
  const bytes = await named(['Secret plan', 'gnome']);
  eq((await forget(bytes, { renumber: false })).told, 1, 'without numbering again, the font tells');
  const { told, doc } = await forget(bytes);
  eq(told, 0, 'numbered again, it no longer does');
  const before = await load(bytes);
  eq(contentOf(doc, 1), contentOf(before, 1), "page 2's content is as it was");
  const font = fontOf(doc, '/TrueType');
  const old = fontOf(before, '/TrueType');
  const read = fontkit.create(Buffer.from(font.program));
  const whole = fontkit.create(Buffer.from(old.program));
  assert(read.numGlyphs <= 8 && read.numGlyphs < whole.numGlyphs, `the glyphs of g, n, o, m, e and the space, and glyph 0: ${read.numGlyphs} of ${whole.numGlyphs}`);
  for (const c of 'gnome ') {
    const a = read.glyphForCodePoint(c.charCodeAt(0));
    const b = whole.glyphForCodePoint(c.charCodeAt(0));
    assert(a.id > 0 && a.path.toSVG() === b.path.toSVG() && a.advanceWidth === b.advanceWidth, `${c} draws as it did`);
  }
  eq(font.widths.split(' ').slice(0, 2), ['32', '111'], 'its widths from the space to o');
  assert(/^\/[A-Z]{6}\+LiberationSans$/.test(font.name) && font.name !== '/CAIROA+LiberationSans', `a new tag: ${font.name}`);
  eq([...mapLetters(font.map, 2).keys()], [0x20, 0x65, 0x67, 0x6D, 0x6E, 0x6F], 'the map lists the letters left in the order of their codes');
  const other = await forget(await named(['Hidden name', 'gnome']));
  const fo = fontOf(other.doc, '/TrueType');
  eq(other.told, 0, 'the other neither');
  assert(Buffer.compare(Buffer.from(fo.program), Buffer.from(font.program)) === 0 && fo.map === font.map && fo.widths === font.widths && fo.name === font.name, 'two PDFs that differ only in page 1 give the same font');
});

await test('whatever is not understood beyond doubt leaves the font as forgetting alone leaves it, and it is told', async () => {
  // Each change to the letter, with and without numbering again: the font as forgetting leaves
  // it, and counted.
  const cases = {
    'a form field may be drawn with it (/AcroForm /DR)': (doc) => {
      const { ref } = letterFont(doc);
      doc.catalog.set(N('AcroForm'), doc.context.obj({ Fields: [], DR: { Font: { F1: ref } } }));
    },
    'a graphics state sets it': (doc) => {
      const { resources, ref } = letterFont(doc);
      resources.set(N('ExtGState'), doc.context.obj({ G9: { Font: [ref, 12] } }));
    },
    'a string not every viewer reads alike (an octal escape past \\377)': (doc) => addContent(doc, 1, `BT /${letterFont(doc).key} 14 Tf 72 600 Td (\\403\\004) Tj ET`),
    'an inline image on the page': (doc) => addContent(doc, 1, 'q 10 0 0 10 72 500 cm BI /W 1 /H 1 /BPC 8 /CS /G ID \x80 EI Q'),
    'word spacing': (doc) => addContent(doc, 1, `BT 2 Tw /${letterFont(doc).key} 14 Tf 72 600 Td <03> Tj ET`),
    'a Q with nothing saved': (doc) => addContent(doc, 1, 'Q'),
    'pages drawn from outside the page tree (/Names /Templates)': (doc) => doc.catalog.set(N('Names'), doc.context.obj({ Templates: { Names: [] } })),
    'a Type 3 glyph shows it': (doc) => {
      const ctx = doc.context;
      const { resources, fonts, key, ref } = letterFont(doc);
      const proc = ctx.register(ctx.flateStream(`1000 0 d0 BT /${key} 1 Tf <03> Tj ET`));
      fonts.set(N('T3'), ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1000, 1000], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], Resources: { Font: { [key]: ref } }, CharProcs: { a: proc }, Encoding: { Type: 'Encoding', Differences: [97, 'a'] }, FirstChar: 97, LastChar: 97, Widths: [1000] })));
      void resources;
      addContent(doc, 1, 'BT /T3 12 Tf 72 400 Td (a) Tj ET');
    },
    'a pattern shows it': (doc) => {
      const ctx = doc.context;
      const { resources, key, ref } = letterFont(doc);
      const cell = ctx.register(ctx.flateStream(`BT /${key} 10 Tf 0 0 Td <03> Tj ET`, { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 20, 20], XStep: 20, YStep: 20, Resources: { Font: { [key]: ref } } }));
      resources.set(N('Pattern'), ctx.obj({ P1: cell }));
      addContent(doc, 1, '/Pattern cs /P1 scn 72 300 100 100 re f');
    },
  };
  for (const [label, change] of Object.entries(cases)) {
    const alone = await forget(letterBytes, { renumber: false, change });
    const tried = await forget(letterBytes, { change });
    eq(tried.told, 1, `${label}: the font is still counted`);
    eq(stateOf(fontOf(tried.doc, '/TrueType')), stateOf(fontOf(alone.doc, '/TrueType')), `${label}: the font is as forgetting alone leaves it`);
    eq(contentOf(tried.doc, 1), contentOf(alone.doc, 1), `${label}: page 2's strings are as they were`);
  }
  // A program with a table this doesn't know (the layout table GSUB), which a viewer may read.
  const withLayout = await named(['Secret plan', 'gnome'], { gsub: true });
  const alone = await forget(withLayout, { renumber: false });
  const tried = await forget(withLayout);
  eq(tried.told, 1, 'a program with GSUB: still counted');
  eq(stateOf(fontOf(tried.doc, '/TrueType')), stateOf(fontOf(alone.doc, '/TrueType')), 'a program with GSUB: the font as forgetting alone leaves it');
});

await test("a font whose old tag MuPDF takes for a DynaLab font (DF, DLC) is left as it is and counted; any other is numbered again (the app's 564b051c)", async () => {
  // Every /BaseFont and /FontName as `name(real)` makes it from its part after the tag (pdf-lib writes none).
  const renamed = (name) => (doc) => {
    for (const [, dict] of doc.context.enumerateIndirectObjects()) {
      if (!(dict instanceof PDFDict)) continue;
      for (const key of ['BaseFont', 'FontName']) {
        const value = dict.get(N(key));
        if (value instanceof PDFName) dict.set(N(key), N(name(value.decodeText().replace(/^[A-Z]{6}\+/, ''))));
      }
    }
  };
  const kinds = {
    "LibreOffice's (one byte, by first use)": [letterBytes, '/TrueType'],
    "a composite font (pdf-lib's and cairo's)": [await composite(['Wolfgang Tifflinger', 'gnome']), '/Type0'],
    "a font that names its letters (cairo's)": [await named(['Secret plan', 'gnome']), '/TrueType'],
  };
  for (const [kind, [bytes, subtype]] of Object.entries(kinds)) {
    // DynaLab by its old tag: a new tag (never DF or DLC) would no longer be.
    for (const tag of ['DFAAAA', 'DLCAAA']) {
      const change = renamed((real) => `${tag}+${real}`);
      const alone = await forget(bytes, { renumber: false, change });
      const tried = await forget(bytes, { change });
      eq(tried.told, 1, `${kind}, ${tag}: still counted`);
      const font = fontOf(tried.doc, subtype);
      eq(stateOf(font), stateOf(fontOf(alone.doc, subtype)), `${kind}, ${tag}: the font as forgetting alone leaves it`);
      assert(font.name.startsWith(`/${tag}+`), `${kind}, ${tag}: its name keeps its tag: ${font.name}`);
      eq(contentOf(tried.doc, 1), contentOf(alone.doc, 1), `${kind}, ${tag}: page 2's strings are as they were`);
    }
    // Not DynaLab (DE, close to DF), or DynaLab by its real part both before and after: numbered again.
    for (const [tag, real] of [['DEAAAA', ''], ['BAAAAA', 'DF']]) {
      const label = `${tag}+${real}`;
      const tried = await forget(bytes, { change: renamed((rest) => `${label}${rest}`) });
      eq(tried.told, 0, `${kind}, ${label}: numbered again, it no longer tells`);
      const font = fontOf(tried.doc, subtype);
      assert(new RegExp(`^/[A-Z]{6}\\+${real}`).test(font.name) && !/^\/(DF|DLC)/.test(font.name) && !font.name.startsWith(`/${tag}+`), `${kind}, ${label}: a new tag: ${font.name}`);
    }
  }
});

await test("where code 32 leads to no glyph, the space is glyph 0's width, as PDFBox takes it, and the font is numbered again", async () => {
  // The app compares PDFBox's getSpaceWidth before and after: the width the map's space or code
  // 32 is listed with, else the advance of the glyph code 32 leads to, glyph 0 (.notdef) where it
  // leads to none (or, in a composite font, past the program's glyphs), and only then the mean
  // width, which changes once the widths are cut. cairo writes such fonts for a bold or styled run without a space (the
  // app's corpus, cairo-lo-styles.pdf: the app numbers it again).
  const composed = await composite(['Wolfgang', 'gnome']);
  eq((await forget(composed, { renumber: false })).told, 1, 'a composite subset without a space: without numbering again, it tells');
  const done = await forget(composed);
  eq(done.told, 0, 'a composite subset without a space (CID 32 past its glyphs) is numbered again');
  eq(copiedOut(fontOf(done.doc, '/Type0').map, codesShown(contentOf(done.doc, 1), 4), 4), 'gnome', 'page 2 still copies out gnome');
  // A font that names its letters, whose code 32 leads to no glyph: named by /Differences for a
  // letter the program hasn't.
  const bytes = await named(['Secretplan', 'gnome'], { spaceName: 'uniE000' });
  eq((await forget(bytes, { renumber: false })).told, 1, 'a named font whose code 32 has no glyph: without numbering again, it tells');
  const { told, doc } = await forget(bytes);
  eq(told, 0, 'a named font whose code 32 has no glyph is numbered again');
  const before = await load(bytes);
  eq(contentOf(doc, 1), contentOf(before, 1), "its page 2's content is as it was");
});

await test("a one-byte font whose code 32 leads past the program's glyphs has the last glyph's space, as PDFBox hands it on: it is left and counted", async () => {
  // PDFBox clamps a glyph past the program to glyph 0 only for a Type0 Identity font
  // (PDCIDFontType2.codeToGID); a one-byte font hands it on, and HorizontalMetricsTable gives the
  // last advance for it. The space of the font as it was (the last glyph's, 1000) is not the one
  // of the font numbered again (code 32 leads to glyph 0 there, 732), so the app's check fails and
  // the font stays as it is. The same font whose code 32 leads to glyph 0 is numbered again.
  const control = await letterWithoutSpace();
  eq((await forget(control, { renumber: false })).told, 1, 'a font whose space has no width: without numbering again, it tells');
  const again = await forget(control);
  eq(again.told, 0, 'a font whose space has no width, code 32 to glyph 0: numbered again');
  eq(copiedOut(fontOf(again.doc, '/TrueType').map, codesShown(contentOf(again.doc, 1), 2), 2), '太郎', 'page 2 still copies out 太郎');
  const past = await letterWithoutSpace(200);
  const alone = await forget(past, { renumber: false });
  const tried = await forget(past);
  eq([alone.told, tried.told], [1, 1], 'code 32 to glyph 200 of 7: counted, with and without numbering again');
  eq(stateOf(fontOf(tried.doc, '/TrueType')), stateOf(fontOf(alone.doc, '/TrueType')), 'the font is as forgetting alone leaves it');
  eq(contentOf(tried.doc, 1), contentOf(alone.doc, 1), "page 2's strings are as they were");
});

await test("a content stream whose /Length counts bytes after its zlib data is read as zlib reads it: its checksum where the data end", async () => {
  // java.util.zip's Inflater, which the app checks a stream with, stops at the end of the zlib
  // data and the checksum right after them, and lets what follows be: a line's end before
  // endstream that /Length counts. A wrong checksum still leaves the font as it is.
  const after = (tail, wrongSum = false) => (doc) => {
    const ctx = doc.context;
    const node = doc.getPages()[1].node;
    const parts = contentStreams(ctx, node);
    assert(parts.length === 1 && parts[0] instanceof PDFRawStream, "page 2's content is one stream as written");
    const raw = Uint8Array.from([...parts[0].contents, ...tail]);
    if (wrongSum) raw[raw.length - tail.length - 1] ^= 0xFF;
    node.set(N('Contents'), ctx.register(PDFRawStream.of(parts[0].dict.clone(ctx), raw)));
  };
  const tails = { 'a line feed': [10], 'a carriage return and a line feed': [13, 10], 'six null bytes': [0, 0, 0, 0, 0, 0] };
  const { doc: plainly } = await forget(letterBytes);
  for (const [label, tail] of Object.entries(tails)) {
    const { told, doc } = await forget(letterBytes, { change: after(tail) });
    eq(told, 0, `${label} after the data: numbered again`);
    eq(stateOf(fontOf(doc, '/TrueType')), stateOf(fontOf(plainly, '/TrueType')), `${label} after the data: the font as without it`);
    eq(contentOf(doc, 1), contentOf(plainly, 1), `${label} after the data: page 2's strings as without it`);
    const alone = await forget(letterBytes, { renumber: false, change: after(tail, true) });
    const tried = await forget(letterBytes, { change: after(tail, true) });
    eq(tried.told, 1, `${label} after a wrong checksum: still counted`);
    eq(stateOf(fontOf(tried.doc, '/TrueType')), stateOf(fontOf(alone.doc, '/TrueType')), `${label} after a wrong checksum: the font as forgetting alone leaves it`);
  }
});

await test("a form drawn under two fonts by one name leaves the font as it was (the app's two-fonts case)", async () => {
  // A form without resources of its own shows its text with whatever font its page names FX:
  // LibreOffice's on page 2, Helvetica on page 3. Its bytes can't be written for one of them.
  const change = (doc) => {
    const ctx = doc.context;
    const form = ctx.register(ctx.flateStream('BT /FX 20 Tf 72 500 Td <0304> Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842] }));
    const page2 = doc.getPages()[1].node;
    const { ref } = letterFont(doc);
    const own = page2.Resources().clone(ctx);
    own.set(N('Font'), page2.Resources().lookup(N('Font')).clone(ctx));
    own.lookup(N('Font')).set(N('FX'), ref);
    own.set(N('XObject'), ctx.obj({ Fm: form }));
    page2.set(N('Resources'), own);
    addContent(doc, 1, 'q /Fm Do Q');
    const helvetica = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
    const three = doc.addPage([595, 842]);
    // Page 3 lists LibreOffice's font too, under another name, so it is read (a page that can't
    // reach the font isn't, and is looked at as one not read).
    three.node.set(N('Resources'), ctx.obj({ Font: { FX: helvetica, FL: ref }, XObject: { Fm: form } }));
    three.node.set(N('Contents'), ctx.register(ctx.flateStream('BT /FX 20 Tf 72 700 Td (Page three) Tj ET q /Fm Do Q')));
  };
  const alone = await forget(letterBytes, { renumber: false, change });
  const tried = await forget(letterBytes, { change });
  eq(tried.told, 1, 'the font is still counted');
  eq(stateOf(fontOf(tried.doc, '/TrueType')), stateOf(fontOf(alone.doc, '/TrueType')), 'its map and program are as forgetting alone leaves them');
});

await test("a page a link leads to is looked at though it isn't read (the app's linked-twin case)", async () => {
  // Pages 3 and 4 reach no font of page 1's, so neither is read. Page 4 draws page 2's very
  // content with Helvetica under the name page 2 gives LibreOffice's font, and page 3 links to it:
  // page 4 must still be looked at, or page 2's strings, written for new codes, would change it.
  const change = (doc) => {
    const ctx = doc.context;
    const { key } = letterFont(doc);
    const helvetica = () => ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
    const three = doc.addPage([595, 842]);
    three.node.set(N('Resources'), ctx.obj({ Font: { FH: helvetica() } }));
    three.node.set(N('Contents'), ctx.register(ctx.flateStream('BT /FH 20 Tf 72 700 Td (Contents) Tj ET')));
    const twin = doc.addPage([595, 842]);
    twin.node.set(N('Resources'), ctx.obj({ Font: { [key]: helvetica() } }));
    twin.node.set(N('Contents'), doc.getPages()[1].node.get(N('Contents')));
    three.node.set(N('Annots'), ctx.obj([ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 690, 300, 720], Dest: [twin.ref, 'Fit'] })]));
  };
  const tried = await forget(letterBytes, { change });
  eq(tried.told, 1, 'the font is still counted');
  const alone = await forget(letterBytes, { renumber: false, change });
  eq(contentOf(tried.doc, 3), contentOf(alone.doc, 3), 'page 4 draws what it drew');
});

await test('a page turned, a page with no text and two pages sharing one content stream', async () => {
  const bytes = await composite(['Wolfgang Tifflinger', 'gnome', '', 'gnome', 'one'], {
    rotate: { 1: 90 },
    change: (doc) => {
      // Page 5 draws page 4's very content, with page 4's resources (pdf-lib names a font anew on each page).
      const [, , , four, five] = doc.getPages();
      five.node.set(N('Contents'), four.node.get(N('Contents')));
      five.node.set(N('Resources'), four.node.get(N('Resources')));
    },
  });
  const before = await load(bytes);
  const { told, doc } = await forget(bytes);
  eq(told, 0, 'numbered again');
  eq(contentOf(doc, 2), contentOf(before, 2), 'the page with no text is as it was');
  const contents = (i) => doc.getPages()[i].node.get(N('Contents'));
  assert(contents(3) === contents(4) || String(contents(3)) === String(contents(4)), 'pages 4 and 5 still share one content stream');
  const font = fontOf(doc, '/Type0');
  eq(copiedOut(font.map, codesShown(contentOf(doc, 1), 4), 4), 'gnome', 'the turned page copies out gnome');
  eq(copiedOut(font.map, codesShown(contentOf(doc, 4), 4), 4), 'gnome', 'and so does page 5, through the stream it shares');
});

await test("numbering again stopped at any point leaves nothing half done (the app's every-check case)", async () => {
  // Stopped at each of its ticks in turn, the fonts step leaves the font either numbered again
  // with the page's strings, or neither: page 2 still copies out 太郎 with the glyphs it had.
  let ticks = 0;
  await forget(letterBytes, { tick: async () => { ticks++; } });
  assert(ticks > 3, `it ticks more than a few times: ${ticks}`);
  const original = await load(letterBytes);
  const wanted = drawn(fontOf(original, '/TrueType').program, codesShown(contentOf(original, 1), 2));
  const stop = new Error('stopped');
  let renumbered = 0;
  for (let at = 1; at <= ticks; at++) {
    let count = 0;
    let doc = null;
    try {
      await forget(letterBytes, {
        tick: async () => { if (++count === at) throw stop; },
        change: (d) => { doc = d; },
      });
      throw new Error(`not stopped at tick ${at}`);
    } catch (e) {
      assert(e === stop, `stopped at tick ${at}, the stop comes through as it was: ${e.message}`);
    }
    const font = fontOf(doc, '/TrueType');
    const codes = codesShown(contentOf(doc, 1), 2);
    eq(copiedOut(font.map, codes, 2), '太郎', `stopped at tick ${at}: page 2 copies out 太郎`);
    eq(drawn(font.program, codes), wanted, `stopped at tick ${at}: and draws the glyphs it drew`);
    if (font.dict.lookup(N('LastChar')).asNumber() < 6) renumbered++;
  }
  eq(renumbered, 0, 'a stop anywhere leaves the font not numbered again');
});

await test('a PDF without a font of a kind numbered again costs nothing: renumber.js not loaded, nothing changed', async () => {
  // Redact hands forgetFonts what loads renumber.js; for a PDF whose pages that go show no font of
  // a kind of kinds.js, it isn't loaded, and the pages that stay are read as without it. Helvetica,
  // a standard font, shared by the page that goes and one that stays.
  const doc = await PDFDocument.create({ updateMetadata: false });
  const helvetica = await doc.embedFont('Helvetica');
  doc.addPage([595, 842]).drawText('Wolfgang Tifflinger', { x: 72, y: 700, size: 20, font: helvetica });
  doc.addPage([595, 842]).drawText('gnome', { x: 72, y: 700, size: 20, font: helvetica });
  const bytes = await doc.save();
  const calls = { began: 0, renumbered: 0, ticksInside: 0, watched: [] };
  let inside = false;
  const spy = {
    ...renumber,
    Checking: class extends renumber.Checking {
      constructor(ctx, fonts) {
        super(ctx, fonts);
        calls.watched.push(fonts.size);
      }

      began(source) {
        calls.began++;
        return super.began(source);
      }
    },
    renumber: async (...args) => {
      calls.renumbered++;
      inside = true;
      try {
        return await renumber.renumber(...args);
      } finally {
        inside = false;
      }
    },
  };
  const loaded = await load(bytes);
  const reader = new ContentReader(loaded);
  const nodes = loaded.getPages().map((p) => p.node);
  let loads = 0;
  const loader = async () => { loads++; return spy; };
  const told = await forgetFonts(reader, nodes, new Set([0]), async () => { if (inside) calls.ticksInside++; }, { telling: true, namedFieldFonts: true, stretches: true, renumber: loader });
  eq(told, 0, 'nothing told');
  eq(loads, 0, 'renumber.js not loaded');
  eq(calls, { began: 0, renumbered: 0, ticksInside: 0, watched: [] }, 'no font watched, no page read with places, nothing surveyed');
  const plainRun = await forget(bytes, { renumber: false });
  eq(Buffer.from(await loaded.save()).equals(Buffer.from(await plainRun.doc.save())), true, 'the same document as without numbering again');
  // The letter, whose font is LibreOffice's: loaded once, and numbered again.
  const letter = await load(letterBytes);
  const letterTold = await forgetFonts(new ContentReader(letter), letter.getPages().map((p) => p.node), new Set([0]), async () => {}, { telling: true, namedFieldFonts: true, stretches: true, renumber: loader });
  eq([loads, letterTold, calls.renumbered], [1, 0, 1], "the letter's font: renumber.js loaded once, and the font numbered again");
  // Should it not load (offline before its first use), the font is left and counted.
  const left = await load(letterBytes);
  const leftTold = await forgetFonts(new ContentReader(left), left.getPages().map((p) => p.node), new Set([0]), async () => {}, { telling: true, namedFieldFonts: true, stretches: true, renumber: async () => { throw new TypeError('Failed to fetch dynamically imported module'); } });
  eq(leftTold, 1, 'renumber.js not loaded: the font counted');
  eq(stateOf(fontOf(left, '/TrueType')), stateOf(fontOf((await forget(letterBytes, { renumber: false })).doc, '/TrueType')), 'and left as forgetting alone leaves it');
});

await test('a Cancel while renumber.js is still loading is heard at once, and a slow load that ends is used', async () => {
  // Before its first use renumber.js comes from the network; a stalled one mustn't hold a Cancel
  // until it ends. The loader here takes 2 s; the stop comes after 50 ms.
  const slow = (ms, value) => () => new Promise((ok, fail) => setTimeout(() => (value instanceof Error ? fail(value) : ok(value)), ms));
  const letter = await load(letterBytes);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  const started = performance.now();
  let error = null;
  try {
    await forgetFonts(new ContentReader(letter), letter.getPages().map((p) => p.node), new Set([0]), ticker(stop.signal), { telling: true, namedFieldFonts: true, stretches: true, renumber: slow(2000, renumber) });
  } catch (e) {
    error = e?.name ?? String(e);
  }
  const took = performance.now() - started;
  eq(error, 'CancelledError', 'the run stops');
  assert(took < 1000, `the stop heard before renumber.js came: after ${Math.round(took)} ms`);
  // Not stopped, a load that takes a while is waited for and used; one that fails after a while
  // leaves the font as forgetting alone does, counted.
  const waited = await load(letterBytes);
  const told = await forgetFonts(new ContentReader(waited), waited.getPages().map((p) => p.node), new Set([0]), ticker(new AbortController().signal), { telling: true, namedFieldFonts: true, stretches: true, renumber: slow(300, renumber) });
  eq(told, 0, 'a slow load: the font numbered again');
  eq(stateOf(fontOf(waited, '/TrueType')), stateOf(fontOf((await forget(letterBytes)).doc, '/TrueType')), 'as with renumber.js at hand');
  const failed = await load(letterBytes);
  const failedTold = await forgetFonts(new ContentReader(failed), failed.getPages().map((p) => p.node), new Set([0]), ticker(new AbortController().signal), { telling: true, namedFieldFonts: true, stretches: true, renumber: slow(300, new TypeError('Failed to fetch dynamically imported module')) });
  eq(failedTold, 1, 'a load that fails after a while: the font counted');
  eq(stateOf(fontOf(failed, '/TrueType')), stateOf(fontOf((await forget(letterBytes, { renumber: false })).doc, '/TrueType')), 'and left as forgetting alone leaves it');
});

await test('a second PDF after one numbered again is done as on its own, and the first once more as the first time', async () => {
  const letterFirst = await forget(letterBytes);
  const first = stateOf(fontOf(letterFirst.doc, '/TrueType'));
  const composed = await composite(['Wolfgang Tifflinger', 'gnome']);
  const alone = await forget(composed);
  const afterLetter = await forget(composed);
  eq(stateOf(fontOf(afterLetter.doc, '/Type0')), stateOf(fontOf(alone.doc, '/Type0')), 'the composite PDF as on its own');
  const again = await forget(letterBytes);
  eq(stateOf(fontOf(again.doc, '/TrueType')), first, 'the letter once more as the first time');
  eq(contentOf(again.doc, 1), contentOf(letterFirst.doc, 1), "and its page 2's strings");
});

// ---- Redact PDF whole, in the browsers ----

/** Page `index` as pdf.js shows it at twice its size, and as it copies out. */
async function look(page, url, bytes, index) {
  return page.evaluate(async ({ src, b64, index }) => {
    const { openPdfJs } = await import(src);
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const pdf = await openPdfJs(data);
    try {
      const pg = await pdf.getPage(index + 1);
      const viewport = pg.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const context = canvas.getContext('2d');
      await pg.render({ canvasContext: context, canvas, viewport }).promise;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let sum = 0;
      let ink = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        sum = (sum * 31 + pixels[i] + pixels[i + 1] * 7 + pixels[i + 2] * 13) >>> 0;
        if (pixels[i] < 128) ink++;
      }
      const content = await pg.getTextContent();
      return { sum, ink, width: canvas.width, height: canvas.height, text: content.items.map((i) => i.str).join(' '), items: content.items.map((i) => [i.str, i.transform, i.width]) };
    } finally {
      await pdf.loadingTask.destroy();
    }
  }, { src: new URL('app/js/lib/pdfjs.js', url).href, b64: Buffer.from(bytes).toString('base64'), index });
}

/** Whether page `index` of `after` looks pixel for pixel and copies out as page `index` of `before` in pdf.js, and shows something. */
async function sameAs(page, url, before, after, index) {
  const a = await look(page, url, before, index);
  const b = await look(page, url, after, index);
  return a.ink > 0 && a.sum === b.sum && a.width === b.width && a.height === b.height && a.text === b.text && JSON.stringify(a.items) === JSON.stringify(b.items);
}

const redact = (page, url, bytes, options) => runInPage(page, url, ENGINE, 'redactPdf', { name: 'in.pdf', bytes }, { boxes: { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] }, ...options });

/** Every stream of a saved PDF, decoded. */
async function streamsOf(bytes) {
  const doc = await load(bytes);
  const out = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    try {
      out.push(Buffer.from(decoded(object)));
    } catch {
      // An image's own filter: no text in it.
    }
  }
  return out;
}

/** A letter of `pages` pages (LibreOffice's): page 1 as it is, every other one page 2's 太郎 forty-five times in lines. */
async function longLetter(pages) {
  const doc = await load(letterBytes);
  const ctx = doc.context;
  const two = doc.getPages()[1].node;
  const { key } = letterFont(doc);
  const lines = Array.from({ length: 45 }, (_, i) => `BT 56.8 ${800 - 16 * i} Td /${key} 14 Tf<0304050304>Tj ET`).join('\n');
  two.set(N('Contents'), ctx.register(ctx.flateStream(`q 0 0 0 rg\n${lines}\nQ`)));
  for (let i = 2; i < pages; i++) {
    const copy = doc.addPage([595.3, 841.9]);
    copy.node.set(N('Resources'), two.get(N('Resources')));
    copy.node.set(N('Contents'), ctx.register(ctx.flateStream(`q 0 0 0 rg\n${lines}\nQ`)));
  }
  return doc.save({ useObjectStreams: true });
}

async function run(browser, { viewport } = {}) {
  await withPage(async (page, url) => {
    await page.goto(url + 'robots.txt');
    console.log(`Redact PDF in ${browser}`);

    await test("libreoffice's letter: told no more, page 2 the same, and neither the old program nor page 2's old string left in the file", async () => {
      const plain = await redact(page, url, letterBytes, { renumber: false });
      const result = await redact(page, url, letterBytes);
      eq([plain.fontsTelling, result.fontsTelling], [1, 0], 'told without numbering again, not with it');
      assert(await sameAs(page, url, letterBytes, result.bytes, 1), 'page 2 looks and copies out as before');
      const oldProgram = Buffer.from(fontOf(await load(plain.bytes), '/TrueType').program);
      const streams = await streamsOf(result.bytes);
      assert(!streams.some((s) => s.equals(oldProgram)), 'the program as forgetting alone leaves it is gone');
      assert(!streams.some((s) => s.toString('latin1').includes('<0304>Tj')), "page 2's old string is gone");
      assert(streams.some((s) => s.toString('latin1').includes('<0203>Tj')), 'its new one is there');
    });

    await test('a composite font and a font that names its letters: told no more, page 2 the same', async () => {
      for (const [label, bytes] of [['composite', await composite(['Wolfgang Tifflinger', 'gnome'])], ['named', await named(['Secret plan', 'gnome'])]]) {
        const result = await redact(page, url, bytes);
        eq(result.fontsTelling, 0, `${label}: told no more`);
        assert(await sameAs(page, url, bytes, result.bytes, 1), `${label}: page 2 looks and copies out as before`);
      }
    });

    await test('a page turned, a page with no text and two pages sharing one content stream look as before', async () => {
      const bytes = await composite(['Wolfgang Tifflinger', 'gnome', '', 'gnome', 'one'], {
        rotate: { 1: 90 },
        change: (doc) => {
          const [, , , four, five] = doc.getPages();
          five.node.set(N('Contents'), four.node.get(N('Contents')));
          five.node.set(N('Resources'), four.node.get(N('Resources')));
        },
      });
      const result = await redact(page, url, bytes);
      eq(result.fontsTelling, 0, 'told no more');
      for (const i of [1, 2, 3, 4]) assert(await sameAs(page, url, bytes, result.bytes, i), `page ${i + 1} looks and copies out as before`);
    });

    await test('a cancel during the fonts step stops it, and the next run is whole', async () => {
      const bytes = await longLetter(40);
      const r = await page.evaluate(async ({ src, b64 }) => {
        const { redactPdf } = await import(src);
        const input = { name: 'long.pdf', bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) };
        const boxes = { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
        const stop = new AbortController();
        let error = null;
        try {
          // The fonts step comes right after the first step is told.
          await redactPdf(input, { boxes }, { signal: stop.signal, onProgress: (done) => { if (done === 1) stop.abort(); } });
        } catch (e) {
          error = e?.name ?? String(e);
        }
        const whole = await redactPdf(input, { boxes });
        return { error, told: whole.fontsTelling };
      }, { src: new URL(ENGINE, url).href, b64: Buffer.from(bytes).toString('base64') });
      assert(r.error, 'the cancelled run rejects');
      eq(r.told, 0, 'the next run numbers the font again');
    });

    if (browser === 'chromium') {
      await test('a long LibreOffice document: the time numbering again takes, and the page stays responsive', async () => {
        const bytes = await longLetter(300);
        const timed = (renumbering) => page.evaluate(async ({ src, b64, renumbering }) => {
          const { redactPdf } = await import(src);
          let last = performance.now();
          let worst = 0;
          const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 5);
          const started = performance.now();
          const out = await redactPdf({ name: 'long.pdf', bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }, { boxes: { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] }, renumber: renumbering });
          clearInterval(timer);
          let text = '';
          for (let i = 0; i < out.bytes.length; i += 0x8000) text += String.fromCharCode(...out.bytes.subarray(i, i + 0x8000));
          return { seconds: (performance.now() - started) / 1000, worst, told: out.fontsTelling, pdf: btoa(text) };
        }, { src: new URL(ENGINE, url).href, b64: Buffer.from(bytes).toString('base64'), renumbering });
        const off = await timed(false);
        const on = await timed(true);
        console.log(`    300 pages: ${off.seconds.toFixed(2)} s without numbering again, ${on.seconds.toFixed(2)} s with; longest pause ${Math.round(off.worst)} / ${Math.round(on.worst)} ms`);
        eq([off.told, on.told], [1, 0], 'told without, not with');
        assert(on.worst < off.worst + 300, `numbering again adds no long pause: ${Math.round(on.worst)} ms against ${Math.round(off.worst)} ms`);
        assert(await sameAs(page, url, bytes, new Uint8Array(Buffer.from(on.pdf, 'base64')), 149), 'page 150 looks and copies out as before');
      });
    }
  }, { viewport, browser });
}

await run('chromium');
await run('firefox', { viewport: { width: 1366, height: 900 } });
await run('webkit');

// In Chromium with the service worker (Playwright's request routing makes Firefox bypass it).
await withPage(async (page, url, context) => {
  console.log('Loading renumber.js only when it is needed, also offline');
  await test('a PDF without such a font loads none of renumber.js, reordering.js, tokens.js and sha256.js; the letter loads them, and is numbered again offline after', async () => {
    const LATE = ['renumber.js', 'reordering.js', 'tokens.js', 'sha256.js'];
    const asked = [];
    page.on('request', (request) => {
      const name = request.url().split('/redact/')[1];
      if (LATE.includes(name)) asked.push(name);
    });
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    });
    const standard = await PDFDocument.create({ updateMetadata: false });
    const helvetica = await standard.embedFont('Helvetica');
    standard.addPage([595, 842]).drawText('Wolfgang Tifflinger', { x: 72, y: 700, size: 20, font: helvetica });
    standard.addPage([595, 842]).drawText('gnome', { x: 72, y: 700, size: 20, font: helvetica });
    const plain = await redact(page, url, await standard.save());
    eq(plain.fontsTelling, 0, 'a standard font: nothing told');
    eq(asked, [], 'a standard font: none of them loaded');
    const first = await redact(page, url, letterBytes);
    eq(first.fontsTelling, 0, 'the letter: numbered again');
    eq([...asked].sort(), [...LATE].sort(), 'the letter: the four loaded, each once');
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    const offline = await redact(page, url, letterBytes);
    eq(offline.fontsTelling, 0, 'offline after: numbered again');
    // (Each redacted PDF has a file ID of its own: its font and page 2 are compared.)
    const [online, after] = [await load(first.bytes), await load(offline.bytes)];
    eq(stateOf(fontOf(after, '/TrueType')), stateOf(fontOf(online, '/TrueType')), 'offline after: the font as online');
    eq(contentOf(after, 1), contentOf(online, 1), "offline after: page 2's strings as online");
    await context.setOffline(false);
  });
}, { serviceWorkers: 'allow' });
console.log(`${passed} checks passed.`);
