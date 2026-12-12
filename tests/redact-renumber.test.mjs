// Redact PDF numbers again the fonts that number their letters by first use (the app's
// FontRenumbering, 4.1.0 and 4.2.0; site/app/js/engine/redact/renumber.js, its chunks renumber-cff.js,
// renumber-type1.js and renumber-type3.js, and its hook in fonts.js): a page that stays no longer
// says by its codes and glyphs in which order a redacted page showed its letters. Ported from the
// app's FontCleanupDeviceTest and FontRenumberingTest (the numbering-again cases), with the app's
// PDFs where they are small (tests/fixtures/redact: LibreOffice's letter, and what pdftocairo and
// LibreOffice wrote for the cairo-*, libreoffice-type1 and libreoffice-emoji ones, the two versions
// of each differing only in the page that goes); cairo's two TrueType kinds with fonts made here
// from Liberation Sans as cairo and pdf-lib write them.
//
// The engine's steps run in Node first (the fonts step needs no browser): each kind numbered
// again, two PDFs that differ only in the redacted page's letters giving the very same font and
// strings, every refusal leaving the font as it is without numbering again, a stop at every step,
// a second PDF after a first. The kinds of 4.2.0 follow (the app's FontRenumbering): a form's fonts
// that a field may not be written in (FieldFonts), cairo's code 32 (the pinned retry), CFF named
// and keyed by CID, Type 1 coded and named, LibreOffice's Type 3 emoji font, the box a TrueType
// font gives (Boxes, which sees a font that names its letters cut as the app cuts it), and each kind's module loading
// only when a font of its kind is there. The counts of 4.2.0 after those (the app's FontCleanup and
// FontForgetting): a code a page that stays shows only under /ActualText, or bare where its map entry
// is a group of letters; a LibreOffice face split at 255 letters (the app's five split-subsets PDFs);
// the map written again in one form; code 32's hollow glyph; what fonts.js hands renumber.js (a stub
// module stands in for it, so that what forgetting alone does is what is seen). Then Redact PDF whole
// in Chromium, Firefox and WebKit: each page that stays draws pixel for pixel and copies out as before
// in pdf.js, and the saved file holds neither the old program nor the old strings; each of the app's
// PDFs is told as the app tells it; in Chromium a long document's time, and with the service worker
// the modules of the kinds loaded as they are needed and kept for offline use.
//
// RENUMBER_NODE_ONLY=1 runs the Node part alone; RENUMBER_ONLY=<text> runs the tests whose names
// have that text.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import fontkit from '@cantoo/fontkit';
import { withPage, runInPage, assert, root } from './harness.mjs';
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFStream, PDFNumber, PDFString, PDFHexString, decodePDFRawStream,
} from '../site/app/js/lib/pdf-lib.js';
import { ContentReader, contentStreams } from '../site/app/js/engine/redact/content.js';
import { forgetFonts, mapLetters, withoutCodes, blankGlyphs, cmapPairs, isGroup } from '../site/app/js/engine/redact/fonts.js';
import { ticker } from '../site/app/js/engine/cleanup.js';
import * as renumber from '../site/app/js/engine/redact/renumber.js';
import * as reordering from '../site/app/js/engine/redact/reordering.js';

const ENGINE = 'app/js/engine/redact.js';
const N = (name) => PDFName.of(name);
const eq = (a, b, message) => assert(JSON.stringify(a) === JSON.stringify(b), `${message}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
let passed = 0;
// RENUMBER_ONLY=<text> runs the tests whose names have that text (a quick run of the one a change is meant to break).
async function test(name, fn) {
  if (process.env.RENUMBER_ONLY && !name.includes(process.env.RENUMBER_ONLY)) return;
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
 * first changed by `change(doc)`), numbering again unless `renumber` is false, or with `via`
 * (an object with renumber.js's exports) in its place; `tick` as the engine's ticker. Gives
 * { told, doc }.
 */
async function forget(bytes, { going = [0], renumber: on = true, via, change, tick } = {}) {
  const doc = await load(bytes);
  await change?.(doc);
  const reader = new ContentReader(doc);
  const nodes = doc.getPages().map((p) => p.node);
  const told = await forgetFonts(reader, nodes, new Set(going), tick ?? (async () => {}), { telling: true, namedFieldFonts: true, stretches: true, renumber: via ?? (on ? renumber : null) });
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
    'a form field may be written in it (/AcroForm /DR, its /DA names it)': (doc) => {
      const ctx = doc.context;
      const { ref } = letterFont(doc);
      const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', F: 4, Rect: [72, 600, 200, 620], T: PDFString.of('who'), DA: PDFString.of('0 g /F1 10 Tf') }));
      doc.getPages()[1].node.set(N('Annots'), ctx.obj([widget]));
      doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget], DR: { Font: { F1: ref } } }));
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

// ---- The kinds of 4.2.0 (the app's FontRenumbering: form fonts, cairo's code 32, CFF, Type 1, Type 3, boxes) ----
//
// The app's own PDFs (tests/fixtures/redact, copied from its androidTest assets: LibreOffice's, cairo's own, and the two
// libreoffice-emoji ones LibreOffice for Windows 26.8.3 wrote) are numbered again here the way the app's FontCleanupDeviceTest
// does, and what must hold for each is checked: the fonts come out the very same from the two versions of a PDF that differ
// only in the page that goes, and differ from the font as it was and as forgetting alone leaves it; the page that stays has
// the very same strings in both; a second run moves nothing. How the pages look and copy out is the browsers' part below.

/** One of the app's own PDFs (tests/fixtures/redact). */
const appPdf = async (name) => new Uint8Array(await readFile(join(root, 'tests', 'fixtures', 'redact', `${name}.pdf`)));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

/**
 * What can tell the order in each font of `doc` (a list of JSON texts, sorted): its program (by digest), name and tag,
 * widths and map; a Type 3 font's names, procedures (in the order of its codes) and pictures' names.
 */
function fontStates(doc) {
  const out = [];
  for (const [, dict] of doc.context.enumerateIndirectObjects()) {
    if (!(dict instanceof PDFDict) || dict.lookup(N('Type'))?.toString() !== '/Font') continue;
    const subtype = dict.lookup(N('Subtype'))?.toString();
    if (/CIDFontType/.test(subtype)) continue;
    const descendants = dict.lookup(N('DescendantFonts'));
    const holder = descendants instanceof PDFArray ? descendants.lookup(0) : dict;
    const descriptor = holder.lookup(N('FontDescriptor'));
    const file = ['FontFile', 'FontFile2', 'FontFile3'].map((key) => descriptor?.lookup(N(key))).find((f) => f instanceof PDFStream);
    const map = dict.lookup(N('ToUnicode'));
    const encoding = dict.lookup(N('Encoding'));
    const procs = dict.lookup(N('CharProcs'));
    const differences = encoding instanceof PDFDict ? encoding.lookup(N('Differences')) : null;
    out.push(JSON.stringify({
      subtype,
      name: dict.lookup(N('BaseFont'))?.toString() ?? descriptor?.lookup(N('FontName'))?.toString(),
      program: file ? digest(decoded(file)) : null,
      widths: `${dict.lookup(N('FirstChar')) ?? ''} ${dict.lookup(N('LastChar')) ?? ''} ${dict.lookup(N('Widths')) ?? ''} ${holder === dict ? '' : holder.lookup(N('W'))}`,
      map: map instanceof PDFStream ? latin1(decoded(map)) : null,
      encoding: encoding?.toString(),
      procs: procs instanceof PDFDict && differences ? differences.asArray().filter((x) => x instanceof PDFName).map((n) => latin1(decoded(procs.lookup(n)))).join('|') : null,
      pictures: dict.lookup(N('Resources'))?.lookup(N('XObject'))?.keys().map((k) => k.decodeText()).join(','),
      fontName: descriptor?.lookup(N('FontName'))?.toString(),
    }));
  }
  return out.sort();
}

/**
 * The two versions of the app's PDF `name` ('-v1', '-v2') with the pages `going` going, numbered again and not, and what must
 * hold of every kind (see above). `fonts`: how many fonts the PDF has; `again`: what a second run counts.
 */
async function twins(name, going, { fonts, again = 0 }) {
  const [one, two] = [await appPdf(`${name}-v1`), await appPdf(`${name}-v2`)];
  const unredacted = fontStates(await load(one));
  const aloneOne = await forget(one, { going, renumber: false });
  const aloneTwo = await forget(two, { going, renumber: false });
  assert(aloneOne.told > 0 && aloneTwo.told > 0, `${name}: forgetting alone leaves a font telling`);
  assert(JSON.stringify(fontStates(aloneOne.doc)) !== JSON.stringify(fontStates(aloneTwo.doc)), `${name}: forgetting alone leaves the two versions different`);
  const first = await forget(one, { going });
  const second = await forget(two, { going });
  eq([first.told, second.told], [0, 0], `${name}: numbered again, no font tells`);
  const states = fontStates(first.doc);
  eq(states.length, fonts, `${name}: the fonts are there`);
  assert(states.every((s) => JSON.parse(s).program !== null || JSON.parse(s).procs !== null), `${name}: each with its program or procedures`);
  eq(fontStates(second.doc), states, `${name}: two versions that differ only on the page that goes have the very same fonts`);
  assert(JSON.stringify(states) !== JSON.stringify(unredacted) && JSON.stringify(states) !== JSON.stringify(fontStates(aloneOne.doc)), `${name}: the font saved is not the one the PDF had, nor the one forgetting alone leaves`);
  const last = first.doc.getPageCount() - 1;
  eq(contentOf(first.doc, last), contentOf(second.doc, last), `${name}: the last page's strings are the very same in both`);
  const next = await forget(await first.doc.save(), { going });
  eq(next.told, again, `${name}: a second run counts as it should`);
  eq(fontStates(next.doc), states, `${name}: and moves nothing`);
  return { one, two, first, second, states, aloneOne };
}

await test("a cairo font with no space in its map keeps its 32nd letter, so it is numbered again around it (the app's cairo-many)", async () => {
  // The pages that stay show 84 of its letters before the page that goes shows the rest, so code 32 is the same letter in every
  // version: the font is numbered again around it (K2: the pinned retry), and the two versions come out the same.
  const { first } = await twins('cairo-many', [1], { fonts: 2, again: 1 });
  assert(fontStates(first.doc).every((s) => JSON.parse(s).program !== null), 'the programs are there');
});

await test("a cairo Type 1 font of a CFF program is numbered again: its glyphs, charset, names and map in the order of its codes, whole (the app's cairo-cff)", async () => {
  const { first } = await twins('cairo-cff', [1], { fonts: 1 });
  eq(fontsOfKind(first.doc, 'FontFile3').length, 1, 'its program is there, whole');
});

await test("a cairo Type 0 font of a CFF program keyed by CID is numbered again around its code 32 (the app's cairo-cid)", async () => {
  // Code 32 stays for its width alone: the same letter in every version (the pages that stay show 40 letters before the page that goes).
  const { first } = await twins('cairo-cid', [1], { fonts: 1, again: 1 });
  const font = [...first.doc.context.enumerateIndirectObjects()].map(([, o]) => o).find((o) => o instanceof PDFDict && o.lookup(N('DescendantFonts')));
  const widths = font.lookup(N('DescendantFonts')).lookup(0).lookup(N('W'));
  assert(widths instanceof PDFArray && widths.lookup(1).size() <= 61, 'the widths are written again, with no gap');
});

await test("a LibreOffice Type 1 font (an OpenType of PostScript outlines) is numbered again, without its UniqueID (the app's libreoffice-type1)", async () => {
  const { first, second, states } = await twins('libreoffice-type1', [1], { fonts: 1 });
  const program = fontsOfKind(first.doc, 'FontFile')[0];
  assert(!latin1(program).includes('UniqueID'), "the font's number is left out of the program's clear text");
  eq(contentOf(first.doc, 2), contentOf(second.doc, 2), 'what page 3 draws is the same in the two');
  assert(states.length === 1, 'the font is there, whole');
});

await test("a cairo Type 1 font of a Latin encoding keeps its codes, the other is numbered by first use; the two versions come out the same (the app's cairo-type1)", async () => {
  const { first } = await twins('cairo-type1', [1], { fonts: 2 });
  const latin = [...first.doc.context.enumerateIndirectObjects()].map(([, o]) => o)
    .filter((o) => o instanceof PDFDict && o.lookup(N('Encoding'))?.toString() === '/WinAnsiEncoding' && o.lookup(N('FontDescriptor'))?.lookup(N('FontFile')));
  eq(latin.length, 1, 'the Latin font keeps its encoding');
  assert(fontsOfKind(first.doc, 'FontFile').every((p) => !latin1(p).includes('UniqueID')), 'neither program holds a font number');
});

await test("a LibreOffice font of emoji pictures (Type 3) is numbered again, its procedures naming their pictures by what they are (the app's libreoffice-emoji)", async () => {
  const { states, first } = await twins('libreoffice-emoji', [0], { fonts: 2 });
  assert(states.some((s) => /I[0-9a-f]{16}/.test(JSON.parse(s).pictures ?? '')), 'its pictures are named by what they are');
  const type3 = states.map((s) => JSON.parse(s)).filter((s) => s.subtype === '/Type3');
  eq(type3.length, 1, 'one Type 3 font');
  assert(type3[0].procs.length > 0, 'with its procedures, in the order of its codes');
  // The tag is the app's, hashed from the pictures' names in the order of their names (its TreeMap): the app wrote GZESZT for
  // this PDF, and the names in the order the pictures were first met give another tag.
  eq(type3[0].fontName, '/GZESZT+NotoColorEmoji', "the font's tag is the app's");
  void first;
});

await test("a Type 3 font that lists a width for code 32, which no page that stays shows, is numbered again (the app's verifiedType3 has no check of the space's widths)", async () => {
  // The app asks of the Type 3 font what it asks of the others but the widths viewers size a space by where the map gives none (the
  // space is drawn by the font's own procedure, not sized from a fallback): the font lists widths up to code 40, the new one only
  // as many as the codes the page that stays shows, none for code 32, and is numbered again all the same.
  const bytes = await appPdf('libreoffice-emoji-v1');
  const widen = (doc) => {
    const font = [...doc.context.enumerateIndirectObjects()].map(([, o]) => o).find((o) => o instanceof PDFDict && o.lookup(N('Subtype'))?.toString() === '/Type3');
    const widths = font.lookup(N('Widths')).asArray().map((w) => w.asNumber());
    while (widths.length < 41) widths.push(widths[1]);
    font.set(N('LastChar'), PDFNumber.of(40));
    font.set(N('Widths'), font.context.obj(widths));
  };
  const alone = await forget(bytes, { going: [0], renumber: false, change: widen });
  const result = await forget(bytes, { going: [0], change: widen });
  assert(alone.told > 0, 'forgetting alone leaves the font telling');
  eq(result.told, 0, 'the Type 3 font is numbered again');
  const type3 = (doc) => fontStates(doc).map((state) => JSON.parse(state)).find((state) => state.subtype === '/Type3');
  assert(type3(result.doc).procs !== type3(alone.doc).procs, 'its procedures are not those forgetting alone leaves');
});

/** The decoded programs of the given `key` (FontFile, FontFile2, FontFile3) of the fonts of `doc`. */
function fontsOfKind(doc, key) {
  const out = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || o.lookup(N('Type'))?.toString() !== '/FontDescriptor') continue;
    const file = o.lookup(N(key));
    if (file instanceof PDFStream) out.push(decoded(file));
  }
  return out;
}

await test("a font whose box says what only the page that went showed (cairo's box of every letter) is counted, not numbered again (the app's cairo-box-leak)", async () => {
  // pdftocairo copies of LibreOffice's PDFs give every subset of a font the box of every letter the document set in it. Page 2
  // (that goes) set the widest letter, so the box still says that letter was there once the font is numbered again: the font is
  // left as forgetting alone leaves it, and counted.
  const bytes = await appPdf('cairo-box-leak');
  const alone = await forget(bytes, { going: [1], renumber: false });
  const result = await forget(bytes, { going: [1] });
  eq(result.told, 1, 'the font whose box says too much is counted, not numbered again');
  eq(fontStates(result.doc), fontStates(alone.doc), 'and left as forgetting alone leaves it');
  eq(contentOf(result.doc, 0), contentOf(alone.doc, 0), "page 1's strings are as they were");
});

// ---- Form fonts (the app's FieldFonts, 4.2.0) ----

/** The letter with a form whose /DR lists its font as /Fb and Helvetica as /He, and one widget on page 2 set with `da` (a PDF string, or null for none), `field` more of the widget's entries and `form` more of the form's. */
const withForm = (da, { field = {}, form = {}, list = null } = {}) => (doc) => {
  const ctx = doc.context;
  const { ref } = letterFont(doc);
  const helvetica = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
  const widget = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Tx', F: 4, Rect: [72, 600, 200, 620], T: PDFString.of('who'), ...(da === null ? {} : { DA: da }), ...field,
  }));
  doc.getPages()[1].node.set(N('Annots'), ctx.obj([widget]));
  doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget], DR: { Font: list ?? { Fb: ref, He: helvetica } }, ...form }));
};

await test('a form that only lists a font does not write in it, so the font is numbered again; where a field may be written in it, it is left and counted (the app\'s aFormThatOnlyListsAFont…)', async () => {
  const da = (text) => PDFString.of(text);
  const { key, ref } = letterFont(await load(letterBytes));
  const whole = {
    'the field\'s /DA names it by the form\'s name': withForm(da('0 g /Fb 10 Tf')),
    'the field\'s /DA names it by the name its page lists it under': withForm(da(`0 g /${key} 10 Tf`)),
    'it is listed as Helv, the font a field takes where none is named': withForm(da('0 g /He 10 Tf'), { list: { Helv: ref } }),
    'the form\'s own /DA names it': withForm(null, { form: { DA: da('0 g /Fb 10 Tf') } }),
    'the field has rich text styles (/DS)': withForm(da('0 g /He 10 Tf'), { field: { DS: da('font: 12pt Fb') } }),
    'the field has rich text (/RV)': withForm(da('0 g /He 10 Tf'), { field: { RV: da('<body>x</body>') } }),
    'the field has rich text (/RC)': withForm(da('0 g /He 10 Tf'), { field: { RC: da('x') } }),
    'the field is flagged as rich text (/Ff bit 26)': withForm(da('0 g /He 10 Tf'), { field: { Ff: 2 ** 25 } }),
    'the form is XFA': withForm(da('0 g /He 10 Tf'), { form: { XFA: [] } }),
    'a field has a script (/JS)': withForm(da('0 g /He 10 Tf'), { field: { AA: { K: { S: 'JavaScript', JS: da('x') } } } }),
    'the /DA is no string': withForm(PDFName.of('He')),
    'the /DA holds a byte past 127 (a byte order mark)': withForm(PDFString.of('\xFE\xFF0 g /He 10 Tf')),
    'the /DA holds a 0 byte': withForm(PDFString.of('0 g\0/He 10 Tf')),
    'the /DA names no font': withForm(da('0 g')),
  };
  for (const [label, change] of Object.entries(whole)) {
    const alone = await forget(letterBytes, { going: [0], renumber: false, change });
    const tried = await forget(letterBytes, { going: [0], change });
    eq(tried.told, 1, `${label}: the font is counted`);
    eq(stateOf(fontOf(tried.doc, '/TrueType')), stateOf(fontOf(alone.doc, '/TrueType')), `${label}: and left as forgetting alone leaves it`);
  }
  const free = {
    'the field is set in Helvetica': withForm(da('0 g /He 10 Tf')),
    'a form with no field at all': (doc) => doc.catalog.set(N('AcroForm'), doc.context.obj({ Fields: [], DR: { Font: { F1: letterFont(doc).ref } } })),
    'a field with no /DA (Helv is its font)': withForm(null),
  };
  for (const [label, change] of Object.entries(free)) {
    const alone = await forget(letterBytes, { going: [0], renumber: false, change });
    const tried = await forget(letterBytes, { going: [0], change });
    eq(tried.told, 0, `${label}: the font is numbered again`);
    assert(Buffer.compare(Buffer.from(fontOf(tried.doc, '/TrueType').program), Buffer.from(fontOf(alone.doc, '/TrueType').program)) !== 0, `${label}: its program is another`);
  }
});

// ---- A font made to be drawn through the form's lists in other ways ----

await test('a list of fonts that something other than the form\'s /DR leads to, in a dictionary no reading started from, keeps the font whole and counted', async () => {
  // Only the form's own /DR is let list a font without keeping it (it is no drawing); the same list under any other key may be a
  // list of resources some drawing the readings did not come to uses.
  const change = (doc) => {
    withForm(PDFString.of('0 g /He 10 Tf'))(doc);
    const { ref } = letterFont(doc);
    doc.catalog.lookup(N('AcroForm')).set(N('Extra'), doc.context.obj({ Font: { F9: ref } }));
  };
  const alone = await forget(letterBytes, { going: [0], renumber: false, change });
  const tried = await forget(letterBytes, { going: [0], change });
  eq(tried.told, 1, 'the font is counted');
  eq(stateOf(fontOf(tried.doc, '/TrueType')), stateOf(fontOf(alone.doc, '/TrueType')), 'and left as forgetting alone leaves it');
});

// ---- K1a: what viewers size a space by (pdf.js, where the map gives no space) ----

await test("a font whose pdf.js space would change (a width listed for CID 105 that no page shows) is left and counted; with it gone it is numbered again (K1a)", async () => {
  // pdf.js sizes a space by the first width that isn't 0 among CIDs 32, 0x2212, 49, 105 and 73, else /DW. The font numbered again
  // lists only the codes that stay, so a width for CID 105 in /W, which no page shows, would be gone: the space would be another.
  const bytes = await appPdf('cairo-cid-v1');
  const wide = (doc) => {
    const font = [...doc.context.enumerateIndirectObjects()].map(([, o]) => o).find((o) => o instanceof PDFDict && o.lookup(N('DescendantFonts')));
    const descendant = font.lookup(N('DescendantFonts')).lookup(0);
    const list = descendant.lookup(N('W')).asArray();
    descendant.set(N('W'), doc.context.obj([...list, 105, [731]]));
  };
  const alone = await forget(bytes, { going: [1], renumber: false, change: wide });
  const tried = await forget(bytes, { going: [1], change: wide });
  eq(tried.told, 1, 'the font is counted');
  eq(fontStates(tried.doc), fontStates(alone.doc), 'and left as forgetting alone leaves it');
  const plain = await forget(bytes, { going: [1] });
  eq(plain.told, 0, 'without that width it is numbered again');
});

// ---- Boxes: a font's box that says what only the page that went showed (K-boxes) ----

/**
 * A PDF of Liberation Sans fonts (Type 0, TrueType subsets, as pdf-lib writes them) with the pages `pages` (each a list of
 * texts, one for each font), every font's /FontBBox set to `box(programs)`, the box of the glyphs of the programs given (the
 * way cairo gives every subset of a font the box of every letter the document set in it).
 */
async function boxed(pages, box) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  const fonts = [];
  for (let i = 0; i < pages[0].length; i++) fonts.push(await doc.embedFont(liberation, { subset: true }));
  pages.forEach((texts) => {
    const page = doc.addPage([595, 842]);
    texts.forEach((text, i) => text && page.drawText(text, { x: 72, y: 700 - 40 * i, size: 20, font: fonts[i] }));
  });
  const save = await doc.save();
  const again = await load(save);
  const holders = fontsIn(again).map((f) => f.dict.lookup(N('DescendantFonts')).lookup(0));
  const programs = holders.map((h) => reordering.read(decoded(h.lookup(N('FontDescriptor')).lookup(N('FontFile2')))));
  const shared = box(programs);
  for (const holder of holders) holder.lookup(N('FontDescriptor')).set(N('FontBBox'), again.context.obj(shared));
  return { bytes: await again.save(), programs, box: shared };
}

/** The box (in 1000ths of an em) of all the glyphs of `programs`. */
const unionBox = (programs) => {
  const boxes = programs.map((p) => p.box().map((n) => Math.round((n * 1000) / p.unitsPerEm)));
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
};

/** The box of the glyphs, loose on every edge but the lower one, which the deepest descender reaches (and any glyph as deep). */
const lowerEdge = (programs) => {
  const [left, bottom, right, top] = unionBox(programs);
  return [left - 100, bottom, right + 100, top + 100];
};

await test("a font whose box reaches an edge only a glyph of the page that went reaches is counted; one whose box says nothing of it is numbered again (the app's Boxes)", async () => {
  const leaking = await boxed([['jyp'], ['one']], lowerEdge);
  const before = reordering.touched(leaking.programs[0].box(), leaking.programs[0].unitsPerEm, leaking.box);
  eq(before, [false, true, false, false], 'the lower edge of the box is reached by the descenders');
  const alone = await forget(leaking.bytes, { going: [0], renumber: false });
  const told = await forget(leaking.bytes, { going: [0] });
  eq(told.told, 1, 'the box says more than the page that stays: counted');
  eq(fontStates(told.doc), fontStates(alone.doc), 'and left as forgetting alone leaves it');
  const quiet = await boxed([['jyp'], ['one']], (programs) => unionBox(programs).map((n, i) => (i < 2 ? n - 100 : n + 100)));
  const free = await forget(quiet.bytes, { going: [0] });
  eq(free.told, 0, 'a box none of whose edges a glyph reaches says nothing of the letters that went: numbered again');
});

await test("fonts that share a box are taken together: an edge a font that stays reaches still counts as reached; one that can't be read makes the others leak (the app's Boxes.leaking)", async () => {
  // Two subsets of one face with the box of every letter of both. Page 1 (that goes) shows descenders in the first and a, b in the second;
  // page 2 shows o, n, e in the first and g, o, n, e in the second: the second keeps a g, which reaches the lower edge as the descenders did.
  const together = await boxed([['jyp', 'ab'], ['one', 'gone']], lowerEdge);
  const second = reordering.touched(together.programs[1].box(), together.programs[1].unitsPerEm, together.box);
  assert(second[1], "the second font's g reaches the lower edge");
  const kept = await forget(together.bytes, { going: [0] });
  eq(kept.told, 0, 'the lower edge is reached by a glyph that stays: both numbered again');
  // The second without its g: no glyph that stays reaches the edge.
  const lost = await boxed([['jyp', 'ab'], ['one', 'one']], lowerEdge);
  const lostAlone = await forget(lost.bytes, { going: [0], renumber: false });
  const lostTold = await forget(lost.bytes, { going: [0] });
  eq(lostTold.told, 2, 'no glyph that stays reaches it: both counted');
  eq(fontStates(lostTold.doc), fontStates(lostAlone.doc), 'and both left as forgetting alone leaves them');
  // A font that can't be read: the other, whose box is the same, is counted too.
  const broken = await boxed([['jyp', 'ab'], ['one', 'gone']], lowerEdge);
  const doc = await load(broken.bytes);
  const [, other] = fontsIn(doc);
  const holder = other.dict.lookup(N('DescendantFonts')).lookup(0);
  holder.lookup(N('FontDescriptor')).set(N('FontFile2'), doc.context.register(doc.context.flateStream(new Uint8Array(40), { Length1: 40 })));
  const mixed = await forget(await doc.save(), { going: [0] });
  eq(mixed.told, 2, "the font that can't be read says nothing: it is counted, and so is the font that shares its box");
});

/** How many glyphs each TrueType program (FontFile2) of `doc` has, and how many of them have an outline: [[glyphs, outlines], ...] in the order the programs come. */
function outlinesOf(doc) {
  return fontsOfKind(doc, 'FontFile2').map((program) => {
    const glyphs = reordering.read(program);
    let drawn = 0;
    for (let glyph = 0; glyph < glyphs.count; glyph++) if (glyphs.starts[glyph + 1] > glyphs.starts[glyph]) drawn++;
    return [glyphs.count, drawn];
  });
}

await test("a font that names its letters (what Word and cairo write) forgets the outlines of the letters only the page that went showed, numbered again or not, as the app's namedGlyphs does (cairo-box-leak)", async () => {
  // Page 2 (that goes) shows 13 letters page 1 doesn't, in the font whose box says too much: it is counted and not numbered again,
  // and its program is cut all the same, down to the 19 letters page 1 shows (7572 bytes, as the app writes it).
  const bytes = await appPdf('cairo-box-leak');
  const before = outlinesOf(await load(bytes));
  eq(before[0], [33, 32], 'the font has an outline for each of its 32 letters');
  for (const on of [false, true]) {
    const { doc, told } = await forget(bytes, { going: [1], renumber: on });
    eq(outlinesOf(doc)[0], [33, 19], `the 13 letters only page 2 showed lose their outline (numbering again ${on ? 'on' : 'off'})`);
    eq(fontsOfKind(doc, 'FontFile2')[0].length, 7572, 'and the program is the app\'s size');
    if (on) eq(told, 1, 'counted: the box says what page 2 showed');
  }
  // The 19 letters that stay are drawn with the very same outlines, and the 13 others have none.
  const { doc } = await forget(bytes, { going: [1] });
  const cut = fontkit.create(Buffer.from(fontsOfKind(doc, 'FontFile2')[0]));
  const whole = fontkit.create(Buffer.from(fontsOfKind(await load(bytes), 'FontFile2')[0]));
  let same = 0;
  for (let gid = 0; gid < 33; gid++) {
    const path = cut.getGlyph(gid).path.toSVG();
    if (path === '') continue;
    eq(path, whole.getGlyph(gid).path.toSVG(), `glyph ${gid} is as it was`);
    same++;
  }
  eq(same, 19, 'the letters that stay');
});

await test("where named-glyphs.js doesn't load, a font that names its letters is left whole and counted unless it is numbered again; the next PDF tries again", async () => {
  const bytes = await named(['Secret plan', 'gnome']);
  const unloaded = () => Promise.reject(new Error('offline'));
  const original = fontsOfKind(await load(bytes), 'FontFile2')[0];
  // Numbered again (renumber.js reads the letters' names with its own import of the module): the cut is not needed.
  eq((await forget(bytes)).told, 0, 'numbered again');
  // Neither import loads: the program stays as it was, and the font is counted.
  const chunk = renumber.CHUNKS.named;
  renumber.CHUNKS.named = unloaded;
  try {
    const doc = await load(bytes);
    const told = await forgetFonts(new ContentReader(doc), doc.getPages().map((p) => p.node), new Set([0]), async () => {}, { telling: true, namedFieldFonts: true, stretches: true, renumber, named: unloaded });
    eq(told, 1, 'counted: its letters could not be cut');
    eq(Buffer.from(fontsOfKind(doc, 'FontFile2')[0]).equals(Buffer.from(original)), true, 'its program is as it was');
  } finally {
    renumber.CHUNKS.named = chunk;
  }
  const next = await forget(bytes);
  eq(next.told, 0, 'the next PDF is numbered again as ever');
});

await test("where the boxes can't be found out, a font whose program is TrueType is counted and left; the fonts of other programs are numbered again (they have no box rule)", async () => {
  const unknown = { ...renumber, Boxes: class extends renumber.Boxes { leaking() { throw new Error('unreadable'); } } };
  const bytes = await named(['Secret plan', 'gnome']);
  const alone = await forget(bytes, { renumber: false });
  const result = await forget(bytes, { via: unknown });
  eq(result.told, 1, 'a TrueType font: counted');
  eq(fontStates(result.doc), fontStates(alone.doc), 'and left as forgetting alone leaves it');
  const cff = await forget(await appPdf('cairo-cff-v1'), { going: [1], via: unknown });
  eq(cff.told, 0, 'a CFF font: numbered again');
});

// ---- What a kind loads, and the stops ----

/** `fn`, with the loaders of renumber.js's chunks replaced by ones that note each load (their names in `loads`), then put back. */
async function watchingChunks(fn) {
  const loads = [];
  const original = { ...renumber.CHUNKS };
  for (const name of Object.keys(original)) renumber.CHUNKS[name] = () => { loads.push(name); return original[name](); };
  try {
    return await fn(loads, original);
  } finally {
    Object.assign(renumber.CHUNKS, original);
  }
}

await test('each kind loads its own module and no other: CFF, Type 1, Type 3, a font that names its letters; a LibreOffice TrueType PDF none (the service worker keeps a module once it has been used)', async () => {
  await watchingChunks(async (loads) => {
    const runs = [
      ['cairo-cff-v1', [1], ['cff']], ['cairo-cid-v1', [1], ['cff']], ['libreoffice-type1-v1', [1], ['type1']],
      ['cairo-type1-v1', [1], ['type1']], ['libreoffice-emoji-v1', [0], ['type3']], ['cairo-many-v1', [1], ['named']],
    ];
    for (const [name, going, wanted] of runs) {
      loads.length = 0;
      const { told } = await forget(await appPdf(name), { going });
      eq(told, 0, `${name}: numbered again`);
      eq(loads, wanted, `${name}: the modules loaded`);
    }
    loads.length = 0;
    await forget(letterBytes);
    eq(loads, [], "the letter's TrueType font: none of them");
  });
});

await test('a module that does not load leaves the fonts of its kind as forgetting alone leaves them, and counted; the next PDF loads it again', async () => {
  await watchingChunks(async (loads, original) => {
    const ofKind = (doc, subtype) => fontStates(doc).filter((s) => JSON.parse(s).subtype === subtype);
    for (const [name, going, chunk, subtype] of [['cairo-cff-v1', [1], 'cff', '/Type1'], ['libreoffice-type1-v1', [1], 'type1', '/Type1'], ['libreoffice-emoji-v1', [0], 'type3', '/Type3']]) {
      const bytes = await appPdf(name);
      const alone = await forget(bytes, { going, renumber: false });
      renumber.CHUNKS[chunk] = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
      const failed = await forget(bytes, { going });
      assert(failed.told >= 1, `${name}: counted`);
      eq(ofKind(failed.doc, subtype), ofKind(alone.doc, subtype), `${name}: its font left as forgetting alone leaves it`);
      renumber.CHUNKS[chunk] = original[chunk];
      const next = await forget(bytes, { going });
      const others = (doc) => fontStates(doc).filter((state) => JSON.parse(state).subtype !== subtype);
      eq(others(failed.doc), others(next.doc), `${name}: the other fonts numbered again all the same`);
      eq(next.told, 0, `${name}: the next PDF loads it again, and numbers the font again`);
      assert(JSON.stringify(ofKind(next.doc, subtype)) !== JSON.stringify(ofKind(alone.doc, subtype)), `${name}: its font is another`);
    }
    void loads;
  });
});

await test('a Cancel while a kind\'s module is still loading is heard at once, and a slow load that ends is used', async () => {
  await watchingChunks(async (loads, original) => {
    const bytes = await appPdf('cairo-cff-v1');
    const slow = (ms) => () => new Promise((ok) => setTimeout(() => ok(original.cff()), ms));
    renumber.CHUNKS.cff = slow(2000);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const started = performance.now();
    let error = null;
    const doc = await load(bytes);
    try {
      await forgetFonts(new ContentReader(doc), doc.getPages().map((p) => p.node), new Set([1]), ticker(stop.signal), { telling: true, namedFieldFonts: true, stretches: true, renumber });
    } catch (e) {
      error = e?.name ?? String(e);
    }
    eq(error, 'CancelledError', 'the run stops');
    assert(performance.now() - started < 1000, 'heard before the module came');
    renumber.CHUNKS.cff = slow(300);
    const waited = await forget(bytes, { going: [1], tick: ticker(new AbortController().signal) });
    eq(waited.told, 0, 'a slow load that ends: the font numbered again');
  });
});

await test('a stop at any tick of numbering again leaves nothing half done, in each kind: the fonts as forgetting alone leaves them, or all numbered again, never one and not another', async () => {
  for (const [name, going] of [['cairo-cff-v1', [1]], ['cairo-cid-v1', [1]], ['libreoffice-type1-v1', [1]], ['cairo-type1-v1', [1]], ['libreoffice-emoji-v1', [0]], ['cairo-many-v1', [1]]]) {
    const bytes = await appPdf(name);
    // The ticks that are awaited inside renumber.js (the forgetting before it is not undone by a stop).
    const inside = { now: false, ticks: 0 };
    const via = { ...renumber, renumber: async (...args) => {
      inside.now = true;
      try {
        return await renumber.renumber(...args);
      } finally {
        inside.now = false;
      }
    } };
    await forget(bytes, { going, via, tick: async () => { if (inside.now) inside.ticks++; } });
    assert(inside.ticks > 3, `${name}: it ticks more than a few times: ${inside.ticks}`);
    const alone = fontStates((await forget(bytes, { going, renumber: false })).doc);
    const whole = fontStates((await forget(bytes, { going })).doc);
    assert(JSON.stringify(alone) !== JSON.stringify(whole), `${name}: numbering again changes the fonts`);
    const stop = new Error('stopped');
    const stride = Math.max(1, Math.floor(inside.ticks / 30));
    for (let at = 1; at <= inside.ticks; at += at < 30 ? 1 : stride) {
      let count = 0;
      let doc = null;
      const run = { ...renumber, renumber: async (...args) => {
        inside.now = true;
        try {
          return await renumber.renumber(...args);
        } finally {
          inside.now = false;
        }
      } };
      try {
        await forget(bytes, { going, via: run, tick: async () => { if (inside.now && ++count === at) throw stop; }, change: (d) => { doc = d; } });
        throw new Error(`${name}: not stopped at tick ${at}`);
      } catch (e) {
        assert(e === stop, `${name}: stopped at tick ${at}, the stop comes through as it was: ${e.message}`);
      }
      const states = JSON.stringify(fontStates(doc));
      assert(states === JSON.stringify(alone) || states === JSON.stringify(whole), `${name}: stopped at tick ${at}: the fonts are all as forgetting alone leaves them or all numbered again`);
    }
  }
});

await test("what the new kinds do not understand beyond doubt leaves the font as forgetting alone leaves it, and counted (Type 3, CFF, CFF keyed by CID, Type 1)", async () => {
  const everyFont = (doc) => [...doc.context.enumerateIndirectObjects()].map(([, o]) => o).filter((o) => o instanceof PDFDict && o.lookup(N('Type'))?.toString() === '/Font');
  const fontWith = (doc, test) => everyFont(doc).find(test);
  const type3 = (doc) => fontWith(doc, (font) => font.lookup(N('Subtype'))?.toString() === '/Type3');
  const withFile = (key) => (doc) => fontWith(doc, (font) => font.lookup(N('FontDescriptor'))?.lookup(N(key)));
  const helvetica = (doc) => doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
  const firstGlyph = (font) => font.lookup(N('Encoding')).lookup(N('Differences')).asArray().find((x) => x instanceof PDFName);
  const shareDescriptor = (find) => (doc) => {
    const font = find(doc);
    const extra = doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Other', FontDescriptor: font.get(N('FontDescriptor')) }));
    doc.getPages()[0].node.Resources().lookup(N('Font')).set(N('Fx'), extra);
  };
  const cut = (find, key, extra) => (doc) => {
    const descriptor = find(doc).lookup(N('FontDescriptor'));
    const bytes = decoded(descriptor.lookup(N(key)));
    descriptor.set(N(key), doc.context.register(doc.context.flateStream(bytes.slice(0, bytes.length >> 1), extra)));
  };
  const cases = [
    ['libreoffice-emoji-v1', [0], '/Type3', {
      'a glyph named otherwise than gid and a number': (doc) => {
        const font = type3(doc);
        const name = firstGlyph(font);
        const procs = font.lookup(N('CharProcs'));
        procs.set(N('smile'), procs.get(name));
        const list = font.lookup(N('Encoding')).lookup(N('Differences'));
        list.set(list.asArray().indexOf(name), N('smile'));
      },
      'a procedure that does more than draw its picture': (doc) => {
        const font = type3(doc);
        const name = firstGlyph(font);
        const procs = font.lookup(N('CharProcs'));
        procs.set(name, doc.context.register(doc.context.flateStream(`${latin1(decoded(procs.lookup(name)))}\n0 0 m\n`)));
      },
      'a list of fonts among the resources': (doc) => type3(doc).lookup(N('Resources')).set(N('Font'), doc.context.obj({ F1: helvetica(doc) })),
      'a picture whose mask has a mask': (doc) => {
        const ctx = doc.context;
        const image = type3(doc).lookup(N('Resources')).lookup(N('XObject')).entries()[0][1];
        const picture = ctx.lookup(image);
        const inner = ctx.register(ctx.flateStream(new Uint8Array([0]), { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
        const outer = ctx.register(ctx.flateStream(new Uint8Array([0]), { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8, SMask: inner }));
        picture.dict.set(N('SMask'), outer);
      },
      'its descriptor shared with a font of another kind': shareDescriptor(type3),
    }],
    ['cairo-cff-v1', [1], '/Type1', {
      'a program cut short': cut(withFile('FontFile3'), 'FontFile3', { Subtype: 'Type1C' }),
      'a descriptor another font shares': shareDescriptor(withFile('FontFile3')),
    }],
    ['cairo-cid-v1', [1], '/Type0', {
      'a program cut short': (doc) => cut((d) => fontWith(d, (font) => font.lookup(N('DescendantFonts'))).lookup(N('DescendantFonts')).lookup(0), 'FontFile3', { Subtype: 'CIDFontType0C' })(doc),
      'no map to say which letter each code is': (doc) => fontWith(doc, (font) => font.lookup(N('DescendantFonts'))).delete(N('ToUnicode')),
    }],
    ['libreoffice-type1-v1', [1], '/Type1', {
      'a program cut short': cut(withFile('FontFile'), 'FontFile', { Length1: 40, Length2: 40, Length3: 0 }),
      'lengths that are not the program\'s': (doc) => withFile('FontFile')(doc).lookup(N('FontDescriptor')).lookup(N('FontFile')).dict.set(N('Length1'), doc.context.obj(10)),
      'a descriptor another font shares': shareDescriptor(withFile('FontFile')),
    }],
  ];
  for (const [name, going, subtype, changes] of cases) {
    const bytes = await appPdf(name);
    const ofKind = (doc) => fontStates(doc).filter((state) => JSON.parse(state).subtype === subtype);
    for (const [label, change] of Object.entries(changes)) {
      const alone = await forget(bytes, { going, renumber: false, change });
      const tried = await forget(bytes, { going, change });
      assert(tried.told >= 1, `${name}, ${label}: the font is counted`);
      eq(ofKind(tried.doc), ofKind(alone.doc), `${name}, ${label}: and left as forgetting alone leaves it`);
    }
  }
});

await test('a second PDF after PDFs of other kinds is done as on its own, and the first once more as the first time (no state is kept between them)', async () => {
  const names = [['cairo-cff-v1', [1]], ['libreoffice-type1-v1', [1]], ['libreoffice-emoji-v1', [0]], ['cairo-cid-v1', [1]], ['cairo-many-v1', [1]]];
  const first = new Map();
  for (const [name, going] of names) first.set(name, fontStates((await forget(await appPdf(name), { going })).doc));
  for (const [name, going] of [...names].reverse()) {
    const again = await forget(await appPdf(name), { going });
    eq(again.told, 0, `${name}: numbered again after the others`);
    eq(fontStates(again.doc), first.get(name), `${name}: as on its own`);
  }
});

await test('a long PDF with a CID font of CFF and one with a Type 1 font is numbered again in the time forgetting takes: three hundred copies of a page that stays are written the same', async () => {
  for (const [name, going] of [['cairo-cid-v1', [1]], ['libreoffice-type1-v1', [1]]]) {
    const bytes = await appPdf(name);
    const copies = (doc) => {
      const ctx = doc.context;
      const first = doc.getPages()[0].node;
      for (let i = 0; i < 300; i++) {
        const copy = doc.addPage([595, 842]);
        copy.node.set(N('Resources'), first.get(N('Resources')));
        copy.node.set(N('Contents'), ctx.register(ctx.flateStream(contentOf(doc, 0))));
      }
    };
    const started = performance.now();
    const alone = await forget(bytes, { going, renumber: false, change: copies });
    const aloneSeconds = (performance.now() - started) / 1000;
    const again = performance.now();
    const result = await forget(bytes, { going, change: copies });
    const seconds = (performance.now() - again) / 1000;
    eq(result.told, 0, `${name}: numbered again`);
    const pages = (await load(bytes)).getPageCount();
    const [page, firstCopy, lastCopy] = [contentOf(result.doc, 0), contentOf(result.doc, pages), contentOf(result.doc, pages + 299)];
    eq([firstCopy, lastCopy], [page, page], `${name}: the page and its first and last copy are written the same`);
    assert(fontStates(result.doc).join() !== fontStates(alone.doc).join(), `${name}: it is numbered again`);
    assert(contentOf(alone.doc, 0) !== page || name === 'libreoffice-type1-v1', `${name}: the strings are written again where the codes change`);
    assert(seconds < aloneSeconds + 3, `${name}: numbering again adds little: ${seconds.toFixed(2)} s against ${aloneSeconds.toFixed(2)} s`);
  }
});

await test('a page turned, a page with no text and a page sharing the content stream of another are read as before, in a PDF of a CFF font', async () => {
  const bytes = await appPdf('cairo-cff-v1');
  const plain = await forget(bytes, { going: [1] });
  const change = (doc) => {
    const pages = doc.getPages();
    pages[2].setRotation({ type: 'degrees', angle: 90 });
    const blank = doc.addPage([595, 842]);
    blank.drawRectangle({ x: 72, y: 600, width: 200, height: 100 });
    const shared = doc.addPage([595, 842]);
    shared.node.set(N('Contents'), pages[2].node.get(N('Contents')));
    shared.node.set(N('Resources'), pages[2].node.get(N('Resources')));
  };
  const { told, doc } = await forget(bytes, { going: [1], change });
  eq(told, 0, 'numbered again');
  eq(fontStates(doc), fontStates(plain.doc), 'the font as without the extra pages');
  eq(contentOf(doc, 2), contentOf(plain.doc, 2), 'the turned page has its strings');
  eq(contentOf(doc, 4), contentOf(doc, 2), 'the page that shares its stream draws the same strings');
  const [two, four] = [doc.getPages()[2].node.get(N('Contents')), doc.getPages()[4].node.get(N('Contents'))];
  assert(two === four || String(two) === String(four), 'and still shares one content stream');
});


// ---- What numbering again can't settle is counted (the app's FontCleanup and FontForgetting, 4.2.0) ----

console.log('Counting fonts that still tell, and the map and glyph changes of 4.2.0');

await test("a map that loses an entry is written again in one form, whatever its sections were (the app's FontForgettingTest)", () => {
  // LibreOffice puts a hundred entries in a section, in the order of first use: which section an entry that went stood in
  // says where a page that went first showed letters. Two maps that keep the same entries give the same bytes.
  const head = '/CIDInit /ProcSet findresource begin\n1 begincodespacerange <00> <FF> endcodespacerange\n';
  const map = `${head}3 beginbfchar\n<01> <0041>\n<02> <0042>\n<03> <D83DDE00>\nendbfchar\n2 beginbfrange\n<10> <14> <0061>\n<20> <22> [<0031> <0032> <0033>]\nendbfrange\nendcmap`;
  const cut = (text, ...gone) => withoutCodes(text, (code) => gone.includes(code));
  const hex = (n, digits) => n.toString(16).toUpperCase().padStart(digits, '0');
  const chars = (from, to, base = 0x40) => Array.from({ length: to - from + 1 }, (_, i) => `<${hex(from + i, 2)}> <${hex(base + from + i, 4)}>`).join('\n');
  const threeAndThree = `${head}3 beginbfchar\n${chars(1, 3)}\nendbfchar\n3 beginbfchar\n${chars(4, 6)}\nendbfchar\nendcmap`;
  const fourAndFour = `${head}4 beginbfchar\n${chars(1, 4)}\nendbfchar\n4 beginbfchar\n${chars(5, 8)}\nendbfchar\nendcmap`;
  const left = `${head}4 beginbfchar\n<01> <0041>\n<03> <0043>\n<04> <0044>\n<06> <0046>\nendbfchar\nendcmap`;
  eq(cut(threeAndThree, 0x02, 0x05).text, left, 'entries gone from two sections of three');
  eq(cut(fourAndFour, 0x02, 0x05, 0x07, 0x08).text, left, 'and from two of four: the same bytes');
  // The last section emptied leaves no blank line, nor does the first or one in the middle.
  eq(cut(map, 0x10, 0x11, 0x12, 0x13, 0x14, 0x20, 0x21, 0x22).text, `${head}3 beginbfchar\n<01> <0041>\n<02> <0042>\n<03> <D83DDE00>\nendbfchar\nendcmap`, 'the last section emptied');
  eq(cut(map, 0x01, 0x02, 0x03).text, `${head}2 beginbfrange\n<10> <14> <0061>\n<20> <22> [<0031> <0032> <0033>]\nendbfrange\nendcmap`, 'the first');
  const three = `${head}2 beginbfchar\n<01> <0041>\n<02> <0042>\nendbfchar\n1 beginbfrange\n<10> <12> <0061>\nendbfrange\n2 beginbfchar\n<03> <0043>\n<04> <0044>\nendbfchar\nendcmap`;
  eq(cut(three, 0x10, 0x11, 0x12).text, `${head}4 beginbfchar\n<01> <0041>\n<02> <0042>\n<03> <0043>\n<04> <0044>\nendbfchar\nendcmap`, 'a section in the middle emptied: those of one kind that follow each other become one');
  eq(cut(three, 0x01, 0x02).text, `${head}1 beginbfrange\n<10> <12> <0061>\nendbfrange\n2 beginbfchar\n<03> <0043>\n<04> <0044>\nendbfchar\nendcmap`, 'sections of two kinds stay two');
  // A hundred entries to a section, whatever the sections were; a map that loses nothing is left as it was.
  const hundredAndTwenty = `${head}100 beginbfchar\n${chars(1, 100, 0x4E00)}\nendbfchar\n20 beginbfchar\n${chars(101, 120, 0x4E00)}\nendbfchar\nendcmap`;
  const cutTen = cut(hundredAndTwenty, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
  eq(cutTen.text.match(/\d+ beginbfchar/g), ['100 beginbfchar', '10 beginbfchar'], 'a hundred to a section');
  assert(!cutTen.text.includes('\n\n'), 'no blank line');
  eq(cut(hundredAndTwenty, 0xC9), { text: hundredAndTwenty, changed: false }, 'a map that loses nothing is as it was');
  // Nothing left: the web keeps one entry (the lowest code that went, as U+FFFD: pdf.js takes a map without entries for none),
  // in the place the sections were, with one run of white space after it.
  eq(cut(map, 0x01, 0x02, 0x03, 0x10, 0x11, 0x12, 0x13, 0x14, 0x20, 0x21, 0x22).text, `${head}1 beginbfchar\n<01> <FFFD>\nendbfchar\nendcmap`, 'a map left without an entry keeps one');
  // Something that is no white space between two sections: each is written by itself, what stands between them stays.
  const between = `${head}1 beginbfchar\n<41> <0041>\nendbfchar\n/X 1 def\n1 beginbfchar\n<42> <0042>\nendbfchar`;
  eq(cut(between, 0x42).text, `${head}1 beginbfchar\n<41> <0041>\nendbfchar\n/X 1 def\n`, 'between two sections: the last emptied');
  eq(cut(between, 0x41).text, `${head}\n/X 1 def\n1 beginbfchar\n<42> <0042>\nendbfchar`, 'the first emptied');
  eq(cut(between, 0x41, 0x42).text, `${head}1 beginbfchar\n<41> <FFFD>\nendbfchar\n/X 1 def\n`, 'both: one entry kept, in the first');
  // cairo's blank line between two sections and its single-range sections; cut a second time (nothing left to drop): the same text.
  const cairo = `${head}2 beginbfchar\n<44> <0044>\n<65> <0065>\nendbfchar\n\n1 beginbfrange\n<20> <21> <0020>\nendbfrange\n1 beginbfrange\n<30> <31> [<0030> <d83dde00>]\nendbfrange\nendcmap`;
  const cairoCut = cut(cairo, 0x65);
  assert(!cairoCut.text.includes('\n\n'), "cairo's blank line goes");
  eq(cairoCut.text.match(/2 beginbfrange/g)?.length, 1, 'its two ranges are one section');
  eq(cut(cairoCut.text, 0x7F), { text: cairoCut.text, changed: false }, 'cut again: the same text');
  // Not understood: the same refusals as before.
  eq(cut(`/Other usecmap\n${map}`, 0x01), null, 'usecmap');
  eq(cut(`${head}1 beginbfrange\n<10> <14> <00FE>\nendbfrange`, 0x11), null, 'a range that counts past its last byte');
});

/** The tables of a TrueType font as the app's FontForgettingTest builds them by hand. */
const ttf = (() => {
  const u16 = (b, at) => (b[at] << 8) | b[at + 1];
  const u32 = (b, at) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  const w16 = (...values) => values.flatMap((v) => [(v >> 8) & 255, v & 255]);
  const w32 = (...values) => values.flatMap((v) => [(v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  const checksum = (b) => {
    let sum = 0;
    for (let i = 0; i < b.length; i += 4) sum = (sum + (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0))) >>> 0;
    return sum;
  };
  /** A simple glyph: one contour, then size - 10 bytes of made-up outline marked with `mark`. */
  const simple = (size, mark) => { const g = new Uint8Array(size); g[1] = 1; g.fill(mark, 10); return g; };
  /** A composite glyph made of `parts`. */
  const composite = (...parts) => Uint8Array.from([...w16(0xFFFF, 0, 0, 0, 0), ...parts.flatMap((part, i) => w16(1 | (i < parts.length - 1 ? 0x20 : 0), part, 5, 7))]);
  const format0 = (chars) => Uint8Array.from([...w16(0, 262, 0), ...Array.from({ length: 256 }, (_, c) => chars[c] ?? 0)]);
  const format4 = (chars) => {
    const segments = [...Object.entries(chars).map(([c, g]) => [Number(c), g]).sort((a, b) => a[0] - b[0]), [0xFFFF, 0]];
    return Uint8Array.from([
      ...w16(4, 16 + segments.length * 8, 0, segments.length * 2, 0, 0, 0), ...segments.flatMap(([c]) => w16(c)), ...w16(0), ...segments.flatMap(([c]) => w16(c)),
      ...segments.flatMap(([c, g]) => w16(c === 0xFFFF ? 1 : (g - c) & 0xFFFF)), ...segments.flatMap(() => w16(0)),
    ]);
  };
  const format12 = (chars) => {
    const entries = Object.entries(chars).map(([c, g]) => [Number(c), g]).sort((a, b) => a[0] - b[0]);
    return Uint8Array.from([...w16(12, 0), ...w32(16 + 12 * entries.length, 0, entries.length), ...entries.flatMap(([c, g]) => w32(c, c, g))]);
  };
  /** A cmap table of `subtables` ([platform, encoding, bytes]), one met twice written once. */
  const cmap = (...subtables) => {
    const distinct = [...new Set(subtables.map((s) => s[2]))];
    let offset = 4 + 8 * subtables.length;
    const places = new Map(distinct.map((bytes) => [bytes, (offset += bytes.length) - bytes.length]));
    return Uint8Array.from([...w16(0, subtables.length), ...subtables.flatMap(([platform, encoding, bytes]) => [...w16(platform, encoding), ...w32(places.get(bytes))]), ...distinct.flatMap((b) => [...b])]);
  };
  /** A font file with `tables`, with their checksums. */
  const sfnt = (tables) => {
    const tags = Object.keys(tables).sort();
    const out = new Uint8Array(12 + 16 * tags.length + tags.reduce((n, t) => n + ((tables[t].length + 3) & ~3), 0));
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x00010000);
    view.setUint16(4, tags.length);
    let offset = 12 + 16 * tags.length;
    let headAt = -1;
    tags.forEach((tag, i) => {
      const data = tables[tag];
      out.set(Buffer.from(tag, 'latin1'), 12 + 16 * i);
      view.setUint32(16 + 16 * i, checksum(data));
      view.setUint32(20 + 16 * i, offset);
      view.setUint32(24 + 16 * i, data.length);
      out.set(data, offset);
      if (tag === 'head') headAt = offset;
      offset += (data.length + 3) & ~3;
    });
    if (headAt >= 0) view.setUint32(headAt + 8, (0xB1B0AFBA - checksum(out)) >>> 0);
    return out;
  };
  /** A font of `glyphs` and the tables a font has besides, `cmapTable` among them; `more` tables are added, or take the place of those. */
  const font = (glyphs, cmapTable, { long = false, more = {} } = {}) => {
    const glyf = [];
    const offsets = [];
    for (const g of glyphs) {
      offsets.push(glyf.length);
      glyf.push(...g);
      if (g.length % 2) glyf.push(0);
    }
    offsets.push(glyf.length);
    const loca = Uint8Array.from(offsets.flatMap((o) => (long ? w32(o) : w16(o / 2))));
    const head = new Uint8Array(54);
    head[51] = long ? 1 : 0;
    const maxp = new Uint8Array(6);
    maxp[1] = 0x50;
    maxp[4] = glyphs.length >> 8;
    maxp[5] = glyphs.length & 255;
    const post = new Uint8Array(60);
    post[1] = 2;
    post.fill(110, 32);
    return sfnt({ head, maxp, loca, glyf: Uint8Array.from(glyf), post, cmap: cmapTable, hmtx: new Uint8Array(24).fill(3), ...more });
  };
  /** The font's tables by tag, checking each one's checksum and the whole file's on the way. */
  const tables = (bytes) => {
    eq(checksum(bytes), 0xB1B0AFBA, "the whole file's checksum");
    const out = {};
    for (let i = 0; i < u16(bytes, 4); i++) {
      const record = 12 + 16 * i;
      const tag = Buffer.from(bytes.subarray(record, record + 4)).toString('latin1');
      const offset = u32(bytes, record + 8);
      const data = bytes.slice(offset, offset + u32(bytes, record + 12));
      const sum = checksum(tag === 'head' ? Uint8Array.from(data, (v, k) => (k >= 8 && k < 12 ? 0 : v)) : data);
      assert(u32(bytes, record + 4) === sum, `${tag} checksum`);
      assert(offset % 4 === 0, `${tag} is four-byte aligned`);
      out[tag] = data;
    }
    return out;
  };
  /** Each glyph's outline in `bytes`, by its loca table. */
  const outlinesOf = (bytes) => {
    const t = tables(bytes);
    const long = u16(t.head, 50) === 1;
    const offsets = Array.from({ length: u16(t.maxp, 4) + 1 }, (_, i) => (long ? u32(t.loca, 4 * i) : 2 * u16(t.loca, 2 * i)));
    return offsets.slice(0, -1).map((o, i) => t.glyf.slice(o, offsets[i + 1]));
  };
  /** Each subtable of a cmap table: its characters and their glyphs. */
  const pairsOf = (table) => Array.from({ length: u16(table, 2) }, (_, i) => Object.fromEntries(cmapPairs(new DataView(table.buffer, table.byteOffset, table.byteLength), u32(table, 8 + 8 * i), table.length)));
  const metricsHeader = (full) => { const h = new Uint8Array(36); h[1] = 1; h[34] = full >> 8; h[35] = full & 255; return h; };
  /** A hmtx table for six glyphs, the first `full` with a width (100 + glyph) and a bearing (10 + glyph), the rest with a bearing. */
  const metrics = (full) => Uint8Array.from(Array.from({ length: 6 }, (_, gid) => (gid < full ? w16(100 + gid, 10 + gid) : w16(10 + gid))).flat());
  const metricsOf = (table, full) => Array.from({ length: 6 }, (_, gid) => (gid < full ? [u16(table, 4 * gid), u16(table, 4 * gid + 2)] : [null, u16(table, 4 * full + 2 * (gid - full))]));
  return { u16, u32, w16, simple, composite, format0, format4, format12, cmap, font, tables, outlinesOf, pairsOf, metricsHeader, metrics, metricsOf };
})();

await test('a hollow glyph loses its outline and its characters but keeps its width (the app\'s FontForgettingTest)', () => {
  const { simple, composite, format0, format4, format12, cmap, font, tables, outlinesOf, pairsOf, metricsHeader, metrics, metricsOf, u16 } = ttf;
  // Glyph 3 (C) is made of glyph 2 (B).
  const parts = [simple(16, 0x00), simple(24, 0x11), simple(20, 0x22), composite(2), simple(28, 0x44), simple(12, 0x55)];
  const chars = { 65: 1, 66: 2, 67: 3, 68: 4, 69: 5 };
  const unicode = format4(chars);
  const fourTables = cmap([0, 3, unicode], [1, 0, format0(chars)], [3, 1, unicode], [3, 10, format12({ ...chars, 0x1F600: 4 })]);
  const more = { hhea: metricsHeader(6), hmtx: metrics(6) };
  const same = (a, b, message) => eq([...a], [...b], message);
  // Glyph 1 (A) is hollow, glyph 3 (C, made of glyph 2) is needed, glyphs 4 and 5 are blanked.
  const cut = blankGlyphs(font(parts, fourTables, { more }), [3], (gid) => gid >= 4, { names: true, hollow: (gid) => gid === 1 });
  const outline = outlinesOf(cut);
  eq(outline[1].length, 0, 'glyph 1 has no outline');
  same(outline[2].slice(0, parts[2].length), parts[2], 'glyph 2 stays');
  same(outline[3].slice(0, parts[3].length), parts[3], 'and glyph 3');
  eq([outline[4].length, outline[5].length], [0, 0], 'glyphs 4 and 5 are blanked');
  // Its width and bearing stay, the blanked glyphs' go.
  const kept = (gid) => [100 + gid, 10 + gid];
  eq(metricsOf(tables(cut).hmtx, 6), [kept(0), kept(1), kept(2), kept(3), [0, 0], [0, 0]], 'the hollow glyph keeps its width, the blanked ones lose theirs');
  // Its character goes with the others'.
  const left = { 66: 2, 67: 3 };
  eq(pairsOf(tables(cut).cmap), [left, left, left, left], 'its character goes with the blanked glyphs\'');
  eq(tables(cut).post.length, 32, 'the glyph names go');
  // A hollow glyph that stays for another reason is left whole: needed, or a part of one that is.
  const needed = blankGlyphs(font(parts, fourTables, { more }), [3, 1], (gid) => gid >= 4, { names: true, hollow: (gid) => gid === 1 });
  same(outlinesOf(needed)[1].slice(0, parts[1].length), parts[1], 'a hollow glyph that is needed stays whole');
  const part = blankGlyphs(font(parts, fourTables, { more }), [3], (gid) => gid >= 4, { names: true, hollow: (gid) => gid === 2 });
  same(outlinesOf(part)[2].slice(0, parts[2].length), parts[2], 'and one that is a part of a glyph that stays (glyph 2 is a part of glyph 3)');
  // A one-byte font's table of characters, which its codes go through, is left as it is.
  const simpleFont = blankGlyphs(font(parts, fourTables, { more }), [3], (gid) => gid >= 4, { hollow: (gid) => gid === 1 });
  eq(pairsOf(tables(simpleFont).cmap), pairsOf(fourTables), "a one-byte font's characters stay");
  eq(outlinesOf(simpleFont)[1].length, 0, 'though its glyph is hollow');
  // Short loca too (glyph offsets in twos), and a glyph without an outline is nothing to hollow: the program is as it was.
  eq(u16(tables(cut).head, 50), 0, 'the short form of loca');
  const empty = [simple(16, 0x00), new Uint8Array(0), simple(20, 0x22)];
  const original = font(empty, cmap([1, 0, format0({ 65: 1, 66: 2 })]));
  assert(blankGlyphs(original, [2], () => false, { hollow: (gid) => gid === 1 }) === original, 'a glyph that has no outline: the program itself');
  // Without `hollow`, as before.
  const plain = blankGlyphs(font(parts, fourTables, { more }), [3], (gid) => gid >= 4, { names: true });
  eq(outlinesOf(plain)[1].length > 0, true, 'without hollow glyph 1 is as it was');
});

/**
 * A renumber.js that numbers nothing again and tells what it is given (the call sites of fonts.js, not renumber.js, are what the tests
 * below look at): `seen` is filled with what forgetFonts hands the module. `boxes`: what its Boxes does (a Set the fonts that leak, or a
 * function that throws, or null for a module without one).
 */
function stubbed({ boxes = () => new Set(), done = () => new Set() } = {}) {
  const seen = { boxFonts: null, wanted: null, hollow: null };
  const module = {
    Checking: class {
      constructor(ctx, fonts) { this.watched = fonts; }

      unread() {}
    },
    watched: () => false,
    renumber: async (reader, wanted) => {
      seen.wanted = wanted;
      return done(wanted);
    },
    Stopped: class extends Error {},
  };
  if (boxes) {
    module.Boxes = class {
      constructor(ctx, fonts) {
        seen.boxFonts = fonts;
        this.fonts = fonts;
      }

      leaking() { return typeof boxes === 'function' ? boxes(this.fonts) : boxes; }
    };
  }
  return { module, seen };
}

/**
 * A PDF as LibreOffice writes a one-byte TrueType font (symbolic, no encoding, codes from 0 by first use), built by hand: page 1 shows
 * codes 1 to 40 (code 32 the thirty-second letter), page 2 codes 1 to 3, and the map gives no space. Each glyph has an outline of its
 * own and a width of its own (400 + 10 * glyph).
 */
async function withoutSpaceInMap() {
  const { simple, format0, cmap, font, metricsHeader, w16 } = ttf;
  const glyphs = Array.from({ length: 41 }, (_, g) => simple(16 + 2 * (g % 5), g + 1));
  const hmtx = Uint8Array.from(Array.from({ length: 41 }, (_, g) => w16(400 + 10 * g, 20 + g)).flat());
  const program = font(glyphs, cmap([1, 0, format0(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1, i + 1])))]), { more: { hhea: metricsHeader(41), hmtx } });
  const doc = await PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const map = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n40 beginbfchar\n${
    Array.from({ length: 40 }, (_, i) => `<${(i + 1).toString(16).toUpperCase().padStart(2, '0')}> <${(0x4E01 + i).toString(16).toUpperCase()}>`).join('\n')}\nendbfchar\nendcmap\nend\nend\n`;
  const descriptor = ctx.register(ctx.obj({
    Type: 'FontDescriptor', FontName: 'AAAAAA+Test', Flags: 4, FontBBox: [0, 0, 1000, 1000], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80,
    FontFile2: ctx.register(ctx.flateStream(program, { Length1: program.length })),
  }));
  const font1 = ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: 'AAAAAA+Test', FirstChar: 0, LastChar: 40, Widths: Array.from({ length: 41 }, (_, g) => 400 + 10 * g),
    FontDescriptor: descriptor, ToUnicode: ctx.register(ctx.flateStream(map)),
  }));
  const resources = ctx.register(ctx.obj({ Font: { F1: font1 } }));
  const hex = (codes) => codes.map((c) => c.toString(16).toUpperCase().padStart(2, '0')).join('');
  for (const codes of [Array.from({ length: 40 }, (_, i) => i + 1), [1, 2, 3]]) {
    const page = doc.addPage([595, 842]);
    page.node.set(N('Resources'), resources);
    page.node.set(N('Contents'), ctx.register(ctx.flateStream(`BT /F1 12 Tf 20 780 Td <${hex(codes)}> Tj ET`)));
  }
  return doc.save();
}

await test("code 32's glyph, which stays for its width alone, has no outline of its own when the fonts are numbered again (the app's hollowSpace)", async () => {
  // The map gives no space, so a viewer sizes one by code 32's glyph: it stays, for its width. It is also the thirty-second letter
  // by first use, which the page that went showed: its outline would say which letter that was. The font is numbered again here
  // by a module that numbers nothing, so what is seen is what forgetting leaves.
  const bytes = await withoutSpaceInMap();
  const program = (doc) => fontOf(doc, '/TrueType').program;
  const { u16 } = ttf;
  const alone = await forget(bytes, { renumber: false });
  const outlinesAlone = ttf.outlinesOf(program(alone.doc));
  const hmtxAlone = ttf.tables(program(alone.doc)).hmtx;
  eq([outlinesAlone[32].length > 0, u16(hmtxAlone, 4 * 32)], [true, 720], 'without numbering again, glyph 32 keeps its outline and its width');
  eq(outlinesAlone[4].length, 0, 'while the glyphs of the letters only page 1 showed are blanked');
  const { module, seen } = stubbed();
  const hollow = await forget(bytes, { via: module });
  const outlines = ttf.outlinesOf(program(hollow.doc));
  const tables = ttf.tables(program(hollow.doc));
  eq(outlines[32].length, 0, 'numbered again: glyph 32 has no outline');
  eq([u16(tables.hmtx, 4 * 32), u16(tables.hmtx, 4 * 32 + 2)], [720, 52], 'but its width and its bearing');
  eq(outlines[4].length, 0, 'the other glyphs only page 1 showed are blanked as before');
  eq(u16(tables.hmtx, 4 * 4), 0, 'with their width');
  for (const gid of [0, 1, 2, 3]) assert(outlines[gid].length > 0 || gid === 0, `glyph ${gid} stays`);
  eq(outlines.slice(1, 4).map((o) => o.length), outlinesAlone.slice(1, 4).map((o) => o.length), 'the glyphs of the letters page 2 shows are as they were');
  eq(mapLetters(fontOf(hollow.doc, '/TrueType').map, 2).has(32), false, "and the map doesn't say which letter code 32 is");
  eq(seen.wanted.length, 1, 'the module was handed the font');
  // A code that stays is never hollow: where a page that stays shows code 32, its glyph stays whole.
  const shown = await forget(bytes, { via: stubbed().module, change: (doc) => addContent(doc, 1, 'BT /F1 12 Tf 20 700 Td <20> Tj ET') });
  assert(ttf.outlinesOf(program(shown.doc))[32].length > 0, 'a page that stays shows code 32: its glyph keeps its outline');
});

/** The letter's page 2 with its content between `open` and `close` (each in a stream of its own). */
const bracketed = (open, close = '\nEMC\n') => (doc) => {
  const ctx = doc.context;
  const node = doc.getPages()[1].node;
  const old = contentStreams(ctx, node).map((s) => ctx.getObjectRef(s));
  node.set(N('Contents'), ctx.obj([ctx.register(ctx.flateStream(open)), ...old, ...(close ? [ctx.register(ctx.flateStream(close))] : [])]));
};

/** The letter with another entry for code 3 (太) in its map. */
const entryOf = (hex) => (doc) => {
  const { dict, map } = fontOf(doc, '/TrueType');
  assert(map.includes('<03> <592A>'), 'code 3 is 太');
  dict.set(N('ToUnicode'), doc.context.register(doc.context.flateStream(map.replace('<03> <592A>', `<03> <${hex}>`))));
};

/** A page that stays, after the letter's two, showing codes 3 and 4 of its font (bare, or inside `wrap`'s span). */
const thirdPage = (wrap = '', end = '') => (doc) => {
  const ctx = doc.context;
  const { ref } = letterFont(doc);
  const three = doc.addPage([595, 842]);
  three.node.set(N('Resources'), ctx.obj({ Font: { F1: ref } }));
  three.node.set(N('Contents'), ctx.register(ctx.flateStream(`${wrap}BT /F1 14 Tf 72 700 Td <0304> Tj ET${end}`)));
};

const Span = '/Span <</ActualText (x)>> BDC\n';

await test("a code a page that stays shows only inside a text replacement is counted though the font is numbered again (the app's aCodeAPageThatStaysShowsOnlyInATextReplacement…)", async () => {
  // 太郎 on page 2 keeps codes page 1 showed first. A font's map gives a glyph the text of the group of letters that first used it,
  // so where page 2 shows them under /ActualText, which a viewer copies out instead, what it copies out may be page 2's own and
  // not that: the font is still numbered again, but counted. Shown bare, they are page 2's own letters: not counted.
  const spanned = await forget(letterBytes, { change: bracketed(Span) });
  eq(spanned.told, 1, 'shown only under /ActualText: counted');
  const marked = await forget(letterBytes, { change: bracketed('/Span <</MCID 0>> BDC\n') });
  eq(marked.told, 0, 'under marked content without it: not counted');
  eq(stateOf(fontOf(spanned.doc, '/TrueType')), stateOf(fontOf(marked.doc, '/TrueType')), 'the font is numbered again either way, the same');
  const alone = await forget(letterBytes, { renumber: false, change: bracketed(Span) });
  assert(stateOf(fontOf(spanned.doc, '/TrueType')).program !== stateOf(fontOf(alone.doc, '/TrueType')).program, 'and it is numbered again (not left as forgetting alone leaves it)');
  // What is marked is read as a viewer reads it: a BMC without text, the names a /Properties list gives, an EMC with no BDC, a BDC
  // never closed (its page ends it, the next page is read afresh), a span inside one without, and a bare show on another page.
  const properties = (entries) => (doc) => {
    const ctx = doc.context;
    const node = doc.getPages()[1].node;
    const own = node.Resources().clone(ctx);
    if (entries) own.set(N('Properties'), ctx.obj(entries(ctx)));
    node.set(N('Resources'), own);
  };
  const viaName = (entries) => async () => {
    const change = (doc) => { properties(entries)(doc); bracketed('/Span /P1 BDC\n')(doc); };
    return (await forget(letterBytes, { change })).told;
  };
  eq(await viaName((ctx) => ({ P1: ctx.obj({ ActualText: PDFString.of('x') }) }))(), 1, 'a /Properties name that gives /ActualText: counted');
  eq(await viaName((ctx) => ({ P1: ctx.obj({ MCID: 0 }) }))(), 0, 'one that gives none: not counted');
  eq(await viaName(null)(), 1, 'no /Properties list: what the name leads to isn\'t known, taken to be a span');
  eq(await viaName((ctx) => ({ P2: ctx.obj({ MCID: 0 }) }))(), 1, 'a name the list lacks: the same');
  eq((await forget(letterBytes, { change: bracketed('/Span BMC\n') })).told, 0, 'a BMC is no span');
  eq((await forget(letterBytes, { change: bracketed(`${Span}/Span BMC\nEMC\n`) })).told, 1, 'a BMC is closed by its own EMC and leaves the span open');
  eq((await forget(letterBytes, { change: bracketed('EMC\n/Span <</MCID 0>> BDC\n') })).told, 0, 'an EMC with no BDC before it is passed over');
  eq((await forget(letterBytes, { change: bracketed('/Span /P9 BDC\n/Span <</MCID 1>> BDC\n', '\nEMC\nEMC\n') })).told, 1, 'a span with another sequence inside it: what is inside is not bare');
  eq((await forget(letterBytes, { change: bracketed(`${Span}/Span <</MCID 1>> BDC\n`, '\nEMC\n') })).told, 1, 'an inner sequence closed leaves the outer span open');
  eq((await forget(letterBytes, { change: bracketed(`${Span}/Span <</MCID 1>> BDC\n`, '\nEMC\nEMC\n') })).told, 1, 'and both closed: the text between is still inside');
  eq((await forget(letterBytes, { change: bracketed(`${Span}EMC\n`, null) })).told, 0, 'a span closed before the text: bare');
  // A BDC never closed ends with its page: the next page that stays shows codes 3 and 4 bare, and that is enough.
  const unclosed = (end) => forget(letterBytes, { change: (doc) => { bracketed(Span, null)(doc); thirdPage('', end)(doc); } });
  eq((await unclosed('')).told, 0, 'a span never closed ends with its page: the next page shows the same codes bare');
  eq((await forget(letterBytes, { change: (doc) => { bracketed(Span, null)(doc); thirdPage(Span, '\nEMC')(doc); } })).told, 1, 'the next page shows them inside a span too: counted');
  eq((await forget(letterBytes, { change: thirdPage(Span, '\nEMC') })).told, 0, 'one page shows the codes inside a span and another bare: bare wins');
  // Shown in a form or in the look of a comment, which a viewer may copy out otherwise: never bare.
  const inForm = async (how) => {
    const change = (doc) => {
      const ctx = doc.context;
      const { ref, key } = letterFont(doc);
      const form = ctx.register(ctx.flateStream(`BT /${key} 14 Tf 56.8 801 Td <0304> Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], Resources: { Font: { [key]: ref } } }));
      const node = doc.getPages()[1].node;
      if (how === 'form') {
        const own = node.Resources().clone(ctx);
        own.set(N('XObject'), ctx.obj({ Fm: form }));
        node.set(N('Resources'), own);
        node.set(N('Contents'), ctx.register(ctx.flateStream('/Fm Do')));
      } else {
        node.set(N('Contents'), ctx.register(ctx.flateStream('0 g')));
        node.set(N('Annots'), ctx.obj([ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [50, 700, 300, 830], AP: { N: form } })]));
      }
    };
    return { told: (await forget(letterBytes, { change })).told, alone: (await forget(letterBytes, { renumber: false, change })).told };
  };
  eq(await inForm('form'), { told: 1, alone: 1 }, 'shown in a form only: counted');
  eq(await inForm('look'), { told: 1, alone: 1 }, "in the look of a comment only: counted");
});

await test("a code a page that stays shows bare is counted where its map entry is a group of letters the page that went typed (the app's aCodeAPageThatStaysShowsBare…)", async () => {
  // cairo gives a glyph the text of the group of letters that first used it, also when a page that stays shows the glyph bare: 太 of
  // page 2 then copies out as what page 1 typed. An entry of ASCII letters (a ligature's) or of one character (with or without a
  // variation selector) says the same whoever typed it.
  eq((await forget(letterBytes, { change: entryOf('00650301') })).told, 1, 'a letter and an accent typed apart: counted');
  eq((await forget(letterBytes, { change: entryOf('00660069') })).told, 0, 'the letters of a ligature: not counted');
  eq((await forget(letterBytes, { change: entryOf('00E9') })).told, 0, 'one accented letter: not counted');
  eq((await forget(letterBytes, { change: entryOf('2764FE0F') })).told, 0, 'a letter and a variation selector: not counted');
  eq((await forget(letterBytes, { change: entryOf('D83DDE00') })).told, 0, 'one character past the first plane (a surrogate pair): not counted');
  eq((await forget(letterBytes, { change: entryOf('0061200D0301') })).told, 1, 'a joiner is no character: two left, one of them not ASCII');
  eq((await forget(letterBytes, { change: entryOf('002A') })).told, 0, 'a plain character: not counted');
  assert(isGroup('00650301') && !isGroup('00660069') && !isGroup('00E9') && !isGroup('2764FE0F') && !isGroup('') && !isGroup('004'), 'isGroup by itself');
  // A code with no entry in the map has no group: it copies out as the character with its own number. (Numbering again is a module
  // that takes every font here, so that what is counted is only what is said of the entries: renumber.js itself leaves a font whose
  // map lacks a letter a page that stays shows.)
  const without = (doc) => {
    const { dict, map } = fontOf(doc, '/TrueType');
    dict.set(N('ToUnicode'), doc.context.register(doc.context.flateStream(map.replace('<03> <592A>\n', '').replace('6 beginbfchar', '5 beginbfchar'))));
  };
  const everything = () => stubbed({ done: (wanted) => new Set(wanted.map((w) => w.font)) }).module;
  eq((await forget(letterBytes, { via: everything(), change: without })).told, 0, 'no entry for the code: not counted');
  eq((await forget(letterBytes, { via: everything(), change: entryOf('00650301') })).told, 1, 'a group, with every font numbered again: counted for that alone');
  eq((await forget(letterBytes, { via: everything(), change: entryOf('00E9') })).told, 0, 'one letter: not');
});

await test("a font that has no kind of its own is judged by what it is found to tell, as the app's byFirstUse says", async () => {
  // A composite font numbers its letters by first use too (pdf-lib's and cairo's), but not as LibreOffice's does: only what the pages
  // that stay show bare matters there when it tells. Page 2's letters are page 1's: shown inside a span, they are counted all the same.
  const bytes = await composite(['Wolfgang Tifflinger', 'gnome']);
  eq((await forget(bytes, { change: bracketed(Span) })).told, 1, 'a composite font, page 2 under /ActualText: counted');
  eq((await forget(bytes, { change: bracketed('/Span <</MCID 0>> BDC\n') })).told, 0, 'and bare: not counted');
  // Which of the two a font is judged by shows where its pages that go show too few letters to tell the order: the letters page 1 shows
  // first are page 2's, 太 and 郎 in the letter's font are codes 1 and 2. LibreOffice's font is counted for the code page 2 shows under
  // /ActualText that page 1 showed first; the other fonts' only where they tell, which two letters don't.
  const fewLetters = (p) => (doc) => {
    const set = (i, text) => doc.getPages()[i].node.set(N('Contents'), doc.context.register(doc.context.flateStream(text)));
    set(0, 'BT /F1 14 Tf 56 800 Td <0102> Tj ET');
    set(1, `${p}BT /F1 14 Tf 56 800 Td <0102> Tj ET${p ? '\nEMC' : ''}`);
  };
  eq((await forget(letterBytes, { change: fewLetters(Span) })).told, 1, "LibreOffice's font: counted by what page 1 showed first, however few");
  eq((await forget(letterBytes, { change: fewLetters('') })).told, 0, 'and bare: not');
  const few = await composite(['gn', 'gn']);
  eq((await forget(few, { change: bracketed(Span) })).told, 0, 'another font, as few: it does not tell, so not counted');
  const cairo = await named(['Secret plan', 'gnome']);
  eq((await forget(cairo, { change: bracketed(Span) })).told, 1, "a font that names its letters (cairo's), page 2 under /ActualText: counted");
  eq((await forget(cairo)).told, 0, 'and bare: not counted');
});

/** A split-subsets PDF of the app's (written by a script: two or three subsets of one face, no font program). */
const split = async (name) => new Uint8Array(await readFile(join(root, 'tests', 'fixtures', 'redact', `split-subsets-${name}.pdf`)));

await test("a face LibreOffice split at 255 letters is counted where a page that goes may have shaped the split (the app's five PDFs)", async () => {
  // LibreOffice numbers the letters of a face 1 to 255 by first use over the whole PDF, then begins another subset (another font,
  // the same name after its tag). Where a page that goes showed letters of the first subset, the letters of the pages that stay are
  // split between the two as that page decided, and nothing here can move a letter from one to the other: the fonts of such a face
  // are counted. A font with no program can't be numbered again, so where the first subset's codes start above 1 it is counted for
  // that alone (the 1 that is there without the split).
  const told = async (name, going) => (await forget(await split(name), { going: [going] })).told;
  eq(await told('lost', 0), 2, 'page 1 alone showed letters of the first subset the pages that stay don\'t: both subsets are counted');
  eq(await told('lost', 2), 0, 'the last page goes: it cannot have shaped a subset that was full before it');
  eq(await told('order', 0), 2, 'page 1 showed letters the pages that stay show later, in the other order: counted');
  eq(await told('order', 2), 0, 'and the last page going');
  eq(await told('last', 1), 1, 'the page that goes shows letters of the last subset only: the first one was full without it');
  eq(await told('ordinary', 0), 1, 'two subsets that are not full are another maker\'s split: nothing added');
  eq(await told('lost', 1), 1, 'only one subset stays: it is no split for the pages that stay to tell');
  // Without numbering again nothing of this is counted (the app counts these only for a redaction).
  eq((await forget(await split('lost'), { renumber: false })).told, 1, 'without numbering again: as before');
});

await test('subsets that begin on the same page are judged in the order they were begun in, whichever the PDF names first', async () => {
  // Page 2 goes and shows 255 letters of the first subset and 100 of the second, so both are full by page 3 and both begin on page 2;
  // the second ends on page 3, and every subset is shown by a page that stays: the three are counted. The subsets of a face come out of a
  // set in no order to rely on (the app's test reads the PDF fifteen times): here the lines of the page that goes are written in the
  // other order, so that the font the reading meets first is the one that ends later. Likewise a full subset and one that isn't, both
  // begun on page 1.
  const bytes = await split('tied');
  eq((await forget(bytes, { going: [1] })).told, 3, 'as written');
  const first = (index, font) => (doc) => {
    const body = contentOf(doc, index).split('\n').filter((l) => /^\/F\d /.test(l));
    const sorted = [...body.filter((l) => l.startsWith(`/${font} `)), ...body.filter((l) => !l.startsWith(`/${font} `))];
    doc.getPages()[index].node.set(N('Contents'), doc.context.register(doc.context.flateStream(`BT\n${sorted.join('\n')}\nET\n`)));
  };
  eq((await forget(bytes, { going: [1], change: first(1, 'F2') })).told, 3, 'the second font met first: the same');
  eq((await forget(bytes, { going: [1], change: first(1, 'F1') })).told, 3, 'and the first');
  const last = await split('last');
  eq((await forget(last, { going: [1] })).told, 1, 'a full subset and one that is not begin on page 1');
  eq((await forget(last, { going: [1], change: first(0, 'F2') })).told, 1, 'the one that is not full met first: the same');
  for (let run = 0; run < 3; run++) eq((await forget(bytes, { going: [1] })).told, 3, `run ${run + 1}: the same`);
});

await test('a Type 0 family of subsets, and a second PDF after a split one, are not counted as a split one', async () => {
  // Two-byte codes: LibreOffice's split is of one-byte fonts, and nothing is said of any other kind.
  const wide = (untagged) => (doc) => {
    const ctx = doc.context;
    const seen = new Set();
    for (const [, dict] of ctx.enumerateIndirectObjects()) {
      if (!(dict instanceof PDFDict) || dict.lookup(N('Type'))?.toString() !== '/Font' || seen.has(dict)) continue;
      seen.add(dict);
      const name = untagged ? N(dict.lookup(N('BaseFont')).decodeText().replace(/^[A-Z]{6}\+/, '')) : dict.lookup(N('BaseFont'));
      dict.set(N('BaseFont'), name);
      const descendant = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name, CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 }, DW: 500 }));
      for (const key of ['FirstChar', 'LastChar', 'Widths', 'FontDescriptor']) dict.delete(N(key));
      dict.set(N('Subtype'), N('Type0'));
      dict.set(N('Encoding'), N('Identity-H'));
      dict.set(N('DescendantFonts'), ctx.obj([descendant]));
    }
    for (const [index, page] of doc.getPages().entries()) {
      const text = contentOf(doc, index).replace(/<([0-9A-F]+)>/g, (_, hex) => `<${hex.replace(/../g, '00$&')}>`);
      page.node.set(N('Contents'), ctx.register(ctx.flateStream(text)));
    }
  };
  // Whatever these fonts are counted for as they are (a composite font whose order tells), a family that is no family counts the same.
  const family = (await forget(await split('lost'), { change: wide(false) })).told;
  eq(family, (await forget(await split('lost'), { change: wide(true) })).told, 'a family of Type 0 fonts, with the codes the split says: no more counted than without the tag');
  assert(family < 2, 'and not as the one-byte family is');
  const first = (await forget(await split('lost'))).told;
  eq((await forget(letterBytes)).told, 0, 'the letter after it: as on its own');
  eq((await forget(await split('ordinary'), { going: [0] })).told, 1, 'a split PDF that is not one, after one that is: as on its own');
  eq((await forget(await split('lost'))).told, first, 'and the first once more as the first time');
  const doc = await PDFDocument.load(await split('lost'), { updateMetadata: false });
  assert(doc.getPageCount() === 3, 'the fixture is as it was');
});

await test('fonts.js hands renumber.js what it needs of the pages: the boxes of the fonts it may number again, and what the pages that stay settle (the call sites)', async () => {
  // The letter, page 1 going: page 2 shows 3 and 4. Page 1 stays instead: it shows 1 to 6 before page 2 goes.
  const first = stubbed();
  await forget(letterBytes, { via: first.module });
  eq(first.seen.boxFonts.length, 1, 'the font of the letter is looked at for its box');
  eq([first.seen.wanted[0].leaks, first.seen.wanted[0].settled], [false, 0], 'it does not leak; no code is settled before the page that goes');
  const settled = stubbed();
  await forget(letterBytes, { via: settled.module, going: [1] });
  eq(settled.seen.wanted[0].settled, 6, 'page 1 stays and shows 1 to 6 one after the other before page 2 goes');
  const gap = stubbed();
  await forget(letterBytes, { via: gap.module, change: (doc) => doc.getPages()[0].node.set(N('Contents'), doc.context.register(doc.context.flateStream(contentOf(doc, 0).replace('<010203040506>', '<01020405>')))), going: [1] });
  eq(gap.seen.wanted[0].settled, 2, 'only 1 and 2 follow one another');
  // What the box says is what the font is told: leaking, or not, or not known.
  const leaks = async (boxes) => {
    const stub = stubbed({ boxes });
    await forget(letterBytes, { via: stub.module });
    return stub.seen.wanted[0].leaks;
  };
  eq(await leaks((fonts) => new Set(fonts)), true, 'a font the boxes say leaks: leaks');
  eq(await leaks(() => new Set()), false, 'one they say nothing of: does not');
  eq(await leaks(() => { throw new Error('unreadable'); }), true, 'a box that cannot be read: every font leaks');
  eq(await leaks(null), true, 'no Boxes at all: the same');
  eq(await leaks(() => null), true, 'no answer: the same');
  // Not every font is given to Boxes: not one a field may be written in (whole), not one a page that stays may show any code of.
  const field = stubbed();
  await forget(letterBytes, {
    via: field.module,
    change: (doc) => {
      const ctx = doc.context;
      const { ref } = letterFont(doc);
      const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('who'), DA: PDFString.of('/F1 10 Tf'), Rect: [72, 600, 200, 620] }));
      doc.getPages()[1].node.set(N('Annots'), ctx.obj([widget]));
      doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget], DR: { Font: { F1: ref } } }));
    },
  });
  eq(field.seen.boxFonts, [], 'a font a field is written in is not looked at');
  const unread = stubbed();
  await forget(letterBytes, { via: unread.module, change: (doc) => addContent(doc, 1, '1 2 3 unknownop') });
  eq(unread.seen.boxFonts, [], 'nor one a page that stays can show anything of');
  const none = stubbed();
  await forget(await composite(['Wolfgang Tifflinger', 'gnome']), { via: none.module });
  eq(none.seen.boxFonts.length, 1, 'each font of the PDF is looked at once');
});

await test('what is counted does not depend on renumber.js loading, and the counts of a font numbered again add to those of the fonts that tell', async () => {
  // Offline before its first use renumber.js doesn't load: no font is numbered again, and the fonts counted are those that tell, those
  // whose staying pages show a code in a way no viewer copies out as typed, and the split faces; a font in two of them counts once.
  const refuse = async () => { throw new TypeError('Failed to fetch dynamically imported module'); };
  const told = async (bytes, options = {}) => {
    const doc = await load(bytes);
    await options.change?.(doc);
    return forgetFonts(new ContentReader(doc), doc.getPages().map((p) => p.node), new Set(options.going ?? [0]), async () => {}, { telling: true, namedFieldFonts: true, stretches: true, renumber: refuse });
  };
  eq(await told(await split('lost')), 2, 'a split face, nothing numbered: both subsets counted, once each');
  eq(await told(await split('ordinary')), 1, 'not a split face: the font that tells');
  eq(await told(letterBytes), 1, 'the letter: the font tells');
  eq(await told(letterBytes, { change: bracketed(Span) }), 1, 'the same font that also shows a code under /ActualText: still one');
  eq(await told(letterBytes, { change: bracketed('/Span <</MCID 0>> BDC\n') }), 1, 'and bare');
  // A font that shows a code under /ActualText and doesn't tell by its order: counted, and counted once where it does too.
  const shown = await load(letterBytes);
  const stub = stubbed({ done: (wanted) => new Set(wanted.map((w) => w.font)) });
  const doneAll = await forgetFonts(new ContentReader(shown), shown.getPages().map((p) => p.node), new Set([0]), async () => {}, { telling: true, namedFieldFonts: true, stretches: true, renumber: stub.module });
  eq(doneAll, 0, 'a module that numbers every font again: none counted');
  const spanned = await load(letterBytes);
  bracketed(Span)(spanned);
  const doneSpan = await forgetFonts(new ContentReader(spanned), spanned.getPages().map((p) => p.node), new Set([0]), async () => {}, { telling: true, namedFieldFonts: true, stretches: true, renumber: stubbed({ done: (wanted) => new Set(wanted.map((w) => w.font)) }).module });
  eq(doneSpan, 1, 'numbered again but shown under /ActualText: counted');
});

// RENUMBER_NODE_ONLY=1 runs the Node part alone (the browsers take minutes).
if (process.env.RENUMBER_NODE_ONLY) {
  console.log(`${passed} checks passed (the Node part only).`);
  process.exit(0);
}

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

    await test("each kind of font of 4.2.0 (the app's PDFs): told as the app tells, every page that stays looks and copies out as before, and the two versions of a PDF come out with the same fonts", async () => {
      // [fixture, the page that goes, what is told]: cairo's box of every letter is the one that is counted.
      const cases = [['cairo-many', 1, 0], ['cairo-cff', 1, 0], ['cairo-cid', 1, 0], ['libreoffice-type1', 1, 0], ['cairo-type1', 1, 0], ['libreoffice-emoji', 0, 0]];
      for (const [name, going, told] of [...cases, ['cairo-box-leak', 1, 1]]) {
        const bytes = await appPdf(`${name}${name === 'cairo-box-leak' ? '' : '-v1'}`);
        const pages = (await load(bytes)).getPageCount();
        const boxes = { [going]: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
        const result = await redact(page, url, bytes, { boxes });
        eq(result.fontsTelling, told, `${name}: told`);
        for (let i = 0; i < pages; i++) {
          if (i !== going) assert(await sameAs(page, url, bytes, result.bytes, i), `${name}: page ${i + 1} looks and copies out as before`);
        }
        if (name === 'cairo-box-leak') continue;
        const second = await redact(page, url, await appPdf(`${name}-v2`), { boxes });
        eq(second.fontsTelling, told, `${name}-v2: told`);
        eq(fontStates(await load(second.bytes)), fontStates(await load(result.bytes)), `${name}: the fonts of the two versions are the same, whatever the page that went showed`);
        const last = pages - 1 === going ? pages - 2 : pages - 1;
        const [one, two] = [await look(page, url, result.bytes, last), await look(page, url, second.bytes, last)];
        eq([one.sum, one.text], [two.sum, two.text], `${name}: the last page of the two looks and copies out the same`);
      }
    });

    await test('a second PDF after a PDF of another kind keeps nothing of the first: its fonts as when it is the first', async () => {
      const order = [['cairo-cff-v1', 1], ['libreoffice-emoji-v1', 0], ['cairo-type1-v1', 1], ['libreoffice-type1-v1', 1], ['cairo-cid-v1', 1], ['cairo-many-v1', 1]];
      const first = new Map();
      for (const [name, going] of order) {
        const result = await redact(page, url, await appPdf(name), { boxes: { [going]: [{ left: 0, top: 0, right: 1, bottom: 1 }] } });
        first.set(name, fontStates(await load(result.bytes)));
      }
      for (const [name, going] of [...order].reverse()) {
        const result = await redact(page, url, await appPdf(name), { boxes: { [going]: [{ left: 0, top: 0, right: 1, bottom: 1 }] } });
        eq(result.fontsTelling, 0, `${name}: told 0 again`);
        eq(fontStates(await load(result.bytes)), first.get(name), `${name}: its fonts as the first time`);
      }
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
  await test('a PDF without such a font loads none of renumber.js, reordering.js, tokens.js and sha256.js; the letter loads them (and no module of a kind of 4.2.0), and is numbered again offline after', async () => {
    const LATE = ['renumber.js', 'reordering.js', 'tokens.js', 'sha256.js'];
    // The kinds' modules too: LibreOffice's TrueType letter and a standard font need none of them.
    const EVERY_LATE = new Set([...LATE, 'renumber-cff.js', 'cff-reordering.js', 'renumber-type1.js', 'type1-reordering.js', 'renumber-type3.js']);
    const asked = [];
    page.on('request', (request) => {
      const name = request.url().split('/redact/')[1];
      if (EVERY_LATE.has(name)) asked.push(name);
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

// The modules of the kinds (CFF, Type 1, Type 3) load when a font of the kind is there, and the service worker keeps what was loaded.
await withPage(async (page, url, context) => {
  console.log('Loading the modules of the kinds only when they are needed, also offline');
  await test('a CFF PDF loads renumber-cff.js and no other kind; offline after, the CFF font is numbered again and a kind that was never loaded is counted, left, and does not stop the PDF', async () => {
    const asked = [];
    page.on('request', (request) => {
      const name = request.url().split('/redact/')[1];
      if (/^(renumber-(cff|type1|type3)|cff-reordering|type1-reordering)\.js$/.test(name ?? '')) asked.push(name);
    });
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    });
    const cff = await appPdf('cairo-cff-v1');
    const boxes = { 1: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
    const online = await redact(page, url, cff, { boxes });
    eq(online.fontsTelling, 0, 'the CFF PDF: numbered again');
    eq([...asked].sort(), ['cff-reordering.js', 'renumber-cff.js'], 'only the CFF module and the reader it stands on were asked for');
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    const offline = await redact(page, url, cff, { boxes });
    eq(offline.fontsTelling, 0, 'offline after: numbered again');
    eq(fontStates(await load(offline.bytes)), fontStates(await load(online.bytes)), 'offline after: the font as online');
    // Never loaded, so not kept: the font of the emoji PDF is counted and left, the PDF is still redacted.
    const emoji = await appPdf('libreoffice-emoji-v1');
    const without = await redact(page, url, emoji, { boxes: { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] } });
    assert(without.fontsTelling >= 1, 'offline, the Type 3 module never loaded: its font is counted');
    assert(without.bytes.length > 1000, 'and the PDF is saved');
    await context.setOffline(false);
    const loaded = await redact(page, url, emoji, { boxes: { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] } });
    eq(loaded.fontsTelling, 0, 'online again: loaded, and numbered again');
  });
  // The one failed load that this test makes is expected (offline, a module never used): no other message is let through.
}, { serviceWorkers: 'allow', allowConsole: [/Failed to load resource/] });

// Each kind of font fetches the files it stands on and no others, each once; the service worker keeps what it fetched (it
// follows no import() of its own, so nothing is fetched before a font needs it), and offline after, each is numbered again.
await withPage(async (page, url, context) => {
  console.log('Each kind loads its own files once, and they are kept for offline use');
  await test('Type 1 loads renumber-type1.js and type1-reordering.js, emoji renumber-type3.js, each once, after renumber.js and its three; offline after, both are numbered again', async () => {
    const BASE = ['renumber.js', 'reordering.js', 'tokens.js', 'sha256.js'];
    const EVERY_LATE = new Set([...BASE, 'renumber-cff.js', 'cff-reordering.js', 'renumber-type1.js', 'type1-reordering.js', 'renumber-type3.js']);
    const asked = [];
    page.on('request', (request) => {
      const name = request.url().split('/redact/')[1];
      if (EVERY_LATE.has(name)) asked.push(name);
    });
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    });
    const type1 = await appPdf('libreoffice-type1-v1');
    const emoji = await appPdf('libreoffice-emoji-v1');
    const gone = { boxes: { 0: [{ left: 0, top: 0, right: 1, bottom: 1 }] } };
    const first = await redact(page, url, type1, { boxes: { 1: gone.boxes[0] } });
    eq(first.fontsTelling, 0, 'the Type 1 PDF: numbered again');
    eq([...asked].sort(), [...BASE, 'renumber-type1.js', 'type1-reordering.js'].sort(), 'the Type 1 PDF: renumber.js with its three, the Type 1 module and its reader, each once, nothing of CFF or Type 3');
    asked.length = 0;
    const again = await redact(page, url, type1, { boxes: { 1: gone.boxes[0] } });
    eq(again.fontsTelling, 0, 'the Type 1 PDF once more');
    eq(asked, [], 'asked for nothing again');
    const second = await redact(page, url, emoji, gone);
    eq(second.fontsTelling, 0, 'the emoji PDF: numbered again');
    eq(asked, ['renumber-type3.js'], 'the emoji PDF: only the Type 3 module, the rest was there');
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    const offlineType1 = await redact(page, url, type1, { boxes: { 1: gone.boxes[0] } });
    const offlineEmoji = await redact(page, url, emoji, gone);
    eq([offlineType1.fontsTelling, offlineEmoji.fontsTelling], [0, 0], 'offline after: both numbered again');
    eq(fontStates(await load(offlineType1.bytes)), fontStates(await load(first.bytes)), 'offline after: the Type 1 font as online');
    eq(fontStates(await load(offlineEmoji.bytes)), fontStates(await load(second.bytes)), 'offline after: the emoji font as online');
    await context.setOffline(false);
  });
}, { serviceWorkers: 'allow' });

// A font that names its letters is cut by named-glyphs.js, fetched for such a font alone, once, and kept for offline use.
await withPage(async (page, url, context) => {
  console.log('A font that names its letters loads named-glyphs.js, once, and it is kept for offline use');
  await test('a PDF with a font that names its letters asks for named-glyphs.js (the letter does not), once, and offline after the font is cut all the same', async () => {
    const asked = [];
    page.on('request', (request) => {
      const name = request.url().split('/redact/')[1];
      if (name === 'named-glyphs.js') asked.push(name);
    });
    await page.goto(url + 'app/');
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    });
    const gone = { boxes: { 1: [{ left: 0, top: 0, right: 1, bottom: 1 }] } };
    eq((await redact(page, url, letterBytes)).fontsTelling, 0, 'the letter: numbered again');
    eq(asked, [], 'the letter: its TrueType font does not name its letters, so the file is not asked for');
    const bytes = await appPdf('cairo-box-leak');
    const online = await redact(page, url, bytes, gone);
    eq(asked, ['named-glyphs.js'], 'the PDF with a font that names its letters asks for it, once');
    eq(outlinesOf(await load(online.bytes))[0], [33, 19], 'online: the letters only page 2 showed lose their outline');
    await redact(page, url, bytes, gone);
    eq(asked, ['named-glyphs.js'], 'and not again');
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('html[data-ready="true"]', { timeout: 20000 });
    const offline = await redact(page, url, bytes, gone);
    eq(outlinesOf(await load(offline.bytes))[0], [33, 19], 'offline after: the same outlines are cut');
    eq(offline.fontsTelling, online.fontsTelling, 'and the same is counted');
    await context.setOffline(false);
  });
}, { serviceWorkers: 'allow' });
console.log(`${passed} checks passed.`);
