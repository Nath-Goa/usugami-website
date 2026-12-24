# Page layout's screen

Files: `site/app/js/tools/page-layout/index.js` (the options, on the one-PDF host),
`crop-editor.js` (the crop box drawn on the page shown, with its handles), `sheet-preview.js`
(the first sheet as the PDF will have it), `page-layout.css`; strings in
`site/app/locales/en/page-layout.js`. Tests: `tests/page-layout-ui.test.mjs`.

Address `#/tool/page-layout` (`core/tools.js`, id `page-layout`). The engine is
`engine/layout.js` (`docs/api/layout.md`); its "What the app's screen does with these" is what this
screen does. Ported from the app's `ui/PageLayoutOptions.kt`; the look is the 3.0.0 brief's Part F,
"Page layout" (pictures 66 and 66b).

## On the host

Built with `mountPdfTool` of `tools/split/frame.js` (`docs/api/organize-ui-a.md`, "The one-PDF
host"), with:

| Spec | Value |
|---|---|
| `engine` | `import('../../engine/layout.js')`, loaded while the PDF opens |
| `defaultName` | `defaultLayoutName` of the geometry: `Report.pdf` gives `Report_layout` |
| `action` | `web_pdf_page_layout_action`, "Save PDF" (Pages per sheet) |
| `label()` | `pdf_layout_crop_action`, "Crop PDF", in Crop; null (the action's) in Pages per sheet |
| `ready()` | Crop: `!isWhole(crop)` and, for Some pages, pages typed (not blank); Pages per sheet: always |
| `unsaved()` | false: nothing is asked on leaving, as the app (`PageLayoutState`) |
| `prepare()` | Crop: the pages typed read with `parsePageSelection` (a `PageSelectionError` is said in a snackbar before any work); Pages per sheet: the paper the row shows at the tap, `paperFor(chosen, sizes)` |
| `run()` | `cropPages(input, { share, pages?, fileName })` or `pagesPerSheet(input, { perSheet, paper, border, fileName })` |

The choices are made in `build()`, which the host calls anew for each PDF: they are remembered for
that PDF only (back from the result they are as they were; another PDF starts with the first ones:
Crop, the whole page, page 1 shown, All pages, 2 a sheet, no paper tapped, no border).

The pages' sizes as shown are read once a PDF opens, with the engine's `shownPageSizes` from the
PDF the previews show (`viewBytes`, `viewPassword`). Until then (and for a PDF they can't be read
from) A4 pages stand in: the paper row shows A4, the first sheet is laid out with A4 pages.

## What shows

- **The mode sheet:** a sheet, 16 px inside, holding the segmented track Crop | Pages per sheet
  (named by the tool's title for a screen reader). Each mode's choices open and close as the host's
  sections (`collapsible`), carrying the 16 px above them.
- **Crop:** the note; for a PDF of more than one page "Page shown" and the page strip of
  `tools/redact/strip.js` (`pageStrip`, no pages marked), which only chooses the page shown; "Crop
  box" and the editor, with its line 8 px under it; the sheet of four rows (Left, Top, Right,
  Bottom), each with its − and + glyph buttons, one 1 % step a press (`stepped`), off at its limit;
  Whole page, a quiet button 8 px under the sheet, off while nothing is cropped; for a PDF of more
  than one page "Pages to crop" with All pages | Some pages and, for Some pages, the Pages field
  ("For example: 2,5-7"), which starts with the page shown when it is empty.
- **The crop editor:** the page as real paper, at most `min(440, max(240, window height − 180))`
  px tall (`tallestPage()`) and as wide as the column less 16 px, in 8 px of room for the handles.
  Its shape is the engine's size of the page, else pdf.js's, else A4's; when another page is
  chosen, the page last drawn keeps its shape until the new one is drawn. Over it, on a canvas:
  outside the box black at 45 %, the outline 4 px paperInk under 2 px `#E8DEF8`, a white disc of 7
  under a paperInk disc of 5 at each corner, a 24 × 4 paperInk bar with a 2 px white edge in the
  middle of each side. A press within 24 px of a handle (`grab` with a reach of `24 / width`,
  `24 / height`) drags it (`dragged` from the box at the press). A mouse or pen goes by pointer
  events (captured; the cursor shows the handle under it). A touch goes by touch events: one that
  starts on a handle is taken (its `touchstart` is cancelled), any other scrolls the screen. For a
  screen reader the editor is an image named "Page 3 with the crop box", described by "Keeps 80% of
  the width and 60% of the height"; the step buttons are its keyboard.
- **Pages per sheet:** "Pages per sheet" and 2 | 4 | 6 | 9, each heard as "4 pages per sheet";
  "Paper size" and A4 | US Letter 16 px under it, following the first page until one is tapped, with
  the note 6 px under it; the sheet with the switch row "Border around each page"; "First sheet" and
  the preview, the count line 8 px under it ("Your PDF will have 3 sheets.", said politely as it
  changes); the note.
- **The first sheet:** `grid(perSheet, paper, sizes)` (A4 pages standing in for sizes not known),
  at most 214 px on its longer side, white with the page's edge round it; the first
  `min(perSheet, pages)` pages at `slot(...)` (y from the top), each a block of the page's edge
  colour until its picture is drawn (`thumbnail` at the slot's size; drawn again only when the slot
  grows); with the border, a `#808080` line `max(1, 0.5 × scale)` px wide centred on each page's
  edge. For a screen reader an image named "The first sheet, with 4 pages".

## Focus

A step button that reaches its limit, and Whole page once pressed, keep the focus: while focused
they are only marked off (`aria-disabled`, presses ignored), and turned off (`disabled`) once the
focus leaves them. The app's buttons would drop the focus.

## The test handle

`currentHandle().layout` (the router's handle of the screen) is the open PDF's options, or null:
`state()` (`mode`, `crop`, `pageShown`, `somePages`, `pagesText`, `perSheet`, `paper`, `border`,
`sizes`, `count`), `editor` (`pageRect()`, `pictureOf`, `drawn`) and `preview` (`grid`, `slots`).

## Where it differs from the app, and why

- **The step buttons keep the focus** at their limit (above): a disabled button would leave the
  keyboard's focus on the page itself.
- **The editor's colours** for what is drawn on the page are the app's constants (black 45 %,
  `#E8DEF8`, white) in both themes, as ink on paper; the ink is `--u-paper-ink`. The editor and the
  first sheet keep their colours in forced colours (`forced-color-adjust: none`): they are pictures
  of pages.
- **The first sheet's pictures** are drawn at the slot's size on screen (at the screen's density)
  rather than at 700, 500 or 350 px on their long side: as sharp, and lighter at 6 and 9 a sheet.
- **The mode track is named** by the tool's title, for a screen reader: in the app it lies bare.
- **"Choose another PDF"**, the host's web extra, is on the file sheet.
