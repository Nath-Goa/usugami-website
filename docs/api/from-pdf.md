# PDF to images or text engine (`site/app/js/engine/from-pdf.js`)

A port of the app's `data/FromPdf.kt` (pagesToImages, pagesToText, withFormsOrComments),
`data/PageTextReader.kt`, the page drawing of `data/PdfOcr.kt`, `core/PageExport.kt`
(ExportImages, ExportText), `ReadingOrder` of `core/TextDetection.kt`, and the page choice, notes
and progress lines of `ui/FromPdfOptions.kt` and `ui/FromPdfResult.kt`. No screen and no strings of
its own: the screen built on it puts the keys listed below in its namespace file.

Files:

- `engine/from-pdf.js`: `pdfToImages`, `pdfToText` (pdf.js, the canvas, text recognition). It
  re-exports everything in `export.js`.
- `engine/from-pdf/export.js`: sizes, names, the page choice, the text rules, reading order, the
  notes and the progress lines. It imports only `core/names.js`, `engine/page-selection.js` and
  `engine/page-choice.js`, so a screen can show names and counts before the engine (and pdf.js)
  has loaded, and Node can test it.
- `engine/from-pdf/page-text.js`: a page's text, as the app's PageTextReader reads it.
- `engine/from-pdf/fonts.js`: what PDFBox's text extraction takes from a font (its space's width,
  its glyphs' height, what a composite font's glyphs read as), read from the PDF with pdf-lib, and
  each font pdf.js draws with matched to its dictionary.
- `engine/from-pdf/png.js`: the PNG encoder (red, green and blue, without alpha).

## The flow, as in the app (FromPdfOptions → runExportImages / runExportText)

```js
import { exportPages, defaultExportName, progressLines, exportNotes } from '../../engine/from-pdf/export.js';

let pages;
try {
  pages = exportPages(pagesField.value, source.pageCount);  // all pages while the field is blank
} catch (e) {
  snackbar(t(e.key, ...e.args));                             // PageSelectionError: "Check the page numbers…"
  return;
}
const { pdfToImages, pdfToText } = await import('../../engine/from-pdf.js');
const hooks = {
  signal,
  onProgress: (done, total, stage) => dialog.update(
    stage === 'download' ? done / 100 : done / total,
    progressLines(done, total, stage).map((l) => t(l.key, ...l.args)).join('\n'),
  ),
};
// Images: the result shows out.files; "Share or save as ZIP" makes out.zipName + '.zip'.
const out = await pdfToImages(source, { pages, format: 'jpg', size: 'medium', name: nameField.value }, hooks);
const imageNotes = exportNotes(out);                       // the pages whose images have fewer pixels
// Text: the result shows text.file, its card textPreview(text.text), Copy while canCopy(text.text).
const text = await pdfToText(source, { pages, name: nameField.value, readScans, language }, hooks);
const textNotes = exportNotes(text, { readScans });
```

(`dialog`, `snackbar` and the fields stand for the screen's own; the notes are messages for
`tp(key, count, ...args)`, or `t(key, ...args)` without a count.)

`source` is the PdfSource of `core/pdfdoc.js` (its view is what is drawn and read) or a plain
`{ name, bytes, password }`.

## `pdfToImages(input, options, hooks)` → `Promise<{ files, reduced, zipName }>`

The chosen pages as pictures (pagesToImages). Each is the page as a viewer shows it: its crop box,
turned by its `/Rotate`, on white, with what its comments, stamps and filled-in fields show (pdf.js
with `AnnotationMode.ENABLE`), without Usugami's own mark.

- `options.pages`: zero-based, sorted, each once, at least one, within the PDF (what `exportPages`
  gives). Not given: every page. A list that isn't so is a programming error: `RangeError`.
- `options.format`: `'jpg'` (default) or `'png'`. JPG is the browser's encoder at quality 90
  (`JPEG_QUALITY`, as the app's). PNG is `png.js`: 8-bit red, green and blue, colour type 2, no
  alpha channel, as Android writes an opaque bitmap (browsers' own PNG encoders write RGBA: colour
  type 6). Rows get the PNG filter that suits them (the libpng heuristic), deflated at level 6.
- `options.size`: `'small'`, `'medium'` (default) or `'large'`: 100, 200 or 300 dpi
  (`IMAGE_SIZES`). Pixels are the page's shown size in points × dpi / 72, rounded
  (`pixelSize`): A4 is 827 × 1169, 1654 × 2339 or 2480 × 3508.
- A page larger than `MAX_PIXELS` (12,000,000) or `MAX_SIDE` (8192 on a side) gets as many pixels
  as the caps allow, in its shape. When the browser can't make or encode a canvas that large (a
  canvas with no context, one that draws nothing, a `RangeError`), the page is drawn again with
  half the pixels (`smaller`), down to 1000 pixels on its long side (four tries at Large for A4:
  3508, 2480, 1753, 1239). Either way its index goes in `reduced`.
- `options.name`: the name typed (`defaultExportName(input)` when not given: the PDF's own name,
  made safe). Each image adds its page: `Report_p3.jpg` (`imageNames`, as Split names a part of
  one page; a typed `.pdf`, `.jpg`, `.jpeg` or `.png` is dropped; a long name is cut alike for all).
- `hooks.onProgress(done, total, 'images')` before each page: the pages done, of how many (the
  app's ExportProgress). No call after the last page.
- `hooks.signal`: checked before each page; it also stops pdf.js drawing a page and the PNG
  encoder between bands of rows: `CancelledError`.
- Returns `files`: `{ name, bytes, type: 'image/jpeg' | 'image/png', pageCount: 1, page, width,
  height }` in page order; `reduced`: the zero-based pages that got fewer pixels than the size
  gives; `zipName`: what they are called together, `"Report_images"` (`imagesName`).
- **All as one ZIP file**: `zipFilesAsync(out.files, out.zipName)` of `core/output.js` (the result
  screen's "Share or save as ZIP", the app's ResultZip and ZipArchive) gives `Report_images.zip`,
  each image stored as it is.

Throws `PasswordError` (`wrong` when a password was given), `UserError('pdf_import_failed')` for a
file pdf.js can't open, `UserError('export_page_failed', pageNumber)` with `page` (zero-based) on
the error for a page that can't be drawn even small, and `CancelledError`.

## `pdfToText(input, options, hooks)` → `Promise<{ file, text, withoutText, read, failed, formsOrComments }>`

The text of the chosen pages as one UTF-8 file without a byte order mark (pagesToText):

- Each line of a page a line of the file, in the order the PDF draws them (so a column's lines stay
  together), each page's text ending with a line break, and one empty line between two pages:
  `"Hello world\nsecond-\n\nTurned page\n"`.
- A page without text (no glyphs, no letter or digit of any script, or text that can't be read)
  adds nothing.
- `options.pages`, `options.name` as for images; the file is `Report.txt` (`textBaseName`: a typed
  `.txt` or `.pdf` is dropped, a blank name is "Usugami").
- `options.readScans` ("Read pages without text"; the screen's switch starts on, the engine's
  default is false) and `options.language` (`'en'`, `'fr'`, `'es'` or `'hi'`, as `engine/ocr.js`).
  With it on, the pages chosen without text are drawn and read with text recognition, their lines
  in reading order (`textOfLines`, `readingOrder`). Text recognition is only got ready (and
  downloaded, the first time) when there are such pages. A page with nothing to draw (no contents
  and no form field or comment it shows) is left white, not read.
- `hooks.onProgress(done, total, stage)`:
  - `'text'` before each page with contents, `done` its place among the pages chosen (a page
    without contents isn't told);
  - `'download'` while text recognition downloads, `done` per cent of `total` 100;
  - `'scans'` before each page read with text recognition, of how many.
- `hooks.signal`: checked as each page with contents is started (before it is read; the app's
  `check()` in PageTextReader's onStart), after each page without contents, and while text
  recognition downloads or reads: `CancelledError`.
- `hooks.createRecognizer(language, { onProgress, signal })`: `engine/ocr.js`'s `createRecognizer`
  unless another is given (the app passes its OcrEngine the same way; the tests give a made-up one).
- Returns `file` `{ name, bytes, type: 'text/plain', pageCount }` (pageCount: the pages with text),
  `text` (the file's text, for the result's card: `textPreview(text)`, and Copy: `canCopy(text)`),
  and for the notes, zero-based and in order: `withoutText` (no text, also after text recognition
  where it ran), `read` (read with text recognition), `failed` (it failed on them or never got to
  them), and `formsOrComments` (a page chosen has form fields or comments whose text isn't in the
  file; a page read with text recognition has them, as it is shown).

Throws `PasswordError`, `UserError('pdf_import_failed')`, `CancelledError`, the recognizer's
`UserError('ocr_problem_download' | 'ocr_problem_failed')` when text recognition can't get ready
(nothing is made; show it in the `ocr_problem_title` dialog with `export_text_ocr_retry`), and,
when no page chosen has text, `UserError` with `recognitionFailed`:

- `export_none_failed` when text recognition failed on some of them;
- `export_none_found` when it was on and read nothing;
- `export_none_off` when it was off.

### How a page's text is read (`page-text.js`, PageTextReader)

- From the page's own content (pdf.js's operator list with `AnnotationMode.DISABLE`, glyph by glyph
  through `engine/redact/glyphs.js`'s `pageGlyphs`): form fields' and comments' text isn't in it,
  as text extraction leaves it out (hence `formsOrComments`).
- From the view (what the previews show), so Usugami's mark isn't read, not even as the text the web app wrote it as before 3.0.0.
- A glyph that starts more than a point outside the crop box is left out.
- Lines and word gaps as PDFBox 2.0.27's PDFTextStripper (the app's) finds them:
  - a glyph drawn again within a third of its width of where it was drawn (fake bold) once, the
    search running from that far before the place to short of that far after it, as PDFBox's
    `TreeMap.subMap` does;
  - a gap where the PDF has no space is a word gap when it is more than the smaller of half the
    font's space (averaged with the glyph before's) and 0.3 of the average letter width (which
    starts again where the font or its size changes);
  - a glyph is on the line when its baseline overlaps the line's, by the glyph's height or the
    line's tallest; a glyph a space or more along from the last one measures the line again from
    itself (its size may be another: `writePage`), so a big star at the start of a line doesn't keep
    a superscript further along on it.
- The space's width and the glyphs' height are PDFBox's (`from-pdf/fonts.js`), from the font's
  dictionary, not pdf.js's:
  - the space (`PDFont.getSpaceWidth`): the width of the code its ToUnicode map gives to a space;
    without such a map, that of code 32; failing those, the width the font program gives code 32
    (a Type 3 font's glyph procedure, a TrueType program's advance); else the average width; a
    standard 14 font's from its AFM. pageGlyphs takes a font's space width from the first space a
    page shows (a quarter of an em before), so each matched font first shows a space of PDFBox's
    width, which is then taken out again;
  - the height (`computeFontHeight`): half the font's box, or its CapHeight where that is less, or
    half its Ascent to Descent where the CapHeight is above the Ascent (PDFBOX-3464); times the
    size of an em up the page.
- What a composite font's glyph reads as, where pdf.js has no Unicode for it (it gives the
  character with the glyph's code): PDFBox's `PDType0Font.toUnicode`. Its ToUnicode map (also an
  Identity one), then, for a TrueType program, the program's own cmap, from the glyph back to its
  character (PDFBOX-5324); with neither, the glyph reads as nothing, as in the app, and a page of
  only such glyphs has no text (so text recognition reads it).
- Fonts are matched to their dictionaries (the page's resources and the forms it draws) by name,
  then by their widths, pdf.js's document being opened with `fontExtraProperties`. pdf-lib reads
  the PDF only once a page with text needs it. A font that can't be matched, or a PDF pdf-lib
  can't read, keeps pdf.js's measures.
- An accent drawn on its own goes on the letter under it when they overlap along the line (by more
  than 15% of the letter where the accent sticks out) and the accent's baseline is no more than
  its height above the letter's (TextPosition.contains, as PDFBox 2.0.27 has it).
- Each glyph is placed in its own direction, so text that runs up or down the page as shown (on a
  turned page, or turned on an upright one) is a line, whole.
- Writing down the page (a vertical font) comes out a column to a line: a letter up to a quarter
  of a letter after the last carries the word on, up to half a letter is the next word, further
  starts another line (PageTextReader.carriesOn, Redaction.follows).
- A line of Hebrew or Arabic is in reading order (the bidirectional algorithm of
  `engine/redact/bidi.js`), brackets mirrored back.
- A gap between words is a space, but nothing between two Chinese or Japanese characters
  (`wordGap`).
- The accent goes on as its combining mark (TextPosition.mergeDiacritic): `e` then `´` is `é`.
- Each line cleaned (`cleanLine`): ligatures and presentation forms as their letters, control
  characters, U+FEFF, U+FFFC and U+FFFD dropped, the end trimmed.

### How a page is read with text recognition

The page is drawn on white as viewers show it, with its form fields and comments. The app draws it
at 2600 pixels on its long side, enlarged at most 2.5 times its size in points (`RENDER_SIDE`,
`MAX_ENLARGE`). `engine/ocr.js`'s recognizer then enlarges any picture it is given to 3000 pixels
on its long side (`READ_SIDE`), at most 2.5 times. So the page is drawn straight at that size,
sharp, and the recognizer reads it as it is: an A4 page is 2122 × 3000. A page small enough that
the recognizer would still enlarge it is drawn at the app's size. A page that can't be drawn, or
that the recognizer fails on, is `failed` and the rest go on. A recognizer that can't start again
(`ocr_problem_*` while reading) fails that page and every page after it.

## Helpers (`engine/from-pdf/export.js`, also exported by `engine/from-pdf.js`)

| Export | The app's | What it gives |
|---|---|---|
| `IMAGE_SIZES`, `IMAGE_FORMATS`, `TEXT_FORMAT` | ExportImageSize, ExportImageFormat, OutputType | `{ small: 100, medium: 200, large: 300 }`; `{ jpg: { type, extension }, png }`; `{ type: 'text/plain', extension: 'txt' }` |
| `MAX_PIXELS`, `MAX_SIDE`, `MIN_LONG_SIDE`, `JPEG_QUALITY` | ExportImages | 12,000,000; 8192; 1000; 90 |
| `PREVIEW_CHARS`, `COPY_MAX_CHARS` | ExportText | 20,000 characters shown on the result's card; 200,000 copied at most |
| `pixelSize(w, h, dpi)` | ExportImages.pixelSize | `{ width, height, reduced }` |
| `smaller(size)` | ExportImages.smaller | half the pixels, or null under 1000 on the long side |
| `typedBase(typed)`, `imageNames(typed, pages)`, `imagesName(typed)` | ExportImages | `"Report"`, `["Report_p1", "Report_p3"]`, `"Report_images"` |
| `cleanLine(line)`, `hasText(text)`, `wordGap(before, after)` | ExportText.clean, hasText, gap | see above |
| `textBaseName(typed)` | ExportText.baseName | `"Report"` |
| `pagesListed(pages)` | ExportText.pagesListed | `"3,5-7"`, cut to 40 characters (`"1,3,5,…,399"`) |
| `textPreview(text)`, `canCopy(text)` | ExportText.preview, COPY_MAX_CHARS | the card's text (cut at a line break, never inside a character); whether Copy copies it (else `msg_text_too_long`) |
| `textOfLines(lines)`, `readingOrder(quads)` | ExportText.ofLines, ReadingOrder.of | lines `{ text, corners }` as text, columns one after the other |
| `exportPages(text, pageCount)` | PdfToolsViewModel.exportPages | the pages to convert, sorted; throws `PageSelectionError` |
| `chosenPages(text, pageCount)` | typedPages | the pages the previews show chosen (none while unreadable) |
| `tapPage(text, pageCount, index)` | PagesChoice's tap | the field's new text: the page added or taken away, sorted ("2,5-7") |
| `pagesLabel(text, pageCount)` | PagesChoice | `{ key: 'export_pages_all' }` or `{ key: 'export_pages_count', args: [3, 12] }` |
| `exampleImageName(typed, pagesText, pageCount)` | exampleImageName | `"Report_p3"`, for "Each image adds its page number: {1}" with `.jpg`/`.png` added |
| `defaultExportName(input)` | defaultName(PDF_TO_IMAGES_OR_TEXT) | the name field's first text: `"Report"` |
| `notedPages(pages)` | NotedPages | `{ count, listed }` or null |
| `progressLines(done, total, stage)` | PdfToolsViewModel.tell | `[{ key, args }]`, one a line |
| `exportNotes(outcome, { readScans })` | notesOf, exportNotesText | `[{ key, count, args }]` for `tp()` (or `{ key, args }` for `t()`), one a paragraph |

`exportNotes` gives, in order: the pages without text (`export_no_text_found` when text recognition
was on, else `export_no_text_off`), `export_ocr_failed_pages`, `export_scans_read`,
`export_forms_left_out`, `export_images_reduced`. The app's `export_no_text_lite` and
`export_none_lite` (Usugami Lite has no text recognition) have no use here: the web app has it.

## Strings

`UserError` keys thrown (the screen puts them in its namespace file; English from strings.xml):

| key | English |
|---|---|
| `export_page_failed` | Couldn't draw page {1}. Leave it out and try again. |
| `export_none_failed` | Text recognition failed, so these pages couldn't be read. Please try again. |
| `export_none_found` | No text was found on these pages. |
| `export_none_off` | These pages have no text that can be copied. Turn on "Read pages without text" to read them. |
| `pdf_import_failed` | (in `locales/en/common.js`) |
| `ocr_problem_download`, `ocr_problem_failed` | (from `engine/ocr.js`, see `docs/api/ocr.md`; in `locales/en/images.js`) |

Keys the helpers give: `export_progress_image` "Image {1} of {2}", `export_progress_text` "Getting
the text: page {1} of {2}", `export_progress_scans` "Reading pages without text: {1} of {2}",
`ocr_downloading`, `ocr_download_percent`, `ocr_download_note` (in `locales/en/images.js`);
`export_pages_all` "To convert: all
pages", `export_pages_count` "To convert: {1} of {2}"; the plurals `export_no_text_off`,
`export_no_text_found`, `export_ocr_failed_pages`, `export_scans_read`, `export_images_reduced`
({1} counts the pages, {2} lists them) and `export_forms_left_out`. Page-selection errors:
`pdf_pages_format`, `pdf_pages_range`, `pdf_pages_reversed` (in `locales/en/common.js`).

## Differences from the app

- The images and the text are kept in memory (`Uint8Array`s), not written to files: nothing is left
  behind when a run fails or is stopped, and `export_no_space` (storage full) never arises. A run
  of many Large pages holds all of its images at once.
- "Memory runs out" is a canvas the browser can't make, that draws nothing, or whose pixels can't
  be read or encoded, where the app catches `OutOfMemoryError`.
- The text is read from the view (what the previews show) rather than from the PDF itself, as the
  app reads it: Usugami's mark is outlines in both now, but PDFs the web app marked before 3.0.0
  have it as Helvetica text, and the view leaves it out. The view has the same pages and the same
  text otherwise.
- Pages are drawn by pdf.js, which draws comments and filled-in fields itself, where Android's
  renderer needs them drawn into a copy first; so a page read with text recognition always has
  them, and `formsOrComments` only names pages not read with it.
- The text is read glyph by glyph from pdf.js's operator list (through Redact's `pageGlyphs`), not
  by PDFBox; PDFBox's rules for words and lines are ported, and its measures of a font are read
  from the PDF (see above). What is left of the difference:
  - glyphs' positions and widths are pdf.js's (the PDF's widths, as PDFBox's);
  - a font that can't be matched to its dictionary, or a PDF pdf-lib can't read, keeps pdf.js's
    measures: a quarter of an em for its space until the page shows one, and half its box (or a
    standard font's) for its height;
  - the width a Type 1 or CFF program gives code 32 isn't read (only TrueType programs and Type 3
    procedures are): such a font with no space in its map or widths takes its average width;
  - a font's box missing from its descriptor is read from a TrueType program only, else the
    font's pdf.js measures are kept;
  - a glyph of a Chinese, Japanese or Korean CMap or collection that pdf.js has no Unicode for
    keeps pdf.js's reading (the app reads it through the collection's table, which isn't here), as
    does one of a composite TrueType font that isn't embedded (the app reads it through one of the
    phone's fonts).
  On the 29 PDFs checked against the app's PDFBox (2.0.27, its PageTextReader run on a desktop),
  among them Canva posters, an ebook and documents made with Word and Google Docs, every line is
  the same; right-to-left lines and writing down the page weren't in that check.
- Writing down the page is placed in its own direction by the glyphs' advance, so a column is one
  line from the start, where the app joins PDFBox's letter-a-line; the quarter-letter and
  half-letter rules are the same.
- The JPEG encoder is the browser's (its chroma subsampling may differ from Android's at the same
  quality).
- Text recognition is Tesseract (`engine/ocr.js`), not ML Kit or PaddleOCR, and reads pages drawn
  at 3000 pixels on their long side (its reading size) where the app draws them at 2600.
- `onProgress` gets the stage as a third argument; the other engines' `(done, total)` is the same.

## Tests

`tests/from-pdf.test.mjs` (about 30 s): the app's `PageExportTest.kt` in Node, and its
`PageExportDeviceTest.kt` in Chromium, Firefox and WebKit, with checks of its own: a
password-protected PDF (needed, wrong, right), damaged and unreadable files, Usugami's mark (not
read, not drawn, and seen where a view keeps it), the PNG's chunks, checksums, colour type and
rows, the JPEG's quantization table (quality 90), a page too big for the memory (a browser made to
refuse large canvases), cancelling while a page is drawn or as one starts, which annotations count
as form fields or comments, text recognition going away (every page after it fails), the ZIP of
the images, and, in Chromium, a scanned page read with the real text recognition. PDFs made to try
PDFBox's rules (kerning gaps, letter spacing, text rise, a heading and small print, tight leading,
fake bold, a ligature and a trailing space, a big glyph before a superscript, accents within,
beside and above their letter, a composite and a Type 3 font's own space, a short CapHeight, a
ToUnicode map without the digits, a composite font with neither map nor program, brackets in
Hebrew, a gap down a column) are checked against what PDFBox 2.0.27 itself read from them.
