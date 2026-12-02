// Compress PDF (engine/compress.js): images shrunk to the level's resolution for the space they
// fill (followed through transforms, form XObjects and reuse), stored again as JPEG (grey ones in
// one component, soft masks kept), text and drawings untouched, never bigger, the original kept
// when nothing can be saved (but never for a PDF that had a password). Checked by reading the
// results back with pdf-lib (image sizes, filters, colour spaces, masks), pdf.js (text) and by
// rendering before and after with pdf.js and comparing pixels. Black and white (every colour turned
// gray, text staying text): the app's GrayMathTest, ContentGrayTest, GrayPixelsTest, MeshGrayTest
// and GrayDeviceTest, ported.
//
//   node tests/compress.test.mjs
import { withPage, assert, saveOutput, fixture } from './harness.mjs';
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFRawStream, PDFHexString, PDFString, StandardFonts,
  decodePDFRawStream,
} from '../site/app/js/lib/pdf-lib.js';
import { zlibSync } from '../site/app/js/lib/fflate.js';
import {
  savedPercent, targetSize, maxDimensionFor, defaultCompressName, LEVELS, compressNotes, compressDetail, grayDetail,
} from '../site/app/js/engine/compress.js';
import { UserError, CancelledError } from '../site/app/js/core/errors.js';
import {
  lzwDecode, runLengthDecode, asciiHexDecode, ascii85Decode, predictorSink, unfilterPng, decodeAll, filtersOf,
} from '../site/app/js/engine/compress/filters.js';
import { scanContent, OP_SAVE, OP_RESTORE, OP_TRANSFORM, OP_DRAW } from '../site/app/js/engine/compress/content.js';
import { colourSpaceOf, examine } from '../site/app/js/engine/compress/image.js';
import { transformsAgree, jpegForDecoding } from '../site/app/js/engine/compress/jpeg-source.js';
import { encodeGrayJpeg, filterRow } from '../site/app/js/engine/images/encode.js';
import { parseJpeg, withExifOrientation } from '../site/app/js/engine/images/jpeg.js';
import { runSync } from '../site/app/js/engine/images/canvas.js';
import { markPdf } from '../site/app/js/engine/page-mark.js';
import { MarkStyle, mayCarryMark } from '../site/app/js/engine/mark-layout.js';
import {
  GrayMath, GrayPixels, ColourError, pdfNumber, meshGray, GRAY, RGB, CMYK, ICC_CMYK, CalGraySpace, CalRgbSpace, LabSpace,
  IndexedSpace, TintSpace, NoneSpace, PatternSpace, UnknownSpace,
} from '../site/app/js/engine/compress/gray-math.js';
import {
  ContentGray, ContentParser, ContentError, numbersOf, lastName, firstName, endsEarly, mayEndEarly,
} from '../site/app/js/engine/compress/gray-content.js';
import { makeFunction, FunctionError } from '../site/app/js/engine/compress/gray-functions.js';
import { GrayPictures } from '../site/app/js/engine/compress/gray-pictures.js';
import { inlineData } from '../site/app/js/engine/compress/gray.js';

const A4 = [595.2756, 841.8898];
const near = (a, b, tolerance, msg) => assert(Math.abs(a - b) <= tolerance, `${msg}: ${a} vs ${b}`);
const same = (a, b, msg) => assert(JSON.stringify(a) === JSON.stringify(b), `${msg}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const N = (k) => PDFName.of(k);

// --- The app's CompressionTest (savedPercent) and the sizes images are kept at -----------------
{
  assert(savedPercent(1000, 1000) === null, 'no saving');
  assert(savedPercent(1000, 995) === null, 'under 1% does not count');
  assert(savedPercent(1000, 990) === 1, '1%');
  assert(savedPercent(1000, 500) === 50, '50%');
  assert(savedPercent(0, 0) === null, 'empty');
  assert(savedPercent(1000, 1200) === null, 'bigger');

  // The levels: the app's PdfCompression (200, 150, 100 dpi; JPEG quality 85, 68, 48).
  same(Object.fromEntries(Object.entries(LEVELS).map(([k, v]) => [k, [v.dpi, v.quality]])), { less: [200, 85], recommended: [150, 68], extreme: [100, 48] }, 'levels');

  // The app's cap: an A4 PDF at Recommended keeps at most A4's long side at 150 dpi (1753.9,
  // so 1753 pixels), at Extreme 1169; a Letter page at Less 2200; never more than 4000.
  assert(maxDimensionFor(A4[1], 150) === 1753, 'A4 at 150 dpi');
  assert(maxDimensionFor(792, 200) === 2200, 'Letter at 200 dpi');
  assert(maxDimensionFor(A4[1], 100) === 1169, 'A4 at 100 dpi');
  assert(maxDimensionFor(14400, 200) === 4000, 'at most 4000 pixels');
  assert(maxDimensionFor(0, 150) === 1, 'at least one pixel');

  // compressShrinksBigJpegs: photos filling an A4 page come out at most 1754 pixels long, their
  // shape kept. Drawn over the whole page the space they fill asks for no more than that.
  for (const [w, h] of [[5200, 4000], [3000, 2000]]) {
    const extent = Math.max(A4[0] / w, A4[1] / h);
    const [tw, th] = targetSize(w, h, extent, 150, 1754);
    assert(Math.max(tw, th) <= 1754, `${w}x${h} became ${tw}x${th}`);
    near(tw / th, w / h, 0.01, `${w}x${h} keeps its shape`);
  }
  // Drawn 4 x 2.67 inches: 600 x 400 at 150 dpi, 800 x 533 at 200, 400 x 266 at 100.
  same(targetSize(3000, 2000, 288 / 3000, 150, 1754), [600, 400], 'drawn small, Recommended');
  same(targetSize(3000, 2000, 288 / 3000, 200, 2339), [800, 533], 'drawn small, Less');
  same(targetSize(3000, 2000, 288 / 3000, 100, 1169), [400, 266], 'drawn small, Extreme');
  // Never enlarged; unknown placements (extent 0) only get the app's cap.
  same(targetSize(500, 400, 10, 150, 1754), [500, 400], 'never enlarged');
  same(targetSize(4000, 3000, 0, 150, 1754), [1754, 1315], 'unknown placement: the app\'s cap');
  same(targetSize(3, 3, 0.0001, 150, 1754), [1, 1], 'at least a pixel');

  assert(defaultCompressName({ name: 'Report.pdf' }) === 'Report_compressed', 'default name');
  assert(defaultCompressName({ name: '' }) === 'Usugami_compressed', 'default name without one');
  console.log('ok sizes and levels');
}

// --- What the result screen and the messages say (the app's ResultScreen and runCompress) -------
{
  const file = (originalSize, size, keptOriginal = false) => ({ originalSize, bytes: new Uint8Array(size), keptOriginal });
  same(compressDetail(file(1000, 380)), { key: 'compressed_from', originalSize: 1000, percent: 62 }, '62% smaller');
  same(compressDetail(file(1000, 1000, true)), { key: 'original_kept' }, 'original kept');
  same(compressDetail(file(1000, 996)), null, 'a password PDF no smaller: nothing under it');
  // One PDF.
  same(compressNotes([{ name: 'a.pdf', result: file(1000, 500) }]), [], 'smaller: nothing to say');
  same(compressNotes([{ name: 'a.pdf', result: file(1000, 1000, true) }]), [{ key: 'pdf_no_reduction', args: [] }], 'kept');
  same(compressNotes([{ name: 'a.pdf', result: file(1000, 1003) }]), [{ key: 'pdf_not_smaller', args: [] }], 'had a password, no smaller');
  same(compressNotes([{ name: 'a.pdf', error: new UserError('pdf_import_failed') }]), [{ key: 'pdf_import_failed', args: [] }], 'its error');
  same(compressNotes([{ name: 'a.pdf', error: new TypeError('x') }]), [{ key: 'pdf_process_failed', args: [] }], 'anything else');
  same(compressNotes([{ name: 'a.pdf', error: new CancelledError() }]), [], 'cancelled');
  // Several: those that failed, then those with a password that came out no smaller; kept ones say so under their names.
  same(compressNotes([
    { name: 'scan.pdf', result: file(1000, 300) },
    { name: 'compact.pdf', result: file(1000, 1000, true) },
    { name: 'broken.pdf', error: new UserError('pdf_import_failed') },
    { name: 'locked.pdf', result: file(1000, 1000) },
    { name: 'locked 2.pdf', result: file(1000, 1001) },
  ]), [
    { key: 'batch_failed', count: 1, args: [1, 'broken.pdf'] },
    { key: 'batch_not_smaller', count: 2, args: [2, 'locked.pdf, locked 2.pdf'] },
  ], 'several');
  // Black and white (the app's runCompress and runCompressAll): a part left in colour first, then
  // that a PDF made gray is no smaller; the line under a PDF names its pages left in colour.
  const gray = (originalSize, size, outcome, keptOriginal = false) => ({ ...file(originalSize, size, keptOriginal), gray: outcome });
  same(compressNotes([{ name: 'a.pdf', result: gray(1000, 1000, { changed: true, colorPages: [] }) }]), [{ key: 'pdf_gray_not_smaller', args: [] }], 'gray now, no smaller');
  same(compressNotes([{ name: 'a.pdf', result: gray(1000, 500, { changed: true, colorPages: [] }) }]), [], 'gray and smaller');
  same(compressNotes([{ name: 'a.pdf', result: gray(1000, 1000, { changed: true, colorPages: [2] }) }]), [{ key: 'pdf_gray_partial', args: [] }, { key: 'pdf_not_smaller', args: [] }], 'partly gray, no smaller');
  same(compressNotes([{ name: 'a.pdf', result: gray(1000, 1000, { changed: false, colorPages: [] }, true) }]), [{ key: 'pdf_no_reduction', args: [] }], 'no colour: kept as it was');
  same(compressNotes([
    { name: 'partly.pdf', result: gray(1000, 400, { changed: true, colorPages: [0] }) },
    { name: 'gray.pdf', result: gray(1000, 1000, { changed: true, colorPages: [] }) },
    { name: 'locked.pdf', result: file(1000, 1000) },
    { name: 'broken.pdf', error: new UserError('pdf_import_failed') },
  ]), [
    { key: 'batch_failed', count: 1, args: [1, 'broken.pdf'] },
    { key: 'batch_gray_partial', count: 1, args: [1, 'partly.pdf'] },
    { key: 'batch_gray_not_smaller', count: 1, args: [1, 'gray.pdf'] },
    { key: 'batch_not_smaller', count: 1, args: [1, 'locked.pdf'] },
  ], 'several, with Black and white');
  same(grayDetail({ gray: { changed: true, colorPages: [1, 4, 5, 6] } }), { key: 'gray_color_left', count: 4, args: [4, '2,5-7'] }, 'pages left in colour');
  same(grayDetail({ gray: { changed: true, colorPages: [0, 2, 4, 6, 8, 10, 12, 14, 16, 17] } }).args[1], '1,3,5,7,9,11,13,15\u2026', 'cut after eight');
  assert(grayDetail({ gray: { changed: true, colorPages: [] } }) === null && grayDetail({ gray: null }) === null, 'nothing to say');
  console.log('ok notes');
}

// --- Black and white: the app's GrayMathTest, ContentGrayTest, GrayPixelsTest and MeshGrayTest ---
{
  const close = (a, b, tolerance, msg) => assert(Math.abs(a - b) <= tolerance, `${msg}: ${a} vs ${b}`);
  const f = Math.fround;

  // GrayMathTest.rgbIsRec601LumaOnTheStoredValues
  assert(GrayMath.rgb(0, 0, 0) === 0 && GrayMath.rgb(1, 1, 1) === 1, 'rgb: black and white');
  assert(GrayMath.rgb(1, 0, 0) === 77 / 256 && GrayMath.rgb(0, 1, 0) === 150 / 256 && GrayMath.rgb(0, 0, 1) === 29 / 256, 'rgb: the weights');
  assert(GrayMath.rgb(2, -1, NaN) === 77 / 256, 'rgb: out of range kept in range, NaN counts as 0');
  assert(GrayMath.rgb8(255, 255, 255) === 255 && GrayMath.rgb8(0, 0, 0) === 0, 'rgb8: white stays 255');
  for (let r = 0; r <= 255; r += 15) for (let g = 0; g <= 255; g += 17) for (let b = 0; b <= 255; b += 51) {
    close(GrayMath.rgb8(r, g, b), 255 * GrayMath.rgb(r / 255, g / 255, b / 255), 0.5 + 1e-4, `rgb8 ${r} ${g} ${b}`);
  }
  // cmykKeepsBlackExactAndDarkInksApart
  assert(GrayMath.cmyk(0, 0, 0, 1) === 0 && GrayMath.cmyk(0, 0, 0, 0) === 1, 'cmyk: black ink alone, no ink');
  close(GrayMath.cmyk(0, 0, 0, 0.25), 0.75, 1e-6, 'cmyk: a quarter black');
  for (const [c, m, y] of [[1, 0, 0], [0.2, 0.5, 0.9], [0.7, 0.1, 0.3]]) close(GrayMath.cmyk(c, m, y, 0), GrayMath.rgb(1 - c, 1 - m, 1 - y), 1e-6, `cmyk ${c} ${m} ${y} as rgb`);
  const darkBlue = GrayMath.cmyk(1, 0.8, 0, 0.3);
  assert(darkBlue > GrayMath.cmyk(0, 0, 0, 1) && darkBlue < GrayMath.cmyk(1, 0.8, 0, 0), 'cmyk: dark inks apart');
  assert(GrayMath.cmyk(1, 1, 1, 1) === 0, 'cmyk: all inks');
  // labIsTheSrgbGrayOfItsLightness
  close(GrayMath.lab(0), 0, 1e-6, 'lab 0');
  close(GrayMath.lab(50), 0.466, 0.001, 'lab 50');
  close(GrayMath.lab(100), 1, 1e-5, 'lab 100');
  for (let l = 0, last = -1; l <= 100; l++) {
    assert(GrayMath.lab(l) > last, `lab rises at ${l}`);
    last = GrayMath.lab(l);
  }
  // gammaOf22LeavesAValueAndOf1BrightensIt
  for (const v of [0, 0.2, 0.5, 0.9, 1]) close(GrayMath.gamma(v, 2.2), v, 1e-6, `gamma 2.2 of ${v}`);
  assert(GrayMath.gamma(0.5, 1) > 0.5 && GrayMath.gamma(0, 1) === 0 && GrayMath.gamma(1, 1) === 1, 'gamma 1');
  assert(GrayMath.gamma(0.5, 0) === GrayMath.gamma(0.5, 1), 'a gamma that is no positive number counts as 1');
  // spacesHaveTheirComponentsInitialColoursAndDecodes
  same([GRAY.components, RGB.components, CMYK.components], [1, 3, 4], 'components');
  same(RGB.initial, [0, 0, 0], 'RGB starts black');
  same(CMYK.initial, [0, 0, 0, 1], 'CMYK starts black');
  same(ICC_CMYK.initial, [0, 0, 0, 0], 'ICC CMYK starts with no ink');
  assert(ICC_CMYK.gray(ICC_CMYK.initial) === 1 && CMYK.gray(CMYK.initial) === 0, 'initial grays');
  assert(ICC_CMYK.gray([0.1, 0.2, 0.3, 0.4]) === CMYK.gray([0.1, 0.2, 0.3, 0.4]), 'ICC CMYK is CMYK');
  const spot = new TintSpace(1, CMYK, (c) => [0, 0.6 * c[0], c[0], 0]);
  same(spot.initial, [1], 'a spot colour starts at full tint');
  assert(spot.gray(spot.initial) === GrayMath.cmyk(0, 0.6, 1, 0), 'full tint');
  const lab = new LabSpace(-128, 127, -50, 50);
  same(lab.defaultDecode(8), [0, 100, -128, 127, -50, 50], 'Lab decode');
  same(lab.initial, [0, 0, 0], 'Lab starts at L* 0');
  same(new IndexedSpace(RGB, new Float32Array(256)).defaultDecode(8), [0, 255], 'Indexed decode, 8 bits');
  same(new IndexedSpace(RGB, new Float32Array(16)).defaultDecode(4), [0, 15], 'Indexed decode, 4 bits');
  same(RGB.defaultDecode(8), [0, 1, 0, 1, 0, 1], 'RGB decode');
  // aPaletteHoldsTheGrayOfEachEntryAndKeepsItsIndexInRange
  const rgbPalette = IndexedSpace.of(RGB, 2, Uint8Array.from([0, 0, 0, 255, 0, 0, 0, 0, 255]));
  assert(rgbPalette.grays.length === 3 && rgbPalette.gray([0]) === 0, 'palette: black first');
  close(rgbPalette.gray([1]), 77 / 256, 1e-6, 'palette: red');
  close(rgbPalette.gray([2]), 29 / 256, 1e-6, 'palette: blue');
  close(rgbPalette.gray([7]), 29 / 256, 1e-6, 'palette: past the end is the last');
  assert(rgbPalette.gray([-3]) === 0, 'palette: before the start is the first');
  const cmykPalette = IndexedSpace.of(CMYK, 1, Uint8Array.from([0, 0, 0, 255, 0, 0, 0, 0]));
  assert(cmykPalette.gray([0]) === 0 && cmykPalette.gray([1]) === 1, 'CMYK palette');
  assert(IndexedSpace.of(CMYK, 3, Uint8Array.from([0, 0, 0, 255])).gray([3]) === 1, 'a table cut short reads no ink');
  close(IndexedSpace.of(new LabSpace(-100, 100, -100, 100), 0, Uint8Array.from([255, 0, 0])).gray([0]), 1, 1e-5, 'Lab palette entries are bytes on L* 0 to 100');
  // aTintGoesThroughItsFunctionToTheAlternate
  const redTint = new TintSpace(1, RGB, (c) => [1, 1 - c[0], 1 - c[0]]);
  assert(redTint.gray([0]) === 1, 'tint 0: white');
  close(redTint.gray([1]), 77 / 256, 1e-6, 'tint 1: red');
  close(new TintSpace(2, RGB, (c) => [c[0]]).gray([1, 0]), 77 / 256, 1e-6, 'fewer values than the alternate takes read 0');
  assert(new TintSpace(1, GRAY, () => [NaN]).gray([1]) === 0, 'NaN from a damaged function is 0');
  // grayAndLinearSpaces
  assert(GRAY.isGray && new CalGraySpace(1.8).isGray && IndexedSpace.of(GRAY, 3, Uint8Array.from([0, 85, 170, 255])).isGray, 'gray spaces');
  assert(!IndexedSpace.of(RGB, 0, Uint8Array.from([0, 0, 0])).isGray && !RGB.isGray && !new TintSpace(1, GRAY, (c) => c).isGray, 'spaces not gray');
  assert(RGB.linear && ![GRAY, CMYK, ICC_CMYK, new CalRgbSpace([1, 1, 1]), new LabSpace(-100, 100, -100, 100)].some((s) => s.linear), 'only RGB is linear');
  close(new CalRgbSpace([2.2, 2.2, 2.2]).gray([0.2, 0.4, 0.6]), GrayMath.rgb(0.2, 0.4, 0.6), 1e-6, 'CalRGB of gamma 2.2 is RGB');
  same([pdfNumber(77 / 256), pdfNumber(0.5), pdfNumber(0), pdfNumber(1), pdfNumber(-0.25), pdfNumber(0.00004)], ['0.3008', '0.5', '0', '1', '-0.25', '0'], 'numbers as the app writes them');
  console.log('ok gray math and spaces');

  // ContentGrayTest
  const resources = {
    Icc: RGB, Icc4: ICC_CMYK, Spot: spot, Cal: new CalGraySpace(1.8), NoInk: new NoneSpace(1), Odd: new UnknownSpace(3),
    P: new PatternSpace(RGB), PGray: new PatternSpace(GRAY), POdd: new PatternSpace(new UnknownSpace(3)),
  };
  let patternsMade = 0;
  const content = (fill = GRAY, stroke = GRAY, defaults = {}) => new ContentGray((name) => {
    if (name in defaults) return defaults[name];
    switch (name) {
      case 'DeviceGray': return GRAY;
      case 'DeviceRGB': return RGB;
      case 'DeviceCMYK': return CMYK;
      case 'Pattern': return new PatternSpace(null);
      default: return resources[name] ?? null;
    }
  }, () => { patternsMade++; return 'UsugamiGrayPattern'; }, fill, stroke);
  // One operator with its operands, as written in a content stream: "1 0 0 rg", "/P1 scn", "(x) g".
  const op = (gray, text) => {
    const parts = text.split(' ');
    const operands = parts.slice(0, -1);
    const last = operands[operands.length - 1];
    const name = last?.startsWith('/') ? last.slice(1) : null;
    const rest = name != null ? operands.slice(0, -1) : operands;
    const numbers = rest.every((t) => t !== '' && Number.isFinite(Number(t))) ? rest.map(Number) : null;
    return gray.rewrite(parts[parts.length - 1], numbers, name);
  };
  const n = (gray) => pdfNumber(gray);
  {
    const gray = content();
    same([op(gray, '1 0 0 rg'), op(gray, '0 0 1 RG'), op(gray, '0 0 0 rg'), op(gray, '1 1 1 rg'), op(gray, '0 0 0 1 k'), op(gray, '0 0 0 0 K'), op(gray, '0 0 0 0.25 K')],
      ['0.3008 g', '0.1133 G', '0 g', '1 g', '0 g', '1 G', '0.75 G'], 'device colours become gray');
    assert(gray.changed && !gray.failed, 'changed, not failed');
    const plain = content();
    for (const t of ['0.5 g', '0.25 G', '0.5 sc', '/DeviceGray cs', '0.2 0.4 0.6 0.5 re', 'BT']) assert(op(plain, t) === null, `kept: ${t}`);
    assert(!plain.changed && !plain.failed && plain.kept.size === 0, 'grays stay');
  }
  {
    const c = content();
    assert(op(c, '/Icc cs') === '0 g', 'an ICC RGB space starts black');
    assert(op(c, '0 1 0 sc') === `${n(150 / 256)} g` && op(c, '0 1 0 scn') === '0.5859 g', 'then its colours');
    assert(op(c, '/Spot CS') === `${n(GrayMath.cmyk(0, 0.6, 1, 0))} G`, 'a spot colour starts at full tint');
    assert(op(c, '0.5 SCN') === `${n(GrayMath.cmyk(0, 0.3, 0.5, 0))} G` && op(c, '0.5 SC') === `${n(GrayMath.cmyk(0, 0.3, 0.5, 0))} G`, 'half tint');
    assert(op(c, '1 0 0 sc') === '0.3008 g' && c.fill === RGB && c.stroke === spot, 'the fill side kept its own space');
    same([op(c, '/Icc4 cs'), op(c, '/DeviceCMYK cs'), op(c, '/DeviceRGB cs')], ['1 g', '0 g', '0 g'], 'initial colours');
    assert(!c.failed, 'no failure');
  }
  {
    const c = content();
    assert(op(c, 'Q') === null && op(c, '0.5 sc') === null && op(c, '1 0 0 rg') === '0.3008 g' && op(c, 'q') === null, 'q and Q');
    assert(op(c, '0 0 0 1 k') === '0 g' && op(c, '0 0 0 1 sc') === '0 g' && c.fill === CMYK, 'k inside q');
    op(c, 'Q');
    assert(c.fill === RGB && op(c, '0 0 1 sc') === '0.1133 g', 'Q puts RGB back');
    op(c, 'Q');
    assert(c.fill === RGB, 'a Q with nothing saved does nothing');
  }
  {
    const c = content();
    op(c, '1 0 0 rg');
    for (let i = 0; i < 100000; i++) op(c, 'q');
    op(c, '/Cal cs');
    op(c, 'q');
    op(c, '/Icc4 CS');
    for (let i = 0; i < 3; i++) op(c, 'q');
    for (let i = 0; i < 4; i++) op(c, 'Q');
    assert(c.fill.kind === 'calGray' && c.stroke === GRAY, 'deep nesting, level by level');
    op(c, 'Q');
    assert(c.fill === RGB, 'back to RGB');
    for (let i = 0; i < 99999; i++) op(c, 'Q');
    assert(c.fill === RGB, 'still RGB');
  }
  {
    patternsMade = 0;
    const c = content();
    same([op(c, '/P cs'), op(c, '1 0 0 /Dots scn'), op(c, '/P CS'), op(c, '0 0 1 /Dots SCN')],
      ['/UsugamiGrayPattern cs', '0.3008 /Dots scn', '/UsugamiGrayPattern CS', '0.1133 /Dots SCN'], 'uncoloured patterns');
    assert(op(c, '/Tile scn') === null && op(c, '1 0 0 scn') === null && op(c, '1 0 0 /Dots sc') === null && !c.failed, 'what a pattern space keeps');
    assert(patternsMade === 1, 'the gray pattern space made once');
    // A name that needs escaping comes out as PDF writes it (names here are their bytes, one character each).
    assert(c.rewrite('scn', [1, 0, 0], 'Dots (1)\xC3\xA9') === '0.3008 /Dots#20#281#29#C3#A9 scn', 'an escaped name');
    const coloured = content();
    for (const t of ['/Pattern cs', '/P1 scn', '/PGray cs', '0.5 /P2 scn']) assert(op(coloured, t) === null, `coloured: ${t}`);
    assert(!coloured.changed && [...coloured.kept].join() === 'PGray', 'coloured patterns kept');
  }
  {
    const c = content();
    for (const t of ['/Cal cs', '0.5 sc', '/NoInk CS', '1 SCN']) assert(op(c, t) === null, `kept: ${t}`);
    assert(!c.failed && !c.changed, 'gray and /None kept, no failure');
    for (const t of ['/Odd cs', '1 0 0 sc', '0.5 sc']) assert(op(c, t) === null, `unreadable: ${t}`);
    assert(c.failed, 'an unreadable space fails');
    same([...c.kept].sort(), ['Cal', 'NoInk', 'Odd'], 'kept by name');
    const odd = content();
    assert(op(odd, '/POdd cs') === null && op(odd, '1 0 0 /Dots scn') === null && odd.failed && [...odd.kept].join() === 'POdd', 'a pattern over an unreadable base');
  }
  {
    const c = content();
    same([op(c, '1 0 0 rg'), op(c, '0 0 1 sc'), op(c, '0 0 0 1 k')], ['0.3008 g', '0.1133 g', '0 g'], 'rg sets DeviceRGB');
    assert(c.fill === CMYK && op(content(c.fill, c.stroke), '0 0 0 0 sc') === '1 g', 'a form starts in CMYK');
  }
  {
    const c = content();
    same([op(c, '/DeviceGray cs'), op(c, '1 0 0 sc'), op(c, '0 0 0 1 sc'), op(c, '/Icc cs'), op(c, '0.5 sc')], [null, '0.3008 g', '0 g', '0 g', '0.5 g'], 'a count that does not fit is read by the count');
    assert(!c.failed && op(c, '0.5 0.5 sc') === null && c.failed, 'two numbers can\'t be read');
    const missing = content();
    assert(op(missing, '/Missing cs') === null && !missing.failed, 'a missing space is no failure');
    same([op(missing, '0.5 scn'), op(missing, '1 0 0 scn'), op(missing, '/P1 scn')], ['0.5 g', '0.3008 g', null], 'its colours by their count');
    assert(!missing.failed && missing.kept.size === 0, 'nothing kept');
  }
  {
    const c = content();
    for (const t of ['1 0 rg', '(x) 1 0 0 rg', '1 0 0 /X rg', 'g', 'cs', '(x) sc']) assert(op(c, t) === null, `operands it doesn't take: ${t}`);
    assert(!c.failed && !c.changed && c.fill === GRAY, 'kept operators change no space');
    assert(op(c, '5 1 0 0 rg') === '0.3008 g', 'more numbers: the last ones count');
  }
  {
    assert(op(content(RGB), '0 0 1 sc') === '0.1133 g' && op(content(RGB), '0.5 SC') === null, 'a form starts with its caller\'s spaces');
    assert(op(content(new PatternSpace(RGB)), '1 0 0 /Dots scn') === '0.3008 /Dots scn', 'and its pattern space');
  }
  {
    const cal = content(GRAY, GRAY, { DeviceRGB: new CalRgbSpace([1, 1, 1]) });
    const expected = n(GrayMath.rgb(GrayMath.gamma(0.5, 1), GrayMath.gamma(0.5, 1), GrayMath.gamma(0.5, 1)));
    assert(op(cal, '0.5 0.5 0.5 rg') === `${expected} g` && op(cal, '0.5 0.5 0.5 sc') === `${expected} g`, 'DefaultRGB');
    assert(op(content(GRAY, GRAY, { DeviceCMYK: ICC_CMYK }), '/DeviceCMYK cs') === '1 g', 'DefaultCMYK of ICC CMYK starts with no ink');
    assert(op(content(GRAY, GRAY, { DeviceGray: spot }), '1 g') === `${n(GrayMath.cmyk(0, 0.6, 1, 0))} g`, 'a spot colour as DefaultGray');
    assert(op(content(GRAY, GRAY, { DeviceRGB: GRAY }), '1 0 0 rg') === '0.3008 g', 'a default space that doesn\'t fit');
    const unreadable = content(GRAY, GRAY, { DeviceRGB: new UnknownSpace(3) });
    assert(op(unreadable, '1 0 0 rg') === '0.3008 g' && op(unreadable, '/DeviceRGB cs') === '0 g' && !unreadable.failed, 'or can\'t be read');
  }
  {
    const c = content();
    assert(op(c, '2 2 2 rg') === '1 g' && op(c, '-1 -1 -1 RG') === '0 G', 'numbers out of range');
    const broken = new ContentGray(() => new TintSpace(1, GRAY, () => [NaN]), () => 'G0');
    assert(op(broken, '/S cs') === '0 g' && op(broken, '0.5 sc') === '0 g', 'a damaged tint');
  }
  console.log('ok gray content');

  // GrayPixelsTest
  const levels = (pixels, width, ...packed) => {
    const gray = new Uint8Array(width);
    pixels.row(Uint8Array.from(packed), width, gray);
    return [...gray];
  };
  {
    const samples = [0, 1, 37, 127, 128, 200, 254, 255];
    const rgb = [];
    for (const r of samples) for (const g of samples) for (const b of samples) rgb.push(r, g, b);
    const width = rgb.length / 3;
    const gray = new Uint8Array(width);
    new GrayPixels(RGB, 8).row(Uint8Array.from(rgb), width, gray);
    const general = new Uint8Array(width);
    new GrayPixels(new CalRgbSpace([2.2, 2.2, 2.2]), 8).row(Uint8Array.from(rgb), width, general);
    for (let x = 0; x < width; x++) {
      assert(gray[x] === GrayMath.rgb8(rgb[3 * x], rgb[3 * x + 1], rgb[3 * x + 2]), `8-bit RGB pixel ${x}`);
      assert(Math.abs(gray[x] - general[x]) <= 1, `the general path within a level, pixel ${x}`);
    }
    const cmyk = [];
    for (const c of samples) for (const m of samples) for (const y of samples) for (const k of [0, 77, 255]) cmyk.push(c, m, y, k);
    const w4 = cmyk.length / 4;
    for (const space of [CMYK, ICC_CMYK]) {
      const out = new Uint8Array(w4);
      new GrayPixels(space, 8, [0, 1, 0, 1, 0, 1, 0, 1]).row(Uint8Array.from(cmyk), w4, out);
      for (let x = 0; x < w4; x++) assert(out[x] === GrayMath.level(GrayMath.cmyk(cmyk[4 * x] / 255, cmyk[4 * x + 1] / 255, cmyk[4 * x + 2] / 255, cmyk[4 * x + 3] / 255)), `CMYK pixel ${x}`);
    }
  }
  same(levels(new GrayPixels(GRAY, 1), 10, 0b10100000, 0b01000000), [255, 0, 255, 0, 0, 0, 0, 0, 0, 255], '1 bit');
  same(levels(new GrayPixels(GRAY, 2), 5, 0b00011011, 0b11000000), [0, 85, 170, 255, 255], '2 bits');
  same(levels(new GrayPixels(GRAY, 4), 3, 0x12, 0x30), [17, 34, 51], '4 bits');
  same(levels(new GrayPixels(GRAY, 16), 2, 0x80, 0x00, 0xff, 0xff), [128, 255], '16 bits');
  same(levels(new GrayPixels(RGB, 4), 2, 0xf0, 0x00, 0x0f), [77, 29], 'RGB of 4 bits');
  same(levels(new GrayPixels(RGB, 16), 2, 0xff, 0xff, 0, 0, 0, 0, 0x80, 0, 0x80, 0, 0x80, 0), [77, 128], 'RGB of 16 bits');
  same([new GrayPixels(RGB, 1).rowBytes(3), new GrayPixels(GRAY, 4).rowBytes(3), new GrayPixels(RGB, 16).rowBytes(2), new GrayPixels(CMYK, 2).rowBytes(1)], [2, 2, 12, 1], 'rows start on a byte');
  {
    const pixels = new GrayPixels(GRAY, 1);
    const second = new Uint8Array(3);
    pixels.row(Uint8Array.from([0b10100000, 0b01000000]).subarray(pixels.rowBytes(3)), 3, second);
    same([...second], [0, 255, 0], 'the second row from its own byte');
  }
  same(levels(new GrayPixels(GRAY, 8, [1, 0]), 3, 0, 255, 128), [255, 0, 127], 'a /Decode');
  same(levels(new GrayPixels(RGB, 8, [1, 0, 1, 0, 1, 0]), 1, 255, 0, 0), [GrayMath.level(179 / 256)], 'inverted RGB: red reads as cyan');
  const labSpace = new LabSpace(-128, 127, -128, 127);
  same(levels(new GrayPixels(labSpace, 8), 3, 255, 128, 128, 0, 0, 255, 128, 0, 0), [255, 0, GrayMath.level(GrayMath.lab(f((128 * 100) / 255)))], 'Lab takes its own default');
  {
    const palette = IndexedSpace.of(RGB, 1, Uint8Array.from([255, 0, 0, 0, 0, 255]));
    same(levels(new GrayPixels(palette, 8), 4, 0, 1, 1, 0), [77, 29, 29, 77], 'a palette');
    same(levels(new GrayPixels(palette, 1), 4, 0b01100000), [77, 29, 29, 77], 'a palette of 1 bit');
    same(levels(new GrayPixels(palette, 8), 1, 200), [29], 'an index past the palette');
    same(levels(new GrayPixels(redTint, 8), 2, 0, 255), [255, 77], 'a spot colour');
    let calls = 0;
    const twoInks = new TintSpace(2, GRAY, (c) => { calls++; return [1 - Math.max(c[0], c[1])]; });
    const row = Array.from({ length: 2000 }, (_, i) => (i % 2 === 0 ? ((i / 2) % 5) * 60 : 0));
    const gray = new Uint8Array(1000);
    new GrayPixels(twoInks, 8).row(Uint8Array.from(row), 1000, gray);
    for (let x = 0; x < 1000; x++) assert(gray[x] === 255 - (x % 5) * 60, `two inks pixel ${x}`);
    assert(calls === 5, `five colours, each worked out once (${calls})`);
  }
  {
    const pixels = new GrayPixels(RGB, 8, null, [0, 10, 0, 10, 200, 255]);
    const row = [5, 5, 250, 5, 5, 100, 11, 5, 250, 0, 0, 200, 10, 10, 255, 1, 1, 1, 0, 0, 0, 3, 3, 199, 9, 9, 201];
    const masked = Uint8Array.from([0xff, 0xff, 0xff]);
    const gray = new Uint8Array(9);
    pixels.row(Uint8Array.from(row), 9, gray, masked);
    same([...masked], [0b10011000, 0b10000000, 0xff], 'a colour key marks the pixels inside every range');
    assert(gray[0] === GrayMath.rgb8(5, 5, 250), 'and still gives their gray');
    const general = new GrayPixels(IndexedSpace.of(RGB, 15, new Uint8Array(48)), 4, null, [3, 5]);
    const generalMask = new Uint8Array(1);
    general.row(Uint8Array.from([0x23, 0x45, 0x60]), 6, new Uint8Array(6), generalMask);
    same([...generalMask], [0b01110000], 'through the general path, 4 bits');
  }
  {
    const refused = (fn, msg) => {
      let thrown = null;
      try { fn(); } catch (e) { thrown = e; }
      assert(thrown instanceof ColourError, `${msg}: ${thrown}`);
    };
    refused(() => new GrayPixels(RGB, 3), '3 bits');
    refused(() => new GrayPixels(new UnknownSpace(3), 8), 'an unknown space');
    refused(() => new GrayPixels(new PatternSpace(RGB), 8), 'a pattern');
    refused(() => new GrayPixels(new NoneSpace(1), 8), '/None');
    refused(() => new GrayPixels(RGB, 8, [0, 1]), 'a short /Decode');
    refused(() => new GrayPixels(RGB, 8, null, [0, 1]), 'a short colour key');
    refused(() => new GrayPixels(RGB, 8).row(new Uint8Array(5), 2, new Uint8Array(2)), 'a short row');
    const shortTable = new TintSpace(1, GRAY, (c) => {
      const table = [1, 0];
      const i = Math.trunc(c[0] * 4);
      if (i >= table.length) throw new RangeError(`index ${i}`);
      return [table[i]];
    });
    refused(() => new GrayPixels(shortTable, 8), 'a tint transform that fails, one component');
    const twoInks = new TintSpace(2, GRAY, (c) => { if (c[1] > 0.5) throw new RangeError('1'); return [c[0]]; });
    const pixels = new GrayPixels(twoInks, 8);
    refused(() => pixels.row(Uint8Array.from([0, 255]), 1, new Uint8Array(1)), 'a tint transform that fails, two components');
    let thrown = null;
    try { new TintSpace(1, GRAY, () => { throw new CancelledError(); }).gray([1]); } catch (e) { thrown = e; }
    assert(thrown instanceof CancelledError, 'cancelling goes through a tint');
  }
  console.log('ok gray pixels');

  // MeshGrayTest
  {
    const rgbDecode = [0, 1, 0, 1, 0, 1];
    const rgbGray = (c) => GrayMath.rgb(c[0], c[1], c[2]);
    const max = (bits) => 2 ** bits - 1;
    const number = (out, value, bits) => { for (let i = bits / 8 - 1; i >= 0; i--) out.push(Math.floor(value / 2 ** (8 * i)) % 256); };
    const grayOf = (r, g, b, bits) => Math.floor(GrayMath.rgb(r / max(bits), g / max(bits), b / max(bits)) * max(bits) + 0.5);
    const convert = (type, coordinate, component, data, { flag = 8, components = 3, decode = rgbDecode, gray = rgbGray } = {}) => {
      const out = meshGray(type, flag, coordinate, component, components, decode, gray, Uint8Array.from(data));
      return out ? [...out] : null;
    };
    const mesh = (type, coordinate, component, flags, seed = 0x7f3a91c2) => {
      const input = [];
      const expected = [];
      const colours = [[max(component), 0, 0], [0, max(component), 0], [0, 0, max(component)], [Math.floor(max(component) / 3), Math.floor(max(component) / 2), 7]];
      let value = seed;
      let colour = 0;
      for (const flagValue of flags) {
        if (type !== 5) {
          input.push(flagValue);
          expected.push(flagValue);
        }
        const first = (flagValue & 3) === 0;
        const [points, count] = type <= 5 ? [1, 1] : type === 6 ? (first ? [12, 4] : [8, 2]) : (first ? [16, 4] : [12, 2]);
        for (let i = 0; i < points * 2; i++) {
          value = Number((BigInt(value) * 31n + 17n) & BigInt(max(coordinate)));
          number(input, value, coordinate);
          number(expected, value, coordinate);
        }
        for (let i = 0; i < count; i++) {
          const c = colours[colour++ % colours.length];
          for (const v of c) number(input, v, component);
          number(expected, grayOf(c[0], c[1], c[2], component), component);
        }
      }
      return [input, expected];
    };
    for (let type = 4; type <= 7; type++) for (const coordinate of [8, 16, 32]) for (const component of [8, 16]) {
      const flags = type === 4 ? [0, 0, 0, 1, 2, 2] : type === 5 ? [0, 0, 0, 0, 0, 0] : [0, 1, 2, 3, 0];
      const [data, expected] = mesh(type, coordinate, component, flags);
      same(convert(type, coordinate, component, data), expected, `mesh type ${type}, ${coordinate}/${component} bits`);
    }
    const [six, sixGray] = mesh(6, 8, 8, [0, 1]);
    assert(six.length === 1 + 24 + 12 + 1 + 16 + 6 && sixGray.length === 1 + 24 + 4 + 1 + 16 + 2, 'type 6 lengths');
    same(convert(6, 8, 8, six), sixGray, 'type 6');
    const [seven, sevenGray] = mesh(7, 16, 16, [0, 2]);
    assert(seven.length === 1 + 64 + 24 + 1 + 48 + 12 && sevenGray.length === 1 + 64 + 8 + 1 + 48 + 4, 'type 7 lengths');
    same(convert(7, 16, 16, seven), sevenGray, 'type 7');
    const [four, fourGray] = mesh(6, 8, 8, [4]);
    same(convert(6, 8, 8, four), fourGray, 'only the low two bits of a flag count');
    same(convert(4, 8, 8, [0, 10, 20, 0xff, 0, 0]), [0, 10, 20, 77], 'a red vertex');
    same(convert(5, 16, 16, [1, 2, 3, 4, 0xff, 0xff, 0, 0, 0, 0]), [1, 2, 3, 4, 19712 >> 8, 19712 & 0xff], 'a red vertex of 16 bits');
    same(convert(4, 8, 8, [0, 1, 2, 0, 0, 3, 4, 0xff, 0, 5, 6, 0x80], { components: 1, decode: [0.2, 0.6], gray: (c) => c[0] }),
      [0, 1, 2, 51, 0, 3, 4, 153, 0, 5, 6, GrayMath.level(f(0.2 + (128 * 0.4) / 255))], 'decode ranges');
    same(convert(5, 8, 8, [9, 9, 0, 0, 0], { decode: [1, 0, 1, 0, 1, 0] }), [9, 9, 255], 'inverted RGB');
    {
      const [data, expected] = mesh(4, 16, 8, [0, 0, 0]);
      const record = data.length / 3;
      const grayRecord = expected.length / 3;
      for (let cut = 1; cut < record; cut++) same(convert(4, 16, 8, data.slice(0, 2 * record + cut)), expected.slice(0, 2 * grayRecord), `a record cut short (${cut})`);
      const [patches, grayPatches] = mesh(6, 8, 8, [0, 1]);
      same(convert(6, 8, 8, [...patches, 0]), grayPatches, 'a flag with nothing after it');
      same(convert(6, 8, 8, patches.slice(0, -1)), grayPatches.slice(0, 1 + 24 + 4), 'a patch missing its last byte');
      same(convert(6, 8, 8, []), [], 'no data');
    }
    {
      const [data] = mesh(4, 8, 8, [0, 0, 0]);
      for (const [args, msg] of [[[4, 8, 8, data, { flag: 2 }], 'flags of 2 bits'], [[4, 8, 12, data], 'components of 12 bits'], [[4, 12, 8, data], 'coordinates of 12 bits'], [[6, 8, 8, data, { flag: 4 }], 'flags of 4 bits'], [[3, 8, 8, data], 'type 3'], [[4, 8, 8, data, { decode: [0, 1] }], 'a short decode']]) {
        assert(convert(...args) === null, `refused: ${msg}`);
      }
      const [lattice, latticeGray] = mesh(5, 8, 8, [0, 0, 0, 0]);
      same(convert(5, 8, 8, lattice, { flag: 2 }), latticeGray, 'type 5 has no flags');
    }
    {
      const [data] = mesh(4, 8, 8, Array(5000).fill(0));
      let asked = 0;
      assert(meshGray(4, 8, 8, 8, 3, rgbDecode, rgbGray, Uint8Array.from(data), () => asked++) && asked >= 4, `cancelling is asked as it goes (${asked})`);
    }
  }
  console.log('ok gray meshes');

  // PDF functions (PDFBox's PDFunction, which the app's tint transforms and shadings use).
  {
    const ctx = (await PDFDocument.create()).context;
    const fn = (dict) => makeFunction(ctx, ctx.obj(dict));
    const stream = (dict, bytes) => ctx.register(ctx.stream(bytes, dict));
    same(fn({ FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0, 0.4, 0], N: 1 }).eval([0.5]), [0.5, 0.7, 0.5], 'exponential');
    same(fn({ FunctionType: 2, Domain: [0, 1], N: 2 }).eval([0.5]), [0.25], 'exponential, C0 0 and C1 1 by default');
    same(fn({ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [1], N: 1 }).eval([3]), [1], 'the input kept in its domain');
    const stops = fn({
      FunctionType: 3, Domain: [0, 1], Bounds: [0.5], Encode: [0, 1, 0, 1],
      Functions: [{ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [1, 0, 0], N: 1 }, { FunctionType: 2, Domain: [0, 1], C0: [0, 0, 1], C1: [0, 0, 1], N: 1 }],
    });
    same([stops.eval([0.25]), stops.eval([0.5]), stops.eval([1])], [[1, 0, 0], [0, 0, 1], [0, 0, 1]], 'stitching: hard stops');
    const sampled = makeFunction(ctx, stream({ FunctionType: 0, Domain: [0, 1], Range: [0, 1], Size: [3], BitsPerSample: 8 }, Uint8Array.from([0, 255, 51])));
    same([sampled.eval([0]), sampled.eval([0.25]), sampled.eval([0.5]), sampled.eval([1])].map((v) => Math.round(v[0] * 1000)), [0, 500, 1000, 200], 'sampled, one input, linear between samples');
    const twoIn = makeFunction(ctx, stream({ FunctionType: 0, Domain: [0, 1, 0, 1], Range: [0, 1], Size: [2, 2], BitsPerSample: 8 }, Uint8Array.from([0, 255, 255, 0])));
    same([twoIn.eval([0, 0]), twoIn.eval([1, 0]), twoIn.eval([0, 1]), twoIn.eval([0.5, 0.5])].map((v) => Math.round(v[0] * 1000)), [0, 1000, 1000, 500], 'sampled, two inputs');
    const fourBits = makeFunction(ctx, stream({ FunctionType: 0, Domain: [0, 1], Range: [0, 1], Size: [2], BitsPerSample: 4 }, Uint8Array.from([0x0f])));
    same(fourBits.eval([1]), [1], 'sampled, 4 bits');
    const calc = (program) => makeFunction(ctx, stream({ FunctionType: 4, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1, 0, 1] }, new TextEncoder().encode(program)));
    same(calc('{ 0 0 0 4 -1 roll }').eval([0.6]), [0, 0, 0, 0.6], 'calculator: roll');
    same(calc('{ dup 0.5 gt { pop 1 } { pop 0 } ifelse 0 0 0 }').eval([0.7]), [1, 0, 0, 0], 'calculator: ifelse');
    same(calc('{ 1 exch sub dup dup dup }').eval([0.25]), [0.75, 0.75, 0.75, 0.75], 'calculator: exch, sub, dup');
    same(calc('{ 2 mul 0 0 0 }').eval([0.75]), [1, 0, 0, 0], 'calculator: outputs kept in their range');
    let thrown = null;
    try { calc('{ pop pop }').eval([0.5]); } catch (e) { thrown = e; }
    assert(thrown instanceof FunctionError, 'calculator: a stack that runs out');
    for (const [dict, msg] of [[{ FunctionType: 4, Domain: [0, 1], Range: [0, 1] }, 'a calculator that is no stream'], [{ FunctionType: 7, Domain: [0, 1] }, 'an unknown type'], [{ FunctionType: 2, C0: [0] }, 'no domain']]) {
      thrown = null;
      try { fn(dict); } catch (e) { thrown = e; }
      assert(thrown instanceof FunctionError, `refused: ${msg}`);
    }
    same(makeFunction(ctx, PDFName.of('Identity')).eval([0.25, 0.5]), [0.25, 0.5], 'Identity');
  }
  console.log('ok gray functions');

  // Reading content streams: operators with their operands, strings and inline images read past.
  {
    const parse = (text) => {
      const bytes = typeof text === 'string' ? Uint8Array.from(text, (ch) => ch.charCodeAt(0)) : text;
      const parser = new ContentParser(bytes);
      const out = [];
      for (let o = parser.next(); o; o = parser.next()) out.push([o.name, numbersOf(o), lastName(o), latin1(bytes.subarray(o.start, o.end))]);
      return out;
    };
    const latin1 = (b) => String.fromCharCode(...b);
    same(parse('1 0 0 rg (a \\) rg (b) Tj) Tj /F#201 12 Tf'), [
      ['rg', [1, 0, 0], null, '1 0 0 rg'],
      ['Tj', null, null, '(a \\) rg (b) Tj) Tj'],
      ['Tf', null, null, '/F#201 12 Tf'],
    ], 'operators, a string with operators in it');
    assert(firstName(new ContentParser(Uint8Array.from('/F#201 12 Tf', (ch) => ch.charCodeAt(0))).next()) === 'F 1', 'a name with an escape');
    same(parse('[(x) 1 [2]] 0 d % 1 0 0 rg\n.5 g')[1], ['g', [0.5], null, '.5 g'], 'arrays and comments read past');
    same(parse('/P1 scn 1 0 0 /Dots scn').map((o) => [o[1], o[2]]), [[[], 'P1'], [[1, 0, 0], 'Dots']], 'a trailing name');
    same(parse('<< /MCID 0 >> BDC true 1 2 null rg').map((o) => [o[0], o[1]]), [['BDC', null], ['rg', null]], 'dictionaries, booleans and null are not numbers');
    const withData = Uint8Array.from([...'q BI /W 2 /H 1 /CS /G /BPC 8 /L 4 ID '].map((ch) => ch.charCodeAt(0)).concat([0x45, 0x49, 0x20, 0x45], [...' EI Q'].map((ch) => ch.charCodeAt(0))));
    const ops = new ContentParser(withData);
    ops.next();
    const bi = ops.next();
    same([bi.name, bi.dataEnd - bi.dataStart, latin1(withData.subarray(bi.dictStart, bi.dictEnd)).trim(), ops.next().name], ['BI', 4, '/W 2 /H 1 /CS /G /BPC 8 /L 4', 'Q'], 'an inline image with EI in its data, by its /L');
    // Such data is never turned gray: a reader looking for its end without /L stops at that EI.
    assert(endsEarly(withData.subarray(bi.dataStart, bi.dataEnd)) && endsEarly(Uint8Array.from([0x20, 0x45, 0x49])), 'where a reader would take inline data to end');
    assert(!endsEarly(Uint8Array.from([0x45, 0x49, 0x41])) && !endsEarly(Uint8Array.from([0x41, 0x45, 0x49, 0x20])), 'EI inside other bytes');
    for (const [text, msg] of [['BI /W 1 /H 1 ID \x00\x01', 'no EI'], ['q ID Q', 'an ID outside an inline image']]) {
      let thrown = null;
      try { parse(text); } catch (e) { thrown = e; }
      assert(thrown instanceof ContentError, `can't be read: ${msg}`);
    }

    // Where inline data ends without /L, as the app's PDFBox and pdf.js find it: at the first EI
    // (whatever comes before it) followed by white space, then no binary byte among the next 10 and
    // an operator (or an operand) first; ASCIIHex and ASCII85 data at their end mark.
    const inlineEnd = (...parts) => {
      const b = Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((ch) => ch.charCodeAt(0)) : p)));
      const p = new ContentParser(b);
      const out = [];
      for (let o = p.next(); o; o = p.next()) out.push(o.name === 'BI' ? `BI ${latin1(b.subarray(o.dataStart, o.dataEnd))}` : o.name);
      return out;
    };
    const head = 'q BI /W 2 /H 1 /CS /RGB /BPC 8 ID ';
    const rgb = [255, 0, 0, 0, 0, 255];
    const data = `BI ${latin1(Uint8Array.from([...rgb, 10]))}`;
    same(inlineEnd(head, rgb, '\nEI Q BT /F1 12 Tf 1 0 0 rg 20 100 Td (Caf\xe9) Tj ET'), ['q', data, 'Q', 'BT', 'Tf', 'rg', 'Td', 'Tj', 'ET'], 'an accented letter in text after the picture');
    same(inlineEnd(head, rgb, '\nEI Q /Span <</ActualText (\xfe\xff\x00A)>> BDC BT 1 0 0 rg (A) Tj ET EMC'), ['q', data, 'Q', 'BDC', 'BT', 'rg', 'Tj', 'ET', 'EMC'], 'a UTF-16 /ActualText after the picture');
    same(inlineEnd(head, rgb, '\nEI\nBT 1 0 0 rg (A) Tj ET'), ['q', data, 'BT', 'rg', 'Tj', 'ET'], 'BT after EI (which PDFBox reads past) ends it too');
    same(inlineEnd(head, rgb, '\nEI'), ['q', data], 'EI at the end of the stream');
    same(inlineEnd('BI /W 2 /H 1 /CS /G /BPC 8 ID ', [0x93, 0x41], 'EI Q'), [`BI ${latin1(Uint8Array.from([0x93, 0x41]))}`, 'Q'], 'EI right after the data, no white space before it');
    same(inlineEnd('q BI /W 2 /H 1 /CS /RGB /BPC 8 /F /AHx ID FF00000000FF>EI Q 1 0 0 rg'), ['q', 'BI FF00000000FF>', 'Q', 'rg'], 'ASCIIHex data with EI right after its end');
    same(inlineEnd('q BI /W 2 /H 1 /CS /RGB /BPC 8 /F [/AHx /Fl] ID 78DA>  EI Q'), ['q', 'BI 78DA>', 'Q'], 'ASCIIHex as the first of two filters');
    same(Array.from(ascii85Decode(Buffer.from('rr<$!!<3~>')).bytes), rgb, 'the ASCII85 data below');
    same(inlineEnd('q BI /W 2 /H 1 /CS /RGB /BPC 8 /Filter /ASCII85Decode ID rr<$!!<3~>EI Q 1 0 0 rg'), ['q', 'BI rr<$!!<3~>', 'Q', 'rg'], 'ASCII85 data with EI right after its end');
    same(inlineEnd('q BI /W 2 /H 1 /CS /RGB /BPC 8 /F /A85 ID abEI 9jq~ >\nEI Q'), ['q', 'BI abEI 9jq~ >', 'Q'], 'ASCII85 data holding EI followed by what reads as content');
    same(inlineEnd('BI /W 4 /H 1 /CS /G /BPC 8 ID ', [0x41, 0x45, 0x49, 0x20, 0x01, 0x02], ' EI Q'), [`BI ${latin1(Uint8Array.from([0x41, 0x45, 0x49, 0x20, 0x01, 0x02, 0x20]))}`, 'Q'], 'an EI followed by a control byte is data');
    same(inlineEnd('BI /W 4 /H 1 /CS /G /BPC 8 ID A EI foo B EI Q'), ['BI A EI foo B ', 'Q'], 'an EI followed by a word no content has is data');
    same(inlineEnd('BI /W 4 /H 1 /CS /G /BPC 8 ID A EI ', [0, 0, 0], ' Q EI'), [`BI A EI ${latin1(Uint8Array.from([0, 0, 0]))} Q `], 'an EI followed by NULs in a row is data');
    same(inlineEnd('BI /W 4 /H 1 /CS /G /BPC 8 ID A EI ', [0], ' Q'), ['BI A ', 'Q'], 'an EI followed by a single NUL ends it');
    same(inlineEnd('BI /W 4 /H 1 /CS /G /BPC 8 ID A EI 1 0 0 rg'), ['BI A ', 'rg'], 'an EI followed by numbers ends it');
    same(inlineEnd('BI /W 1 /H 1 /CS /G /BPC 8 ID A EI EI'), ['BI A EI '], 'an EI followed by EI is data');
    let thrown = null;
    try { inlineEnd(head, rgb, '\nEI (\xe9) Tj'); } catch (e) { thrown = e; }
    assert(thrown instanceof ContentError, 'no end found: an accented letter within 10 bytes of the only EI');
    assert(mayEndEarly(Uint8Array.from([0x41, 0x45, 0x49])) && mayEndEarly(Uint8Array.from([0x41, 0x45, 0x49, 0x0a])) && !mayEndEarly(Uint8Array.from([0x45, 0x49, 0x41])), 'what written inline data must not hold: EI followed by white space or its end');

    // Gray samples stored for an inline picture: deflated when smaller, else bare, and as ASCIIHex
    // when they hold such an EI, which ASCIIHex never does.
    const ctx = (await PDFDocument.create()).context;
    const stored = (samples) => {
      const s = inlineData(ctx, Uint8Array.from(samples));
      return [latin1(s.bytes), s.filter ? s.filter.toString() : null];
    };
    same(stored([0x20, 0x45, 0x49, 0x20]), ['20454920>', '/AHx'], 'samples holding " EI "');
    same(stored([0x41, 0x45, 0x49]), ['414549>', '/AHx'], 'samples ending in EI');
    same(stored([0x45, 0x49, 0x41]), ['EIA', null], 'samples with EI inside other bytes, bare');
    const flat = inlineData(ctx, new Uint8Array(400));
    assert(flat.filter.toString() === '/Fl' && flat.bytes.length < 400 && !mayEndEarly(flat.bytes), 'deflated when smaller');
  }
  console.log('ok gray content reading');

  // The size routes E and F store a picture at (the app's PdfGrayImages): a plain one as Compress's
  // own pass would at the level, at most 8 million pixels; one with a mask its own, halved while it
  // has more than 8 million, unless its soft mask has /Matte.
  {
    const pictures = new GrayPictures(null, { size: (w, h, extent) => targetSize(w, h, extent, 150, 1753), extentOf: () => 0 });
    same(pictures.storedSize({}, 4000, 3000, true, false), [1753, 1314], 'plain: the level\'s size');
    const unlimited = new GrayPictures(null, { size: (w, h) => [w, h], extentOf: () => 0 });
    same(unlimited.storedSize({}, 4000, 3000, true, false), [3265, 2449], 'plain: at most 8 million pixels');
    same(pictures.storedSize({}, 4100, 2000, false, false), [2050, 1000], 'masked: halved while over 8 million pixels');
    same(pictures.storedSize({}, 9000, 9000, false, false), [2250, 2250], 'masked: halved twice');
    same(pictures.storedSize({}, 3000, 2000, false, false), [3000, 2000], 'masked, 6 million pixels: its own size');
    same(pictures.storedSize({}, 4100, 2000, false, true), [4100, 2000], 'masked, its soft mask with /Matte: its own size');
  }
  console.log('ok gray picture sizes');
}

// --- Filters -----------------------------------------------------------------------------------

/** LZW as PDF writes it (9 to 12 bits, a clear code now and then, early change), for the tests. */
function lzwEncode(data, early = true) {
  const e = early ? 1 : 0;
  const bytes = [];
  let acc = 0;
  let count = 0;
  const put = (code, bits) => {
    acc = (acc << bits) | code;
    count += bits;
    while (count >= 8) {
      bytes.push((acc >>> (count - 8)) & 0xff);
      count -= 8;
    }
    acc &= (1 << count) - 1;
  };
  let table = new Map();
  let next = 258;
  let bits = 9;
  const widthFor = (n) => {
    let b = 9;
    while (b < 12 && n + e > (1 << b)) b++;
    return b;
  };
  put(256, 9);
  let w = -1;
  for (const b of data) {
    if (w < 0) {
      w = b;
      continue;
    }
    const key = w * 256 + b;
    if (table.has(key)) {
      w = table.get(key);
      continue;
    }
    bits = widthFor(next);
    put(w, bits);
    table.set(key, next++);
    w = b;
    if (next >= 4000) {
      bits = widthFor(next);
      put(w, bits);
      put(256, widthFor(next + 1));
      table = new Map();
      next = 258;
      w = -1;
    }
  }
  if (w >= 0) {
    put(w, widthFor(next));
    next++;
  }
  put(257, widthFor(next));
  if (count) put(0, 8 - count);
  return Uint8Array.from(bytes);
}

{
  // PDF 32000-1's own LZW example.
  same(Buffer.from(lzwDecode(Uint8Array.from([0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01])).bytes).toString('latin1'), '-----A---B', 'LZW example');
  // Round trips, long enough for 12-bit codes and table clears; checked against pdf-lib's decoder too.
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 16;
  for (const size of [1, 2, 300, 5000, 70000]) {
    const data = Uint8Array.from({ length: size }, (_, i) => (i % 97 < 60 ? i % 7 : random() & 0x3f));
    const encoded = lzwEncode(data);
    const r = lzwDecode(encoded);
    assert(r.complete && r.bytes.length === size && r.bytes.every((v, i) => v === data[i]), `LZW round trip of ${size}`);
    const doc = await PDFDocument.create();
    const theirs = decodePDFRawStream(PDFRawStream.of(doc.context.obj({ Filter: 'LZWDecode' }), encoded)).decode();
    assert(theirs.length === size && theirs.every((v, i) => v === data[i]), `pdf-lib reads our LZW of ${size} the same`);
  }
  const cut = lzwDecode(lzwEncode(Uint8Array.from({ length: 4000 }, (_, i) => i & 0xff)).subarray(0, 1000));
  assert(!cut.complete && cut.bytes.length > 0, 'cut LZW gives what it can');

  same(Array.from(runLengthDecode(Uint8Array.from([2, 1, 2, 3, 254, 9, 128, 5])).bytes), [1, 2, 3, 9, 9, 9], 'RunLength');
  same(Buffer.from(asciiHexDecode(Buffer.from('48 65 6c\n6C 6F7>ignored'))).toString('latin1'), 'Hellop', 'ASCIIHex, odd digit');
  same(Buffer.from(ascii85Decode(Buffer.from('87cURD]i,"Ebo80~>')).bytes).toString('latin1'), 'Hello World!', 'ASCII85');
  same(Array.from(ascii85Decode(Buffer.from('<~z!!~>')).bytes), [0, 0, 0, 0, 0], 'ASCII85 z and a short group');
  // A run of z is four zero bytes a character: more than four fifths of the text (a scan's white
  // rows, as the app's english_image.pdf has them, used to be cut off there).
  same(Array.from(ascii85Decode(Buffer.from('z'.repeat(40) + '87cURD]i,"Ebo80~>')).bytes).slice(160), [...Buffer.from('Hello World!')], 'ASCII85: a long run of z');
  assert(ascii85Decode(Buffer.from('z'.repeat(40) + '~>')).bytes.length === 160, 'ASCII85: 40 z are 160 bytes');
  // A 'z' is one character for four bytes: data with runs of zeros (a JPEG's colour profile as
  // ReportLab stores it, a black picture, a palette) comes out whole, not cut short and called
  // complete.
  const zeros = ascii85Decode(Buffer.from('@:E_WAS,Rgzzzzzzzzzz<+ohcASu$$De:,6BOr;s@<>p1~>'));
  same([zeros.bytes.length, zeros.complete, Buffer.from(zeros.bytes.subarray(48)).toString('latin1'), zeros.bytes.subarray(8, 48).every((b) => b === 0)],
    [68, true, 'The end of the data.', true], 'ASCII85 with ten z in a row');
  const manyZeros = ascii85Decode(Buffer.from(`${'z'.repeat(5000)}87cURD]i,"Ebo80~>`));
  same([manyZeros.bytes.length, manyZeros.complete, Buffer.from(manyZeros.bytes.subarray(20000)).toString('latin1')], [20012, true, 'Hello World!'], 'ASCII85 of mostly z');

  // PNG predictors, every row filter, through a sink fed a byte at a time.
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const width = 37;
  const height = 9;
  const raw = Uint8Array.from({ length: width * 3 * height }, (_, i) => (i * 13 + (i >> 5) * 7) & 0xff);
  const rows = [];
  let prior = new Uint8Array(width * 3);
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(width * 3));
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(y * width * 3, (y + 1) * width * 3);
    filterRow(row, prior, 3, candidates);
    const type = y % 5; // each filter in turn, not only the best
    rows.push(type, ...candidates[type]);
    prior = row;
  }
  const params = ctx.obj({ Predictor: 12, Colors: 3, BitsPerComponent: 8, Columns: width });
  const got = [];
  const sink = predictorSink(ctx, params, { push: (r) => { got.push(...r); return false; } });
  for (const b of rows) sink.push(Uint8Array.of(b));
  assert(sink.finish(), 'whole rows');
  assert(got.length === raw.length && got.every((v, i) => v === raw[i]), 'PNG predictors undone');
  let threw = false;
  try {
    unfilterPng(9, new Uint8Array(3), new Uint8Array(3), new Uint8Array(3), 1);
  } catch {
    threw = true;
  }
  assert(threw, 'an unknown PNG filter is an error');

  // TIFF predictor 2, 8 and 4 bits, through Flate.
  const tiff8 = Uint8Array.from([10, 20, 30, 1, 1, 1, 2, 2, 2]); // differences
  const flat8 = await decodeAll(ctx, zlibSync(tiff8), filtersOf(ctx, ctx.obj({ Filter: 'FlateDecode', DecodeParms: { Predictor: 2, Colors: 3, Columns: 3 } })));
  same(Array.from(flat8.bytes), [10, 20, 30, 11, 21, 31, 13, 23, 33], 'TIFF predictor, 8 bits');
  const tiff4 = Uint8Array.from([0x31, 0x11]); // 3, +1, +1, +1 in 4-bit samples
  const flat4 = await decodeAll(ctx, zlibSync(tiff4), filtersOf(ctx, ctx.obj({ Filter: 'Fl', DecodeParms: { Predictor: 2, Colors: 1, BitsPerComponent: 4, Columns: 4 } })));
  same(Array.from(flat4.bytes), [0x34, 0x56], 'TIFF predictor, 4 bits (and the short filter name)');

  // A chain: ASCIIHex around Flate; damaged Flate gives what it could.
  const hello = new TextEncoder().encode('q 1 0 0 1 0 0 cm Q '.repeat(200));
  const hex = new TextEncoder().encode(Buffer.from(zlibSync(hello)).toString('hex') + '>');
  const chain = await decodeAll(ctx, hex, filtersOf(ctx, ctx.obj({ Filter: ['ASCIIHexDecode', 'FlateDecode'] })));
  assert(chain.complete && Buffer.from(chain.bytes).equals(Buffer.from(hello)), 'ASCIIHex then Flate');
  const z = zlibSync(Uint8Array.from({ length: 200000 }, (_, i) => (i * 7) & 0xff));
  const damaged = await decodeAll(ctx, z.subarray(0, z.length >> 1), filtersOf(ctx, ctx.obj({ Filter: 'FlateDecode' })));
  assert(!damaged.complete && damaged.bytes.length > 0 && damaged.bytes.length < 200000, 'cut Flate: what could be read');
  let tooBig = false;
  try {
    await decodeAll(ctx, zlibSync(new Uint8Array(1 << 22)), filtersOf(ctx, ctx.obj({ Filter: ['FlateDecode', 'ASCIIHexDecode'] })), { maxBytes: 1 << 20 });
  } catch (e) {
    tooBig = e.name === 'StreamError';
  }
  assert(tooBig, 'a stream inflating past the limit is refused');
  console.log('ok filters');
}

// --- Content streams: only q, Q, cm and Do count, whatever surrounds them -----------------------
{
  const scan = (text) => runSync(scanContent(typeof text === 'string' ? Buffer.from(text, 'latin1') : text));
  same(scan('q 2 0 0 3 10 20 cm /Im1 Do Q'), [OP_SAVE, OP_TRANSFORM, 2, 0, 0, 3, 10, 20, OP_DRAW, 'Im1', OP_RESTORE], 'plain');
  same(scan('q 1 0 0 1 0 0 cm (q Q 1 2 3 4 5 6 cm /X Do \\) ) Tj % /Y Do\nQ'), [OP_SAVE, OP_TRANSFORM, 1, 0, 0, 1, 0, 0, OP_RESTORE], 'strings and comments hide operators');
  same(scan('[1 2 3 4 5 6] 0 d <</A 1>> BDC /Im#20A Do'), [OP_DRAW, 'Im A'], 'arrays, dictionaries, # in names');
  same(scan('.5 -0 0 -.5 +1 2. cm'), [OP_TRANSFORM, 0.5, -0, 0, -0.5, 1, 2], 'numbers as viewers read them');
  same(scan('1 0 0 cm /A Do'), [OP_DRAW, 'A'], 'a cm short of numbers is ignored');
  // Inline image data holding "EI", "Do" and binary bytes.
  const inline = Buffer.concat([
    Buffer.from('q BI /W 4 /H 4 /BPC 8 /CS /G ID '),
    Buffer.from([0x45, 0x49, 0x00, 0xff, 0x20, 0x45, 0x49, 0x01, 0x2f, 0x58, 0x20, 0x44, 0x6f, 0x20, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from('\nEI Q /Im2 Do'),
  ]);
  same(scan(inline), [OP_SAVE, OP_RESTORE, OP_DRAW, 'Im2'], 'inline image data skipped');
  const withLength = Buffer.concat([Buffer.from('BI /W 2 /H 1 /L 2 ID '), Buffer.from('EI'), Buffer.from(' EI /A Do')]);
  same(scan(withLength), [OP_DRAW, 'A'], 'inline image skipped by its length');
  // Where Black and white's reader finds the end: an accented letter after it, EI right after ASCIIHex data.
  const accented = Buffer.concat([Buffer.from('BI /W 2 /H 1 /CS /RGB /BPC 8 ID '), Buffer.from([255, 0, 0, 0, 0, 255]), Buffer.from('\nEI Q BT /F1 12 Tf (Caf\xe9) Tj ET /Im3 Do', 'latin1')]);
  same(scan(accented), [OP_RESTORE, OP_DRAW, 'Im3'], 'inline image, then text with an accented letter');
  same(scan('BI /W 2 /H 1 /CS /RGB /BPC 8 /F /AHx ID FF00000000FF>EI /Im4 Do'), [OP_DRAW, 'Im4'], 'inline image of ASCIIHex data, EI right after');
  same(scan(new Uint8Array(0)), [], 'empty');
  same(scan('(unterminated /X Do'), [], 'an unterminated string runs to the end');
  console.log('ok content');
}

// --- Colour spaces and what is kept as it is -----------------------------------------------------
{
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const icc = (n) => ctx.register(ctx.flateStream(new Uint8Array(200), { N: n }));
  const cs = (v) => {
    const r = colourSpaceOf(ctx, ctx.obj(v));
    return r && [r.components, r.deviceRgb, !!r.palette];
  };
  same(cs('DeviceGray'), [1, false, false], 'DeviceGray');
  same(cs('DeviceRGB'), [3, true, false], 'DeviceRGB');
  same(cs('DeviceCMYK'), [4, false, false], 'DeviceCMYK');
  same(cs(['ICCBased', icc(3)]), [3, false, false], 'ICCBased 3');
  same(cs(['ICCBased', icc(1)]), [1, false, false], 'ICCBased 1');
  same(cs(['Indexed', 'DeviceRGB', 1, PDFHexString.of('ff000000ff00')]), [1, false, true], 'Indexed');
  same(cs(['Indexed', 'DeviceRGB', 1]), null, 'Indexed needs a table');
  same(cs(['Indexed', 'DeviceRGB', 300, PDFHexString.of('00')]), null, 'Indexed with too many colours');
  same(cs(['Indexed', ['Indexed', 'DeviceRGB', 1, PDFHexString.of('00')], 1, PDFHexString.of('00')]), null, 'Indexed of Indexed');
  same(cs(['Separation', 'Spot', 'DeviceGray', { FunctionType: 2, Domain: [0, 1], C0: [1], C1: [0], N: 1 }]), [1, false, false], 'Separation');
  same(cs(['DeviceN', ['C', 'M'], 'DeviceCMYK', {}]), [2, false, false], 'DeviceN');
  same(cs(['Lab', { WhitePoint: [0.95, 1, 1.09] }]), [3, false, false], 'Lab');
  same(cs('Pattern'), null, 'Pattern');
  same(cs('CS0'), null, 'a resource name');
  console.log('ok colour spaces');
}

// --- JPEGs as viewers read them, and what is left as it is ---------------------------------------
{
  // EXIF (with its orientation), an ICC profile and a comment are taken out before decoding;
  // JFIF, the Adobe marker, the tables and the scan stay.
  const plain = encodeGrayJpeg({ width: 16, height: 8, pixels: new Uint8Array(128).fill(90) }, 90);
  const turned = withExifOrientation(plain, 6);
  const segment = (marker, body) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]), Buffer.from(body)]);
  const adobe = segment(0xee, [...Buffer.from('Adobe'), 0, 100, 0, 0, 0, 0, 1]);
  const extra = Buffer.concat([segment(0xe2, [...Buffer.from('ICC_PROFILE\0'), 1, 1, 9, 9, 9]), segment(0xfe, [...Buffer.from('a comment')]), adobe]);
  const busy = new Uint8Array(Buffer.concat([turned.subarray(0, 2), extra, turned.subarray(2)]));
  const clean = jpegForDecoding(busy);
  const text = Buffer.from(clean).toString('latin1');
  assert(!text.includes('Exif') && !text.includes('ICC_PROFILE') && !text.includes('a comment') && text.includes('Adobe'), 'EXIF, ICC and comments out, Adobe kept');
  same([parseJpeg(clean).width, parseJpeg(clean).height], [16, 8], 'still the same JPEG');
  assert(Buffer.from(clean.subarray(clean.length - plain.length + 2)).equals(Buffer.from(plain.subarray(2))), 'tables and scan as they were');

  // Whether a three-component JPEG's colours are YCbCr: browsers and viewers must agree.
  const jpeg = (o) => ({ components: 3, componentIds: [1, 2, 3], hasJfifMarker: false, adobeTransform: -1, ...o });
  assert(transformsAgree(jpeg({}), undefined), 'plain YCbCr');
  assert(transformsAgree(jpeg({ hasJfifMarker: true }), 1), 'JFIF');
  assert(transformsAgree(jpeg({ adobeTransform: 0 }), undefined), 'Adobe, untransformed RGB');
  assert(transformsAgree(jpeg({ componentIds: [82, 71, 66] }), undefined), 'components named R, G, B');
  assert(!transformsAgree(jpeg({}), 0), '/ColorTransform 0 where browsers would transform');
  assert(!transformsAgree(jpeg({ hasJfifMarker: true, adobeTransform: 0 }), undefined), 'JFIF and an Adobe marker that disagree');
  assert(transformsAgree(jpeg({ components: 1 }), 0), 'grey: nothing to agree on');

  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const stream = (dict, size = 5000) => PDFRawStream.of(ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: 100, Height: 100, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', ...dict }), new Uint8Array(size));
  const reason = (dict, size) => {
    const r = examine(ctx, stream(dict, size));
    return r.ok ? 'ok' : r.reason;
  };
  same(reason({}), 'ok', 'an ordinary image');
  same(reason({}, 2047), 'small', "under 2048 bytes (the app's rule)");
  same(reason({ BitsPerComponent: 1, ColorSpace: 'DeviceGray' }), 'one bit', 'bilevel');
  same(reason({ ImageMask: true }), 'stencil mask', 'a stencil mask');
  same(reason({ Mask: [0, 1, 0, 1, 0, 1] }), 'colour key mask', 'colour key masking');
  same(reason({ SMask: ctx.register(ctx.stream(new Uint8Array(4), { Matte: [0, 0, 0] })) }), 'matte', 'a matte');
  same(reason({ Filter: 'JPXDecode' }), 'filter JPXDecode', 'JPEG 2000');
  same(reason({ Filter: ['FlateDecode', 'DCTDecode'], ColorSpace: 'DeviceCMYK' }), 'jpeg components', 'CMYK JPEG');
  same(reason({ ColorSpace: 'Pattern' }), 'colour space', 'a pattern');
  same(reason({ Width: 20000, Height: 20000 }), 'too many pixels', 'too many pixels');
  same(reason({ Decode: [0, 1] }), 'decode', 'a short Decode');
  same(reason({ SMask: ctx.register(ctx.stream(new Uint8Array(4), {})), Decode: [1, 0, 1, 0, 1, 0] }), 'ok', 'a soft mask and a Decode');
  console.log('ok what is kept');
}

// --- Fixtures ----------------------------------------------------------------------------------

let seed = 12345;
const random = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

/** Photo-like RGB samples: smooth colour with a little grain, which Flate stores badly and JPEG well. */
function photo(width, height, grain = 10) {
  const out = new Uint8Array(width * height * 3);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = (random() - 0.5) * grain;
      out[i++] = Math.max(0, Math.min(255, Math.round(255 * x / width + n)));
      out[i++] = Math.max(0, Math.min(255, Math.round(128 + 100 * Math.sin(y / 40) + n)));
      out[i++] = Math.max(0, Math.min(255, Math.round(255 * (1 - y / height) + n)));
    }
  }
  return out;
}

/** Grey samples: a gradient with rings and grain. */
function greyPhoto(width, height, grain = 10) {
  const out = new Uint8Array(width * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const r = Math.hypot(x - width / 2, y - height / 2);
      out[i++] = Math.max(0, Math.min(255, Math.round(128 + 90 * Math.cos(r / 30) * (x / width) + (random() - 0.5) * grain)));
    }
  }
  return out;
}

const register = (doc, contents, dict) => doc.context.register(PDFRawStream.of(doc.context.obj(dict), contents));
const flateImage = (doc, samples, dict) => doc.context.register(doc.context.flateStream(samples, { Type: 'XObject', Subtype: 'Image', ...dict }));
const jpegImage = (doc, jpeg, dict) => register(doc, jpeg, { Type: 'XObject', Subtype: 'Image', Filter: 'DCTDecode', BitsPerComponent: 8, ...dict });

/** Adds `content` to the page with the XObjects it names. */
function draw(doc, page, content, xobjects = {}) {
  for (const [name, ref] of Object.entries(xobjects)) page.node.setXObject(N(name), ref);
  page.node.addContentStream(doc.context.register(doc.context.flateStream(content)));
}

async function caption(doc, page, text, y = 40) {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(text, { x: 60, y, size: 12, font });
}

/** Every image a page shows (through form XObjects too): name, its object number, and its facts. */
function imagesOf(doc, pageIndex) {
  const ctx = doc.context;
  const out = [];
  const seen = new Set();
  const walk = (resources, path) => {
    if (!(resources instanceof PDFDict) || seen.has(resources)) return;
    seen.add(resources);
    const xobjects = resources.lookup(N('XObject'));
    if (!(xobjects instanceof PDFDict)) return;
    for (const [key, ref] of xobjects.entries()) {
      const s = ctx.lookup(ref);
      if (!(s instanceof PDFStream)) continue;
      const d = s.dict;
      const value = (k) => {
        const v = d.get(N(k));
        return v instanceof PDFRef ? v.tag : v?.toString();
      };
      if (value('Subtype') === '/Form') {
        walk(d.lookup(N('Resources')), path + key.decodeText() + '/');
        continue;
      }
      out.push({
        name: path + key.decodeText(),
        tag: ref.tag,
        width: d.lookup(N('Width')).asNumber(),
        height: d.lookup(N('Height')).asNumber(),
        filter: value('Filter'),
        colourSpace: value('ColorSpace'),
        smask: value('SMask'),
        mask: value('Mask'),
        decode: value('Decode'),
        bpc: d.lookup(N('BitsPerComponent'))?.asNumber(),
        data: s.getContents(),
      });
    }
  };
  walk(doc.getPages()[pageIndex].node.Resources(), '');
  return out;
}

const byName = (list) => Object.fromEntries(list.map((i) => [i.name, i]));

// In the page: JPEGs made by the browser, rendering with pdf.js, comparing renders, reading text.
const pageHelpers = `
window.__c = {
  lib() {
    return import(new URL('app/js/lib/pdfjs.js', document.baseURI.replace(/app\\/fonts\\/.*$/, '')).href);
  },
  b64(u) {
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
  },
  unb64(s) { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); },
  /** A colour JPEG the browser makes of a drawing: 'photo' (gradient and circles) or 'noise'. */
  async jpeg(kind, width, height, quality) {
    const c = new OffscreenCanvas(width, height);
    const g = c.getContext('2d');
    if (kind === 'grey') {
      const gr = g.createRadialGradient(width / 2, height / 2, 10, width / 2, height / 2, width / 1.5);
      gr.addColorStop(0, '#fff');
      gr.addColorStop(0.5, '#333');
      gr.addColorStop(1, '#bbb');
      g.fillStyle = gr;
      g.fillRect(0, 0, width, height);
      g.fillStyle = '#000';
      g.font = (height / 10) + 'px sans-serif';
      for (let i = 0; i < 6; i++) g.fillText('Grey page ' + i, width / 10, height * (i + 1) / 7);
    } else if (kind === 'noise') {
      const img = g.createImageData(width, height);
      let s = 1;
      for (let i = 0; i < img.data.length; i += 4) {
        s = (s * 1103515245 + 12345) >>> 0; img.data[i] = s >>> 24;
        s = (s * 1103515245 + 12345) >>> 0; img.data[i + 1] = s >>> 24;
        s = (s * 1103515245 + 12345) >>> 0; img.data[i + 2] = s >>> 24;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    } else {
      const gr = g.createLinearGradient(0, 0, width, height);
      gr.addColorStop(0, '#2040ff');
      gr.addColorStop(1, '#ffe020');
      g.fillStyle = gr;
      g.fillRect(0, 0, width, height);
      for (let i = 0; i < 40; i++) {
        g.beginPath();
        g.arc(width * ((i % 8) + 0.5) / 8, height * (Math.floor(i / 8) + 0.5) / 5, height / 14, 0, 7);
        if (i % 2) { g.fillStyle = '#e02020'; g.fill(); } else { g.strokeStyle = '#e02020'; g.lineWidth = 12; g.stroke(); }
      }
    }
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
    return this.b64(new Uint8Array(await blob.arrayBuffer()));
  },
  async open(b64, password) {
    const { openPdfJs } = await this.lib();
    return openPdfJs(this.unb64(b64), password ? { password } : {});
  },
  async text(b64, password) {
    const pdf = await this.open(b64, password);
    const out = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const tc = await (await pdf.getPage(i)).getTextContent();
      out.push(tc.items.map((t) => t.str).join(' '));
    }
    await pdf.loadingTask.destroy();
    return out;
  },
  async render(b64, index, scale, password) {
    const pdf = await this.open(b64, password);
    const p = await pdf.getPage(index + 1);
    const viewport = p.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await p.render({ canvas, viewport }).promise;
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    await pdf.loadingTask.destroy();
    return data;
  },
  /**
   * How alike page 'index' of two PDFs looks: the mean difference of each channel over the page
   * (or the PDF rectangle 'area' = [left, bottom, right, top]) and the share of pixels differing
   * by more than 'far' after averaging over 3 x 3 pixels (so a JPEG's grain doesn't count).
   */
  async compare(a, b, { index = 0, scale = 1, area = null, far = 40, passwords = [] } = {}) {
    const x = await this.render(a, index, scale, passwords[0]);
    const y = await this.render(b, index, scale, passwords[1]);
    if (x.width !== y.width || x.height !== y.height) return { mean: 255, farShare: 1, bias: 255 };
    const w = x.width, h = x.height;
    let x0 = 0, y0 = 0, x1 = w, y1 = h;
    if (area) {
      x0 = Math.max(0, Math.floor(area[0] * scale)); x1 = Math.min(w, Math.ceil(area[2] * scale));
      y0 = Math.max(0, Math.floor(h - area[3] * scale)); y1 = Math.min(h, Math.ceil(h - area[1] * scale));
    }
    let sum = 0, n = 0, farCount = 0, cells = 0;
    const signed = [0, 0, 0];
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const i = (yy * w + xx) * 4;
      for (let c = 0; c < 3; c++) {
        sum += Math.abs(x.data[i + c] - y.data[i + c]);
        signed[c] += y.data[i + c] - x.data[i + c];
      }
      n += 3;
    }
    for (let yy = y0 + 1; yy < y1 - 1; yy += 3) for (let xx = x0 + 1; xx < x1 - 1; xx += 3) {
      let worst = 0;
      for (let c = 0; c < 3; c++) {
        let sa = 0, sb = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const i = ((yy + dy) * w + xx + dx) * 4 + c;
          sa += x.data[i]; sb += y.data[i];
        }
        worst = Math.max(worst, Math.abs(sa - sb) / 9);
      }
      cells++;
      if (worst > far) farCount++;
    }
    // bias: how far the average colour moved, the worst channel.
    return { mean: sum / n, farShare: farCount / Math.max(1, cells), bias: Math.max(...signed.map((v) => Math.abs(v) / (n / 3))) };
  },
  /** The colour at PDF point (x, y) of page 'index'. */
  async pixel(b64, index, x, y, scale = 1) {
    const d = await this.render(b64, index, scale);
    const i = (Math.floor(d.height - y * scale) * d.width + Math.floor(x * scale)) * 4;
    return [d.data[i], d.data[i + 1], d.data[i + 2]];
  },
};
`;

/** Runs compressPdf in the page. Errors come back as { error: { name, key, wrong } }. */
async function compress(page, url, input, options = {}, { cancelAt } = {}) {
  const r = await page.evaluate(async ({ base, input, options, cancelAt }) => {
    const { compressPdf } = await import(new URL('app/js/engine/compress.js', base).href);
    const bytes = window.__c.unb64(input.bytes);
    const controller = new AbortController();
    const progress = [];
    try {
      const out = await compressPdf({ ...input, bytes }, options, {
        signal: controller.signal,
        onProgress: (done, total) => {
          progress.push([done, total]);
          if (cancelAt != null && done >= cancelAt) controller.abort();
        },
      });
      return { ...out, bytes: window.__c.b64(out.bytes), progress, same: out.bytes !== bytes };
    } catch (e) {
      return { error: { name: e.name, key: e.key, wrong: e.wrong, message: String(e.message) }, progress };
    }
  }, { base: url, input: { ...input, bytes: b64(input.bytes) }, options, cancelAt });
  if (!r.error) r.bytes = new Uint8Array(Buffer.from(r.bytes, 'base64'));
  return r;
}


/** Helpers bound to a page that has pageHelpers in it. */
function inPage(page, url) {
  const call = (fn, ...args) => page.evaluate(({ fn, args }) => window.__c[fn](...args), { fn, args });
  return {
    jpeg: async (kind, w, h, q) => new Uint8Array(Buffer.from(await call('jpeg', kind, w, h, q), 'base64')),
    text: (bytes, password) => call('text', b64(bytes), password),
    compare: (a, b, opts = {}) => call('compare', b64(a), b64(b), opts),
    pixel: (bytes, index, x, y, scale = 1) => call('pixel', b64(bytes), index, x, y, scale),
    compress: (input, options, extra) => compress(page, url, input, options, extra),
  };
}

/** Renders alike: little difference on average, few places far apart, the average colour where it was. */
const looksAlike = (r, msg, mean = 6, farShare = 0.02, bias = 2) => assert(r.mean <= mean && r.farShare <= farShare && r.bias <= bias,
  `${msg}: looks different (mean ${r.mean.toFixed(2)}, far ${(r.farShare * 100).toFixed(2)}%, colour moved ${r.bias.toFixed(2)})`);
const ok = (out, msg) => assert(!out.error, `${msg}: ${JSON.stringify(out.error)}`);

/** A one-page PDF from `build(doc, page)`. */
async function onePage(build, size = A4) {
  const doc = await PDFDocument.create();
  const page = doc.addPage(size);
  await build(doc, page);
  return doc.save();
}

/** Fixtures that need the browser's JPEG encoder; made once (in Chromium) and shared by every browser. */
async function makeJpegs(c) {
  return {
    photo: await c.jpeg('photo', 3000, 2000, 0.95),
    noise: await c.jpeg('noise', 1600, 2000, 0.95),
    greyRgb: await c.jpeg('grey', 2000, 2600, 0.95),
    small: await c.jpeg('photo', 400, 300, 0.4),
  };
}

/** The photo drawn 4 x 2.67 inches with a caption under it. */
const photoPdf = (jpegs) => onePage(async (doc, page) => {
  const im = jpegImage(doc, jpegs.photo, { Width: 3000, Height: 2000, ColorSpace: 'DeviceRGB' });
  draw(doc, page, 'q 288 0 0 192 50 500 cm /Im0 Do Q', { Im0: im });
  await caption(doc, page, 'Keep this selectable caption');
});

/** A colour image with a round soft mask over a green square, and a grey image beside it. */
const alphaPdf = () => onePage(async (doc, page) => {
  const size = 1500;
  const alpha = new Uint8Array(size * size);
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) {
    const r = Math.hypot(x - size / 2, y - size / 2);
    alpha[i] = Math.max(0, Math.min(255, Math.round((size * 0.45 - r) * 4)));
  }
  const smask = flateImage(doc, alpha, { Width: size, Height: size, ColorSpace: 'DeviceGray', BitsPerComponent: 8 });
  const colour = flateImage(doc, photo(size, size, 30), { Width: size, Height: size, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, SMask: smask, Interpolate: true });
  const grey = flateImage(doc, greyPhoto(2000, 1500, 30), { Width: 2000, Height: 1500, ColorSpace: 'DeviceGray', BitsPerComponent: 8 });
  draw(doc, page, '0 0.5 0 rg 40 400 400 400 re f q 360 0 0 360 60 420 cm /Im0 Do Q q 288 0 0 216 150 80 cm /Im1 Do Q', { Im0: colour, Im1: grey });
});

const refOf = (tag) => PDFRef.of(Number(tag.split(' ')[0]), Number(tag.split(' ')[1]));

// --- Black and white in the browser: the app's GrayDeviceTest, and what a reviewer would ask -------

/** The app's androidTest assets gray_cmyk.jpg (a 32 x 32 CMYK JPEG, Adobe marker) and gray_color.jp2 (32 x 32 JPEG 2000 in colour). */
const GRAY_CMYK_JPEG = '/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwACAQEBAQECAQEBAgICAgIEAwICAgIFBAQDBAYFBgYGBQYGBgcJCAYHCQcGBggLCAkKCgoKCgYICwwLCgwJCgoK/8AAFAgAIAAgBEMRAE0RAFkRAEsRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAA4EQwBNAFkASwAAPwD9/K/Nuvzbr9DKKKKK/jfr+jCv7IK+oKKKKK/sgr+c+v436+X6KKKK/jfr+jCv7IK+oKKKKK/sgr+c+v436+X6KKKK/jfr+jCv7IK+oKKKKK/sgr+c+v436+X6KKKK/jfr+jCv7IK+oKKKKK//2Q==';
const GRAY_COLOR_JP2 = 'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAIAAAACAAAwcHAAAAAAAPY29scgEAAAAAABAAAAENanAyY/9P/1EALwAAAAAAIAAAACAAAAAAAAAAAAAAACAAAAAgAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAhgAB/5PPtAgEF9+ACAfPtAgGx8/ACAgngM/ACAF3x9oKAAFdmQyjgMfaCgAIFa0Nb8/AJBfYdYJV7OX/f4DPwCAXLHOCYLBK28/AKCIaDxi+ZC1mAT+Az8BAIW4NGL56SErnAQ9wudocP8/AGDaeQeONn4DH2goANfI/qr3/2Q==';
const fromB64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

/**
 * A JPEG 2000 codestream `size` pixels square, one 8-bit component, no wavelet levels and one empty
 * packet: every sample comes out 128, a gray picture.
 */
function grayJ2k(size) {
  const u16 = (v) => [(v >> 8) & 0xff, v & 0xff];
  const u32 = (v) => [(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  const siz = [0xff, 0x51, ...u16(41), ...u16(0), ...u32(size), ...u32(size), ...u32(0), ...u32(0), ...u32(size), ...u32(size), ...u32(0), ...u32(0), ...u16(1), 7, 1, 1];
  const cod = [0xff, 0x52, ...u16(12), 0, 0, ...u16(1), 0, 0, 2, 2, 0, 1];
  const qcd = [0xff, 0x5c, ...u16(4), 0x20, 0x40];
  const sot = [0xff, 0x90, ...u16(10), ...u16(0), ...u32(12 + 2 + 1), 0, 1];
  return Uint8Array.from([0xff, 0x4f, ...siz, ...cod, ...qcd, ...sot, 0xff, 0x93, 0x00, 0xff, 0xd9]);
}

/** A JPEG's first quantisation table (its first DQT's 64 values), as hex; null without one. */
function quantTable(jpeg) {
  for (let i = 2; i + 4 < jpeg.length;) {
    if (jpeg[i] !== 0xff) return null;
    const length = (jpeg[i + 2] << 8) | jpeg[i + 3];
    if (jpeg[i + 1] === 0xdb) return Buffer.from(jpeg.subarray(i + 5, i + 5 + 64)).toString('hex');
    i += 2 + length;
  }
  return null;
}

/** The quantisation table the gray JPEG encoder writes at `quality`. */
const grayQuality = (quality) => quantTable(encodeGrayJpeg({ width: 8, height: 8, pixels: new Uint8Array(64) }, quality));
const ascii = (text) => new Uint8Array(Buffer.from(text, 'latin1'));

/** Page `index`'s content as one stream, its parts joined (pdf-lib's own decoders); empty without content. */
function pageContent(doc, index) {
  const ctx = doc.context;
  const contents = ctx.lookup(doc.getPages()[index].node.get(N('Contents')));
  if (!contents) return new Uint8Array(0);
  const parts = contents instanceof PDFStream ? [contents] : contents.asArray().map((r) => ctx.lookup(r));
  return ascii(parts.map((part) => latin1(decodePDFRawStream(part).decode())).join('\n'));
}

/** A stream's data, its filters undone. */
const streamData = (stream) => decodePDFRawStream(stream).decode();

/**
 * The operators of a content stream with how many numbers each was given, in order (as the app's
 * test reads them with PDFBox), and the dictionaries of its inline images.
 */
function operatorsOf(bytes) {
  const s = latin1(bytes);
  const ops = [];
  const inline = [];
  const delimiter = /[\s/[\]<>()%{}]/;
  let numbers = 0;
  let depth = 0;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '%') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '(') {
      let level = 0;
      do {
        if (s[i] === '\\') i++;
        else if (s[i] === '(') level++;
        else if (s[i] === ')') level--;
        i++;
      } while (i < s.length && level > 0);
      continue;
    }
    if (c === '<' && s[i + 1] === '<') { depth++; i += 2; continue; }
    if (c === '>' && s[i + 1] === '>') { depth--; i += 2; continue; }
    if (c === '<') { i = s.indexOf('>', i) + 1; continue; }
    if (c === '[') { depth++; i++; continue; }
    if (c === ']') { depth--; i++; continue; }
    if (c === '/') {
      i++;
      while (i < s.length && !delimiter.test(s[i])) i++;
      continue;
    }
    let j = i;
    while (j < s.length && !delimiter.test(s[j])) j++;
    if (j === i) { i++; continue; }
    const word = s.slice(i, j);
    i = j;
    if (depth > 0 || ['true', 'false', 'null'].includes(word)) continue;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) { numbers++; continue; }
    ops.push([word, numbers]);
    numbers = 0;
    if (word === 'BI') {
      const id = s.slice(i).search(/\sID\s/) + i;
      inline.push(s.slice(i, id).trim());
      const end = /\sEI(?=\s|$)/g;
      end.lastIndex = id + 4;
      const m = end.exec(s);
      i = m ? m.index + 3 : s.length;
      ops.push(['EI', 0]);
    }
  }
  return { ops, inline };
}

/** The colour operators a stream must not have once gray: rg, RG, k, K, and sc, scn, SC, SCN with more than one number. */
function colourOperators(bytes) {
  return operatorsOf(bytes).ops.filter(([op, n]) => ['rg', 'RG', 'k', 'K'].includes(op) || (['sc', 'scn', 'SC', 'SCN'].includes(op) && n > 1));
}

// In the page: what renders of a PDF before and after Black and white show.
const grayHelpers = `
window.__g = {
  /**
   * Page 'index' of both PDFs drawn by pdf.js at 'scale' on white: whether the first has colour (a
   * pixel whose channels differ by more than 40), the most the second's channels differ anywhere,
   * the 8 x 8 cells whose average gray (77 R + 150 G + 29 B) differs by more than 'tolerance'
   * levels (cells touching a 'skip' rectangle [left, top, right, bottom] in pixels left out), the
   * gray of the second at 'probes' and its darkest pixel in 'dark'.
   */
  async look(a, b, index, { scale = 2, tolerance = 10, skip = [], probes = [], dark = null } = {}) {
    const x = await this.render(a, index, scale);
    const y = await this.render(b, index, scale);
    const spread = (d, i) => Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
    const gray = (d, i) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29 + 128) >> 8;
    let beforeColour = false;
    for (let i = 0; i < x.data.length; i += 4) if (spread(x.data, i) > 40) { beforeColour = true; break; }
    let worst = 0;
    let worstAt = null;
    for (let i = 0; i < y.data.length; i += 4) {
      const s = spread(y.data, i);
      if (s > worst) { worst = s; worstAt = [(i / 4) % y.width, Math.floor(i / 4 / y.width)]; }
    }
    const cells = [];
    if (x.width === y.width && x.height === y.height) {
      for (let top = 0; top + 8 <= y.height; top += 8) for (let left = 0; left + 8 <= y.width; left += 8) {
        if (skip.some(([l, t, r, bo]) => left < r && left + 8 > l && top < bo && top + 8 > t)) continue;
        let sa = 0, sb = 0;
        for (let yy = top; yy < top + 8; yy++) for (let xx = left; xx < left + 8; xx++) {
          const i = (yy * y.width + xx) * 4;
          sa += gray(x.data, i);
          sb += gray(y.data, i);
        }
        if (Math.abs(sa - sb) > tolerance * 64) cells.push([left, top, Math.round(sa / 64), Math.round(sb / 64)]);
      }
    } else {
      cells.push(['size', x.width, x.height, y.width, y.height]);
    }
    const probe = probes.map(([px, py]) => gray(y.data, (py * y.width + px) * 4));
    let darkest = 255;
    if (dark) for (let yy = dark[1]; yy < dark[3]; yy++) for (let xx = dark[0]; xx < dark[2]; xx++) darkest = Math.min(darkest, gray(y.data, (yy * y.width + xx) * 4));
    const lightness = (d) => { let s = 0; for (let i = 0; i < d.length; i += 4) s += gray(d, i); return Math.round(s / (d.length / 4)); };
    return { beforeColour, worst, worstAt, badCells: cells.length, cells: cells.slice(0, 4), probe, darkest, before: lightness(x.data), after: lightness(y.data) };
  },
  /**
   * Page 'index' drawn by pdf.js on white, on a canvas with an alpha channel: text is then smoothed
   * in gray (an opaque canvas may smooth it in colour, which would look like colour left).
   */
  async render(b64, index, scale) {
    const pdf = await window.__c.open(b64);
    const p = await pdf.getPage(index + 1);
    const viewport = p.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await p.render({ canvasContext: context, canvas, viewport, background: '#ffffff' }).promise;
    const data = context.getImageData(0, 0, canvas.width, canvas.height);
    await pdf.loadingTask.destroy();
    return data;
  },
  /** A JPEG the browser makes of a linear gradient from 'from' to 'to', diagonal or top to bottom. */
  async gradientJpeg(width, height, from, to, vertical, quality) {
    const c = new OffscreenCanvas(width, height);
    const g = c.getContext('2d');
    const gr = vertical ? g.createLinearGradient(0, 0, 0, height) : g.createLinearGradient(0, 0, width, height);
    gr.addColorStop(0, from);
    gr.addColorStop(1, to);
    g.fillStyle = gr;
    g.fillRect(0, 0, width, height);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality });
    return window.__c.b64(new Uint8Array(await blob.arrayBuffer()));
  },
};
`;

/** Black and white's checks of a result: no error, its outcome, its colour operators. */
const grayOk = (out, msg) => {
  ok(out, msg);
  assert(out.gray && Array.isArray(out.gray.colorPages), `${msg}: Black and white says what it did (${JSON.stringify(out.gray)})`);
};

/**
 * Test 1's PDF (the app's colorsPdf). Page 1: Helvetica text in RGB red, a CMYK rectangle, a blue
 * line, a spot colour at full tint and at half, an uncoloured tiling pattern painted blue, a form
 * that fills green, an inline 2 by 2 RGB picture, a rectangle through a luminosity soft mask whose
 * group paints in a named ICC space of the page's own /ColorSpace dictionary, a square annotation
 * with a red appearance, a link with a blue border, an axial shading from red to blue drawn by sh,
 * a shading pattern of two hard stops (a stitching function) and an axial shading in the spot
 * colour. Page 2: a rectangle in a named ICC RGB space of its own dictionary, an RGB JPEG, an RGB
 * picture with see-through parts (a soft mask), a 2-bit palette over RGB, a CMYK picture, an RGB
 * picture with a colour key and an 8-bit picture in the spot colour with /Decode [1 0].
 */
async function colorsPdf(photo) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const stream = (content, dict = {}) => ctx.register(ctx.flateStream(content, dict));
  const form = (content, box, dict = {}) => stream(content, { Type: 'XObject', Subtype: 'Form', BBox: box, ...dict });
  const icc = () => ctx.obj(['ICCBased', stream(new Uint8Array(0), { N: 3, Alternate: 'DeviceRGB' })]);
  // A spot colour from white (no tint) to dark green (full tint).
  const separation = () => ctx.obj(['Separation', 'Spot', 'DeviceRGB', { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0, 0.4, 0], N: 1 }]);
  // One dictionary for the page and the soft mask's group, as PDFBox writes it (an indirect object).
  const spaces = ctx.register(ctx.obj({ Sep: separation(), P: ['Pattern', 'DeviceRGB'], Icc: icc() }));
  const dots = stream('1 1 4 4 re f', { Type: 'Pattern', PatternType: 1, PaintType: 2, TilingType: 1, BBox: [0, 0, 8, 8], XStep: 8, YStep: 8, Resources: {} });
  const green = form('0 1 0 rg 0 0 60 40 re f', [0, 0, 60, 40], { Resources: {} });
  const red = [1, 0, 0];
  const blue = [0, 0, 1];
  const exponential = (c0, c1) => ({ FunctionType: 2, Domain: [0, 1], C0: c0, C1: c1, N: 1 });
  const axial = (x0, x1, fn, space = 'DeviceRGB') => ({ ShadingType: 2, ColorSpace: space, Coords: [x0, 0, x1, 0], Function: fn, Extend: [true, true] });
  const ax = ctx.obj(axial(180, 290, exponential(red, blue)));
  const sp = ctx.obj(axial(20, 280, exponential([0], [1]), separation()));
  const stops = ctx.obj({
    Type: 'Pattern', PatternType: 2,
    Shading: axial(20, 170, { FunctionType: 3, Domain: [0, 1], Functions: [exponential(red, red), exponential(blue, blue)], Bounds: [0.5], Encode: [0, 1, 0, 1] }),
  });
  const group = form('/Icc cs 1 1 1 sc 0 0 50 100 re f 0.6 0.6 0.6 sc 50 0 50 100 re f 0.25 0.25 0.25 sc 100 0 50 100 re f', [0, 0, 150, 100], {
    Group: { S: 'Transparency', CS: 'DeviceRGB' }, Resources: { ColorSpace: spaces },
  });
  const state = ctx.obj({ SMask: { Type: 'Mask', S: 'Luminosity', G: group } });
  const content = Buffer.concat([
    Buffer.from('BT /F1 24 Tf 1 0 0 rg 20 360 Td (Black and white) Tj ET\n0 1 1 0 k 20 280 80 50 re f\n0 0 1 RG 4 w 120 310 m 280 310 l S\n' +
      '/Sep cs 120 240 70 40 re f\n/Sep cs 0.5 scn 200 240 70 40 re f\n/P cs 0 0 1 /Dots scn 20 160 100 60 re f\nq 1 0 0 1 140 170 cm /Fm Do Q\n' +
      'q 40 0 0 40 220 170 cm BI /W 2 /H 2 /CS /RGB /BPC 8 ID ', 'latin1'),
    Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]),
    Buffer.from('\nEI Q\nq 1 0 0 1 20 40 cm /GS1 gs 0.2 0.6 0.2 rg 0 0 150 100 re f Q\nq 180 128 110 30 re W n /Ax sh Q\n' +
      '/Pattern cs /Stops scn 20 142 150 16 re f\nq 20 8 260 24 re W n /Sp sh Q\n', 'latin1'),
  ]);
  const page1 = doc.addPage([300, 400]);
  page1.node.set(N('Resources'), ctx.obj({
    Font: { F1: font.ref }, ColorSpace: spaces, Pattern: { Dots: dots, Stops: stops }, Shading: { Ax: ax, Sp: sp }, XObject: { Fm: green }, ExtGState: { GS1: state },
  }));
  page1.node.set(N('Contents'), stream(new Uint8Array(content)));
  const square = ctx.obj({
    Type: 'Annot', Subtype: 'Square', Rect: [200, 40, 280, 120], C: red,
    AP: { N: form('1 0 0 RG 4 w 2 2 76 76 re S', [0, 0, 80, 80]) },
  });
  const link = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, 350, 200, 385], C: blue });
  page1.node.set(N('Annots'), ctx.obj([square, link]));

  const page2 = doc.addPage([300, 400]);
  const picture = (width, height, bits, space, samples, dict = {}) => stream(samples, { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: bits, ColorSpace: space, ...dict });
  // A green circle and a half see-through orange square on nothing, as a picture with a soft mask.
  const clearRgb = new Uint8Array(40 * 40 * 3);
  const clearAlpha = new Uint8Array(40 * 40);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    const i = y * 40 + x;
    const circle = Math.max(0, Math.min(1, 16.5 - Math.hypot(x + 0.5 - 20, y + 0.5 - 20)));
    let [r, g, b, a] = [0, 255, 0, circle];
    if (x < 12 && y < 12) {
      // 0x80FF8000 over the circle's colour.
      const over = 128 / 255;
      const outA = over + a * (1 - over);
      r = Math.round((255 * over + r * a * (1 - over)) / outA);
      g = Math.round((128 * over + g * a * (1 - over)) / outA);
      b = 0;
      a = outA;
    }
    clearRgb.set([r, g, b], i * 3);
    clearAlpha[i] = Math.round(a * 255);
  }
  const clear = picture(40, 40, 8, 'DeviceRGB', clearRgb, { SMask: picture(40, 40, 8, 'DeviceGray', clearAlpha) });
  // A palette of red, green, blue and yellow, two bits a pixel.
  const palette = picture(4, 4, 2, ctx.obj(['Indexed', 'DeviceRGB', 3, PDFHexString.fromBytes(Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]))]), Uint8Array.from([0x1b, 0x6c, 0xb1, 0xc6]));
  const ink = picture(16, 16, 8, 'DeviceCMYK', Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => (i % 4 === 1 || i % 4 === 2 ? 255 : 0)));
  // Left half red, right half white; the colour key leaves the white unpainted.
  const keyed = picture(8, 8, 8, 'DeviceRGB', Uint8Array.from({ length: 8 * 8 * 3 }, (_, i) => (i % 3 === 0 || Math.floor(i / 3) % 8 >= 4 ? 255 : 0)), { Mask: [250, 255, 250, 255, 250, 255] });
  // 64 by 4 samples rising from 0 to 252 across, read through /Decode [1 0]: full tint on the left.
  const tinted = picture(64, 4, 8, separation(), Uint8Array.from({ length: 64 * 4 }, (_, i) => (i % 64) * 4), { Decode: [1, 0] });
  const photoImage = ctx.register(ctx.stream(photo, { Type: 'XObject', Subtype: 'Image', Width: 400, Height: 300, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode' }));
  page2.node.set(N('Resources'), ctx.obj({
    ColorSpace: { Icc: icc() },
    XObject: { Photo: photoImage, Clear: clear, Pal: palette, Ink: ink, Key: keyed, Tint: tinted },
  }));
  page2.node.set(N('Contents'), stream('/Icc cs 1 0 0 sc 40 40 200 150 re f\nq 120 0 0 90 20 300 cm /Photo Do Q\nq 60 0 0 60 160 300 cm /Clear Do Q\n' +
    'q 60 0 0 60 230 300 cm /Pal Do Q\nq 60 0 0 60 20 210 cm /Ink Do Q\nq 60 0 0 60 100 210 cm /Key Do Q\nq 60 0 0 60 180 210 cm /Tint Do Q\n'));
  return doc.save();
}

/**
 * A PDF of one page (the app's compactPdf): `colour` (such as "1 0 0 rg") sets the colour of a line
 * of text, beside a picture of black and white noise (one bit a pixel), which neither of Compress's
 * passes changes and which is most of the file, so the PDF can't get 1% smaller; an RGB
 * transparency group. `more(doc, resources)` may add to the resources and return content drawn after.
 */
async function compactPdf(colour, more = () => '') {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  let s = 5;
  const noise = Uint8Array.from({ length: 50 * 400 }, () => { s = (s * 1103515245 + 12345) >>> 0; return s >>> 24; });
  const picture = ctx.register(ctx.flateStream(noise, { Type: 'XObject', Subtype: 'Image', Width: 400, Height: 400, BitsPerComponent: 1, ColorSpace: 'DeviceGray' }));
  const resources = ctx.obj({ Font: { F1: font.ref }, XObject: { Noise: picture } });
  const page = doc.addPage([300, 400]);
  page.node.set(N('Resources'), resources);
  page.node.set(N('Group'), ctx.obj({ S: 'Transparency', CS: 'DeviceRGB' }));
  const extra = more(doc, resources);
  page.node.set(N('Contents'), ctx.register(ctx.flateStream(`BT /F1 18 Tf ${colour} 20 360 Td (Colour or not) Tj ET\nq 200 0 0 200 50 120 cm /Noise Do Q\n${extra}`)));
  return doc.save();
}

/**
 * Test 2's PDF (the app's picturesPdf): on each of 10 pages of 200 points square, a picture 160
 * points square: the spot colour JPEG (tint 0 white), the RGB JPEG drawn inverted, the CMYK JPEG
 * inverted, as it is and with a soft mask, the JPEG 2000 in DeviceRGB and without /ColorSpace, an
 * RGB JPEG whose /ColorTransform 0 the browser would read otherwise than viewers (yellow at the top
 * to blue, 1200 by 1000 with a soft mask: drawn in two bands), a damaged JPEG 2000, the JPEG 2000
 * without /ColorSpace with /SMaskInData 1, and (an 11th page) a gray JPEG 2000 without /ColorSpace.
 */
async function picturesPdf(jpegs, damaged, maskSamples) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const cmyk = fromB64(GRAY_CMYK_JPEG);
  const jp2 = fromB64(GRAY_COLOR_JP2);
  const picture = (bytes, filter, space, size = 32, dict = {}) => ctx.register(ctx.stream(bytes, {
    Type: 'XObject', Subtype: 'Image', Width: size, Height: size, BitsPerComponent: 8, ...(space ? { ColorSpace: space } : {}), Filter: filter, ...dict,
  }));
  // Samples rising from 0 to 254 across, in a spot colour whose tint 0 is white.
  const ramp = encodeGrayJpeg({ width: 128, height: 128, pixels: Uint8Array.from({ length: 128 * 128 }, (_, i) => (i % 128) * 2) }, 95);
  const spot = picture(ramp, 'DCTDecode', ctx.obj(['Separation', 'Spot', 'DeviceGray', { FunctionType: 2, Domain: [0, 1], C0: [1], C1: [0], N: 1 }]), 128);
  const inverted = picture(jpegs.redCyan, 'DCTDecode', 'DeviceRGB', 128, { Decode: [1, 0, 1, 0, 1, 0] });
  const mask = ctx.register(ctx.flateStream(maskSamples, { Type: 'XObject', Subtype: 'Image', Width: 32, Height: 32, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }));
  const tall = ctx.register(ctx.stream(jpegs.yellowBlue, {
    Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 1000, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode',
    DecodeParms: { ColorTransform: 0 },
    SMask: ctx.register(ctx.flateStream(new Uint8Array(64).fill(255), { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 8, BitsPerComponent: 8, ColorSpace: 'DeviceGray' })),
  }));
  const pictures = [
    spot,
    inverted,
    picture(cmyk, 'DCTDecode', 'DeviceCMYK', 32, { Decode: [1, 0, 1, 0, 1, 0, 1, 0] }),
    picture(cmyk, 'DCTDecode', 'DeviceCMYK'),
    picture(cmyk, 'DCTDecode', 'DeviceCMYK', 32, { SMask: mask }),
    picture(jp2, 'JPXDecode', 'DeviceRGB'),
    picture(jp2, 'JPXDecode', null),
    tall,
    picture(damaged, 'JPXDecode', 'DeviceRGB'),
    picture(jp2, 'JPXDecode', null, 32, { SMaskInData: 1 }),
    picture(grayJ2k(32), 'JPXDecode', null),
  ];
  for (const im of pictures) {
    const page = doc.addPage([200, 200]);
    page.node.set(N('Resources'), ctx.obj({ XObject: { Im: im } }));
    page.node.set(N('Contents'), ctx.register(ctx.flateStream('q 160 0 0 160 20 20 cm /Im Do Q\n')));
  }
  return doc.save();
}

/** The app's addUnconvertibleMeshPage: a triangle (type 4) in RGB whose flags are 2 bits, so its records aren't whole bytes. */
function addUnconvertibleMeshPage(doc) {
  const ctx = doc.context;
  const vertices = [[0, 25, 19, 255, 0, 0], [0, 230, 19, 0, 255, 0], [0, 128, 236, 0, 0, 255]];
  const data = [];
  for (const v of vertices) {
    let bits = BigInt(v[0]);
    for (let i = 1; i < 6; i++) bits = (bits << 8n) | BigInt(v[i]);
    bits <<= 6n;
    for (let shift = 40n; shift >= 0n; shift -= 8n) data.push(Number((bits >> shift) & 0xffn));
  }
  const mesh = ctx.register(ctx.stream(Uint8Array.from(data), {
    ShadingType: 4, ColorSpace: 'DeviceRGB', BitsPerCoordinate: 8, BitsPerComponent: 8, BitsPerFlag: 2, Decode: [0, 300, 0, 400, 0, 1, 0, 1, 0, 1],
  }));
  const page = doc.addPage([300, 400]);
  page.node.set(N('Resources'), ctx.obj({ Shading: { Mesh: mesh } }));
  page.node.set(N('Contents'), ctx.register(ctx.flateStream('q 0 0 300 400 re W n /Mesh sh Q\n')));
  return page;
}

/**
 * Black and white on PDFs made here by hand (the app's GrayDeviceTest), in the page `c` works in.
 * `jpegs` holds the browser's JPEGs.
 */
async function grayTests(page, url, c, jpegs) {
  const g = (fn, ...args) => page.evaluate(({ fn, args }) => window.__g[fn](...args), { fn, args });
  const look = (a, b, index, opts) => g('look', b64(a), b64(b), index, opts);
  const noColour = (r, msg) => assert(r.worst <= 3, `${msg}: a pixel in colour at ${r.worstAt} (channels ${r.worst} apart)`);
  const sameLightness = (r, msg) => assert(r.badCells === 0, `${msg}: ${r.badCells} cells of another lightness, such as ${JSON.stringify(r.cells)}`);
  const level = (gray) => GrayMath.level(gray);

  // --- colorsOfEveryKindTurnGrayAndTextStaysText ---
  {
    const original = await colorsPdf(jpegs.redBlue);
    await saveOutput('compress-gray-colors.pdf', original);
    const out = await c.compress({ name: 'colors.pdf', bytes: original }, { level: 'recommended', gray: true });
    grayOk(out, 'colours of every kind');
    await saveOutput('compress-gray-colors-out.pdf', out.bytes);
    assert(out.gray.changed && out.gray.colorPages.length === 0 && !out.keptOriginal, `something turned gray, no page left in colour: ${JSON.stringify(out.gray)}`);
    same(await c.text(out.bytes), await c.text(original), 'the same text');
    const before = await PDFDocument.load(original);
    const after = await PDFDocument.load(out.bytes);
    for (let p = 0; p < 2; p++) assert(imagesOf(after, p).length === imagesOf(before, p).length, `page ${p + 1}: as many pictures`);
    const ctx = after.context;
    const page1 = after.getPages()[0].node;
    const resources = page1.Resources();
    const listed = (kind, name) => ctx.lookup(resources.lookup(N(kind)).get(N(name)));
    const appearance = ctx.lookup(ctx.lookup(ctx.lookup(page1.lookup(N('Annots')).get(0)).get(N('AP'))).get(N('N')));
    const streams = {
      'page 1': pageContent(after, 0), 'page 2': pageContent(after, 1), 'the form': streamData(listed('XObject', 'Fm')),
      'the pattern': streamData(listed('Pattern', 'Dots')), 'the appearance': streamData(appearance),
    };
    for (const [what, bytes] of Object.entries(streams)) same(colourOperators(bytes), [], `${what} sets no colour but gray`);
    // The shadings are gray, the second's function still stitched (its hard stops stay sharp), the
    // spot colour's through a sampled gray function.
    const axial = listed('Shading', 'Ax');
    const stops = ctx.lookup(listed('Pattern', 'Stops').get(N('Shading'))) ?? listed('Pattern', 'Stops').get(N('Shading'));
    const spot = listed('Shading', 'Sp');
    for (const [name, shading] of [['axial', axial], ['stops', stops], ['spot', spot]]) assert(shading.get(N('ColorSpace')) === N('DeviceGray'), `the ${name} shading is DeviceGray`);
    const fnOf = (shading) => { const f = shading.get(N('Function')); return ctx.lookup(f) ?? f; };
    assert(fnOf(stops).get(N('FunctionType')).asNumber() === 3, 'the stops still stitched');
    const spotFn = fnOf(spot);
    assert((spotFn instanceof PDFStream ? spotFn.dict : spotFn).get(N('FunctionType')).asNumber() === 0, 'the spot colour\'s gradient through a sampled gray function');
    assert(fnOf(axial).get(N('FunctionType')).asNumber() === 2, 'the RGB gradient exactly, still exponential');
    // Page 2's pictures: each gray, the soft mask still attached, the colour key now a stencil.
    const pictures = ctx.lookup(after.getPages()[1].node.Resources().get(N('XObject')));
    assert(pictures.keys().length === 6, 'six pictures');
    for (const [name, ref] of pictures.entries()) {
      const space = ctx.lookup(ref).dict.lookup(N('ColorSpace'));
      const palette = space instanceof PDFArray && space.lookup(0) === N('Indexed') && space.lookup(1) === N('DeviceGray');
      assert(space === N('DeviceGray') || palette, `${name.decodeText()} is gray: ${space}`);
    }
    const pictureOf = (name) => ctx.lookup(pictures.get(N(name)));
    assert(pictureOf('Clear').dict.lookup(N('SMask')) instanceof PDFStream, 'the soft mask is still attached');
    const stencil = pictureOf('Key').dict.lookup(N('Mask'));
    assert(stencil instanceof PDFStream && stencil.dict.lookup(N('ImageMask'))?.asBoolean(), 'the colour key is a stencil');
    // The spot colour's picture: a palette of a gray for each sample, its /Decode [1 0] worked in.
    const tint = pictureOf('Tint').dict;
    const grays = tint.lookup(N('ColorSpace'));
    assert(grays.lookup(2).asNumber() === 255 && tint.get(N('Decode')) === undefined, 'a palette of 256 grays, /Decode worked in');
    const table = grays.lookup(3).asBytes();
    assert(table.length === 256 && Math.abs(table[0] - level(GrayMath.rgb(0, 0.4, 0))) <= 1 && table[255] === 255, `sample 0 at full tint, 255 white: ${table[0]}, ${table[255]}`);
    const { inline } = operatorsOf(streams['page 1']);
    assert(inline.length === 1 && /\/CS \/G\b/.test(inline[0]) && /\/BPC 8\b/.test(inline[0]), `the inline picture is 8-bit gray: ${inline[0]}`);
    const groupOf = (doc) => {
      const d = doc.context;
      const states = d.lookup(doc.getPages()[0].node.Resources().get(N('ExtGState')));
      return d.lookup(d.lookup(d.lookup(states.get(N('GS1'))).get(N('SMask'))).get(N('G')));
    };
    assert(Buffer.from(groupOf(before).getContents()).equals(Buffer.from(groupOf(after).getContents())), 'the soft mask\'s group as it was');
    const spaces1 = ctx.lookup(resources.get(N('ColorSpace')));
    assert(['Sep', 'P', 'Icc'].every((k) => spaces1.has(N(k))), `page 1's colour spaces kept for the soft mask: ${spaces1.keys()}`);
    const spaces2 = ctx.lookup(after.getPages()[1].node.Resources().get(N('ColorSpace')));
    assert(!spaces2.has(N('Icc')), 'page 2\'s /Icc is no longer used');
    const annots = page1.lookup(N('Annots'));
    for (const [i, expected] of [GrayMath.rgb(1, 0, 0), GrayMath.rgb(0, 0, 1)].entries()) {
      const colour = ctx.lookup(annots.get(i)).lookup(N('C')).asArray().map((v) => v.asNumber());
      assert(colour.length === 3 && colour.every((v) => Math.abs(v - expected) <= 0.001), `annotation ${i}'s colour is gray: ${colour}`);
    }
    // Drawn, at twice their size: no colour, the same lightness. The CMYK rectangle and the CMYK
    // picture are drawn by the formula, which pdf.js's own CMYK needn't match. So is the spot colour
    // set by cs alone: pdf.js keeps the colour before it there (red, from the CMYK rectangle), as
    // Android's renderer does, where the standard says full tint.
    for (const p of [0, 1]) {
      const skip = p === 0 ? [[36, 136, 204, 244], [236, 236, 384, 324]] : [[36, 256, 164, 384]];
      const r = await look(original, out.bytes, p, {
        tolerance: 10, skip,
        probes: p === 0 ? [[120, 190], [310, 280]] : [[100, 320]],
        dark: p === 0 ? [40, 40, 400, 90] : null,
      });
      assert(r.beforeColour, `the original page ${p + 1} has colour`);
      noColour(r, `page ${p + 1}`);
      sameLightness(r, `page ${p + 1}`);
      if (p === 0) {
        near(r.probe[0], 77, 4, 'the CMYK rectangle by the formula');
        near(r.probe[1], level(GrayMath.rgb(0, 0.4, 0)), 4, 'the spot colour at full tint by the formula');
        assert(r.darkest < 110, `the red text is drawn dark, not gone (${r.darkest})`);
      } else {
        near(r.probe[0], 77, 4, 'the CMYK picture by the formula');
      }
    }
    console.log('ok gray: colours of every kind');
  }

  // --- aSpotColourOrPaletteThatCantBeReadKeepsItsColours ---
  {
    const original = await onePage(async (doc, p) => {
      const ctx = doc.context;
      const table = ctx.register(ctx.stream(new Uint8Array(6), { Filter: 'NoSuchFilter' }));
      p.node.set(N('Resources'), ctx.obj({
        ColorSpace: {
          Spot: ['Separation', 'Black', 'DeviceCMYK', { FunctionType: 4, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1, 0, 1] }],
          Pal: ['Indexed', 'DeviceRGB', 1, table],
        },
      }));
      p.node.set(N('Contents'), ctx.register(ctx.flateStream('/Spot cs 1 scn 20 300 100 50 re f\n/Pal cs 1 sc 20 200 100 50 re f\n1 0 0 rg 20 100 100 50 re f\n')));
    }, [300, 400]);
    const out = await c.compress({ name: 'unreadable.pdf', bytes: original }, { gray: true });
    grayOk(out, 'unreadable spaces');
    assert(out.gray.changed, 'the RGB rectangle turned gray');
    same(out.gray.colorPages, [0], 'the page is still partly in colour');
    const back = await PDFDocument.load(out.bytes);
    same(operatorsOf(pageContent(back, 0)).ops, [['cs', 0], ['scn', 1], ['re', 4], ['f', 0], ['cs', 0], ['sc', 1], ['re', 4], ['f', 0], ['g', 1], ['re', 4], ['f', 0]], 'the spot colour and the palette entry are set as they were');
    const spaces = back.context.lookup(back.getPages()[0].node.Resources().get(N('ColorSpace')));
    assert(spaces.has(N('Spot')) && spaces.has(N('Pal')), 'both spaces kept');
    same(grayDetail(out), { key: 'gray_color_left', count: 1, args: [1, '1'] }, 'the line under it names the page');
    same(compressNotes([{ name: 'unreadable.pdf', result: out }]).map((m) => m.key), ['pdf_gray_partial', ...(savedPercent(out.originalSize, out.bytes.length) == null ? ['pdf_not_smaller'] : [])], 'a part left in colour is said first');
    console.log('ok gray: what can\'t be read keeps its colours');
  }

  // --- colourNothingShowsIsNoChange ---
  {
    const original = await onePage(async (doc, p) => {
      const ctx = doc.context;
      const unused = ctx.register(ctx.flateStream('1 0 0 rg 0 0 60 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 40], Resources: {} }));
      const photo = ctx.register(ctx.stream(jpegs.noise64, { Type: 'XObject', Subtype: 'Image', Width: 64, Height: 64, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode' }));
      p.node.set(N('Resources'), ctx.obj({ XObject: { Unused: unused, Photo: photo } }));
      p.node.set(N('Contents'), ctx.register(ctx.flateStream('0 g 20 300 100 50 re f\n')));
      p.node.set(N('Annots'), ctx.obj([{ Type: 'Annot', Subtype: 'Link', Rect: [20, 300, 120, 350], Border: [0, 0, 0], C: [1, 0, 0] }]));
    }, [300, 400]);
    assert(jpegs.noise64.length >= 2048, `the photo is big enough for Compress's own pass (${jpegs.noise64.length})`);
    const out = await c.compress({ name: 'hidden.pdf', bytes: original }, { gray: true });
    grayOk(out, 'hidden colour');
    assert(!out.gray.changed && out.gray.colorPages.length === 0, `nothing that shows was in colour: ${JSON.stringify(out.gray)}`);
    console.log('ok gray: colour nothing shows is no change');
  }

  // --- whatCantBeTurnedGrayIsSaidAndTheRestIsDone, and cancelling ---
  {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p1 = doc.addPage([300, 400]);
    p1.node.set(N('Resources'), ctx.obj({ Font: { F1: font.ref } }));
    p1.node.set(N('Contents'), ctx.register(ctx.flateStream('BT /F1 24 Tf 1 0 0 rg 20 300 Td (Red text) Tj ET\n')));
    addUnconvertibleMeshPage(doc);
    const bad = ctx.obj(['ICCBased', ctx.register(ctx.stream(new Uint8Array(0), { N: 5 }))]);
    const p3 = doc.addPage([300, 400]);
    p3.node.set(N('Resources'), ctx.obj({ Font: { F1: font.ref }, ColorSpace: { Bad: bad } }));
    p3.node.set(N('Contents'), ctx.register(ctx.flateStream('/Bad cs 1 0 0 0 0 sc 20 200 100 80 re f\nBT /F1 18 Tf 1 0 0 rg 140 230 Td (Beside) Tj ET\n')));
    const original = await doc.save();
    const out = await c.compress({ name: 'partly.pdf', bytes: original }, { gray: true });
    grayOk(out, 'partly');
    assert(out.gray.changed, 'the rest turned gray');
    same(out.gray.colorPages, [1, 2], 'the mesh\'s page and the unreadable colour\'s page');
    same(grayDetail(out), { key: 'gray_color_left', count: 2, args: [2, '2-3'] }, 'the pages named as typed');
    const back = await PDFDocument.load(out.bytes);
    assert(back.getPageCount() === 3, 'three pages');
    for (const p of [0, 2]) {
      const names = operatorsOf(pageContent(back, p)).ops.map(([o]) => o);
      assert(!names.includes('rg') && names.includes('g'), `page ${p + 1}'s text is gray: ${names}`);
    }
    noColour(await look(original, out.bytes, 0), 'the first page');
    // Cancelled once Black and white has turned its first page gray (three pages followed, at once
    // with no pictures, then that page: step 4): it stops before the next page, as the app's
    // GrayDeviceTest cancels inside PdfGray.convert.
    const total = out.progress[0][1];
    assert(total === 3 + 0 + 3 + 1, `three pages followed, three turned gray, saving: ${total}`);
    same(out.progress.map(([d]) => d), [0, 3, 4, 5, 6, 7], 'every step said, in order');
    const cancelled = await c.compress({ name: 'partly.pdf', bytes: original }, { gray: true }, { cancelAt: 4 });
    const reached = Math.max(...cancelled.progress.map(([d]) => d));
    assert(cancelled.error?.name === 'CancelledError' && reached === 4, `cancelled in Black and white, no page done after: ${JSON.stringify(cancelled.error)} ${JSON.stringify(cancelled.progress)}`);
    console.log('ok gray: what can\'t be turned gray is said, the rest is done');
  }

  // --- Cancelled while pdf.js draws a picture alone (route F): the page is never done ---
  {
    const original = await onePage(async (doc, p) => {
      const ctx = doc.context;
      const im = ctx.register(ctx.stream(fromB64(GRAY_CMYK_JPEG), { Type: 'XObject', Subtype: 'Image', Width: 32, Height: 32, BitsPerComponent: 8, ColorSpace: 'DeviceCMYK', Filter: 'DCTDecode' }));
      p.node.set(N('Resources'), ctx.obj({ XObject: { Im: im } }));
      p.node.set(N('Contents'), ctx.register(ctx.flateStream('q 160 0 0 160 20 20 cm /Im Do Q\n')));
    }, [200, 200]);
    // The first picture drawn on a canvas (pdf.js drawing it: Compress's own pass leaves a JPEG this
    // small alone) cancels.
    const r = await page.evaluate(async ({ base, bytes }) => {
      const { compressPdf } = await import(new URL('app/js/engine/compress.js', base).href);
      const controller = new AbortController();
      const progress = [];
      let drawing = false;
      const undo = [globalThis.CanvasRenderingContext2D, globalThis.OffscreenCanvasRenderingContext2D].filter(Boolean).map((type) => {
        const drawImage = type.prototype.drawImage;
        type.prototype.drawImage = function (...args) {
          const out = drawImage.apply(this, args);
          if (!controller.signal.aborted) {
            drawing = true;
            controller.abort();
          }
          return out;
        };
        return () => { type.prototype.drawImage = drawImage; };
      });
      try {
        await compressPdf({ name: 'cmyk.pdf', bytes: window.__c.unb64(bytes) }, { gray: true }, { signal: controller.signal, onProgress: (d, t) => progress.push([d, t]) });
        return { error: null, progress, drawing };
      } catch (e) {
        return { error: e.name, progress, drawing };
      } finally {
        for (const f of undo) f();
      }
    }, { base: url, bytes: b64(original) });
    assert(r.error === 'CancelledError' && r.drawing, `cancelled while pdf.js drew: ${JSON.stringify(r)}`);
    same(r.progress[0], [0, 1 + 1 + 1 + 1], 'a page followed, a picture, the page turned gray, saving');
    assert(Math.max(...r.progress.map(([d]) => d)) === 2, `the page never done: ${JSON.stringify(r.progress)}`);
    console.log('ok gray: cancelled while pdf.js draws');
  }

  // --- theSwitchDecidesWhichFileComesOut ---
  {
    const red = await compactPdf('1 0 0 rg');
    const plain = await c.compress({ name: 'red.pdf', bytes: red }, {});
    ok(plain, 'red without the switch');
    assert(plain.keptOriginal && Buffer.from(plain.bytes).equals(Buffer.from(red)) && plain.gray === null, 'without the switch it can\'t get smaller: kept');
    const grayed = await c.compress({ name: 'red.pdf', bytes: red }, { gray: true });
    grayOk(grayed, 'red with the switch');
    assert(!grayed.keptOriginal && grayed.gray.changed, 'with the switch the gray PDF comes out');
    assert(grayed.bytes.length * 100 > red.length * 99, `not smaller: ${grayed.bytes.length} from ${red.length}`);
    assert(!operatorsOf(pageContent(await PDFDocument.load(grayed.bytes), 0)).ops.some(([o]) => o === 'rg'), 'no rg');
    same(compressNotes([{ name: 'red.pdf', result: grayed }]), [{ key: 'pdf_gray_not_smaller', args: [] }], 'black and white now, no smaller');

    // Only gray: 0 g text, a gray picture, a palette of grays, and an RGB transparency group.
    const onlyGray = await compactPdf('0 g', (doc, resources) => {
      const ctx = doc.context;
      const picture = (bits, space, samples) => ctx.register(ctx.flateStream(samples, { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 8, BitsPerComponent: bits, ColorSpace: space }));
      const grays = ctx.obj(['Indexed', 'DeviceGray', 15, PDFHexString.fromBytes(Uint8Array.from({ length: 16 }, (_, i) => i * 17))]);
      const xobjects = resources.lookup(N('XObject'));
      xobjects.set(N('Gray'), picture(8, 'DeviceGray', Uint8Array.from({ length: 64 }, (_, i) => i * 4)));
      xobjects.set(N('Grays'), picture(4, grays, Uint8Array.from({ length: 32 }, (_, i) => (i * 7) & 0xff)));
      return 'q 40 0 0 40 20 20 cm /Gray Do Q q 40 0 0 40 80 20 cm /Grays Do Q\n';
    });
    const grayOut = await c.compress({ name: 'gray.pdf', bytes: onlyGray }, { gray: true });
    grayOk(grayOut, 'only gray');
    assert(!grayOut.gray.changed && grayOut.keptOriginal && Buffer.from(grayOut.bytes).equals(Buffer.from(onlyGray)), `nothing was in colour: kept as it was (${JSON.stringify(grayOut.gray)})`);

    // A scan's photo: one gray JPEG, at most A4's long side at 150 dpi, smaller than in colour.
    const scan = await onePage(async (doc, p) => {
      draw(doc, p, 'q 495 0 0 650 50 70 cm /Im0 Do Q', { Im0: jpegImage(doc, jpegs.noise, { Width: 1600, Height: 2000, ColorSpace: 'DeviceRGB' }) });
      await caption(doc, p, 'Keep this selectable caption');
    });
    const colour = await c.compress({ name: 'scan.pdf', bytes: scan }, { level: 'recommended' });
    const grayScan = await c.compress({ name: 'scan.pdf', bytes: scan }, { level: 'recommended', gray: true });
    grayOk(grayScan, 'a scan');
    assert(grayScan.gray.changed, 'its photo, turned gray by Compress\'s own pass, is a change');
    assert(grayScan.bytes.length < colour.bytes.length, `gray is smaller: ${grayScan.bytes.length} against ${colour.bytes.length}`);
    const [im] = imagesOf(await PDFDocument.load(grayScan.bytes), 0);
    assert(im.colourSpace === '/DeviceGray' && im.filter === '/DCTDecode' && Math.max(im.width, im.height) <= 1754 && parseJpeg(im.data).components === 1, `one gray JPEG: ${JSON.stringify([im.colourSpace, im.filter, im.width, im.height])}`);
    assert((await c.text(grayScan.bytes))[0].includes('Keep this selectable caption'), 'its caption still text');

    // With a password (real AES-256 and RC4 encryption): opened with it, out gray and without it.
    for (const name of ['flatten-locked.pdf', 'flatten-locked-rc4.pdf']) {
      const locked = new Uint8Array(await fixture(name));
      const open = await c.compress({ name, bytes: locked, password: 'secret' }, { gray: true });
      grayOk(open, name);
      same(open.gray.colorPages, [], `${name}: nothing left in colour`);
      const opened = await PDFDocument.load(open.bytes);
      assert(!opened.context.trailerInfo.Encrypt, `${name}: no password any more`);
      for (let p = 0; p < opened.getPageCount(); p++) same(colourOperators(pageContent(opened, p)), [], `${name}: page ${p + 1} gray`);
      same(await c.text(open.bytes, undefined), await c.text(locked, 'secret'), `${name}: its text`);
    }
    const lockedRed = await (async () => {
      const d = await PDFDocument.load(red);
      await d.encrypt({ userPassword: 'test123', ownerPassword: 'owner' });
      return d.save();
    })();
    const missing = await c.compress({ name: 'locked.pdf', bytes: lockedRed }, { gray: true });
    assert(missing.error?.name === 'PasswordError', 'a password is asked for');
    const unlocked = await c.compress({ name: 'locked.pdf', bytes: lockedRed, password: 'test123' }, { gray: true });
    grayOk(unlocked, 'locked red');
    assert(unlocked.gray.changed && !(await PDFDocument.load(unlocked.bytes)).context.trailerInfo.Encrypt, 'gray, and without the password');

    // Several PDFs: only the one asked for is gray, and the messages say so.
    const first = grayed;
    const second = await c.compress({ name: 'red.pdf', bytes: red }, {});
    assert(first.gray.changed && second.gray === null && second.keptOriginal, 'only the first is gray; the second as it was');
    same(compressNotes([
      { name: 'first.pdf', result: first }, { name: 'second.pdf', result: second },
      { name: 'partly.pdf', result: { ...first, gray: { changed: true, colorPages: [1] } } },
    ]), [
      { key: 'batch_gray_partial', count: 1, args: [1, 'partly.pdf'] },
      { key: 'batch_gray_not_smaller', count: 1, args: [1, 'first.pdf'] },
      { key: 'batch_not_smaller', count: 1, args: [1, 'partly.pdf'] },
    ], 'several: parts left in colour, then those made gray no smaller, then the others');
    console.log('ok gray: the switch decides which file comes out');
  }

  // --- What else a PDF draws with: shared content, forms, Type 3 glyphs, transfer functions,
  // fields' text colour, transparency groups, thumbnails, default spaces, inline pictures ----------
  {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const shared = ctx.register(ctx.flateStream('q 0 0 1 rg 10 10 80 80 re f Q /Fm Do\n'));
    const fm = ctx.register(ctx.flateStream('1 0 0 rg 100 10 50 50 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300] }));
    const glyphColour = ctx.register(ctx.flateStream('500 0 d0 1 0 0 rg 0 0 500 700 re f'));
    const glyphPlain = ctx.register(ctx.flateStream('500 0 0 0 500 700 d1 1 0 0 rg 0 0 500 700 re f'));
    const type3 = ctx.obj({
      Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 500, 700], FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      CharProcs: { a: glyphColour, b: glyphPlain }, Encoding: { Type: 'Encoding', Differences: [97, 'a', 'b'] }, FirstChar: 97, LastChar: 98, Widths: [500, 500], Resources: {},
    });
    const tr = [1, 2, 3, 4].map((k) => ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0], C1: [k / 4], N: 1 }));
    const state = ctx.obj({ TR: tr });
    const thumb = ctx.register(ctx.stream(new Uint8Array(12), { Width: 2, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
    const resources = ctx.obj({ Font: { F1: font.ref, T3: type3 }, XObject: { Fm: fm }, ExtGState: { TR: state } });
    for (let i = 0; i < 2; i++) {
      const p = doc.addPage([300, 300]);
      p.node.set(N('Resources'), resources);
      p.node.set(N('Contents'), ctx.obj([shared, ctx.register(ctx.flateStream(`BT /T3 40 Tf 20 200 Td (a) Tj ET /TR gs BT /F1 12 Tf 0 0 1 rg 20 150 Td (Page ${i + 1}) Tj ET`))]));
      p.node.set(N('Thumb'), thumb);
      p.node.set(N('Group'), ctx.obj({ S: 'Transparency', CS: 'DeviceRGB' }));
    }
    // A field whose text is red, its widget on page 1; the form's own /DA blue.
    const widget = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('name'), Rect: [20, 20, 200, 50], DA: PDFString.of('/Helv 12 Tf 1 0 0 rg'), P: doc.getPages()[0].ref,
      MK: { BG: [1, 1, 0], BC: [0, 0, 0, 1] }, IC: [0, 1, 0],
    }));
    // A field whose widget is its kid: its /DA is on the field alone, which no page lists.
    const parent = ctx.register(ctx.obj({ FT: 'Tx', T: PDFString.of('parent'), DA: PDFString.of('/Helv 10 Tf 0 1 0 rg') }));
    const kid = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [20, 60, 200, 90], Parent: parent, P: doc.getPages()[0].ref }));
    ctx.lookup(parent).set(N('Kids'), ctx.obj([kid]));
    doc.getPages()[0].node.set(N('Annots'), ctx.obj([widget, kid]));
    doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [widget, parent], DA: PDFString.of('/Helv 0 Tf 0 0 1 rg') }));
    // Page 3: /DefaultGray a spot colour, an inline palette, an inline JPEG (left), damaged content.
    const p3 = doc.addPage([300, 300]);
    p3.node.set(N('Resources'), ctx.obj({
      ColorSpace: { DefaultGray: ['Separation', 'Spot', 'DeviceRGB', { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [1, 0, 0], N: 1 }] },
    }));
    const tinyJpeg = encodeGrayJpeg({ width: 2, height: 2, pixels: new Uint8Array([0, 80, 160, 240]) }, 90);
    p3.node.set(N('Contents'), ctx.register(ctx.flateStream(new Uint8Array(Buffer.concat([
      Buffer.from('1 g 10 10 50 50 re f\nq 40 0 0 40 100 100 cm BI /W 2 /H 1 /CS [/I /RGB 1 <FF0000 0000FF>] /BPC 8 ID ', 'latin1'),
      Buffer.from([0, 1]),
      Buffer.from('\nEI Q\nq 40 0 0 40 160 100 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /DCT ID ', 'latin1'),
      Buffer.from(tinyJpeg),
      Buffer.from('\nEI Q\n', 'latin1'),
    ])))));
    // Page 4: content whose data is cut short, beside red text: the page is named, left as it was.
    const p4 = doc.addPage([300, 300]);
    p4.node.set(N('Resources'), ctx.obj({ Font: { F1: font.ref } }));
    let words = '';
    for (let i = 0; i < 400; i++) words += `0 0 1 rg ${i % 290} ${(i * 7) % 290} 10 10 re f
`;
    const whole = zlibSync(new TextEncoder().encode(words));
    const broken = whole.slice(0, whole.length >> 1);
    p4.node.set(N('Contents'), ctx.obj([ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'FlateDecode' }), broken)), ctx.register(ctx.flateStream('BT /F1 12 Tf 1 0 0 rg 20 150 Td (Beside) Tj ET'))]));
    const original = await doc.save();
    const out = await c.compress({ name: 'assorted.pdf', bytes: original }, { gray: true });
    grayOk(out, 'assorted');
    await saveOutput('compress-gray-assorted-out.pdf', out.bytes);
    same(out.gray.colorPages, [2, 3], `the inline JPEG's page and the damaged content's page: ${JSON.stringify(out.gray)}`);
    const back = await PDFDocument.load(out.bytes);
    const b = back.context;
    const [n1, n2, n3, n4] = back.getPages().map((p) => p.node);
    // Each page got its own content; the stream they shared, and the form they draw, are gray.
    assert(b.lookup(n1.get(N('Contents'))) !== b.lookup(n2.get(N('Contents'))), 'each page its own content');
    for (const p of [0, 1]) same(colourOperators(pageContent(back, p)), [], `page ${p + 1} gray`);
    const res = n1.Resources();
    same(colourOperators(streamData(b.lookup(res.lookup(N('XObject')).get(N('Fm'))))), [], 'the form both pages draw is gray');
    const procs = res.lookup(N('Font')).lookup(N('T3')).lookup(N('CharProcs'));
    assert(latin1(streamData(procs.lookup(N('a')))).includes('0.3008 g'), 'a d0 glyph\'s colour is gray');
    assert(latin1(streamData(procs.lookup(N('b')))).includes('1 0 0 rg'), 'a d1 glyph is left as it is: its colours are ignored');
    const trNow = res.lookup(N('ExtGState')).lookup(N('TR')).lookup(N('TR'));
    assert(trNow instanceof PDFDict && trNow.lookup(N('C1')).lookup(0).asNumber() === 1, 'a transfer function of four becomes its fourth');
    assert(!n1.has(N('Thumb')) && !n2.has(N('Thumb')), 'thumbnails go');
    assert(n1.lookup(N('Group')).get(N('CS')) === N('DeviceGray'), 'the transparency group is gray');
    const w = b.lookup(n1.lookup(N('Annots')).get(0));
    same(w.lookup(N('DA')).decodeText(), '/Helv 12 Tf 0.3008 g', 'the field\'s text colour');
    same(back.catalog.lookup(N('AcroForm')).lookup(N('DA')).decodeText(), '/Helv 0 Tf 0.1133 g', 'the form\'s text colour');
    same(back.catalog.lookup(N('AcroForm')).lookup(N('Fields')).lookup(1).lookup(N('DA')).decodeText(), `/Helv 10 Tf ${pdfNumber(GrayMath.rgb(0, 1, 0))} g`, 'a field\'s text colour above its widget');
    same(w.lookup(N('MK')).lookup(N('BG')).asArray().map((v) => v.asNumber()), Array(3).fill(Number(pdfNumber(GrayMath.rgb(1, 1, 0)))), 'a widget\'s background');
    same(w.lookup(N('MK')).lookup(N('BC')).asArray().map((v) => v.asNumber()), [0, 0, 0], 'a widget\'s CMYK border');
    same(w.lookup(N('IC')).asArray().map((v) => v.asNumber()), Array(3).fill(Number(pdfNumber(150 / 256))), 'an interior colour');
    // Page 3: g read through the spot colour /DefaultGray, which goes; the inline palette gray; the inline JPEG as it was.
    const third = pageContent(back, 2);
    assert(latin1(third).startsWith('1 g') === false && latin1(third).includes(`${pdfNumber(GrayMath.rgb(1, 0, 0))} g`), `g read through /DefaultGray: ${latin1(third).slice(0, 40)}`);
    assert(!n3.Resources().lookup(N('ColorSpace')).has(N('DefaultGray')), 'the spot colour /DefaultGray taken out');
    const { inline } = operatorsOf(third);
    assert(/\/CS \[ ?\/I \/G 1 </.test(inline[0]), `the inline palette is gray: ${inline[0]}`);
    assert(/\/F \/DCT/.test(inline[1]) && /\/CS \/RGB/.test(inline[1]), `the inline JPEG as it was: ${inline[1]}`);
    assert(latin1(third).includes(latin1(tinyJpeg)), 'its data byte for byte');
    // Page 4's damaged stream left exactly as it was.
    const fourth = b.lookup(n4.get(N('Contents')));
    assert(fourth instanceof PDFArray && Buffer.from(b.lookup(fourth.get(0)).getContents()).equals(Buffer.from(broken)), 'the damaged content as it was');
    const r = await look(original, out.bytes, 0);
    noColour(r, 'assorted page 1');
    console.log('ok gray: shared content, glyphs, transfer functions, fields, groups, thumbnails, inline pictures');
  }

  // --- Where an inline picture's data ends, and when one is left as it was: a page each ---
  {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const at = 'q 40 0 0 40 20 200 cm BI /W 2 /H 1 /CS /RGB /BPC 8 ';
    const text = (words) => `\nEI Q BT /F1 12 Tf 1 0 0 rg 20 100 Td (${words}) Tj ET\n`;
    const rgb = [255, 0, 0, 0, 0, 255];
    const pages = [
      // An accented letter, and a UTF-16 /ActualText, just after the picture.
      [`${at}ID `, rgb, text('Caf\xe9')],
      [`${at}ID `, rgb, '\nEI Q /Span <</ActualText (\xfe\xff\x00A)>> BDC BT /F1 12 Tf 1 0 0 rg 20 100 Td (A) Tj ET EMC\n'],
      // ASCIIHex and ASCII85 data with EI right after their end mark.
      [`${at}/F /AHx ID FF00000000FF>${text('Hex').slice(1)}`],
      [`${at}/F /A85 ID rr<$!!<3~>${text('Ascii85').slice(1)}`],
      // Neutral samples whose grays are " EI ": written as ASCIIHex, so no reader stops in them.
      ['q 40 0 0 40 20 200 cm BI /W 4 /H 1 /CS /RGB /BPC 8 ID ', [32, 32, 32, 69, 69, 69, 73, 73, 73, 32, 32, 32], text('Samples')],
      // Data read by /L that holds " EI ", where a reader without /L stops: left, its page named.
      ['q 40 0 0 40 20 200 cm BI /W 4 /H 1 /CS /RGB /BPC 8 /L 12 ID ', [32, 69, 73, 32, 1, 2, 3, 4, 5, 6, 7, 8], text('Named')],
    ];
    const bytesOf = (parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)));
    for (const parts of pages) {
      const p = doc.addPage([300, 300]);
      p.node.set(N('Resources'), ctx.obj({ Font: { F1: font.ref } }));
      p.node.set(N('Contents'), ctx.register(ctx.flateStream(bytesOf(parts))));
    }
    const original = await doc.save();
    const out = await c.compress({ name: 'inline.pdf', bytes: original }, { gray: true });
    grayOk(out, 'inline pictures');
    assert(out.gray.changed, 'turned gray');
    same(out.gray.colorPages, [5], 'only the page whose picture holds " EI " is named');
    same(await c.text(out.bytes), await c.text(original), 'every page\'s text, nothing after a picture lost');
    const back = await PDFDocument.load(out.bytes);
    for (let p = 0; p < 5; p++) {
      const content = pageContent(back, p);
      same(colourOperators(content), [], `page ${p + 1} sets no colour but gray`);
      const { inline } = operatorsOf(content);
      assert(inline.length === 1 && /\/CS \/G\b/.test(inline[0]), `page ${p + 1}: the picture is gray: ${inline[0]}`);
    }
    const fifth = latin1(pageContent(back, 4));
    assert(/\/F \/AHx\b/.test(operatorsOf(pageContent(back, 4)).inline[0]) && fifth.includes('\nID\n20454920>\nEI\n'), `grays " EI " written as ASCIIHex: ${fifth.slice(0, 120)}`);
    const sixth = latin1(pageContent(back, 5));
    assert(sixth.includes(latin1(bytesOf(pages[5].slice(0, 2)))), 'the picture holding " EI " as it was, byte for byte');
    assert(!sixth.includes('1 0 0 rg') && sixth.includes(`${pdfNumber(GrayMath.rgb(1, 0, 0))} g`), 'the text beside it gray');
    for (let p = 0; p < 4; p++) noColour(await look(original, out.bytes, p), `inline page ${p + 1}`);
    console.log('ok gray: where inline pictures end');
  }

  // --- Rules each with a check of its own: a mesh, /Background, /Matte, a redaction's /OC, /R and
  // /D appearances, a form's transparency group, a form without resources two pages draw, an
  // uncoloured pattern without resources ---
  {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const flate = (content, dict = {}) => ctx.register(ctx.flateStream(content, dict));
    // Page 1: a type 4 mesh (8-bit flags, coordinates and colours) red, green and blue; an axial
    // shading pattern with a red /Background; a form in an RGB transparency group.
    const mesh = ctx.register(ctx.stream(Uint8Array.from([0, 25, 19, 255, 0, 0, 0, 230, 19, 0, 255, 0, 0, 128, 236, 0, 0, 255]), {
      ShadingType: 4, ColorSpace: 'DeviceRGB', BitsPerCoordinate: 8, BitsPerComponent: 8, BitsPerFlag: 8, Decode: [0, 300, 0, 400, 0, 1, 0, 1, 0, 1],
    }));
    const axial = ctx.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [0, 0, 300, 0], Function: { FunctionType: 2, Domain: [0, 1], C0: [0, 1, 0], C1: [0, 0, 1], N: 1 }, Background: [1, 0, 0] });
    const grouped = flate('1 0 0 rg 0 0 40 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 40], Resources: {}, Group: { S: 'Transparency', CS: 'DeviceRGB' } });
    const p1 = doc.addPage([300, 400]);
    p1.node.set(N('Resources'), ctx.obj({ Shading: { Mesh: mesh }, Pattern: { Ax: { Type: 'Pattern', PatternType: 2, Shading: axial } }, XObject: { Grouped: grouped } }));
    p1.node.set(N('Contents'), flate('q 0 0 300 300 re W n /Mesh sh Q /Pattern cs /Ax scn 0 320 300 80 re f q 1 0 0 1 240 330 cm /Grouped Do Q\n'));
    // Page 2: an RGB picture whose soft mask has /Matte red; a redaction with /IC and /OC; a square
    // with /N, /R and /D appearances (the last by state).
    const matteMask = flate(new Uint8Array(256).fill(200), { Type: 'XObject', Subtype: 'Image', Width: 16, Height: 16, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Matte: [1, 0, 0] });
    const matted = flate(Uint8Array.from({ length: 16 * 16 * 3 }, (_, i) => (i % 3 === 0 ? 255 : 40)), { Type: 'XObject', Subtype: 'Image', Width: 16, Height: 16, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', SMask: matteMask });
    const appearance = (colour) => flate(`${colour} rg 0 0 80 40 re f`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 40] });
    const p2 = doc.addPage([300, 400]);
    p2.node.set(N('Resources'), ctx.obj({ XObject: { Pic: matted } }));
    p2.node.set(N('Contents'), flate('q 100 0 0 100 50 50 cm /Pic Do Q\n'));
    p2.node.set(N('Annots'), ctx.obj([
      { Type: 'Annot', Subtype: 'Redact', Rect: [10, 300, 100, 350], IC: [1, 0, 0], OC: [0, 1, 0] },
      { Type: 'Annot', Subtype: 'Square', Rect: [150, 300, 230, 340], AP: { N: appearance('1 0 0'), R: appearance('0 1 0'), D: { On: appearance('0 0 1') } } },
    ]));
    // Pages 3 and 4: one form without resources, filling with an uncoloured pattern in an RGB
    // pattern space, drawn by both pages, each with resources of its own.
    const shared = flate('/P cs 1 0 0 /Dots scn 0 0 200 200 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200] });
    for (let i = 0; i < 2; i++) {
      const dots = flate('0 0 4 4 re f', { Type: 'Pattern', PatternType: 1, PaintType: 2, TilingType: 1, BBox: [0, 0, 8, 8], XStep: 8, YStep: 8, Resources: {} });
      const p = doc.addPage([300, 400]);
      p.node.set(N('Resources'), ctx.obj({ XObject: { Fm: shared }, Pattern: { Dots: dots }, ColorSpace: { P: ['Pattern', 'DeviceRGB'] } }));
      p.node.set(N('Contents'), flate('q 1 0 0 1 50 50 cm /Fm Do Q\n'));
    }
    // Page 5: an uncoloured pattern without resources (its content, never read, may use the page's
    // colour spaces), and a colour space nothing names.
    const loose = flate('0 0 4 4 re f', { Type: 'Pattern', PatternType: 1, PaintType: 2, TilingType: 1, BBox: [0, 0, 8, 8], XStep: 8, YStep: 8 });
    const p5 = doc.addPage([300, 400]);
    p5.node.set(N('Resources'), ctx.obj({ Pattern: { Dots: loose }, ColorSpace: { P: ['Pattern', 'DeviceRGB'], Extra: ['ICCBased', flate(new Uint8Array(0), { N: 3 })] } }));
    p5.node.set(N('Contents'), flate('/P cs 1 0 0 /Dots scn 20 20 100 100 re f\n'));
    const original = await doc.save();
    const out = await c.compress({ name: 'rules.pdf', bytes: original }, { gray: true });
    grayOk(out, 'rules');
    assert(out.gray.changed && out.gray.colorPages.length === 0, `all turned gray: ${JSON.stringify(out.gray)}`);
    const back = await PDFDocument.load(out.bytes);
    const b = back.context;
    const [n1, n2, n3, n4, n5] = back.getPages().map((p) => p.node);
    const gray = (r, g, bl) => Number(pdfNumber(GrayMath.rgb(r, g, bl)));
    const numbers = (array) => array.asArray().map((v) => b.lookup(v) ?? v).map((v) => v.asNumber());
    // The mesh: each vertex's colour one gray in its data.
    const meshNow = b.lookup(n1.Resources().lookup(N('Shading')).get(N('Mesh')));
    assert(meshNow.dict.get(N('ColorSpace')) === N('DeviceGray'), 'the mesh is DeviceGray');
    same(numbers(meshNow.dict.lookup(N('Decode'))), [0, 300, 0, 400, 0, 1], 'the mesh\'s /Decode: one gray');
    const vertices = Array.from(decodePDFRawStream(meshNow).decode());
    same(vertices.filter((_, i) => i % 4 !== 3), [0, 25, 19, 0, 230, 19, 0, 128, 236], 'its flags and coordinates as they were');
    const levels = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(([r, g, bl]) => GrayMath.level(GrayMath.rgb(r, g, bl)));
    assert(vertices.length === 12 && [3, 7, 11].every((i, k) => Math.abs(vertices[i] - levels[k]) <= 1), `its colours gray: ${vertices}`);
    const axialNow = n1.Resources().lookup(N('Pattern')).lookup(N('Ax')).lookup(N('Shading'));
    assert(axialNow.get(N('ColorSpace')) === N('DeviceGray'), 'the axial shading is DeviceGray');
    same(numbers(axialNow.lookup(N('Background'))), [gray(1, 0, 0)], 'its /Background gray');
    const groupedNow = b.lookup(n1.Resources().lookup(N('XObject')).get(N('Grouped')));
    assert(groupedNow.dict.lookup(N('Group')).get(N('CS')) === N('DeviceGray'), 'the form\'s transparency group is gray');
    same(colourOperators(streamData(groupedNow)), [], 'the form is gray');
    // The picture with /Matte; the redaction; the square's appearances.
    const picture = b.lookup(n2.Resources().lookup(N('XObject')).get(N('Pic')));
    assert(picture.dict.get(N('ColorSpace')) === N('DeviceGray'), 'the picture is gray');
    same(numbers(b.lookup(picture.dict.get(N('SMask'))).dict.lookup(N('Matte'))), [gray(1, 0, 0)], 'its soft mask\'s /Matte gray');
    const [redact, square] = n2.lookup(N('Annots')).asArray().map((ref) => b.lookup(ref));
    same(numbers(redact.lookup(N('IC'))), Array(3).fill(gray(1, 0, 0)), 'the redaction\'s /IC');
    same(numbers(redact.lookup(N('OC'))), Array(3).fill(gray(0, 1, 0)), 'the redaction\'s /OC');
    const ap = square.lookup(N('AP'));
    for (const [name, stream] of [['N', ap.lookup(N('N'))], ['R', ap.lookup(N('R'))], ['D', ap.lookup(N('D')).lookup(N('On'))]]) {
      same(colourOperators(streamData(stream)), [], `the /${name} appearance is gray`);
    }
    // The second page drawing the form has the gray pattern space its content now names, and keeps its own.
    const spaces4 = n4.Resources().lookup(N('ColorSpace'));
    const grayPattern = spaces4.lookup(N('UsugamiGrayPattern'));
    assert(grayPattern instanceof PDFArray && grayPattern.asArray().map(String).join(' ') === '/Pattern /DeviceGray', `page 4 has the gray pattern space: ${spaces4}`);
    assert(spaces4.has(N('P')), 'page 4 keeps its own colour spaces');
    assert(latin1(streamData(b.lookup(n3.Resources().lookup(N('XObject')).get(N('Fm'))))).includes('/UsugamiGrayPattern cs'), 'the form fills in the gray pattern space');
    // The uncoloured pattern without resources keeps every colour space of the page.
    const spaces5 = n5.Resources().lookup(N('ColorSpace'));
    assert(spaces5.has(N('P')) && spaces5.has(N('Extra')), `page 5's colour spaces kept: ${spaces5.keys()}`);
    for (let p = 0; p < 5; p++) noColour(await look(original, out.bytes, p), `rules page ${p + 1}`);
    const dotted = await look(original, out.bytes, 3, { dark: [100, 300, 500, 700] });
    assert(dotted.darkest < 200, `page 4's dots drawn: ${dotted.darkest}`);
    sameLightness(await look(original, out.bytes, 0, { tolerance: 12 }), 'the mesh page');
    console.log('ok gray: meshes, backgrounds, mattes, redactions, appearances, groups, shared forms, uncoloured patterns');
  }

  // --- Route F: the outer edge of a picture a renderer leaves uncovered takes the gray inside it;
  // a pixel not drawn inside it means the picture wasn't drawn ---
  {
    const square = (inset) => onePage(async (doc, p) => {
      p.node.set(N('Contents'), doc.context.register(doc.context.flateStream(`1 0 0 rg ${inset} ${inset} ${8 - 2 * inset} ${8 - 2 * inset} re f`)));
    }, [8, 8]);
    const r = await page.evaluate(async ({ base, edge, inner }) => {
      const { GrayPictures } = await import(new URL('app/js/engine/compress/gray-pictures.js', base).href);
      const pictures = new GrayPictures(null, { check: async () => {} });
      const drawn = async (b64) => {
        const gray = { width: 8, height: 8, pixels: new Uint8Array(64) };
        const colour = await pictures.drawn(window.__c.unb64(b64), gray);
        return { colour, pixels: Array.from(gray.pixels) };
      };
      return { edge: await drawn(edge), inner: await drawn(inner) };
    }, { base: url, edge: b64(await square(1)), inner: b64(await square(2)) });
    const red = GrayMath.rgb8(255, 0, 0);
    assert(r.edge.colour === true && r.edge.pixels.every((v) => v === red), `the edge left uncovered takes the red's gray (${red}): ${JSON.stringify(r.edge)}`);
    assert(r.inner.colour === null, `a pixel inside not drawn: not drawn (${JSON.stringify(r.inner.colour)})`);
    console.log('ok gray: route F\'s edges');
  }

  // --- Damaged and empty PDFs ---
  {
    const garbage = await c.compress({ name: 'garbage.pdf', bytes: new TextEncoder().encode('%PDF-1.7\nnot a pdf at all') }, { gray: true });
    assert(garbage.error?.key === 'pdf_import_failed', `a file that isn't a PDF: ${JSON.stringify(garbage.error)}`);
    const empty = await onePage(() => {});
    const out = await c.compress({ name: 'empty.pdf', bytes: empty }, { gray: true });
    grayOk(out, 'an empty page');
    assert(!out.gray.changed && out.keptOriginal, 'nothing to turn gray: kept as it was');
    console.log('ok gray: damaged and empty PDFs');
  }
}

/**
 * Pictures Compress alone leaves as they are turn gray too (the app's picturesCompressAloneLeave…),
 * one on each page, through the browser (route E) and pdf.js drawing them alone (route F).
 */
async function grayPicturesTest(page, url, c, jpegs, browser) {
  const g = (fn, ...args) => page.evaluate(({ fn, args }) => window.__g[fn](...args), { fn, args });
  // A JP2 file's signature, then nothing a decoder can read.
  let s = 7;
  const damaged = Uint8Array.from([0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a, ...Array.from({ length: 200 }, () => { s = (s * 1103515245 + 12345) >>> 0; return s >>> 24; })]);
  // Opaque but for the right quarter, which is mostly see-through.
  const maskSamples = Uint8Array.from({ length: 32 * 32 }, (_, i) => (i % 32 < 24 ? 255 : 0x60));
  const original = await picturesPdf(jpegs, damaged, maskSamples);
  if (browser === 'chromium') await saveOutput('compress-gray-pictures.pdf', original);
  const out = await c.compress({ name: 'pictures.pdf', bytes: original }, { level: 'recommended', gray: true });
  grayOk(out, `${browser}: pictures`);
  if (browser === 'chromium') await saveOutput('compress-gray-pictures-out.pdf', out.bytes);
  assert(out.gray.changed, `${browser}: pictures turned gray`);
  same(out.gray.colorPages, [8, 9], `${browser}: only the damaged JPEG 2000's page and the one with /SMaskInData are left in colour`);
  const back = await PDFDocument.load(out.bytes);
  assert(back.getPageCount() === 11, 'eleven pages');
  for (let p = 0; p < 8; p++) {
    const [im] = imagesOf(back, p);
    assert(im.colourSpace === '/DeviceGray' && im.filter === '/DCTDecode' && im.decode === undefined && parseJpeg(im.data).components === 1, `${browser}: page ${p + 1} a gray JPEG: ${JSON.stringify([im.colourSpace, im.filter, im.decode])}`);
    // A picture with a soft mask (pages 5 and 8) at quality 85; the others at the level's (68).
    const quality = p === 4 || p === 7 ? 85 : 68;
    assert(quantTable(im.data) === grayQuality(quality), `${browser}: page ${p + 1} at quality ${quality}`);
  }
  const grayJpx = imagesOf(back, 10)[0];
  assert(grayJpx.filter === '/JPXDecode' && grayJpx.colourSpace === undefined && Buffer.from(grayJpx.data).equals(Buffer.from(grayJ2k(32))), `${browser}: the gray JPEG 2000 without /ColorSpace as it was`);
  const masked = imagesOf(back, 4)[0];
  const maskNow = back.context.lookup(refOf(masked.smask));
  assert(Buffer.from(decodePDFRawStream(maskNow).decode()).equals(Buffer.from(maskSamples)), `${browser}: the soft mask as it was`);
  same([masked.width, masked.height], [32, 32], `${browser}: a picture with a soft mask keeps its size`);
  const banded = imagesOf(back, 7)[0];
  same([banded.width, banded.height], [1200, 1000], `${browser}: drawn in two bands, its size kept`);
  const left = imagesOf(back, 8)[0];
  assert(left.filter === '/JPXDecode' && left.colourSpace === '/DeviceRGB' && Buffer.from(left.data).equals(Buffer.from(damaged)), `${browser}: the damaged picture as it was`);
  const alpha = imagesOf(back, 9)[0];
  assert(alpha.colourSpace === undefined && Buffer.from(alpha.data).equals(Buffer.from(fromB64(GRAY_COLOR_JP2))), `${browser}: the picture with /SMaskInData as it was`);
  const lightness = [];
  for (let p = 0; p < 8; p++) {
    const r = await g('look', b64(original), b64(out.bytes), p, { tolerance: p < 2 ? 12 : 16 });
    if (p > 0) assert(r.beforeColour, `${browser}: the original page ${p + 1} has colour`);
    assert(r.worst <= 3, `${browser}: page ${p + 1} has no colour (${r.worst} at ${r.worstAt})`);
    assert(r.badCells === 0, `${browser}: page ${p + 1} as light as it was: ${r.badCells} cells such as ${JSON.stringify(r.cells)}`);
    lightness.push(r.before);
  }
  // The CMYK JPEG's inks inverted by /Decode and as they are draw differently.
  assert(Math.abs(lightness[2] - lightness[3]) > 20, `${browser}: the CMYK pages differ: ${lightness[2]} and ${lightness[3]}`);
  console.log(`ok gray pictures ${browser}`);
}

/** The browser's JPEGs Black and white's tests use; made once (in Chromium) and shared by every browser. */
async function makeGrayJpegs(page, c) {
  const g = async (fn, ...args) => new Uint8Array(Buffer.from(await page.evaluate(({ fn, args }) => window.__g[fn](...args), { fn, args }), 'base64'));
  return {
    noise64: await c.jpeg('noise', 64, 64, 0.9),
    redBlue: await g('gradientJpeg', 400, 300, '#ff0000', '#0000ff', false, 0.9),
    redCyan: await g('gradientJpeg', 128, 128, '#ff0000', '#00ffff', false, 0.9),
    yellowBlue: await g('gradientJpeg', 1200, 1000, '#ffff00', '#0000ff', true, 0.9),
  };
}

let jpegs;
let grayJpegs;

await withPage(async (page, url) => {
  await page.goto(url + 'app/fonts/OFL.txt');
  await page.evaluate(pageHelpers);
  await page.evaluate(grayHelpers);
  const c = inPage(page, url);
  jpegs = await makeJpegs(c);
  grayJpegs = { ...await makeGrayJpegs(page, c), noise: jpegs.noise };

  // --- Black and white ---------------------------------------------------------------------------
  await grayTests(page, url, c, grayJpegs);
  await grayPicturesTest(page, url, c, grayJpegs, 'chromium');
  {
    // A big picture Compress's own pass leaves (one bit a component) is turned gray a row at a
    // time, the page painting meanwhile, and stays lossless and its size.
    const w = 3000;
    const h = 3000;
    const rowBytes = Math.ceil((w * 3) / 8);
    const samples = new Uint8Array(rowBytes * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const bit = x * 3 + ((Math.floor(x / 300) + Math.floor(y / 7)) % 3);
      samples[y * rowBytes + (bit >> 3)] |= 0x80 >> (bit & 7);
    }
    const source = await onePage(async (doc, p) => {
      draw(doc, p, 'q 500 0 0 500 40 300 cm /Im0 Do Q', { Im0: flateImage(doc, samples, { Width: w, Height: h, BitsPerComponent: 1, ColorSpace: 'DeviceRGB' }) });
    });
    const r = await page.evaluate(async ({ base, bytes }) => {
      const { compressPdf } = await import(new URL('app/js/engine/compress.js', base).href);
      const long = [];
      const observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) long.push(Math.round(e.duration)); });
      observer.observe({ type: 'longtask' });
      const out = await compressPdf({ name: 'bands.pdf', bytes: window.__c.unb64(bytes) }, { gray: true });
      await new Promise((res) => setTimeout(res, 100));
      observer.disconnect();
      return { long, gray: out.gray, bytes: window.__c.b64(out.bytes) };
    }, { base: url, bytes: b64(source) });
    assert(r.gray.changed && r.gray.colorPages.length === 0, `the bands turned gray: ${JSON.stringify(r.gray)}`);
    const [im] = imagesOf(await PDFDocument.load(new Uint8Array(Buffer.from(r.bytes, 'base64'))), 0);
    same([im.width, im.height, im.colourSpace, im.filter, im.bpc], [3000, 3000, '/DeviceGray', '/FlateDecode', 8], 'lossless, its size, 8-bit gray');
    assert(r.long.every((d) => d < 200), `no task over 200 ms: ${JSON.stringify(r.long)}`);
    console.log(`ok gray responsive (long tasks ${JSON.stringify(r.long)})`);
  }

  // --- A photo drawn small, at each level: sized for its space, text kept --------------------
  {
    const source = await photoPdf(jpegs);
    await saveOutput('compress-photo.pdf', source);
    for (const [level, w, h] of [['less', 800, 533], ['recommended', 600, 400], ['extreme', 400, 266]]) {
      const out = await c.compress({ name: 'photo.pdf', bytes: source }, { level });
      ok(out, level);
      assert(out.name === 'photo_compressed.pdf', `named after the PDF: ${out.name}`);
      assert(!out.keptOriginal && out.originalSize === source.length && out.pageCount === 1, `${level}: result facts`);
      assert(out.imagesReduced === 1, `${level}: one image reduced`);
      assert(out.bytes.length < source.length / 4, `${level}: much smaller (${out.bytes.length} from ${source.length})`);
      const back = await PDFDocument.load(out.bytes);
      const [img] = imagesOf(back, 0);
      same([img.width, img.height], [w, h], `${level}: the image's size for 4 inches at ${LEVELS[level].dpi} dpi`);
      assert(img.filter === '/DCTDecode' && img.colourSpace === '/DeviceRGB', `${level}: a colour JPEG`);
      assert(parseJpeg(img.data).components === 3, `${level}: three components`);
      assert((await c.text(out.bytes))[0].includes('Keep this selectable caption'), `${level}: the caption is still text`);
      // Extreme softens the thin rings most (they are under two pixels wide at 100 dpi).
      looksAlike(await c.compare(source, out.bytes, { area: [50, 500, 338, 692] }), `${level}: the photo`, level === 'extreme' ? 12 : 8, 0.03);
      looksAlike(await c.compare(source, out.bytes), `${level}: the page`, 2, 0.01);
      await saveOutput(`compress-photo-${level}.pdf`, out.bytes);
    }
    const named = await c.compress({ name: 'photo.pdf', bytes: source }, { level: 'extreme', name: ' a/b ' });
    assert(named.name === 'a_b.pdf', `name made safe: ${named.name}`);
    console.log('ok photo at each level');
  }

  // --- The app's noise "scan" (PdfToolsDeviceTest): Extreme keeps at most A4 at 100 dpi -------
  {
    const source = await onePage(async (doc, page) => {
      const im = jpegImage(doc, jpegs.noise, { Width: 1600, Height: 2000, ColorSpace: 'DeviceRGB' });
      draw(doc, page, 'q 495 0 0 650 50 70 cm /Im0 Do Q', { Im0: im });
      await caption(doc, page, 'Keep this selectable caption');
    });
    for (const level of ['less', 'recommended', 'extreme']) {
      const out = await c.compress({ name: 'Scan.pdf', bytes: source }, { level, name: 'Report' });
      ok(out, `scan ${level}`);
      assert(out.name === 'Report.pdf', 'named as asked');
      assert(out.bytes.length <= source.length && !out.keptOriginal, `scan ${level}: smaller`);
      assert((await c.text(out.bytes))[0].includes('Keep this selectable caption'), `scan ${level}: caption`);
      const [img] = imagesOf(await PDFDocument.load(out.bytes), 0);
      const rows = (650 / 72) * LEVELS[level].dpi;
      assert(Math.abs(img.height - rows) < 1.5 && Math.abs(img.width / img.height - 0.8) < 0.01, `scan ${level}: ${img.width}x${img.height} for 9 inches at ${LEVELS[level].dpi} dpi`);
      if (level === 'extreme') {
        assert(img.height <= 1169, 'at most A4\'s long side at 100 dpi');
        assert(out.bytes.length < source.length / 2, 'the scan shrank');
      }
    }
    console.log('ok noise scan');
  }

  // --- Grey images: a one-component JPEG, and an RGB JPEG of a grey page, both stored grey ------
  {
    const greyJpeg = encodeGrayJpeg({ width: 2400, height: 2400, pixels: greyPhoto(2400, 2400, 8) }, 95);
    const source = await onePage(async (doc, page) => {
      const a = jpegImage(doc, greyJpeg, { Width: 2400, Height: 2400, ColorSpace: 'DeviceGray' });
      const b = jpegImage(doc, jpegs.greyRgb, { Width: 2000, Height: 2600, ColorSpace: 'DeviceRGB' });
      draw(doc, page, 'q 216 0 0 216 40 580 cm /A Do Q q 200 0 0 260 300 500 cm /B Do Q', { A: a, B: b });
    });
    const out = await c.compress({ name: 'grey.pdf', bytes: source }, { level: 'recommended' });
    ok(out, 'grey');
    const imgs = byName(imagesOf(await PDFDocument.load(out.bytes), 0));
    same([imgs.A.width, imgs.A.height, imgs.A.colourSpace, imgs.A.filter], [450, 450, '/DeviceGray', '/DCTDecode'], 'grey JPEG, 3 inches at 150 dpi');
    assert(parseJpeg(imgs.A.data).components === 1, 'one component');
    same([imgs.B.width, imgs.B.height, imgs.B.colourSpace], [416, 541, '/DeviceGray'], 'RGB JPEG of a grey page, stored grey');
    assert(parseJpeg(imgs.B.data).components === 1, 'one component for the grey RGB one');
    looksAlike(await c.compare(source, out.bytes), 'grey images', 3, 0.02);
    console.log('ok grey');
  }

  // --- Transparency: the soft mask is kept as it is, the colour shrunk; grey Flate image too ----
  {
    const source = await alphaPdf();
    const before = await PDFDocument.load(source);
    const was = byName(imagesOf(before, 0));
    const out = await c.compress({ name: 'alpha.pdf', bytes: source }, { level: 'recommended' });
    ok(out, 'alpha');
    assert(out.bytes.length < source.length / 3, `alpha: smaller (${out.bytes.length} from ${source.length})`);
    const after = await PDFDocument.load(out.bytes);
    const now = byName(imagesOf(after, 0));
    same([now.Im0.width, now.Im0.height, now.Im0.filter, now.Im0.colourSpace], [750, 750, '/DCTDecode', '/DeviceRGB'], 'colour part: 5 inches at 150 dpi');
    assert(now.Im0.smask && now.Im0.smask === was.Im0.smask, 'the same soft mask');
    const mask = after.context.lookup(refOf(now.Im0.smask));
    assert(mask instanceof PDFStream && Buffer.from(mask.getContents()).equals(Buffer.from(before.context.lookup(refOf(was.Im0.smask)).getContents())), 'its data as it was');
    assert(after.context.lookup(refOf(now.Im0.smask)).dict.lookup(N('Width')).asNumber() === 1500, 'at its own size');
    same([now.Im1.width, now.Im1.height, now.Im1.filter, now.Im1.colourSpace], [600, 450, '/DCTDecode', '/DeviceGray'], 'grey Flate image: a grey JPEG');
    // Outside the circle the green square shows through; inside, the picture.
    const corner = await c.pixel(out.bytes, 0, 66, 426);
    assert(corner[1] > 100 && corner[0] < 40 && corner[2] < 40, `transparent corner shows green: ${corner}`);
    const centre = await c.pixel(out.bytes, 0, 240, 600);
    const centreBefore = await c.pixel(source, 0, 240, 600);
    assert(centre.every((v, i) => Math.abs(v - centreBefore[i]) < 24), `centre as before: ${centre} vs ${centreBefore}`);
    looksAlike(await c.compare(source, out.bytes), 'alpha page', 4, 0.02);
    await saveOutput('compress-alpha.pdf', source);
    await saveOutput('compress-alpha-recommended.pdf', out.bytes);
    console.log('ok transparency');
  }

  // --- Reuse, form XObjects and annotation appearances: the largest size shown counts ----------
  {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const [p1, p2, p3] = [doc.addPage(A4), doc.addPage(A4), doc.addPage(A4)];
    // X is on a layer and in the structure tree: both must stay with it; its metadata goes, as in the app.
    const layer = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFHexString.fromText('Photos') }));
    const xmp = ctx.register(ctx.flateStream('<x:xmpmeta/>', { Type: 'Metadata', Subtype: 'XML' }));
    const X = flateImage(doc, photo(1200, 1200, 20), { Width: 1200, Height: 1200, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, OC: layer, StructParent: 7, Metadata: xmp });
    const Y = flateImage(doc, photo(1200, 1200, 20), { Width: 1200, Height: 1200, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
    const Z = flateImage(doc, photo(1600, 1000, 20), { Width: 1600, Height: 1000, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
    const W = flateImage(doc, photo(1000, 1000, 20), { Width: 1000, Height: 1000, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
    const form = (content, matrix, xobjects) => ctx.register(ctx.flateStream(content, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Matrix: matrix, Resources: { XObject: xobjects },
    }));
    // X: an inch on every page, on page 3 through a form that halves what it is given.
    const F = form('/X Do', [0.5, 0, 0, 0.5, 0, 0], { X });
    // Y: only inside a form inside a form, 2 inches in all.
    const inner = form('q 1 0 0 1 0 0 cm /Y Do Q', [1, 0, 0, 1, 0, 0], { Y });
    const G = form('q 2 0 0 2 0 0 cm /Inner Do Q', [1, 0, 0, 1, 0, 0], { Inner: inner });
    draw(doc, p1, 'q 72 0 0 72 100 600 cm /X Do Q q 1 0 0 1 0 0 cm q 72 0 0 45 100 300 cm /Z Do Q Q q 72 0 0 72 300 600 cm /W Do Q', { X, Z, W });
    draw(doc, p2, 'q 72 0 0 72 100 600 cm /X Do Q q 360 0 0 225 100 100 cm /Z Do Q', { X, Z });
    draw(doc, p3, 'q 144 0 0 144 100 600 cm /F Do Q q 72 0 0 72 300 100 cm /G Do Q', { F, G });
    // W: an inch on page 1, but its page's annotation shows it 400 points wide.
    const ap = ctx.register(ctx.flateStream('q 1 0 0 1 0 0 cm /W Do Q', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { XObject: { W } },
    }));
    p1.node.set(N('Annots'), ctx.obj([ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 500, 500], AP: { N: ap } })]));
    const source = await doc.save();
    const out = await c.compress({ name: 'reused.pdf', bytes: source }, { level: 'recommended' });
    ok(out, 'reused');
    const back = await PDFDocument.load(out.bytes);
    const pages = [0, 1, 2].map((i) => byName(imagesOf(back, i)));
    same([pages[0].X.width, pages[0].X.height], [150, 150], 'X: an inch at 150 dpi');
    assert(pages[0].X.tag === pages[1].X.tag && pages[1].X.tag === pages[2]['F/X'].tag, 'one copy of X for every page and the form');
    const xDict = back.context.lookup(refOf(pages[0].X.tag)).dict;
    assert(xDict.get(N('OC'))?.tag === layer.tag && xDict.lookup(N('StructParent')).asNumber() === 7 && !xDict.has(N('Metadata')), 'layer and structure kept, metadata dropped');
    same([pages[2]['G/Inner/Y'].width, pages[2]['G/Inner/Y'].height], [300, 300], 'Y: 2 inches through two forms');
    same([pages[0].Z.width, pages[0].Z.height], [750, 468], 'Z: the larger of its two sizes (5 inches)');
    assert(pages[0].Z.tag === pages[1].Z.tag, 'one copy of Z');
    same([pages[0].W.width, pages[0].W.height], [833, 833], 'W: as large as the annotation shows it');
    assert(out.imagesReduced === 4, `four images: ${out.imagesReduced}`);
    for (let i = 0; i < 3; i++) looksAlike(await c.compare(source, out.bytes, { index: i }), `reused page ${i + 1}`, 3, 0.02);
    console.log('ok reuse, forms and annotations');
  }

  // --- Other ways images are stored: each read as a viewer reads it, kept in its colour space ---
  {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const page = doc.addPage(A4);
    const palette = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) palette.set([i, 255 - i, (i * 3) & 255], i * 3);
    const indexes = new Uint8Array(1500 * 1500);
    for (let y = 0, i = 0; y < 1500; y++) for (let x = 0; x < 1500; x++, i++) indexes[i] = (Math.floor((x + y) / 12) + Math.floor(random() * 2)) & 255;
    const rgb16 = (() => {
      const p = photo(1000, 1000, 20);
      const out = new Uint8Array(p.length * 2);
      for (let i = 0; i < p.length; i++) {
        out[2 * i] = p[i];
        out[2 * i + 1] = (p[i] * 37) & 255;
      }
      return out;
    })();
    const grey4 = (() => {
      const g = greyPhoto(2000, 2000, 30);
      const out = new Uint8Array(1000 * 2000);
      for (let i = 0; i < out.length; i++) out[i] = ((g[2 * i] >> 4) << 4) | (g[2 * i + 1] >> 4);
      return out;
    })();
    const lzwRgb = (() => {
      const p = photo(1200, 1200, 20);
      // TIFF predictor 2: each sample as its difference from the one to its left.
      const d = new Uint8Array(p.length);
      for (let y = 0; y < 1200; y++) for (let k = 0; k < 3600; k++) {
        const i = y * 3600 + k;
        d[i] = k < 3 ? p[i] : (p[i] - p[i - 3]) & 255;
      }
      return lzwEncode(d);
    })();
    const hexFlate = new TextEncoder().encode(Buffer.from(zlibSync(photo(800, 800, 30))).toString('hex') + '>');
    const runLength = (() => {
      const g = greyPhoto(1000, 1000, 2);
      const out = [];
      for (let i = 0; i < g.length; i += 128) {
        const chunk = g.subarray(i, i + 128);
        out.push(chunk.length - 1, ...chunk);
      }
      out.push(128);
      return Uint8Array.from(out);
    })();
    const cmyk = (() => {
      const p = photo(1200, 1200, 20);
      const out = new Uint8Array(1200 * 1200 * 4);
      for (let i = 0, j = 0; i < p.length; i += 3, j += 4) {
        const k = 255 - Math.max(p[i], p[i + 1], p[i + 2]);
        out[j] = Math.max(0, 255 - p[i] - k);
        out[j + 1] = Math.max(0, 255 - p[i + 1] - k);
        out[j + 2] = Math.max(0, 255 - p[i + 2] - k);
        out[j + 3] = k;
      }
      return out;
    })();
    const spot = encodeGrayJpeg({ width: 1600, height: 1200, pixels: greyPhoto(1600, 1200, 4) }, 95);
    const separation = ['Separation', 'Spot', 'DeviceRGB', { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0.8, 0.1, 0.3], N: 1 }];
    const bits = new Uint8Array(300 * 2400).map(() => Math.floor(random() * 256));
    const iccProfile = ctx.register(ctx.flateStream(new Uint8Array(4000).map(() => Math.floor(random() * 256)), { N: 3, Alternate: 'DeviceRGB' }));
    const images = {
      Indexed: flateImage(doc, indexes, { Width: 1500, Height: 1500, BitsPerComponent: 8, ColorSpace: ['Indexed', 'DeviceRGB', 255, PDFHexString.of(Buffer.from(palette).toString('hex'))] }),
      Rgb16: flateImage(doc, rgb16, { Width: 1000, Height: 1000, BitsPerComponent: 16, ColorSpace: 'DeviceRGB' }),
      Grey4: flateImage(doc, grey4, { Width: 2000, Height: 2000, BitsPerComponent: 4, ColorSpace: 'DeviceGray' }),
      Inverted: flateImage(doc, greyPhoto(1600, 1600, 20), { Width: 1600, Height: 1600, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Decode: [1, 0] }),
      Lzw: register(doc, lzwRgb, { Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 1200, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'LZWDecode', DecodeParms: { Predictor: 2, Colors: 3, Columns: 1200 } }),
      Hex: register(doc, hexFlate, { Type: 'XObject', Subtype: 'Image', Width: 800, Height: 800, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: ['ASCIIHexDecode', 'FlateDecode'] }),
      Rle: register(doc, runLength, { Type: 'XObject', Subtype: 'Image', Width: 1000, Height: 1000, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'RunLengthDecode' }),
      Cmyk: flateImage(doc, cmyk, { Width: 1200, Height: 1200, BitsPerComponent: 8, ColorSpace: 'DeviceCMYK' }),
      Spot: jpegImage(doc, spot, { Width: 1600, Height: 1200, ColorSpace: separation }),
      Icc: flateImage(doc, photo(1000, 1000, 30), { Width: 1000, Height: 1000, BitsPerComponent: 8, ColorSpace: ['ICCBased', iccProfile] }),
      // Left as they are:
      Bits: flateImage(doc, bits, { Width: 2400, Height: 2400, BitsPerComponent: 1, ColorSpace: 'DeviceGray' }),
      Keyed: flateImage(doc, photo(800, 800, 40), { Width: 800, Height: 800, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Mask: [0, 20, 0, 20, 0, 20] }),
      Matte: flateImage(doc, photo(800, 800, 40), {
        Width: 800, Height: 800, BitsPerComponent: 8, ColorSpace: 'DeviceRGB',
        SMask: flateImage(doc, new Uint8Array(800 * 800).fill(200), { Width: 800, Height: 800, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Matte: [1, 1, 1] }),
      }),
      NotCmyk: jpegImage(doc, jpegs.photo, { Width: 3000, Height: 2000, ColorSpace: 'DeviceCMYK' }),
      WrongSize: jpegImage(doc, jpegs.photo, { Width: 2000, Height: 2000, ColorSpace: 'DeviceRGB' }),
      Tiny: flateImage(doc, new Uint8Array(40 * 40 * 3).fill(90), { Width: 40, Height: 40, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' }),
      Jpx: register(doc, new Uint8Array(50000).fill(1), { Type: 'XObject', Subtype: 'Image', Width: 1000, Height: 1000, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'JPXDecode' }),
      Stencil: flateImage(doc, bits, { Width: 2400, Height: 2400, BitsPerComponent: 1, ImageMask: true }),
      Cut: register(doc, zlibSync(photo(1000, 1000, 30)).subarray(0, 600000), { Type: 'XObject', Subtype: 'Image', Width: 1000, Height: 1000, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'FlateDecode' }),
    };
    // Each drawn 2 inches wide (the spot colour 2 x 1.5), in a grid.
    const names = Object.keys(images);
    const at = (i) => [20 + (i % 4) * 145, 680 - Math.floor(i / 4) * 150];
    let content = '';
    names.forEach((n, i) => {
      const [x, y] = at(i);
      if (n === 'Spot') content += `q 144 0 0 108 ${x} ${y} cm /${n} Do Q `;
      else if (n === 'Stencil') content += `q 0 0 1 rg 144 0 0 144 ${x} ${y} cm /${n} Do Q `;
      else content += `q 144 0 0 144 ${x} ${y} cm /${n} Do Q `;
    });
    draw(doc, page, content, images);
    const source = await doc.save();
    await saveOutput('compress-kinds.pdf', source);
    const was = byName(imagesOf(await PDFDocument.load(source), 0));
    const out = await c.compress({ name: 'kinds.pdf', bytes: source }, { level: 'recommended' });
    ok(out, 'kinds');
    await saveOutput('compress-kinds-recommended.pdf', out.bytes);
    const now = byName(imagesOf(await PDFDocument.load(out.bytes), 0));
    const facts = (i) => [i.width, i.height, i.filter, i.colourSpace, i.decode ?? null];
    same(facts(now.Indexed), [300, 300, '/DCTDecode', '/DeviceRGB', null], 'Indexed: its base colours');
    same(facts(now.Rgb16), [300, 300, '/DCTDecode', '/DeviceRGB', null], '16 bits');
    same(facts(now.Grey4), [300, 300, '/DCTDecode', '/DeviceGray', null], '4-bit grey');
    same(facts(now.Inverted), [300, 300, '/DCTDecode', '/DeviceGray', '[ 1 0 ]'], 'Decode kept');
    same(facts(now.Lzw), [300, 300, '/DCTDecode', '/DeviceRGB', null], 'LZW with TIFF predictor');
    same(facts(now.Hex), [300, 300, '/DCTDecode', '/DeviceRGB', null], 'ASCIIHex then Flate');
    same(facts(now.Rle), [300, 300, '/DCTDecode', '/DeviceGray', null], 'RunLength');
    same(facts(now.Cmyk), [300, 300, '/FlateDecode', '/DeviceCMYK', null], 'CMYK: shrunk, stored losslessly');
    assert(now.Spot.width === 300 && now.Spot.height === 225 && now.Spot.filter === '/DCTDecode' && now.Spot.colourSpace.startsWith('[ /Separation /Spot'), `spot colour kept: ${facts(now.Spot)}`);
    assert(now.Icc.width === 300 && now.Icc.colourSpace === was.Icc.colourSpace, `ICC profile kept: ${facts(now.Icc)}`);
    for (const n of ['Bits', 'Keyed', 'Matte', 'NotCmyk', 'WrongSize', 'Tiny', 'Jpx', 'Stencil', 'Cut']) {
      assert(now[n].tag === was[n].tag && Buffer.from(now[n].data).equals(Buffer.from(was[n].data)), `${n} left as it was`);
    }
    // Drawn as before: every image in its place, in its colours (but those pdf.js can't show either way).
    for (const [i, n] of names.entries()) {
      if (n === 'Jpx' || n === 'Cut' || n === 'Icc') continue;
      const [x, y] = at(i);
      const area = n === 'Spot' ? [x, y, x + 144, y + 108] : [x, y, x + 144, y + 144];
      looksAlike(await c.compare(source, out.bytes, { area }), `kinds: ${n}`, 10, 0.05);
    }
    console.log('ok kinds of images');
  }

  // --- Nothing to compress: the original as it was --------------------------------------------
  {
    const doc = await PDFDocument.create();
    const page = doc.addPage(A4);
    let content = '0.2 0.3 0.8 RG 0.5 w ';
    for (let i = 0; i < 6000; i++) content += `${(random() * 595).toFixed(2)} ${(random() * 842).toFixed(2)} m ${(random() * 595).toFixed(2)} ${(random() * 842).toFixed(2)} l S `;
    const small = jpegImage(doc, jpegs.small, { Width: 400, Height: 300, ColorSpace: 'DeviceRGB' });
    const tiny = flateImage(doc, new Uint8Array(30 * 30 * 3).fill(200), { Width: 30, Height: 30, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' });
    draw(doc, page, content + ' q 288 0 0 216 100 100 cm /Small Do Q q 30 0 0 30 10 10 cm /Tiny Do Q', { Small: small, Tiny: tiny });
    await caption(doc, page, 'ALREADY COMPACT', 800);
    const source = await doc.save();
    const out = await c.compress({ name: 'compact.pdf', bytes: source }, { level: 'less' });
    ok(out, 'compact');
    assert(out.keptOriginal, 'an already compact PDF can\'t get smaller');
    assert(Buffer.from(out.bytes).equals(Buffer.from(source)), 'the original, as it was');
    assert(out.originalSize === source.length && out.name === 'compact_compressed.pdf' && out.imagesReduced === 0, 'facts');
    assert(out.same, 'a copy, not the input itself');
    console.log('ok nothing to compress');
  }

  // --- Passwords: always saved again, without one ---------------------------------------------
  {
    const locked = async (bytes, userPassword) => {
      const d = await PDFDocument.load(bytes);
      await d.encrypt({ userPassword, ownerPassword: 'owner' });
      return d.save();
    };
    const lockedPhoto = await locked(await photoPdf(jpegs), 'secret');
    const vector = await onePage(async (doc, page) => {
      await caption(doc, page, 'ALPHA ONE');
      draw(doc, page, '1 0 0 RG 10 10 m 500 800 l S');
    });
    const lockedText = await locked(vector, 'secret');
    // Big enough that dropping the encryption dictionary alone saves under 1%.
    const ownerOnly = await locked(await onePage(async (doc, page) => {
      let content = '0 0 1 RG ';
      for (let i = 0; i < 20000; i++) content += `${(random() * 595).toFixed(2)} ${(random() * 842).toFixed(2)} m ${(random() * 595).toFixed(2)} ${(random() * 842).toFixed(2)} l S `;
      draw(doc, page, content);
      await caption(doc, page, 'ALPHA ONE');
    }), '');

    const missing = await c.compress({ name: 'locked.pdf', bytes: lockedPhoto }, {});
    assert(missing.error?.name === 'PasswordError' && !missing.error.wrong, `no password: ${JSON.stringify(missing.error)}`);
    const wrong = await c.compress({ name: 'locked.pdf', bytes: lockedPhoto, password: 'guess' }, {});
    assert(wrong.error?.name === 'PasswordError' && wrong.error.wrong, `wrong password: ${JSON.stringify(wrong.error)}`);

    const out = await c.compress({ name: 'locked.pdf', bytes: lockedPhoto, password: 'secret' }, { level: 'recommended' });
    ok(out, 'locked photo');
    const back = await PDFDocument.load(out.bytes); // throws if it still had a password
    assert(!back.context.trailerInfo.Encrypt && !Buffer.from(out.bytes).toString('latin1').includes('/Encrypt'), 'no password any more');
    assert(!out.keptOriginal && out.bytes.length < lockedPhoto.length / 4, 'compressed');
    same([imagesOf(back, 0)[0].width, imagesOf(back, 0)[0].height], [600, 400], 'its image reduced');
    assert((await c.text(out.bytes))[0].includes('Keep this selectable caption'), 'its text');

    const text = await c.compress({ name: 'locked.pdf', bytes: lockedText, password: 'secret' }, { level: 'less' });
    ok(text, 'locked text');
    assert(!text.keptOriginal, 'a PDF with a password is never kept as it was');
    await PDFDocument.load(text.bytes);
    assert((await c.text(text.bytes))[0].includes('ALPHA ONE'), 'its text, without the password');

    // Real AES-256 and RC4 encryption (the Flatten PDF fixtures, locked with "secret").
    for (const name of ['flatten-locked.pdf', 'flatten-locked-rc4.pdf']) {
      const real = new Uint8Array(await fixture(name));
      const r = await c.compress({ name, bytes: real, password: 'secret' }, { level: 'recommended' });
      ok(r, name);
      const opened = await PDFDocument.load(r.bytes);
      assert(!r.keptOriginal && !opened.context.trailerInfo.Encrypt && opened.getPageCount() === (await PDFDocument.load(real, { password: 'secret' })).getPageCount(), `${name}: saved without its password`);
    }

    // Locked only against changes (no password to open it): never kept as it was, but saved anew
    // without the restriction, as every tool's PDFs are (PageMarkDeviceTest's
    // aRestrictedPdfIsNeitherMarkedNorKeptAsItIs).
    const owner = await c.compress({ name: 'owner.pdf', bytes: ownerOnly }, { level: 'less' });
    ok(owner, 'owner password only');
    assert(savedPercent(ownerOnly.length, owner.bytes.length) == null, `can't get 1% smaller (${owner.bytes.length} from ${ownerOnly.length})`);
    assert(!owner.keptOriginal, 'restricted by an owner password: not kept as it was');
    const ownerBack = await PDFDocument.load(owner.bytes);
    assert(!ownerBack.context.trailerInfo.Encrypt && !Buffer.from(owner.bytes).toString('latin1').includes('/Encrypt'), 'no restriction any more');
    assert((await c.text(owner.bytes))[0].includes('ALPHA ONE'), 'its text');
    same(compressNotes([{ name: 'owner.pdf', result: owner }]), [{ key: 'pdf_not_smaller', args: [] }], 'said as for a PDF with a password');
    same(compressDetail(owner), null, 'nothing under it');
    console.log('ok passwords');
  }

  // --- Usugami's own watermark: compressed without it, never kept as it was ------------------------
  {
    // Enough lines that the mark (the word's outlines and the logo since 4.0.1) is under 1 % of the
    // file, so taking it off doesn't make the PDF 1 % smaller.
    let content = '0 0.5 0 RG ';
    for (let i = 0; i < 60000; i++) content += `${(random() * 595).toFixed(2)} ${(random() * 842).toFixed(2)} m ${(random() * 595).toFixed(2)} ${(random() * 842).toFixed(2)} l S `;
    const plain = await onePage(async (doc, page) => {
      draw(doc, page, content);
      await caption(doc, page, 'MARKED BEFORE');
    });
    const marked = await markPdf(plain, new MarkStyle({ size: 100, opacity: 100 }));
    assert(marked && mayCarryMark(marked), 'made with the watermark');
    const out = await c.compress({ name: 'marked.pdf', bytes: marked }, { level: 'recommended' });
    ok(out, 'marked');
    assert(savedPercent(marked.length, out.bytes.length) == null, `can't get 1% smaller (${out.bytes.length} from ${marked.length})`);
    assert(!out.keptOriginal, 'with Usugami\'s watermark: not kept as it was');
    assert(!mayCarryMark(out.bytes), 'the watermark taken off');
    assert(!(await PDFDocument.load(out.bytes)).context.trailerInfo.Encrypt, 'not encrypted');
    same((await c.text(out.bytes)).map((t) => t.includes('MARKED BEFORE') && !t.includes('Usugami')), [true], 'its own text, without the watermark\'s');
    console.log('ok the Usugami watermark');
  }

  // --- Damaged page trees: mended as the app mends them, the pages viewers show --------------------
  {
    const threePages = async (n = 3) => {
      const doc = await PDFDocument.create();
      for (let i = 0; i < n; i++) {
        const page = doc.addPage(A4);
        const im = flateImage(doc, photo(1200, 900, 10 + i), { Width: 1200, Height: 900, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' });
        draw(doc, page, 'q 288 0 0 216 50 500 cm /Im0 Do Q', { Im0: im });
        await caption(doc, page, `TREE PAGE ${i + 1}`);
      }
      return doc;
    };
    const rootOf = (doc) => [doc.catalog.get(N('Pages')), doc.context.lookup(doc.catalog.get(N('Pages')))];
    // A tree that leads back into itself (pdf-lib's own getPages() overflows its stack).
    const looping = await threePages();
    {
      const [rootRef, root] = rootOf(looping);
      root.get(N('Kids')).push(looping.context.register(looping.context.obj({ Type: 'Pages', Kids: [rootRef], Count: 3, Parent: rootRef })));
    }
    // A lone page in the tree's place (pdf-lib's getPages() throws a TypeError).
    const lone = await threePages(1);
    {
      const [, root] = rootOf(lone);
      const pageRef = root.get(N('Kids')).get(0);
      lone.context.lookup(pageRef).delete(N('Parent'));
      lone.catalog.set(N('Pages'), pageRef);
    }
    // A page without its /Type (pdf-lib skips it; viewers show it).
    const untyped = await threePages();
    {
      const [, root] = rootOf(untyped);
      untyped.context.lookup(root.get(N('Kids')).get(1)).delete(N('Type'));
    }
    for (const [what, doc, pages] of [['looping', looping, 3], ['lone page', lone, 1], ['untyped page', untyped, 3]]) {
      const source = await doc.save({ addDefaultPage: false });
      const out = await c.compress({ name: 'tree.pdf', bytes: source }, { level: 'recommended' });
      ok(out, what);
      assert(out.pageCount === pages && !out.keptOriginal, `${what}: ${out.pageCount} pages, kept ${out.keptOriginal}`);
      const back = await PDFDocument.load(out.bytes);
      assert(back.getPageCount() === pages, `${what}: the mended tree is read the same by pdf-lib (${back.getPageCount()})`);
      same((await c.text(out.bytes)).map((t) => t.trim()), [...Array(pages).keys()].map((i) => `TREE PAGE ${i + 1}`), `${what}: every page, in order`);
      for (let i = 0; i < pages; i++) same([imagesOf(back, i)[0].width, imagesOf(back, i)[0].filter], [600, '/DCTDecode'], `${what}: page ${i + 1}'s image reduced`);
    }
    // A tree without a page to find: as damaged as one that isn't a PDF.
    const empty = await PDFDocument.create();
    empty.addPage(A4);
    rootOf(empty)[1].set(N('Kids'), empty.context.obj([]));
    rootOf(empty)[1].set(N('Count'), empty.context.obj(0));
    const none = await c.compress({ name: 'none.pdf', bytes: await empty.save({ addDefaultPage: false }) }, {});
    assert(none.error?.name === 'UserError' && none.error.key === 'pdf_import_failed', `no pages: ${JSON.stringify(none.error)}`);
    console.log('ok damaged page trees');
  }

  // --- Damaged and hostile PDFs -----------------------------------------------------------------
  {
    const junk = await c.compress({ name: 'junk.pdf', bytes: new TextEncoder().encode('%PDF-1.4 nothing else') }, {});
    assert(junk.error?.name === 'UserError' && junk.error.key === 'pdf_import_failed', `not a PDF: ${JSON.stringify(junk.error)}`);

    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const p1 = doc.addPage(A4);
    const p2 = doc.addPage(A4);
    const big = jpegImage(doc, jpegs.photo, { Width: 3000, Height: 2000, ColorSpace: 'DeviceRGB' });
    // Page 1's drawing can't be read (an unknown filter): its image gets the app's limit, A4 at 150 dpi.
    p1.node.setXObject(N('Big'), big);
    p1.node.set(N('Contents'), ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'NoSuchDecode' }), new TextEncoder().encode('q 72 0 0 48 0 0 cm /Big Do Q'))));
    // Page 2: a form that draws itself, a thousand nested q's, an image inside the form.
    const self = ctx.nextRef();
    const inside = flateImage(doc, photo(1000, 1000, 30), { Width: 1000, Height: 1000, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' });
    ctx.assign(self, ctx.flateStream('q 0.5 0 0 0.5 0 0 cm /Self Do Q /In Do', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { XObject: { Self: self, In: inside } },
    }));
    draw(doc, p2, 'q '.repeat(1000) + '144 0 0 144 100 100 cm /S Do ' + 'Q '.repeat(1200) + ' 1 0 0 cm (unclosed', { S: self });
    const source = await doc.save();
    const out = await c.compress({ name: 'damaged.pdf', bytes: source }, { level: 'recommended' });
    ok(out, 'damaged parts');
    const back = await PDFDocument.load(out.bytes);
    const bigNow = imagesOf(back, 0)[0];
    same([bigNow.width, bigNow.height], [1753, 1168], 'drawn where it can\'t be followed: the app\'s limit');
    const insideNow = byName(imagesOf(back, 1))['S/In'];
    same([insideNow.width, insideNow.height], [300, 300], 'inside a form that draws itself: 2 inches');
    console.log('ok damaged and hostile');
  }

  // --- Progress and cancelling ------------------------------------------------------------------
  {
    const source = await alphaPdf();
    const out = await c.compress({ name: 'alpha.pdf', bytes: source }, {});
    ok(out, 'progress');
    const total = out.progress[0][1];
    same(out.progress[0], [0, total], 'starts at 0');
    same(out.progress[out.progress.length - 1], [total, total], 'ends at the total');
    assert(total === 1 + 2 + 1, `a page, two images, saving: ${total}`);
    assert(out.progress.every(([d], i) => i === 0 || d >= out.progress[i - 1][0]), 'never goes back');
    const cancelled = await c.compress({ name: 'alpha.pdf', bytes: source }, {}, { cancelAt: 1 });
    assert(cancelled.error?.name === 'CancelledError', `cancelled: ${JSON.stringify(cancelled.error)}`);
    const bad = await page.evaluate(async (base) => {
      const { compressPdf } = await import(new URL('app/js/engine/compress.js', base).href);
      try {
        await compressPdf({ name: 'x.pdf', bytes: new Uint8Array(10) }, { level: 'huge' });
        return null;
      } catch (e) {
        return e.name;
      }
    }, url);
    assert(bad === 'RangeError', 'an unknown level is a programming error');
    console.log('ok progress and cancelling');
  }

  // --- Responsiveness: a big Flate image is read in pieces, the page paints meanwhile ------------
  {
    const source = await onePage(async (doc, page) => {
      const im = flateImage(doc, photo(4000, 3000, 30), { Width: 4000, Height: 3000, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' });
      draw(doc, page, 'q 500 0 0 375 40 300 cm /Im0 Do Q', { Im0: im });
    });
    const r = await page.evaluate(async ({ base, bytes }) => {
      const { compressPdf } = await import(new URL('app/js/engine/compress.js', base).href);
      const input = window.__c.unb64(bytes);
      const long = [];
      const observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) long.push(Math.round(e.duration)); });
      try { observer.observe({ type: 'longtask' }); } catch { /* not in every browser */ }
      await new Promise((r) => requestAnimationFrame(r));
      let last = performance.now();
      let worst = 0;
      let running = true;
      const tick = () => {
        const now = performance.now();
        worst = Math.max(worst, now - last);
        last = now;
        if (running) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const t0 = performance.now();
      const out = await compressPdf({ name: 'big.pdf', bytes: input }, {});
      running = false;
      observer.disconnect();
      return { worst, ms: performance.now() - t0, size: out.bytes.length, long };
    }, { base: url, bytes: b64(source) });
    assert(r.worst < 400, `the page painted at least every 400 ms (worst ${r.worst.toFixed(0)} ms, ${r.ms.toFixed(0)} ms in all; long tasks ${r.long})`);
    console.log(`ok responsive (worst frame ${r.worst.toFixed(0)} ms, ${r.ms.toFixed(0)} ms for 12 MP)`);
  }

  // --- Responsiveness on a slow phone: a scan of JPEG pages at 4x CPU throttling -----------------
  // Each page used to hold the page for ~300 ms (the browser converting the picture on the page's
  // own thread for premultiplyAlpha: 'none', then RGBA -> RGB -> RGBA copies in one go).
  {
    const pages = 8;
    const scan = await c.jpeg('photo', 1654, 2339, 0.9);
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i++) {
      const p = doc.addPage(A4);
      draw(doc, p, `q ${A4[0]} 0 0 ${A4[1]} 0 0 cm /Im0 Do Q`, { Im0: jpegImage(doc, scan, { Width: 1654, Height: 2339, ColorSpace: 'DeviceRGB' }) });
    }
    const source = await doc.save();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    let r;
    try {
      r = await page.evaluate(async ({ base, bytes }) => {
        const { compressPdf } = await import(new URL('app/js/engine/compress.js', base).href);
        const input = window.__c.unb64(bytes);
        const long = [];
        const observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) long.push(Math.round(e.duration)); });
        observer.observe({ type: 'longtask' });
        const out = await compressPdf({ name: 'scan.pdf', bytes: input }, { level: 'recommended' });
        await new Promise((res) => setTimeout(res, 100));
        observer.disconnect();
        return { long, reduced: out.imagesReduced, size: out.bytes.length };
      }, { base: url, bytes: b64(source) });
    } finally {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await cdp.detach();
    }
    const over = r.long.filter((d) => d > 200);
    assert(r.reduced === pages, `every page's picture reduced (${r.reduced})`);
    assert(over.length < pages / 2, `at 4x, few tasks over 200 ms for ${pages} pages: ${JSON.stringify(r.long)}`);
    console.log(`ok responsive at 4x (${over.length} of ${r.long.length} long tasks over 200 ms, ${pages} pages)`);
  }
});

// --- Firefox and WebKit: their JPEG decoding and canvas paths ------------------------------------
for (const browser of ['firefox', 'webkit']) {
  await withPage(async (page, url) => {
    await page.goto(url + 'app/fonts/OFL.txt');
    await page.evaluate(pageHelpers);
    await page.evaluate(grayHelpers);
    const c = inPage(page, url);
    await grayPicturesTest(page, url, c, grayJpegs, browser);
    const source = await photoPdf(jpegs);
    const out = await c.compress({ name: 'photo.pdf', bytes: source }, { level: 'recommended' });
    ok(out, `${browser} photo`);
    const [img] = imagesOf(await PDFDocument.load(out.bytes), 0);
    same([img.width, img.height, img.filter], [600, 400, '/DCTDecode'], `${browser}: photo size`);
    looksAlike(await c.compare(source, out.bytes, { area: [50, 500, 338, 692] }), `${browser}: photo`, 8, 0.03);
    const alpha = await alphaPdf();
    const a = await c.compress({ name: 'alpha.pdf', bytes: alpha }, { level: 'recommended' });
    ok(a, `${browser} alpha`);
    const now = byName(imagesOf(await PDFDocument.load(a.bytes), 0));
    same([now.Im0.width, now.Im1.colourSpace], [750, '/DeviceGray'], `${browser}: alpha and grey`);
    looksAlike(await c.compare(alpha, a.bytes), `${browser}: alpha page`, 4, 0.02);
    console.log(`ok ${browser}`);
  }, { browser });
}

console.log('compress: all tests passed');
