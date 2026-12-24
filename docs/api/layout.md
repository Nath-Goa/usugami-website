# Page layout engine: Crop and Pages per sheet

Files: `site/app/js/engine/layout.js` (the engine, with pdf-lib),
`site/app/js/engine/layout/geometry.js` (the geometry, no pdf-lib: a screen can import it before the
engine has loaded; `layout.js` exports all of it too) and `site/app/js/engine/layout/content.js` (a
page's content read as the app reads it, for Pages per sheet). Tests: `tests/layout.test.mjs`.

Ported from the app's `data/PdfPageLayout.kt` (`cropPages`, `pagesPerSheet`, `PageCropping`,
`PageSheets`), `core/CropBox.kt` (`CropShare`, `CropHandle`, `CropBoxes`), `core/SheetLayout.kt`,
`PageFrame` in `core/PageStamps.kt`, `core/Areas.kt`, the paper sizes of `core/PageLayout.kt`, and
the choices of `ui/PageLayoutOptions.kt` (`PageLayoutChoices.paperFor`, `runPageLayout`) and
`PdfToolsViewModel.defaultName`. The tests port `CropBoxTest.kt` and `SheetLayoutTest.kt` whole and
`PageLayoutDeviceTest.kt` case by case.

No UI and no strings of its own: the Page layout screen owns the strings listed at the end.

## What it does, as the app does

**Crop** gives each chosen page a new `/CropBox`: the same share of every page *as it shows* (its
crop box, turned by its `/Rotate`), cut to its media box. Nothing else changes: the content, the
`/Rotate`, the `/MediaBox`, the other boxes, links, bookmarks, named destinations, form fields,
everything. What the box hides stays in the file (the screen's note says so and points to Redact
PDF).

- The box is kept as shares of the page from its **top-left corner, as on a screen**
  (`{ left, top, right, bottom }`, 0 to 1). It becomes page coordinates (y up) only in `pageBox`.
- A page turned a quarter is cropped where it shows: the shown top is the page's left side, and so on.
- The crop box is set **on the page itself**, also where it inherited one (or its turn or size) from
  the page tree; the pages it shares those with keep inheriting them.
- A page named twice is cropped once. A page the page tree (damaged) lists at two places is one
  page: cropping it at one place crops it at all of them.
- A page whose new box would be **under 3 points** wide or tall is left as it is.

**Pages per sheet** makes a new PDF of A4 or US Letter sheets holding 2, 4, 6 or 9 pages each.

- The pages go **across, then down**, each as it shows (turned, cut to its crop box), scaled up or
  down to fit its cell and centred in it. The last sheet may not be full.
- Sheets have an 18 pt margin all round and 9 pt between cells.
- **Which way the sheets go**: of four candidate grids (portrait sheet with no more columns than
  rows, landscape sheet with no more rows than columns, then the other two), the first whose total
  area of pages drawn is not beaten by more than 0.01 %. Every page counts, so one cover the other
  way round doesn't turn the sheets; the whole PDF gets one grid.
- **Paper**: the one asked for, or (`paper` null) US Letter when the first page is US Letter
  (either way round, within 2 pt), else A4.
- Each page is drawn as a **form XObject** holding its content, so text stays text (selectable,
  searchable) and pictures keep their pixels. Each lists only the pictures and forms it draws (pages
  often share one list holding every page's). Fonts and pictures pages share are copied once.
- A page's **content is read as the app reads it** (`layout/content.js`, below): a stream cut short
  gives what it holds, and one damaged past its first kilobyte what comes before the damage, so
  such a page is drawn as far as it can be read instead of stopping the sheets. Content in one
  stream that reads whole is copied as it is stored; otherwise the form holds the content as read.
- The looks of **comments and filled-in form fields** are drawn into the pages first, with Flatten
  PDF's engine (`flattenDocument`, run only for a PDF that has a form or annotations; imported
  with the engine, so the service worker keeps it and it works offline): what shows on screen is
  drawn, in a PDF with a form or without one; hidden and no-view ones are not; links show nothing
  of their own. A PDF whose only annotations are links, or whose only form is a dynamic XFA form
  (no fields), has nothing to draw: Flatten's `flatten_nothing` and `flatten_xfa_only` aren't
  errors here, and its sheets are made.
- **Not carried over**: links, bookmarks, form fields, named destinations, page labels, tags,
  attached files, the XMP metadata, viewer preferences. **Carried over**: the document details
  (title, author, and so on; the producer becomes Usugami), the language (`/Lang`), the layers
  (`/OCProperties`, so a layer that is off stays hidden), each page's transparency group, and a
  PDF version later than 1.7 (`/Version` in the catalog).
- With **border**, a 0.5 pt line in 50 % gray round each page's slot, drawn after the page, as
  the app's PDFBox writes it: `q 0.5 w 0.5 G x y width height re S Q`, the numbers being
  `slot(...)`'s.
- A page with no size to draw leaves its cell empty; the next page keeps its own cell.

Both, as every tool: the PDFs made have **no password** (`passwordRemoved: true` on the result
when the input had one: show `pdf_password_removed`); a damaged page tree is mended first, as the
app mends it when a PDF is picked (a tree that loops, miscounts, a lone page in the tree's place, a
page without its type), so the pages are those viewers and the previews show; Usugami's own mark is
taken off in memory (`loadPdf`); long work yields to the browser every 30 ms and stops on
`hooks.signal`.

## Inputs and outputs

```js
// input (a FileItem or a PdfSource: the PDF as picked, not its view)
{ name: 'Report.pdf', bytes: Uint8Array, password?: 'secret' }

// hooks
{ onProgress?: (done, total) => void, signal?: AbortSignal }

// OutputFile
{ name: 'Report_layout.pdf', bytes: Uint8Array, type: 'application/pdf', pageCount: 5, passwordRemoved?: true }
```

## `cropPages(input, options, hooks)`

```js
import { cropPages, cropShare } from '../../engine/layout.js';

const out = await cropPages(source, {
  share: cropShare(0.1, 0.2, 0.9, 0.8),   // or the box the screen keeps: { left, top, right, bottom }
  pagesText: '2,5-7',                       // "Some pages" as typed; or pages: [1, 4, 5, 6]; neither: all
  fileName: 'Report_layout',                // the name field (no .pdf needed)
}, { onProgress, signal });
// out.pageCount: the PDF's pages (all of them, cropped or not)
```

- `pagesText` is read as the other tools read typed pages (`parsePageSelection`): a
  `PageSelectionError` (a `UserError`) says what is wrong with it. `pages` are zero-based indexes.
- The app's screen never calls it with the whole page (`isWhole(share)`: the button is off). Called
  so, it sets each page's crop box to what it shows already: nothing changes on screen.
- Progress: one step for each page chosen, one for saving.

## `pagesPerSheet(input, options, hooks)`

```js
import { pagesPerSheet, paperFor } from '../../engine/layout.js';

const out = await pagesPerSheet(source, {
  perSheet: 4,                                 // 2, 4, 6 or 9
  paper: paperFor(choices.paper, sizes),       // 'A4' or 'LETTER': what the paper row shows (null: as the first page)
  border: false,
  fileName: 'Report_layout',
}, { onProgress, signal });
// out.pageCount: the sheets made
```

- Progress: one step when the looks are drawn, one for each page placed, one for saving.

## `shownPageSizes(input)`

The size of each page as it shows, `[[width, height], ...]` in points (32-bit floats), read as the
engine reads them. The app's screen reads these from the PDF the previews show
(`PdfToolsEngine.shownPageSizes(shown)`) and lays out the first sheet and picks the paper with them,
so the sheet previewed is the sheet made. Pass the PdfSource's view:
`shownPageSizes({ bytes: source.viewBytes, password: source.viewPassword })`. Throws
`PasswordError` or `UserError('pdf_import_failed')`.

## The geometry (`layout/geometry.js`)

All numbers are rounded to 32-bit floats at each step (`Math.fround`), as the app keeps them, so
limits, ties and the boxes saved come out as in the app (as `engine/redact/boxes.js` does).

Crop's box:

| Export | What it is |
|---|---|
| `WHOLE` | `{ left: 0, top: 0, right: 1, bottom: 1 }`, frozen: the first box, and "Whole page". |
| `cropShare(left, top, right, bottom)` | A box (shares of the page as shown, top-left origin). |
| `shareWidth(s)`, `shareHeight(s)` | Its size as shares. |
| `isWhole(s)` | The whole page, within 0.001. The Crop button is off while this is true, and so is "Whole page". |
| `sameShare(a, b)` | Each side exactly equal (the app's data class `==`). |
| `CropHandle` | `LEFT`, `TOP`, `RIGHT`, `BOTTOM`, `TOP_LEFT`, `TOP_RIGHT`, `BOTTOM_RIGHT`, `BOTTOM_LEFT`. |
| `MIN_SHARE` (0.05), `STEP` (0.01), `MIN_SIDE` (3) | The smallest box each way, one step button press, the smallest side in points. |
| `grab(s, x, y, reachX, reachY)` | The handle a touch at (x, y) (shares) takes, or null: the nearest corner within reach, else the nearest side within reach and between its ends. The app's reach is 24 dp: `24 / pageWidthPx`, `24 / pageHeightPx`. Null: the touch scrolls the screen. |
| `dragged(start, handle, dx, dy)` | The box at the drag's start with the handle moved by (dx, dy) shares (dy down): sides stay on the page and `MIN_SHARE` apart; a side ignores the drag along itself; NaN moves nothing. |
| `stepped(s, side, more)` | A − (`more` false) or + button: one side moved `STEP`. At its limit `s` itself comes back: a button is on while `!sameShare(stepped(crop, side, more), crop)`. Each press steps the box as it is then. |
| `pageBox(frame, s, media)` | The new crop box `[left, bottom, right, top]` in page coordinates, or null (under 3 pt). |
| `pack(s)`, `unpack(values)` | The box as 4 numbers for the saved choices (localStorage), and back: anything that isn't 4 finite numbers making a box on the page of at least `MIN_SHARE` gives `WHOLE`. |

Pages per sheet:

| Export | What it is |
|---|---|
| `PageSize` | `{ A4: { name, shortSide, longSide }, LETTER: { ... } }` in points: A4 210 × 297 mm (595.28 × 841.89), US Letter 612 × 792. |
| `COUNTS` | `[2, 4, 6, 9]` (2 is the first choice). |
| `PAPERS` | `['A4', 'LETTER']`, in the order the paper row shows them. |
| `MARGIN` (18), `GAP` (9), `BORDER_WIDTH` (0.5), `BORDER_GRAY` (0.5) | Points round the sheet and between cells; the border's width and gray. |
| `paperLike(width, height)` | `'LETTER'` for a US Letter page (either way round, within 2 pt), else `'A4'`. |
| `paperFor(chosen, sizes)` | The paper the row shows and the sheets get: the one tapped (`chosen`), else as the first of `sizes`, else A4 (sizes not known yet, or none). |
| `grid(perSheet, paper, sizes)` | `{ columns, rows, width, height }`: the sheet and its cells (see above). `sizes`: `[[w, h], ...]` or `[{ width, height }, ...]`. |
| `sheets(pageCount, perSheet)` | How many sheets: `ceil(pageCount / perSheet)`. |
| `slot(grid, position, width, height)` | Where the page in cell `position` (across, then down) lands: `{ x, y, width, height, scale }`, from the sheet's lower-left corner, y up; null for a page with no size to draw. |
| `sheetMatrix(frame, slot)` | The `cm` matrix that draws the page there, turned upright. |
| `PageFrame` | A page as shown: `new PageFrame(left, bottom, width, height, rotation)` (its crop box and /Rotate); `shownWidth`, `shownHeight`, `matrix`, `toPage(x, y)`, `toShown(x, y)`. |
| `mapped`, `inverted`, `intersection`, `inside` | Rectangles `[left, bottom, right, top]` and matrices `[a, b, c, d, e, f]` (the app's Areas). |
| `defaultLayoutName(input)` | The name unless another is typed: `Report.pdf` gives `Report_layout` (a long name is cut, not `_layout`; no name gives `Usugami_layout`). |

## A page's content (`layout/content.js`)

Read as pdfbox-android 2.0.27 reads it for the app (`PDPage.getContents`, `COSStream`,
`FlateFilter`, `LZWFilter`, `Predictor`, checked against its bytecode). Pages per sheet uses it for
content in several streams, for a stream that doesn't read whole, and to find the pictures a page
draws.

| Export | What it is |
|---|---|
| `readContent(ctx, stream)` | A content stream's bytes, through each of its `/Filter`s in turn, each with the parameters PDFBox gives it (`/DP`, else `/DecodeParms`; for a list of filters, the list's entry for it). Throws when one can't be read at all, or isn't a filter for content (a picture's, or a name PDFBox doesn't know). |
| `joinContent(ctx, streams)` | Several streams read so, each followed by a line break, as `getContents` joins them. Throws as `readContent` does. |
| `inflateLeniently(bytes)` | FlateDecode, as below. |
| `MAX_DECODED` (128 MB), `FIRST_WRITE` (1024) | More decoded than this is taken for unreadable (as `cleanup.js` takes it), rather than filling memory; damage before this many bytes have come out fails. |

- **FlateDecode**: the first two bytes (the zlib header) are skipped whatever they are, and the
  checksum isn't read. Data **cut short** gives everything it holds. **Damaged** data gives what
  comes before the damage, found by reading ever shorter starts of it (only when there is damage);
  when that is under `FIRST_WRITE` bytes, it throws: PDFBox inflates into a 1 KB buffer, keeps what
  it has written when the damage comes, and fails when it has written nothing yet.
- **Predictors** (`/Predictor` over 1, for FlateDecode and LZWDecode) are undone: PNG (10 and up,
  each row's own read from the byte before it as Java reads a byte, signed, plus 10) and TIFF (2),
  with `/Colors` (at most 32), `/BitsPerComponent` and `/Columns`; a last row cut short is filled
  up with zeros. Rows of no size can't be read (PDFBox would loop for ever or fail).
- **LZWDecode** (`/EarlyChange` 0 or 1; anything else is 1), **ASCIIHexDecode**,
  **ASCII85Decode** and **RunLengthDecode**, also by their short names (`LZW`, `AHx`, `A85`, `RL`,
  `Fl`), with pdf-lib's decoders; **Crypt** passes the bytes on (the PDF is decrypted when opened).

## What the app's screen does with these (for the screen to come)

From `ui/PageLayoutOptions.kt`; the look is in the 3.0.0 brief, Part F, "Page layout".

- Choices, remembered for that PDF only (another PDF starts with the first ones): mode Crop;
  box `WHOLE`; page shown 0; All pages; pages typed ''; 2 per sheet; paper null (none tapped);
  border off.
- The main button: Crop: "Crop PDF" (`pdf_layout_crop_action`), on while `!isWhole(crop)` and, for
  Some pages, while the pages typed aren't blank; it calls `cropPages` with `pagesText` only for Some
  pages. Pages per sheet: the tool's own "Save PDF" (`web_pdf_page_layout_action`), always on; it calls
  `pagesPerSheet` with `paper: paperFor(choices.paper, sizes)`, read at the tap.
- The page strip and "Pages to crop" show only for a PDF of more than one page. Choosing Some pages
  with the field blank fills it with the page shown (one-based).
- The crop editor: the page at most `min(440, max(240, window height − 180))` px tall; a touch is
  passed to `grab` with the box as it is at the touch, then each move gives
  `dragged(startBox, handle, dxPx / pageWidthPx, dyPx / pageHeightPx)`. Its screen-reader state is
  `layout_crop_preview_state` with `Math.round(shareWidth × 100)` and `Math.round(shareHeight × 100)`.
- The first sheet's preview: `grid(perSheet, paper, sizes ?? Array(max(1, min(pageCount, perSheet))).fill([595, 842]))`
  (A4 pages stand in until the sizes are known); at most 214 px on its longer side; each page at
  `slot(...)` (y from the top: `grid.height − slot.y − slot.height`), a page not drawn yet a
  pageEdge-coloured block; with the border, a `#808080` line `max(1, BORDER_WIDTH × scale)` px wide.
  The app draws the pages' pictures 700, 500 or 350 px on their long side for 2, 4, or 6 and 9 a
  sheet. Under it: `layout_sheets_made` with `sheets(pageCount, perSheet)`.

## Errors

| Thrown | When | English (strings.xml; all in `locales/en/common.js` already) |
|---|---|---|
| `PasswordError` (`wrong` false / true) | A password is needed / the one given is wrong | (the password dialog) |
| `UserError('pdf_import_failed')` | Not a PDF, or one without pages that can be found | Couldn't open that PDF. It may be damaged or unsupported. |
| `PageSelectionError` `pdf_pages_format` | `pagesText` isn't page numbers (also blank) | Use page numbers such as 1,3-5. |
| `PageSelectionError` `pdf_pages_range` (arg: page count) | A page past the end | Pages must be between 1 and {1}. |
| `PageSelectionError` `pdf_pages_reversed` | A range written high to low | Write ranges from low to high, such as 3-8. |
| `UserError('pdf_process_failed')` | Anything else: a page whose content is in several streams (as it is too when comments or fields are drawn into it) one of which can't be read at all (damage within the first kilobyte it gives, a filter that isn't for content), as the app fails; options that aren't the app's (no box, 3 a sheet, A5, page indexes outside the PDF), as the app's own checks fail; the cause is on `error.cause` | Couldn't process this PDF. Check the file and free storage. |
| `CancelledError` | `hooks.signal` aborted | (nothing is said) |

## Where it differs from the app, and why

- **A crop box that misses the media box, or isn't four numbers** (damaged files): read as pdf.js
  reads it, so the media box (cleanup.js' `boxesOf`), where PDFBox gives the app an empty box (the
  page is then left as it is by Crop, and its cell left empty by Pages per sheet). The web app's
  previews are pdf.js's, so what is made matches what was shown.
- **Content in one stream that reads whole is copied as it is stored** (its filters kept); PDFBox
  reads and re-compresses it. The same drawing. One that reads only in part (cut short, damaged
  past its first kilobyte) is written as the app reads it, as the app writes it: pdf.js draws
  nothing of a stream cut short, so a stored copy would lose the page. One that can't be read at
  all still gives a sheet (copied as stored: it shows as the original page does), where the app
  fails. Content in several streams is read and joined with a line break, as PDFBox does, and
  fails as the app does when one can't be read at all.
- **Damage past the first kilobyte**: everything before it is kept; PDFBox keeps what it read a
  kilobyte at a time, so up to a kilobyte less.
- **The pictures a page draws** are found in its content as read above, as the app finds them; but
  a form the page draws whose own content doesn't read whole (cleanup.js reads those) makes the
  page keep every picture its resources list, where the app keeps only those drawn. More is copied,
  nothing is lost.
- **A filled-in field whose text the form's own font can't show** and that no app has drawn (Hindi
  typed into a form made for English) is not drawn on the sheet: the app draws it with Android's
  fonts; Flatten PDF's engine, used here, keeps such fields as fields, and fields don't come along.
  Also from Flatten's engine: an annotation flagged "invisible" (`F` 1) isn't drawn, where the app's
  draws it.
- **A page the tree lists twice** is drawn twice from one form XObject; the app makes two. The same
  sheet.
- **PDF version**: pdf-lib writes 1.7 (object streams need 1.5); the app writes the source's version,
  at least 1.4. A later one (2.0) is kept in both.
- **Numbers**: 32-bit floats as in the app; boxes are written as the shortest decimal that is the
  same float (595.2756), content numbers with at most 4 decimals, as PDFBox writes them.
- **References from a page's resources back to pages** (a damaged or odd file) are cut when copying;
  PDFBox would copy what they lead to.
