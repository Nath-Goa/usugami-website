# Compress PDF engine (`site/app/js/engine/compress.js`)

A port of the app's `PdfToolsEngine.compress` / `compressTo` / `compressResources`, `PdfCompression`,
`Compressor.savedPercent` (`Compression.kt`), Black and white (`PdfGray.kt`, `PdfGrayImages.kt`,
`PdfGrayShadings.kt` and the core's `ContentGray.kt`, `GrayMath.kt`, `GraySpace.kt`, `GrayPixels.kt`,
`MeshGray.kt`) and the compress parts of `PdfToolsViewModel.kt` and `ResultScreen.kt`. No UI and no
strings file: the Compress PDF screen puts the keys listed below in `locales/en/compress.js` (those
not already in `common.js` or `kit.js`). Tests: `node tests/compress.test.mjs` (Chromium, then
Firefox and WebKit; about 90 to 100 s).

What it does to a PDF:

- **Only images change.** Text stays text (selectable, searchable), drawings stay drawings, pages,
  links, forms, bookmarks and everything else stay as they are.
- **Each image is sized for the space it fills.** The pages' content streams are followed with their
  transforms (`cm`), into form XObjects (with their `/Matrix`, nested ones too) and annotations'
  appearances, so an image drawn small is shrunk more, and one drawn several times (on many pages,
  or at two sizes) is sized for the largest. Never enlarged, and never more than the app keeps: the
  largest page's long side at the level's dpi, at most 4000 pixels (`maxDimensionFor`). An image
  whose drawing can't be followed (damaged content, an unknown filter) gets that limit alone, as in
  the app.
- **Stored again as JPEG** at the level's quality, in **the same colour space with the same
  `/Decode`**; grey (one-component) images as one-component JPEGs, and a DeviceRGB image whose pixels
  are all grey as a one-component DeviceGray JPEG. A soft mask (`/SMask`) or stencil mask (`/Mask`
  stream) is **kept as it is** (its own size), so transparency is unchanged. Layer membership
  (`/OC`), `/StructParent`, `/Interpolate`, `/Intent`, `/ID`, `/Name`, `/Measure`, `/PtData` stay;
  `/Metadata`, `/Alternates`, `/OPI` and private keys go (the app makes a new dictionary too).
- The new image replaces the old one **only if it is smaller**; an image used several times is
  encoded once and the copy used everywhere it was (the app's `done` map). The old one is dropped
  when nothing uses it any more.
- **A damaged page tree is mended first**, as the app mends it when a PDF is picked: the pages
  compressed are the pages viewers show (`engine/flatten/pages.js`' `viewerPages`, see
  flatten.md), and the PDF made has a sound tree.
- **Black and white** (`gray: true`, off by default): every colour the PDF draws turned into a shade
  of gray, text staying text and drawings staying drawings; see "Black and white" below.
- At a fixed level a PDF that doesn't get at least 1% smaller is handed back byte for byte
  (`keptOriginal: true`). A PDF opened with a password is always saved again, **without the
  password**, even if no smaller (as every tool's PDFs are). A PDF locked only against changes
  (an owner password, none to open it) opens without asking but is never kept as it was either:
  it is saved anew without the restriction, as every tool's PDFs are (the app's `asItIs`; its
  PageMarkDeviceTest `aRestrictedPdfIsNeitherMarkedNorKeptAsItIs`). Nor is one that carried
  Usugami's own watermark (taken off as it is read), nor one whose page tree had to be mended, nor
  one Black and white turned gray (the user asked for gray: that PDF is the result, smaller or not).

## Levels

| Value | dpi | JPEG quality | Label key (English) | Summary key (English) |
|---|---|---|---|---|
| `less` | 200 | 85 | `compression_less` "Less" | `compression_less_summary` "Best quality, smaller file (200 dpi)" |
| `recommended` (default) | 150 | 68 | `compression_recommended` "Recommended" | `compression_recommended_summary` "Good quality, much smaller file (150 dpi)" |
| `extreme` | 100 | 48 | `compression_extreme` "Extreme" | `compression_extreme_summary` "Smallest file, lower quality (100 dpi)" |

The qualities are the app's `PdfCompression` (0.85, 0.68, 0.48 given to Android's JPEG encoder), not
Images to PDF's 85/75/55. `LEVELS[value]` is `{ dpi, quality, label, summary }`; `LEVEL_ORDER` is
`['less', 'recommended', 'extreme']` (the order of the app's segmented buttons); `DEFAULT_LEVEL` is
`'recommended'` (also the app's level for every PDF of a batch until one is changed).

## `compressPdf(input, options?, hooks?)`

```js
import { compressPdf, defaultCompressName } from '../../engine/compress.js';

const out = await compressPdf(
  { name: 'Report.pdf', bytes, password },               // a FileItem's bytes; the password if it had one
  { level: 'recommended', name: 'Report_compressed', gray: blackAndWhite },  // name as typed, without .pdf
  { onProgress: (done, total) => dialog.update(done / total), signal },
);
// out = { name: 'Report_compressed.pdf', bytes: Uint8Array, type: 'application/pdf', pageCount: 12,
//         keptOriginal: false, originalSize: 2480311, imagesReduced: 9,
//         gray: null }                                   // with gray: { changed: true, colorPages: [] }
```

- `input`: `{ name, bytes, password? }` (a PdfSource's `name`, `bytes` and `password` fit). An empty
  password counts as none. `input.outputName` is another way to give the name.
- `options.level`: one of `LEVEL_ORDER` (default `'recommended'`); anything else is a `RangeError`.
- `options.targetKB` is an optional positive integer up to 2147483647. It overrides the
  level for this PDF. The limit is exclusive and one kB is 1,000 bytes. The screen reads MB
  with `targetFromMB` in `engine/compress/target-size.js`. It accepts local digits, a decimal
  comma, a point or the Arabic decimal separator, down to 0.001 MB.
- Keep a fitting original byte for byte when possible. Removing passwords and marks, repairing
  page trees and converting to gray still take precedence. Otherwise try 240, 200, 175, 150,
  125, 100, 75 and 50 dpi at JPEG quality 92, 85, 77, 68, 58, 48, 38 and 28. Each trial uses
  the original bytes. Stop at the first fit, or return the smallest measured copy. Even a
  saving below 1% counts toward a limit. When no picture can shrink, one trial suffices.
  The result carries `targetKB` so the file row checks its current bytes, including any
  new watermark. See `tests/target-size.test.mjs`.
- `options.gray`: `true` for Black and white (the screen's switch, the app's `gray` argument of
  `compress` and `CompressJob`); anything else, or none, is off. With several PDFs the one switch
  goes for all of them: pass the same value to every call.
- `options.name` (or `options.fileName`): the new PDF's name as the user typed it; made safe with
  `sanitizeName(name, 'Compressed')` (the app's fallback) and given `.pdf`. Default:
  `defaultCompressName(input)`. For several PDFs the screen makes the names unique first:
  `uniqueNames(names, 'Compressed')` (core/names.js), as the app's `compressEach` does; a ZIP of
  them is named `Compressed_PDFs`.
- `hooks.onProgress(done, total)` covers the trials in 100 steps apiece for a size target,
  ending on completion even when a trial fits early. At a fixed level `total` is the number
  of pages plus images plus one for saving, plus the pages again with
  Black and white (each counted as it is turned gray). It starts at `(0, total)`, counts each page
  as its drawing is followed (all of them at once when there are no images to measure) and each
  image as it is done, and ends at `(total, total)`. It never goes back. Use it as a fraction.
- `hooks.signal`: an `AbortSignal`; aborting throws `CancelledError` (checked between pages and
  images, and inside long work: inflating, reading rows, the grey JPEG encoder). The page gets a
  chance to paint every ~25 ms of work (a 12 MP Flate image: worst frame ~150 ms in Chromium,
  mostly pdf-lib's own parsing and saving). A JPEG is decoded and shrunk by the browser away from
  the page where it can (`createImageBitmap` with its resize), then read back, checked for grey and
  stored again in slices, a pause between the steps: a 50-page scan (1654 × 2339 JPEG pages) at 4x
  CPU throttling went from a ~300 ms task on every page to a few over 200 ms in all.
- Returns an OutputFile plus:
  - `keptOriginal` means that `bytes` is a copy of the input,
    byte for byte (never for a PDF that had a password, was restricted by an owner password,
    carried Usugami's watermark or had its page tree mended: those are saved anew).
  - `originalSize`: the input's size in bytes.
  - `pageCount`, `imagesReduced` (how many images were replaced, for tests and curiosity).
  - `gray`: `null` without Black and white; with it `{ changed, colorPages }` (the app's
    `GrayOutcome`): `changed`, some colour that shows was turned gray; `colorPages`, the pages
    (zero-based, in order) that draw something it couldn't turn gray and that are still partly in
    colour. A PDF with no colour has `changed: false` and is kept as it was by the rule above.

### Errors

| Thrown | When | English (strings.xml) |
|---|---|---|
| `PasswordError` (`wrong` false / true) | the PDF needs a password and none / a wrong one was given (from `loadPdf`) | (the screen asks: `passwordDialog`) |
| `UserError('pdf_import_failed')` | not readable as a PDF, or no pages can be found in it | "Couldn't open that PDF. It may be damaged or unsupported." (`common.js`) |
| `UserError('pdf_process_failed')` | anything else going wrong while compressing or saving | "Couldn't process this PDF. Check the file and free storage." (`common.js`) |
| `CancelledError` | `signal` aborted | (screens ignore it) |
| `RangeError` | an unknown level (a programming error) | — |

An image that can't be read, decoded or made smaller is never an error: it stays as it was (as the
app catches `IOException`, `IllegalArgumentException` and `OutOfMemoryError` per image).

## What to show afterwards

### `compressDetail(file)` — the line under each result

The app's ResultScreen line under a compressed PDF:

```js
import { compressDetail } from '../../engine/compress.js';
const d = compressDetail(out);
const text = d?.key === 'compressed_from' ? t('compressed_from', formatSize(d.originalSize), d.percent)
  : d ? t(d.key) : '';
```

Returns `{ key: 'compressed_from', originalSize, percent }` when it got at least 1% smaller
("Compressed from {1} ({2}% smaller)", `kit.js`), `{ key: 'original_kept' }` when the original was
kept ("Already compact: the original was kept", `kit.js`), else `null` (a PDF that had a password,
or that couldn't be kept as it was for another reason above, and came out no smaller: nothing
under it, as in the app).

### `grayDetail(file)` — the second line under a PDF left partly in colour

The app's ResultScreen shows, under the line above and in the error colour, for as long as the
result shows, the pages Black and white left partly in colour:

```js
const d = grayDetail(out);   // null unless out.gray.colorPages has pages
if (d) line.textContent = tp(d.key, d.count, ...d.args);
```

`{ key: 'gray_color_left', count, args: [count, pages] }`: `pages` as typed ("2,5-7",
`formatPages` from page-selection.js), cut after eight of its parts with "…" (U+2026). The string
(plural): one "Page {2} is still partly in color", other "{1} pages are still partly in color: {2}".

### `compressNotes(outcomes)` — the messages (snackbar) after compressing

Pure: give it every PDF's outcome in order, `{ name, result }` or `{ name, error }`. Each message is
`{ key, args }` for `t(key, ...args)` or `{ key, count, args }` for `tp(key, count, ...args)`.

```js
for (const m of compressNotes(outcomes)) snackbar(m.count !== undefined ? tp(m.key, m.count, ...m.args) : t(m.key, ...m.args));
```

- One PDF: an error's own key (a `UserError`'s, else `pdf_process_failed`; none for
  `CancelledError`); after success, first `pdf_gray_partial` when Black and white left a part in
  colour ("Some parts of this PDF couldn't be made gray and are still in color."), then, if it isn't
  at least 1% smaller: `pdf_no_reduction` when the original was kept ("This PDF is already compact;
  the original size was kept."), `pdf_gray_not_smaller` when Black and white turned it all gray
  ("This PDF is black and white now, but it couldn't be made any smaller."), else `pdf_not_smaller`
  ("This PDF couldn't be made any smaller.").
- Several (the app's `runCompressAll` and `reportFailures`): first `batch_failed` naming those that
  failed (plural: one "Couldn't process {2}. Check the file and free storage.", other "Couldn't
  process {1} files: {2}. Check the files and free storage."), then `batch_gray_partial` naming
  those Black and white left partly in colour (one "Some parts of {2} couldn't be made gray and are
  still in color.", other "Some parts of {1} PDFs couldn't be made gray and are still in color:
  {2}."), then, of those not kept that came out no smaller, `batch_gray_not_smaller` naming those
  made all gray (one "{2} is black and white now, but it couldn't be made any smaller.", other "{1}
  PDFs are black and white now, but they couldn't be made any smaller: {2}.") and
  `batch_not_smaller` the others (one "{2} couldn't be made any smaller.", other "{1} PDFs couldn't
  be made any smaller: {2}."). Kept ones say so under their own names (`compressDetail`).
  `{2}` is `namesArg(names)` (core/names.js): the names, or with more than four the message
  `names_and_more` ("a.pdf, b.pdf, c.pdf and 2 more") as an argument the screen puts in words.

## The Usugami watermark (docs/api/mark.md)

Where the app decides it (`PdfToolsEngine.compressTo`, `ResultMarker.bringTo`, `runCompress` /
`runCompressAll`'s `afterResult`), and how the web app follows it:

- **A PDF that has Usugami's watermark is compressed without it**: `loadPdf` takes it off as every
  tool's PDF is read, and such a PDF can't be kept as it was. In the app `compressTo` keeps the
  original only when the PDF had no password, wasn't encrypted (an owner password alone counts) and
  had no watermark taken off; the engine checks the same (`wasEncrypted(doc)` and `wasUnmarked(doc)`
  from `engine/pdf-common.js`), so a PDF kept as it was never has the watermark.
- **With the watermark on**, the result screen puts it on the PDF made, kept as it was or not: the
  PDF is then no longer the original (`keptOriginal: false`) and a little bigger. The messages
  (`compressNotes`) and the line under each PDF (`compressDetail`, or the result screen's own) are
  worked out from the PDF as it shows, so one that came out no smaller says "This PDF couldn't be
  made any smaller." (`pdf_not_smaller`; several: `batch_not_smaller`, as for a PDF with a
  password) rather than that the original was kept. The Compress PDF screen does this through
  `showResult`'s `onReady` (batch-ui.md).
- **Turned off again** on the result screen, the PDF is the one the engine made, byte for byte: a
  kept original is the original again (`keptOriginal: true`, "Already compact: the original was
  kept").

## Small helpers

| Export | What |
|---|---|
| `defaultCompressName(input)` | `'Report_compressed'` for `{ name: 'Report.pdf' }`, `'Usugami_compressed'` without a name (the app's `defaultName(COMPRESS)`: `FileNames.withSuffix(base, "_compressed", "Usugami")`) |
| `savedPercent(original, now)` | whole percent saved, or `null` under 1% (`Compressor.savedPercent`); `savedPercent(1000, 380)` → 62 |
| `targetSize(width, height, extent, dpi, maxDimension)` | the `[w, h]` an image is stored at: `extent` is the most points one of its pixels covers on a page (0 = unknown) |
| `maxDimensionFor(maxPageSide, dpi)` | the app's limit: `floor(side × dpi / 72)`, 1 to 4000 (`maxDimensionFor(841.89, 150)` → 1753) |
| `LEVELS`, `LEVEL_ORDER`, `DEFAULT_LEVEL`, `MAX_IMAGE_SIDE` (4000) | see Levels |

## Strings the Compress PDF screen uses (from strings.xml)

`tool_compress` "Compress PDF" (common), `pdf_compress_action` "Compress PDF",
`pdf_compress_action_many` (one "Compress {1} PDF", other "Compress {1} PDFs"), `compression_title`
"Compression", the level labels above, `pdf_compress_note` "Text and drawings stay sharp. Images are
reduced where it saves space.", `compression_for_all` "Compression for all PDFs",
`compression_for_all_hint` "Choose a level or size for each PDF below.", the Black and white
switch row `compress_gray` "Black and white" with its detail `compress_gray_detail` "Turn colors
into shades of gray" (several PDFs: `compress_gray_detail_many` "Turn the colors of all PDFs into
shades of gray"), and for the result `compressed_from`, `original_kept`, `gray_color_left`,
`pdf_no_reduction`, `pdf_not_smaller`, `pdf_gray_not_smaller`, `pdf_gray_partial`,
`batch_not_smaller`, `batch_gray_not_smaller`, `batch_gray_partial`, `batch_failed` (texts above).
The Black and white keys (`compress_gray`, `compress_gray_detail`, `compress_gray_detail_many`,
`pdf_gray_not_smaller`, `batch_gray_not_smaller`, `pdf_gray_partial`, `batch_gray_partial`,
`gray_color_left`) are in `locales/en/compress.js` with the screen's others (batch-ui.md).

## Black and white (`options.gray`)

The app's 2.0.0 switch under the levels (brief Part F, "Compress PDF": "Black and white", detail
"Turn colors into shades of gray", off by default). Every colour the PDF draws becomes a shade of
gray; nothing is turned into a picture: text stays text (selectable, searchable), drawings stay
drawings. Two passes, as in the app's `compressTo`:

1. **Compress's own pass** (above), with one change: a picture in colour that it makes smaller is
   stored as a one-component DeviceGray JPEG at the level's size and quality (each pixel's colour
   read in the picture's own colour space with its /Decode, then made gray), its masks kept. It
   takes the picture's place when that is smaller, and a JPEG's also when it isn't (it must turn
   gray anyway). A lossless picture whose gray JPEG isn't smaller is left for pass 2, which keeps it
   lossless. Pictures already gray are stored as without the switch.
2. **The gray pass** (`compress/gray.js`, the app's `PdfGray.convert`): each page's content is read
   one operator at a time, with everything it draws: forms (changed in place, once, in the colour
   spaces of the first content that draws them), tiling patterns, shading patterns, Type 3 glyphs
   (one that starts with `d1` is left: viewers ignore its colours), graphics states (a transfer
   function of four becomes its fourth; a soft mask and its group are left: they only give
   opacity), small pictures inside the content (`BI … EI`) and annotations' appearances. Colour
   operators (`rg`, `k`, `sc`, `scn`, `cs`…) become `g`/`G` or a `[/Pattern /DeviceGray]` space;
   what is copied stays byte for byte. Outside content: annotations' `/C`, `/IC`, a redaction's
   `/OC`, `/MK`'s `/BC` and `/BG` become three equal numbers; fields' `/DA` (and the form's) get a
   gray text colour; transparency groups get `/DeviceGray`; page thumbnails go. A page gets one new
   content stream (a stream two pages share is never changed under the other). What resources list
   but nothing draws is turned gray too, without counting as a change. Colour spaces nothing uses
   any more leave the resources, never from a dictionary content left in colour, or a soft mask's
   group or an uncoloured pattern may use.

How colours become gray (`compress/gray-math.js`, the app's `GrayMath`): RGB is Rec. 601 luma on the
values as stored, (77 R + 150 G + 29 B) / 256; CMYK is the luma of R = (1 − c)(1 − k) and so on (black
ink alone stays exact, dark inks stay apart); Lab the sRGB gray of its L*; CalGray and CalRGB through
their gamma; spot colours (Separation, DeviceN) through their tint transform (PDF functions of types
0, 2, 3 and 4: `compress/gray-functions.js`); palettes entry by entry. ICC profiles are not read (the
app has no colour engine either): an ICCBased space counts as gray, RGB or CMYK by its components.
Numbers are written with at most four decimals ("0.3008 g" for red).

Pictures (`compress/gray-pictures.js`, the app's `GrayPictures`), the first route that fits, in place
(every reference, `/SMask` and `/Mask` stay attached):

| Picture | What it becomes |
|---|---|
| a stencil (`/ImageMask`), gray already, or `/None` | as it is |
| a palette over colours | a palette of grays, its data unread |
| one spot colour, 1 to 8 bits, not a JPEG | a palette of a gray for every sample (its /Decode worked in) |
| lossless filters, 1 to 16 bits | 8-bit DeviceGray, Flate with PNG predictors, the same size, read a row at a time; a colour key becomes a one-bit stencil `/Mask` |
| an RGB (or one spot colour) JPEG the browser reads as viewers do | decoded at its stored size, gray JPEG |
| any other JPEG, JPEG 2000 (also without `/ColorSpace`) | drawn alone by pdf.js (as viewers show it, in bands of a million pixels on a transparent canvas; it must come back opaque), gray JPEG |
| a JPEG 2000 with `/SMaskInData`, a colour key on a JPEG, more than 40 million pixels to draw, a filter nothing here reads, a colour space that can't be read | left in colour; its pages reported |

A plain picture (no `/SMask`, no `/Mask`) from the last two routes is stored at the size and quality
Compress's own pass gives the level (never over 8 million pixels); one with a mask keeps its size
at quality 85, halved while it has more than 8 million pixels unless its soft mask has `/Matte` (a
soft mask's `/Matte` becomes its gray).

Shadings (`compress/gray-shadings.js`, the app's `GrayShadings`): a new gray function, never the old
ones changed (they may be shared): RGB with an exponential function exactly, RGB with a stitching
function part by part (hard stops stay sharp), anything else as a sampled function of 1024 grays
(64 by 64 for a type 1 shading); a mesh without a function has each vertex colour turned gray in its
data when its numbers are whole bytes.

**Left in colour, and reported in `colorPages`** (the page that draws it): content that can't be read
whole (data cut short or damaged, an inline image whose end can't be found), a colour space that
can't be read (an ICC space of five components without `/Alternate`, a tint transform or palette
table that can't be read), an inline JPEG, a mesh whose numbers aren't whole bytes, and the pictures
in the last row above. Everything else on those pages is still turned gray.

**Which file comes out**: once anything that shows was turned gray, the gray PDF, smaller or not. A PDF
with no colour (or whose only colour nothing shows, as a hidden link's border) has `changed: false`
and is kept as it was when it can't be made 1% smaller, byte for byte, as without the switch.

## Black and white: differences from the app

- **Pass 1 does more, so more pictures are made smaller**: the web app's own pass reads more kinds of
  pictures (see "Differences from the app" below), and with the switch each of those it reads in
  colour (CMYK, Lab, palettes, spot colours, with masks…) becomes a gray JPEG at the level's size;
  the app's pass 1 only takes plain RGB pictures, leaving the rest to its pass 2 at their own size.
- **Route F draws with pdf.js** where the app uses Android's renderer: CMYK pictures take pdf.js's
  colours (as they take Android's in the app), so a picture beside a fill of the same inks (turned
  gray by the formula) can show a faint edge, as in the app.
- **A JPEG the browser decodes as a viewer would takes route E** (decoded by the browser) whatever
  its `/ColorTransform` says; only one the browser would read otherwise goes to route F. The app
  sends every JPEG with `/ColorTransform` to route F (Android's decoder can't be told).
- **Content that can't be read whole** (Flate data cut short) is left as it was and its page
  reported; the app's PDFBox reads what it can of data cut short and writes that. Rewriting a page
  from part of its content would lose the rest of it.
- **Where an inline picture's data ends** is found by the web app's own reader (the app's is
  PDFBox's): where its `/L` says, when `EI` follows; for data whose first filter is ASCIIHex or
  ASCII85, at its end mark (`>`, `~>`) when `EI` follows, as pdf.js reads it; otherwise at the first
  `EI` (whatever is before it) followed by white space, no binary byte among the next 10 (PDFBox's
  window) and an operator or an operand first. PDFBox takes only `Q`, `EMC` or `S` there: after `EI`
  followed by `BT`, say, it reads the rest of the stream as the picture's data and the app leaves
  that picture and what follows it in colour (the page reported); here they turn gray. A page whose
  inline picture has no end found is left as it was and reported. Compress's own pass, following
  where images are drawn, reads past inline pictures the same way.
- **Inline gray samples are written as ASCIIHex** also when they end in `EI`, or hold `EI` followed
  by white space after any other byte (the app looks only for `EI` between white space): PDFBox and
  pdf.js don't look before an `EI`. Only the file's size differs.
- Arithmetic is in double precision, each result rounded to single precision as the app's `Float`;
  a gray can come out one level (or 0.0001) apart from the app's in rare cases.

## Which images are made smaller

| Image | What happens |
|---|---|
| JPEG (`DCTDecode`, after any other filters), grey or 3 components, 8-bit baseline / extended / progressive | decoded by the browser (EXIF orientation and ICC profile taken out first, as viewers ignore them; its colour transform must be the one viewers apply, `/ColorTransform` included), shrunk, encoded again |
| `FlateDecode` (PNG and TIFF predictors), `LZWDecode` (EarlyChange), `RunLengthDecode`, `ASCIIHexDecode`, `ASCII85Decode`, chained | read row by row, shrunk by averaging while reading (a big image is never held whole), encoded as JPEG |
| 2, 4, 8 or 16 bits a component | scaled to 8 bits; `/Decode` kept (it means the same on 8 bits) |
| DeviceGray, CalGray, ICCBased (1), Separation | one-component JPEG, colour space kept |
| DeviceRGB, CalRGB, Lab, ICCBased (3), DeviceN of 3 | colour JPEG, colour space kept (DeviceRGB that is all grey: DeviceGray) |
| Indexed (2, 4, 8 bits; string or stream table; `/Decode` on the index) | its colours looked up, stored in its base colour space |
| DeviceCMYK, ICCBased (4), DeviceN of 2 or 4+ (and Indexed on them) | when shrunk: stored losslessly (Flate, PNG predictors) in the same colour space; otherwise left |
| with a soft mask (`/SMask`) or stencil mask (`/Mask` stream) | the colour part as above; the mask kept as it is |

Left exactly as they are: images under 2048 bytes as stored (the app's rule), 1-bit images (scans of
text and line art: a JPEG would blur them), stencil masks (`/ImageMask`), colour-key masking
(`/Mask` array), soft masks with a `/Matte`, CMYK and other 4-component JPEGs, 12-bit, arithmetic or
lossless JPEGs, JPEG 2000 (`JPXDecode`), `JBIG2Decode`, `CCITTFaxDecode`, external data (`/F`), images
over 100 million pixels, images whose data is damaged or shorter than they say, inline images
(`BI … ID … EI`), and images only used by annotations, patterns or Type 3 fonts (the app looks only at
pages' resources and their form XObjects too).

## Lower-level modules (`engine/compress/`)

- `filters.js`: `filtersOf(ctx, dict)` → `[{ name, params }]` (short names expanded);
  `decodeTo(ctx, data, filters, sink, { maxBytes, signal })` (pieces to `sink.push(chunk)`, which
  returns true when it has enough) and `decodeAll(...)` → `{ bytes, complete }`; `inflateTo`,
  `lzwDecode`, `runLengthDecode`, `asciiHexDecode`, `ascii85Decode`, `predictorSink`, `unfilterPng`,
  `undoTiff`; `StreamError` when data grows past `maxBytes` or parameters are impossible.
- `content.js`: `scanContent(bytes)` (a generator; run with `runSync`/`runAsync`) → a flat list of
  `OP_SAVE`, `OP_RESTORE`, `OP_TRANSFORM a b c d e f`, `OP_DRAW name`, reading past strings,
  comments, arrays, dictionaries and inline images (each to where `gray-content.js`'s
  `inlineImage(bytes, i)` finds its end).
- `placements.js`: `findImages(ctx, pages)` → `Map<PDFRef, { ref, stream, width, height, uses,
  extent, unknown }>`; `measureImages(ctx, pages, images, { signal, onPage })`.
- `image.js`: `colourSpaceOf`, `examine(ctx, stream)` → `{ ok, reason | facts }`,
  `readImage(ctx, facts, w, h, { signal, rgba })` (with `rgba`, a three-component JPEG comes back
  as `{ pixels: null, rgba: ImageData, components: 3 }`), `encodeImage(pixels, w, h, components,
  options)` (`pixels` may be that RGBA ImageData for three components), `imageStream`,
  `flateComponents`, `isGreyRgb(pixels, tolerance = 3, stride = 3)` (stride 4 reads RGBA),
  `MIN_IMAGE_BYTES`, `MAX_IMAGE_PIXELS`.
- `samples.js`: `readSamples(ctx, data, filters, image, { signal })` → `{ pixels, complete }`.
- `jpeg-source.js`: `jpegFacts`, `transformsAgree`, `canDecode`, `jpegForDecoding`,
  `decodeJpegImage(bytes, { width, height }, outWidth, outHeight)` → opaque RGBA `ImageData` or
  null, `decodeJpeg(bytes, { width, height, components }, outWidth, outHeight, { signal })` → its
  components as a `Uint8Array` or null, `shrink(source, w, h)` (for a browser that ignores
  `createImageBitmap`'s resize: Safari).
- `budget.js`: `WorkBudget(signal)` with `check()` (a pause once ~24 ms of work have gone by) and
  `each(count, step(from, to), slice)` (pixel loops in slices; `step` returning false stops it).
- `../flatten/pages.js`: `viewerPages(doc)` and `wasMended(doc)` (flatten.md).
- `gray.js`: `PdfGray(doc, { maxDimension, level, size, extentOf, check, signal })` with
  `turnedGray(stream)` (pass 1's gray JPEGs), `space(value, resources)` and `convert(pages,
  onPage)` → `{ changed, colorPages }`; `inlineData(ctx, samples)` → `{ bytes, filter }` (an inline
  picture's gray samples as stored).
- `gray-math.js`: `GrayMath` (`rgb`, `rgb8`, `cmyk`, `lab`, `gamma`, `unit`, `level`), `pdfNumber`,
  the colour spaces (`GRAY`, `RGB`, `CMYK`, `ICC_CMYK`, `CalGraySpace`, `CalRgbSpace`, `LabSpace`,
  `IndexedSpace.of`, `TintSpace`, `NoneSpace`, `PatternSpace`, `UnknownSpace`, `readable`),
  `GrayPixels(space, bits, decode, colorKey)` with `rowBytes` and `row`, `meshGray(...)`,
  `ColourError`.
- `gray-content.js`: `ContentParser(bytes).next()` (one operator with its operands and where it is;
  an inline image as one `BI`), `ContentGray(space, grayPattern, fill, stroke).rewrite(op, numbers,
  name)`, `numbersOf`, `lastName`, `firstName`, `inlineImage(bytes, i)` (where the inline image
  whose `BI` ends at `i` has its dictionary, its data and its end; null without one),
  `followedByContent(bytes, i)` (whether an `EI` just before `i` ends inline data), `endsEarly` (the app's: `EI` between white space), `mayEndEarly`
  (`EI` followed by white space or the end, what written inline data must not hold), `pdfName`,
  `ContentError`.
- `gray-functions.js`: `makeFunction(ctx, value)` → `{ eval(input) }` (types 0, 2, 3, 4 and
  `/Identity`), `FunctionError`.
- `gray-pictures.js`: `GrayPictures`, `grayIndexed`; `gray-shadings.js`: `GrayShadings`,
  `AS_IT_WAS`, `CHANGED`, `LEFT`; `gray-objects.js`: pdf-lib helpers, `decodeSync` (small streams
  at once), `replaceData` (new data in place of a stream's, every reference seeing it).

## Differences from the app

- **Sizes follow where each image is drawn** (the app uses one limit for every image: the largest
  page side at the level's dpi). The web version never keeps more pixels than the app's limit, and
  shrinks images drawn smaller than their page further, so results are smaller than the app's for
  PDFs with small or reused pictures.
- **More images are reduced.** The app leaves images with any mask, a `/Decode`, Indexed, CMYK,
  Lab, Separation/DeviceN colours or other than 8 bits as they are, because its decoders would get
  their colours wrong. Here they are read as a viewer reads them and stored in the same colour space,
  so they are reduced too (a PDF the app finds "already compact" because of a transparent picture
  can get smaller here). Grey images stay grey (one component) instead of Android's encoder's choice.
- **Shrinking** averages the source pixels (area averaging) where the app subsamples and then
  scales bilinearly (a JPEG is shrunk by the browser's own createImageBitmap resize, smooth: in
  Chrome the same pixels as the canvas's high-quality drawing; Safari, which ignores the resize,
  shrinks it on a canvas by halves); JPEGs are encoded by the browser (libjpeg-turbo in Chrome and Firefox, ImageIO in
  Safari), so sizes differ slightly from Android's at the same quality.
- **Inflating** Flate data goes in pieces of 1 to 32 KB, smaller while it inflates a lot (a picture
  in flat colours can inflate a hundredfold), so the page gets its turn while big pictures are read.
- **Saving** is pdf-lib's (object streams, cross-reference stream) rather than PDFBox's, so a PDF
  re-saved with nothing to compress can come out a little smaller or larger than the app's copy;
  either way one not at least 1% smaller is handed back as it was.
