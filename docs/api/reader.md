# Read and annotate, the reader (`site/app/js/tools/reader/`, `site/app/js/engine/reader/`)

The app's reader (`ui/ReaderScreen.kt`, `ReaderPages.kt`, `ReaderState.kt`, `data/ReaderDocument.kt`,
`data/ReaderFiles.kt`, `data/ReaderText.kt`, `core/ReaderGeometry.kt`, `core/TextSelection.kt`,
`ReaderSelection.kt`, `ReaderAnnotate.kt`) in the web app: a PDF, or a Word, Excel, PowerPoint or
EPUB file made into the PDF it shows, in one scroll of pages; Find text, Go to page, zoom, More,
text selected and copied, and Annotate (what Edit PDF was). Its address is `#/tool/reader`
(`core/tools.js`'s `reader`, `accepts: 'reader'`); Edit PDF's old address `#/tool/edit` leads to
`#/tool/reader?annotate=1`. Strings: `locales/en/reader.js`, plus Redact PDF's `redact_find` ("Find
text") and `redact_find_failed`, the converters' messages (`office.js`) and Edit PDF's (`edit.js`,
Annotate's and Save PDF's), which the screen loads.

## Files

| File | What it is |
|---|---|
| `tools/reader/index.js` | The screen: `mount(ctx)`, the file kept between visits, opening, converting, the picker, Annotate and Back to reading, Save PDF and Save as PDF's results |
| `tools/reader/view.js` | `readerView(options)`: the bar, the pages, zoom, the pill, Go to page, Find text, More, the note, the action bar (Copy, Save PDF), what Annotate added drawn on the pages |
| `tools/reader/select.js` | `textSelection(options)`: text selected on the pages (`ReaderSelection` and its part of `ReaderPages`): presses, the mouse, the handles, Copy |
| `tools/reader/annotate.js` | `createAnnotate(options)`: Annotate's screen (`ReaderAnnotate`) around Edit PDF's panel (`tools/edit/panel.js`) |
| `tools/reader/open.js` | `openForReading(item, options)`, `pageSizes(doc)`, `closeDoc(doc)`, `usable([w, h])` |
| `tools/reader/preview.js` | `openPreview(file, { returnFocus })`: the same view in a dialog over the window |
| `tools/reader/reader.css` | Its look, in the `--u-*` tokens |
| `engine/reader/geometry.js` | `ReaderGeometry.kt`, line for line (pure) |
| `engine/reader/found.js` | Find text's state and how lots of pages' matches go in (pure: `ReaderSession`'s `merge`, `step`, `chunks`) |
| `engine/reader/search.js` | `findOnPages(pdf, query, pages, { signal })` (`Redactor.findOnPages`), and `found.js` again |
| `engine/reader/selection.js` | `TextSelection.kt`, line for line (pure) |
| `engine/reader/text.js` | `readPageText(page)`: a page's text for selecting (`ReaderText.kt`'s `PageGlyphReader`) |

## The screen: `mount(ctx)`

- `ctx.files[0]`: the file handed over (Home's Read and annotate, Recent files, a file opened with
  the installed app: wave 2 wires those), a FileItem, which may carry `password`. A PDF opens
  ("Opening…" with a bar and Cancel, which leaves; its password asked with the kit's dialog, Cancel
  leaving too). A Word, Excel, PowerPoint or EPUB file is first made into a PDF:
  "Making a PDF of this file to show it…" with the converters' bar and line and Cancel (leaves),
  `convertOffice(kind, item, pictures.documentPictures())` uses the compression choice from
  Documents to PDF and the usual A5 pages for EPUB. The PDF takes the file's name
  (`report.docx` → `report.pdf`) and opens with the note. Any other file: "Usugami can't open notes.txt. …".
- **Kept in the module** while the app is open: the PDF (the file, or the one made of a
  document), its password, the document's name, the page showing and the zoom. Opened again with no
  file (`#/tool/reader`), the reader shows it again where it was (the PDF is read again; the
  document isn't converted again). `keptFile()` tells tests what is kept.
- **Nothing to show**: the dashed blank sheet "Choose a file" ("PDF, Word, Excel, PowerPoint or
  EPUB"), which picks or takes a dropped file (a web extra: the app's reader is never opened empty).
- **A file that can't be shown** (said in a snackbar), or a password cancelled: a file handed over
  leaves the reader with it, as the app's reader goes once it has no file; one picked on the blank
  sheet leaves the sheet showing.
- `ctx.params.annotate === '1'`: the file opens in Annotate, on its first page (or the page kept),
  once; Back to reading then shows the pages. Edit PDF's address leads here so
  (`MOVED_TOOLS.edit`, `MOVED_PARAMS.edit`), and `tools/edit/index.js` opens it so in its own place
  for a page that still loads that module.
- History steps: `'find'` while Find text's bar shows (the browser's Back closes it, as Android's
  Back does), `'annotate'` while Annotate shows (Back returns to reading), `'result'` while Save PDF's
  or Save as PDF's result shows. A step whose state has gone meanwhile (Find text closed by Annotate
  or a result, Forward into Annotate) is stepped back over when reached.
- `hasUnsavedWork()`: while Save PDF makes its PDF, while a result isn't saved, and while something
  added in Annotate isn't (the router then asks "Discard your changes?", Keep and Discard; Tools in
  More asks the same first). `inspect()` is Annotate's panel's (`docs/api/edit.md`), for tests;
  `annotating()` says whether Annotate shows.

### More, by case

In order, only what applies (`ReaderScreen`'s `MoreMenu`, `UsugamiApp`'s `ReaderActions`):

| Item | When | Does |
|---|---|---|
| Save as PDF (`picture_as_pdf`) | a document shown as a PDF, nothing added in Annotate | `showResult` with `report.pdf` (Back to editing returns to the same page; Start over leaves the reader) |
| Share (`share`) | a PDF opened as it is, where the browser shares files (`canShareFiles`), nothing added | `share([file])`, a 3 px moving bar under the bar meanwhile |
| Print (`print`) | a PDF opened as it is, while `canPrint()`, nothing added | `printPdf({ name, bytes, password })`; Cancel while the pages are made ready says nothing, a failure says "Couldn't send this PDF to print. …" |
| Tools (`apps`) | always | `setSharedPdfs([pdf])`, then `navigate('/choose', { replaceScreen: true })`: Back from there goes where Back from the reader would; with something added, "Discard your changes?" first |
| Go to page (`pageview`) | always | the dialog below |
| Open with another app (`open_in_new`) | a PDF opened as it is, nothing added | `openFile(file)`: the browser's tab |

The file handed over is named as it was opened, ending in `.pdf` (`handOverName`: "notes.txt" →
"notes.txt.pdf", as `ReaderFiles.shareCopy`). While something added in Annotate can be saved, Share,
Print and Open with another app would give the file without it, so they are left out, and Save PDF
stands for a document's Save as PDF (the note's button hides too). The actions are read each time
the menu opens (getters), so this follows what was added.

### Annotate (`annotate.js`)

The bar's Annotate (`edit_note`, between Find text and More; not in a preview) lets go of the text
selected, closes Find text and shows Annotate on the page showing: the bar "Annotate" with its arrow
"Back to reading" and the hairline always, then the kit's page column (16 px at the sides, 8 above,
16 under, at most 560 px) holding, 12 px apart, Edit PDF's panel (`createAnnotatePanel`, see
`docs/api/edit.md`: page strip, tools, hint with Undo and Redo, the page, the cover note, the
item's or pen's sheet), the save note ("Saving makes a new PDF with what you added. …", bodySmall
onSurfaceVariant, 8 px in) and File name with ".pdf" (`Report_annotated`, `withSuffix(baseName,
'_annotated')`). It scrolls as a page does; Save PDF is on its action bar once something is added.
While its code (the panel with pdf-lib and the text engine) and the PDF as the tools open it (the
kit's `openPdf`, its own PdfSource) load, a moving bar shows in the column; if they can't load,
"Couldn't load Annotate. …" (or the PDF's own problem) and the pages show again.

The panel is made the first time Annotate opens for the PDF showing and kept until another PDF
shows or the reader goes, so Back to reading and Annotate again keep what was added, Undo and the
next item's style. Back to reading (the arrow, the browser's Back) returns to the page Annotate
showed (`goToPage`), the focus on Annotate, with what was added drawn on the pages
(`view.setInk(panel.paint)`): the highlighter's strokes on a picture of their own multiplied with
the page, everything else over them.

**Save PDF** (Edit PDF's `pdf_edit_action`), on the action bar while reading and in Annotate once
something is added, off while a picture is taken in: the panel is locked, "Working on your PDF…"
shows after 400 ms with Cancel, then the kit's result (`Report_annotated.pdf`, "The new PDF has no
password." for a PDF that had one), a history step: Back to editing returns to where Save PDF was
tapped (reading or Annotate), Start over puts the PDF away, what was added with it, and leaves the
reader without asking again. A failure is said once the dialog has gone.

## The view: `readerView(options)`

```js
const view = readerView({ doc, sizes, name, documentName, preview, actions, start, steps });
root.append(view.el);
```

- `doc`: the pdf.js document; `sizes`: each page's `[width, height]` as shown, in points
  (`pageSizes`); `name`: the bar's title; `documentName`: the document shown as a PDF, for the note
  (null for a PDF); `preview`: no Annotate (wave 2); `actions`: `{ back, share, print, tools,
  openElsewhere, saveAsPdf }`, each a function or null (not offered); `start`: `{ page, zoom }`;
  `steps`: `{ push(), pop() }` for Find text's history step, or null (the preview).
- `actions.annotate`: the bar's Annotate (left out when null, as in a preview). The actions are
  read when the menu opens, so getters may change what it offers.
- Returns `{ el, bar, destroy(), finding(), closeFind({ fromHistory }), goToPage(n), state(),
  setHandingOver(b), reattached(), annotateButton, selecting(), letGoSelection(), setSave(button),
  setInk(painter), redrawInk(), debug(), clientPoint(page, x, y) }`. `state()` is `{ page, zoom }`;
  `reattached()` after the element was out of the page (a result screen or Annotate in its place),
  which scrolled it back to the start; `setSave(button)` puts the screen's Save PDF on the action
  bar under Copy (null: none), hiding the note's Save as PDF while it is there; `setInk(painter)`
  draws what was added on each page as it shows, `painter(context, page, highlighters)` in points,
  true when it drew anything (`redrawInk()` after a change); `debug()` is `{ zoom, pan, listTop, page,
  pill, found, selection }` for tests (`selection`: `{ start, end, dragging }` or null), also reached
  as `el.readerView`; `clientPoint` gives where a page's point is on the screen, for tests.

**The bar**: the kit's top bar, the hairline always (`line: 'always'`), Back, the name, Find text
(`search`), More (`more_vert`, "More"). Find text's bar takes its place: Close search, a compact well
(`textField({ compact: true })`, "Find in this file"), and once something is found "1 of 60" (heard
"Match 1 of 60", a polite status), Previous match and Next match.

**The pages** lie as `ReaderPages` lays them out: a list the area's width (`W`), each page `W − 16`
wide in its shape (a page over 200 000 px tall at that width is narrower, centred), 8 px apart, 8 px
above the first, 8 + 56 px (and the gesture bar's room) under the last. The list is scaled by the
zoom from its top-left corner inside a box of the zoomed size in an `overflow: auto` area, so the
browser's own scrolling moves it both ways: `scrollLeft` is the app's `panX`, `scrollTop / zoom` the
list height at the top of the view; zoomed out the list is moved right by `(1 − zoom) · W / 2`, so
it is centred (`clampPan`). Each page is white with its 1 px `pageEdge` outside it, drawn as a box
behind it `1 / zoom` px out, so it stays 1 px on the screen at any zoom (an outline's width would
be rounded to whole pixels first).

Only the pages within a screen's height of the view are in the page. Each draws a picture
`baseSize(w, h, pageWidth · devicePixelRatio)` (at most 1600 px wide, 4 million pixels, 4096 px on
its long side), one page at a time, the one nearest the middle first; a picture of a page scrolled
away waits among 24 MB of others to show at once if scrolled back to, then its canvas is freed
(width and height 0, which WebKit needs). 150 ms after the pages stop, each page showing whose
picture is coarser than the screen gets a sharp part: `tile()` worked out in device pixels (one
pixel of the part to the screen's), drawn by pdf.js with the page's scale and an offset, kept while
`serves()` says it still covers what shows. A page pdf.js can't draw says "This page can't be
shown." in black on its white.

**Zoom**, 0.5× to 5× (`zoomAbout`, what is under the fingers or pointer staying there): two fingers
(touch events; the area is `touch-action: pan-x pan-y`, so the browser scrolls but doesn't zoom),
let go within 5 % of the screen's width it is exactly that; a double tap, or a double click, 2.5×
about the spot or back to 1× (250 ms, at once with reduced motion); Ctrl (⌘) and the wheel, or a
touchpad's pinch, about the pointer; Ctrl+= and Ctrl+− by the steps 0.5, 1, 2.5, 5, Ctrl+0 back
to 1×; and Zoom in and Zoom out, icon buttons for the keyboard and screen readers that show only
while one has the focus (the app's page actions of the same names).

**The pill** (`.ui-page-pill`, centred 12 px above the bottom): "3 of 12" when one page fills the view,
"1-3 of 12" when several each show at least half (`pagesInView`), named "Page 3 of 12" / "Pages 1 to
3 of 12"; after Go to page it says the page gone to while the view stays there (a page near the end
can't come to the top). A tap opens **Go to page**: the kit's alert dialog with a well field "Page
number, 1 to 12" (digits only, 9 at most, those of any script counting as 0-9 as in the app, so an Arabic or Hindi keyboard's work; `inputmode="numeric"`, focused), Cancel and Go, Go on only
for a page of the PDF (Enter goes too). Going puts that page at the top.

**Find text**: Enter searches from the page showing (`pageInView`) to the end, then from the first page
up to it, 16 pages at a time (`chunks`), each lot merged as the app merges it (`merge`): matches in
page order, the first found from the page showing marked, the same one marked as earlier pages'
come in. The matches show as they come: rgb(255 230 0 / 0.4) boxes, the one marked rgb(255 152 0 /
0.6) (`Mark` and `Highlight` in a contrast theme); the one marked is scrolled to a third of the way
down and, zoomed in, a quarter of the screen in from the left, each time it is marked (`moves`). A 3
px bar across the top of the pages shows the pages searched. Messages: "Nothing found. …", "Showing
the first 2000 matches. …" (the search stops there), "The text on 2 pages couldn't be read, …",
"Couldn't search this PDF." (Redact PDF's). On a touch screen Enter puts the keyboard away (the field
loses the focus); with a keyboard and mouse the focus stays in the field. As Redact PDF's Find text
field, it has no spelling check, corrections or capitals put in (`spellcheck=false`,
`autocorrect="off"`, `autocapitalize="off"`, a web extra: the app's reader field has none of these
set), and the browser keeps no list of what was typed (`autocomplete="off"`). Closing the bar (its arrow,
Back, Escape with the focus anywhere in the reader) stops the search and clears the matches, and the
focus goes back to Find text. Ctrl+F opens it (a web extra).

**Text selected** (`select.js`, `ReaderSelection` with its part of `ReaderPages`): a finger held
still 500 ms on a word selects it (`wordAt` within 8 screen px; a finger that moves 10 px, or a
second finger, is no press); with a mouse, a drag from a page selects from the glyph where it went
down to the glyph under it (`glyphNear`), the pages scrolling when it nears their top or bottom. Each
line selected gets one box (`lineBoxes`) in rgb(74 63 107 / 0.302) on its page (Highlight in a
contrast theme); a round handle hangs under each end, an 18 px #4A3F6B dot 12 px under the glyph's
outer end (`startHandle`, `endHandle`: the right end in Hebrew and Arabic), in screen pixels at any
zoom, a 48 px target round it (a finger within 24 px takes it), `touch-action: none`. A handle
dragged moves its end from the middle of its glyph, glyph by glyph, onto other pages too (a page's
text is read when the end reaches it, and the end goes there once it is); held within 56 px of the
top or bottom of the pages, they scroll, up to a screen's height a second at the very edge. Text just
selected low on the screen: the pages move up until the end handle clears the action bar. The
pages' text is read only for the pages the selection needs (`engine/reader/text.js`), and
forgotten as they leave the page unless an end is on them. A long press on a page without text (or
whose text can't be read) says "This page has no text to select. …"; on blank paper of a page with
text, nothing happens. The browser's own selection and the long-press menu are off on the pages.

While text is selected, the action bar under the pages (the kit's bottom bar, its corners on the
desk) holds **Copy** (the kit's `toolButton`, `content_copy`, 96 px, centred), over Save PDF when
that shows, 8 px apart. Copy puts the selection's text on the clipboard as PDF to images or text
writes it (`text`, the pages' parts a line apart), says "Text copied", and lets go; past 200 000
characters "That is too much text to copy in one go. …", a page whose text can't be read "The text
on page 4 couldn't be read, so nothing was copied.", the clipboard refusing "Couldn't copy the text.
…". A tap or click on the pages, Escape (before it closes Find text; in a preview, before it closes
the preview, also the browser's Back there), Annotate and Copy let go. Ctrl+C copies (a web extra).
**Copy the text of this page** (the app's screen reader action): a focus-only button beside Zoom in
and Zoom out copies the page showing whole.

**The note** on a document shown as a PDF: lilac across under the bar, 6 px above and below, 16 px
at the start and 8 at the end, "This is report.docx as Usugami lays it out as a PDF. …" in bodySmall
onLilac and a quiet Save as PDF in onLilac.

## `openForReading(item, { signal, password, ask = true })`

pdf.js reads the file as it is, with its password: the pages show as viewers show them, with their
comments and filled-in fields, and **Usugami's own mark kept** (the app draws its view with
`unmark = false`; the kit's `openPdf` takes the mark off, so the reader doesn't use it). The
password `password ?? item.password` is tried first; else the kit's password dialog asks (with
`check`, so a wrong one is said in place). Resolves `{ doc, sizes, password }`, or null when Cancel
was tapped. Throws `UserError('pdf_import_failed')` (also for no pages, or `ask: false` with a
password needed), `UserError('pdf_certificate_unsupported')`, `CancelledError`. A page box that isn't
a finite size of at least a point each way is taken as A4 (`ReaderDocument.usable`).

## `openPreview(file, { returnFocus })` (C4 of the round's plan)

```js
const { openPreview } = await import('../tools/reader/preview.js');
const { closed, close } = openPreview(outputFile, { returnFocus: button });
```

A finished PDF (an OutputFile or FileItem: `{ name, bytes }`, no password) in `<dialog class="ui-dialog
reader-preview">` over the whole window: "Opening…", then the view with its name, Find text, and More
with Go to page and Open with another app; no Annotate. Back (its arrow, Escape, the browser's Back
through the router's `closeTopOverlay`) closes Find text's bar first, then the preview; nothing of
the screen under it changes, so no history step is added. A PDF that can't be opened closes it and
says "Couldn't open that PDF. …". `closed` resolves once it is gone; the focus goes to `returnFocus`,
or where it was. It belongs to the screen it opened over: when a new screen shows (`onRouteChange`;
a file opened with the app or a share, once the result is discarded), it closes too, and the focus
stays with the new screen.

## Engine (`engine/reader/`)

`selection.js` (pure, `TextSelection.kt`): a page's text is `{ glyphs: [{ text, box: { left, top,
right, bottom, across }, line, wordStart }] }` in reading order, points on the page as shown; a place
is `{ page, glyph }`. `wordAt(page, x, y, reach)` and `onPage(from, to, page, count)` give
`{ first, last }` or null; `glyphNear(page, x, y)`; `lineBoxes(page, range)`; `text(page, range)`,
`pageText(page)`; `startHandle`, `endHandle` (→ `[x, y]`); `comparePlaces`, `samePlace`, `place`,
`glyphBox`, `textGlyph`; `COPY_MAX_CHARS` (200 000, PDF to images or text's). Lines are cleaned and
words joined with `engine/from-pdf/export.js`'s `cleanLine` and `wordGap`.

`text.js`: `readPageText(pdfjsPage)` → that page text. It reads glyphs as Find text does
(`engine/redact/glyphs.js`'s `pageGlyphs`, then its line reading, in drawing order, each line put in
reading order with `bidi.js`): a glyph reading as white space or nothing, or a gap text extraction
finds, starts the next word; a glyph wholly off the page is left out. The lines are glyphs.js's own
`readingLines`, so the reader and Find text read text the same way.

`geometry.js` exports `MIN_ZOOM` 0.5, `MAX_ZOOM` 5, `DOUBLE_TAP_ZOOM` 2.5, `BASE_MAX_WIDTH` 1600,
`BASE_MAX_PIXELS` 4 000 000, `BASE_MAX_SIDE` 4096, `TILE_MAX_PIXELS` 6 000 000, `clampPan`,
`zoomAbout` (→ `{ zoom, panX, scrollBy }`), `toList`, `toScreen` (→ `[x, y]`), `item(index, top,
height)`, `pageInView`, `pagesInView` (→ `{ first, last }` or null), `itemAt`, `baseSize` (→ `[w, h]`),
`tile` (→ `{ left, top, width, height, pixelWidth, pixelHeight, zoom, scale, pixelLeft, pixelTop }`
or null), `serves`. The arithmetic is the app's; lengths are whatever unit the caller uses (the view
uses device pixels for tiles).

`found.js`: `CHUNK` 16, `MAX_MATCHES` 2000, `chunks(start, pageCount)` → `[{ first, last }]`,
`found(fields)` (the app's `Found`: `query`, `matches` (each a list of boxes `{ page, left, top, right,
bottom }`, fractions of the page as shown), `current`, `searching`, `pagesDone`, `unread`, `moves`),
`merge(now, chunk, matches, unread)` → `{ found, capped }`, `step(now, by)`.

`search.js`: `searchable(query)`, and `findOnPages(pdf, query, { first, last }, { signal })` →
`{ matches, unread }`: Redact PDF's text reading (`engine/redact/glyphs.js`'s `pageGlyphs`,
`findOnPage`, `unreadable`), on the pages only, as the app's `Redactor.findOnPages`: what comments
and form fields say isn't marked (the reader marks what the pages show). So it finds what Find text
in Redact PDF finds on the pages, and names the same pages as unread (see redact.md: since the
app's 4.1.0, an address or number that runs on over a line's end, Arabic and Hebrew without their
marks, and the pages with text drawn outside a text object, in a tiling pattern or a soft mask).

## Where the web differs from the app, on purpose

- **Opened at its address with no file**, the reader offers the dashed blank sheet; the app's reader
  is only ever opened with a file.
- **Share** shows only where the browser shares files (the result screen does the same), rather than
  falling back to a download under the name Share. **Open with another app** is the browser's tab.
- **Zoom by keys and the wheel**, and Ctrl+F for Find text, have no counterpart on a phone; Zoom in
  and Zoom out are buttons that show while focused, where the app gives screen readers page actions.
- The pages are drawn by pdf.js, not Android's renderer: a sticky note without an appearance gets
  no icon.
- **Pinch** follows two touch points the browser reports; Safari's own `gesturestart` is turned
  away, so the page of the app doesn't zoom.
- **Selecting with a mouse** (a drag), **Ctrl+C**, and a focus-only **Copy the text of this page**
  button (the app's screen reader action) are the web's. "Text copied" is always said (Android 13
  says it itself). A clipboard that refuses says "Couldn't copy the text. …" (the app's clipboard
  only refuses what is too large).
- **The browser's Back with text selected**, on the reader's screen, does what Back does without
  it (closes Find text, leaves Annotate or the reader): a history step for each selection would be
  pushed and taken back at every press. Escape, a tap and Annotate let go; in a preview Back lets go
  first, as the app.
- **A line written down the page** (a vertical font) is one line, as Find text reads it, not a
  letter to a line carried on.
- **The highlighter's strokes** drawn on the reading pages lie under the other things added (they
  are multiplied with the page on a picture of their own); the PDF and Annotate's page keep the
  order they were added in.

## Tests

- `tests/reader.test.mjs` (Node, under a second): the app's `ReaderGeometryTest` and
  `TextSelectionTest` case for case, and
  `ReaderDeviceTest.aLongPdfIsSearchedAFewPagesAtATime` on `found.js` (40 pages from page 31, Next
  round to the first, Previous to the last), the PDF's first match marked when the pages after
  the one showing have none, and the cap of 2000.
- `tests/reader-ui.test.mjs` (`--quick`: Chromium only, no screenshots): a PDF handed over (the
  margins, the pill and what it says, the More menu, Go to page, a double tap's zoom and the sharp
  part, the edge at 2.5×, a pinch to 0.5× and "1-n of 12", Find text from the page showing, Next,
  Previous, nothing found, Back and the arrow closing it, kept while the app is open, Tools), the
  cap of 2000, a Word file with its note, More and Save as PDF, a password (wrong, right, Cancel
  leaving), the preview (More, Back closing Find text then the preview), 320 px, and on a desktop
  the picker, Ctrl and the wheel, keys, the zoom buttons, a double click, Ctrl+F, a file of another
  kind; Firefox and WebKit: the pill, Go to page, Find text, zoom by keys with its sharp part, a
  Word file. Text: a long press, a handle dragged onto the next page, Copy and what it put on the
  clipboard, a tap letting go, blank paper, a page without text, a handle held at the foot scrolling
  the pages; a mouse drag, Ctrl+C, Escape before Find text, Copy the text of this page. Annotate: on
  the page showing, its bar, note and name, Save PDF on both bars, back to reading on the page
  Annotate ended on (after its next-page button too) with
  what was added drawn there, More without Share, Print and Open with another app, Copy over Save
  PDF, Annotate letting go of the selection, the browser's Back, the result, "Discard your
  changes?", the next PDF with nothing of the first, a document's note. A real tool's result (Split
  PDF's): Open in the preview, text selected there, Back letting go, Back closing it, the result
  and its step still there, the focus back on Open; a file opened with the app over the preview,
  Discard, and the preview gone with the result. `tests/edit.test.mjs` drives Annotate's panel
  through `#/tool/reader?annotate=1`.
