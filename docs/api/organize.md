# Organize engines: Split, Merge, Reorganize

Files: `site/app/js/engine/page-selection.js`, `site/app/js/engine/organize.js`,
`site/app/js/engine/cleanup.js`. Tests: `tests/organize.test.mjs`.

Ported from the app's `PdfPageSelection.kt`, `PdfToolsEngine.kt` (split, merge, and reorganize with
its two ways of saving, turnAndRemove and rearrange), `PageCleanup.kt`, `XObjectCleanup.kt`,
`PageLabeling.kt`, `FileNames.kt` and the choices of `PdfToolsViewModel.kt` (runSplit, runMerge,
runReorganize, defaultName, addBlankPage).

Reorganize PDF is also where pages are turned and removed: it took over from Rotate PDF and Delete
pages, as in the app (its commits 640285a6 and 7db36467). Their engines `rotatePdf` and
`deletePages`, `pagesToDelete`, the `'ALL_PAGES'` problem and the names
`defaultName('rotate' | 'delete-pages')` are gone; `reorganizePdf`, below, does their work.

What every engine here does, as the app does:

- Opens its PDFs with `loadPdf(bytes, { password })`; the PDFs it makes have **no password**
  (`passwordRemoved: true` on the result when a PDF it was made from had one: show
  `pdf_password_removed`, "The new PDF has no password.").
- Pages left out (Reorganize, Merge's page mode, the other pages of a Split) are
  **really gone**: their text, pictures only they drew, form fields, comments, bookmarks and tags
  aren't left hidden in the file. Links to them stay but lead nowhere. With them go what only they
  gave a reason for: a heading bookmark that held nothing but bookmarks to them, an article thread
  all of whose beads were on them, a field that a button on a kept page still lists (to clear, send
  or hide it), and a static XFA form (it holds every field's value again), also when no field is
  left. Several of these go beyond the app, which keeps them; the comments in cleanup.js say which.
  The **fonts** they share with the pages kept forget what only they showed (engine/redact/fonts.js,
  as Redact PDF's fonts do: see Fonts in redact.md). LibreOffice gives every page of a PDF one list
  of fonts and numbers each font's letters as the text first uses them, so a font's `/ToUnicode`
  map spelled, with the repeats left out, what the pages left out said. A font only they showed
  text with becomes a bare standard font; one the pages kept use loses the codes only the pages
  left out showed (a part of a split: every code its own pages don't show), from its map, widths
  (`/W` and `/CIDToGIDMap` for a composite font) and `/Differences`, and its glyphs where a code
  leads to its glyph beyond doubt; the codes that give its space stay. Whatever isn't
  fully understood leaves the fonts whole, so a page kept looks and copies
  out exactly as before; a page kept that can't be read keeps whole the fonts it can reach, and
  the others are cut all the same. (The app does the same, in `data/FontCleanup.kt`.)
- Pages kept keep their bookmarks, links (also those between pages kept), form fields, comments
  and labels (the page numbers viewers show, such as "iv").
- A PDF keeps at least one page.
- Rotation only changes how a page is shown (`/Rotate`, added to the turn the page has, also one it
  inherits from the page tree); its content stays byte for byte.
- Damaged page trees are read the way viewers read them (a page counted once, in order; loops and
  miscounts are mended). Damaged or hostile files fail with a `UserError`, never hang: loops are
  read once, nesting is bounded, a stream inflating past 128 MB is taken for unreadable.
- A file pdf-lib opens but that has nothing to read (no catalog, as in `%PDF-1.4` and nothing more;
  a catalog or page tree that isn't a dictionary; no page tree; a page tree without `/Kids`, whose
  `/Kids` isn't a list or holds no pages, or that only leads back into itself) fails with
  `UserError('pdf_import_failed')` in every engine, never a `TypeError` or `pdf_process_failed`.
  A file without a catalog already fails in `loadPdf` (engine/pdf-common.js), so every engine
  that opens PDFs with it says the same.
- No fontkit: `loadPdf` and `createPdf` register none, as nothing these engines do embeds a font
  with pdf-lib. An engine that does (`doc.embedFont(bytes)`) registers it itself first, as
  engine/ocr/text-layer.js does; the other tools then don't load its 157 kB (gzipped).
- Long work yields to the browser every 30 ms, reports progress and stops on `hooks.signal`. It
  yields with a timer, not core/dom.js's `yieldToUI()`: where the browser has `scheduler.yield()`,
  yielding that often with it kept Chromium from drawing Split's progress on a 3000-page PDF.

## Inputs and outputs

```js
// input (from core/files.js' FileItem or a PdfSource)
{ name: 'Report.pdf', bytes: Uint8Array, password?: 'secret', id?: any }

// hooks
{ onProgress?: (done, total) => void, signal?: AbortSignal }

// OutputFile
{ name: 'Report_p1-3.pdf', bytes: Uint8Array, type: 'application/pdf', pageCount: 3, passwordRemoved?: true }
```

Page numbers passed to engines are **zero-based**; typed text is one-based ("1,3-5").

## page-selection.js

Also `defaultName(tool, input)` and `partSuffix(index, pages)` (see organize.js below), which the
screens import from here, light, before the engine has loaded; and `pagesText(pages)` and
`pageParts(base, parts, fallback)` (FileNames.pagesText and pageParts): `pageParts('Report',
[[0, 1, 2], [0, 1, 2], [9, 0]], 'x')` → `['Report_p1-3', 'Report_p1-3 (2)', 'Report_p10,1']`, a
list longer than 40 characters said by its first pages and its last (`1,3,5,…,199`).

All throw `PageSelectionError` (a `UserError`: show `t(e.key, ...e.args)`), whose `problem` is one of
`'FORMAT' | 'RANGES_FORMAT' | 'OUT_OF_RANGE' | 'REVERSED' | 'CHUNK_SIZE'` and
`pageCount` the PDF's page count. A `pageCount` below 1 throws `UserError('pdf_invalid_pages')`.

### parsePageSelection(text, pageCount) → number[]
Pages typed like "5,1,3-4" in the order typed, each once (Split's "Selected pages", Page numbers'
pages to skip and, through engine/page-choice.js, Reorganize's "Selected pages").
```js
parsePageSelection('5,1,3-4,3', 6)   // [4, 0, 2, 3]
parsePageSelection('7', 6)           // throws: problem 'OUT_OF_RANGE', key 'pdf_pages_range', args [6]
```

### parseRanges(text, pageCount) → number[][]
Split's custom ranges, separated by semicolons. Ranges typed with commas get `'RANGES_FORMAT'`.
```js
parseRanges('1-2;5;3-4', 6)   // [[0, 1], [4], [2, 3]]
parseRanges('1-3,5', 6)       // throws 'RANGES_FORMAT' (pdf_ranges_format)
```

### fixedChunks(pageCount, pagesPerFile) → number[][]
Split's "Fixed chunks". `pagesPerFile` may be the text typed, read as the app reads it
(`text.trim().toIntOrNull() ?: 0`): Kotlin strips the white space it knows (the Unicode space, line
and paragraph separators and U+0009 to U+000D, U+001C to U+001F; not U+FEFF, which JavaScript's
`trim()` strips), then takes a plus or minus sign and decimal digits of any script below U+10000
(`Character.digit`: "५" and "５" as well as "5", also mixed), up to what fits in an Int. Anything
not from 1 to `pageCount` throws `'CHUNK_SIZE'` (`pdf_pages_chunk`). The page lists
(`parsePageSelection`, `parseRanges`) first write every digit of any script below U+10000 as 0-9 ("٣"
and "३" are 3) and the Arabic comma U+060C and semicolon U+061B as "," and ";", as the app's main
branch does for an Arabic keyboard (`PdfPageSelection.normalized`; Android 4.2.0 took ASCII digits
only); what is left is read with ASCII digits and spaces only, as the app's regular expression does
on the JVM.
```js
fixedChunks(5, 2)     // [[0, 1], [2, 3], [4]]
fixedChunks(5, '५')   // [[0, 1, 2, 3, 4]]
fixedChunks(3, '4')   // throws 'CHUNK_SIZE', args [3]
```

### formatPages(pages) → string, formatPagesInOrder(pages) → string
Zero-based pages written as people type them. `formatPages` sorts (Reorganize's "Selected pages"
field, written from the pages tapped), `formatPagesInOrder` keeps the order (Split's selection,
where tapping adds at the end).
```js
formatPages([6, 1, 4, 5])               // '2,5-7'
formatPagesInOrder([9, 0, 1, 2, 4])     // '10,1-3,5'
```

## organize.js

### splitGroups(options, pageCount) → number[][]
The parts Split makes for the screen's choices (the view model's `runSplit`). Call it to check the
typed pages before showing progress.
- `mode`: `'selected'`, `'custom'`, `'fixed'` or `'every'` (the app's `SELECTED`, `CUSTOM`,
  `FIXED`, `EVERY_PAGE` are accepted too)
- `pages`: the text typed for 'selected' ("1,3,5-8") or 'custom' ("1-3;5;7-9")
- `pagesPerFile`: for 'fixed', the text typed or a number
- `combine`: for 'selected' and 'custom', one PDF of all the pages (default **true**, as the app's
  switch starts on): "Combine selected pages into one PDF" / "Combine all ranges into one PDF"
```js
splitGroups({ mode: 'selected', pages: '3,1' }, 5)                    // [[2, 0]]
splitGroups({ mode: 'selected', pages: '3,1', combine: false }, 5)    // [[2], [0]]
splitGroups({ mode: 'fixed', pagesPerFile: '2' }, 5)                  // [[0, 1], [2, 3], [4]]
```

### splitPdf(input, options, hooks) → Promise<OutputFile[]>
A PDF of each part. `options` is `splitGroups`' options, or `groups` (zero-based page lists) to
give the parts directly, plus `fileName` (the name typed, no extension; default
`defaultName('split', input)`). One part is named `fileName.pdf`; several get the app's endings,
their pages (`_p4-6`, `_p10,1-3,5`: `Report_p4-6.pdf`), a long name cut the same for all, told
apart if two clash (`Report_p1 (2).pdf`). The screen names a single part by its pages too when
`fileName` is the PDF's own name (runSplit's `byPages`), and its ZIP `Report_split.zip` then. A page may be in a part twice (custom ranges overlapping, combined).

Each part holds only its pages: links between them still work (also links by name), other links
lead nowhere, and the form fields on its pages stay fillable in a form of their own.

- Of a list of resources its pages share with others (one list for every page, as LibreOffice
  writes it, or one inherited from the page tree), a part's page keeps the pictures and forms, the
  patterns and the graphics states (with their soft masks) that its content names
  (`namedBy` / `namedOnly` in cleanup.js): also through forms, pattern cells, Type 3 glyphs and
  annotation looks that have no resources of their own and so take the page's. A form, pattern or
  soft mask that names such a list as its own resources gets a copy of it with only what the
  part's pages name. Where each page has a list of its own but those lists share one `/XObject`,
  `/Pattern` or `/ExtGState` dictionary, that dictionary is cut the same way, also where a form,
  pattern or soft mask names it in its own resources: a part takes no other page's pictures
  through it. So is such a dictionary that the forms, pattern cells or soft masks of several pages
  share in their own resources, where pages outside the part meet it too; one only the part's own
  pages meet stays whole. Such a dictionary is cut only where a list of resources holds it under
  its kind: the same dictionary may be a list's `/Font` or `/ColorSpace` too, and stays whole
  there. The other kinds of resources are copied whole.
- A part has the source's layers (`/OCProperties`, all of them, as Merge takes them), so what a
  layer the source hides at first stays hidden on the part's pages.
- The fonts come whole, with the letters of every page, and then keep only the codes the part's
  own pages show (`forgetFonts` with `everyFont`, see Fonts in redact.md): a font they can reach
  but never show text with becomes a bare standard font. Only the part's copies change, with new
  streams: the PDF split, whose streams' data the parts share, and the other parts stay as they
  were. The parts of one split share a `FontCache`: a font's program and map are decoded once for
  all of them, and a cut that comes out the same (a heading's few letters) is compressed once (at
  most 64 of each kind and 32 MB are kept). It costs about half a millisecond a part for each
  embedded font its pages show text with, half of that compressing the part's cut program (no
  faster with the browser's own deflate, nor at a lower level), so it grows with the fonts: a
  300-page PDF with two embedded fonts split into every page took 0.52 s rather than 0.27 s, into
  parts of ten pages 0.48 s rather than 0.33 s; one with three embedded fonts split into every
  page took 0.87 s rather than 0.30 s, three times as long (Chromium).
- Nothing a page draws may go missing for that: a page whose content can't be read to its end (it
  can't be decoded, an inline image or a list in it never closes, forms nest too deeply) keeps the
  whole list, and the lists shared through forms are then left whole for its part too.
- A part has no tags and no field of another page: a link with a structure destination (`/SD`)
  and a button that lists fields (`/Fields`, `/T`) are cut from them.
```js
const parts = await splitPdf(input, { mode: 'custom', pages: '1-3;4-6', combine: false, fileName: 'Report' }, hooks);
// [{ name: 'Report_p1-3.pdf', pageCount: 3, ... }, { name: 'Report_p4-6.pdf', ... }]
```

### mergePdfs(inputs, options, hooks) → Promise<OutputFile>
Joins `inputs` (at least two) in order: their bookmarks (one after the other), links, form fields
(a field whose name another PDF's already has is renamed `name_2`), named places, attachments,
layers, colour profiles, tags and page labels come along; the first PDF's details (title, author)
are kept, with what it lacks from the others.
- `pages` (Merge's page mode, or null for whole PDFs): `[{ input, page, rotation? }]` in the
  merged order. `input` is the `id` of one of `inputs` when they have ids, otherwise its index;
  `page` is zero-based; `rotation` is degrees clockwise added to the page's turn (multiple of 90,
  negative turns left). Pages left out are gone from the file, with their bookmarks and fields,
  and the letters only they showed are gone from the fonts.
  A PDF **none of whose pages is in the list isn't joined, nor opened**: nothing of it is in the
  result (title and author, XMP, attached files, scripts, bookmarks without a page), and its
  password doesn't count for `passwordRemoved`. The screen leaves such a PDF among `inputs` when
  its pages are removed from the list one by one. (The app still joins it.)
- `fileName` (default `'Merged_PDF'`).

How the result opens (`/OpenAction`) is the first joined PDF's to say: a later PDF that opens at
its own first page (LibreOffice writes that into every PDF) doesn't make the whole open there.
Layers show as they did in each PDF, whichever way it says which start on: where one PDF lists
the layers that are off and another (`/BaseState /OFF`) those that are on, the second is put the
first way before they are joined. Each page joined has a `/Rotate` and a `/CropBox` of its own,
as PDFBox's merger gives them. (The first two go beyond the app.)
```js
await mergePdfs([a, b], { fileName: 'Merged_PDF' }, hooks);
await mergePdfs([a, b], { pages: [{ input: 1, page: 0 }, { input: 0, page: 2, rotation: 90 }] }, hooks);
```
Errors: fewer than two inputs `pdf_need_two`; empty `pages` `pdf_need_page`; a PDF whose form is
drawn by XFA alone (dynamic XFA) can't be merged: `pdf_process_failed`, as in the app.

### reorganizePdf(input, plan, extraInputs = [], hooks) → Promise<OutputFile>
Saves `input` with the pages `plan` lists, in order. `plan` is the list itself or
`{ pages, fileName }` (default name `defaultName('reorganize', input)`). Each entry is one of:
- `{ page, rotation? }`: the PDF's own page (also `{ input: null }` or `{ input: input.id }`)
- `{ input, page, rotation? }`: a page of one of `extraInputs` ("Add pages" → "Pages from a PDF";
  `input` is its id when they have ids, otherwise its index)
- `{ blank: true, width, height, rotation? }`: a blank page of that size in points
  ("Add pages" → "Blank page"; see `blankPageAfter`)

`rotation` is degrees clockwise, added to the turn the page has (a multiple of 90; negative turns
left; 0 or left out for a page not turned). Each page may be listed once, and the list is every
page the new PDF has: a page not listed is removed. The PDF's bookmarks, form, tags and details
stay; an added PDF's come along with its pages, as in Merge. The result's `pageCount` is counted
from the PDF saved, as `countPages` counts (the app gives `doc.numberOfPages`); it equals the
list's length.
```js
// Pages moved, a page of another PDF and a blank page added: laid out again.
await reorganizePdf(main, { pages: [{ page: 2, rotation: 90 }, { input: 'x7', page: 0 }, blankPageAfter(size, 0)], fileName: 'Report_reorganized' }, [extra], hooks);
// Page 2 of four removed, page 4 turned left: saved in place.
await reorganizePdf(main, [{ page: 0 }, { page: 2 }, { page: 3, rotation: -90 }]);
```

It saves in one of two ways, as the app's `reorganize` does, and the list alone decides which:

- **In place** (the app's `turnAndRemove`), when the list holds only the PDF's own pages, in the
  order they have in it, each once (some turned, some left out, none moved, none added), and the
  PDF's page tree lists each page once.
  - The page tree is kept as it is, with its nesting and with what pages inherit from it (size,
    crop box, turn, resources).
  - A turned page gets `/Rotate` = its own turn (inherited too) plus `rotation`, modulo 360, and
    nothing else of it changes. A page not turned is not touched at all.
  - Pages left out are taken out of the tree where they stand (`removePages`; a part of the tree
    left without pages stays, empty) and cleaned up (`dropRemovedPages`): their form fields,
    bookmarks, tags and the pictures only they drew go, the fonts forget the letters only they
    showed, and links to them stay but lead nowhere. Reading the pages kept for the fonts stops as
    soon as they have shown every letter the pages left out showed (the common case: a 300-page
    PDF with a page removed took 0.17 s, as before); when a page left out has a letter no other
    page has, every page kept is read (0.23 s rather than 0.16 s).
    Page labels are then written again so that each page kept keeps its own.
  - With no page left out nothing is cleaned up and the labels are not rewritten: `/Rotate`
    entries are all that changes.
- **Laid out again** (the app's `rearrange`), for anything else: a page moved, a page of
  `extraInputs` or a blank page in the list, or a damaged PDF whose page tree lists a page twice
  (taking it out where it stands would take out both).
  - The `extraInputs` the list uses are joined on as Merge joins them. Their pages, and blank
    pages, have a `/Rotate` and a `/CropBox` of their own, so they are shown as they are also in a
    PDF whose page tree gives its pages a turn or a crop box at its root; and they never say how
    the PDF opens.
  - The pages are laid flat under the tree's root in the list's order, each first given the size,
    crop box, turn and resources it inherited (`setPages`).
  - Pages left out are cleaned up the same way, and labels are written again.

Either way a damaged page tree is mended first (`repairPageTree`). Both ways show the same pages;
they differ in how much of the file is left as it was. To turn or remove pages and change nothing
else, list the pages kept in the PDF's own order.

Errors: no page (an empty list, or no list) `pdf_need_page`. A list that can't be used is a
mistake of the caller's, not something the user typed, and fails with `pdf_process_failed`: a
page that isn't in its PDF, a page listed twice, a turn that isn't a multiple of 90, an `input`
that is none of `extraInputs`, a blank page without a size.

### defaultName(tool, input) → string
The name the tool's PDF gets unless another is typed (no extension), as the view model's
`defaultName`: `tool` is `'split' | 'merge' | 'reorganize'` (any other throws), `input`
`{ name, pageCount }` (the first PDF). Defined in page-selection.js (with `partSuffix`), which
loads without pdf-lib, so a screen can show the name before this engine has loaded; organize.js
exports both too.
```js
defaultName('split', { name: 'Report.pdf', pageCount: 12 })   // 'Report' (each part adds its pages)
defaultName('merge')                                          // 'Merged_PDF'
defaultName('reorganize', { name: 'Report.pdf' })             // 'Report_reorganized'
```

### partSuffix(index, pages) → string
What Split adds to part `index`'s name, its pages: `partSuffix(1, [3, 4, 5])` → `'_p4-6'`.

### shownPageSize(input, index) → Promise<{ width, height }>
Page `index` as shown (crop box turned by its rotation), in points; A4 if it can't be read.

### blankPageAfter(shown, rotation = 0) → { blank: true, width, height, rotation: 0 }
Reorganize's blank page after a page (the view model's `insertBlankPage`): the size that page
shows (`shownPageSize`, or a blank page's own `width`/`height`), sideways when the user turned that
page a quarter (`rotation`, its turn in the list).
```js
blankPageAfter({ width: 595, height: 842 }, 90)   // { blank: true, width: 842, height: 595, rotation: 0 }
```

### countPages(input) → Promise<number>
The page count as these engines count pages (viewers' way, damaged trees mended). 0 for a page
tree without pages; `UserError('pdf_import_failed')` for a file without a catalog or a page tree.

### fileNames
The app's `FileNames` helpers, for tools that name files alike: `sanitize(input, fallback)`,
`withSuffix(base, suffix, fallback, spare)`, `withSuffixes(base, suffixes, fallback)`,
`unique(base, takenSet)`, `baseName(fileName)`, `uniqueNames(names, fallback)`. The shell's port
(core/names.js's `fileNames`), re-exported: the engines name their files with it too.
```js
fileNames.sanitize(' a/b.pdf ', 'X')   // 'a_b'
fileNames.unique('report', new Set(['Report']))   // 'report (2)'
```

`PageSelectionError` and `checkCancelled` are re-exported for the screens.

## cleanup.js (for other engines)

Lower-level pieces, for engines that also remove or copy pages:

- `catalogOf(doc)` → the document's catalog (a `PDFDict`). pdf-lib opens a file without one
  (`doc.catalog` is then undefined, or a number or list): this throws `UserError('pdf_import_failed')`
  instead. Use it rather than `doc.catalog` on a PDF the user picked.
- `readPages(doc)` → `{ pages: [{ ref, dict }], sound }`: the pages as viewers find them (`[]` for a
  tree without any). Throws `pdf_import_failed` without a catalog or a page tree.
- `repairPageTree(doc)` → `{ pages, changed }`: mends a damaged page tree in place (a page without
  its type, a tree that miscounts or loops is laid out flat). Throws `pdf_import_failed` without
  pages (and, as `readPages`, without a catalog or a page tree).
- `setPages(doc, pages)`: makes `pages` the document's pages, in order, under the root, each first
  given what it inherited (size, crop, turn, resources). A catalog without a proper page tree gets
  one; without a catalog it throws `pdf_import_failed`.
- `removePages(doc, removedPageDicts)`: takes pages out of the page tree where they stand, for a
  sound tree (after `repairPageTree`) that lists each page once: each leaves the `/Kids` that
  lists it, and every part of the tree above it counts that many pages fewer. Nothing else changes
  (the nesting stays, and the pages left still inherit what they inherited); a part of the tree
  left without pages stays, empty. Use it rather than `setPages` when no page moves.
- `dropRemovedPages(doc, removedPageDicts, tick, { fonts })`: after taking pages out of the tree
  (with `removePages` or `setPages`), cuts what still leads to them (fields, bookmarks, tags,
  pictures only they drew, every other reference), and with them the headings left without
  bookmarks, the article threads left without beads, a static XFA form, and the references to
  fields that went from anywhere else (a button's list). `tick = ticker(signal)`. `fonts(nodes,
  going)`, if given, is called first: `nodes` the pages that stay followed by those gone, `going`
  the places of those gone among them. Their content, their resources (through `/Parent`, which
  neither `removePages` nor `setPages` changes for a page taken out) and their annotations are
  still all there then. organize.js passes a function that calls engine/redact/fonts.js's
  `forgetFonts`, so that cleanup.js, which every tool loads to open a PDF, needn't load it.
- `drawnBy(ctx, page, set)`, `emptyUnused(doc, drawn, keptPageDicts, tick)`,
  `drawnOnly(ctx, page, resources)`, `collect(ctx, start, set, marks = false)`: XObjectCleanup's
  helpers. With `marks` (Redact PDF), `collect` also gives the shadings and the named lists of
  marked content (`isPropertyList(ctx, item)`: an entry of `/Properties` that isn't a layer), and a
  `new KeptReading({ marks: true })` counts those a page names (`sh`, `BDC`, `DP`, a shading
  pattern's shading) as used. `formFonts(ctx, resources, into, marks)` adds what the glyphs of
  each Type 3 font of a list draw (for the form's `/DR`, of which Redact counts nothing else).
  `collect` doesn't follow `/P` and `/Parent` (they lead up to pages), except in a list of
  resources, where they are names like `/Im1`. For a page that stays, `emptyUnused` counts what
  it may still draw with `keptUses(ctx, page, drawn, reading, into)` (Redact PDF's `emptyUnused`
  too; `reading` is one `new KeptReading()` for all the pages of a clean-up, with the same `into`:
  what a stream draws, read with the same lists of resources, is read once for all of them, and
  after a page that can't be read the next starts afresh): where its resources or its
  annotations' looks reach something drawn, it reads the page
  as `namedBy` does and counts only what its content, and all the content it draws (forms,
  pattern cells, soft masks, Type 3 glyphs, annotation looks), names and draws. So a pattern, a
  soft mask, a Type 3 font or a comment's look whose resources are the list every page shares (as
  LibreOffice writes them) doesn't keep that list's other pictures, those of pages removed, in the
  file. The fonts of a field's look, or of a comment with `/DA`, count whole; of a Type 3 font
  there, what every one of its glyphs draws (all read), not its whole list. Content with an
  inline image or a list that never ends counts as unreadable: everything the page lists is then
  taken for drawn (a page removed) or, with everything its looks reach, for used (a page that
  stays).
- `namedBy(ctx, page)` → `Map(list → Map(kind → Set(PDFName)))`, or null: what the page's content,
  and all the content that draws (forms, pattern cells, soft masks, Type 3 glyphs, annotation
  looks), asks of each list of resources it is drawn with, for the kinds `XObject`, `Pattern` and
  `ExtGState`, and under `Font` the fonts it selects (`Tf`). A name not found in a form's own list
  counts for the list around it that has it.
  Null when the content can't be read with certainty: nothing may then be left out.
  `namedOnly(ctx, resources, named)` → a copy of a list keeping, of the first three kinds, only
  the names in `named` (`namedBy(...).get(list)`); the list itself when nothing has to go; fonts
  are left whole. Split uses both; the font clean-up (engine/redact/fonts.js) reads the content
  again its own way, for the codes each font shows.
- `Copier(srcContext, destContext, { redirect, transform, locked })` and `copyPage(copier, page, destRef, parentRef, { resources })`:
  copy objects between PDFs once each, cutting what must stay behind. An object pdf-lib couldn't
  read (`PDFInvalidObject`: its bytes as written) is copied with each reference in it, before any
  stream data, written anew to the copy of what it named; with a string in it that never ends, or
  `locked` (the source was opened with a password, `wasEncrypted(doc)`: those bytes are still
  encrypted), the copy throws `UserError('pdf_process_failed')`.
- `decodeStream(ctx, stream)` (bounded inflate) and `scanContent(bytes, visit, notes?)` (content
  operators). An inline image ends at an `EI` followed by white space and by something that reads
  as content again (operands, then an operator), whatever stands before it. `notes.unclosed` is
  set when the content ends inside an inline image, an array or a dictionary.
- `ticker(signal)`: an async function to await in loops; checks cancelling and yields (a timer)
  every 30 ms.

## UserError keys thrown (put them in the screen's namespace file)

| key | English (strings.xml) | args |
| --- | --- | --- |
| `pdf_pages_format` | Use page numbers such as 1,3-5. | |
| `pdf_ranges_format` | Use ranges such as 1-3;5;7-9. | |
| `pdf_pages_range` | Pages must be between 1 and {1}. | page count |
| `pdf_pages_reversed` | Write ranges from low to high, such as 3-8. | |
| `pdf_pages_chunk` | Pages per PDF must be between 1 and {1}. | page count |
| `pdf_need_page` | Keep at least one page. | |
| `pdf_invalid_pages` | Check the page numbers and try again. | |
| `pdf_need_two` | Add at least two PDFs to merge. | |
| `pdf_process_failed` | Couldn't process this PDF. Check the file and free storage. | |
| `pdf_import_failed` | (pdf-common's key for a file that can't be read as a PDF; the app says `pdf_import_failed`: "Couldn't open that PDF. It may be damaged or unsupported.") | |

Also thrown: `PasswordError` (`wrong` false: ask for the password; true: `pdf_wrong_password`,
"That password didn't open the PDF.") and `CancelledError` (ignore quietly).
