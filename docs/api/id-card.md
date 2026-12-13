# The ID card's page (`engine/images/id-card.js`)

The engine under Home's **ID card: both sides on one page** (`scan_id_card`): an ID card's front
and back (or its front alone, after **No back side**) on one page of the PDF, at the card's real
size. A port of the app's `IdCardLayout.kt`, `PageGroups.kt`, `Compressor.scaleFor` (with its
detail), `PdfExporter.writeCard` and `ImagePdfBuilder.addPage(drawings)`. No UI, no strings of its
own. Tests: `node tests/id-card.test.mjs` (about 13 s: everything in Chromium, the main PDF tests
in Firefox and WebKit too, among them a card's page in `buildImagesPdf`, see "In `buildImagesPdf`").
The screens (Scan document's ID card flow and the card's tile) are in `docs/api/images-ui.md`, "The
ID card scan".

```js
import {
  idCardLayout, cardScaleFor, cardPages, withAddedImage, addCardPage, buildIdCardPdf,
  CARD_LONG_MM, LARGE_LONG_MM, MIN_CARD_RATIO, GAP_MM, DETAIL,
} from '../../engine/images/id-card.js';
```

## What the page is, as the app makes it

- **Size.** A side's long edge is **85.6 mm** (`CARD_LONG_MM`, ISO/IEC 7810 ID-1: ID cards,
  driving licences, bank cards); its other edge follows from the side's own proportions as cropped.
- **A side whose shape isn't a card's.** When the sides' long-to-short ratio is, **on average**, under
  **1.48** (`MIN_CARD_RATIO`), they are a bigger document's, such as a passport's page, and both get a
  long edge of **125 mm** (`LARGE_LONG_MM`, ID-3). Each side keeps its own shape: a card's front
  (1.58) with a square back is 1.29 on average, so both are drawn 125 mm wide.
- **An upright side** (taller than wide, as shown) has its long edge down the page.
- **Order and place.** The front above the back, **10 mm** apart (`GAP_MM`), each centred across the
  page, the pair centred down it. The front alone sits in the middle of the page.
- **Page size, margins, orientation** are Images to PDF's (`pageSize`, `margin`, `orientation`).
  On paper the page is **portrait unless Landscape is chosen**: Auto is portrait for a card's page.
  When the sides and the gap don't fit inside the margins, all three **shrink by one factor** until
  they do (a passport's pages on A5 with the big margin); nothing is enlarged past the real size and
  nothing is cut. On **Fit**, the page is the sides at real size with the gap, plus the margin in
  proportion to the content as Fit pages have it, at least 3 pt a side.
- **Pixels.** With `compressPictures: false` each side keeps its own resolution, even when scaled to fit the paper. By default each side is shrunk for the width it is drawn at, keeping **twice** (`DETAIL`) the
  compression level's dpi (its print is small): a 1712 px wide side becomes 1011 px at Recommended,
  1348 at Less, 674 at Extreme; never enlarged.
- **Stored as Images to PDF stores a page** (build-pdf.js, `PdfExporter.loadPage`): with its look
  (black and white a bit a pixel, CCITT G4 or Flate; grayscale a grey JPEG; colour looks a JPEG),
  or the smaller of a JPEG at the level's quality and the original JPEG (stripped, sRGB), a small
  PNG/GIF/BMP/lossless WebP kept losslessly. Turned by its EXIF orientation and the user's turn.
- **In the PDF**: one page, `/Im0` the front and `/Im1` the back in its resources, drawn in that
  order (`q a b c d e f cm /Im0 Do Q` then `/Im1`), `/ProcSet [/PDF /ImageB /ImageC]`, the box with
  four decimals. A PDF of the card alone has Title, Producer and Creator `Usugami`, the two dates,
  no password.

**The sides come cropped.** The app crops a card's side exactly as it crops any page
(`PageCropper.findPage`, `PageCrop`): `crop.js`'s `findPageOnImage`, `startingCorners`, `isUsable`
and `cropImage`, as the Images to PDF model already uses them. Only the crop screen's hints differ
(see "For the screens").

## `idCardLayout(sides, settings?)`

Where the sides go (`IdCardLayout.compute`). `sides`: one or two sizes in pixels **as shown** (after
EXIF and the user's turn), front first, as `[width, height]` or `{ width, height }`. `settings`:
`{ pageSize, orientation, margin }` as `buildImagesPdf` takes them (defaults A4, portrait, none).
Returns one geometry per side, all with the same page box, as `computeLayout` gives them:
`{ pageWidth, pageHeight, imageX, imageY, imageWidth, imageHeight, imageTop }` in points, `imageY`
from the bottom, `imageTop` from the top. `RangeError` for no side, three sides, a size not above
0, or an unknown setting.

```js
idCardLayout([[1011, 638], [1011, 638]], { pageSize: 'a4' });
// [{ pageWidth: 595.28, pageHeight: 841.89, imageX: 176.31, imageY: 435.12, imageWidth: 242.65, imageHeight: 153.12, imageTop: 253.65 },
//  { …, imageY: 253.65, … }]
```

The editor's ID card tile draws its preview from this (the app's `IdCardPreview`): the page's
shape from `pageWidth / pageHeight`, each side's thumbnail at `imageX`, `imageTop`, `imageWidth`,
`imageHeight` (scaled to the tile), turned by the side's rotation.

## `cardScaleFor(shownWidth, placedWidth, compression, detail = DETAIL)`

The factor (≤ 1) a side is shrunk by: `shownWidth` pixels drawn `placedWidth` points wide keep
`detail` × the level's dpi. `scaledSize(w, h, factor)` (page-layout.js) gives the pixels.

## `cardPages(items, cardOf?)` and `withAddedImage(items, added, cardOf?)`

How a list of images makes pages (`PageGroups`). An image's **card number** is its `card` (or what
`cardOf(item)` returns); 0, `null` or none means it is not a card's side. The sides of one card
carry the same number and lie next to each other, the front first.

- `cardPages(items)` → `T[][]`: an image without a card is a page of its own; two neighbours with
  the same number are one page (a third starts a new page); a side alone is a page of its own.
  `[0, 7, 7, 0, 9]` → `[[0], [7, 7], [0], [9]]`; `[7, 0, 7]` → `[[7], [0], [7]]`.
- `withAddedImage(items, added)` → a new list with `added` right after the last image of its card,
  or at the end (no card, or its card has no image yet): Add back side puts the back right after
  its front, whatever came in meanwhile. `items` is left as it is.

The editor counts, sorts, moves and removes **pages**, so a card's two sides go together and the
front stays above the back (the app's `IdCardDeviceTest`): sort pages by their first image's name,
move and remove a page by any of its images, and count pages for "one PDF" and the suggested name
(one page: its first image's name, a card's front's).

## `addCardPage(doc, sides, settings?, hooks?)`

Adds the card's page at the end of `doc` (pdf-lib's `PDFDocument`, from `createPdf()`) and returns
`{ page, placements }`: pdf-lib's page and where each side went (`{ geometry, transform, matrix,
toPage }`, front first, as `buildImagesPdf`'s placements).

- `sides`: one or two, each as `buildImagesPdf` takes a page: `{ name, bytes?, source?,
  exifOrientation?, rotation?, look?, brightness?, contrast? }`.
- `settings`: `{ pageSize, orientation, margin, compression }`.
- `hooks.signal`: aborting stops with `CancelledError`, between the sides and inside a look.
- `hooks.onPage(doc, page, info)`: called once **per side**, front first, after the page is drawn.
  `info` is `buildImagesPdf`'s (`index` = the page's place in `doc`, `item`, `geometry`, `matrix`,
  `toPage`, `width`, `height`, `render()`) plus `side` (0 the front, 1 the back). `render()` gives
  the original picture at full size, decoding it again when the PDF's copy was decoded smaller.
  Text recognition's `addTextLayer(doc, page, recognition, info.placement, info.width, info.height)`
  works on each side of the same page (tested).

Each side is decoded once, no smaller than the largest it can be drawn (125 mm long), at the
nearest larger power-of-two reduction; its pixels go as soon as its picture is made, unless
`onPage` needs them.

## `buildIdCardPdf(sides, settings?, hooks?)`

A PDF of the card's page alone, as `buildImagesPdf` returns PDFs:

```js
const [file] = await buildIdCardPdf([front, back], { pageSize: 'a4', margin: 'small', compression: 'recommended' }, { onProgress, signal });
// → { name: 'ID_card_20261112_101500.pdf', bytes, type: 'application/pdf', pageCount: 1,
//     originalSize, images: [{ item: front, placement, page: 0 }, { item: back, placement, page: 0 }] }
```

`settings` as `buildImagesPdf`'s (`name`, `created` too). Named `settings.name` made safe, or else
after the front's name without its ending (blank: `Usugami.pdf`). `onProgress(done, total)` counts
images, as the app's does: `0/2`, then `2/2` once the page is made.

## Errors

| Thrown | When | English (strings.xml) |
| --- | --- | --- |
| `UserError('msg_image_unreadable', name)` | a side can't be decoded: damaged, empty, cut short, not an image (a PDF, with or without a password), HEIC as it comes in a browser without HEIC (Images to PDF decodes it on import) | `"{1}" could not be read` |
| `UserError('msg_out_of_memory')` | the browser runs out of canvas memory even at 1/32 of the size | `not enough memory for an image this large` |
| `CancelledError` | `signal` aborted | (screens ignore it) |
| `RangeError` | a programming error: no side or three, an unknown look, size, margin, orientation or compression, brightness or contrast beyond ±100 | — |

Both keys are in `locales/en/common.js`. As for Images to PDF, the screen shows them inside
`msg_convert_failed` ("Couldn't create the PDF: {1}").

## For the screens

The ID card flow, as the app has it (the 3.0.0 brief, Part E "The ID card flow"; the app's
`IdCardScreen.kt`, `IdCardTile.kt`, `MainViewModel` "ID card", `CropScreen.kt`), as
`js/tools/images/` does it (`docs/api/images-ui.md`, "The ID card scan"):

1. **Start** (Home's `scan_id_card`): a new card number from the same count as the pages' ids, so a
   card never takes another's number. The prompt (title `card_title`; its pane named
   `scan_pane_title` of the title and the heading) asks for the **front** (`card_front`,
   `card_front_hint`, `card_note`; buttons `add_from_camera`, `card_choose_image`; ✕ `cancel`), and
   says `card_adding` while the side is being added.
2. The side taken or chosen is added with the card's number and a name `ID_card_yyyyMMdd_HHmmss`,
   its crop screen opened as any page's (`findPageOnImage`, `startingCorners`), titled
   `crop_title` (Filters: `filter_title`) with `card_front` / `card_back` under it, with the card's hints:
   `card_crop_found` / `card_crop_not_found`, and `card_crop_not_a_card` while `isUsable()` is
   false. The front's crop and Filters start on **Original**; Filters ends with Next (front) or
   Done (back). Leaving the crop screen without cropping removes that side and shows its prompt
   again; Cancel or No back side while a side is still on its way: it isn't added.
3. The **back**'s prompt (`card_back`, `card_back_hint`, buttons and ✕ `card_no_back`): its crop
   and Filters start with **the front's look**. The back is added with `withAddedImage`.
4. The editor shows the card as **one tile**, `card_title`, its preview from `idCardLayout`; its crop
   button is a menu `card_crop_front` / `card_crop_back` when it has both sides; remove takes the
   card; no turn buttons (each side turns on its crop screen); a card with its front alone has
   `card_add_back`, which asks for the back starting with the front's look.
5. **Create PDF** groups the pages with `cardPages`, counts pages (not images) for "one PDF" and
   the suggested name, and makes the card's page with `addCardPage` (see below).

The strings, copied from the app's strings.xml: `scan_id_card` (in `locales/en/common.js`, Home's
button) and, in `locales/en/images.js`, `card_title`, `card_front`, `card_back`,
`card_crop_front`, `card_crop_back`, `card_front_hint`, `card_note`, `card_back_hint`,
`card_choose_image`, `card_no_back`, `card_adding`, `card_crop_found`, `card_crop_not_found`,
`card_crop_not_a_card`, `card_add_back`.

### In `buildImagesPdf` (build-pdf.js)

The app makes a card's page among the other pages of one PDF (`PdfExporter.export`): build-pdf.js
groups its pages with `cardPages(pages)` and, for a group whose first image has a `card`, calls
`addCardPage(doc, group, { ...layout, compression }, { signal, onPage })` instead of drawing one
image; progress then counts the group's images, `pageCount` counts groups, one PDF per page names
a card's PDF after its front, one page makes one PDF named as typed, and each `images` entry gets
`page` (its page's index), as the app's `PdfFile.images`. Text recognition after the PDF is made
(the images tool's `addTextLayers`) then writes each image's text on `pages[image.page]` and
counts a card's page once.

build-pdf.js does this. `tests/id-card.test.mjs` checks it as the app's `IdCardDeviceTest` does: an
ordinary page then a card in one PDF (two pages, `images[].page` `0,1,1`, progress `0,1,3`, one
image then two, the sides at the card's size) and one PDF per page (`Page.pdf`,
`ID_card_….pdf`, the card's original size); a card alone (one PDF named as typed, the same bytes
as `buildIdCardPdf`), a front alone among pages, two cards in a row and a card's sides parted,
`onPage` once per image with the card's `side`, and images whose `card` is 0 or `null` making the
same bytes as images without it.
