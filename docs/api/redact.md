# Redact PDF engine (`site/app/js/engine/redact.js`)

The engine behind Redact PDF, ported from the app's `data/Redaction.kt` (Redactor), `core/Redaction.kt`
(boxes, PageText), `core/Areas.kt`, `data/XObjectCleanup.kt` and the redact parts of
`ui/PdfToolsViewModel.kt`. No UI: the screen (`js/tools/redact/`) is built on it.

- **Find text** boxes a word or phrase on every page: capitals and accents don't matter, every gap
  between words or lines is one space (a phrase is found across a line break), letter-spaced words
  (`J A N E  D O E`) and words broken after a hyphen at a line's end are found, typographic quotes,
  dashes and ligatures match what a keyboard types, right-to-left text drawn left to right is read
  in reading order. Chinese, Japanese and Korean are found as they are written (the app's core
  PageText): a word wrapped onto the next line at any character, a name with or without its space,
  writing down the page, full-width letters by plain ones. Text on a line that isn't level (a scan
  lying askew made searchable, a watermark written across the page) is read along its own line,
  and a match on it gets a box for each few of its letters: a box closes once it would grow thicker
  than 1.5 times its tallest letter (the app's `boxesFor`), so the boxes follow the slant rather
  than one upright box blacking out everything around it. It
  reads the glyphs pdf.js draws, page content and annotation appearances (filled-in fields, stamps)
  alike, glyph by glyph, so boxes hug each line of a match. It also finds the query in what
  comments say (their text, author, subject), where links and buttons lead, and in form fields
  that hold it where no page shows it: those get a box so their page is redacted. The pages with
  text it couldn't read come with what it found (`unread`), for the screen to name.
- **Redact** replaces each page with boxes by a picture of itself at 200 dpi (at most 12 million
  pixels), drawn as viewers show it, with the boxes painted solid black. Pages without boxes stay
  exactly as they were, unless they keep, out of sight, part of what a box hides (they draw the same
  content stream, or an image or form a box covers part of, without showing that part): those become
  pictures too, without boxes. A page object the page tree lists twice (two pages on the screen)
  gets the boxes drawn on either. Images, forms, patterns and soft masks only pictured pages drew are
  emptied even where shared resources still list them, also when a page that stays paints with a
  pattern, sets a soft mask, writes in a Type 3 font or shows a comment whose resources are that
  shared list (as LibreOffice writes them): of a page that stays and is read with certainty, only
  what it names and draws counts (cleanup.js `keptUses`, the app's `d8c3e358`). What the pages
  that stay draw through that list (a Type 3 font's glyphs, a pattern's cell) is read once for all
  of them, not again for each page, and the browser gets its turn between pages, so a long
  LibreOffice PDF neither freezes the page nor holds off Cancel. And fonts forget
  what only those pages showed (see Fonts). Then the document details (Info, XMP),
  bookmarks, tags (structure tree), attached files, JavaScript (name tree and open action),
  application data (PieceInfo), article threads, the redacted pages' comments and form fields, named
  destinations to redacted pages, and what digital signatures say of their signers are removed.
  A comment or field that goes is emptied where it is, and a field is found from its widget up
  (not only through `/AcroForm /Fields`), so nothing on a page that stays keeps it in the file: a
  button that resets or hides the fields it lists, a sibling's `/Parent`, a widget on no page.
  What a broken PDF lists among a redacted page's annotations but is neither an annotation (a
  `/Subtype` the PDF format names) nor a form field (no `/Subtype` or `/S`, and one of `/T`, `/TU`,
  `/TM`, `/FT`, `/V`, `/DV`, `/RV`, `/Opt`, `/Parent`: a field above others may have no name of
  its own, only a tooltip, a default value or choices, and is emptied like any other) stays whole,
  such as the page tree, a font or the form, as does the page tree a
  broken widget names as its field, and a field a widget of a page that stays belongs to, also
  where the field doesn't list that widget. So the pages that stay keep their place, text and fields.
- **Save every page as a picture** (`everyPage`, the app's `Redactor.redact(everyPage = true)`):
  every page becomes a picture at the same 200 dpi, the pages without boxes too (without boxes on
  them), so nothing the PDF was made of stays: no font, text, link or form field of a page, no
  shared picture. The fonts the pages showed text with are emptied (see Fonts), also one the form
  still lists in `/AcroForm /DR` for a field no page shows. Off, nothing of this changes.
- **Black out the whole line** is the screen's: it hands `redactPdf` each box along its whole line
  (`acrossPage`, see Box helpers), as the app's view model does just before saving.

Everything runs in the page (main thread), yielding to the browser with core/dom.js's `yieldToUI()`
between pages and inside long encodes, so the screen paints and takes input; files are never
uploaded. pdf.js documents it opens are closed with `loadingTask.destroy()` (pdf.js 6's document has
no `destroy()`), and the pages it draws are cleaned up once drawn (`page.cleanup()`), so their
decoded images don't stay in memory.

**What is read.** As in the app, Find text and the pictures read what the screen's previews show
(PdfToolsEngine.previewView): pdf.js opens a PdfSource's `viewBytes` with its `viewPassword`, the PDF
without its password, Usugami's own mark and a damaged page tree (core/pdfdoc.js). The new PDF is
made from the PDF itself (`bytes`, `password`), read by pdf-lib with the mark taken off in memory
(pdf-common's `loadPdf`) and its page tree mended (cleanup.js `repairPageTree`, as the app's
PdfToolsEngine.inspect does when a PDF is opened). A plain FileItem has no view: it is read as it is,
or, when its page tree has to be mended or it carries the mark, from a copy without them made the
same way. So an old mark is neither found nor kept in the pictures (the result screen puts on the
mark the setting asks for), and a page tree that loops, miscounts, has a page without its type or a
lone page in its place is redacted like any other.

**Fonts** (`redact/fonts.js`, one call from `redactPdf`; Reorganize PDF, Merge PDF's page mode and
Split PDF call it too, see organize.md; the app does the same in `data/FontCleanup.kt`). A font a
redacted page shared with a page that stays would keep its `/ToUnicode` map, widths and glyphs for
the letters only the redacted page used, and LibreOffice, ReportLab and others number a font's
glyphs as the text first uses them, so that the map reads like the hidden text. Before the pages
become pictures, the fonts they show text with are found (page content, forms, patterns, Type 3
glyph drawings, annotation looks), and the codes the pages that stay show with them:

- a font no page that stays shows text with becomes a bare standard font where it is (its program,
  widths and map go with it);
- a font they do use loses the codes only the pages that go show (with `everyFont`, every code
  the pages that stay don't show): their entries in `/ToUnicode` (only the
  `bfchar` and `bfrange` sections are written again, the entries left as they were written; a
  map the cut would leave without any entry keeps one, the lowest code dropped given U+FFFD: pdf.js
  takes an empty map for none and reads the codes that stay through the encoding instead, and a
  space would be PDFBox's space) and in
  `/Widths`, or for a composite font with `Identity-H`/`-V` whose descendant font is its own, in
  `/W` (where its glyphs keep the numbers the font has as sold, as Word's do, /W named the letters
  through the font anyone can get) and in a `/CIDToGIDMap` stream, whose entries for those CIDs
  lead to glyph 0 (only with the font's own TrueType program, and where some CID still leads to a
  glyph: pdf.js reads a map that leads none anywhere as no map; `/CIDSet` stays). In a Type 1
  font the width pdf.js takes for its space stays (the first of codes 32, 0x2212, `1`, `i`, `I`
  whose width isn't 0, `Font._spaceWidth`): where it has no program, or can't read it, pdf.js
  draws a code the encoding gives no glyph name and whose width is 0 that wide. Widths stay
  whole where those left would all be one and
  weren't before (with `/MissingWidth`, or `/DW`, counted): pdf.js then takes the font for a
  fixed-pitch one, and draws one that isn't embedded so, as a part showing only digits would be.
  Their glyph names in `/Encoding /Differences` become `/.notdef` (each code stays listed: pdf.js
  reads a font whose list is empty, and has no `/BaseEncoding`, as one without an encoding), but
  for a font one of the standard 14's names names (or a name PDFBox takes for one, such as
  `Arial`), embedded or not, and a font without a descriptor: PDFBox reads those by the names the
  list gives (whether it is the standard font, else each glyph is stretched to `/Widths`; whether
  it is symbolic), so their list stays whole. And
  their glyphs are blanked where a code leads to its
  glyph beyond doubt: a composite font with `Identity-H`/`-V` and TrueType outlines (`CIDFontType2`,
  `/CIDToGIDMap` `Identity` or a stream; the program's own `cmap` and `post` tables lose the blanked
  glyphs' characters and names too), a one-byte TrueType font that is symbolic, has no `/Encoding`
  and whose program has a single (1, 0) `cmap` table (as LibreOffice and ReportLab make them), and
  a Type 3 font whose `/Differences` name every code that stays. The TrueType program is written
  again with the same tables, `glyf` and `loca` anew, checksums set;
- every other kind keeps its program byte for byte (Type 1, CFF/`FontFile3`, TrueType fonts with a
  named or Unicode encoding): only its map, widths and differences are cut. A composite font's
  `/W2` (vertical metrics) and the widths in a program's `hmtx` are left.
- the codes that give a font's space are never forgotten, even where only the pages that go show
  one: viewers and text extraction size the gaps between words by the space's width. They are the
  codes the map gives a space, those `/Differences` names `space`, and those PDFBox (the app's
  reader) takes the space's width from (code 32 where the map gives none, and its glyph). Code 32
  kept only for PDFBox keeps its width and its glyph, but its letter in the map goes as any
  other's (no reader takes the space from it there): in a subset font, whose codes number the
  letters as the text first uses them, it is often a letter only the pages that go showed. Where
  PDFBox may size a space by the average of the font's widths instead (no width for the space,
  as in a Type 3 font without one or TeX's bitmap fonts), the widths stay whole where cutting
  them would change that average; where the map isn't understood, they stay whole.

A page that stays must look and copy out exactly as before, so anything not fully understood leaves
fonts whole: an operator with operands the PDF format doesn't give it, a resource name that leads
nowhere, text shown in a pattern's or soft mask's own drawing without a font set there, a CMap
other than `Identity`, a map with `usecmap`, a range that counts past its last byte or a string of
an odd number of digits (pdf.js drops the last one where the format adds a 0), a descriptor
or program two fonts share, a font in the form's `/DR` or a field's, or in the own list of a look
of a field or of a comment with `/DA`, with `/Type /Font` or without (viewers draw a field's text
again with those when a value is typed in or the form has `/NeedAppearances`, and pdf.js and
pdf-lib take the look's; PDFBox and pdf.js need no `/Type`). If a
page that stays and can reach one of the fonts can't be read, no font is touched. The form's
own list (`/AcroForm /DR`) counts only while a page stays: when every page becomes a picture
(`everyPage`, or a box on every page), a font of it the pages showed text with is emptied like any
other (the app's FontCleanup builds that list from the pages that stay). Whether a page
can reach a font is found by following every entry of its resources and its annotations, those
named `/P` and `/Parent` too: in a list of resources they are names a PDF's maker chose (a font
or a picture named `/P`), not links up to a page, and `content.js`'s `collect` follows them there
for the same reason, as it reads each state of an annotation's look by itself. It costs the
reading of each such page's content: about a millisecond a page of text (a 300-page PDF went from
0.4 to 0.65 s for one box). The pages that stay are read only until they have shown every code
the pages that go show; when they have, no font changes. Redact reads them all (`telling`):

**The order of a font's codes** (`fontTells`: the app's `FontCleanup.tells`, `shownFirstThere` and
`mayTellUnseen`, as it counts while numbering fonts again). LibreOffice, cairo and others number a
font's letters in the order the document first shows them (1 for the first letter of page 1, 2 for
the next new one…), and cairo lists the entries of a font's /ToUnicode map, and a TrueType font's
glyphs, in that order. A code a page that stays shows too keeps its number, so a low number on a
later page still says an earlier page showed that letter first. A font counts as telling when a
page that goes was the first to show one of its codes (or what those pages show isn't known), and:
- the codes the pages show count up from 0 or 1 with none left out, 3 or more, in whatever order
  they are shown (cairo writes a group's text after the page's); or
- the codes, each the first time shown, in the pages' order (the pages that go and those that stay
  together), rise all the way when numbered by the code itself, by the place of its entry in the
  /ToUnicode map as written (`mapLetters`, the app's `FontForgetting.letters`), or, in a TrueType
  font that names its letters by its encoding (`namedTrueType`, the app's `FontRenumbering.named`),
  by the glyph it leads to (PDFBox's `codeToGID`: the program's Unicode table, then its (1, 0) table;
  the post table's names aren't read here): over at least 8 of them, or over 3 counting up one by
  one from 0 or 1; or
- it is such a TrueType font whose map lists no code the pages don't show (or what they show isn't
  known), or a Type 1 font naming its encoding whose map is out of the order of its codes
  (`mayTellUnseen`: cairo's map, listing a group's letters after the page's, which the reading meets
  where the group is drawn).

A font that can't be read for that counts by `tellsOrder` alone (the codes rising, a code a page that
goes showed first kept). Redact counts such fonts (`fontsTelling`) and the screen says
`redact_font_order` once the PDF is made. Nothing here numbers them again: the app's
`FontRenumbering` does where that is certain, and then counts only those it couldn't; here every
font the app would count before numbering is counted, so the web says so for PDFs the app quietly
fixes (LibreOffice's, cairo's composite and named TrueType fonts), and for the same ones the app
can't fix (Type 1, CFF and Type 3 fonts, and any other shape). A page that stays and can't be read
counts as showing every code of the fonts it can reach, once all are read; what was read of them
still counts, as in the app.

`await forgetFonts(reader, nodes, going, tick, { everyFont, cache, telling })` → the number of fonts
that tell the order with `telling` (Redact), else 0: `reader` a `ContentReader`
of the document, `nodes` the page dictionaries, `going` the places in `nodes` of the pages that go
(the redacted pages that become pictures, the pages Reorganize and Merge leave out), `tick` an
async function awaited before each page is read and each font is cut, which throws when the work
is cancelled and lets the screen in now and then (cleanup.js's `ticker(signal)`, which Redact,
Split, Reorganize and Merge pass): a 2000-page PDF whose page left out has a letter no other page
has kept the screen still for 0.3 s (Reorganize) to 0.6 s (Merge), and Cancel unheard, before it
did. Call it while those pages still have their content, resources and
annotations. It changes only the fonts' dictionaries, putting new streams, arrays and dictionaries
in them: no stream's data is written into. With `everyFont`, every font the pages that stay can
reach counts as if a page that went had shown each of its codes, so they keep only what those
pages show: for a part of a split, whose fonts came whole and none of whose pages goes. `cache`
(a `FontCache`) is shared by the parts of one split (see organize.md).

## Boxes and coordinates

A **box** is `{ page, left, top, right, bottom }`: fractions (0–1) of the page **as shown** (its crop
box turned by its /Rotate), measured from its top-left corner, as on a screen. This is the app's
`RedactBox`; draw a box over a preview at `left × previewWidth`, `top × previewHeight`. A box Find
text put over a line that runs down the page as shown (writing in columns, or a page turned on its
side) also has `down: true` (the app's `RedactBox.down`): along its whole line it goes from the top
edge to the bottom one (`acrossPage`). `moved`, `resized`, `withCorner`, `clamp` and `pack` keep it;
a box that isn't one has no `down` at all.

A **rect** is `{ x, y, width, height }` in the page's own, unturned coordinates (PDF user space,
points, y up; `(x, y)` is the lower-left corner).

A **frame** is `{ left, bottom, width, height, rotation, shownWidth, shownHeight }`: the page's crop
box (cut to its media box) and turn, as pdf.js reads them. `boxToRect` and `rectToBox` turn one into
the other with it.

## Engine functions

### `findText(input, query, hooks?) → Promise<Found[]>`

- `input`: `{ name?, bytes: Uint8Array, password?, viewBytes?, viewPassword? }` (a FileItem with a
  password, or a PdfSource: pdf.js then reads its `viewBytes`, see What is read).
- `query`: what to find; blank (after trimming) gives `[]`.
- `hooks`: `{ onProgress?(done, total), signal?: AbortSignal }` (one step per page).
- Returns `Found[]`, one entry **per line of each match** (on a line that isn't level, per few of
  its letters), in page order: `{ pageIndex, rect, box, match }` — `match` numbers the matches (a
  match broken over two lines, or boxed in pieces along a slant, is several entries with the same
  `match`).
- The array also has `unread`: the zero-based indices, in order, of the pages with text it couldn't
  read (the app's `TextSearch.unread`): a glyph that reads as nothing, as U+FFFD or as a control
  code, which is what pdf.js gives where a font doesn't say which letter a glyph stands for, or a
  page pdf.js can't read at all. The screen names them (`redact_find_unread`, with `pageList`).
- Throws `PasswordError` (`wrong` true when a password was given), `UserError('redact_find_failed')`,
  `CancelledError`.

```js
const found = await findText(source, 'Jane Doe', { signal, onProgress });
// [{ pageIndex: 0, rect: { x: 69.3, y: 633.1, width: 31.1, height: 23.7 },
//    box: { page: 0, left: 0.116, top: 0.22, right: 0.169, bottom: 0.248 }, match: 0 }, ...]
```

### `addFound(existing, found) → { boxes, added, matches, pages, tooMany }`

The view model's merging of a search into the boxes already drawn: boxes already there (`same`) aren't
added again. `existing` are boxes; `found` is what `findText` returned. `matches` is the number of
matches for `redact_found`; `pages` the page indices with matches (show the first unless the current
page has some); `tooMany` when more than `MAX_BOXES` (2000) would be kept (then `boxes` is `existing`).

```js
const r = addFound(boxes, found);
if (!found.length) snackbar(t('redact_find_none'));
else if (r.tooMany) snackbar(t('redact_find_too_many', MAX_BOXES));
else { boxes = r.boxes; searched.push(query); snackbar(tp('redact_found', r.matches, r.matches)); }
```

### `redactPdf(input, boxesByPage, hooks?) → Promise<OutputFile>`

- `boxesByPage`, any of:
  - a `Map` or object from page index (zero-based) to a list of rects (`{ x, y, width, height }`, user
    space) or boxes (`{ left, top, right, bottom }`, fractions as shown);
  - a list of `findText` entries (`{ pageIndex, rect }`), of `{ pageIndex, box }`, or of boxes with a
    `page`;
  - `{ boxes, searched, name, everyPage }` with `boxes` one of the above.
  The boxes are blacked out as given: for Black out the whole line, give them through `acrossPage`.
- `hooks`: `{ onProgress?(done, total), signal?, searched?: string[], name?: string, everyPage?: boolean }`.
  - `searched`: what Find text looked for in this PDF (as typed, every query kept since the boxes were
    cleared). Form fields that hold it and that no page that stays shows are removed too.
  - `name`: the file name typed (without `.pdf`); default `redactedName(input.name)`
    (`Report.pdf` → `Report_redacted`). It is made safe as the app does (`Redacted` when blank).
  - `everyPage`: Save every page as a picture (see above); `true` only, anything else is off.
- Boxes are cut to their page and made at least `MIN_SIZE`; boxes on pages past the end are ignored.
  At least one box must remain, else it throws a `RangeError` (the screen's button is off then).
- Returns `{ name: 'Report_redacted.pdf', bytes, type: 'application/pdf', pageCount, redactedPages,
  picturedPages, fontsTelling }`: `redactedPages` are the pages with boxes, `picturedPages` those plus
  the pages that became pictures because they kept hidden content out of sight (every page with
  `everyPage`), `fontsTelling` how many fonts still number their letters in the order the document
  first used them (see Fonts; 0 for most PDFs, and with `everyPage`): above 0, the screen says
  `redact_font_order`.
- Throws `PasswordError`, `UserError('pdf_import_failed')`, `UserError('redact_page_failed')`,
  `CancelledError`. The result has no password (as in the app).

```js
const saved = wholeLines ? boxes.map(acrossPage) : boxes;
const out = await redactPdf(source, saved.map((b) => ({ pageIndex: b.page, box: b })),
  { signal, onProgress, searched, name: fileNameField.value, everyPage });
const fontNote = out.fontsTelling > 0 ? t('redact_font_order') : null;
showResult(root, { files: [out], notes: fontNote ? [fontNote] : null });
if (fontNote) announce(fontNote);
```

### `pageFrames(source) → Promise<Frame[]>`

Every page's frame. `source` is a pdf.js document (`await pdfSource.pdfjs()`) or an input (its view
is read, see What is read). A page pdf.js can't find throws `UserError('pdf_import_failed')`.

### `renderPreview(pdf, pageIndex, cssWidth, { signal?, pixelRatio? }) → Promise<HTMLCanvasElement>`

Draws a page of a pdf.js document exactly as the redacted picture will show it (annotations and
filled-in fields included, which a plain thumbnail may leave out), `cssWidth` CSS pixels wide, sharp
at the device's pixel ratio. The canvas has `canvas.frame` (the page's frame) and its CSS width set.
Boxes drawn over it cover exactly what they will hide. The page is cleaned up once drawn
(`page.cleanup()`, deferred by pdf.js while another drawing of it is under way), so pdf.js doesn't
keep its decoded images until the PDF is closed; drawing it again reads it again.

### `readPageTexts(input) → Promise<string[]>`

Each page's text as Find text reads it (folded: accents dropped, spaces single), from the input's
view. For checks and tests.

## Box helpers (the app's `core/Redaction.kt`)

All take and return boxes; none change their arguments.

| Function | What it does |
| --- | --- |
| `makeBox(page, left, top, right, bottom, down = false)` | A box (values kept as 32-bit floats, as in the app; `down: true` only when `down`) |
| `between(page, x0, y0, x1, y1)` | The box with those corners in either order, cut to the page (for drawing a box by dragging) |
| `clamp(box)` | At least `MIN_SIZE` wide and tall, moved as little as needed to be on the page |
| `moved(box, dx, dy)` | Moved, same size, stopping at the edges (arrow buttons: `±STEP`) |
| `resized(box, dw, dh)` | Wider/taller around its centre, at least `MIN_SIZE` (size buttons: `±STEP`) |
| `withCorner(box, right, bottom)` | Bottom-right corner dragged; top-left stays |
| `acrossPage(box)` | The box along its whole line, as thick as it was (Black out the whole line, the app's `Redaction.acrossPage`): from the left edge of the page as shown to the right one, or for a box `down` from the top edge to the bottom one; a box of the smallest size (at most `MIN_SIZE` × 1.01 both ways, Find text's mark at a comment, link or field) stays as it is. The one place the rule is written: the screen's preview and the boxes it saves take it from here |
| `defaultBox(page, shownWidth, shownHeight, offset)` | "Add box": 2 inches wide, a line tall, centred, lower for each box already on the page (`offset`) |
| `hit(boxes, page, x, y, reachX, reachY)` | Index of the box tapped (smallest wins), counting `reach` around each; −1 for none |
| `findBox(boxes, index, was)` | Where box `was` (at `index` when touched) is now; −1 once changed or deleted |
| `same(a, b)` | Same box give or take 1e-4 (a button stays enabled while `!same(step(box), box)`) |
| `pack(boxes)` / `unpack(numbers)` | Boxes as five numbers each, for keeping them in a setting (a box `down` keeps its page as −1 − page, as the app's) |
| `boxToRect(frame, box)` / `rectToBox(frame, page, rect)` | Box ↔ user-space rect |
| `pixelSize(shownWidth, shownHeight)` | `[w, h]` pixels a redacted page is drawn at (200 dpi, ≤ 12 MP) |
| `pixelBounds(box, w, h)` | `[left, top, right, bottom]` pixels a box blacks out (rounded outwards) |
| `PageFrame` | Class: `new PageFrame(left, bottom, width, height, rotation)`, `toShown(x, y)`, `toPage(x, y)`, `shownWidth`, `shownHeight`, `matrix` |
| `pageList(pages, most = 8)` | Zero-based pages as a notice lists them: `"3"`, `"2, 5-7"`, the first `most` and `"…"` |
| `redactedName(fileName)` | Default file name: `withSuffix(base, '_redacted', 'Usugami')` |
| `normalizeQuery(query)` | The query as compared (folded, trimmed, single spaces); blank means nothing to find |

Constants: `DPI` 200, `MAX_PIXELS` 12 000 000, `MIN_SIZE` 0.005, `STEP` 0.005, `MAX_BOXES` 2000,
`TEXT_MARGIN` 0.15.

The app's screen also drops a drawn box smaller than 6 dp either way (a slip), keeps the boxes, the
page and the chosen box across rotation, and clears them all when the PDF changes.

## Errors thrown (keys for the screen's strings file)

| Key | English (strings.xml / common.js) | When |
| --- | --- | --- |
| `redact_find_failed` | Couldn't search this PDF. | Find text can't read the PDF |
| `pdf_import_failed` | Couldn't open that PDF. It may be damaged or unsupported. (common.js) | Redact can't open the PDF, or it has no pages to speak of (no catalog, a page tree without `/Kids`), or pdf.js and pdf-lib find a different number of pages |
| `redact_page_failed` | This page can't be shown, so it can't be redacted. | A page with a box can't be drawn |

Also `PasswordError` (ask for the password: `wrong` says whether one was given), `CancelledError`
(ignore quietly) and `RangeError` (no box on any page: a programming error).

Strings the screen shows from these results (from strings.xml, for its namespace file):
`redact_found` (one: "Found {1} match and boxed it. Check it before saving.", other: "Found {1}
matches and boxed them. Check them before saving."), `redact_find_none` ("Nothing found. Text in scans
and pictures can't be searched: draw boxes over it instead."), `redact_find_too_many` ("Too many
matches: Usugami keeps up to {1} boxes. Try a longer phrase."), `redact_too_many` ("Usugami keeps up
to {1} boxes."), `redact_find_unread` (one: "Find text can't read some of the text on page {1}. Check
that page yourself and draw boxes where needed.", other: "Find text can't read some of the text on
pages {1}. Check those pages yourself and draw boxes where needed."; {1} is `pageList(unread)`) and
`redact_find_unread_all` ("Find text can't read some of the text in this PDF. Check every page
yourself and draw boxes where needed."), when every page is unread, and `redact_font_order` ("A font
in this PDF numbers its letters in the order the document first used them. That order is still in
the saved PDF and can tell some of the first letters of the pages you redacted. To rule that out,
redact the PDF again with "Save every page as a picture" turned on."), when `fontsTelling` is above 0.

## Helpers under `engine/redact/` (internal)

`boxes.js` (geometry), `page-text.js` (folding and matching), `bidi.js` (reading order),
`glyphs.js` (glyph positions from pdf.js's operator list; lines and words as PDFBox reads them;
its `readingLines` also gives the reader's text selection its lines),
`content.js` (content stream tokenizer, image/form placements, emptying unused XObjects),
`hidden.js` (pages keeping hidden content out of sight), `leaks.js` (comment search, leak removal),
`fonts.js` (what fonts must forget: reading which codes pages show, cutting `/ToUnicode`, blanking
glyphs), `picture.js` (rendering, black boxes, PNG-predictor deflate or JPEG, page replacement),
`names.js`, `objects.js` (pdf-lib helpers).

## Differences from the app

- Pages are drawn by pdf.js, not Android's renderer; annotations are drawn by pdf.js too (the app
  draws them into a copy first). A sticky note without an appearance stream gets no icon in the picture
  (Android/PDFBox draws a default one).
- Text positions come from pdf.js's glyphs (exact advances) rather than PDFBox's; line and word
  grouping follows PDFBox's rules (the average letter width starting again where the font or its
  size changes, as PDFTextStripper does). The bidirectional reordering has no explicit embeddings.
- A font's space width, which tells a word break from letter spacing, is the width of a space of
  that font once one has been drawn on the page, else a quarter of an em. PDFBox takes it from the
  font's own widths (0.278 em for Helvetica, 0.6 for Courier), which pdf.js only hands over with
  `fontExtraProperties`; where words are drawn without a space between them, a gap may then be read
  as a word break here that PDFBox reads as letter spacing.
- Standard 14 fonts without a font box use those fonts' published boxes (pdf.js keeps none). A
  font's box is its descriptor's `/FontBBox`, in thousandths of an em whatever the font program's
  own matrix (pdf.js 6 gives no ascent or descent): the app scales by the font's matrix, which
  for an OpenType font LibreOffice embeds as Type 1 (2048 units to the em) leaves the tops of the
  letters outside the box.
- A line's direction is taken to half a degree, not to the nearest quarter turn as PDFBox takes
  it, so a tilted line stays one line; a level or upright line is measured exactly as before.
- A space the next glyph is drawn right on top of is no space: Chromium writes a soft hyphen, a
  zero-width space or non-joiner and a word joiner so (the character is in an `/ActualText` span,
  which pdf.js doesn't hand over). The app reads it as a space.
- An accent merged into its letter stays in the letter's text when it counts in a search (Thai
  and Indic vowel signs and tone marks), as PDFBox's `mergeDiacritic` keeps it; a mark that takes
  no room and is set at its letter's end (or a little past it) is merged too, where PDFBox leaves
  it to chance. Hebrew points and Arabic vowel marks merged into a letter are left out (the app
  keeps them), so the word typed without them is found; typed with them it isn't.
- Vertical writing needs no joining of letters here (the app's `carriesOn` and
  `Redaction.follows`): pdf.js gives a vertical font's glyphs their direction, so a column is a
  line already. Letters set one by one down the page with a horizontal font (Chromium's vertical
  text) are found through the breaks beside Chinese and Japanese characters.
- `unread` has the pages with a glyph that reads as nothing, as U+FFFD or as a control code, and
  those pdf.js can't read. The app also knows a composite font without a list of its letters;
  pdf.js reads such glyphs as other letters without saying so, and those pages aren't named.
- The comments and fields that go are emptied in place and a field is found from its removed
  widget up; the app prunes through `/AcroForm /Fields` and cuts `/IRT`, `/Parent` and `/Popup`.
- Fonts forget what only redacted pages showed (see Fonts), as the app's FontCleanup (ported from
  here) does; the app also numbers again a font that numbers its letters by first use, where that is
  certain (FontRenumbering), and tells only of those it couldn't. Here none is numbered again, and
  every font the app finds telling (its `tells` and `mayTellUnseen`) is told (`fontsTelling`): the
  web says so also for the PDFs the app quietly fixes. It can stay silent where the app warns in one
  narrow case: a named TrueType font's glyph order is found from its character tables only (not
  from its post table's glyph names, which PDFBox reads last), so a font whose codes lead to their
  glyphs only through that table, with no usable character table and no map in the order of first
  use, isn't counted; its map's order and `mayTellUnseen` still count it as the app does.
- The saved PDF has an Info dictionary with only `Producer: Usugami` (pdf-common's `savePdf` sets
  it); the app removes Info entirely. Nothing of the original Info stays.
- A page with an unreadable content stream that shares resources with a redacted page keeps those
  resources (it might draw them), exactly as in the app.
