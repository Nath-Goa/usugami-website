# Sign PDF (`engine/sign.js`, `js/tools/sign/`)

A port of the app's `data/Signature.kt` (the drawing, its smoothing and its picture),
`core/SignatureLayout.kt` (where it goes and how big), `PdfToolsEngine.sign`, and the screens
`ui/SignOptions.kt` and `ui/SignaturePad.kt`, with the sign parts of `PdfToolsViewModel.kt`.

A signature drawn by hand (finger, pen or mouse), in black or blue ink, goes on one page as a
picture with a see-through background: trimmed to the ink, 300 dpi (at most 2400 pixels on its
longer side), exactly where the preview put it on the page as it is shown (turned, cropped). Form
fields and comments under it become part of the page first, so it lies over them as the preview
shows. It is a picture of a handwritten signature, never a certified digital signature.

The signature stays for the visit, so another PDF can be signed without drawing it again; a reload
forgets it, unless "Keep my signature in this browser" is on (off at first; see below).

## Engine: `engine/sign.js`

No UI, no strings of its own. Plain inputs, so it can be called from tests with `runInPage`.

The signature and its place without pdf-lib are `engine/signature.js` (`Signature`, the layout
functions and constants, `renderSignature`, `traceSignature`, `signaturePathData`,
`drawSignature`, `inkColor`, `INKS` …); `engine/sign.js` re-exports all of it with `signPdf` and
the page frames, so either import works. The screen's `pad.js` and `placer.js` import only
`signature.js`; `index.js` loads `engine/sign.js` (pdf-lib) just after the screen shows and waits
for it when Sign PDF is pressed.

### `signPdf(input, options, hooks)` → `Promise<OutputFile>`

```js
import { signPdf } from '../../engine/sign.js';

const out = await signPdf(
  { name: src.name, bytes: src.bytes, password: src.password },        // password '' or absent: none
  {
    signature,                                  // a Signature, or { strokes: number[][], ink: 'black'|'blue' }
    page: 3,                                    // from 0
    placement: { centerX: 0.7, centerY: 0.85, width: 0.32 },   // shares of the page as shown; null: lower right
    name: 'Contract_signed',                    // optional; made safe, ".pdf" added; blank → "Signed"
  },
  { signal, onProgress: (done, total) => {} },  // total is 5 steps
);
// out = { name: 'Contract_signed.pdf', bytes: Uint8Array, type: 'application/pdf', pageCount: 4 }
```

- The placement is clamped to the page first (`clampPlacement`), as the screen clamps it, so a
  placement made for one page can be used on another.
- The picture is an RGB image of the ink's colour everywhere with an 8-bit soft mask (as PDFBox's
  LosslessFactory), drawn in a `q … Q` after the page's own content, which is itself kept in a
  `q … Q`. The page gets resources of its own (shared ones are copied first). Other pages are left
  as they are; the page count doesn't change.
- Annotations under the signature (not links or popups) are drawn into the page with Flatten PDF's
  `bakeUnder` (imported only when the page has annotations). If that fails on a damaged
  annotation, the annotations stay as they are and the signature is still added.
- The result has no password, unreferenced objects pruned, producer "Usugami" (`savePdf`).
- `signal` is checked between steps; aborting throws `CancelledError`.

Throws:

| Error | When | English text |
|---|---|---|
| `UserError('pdf_import_failed')` | not readable as a PDF, or no pages | Couldn't open that PDF. It may be damaged or unsupported. (`common.js`) |
| `UserError('pdf_process_failed')` | nothing drawn, no such page, or anything failing while drawing or saving | Couldn't process this PDF. Check the file and free storage. (`common.js`) |
| `PasswordError` (`.wrong`) | a password is needed, or the one given is wrong | (the screen opens PDFs with `core/pdfdoc.js`, which asks) |
| `CancelledError` | `signal` aborted | (say nothing) |

### The signature: `Signature`

```js
import { Signature } from '../../engine/sign.js';
let s = new Signature([], 'black');              // strokes in pad units: [[x0, y0, x1, y1, …], …]
s = s.plus([120, 250, 160, 230, 200, 260]);       // a new Signature with one more stroke
s = s.withInk('blue');                            // 'black' | 'blue' (anything else is black)
s.isEmpty; s.pointCount; s.aspect;                // aspect: width / height of the ink (1 when empty)
s.bounds;                                         // { x, y, width, height } of the ink, pen included; null when empty
s.cleared();                                      // no strokes, same ink
s.toJSON();                                       // { strokes, ink }
Signature.from({ strokes, ink });                 // from a plain object (null for nothing)
```

Immutable (frozen). The pad is `PAD_WIDTH` × `PAD_HEIGHT` units (1000 × 500).

### Drawing it

- `traceSignature(target, strokes)` → `[[x, y], …]` dots. Traces the app's smooth curve onto a
  canvas context or `Path2D` (`moveTo`, `quadraticCurveTo`, `lineTo`): from each stroke's first
  point it bends through each point to the midpoint between it and the next, then goes straight to
  the last point. One-point strokes are returned as dots, to be drawn as round as the pen's end.
- `drawSignature(ctx, strokes, color)` — strokes and dots on a 2D context in pad units (set the
  transform first), pen `PEN_WIDTH` (9 units) wide, round ends and joins.
- `signaturePathData(strokes)` → `{ line, dots }` — the same as SVG path data in pad units
  (stroke `line` with `stroke-width` 9, round caps and joins; fill `dots`).
  `signaturePathData([[0, 0, 10, 10, 20, 0]]).line` → `'M0 0Q10 10 15 5L20 0'`.
- `renderSignature(signature, widthPx)` → `{ width, height, alpha: Uint8Array }` — the picture
  trimmed to the ink, `widthPx` wide, one alpha byte per pixel (OffscreenCanvas, else a canvas).
  Throws `RangeError` when nothing is drawn.
- `inkColor(ink)` → `'#000000'` | `'#1a3c9c'`; `INKS` → `{ black: 0xff000000, blue: 0xff1a3c9c }`.

### Layout (SignatureLayout.kt), pure

All sizes in points on the page as shown; placements are `{ centerX, centerY, width }` as shares
of the page (from the left and top edges, as on a screen).

| Function | Returns |
|---|---|
| `inkBounds(strokes, penWidth = 9)` | what the smoothed strokes cover (curve extremes measured), `{ x, y, width, height }` or null |
| `widthRange(shownWidth, shownHeight, aspect)` | `[smallest, largest]` width share: half an inch on the longer side … as big as the page |
| `heightShare(width, shownWidth, shownHeight, aspect)` | its height as a share of the page's height |
| `defaultPlacement(shownWidth, shownHeight, aspect)` | lower right: 32% of the shorter side wide (at most 12% of the page tall), 8% from the edges |
| `clampPlacement(placement, shownWidth, shownHeight, aspect)` | width in range, moved as little as needed to be wholly on the page |
| `pdfArea(placement, shownWidth, shownHeight, aspect)` | `{ x, y, width, height }` from the shown page's bottom-left corner, y up |
| `pixels(widthPoints, heightPoints)` | `[w, h]` at 300 dpi, at most 2400 on the longer side |

`widthRange`, `defaultPlacement` and `pixels` throw `RangeError` for sizes that aren't positive.

```js
defaultPlacement(595, 842, 3);  // { centerX: 0.76, centerY: 0.9058…, width: 0.32 }
pdfArea({ centerX: 0.25, centerY: 0.25, width: 0.2 }, 600, 800, 2); // { x: 90, y: 570, width: 120, height: 60 }
pixels(180, 72);                // [750, 300]
```

Constants: `PAD_WIDTH` 1000, `PAD_HEIGHT` 500, `PEN_WIDTH` 9, `MIN_SIDE_POINTS` 36,
`DEFAULT_WIDTH` 0.32, `DEFAULT_MAX_HEIGHT` 0.12, `DEFAULT_MARGIN` 0.08, `DPI` 300,
`MAX_PIXELS` 2400, `MIN_STEP` 2 (pad units between kept points), `MAX_POINTS` 5000.

### The page as shown (PageFrame)

- `pageFrame(doc, index)` (a pdf-lib document) → `{ left, bottom, width, height, rotation,
  shownWidth, shownHeight, matrix }`: the crop box within the media box (inherited, written
  backwards or not, Letter when missing; an empty overlap uses the media box) turned by `/Rotate`
  (inherited; not a quarter turn → 0; negative → counted back), read exactly as pdf.js reads it, so
  the preview (pdf.js) and the signed page agree. `matrix` takes points on the shown page (origin
  bottom-left, y up) to the page's own coordinates.
- `frameOf(left, bottom, width, height, rotation)` — the same from numbers.
  `frameOf(0, 0, 595, 842, 90).matrix` → `[0, 1, -1, 0, 595, 0]`.
- `pageArea(m, x, y, width, height)` → `[left, bottom, right, top]` the rectangle covers once `m`
  takes it there.

## The signature in use and the stored one: `js/core/kept-signature.js`

A port of `data/tools/SavedSignature.kt`, `core/page/SignatureFile.kt` and the signature members of
`PdfToolsViewModel.kt`. It imports only `core/settings.js` (Settings and `main.js` load it).

| Export | What it does |
|---|---|
| `signatureInUse()` | `{ strokes, ink }` (or a `Signature`) for this visit, or null |
| `setSignatureInUse(signature, { confirmed })` | Puts it in use; with `confirmed` (the pad's Done) and the switch on, stores it. False when storing failed |
| `keepsSignature()` | the switch: `getSetting('sign.keep', false) === true` |
| `setKeepSignature(on)` | Off: the stored copy is removed before it returns, the one in use stays. On: stores the one in use; false when that failed |
| `openStoredSignature()` | With none in use and the switch on, takes the stored one into use (Sign PDF, as it opens) |
| `hasStoredSignature()` | whether a usable copy is stored (Settings' row) |
| `deleteStoredSignature()` | Settings: the copy, the switch and the signature in use |
| `tidyStoredSignature()` | `main.js`, at start: removes a copy left with the switch off, or a damaged one |
| `onStoredSignatureChange(fn)` | `fn()` after a change from another tab, or `deleteStoredSignature`; returns unsubscribe |

Storage, in `localStorage` and nowhere else:

- `usugami.settings`: `"sign.keep": true | false`, the switch.
- `usugami.signature`: `{"version":1,"ink":"black"|"blue","strokes":[[x0,y0,x1,y1,…],…]}`, points in
  pad units.

Rules:

- Nothing is stored unless the switch is on and the signature was confirmed with Done, or was in use
  when the switch went on. Turning on a switch that was off first removes any copy left behind.
- The switch is written before the copy is removed or written, and read back from storage before a
  write, so a page closed in between leaves at most a copy with the switch off, which the next start
  removes.
- Reading accepts only: at most 400,000 characters (checked before parsing), an object with exactly
  `version`, `ink` and `strokes`, a known version and ink, at least one stroke, each a non-empty
  list of an even count of numbers, at most 5,000 points, x 0 to 1000 and y 0 to 500. Anything else
  is deleted and counts as none. It never throws and nothing is logged.
- When storing fails (storage full or blocked) the copy stored before is removed too, the screen
  says `web_sign_keep_failed`, the switch stays on and the drawing stays usable.
- Other tabs (by the `storage` event): when the switch is turned off or the signature deleted, they
  forget the one they hold. A new one stored elsewhere, or a store that failed elsewhere, leaves
  theirs. A pad open on a signature deleted elsewhere closes. A copy found stored with the switch
  off (two tabs at once) is removed. A page brought back from the back/forward cache heard none
  of this, so on `pageshow` it reads the settings again, and keeps a drawing that has been in
  storage only if the switch is on and the stored copy is that same drawing (ink and strokes);
  otherwise, storage unreadable included, it forgets it. One never stored stays.

What this does not protect: any page of the same origin (the whole site) can read the key, as can
anyone using the browser profile, its developer tools, and extensions allowed on the site. It is not
encrypted. Removing it takes it out of the web app's reach; when the browser erases it from disk is
the browser's affair. A signed PDF holds the signature as a picture, also in Recent files.

## Screen: `js/tools/sign/`

| File | What it is |
|---|---|
| `index.js` | `mount(ctx)`; `keptSignature()` → the signature in use as `{ strokes, ink }` or null (tests use it). The form is the one-PDF host's look (`collapsible` from `../split/frame.js` for the sections that open and close) |
| `pad.js` | `openSignaturePad({ initial })` → `Promise<Signature|null>`; `closeSignaturePad()` |
| `placer.js` | `pageStrip({ src, selected, onSelect, label })` (the kit's page tiles), `signaturePlacer({ src, signature, page, placement, onPlacement })` → `{ el, controls, setPage, setSignature, placed, destroy }`, `signatureSvg(signature, { fit, cls })`, `NUDGE` (0.02) |
| `sign.css` | the tool's styles, classes prefixed `sign-`; colours only from `--u-*` tokens |

The form, as `SignOptions.kt` lays it out (px at 1x are the app's dp), in one column at most 560 px
wide and centred, at every width: the host's blocks 16 px apart (the file sheet, the Signature
block, the File name field). Inside the Signature block "Signature" is 16 px above its sheet
(`.sign-signature > .ui-section-heading`: the heading and the sheet share one `<section>` here, a
child of the column each in the app), the sheet of "Draw your signature" is a row at least 56 px
tall, the one with a signature a 72 px white panel with 12 px round it, and the note is 8 px under
the sheet. 16 px under the note is the switch row "Keep my signature in this browser" on a sheet of
its own (`.sign-keep`), always there. Once there is a signature a section opens 16 px under that (on
the ui spring), its items 16 px apart: "Page to sign" (tiles 72 px wide, 8 px apart, the page 64 × 84 on a tile),
"Place your signature" (the page at most `min(440, max(240, window height − 180))` px tall, the hint
8 px under it), and the Size and arrows sheet (16 px under the hint: "Size" and its slider in
16 × 4 px, a hairline, the four arrows 48 px each, centred, 4 px above and below). The chosen tile
(the last page at first) is lilac with a 2 px edge in primary; the page's signature has a dashed
frame (6 and 4, 1.5 px in the paper ink) 4 px out of its ink. The pad's guide line is drawn 72 % of
the way down its canvas, from 6 % to 94 % of the width, and its Ink swatches are the kit's 52 px,
4 px apart, 8 px after "Ink". `tests/sign.test.mjs` measures all of this at 412 px (`--geometry`),
the frame's dashes and the guide line by their pixels.

Flow, as the app's: Choose PDF (also drop or paste; a PDF dropped on the loaded screen replaces
it; `ctx.files[0]` opens at once, with `item.password` if Choose a tool asked for it) → the PDF's
card → "Signature" with "Draw your signature" (or the signature, to change) and the note that it
isn't a certified digital signature → once there is a signature: "Page to sign" (a strip of the
pages, the last chosen first; only for more than one page), "Place your signature" (the page drawn
by pdf.js with the signature on it: drag it, tap or click elsewhere to move it there, arrow keys on
the focused signature), "Size" (one step per percent, as it is read out), the four nudge buttons
(off against an edge with `aria-disabled`, so the one pressed there keeps the focus) → "File name"
(`<name>_signed`) → Sign PDF → "Working on your PDF…" (Cancel) → the result screen ("The new PDF
has no password." for a locked one). The result is a history step (`ctx.pushStep('result')`):
Back to editing keeps the page, the place and the name; the browser's (or a phone's) Back from the
result does the same, and Forward shows the result again; a reload on that step takes the step
back. Start over and removing the PDF keep the signature. When another tab turns the switch off or
deletes the signature, this screen goes back to "Draw your signature" (the preview and the page
strip with it). PDFs are opened with the screen's
AbortSignal (`openPdf(item, { password, signal })`), so a password dialog still open closes when
the user leaves; leaving while signing stops it and takes the progress dialog away at once. A PDF
that can't be opened is told about without its name, as the app's addPdfs does for one PDF. A
failed signing is said once the progress dialog has gone (a screen reader hears nothing outside
it). While a PDF opens, Choose PDF is off with `aria-disabled`, keeping the focus; a cancelled
password dialog gives it back there. The page is the screen's `<main data-main>` landmark, and the
empty card's drop zone goes with it, so the screen isn't kept in memory once left.

The pad: a full-screen dialog on the ground at every width (`SignaturePad.kt`'s dialog), titled
"Draw your signature" with a close button; its content keeps to the tool's column (the pad 2 : 1
and white, 12 px corners, at most 560 px wide, and low enough on a phone turned sideways to leave
room for the Ink row), then the Ink row (the two swatches, Clear) and Done, 480 px wide at most.
One finger, pen or mouse signs at a time; coalesced pointer events give smoother curves; points
closer than 2 pad units are dropped and at most 5000 are kept; Clear mid-stroke drops the rest of
that stroke; Done mid-stroke keeps it; closing (×, Escape) keeps the signature there was. The size
and nudge buttons sit on the Size and arrows sheet under the page, in the same column, on a wide
screen as on a phone (the old side-by-side layout is gone).

`hasUnsavedWork()` is true while signing and while an unsaved result shows.

## Strings (`locales/en/sign.js`)

From strings.xml: `pdf_sign_action`, `sign_signature`, `sign_draw`, `sign_change`, `sign_note`,
`sign_pad`, `sign_pad_hint`, `sign_ink`, `sign_clear`, `web_sign_done`, `sign_page`, `sign_place`,
`sign_place_hint`, `sign_preview_description` ("Your signature on page {1}"), `web_sign_size`,
`sign_size_description`, `sign_move_left|up|down|right`, `color_black`, `color_blue`.
Web only: `web_sign_pad_hint` ("Sign above the line with your mouse, pen or finger.", where the
main pointer is a mouse), `web_sign_place_hint` ("Drag the signature, or click where it should
go."), `web_sign_keys_hint` ("Arrow keys move it."), `web_sign_size_value` ("{1}%", read out by
the size slider), `web_sign_keep`, `web_sign_keep_detail`, `web_sign_keep_failed` (the switch).
Also used, from `common.js` / `kit.js`: `tool_sign`, `pick_pdf`, `file_name`,
`pdf_page_number`, `result_details`, `page_count`, `pdf_working`, `cancel`, `pdf_import_failed`,
`pdf_process_failed`, and the kit's own.

## Tests

`node tests/sign.test.mjs` (`--quick`: Chromium only, no screenshots; `--other`: Firefox and
WebKit only; `--back`: only the browser's Back and Forward over the result step and leaving while a
password is asked for, in the three browsers; `--geometry`: only the form's measures at 412 px, the pad's size and
what is drawn on it, a few seconds; `--saved`: only the kept signature, its storage rules and two
tabs).
