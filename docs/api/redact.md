# Redact PDF engine (`site/app/js/engine/redact.js`)

The engine behind Redact PDF, ported from the app's `data/Redaction.kt` (Redactor), `core/Redaction.kt`
(boxes, PageText), `core/Areas.kt`, `data/XObjectCleanup.kt` and the redact parts of
`ui/PdfToolsViewModel.kt`, as of the app's 4.0.0. No UI: the screen (`js/tools/redact/`) is built on it.

- **Find text** boxes a word or phrase on every page: capitals and accents don't matter, every gap
  between words or lines is one space (a phrase is found across a line break), letter-spaced words
  (`J A N E  D O E`) and words broken after a hyphen at a line's end are found, typographic quotes,
  dashes and ligatures match what a keyboard types, right-to-left text drawn left to right is read
  in reading order. It reads the glyphs pdf.js draws, page content and annotation appearances
  (filled-in fields, stamps) alike, glyph by glyph, so boxes hug each line of a match. It also finds
  the query in what comments say (their text, author, subject), where links and buttons lead, and in
  form fields that hold it where no page shows it: those get a box so their page is redacted.
- **Chinese, Japanese and Korean** are matched as they are written (the app's 2.0 and later):
  - Chinese and Japanese have no spaces between words and break a line at any character, so a match
    crosses any break beside one of their characters (Han, kana, bopomofo and their punctuation, such
    as 、。「」・ー): `東京都` is found with `東京` at the end of one line and `都` on the next, and
    `山田太郎` finds `山田　太郎` (an ideographic space), typed with or without the space.
  - Korean has spaces between words but breaks a line inside a word: a match crosses a line break
    between two Korean letters (`서울` / `시` is found by `서울시`), not a space (`홍길 동` is found by
    `홍길 동` only).
  - Full-width and half-width forms are the ordinary letters (`ＡＢＣ` is found by `abc`, `ｶﾞ` by `ガ`
    and the other way round), as Unicode's compatibility decomposition (NFKD) makes them.
  - Writing down the page (a vertical font: Identity-V, UniJIS-UCS2-V...) is read as the app's PDFBox
    reads it, a glyph to a line, each joined to the one above when it is the next cell down the same
    column with no more than a quarter of a letter between them: a word is found down its column with
    one box, and on into the next column with a box in each. Further apart (a space made by moving
    the text), the break stays: crossed beside Chinese and Japanese and between Korean letters, and
    matched by a typed space.
  - Fonts with no ToUnicode map are read as the app reads them: those with a CJK CMap
    (90ms-RKSJ-H, GBK-EUC-H, ETen-B5-H, KSCms-UHC-H, UniGB-UTF16-H...) or one of Adobe's CJK
    character collections through the collection's table to Unicode, the Latin letters and digits
    of those encodings too (`東京2024 Tokyo` in Shift-JIS), and a composite TrueType font through
    the font's own cmap (PDFBOX-5324). A font of a CJK collection whose ToUnicode map leaves codes
    out has those read through the table, as the app reads them. The tables are pdf.js's CMaps in
    `vendor/pdfjs/cmaps/`, read by `engine/redact/cmaps.js`. A code the tables have no letter for
    reads as U+FFFD, and what nothing reads is left out of the text: either way its page is listed
    as one whose text couldn't all be read (see `searchText`).
  - Simple fonts as the app reads them too: a code a font's ToUnicode map gives no letters is
    nothing (pdf.js reads it as the code's letter), and a glyph at a control code counts as read
    when a map or a glyph name PDFBox knows gives it (`uni000C`, `u0009`, `controlHT`).
- **Redact** replaces each page with boxes by a picture of itself at 200 dpi (at most 12 million
  pixels), drawn as viewers show it, with the boxes painted solid black. Pages without boxes stay
  exactly as they were, unless they keep, out of sight, part of what a box hides (they draw the same
  content stream, or an image or form a box covers part of, without showing that part): those become
  pictures too, without boxes. Images, forms, patterns and soft masks only pictured pages drew are
  emptied even where shared resources still list them. Then the document details (Info, XMP),
  bookmarks, tags (structure tree), attached files, JavaScript (name tree and open action),
  application data (PieceInfo), article threads, the redacted pages' comments and form fields, named
  destinations to redacted pages, and what digital signatures say of their signers are removed.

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

## Boxes and coordinates

A **box** is `{ page, left, top, right, bottom }`: fractions (0–1) of the page **as shown** (its crop
box turned by its /Rotate), measured from its top-left corner, as on a screen. This is the app's
`RedactBox`; draw a box over a preview at `left × previewWidth`, `top × previewHeight`.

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
- Returns `Found[]`, one entry **per line of each match**, in page order:
  `{ pageIndex, rect, box, match }` — `match` numbers the matches (a match broken over two lines is two
  entries with the same `match`).
- Throws `PasswordError` (`wrong` true when a password was given), `UserError('redact_find_failed')`,
  `CancelledError`.

```js
const found = await findText(source, 'Jane Doe', { signal, onProgress });
// [{ pageIndex: 0, rect: { x: 69.3, y: 633.1, width: 31.1, height: 23.7 },
//    box: { page: 0, left: 0.116, top: 0.22, right: 0.169, bottom: 0.248 }, match: 0 }, ...]
```

### `searchText(input, query, hooks?) → Promise<{ found, unread }>`

What `findText` does (the same input, hooks and errors), and which pages had text it couldn't read
(the app's `TextSearch`, `Redactor.find`):

- `found`: what `findText` returns.
- `unread`: the pages (zero-based, sorted) with text Find text couldn't read, all or some of it, so
  the user checks them by hand:
  - a glyph that reads as no letters: one of a composite font that neither its ToUnicode map, a CJK
    CMap or collection, nor its own TrueType cmap names (left out of the text, as the app's text
    extraction leaves it out); a code of a CJK encoding the tables have no letter for (it reads as
    U+FFFD, as in the app); one the PDF maps to U+FFFD ("no character") or to a control code; or a
    simple font's glyph at a control code that no map and no glyph name PDFBox knows names (an old
    TeX font's "fi" at 12, named `a12`, reads as a form feed), also one that reads as white space;
    a glyph of fonts that can't be told apart and would read it differently (see Differences);
  - a font pdf.js can't load at all (a composite font without its descendant, or naming a CMap no one
    has): its text is left out, the rest of the page searched (the app gives up on the whole page);
  - a page pdf.js can't read: none of its matches is given, and the other pages are searched all the
    same.

  Pages are listed whatever was found, also when nothing was. A blank query gives
  `{ found: [], unread: [] }`.

The screen keeps the pages of every search of the PDF (they belong to the PDF, not to the search,
as the app's `redactUnread`: add each search's pages to those already listed; clear them only when
the PDF changes) and shows, under the Find text field, while any of them is a page of the PDF: an
18 px `error` info icon, 8 px, then in bodySmall onSurfaceVariant `tp('redact_find_unread', n,
pageList(pages))` (n = how many pages), or `t('redact_find_unread_all')` when every page of the PDF
is listed. It comes and goes as a section (pdfSectionEnter / pdfSectionExit), keeping its text while
it fades out.

```js
const { found, unread } = await searchText(source, query, { signal, onProgress });
s.unread = [...new Set([...s.unread, ...unread])].sort((a, b) => a - b);
const listed = s.unread.filter((p) => p < source.pageCount);
notice.text = listed.length >= source.pageCount ? t('redact_find_unread_all')
  : tp('redact_find_unread', listed.length, pageList(listed));   // "… on pages 2, 5-7. …"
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
  - `{ boxes, searched, name }` with `boxes` one of the above.
- `hooks`: `{ onProgress?(done, total), signal?, searched?: string[], name?: string }`.
  - `searched`: what Find text looked for in this PDF (as typed, every query kept since the boxes were
    cleared). Form fields that hold it and that no page that stays shows are removed too.
  - `name`: the file name typed (without `.pdf`); default `redactedName(input.name)`
    (`Report.pdf` → `Report_redacted`). It is made safe as the app does (`Redacted` when blank).
- Boxes are cut to their page and made at least `MIN_SIZE`; boxes on pages past the end are ignored.
  At least one box must remain, else it throws a `RangeError` (the screen's button is off then).
- Returns `{ name: 'Report_redacted.pdf', bytes, type: 'application/pdf', pageCount, redactedPages,
  picturedPages }`: `redactedPages` are the pages with boxes, `picturedPages` those plus the pages that
  became pictures because they kept hidden content out of sight.
- Throws `PasswordError`, `UserError('pdf_import_failed')`, `UserError('redact_page_failed')`,
  `CancelledError`. The result has no password (as in the app).

```js
const out = await redactPdf(source, boxes.map((b) => ({ pageIndex: b.page, box: b })),
  { signal, onProgress, searched, name: fileNameField.value });
showResult(root, { files: [out] });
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

Each page's text as Find text reads it (folded: accents dropped, compatibility forms split, so Korean
syllables come out as their letters; spaces single), each glyph read as the app reads it, from the
input's view. For checks and tests.

## Box helpers (the app's `core/Redaction.kt`)

All take and return boxes; none change their arguments.

| Function | What it does |
| --- | --- |
| `makeBox(page, left, top, right, bottom)` | A box (values kept as 32-bit floats, as in the app) |
| `between(page, x0, y0, x1, y1)` | The box with those corners in either order, cut to the page (for drawing a box by dragging) |
| `clamp(box)` | At least `MIN_SIZE` wide and tall, moved as little as needed to be on the page |
| `moved(box, dx, dy)` | Moved, same size, stopping at the edges (arrow buttons: `±STEP`) |
| `resized(box, dw, dh)` | Wider/taller around its centre, at least `MIN_SIZE` (size buttons: `±STEP`) |
| `withCorner(box, right, bottom)` | Bottom-right corner dragged; top-left stays |
| `defaultBox(page, shownWidth, shownHeight, offset)` | "Add box": 2 inches wide, a line tall, centred, lower for each box already on the page (`offset`) |
| `hit(boxes, page, x, y, reachX, reachY)` | Index of the box tapped (smallest wins), counting `reach` around each; −1 for none |
| `findBox(boxes, index, was)` | Where box `was` (at `index` when touched) is now; −1 once changed or deleted |
| `same(a, b)` | Same box give or take 1e-4 (a button stays enabled while `!same(step(box), box)`) |
| `pack(boxes)` / `unpack(numbers)` | Boxes as five numbers each, for keeping them in a setting |
| `boxToRect(frame, box)` / `rectToBox(frame, page, rect)` | Box ↔ user-space rect |
| `pixelSize(shownWidth, shownHeight)` | `[w, h]` pixels a redacted page is drawn at (200 dpi, ≤ 12 MP) |
| `pixelBounds(box, w, h)` | `[left, top, right, bottom]` pixels a box blacks out (rounded outwards) |
| `PageFrame` | Class: `new PageFrame(left, bottom, width, height, rotation)`, `toShown(x, y)`, `toPage(x, y)`, `shownWidth`, `shownHeight`, `matrix` |
| `redactedName(fileName)` | Default file name: `withSuffix(base, '_redacted', 'Usugami')` |
| `normalizeQuery(query)` | The query as compared (folded, trimmed, single spaces, none beside a Chinese or Japanese character); blank means nothing to find |
| `pageList(pages, most = 8)` | Pages (zero-based) as the unread notice lists them: `[2]` → `"3"`, `[1, 4, 5, 6]` → `"2, 5-7"`; more than `most` numbers and ranges end in `…` (the app's `Redaction.pageList`) |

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
to {1} boxes."), `redact_find_unread` (one: "Find text can't read some of the text on page {1}.
Check that page yourself and draw boxes where needed.", other: "Find text can't read some of the text
on pages {1}. Check those pages yourself and draw boxes where needed."; `{1}` is `pageList(pages)`,
the count is the number of pages) and `redact_find_unread_all` ("Find text can't read some of the
text in this PDF. Check every page yourself and draw boxes where needed.").

## Helpers under `engine/redact/` (internal)

`boxes.js` (geometry, `follows`, `pageList`), `page-text.js` (folding and matching, the CJK rules),
`bidi.js` (reading order), `glyphs.js` (glyph positions from pdf.js's operator list, writing down the
page placed as PDFBox places it; lines and words as PDFBox reads them, a glyph that reads as nothing
kept only the first time on a page, as PDFBox keeps it), `fonts.js` (what each glyph reads as in the
app: the PDF's font dictionaries read with pdf-lib, their ToUnicode maps and own CMaps parsed, each
matched to the pdf.js font made from it; CJK codes read through the tables; composite TrueType fonts
read through their cmap with fontkit; simple fonts' codes mapped to nothing and named control codes;
the unread pages), `cmaps.js` (pdf.js's packed CMaps, `vendor/pdfjs/cmaps/*.bcmap`, fetched from
the site when a font first needs one and read: a CJK CMap's codes to CIDs, a collection's CIDs to
Unicode; a name only, never a path),
`content.js` (content stream tokenizer, image/form placements, emptying unused XObjects),
`hidden.js` (pages keeping hidden content out of sight), `leaks.js` (comment search, leak removal),
`picture.js` (rendering, black boxes, PNG-predictor deflate or JPEG, page replacement), `names.js`,
`objects.js` (pdf-lib helpers).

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
- Standard 14 fonts without a font box use those fonts' published boxes (pdf.js keeps none).
- The saved PDF has an Info dictionary with only `Producer: Usugami` (pdf-common's `savePdf` sets
  it); the app removes Info entirely. Nothing of the original Info stays.
- A page with an unreadable content stream that shares resources with a redacted page keeps those
  resources (it might draw them), exactly as in the app.

Find text in Chinese, Japanese and Korean:

- pdf.js carries more CMaps than the app's PDFBox (169 against 92: the JIS X 0213 ones such as
  UniJIS2004-UTF16-H, the UTF-8 and UTF-32 ones, Hong Kong's), and its CJK tables name characters
  outside the first plane (`𠮷` in UniJIS-UTF16-H). Text in those is read and found here; the app
  can't open such a font, finds nothing on its page (or form) and lists the page. pdf.js also reads a
  CJK collection of a later supplement than PDFBox has a table for (Adobe-Korea1-3, say).
- How pdf.js reads each glyph is all it hands over, not the font's maps: `fonts.js` reads them from
  the PDF with pdf-lib, for the glyphs pdf.js read as their own code (where it found no mapping, or
  where the mapping is the code itself, or a simple font's ToUnicode map may give the code nothing),
  and tells the font apart from the others of its page by its name, type, direction, widths and
  how its glyphs read. Fonts that can't be told apart and would be read differently leave the glyph
  unread (the page is listed rather than taken as read). As a simple font's glyphs nearly all read
  as their code, a PdfSource's PDF is read by pdf-lib as soon as a page shows text (a PDF of scans
  still only once pdf.js is done): the two are then in memory together, as for a plain input.
- The CJK tables are fetched from the site (pdf.js fetches the same files for its worker, and the
  service worker keeps them once used). Where they can't be (offline before they were first
  fetched), a Latin letter or digit of a CJK encoding stands as pdf.js read it (through the same
  tables), and another code pdf.js found no letter for is left out and its page listed.
- A font pdf.js can't load (a composite font without its descendant, or naming a CMap no one has):
  the app (PDFBox) gives up on the whole page, so none of its matches is found there and it is
  listed; here the page's other text is searched and its matches found, and the page is listed.
  Finding more is the safer way round: the matches are boxed, and the notice still names the page.
- A composite font of a CJK collection whose ToUnicode map has no mappings at all, with Identity-H:
  PDFBox takes the map for an Identity one and reads each code as the character with it (`౦ژ౎`,
  nothing like the page); pdf.js takes it for none and reads the codes through the CJK table, the
  text as shown (`東京都`), and that is kept here. Neither lists the page. (A code the table has no
  letter for reads as its character in both.)
- A composite TrueType font that isn't embedded and has neither map: the app reads its glyphs
  through one of the phone's fonts (some characters, though not those shown); here they read as
  pdf.js reads them (their codes), which is no better and no worse. Neither lists the page.
- A form placed on a page whose content PDFBox can't read lists the page in the app; pdf.js reads on
  past what it can't read and says nothing, so it isn't listed here. Fonts in a form are read as
  above.
- A damaged ToUnicode map (a destination of an odd number of bytes, half a surrogate pair, a range
  that ends before it starts) is read as pdf.js reads it, which differs from PDFBox (which reads
  `<004100>` as `A` and U+FFFD, and nothing after a range that ends before it starts). Such a page
  is mostly listed both ways.
- A simple font's glyph at a control code under a glyph name of the Adobe glyph list with a suffix
  (`fi.alt` at 12): the app reads the name (`ﬁ`); pdf.js reads the code, a form feed, and the page is
  listed here. Names that are a code (`uni000C`, `u0009`) and the glyph list's control names are read
  as the app reads them.
- Vertical writing is measured as the app measures it (a glyph's cell, its place and its width as
  PDFBox has them); `pageGlyphs`'s other measures of such a glyph stay those of a line down the page,
  as PDF to images or text reads them. On a page turned by 270°, the app's text extraction doesn't
  join the letters of a column (each is a line of its own there, though not at the other turns), so
  a space typed inside a Korean word still finds it in the app on such a page; here a column reads
  the same at every turn, and the word is found without the space as everywhere.
