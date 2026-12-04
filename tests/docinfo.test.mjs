// Document info (engine/docinfo.js): what a PDF says of itself, read from /Info first and from its
// XMP packet for what /Info lacks; saving changes only the fields changed, in /Info and XMP alike;
// Remove all info leaves none of the info a PDF keeps of its making. The app's unit tests
// (core/src/test/.../DocumentInfoTest.kt) are ported first and run in Node; then the app's device
// tests (DocumentInfoDeviceTest.kt) and more in Chromium, the main cases in Firefox and WebKit,
// the results read back with pdf-lib and pdf.js.
//
//   node tests/docinfo.test.mjs
import { deflateSync, deflateRawSync, constants as zlib } from 'node:zlib';
import { withPage, runInPage, assert } from './harness.mjs';
import {
  PDFDocument, PDFName, PDFString, PDFHexString, PDFArray, PDFDict, PDFRef, PDFNumber, PDFStream,
  PDFRawStream, PDFHeader, StandardFonts, degrees, decodePDFRawStream,
} from '../site/app/js/lib/pdf-lib.js';
import {
  cleanInfoText, cutInfoText, unicodeText, infoTextBytes, keywordList, infoTyped, parsePdfDate,
  readXmp, xmpWithTexts, XMP_MAX_BYTES, InfoForm, madeWithApps, defaultInfoName, INFO_FIELDS,
} from '../site/app/js/engine/docinfo.js';

const started = Date.now();
let checks = 0;
const ok = (condition, message) => {
  checks++;
  assert(condition, message);
};
const eq = (actual, expected, message) => {
  checks++;
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  assert(a === b, `${message}: ${a?.slice(0, 600)} is not ${b?.slice(0, 600)}`);
};

// --- Bytes ------------------------------------------------------------------------------------

const bytesOf = (...values) => Uint8Array.from(values);
const concat = (...parts) => {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
};
const utf8 = (s) => new TextEncoder().encode(s);
const text8 = (b) => new TextDecoder().decode(b);
const latin1 = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};
const latin1Bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const utf16 = (s, bigEndian) => {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const u = s.charCodeAt(i);
    out[i * 2 + (bigEndian ? 0 : 1)] = u >> 8;
    out[i * 2 + (bigEndian ? 1 : 0)] = u & 0xff;
  }
  return out;
};
const utf32 = (s, bigEndian) => {
  const points = Array.from(s, (c) => c.codePointAt(0));
  const out = new Uint8Array(points.length * 4);
  const view = new DataView(out.buffer);
  points.forEach((p, i) => view.setUint32(i * 4, p, !bigEndian));
  return out;
};
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const b64 = (b) => Buffer.from(b).toString('base64');

// --- 1. InfoText (DocumentInfoTest.infoTextIsCleanedCutAndWrittenAsAPdfStringHasIt) -------------
{
  // Line breaks, tabs and other control characters: each run one space; U+0000 dropped; trimmed.
  eq(cleanInfoText('  Annual\r\n\treport\u0085\u20282026\u0000 '), 'Annual report 2026', 'control characters');
  // A language escape (U+001B, a language, perhaps a country, U+001B) is dropped with its code.
  eq(cleanInfoText('\u001BfrFR\u001BRapport annuel'), 'Rapport annuel', 'language escape with a country');
  eq(cleanInfoText('\u001Ben\u001BHello\u0000 world'), 'Hello world', 'language escape');
  // In a UTF-16 string the codes are two bytes of ASCII each: "en" is one character, "frFR" two.
  const esc = [0x00, 0x1b];
  const rapport = utf16('Rapport annuel', true);
  eq(cleanInfoText(unicodeText(concat([0xfe, 0xff], esc, [0x66, 0x72, 0x46, 0x52], esc, rapport))), 'Rapport annuel', 'UTF-16BE frFR escape');
  eq(cleanInfoText(unicodeText(concat([0xfe, 0xff], esc, [0x65, 0x6e], esc, rapport))), 'Rapport annuel', 'UTF-16BE en escape');
  eq(cleanInfoText(unicodeText(concat([0xff, 0xfe, 0x1b, 0x00, 0x6e, 0x65, 0x1b, 0x00], utf16('Hi', false)))), 'Hi', 'UTF-16LE escape');
  // Two stray escapes are not one: the text between them stays, each escape a space.
  eq(cleanInfoText('a\u001Blong title\u001Bb'), 'a long title b', 'stray escapes');
  // Kotlin's trim: a byte order mark at the start is no space, a no-break space is.
  eq(cleanInfoText('\uFEFFx\u00a0'), '\uFEFFx', 'Kotlin trim');

  // Cut at the limit, never between the two halves of an emoji.
  const emoji = '😀';
  eq(cutInfoText('a'.repeat(1999) + emoji), 'a'.repeat(1999), 'not between the halves of an emoji');
  eq(cutInfoText('a'.repeat(1998) + emoji + 'b'), 'a'.repeat(1998) + emoji, 'the emoji kept whole');
  eq(cutInfoText('short'), 'short', 'short text');
  eq(cutInfoText('abc', 2), 'ab', 'cut to 2');

  // Hindi, Japanese, an emoji and "é": UTF-16BE after FE FF, and read back the same.
  for (const text of ['हिन्दी रिपोर्ट', '年次報告書', 'Party 🎉', 'Café']) {
    const bytes = infoTextBytes(text);
    ok(bytes[0] === 0xfe && bytes[1] === 0xff, `${text}: FE FF`);
    eq(unicodeText(bytes), text, `${text}: read back`);
  }
  // Plain ASCII stays plain bytes, which unicodeText has nothing to say of.
  const plain = 'Q3 (draft) ~ #1';
  eq(Array.from(infoTextBytes(plain)), Array.from(latin1Bytes(plain)), 'ASCII as it is');
  eq(unicodeText(infoTextBytes(plain)), null, 'ASCII is not Unicode-marked');
  eq(unicodeText(new Uint8Array(0)), null, 'empty');
  // PDF 2.0's UTF-8 mark and a UTF-16LE mark are read.
  eq(unicodeText(concat([0xef, 0xbb, 0xbf], utf8('Café ü'))), 'Café ü', 'UTF-8 mark');
  eq(unicodeText(concat([0xff, 0xfe], utf16('日本語', false))), '日本語', 'UTF-16LE mark');
  // Half a surrogate pair is written as U+FFFD, as Java writes it.
  eq(unicodeText(infoTextBytes('a\uD800b')), 'a\uFFFDb', 'half a pair');

  // Keywords for dc:subject: split at commas and semicolons.
  eq(keywordList('a, b;; a ,c'), ['a', 'b', 'c'], 'keyword list');
  eq(keywordList(' , ;'), [], 'no keywords');
  console.log('ok InfoText');
}

// --- 2. PdfDates (DocumentInfoTest.pdfAndXmpDatesAreReadAsTheMomentsTheyName) -----------------
{
  // Neither India nor UTC, so a date read in the wrong zone shows: -03:00.
  const zone = -180;
  const at = (iso) => Date.parse(iso);
  const noon = at('2026-11-12T10:00:12Z');
  eq(parsePdfDate("D:20261112153012+05'30'", zone), noon, "+05'30'");
  eq(parsePdfDate('D:20261112153012+0530', zone), noon, '+0530');
  eq(parsePdfDate("D:20261112153012+05'30", zone), noon, "+05'30");
  eq(parsePdfDate("D:20261112153012-08'00'", zone), at('2026-11-12T23:30:12Z'), '-08');
  eq(parsePdfDate('D:20261112153012Z', zone), at('2026-11-12T15:30:12Z'), 'Z');
  eq(parsePdfDate("D:20261112153012Z00'00'", zone), at('2026-11-12T15:30:12Z'), "Z00'00'");
  // Without an offset: in the zone given.
  eq(parsePdfDate('D:20261112153012', zone), at('2026-11-12T18:30:12Z'), 'no offset');
  eq(parsePdfDate('D:2026', zone), at('2026-01-01T03:00:00Z'), 'the year alone');
  eq(parsePdfDate('20261112', zone), at('2026-11-12T03:00:00Z'), 'without D:');
  // An offset needs at least the hour before it.
  eq(parsePdfDate("D:2026111215+05'30'", zone), at('2026-11-12T09:30:00Z'), 'offset after the hour');
  // XMP's ISO 8601.
  eq(parsePdfDate('2026-11-12T15:30:12+05:30', zone), noon, 'ISO with offset');
  eq(parsePdfDate('2026-11-12T10:00Z', zone), at('2026-11-12T10:00:00Z'), 'ISO without seconds');
  eq(parsePdfDate('2026-11-12T15:30:12.25-03:00', zone), at('2026-11-12T18:30:12.250Z'), 'ISO fraction');
  eq(parsePdfDate('2026-11', zone), at('2026-11-01T03:00:00Z'), 'ISO month');
  eq(parsePdfDate(' 2026-11-12 ', zone), at('2026-11-12T03:00:00Z'), 'ISO day, spaces around');

  // Neither form, or no real date: null, and the form shows the text as the PDF has it.
  for (const text of [
    '', 'yesterday', 'D:', 'D:20261312', 'D:20261132', 'D:2026111225', 'D:20260230', 'D:0000',
    '2026-13', '2026-02-30', '2026-11-12T24:00Z', 'D:202611121', "D:20261112153012+05'30'x",
    "D:20261112153012+19'00'", "D:2026-08'00'", 'D:20261112Z', 'Thu Nov 12 15:30:12 2026', 'D:20261112153012' + '0'.repeat(60),
  ]) {
    eq(parsePdfDate(text, zone), null, `not a date: ${text}`);
  }
  // More: leap years, the offset's limit, years below 100, the device's own zone.
  ok(parsePdfDate('D:20240229', 0) === at('2024-02-29T00:00:00Z'), 'leap day');
  ok(parsePdfDate('D:20000229', 0) !== null && parsePdfDate('D:21000229', 0) === null && parsePdfDate('D:20230229', 0) === null, 'leap years');
  eq(parsePdfDate("D:20261112153012+18'00'", zone), at('2026-11-11T21:30:12Z'), '+18 is the limit');
  eq(parsePdfDate("D:20261112153012+18'01'", zone), null, 'past +18');
  eq(parsePdfDate('D:00500101000000Z', zone), Date.parse('0050-01-01T00:00:00Z'), 'year 50, not 1950');
  eq(parsePdfDate('D:20261112153012'), new Date(2026, 10, 12, 15, 30, 12).getTime(), 'the device zone');
  console.log('ok PdfDates');
}

// --- 3 to 5. XmpPacket (DocumentInfoTest's packets) -------------------------------------------

/** A packet as Acrobat and InDesign write one, padding included (DocumentInfoTest.ACROBAT). */
const ACROBAT = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 9.1-c001 79.675d0f7, 2023/06/11-19:21:16">
   <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description rdf:about=""
            xmlns:xmp="http://ns.adobe.com/xap/1.0/"
            xmlns:dc="http://purl.org/dc/elements/1.1/"
            xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
            xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
         <xmp:CreateDate>2026-11-12T15:30:12+05:30</xmp:CreateDate>
         <xmp:ModifyDate>2026-11-12T16:00:00+05:30</xmp:ModifyDate>
         <xmp:CreatorTool>Adobe InDesign 19.0 (Windows)</xmp:CreatorTool>
         <dc:format>application/pdf</dc:format>
         <dc:title>
            <rdf:Alt>
               <rdf:li xml:lang="fr-FR">Rapport annuel</rdf:li>
               <rdf:li xml:lang="x-default">Annual report</rdf:li>
            </rdf:Alt>
         </dc:title>
         <dc:creator>
            <rdf:Seq>
               <rdf:li>Asha Rao</rdf:li>
               <rdf:li>Jean Dupont</rdf:li>
            </rdf:Seq>
         </dc:creator>
         <dc:description>
            <rdf:Alt>
               <rdf:li xml:lang="x-default">Figures for 2026</rdf:li>
            </rdf:Alt>
         </dc:description>
         <dc:subject>
            <rdf:Bag>
               <rdf:li>finance</rdf:li>
               <rdf:li>report</rdf:li>
            </rdf:Bag>
         </dc:subject>
         <pdf:Producer>Adobe PDF Library 17.0</pdf:Producer>
         <pdfaid:part>2</pdfaid:part>
         <pdfaid:conformance>B</pdfaid:conformance>
      </rdf:Description>
   </rdf:RDF>
</x:xmpmeta>
<!-- padding -->
` + (' '.repeat(99) + '\n').repeat(20) + '<?xpacket end="w"?>';

const ACROBAT_INFO = {
  title: 'Annual report',
  author: 'Asha Rao, Jean Dupont',
  subject: 'Figures for 2026',
  keywords: 'finance, report',
  creatorTool: 'Adobe InDesign 19.0 (Windows)',
  producer: 'Adobe PDF Library 17.0',
  created: '2026-11-12T15:30:12+05:30',
  modified: '2026-11-12T16:00:00+05:30',
};

/** The part of `packet` from `start` to the end of `end`, as it is written there. */
const part = (packet, start, end) => packet.slice(packet.indexOf(start), packet.indexOf(end) + end.length);
const count = (text, re) => (text.match(re) ?? []).length;

{
  // anAcrobatStylePacketIsRead
  eq(readXmp(utf8(ACROBAT)), ACROBAT_INFO, 'Acrobat packet');
  eq(readXmp(concat([0xef, 0xbb, 0xbf], utf8(ACROBAT))), ACROBAT_INFO, 'with UTF-8 byte order mark');

  // attributeFormsAndOtherPrefixesForTheSameNamespacesAreRead
  const prefixed = `<?xpacket begin='' id='W5M0MpCehiHzreSzNTczkc9d'?>
<r:RDF xmlns:r='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>
 <r:Description r:about='uuid:6a1f' xmlns:p='http://ns.adobe.com/pdf/1.3/'
   xmlns:t='http://ns.adobe.com/xap/1.0/' xmlns:dc='http://example.com/not-dublin-core/'
   p:Keywords='contract; 2026' t:CreatorTool='Writer' p:Producer='LibreOffice 7.6' dc:title='Not the title'>
  <e:title xmlns:e='http://purl.org/dc/elements/1.1/'><r:Alt><r:li xml:lang='x-default'>  </r:li></r:Alt></e:title>
 </r:Description>
 <r:Description r:about='uuid:6a1f' xmlns:e='http://purl.org/dc/elements/1.1/'>
  <e:title><r:Alt><r:li xml:lang='de'>Mietvertrag</r:li><r:li xml:lang='x-default'>Lease</r:li></r:Alt></e:title>
  <e:subject><r:Bag><r:li>ignored</r:li></r:Bag></e:subject>
  <e:creator>Sam Lee</e:creator>
 </r:Description>
</r:RDF>
<?xpacket end='w'?>`;
  const p = readXmp(utf8(prefixed));
  eq(p.title, 'Lease', 'an empty title counts as none, the second description\'s is taken');
  eq(p.author, 'Sam Lee', 'author as text');
  eq(p.subject, null, 'no subject');
  eq(p.keywords, 'contract; 2026', 'pdf:Keywords before dc:subject');
  eq([p.creatorTool, p.producer, p.created, p.modified], ['Writer', 'LibreOffice 7.6', null, null], 'attributes read');

  // utf16PacketsEntitiesAndCdataAreRead
  const escaped = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"
  xmp:CreatorTool="Q&quot;R &apos;S&apos; &#x3C;T&#62;">
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Tom &amp; Jerry &lt;3 &#x263A; &#233; 年次報告書</rdf:li></rdf:Alt></dc:title>
<pdf:Producer><![CDATA[A <b> & B]]></pdf:Producer>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="r"?>`;
  const expected = {
    title: 'Tom & Jerry <3 ☺ é 年次報告書', author: null, subject: null, keywords: null,
    creatorTool: 'Q"R \'S\' <T>', producer: 'A <b> & B', created: null, modified: null,
  };
  eq(readXmp(utf8(escaped)), expected, 'entities and CDATA');
  eq(readXmp(concat([0xff, 0xfe], utf16(escaped, false))), expected, 'UTF-16LE with mark');
  eq(readXmp(concat([0xfe, 0xff], utf16(escaped, true))), expected, 'UTF-16BE with mark');
  eq(readXmp(utf16(escaped, true)), expected, 'UTF-16BE told by the first "<"');
  eq(readXmp(utf16(escaped, false)), expected, 'UTF-16LE told by the first "<"');
  console.log('ok XmpPacket.read');
}

{
  // changingTheTitleReplacesItAndLeavesTheRestAsItWas
  const packet = ACROBAT
    .replace('<dc:format>', '<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">© Asha Rao</rdf:li></rdf:Alt></dc:rights>\n<dc:format>')
    .replace('</rdf:RDF>', '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:title="Old title too"/>\n</rdf:RDF>');
  const out = text8(xmpWithTexts(utf8(packet), { title: 'New title' }));
  eq(readXmp(utf8(out)), { ...ACROBAT_INFO, title: 'New title' }, 'only the title changed');
  for (const old of ['Annual report', 'Rapport annuel', 'Old title too', 'dc:title=']) ok(!out.includes(old), `old title gone: ${old}`);
  eq(count(out, /<dc:title>/g), 1, 'one title');
  for (const kept of [
    part(packet, '<dc:creator>', '</dc:creator>'),
    part(packet, '<dc:rights>', '</dc:rights>'),
    part(packet, '<xmp:CreateDate>', '</xmp:CreateDate>'),
    '<pdfaid:part>2</pdfaid:part>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 9.1-c001 79.675d0f7, 2023/06/11-19:21:16">',
  ]) ok(out.includes(kept), `kept as written: ${kept.slice(0, 40)}`);
  ok(out.includes('<rdf:Description rdf:about="" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">\n' +
    '<dc:title><rdf:Alt><rdf:li xml:lang="x-default">New title</rdf:li></rdf:Alt></dc:title>\n' +
    '</rdf:Description>'), `the new description: ${out}`);
  ok(out.startsWith('<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta '), 'starts with the xpacket marker');
  ok(out.endsWith('</x:xmpmeta>\n<?xpacket end="w"?>'), 'ends with the xpacket marker');
  ok(!out.includes('padding'), 'no padding');

  // anEmptyTextRemovesAFieldAndKeywordsAreWrittenTwice
  const acrobat = utf8(ACROBAT);
  const removed = text8(xmpWithTexts(acrobat, { author: '' }));
  eq(readXmp(utf8(removed)).author, null, 'author emptied');
  ok(!removed.includes('dc:creator'), 'no dc:creator');
  eq(count(removed, /<rdf:Description/g), 1, 'nothing added');
  ok(removed.includes(part(ACROBAT, '<dc:title>', '</dc:title>')), 'title as it was');
  const keywords = text8(xmpWithTexts(acrobat, { keywords: 'tax, 2026; tax' }));
  ok(!keywords.includes('finance'), 'old keywords gone');
  ok(keywords.includes('<dc:subject><rdf:Bag><rdf:li>tax</rdf:li><rdf:li>2026</rdf:li></rdf:Bag></dc:subject>\n' +
    '<pdf:Keywords>tax, 2026; tax</pdf:Keywords>\n</rdf:Description>'), `keywords twice: ${keywords}`);
  eq(readXmp(utf8(keywords)).keywords, 'tax, 2026; tax', 'keywords read back as typed');
  const noList = text8(xmpWithTexts(acrobat, { keywords: ' ; ' }));
  ok(!noList.includes('dc:subject') && noList.includes('<pdf:Keywords> ; </pdf:Keywords>'), 'keywords that make no list');
  const texts = { title: 'Tom & Jerry <3> "quoted" \'single\'', author: '年次報告書 नमस्ते 😀', subject: 'a￾b\uD800c' };
  const written = xmpWithTexts(acrobat, texts);
  ok(text8(written).includes('Tom &amp; Jerry &lt;3&gt; "quoted" \'single\''), 'markup escaped');
  const read = readXmp(written);
  eq([read.title, read.author, read.subject], [texts.title, texts.author, 'abc'], 'read back as typed, what XML can\'t carry left out');

  // aFieldChangedOrEmptiedLosesItsOtherNamesToo (afdc6bf4): a packet as Acrobat Distiller 5 wrote
  // them, each text three times (pdf:, xap: and dc:), with `about` unprefixed, and image tools' names.
  const distiller = `<?xpacket begin='' id='W5M0MpCehiHzreSzNTczkc9d'?>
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
<rdf:Description about='' xmlns:photoshop='http://ns.adobe.com/photoshop/1.0/' xmlns:tiff='http://ns.adobe.com/tiff/1.0/' photoshop:Author='Jane Doe' tiff:Artist='Jane Doe'>
<photoshop:Caption>Layoffs in Q3</photoshop:Caption>
<photoshop:City>Pune</photoshop:City>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end='w'?>`;
  const dist = utf8(distiller);
  // Read: the standard property, else another name the text goes by (the subject and the keywords here).
  const distRead = readXmp(dist);
  eq([distRead.title, distRead.author, distRead.subject, distRead.keywords],
    ['Secret merger plan', 'Jane Doe', 'Layoffs in Q3', 'merger'], 'other names read where the standard one is missing');
  // The standard property wins over an alias that comes first in the packet.
  eq(readXmp(utf8(distiller.replace('<dc:title>Secret merger plan</dc:title>', '<dc:title>Standard title</dc:title>'))).title,
    'Standard title', 'the standard property first');
  // Emptied: the text is in the packet under no name at all.
  const gone = text8(xmpWithTexts(dist, { author: '', title: '', subject: '', keywords: '' }));
  for (const old of ['Jane Doe', 'Secret merger plan', 'Layoffs in Q3', 'merger', 'Author', 'Artist', 'Title', 'Caption', 'xap:Description', 'Keywords']) {
    ok(!gone.includes(old), `emptied: ${old} is gone`);
  }
  const goneRead = readXmp(utf8(gone));
  eq([goneRead.title, goneRead.author, goneRead.subject, goneRead.keywords], [null, null, null, null], 'nothing read after emptying');
  // What isn't one of the fields stays as it was written.
  for (const kept of [
    '<pdf:Producer>Acrobat Distiller 5.0.5 (Windows)</pdf:Producer>',
    '<xap:CreateDate>2003-05-06T10:11:12Z</xap:CreateDate>',
    '<photoshop:City>Pune</photoshop:City>',
  ]) ok(gone.includes(kept), `kept: ${kept}`);
  // Changed: the new text once, in the standard property, and the old one nowhere; the others untouched.
  const renamed = text8(xmpWithTexts(dist, { author: 'Anonymous' }));
  ok(!renamed.includes('Jane Doe'), 'the old author is gone');
  eq(count(renamed, /Anonymous/g), 1, 'the new author once');
  ok(renamed.includes('<dc:creator><rdf:Seq><rdf:li>Anonymous</rdf:li></rdf:Seq></dc:creator>'), 'in the standard property');
  ok(renamed.includes('<pdf:Title>Secret merger plan</pdf:Title>'), 'the title kept under its other name');
  const renamedRead = readXmp(utf8(renamed));
  eq([renamedRead.title, renamedRead.author, renamedRead.subject, renamedRead.keywords],
    ['Secret merger plan', 'Anonymous', 'Layoffs in Q3', 'merger'], 'read back');

  // otherPrefixesAboutValuesEntitiesAndUtf16AreKept
  const other = `<r:RDF xmlns:r='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>
 <r:Description r:about='uuid:6a1f' xmlns:p='http://ns.adobe.com/pdf/1.3/'
   xmlns:dc='http://example.com/not-dublin-core/' p:Keywords='contract; 2026' p:Producer='LibreOffice 7.6'
   dc:title='Not the title' dc:note='two&#xA;lines'>
  <e:title xmlns:e='http://purl.org/dc/elements/1.1/'><r:Alt><r:li xml:lang='x-default'>Lease</r:li></r:Alt></e:title>
 </r:Description>
 <r:Description r:about='uuid:6a1f' xmlns:e='http://purl.org/dc/elements/1.1/'>
  <e:subject><r:Bag><r:li>contract</r:li></r:Bag></e:subject>
  <e:creator>Sam Lee</e:creator>
 </r:Description>
</r:RDF>`;
  const rent = text8(xmpWithTexts(utf8(other), { title: 'Rent', keywords: 'rent' }));
  const r = readXmp(utf8(rent));
  eq([r.title, r.keywords, r.author, r.producer], ['Rent', 'rent', 'Sam Lee', 'LibreOffice 7.6'], 'other prefixes');
  for (const old of ['Lease', 'contract']) ok(!rent.includes(old), `gone: ${old}`);
  ok(rent.includes('dc:title="Not the title" dc:note="two&#xA;lines">'), `another namespace's dc:title stays, a line break in a value too: ${rent}`);
  eq(count(rent, /r(df)?:about="uuid:6a1f"/g), 3, 'rdf:about copied');
  const legacy = "<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'><rdf:Description about='uuid:4ea3' " +
    "xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:title>Old</dc:title></rdf:Description></rdf:RDF>";
  ok(text8(xmpWithTexts(utf8(legacy), { title: 'New' })).includes('<rdf:Description rdf:about="uuid:4ea3" xmlns:rdf='), 'an older packet\'s about');
  const plainEscaped = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"
  xmp:CreatorTool="Q&quot;R &apos;S&apos; &#x3C;T&#62;">
<dc:title>Old</dc:title>
<pdf:Producer><![CDATA[A <b> & B]]></pdf:Producer>
</rdf:Description></rdf:RDF></x:xmpmeta>`;
  for (const bytes of [utf8(plainEscaped), concat([0xff, 0xfe], utf16(plainEscaped, false))]) {
    const again = readXmp(xmpWithTexts(bytes, { title: 'New' }));
    eq([again.title, again.creatorTool, again.producer], ['New', 'Q"R \'S\' <T>', 'A <b> & B'], 'entities and CDATA kept');
  }
  console.log('ok XmpPacket.withTexts');
}

{
  // packetsTheStrictReaderRefusesGiveNull: withTexts refuses each packet read refuses.
  const read = (input, encode = utf8) => {
    const bytes = input instanceof Uint8Array ? input : encode(input);
    const info = readXmp(bytes);
    eq(info === null, xmpWithTexts(bytes, { title: 'New' }) === null, 'readXmp and xmpWithTexts agree');
    return info;
  };
  const base = ACROBAT;
  eq(read(base)?.title, 'Annual report', 'the base packet reads');
  const refused = (packet, what, encode) => eq(read(packet, encode), null, `refused: ${what}`);
  refused(base.replace('<x:xmpmeta', '<!DOCTYPE x [<!ENTITY e "boom">]>\n<x:xmpmeta'), 'DOCTYPE before the root');
  refused(base.replace('<dc:format>', '<!ENTITY e "boom"><dc:format>'), 'ENTITY inside');
  refused(base.replace('Annual report', 'Annual&nbsp;report'), 'entity XML lacks');
  refused(base.replace('Annual report', 'Annual & report'), 'entity with no end');
  refused(base.replace('Annual report', 'Annual&#1;report'), 'character XML doesn\'t allow');
  refused(base.replace('</dc:format>', '</dc:formats>'), 'tags that don\'t match');
  refused(base.replace('<dc:format>application/pdf</dc:format>', '<q:format>application/pdf</q:format>'), 'undeclared prefix');
  refused(base.replace('<dc:format>', '<dc:format q:kind="1">'), 'undeclared attribute prefix');
  refused(base.replace('<rdf:Description rdf:about=""', '<rdf:Description rdf:about="" rdf:about=""'), 'the same attribute twice');
  refused(`${base}\nmore text`, 'text after the root');
  refused(`${base}\n<x:xmpmeta xmlns:x="adobe:ns:meta/"/>`, 'a second root');
  // Elements 64 deep read; 65 deep don't (rdf:Description is the third level).
  const nested = (levels) => base.replace('<dc:format>', '<e>'.repeat(levels) + '</e>'.repeat(levels) + '<dc:format>');
  eq(read(nested(61))?.title, 'Annual report', '64 deep');
  refused(nested(62), '65 deep');
  // Over XMP_MAX_BYTES, made so by padding after the root.
  const padded = (size) => {
    const b = utf8(base);
    const out = new Uint8Array(size).fill(0x20);
    out.set(b);
    return out;
  };
  eq(read(padded(XMP_MAX_BYTES))?.title, 'Annual report', 'at the limit');
  refused(padded(XMP_MAX_BYTES + 1), 'over the limit');
  // No rdf:RDF, or one more than three levels below the root.
  refused(base.replaceAll('rdf:RDF', 'rdf:Rdf'), 'no rdf:RDF');
  const wrapped = (names) => base
    .replace('<x:xmpmeta ', names.map((n) => `<${n}>`).join('') + '<x:xmpmeta ')
    .replace('</x:xmpmeta>', '</x:xmpmeta>' + [...names].reverse().map((n) => `</${n}>`).join(''));
  ok(read(wrapped(['b', 'c'])) !== null, 'rdf:RDF three levels down');
  refused(wrapped(['a', 'b', 'c']), 'four levels down');
  // UTF-32, either way round, with or without a byte order mark; Latin-1 bytes where UTF-8 should be.
  refused(base, 'UTF-32BE', (s) => utf32(s, true));
  refused(base, 'UTF-32LE', (s) => utf32(s, false));
  refused(concat([0x00, 0x00, 0xfe, 0xff], utf32(base, true)), 'UTF-32BE with mark');
  refused(concat([0xff, 0xfe, 0x00, 0x00], utf32(base, false)), 'UTF-32LE with mark');
  refused(base.replace('Annual report', 'Café').replace('\uFEFF', ' '), 'Latin-1', latin1Bytes);
  // Cut off in a tag, in an attribute's value, in a comment, or with elements still open.
  refused(base.slice(0, base.indexOf('<dc:title') + 6), 'cut in a tag');
  refused(base.slice(0, base.indexOf('rdf:about="') + 11), 'cut in a value');
  refused(base.slice(0, base.indexOf('<!-- padding') + 8), 'cut in a comment');
  refused(base.slice(0, base.indexOf('</rdf:RDF>')), 'elements still open');
  refused(new Uint8Array(0), 'nothing');
  // More: half a surrogate pair in UTF-16, an odd byte, a name with two colons.
  refused(concat([0xfe, 0xff], utf16(base.replace('Annual report', 'Annual \uD800report'), true)), 'half a pair in UTF-16');
  refused(concat(utf16(base, false), [0x20]), 'an odd byte in UTF-16');
  refused(base.replace('<dc:format>application/pdf</dc:format>', '<dc:a:b>x</dc:a:b>'), 'two colons in a name');
  console.log('ok strict reader');
}

// --- The form's rules (DocumentInfoDeviceTest test 4, without Android's saved state) -----------
{
  // A line break typed or pasted is one space in the field, a Windows one and an empty line too.
  eq(infoTyped('Annual report\r\n2026'), 'Annual report 2026', 'Windows line break');
  eq(infoTyped('a\n\nb\rc\n'), 'a b c ', 'line breaks');
  eq(infoTyped('x'.repeat(2500)).length, 2000, 'cut to the field');

  const details = {
    fields: { title: 'SecretTitle', author: 'SecretAuthor Renée', subject: 'SecretSubject', keywords: 'SecretKeyword, report' },
    cut: [],
  };
  const form = new InfoForm();
  form.setText('title', 'typed before it was read');
  ok(!form.changed && form.hasUnsavedWork && form.change() === null, 'nothing to save before the info is read');
  form.loaded(details);
  eq(form.shown('title'), 'typed before it was read', 'what was typed before still differs');
  form.setText('title', 'SecretTitle');
  eq([form.shown('title'), form.shown('author')], ['SecretTitle', 'SecretAuthor Renée'], 'the PDF\'s info shows');
  ok(!form.changed && !form.hasUnsavedWork, 'nothing changed');
  form.setText('title', 'X');
  ok(form.changed && form.hasUnsavedWork, 'a typed title is a change');
  form.setText('title', ' SecretTitle\n');
  ok(!form.changed, 'the PDF\'s own title again is no change');
  form.setText('author', 'Someone');
  form.removeAll();
  eq(INFO_FIELDS.map((f) => form.shown(f)), ['', '', '', ''], 'Remove all info empties the fields');
  ok(form.changed && form.removingAll, 'Remove all info is a change');
  eq(form.change(), { texts: {}, removeAll: true }, 'what saving is to do');
  form.undoRemoveAll();
  ok(!form.removingAll, 'undone');
  eq([form.shown('author'), form.shown('title')], ['Someone', 'SecretTitle'], 'Undo brings back what was typed');
  // A title longer than the field takes, cut where a space follows: put back as it showed, no change.
  const long = new InfoForm();
  long.loaded({ ...details, fields: { ...details.fields, title: 'a'.repeat(1999) + ' ' }, cut: ['title'] });
  const cut = long.shown('title');
  long.setText('title', cut.slice(0, -2));
  ok(long.changed, 'a cut title shortened is a change');
  long.setText('title', cut);
  ok(!long.changed, 'a cut title put back is no change');
  form.removeAll();
  form.setText('title', 'New');
  form.setText('author', '');
  eq(form.change(), { texts: { title: 'New' }, removeAll: true }, 'typed after Remove all info');
  // "Made with": one name when both say the same.
  eq(madeWithApps('Word', 'word'), ['Word'], 'the same app');
  eq(madeWithApps('Writer', 'LibreOffice 7.6'), ['Writer', 'LibreOffice 7.6'], 'two apps');
  eq(madeWithApps(null, 'pdfTeX'), ['pdfTeX'], 'the producer alone');
  eq(madeWithApps(null, null), [], 'none');
  eq([defaultInfoName({ name: 'Report.pdf' }), defaultInfoName({ name: 'a.b.pdf' }), defaultInfoName({}), defaultInfoName({ name: 'x'.repeat(300) + '.pdf' }).length],
    ['Report_info', 'a.b_info', 'Usugami_info', 200], 'default names');
  console.log('ok form rules');
}

// --- PDFs to read and save ---------------------------------------------------------------------

/** The trailer /ID's two parts in the fixture. */
const ID_BYTES = Uint8Array.from({ length: 16 }, (_, i) => (i * 17 + 3) & 0xff);

/**
 * What the fixture says of its maker, in /Info, XMP, /PieceInfo (a page's and a form's), a layer and
 * the catalog's /SpiderInfo: none of it left after Remove all.
 */
const SECRETS = [
  'SecretTitle', 'SecretAuthor', 'SecretTool', 'SecretDept', 'SecretRights', 'SecretPageXmp', 'SecretImageXmp', 'SecretPiece',
  'SecretLayerTool', 'SecretFormPiece', 'SecretSpider',
];

/** The /LastModified of page 1, of the form drawn on it and of its picture, in the fixture. */
const PAGE_CHANGED = 'D:20260101000000Z';
const FORM_CHANGED = 'D:20260202000000Z';
const IMAGE_CHANGED = 'D:20260303000000Z';

/** The catalog's packet: a PDF/A-1 file's, with a title, an author and rights. */
const CATALOG_XMP = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">SecretXmpTitle</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq><rdf:li>SecretXmpAuthor</rdf:li></rdf:Seq></dc:creator>
   <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">SecretRights</rdf:li></rdf:Alt></dc:rights>
   <pdfaid:part>1</pdfaid:part>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

/** A small XMP packet whose description is `text`. */
const smallPacket = (text) => `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${text}</rdf:li></rdf:Alt></dc:description>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;

const N = (k) => PDFName.of(k);
const S = (s) => PDFString.of(s);

/** An XMP stream, not compressed, or with `filter` given and `data` its bytes; `extra`: more entries of its dictionary. */
function xmpStream(ctx, packet, { filter, data, parms, extra } = {}) {
  const dict = { Type: 'Metadata', Subtype: 'XML', ...extra };
  if (filter) dict.Filter = filter;
  if (parms) dict.DecodeParms = parms;
  return ctx.register(ctx.stream(data ?? utf8(packet), dict));
}

/**
 * zlib data of `megabytes` MB of zeros, about 1 KB a megabyte: one megabyte deflated and flushed so
 * that it stands alone, repeated, then the last block and the checksum.
 */
function zeroBomb(megabytes) {
  const block = deflateRawSync(new Uint8Array(1 << 20), { finishFlush: zlib.Z_FULL_FLUSH });
  const length = megabytes * (1 << 20);
  const adler = (((length % 65521) << 16) | 1) >>> 0;
  return concat([0x78, 0x9c], ...Array(megabytes).fill(block), [0x03, 0x00, adler >>> 24, (adler >>> 16) & 0xff, (adler >>> 8) & 0xff, adler & 0xff]);
}

/**
 * The app's infoPdf: two pages (A4, and Letter turned a quarter with a crop box smaller than the
 * page), a bookmark and a link to page 2, and info wherever a PDF keeps it:
 * - /Info: Title "SecretTitle", Author "SecretAuthor Renée" (PDFDocEncoding, in hex), Subject,
 *   Keywords, Creator "SecretTool", Producer, both dates, /Trapped /False and a key of its own
 * - the catalog's XMP packet, not compressed (CATALOG_XMP)
 * - an XMP packet on page 1 ("SecretPageXmp") and on a picture drawn there ("SecretImageXmp"), the
 *   picture with a /LastModified (which isn't a page's or a form's, so Remove all keeps it)
 * - page 1's /PieceInfo ("SecretPiece") and /LastModified
 * - a form XObject drawn on page 1 with its own /PieceInfo ("SecretFormPiece") and /LastModified
 * - a layer whose /Usage names the app that made it, "SecretLayerTool", in /CreatorInfo
 * - the catalog's /SpiderInfo ("SecretSpider", as a web capture keeps it)
 * - a trailer /ID of ID_BYTES twice; PDF version 1.7.
 */
async function infoPdf() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const ctx = doc.context;
  const first = doc.addPage([595.28, 841.89]);
  const second = doc.addPage([612, 792]);
  second.setRotation(degrees(90));
  second.setCropBox(50, 60, 500, 650);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  first.drawText('PAGE ONE', { x: 72, y: 700, size: 24, font });
  second.drawText('PAGE TWO', { x: 100, y: 400, size: 24, font });
  const red = new Uint8Array(4 * 4 * 3);
  for (let i = 0; i < red.length; i += 3) red[i] = 255;
  const picture = ctx.register(ctx.stream(red, {
    Type: 'XObject', Subtype: 'Image', Width: 4, Height: 4, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    Metadata: xmpStream(ctx, smallPacket('SecretImageXmp')), LastModified: S(IMAGE_CHANGED),
  }));
  first.node.setXObject(N('Im1'), picture);
  const form = ctx.register(ctx.stream('0 0 1 rg 0 0 10 10 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10], LastModified: S(FORM_CHANGED),
    PieceInfo: { UsugamiTest: { Private: S('SecretFormPiece'), LastModified: S(FORM_CHANGED) } },
  }));
  first.node.setXObject(N('Fm1'), form);
  first.node.addContentStream(ctx.register(ctx.stream('q 40 0 0 40 72 500 cm /Im1 Do Q q 1 0 0 1 300 500 cm /Fm1 Do Q')));
  first.node.set(N('Metadata'), xmpStream(ctx, smallPacket('SecretPageXmp')));
  first.node.set(N('PieceInfo'), ctx.obj({ UsugamiTest: { Private: S('SecretPiece'), LastModified: S(PAGE_CHANGED) } }));
  first.node.set(N('LastModified'), S(PAGE_CHANGED));
  doc.catalog.set(N('SpiderInfo'), ctx.obj({ V: 1, Note: S('SecretSpider') }));
  const outlines = ctx.nextRef();
  const item = ctx.nextRef();
  ctx.assign(item, ctx.obj({ Title: S('Chapter TWO'), Parent: outlines, Dest: [second.ref, 'Fit'] }));
  ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  doc.catalog.set(N('Outlines'), outlines);
  first.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, 600, 272, 620], Border: [0, 0, 0], Dest: [second.ref, 'Fit'] })));
  const layer = ctx.register(ctx.obj({ Type: 'OCG', Name: S('Artwork'), Usage: { CreatorInfo: { Creator: S('SecretLayerTool'), Subtype: 'Artwork' } } }));
  doc.catalog.set(N('OCProperties'), ctx.obj({ OCGs: [layer], D: { Order: [layer] } }));
  doc.catalog.set(N('Metadata'), xmpStream(ctx, CATALOG_XMP));
  ctx.trailerInfo.Info = ctx.register(ctx.obj({
    Title: S('SecretTitle'),
    Author: PDFHexString.of(hex(latin1Bytes('SecretAuthor Renée'))),
    Subject: S('SecretSubject'),
    Keywords: S('SecretKeyword, report'),
    Creator: S('SecretTool'),
    Producer: S('SecretProducer'),
    CreationDate: S("D:20261112153012+05'30'"),
    ModDate: S('D:20261113090000Z'),
    Trapped: 'False',
    Department: S('SecretDept'),
  }));
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(hex(ID_BYTES)), PDFHexString.of(hex(ID_BYTES))]);
  return doc.save(SAVE);
}

/** One page and an /Info with a title, an author in PDFDocEncoding (written in hex) and a producer. */
async function smallInfoPdf() {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const page = doc.addPage([300, 300]);
  page.drawText('SMALL', { x: 50, y: 150, size: 24, font: await doc.embedFont(StandardFonts.Helvetica) });
  const ctx = doc.context;
  ctx.trailerInfo.Info = ctx.register(ctx.obj({
    Title: S('SecretTitle'), Author: PDFHexString.of(hex(latin1Bytes('SecretAuthor Renée'))), Producer: S('SecretProducer'),
  }));
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(hex(ID_BYTES)), PDFHexString.of(hex(ID_BYTES))]);
  return doc.save(SAVE);
}

/**
 * A PDF written by hand (no PDF library's writer in between): one page and an /Info of `info`, the
 * text between << and >>, as Latin-1; `xmp`: the catalog's /Metadata stream, its dictionary's
 * entries and its bytes.
 */
function handPdf(info, { xmp } = {}) {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${xmp ? ' /Metadata 5 0 R' : ''} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
    `<< ${info} >>`,
  ].map(latin1Bytes);
  if (xmp) objects.push(concat(latin1Bytes(`<< /Type /Metadata /Subtype /XML ${xmp.dict} /Length ${xmp.data.length} >>\nstream\n`), xmp.data, latin1Bytes('\nendstream')));
  const parts = [latin1Bytes('%PDF-1.7\n')];
  let size = parts[0].length;
  const offsets = [];
  objects.forEach((o, i) => {
    offsets.push(size);
    const part = concat(latin1Bytes(`${i + 1} 0 obj\n`), o, latin1Bytes('\nendobj\n'));
    parts.push(part);
    size += part.length;
  });
  parts.push(latin1Bytes(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${size}\n%%EOF\n`));
  return concat(...parts);
}

/** pdf-lib saving a fixture as it is: no object streams, no page added, no form made, without pausing. */
const SAVE = { useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity };

/** `source` opened with pdf-lib, changed by `change` and saved (without object streams unless asked). */
async function changed(source, change, { objectStreams = false, password } = {}) {
  const doc = await PDFDocument.load(source, { updateMetadata: false, ...(password != null ? { password } : {}) });
  await change(doc, doc.context);
  return doc.save({ ...SAVE, useObjectStreams: objectStreams });
}

/**
 * Encrypts with pdf-lib (AES-256, user password "user"): only for fixtures whose strings don't
 * matter, as pdf-lib writes encrypted strings no reader can read; the others are made by qpdf (below).
 */
const lock = (doc) => doc.encrypt({ userPassword: 'user', ownerPassword: 'owner', algorithm: 'AES-256' });

/**
 * Signs `bytes` as far as the check goes: a signature field whose value has a /ByteRange over the
 * whole file but its /Contents, which holds a placeholder rather than a real signature (as the
 * app's test does). `perms` puts it in the catalog's /Perms (a certification) instead; `offBy` moves
 * the range's gap off /Contents; `short` ends the range that many bytes before the end of the file.
 */
async function signed(bytes, { perms = false, offBy = 0, short = 0 } = {}) {
  const out = await changed(bytes, (doc, ctx) => {
    const sig = ctx.register(ctx.obj({
      Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', Name: S('Test'),
      ByteRange: [0, 1111111111, 2222222222, 3333333333], Contents: PDFHexString.of('A7'.repeat(64)),
    }));
    if (perms) {
      doc.catalog.set(N('Perms'), ctx.obj({ DocMDP: sig }));
      return;
    }
    const page = doc.getPages()[0];
    const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: S('Signature1'), V: sig, Rect: [0, 0, 0, 0], F: 132, P: page.ref }));
    page.node.addAnnot(widget);
    doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget], SigFlags: 3 }));
  });
  const text = latin1(out);
  const gap = text.indexOf('<' + 'A7'.repeat(64));
  const after = text.indexOf('>', gap) + 1;
  let patched = text;
  for (const [placeholder, value] of [[1111111111, gap + offBy], [2222222222, after], [3333333333, out.length - after - short]]) {
    patched = patched.replace(String(placeholder), String(value).padEnd(10, ' '));
  }
  return latin1Bytes(patched);
}

/** The trailer /ID of `bytes` as it is in the file (read without decrypting), as hex. */
async function rawId(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const id = doc.context.lookup(doc.context.trailerInfo.ID);
  return id instanceof PDFArray ? id.asArray().map((v) => hex(v.asBytes())) : null;
}

/** What a saved PDF holds, read with pdf-lib: its /Info, /ID, catalog XMP, pages, link, bookmark. */
async function inspect(bytes, password) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ...(password != null ? { password } : {}) });
  const ctx = doc.context;
  const lookup = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const infoObj = lookup(ctx.trailerInfo.Info);
  const info = {};
  if (infoObj instanceof PDFDict) {
    for (const [k, v] of infoObj.entries()) {
      const value = lookup(v);
      info[k.decodeText()] = value instanceof PDFString || value instanceof PDFHexString
        ? { bytes: hex(value.asBytes()), text: unicodeText(value.asBytes()) ?? latin1(value.asBytes()) }
        : { name: value instanceof PDFName ? value.decodeText() : String(value) };
    }
  }
  const idObj = lookup(ctx.trailerInfo.ID);
  const id = idObj instanceof PDFArray ? idObj.asArray().map((v) => hex(lookup(v).asBytes())) : null;
  const meta = lookup(doc.catalog.get(N('Metadata')));
  let packet = null;
  if (meta instanceof PDFRawStream) packet = meta.dict.has(N('Filter')) ? decodePDFRawStream(meta).decode() : meta.contents;
  const pages = doc.getPages();
  const second = pages[1];
  const annots = pages[0] ? lookup(pages[0].node.get(N('Annots'))) : undefined;
  const link = annots instanceof PDFArray && annots.size() ? lookup(annots.get(0)) : undefined;
  const outlines = lookup(doc.catalog.get(N('Outlines')));
  const bookmark = outlines instanceof PDFDict ? lookup(outlines.get(N('First'))) : undefined;
  const destPage = (dict) => {
    const dest = dict ? lookup(dict.get(N('Dest'))) : undefined;
    const target = dest instanceof PDFArray ? dest.get(0) : undefined;
    return target instanceof PDFRef ? pages.findIndex((p) => p.ref === target) : -1;
  };
  /** Page 1's XObject `key`'s /LastModified, as text, or null. */
  const xobjectChanged = (key) => {
    const resources = pages[0] ? lookup(pages[0].node.get(N('Resources'))) : undefined;
    const xobjects = resources instanceof PDFDict ? lookup(resources.get(N('XObject'))) : undefined;
    const stream = xobjects instanceof PDFDict ? lookup(xobjects.get(N(key))) : undefined;
    const value = stream instanceof PDFStream ? lookup(stream.dict.get(N('LastModified'))) : undefined;
    return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : null;
  };
  return {
    doc,
    info: infoObj instanceof PDFDict ? info : null,
    id,
    metadata: meta instanceof PDFStream ? { filter: meta.dict.has(N('Filter')), packet } : meta === undefined ? null : 'not a stream',
    encrypted: !!ctx.trailerInfo.Encrypt || latin1(bytes).includes('/Encrypt'),
    pageCount: pages.length,
    rotation: second?.getRotation().angle,
    cropBox: second ? (() => { const b = second.getCropBox(); return [b.x, b.y, b.x + b.width, b.y + b.height]; })() : null,
    link: link instanceof PDFDict ? { subtype: lookup(link.get(N('Subtype')))?.decodeText(), page: destPage(link) } : null,
    bookmark: bookmark instanceof PDFDict ? { title: lookup(bookmark.get(N('Title'))).decodeText(), page: destPage(bookmark) } : null,
    pageOneLastModified: pages[0]?.node.has(N('LastModified')),
    formLastModified: xobjectChanged('Fm1'),
    imageLastModified: xobjectChanged('Im1'),
    header: latin1(bytes.subarray(0, 8)),
  };
}

function layoutKept(s, what) {
  eq(s.pageCount, 2, `${what}: two pages`);
  eq(s.rotation, 90, `${what}: page 2 turned`);
  eq(s.cropBox, [50, 60, 550, 710], `${what}: page 2's crop box`);
  eq(s.link, { subtype: 'Link', page: 1 }, `${what}: the link to page 2`);
  eq(s.bookmark, { title: 'Chapter TWO', page: 1 }, `${what}: the bookmark to page 2`);
}

/** The names of the /Metadata, /PieceInfo, /CreatorInfo and /SpiderInfo entries of every dictionary reachable from the trailer. */
function leftovers(doc) {
  const ctx = doc.context;
  const keys = ['Metadata', 'PieceInfo', 'CreatorInfo', 'SpiderInfo'];
  const found = [];
  const seen = new Set();
  const pending = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.ID];
  while (pending.length) {
    let item = pending.pop();
    if (item instanceof PDFRef) item = ctx.lookup(item);
    if (item instanceof PDFStream) item = item.dict;
    if (!(item instanceof PDFDict || item instanceof PDFArray) || seen.has(item)) continue;
    seen.add(item);
    if (item instanceof PDFDict) {
      for (const k of keys) if (item.has(N(k))) found.push(k);
      for (const [, v] of item.entries()) pending.push(v);
    } else {
      pending.push(...item.asArray());
    }
  }
  return found;
}

/** A random /ID as Document info makes it: two equal parts of 16 bytes. Returns a part. */
function randomId(s, what) {
  eq(s.id?.length, 2, `${what}: an /ID of two parts`);
  eq(s.id[0].length, 32, `${what}: of 16 bytes`);
  eq(s.id[0], s.id[1], `${what}: the same twice`);
  return s.id[0];
}

/** PDFs that are encrypted but leave their XMP in the clear (EncryptMetadata false), made by qpdf
 * (pikepdf 10): AES-128 (R4) with object streams and its trailer in a cross-reference stream, and
 * AES-256 (R6). Each has one page, an XMP packet whose dc:title is "PlainXmpTitle" and an /Info
 * with Subject "PlainSubject"; user password "user", owner "owner". */
const PLAIN_XMP_R4 = 'JVBERi0xLjYKJb/3ov4KMSAwIG9iago8PCAvTWV0YWRhdGEgNiAwIFIgL1BhZ2VzIDMgMCBSIC9UeXBlIC9DYXRhbG9nID4+CmVuZG9iagoyIDAgb2JqCjw8IC9UeXBlIC9PYmpTdG0gL0xlbmd0aCAxNjAgL0ZpbHRlciAvRmxhdGVEZWNvZGUgL04gMyAvRmlyc3QgMTUgPj4Kc3RyZWFtCnZt1su3kfUnTd0kYtTs+0NDbiZUgjuBHgo/bfEI08SxOrDzRI6pX82dfrdn7BGVnwImN0ZNBS0cEiAquGehn0fArcJWvk8ENun2KQaeDSYMfRY/rNoexVYHXiy6dWV1zYEXpetR2YiK363YUu/a3YFkRL+OqxcOcSGGARvwg2Jsnhq8Yzr4qeb8SI//KPmY7JQWx/B/FwYaYxFlW02Ho2YKZW5kc3RyZWFtCmVuZG9iago2IDAgb2JqCjw8IC9TdWJ0eXBlIC9YTUwgL1R5cGUgL01ldGFkYXRhIC9MZW5ndGggMzg5ID4+CnN0cmVhbQo8P3hwYWNrZXQgYmVnaW49Iu+7vyIgaWQ9Ilc1TTBNcENlaGlIenJlU3pOVGN6a2M5ZCI/Pgo8eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIj4KICA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPgo8cmRmOkRlc2NyaXB0aW9uIHhtbG5zOmRjPSJodHRwOi8vcHVybC5vcmcvZGMvZWxlbWVudHMvMS4xLyIgcmRmOmFib3V0PSIiPgo8ZGM6dGl0bGU+PHJkZjpBbHQ+PHJkZjpsaSB4bWw6bGFuZz0ieC1kZWZhdWx0Ij5QbGFpblhtcFRpdGxlPC9yZGY6bGk+PC9yZGY6QWx0PjwvZGM6dGl0bGU+CjwvcmRmOkRlc2NyaXB0aW9uPjwvcmRmOlJERj4KPC94OnhtcG1ldGE+Cgo8P3hwYWNrZXQgZW5kPSJ3Ij8+CgplbmRzdHJlYW0KZW5kb2JqCjcgMCBvYmoKPDwgL0xlbmd0aCAzMiAvRmlsdGVyIC9GbGF0ZURlY29kZSA+PgpzdHJlYW0KdnPNMiCwOBEUJg+PkdfMFuqRe5FGjR95kQB3a4/wwKEKZW5kc3RyZWFtCmVuZG9iago4IDAgb2JqCjw8IC9DRiA8PCAvU3RkQ0YgPDwgL0F1dGhFdmVudCAvRG9jT3BlbiAvQ0ZNIC9BRVNWMiAvTGVuZ3RoIDE2ID4+ID4+IC9FbmNyeXB0TWV0YWRhdGEgZmFsc2UgL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAxMjggL08gPDBiYTM4MzVmODhmOTAzODhlNzRlNTQ1ODQxMjVjZTE0MmJlMGRlMjRjNmIwZDM3NzQ2ZTA3NWI4OTE3NTY2NzE+IC9PRSA8PiAvUCAtMTAyOCAvUiA0IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGEyNGY1Mzc2MWUxMTg3N2E5ZjVlZjFjMmJiZGU2ODY4MDAyMTQ0Njk5MGI5ZTQxMTQwNzFhNGQ5MTA0OTg0YzE+IC9VRSA8PiAvViA0ID4+CmVuZG9iago5IDAgb2JqCjw8IC9UeXBlIC9YUmVmIC9MZW5ndGggNDQgL0ZpbHRlciAvRmxhdGVEZWNvZGUgL0RlY29kZVBhcm1zIDw8IC9Db2x1bW5zIDQgL1ByZWRpY3RvciAxMiA+PiAvVyBbIDEgMiAxIF0gL0luZm8gNSAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgMTAgL0lEIFs8MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+PDMxNDE1OTI2NTM1ODk3OTMyMzg0NjI2NDMzODMyNzk1Pl0gL0VuY3J5cHQgOCAwIFIgPj4Kc3RyZWFtCnicY2IAAiZGBn4GJgYGRxBrE4jFwAgh/jMG/2NiYLoGEksHEozBDABa7gT/CmVuZHN0cmVhbQplbmRvYmoKc3RhcnR4cmVmCjEyNTMKJSVFT0YK';
const PLAIN_XMP_R6 = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvTWV0YWRhdGEgMyAwIFIgL1BhZ2VzIDQgMCBSIC9UeXBlIC9DYXRhbG9nID4+CmVuZG9iagoyIDAgb2JqCjw8IC9TdWJqZWN0IDxjY2E1ZTNjMDgzM2U5OGJmYWExYTlhZTMwOWZmODBlYjRmZjUyMjBiNTJjOTI0YTIxZTE2ZTM0YTFiMzkzOGJlPiA+PgplbmRvYmoKMyAwIG9iago8PCAvU3VidHlwZSAvWE1MIC9UeXBlIC9NZXRhZGF0YSAvTGVuZ3RoIDM4OSA+PgpzdHJlYW0KPD94cGFja2V0IGJlZ2luPSLvu78iIGlkPSJXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQiPz4KPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyI+CiAgPHJkZjpSREYgeG1sbnM6cmRmPSJodHRwOi8vd3d3LnczLm9yZy8xOTk5LzAyLzIyLXJkZi1zeW50YXgtbnMjIj4KPHJkZjpEZXNjcmlwdGlvbiB4bWxuczpkYz0iaHR0cDovL3B1cmwub3JnL2RjL2VsZW1lbnRzLzEuMS8iIHJkZjphYm91dD0iIj4KPGRjOnRpdGxlPjxyZGY6QWx0PjxyZGY6bGkgeG1sOmxhbmc9IngtZGVmYXVsdCI+UGxhaW5YbXBUaXRsZTwvcmRmOmxpPjwvcmRmOkFsdD48L2RjOnRpdGxlPgo8L3JkZjpEZXNjcmlwdGlvbj48L3JkZjpSREY+CjwveDp4bXBtZXRhPgoKPD94cGFja2V0IGVuZD0idyI/PgoKZW5kc3RyZWFtCmVuZG9iago0IDAgb2JqCjw8IC9Db3VudCAxIC9LaWRzIFsgNSAwIFIgXSAvVHlwZSAvUGFnZXMgPj4KZW5kb2JqCjUgMCBvYmoKPDwgL0NvbnRlbnRzIDYgMCBSIC9NZWRpYUJveCBbIDAgMCAyMDAgMjAwIF0gL1BhcmVudCA0IDAgUiAvUmVzb3VyY2VzIDw8ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago2IDAgb2JqCjw8IC9MZW5ndGggMzIgL0ZpbHRlciAvRmxhdGVEZWNvZGUgPj4Kc3RyZWFtCgq3UojMikw0PocloTNTKkmKNjLkS3ZgiTReT1+5xyoaCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvQ0YgPDwgL1N0ZENGIDw8IC9BdXRoRXZlbnQgL0RvY09wZW4gL0NGTSAvQUVTVjMgL0xlbmd0aCAzMiA+PiA+PiAvRW5jcnlwdE1ldGFkYXRhIGZhbHNlIC9GaWx0ZXIgL1N0YW5kYXJkIC9MZW5ndGggMjU2IC9PIDxlZTdjNzA0NjdlY2QxNTZjZjgxMDM2ZjFmN2IzM2MyMDNjOTNiMGZlMzQzZTg4ODRkODA3NDU0MTYwMjcxN2UzNDM0MjI2NDEzZDIxY2IzZDk3NmY3NzkwZTliMTcxYTc+IC9PRSA8OTY1YjdhOWE1NTVmZGNhMGQ1NDdmYTZmMzQzM2RmZWZhZjJjOGUwM2E4ZWZmMjEyMzUzZWUwNzhkZjZhOGM0Yz4gL1AgLTEwMjggL1Blcm1zIDw2OGEzYTdlOGM0ZTVjODUyYTYxZWFkMjIxODk3MWI5Mj4gL1IgNiAvU3RtRiAvU3RkQ0YgL1N0ckYgL1N0ZENGIC9VIDw2YWE3YzE4MTE4NTkzMzY4ZjY2NmM3NTg5MDk4Njk4MjY4MDRhNDY2MDBkMTM3MjVhNDQ3MWUwMzZmZDU3ZjU0OThiZTJkNDg2ZjdkNGU0NThjOGQyZmZjMGY2ZTg1N2Y+IC9VRSA8OWE3NjU1MGE2M2Y0YTBlYWFkNzU4YmI3NjVkYTdkYWMyYTkxMjdlZGFmMTk0OGMzMzEwZmU2MWE5NGYzOTRmMT4gL1YgNSA+PgplbmRvYmoKeHJlZgowIDgKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAwIG4gCjAwMDAwMDAxNDYgMDAwMDAgbiAKMDAwMDAwMDI0MyAwMDAwMCBuIAowMDAwMDAwNzEzIDAwMDAwIG4gCjAwMDAwMDA3NzIgMDAwMDAgbiAKMDAwMDAwMDg3OCAwMDAwMCBuIAowMDAwMDAwOTgxIDAwMDAwIG4gCnRyYWlsZXIgPDwgL0luZm8gMiAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgOCAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA3IDAgUiA+PgpzdGFydHhyZWYKMTU1NAolJUVPRgo=';

/**
 * The fixtures above encrypted by qpdf (pikepdf 10), user password "user" and owner password "owner":
 * pdf-lib's own encryption writes strings that no reader, qpdf included, can read back. LOCKED is
 * infoPdf() in AES-256 (R6); the SMALL ones are smallInfoPdf() in RC4-128 (R3), in AES-128 (R4) with
 * object streams and its trailer in a cross-reference stream, and in AES-256 with only an owner
 * password (no user password: it opens without asking).
 */
const LOCKED = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvTWV0YWRhdGEgMyAwIFIgL09DUHJvcGVydGllcyA8PCAvRCA8PCAvT3JkZXIgWyA0IDAgUiBdID4+IC9PQ0dzIFsgNCAwIFIgXSA+PiAvT3V0bGluZXMgNSAwIFIgL1BhZ2VzIDYgMCBSIC9UeXBlIC9DYXRhbG9nID4+CmVuZG9iagoyIDAgb2JqCjw8IC9BdXRob3IgPDI4YmM5NDJmYTY2YjY3MjcyNjE4MDUzZTg4MDU0MzY3ODg4NWJiZTVjYjdmODc3M2U3MTllODVmN2Y5ZmEwYzZkNTExOTBhMjU4Yzg2N2Q2MzhiOTQxYTFjNTc2YjBjNj4gL0NyZWF0aW9uRGF0ZSA8ODVjZDU4NTMzYWVhZmM3MjJlYTQ4MmE4YzJkMzM5ZWI4ZmJlOTAyMjA5NzljNWYzNDVkOTg0YTBmMjNhYWM2NzE0MTljYTI0Y2UzNWVhY2M1OWQwNjZkNDk3YjhiNmJiPiAvQ3JlYXRvciA8Mzc0NzVkNTVkNzY3ZTU3OWY3NDFlOGRmODQwZTQ4MGM5Yjg2MzkzY2ZiZTVjOGUyZDRhOGNjMDJiNTliOGZiMz4gL0RlcGFydG1lbnQgPDI4NzU2OTAzOWFmNGNjOTA3OWZkNTRjZWNiMDBlOTI5OWI1NDIzZTVkYjYyODdlZDA5ZDc3ZjI1NDlhMWIxNzU+IC9LZXl3b3JkcyA8ZTdkOGI2NDgyYjY3MmYxZWY2ZDk3NWUwM2IzMmZlN2M5YTBhNzVmZmRhYWI5Njc0YTZjNzliNDYxZWFkNjdlMTU4YTdlOGZkNzUyODM5YjY2NmFiOWIzMmQ4YjZjODlkPiAvTW9kRGF0ZSA8ZDRiMTdhNzgxNjRiM2E4ZjdkZjVjYzAxNDI3ZTA1MWYzZmJiOTBjNTMxZWI0MjE5YmYzYTRhZmE2NzMxMDNjYjUxN2E5OTFkMzA4ODVmYjhiNTRmYmEwZDEwNTAyMmY3PiAvUHJvZHVjZXIgPDI2MDdhMzY3ZDBlZDg2YzU4NjUwMzgxNzcwOTQ4MDMzMTdiMjQwNzhkMDJmNDcyMjgzMTYxOTY2YTJjYzc0YWQ+IC9TdWJqZWN0IDwyMmQwOTEzOWRjNzdjMWI2MzdlZTc1NTIyMGY4ODljNzZlMGRkOWFlMjcxZGUxNmJhZGYyNjRjNmZmOTdhM2Y2PiAvVGl0bGUgPDU0Y2M5NmYzOGExODFlMzU5Njg1Y2Q2NzdkODVkZTNkNzAwZTU4ZTdkMzg4NzlhYjBlNTFkYWZiZmVjYmRiNWQ+IC9UcmFwcGVkIC9GYWxzZSA+PgplbmRvYmoKMyAwIG9iago8PCAvU3VidHlwZSAvWE1MIC9UeXBlIC9NZXRhZGF0YSAvTGVuZ3RoIDM4NCAvRmlsdGVyIC9GbGF0ZURlY29kZSA+PgpzdHJlYW0Ku9Rc7zkIx0KYtb6rroyLIVuH86f0wPFbi49FrB9B4HlTjCxUpQJ4qFvpjbnGzhpPaTrL6ggrIbOOUxIHUWypAV8amtMq8kWKtYDfObhXEZg50MpAOgYp8VObhPcCbeXN83m5/YUKdT5S4QXypk4FSEIOD+zY8+mjN4IvmwNtbLAjcx6BIwEkKn+duMm8mSTm5y4evlVafISz0Rk0wuIIBLzoGYvtG58rDg5uLDraFDS9h3XGANF/ZNJqJO7pjBQmB3oskzQFVz+UPgkXFyrAFN7d6cITt5a998F0+7/+Q2wr//DGn8MUtadIRJlo5fg9nWY1tVhcJg66bKikfG4lCzFXCvKx6ipHU15lWUH18amypcwSiMiX5uTQ89XNLALtvLiOWkxT/vQtiXAqcYbNI5hyyyoA+rR5OvKzwX1IQA3iujr05z2y/7v0JSKg1q5RxSGT/JrBikMzXbkeyIT9ZpKvhQrHpMmUiEp/ymaToumJe5q+kpsThHCaSSnAziESCmVuZHN0cmVhbQplbmRvYmoKNCAwIG9iago8PCAvTmFtZSA8ZTUwMzEyNDViOTRmMjkwNWZlMTQwOTU3ZjNhZTJhMjU1NGNmODg0Nzk1ZmM1MjZiZmMyODVmZWYzNDMwY2Y4ZT4gL1R5cGUgL09DRyAvVXNhZ2UgPDwgL0NyZWF0b3JJbmZvIDw8IC9DcmVhdG9yIDwwM2Q3ODk4MGRjMjlkYTdkZGY3NjIwZTU0Mzg4ZjU3N2E0MDZkNGI5N2M3Zjk0MzY0ZTc4ZGZjMzAzMmVjYWU5PiAvU3VidHlwZSAvQXJ0d29yayA+PiA+PiA+PgplbmRvYmoKNSAwIG9iago8PCAvQ291bnQgMSAvRmlyc3QgNyAwIFIgL0xhc3QgNyAwIFIgL1R5cGUgL091dGxpbmVzID4+CmVuZG9iago2IDAgb2JqCjw8IC9Db3VudCAyIC9LaWRzIFsgOCAwIFIgOSAwIFIgXSAvVHlwZSAvUGFnZXMgPj4KZW5kb2JqCjcgMCBvYmoKPDwgL0Rlc3QgWyA5IDAgUiAvRml0IF0gL1BhcmVudCA1IDAgUiAvVGl0bGUgPGM3MWMwMWZhODQwNjgyNDMwM2FhZTgzZjA1MDAxOWZkMmNlZWRiYTYwOGRhNzg2Mzc0OTU1NTI1MmE2ODBiYzM+ID4+CmVuZG9iago4IDAgb2JqCjw8IC9Bbm5vdHMgWyAxMCAwIFIgXSAvQ29udGVudHMgWyAxMSAwIFIgMTIgMCBSIF0gL0xhc3RNb2RpZmllZCA8OWVkNjYyZTVkNDkxOGY3NzBhOWNkZjhhMzBkOTdhZTIwYTBiM2Y3NmQ3N2FjMDIxNjgwYWUxMjMzMzNiNGU3ZDgzMmRhNDc0MzNiM2I5OTc3ZGRlZWRlYWU2OTIxNTZiPiAvTWVkaWFCb3ggWyAwIDAgNTk1LjI4IDg0MS44OSBdIC9NZXRhZGF0YSAxMyAwIFIgL1BhcmVudCA2IDAgUiAvUGllY2VJbmZvIDw8IC9Vc3VnYW1pVGVzdCA8PCAvTGFzdE1vZGlmaWVkIDxjNDk0OWE4OGJkOGJjZDI2MTY1ODBiOTdkYWM1OGZmYTg2NDE3YWFiMmU0YzkxZGI4NGRiNDllODFkNjAxOWFkNzZiNGQ2YjdhMGU5ZGFiMWY4NjkwOGQyMzE5NWE1ZWU+IC9Qcml2YXRlIDw0MTAzNWNjOTg1YjM3NDEwYjBjMGUyNTE0YWI4YWNmOGQ3NDQ3MThlNTU4ZmY0YTZiYzBjMDFlZTUzMDZhYTQ2PiA+PiA+PiAvUmVzb3VyY2VzIDw8IC9FeHRHU3RhdGUgPDwgPj4gL0ZvbnQgPDwgL0hlbHZldGljYS03MDk4NDgwNzg5IDE0IDAgUiA+PiAvWE9iamVjdCA8PCAvSW0xIDE1IDAgUiA+PiA+PiAvVHlwZSAvUGFnZSA+PgplbmRvYmoKOSAwIG9iago8PCAvQW5ub3RzIFsgXSAvQ29udGVudHMgWyAxNiAwIFIgXSAvQ3JvcEJveCBbIDUwIDYwIDU1MCA3MTAgXSAvTWVkaWFCb3ggWyAwIDAgNjEyIDc5MiBdIC9QYXJlbnQgNiAwIFIgL1Jlc291cmNlcyA8PCAvRXh0R1N0YXRlIDw8ID4+IC9Gb250IDw8IC9IZWx2ZXRpY2EtOTc0MjY4MjU2OCAxNCAwIFIgPj4gL1hPYmplY3QgPDwgPj4gPj4gL1JvdGF0ZSA5MCAvVHlwZSAvUGFnZSA+PgplbmRvYmoKMTAgMCBvYmoKPDwgL0JvcmRlciBbIDAgMCAwIF0gL0Rlc3QgWyA5IDAgUiAvRml0IF0gL1JlY3QgWyA3MiA2MDAgMjcyIDYyMCBdIC9TdWJ0eXBlIC9MaW5rIC9UeXBlIC9Bbm5vdCA+PgplbmRvYmoKMTEgMCBvYmoKPDwgL0ZpbHRlciAvRmxhdGVEZWNvZGUgL0xlbmd0aCAxMjggPj4Kc3RyZWFtCqW5VPcKyGXDwvPon9Qr1kVQXyTot96uXeRUXuBtb5Aj1xcICJzAsywxogMRJUl7Bq4Bpc2pZL4jrcv3hTZguoO05Z8h+AOGYnBkd955jG6Ga575aw/HYWHUhZOjIMP2CXDxaAc3RHAfuXigGMqzZKiE3zxmGHEQgeqO26STRUzmCmVuZHN0cmVhbQplbmRvYmoKMTIgMCBvYmoKPDwgL0xlbmd0aCA2NCAvRmlsdGVyIC9GbGF0ZURlY29kZSA+PgpzdHJlYW0KUJxXqZGm8+s7WHVRyfGzQIaA0ua4/IhV4JCg3XBcl9Mk86NAvbbMszzX3C4NlqcJcLaj3jndTRaTKhfFkwqe6wplbmRzdHJlYW0KZW5kb2JqCjEzIDAgb2JqCjw8IC9TdWJ0eXBlIC9YTUwgL1R5cGUgL01ldGFkYXRhIC9MZW5ndGggMjg4IC9GaWx0ZXIgL0ZsYXRlRGVjb2RlID4+CnN0cmVhbQpRWvXYNnWo0NP6oX58sB1EiQX1MehJhPcnewUAE3t+Hi0RfEEvGvvhu5Fmhcmk7F5t5tPvvxA9MV+CHPdPrY07ZGG8TqIP+LBX9eJb6IvRuHGt1QAId1VA1vugcaRpiigDQXa3JPw5CRLhQrfqcu83/jUQugQlm9rhjS/evau5LdzN9vADoDS4x1rymhpgzSnPAAbKzQ05Uw3mPRTdY0fphlqBimPx8OjH5Cu9lmSiLoFFQ3WiKohNPui6XmV8J8K9wNJHEE5bOQebLH+o0k+wo2wpZXFQh0TQka2g1GJ34RdecQOI2t31qx2YfucDDRkwR7jXLTbKHZlhubud6BOxrbuXKvbizFW5+B4f4iSI5jWirnT5Qu7iplllxtxFFxoKZW5kc3RyZWFtCmVuZG9iagoxNCAwIG9iago8PCAvQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQgPj4KZW5kb2JqCjE1IDAgb2JqCjw8IC9CaXRzUGVyQ29tcG9uZW50IDggL0NvbG9yU3BhY2UgL0RldmljZVJHQiAvSGVpZ2h0IDQgL01ldGFkYXRhIDE3IDAgUiAvU3VidHlwZSAvSW1hZ2UgL1R5cGUgL1hPYmplY3QgL1dpZHRoIDQgL0xlbmd0aCAzMiAvRmlsdGVyIC9GbGF0ZURlY29kZSA+PgpzdHJlYW0K/4ejvsKz1bAhLG5mIsInsZVPgUfddzpHUofE/cAVJRsKZW5kc3RyZWFtCmVuZG9iagoxNiAwIG9iago8PCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTGVuZ3RoIDExMiA+PgpzdHJlYW0KppPvFDCy0bhJExsGxhMSs90cU09IDuWNUx9t5/kfLQePpNAw2wQNkt80chIeNrrjw0dfz9zxYmWy0ialPAF64vMY6UvdgjJ2VzEn4aFxoeoXWr8aedAeNTIzInAi+Cq8Gz2BJF1E/k1eZpintBLblQplbmRzdHJlYW0KZW5kb2JqCjE3IDAgb2JqCjw8IC9TdWJ0eXBlIC9YTUwgL1R5cGUgL01ldGFkYXRhIC9MZW5ndGggMjg4IC9GaWx0ZXIgL0ZsYXRlRGVjb2RlID4+CnN0cmVhbQpp6A4uqitqMbPFoT8UTSmFqPDWz7y1CT8fyE5Sd5/RWO4IwRwdnfR2LINgRqSb4xh6aCHdMUuDYINWW/XN0wyEZaXBLssThv5flCUmy1sbsZAIuMbY7YW5uaZ2MQJJzJYX2+Hy+Yi0xKtw6VP+SKXG2ifaYexyqNWEZxP9vsykSnEDwy5Mtni6GTvvXpieqEwrnaFg1EM2TRq2VMIEtWPslkLpoVg07CgOK7vryZu9Mq/rALRAd54wD96QRtTplLvxx+N/k377bqCIwImEyp3hXsaJ5bYveoHU4BtiB5TEIMkRZEpwFYVDUf2X3ygkkww0Gy2URH+tb6YFoclK0ur5WoCWThiBpQVt7ESmblg0WchzawqlTWxcCppNvmnRyaAKZW5kc3RyZWFtCmVuZG9iagoxOCAwIG9iago8PCAvQ0YgPDwgL1N0ZENGIDw8IC9BdXRoRXZlbnQgL0RvY09wZW4gL0NGTSAvQUVTVjMgL0xlbmd0aCAzMiA+PiA+PiAvRmlsdGVyIC9TdGFuZGFyZCAvTGVuZ3RoIDI1NiAvTyA8YzJiZjk0MWM3MjNkMTZjYTA0NjhhZDU3NGUzZDZhODkzNTYxNWQzMjE3ZjgyYWQ5N2E5ZjM5ZjlkZTkxMTcyNmExZWY3YWY0ODM2NTI2ZDM2NTcxMGEyOGI3ZTIwMTIwPiAvT0UgPDdlNjQzYjNkNGU2YTcxNzQyNTgyNTUzM2YxMjhjNTU4NTM0N2FiOGJjY2RmMjkyMTYyN2MwOTEzZjE0OTljZjI+IC9QIC0xMDI4IC9QZXJtcyA8NzMzYzliZjExZmM3OTlkNTU5YzI0YzZiMTkyZTgxZWU+IC9SIDYgL1N0bUYgL1N0ZENGIC9TdHJGIC9TdGRDRiAvVSA8ZGE4YTllZTIzN2FiN2RlYWEzZDg0NDMyYmVkOWNlZTdhZDA1N2U4NmEyNDZiMGI3ZGJmODMwMWUxY2JhNjlhYmUyYzJkMjY1YzAwZDA5ZDc4MzQ4MThiZGQ2Y2U1MTYxPiAvVUUgPDM1YjczOWJiOTJlOWI1ZTIwOTk3ODhmZTRmZmQ2ZjBkOTNjNzc2MTQ5Nzc2MzJlMmNjMjI5ZDZkNmE0YjllNGI+IC9WIDUgPj4KZW5kb2JqCnhyZWYKMCAxOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDIyNCAwMDAwMCBuIAowMDAwMDAxMDgwIDAwMDAwIG4gCjAwMDAwMDE1NjYgMDAwMDAgbiAKMDAwMDAwMTc5NyAwMDAwMCBuIAowMDAwMDAxODY4IDAwMDAwIG4gCjAwMDAwMDE5MzMgMDAwMDAgbiAKMDAwMDAwMjA2MyAwMDAwMCBuIAowMDAwMDAyNjQ2IDAwMDAwIG4gCjAwMDAwMDI4ODAgMDAwMDAgbiAKMDAwMDAwMjk5NCAwMDAwMCBuIAowMDAwMDAzMTk1IDAwMDAwIG4gCjAwMDAwMDMzMzEgMDAwMDAgbiAKMDAwMDAwMzcyMiAwMDAwMCBuIAowMDAwMDAzODIwIDAwMDAwIG4gCjAwMDAwMDQwMzQgMDAwMDAgbiAKMDAwMDAwNDIxOSAwMDAwMCBuIAowMDAwMDA0NjEwIDAwMDAwIG4gCnRyYWlsZXIgPDwgL0luZm8gMiAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgMTkgL0lEIFs8MDMxNDI1MzY0NzU4Njk3YThiOWNhZGJlY2ZlMGYxMDI+PDMxNDE1OTI2NTM1ODk3OTMyMzg0NjI2NDMzODMyNzk1Pl0gL0VuY3J5cHQgMTggMCBSID4+CnN0YXJ0eHJlZgo1MTYxCiUlRU9GCg==';
const SMALL_RC4 = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0F1dGhvciA8MjNiOTgzMTZiNjgxYTM4ZWQyMzI0N2QzNjk1NjU2YzFlYzc4PiAvUHJvZHVjZXIgPDIzYjk4MzE2YjY4MWIyODljOTNlNWRjMjJjNzY+IC9UaXRsZSA8MjNiOTgzMTZiNjgxYjY5MmQyMzY0ZD4gPj4KZW5kb2JqCjMgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyA0IDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKNCAwIG9iago8PCAvQW5ub3RzIFsgXSAvQ29udGVudHMgWyA1IDAgUiBdIC9NZWRpYUJveCBbIDAgMCAzMDAgMzAwIF0gL1BhcmVudCAzIDAgUiAvUmVzb3VyY2VzIDw8IC9FeHRHU3RhdGUgPDwgPj4gL0ZvbnQgPDwgL0hlbHZldGljYS03MDk4NDgwNzg5IDYgMCBSID4+IC9YT2JqZWN0IDw8ID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago1IDAgb2JqCjw8IC9GaWx0ZXIgL0ZsYXRlRGVjb2RlIC9MZW5ndGggODcgPj4Kc3RyZWFtCkVmEvV4Lnp0NsQ+1gNGw/QPDJptJ8nsZxWTMvA9PmVGe/mxYsnGFpSv3eS3KSTwuZNn0yQT/LAbxFzVDbbkufHAZS5h2tUxaykbjIGxdZwMrXbCp6gStAplbmRzdHJlYW0KZW5kb2JqCjYgMCBvYmoKPDwgL0Jhc2VGb250IC9IZWx2ZXRpY2EgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250ID4+CmVuZG9iago3IDAgb2JqCjw8IC9GaWx0ZXIgL1N0YW5kYXJkIC9MZW5ndGggMTI4IC9PIDwwYmEzODM1Zjg4ZjkwMzg4ZTc0ZTU0NTg0MTI1Y2UxNDJiZTBkZTI0YzZiMGQzNzc0NmUwNzViODkxNzU2NjcxPiAvUCAtMTAyOCAvUiAzIC9VIDxlYTZlMTE2ZmViM2YxMTE5M2Q1ZGNmMWVhZWY1ODkzMjAwMjE0NDY5OTBiOWU0MTE0MDcxYTRkOTEwNDk4NGMxPiAvViAyID4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA2NCAwMDAwMCBuIAowMDAwMDAwMjA1IDAwMDAwIG4gCjAwMDAwMDAyNjQgMDAwMDAgbiAKMDAwMDAwMDQ1OCAwMDAwMCBuIAowMDAwMDAwNjE2IDAwMDAwIG4gCjAwMDAwMDA3MTMgMDAwMDAgbiAKdHJhaWxlciA8PCAvSW5mbyAyIDAgUiAvUm9vdCAxIDAgUiAvU2l6ZSA4IC9JRCBbPDAzMTQyNTM2NDc1ODY5N2E4YjljYWRiZWNmZTBmMTAyPjwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT5dIC9FbmNyeXB0IDcgMCBSID4+CnN0YXJ0eHJlZgo5MjMKJSVFT0YK';
const SMALL_AES128 = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL09ialN0bSAvTGVuZ3RoIDI4OCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTiA0IC9GaXJzdCAyMSA+PgpzdHJlYW0KCF7mX/ZULZXZVk/62Bl2EwZkby0EI7Ak+ZQ/wvFsPEx6R+whjwd2kxnvz5WU0DGuUsjFAJVZCGXLNZUzZZ9NO5Mr+qDrCOFHWQhmQLkdjqu8TNvmrtXe69dlP56mfbBJ457FmukXNQWkBZT41onRvtP8j5tKzsA7573GjJWpaJb96Jdpjlcj9k+f/8ELy2kd0U4OSTSuAbFPSgcRlOBha7ripR/cpdv8SB2UCM97pTQf4vq2CDhp4HAmztTjO+y0smnXduU7z7ICw0ZPk/nvNVPpqaeSsndqlVaRm2ux+RVr/ELxhC22wO7kkrcIVCzZA8ZppbLcLxtO4XPtin3J86HJPqWdYasMjmbl0bXerM2UGduPBQ5UrgO0h3K8uzV0CmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTGVuZ3RoIDExMiA+PgpzdHJlYW0KALnKXaW342B52CDQxI0fzlaXaiCNAsiBYqkus23B/uVi3LSc1/ZtbtFumFDK3impVZxdBy85PXSih8wLo1kVOF/+UcZZCs5qJWS1Cfei9h7UkttzQCaCletYhIenIXX+5/iIYIJ2zNlJJS9mcmosXgplbmRzdHJlYW0KZW5kb2JqCjggMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVuIC9DRk0gL0FFU1YyIC9MZW5ndGggMTYgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAxMjggL08gPDBiYTM4MzVmODhmOTAzODhlNzRlNTQ1ODQxMjVjZTE0MmJlMGRlMjRjNmIwZDM3NzQ2ZTA3NWI4OTE3NTY2NzE+IC9PRSA8PiAvUCAtMTAyOCAvUiA0IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGVhNmUxMTZmZWIzZjExMTkzZDVkY2YxZWFlZjU4OTMyMDAyMTQ0Njk5MGI5ZTQxMTQwNzFhNGQ5MTA0OTg0YzE+IC9VRSA8PiAvViA0ID4+CmVuZG9iago5IDAgb2JqCjw8IC9UeXBlIC9YUmVmIC9MZW5ndGggNDIgL0ZpbHRlciAvRmxhdGVEZWNvZGUgL0RlY29kZVBhcm1zIDw8IC9Db2x1bW5zIDQgL1ByZWRpY3RvciAxMiA+PiAvVyBbIDEgMiAxIF0gL0luZm8gNiAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgMTAgL0lEIFs8MDMxNDI1MzY0NzU4Njk3YThiOWNhZGJlY2ZlMGYxMDI+PDMxNDE1OTI2NTM1ODk3OTMyMzg0NjI2NDMzODMyNzk1Pl0gL0VuY3J5cHQgOCAwIFIgPj4Kc3RyZWFtCnicY2IAAiZGBn4GJgYGQxDrEIjFwIhE/Gc8/JeJgXEHUILRhgEATD0E0gplbmRzdHJlYW0KZW5kb2JqCnN0YXJ0eHJlZgo5NTMKJSVFT0YK';
const SMALL_OWNER = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0F1dGhvciA8ODUwMDViZGNlODg0ZmJjYzBlMjdlZjM5ODY3NzdmMDNiMmU4YzBjYjZlMmUxNmNkN2ZkMDRiOTRkNGM3MGQ5NmU0ZGVlNjI0YjQ5YTYxZDI0OTczNmQwOTExMWNhM2JmPiAvUHJvZHVjZXIgPGI1N2I0NGUxMmZmMzcxNzI3ZjVlNWE5NDk2MTMzNzY3ZTYxMTc1MjI3YTNmYTQ0Y2NiNjM4YjA5ODI4Nzg2NWY+IC9UaXRsZSA8YWE4MTRjN2QyMTAyYjBjZDEzMzI2ZTE4NjE2OTc5MmFlNThmNGYwZDM3M2NjMDAxOTYyMmIyOTQ2NzU4NzI4OD4gPj4KZW5kb2JqCjMgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyA0IDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKNCAwIG9iago8PCAvQW5ub3RzIFsgXSAvQ29udGVudHMgWyA1IDAgUiBdIC9NZWRpYUJveCBbIDAgMCAzMDAgMzAwIF0gL1BhcmVudCAzIDAgUiAvUmVzb3VyY2VzIDw8IC9FeHRHU3RhdGUgPDwgPj4gL0ZvbnQgPDwgL0hlbHZldGljYS03MDk4NDgwNzg5IDYgMCBSID4+IC9YT2JqZWN0IDw8ID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago1IDAgb2JqCjw8IC9GaWx0ZXIgL0ZsYXRlRGVjb2RlIC9MZW5ndGggMTEyID4+CnN0cmVhbQoHC+hbXqw7XjEn950VUK1PmSpIaQoDu/nFu4TFw2b8wLwZCC02vqxNgqV76KOOEpNM+Jsb8ntijzSWktTFE8NE5Siv4NYFt9UjW+tMu2IYdXEFC2van4WRAPHISmvRryvCt4EYnxxd53Ad4EwQHmQNCmVuZHN0cmVhbQplbmRvYmoKNiAwIG9iago8PCAvQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQgPj4KZW5kb2JqCjcgMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVuIC9DRk0gL0FFU1YzIC9MZW5ndGggMzIgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAyNTYgL08gPDBmY2ZmYTZhOGY1N2U0YTZmM2UyZWM3MmQ3ZGEzNmE2NGE4MTllOTMyYTA4OTdjYzYwN2RhMzYzNzM4ZjNkOTFkZjcwZWU0YjJlOTgwOTYwZjk4OWFlZDk4YmUzY2ZlYz4gL09FIDwwODk1OTM0YTc4NzM4M2M2MzRmYmE0ODBjNzBiNzEwNjRkZTdhODc0MTJjMjhjODUyYTExOWNmYzg2MzVlYmZiPiAvUCAtMTAyOCAvUGVybXMgPGMzYTY1YTI4ODIzZjMxNzg0OTgwNTAyZjFmNWRlMDQzPiAvUiA2IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPDg4MjNhODhlZGNjYjg5OTUzMzRmNTc3ODZkYjQ4YmM4MjU0ZDdlMzMyNWRkZGQ5YmQyYTk2NmU5OWVmYTE3MTlhYzdiYTY1YTM3N2EzMGUwMDk4N2ZhZDBjMDM3ZTcyMT4gL1VFIDwyNGZhNmY4YTJlNDBlNDFiNjVlMGMzOWQ5NGVmMDE0YTVhZTQ4ZTllY2I0MDA3YTVlNjA3NGYyYjgzNDk3ODdkPiAvViA1ID4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDEzMCAwMDAwMCBuIAowMDAwMDAwNDA5IDAwMDAwIG4gCjAwMDAwMDA0NjggMDAwMDAgbiAKMDAwMDAwMDY2MiAwMDAwMCBuIAowMDAwMDAwODQ2IDAwMDAwIG4gCjAwMDAwMDA5NDMgMDAwMDAgbiAKdHJhaWxlciA8PCAvSW5mbyAyIDAgUiAvUm9vdCAxIDAgUiAvU2l6ZSA4IC9JRCBbPDAzMTQyNTM2NDc1ODY5N2E4YjljYWRiZWNmZTBmMTAyPjwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT5dIC9FbmNyeXB0IDcgMCBSID4+CnN0YXJ0eHJlZgoxNDkzCiUlRU9GCg==';
/**
 * More made by qpdf (pikepdf 10), user password "user", owner password "owner":
 * - STRINGS_RC4 (RC4-128, R3) and STRINGS_AES128 (AES-128, R4): one page, an /Info whose Title is
 *   "山田 (draft) \ end" (UTF-16: 山 is 5C 71, a backslash's byte), Author "a\b(c x)y)" (a lone
 *   parenthesis) and Subject "ok subject", and a bookmark "(Chapter) \ 1". qpdf writes encrypted
 *   strings in hex; asLiteral() below writes them as literal strings, as Acrobat does.
 *   STRINGS_AES128_OBJSTM: the same in AES-128 with object streams (whose strings aren't encrypted
 *   one by one) and its trailer in a cross-reference stream.
 * - SMALL_OWNER_OBJSTM: smallInfoPdf() in AES-128 (R4) with only an owner password, its objects in
 *   object streams and its trailer in a cross-reference stream.
 */
const STRINGS_RC4 = 'JVBERi0xLjQKJb/3ov4KMSAwIG9iago8PCAvT3V0bGluZXMgMyAwIFIgL1BhZ2VzIDQgMCBSIC9UeXBlIC9DYXRhbG9nID4+CmVuZG9iagoyIDAgb2JqCjw8IC9BdXRob3IgPGE1YTRiNTdiYTc2OWEwMzU2NzRmPiAvU3ViamVjdCA8YWI5M2Y3MjBiMTJiYjI3OTdkMTI+IC9UaXRsZSA8M2EwNzhiMjJiMTc5ZDgzYzFlNGU5MjIwZWVmNWQzNDU2MTc1ZWYzZjFhZjYyNjMzYzUyZjM1MTA2OTRkNTM2YWQwOTU+ID4+CmVuZG9iagozIDAgb2JqCjw8IC9Db3VudCAxIC9GaXJzdCA1IDAgUiAvTGFzdCA1IDAgUiAvVHlwZSAvT3V0bGluZXMgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyA2IDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKNSAwIG9iago8PCAvRGVzdCBbIDYgMCBSIC9GaXQgXSAvUGFyZW50IDMgMCBSIC9UaXRsZSA8OTQ2YmZlMmNjMWUyNjU4M2ZhYWM5N2ZiOGI+ID4+CmVuZG9iago2IDAgb2JqCjw8IC9Db250ZW50cyA3IDAgUiAvTWVkaWFCb3ggWyAwIDAgMjAwIDIwMCBdIC9QYXJlbnQgNCAwIFIgL1Jlc291cmNlcyA8PCA+PiAvVHlwZSAvUGFnZSA+PgplbmRvYmoKNyAwIG9iago8PCAvTGVuZ3RoIDAgL0ZpbHRlciAvRmxhdGVEZWNvZGUgPj4Kc3RyZWFtCgplbmRzdHJlYW0KZW5kb2JqCjggMCBvYmoKPDwgL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAxMjggL08gPDBiYTM4MzVmODhmOTAzODhlNzRlNTQ1ODQxMjVjZTE0MmJlMGRlMjRjNmIwZDM3NzQ2ZTA3NWI4OTE3NTY2NzE+IC9QIC0xMDI4IC9SIDMgL1UgPGQyMzE4ZjEyMGI1NzU2ZjU2MWUzN2E2NjExY2VmM2IzMDAyMTQ0Njk5MGI5ZTQxMTQwNzFhNGQ5MTA0OTg0YzE+IC9WIDIgPj4KZW5kb2JqCnhyZWYKMCA5CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAxNSAwMDAwMCBuIAowMDAwMDAwMDgwIDAwMDAwIG4gCjAwMDAwMDAyNDIgMDAwMDAgbiAKMDAwMDAwMDMxMyAwMDAwMCBuIAowMDAwMDAwMzcyIDAwMDAwIG4gCjAwMDAwMDA0NjQgMDAwMDAgbiAKMDAwMDAwMDU3MCAwMDAwMCBuIAowMDAwMDAwNjQwIDAwMDAwIG4gCnRyYWlsZXIgPDwgL0luZm8gMiAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgOSAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA4IDAgUiA+PgpzdGFydHhyZWYKODUwCiUlRU9GCg==';
const STRINGS_AES128 = 'JVBERi0xLjYKJb/3ov4KMSAwIG9iago8PCAvT3V0bGluZXMgMyAwIFIgL1BhZ2VzIDQgMCBSIC9UeXBlIC9DYXRhbG9nID4+CmVuZG9iagoyIDAgb2JqCjw8IC9BdXRob3IgPDhhYmU1YzhjYzUyYjk4NmE4NGJlMTMzYTAwN2VkZDRiZWZhOTY4ODBjZWNjMmYwYmViOTVlNTJiODVkZjczNTc+IC9TdWJqZWN0IDw4MjY4MjVkY2Q0MWVlMzgxN2JlYzI5NTg0YmEzMmU5ZTgwNWI3OWE2MGQzYmZkYmY4OGE1YzM0NTkwM2FlOGUxPiAvVGl0bGUgPDZkNGFlMmRmZWMwYjM2NWEzN2VlMDE5ZGNkZGRlOTlmYzczMzJiYWY3NTM3OTM3NDM4NjRlOWI3MTE4OWRjMGI0NGNkMDg3Y2RkZDNiOWY4Yjc3MGExNGE1MTBkNDFmNDUxZWExYTI4OWFkNjA3ODQ5MGY5NmNmODdlYzczNzM3PiA+PgplbmRvYmoKMyAwIG9iago8PCAvQ291bnQgMSAvRmlyc3QgNSAwIFIgL0xhc3QgNSAwIFIgL1R5cGUgL091dGxpbmVzID4+CmVuZG9iago0IDAgb2JqCjw8IC9Db3VudCAxIC9LaWRzIFsgNiAwIFIgXSAvVHlwZSAvUGFnZXMgPj4KZW5kb2JqCjUgMCBvYmoKPDwgL0Rlc3QgWyA2IDAgUiAvRml0IF0gL1BhcmVudCAzIDAgUiAvVGl0bGUgPGU5YjcwYjFiNDY0NWQ2N2ZlNDIwOWM1NzE1NzE4YmIzMmZkN2I4ZTU4OGZkMjdlYWViYzE2MmNkNjVhNDBkNTg+ID4+CmVuZG9iago2IDAgb2JqCjw8IC9Db250ZW50cyA3IDAgUiAvTWVkaWFCb3ggWyAwIDAgMjAwIDIwMCBdIC9QYXJlbnQgNCAwIFIgL1Jlc291cmNlcyA8PCA+PiAvVHlwZSAvUGFnZSA+PgplbmRvYmoKNyAwIG9iago8PCAvTGVuZ3RoIDMyIC9GaWx0ZXIgL0ZsYXRlRGVjb2RlID4+CnN0cmVhbQrwXjIqn5vxxxO+S2xxFZAdMRf58/27yOydU5w93Be2EAplbmRzdHJlYW0KZW5kb2JqCjggMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVuIC9DRk0gL0FFU1YyIC9MZW5ndGggMTYgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAxMjggL08gPDBiYTM4MzVmODhmOTAzODhlNzRlNTQ1ODQxMjVjZTE0MmJlMGRlMjRjNmIwZDM3NzQ2ZTA3NWI4OTE3NTY2NzE+IC9PRSA8PiAvUCAtMTAyOCAvUiA0IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGQyMzE4ZjEyMGI1NzU2ZjU2MWUzN2E2NjExY2VmM2IzMDAyMTQ0Njk5MGI5ZTQxMTQwNzFhNGQ5MTA0OTg0YzE+IC9VRSA8PiAvViA0ID4+CmVuZG9iagp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA4MCAwMDAwMCBuIAowMDAwMDAwMzkwIDAwMDAwIG4gCjAwMDAwMDA0NjEgMDAwMDAgbiAKMDAwMDAwMDUyMCAwMDAwMCBuIAowMDAwMDAwNjUwIDAwMDAwIG4gCjAwMDAwMDA3NTYgMDAwMDAgbiAKMDAwMDAwMDg1OSAwMDAwMCBuIAp0cmFpbGVyIDw8IC9JbmZvIDIgMCBSIC9Sb290IDEgMCBSIC9TaXplIDkgL0lEIFs8MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+PDMxNDE1OTI2NTM1ODk3OTMyMzg0NjI2NDMzODMyNzk1Pl0gL0VuY3J5cHQgOCAwIFIgPj4Kc3RhcnR4cmVmCjExNzUKJSVFT0YK';
const STRINGS_AES128_OBJSTM = 'JVBERi0xLjYKJb/3ov4KMSAwIG9iago8PCAvT3V0bGluZXMgNyAwIFIgL1BhZ2VzIDMgMCBSIC9UeXBlIC9DYXRhbG9nID4+CmVuZG9iagoyIDAgb2JqCjw8IC9UeXBlIC9PYmpTdG0gL0xlbmd0aCAyODggL0ZpbHRlciAvRmxhdGVEZWNvZGUgL04gNSAvRmlyc3QgMjcgPj4Kc3RyZWFtCm+lpRWNRpoxA2X/TjIMQXuUkog4EF+w4+shk5dei7HTGe5sx1zijLFNRspO0pjN/sXAqYET15G8fwGhN8U+FzikPyJddexuU2jX2YiJXWqHU00miYo0gwTPvG/9REJL3opbx0uL+BU2/Ibi55coP9AkBmk5GrXxO8vtRPievSnymwkfsJ8EDhJfYAbPX3dLAtsrIB9dDRMiZ7FWO32SpkWe9skN/sPpUcfvMcDbSomEYIE8oTccrYwBtAxTVIwxjy4hhnVzHjlHm4lkpilpreWxdSlPXoChSpXkgvJDoYNuPQ0ItS8TzVrg7b6Xz0VRLCQgo/98pmeP+uTbQoSAcKhUtnQ9ztb/BvprcszJVoKqHjfBxHRUAFUqaXdYHS24hgplbmRzdHJlYW0KZW5kb2JqCjggMCBvYmoKPDwgL0xlbmd0aCAzMiAvRmlsdGVyIC9GbGF0ZURlY29kZSA+PgpzdHJlYW0KBbX7mOOdJfBjld2/YSpSgy2qZzRt7J5aU5Ak5/iecGoKZW5kc3RyZWFtCmVuZG9iago5IDAgb2JqCjw8IC9DRiA8PCAvU3RkQ0YgPDwgL0F1dGhFdmVudCAvRG9jT3BlbiAvQ0ZNIC9BRVNWMiAvTGVuZ3RoIDE2ID4+ID4+IC9GaWx0ZXIgL1N0YW5kYXJkIC9MZW5ndGggMTI4IC9PIDwwYmEzODM1Zjg4ZjkwMzg4ZTc0ZTU0NTg0MTI1Y2UxNDJiZTBkZTI0YzZiMGQzNzc0NmUwNzViODkxNzU2NjcxPiAvT0UgPD4gL1AgLTEwMjggL1IgNCAvU3RtRiAvU3RkQ0YgL1N0ckYgL1N0ZENGIC9VIDxkMjMxOGYxMjBiNTc1NmY1NjFlMzdhNjYxMWNlZjNiMzAwMjE0NDY5OTBiOWU0MTE0MDcxYTRkOTEwNDk4NGMxPiAvVUUgPD4gL1YgNCA+PgplbmRvYmoKMTAgMCBvYmoKPDwgL1R5cGUgL1hSZWYgL0xlbmd0aCA0MiAvRmlsdGVyIC9GbGF0ZURlY29kZSAvRGVjb2RlUGFybXMgPDwgL0NvbHVtbnMgNCAvUHJlZGljdG9yIDEyID4+IC9XIFsgMSAyIDEgXSAvSW5mbyA1IDAgUiAvUm9vdCAxIDAgUiAvU2l6ZSAxMSAvSUQgWzwzMTQxNTkyNjUzNTg5NzkzMjM4NDYyNjQzMzgzMjc5NT48MzE0MTU5MjY1MzU4OTc5MzIzODQ2MjY0MzM4MzI3OTU+XSAvRW5jcnlwdCA5IDAgUiA+PgpzdHJlYW0KeJxjYgACJkYGfgYmBgZHEGsTiMXAiE78Z7z8h4mBMR0oy2jDAABQsQSTCmVuZHN0cmVhbQplbmRvYmoKc3RhcnR4cmVmCjg4OAolJUVPRgo=';
const SMALL_OWNER_OBJSTM = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvUGFnZXMgMyAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL09ialN0bSAvTGVuZ3RoIDI4OCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTiA0IC9GaXJzdCAyMSA+PgpzdHJlYW0KrEhg93jeVBoFQHlAue0e3LV0BzUKJOnchr1MA3wpuN3BBH6AuZLGXKzCsbvqgt5ntoP3Y3/YUuvTMSnJxID4YNeJdAvk3zd3f/BEbwxzkHfFcfzs4kJisWGtySRR4Du8hm4QHaGhkAeENqkO6AdwBwGKLPkUUZPIGWJGQP3dr6h28AoM57jkTalMMyF5Om7CvXXaArzAr4sX/zVvuvtMyitx4WYZ9faG0XvkP11Yn42lGi3A29Tg23hiFf5+QnHWC6VO/EykoXXM/gOYhC2JQT3EkEPcgfov8JcltJVFT2JriOMiDJ/r/Fa2b6YcHVqbBIE9FzoEn20GVBk39FogH5++JN6hxWBu+eBRd+AFzZXDNXQC+5eTBbF7GWmFKg2BCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvRmlsdGVyIC9GbGF0ZURlY29kZSAvTGVuZ3RoIDExMiA+PgpzdHJlYW0KYmVhFeAHV5ywRJ9asVkE47jcHy2YQTZaWmlsH2+XXr4RqueBB9yZz+1/zacdBFmW4YQtFZPbhcUAifVrNYg2Y9UaHet3u3SxdgwwLihsZcPTp3b6Ah5kskw+jbmWmv5m00WcH8Ddqji7/XjD2/Vz9gplbmRzdHJlYW0KZW5kb2JqCjggMCBvYmoKPDwgL0NGIDw8IC9TdGRDRiA8PCAvQXV0aEV2ZW50IC9Eb2NPcGVuIC9DRk0gL0FFU1YyIC9MZW5ndGggMTYgPj4gPj4gL0ZpbHRlciAvU3RhbmRhcmQgL0xlbmd0aCAxMjggL08gPDU2NmZhODczZWUzM2M3OTdjZDNiOTA0ZmRhZGY4MTRhZmEzNGRmOWEzOGY2ZWQ0MWI5ODRlMmM2ZGEyYWE2ZjU+IC9PRSA8PiAvUCAtMTAyOCAvUiA0IC9TdG1GIC9TdGRDRiAvU3RyRiAvU3RkQ0YgL1UgPGYzODE5MzAxMmMwZTc3NWFiYWU1NTFjZmYzNzFjZjY4MDAyMTQ0Njk5MGI5ZTQxMTQwNzFhNGQ5MTA0OTg0YzE+IC9VRSA8PiAvViA0ID4+CmVuZG9iago5IDAgb2JqCjw8IC9UeXBlIC9YUmVmIC9MZW5ndGggNDIgL0ZpbHRlciAvRmxhdGVEZWNvZGUgL0RlY29kZVBhcm1zIDw8IC9Db2x1bW5zIDQgL1ByZWRpY3RvciAxMiA+PiAvVyBbIDEgMiAxIF0gL0luZm8gNiAwIFIgL1Jvb3QgMSAwIFIgL1NpemUgMTAgL0lEIFs8MDMxNDI1MzY0NzU4Njk3YThiOWNhZGJlY2ZlMGYxMDI+PDMxNDE1OTI2NTM1ODk3OTMyMzg0NjI2NDMzODMyNzk1Pl0gL0VuY3J5cHQgOCAwIFIgPj4Kc3RyZWFtCnicY2IAAiZGBn4GJgYGQxDrEIjFwIhE/Gc8/JeJgXEHUILRhgEATD0E0gplbmRzdHJlYW0KZW5kb2JqCnN0YXJ0eHJlZgo5NTMKJSVFT0YK';

const fromBase64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

/**
 * `bytes` (encrypted) with every string of its objects but the encryption dictionary written as a
 * literal string of the same (encrypted) bytes, read and saved without decrypting.
 */
async function asLiteral(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const ctx = doc.context;
  const encrypt = ctx.trailerInfo.Encrypt;
  const literal = (s) => {
    let text = '';
    for (const b of s.asBytes()) {
      const c = String.fromCharCode(b);
      text += c === '\\' || c === '(' || c === ')' ? '\\' + c : c === '\r' ? '\\r' : c === '\n' ? '\\n' : c;
    }
    return PDFString.of(text);
  };
  const fix = (holder) => {
    if (holder instanceof PDFDict) {
      for (const [k, v] of holder.entries()) {
        if (v instanceof PDFHexString) holder.set(k, literal(v));
        else fix(v);
      }
    } else if (holder instanceof PDFArray) {
      for (let i = 0; i < holder.size(); i++) {
        const v = holder.get(i);
        if (v instanceof PDFHexString) holder.set(i, literal(v));
        else fix(v);
      }
    } else if (holder instanceof PDFStream) {
      fix(holder.dict);
    }
  };
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) if (ref !== encrypt) fix(obj);
  return doc.save(SAVE);
}

// --- In the browser ----------------------------------------------------------------------------

const ENGINE = 'app/js/engine/docinfo.js';

/** The engine's error, as its name and message ("UserError: pdf_import_failed"), or null. */
async function failure(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    const m = /(UserError|PasswordError|CancelledError): ([^\n]*)/.exec(e.message);
    return m ? `${m[1]}: ${m[2]}` : `other: ${e.message.split('\n')[0]}`;
  }
}

/** pdf.js' view of a PDF, in the page: its Info title, each page's text, the page count. */
async function pdfjsView(page, bytes, password) {
  return page.evaluate(async ({ data, password }) => {
    const { openPdfJs } = await import(new URL('app/js/lib/pdfjs.js', document.baseURI.replace(/app\/vendor\/.*$/, '')).href);
    const pdf = await openPdfJs(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { password });
    const meta = await pdf.getMetadata();
    const texts = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const p = await pdf.getPage(i);
      texts.push((await p.getTextContent()).items.map((t) => t.str).join(' ').trim());
    }
    const out = { title: meta.info?.Title ?? null, author: meta.info?.Author ?? null, producer: meta.info?.Producer ?? null, xmpTitle: meta.metadata?.get('dc:title') ?? null, texts };
    await pdf.loadingTask.destroy();
    return out;
  }, { data: b64(bytes), password });
}

/**
 * Runs the engine in the page with an AbortSignal and progress calls (runInPage can't pass them).
 * `abortAt`: 'before', or the step whose progress call aborts. `walkReads`: instead of an
 * AbortSignal, a signal that counts how often the engine asks it whether Cancel was pressed between
 * the progress calls of steps 1 and 2 (while the PDF is changed), and says yes the `walkReads`th time
 * (Infinity: never); `reads` comes back.
 */
async function withHooks(page, url, fn, input, options, { abortAt = null, walkReads = null } = {}) {
  return page.evaluate(async ({ src, fn, input, options, abortAt, walkReads }) => {
    const mod = await import(src);
    const data = Uint8Array.from(atob(input.data), (c) => c.charCodeAt(0));
    const controller = new AbortController();
    if (abortAt === 'before') controller.abort();
    const progress = [];
    let step = 0;
    let reads = 0;
    const limit = walkReads === 'never' ? Infinity : walkReads;
    const counting = {
      get aborted() {
        if (step !== 1) return false;
        reads++;
        return reads >= limit;
      },
    };
    const hooks = {
      signal: walkReads != null ? counting : controller.signal,
      onProgress: (done, total) => {
        progress.push([done, total]);
        step = done;
        if (abortAt != null && done === abortAt) controller.abort();
      },
    };
    try {
      const out = fn === 'read'
        ? await mod.readDocumentInfo({ name: input.name, bytes: data, password: input.password }, options, hooks)
        : await mod.saveDocumentInfo({ name: input.name, bytes: data, password: input.password }, options, hooks);
      return { progress, reads, name: out.name ?? null, error: null };
    } catch (e) {
      return { progress, reads, error: `${e.name}: ${e.message}` };
    }
  }, {
    src: new URL(ENGINE, url).href, fn, input: { name: input.name, password: input.password, data: b64(input.bytes) }, options, abortAt,
    walkReads: walkReads === Infinity ? 'never' : walkReads,
  });
}

/**
 * The engine's `fn` ('read' or 'save') in the page, timed there (not the time it takes to hand the
 * PDF over and back): { out, ms }, out.bytes as a Uint8Array.
 */
async function timed(page, url, fn, input, options = {}) {
  const r = await page.evaluate(async ({ src, fn, name, data, options }) => {
    const mod = await import(src);
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const started = performance.now();
    const out = fn === 'read' ? await mod.readDocumentInfo({ name, bytes }, options) : await mod.saveDocumentInfo({ name, bytes }, options);
    const ms = performance.now() - started;
    if (out.bytes) {
      let s = '';
      for (let i = 0; i < out.bytes.length; i += 0x8000) s += String.fromCharCode(...out.bytes.subarray(i, i + 0x8000));
      out.bytes = btoa(s);
    }
    return { out, ms };
  }, { src: new URL(ENGINE, url).href, fn, name: input.name, data: b64(input.bytes), options });
  if (r.out.bytes) r.out.bytes = fromBase64(r.out.bytes);
  return r;
}

/** Everything in Chromium. */
async function engineTests(page, url) {
  const read = (input, options = {}) => runInPage(page, url, ENGINE, 'readDocumentInfo', input, options);
  const save = (input, options = {}) => runInPage(page, url, ENGINE, 'saveDocumentInfo', input, options);
  const source = await infoPdf();

  // 1. What the PDF has (readsWhatThePdfHas).
  {
    const bytes = latin1(source);
    for (const secret of SECRETS.filter((s) => s !== 'SecretAuthor')) ok(bytes.includes(secret), `the fixture holds ${secret}`);
    ok(!bytes.includes('SecretAuthor') && bytes.toLowerCase().includes(hex(latin1Bytes('SecretAuthor'))), 'the author in hex');
    const d = await read({ name: 'info.pdf', bytes: source });
    eq(d.fields, { title: 'SecretTitle', author: 'SecretAuthor Renée', subject: 'SecretSubject', keywords: 'SecretKeyword, report' }, 'fields');
    eq(d.cut, [], 'nothing cut');
    eq(d.created, { millis: Date.parse('2026-11-12T10:00:12Z'), raw: "D:20261112153012+05'30'" }, 'created');
    eq(d.modified, { millis: Date.parse('2026-11-13T09:00:00Z'), raw: 'D:20261113090000Z' }, 'changed');
    eq([d.creator, d.producer, d.version, d.sizeBytes, d.signed, d.pageCount], ['SecretTool', 'SecretProducer', '1.7', source.length, false, 2], 'the rest');

    // An empty title and no author: XMP's, field by field; the subject is still /Info's.
    const gaps = await read({ name: 'gaps.pdf', bytes: await changed(source, (doc, ctx) => {
      const info = ctx.lookup(ctx.trailerInfo.Info);
      info.set(N('Title'), S(''));
      info.delete(N('Author'));
    }) });
    eq([gaps.fields.title, gaps.fields.author, gaps.fields.subject], ['SecretXmpTitle', 'SecretXmpAuthor', 'SecretSubject'], 'gaps filled from XMP');

    // No /Info: the title and author from XMP, nothing else.
    const noInfo = await read({ name: 'no_info.pdf', bytes: await changed(source, (doc, ctx) => { delete ctx.trailerInfo.Info; }) });
    eq(noInfo.fields, { title: 'SecretXmpTitle', author: 'SecretXmpAuthor', subject: '', keywords: '' }, 'no /Info');
    eq([noInfo.created, noInfo.modified, noInfo.creator, noInfo.producer], [null, null, null, null], 'no /Info: nothing else');

    // No /Info and the packet compressed, in a PDF with a password: read through its filter, decrypted.
    const compressed = await changed(source, (doc, ctx) => {
      delete ctx.trailerInfo.Info;
      doc.catalog.set(N('Metadata'), xmpStream(ctx, null, { filter: 'FlateDecode', data: deflateSync(utf8(CATALOG_XMP)) }));
      lock(doc);
    });
    eq((await read({ name: 'compressed.pdf', bytes: compressed, password: 'user' })).fields.title, 'SecretXmpTitle', 'compressed XMP, decrypted');
    // A compressed packet longer than a packet may be: not read, not cut there.
    const long = await changed(source, (doc, ctx) => {
      delete ctx.trailerInfo.Info;
      const padded = CATALOG_XMP.replace('<?xpacket end', ' '.repeat(3 * 1024 * 1024) + '\n<?xpacket end');
      doc.catalog.set(N('Metadata'), xmpStream(ctx, null, { filter: 'FlateDecode', data: deflateSync(utf8(padded)) }));
    });
    eq((await read({ name: 'long.pdf', bytes: long })).fields.title, '', 'a packet over the limit is not read');

    // Signed: its signature holds in the file read.
    const signedFile = await signed(source);
    const s = await read({ name: 'signed.pdf', bytes: signedFile });
    ok(s.signed && s.fields.title === 'SecretTitle', 'signed');
    ok((await read({ name: 'perms.pdf', bytes: await signed(source, { perms: true }) })).signed, 'certified (/Perms)');
    ok(!(await read({ name: 'off.pdf', bytes: await signed(source, { offBy: 1 }) })).signed, 'a /ByteRange that misses /Contents');
    // A signed range must end at an end of file mark (but for line breaks after it), as signing leaves it.
    const shortRange = await signed(source, { short: 12 });
    ok(!latin1(shortRange).slice(0, shortRange.length - 12).trimEnd().endsWith('%%EOF'), 'the range ends before %%EOF');
    ok(!(await read({ name: 'short.pdf', bytes: shortRange })).signed, 'a /ByteRange that stops before the end of file mark');
    const resaved = await save({ name: 'signed.pdf', bytes: signedFile }, { texts: { title: 'Re-saved' } });
    ok(!(await read(resaved)).signed, 'saved anew, the signature no longer holds');
    console.log('ok 1. reading');
  }

  // 2. Saving changes only what was changed (savingChangesOnlyWhatWasChanged).
  {
    const locked = fromBase64(LOCKED);
    const lockedId = await rawId(locked);
    const title = 'नमस्ते 世界 😀';
    const out = await save({ name: 'locked.pdf', bytes: locked, password: 'user' }, { texts: { title, author: '' }, name: 'changed' });
    eq([out.name, out.droppedXmp, out.passwordRemoved, out.pageCount], ['changed.pdf', false, true, 2], 'the result');
    const before = await inspect(source);
    const after = await inspect(out.bytes);
    ok(!after.encrypted, 'no password');
    eq(after.info.Title.text, title, 'the new title in /Info');
    const kept = Object.keys(before.info).filter((k) => k !== 'Author');
    eq(Object.keys(after.info).sort(), kept.sort(), 'the author gone, every other entry there');
    for (const k of kept.filter((k) => k !== 'Title')) eq(after.info[k], before.info[k], `${k} as it was`);
    eq(after.info.Producer.text, 'SecretProducer', 'the producer as it was');
    eq(after.id, lockedId, 'the /ID as it was');
    ok(after.metadata && !after.metadata.filter, 'XMP not compressed');
    const xmp = readXmp(after.metadata.packet);
    eq([xmp.title, xmp.author], [title, null], 'the title and author in XMP');
    const packet = text8(after.metadata.packet);
    ok(packet.includes('pdfaid:part') && packet.includes('SecretRights'), 'PDF/A identification and rights kept');
    layoutKept(after, 'changed');
    ok(after.header === '%PDF-1.7' && !latin1(out.bytes).includes('/ObjStm'), 'its version kept, no object streams (a PDF/A-1 file)');
    const view = await pdfjsView(page, out.bytes);
    eq([view.title, view.texts], [title, ['PAGE ONE', 'PAGE TWO']], 'pdf.js reads the title and the pages');

    // A packet that can't be read, and an /ID of two numbers.
    const broken = await changed(source, (doc, ctx) => {
      doc.catalog.set(N('Metadata'), xmpStream(ctx, '<!DOCTYPE x><x/>'));
      ctx.trailerInfo.ID = ctx.obj([1, 2]);
    });
    const dropped = await save({ name: 'broken.pdf', bytes: broken }, { texts: { title: 'New' } });
    ok(dropped.droppedXmp && !dropped.passwordRemoved, 'the packet dropped, and said');
    const d = await inspect(dropped.bytes);
    eq([d.metadata, d.info.Title.text], [null, 'New'], 'no XMP, the new title');
    randomId(d, 'an /ID that was two numbers');

    // A PDF without /ID gets a random one; one with keeps it (above).
    const noId = await changed(source, (doc, ctx) => { delete ctx.trailerInfo.ID; });
    randomId(await inspect((await save({ name: 'x.pdf', bytes: noId }, { texts: { subject: 'S' } })).bytes), 'no /ID before');
    // Not savePdf's way: the producer isn't Usugami, and an /Info isn't made for nothing.
    const onlyId = await inspect((await save({ name: 'x.pdf', bytes: noId }, { texts: { title: '' } })).bytes);
    eq(onlyId.info.Producer.text, 'SecretProducer', 'the producer stays');
    // The hidden info of the PDF's making stays when only fields change.
    const plain = await inspect((await save({ name: 'x.pdf', bytes: source }, { texts: { title: 'T' } })).bytes);
    eq([...new Set(leftovers(plain.doc))].sort(), ['CreatorInfo', 'Metadata', 'PieceInfo', 'SpiderInfo'], 'XMP, /PieceInfo, /CreatorInfo and /SpiderInfo kept');
    eq([plain.pageOneLastModified, plain.formLastModified, plain.imageLastModified], [true, FORM_CHANGED, IMAGE_CHANGED], 'every /LastModified kept');
    // An /Info whose only field is emptied is taken out (setTexts), not left empty.
    const titleOnly = await changed(await smallInfoPdf(), (doc, ctx) => {
      const info = ctx.lookup(ctx.trailerInfo.Info);
      info.delete(N('Author'));
      info.delete(N('Producer'));
    });
    eq(Object.keys((await inspect(titleOnly)).info), ['Title'], 'an /Info with a title only');
    eq((await inspect((await save({ name: 't.pdf', bytes: titleOnly }, { texts: { title: '' } })).bytes)).info, null, 'its title emptied: no /Info');
    console.log('ok 2. saving changes');
  }

  // 3. Remove all info leaves nothing (removeAllLeavesNothing).
  {
    const fixture = await inspect(source);
    eq([...new Set(leftovers(fixture.doc))].sort(), ['CreatorInfo', 'Metadata', 'PieceInfo', 'SpiderInfo'], 'the fixture has them all');
    eq([fixture.pageOneLastModified, fixture.formLastModified, fixture.imageLastModified], [true, FORM_CHANGED, IMAGE_CHANGED], 'and three /LastModified');
    const out = await save({ name: 'info.pdf', bytes: source }, { removeAll: true, name: 'removed' });
    ok(!out.droppedXmp, 'nothing said');
    const bytes = latin1(out.bytes);
    for (const secret of [...SECRETS, 'SecretXmpTitle', 'SecretXmpAuthor']) {
      ok(!bytes.includes(secret) && !bytes.includes(latin1(utf16(secret, true))), `gone: ${secret}`);
    }
    ok(!bytes.toLowerCase().includes(hex(latin1Bytes('SecretAuthor'))), 'the author in hex gone');
    const s = await inspect(out.bytes);
    eq([s.info, leftovers(s.doc)], [null, []], 'no /Info, no XMP, /PieceInfo, /CreatorInfo or /SpiderInfo');
    // The /LastModified of pages and forms goes, as the app's strip() has it; a picture's stays.
    eq([s.pageOneLastModified, s.formLastModified, s.imageLastModified], [false, null, IMAGE_CHANGED], 'the page\'s and the form\'s /LastModified gone, the picture\'s kept');
    ok(randomId(s, 'removed') !== hex(ID_BYTES), 'a new /ID');
    layoutKept(s, 'removed');
    const view = await pdfjsView(page, out.bytes);
    eq([view.title, view.producer, view.xmpTitle, view.texts], [null, null, null, ['PAGE ONE', 'PAGE TWO']], 'pdf.js finds no info');

    // A title typed after Remove all info: the only info, still no XMP.
    const titled = await save({ name: 'info.pdf', bytes: source }, { texts: { title: 'New', author: '' }, removeAll: true });
    const t = await inspect(titled.bytes);
    eq([Object.keys(t.info), t.info.Title.text, leftovers(t.doc)], [['Title'], 'New', []], 'the typed title alone');
    // The form, as the screen drives it, saves report_info.pdf with that info only.
    const form = new InfoForm();
    form.loaded(await read({ name: 'report.pdf', bytes: source }));
    form.removeAll();
    form.setText('title', 'New');
    const made = await save({ name: 'report.pdf', bytes: source }, form.change());
    const m = await inspect(made.bytes);
    eq([made.name, Object.keys(m.info), m.info.Title.text, m.metadata], ['report_info.pdf', ['Title'], 'New', null], 'report_info.pdf');
    // A PDF without any info.
    const bareDoc = await PDFDocument.create({ updateMetadata: false });
    bareDoc.addPage();
    const empty = await save({ name: 'bare.pdf', bytes: await bareDoc.save(SAVE) }, { removeAll: true });
    const e = await inspect(empty.bytes);
    eq([e.info, e.pageCount], [null, 1], 'a PDF without info');
    randomId(e, 'a PDF without info');
    console.log('ok 3. remove all info');
  }

  // Strings as PDFs write them, and dates, apps, versions.
  {
    const odd = await changed(source, (doc, ctx) => {
      const info = ctx.lookup(ctx.trailerInfo.Info);
      // UTF-16BE with a language escape; PDFDocEncoding's own characters; UTF-8 with its mark; a name.
      info.set(N('Title'), PDFHexString.of(hex(concat([0xfe, 0xff, 0x00, 0x1b, 0x65, 0x6e, 0x00, 0x1b], utf16('Report 年次', true)))));
      info.set(N('Author'), PDFHexString.of(hex(bytesOf(0x80, 0x41, 0xad, 0x42, 0x7f, 0x18, 0x0a, 0x0a, 0x43))));
      info.set(N('Subject'), PDFHexString.of(hex(concat([0xef, 0xbb, 0xbf], utf8('Café ü')))));
      info.set(N('Keywords'), N('Tax Report'));
      info.set(N('Creator'), S('C'.repeat(300)));
      info.set(N('Producer'), S('c'.repeat(300)));
      info.set(N('CreationDate'), S('yesterday'));
      info.set(N('ModDate'), S('D' + 'x'.repeat(150)));
    });
    const d = await read({ name: 'odd.pdf', bytes: odd });
    eq(d.fields, { title: 'Report 年次', author: '\u2022A\u0000B\uFFFD\u02D8 C'.replace('\u0000', ''), subject: 'Café ü', keywords: 'Tax Report' }, 'strings decoded as PDFBox decodes them');
    eq([d.creator.length, d.producer.length, madeWithApps(d.creator, d.producer).length], [200, 200, 1], 'apps cut to 200, the same app once');
    eq(d.created, { millis: null, raw: 'yesterday' }, 'a date that is none');
    eq([d.modified.millis, d.modified.raw.length], [null, 100], 'a raw date cut to 100');
    const long = await read({ name: 'long.pdf', bytes: await changed(source, (doc, ctx) => {
      ctx.lookup(ctx.trailerInfo.Info).set(N('Title'), S('word '.repeat(500)));
    }) });
    eq([long.cut, long.fields.title.length], [['title'], 2000], 'a title longer than a field');
    const titled = async (title) => read({ name: 't.pdf', bytes: await changed(source, (doc, ctx) => { ctx.lookup(ctx.trailerInfo.Info).set(N('Title'), S(title)); }) });
    const exact = await titled('a'.repeat(2000));
    eq([exact.cut, exact.fields.title.length], [[], 2000], 'a title of exactly 2000 characters is not cut');
    const over = await titled('a'.repeat(2001));
    eq([over.cut, over.fields.title.length], [['title'], 2000], 'one of 2001 is');
    // Strings written by hand, read as the app reads them. A backslash at the end of a line joins it
    // to the next, every line break after the backslash skipped (PDFBox's parser).
    const handTitle = async (title) => (await read({ name: 'h.pdf', bytes: handPdf(`/Title ${title}`) })).fields.title;
    eq(await handTitle('(a\\\r\nb)'), 'ab', 'a backslash, then CR LF');
    eq(await handTitle('(a\\\n\n\nb)'), 'ab', 'a backslash, then three line breaks');
    eq(await handTitle('(a\\\rb)'), 'ab', 'a backslash, then CR');
    eq(await handTitle('(a\\\n b)'), 'a b', 'a backslash, a line break, then a space');
    eq(await handTitle('(\\101\\0601\\5x)'), 'A01 x', 'octal escapes');
    eq(await handTitle('(\\8\\q)'), '8q', 'a backslash before another character is dropped');
    eq(await handTitle('(a\\(b\\)c)'), 'a(b)c', 'escaped parentheses');
    // Where Java on a phone decodes otherwise than Java on a computer, the phone's way (Android's
    // charsets are ICU's, as checked on Android 12): a lone high surrogate in UTF-16 is one U+FFFD
    // and the next character kept; Windows-1252's 0x81, 0x8D, 0x8F, 0x90 and 0x9D are the control
    // characters of the same number (one space, cleaned); malformed UTF-8 a U+FFFD a byte, as
    // browsers decode it.
    eq(await handTitle('<FEFF0041D8000042>'), 'A�B', 'UTF-16BE, a lone high surrogate');
    eq(await handTitle('<FFFE410000D84200>'), 'A�B', 'UTF-16LE, a lone high surrogate');
    eq(await handTitle('<EFBBBFEDA08042>'), '���B', 'UTF-8 with a surrogate in it');
    eq(await handTitle('/A#81#8D#E9B'), 'A éB', 'a name that is no UTF-8, in Windows-1252');
    eq(await handTitle('/A#e9B'), 'AéB', 'a name escaped in small letters');
    // ASCII with the characters a literal string escapes; half a surrogate pair.
    const out = await save({ name: 'x.pdf', bytes: source }, { texts: { title: 'Tom (& Jerry) \\ end', subject: 'a\uD800b' } });
    const s = await inspect(out.bytes);
    eq([s.info.Title.text, s.info.Subject.text], ['Tom (& Jerry) \\ end', 'a\uFFFDb'], 'written as read back');
    eq([readXmp(s.metadata.packet).title, readXmp(s.metadata.packet).subject], ['Tom (& Jerry) \\ end', 'ab'], 'in XMP, half a pair left out');
    // Versions: the header's, the catalog's from 1.4 on, PDF 2.0.
    const version = async (major, minor, catalog) => (await read({ name: 'v.pdf', bytes: await changed(source, (doc) => {
      doc.context.header = PDFHeader.forVersion(major, minor);
      if (catalog) doc.catalog.set(N('Version'), N(catalog));
    }) })).version;
    eq([await version(1, 4, '1.6'), await version(1, 3, '1.6'), await version(2, 0), await version(1, 6, '1.5')], ['1.6', '1.3', '2.0', '1.6'], 'versions');
    // Saved without object streams, a 1.4 PDF stays 1.4.
    const v14 = await changed(source, (doc) => { doc.context.header = PDFHeader.forVersion(1, 4); });
    eq((await inspect((await save({ name: 'v.pdf', bytes: v14 }, { texts: { title: 'T' } })).bytes)).header, '%PDF-1.4', 'the version kept');
    // An /Info that isn't a dictionary: none; a title saved makes one.
    const notDict = await changed(source, (doc, ctx) => { ctx.trailerInfo.Info = ctx.register(PDFNumber.of(5)); });
    eq((await read({ name: 'n.pdf', bytes: notDict })).fields.subject, '', 'an /Info that is a number');
    eq(Object.keys((await inspect((await save({ name: 'n.pdf', bytes: notDict }, { texts: { title: 'T' } })).bytes)).info), ['Title'], 'a new /Info');
    console.log('ok strings, dates, versions');
  }

  // XMP read through its filters, and refused where the app refuses it.
  {
    const withXmp = (meta) => changed(source, (doc, ctx) => {
      delete ctx.trailerInfo.Info;
      doc.catalog.set(N('Metadata'), meta(ctx));
    });
    const titleOf = async (meta) => (await read({ name: 'x.pdf', bytes: await withXmp(meta) })).fields.title;
    const packet = utf8(CATALOG_XMP);
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: ['ASCIIHexDecode', 'FlateDecode'], data: utf8(hex(deflateSync(packet)) + '>') })), 'SecretXmpTitle', 'ASCIIHex then Flate');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'Fl', data: deflateSync(packet) })), 'SecretXmpTitle', 'Flate by its short name');
    // A PNG predictor (Up rows of 16 bytes), the last row filled with spaces, where XML allows them.
    const columns = 16;
    const rows = Math.ceil(packet.length / columns);
    const full = new Uint8Array(rows * columns).fill(0x20);
    full.set(packet);
    const predicted = new Uint8Array(rows * (columns + 1));
    for (let r = 0; r < rows; r++) {
      predicted[r * (columns + 1)] = 2;
      for (let c = 0; c < columns; c++) predicted[r * (columns + 1) + 1 + c] = (full[r * columns + c] - (r ? full[(r - 1) * columns + c] : 0)) & 0xff;
    }
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'FlateDecode', data: deflateSync(predicted), parms: { Predictor: 12, Columns: columns } })), 'SecretXmpTitle', 'a PNG predictor');
    // A Crypt filter: PDFBox's reads /Name from the stream's own dictionary (the parameters the app
    // hands it), not from /DecodeParms: none or /Identity copies, anything else can't be read.
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: ['Crypt'], data: packet, parms: [{ Name: 'Identity' }] })), 'SecretXmpTitle', 'an Identity crypt filter');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: ['Crypt'], data: packet, parms: [{ Name: 'StdCF' }] })), 'SecretXmpTitle', 'a crypt filter named in /DecodeParms only');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'Crypt', data: packet, extra: { Name: 'StdCF' } })), '', 'a crypt filter named on the stream');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'Crypt', data: packet, extra: { Name: 'Identity' } })), 'SecretXmpTitle', 'Identity named on the stream');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'Crypt', data: packet, extra: { Name: S('Identity') } })), '', 'a crypt filter /Name that is no name');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: ['Crypt', 'FlateDecode'], data: deflateSync(packet) })), 'SecretXmpTitle', 'a crypt filter, then Flate');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: ['FlateDecode', 'Fl'], data: deflateSync(deflateSync(packet)) })), '', 'a filter named twice');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'DCTDecode', data: packet })), '', 'a filter for pictures');
    eq(await titleOf((ctx) => ctx.obj({ Type: 'Metadata' })), '', '/Metadata that is no stream');
    // PDFBox's FlateDecode skips two bytes it takes for the zlib header, whatever they are, and
    // inflates the rest: deflate data without a header can't be read, and is dropped on saving;
    // two other bytes before deflate data are skipped and it reads.
    const rawFlate = await withXmp((ctx) => xmpStream(ctx, null, { filter: 'FlateDecode', data: deflateRawSync(packet) }));
    eq((await read({ name: 'r.pdf', bytes: rawFlate })).fields.title, '', 'deflate data without a zlib header');
    const rawSaved = await save({ name: 'r.pdf', bytes: rawFlate }, { texts: { title: 'New' } });
    eq([rawSaved.droppedXmp, (await inspect(rawSaved.bytes)).metadata], [true, null], 'dropped on saving, as the app drops it');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'FlateDecode', data: concat([0, 0], deflateRawSync(packet)) })), 'SecretXmpTitle', 'two bytes that are no zlib header, then deflate data');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: 'FlateDecode', data: concat([0x78, 0xbb], deflateRawSync(packet)) })), 'SecretXmpTitle', 'a header asking for a dictionary, skipped as any');
    eq(await titleOf((ctx) => xmpStream(ctx, null, { filter: ['ASCIIHexDecode', 'FlateDecode'], data: utf8(hex(deflateRawSync(packet)) + '>') })), '', 'the same rule in a later filter');
    // Zip bombs: 2 GB of zeros in about 2 MB. Each filter stops once past its limit (2 MB for the
    // last, 8 MB for one before it), so either is refused at once, before it fills memory.
    const bomb = zeroBomb(2048);
    for (const [what, filter] of [['Flate', '/FlateDecode'], ['Flate, then ASCIIHex', '[/FlateDecode /ASCIIHexDecode]']]) {
      const pdf = handPdf('/Author (A)', { xmp: { dict: `/Filter ${filter}`, data: bomb } });
      const t = await timed(page, url, 'read', { name: 'bomb.pdf', bytes: pdf });
      eq(t.out.fields, { title: '', author: 'A', subject: '', keywords: '' }, `a packet that inflates to 2 GB (${what}): not read`);
      ok(t.ms < 1000, `${what}: refused in ${Math.round(t.ms)} ms, not after inflating it all`);
    }
    // Saved with nothing to change, such a packet is kept as it is (as the app keeps it), and saving
    // doesn't inflate it either (pdf-lib's save reads the catalog's packet, but not here).
    const bombPdf = handPdf('/Author (A)', { xmp: { dict: '/Filter /FlateDecode', data: bomb } });
    const unchanged = await timed(page, url, 'save', { name: 'bomb.pdf', bytes: bombPdf }, {});
    ok(unchanged.ms < 1000, `saved in ${Math.round(unchanged.ms)} ms`);
    const keptDoc = await PDFDocument.load(unchanged.out.bytes, { updateMetadata: false });
    const keptXmp = keptDoc.context.lookup(keptDoc.catalog.get(N('Metadata')));
    eq([unchanged.out.droppedXmp, keptXmp?.contents.length], [false, bomb.length], 'the packet kept as it was');
    // UTF-16 XMP: patched, the packet is UTF-8 then and keeps what wasn't changed.
    const u16 = await withXmp((ctx) => xmpStream(ctx, null, { data: concat([0xfe, 0xff], utf16(CATALOG_XMP, true)) }));
    const out = await inspect((await save({ name: 'u.pdf', bytes: u16 }, { texts: { title: 'New' } })).bytes);
    ok(out.metadata.packet[0] === 0x3c, 'UTF-8 now');
    eq([readXmp(out.metadata.packet).title, readXmp(out.metadata.packet).author], ['New', 'SecretXmpAuthor'], 'patched');
    // A /Metadata that is no stream is left as it is.
    const dict = await withXmp((ctx) => ctx.obj({ Type: 'Metadata', Note: S('kept') }));
    const kept = await save({ name: 'd.pdf', bytes: dict }, { texts: { title: 'New' } });
    eq([(await inspect(kept.bytes)).metadata, kept.droppedXmp], ['not a stream', false], 'a /Metadata dictionary stays');
    console.log('ok XMP filters');
  }

  // Passwords, as the app treats them.
  {
    for (const [what, fixture] of [['AES-256', LOCKED], ['AES-128 with object streams', SMALL_AES128], ['RC4-128', SMALL_RC4]]) {
      const locked = fromBase64(fixture);
      eq(await failure(read({ name: 'l.pdf', bytes: locked })), 'PasswordError: Password needed', `${what}: needs its password`);
      eq(await failure(read({ name: 'l.pdf', bytes: locked, password: 'nope' })), 'PasswordError: Wrong password', `${what}: a wrong one`);
      const d = await read({ name: 'l.pdf', bytes: locked, password: 'user' });
      eq([d.fields.title, d.fields.author, d.producer], ['SecretTitle', 'SecretAuthor Renée', 'SecretProducer'], `${what}: /Info read`);
      const out = await save({ name: 'l.pdf', bytes: locked, password: 'user' }, { texts: { keywords: 'k' } });
      const s = await inspect(out.bytes);
      eq([s.encrypted, out.passwordRemoved, s.info.Title.text, s.info.Keywords.text, s.id], [false, true, 'SecretTitle', 'k', await rawId(locked)],
        `${what}: saved without a password, /Info and /ID kept`);
    }
    // Only an owner password: opens without asking, and nothing to say of a password.
    const ownerOnly = fromBase64(SMALL_OWNER);
    eq((await read({ name: 'o.pdf', bytes: ownerOnly })).fields.title, 'SecretTitle', 'an owner password only');
    ok(!(await save({ name: 'o.pdf', bytes: ownerOnly }, { texts: { title: 'T' } })).passwordRemoved, 'no password to remove');
    // Encrypted, but not the XMP (EncryptMetadata false), with the trailer in a cross-reference stream.
    const r4 = fromBase64(PLAIN_XMP_R4);
    const d = await read({ name: 'r4.pdf', bytes: r4, password: 'user' });
    eq([d.fields.title, d.fields.subject], ['PlainXmpTitle', 'PlainSubject'], 'XMP in the clear, /Info from a cross-reference stream');
    const out = await save({ name: 'r4.pdf', bytes: r4, password: 'user' }, { texts: { author: 'Me' } });
    const s = await inspect(out.bytes);
    eq([out.droppedXmp, readXmp(s.metadata.packet).title, readXmp(s.metadata.packet).author, s.info.Subject.text, s.id[0]],
      [false, 'PlainXmpTitle', 'Me', 'PlainSubject', '31415926535897932384626433832795'], 'patched, /Info and /ID kept');
    // The same in AES-256 (R6), its trailer a plain one.
    const r6 = fromBase64(PLAIN_XMP_R6);
    eq((await read({ name: 'r6.pdf', bytes: r6, password: 'user' })).fields.title, 'PlainXmpTitle', 'AES-256, XMP in the clear');
    const out6 = await inspect((await save({ name: 'r6.pdf', bytes: r6, password: 'user' }, { texts: { title: 'New' } })).bytes);
    eq([readXmp(out6.metadata.packet).title, out6.info.Title.text, out6.info.Subject.text], ['New', 'New', 'PlainSubject'], 'AES-256, patched');
    // Remove all info of a PDF whose XMP was in the clear.
    const gone = await save({ name: 'r4.pdf', bytes: r4, password: 'user' }, { removeAll: true });
    ok(!latin1(gone.bytes).includes('PlainXmpTitle') && !latin1(gone.bytes).includes('PlainSubject'), 'removed');
    // Encrypted with its metadata (the default), but the XMP stream left in the clear, starting
    // "<?xpacket ": PDFBox doesn't decrypt such a stream, and neither does this engine.
    const clear = await (async () => {
      const doc = await PDFDocument.load(fromBase64(LOCKED), { ignoreEncryption: true, updateMetadata: false });
      const ctx = doc.context;
      ok(!ctx.lookup(ctx.trailerInfo.Encrypt).has(N('EncryptMetadata')), 'LOCKED encrypts its metadata');
      const ref = doc.catalog.get(N('Metadata'));
      const stream = ctx.lookup(ref);
      stream.dict.delete(N('Filter'));
      stream.dict.delete(N('DecodeParms'));
      ctx.assign(ref, PDFRawStream.of(stream.dict, utf8(CATALOG_XMP.replace('SecretXmpTitle', 'ClearXmpTitle'))));
      ctx.lookup(ctx.trailerInfo.Info).delete(N('Title'));
      return doc.save(SAVE);
    })();
    eq((await read({ name: 'c.pdf', bytes: clear, password: 'user' })).fields.title, 'ClearXmpTitle', 'an XMP packet in the clear in a PDF that encrypts its metadata');
    const clearSaved = await save({ name: 'c.pdf', bytes: clear, password: 'user' }, { texts: { author: 'Me' } });
    const cs = await inspect(clearSaved.bytes);
    eq([clearSaved.droppedXmp, readXmp(cs.metadata.packet).title, readXmp(cs.metadata.packet).author], [false, 'ClearXmpTitle', 'Me'], 'and patched');
    // Only an owner password, opened with none or with "" (the app's PdfInput.password is "" when
    // none is needed), its trailer a cross-reference stream: its /Info read and kept whole.
    const ownerObjStm = fromBase64(SMALL_OWNER_OBJSTM);
    const ownerId = await rawId(ownerObjStm);
    for (const password of [undefined, '']) {
      const what = `owner password only, opened with ${JSON.stringify(password)}`;
      const o = await read({ name: 'o.pdf', bytes: ownerObjStm, password });
      eq([o.fields.title, o.fields.author, o.producer], ['SecretTitle', 'SecretAuthor Renée', 'SecretProducer'], `${what}: /Info read`);
      const out = await save({ name: 'o.pdf', bytes: ownerObjStm, password }, { texts: { author: 'Me' } });
      const so = await inspect(out.bytes);
      eq([Object.keys(so.info).sort(), so.info.Title.text, so.info.Author.text, so.info.Producer.text, so.id, out.passwordRemoved],
        [['Author', 'Producer', 'Title'], 'SecretTitle', 'Me', 'SecretProducer', ownerId, undefined], `${what}: /Info and /ID kept`);
    }
    // Encrypted strings written as literal strings, as Acrobat writes them: pdf-lib keeps such a
    // string decrypted as its bytes themselves, which are read here as written and saved escaped.
    // In object streams, encrypted with them, strings are written as any are (and pdf-lib reads them so).
    for (const [what, fixture, literal] of [['RC4-128', STRINGS_RC4, true], ['AES-128', STRINGS_AES128, true], ['AES-128 in object streams', STRINGS_AES128_OBJSTM, false]]) {
      const locked = literal ? await asLiteral(fromBase64(fixture)) : fromBase64(fixture);
      ok(!literal || /\/Title \(/.test(latin1(locked)), `${what}: the title is a literal string`);
      const ls = await read({ name: 's.pdf', bytes: locked, password: 'user' });
      eq([ls.fields.title, ls.fields.author, ls.fields.subject], ['山田 (draft) \\ end', 'a\\b(c x)y)', 'ok subject'], `${what}: literal strings read`);
      const out = await save({ name: 's.pdf', bytes: locked, password: 'user' }, { texts: { keywords: 'k' } });
      const sl = await inspect(out.bytes);
      eq([sl.info.Title.text, sl.info.Author.text, sl.info.Subject.text, sl.info.Keywords.text, sl.bookmark?.title],
        ['山田 (draft) \\ end', 'a\\b(c x)y)', 'ok subject', 'k', '(Chapter) \\ 1'], `${what}: saved, every string as it was`);
      eq((await pdfjsView(page, out.bytes)).title, '山田 (draft) \\ end', `${what}: pdf.js reads the title saved`);
      const removed = await inspect((await save({ name: 's.pdf', bytes: locked, password: 'user' }, { removeAll: true })).bytes);
      eq([removed.info, removed.bookmark?.title], [null, '(Chapter) \\ 1'], `${what}: Remove all keeps the bookmark's text`);
    }
    console.log('ok passwords');
  }

  // Damaged files.
  {
    const notPdf = { name: 'x.pdf', bytes: utf8('this is not a PDF at all') };
    eq(await failure(read(notPdf)), 'UserError: pdf_import_failed', 'not a PDF: read');
    eq(await failure(save(notPdf, { texts: { title: 'T' } })), 'UserError: pdf_import_failed', 'not a PDF: save');
    eq(await failure(read({ name: 'h.pdf', bytes: utf8('%PDF-1.4\n') })), 'UserError: pdf_import_failed', 'a header and nothing more');
    const noPages = await changed(source, (doc, ctx) => { doc.catalog.set(N('Pages'), ctx.register(ctx.obj({ Type: 'Pages', Kids: [], Count: 0 }))); });
    eq(await failure(read({ name: 'n.pdf', bytes: noPages })), 'UserError: pdf_import_failed', 'no pages');
    // A page tree that leads back into itself, its page without /Type: read as viewers read it, and saved mended.
    const loop = await changed(source, (doc, ctx) => {
      const tree = ctx.nextRef();
      const pageRef = doc.getPages()[0].ref;
      const page = ctx.lookup(pageRef);
      page.delete(N('Type'));
      page.set(N('Parent'), tree);
      ctx.assign(tree, ctx.obj({ Type: 'Pages', Kids: [pageRef, tree], Count: 1 }));
      doc.catalog.set(N('Pages'), tree);
    });
    eq((await read({ name: 'loop.pdf', bytes: loop })).pageCount, 1, 'a looping tree: one page');
    const mended = await save({ name: 'loop.pdf', bytes: loop }, { texts: { title: 'Mended' } });
    const m = await inspect(mended.bytes);
    eq([mended.pageCount, m.pageCount, m.info.Title.text], [1, 1, 'Mended'], 'saved with a sound tree');
    // Cut short: either read or refused as damaged, never another error.
    for (const at of [0.3, 0.6, 0.9]) {
      const cut = source.subarray(0, Math.floor(source.length * at));
      const e = await failure(read({ name: 'cut.pdf', bytes: cut }));
      ok(e === null || e === 'UserError: pdf_import_failed', `cut at ${at}: ${e}`);
    }
    console.log('ok damaged files');
  }

  // Usugami's mark: left on when reading, taken off a PDF made (the result screen puts it on).
  {
    const marked = await runInPage(page, url, 'app/js/engine/page-mark.js', 'markPdf', source, { size: 20, opacity: 30 });
    eq((await read({ name: 'm.pdf', bytes: marked })).fields.title, 'SecretTitle', 'a marked PDF reads');
    const out = await save({ name: 'm.pdf', bytes: marked }, { texts: { title: 'T' } });
    const has = await page.evaluate(async ({ src, data }) => {
      const { hasMark } = await import(src);
      const { PDFDocument } = await import(src.replace('engine/page-mark.js', 'lib/pdf-lib.js'));
      return hasMark(await PDFDocument.load(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { updateMetadata: false }));
    }, { src: new URL('app/js/engine/page-mark.js', url).href, data: b64(out.bytes) });
    eq(has, false, 'no mark on the PDF made');
    console.log('ok mark');
  }

  // Names, progress and Cancel.
  {
    eq((await save({ name: 'Report.pdf', bytes: source }, { texts: { title: 'T' } })).name, 'Report_info.pdf', 'the default name');
    eq((await save({ name: 'Report.pdf', bytes: source }, { texts: { title: 'T' }, name: 'a/b' })).name, 'a_b.pdf', 'a name made safe');
    eq((await save({ name: 'Report.pdf', bytes: source }, { texts: { title: 'T' }, name: '  ' })).name, 'Document_info.pdf', 'nothing left of the name');
    eq((await save({ bytes: source }, { texts: { title: 'T' } })).name, 'Usugami_info.pdf', 'a PDF without a name');
    const input = { name: 'Report.pdf', bytes: source };
    const run = await withHooks(page, url, 'save', input, { texts: { title: 'T' } });
    eq([run.error, run.progress], [null, [[0, 3], [1, 3], [2, 3], [3, 3]]], 'progress');
    eq((await withHooks(page, url, 'save', input, { removeAll: true }, { abortAt: 'before' })).error, 'CancelledError: Cancelled', 'cancelled before');
    eq((await withHooks(page, url, 'read', input, {}, { abortAt: 'before' })).error, 'CancelledError: Cancelled', 'reading cancelled');
    // Cancelled while Remove all info walks a PDF of many objects.
    const many = await changed(source, (doc, ctx) => {
      const list = [];
      for (let i = 0; i < 5000; i++) list.push(ctx.register(ctx.obj({ PieceInfo: { App: { Private: S(`p${i}`) } } })));
      doc.catalog.set(N('Extra'), ctx.obj(list));
    });
    const cancelled = await withHooks(page, url, 'save', { name: 'many.pdf', bytes: many }, { removeAll: true }, { abortAt: 1 });
    eq(cancelled.error, 'CancelledError: Cancelled', 'cancelled while changing');
    // The walk itself asks for Cancel, every 1000 objects (over 5000 here), and stops when told.
    const walked = await withHooks(page, url, 'save', { name: 'many.pdf', bytes: many }, { removeAll: true }, { walkReads: Infinity });
    ok(walked.error === null && walked.reads >= 5, `the walk asks ${walked.reads} times`);
    const stopped = await withHooks(page, url, 'save', { name: 'many.pdf', bytes: many }, { removeAll: true }, { walkReads: 2 });
    eq([stopped.error, stopped.reads, stopped.progress], ['CancelledError: Cancelled', 2, [[0, 3], [1, 3]]], 'cancelled in the walk, at its second check');
    const all = await save({ name: 'many.pdf', bytes: many }, { removeAll: true });
    eq(leftovers((await inspect(all.bytes)).doc), [], 'every one of 5000 objects stripped');
    console.log('ok names, progress, cancel');
  }
}

/** The main cases in Firefox and WebKit. */
async function otherBrowserTests(page, url, browser) {
  const read = (input, options = {}) => runInPage(page, url, ENGINE, 'readDocumentInfo', input, options);
  const save = (input, options = {}) => runInPage(page, url, ENGINE, 'saveDocumentInfo', input, options);
  const source = await infoPdf();
  const d = await read({ name: 'info.pdf', bytes: source });
  eq([d.fields.author, d.created.millis, d.version], ['SecretAuthor Renée', Date.parse('2026-11-12T10:00:12Z'), '1.7'], `${browser}: read`);
  const locked = fromBase64(LOCKED);
  const out = await save({ name: 'locked.pdf', bytes: locked, password: 'user' }, { texts: { title: 'नमस्ते 世界 😀', author: '' } });
  const s = await inspect(out.bytes);
  eq([s.encrypted, s.info.Title.text, 'Author' in s.info, readXmp(s.metadata.packet).title], [false, 'नमस्ते 世界 😀', false, 'नमस्ते 世界 😀'], `${browser}: saved`);
  const removed = await inspect((await save({ name: 'info.pdf', bytes: source }, { removeAll: true })).bytes);
  eq([removed.info, leftovers(removed.doc)], [null, []], `${browser}: removed`);
  const r4 = fromBase64(PLAIN_XMP_R4);
  eq((await read({ name: 'r4.pdf', bytes: r4, password: 'user' })).fields, { title: 'PlainXmpTitle', author: '', subject: 'PlainSubject', keywords: '' }, `${browser}: XMP in the clear`);
  ok((await read({ name: 's.pdf', bytes: await signed(source) })).signed, `${browser}: signed`);
  console.log(`ok ${browser}`);
}

await withPage(async (page, url) => {
  await page.goto(url + 'app/vendor/VERSIONS.json');
  await engineTests(page, url);
});
for (const browser of ['firefox', 'webkit']) {
  await withPage(async (page, url) => {
    await page.goto(url + 'app/vendor/VERSIONS.json');
    await otherBrowserTests(page, url, browser);
  }, { browser });
}
console.log(`docinfo: ${checks} checks passed in ${Math.round((Date.now() - started) / 1000)} s`);
