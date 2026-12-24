# Split PDF's screen and the one-PDF host (organize-ui-a)

Files:

| File | What it is |
|---|---|
| `site/app/js/tools/split/index.js`, `split.css` | Split PDF's options and its work (`#/tool/split`) |
| `site/app/js/tools/split/frame.js`, `frame.css` | The one-PDF host around them (the app's `PdfToolScreen` for one PDF), also for Page layout, Document info and PDF to images or text |
| `site/app/locales/en/split.js` | Its strings |
| `tests/organize-ui-a.test.mjs` | Its tests (`node tests/organize-ui-a.test.mjs`, `--quick`: Chromium only, `--others`: Firefox and WebKit only). Every browser picks PDFs through the real file input (Firefox too) and drops them on the card in other steps. The host's contract is checked with a made-up tool of its own engine, label, suffix and result, mounted in the test page. |

Ported from the app's `PdfToolScreen.kt` (PdfToolScreen, FileSheet, PdfInputCard, FileNameField,
SplitOptions, the action bar, the working dialog), `ToolAction.kt` (what a tool's options tell the
screen), `PageRowPicker.kt`, `PdfThumbnail.kt` (FileThumbnail), `PageGrids.kt` (typedPages,
tappedOnto) and the view model's `runSplit`, `hasUnsavedWork` and `defaultName`. The work itself
is `engine/organize.js` (see `docs/api/organize.md`).

`frame.js` is the host of every tool that works on one PDF and has a screen of its own: Split PDF
today, and Page layout, Document info and PDF to images or text, which take the tool as a `spec`
(see "The one-PDF host" below). It can ask before a tool's changes are discarded, though Split PDF
never has any.

## What the screen does

As the app's screen for a tool on one PDF (the 3.0.0 brief's "The tool host"; picture 63):

- **The form**: under the kit's top bar, 16 px at the sides, 12 above and 16 below, its content
  at most 560 px wide and centred, its blocks 16 px apart. The action bar is the kit's
  (`bottomBar`: 480 px at most, centred).
- **Choose PDF**, the dashed blank sheet (the kit's `emptyState`: a tap opens the picker; on
  computers also a drop zone, and a paste target). While the PDF is being added it is at half
  strength and inactive, and the 4 px bar shows first, 16 px above the rest, entering and leaving
  as a section.
  A bar runs while the PDF opens; its password is asked for when it has one (the kit's `openPdf`;
  a PDF handed over with `item.password` from Choose a tool isn't asked again). Leaving the tool
  while the password is asked for takes the question away with it (`openPdf`'s `signal`). A file
  that can't be opened says "Couldn't open that PDF…" and the card stays. Opened with `ctx.files`
  (Choose a tool, Home's drop), the first of them is opened at once.
- The chosen PDF's **file sheet** (the kit's `fileCard`): its first page as real paper, 44 × 58,
  with its other pages fanned under it (one sheet for two pages, two for more), its name,
  "12 pages · 619 kB", **Remove** (×). Under a hairline, its foot: **Choose another PDF** (web
  extra, `web_choose_another_pdf`), a row 52 px tall in the look of the foot the app gives a batch
  tool's sheet ("Add PDFs"), inactive (38 %) while a PDF is being added or made. With a PDF open, a PDF dropped or
  pasted anywhere on the screen takes its place. The PDF there stays if the new one can't be
  opened or its password is cancelled. `frame.js` asks "Discard your changes?" (Discard / Keep)
  before each of these when the tool's `unsaved()` says there are changes; Split PDF's never does
  (what is typed isn't work to lose, as the app's `hasUnsavedWork`), so nothing is asked.
- The tool's options, then **File name**, a well field with ".pdf" (`Report`, from
  `defaultName`; reset for each new PDF; Split's parts add their pages, `Report_p3-5`), the last block of the form.
- The main button on the action bar (**Split PDF**), off without a PDF (and while the tool's
  `ready()` says no: Split PDF's always says yes). While a PDF opens or is made it, the Choose PDF
  sheet and Choose another PDF are only marked off (`aria-disabled`, shown as off), not `disabled`,
  so the one pressed keeps the keyboard focus and a dialog closing (a password cancelled, Cancel
  pressed) gives it back. Pages typed wrongly are said in a snackbar (no progress, nothing made).
- **Working on your PDF…** after 400 ms, with the engine's progress (and the line a job gives under
  the bar, "Image 3 of 40") and **Cancel** (cancelling says nothing). Problems: the engine's
  UserError message, else "Couldn't process this PDF…", said once the dialog has gone (while it is
  open the rest of the page is out of a screen reader's reach).
- The **password dialog** and the snackbars are the kit's (`openPdf`, `snackbar`).
- The focus where a keyboard user expects it: a PDF opened, on its card; nothing opened (a password
  cancelled), back where it was; Back to editing, on the main button (or the back arrow, were the
  main button off); Start over or Remove, on Choose PDF.
- The kit's **result screen** (`showResult`): its history step (`pushStep('result')`) so the
  browser's Back (Android's Back) returns to the tool (`onStep(null)`), as does the back arrow
  ("Back to editing", which takes the step back with `popStep`); the tool shows again as it was.
  The browser's Forward to a result left that way doesn't bring it back: its step goes back again
  (the tool stays). Opened on the result step (a reload there), the tool starts empty and the step
  goes. ZIP named after the file name typed. "The new PDF has no password." when the PDF had one.
  **Start over** goes back to Choose PDF (the result screen asks "Start over?" first while its
  files aren't saved). A PDF pasted on the tool after a result (even after a paste on the result
  screen) still takes the open one's place: the screen's paste zone is made again when the tool
  comes back.
- `hasUnsavedWork()`: while working; on the result, until it is saved; on the tool, what the
  tool's `unsaved()` says (Split PDF: never, its typing doesn't count, as in the app), so leaving
  Split PDF with pages typed asks nothing.

Split PDF's options (SplitOptions): the "Split PDF" heading on the ground (the kit's
`sectionHeading`, 8 px further in, naming the chips); one sheet, 16 px inside, holding the choice
chips **Selected pages**, **Custom ranges**, **Fixed chunks**, **Every page** (wrapping 8 px apart;
a new mode clears what was typed), 12 px under them one field for every mode, as the app's, its
label, hint and keyboard changed with the mode (the kit's `setLabel`, `setHelper`; numbers for
Fixed chunks; it closes for Every page, keeping its words while it closes), and 8 px under that
the **Combine…** switch row, 8 px above and below and nothing at its sides (Selected and Custom;
on at first, kept for the next PDF). Then, 16 px under the sheet, the pages to tap (Selected only,
PageRowPicker): one row that scrolls sideways at every width, its ends fading where more pages lie
beyond (`fadeEdges`), tiles 105 px wide 8 px apart, each page 118 px tall in 6 px and its number in
labelMedium; a chosen page lilac with a 2 px primary edge (the kit's tile). Up and down arrows don't
leave the row. A tap adds the page at the end or takes it out (`tapPage`); text that can't be read
is left alone by a tap. Typed pages are framed as typed. The mode and what was typed belong to the
PDF they were chosen in: another PDF starts at Selected pages with nothing typed.

Each section that comes and goes (the field, the switch, the pages) opens downwards and closes
upwards with the gap above it: its height on the ui spring (240 ms, `--u-spring`), fading in over
120 ms and out on the spring; nothing moves under reduced motion.

## The tool module

`split/index.js` exports `mount(ctx)` (the core contract), returning
`{ unmount(), hasUnsavedWork(), onStep(step) }`, and the helpers its picker uses:

**`tappedOnto(text, pageCount)`** → `number[] | null` — the pages `text` names, zero-based, in the
order typed; `[]` for blank text; `null` while it can't be read (PageGrids.kt `tappedOnto`).
```js
tappedOnto('3,1-2', 5)  // [2, 0, 1]
tappedOnto('2-', 5)     // null
```
**`typedPages(text, pageCount)`** → `number[]` — the same, `[]` instead of `null`.

**`tapPage(text, index, pageCount)`** → `string` — the text after a tap on page `index`
(zero-based): added at the end or taken out, others in order, runs as ranges; `text` itself when
it can't be read.
```js
tapPage('3,1', 1, 5)  // '3,1-2'
tapPage('3,1', 2, 5)  // '1'
tapPage('2-', 0, 5)   // '2-'
```

## The one-PDF host

`frame.js` (with `frame.css`) is the screen of every tool that works on one PDF. A tool gives its
options and its work as a `spec`; everything but `id`, `namespace`, `action` and `build` is
optional, so a tool that leaves them out (Split PDF) gets the defaults.

**`mountPdfTool(ctx, spec)`** → `Promise<{ unmount(), hasUnsavedWork(), onStep(step) }>` — mounts
the screen (the core contract's handle).
```js
return mountPdfTool(ctx, {
  id: 'page-layout',            // the class `${id}-screen`; without spec.defaultName, the engine's defaultName(id, ...)
  namespace: 'page-layout',     // locales/en/<namespace>.js, loaded first
  action: 'web_pdf_page_layout_action', // the main button's string, unless the tool's label() says otherwise
  css: new URL('./page-layout.css', import.meta.url),
  // Optional. The tool's engine, loaded while the PDF opens (and its password is asked for);
  // default: engine/organize.js. Rejected (offline before the tool was ever used whole): the PDF
  // is let go and "Couldn't load Page layout…" said.
  engine: () => import('../../engine/layout.js'),
  // Optional. The name the File name field starts with, for each PDF (Report_layout);
  // default: engine.defaultName(spec.id, { name, pageCount }).
  defaultName: (src, engine) => engine.defaultName({ name: src.name }),
  build(src, { engine, refresh }) {
    // src: the kit's PdfSource; engine: what spec.engine gave; refresh(): reads ready(), label(),
    // suffix() and nameHint() again. Called anew for each PDF opened, so what it holds belongs to
    // that PDF ("remembered for that PDF only").
    return {
      nodes: [/* the options, between the file sheet and the File name field */],
      ready: () => true,                 // the main button may be pressed
      unsaved: () => false,              // changes worth asking about before they are let go
      prepare: () => plan,               // checks the choices; a UserError thrown is said in a snackbar
      run: (input, plan, fileName, hooks) => engine.crop(input, plan, { fileName, ...hooks }),
      // Optional (ToolAction): each read again on refresh().
      label: () => t(mode === 'crop' ? 'pdf_layout_crop_action' : 'web_pdf_page_layout_action'), // null: spec.action
      suffix: () => '.pdf',              // the File name field's ending; null: no field (default '.pdf')
      nameHint: () => null,              // the line under the field ("Each image adds its page number: …")
      destroy() {},                      // when the PDF goes (removed, another chosen, the tool left)
    };
  },
});
```
- `input` is `{ name, bytes, password? }` (the PDF as picked, and the password it opened with).
- `hooks` is `{ signal, onProgress(done, total, line?) }`: the working dialog's bar fills to
  `done / total` (runs on its own while `total` is 0), and `line` ("Image 3 of 40") shows under it,
  not read out as it changes (the app's ToolProgressText).
- `run` returns an OutputFile, a list of them, or **`{ files, result }`**: `result`'s fields go on
  to `showResult` (C2: `text`, `notes`, `zipName`, `wording`, `heading`, `message`, `details`),
  after the host's own `zipName` (the name typed) and `passwordRemoved`, which it may override;
  `files`, `onBack` and `onStartOver` stay the host's.
- **The File name field** is the form's last block: a well field labelled "File name", with the
  tool's `suffix()`, changed in place (`setSuffix`) when the suffix changes, so what was typed and
  the focus stay; `suffix()` null takes it away (a tool that names its files itself: `run` then gets the
  default name). Its line is `nameHint()`.
- **The main button's words** are `label()`, else `t(spec.action)`; it is on while a PDF is open,
  `ready()` says so and nothing is being added or made.
- Headings on the form: the kit's `sectionHeading`; the host gives one in its form 8 px above and
  none below (SectionHeading(top = 8, bottom = 0)), besides the column's 16 px.

**`collapsible(content, { shown = true, cls })`** → element — a section opening downwards and
closing upwards as the app's sectionEnter and sectionExit (its height on the ui spring, 240 ms; a
fade in over 120 ms, out on the spring; none with reduced motion); closed, it is `hidden` and
`inert`. Put the gap above it inside it (a margin on its content), so the gap opens and closes
with it. `el.setShown(b, { animate = true })`, `el.shown`, `el.inner`.

**`updateSelection(grid, shown, next)`** — makes `shown` (the Set given to a `pageGrid` as
`selected`) hold `next` and redraws only the pages that changed, through the kit's
`grid.refresh(indexes)` (no reaching into the grid's tiles). Typing a page more in a 3000-page PDF
redraws two tiles.

**`problemText(error, fallback)`** → string — a UserError's own message, else `t(fallback)`.

## Messages shown (UserError keys and others)

The screen throws nothing; it shows these (keys in `split.js` unless noted):

| key | English | when |
|---|---|---|
| `pdf_pages_format` (common) | Use page numbers such as 1,3-5. | Selected pages |
| `pdf_ranges_format` | Use ranges such as 1-3;5;7-9. | Custom ranges |
| `pdf_pages_range` (common) | Pages must be between 1 and {1}. | a page past the end |
| `pdf_pages_reversed` (common) | Write ranges from low to high, such as 3-8. | "5-3" |
| `pdf_pages_chunk` | Pages per PDF must be between 1 and {1}. | Fixed chunks |
| `pdf_invalid_pages` (common) | Check the page numbers and try again. | anything else wrong with pages |
| `pdf_process_failed` (common) | Couldn't process this PDF. Check the file and free storage. | the engine failed |
| `pdf_import_failed` (common) | Couldn't open that PDF. It may be damaged or unsupported. | the PDF picked can't be opened |
| `pdf_certificate_unsupported` (common) | This PDF is locked with a certificate (digital ID). Usugami can only open PDFs locked with a password. | |
| `web_tool_load_failed` (common) | Couldn't load {1}. Check your internet connection and try again. | the engine couldn't be loaded (offline) |

## Strings

Each key is defined in one file only. `split.js`: `pdf_split_action pdf_selected pdf_selected_hint
pdf_custom pdf_custom_hint pdf_fixed pdf_fixed_hint pdf_fixed_example pdf_every_page
pdf_combine_selected pdf_combine_ranges pdf_ranges_format pdf_pages_chunk`. The strings other
screens show too (the other page errors, `web_choose_another_pdf`, `web_opening_pdf`, the tool's
name, `pick_pdf`, `remove_file`, `result_details`, `page_count`, `pdf_working`,
`tool_discard_title`, `discard`, `keep` and the result screen's) are in common.js, and
`file_name` in kit.js. The host adds no strings of its own. The test compares every app key of `split.js` with strings.xml when the
Android app's folder is beside this repository (`../pdfer`), and skips that comparison otherwise
(CI).
