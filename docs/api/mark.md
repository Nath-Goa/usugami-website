# The Usugami watermark (`engine/page-mark.js`, `engine/mark-layout.js`, `engine/mark-glyphs.js`, `core/result-mark.js`)

The Android app's "Usugami watermark" (README: the result screen, FAQ "Does Usugami put a watermark
on my PDFs?"; CHANGELOG 4.0.1: the word as the banners write it, with the logo), ported from
`data/PageMark.kt`, `core/MarkLayout.kt` (`MarkStyle`, `MarkLayer`, `MarkLayout`),
`core/MarkGlyphs.kt`, `ui/ResultMarker.kt`, `ui/MarkCard.kt`, the result screen and its view models,
and `PdfToolsEngine.loadUnmarked` / `previewView` / `compressTo`, as of the app's 4.0.1.

What the user gets, as in the app:

- **Off unless turned on.** A switch at the top of the result screen, above the PDFs and Open, Share
  and Save: "Usugami watermark" / "Adds a small "Usugami" in the corner of each page, to support the
  app.". One setting for the whole app, kept in this browser (`localStorage`, through
  `core/settings.js`): every PDF made afterwards gets the mark until it is turned off.
- The word "Usugami" **as the app's banners write it** (Segoe UI Semibold, in the logo's deep purple
  #4A3F6B), **with the app's logo to its right** (the lilac circle, the disc and the sheet of paper,
  as `docs/icon.svg` draws them), in the **bottom-right corner of every page** of the PDFs just
  made, **upright and in the corner as the page is shown**, also on turned or cropped pages; at 30%
  opacity: small and faint unless changed. It is drawn as outlines, filled shapes rather than text,
  so a PDF's text search and copy, and screen readers, don't find the word; and no font is embedded.
  The opacity fades the word and the logo together (a transparency group), on the page and in the
  preview. Every page gets it, also pages a tool leaves as they were (the original Compress PDF
  keeps, pages Reorganize PDF only turns).
- **An earlier mark is drawn anew**: a PDF with the mark the web app wrote before 3.0.0 (the word as
  text in grey Helvetica Bold, as the app's 1.6.1 did) or the app's grey outlines (its 1.6.2 to
  4.0.0) gets the new one when the watermark is next changed or turned on for it, even at the same
  size and opacity; taken off, it leaves each page as it was.
- The **arrow** on the switch's row opens **Size** (0–100%: barely visible up to starting at the
  page's middle) and **Opacity** (10–100%: faint to solid), with the first page showing the mark as
  they move (faint while it is off). The PDFs change once a slider is let go.
- Turned on, off or changed, **the same PDFs change** after a moment (250 ms, so a quick run of
  changes rewrites them once), with a bar under the row ("Updating the watermark…"); meanwhile
  Open, Share and Save wait. **Turned off, they are the PDFs as they were made, byte for byte**,
  without making them again. A copy saved before a change stays as it was: the result counts as not
  saved again ("Not saved yet…", Start over asks), save again to keep the new version.
- With the switch on, the mark goes on as the result shows: "Adding the Usugami watermark…" (with
  "PDF 2 of 5" and the name for several) once that takes over 400 ms; its Cancel goes back to
  editing, as cancelling the run does in the app. A PDF that can't be changed is left as it is and
  "Couldn't change the Usugami watermark. Check that there is enough free storage." is said.
- **Marks never stack**: the tools take a mark off the PDFs they read (`loadPdf`), so what they make
  starts without it and gets the one the setting asks for, or none.
- The same objects and names as the Android app, so a PDF marked by either app can be changed or
  unmarked by the other.

## Strings (`locales/en/mark.js`, loaded at start by `main.js` and by `core/output.js`)

`mark_title` "Usugami watermark", `mark_detail`, `mark_adjust` "Watermark size and opacity" (the
arrow's name), `web_mark_size` "Size", `web_mark_opacity` "Opacity", `mark_percent` "{1}%",
`mark_preview_description` "Page 1 with the Usugami watermark" (the preview while on; while off it
is `pdf_page_number` "Page 1", kit.js), `mark_working` "Updating the watermark…", `mark_adding`
"Adding the Usugami watermark…", `mark_failed`. The English is strings.xml's.

## Settings (`core/settings.js`)

| Key | Value | Default |
|---|---|---|
| `mark.on` | `true` / `false` | off |
| `mark.size` | 0–100 | 20 |
| `mark.opacity` | 10–100 | 30 |

Read and written through `core/result-mark.js`: `getMarkSetting()` → `{ on, style }`,
`wantedMark()` → the `MarkStyle` when on, else `null`, `setMarkOn(on)`, `setMarkStyle({ size,
opacity })`, `onMarkSettingChange(fn)` → unsubscribe (one call for a change of several keys; also
for a change in another tab). `MARK_KEYS` names the keys.

---

## `engine/mark-layout.js` — pure (MarkLayout.kt), no pdf-lib

```js
import { MarkStyle, MarkLayout, markStyle, sameMark, mayCarryMark } from '../engine/mark-layout.js';
```

**`new MarkStyle({ size = 20, opacity = 30 })`** — whole numbers, `size` 0–100, `opacity` 10–100
(`MIN_OPACITY`); out of range is a `RangeError`. `style.alpha` (0.1–1), `style.equals(other)`,
**`MarkStyle.of(size, opacity)`** rounds and brings each into its range (settings, a PDF).
`DEFAULT_SIZE`, `DEFAULT_OPACITY`, `MIN_OPACITY` are exported.

**`markStyle(style)`** — a `MarkStyle` from a `MarkStyle` or a plain `{ size, opacity }`, or `null`
for `null`. **`sameMark(a, b)`** — both none, or the same size and opacity.

**`MarkLayout`** — sizes in font sizes (the word's), from the word's baseline's start: `TEXT`
"Usugami", `WIDTH` 5.247 (the word, a gap and the logo), `DESCENT` 0.235 (the "g"), `INK_LEFT`,
`INK_RIGHT`, `INK_TOP` 0.875 (the logo's circle), `MARGIN` 1, `MIN_WIDTH` (`WIDTH` × 0.0095: the
word in about a 5.6 pt font on A4), `MAX_WIDTH` (the mark starts mid-page), `MAX_HEIGHT` 0.25,
`LAYERS`; `MarkLayout.widthShare(size)` (geometric from `MIN_WIDTH` to `MAX_WIDTH`) and
`MarkLayout.place(style, shownWidth, shownHeight)` → `{ x, y, fontSize }`: the word's baseline's
start on the page as shown (origin bottom-left, y up), the mark one font size from the right and
bottom edges. A4 at the default size: about a 9 pt font (8.7). A page without width or height is a
`RangeError`. `MarkLayout.pdfMark()` → the PDF content that fills the layers, each in its colour
and opacity (`/L3 gs`, `/L4 gs`: `MarkLayout.pdfStateName(index)`), at a font size of 1, in the
font's units; its numbers are worked out in single precision, as the app's Floats are, so it is the
app's content to the last digit (the test pins its SHA-256).

**`MarkLayout.LAYERS`** — the mark's shapes (`MarkLayer`), painted in this order: the word in the
deep purple #4A3F6B; the logo's lilac #E8DEF8 circle, the deep-purple disc, the sheet in white at
0.55, the sheet's outline in the deep purple at 0.4. `layer.rgb`, `layer.alpha`, `layer.red` /
`green` / `blue` (0–1), `layer.draw(pen, fontSize = 1)`: its contours to `pen` (`moveTo`, `lineTo`,
`quadTo`, `close`; y up), to be filled by the nonzero winding rule.

**`engine/mark-glyphs.js`** — the outlines: the app's `core/MarkGlyphs.kt` (made by the app's
`tools/make_mark_glyphs.py` from Segoe UI Semibold 5.72 and `docs/icon.svg`) as JavaScript, its
numbers and outline strings unchanged: `UNITS_PER_EM` 2048, `ADVANCE`, `CAP_HEIGHT`, `X_MIN`,
`Y_MIN`, `X_MAX`, `Y_MAX`, `LAYERS` (`rgb`, `alpha`, `outline`: "M x y", "L x y", "Q x1 y1 x y",
"Z"). `tools/import-mark-glyphs.mjs` writes it from the app's file; not changed by hand. When the
app's outlines change, run `node tools/import-mark-glyphs.mjs` (`--check`: exit code 1 if the file
isn't the app's; `--app <folder>`: the app's repository, by default `../pdfer` next to this one).
`tests/mark.test.mjs` compares the two too when the app's repository is there. Licence: see
THIRD_PARTY_NOTICES.md, "The Usugami watermark's outlines".

**`mayCarryMark(bytes)`** — whether a PDF may have the mark, told by searching its bytes for
`/UsugamiMark` (the mark's streams' dictionaries are never compressed): `false` means it certainly
hasn't. Fast (a 100 MB PDF in well under a second); used to skip reading PDFs without a mark.

## `engine/page-mark.js` — the mark in a PDF (PageMark.kt)

Re-exports all of `mark-layout.js`.

| Export | |
|---|---|
| `unmark(doc)` → `boolean` | Takes the mark off a pdf-lib `PDFDocument`'s pages in memory and puts back what each page had (its very content object, its resources as they were); `true` if any page had it. `loadPdf` calls it. |
| `markPdf(bytes, style \| null, hooks?)` → `Promise<Uint8Array \| null>` | Brings a PDF to carry `style` (a `MarkStyle` or `{ size, opacity }`) on every page, or no mark for `null` (PageMark.apply): the new PDF's bytes, or `null` when it already does (nothing changed). The bytes given are never changed. `hooks`: `{ signal, onProgress(done, total) }`; aborting throws `CancelledError`. A PDF with a password, also one only restricted by an owner password, can't be changed: `UserError('mark_failed')` (as the app's PageMark throws for an encrypted PDF). Saved with `savePdf` (unreferenced objects pruned, producer "Usugami"). |
| `markDoc(doc, style \| null, hooks?)` → `Promise<boolean>` | The same on a pdf-lib document in memory, without saving; `false` when nothing changed. |
| `carriesMark(doc, style \| null)` → `boolean` | Every page has `style` once, where it goes on the page as shown now (a page turned or cropped since doesn't), and nothing else of the mark; with `null`, no page has any of it. |
| `hasMark(doc)` → `boolean` | Some page has some of it. |
| `unmarkPdf(bytes, { password?, signal? })` → `Promise<Uint8Array \| null>` | A copy without the mark and without the password, for previews (PdfToolsEngine.previewView: the tools' previews show pages as they come out); `null` when it has no mark. Throws as `loadPdf` does. |

Fast on big PDFs: pdf-lib reads and writes 1500 objects before letting the screen in, and the pages
are walked with a yield every ~16 ms (a 600-page PDF is marked in about 0.1 s in Node, a 1500-page
one in about 0.2 s in Chromium).

### What the mark is in the PDF (the app's structure, so either app can take off the other's)

All of it is marked with `/UsugamiMark` in a stream dictionary:

- one **form XObject** for the whole PDF: `/Type /XObject /Subtype /Form /BBox [-0.0219 -0.3354
  5.3471 0.9752] /UsugamiMark true`, resources `/ExtGState << /GS << /Type /ExtGState /ca alpha >>
  >>` and `/XObject << /Shapes ... >>`, content `/GS gs /Shapes Do` (a font size of 1, the word's
  baseline at the origin);
- in it, **the shapes** (`/Shapes`, compressed): `/Type /XObject /Subtype /Form`, the same box,
  `/Group << /Type /Group /S /Transparency /CS /DeviceRGB /I true >>` (painted on nothing, then
  onto the page: the opacity fades the shapes as a whole, so the logo's shapes don't show through
  one another), `/ExtGState << /L3 << /ca 0.55 >> /L4 << /ca 0.4 >> >>`, `/UsugamiMark true`,
  content `MarkLayout.pdfMark()`: `0.00048828125 0 0 0.00048828125 0 0 cm`, then for each layer
  `q [/Ln gs] r g b rg` its contours (`m`, `l`, `c`, `h`) `f Q`. No text, no font;
- before each page's own content a stream `q` (`/UsugamiMark true`), one for the whole PDF;
- after it a stream of the page's own: `Q q /Artifact <</Type /Pagination /Subtype /Watermark>> BDC
  a b c d e f cm /UsugamiMark Do EMC Q` (a pagination artifact, which screen readers pass over),
  whose `/UsugamiMark` is the marker: `/Version 3`, `/Size`, `/Opacity`, `/Matrix [a b c d e f]`
  (where it was drawn), `/Name` (the form's name in the page's resources), `/Was` (the page's
  `/Contents` as it was, when it had one), `/MadeXObjects true` / `/MadeResources true` (when it
  had to add them). A marker without `/Version` (the word as text: the web app before 3.0.0, the
  app's 1.6.1) or with another (2: the app's grey outlines, 1.6.2 to 4.0.0) isn't the mark asked
  for (`carriesMark` is false), so it is taken off and drawn anew;
- the form in the page's `/XObject` resources as `/UsugamiMark` (or `/UsugamiMark1`, ... when that
  name is taken by something else; pages sharing resources share the name).

Numbers are written with at most 4 decimals. Taking it off removes exactly these and puts back
`/Was` when the page's other content streams are still what it was, so the page is as before.

## `engine/pdf-common.js` additions

- **`loadPdf(bytes, { password, unmark = true, parseSpeed })`** — as before, and now takes
  Usugami's mark off what it loads (PdfToolsEngine.loadUnmarked), so every tool makes its PDFs of
  the pages as they were; `unmark: false` leaves it. A page tree too broken to walk is left to the
  tool. `parseSpeed`: objects pdf-lib reads per tick (its default when not given).
- **`wasUnmarked(doc)`** — `loadPdf` took a mark off this document.
- **`wasEncrypted(doc)`** — the PDF was encrypted when `loadPdf` read it (opened with a password, or
  only restricted by an owner password). pdf-lib forgets it once decrypted. Compress PDF keeps a PDF
  as it was only when neither is true (see compress.md).
- **`savePdf(doc, { prune, objectStreams, objectsPerTick })`** — `objectsPerTick`: objects pdf-lib
  writes per tick (its default when not given).
- **`saveProtected(doc, password, { objectsPerTick })`** → `Promise<Uint8Array>` — the PDF locked
  with `password` (AES-256, V 5, R 6, every permission, metadata too), written whole. The producer
  and the rest of the document stay as they are; a PDF/A is protected and is then no longer a valid
  PDF/A; a signature no longer holds, and its `/Contents` is encrypted like every other string.
  It takes the password as it is: check it first (`engine/password-rule.js`); only an empty one is
  refused here. **Warning: `doc` is changed in place, also when saving fails. Never save or reuse it
  afterwards** (no falling back to `savePdf`); load the source again for another try.
  Throws only `UserError('pdf_process_failed')`, without pdf-lib's words, and returns no bytes:
  empty password, a replacement in `lib/pdf-lib.js` not in place (`pdfLibIsMended()`), an object
  pdf-lib couldn't read, a document already protected or still encrypted, any other failure.

## `core/result-mark.js` — the result screen's part (ResultMarker, MarkCard)

**`new ResultMarker(files)`** — the mark on a result's OutputFiles: `marker.files` (the versions
showing, in order), `hasPdfs`, `isAt(style | null)`, `useKnown(style | null)` (shows at once a
version made before: a result shown again), `bringTo(style | null, { signal, onFile(i, n, name) })`
→ `{ changed, failed }` (all change together once done; cancelled, none), `firstMade()` (the first
PDF as made, for the preview). Each PDF is kept as it was made: a PDF that kept a mark from the
PDF it was made of (Compress PDF keeping an original that had one) is taken as a copy without it,
`keptOriginal: false`. A version with the mark is `{ ...made, bytes, keptOriginal: false }` (saved
anew, a PDF Compress kept isn't that PDF any more); without the mark it is the file as made, its
`keptOriginal` too. What is known of a file is kept (WeakMap) while the file is.

**`markCard({ setting, onOn, onStyle, page })`** — the card (`.ui-mark`): the kit's `switchRow` with
the arrow (`.ui-mark-arrow`, `aria-expanded`, `aria-controls`) before the switch, a 4 px slot for
the bar, and the panel: the page (`.ui-mark-page`, `role=img`, at most 150 × 200 CSS px in the
page's shape, at the screen's density up to 3, white A4 until drawn, white paper in either theme)
with the mark drawn on it as the PDFs have it (MarkCard's MarkPage: the same outlines, made at their
size there, painted on a canvas of their own and laid on the page at the opacity, so they fade
together as the PDF's transparency group does; a quarter as strong while the mark is off), and the
kit's two `slider`s. Side by side when the panel is at
least 400 px wide (container query), else the page above the sliders. `el.setSetting(setting)`,
`el.setWorking(b)`, `el.setEnabled(b)` (off while saving or zipping), `el.open(b)`, `el.isOpen`,
`el.sliders`, `el.arrow`, `el.row`, `el.preview`. Styles: `site/app/css/mark.css` (loaded by
`core/output.js`).

**`drawFirstPage(file, maxCss = 200)`** → `{ canvas, width, height }` — page 1 as shown, for the preview.

## `core/output.js` — `showResult` additions

No change is needed in the screens: every result with a PDF gets the switch.

- **`onReady(files)`** (new option) — called once (after `showResult` has returned) when the PDFs
  are as the setting asks, with the files as they show, in the order given; not when the user
  leaves first (Cancel on "Adding the Usugami watermark…"). Compress PDF works out its messages here
  (the app's `afterResult`).
- **`el.files`** — now a getter: the files as they show (with or without the mark). Open, Share,
  Save, Save as, Save to folder, the ZIP file and Recent files all use these.
- **`el.ready`** — a promise of those files once ready (as `onReady`).
- **`el.markCard`** — the card, or `null` when no file is a PDF.
- `details(file)` and the default line under each file ("Compressed from…", "Already compact…") are
  worked out from the version showing, and again when it changes.
- **Each row is the version showing**, from the start: a result shown again (Back to editing and
  the result again, the browser's Forward) shows its PDFs with the mark at once (`useKnown`), and
  each row's size, its line ("Already compact…" goes: a PDF saved anew isn't the original), its own
  Open, Share and Save, and its "Saved" mark are of that version, as the app's rows act on the
  `PdfFile` shown.
- The page's listeners for the setting (and for closing the tab while unsaved) hold the screen
  weakly: a result screen left without `destroy()` is freed, and stops following the setting.
- After a change: not saved any more (each file's "Saved" mark goes, "Not saved yet…" shows,
  closing the tab asks again), and Save to folder copies all files again.

```js
// Nothing changes for a tool; to say something about the PDFs as they come out:
resultEl = showResult(ctx.root, { files, zipName, onBack, onStartOver, onReady: (shown) => tell(shown) });
```

## Tests

`node tests/mark.test.mjs` (`--quick`: Chromium only): MarkLayoutTest ported (sizes, the corner,
the layers' colours, opacities, contours and bounds, the word's width, `pdfMark()`), and
`mark-glyphs.js` compared with the app's `MarkGlyphs.kt` when it is next to this repository (and
with what `tools/import-mark-glyphs.mjs` writes from it, character for character); the
engine in Node (PageMarkDeviceTest's pages: A4, Letter turned with a crop box, a blank page without
content or resources, shared and inherited resources, upside down, turned left; added, changed,
idempotent, taken off leaving content and resources as they were, a page turned or cropped since,
a mark written as text or drawn in grey drawn anew, a name taken by another XObject, a mark as the
Android app's 4.0.1 writes it, `loadPdf`, passwords, 600 pages). Each marked page is read as a
viewer draws it (PageMarkDeviceTest.fills: a small reader of the content streams, forms and
transparency groups): the mark once, each shape in its colour and opacity, in a group at the
style's opacity, reaching where its outlines go, its "U" where it starts. pdf.js draws the marks in
Chromium, Firefox and WebKit (not text; where its outlines reach on the page as shown, in the
purple's hue, faint; the disc faded with the rest, not showing the circle under it; solid and
upright at the largest; gone once off; pictures in `tests/output/mark-page-*.png`); the result
screen at 412 × 915 and 1280 × 800 in the three browsers (switch, arrow, sliders, preview,
remembered after a reload, saved, shared and zipped bytes with the mark, the PDFs as made once
off); the preview at a density of 3 as pdf.js draws the PDF showing, the disc faded with the rest,
faint while off, the same in the dark theme (pictures `tests/output/mark-preview-*-light.png` and
`-dark.png`); cancelling, a failure, a result shown again (each row's size, line and own Save of
the marked version), a change in another tab; Reorganize PDF in the app turning a page with the
mark on. Compress PDF's part is in `tests/batch-ui.test.mjs`.
