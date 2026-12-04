# Document info's screen (document-info)

Files:

| File | What it is |
|---|---|
| `site/app/js/tools/document-info/index.js`, `document-info.css` | The screen's options and its work (`#/tool/document-info`) |
| `site/app/locales/en/document-info.js` | Its strings (23 keys of the app's `strings.xml`, none of them `web_`) |
| `site/app/js/engine/docinfo.js` | What it reads, keeps and saves: `docs/api/docinfo.md` |
| `tests/document-info-ui.test.mjs` | Its tests (`node tests/document-info-ui.test.mjs`, `--quick`: Chromium only, no screenshots; `--others`: Firefox and WebKit only). Screenshots go to `.tmp/document-info-ui/screens/`. |

Ported from the app's `DocumentInfoOptions.kt` (the form, `InfoFields`, `AboutPdf`, `AboutRow`, `WellNote`,
`runDocumentInfo`), `DocumentInfoState.kt` (the engine's `InfoForm` is its port) and the 3.0.0 brief's
"Document info" (picture `pictures2/73`). It is built on the one-PDF host (`tools/split/frame.js`,
`docs/api/organize-ui-a.md`, "The one-PDF host"): the top bar, Choose PDF, the file sheet, **File name**
(`Report_info`, from `engine.defaultInfoName`), the action bar, the working dialog and the result are the
host's.

## What the screen does

After the file sheet, a column with 16 px between its blocks (`.docinfo`):

1. **While the PDF's info is read** (`readDocumentInfo`, started when the PDF is chosen and aborted when it goes):
   the kit's indeterminate bar and, 8 px under it and 8 px in, "Reading this PDF's info…" (the bar is named by
   that line).
2. **A signed PDF**: its note in a well (`wellNote`, "This PDF is digitally signed…").
3. **Four fields**, prefilled from the PDF, each a well field in the kit's `textField`: **Title** (up to 3 lines),
   **Author** (1, capital letters on words), **Subject** (3), **Keywords** (4, "Separate keywords with commas."
   under it). A text area is one line (56 px, as the one-line field) until its text takes more, then grows by a
   line each time up to its lines and scrolls (`fit` in `index.js`; the kit's `textField` has no such option),
   and follows its width. Each holds its own text; what is kept for the form is `InfoForm.setText`'s (cleaned,
   cut, forgotten when it is what the PDF has).
   - **Enter** (and Shift+Enter, and a keyboard's own line break, seen as `beforeinput`) never puts a line break in: it moves to the next field, and in the last
     one it closes the keyboard on a touch screen (`pointer: coarse`) and does nothing on a computer, where
     blurring would throw the focus to the page. A break pasted or typed otherwise becomes one space per run
     (`infoTyped`, the caret kept after what it was after) and the text is cut to 2000 characters.
   - A value longer than a field takes (`info.cut`) says "This is too long to show in full. If you change it,
     only what you see here is kept." under its field (in the keywords' place of their hint), not once Remove
     all info is chosen. Changing it keeps only what shows; changing another field leaves it whole.
4. **About this PDF** (the host's heading, 8 px above and none below), then a sheet of six rows divided by
   hairlines inset 16 (a `<dl>` with the kit's `ui-surface ui-divided`): Created, Changed, Made with, Pages,
   PDF version, File size, each 16 × 12 px, the label (bodyMedium, `onSurfaceVariant`) at the start, 16 px of
   room, the value (bodyMedium) at the end. Dates as `Intl` shows a medium date with a short time in Usugami's
   language (the PDF's own words for one that isn't a date, "yesterday"); Made with the creator and the producer
   (one name when both say the same, ignoring case; two by `docinfo_made_with_both`); "Not set" for a missing
   value.
5. **Remove all info**, a paper button with `error` text at the start of the column, and 4 px under it, 8 px in,
   what it does (bodySmall; the button is described by it). Once pressed, a well note takes its place (padding 16
   at the start and top, 8 at the end, 4 below): "All info will be removed when you save. You can still type a
   new title, author, subject or keywords." with a quiet **Undo** at its end. The fields are emptied (what was
   typed is kept for Undo) and those of Created, Changed and Made with that have a value read "Will be removed"
   (a row with none keeps "Not set"). **Undo** brings back the fields as they were before it, what was typed
   after it forgotten. Web only: the focus goes to Undo (the button it was on has gone) and, after Undo, back to
   Remove all info; the note is said once by a screen reader (`announce`).
6. The main button **Save PDF** (the tool's own words) is on once something differs: a field typed (compared
   cleaned, so a space or the PDF's own text put back is no change) or Remove all info chosen
   (`InfoForm.changed`).

**Saving** (`engine.saveDocumentInfo` with the form's change and the File name): the result's notes say
`docinfo_xmp_dropped` when extra info in the PDF couldn't be read and was left out, and the host says
`pdf_password_removed` for a PDF that had a password. Back to editing shows the form as it was left; Start over
or another PDF starts a new form.

**What is kept for one PDF**: the form is made anew by `build` for each PDF (`new InfoForm()` in `build`), so a
second PDF starts with its own info, no Remove all info and no typed text; a PDF replaced while the form has
changes asks "Discard your changes?" first (`unsaved()` is the form's `hasUnsavedWork`, which the router's leave
question also reads).

## The tool module

`index.js` exports `mount(ctx)` and nothing else; `build(src, { engine, refresh })` returns the host's tool
object (`nodes: [column]`, `ready`, `unsaved`, `prepare` = `form.change()`, `run`, `destroy`; a getter `form` for
tests).

## Where it differs from the app

- **A PDF whose info can't be read** (the app says so and puts the PDF away): here it says
  "Couldn't open that PDF…" in a snackbar and in a well note in the form's place, Save stays off, and the PDF stays
  on its sheet, which has its ×. The host gives a tool no way to put its PDF away (see "Needed elsewhere" in the
  report).
- **What was typed isn't kept across a reload of the page** (the app keeps it in the saved state of the view
  model); it is kept across the result, Back and the file picker, and the router asks before it is let go.
- **Enter in the last field** closes the keyboard only on a touch screen (see above).
- **The note after saving** is a note on the result screen, not a message shown over it.
- **Dates** follow Usugami's language's 12 or 24 hour clock, not the phone's setting, which a browser doesn't tell.
- **The signed check** reads the bytes picked, not an imported copy (`docs/api/docinfo.md`, "Where it differs from
  the app").
- Web extras: the file sheet's "Choose another PDF" (the host's), the focus given to Undo and back, the
  announcement of the Remove all info note.

## Tests

`tests/document-info-ui.test.mjs`: by touch at phone size and by mouse and keys at desktop size in Chromium
(the second half, signed, locked and packet cases, in both), by mouse and keys in Firefox and WebKit (the first
half). The PDFs are read back with pdf-lib, and the file's own bytes searched for what Remove all info must
have taken out. It looks for how things go wrong more than for what each option does: a second PDF that
inherits the first's typed text or its Remove all info (both ways), Keep and Discard when a PDF is replaced, a
space or the PDF's own text typed back being no change, line breaks pasted and Enter not reaching the text, a
title of 2500 characters saved whole when only the author changed and saved cut once it was touched, the
signed note left on the next PDF, a locked PDF whose trailer is in a cross-reference stream (its info read,
its password gone from the new PDF), info an XMP packet holds only under another name shown and gone from the
file once changed, an unreadable XMP packet dropped and said, Remove all info leaving only the typed title,
Back to the form as it was left, and an info read that fails.
