# PDF to images or text's screen (from-pdf-ui)

Files:

| File | What it is |
|---|---|
| `site/app/js/tools/from-pdf/index.js`, `from-pdf.css` | The screen (`#/tool/from-pdf`) on the one-PDF host |
| `site/app/locales/en/from-pdf.js` | Its strings, and the engine's |
| `tests/from-pdf-ui.test.mjs` | Its tests (`node tests/from-pdf-ui.test.mjs`, `--quick`: Chromium only, no screenshots; `--others`: Firefox and WebKit only) |

Ported from the app's `FromPdfOptions.kt` (FromPdfOptions, PagesChoice, exampleImageName,
runExportImages, runExportText, exportPages, tell, notesOf), `FromPdfResult.kt` (exportNotesText;
the Text card is the kit's) and `ConvertSheet.kt`'s OcrProblemDialog. The host is
`tools/split/frame.js` (`docs/api/organize-ui-a.md`, "The one-PDF host"); the work is
`engine/from-pdf.js` (`docs/api/from-pdf.md`), loaded while the PDF opens; the result is the kit's
`showResult` (`docs/api/kit.md`).

## What the screen does

After the file sheet (picture 75 for images, 75b for text):

- **Convert to**, a heading over a sheet holding the segmented track **Images** | **Text**.
- For a PDF of more than one page, **Pages**: the field ("Leave empty for all pages…"), 8 px
  under it "To convert: all pages" or "To convert: 3 of 12" in titleSmall (said politely as it
  changes; none counted while what is typed can't be read), and 12 px under that the row of pages
  as Split's (one row scrolling sideways, 105 px tiles, the chosen framed, up and down staying in
  the row). A tap adds or takes out a page and writes the pages in page order ("1,3,5"); a tap
  leaves text that can't be read as it is. A PDF of one page has none of this.
- **Images** (a section): Format (JPG | PNG) and Image size (Small | Medium | Large), each a track
  on the ground with what the choice means under it, the track described by it.
- **Text** (a section): the note; a sheet with **Read pages without text** (on at first) and,
  while on, the **Text language** chip (the app's language, else English). The web app reads
  scans, so Usugami Lite's line never shows.
- **File name**: the tool's own field (the host's is not shown, `suffix()` is null), ending in
  ".jpg", ".png" or ".txt" as chosen (changed in place: what is typed and the focus stay); for
  images, under it, "Each image adds its page number: Report_p3.jpg", following each key typed
  and the pages chosen (a long name cut as the files are), and describing the field.
- The main button: **Convert to images** or **Convert to text**, always on with a PDF.

Kept for the next PDF, as in the app (its `rememberSaveable` without the PDF as key): Images or
Text, the format, the size, the switch and the language. The pages and the name start again with
each PDF (the name from `defaultExportName`: the PDF's own, "Report"). Everything starts again
with the tool opened afresh.

Running it:

- Pages typed wrongly: said in a snackbar ("Pages must be between 1 and 5."), nothing made.
- The working dialog after 400 ms: its bar, and the line under it from `progressLines`: "Image 3
  of 40", "Getting the text: page 2 of 9", "Reading pages without text: 1 of 2", or, while text
  recognition downloads, its three lines (the bar empty while its size isn't known). Cancel
  stops it and says nothing.
- **Images**: the result of the images ("Your images are ready"), each with its size alone (no
  "1 page"), no watermark card; their ZIP is `Report_images.zip`. The note of a page that got fewer
  pixels.
- **Text**: the text file ("Your text file is ready", its size alone) and the Text card with Copy
  and Show more; the notes, each a paragraph: pages without text (and why: the switch off, or
  nothing found), pages text recognition failed on, pages it read, form fields and comments left
  out. No page chosen has text: "These pages have no text that can be copied…" (switch off), "No
  text was found on these pages." or "Text recognition failed…", in a snackbar, nothing made.
- Text recognition that can't start (its data can't be downloaded, or it fails to start):
  nothing made; once the working dialog has gone, "Text recognition isn't available" with why
  and "To get only the text that can be copied, turn off "Read pages without text" and try
  again.", and OK (the focus back on the main button).
- Nothing on the result says "The new PDF has no password." (the app says it only when every file
  is a PDF).
- Back to editing (the arrow or the browser's Back) shows the form as it was.

## The tool module

`index.js` exports `mount(ctx)` (the core contract, through `mountPdfTool`), and
**`fileSuffix(kind, format)`** → `'.jpg' | '.png' | '.txt'` — the ending of the files made.

What `build` returns has, besides the host's fields, the getters `kind`, `pages` and `name` (for
tests and the screen's own checks).

## Strings

`from-pdf.js`, every one the app's: `pdf_to_images_or_text_action`, the `export_…` keys the screen
shows (Convert to, Pages, Format, Image size and their lines, the actions, the text note and switch,
the name hint) and those the engine gives or throws (`export_progress_*`, `export_page_failed`,
`export_none_*`, `export_text_ocr_retry`, the notes `export_no_text_off`, `export_no_text_found`,
`export_ocr_failed_pages`, `export_scans_read`, `export_forms_left_out`,
`export_images_reduced`). Text recognition's own strings (`ocr_language`, `ocr_english`…, the
download lines, `ocr_problem_*`) are `images.js`'s, which the screen loads besides its own.
`file_name` is kit.js's; the result's are common.js's.

## Differences from the app

- The file sheet has the host's "Choose another PDF" foot (a web extra of the host).
- The Text language chip offers the eight languages the web app reads (`engine/ocr/languages.js`: the app's seven and Italian). In Arabic, which is not read, it starts on English, as in the app.
- The problem dialog never shows the app's Google Play help line (`ocr_problem_help`): the web
  app's text recognition comes from this site.

## Tests

`tests/from-pdf-ui.test.mjs` (about 30 s quick, 70 s whole): the strings against strings.xml;
by touch at phone size and by mouse at desktop size (Chromium; Firefox and WebKit at desktop
size): the form at first, pages typed and tapped (counted, framed, sorted, half-typed left alone),
a page past the end, the name's example following the name, three JPEGs of chosen pages read back
(names in page order, pixels, which page each shows), their ZIP, back from the result as it was,
JPG and PNG at each size read back (pixels, PNG without alpha), Text (label, ending, note, switch,
language), the text read back and the card's Copy, the note of a page without text, no text at
all, the next PDF keeping what to make but not the pages or name, a one-page PDF, 320 px. At
desktop size also: the tracks by the keyboard, the ending changing while the name keeps the focus,
the field described by the example, the browser's Back, the form fields note, a page too big for
its pixels, Cancel while images are made, the example following the pages chosen (a long name
cut for the longest page number, typed and tapped), a PDF with a password; and in Chromium the real text
recognition: its data blocked (the dialog, after the working one, the focus back), then a scanned
page read and a drawing found without text (both notes), and no text found at all.
