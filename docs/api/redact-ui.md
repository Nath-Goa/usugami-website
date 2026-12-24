# Redact PDF screen (`site/app/js/tools/redact/`)

The screen of Redact PDF (`#/tool/redact`), ported from the app's `ui/RedactOptions.kt` and the redact
parts of `ui/PdfToolScreen.kt` and `ui/PdfToolsViewModel.kt`, built on the redact engine
(`docs/api/redact.md`), the shell (`docs/api/shell.md`) and the kit (`docs/api/kit.md`). Nothing here is
meant to be imported by other screens; this note says what the screen does and what it exposes for
tests.

## Files

| File | What it is |
| --- | --- |
| `index.js` | `mount(ctx)`: the screen, its state (the app's view model for Redact PDF), Find text, the run and the result step. |
| `editor.js` | `createEditor(options)`: the page to mark, its boxes, pointer and keyboard handling, zoom. |
| `strip.js` | `pageStrip(options)`: the pages to choose from (the app's PageStrip); `stripStyles()` loads its `strip.css`. Page layout imports it alone. |
| `strip.css` | The strip's styles (the tile, the dot, the chosen page). A file of its own so that a tool importing only the strip has its look; `mount()` fetches it with `redact.css`, so it is kept for offline use whether or not a strip is ever built. |
| `fold.js` | `fold(content, { cls, short, open })`: a block that comes and goes as the app's `AnimatedVisibility` does (see "Sections" below). |
| `redact.css` | Its styles, all prefixed `redact-`, colours only from the `--u-*` tokens. |
| `locales/en/redact.js` | Its strings (namespace `redact`). |

## What the screen does

- **Choose PDF** (empty state: tap, or drop or paste a PDF on a computer). A PDF handed over in
  `ctx.files` (shared to the app, Choose a tool, dropped on Home) opens at once, with
  `item.password` when Choose a tool already asked for it; otherwise the kit asks for the password.
  The PDF is opened with the screen's AbortSignal (`openPdf(item, { password, signal })`), so a
  password dialog still open closes when the user leaves. A file that can't be opened says why in a
  snackbar (`pdf_import_failed`, `pdf_certificate_unsupported`). While a PDF opens, Choose PDF is off
  with `aria-disabled` (not `disabled`), so the keyboard focus stays on it and comes back to it when
  the password dialog is cancelled; once the PDF has opened, the PDF's card takes the focus. The
  screen's content is its `<main>` landmark (with `data-main`), where Skip to content goes.
- Then, in the app's order, one column (see "Layout" below): the PDF's card (X removes it: "Discard
  your changes?" first while it has boxes), the note `redact_note`, **Find text** (search button and
  Enter; while searching a bar takes the hint's place, Redact PDF is off, and a Cancel button takes
  the search button's place), the notice of pages Find text couldn't read (when there are some),
  **Page** (the pages, with a dot after the number of those with boxes; only for PDFs of 2 or more
  pages), **Mark what to hide** (the page drawn as the redacted picture will be, its boxes
  see-through), the hint, the chosen box's controls (one sheet: the four moves, a hairline, Width and
  Height with their two buttons each; each button off once its step would change nothing, and the four
  moves wrap onto a second line where the sheet is narrower than four buttons; Delete box 8 px under
  it), **Add box** (a paper button) with **Remove all** (a quiet button in the error colour, only
  while there are boxes; asks first, its dialog's button destructive) at the other end, **Hide
  more** (a section heading with the 8 px above it that the app's `SectionHeading(top = 8.dp)` has,
  then one sheet with the kit's two `switchRow`s and a hairline between: **Black out the whole
  line** and **Save every page as a picture**, see "Hide more" below), and **File
  name** (`<name>_redacted`, `.pdf` after it). The bottom bar's **Redact PDF** is on while there is a
  box and nothing is being searched, opened or made. Snackbars show above the bottom bar: the kit's snackbar lifts itself over a
  bottom bar showing (the screen no longer sets `--snackbar-offset`).
- **On the page**: dragging draws a box (one smaller than 6 px either way is dropped); dragging a box
  moves it; dragging the chosen box's corner (within 24 px) resizes it; a tap chooses a box (12 px of
  reach around each, the smallest wins) and a tap elsewhere lets it go. Drags don't scroll the screen
  (`touch-action: none` on the page, as the app consumes the touch). A box changed or deleted by
  something else during a drag is left as it is now, as in the app. A box chosen or drawn with the
  pointer takes the focus (so the keyboard can carry on from it) but shows the app's dashed frame;
  the solid focus frame shows once a key is pressed. The frame and handle are the page's ink (the kit's
  `--u-paper-ink`, the same in both themes, as they sit on the white page): a dashed frame 1.5 px thick
  with 6 px dashes and 4 px gaps, 3 px out from the box, and a handle of a 10 px disc in a 2 px white edge.
- **Keyboard**: each box of the page is a button ("Box 1 of 3", pressed when chosen); focusing one
  chooses it. Arrow keys move it a step (`STEP`, 0.5% of the page), Ctrl/⌘ + arrows ten steps, Shift +
  arrows resize it (Right wider, Left narrower, Down taller, Up shorter), Delete or Backspace delete it
  (the focus goes to the next box, which is then chosen, or to Add box), Escape lets it go, Page Up /
  Page Down change the page, + / - / 0 zoom in, out and back to fit. The strip is a radio group (arrow
  keys, Home, End). The app's "Choose next box" action (`redact_next_box`, "Choose next box") is a
  button for a screen reader's cursor only (`tabindex="-1"`, visually hidden, `.redact-next`) in the
  page's box group while the page has boxes: it chooses the next box of the page, round to the first,
  and puts the focus on it so its name is said. The Delete box *button* leaves the focus on the page (the box group) with no box
  chosen, so a second quick press deletes nothing more, as in the app.
  Every box is a tab stop of its own (kept from the earlier keyboard: the arrow keys move a box, so
  they can't also step between boxes), so passing a page with many boxes, as Find text can make,
  takes as many presses of Tab to get to the controls after them (Shift+Tab goes back).
  A roving tab stop with another key to step between the boxes would be a change of the keyboard, for
  its owner to decide.
- **Zoom**: on screens 840 px and wider, Zoom out / 100% / Zoom in / Fit page over the page (steps 1,
  1.25, 1.5, 2, 3, 4 times the fitting size); Ctrl/⌘ + wheel (and a trackpad pinch) zoom around the
  pointer; two fingers zoom and move the page on touch screens (a drag the first finger began is
  dropped). The page is drawn again, sharp, once the zoom settles (at most 16 MP, at most 3× density).
- **Layout**: one column, as the app's and as every screen of the web app: the screen's `.page`
  (16 px at the sides, content at most 560 px wide, centred), the blocks 16 px apart, 12 px above the
  first, so at 320 px the page is at most 288 px wide. There is no two-column layout on wide screens
  (an earlier version had one; the brief and the app have none). The page is at most
  `min(440, max(240, window height − 180))` px tall at every width, as the app's; on a computer the
  zoom is there to look closer. The chosen box's controls open under the page when a box is chosen and
  close (keeping what they showed while they go, and answering presses until they are gone) when none
  is, as in the app.
- **Sections** (`fold.js`): what comes and goes is a fold, hidden and `inert` while closed (out of
  the page, the tab order and a screen reader's reach), carrying the 16 px gap above it so that the
  gap opens and closes with it. Opening: the bar shown while a PDF is added (`.redact-opening-fold`,
  16 px above the rest), the notice of unread pages (`.redact-unread-fold`) and the chosen box's
  controls (`.redact-controls`) enter and leave as a section (height on the ui spring, 240 ms; in
  over 120 ms, out on the spring). **Remove all** (`.redact-remove-fold`) is the one exception: the
  short tween (a fade and a change of height in 150 ms), as the brief says. Reduced motion: no
  animation.
- **Every button acts on the boxes as they are when pressed**, as the app's view model: two quick
  presses of Delete box delete one box; Delete box and a move together delete only the chosen box;
  two quick presses of Move right move it two steps (RedactQuickTapsDeviceTest).
- **Find text** boxes every match (`findText` + `addFound`): "Found 3 matches and boxed them…", "Nothing
  found…", "Too many matches…"; boxes already there aren't added twice; the first page with matches
  shows unless the page showing has some; the query is kept (as typed) for the redaction, until
  Remove all or the PDF goes. On a touch screen the keyboard is put away first. The pages with text
  Find text couldn't read (`findText`'s `unread`) are named under the field, as in the app
  (`.redact-unread`, `role="status"`): an 18 px info glyph in the error colour, 8 px, then the words
  in bodySmall in the secondary text colour, 8 px in from the screen's margin and 16 px under Find
  text. `redact_find_unread` with the engine's `pageList`, or `redact_find_unread_all` when it is
  every page. It opens as a section once its words are set (so the status is said), is kept for the
  PDF, each search adding its pages; it goes with the PDF, not with Remove all.
- **Redact PDF** runs `redactPdf` with the boxes on the PDF's pages, what was searched, and the name
  typed, in the kit's progress dialog (with Cancel). The dialog has gone before anything else shows
  (while it is up the rest of the screen is inert): a failure's snackbar is then heard by screen
  readers, and the result's heading takes the focus. The result is a step of the screen
  (`ctx.pushStep('result')`): the kit's result screen, with "The new PDF has no password." when the
  PDF had one. Back to editing (or the browser's Back) returns to the boxes, putting the result away
  as the app does; Start over (asking while unsaved) goes back to Choose PDF. A reload on the result
  step takes the step back (the result is gone).
- **Hide more** (the app's `RedactSwitch` rows and `PdfToolsViewModel.redactWholeLines` /
  `redactEveryPage`): each switch is the kit's `switchRow` (`role="switch"`, named by its words
  through `aria-labelledby`, described by its hint through `aria-describedby`, the whole row to
  press, Space or Enter on the focused switch), off to begin with. The rows are padded as the app's
  `RedactSwitch`: 16 px at the sides and 12 px above and below (the kit's row has 8 px and a 56 px
  floor), never under 48 px; the focus ring stays on the row (`::after`).
  - **Black out the whole line** (`redact_whole_lines`, hint `redact_whole_lines_hint`; Android
    4.2.0's rule): the preview's dark of every box (each box of the page, the one being dragged,
    the one being drawn) goes along the whole lines it lies on, from edge to edge of the page: left
    to right for a box on a line across or on no line running down, top to bottom for a box on a
    line that runs down the page (drawn by hand or by Find text), and both bands for a box on lines
    running both ways (`.redact-band`, placed by the engine's `wholeLines`, under the boxes; the
    second band of a box leaves out where it crosses the first with a `clip-path`, so the two are
    dark once there, as the app's path union; the box itself is then see-through, `.is-whole`), as
    the app's `drawBox`. The box's outline, frame and handle stay where it was drawn, which is what
    is moved and sized. The boxes themselves stay as drawn (no direction is added to a box drawn by
    hand): turning the switch off shows them so again. Only when Redact PDF is pressed are they
    handed to the engine along their whole lines (`saved`, the same function), as the app's
    `runRedact` does.
  - **The lines of the pages** (the app's `redactLines` and `readRedactLines`): while the switch is
    on, the lines of text of each page with a box (but the smallest marks) are read once for the
    PDF, with the engine's `readPageLines` on the preview's pdf.js document (the view Find text
    reads, with its password), one page at a time, the page showing first, the browser getting its
    turn between pages; the preview is drawn again as each page arrives. Until a page's lines are
    known its boxes show across (or down for Find text's box down the page), as in 4.1.0. Nothing is
    read while the switch is off, and the reading stops when it is turned off or the boxes go; what
    was read stays (turned on again, or Redact PDF pressed again, nothing is read again). A page
    whose lines can't be read has none to go by (`PageLines.PLAIN`): its boxes go across. They go
    with the PDF: another PDF, the PDF removed, Start over, the tool left. **Find text and Redact
    PDF wait** while the lines of a page with a box are wanted and not read, as the app's `finding`
    (its search, or lines wanted): the Find button and Redact PDF are off, and Find text's bar
    (indeterminate) takes the place of its hint; there is no Stop then (only a search can be
    stopped; turning the switch off stops the reading). Redact PDF also checks again when pressed
    (`unreadPages` empty, the app's "never on a guess"), so what is saved is what the preview shows.
  - **Save every page as a picture** (`redact_every_page`, hint `redact_every_page_hint`): the
    engine's `everyPage`, every page saved as a picture at 200 dpi.
  - Both are read when Redact PDF is pressed, not as the screen last showed them. Like the boxes,
    they belong to the PDF (the app's `clearRedaction`): off again whenever Redact PDF starts for
    another PDF (another PDF chosen, the PDF removed, Start over, the tool left); for the same PDF
    they stay as set (back from the result to the boxes). A reload loses the PDF and them with it.
- Once the PDF is made, when the engine counted a font that still tells something of the pages with
  boxes (`fontsTelling` above 0, as the app counts them since 4.2.0: a font it couldn't number again
  beyond doubt, such as a Type 1 font whose map lists its letters by first use, or a font, numbered
  again or not, whose staying pages show a letter only inside text that stands for other text, in a
  form or in the look of a comment or field, or whose box is the box of a letter only a redacted
  page showed; not LibreOffice's letter, nor LibreOffice's or cairo's Type 1, CFF, Type 3 emoji and
  form-listed fonts of the shapes the engine numbers again, see redact.md), the result carries
  `redact_font_order`, which names the three things a font can still tell (the order in which the
  document first used its letters, the text a letter copies out as, the size of its largest
  letter), as a lasting warning (`showResult`'s `warning`: a sheet under the file, above the
  watermark card and everything that saves or shares), read out once by the sheet itself as the
  result first shows. It stays as long as that result shows (saving, marking and Open leave it) and
  goes with it: Back to the boxes, Start over.
- **The redo** (the app's `redoRedactAsPictures`): the warning's button, `redact_redo_pictures`,
  offered when that run didn't already make every page a picture. The screen keeps the run in
  memory alone (`lastRun`: `{ boxes, searched, name, everyPage }`, the boxes as saved, so along
  whole lines where that was on; the PDF itself is the source still open), and nothing of it is
  stored. The button makes the same redaction with `everyPage`, in the same progress dialog, the
  button off meanwhile. Failed (the usual snackbar) or cancelled, the first result stays as it
  was, warning and button with it; Back pressed during it stops it and goes to the boxes, as from
  any result. Once the new PDF is made, the first result screen's `forget()` is awaited (every
  object URL revoked, its Recent files entries and their copies removed, its bytes emptied; see
  kit.md) before the new result is shown, in the same history step, so Back doesn't bring the first
  one back. After a redo that worked, Save every page as a picture reads on back at the
  editor, as in the app; after one that failed or was cancelled it is as the person set it. A name changed to
  `Redacted_PDF.pdf` stays so, its note on the new result, not read out again. Copies already
  downloaded, saved or shared can't be taken back, as the warning says.
  - `forget()` rejects when an entry wouldn't leave Recent files (storage failing). The new result
    shows all the same, with a lasting warning of its own, `web_redact_redo_left` (no button):
    open Recent files and remove the first version there.
  - Cancelling "Adding the Usugami watermark…" on the new result goes back to the boxes, as after
    any run: the first result has gone by then.
- When the PDF's own name holds what Find text looked for (`Smith_Jane_report.pdf`, searched for
  "Smith": the engine's `nameHolds`) and the file name is still the one suggested, the PDF is named
  `Redacted_PDF.pdf` instead (the engine's `nameChanged`, the app's `runRedact`), and the result
  says `redact_name_changed` ("…is named Redacted_PDF.") in a note under the result, which the
  screen reads out once as the result first shows (`announce`, polite). A name typed by hand is used as it is. The app says
  it in a message as Redact PDF starts; here the progress dialog would cover a snackbar.
- `hasUnsavedWork()` is true while there are boxes, or while the result showing isn't saved.

## Handle

`mount(ctx)` returns `{ unmount(), hasUnsavedWork(), onStep(step), redact }`. `redact` is for tests
and checking from the console (`(await import('./js/core/router.js')).currentHandle().redact`):

| Member | What it does |
| --- | --- |
| `state()` | A copy of `{ boxes, page, selected, searched, unread, wholeLines, everyPage, lines, readingLines, finding, processing, fileName, pageCount }` (boxes as the engine's `{ page, left, top, right, bottom }`, as drawn, with `down: true` on a box Find text put on writing that runs down the page; `unread`: the pages Find text couldn't read all of; `wholeLines` and `everyPage`: the two switches of Hide more; `lines`: the pages whose lines have been read for Black out the whole line, in order; `readingLines`: whether the lines of a page with a box are wanted and not read yet, Find text and Redact PDF waiting; `finding`: a search under way). |
| `addBox(box)` | As the app's `addRedactBox`: clamped, chosen; `false` and "Usugami keeps up to 2000 boxes." past `MAX_BOXES`. |
| `showPage(i)` | Shows page `i` (cut to the PDF), letting the chosen box go. |
| `selectBox(i)` | Chooses box `i` (−1: none). |
| `clearBoxes()` | Removes every box and what was searched (as Remove all once confirmed). |
| `ready()` | Whether the page showing has been drawn (boxes can be drawn and added). |
| `result()` | The OutputFile of the result showing, or null. |
| `lastRun()` | A copy of what the result showing was made from, `{ boxes, searched, name, everyPage }`, or null. |
| `linesRead()` | How many pages' lines have been read for this PDF (each page is read once; 0 for a new PDF). |
| `savedBoxes()` | The boxes Redact PDF last handed to the engine (with Black out the whole line, the bands), or null: to compare with the preview's bands. |
| `zoom()`, `setZoom(z)` | The page's zoom (1 = fitting). |

```js
const r = (await import('./js/core/router.js')).currentHandle().redact;
r.addBox({ page: 0, left: 0.15, top: 0.84, right: 0.55, bottom: 0.92 });
r.state().boxes.length; // 1
```

## Internal modules

`createEditor({ engine, state, onSelect, onAdd, onChange, onKeyStep, onKeyDelete, onPage, onReady, describedBy })`
→ `{ el, zoomBar, setPdf(pdf), showPage(i), update(), relayout(), isReady(), frame(), focusBox(i), focusFallback(), hasFocus(), zoom(), setZoom(z), destroy() }`.
It keeps no boxes: it reads `state()` (`{ boxes, page, selected, wholeLines, lines }`, `lines` the Map of the
pages' PageLines read so far) and reports what was done.

`pageStrip({ source, count, selected, labelledBy, markedId, onSelect })` → element with
`setSelected(i, { scroll })`, `setMarked(Set)`, `destroy()`. Each page is a radio tile 72 px wide (the
kit's `.ui-page`, so its press tint and focus ring): the page as paper, its number, and a 6 px
primary dot after the number when the page has boxes (named "Has boxes" through `aria-describedby`;
`markedId` is a `hidden` element, which still describes the pages that name it and isn't read on its
own after the strip; the dot is `CanvasText` in forced colours, where a token's colour would turn into
the tile's own and show nothing).
Pictures are drawn only near the pages in view and let go once far away. It loads `strip.css`
itself (`stripStyles()`, also exported: await it where the first paint must have the styles).

`fold(content, { cls, short, open })` → the element, with `setOpen(open, { animate })`, `isOpen`
and `inner`.

## Strings (`locales/en/redact.js`)

From strings.xml: `pdf_redact_action redact_note redact_find redact_find_hint redact_find_action
redact_find_none redact_find_too_many redact_too_many redact_find_failed redact_find_unread
redact_find_unread_all redact_found redact_page
redact_page_marked redact_mark redact_mark_hint redact_page_failed redact_preview_description
redact_box_chosen redact_add_box redact_remove_all redact_remove_all_title redact_remove_all_body
redact_move_left redact_move_up redact_move_down redact_move_right redact_width redact_height
redact_narrower redact_wider redact_shorter redact_taller redact_delete_box redact_next_box
redact_more redact_whole_lines redact_whole_lines_hint redact_every_page redact_every_page_hint
redact_font_order redact_redo_pictures redact_name_changed`.
Web only: `web_redact_redo_left` (above), `web_redact_box` ("Box {1} of {2}"), `web_redact_keys_hint`, `web_redact_zoom`,
`web_redact_zoom_in`, `web_redact_zoom_out`, `web_redact_zoom_fit` (the zoom level is a percentage in
the language's own format, from `formatNumber`).
Also used from common.js and kit.js: `tool_redact pick_pdf remove_file result_details page_count
tool_discard_title discard keep cancel pdf_working pdf_process_failed pdf_import_failed
web_tool_load_failed file_name pdf_page_number`.

## Errors shown

The screen throws nothing. It shows, in snackbars: the engine's `UserError`s (`redact_find_failed`
"Couldn't search this PDF.", `redact_page_failed` "This page can't be shown, so it can't be
redacted.", `pdf_import_failed`), `pdf_process_failed` for anything else while redacting, the kit's
`openPdf` errors, `redact_find_none`, `redact_find_too_many`, `redact_too_many`, and `redact_found`.
A page the browser can't draw says `redact_page_failed` on the page itself, and Add box is off there.

## Differences from the app

- The app draws the preview with Android's renderer from a copy with annotations flattened; here
  pdf.js draws it (`renderPreview`), exactly as the engine draws the redacted picture.
- Boxes, the page and the chosen box don't survive a reload (the PDF itself doesn't either); leaving
  or reloading with boxes asks first.
- Added on the web: the keyboard (box buttons, arrows, Delete, Page Up/Down), zoom (buttons, Ctrl and
  the wheel, two fingers), and drop or paste of a PDF.
- The app's "Choose next box" screen-reader action is also there (`.redact-next`), as a hidden
  button, beside the boxes being buttons Tab reaches.
- Find text and Redact show how far they have got (the app's bars run without end), and a search
  can be stopped (Cancel in place of the search button; the app has no way to stop one).
- The app's Find text field corrects nothing (`autoCorrectEnabled = false`) and asks the keyboard not
  to learn the words typed into it (`IME_FLAG_NO_PERSONALIZED_LEARNING`, 4.1.0). The first is done
  here too: the field has `spellcheck=false`, `autocorrect="off"` and `autocapitalize="off"`, so the
  browser checks no spelling (Chrome's enhanced spell check would send the words to a spelling
  service) and suggests nothing, and `autocomplete="off"`, so it keeps no list of what was typed. The
  second a web page cannot ask of the phone's keyboard (Chrome asks it only in an incognito tab): the
  keyboard's own learning is as the user has set it. The reader's search field is set the same way.

## Tests

`node tests/redact-ui.test.mjs` (`--quick`: Chromium only, no screenshots): the strings against
strings.xml; the screen before and after choosing a PDF; Hide more (the switches named and
described by their hints, off, 48 px; Black out the whole line by Space: the preview's dark from
edge to edge while the box stays as drawn, the saved line black at both edges, every page a
picture; both kept back from the result, off for the next PDF chosen and after Start over); Black
out the whole line from the page's lines (a box drawn by hand over a column written down the page
saved top to bottom, Redact pressed as the switch goes on doing nothing, Find text and Redact PDF
off with Find text's bar showing until the lines are read, a box over the
column where a line crosses it saved as both bands, the preview's bands the same as those saved,
the page read once whatever is pressed, nothing read while the switch is off, none for the next
PDF); the
font-order warning once the PDF is made (a Type 1 font whose map lists its letters by first use, at
320 x 568: under the PDF with every button below it, filled by its own live region, no snackbar),
none with every page a picture, none for LibreOffice's letter, which is numbered again; the redo (by
keyboard, forgotten before the new result shows: no fonts, no Recent entry, no link or bytes of the
first, Back and Forward; failed, cancelled, Back during it; an entry that won't go; storage
untouched; French and Arabic at 320 px); nothing left after Start over; a PDF named after the name Find text looked for saved as
`Redacted_PDF.pdf` with its note read out, and a name typed by hand kept, without one; drawing by touch (real touch events), slips,
taps, reach and Add box; drawing with the mouse on turned and cropped pages, moving and resizing by
dragging, stopping at the edge; the box buttons and the keyboard; the app's quick-tap cases (and a
real double tap and double click on Delete box); Find text (capitals, accents, repeats, another page,
nothing found, Remove all, 2000 boxes); the notice naming the pages Find text couldn't read, and its
look (glyph, gap, inset, type); Remove all (only with boxes, the error colour, the short tween, at
the end of Add box's row, the focus on Add box afterwards) and the strip's dot (6 px, primary, on
the right page only, "Has boxes", and the dot in forced colours); "Has boxes" as the browser's
accessibility tree has it (the description of the pages with boxes, no text of its own); Choose next
box; the page's height at 1366 x 800, 500 and 300 and the zoom bar and key hints from 840 px (not
at 839); the chosen box's frame and handle (the page's ink, dashes, sizes) in both themes; the
spaces (8 px extra above Page and Mark what to hide, the strip 16 px under Page, Delete box 8 px
under its sheet, the moves 4 px in), the chosen page lilac, Remove all's dialog button destructive;
the opening bar's 16 px (a PDF waiting for its password) and its leaving; the strip's edge fade;
the moves at 206 px (they wrap inside their sheet); `strip.css` loaded with the tool and a PDF of one
page without a strip; redacting and checking the PDF (pdf.js text, pixels under
and beside the boxes, rotation and crop kept, the untouched page's text); the result step, Back,
Start over, leaving and removing; damaged and dropped files and a password-protected PDF; leaving
while its password is asked for (the dialog closes) and a reload on the result step; zoom
(buttons, Ctrl+wheel, keys, two fingers); a 60-page PDF's lazy strip; 320 px (a 288 px page, Add box
and Remove all in one row inside the margins, 72 px tiles); a run in Firefox
(dropping the PDF) and WebKit; screenshots in `tests/output/redact-ui-*.png`.
