# Page numbers and watermarks (`site/app/js/engine/stamps.js`)

Add page numbers and Add watermark: the engine, and the two screens built on it
(`js/tools/page-numbers/`, `js/tools/watermark/`). Ported from the app's `PageStamps.kt`
(where numbers and watermarks go), `Watermark.kt` (the watermark's text, colours and opacities),
the page-number and watermark parts of `PdfToolsEngine.kt` and `PdfToolsViewModel.kt`, and
`PdfEditOptions.kt`'s `PageNumberOptions` and `WatermarkOptions`. Tests: `tests/stamps.test.mjs`
(`--quick`: Chromium only; the screens in Chromium, Firefox and WebKit pick PDFs through the real
file input, and drop them on the card or the screen in other steps).

```js
import {
  addPageNumbers, addWatermark, numberedPages, numberedEach, watermarkStamp, paintWatermark,
} from '../engine/stamps.js';
// The layout, choices and names alone (no pdf-lib, no text engine), for screens to load first:
import { numberedEach, PAGE_NUMBER_POSITIONS, WATERMARK_COLORS, defaultName, outputNames } from '../engine/stamps-layout.js';
```

`engine/stamps-layout.js` holds everything below that is pure: `PageFrame`, the page-number
positions, sizes and defaults, `numberedPages`, `numberedEach`, `numberMargin`, `numberOrigin`,
`numberStyle`, the watermark's colours, opacities, limits and defaults, `watermarkStyle`,
`placeWatermark`, `defaultName`, `outputNames`, `BATCH_NAMES` (and, for stamps.js, `positionOf`,
`alphaOf`, `STAMP_PAD`, `FALLBACK_NAMES`). `engine/stamps.js` re-exports all of it with the
engines, `frameOfPage`, `canDrawWatermark`, `watermarkStamp`, `drawStamp` and `paintWatermark`.

What both engines do, as the app does:

- They draw on each page **as a viewer shows it**: its crop box (inherited, cut to the media box,
  as pdf.js and PDFBox read it) turned by its `/Rotate`. A number put at the bottom of a page
  turned sideways is at the bottom the reader sees; the watermark runs from the shown bottom-left
  corner to the shown top-right one. A `/Rotate` that isn't a quarter turn counts as none (as
  pdf.js shows it). Pages with no area are passed over.
- The text is **real text** (searchable, copyable; Hindi copies back in order), drawn with the text
  engine (`engine/text/`) in the bundled Noto Sans, only the glyphs used embedded.
- The page's own drawing is wrapped in `q`/`Q` first, so a transform or colour it leaves set
  can't move or recolour what is added.
- The PDF made has **no password** (`passwordRemoved: true` when the input had one: show
  `pdf_password_removed`). It keeps everything else (form fields, comments, bookmarks, links).
- Damaged page trees are read as viewers read them (cleanup.js's `repairPageTree`).
- Each page yields to the browser now and then (every 30 ms of work), reports progress and stops
  on `hooks.signal`.

## Inputs and outputs

```js
// input: a FileItem or PdfSource's parts
{ name: 'Report.pdf', bytes: Uint8Array, password?: 'secret' }   // password '' or missing: none

// hooks
{ onProgress?: (done, total) => void, signal?: AbortSignal }      // total = pages + 1 (the save)

// OutputFile
{ name: 'Report_numbered.pdf', bytes: Uint8Array, type: 'application/pdf', pageCount: 12, passwordRemoved?: true }
```

Page numbers passed to the engine are **zero-based**; typed text is one-based ("1-2,5").

---

## addPageNumbers(input, options, hooks) → Promise<OutputFile>

Writes on pages its own page number (page 3 shows "3"), black, at `position` on the page as
shown (PdfToolsEngine.addPageNumbers / addPageNumbersEach for one PDF).

| option | | default |
|---|---|---|
| `position` | `'top-left'`, `'top-center'`, `'top-right'`, `'bottom-left'`, `'bottom-center'`, `'bottom-right'` (the app's `'BOTTOM_RIGHT'` works too) | `'bottom-center'` |
| `size` | `'small'` (9 pt), `'medium'` (12 pt), `'large'` (16 pt), or points | `'medium'` |
| `pages` | the zero-based pages to number; pages the PDF doesn't have are passed over | all but `skip` |
| `skip` | pages to leave without a number, as typed: `'1'`, `'1-2,5'`, blank for none | `''` |
| `skipAgainst` | the page count `skip` is read against (several PDFs: the longest's), if more than the PDF's own | the PDF's |
| `fileName` | the name typed, without `.pdf` (made safe; `'Numbered'` if it ends up empty) | `defaultName('page-numbers', input)` |

Where the number goes (PageNumbers.origin): the margin is `min(36, 0.06 × the shown page's
shorter side)` points from the edges; at the bottom the number's baseline sits on the margin, at
the top its digits (cap height tall) hang from it; left and right align its advance to the margin,
centre centres it.

```js
const out = await addPageNumbers(input, { position: 'bottom-right', size: 'medium', skip: '1' }, hooks);
// { name: 'Report_numbered.pdf', pageCount: 12, ... }: page 1 without a number, page 2 numbered "2"

// Several PDFs, as the screen does it: the skip text checked first against the longest.
const counts = sources.map((s) => s.pageCount);
numberedEach('1, 3', counts);                 // throws PageSelectionError if it can't be used
await addPageNumbers(input, { skip: '1, 3', skipAgainst: Math.max(...counts), fileName }, hooks);
```

Throws:
- `UserError('page_numbers_all_skipped')` when no page is left to number (with several PDFs, run
  through `runBatch(..., { named: { page_numbers_all_skipped: 'batch_nothing_to_number' } })`).
- `PageSelectionError` (a UserError, from `engine/page-selection.js`) for `skip` it can't use:
  `pdf_pages_format`, `pdf_pages_range` (args: the page count), `pdf_pages_reversed`.

## addWatermark(input, options, hooks) → Promise<OutputFile>

Draws the text large, diagonally across the middle of every page as shown (PdfToolsEngine.addWatermark).
The text is drawn once into a form (a transparency group, so the opacity fades it as a whole) that
every page shows: 500 pages take the room of one.

| option | | default |
|---|---|---|
| `text` | the watermark, 1 to 80 characters once trimmed | (required unless `stamp`) |
| `color` | `'gray'`, `'black'`, `'red'`, `'blue'`, `'green'` (or any CSS colour) | `'gray'` |
| `opacity` | `'translucent'` (0.3), `'semi'` (0.6), `'opaque'` (1), or an alpha 0..1 | `'translucent'` |
| `stamp` | a stamp from `watermarkStamp(text, color)`, to measure the text once for several PDFs | made from `text`, `color` |
| `fileName` | as above, `'Watermarked'` if empty | `defaultName('watermark', input)` |

Where it goes (WatermarkLayout.place): centred on the shown page, turned anticlockwise to its
diagonal, as large as fits both 70 % of the diagonal and 18 % of the shorter side in height.

```js
const out = await addWatermark(input, { text: 'CONFIDENTIAL', color: 'red', opacity: 'semi' }, hooks);

// Several PDFs: the text laid out once.
const stamp = await watermarkStamp('DRAFT', 'blue');
for (const src of sources) await addWatermark(src, { stamp, opacity: 'translucent', fileName: names[i] }, hooks);
```

Throws (before opening the PDF):
- `UserError('watermark_no_font')` when no font (bundled, or the browser's) can draw some of the
  characters, or the text draws nothing. Screens show it with `tWeb('watermark_no_font')`.
- `UserError('web_fonts_unavailable')` (text engine) when the fonts can't be fetched (offline).
- `RangeError` for blank text or more than 80 characters (the screen doesn't allow either).

## Both

Also from `loadPdf`: `UserError('pdf_import_failed')` (not a PDF, no page tree), `PasswordError`
(missing or wrong password: `wrong` true for a wrong one), and `CancelledError` when `signal` aborts.
Other failures are plain `Error`s (the batch says "Couldn't process …").

---

## The layout (PageStamps.kt), pure

### class PageFrame(left, bottom, width, height, rotation = 0)
A page as shown: its crop box in the page's own coordinates, turned clockwise by `rotation`
(a multiple of 90, else `RangeError`; `-90` is `270`).
- `rotation`, `shownWidth`, `shownHeight`
- `matrix` → `[a, b, c, d, e, f]` (as a PDF `cm`) from the shown page (origin bottom-left, y up) to the page's coordinates
- `topLeftMatrix` → the same from the shown top-left corner with y down (as a canvas)
- `toPage(x, y)` → `[x, y]` on the page; `toShown(x, y)` → `[x, y]` as shown
```js
new PageFrame(10, 20, 400, 600, 90).toPage(0, 0)   // [410, 20]: the shown bottom-left corner
```

### frameOfPage(doc, pageDict) → PageFrame
A pdf-lib page dictionary's frame as viewers read it (crop box cut to the media box).

### numberedPages(skip, pageCount) → number[]
The zero-based pages that get a number: all but those in `skip`. Throws `PageSelectionError`.
```js
numberedPages('1-2,4', 4)   // [2]
numberedPages('', 3)        // [0, 1, 2]
```

### numberedEach(skip, pageCounts) → number[][]
The same for several PDFs, `skip` read against the longest: a shorter one has no page 4 to skip.
```js
numberedEach('1', [4, 2, 1])      // [[1, 2, 3], [1], []]  (the last has nothing to number)
numberedEach('1, 4', [3, 5])      // [[1, 2], [1, 2, 4]]
numberedEach('5', [2, 4, 3])      // throws pdf_pages_range with args [4]
```

### numberMargin(shownWidth, shownHeight) → number
`min(36, 0.06 × min(w, h))`: `numberMargin(595, 842)` → 35.7.

### numberOrigin(position, shownWidth, shownHeight, textWidth, textHeight) → [x, y]
Where the number's baseline starts, from the shown bottom-left corner, y up.
```js
numberOrigin('bottom-right', 600, 800, 20, 10)   // [544, 36]
numberOrigin('top-center', 600, 800, 20, 10)     // [290, 754]
```

### placeWatermark(shownWidth, shownHeight, stampWidth, stampHeight) → { centerX, centerY, degrees, scale }
Centre (from the bottom-left, y up), anticlockwise turn in degrees, and scale of the stamp.
```js
placeWatermark(595, 842, 1000, 50)   // { centerX: 297.5, centerY: 421, degrees: 54.75, scale: 0.7217 }
```

### numberStyle(size) → style
The text engine style of page numbers: `{ family: 'sans-serif', size: 12, color: '#000000' }`.

---

## The watermark's stamp (Watermark.kt)

### watermarkStamp(text, color = 'gray') → Promise<stamp>
The text, trimmed, laid out bold at 100 points in `color`, in a box just around its ink (rounded
out to whole points, as Android's `getTextBounds`) with 2 points to spare: the app's one-page stamp.
`{ text, style, width, height, x, baseline, layout }`: the box is `width × height` points and the
pen starts at (`x`, `baseline`) from its top-left corner. Throws as `addWatermark` does.

### drawStamp(target, stamp, x = 0, y = 0)
Draws the stamp's text with its box's top-left corner at (x, y), on a `PdfCanvas` or a screen 2D context.

### paintWatermark(ctx2d, stamp, width, height)
The screen preview (WatermarkPreview): draws the stamp on a 2D context covering a page shown
`width × height` (in the context's units), at the PDF's place, angle and size compared with the
page, with the same glyph outlines. Fade it with the layer's opacity (the PDF fades the stamp as
a whole).
```js
const stamp = await watermarkStamp('DRAFT', 'red');
ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
paintWatermark(ctx, stamp, 280, 396);      // canvas.style.opacity = '0.3' for translucent
```

### canDrawWatermark(text) → boolean
WatermarkText.canDraw: whether a font (bundled or the browser's) has every character that needs
drawing (spaces, joiners and variation selectors need none).

### watermarkStyle(color) → style
`{ family: 'sans-serif', bold: true, size: 100, color }`.

---

## Names

### defaultName(tool, input) → string
The name the PDF gets unless another is typed (PdfToolsViewModel.defaultName), the base cut
rather than the ending: `defaultName('page-numbers', { name: 'Report.pdf' })` → `'Report_numbered'`,
`defaultName('watermark', { name: 'a.pdf' })` → `'a_watermarked'`, no input → `'Usugami_…'`.

### outputNames(tool, names) → string[]
Names typed for PDFs made together, made safe and told apart ignoring case (the engine's
`FileNames.uniqueNames`): `outputNames('page-numbers', ['Numbered', 'numbered.pdf'])` →
`['Numbered', 'numbered (2)']`; an empty one becomes `'Numbered'` / `'Watermarked'`.

## Constants

| | |
|---|---|
| `PAGE_NUMBER_POSITIONS` | `{ 'top-left': { top: true, column: 0 }, ... 'bottom-right': { top: false, column: 2 } }` |
| `PAGE_NUMBER_SIZES` | `{ small: 9, medium: 12, large: 16 }` |
| `DEFAULT_POSITION`, `DEFAULT_SIZE` | `'bottom-center'`, `'medium'` (the screen's first choices) |
| `WATERMARK_COLORS` | `{ gray: '#757575', black: '#000000', red: '#d32f2f', blue: '#1565c0', green: '#2e7d32' }` |
| `WATERMARK_OPACITIES` | `{ translucent: 0.3, semi: 0.6, opaque: 1 }` |
| `DEFAULT_COLOR`, `DEFAULT_OPACITY` | `'gray'`, `'translucent'` |
| `WATERMARK_MAX_LENGTH` | 80 (UTF-16 units, as the app counts) |
| `WATERMARK_MAX_SPAN`, `WATERMARK_MAX_HEIGHT` | 0.7, 0.18 |
| `BATCH_NAMES` | `{ 'page-numbers': 'Numbered_PDFs', watermark: 'Watermarked_PDFs' }`: what several PDFs made together (and their ZIP file) are called |

---

## The screens

`js/tools/page-numbers/index.js` and `js/tools/watermark/index.js` export `mount(ctx)`. Both are
built on `js/tools/page-numbers/stamp-screen.js` (`mountStampTool(ctx, spec)`, the flow both
batch tools share; its CSS classes start with `stamps-`), laid out as the app's tool host
(PdfToolScreen.kt) on the kit's parts and the `--u-*` tokens, with no style of its own beyond the
choices' sheet (`stamp-screen.css`), the position picker (`page-numbers.css`) and the preview
(`watermark.css`):

- The screens load only `stamps-layout.js`: the engines (`engine/stamps.js`, with pdf-lib, fontkit
  and the text engine) load once a PDF is added, or the watermark preview has text to draw
  (`loadStampsEngine()` from stamp-screen.js, shared by both tools), and are waited for when the
  main button is pressed. If they can't be fetched: `web_tool_load_failed`.
- The content is the screen's `<main data-main>` landmark, which the skip link goes to.
- No PDF: the "Choose PDFs" card ("You can choose several at once."), a drop zone too.
- One column of 560 px at most, centred, at every width (the form 12 px under the bar, its blocks 16
  px apart); there are no two panes on wide screens, as the app has none.
- While PDFs are being opened a 4 px bar shows first, 16 px above the rest, opening and closing as
  a section (`.stamps-progress`, its `hidden` is its state).
- One PDF: its file sheet (the kit's `fileCard`: the first page as real paper with the other pages
  fanned under it, `pages`), its foot a hairline across the sheet and the row "Add PDFs" (a + in
  primary, 52 px tall at least: `.stamps-foot`, its button `.stamps-add`); then the tool's choices;
  then "File name" (`.pdf`) last.
- Several: the choices first, the line saying they go for all (`.stamps-hint`), then one sheet per
  PDF 12 px apart with its own "File name" (the kit's `batchList`, its thumbnails fanned too), then
  the paper button "Add PDFs" (`.stamps-add`) as wide as its words, at the start, 16 px under the
  list. PDFs dropped or pasted anywhere on the screen are added.
- The one-PDF sheet's foot and the paper button are the same control in two places: when the PDFs
  change between one and several, the focus goes from the one that goes to the other.
- The main button: "Add page numbers" / "Add page numbers to 3 PDFs" (and the watermark's), off
  until there is a PDF (and, for the watermark, text). Checks first (pages to skip against the
  longest PDF; text no font can draw), then `runBatch` ("PDF 2 of 5"), then the result screen
  (`showResult`, ZIP named `Numbered_PDFs` / `Watermarked_PDFs`). Back returns to editing with
  the choices kept; the browser's Back (Android's Back) does the same (a history step `'result'`,
  `onStep(null)`). The browser's Forward then shows that result again (`onStep('result')`); after
  Start over there is none, and its step goes back. Opened on the result step (a reload there),
  the tool starts empty and the step goes. Coming back to editing from the result (Back, Start
  over or the browser's Back) puts the keyboard focus on the screen's title (`h1`, `tabindex -1`),
  as Sign does, since the control that held it has gone with the result.
- `ctx.files` (shared PDFs, Choose a tool) are opened at mount, with `item.password` when given
  (the kit's `openPdf` tries it first). Leaving the tool while a password is asked for takes the
  question away with it (`openPdf`'s `signal`).
- `hasUnsavedWork()` is true while a result isn't saved (as the app: choices alone aren't work),
  and while the PDFs are being made: the app ignores Back then; here leaving asks first, as the
  other tools do, and Discard stops the run.
- While PDFs open, Choose PDFs and the Add PDFs buttons are off with `aria-disabled`, not
  `disabled`: they keep the focus, so a cancelled password dialog gives it back there.
- The focus stays where it is while PDFs come and go, as in the app: a name being typed keeps it
  (a card that stays is never taken out of the page); when the one-PDF "File name" becomes the
  list (or the list goes back to one PDF) the same PDF's name field takes it. A control removed
  with the focus in it hands it to Add PDFs, or to the empty sheet; never to a Remove button.
- Each name field shows the name its PDF will get: going from several PDFs to one, or back, the
  field shows the name typed in the other layout.
- One PDF picked that can't be opened is told about without its name ("Couldn't open that PDF…"),
  as the app's addPdfs; several are named ("a.pdf, b.pdf: Couldn't open these PDFs…").
- Snackbars show above the bottom bar while it is there: the kit's snackbar measures the bar
  (the screen sets no `--snackbar-offset`).

**The choices' sheet** (`choicesSheet(...parts)`, `sheetPart(...children)`, `optionHeading(text, id)`,
exported by stamp-screen.js): a kit `sheet` of parts, each 16 px inside with 12 px between its
children, a hairline (`divider()`) between the parts; a part opens with its title in titleSmall
(`h2.stamps-title`, which names the group that follows it through `aria-labelledby`).

**Add page numbers** (PageNumberOptions): one sheet, "Position" over the page miniature and
"Size" over its segmented track; then the "Pages to skip" well field with its hint, and under that,
16 px in and 4 px down, the note in bodySmall. The miniature is real paper (the kit's `ui-paper`,
white in both themes), 156 × 200 px, always in the page's own left and right (`direction: ltr`);
five text bars #DAD4E6, 6 px tall, 8 px apart, 28 px in, 100, 100, 85, 100 and 60 % wide, centred;
six 52 px spots (`.page-numbers-spot`, `role=radio` named after the place, one in each corner and
in the middle of the top and bottom edges), each a dot, 10 px #777190 at rest; the chosen spot's
dot grows to 26 px in paperInk and shows a white "1" in labelMedium (150 ms). 20 px to the right,
the chosen place in words (bodyLarge, `aria-hidden`: the spots say it); where there is no room for
both (below about 300 px: a 412 px phone at 200 % zoom is 206) the words go under the page, on a
line of their own, instead of off the sheet (`flex-wrap`, the words' basis 4rem). The page itself
stays 156 px: at 206 px it reaches into the sheet's side padding, not past the sheet. In forced
colours the dots are CanvasText and the chosen one Highlight; its "1" is left to its own colour
(`forced-color-adjust: none`, HighlightText), since the browser's text backplate would be the
colour the digit takes and leave a plain bar. The arrow keys move between
the places as they sit on the page, Home and End to the first and last. A press tints the spot with
a disc of ink at 6 % (the light theme's tint on white, in both themes) and the focus ring is 2 px of
paperInk inside the spot's box.

**Add watermark** (WatermarkOptions): the "Watermark text" well field (at most 80 characters,
sentence capitalisation, its supporting text under it); one sheet, "Color" over five swatches and
"Opacity" over its segmented track; the heading "Preview" (8 px more above it, none below) and
page 1 of the first PDF with the watermark drawn on it by `paintWatermark`. The swatches are the
kit's `ui-swatches` (52 px, 4 px apart, wrapping; the chosen one ringed 2 px in primary, a check
that fades and grows in), each a `role=radio` named after its colour, in the app's colours (Gray
#757575 first, Black, Red #D32F2F, Blue #1565C0, Green #2E7D32); the arrow keys go round them. The
preview is the app's: a tall page is 220 px high and a wide one 280 px wide at every window width
(the column is 560 px at most), an A4-shaped blank until page 1 is drawn, white with its 1 px edge
just outside and square corners (`paperEdge()` without a radius), centred; it is never wider than
its column (it is laid out again when the column changes). The mark is a layer of its own faded to
the opacity chosen over 150 ms, and a new colour fades in over the old one in 150 ms (the canvas
above the page is copied to `.watermark-preview-old`, which fades out while the mark fades in);
neither plays under reduced motion (`--u-dur-short` is 0). The picture is named "Page 1 with the
watermark".

## Strings

`locales/en/page-numbers.js`: `pdf_page_numbers_action`, `pdf_page_numbers_action_many`,
`page_numbers_position`, `position_*` (6), `page_numbers_size`, `number_size_small|medium|large`,
`page_numbers_skip`, `page_numbers_skip_hint`, `page_numbers_note`, `page_numbers_all_skipped`,
`page_numbers_for_all_hint`, `batch_nothing_to_number`, `pdf_pages_format`, `pdf_pages_range`,
`pdf_pages_reversed`, `pdf_invalid_pages`, `web_fonts_unavailable`, `web_opening_pdfs`.

`locales/en/watermark.js`: `pdf_watermark_action`, `pdf_watermark_action_many`, `watermark_text`,
`watermark_text_hint`, `watermark_color`, `color_gray|black|red|blue|green`, `watermark_opacity`,
`opacity_translucent|semi|opaque`, `watermark_preview`, `watermark_preview_description`,
`watermark_for_all_hint`, `watermark_no_font`, `web_watermark_no_font`, `web_fonts_unavailable`,
`web_opening_pdfs`.

## UserError keys thrown by the engine

| key | English | args |
|---|---|---|
| `page_numbers_all_skipped` | Leave at least one page to number. | |
| `pdf_pages_format` | Use page numbers such as 1,3-5. | |
| `pdf_pages_range` | Pages must be between 1 and {1}. | page count |
| `pdf_pages_reversed` | Write ranges from low to high, such as 3-8. | |
| `watermark_no_font` | This phone has no font for some of these characters. Try different text. (web: `web_watermark_no_font`, "This device has no font for some of these characters. Try different text.") | |
| `web_fonts_unavailable` | Usugami couldn't load its fonts. Check your connection and try again. | |
| `pdf_import_failed` | Couldn't open that PDF. It may be damaged or unsupported. (common.js) | |

Several PDFs (the screens, through `runBatch`): `batch_nothing_to_number` — one: "No page is left
to number in {2}, so it was left out."; other: "No page is left to number in {1} PDFs, so they were
left out: {2}."

## Differences from the app

- The screens are a web page: Choose PDFs also takes files dropped on it, and every spot, swatch and
  segment is a real radio button that the arrow keys move between. The swatches are pressed as the
  kit presses them (a pointer, Space or Enter); the position picker's spots are not in the kit's list
  of pressable parts (`ui.js` `PRESSABLE`), so their tint shows at a pointer's press and a Space but
  not at an Enter (the choice is still made). Adding `.page-numbers-spot` to `PRESSABLE` is all it
  takes: `page-numbers.css` already draws the tint for `.is-pressed`.
- Numbers are drawn in the bundled Noto Sans (embedded, only the digits used); the app writes them
  in Helvetica, a standard font viewers supply. Digits are placed by Noto Sans's cap height (0.714)
  where the app uses Helvetica's (0.718).
- The watermark is laid out by the text engine, not Android's text drawing: the same bold
  sans-serif at 100 points, the same box around the ink and the same placement, but the bundled
  fonts' shapes. Characters no bundled font has are drawn by the browser into pictures with their
  text kept invisibly (see text.md).
- In Firefox, a character no font has is drawn as a box with its code in it, which the text engine
  can't tell from a real character, so such text isn't refused there (it is in Chromium and Safari).
- A `/Rotate` that isn't a multiple of 90 counts as none, as pdf.js shows it; PDFBox would fail.
