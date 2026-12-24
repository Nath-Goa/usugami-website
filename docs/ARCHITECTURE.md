# Usugami website: architecture

The site has two parts, both static files in `site/`:

- **Website pages**: Home (`site/index.html`), Download (`site/download/`), Privacy (`site/privacy/`),
  and a page for each tool (`site/merge-pdf/` and so on, written by `tools/build-tool-pages.mjs`).
  Plain HTML and CSS; see `docs/website.md`.
- **The web app** (`site/app/`): Usugami's tools in the browser, on phones and desktops. It does
  what the Android app does (`C:\Users\Nathan\OneDrive\Desktop\pdfer`, read-only: never change
  anything there), with the same tools, options, wording and behaviour, as close as a browser
  allows. Files are processed on the device and never uploaded.

The Android app is the specification. Its Kotlin is in `pdfer/app/src/main/java/io/github/nath_goa/usugami/`
(`ui/` screens and view models, `data/` engines, `data/office/` converters) and
`pdfer/core/src/main/java/io/github/nath_goa/usugami/core/` (pure algorithms, with unit tests in
`pdfer/core/src/test/`). Its English strings are `pdfer/app/src/main/res/values/strings.xml`. Its
README describes every feature. When porting, read the Kotlin and port its logic and its edge
cases; don't reinvent them.

## Rules

- **No outside requests.** No CDNs, outside fonts, analytics, trackers or cookies. Every file the
  site uses is served from `site/`. Links to other sites (GitHub, F-Droid, Obtainium, Buy Me a
  Coffee) are fine as ordinary `<a href>` links: the "Buy me a coffee" button is such a link, drawn
  by the site's own CSS, never Buy Me a Coffee's script. Every HTML page starts its `<head>` (right after `<meta charset>`)
  with a `Content-Security-Policy` `<meta>` from `default-src 'self'` that names no other host,
  so the browser blocks anything else. `node tools/check-site.mjs --require-csp` (as CI runs it)
  checks this, and prints the hash to put in `script-src` when an inline script changes.
- **Relative URLs only.** Never start a path with `/`. The site must work at the root of
  usugami.com and in a sub-folder (`https://nath-goa.github.io/usugami-website/`, or
  `node tools/serve.mjs --prefix usugami-website`). In JavaScript, build URLs with
  `new URL('relative/path', import.meta.url)`. No `CNAME` file.
- **Browser storage**: `localStorage` for settings (`usugami.settings`) and, only while "Keep my
  signature in this browser" is on (`sign.keep` among the settings, off at first), the signature
  (`usugami.signature`); IndexedDB for Recent files (all always
  wrapped in try/catch, as they can be unavailable); and, in the browser's cache, the service
  worker's offline copies of the site's own files and the files shared to the app, which wait there
  until the app has read them (`docs/api/shell.md`). All of it is local to the device and described
  on the Privacy page, which comes first when a new kind of storage is added (`tests/site.test.mjs`
  fails if the code uses one the page doesn't describe). The app also asks the browser to keep what
  it stores (persistent storage), which changes nothing about what is stored. Nothing else is
  stored.
- **No build step.** Native ES modules (`<script type="module">`), plain CSS. Libraries are
  vendored into `site/app/vendor/` by `npm run vendor` (committed). Import them only through the
  wrappers in `site/app/js/lib/` (`pdf-lib.js`, `pdfjs.js`, `fontkit.js`, `fflate.js`, `tesseract.js`).
- **Phones first, desktops too.** Layouts start at 320 px wide and grow: wider screens get more
  columns, side-by-side panes, hover states, drag-and-drop of files and keyboard shortcuts. Touch
  targets are at least 48 px. Works in current Chrome, Edge, Firefox and Safari (desktop, Android,
  iOS).
- **Accessible.** Real buttons and labels, `aria-*` where needed, visible focus, keyboard use
  everywhere (including reordering pages), `prefers-reduced-motion`, contrast as in the tokens.
- **Fast.** Load only what a screen needs (tool modules, vendor libraries, fonts and OCR data are
  imported on demand). Keep the main thread responsive during long work: `await yieldToUI()`
  between pages and show progress.
- **The Android app's languages**, nine in all (the app's since 4.3.0): English, French, Spanish,
  Hindi, German, Portuguese (Brazil), Indonesian, Italian and Arabic, chosen on the first launch and
  in Settings (see Strings). Arabic is written right to left (see Right to left);
  text recognition reads eight of them, not Arabic.
- Style: 2-space indent, semicolons, single quotes, `const`/`let`, JSDoc on exported functions,
  short comments that say why. No frameworks. No TypeScript.
- Never commit or run git commands that change history; the maintainer commits.

## Layout of `site/app/`

```
site/app/
  index.html              the app shell (loads js/main.js)
  manifest.webmanifest    installable app; share_target (Share to Usugami), file_handlers (Open
                          with: the reader) and shortcuts (Scan, Images, Merge, Compress)
  sw.js                   service worker: works offline, receives shared files
  css/app.css             the shell: page basics and its own screens (uses ../../assets/css/tokens.css)
  css/components.css      the kit's parts (js/core/ui.js, pagegrid.js, output.js, batch.js)
  css/mark.css            the Usugami watermark's card on the result screen
  icons/                  the installed app's icons and the icons of its four shortcuts
  js/main.js              boot
  js/lib/                 vendor wrappers (done)
  js/core/                app framework: dom, i18n, settings, router, ui, icons, files, pdfdoc,
                          pagegrid, output, batch, recent, names, search, errors, tools, coffee,
                          print, share-inbox (shared and opened files, launcher shortcuts),
                          result-mark (the Usugami watermark's switch and card on the result screen),
                          kept-signature (Sign PDF's signature in use, its switch and the stored copy)
  js/screens/             the shell's own screens:
    home.js, recent.js    Home, Recent files
    settings.js           Settings (language, appearance, source code, donate, About)
    choose.js             Choose a tool, for PDFs shared to or opened with the app
    about.js              About: the version, the privacy sheet, the links and the copyright line
    licenses.js           Open-source licenses: each library, font, icon set and data file the web app
                          is built with, its license text and its project page
    language.js           the first launch's language choice (#/language)
    donate.js             Donate (Buy Me a Coffee)
    sponsors.js           GitHub Sponsors, the other way to donate
    section.js            a block of a screen that opens and closes "as a section" (Motion.kt)
  js/engine/              processing without UI (may use canvas/OffscreenCanvas):
    pdf-common.js         loadPdf / savePdf / saveProtected / needsPassword / createPdf /
                          pruneUnreferenced (done)
    protect.js            Protect PDF: a copy with a password, or without one (Protecting.kt)
    password-rule.js      which passwords Protect PDF takes (the app's core/PdfPassword.kt), without
                          pdf-lib; password-tables.js holds its Unicode tables, made by
                          tools/build-password-rule.mjs (which asks the app's compiled rule, through
                          tools/password-rule/PasswordRule.java): don't edit by hand
    page-selection.js     "1,3,5-8" and "1-3;5;7-9" parsing (PdfPageSelection.kt)
    page-choice.js        Reorganize PDF's selected pages, known by keys that stay with them
                          (PageChoice.kt)
    organize.js           split, merge, reorganize (which also turns and removes pages)
    cleanup.js            really removing what deleted pages used (PageCleanup.kt, XObjectCleanup.kt)
    compress.js           Compress PDF; compress/ holds its parts: placements and image sizes,
                          reading streams and images, the time budget and Black and white (gray*.js)
    flatten.js            Flatten PDF; flatten/ holds its parts: form fields and their fonts and
                          encodings, annotations and where their appearances go, the page tree
    redact.js             Redact PDF; redact/ holds its parts: boxes, Find text's glyphs and page text,
                          pages as pictures, hidden content and other leaks, fonts (what they
                          forget; renumber.js with reordering.js, tokens.js and sha256.js numbers
                          again those that number their letters by first use, loaded only for a
                          PDF with a font of a kind of kinds.js, and for a Type 3, CFF or Type 1
                          font renumber-type3.js, renumber-cff.js (with cff-reordering.js) or
                          renumber-type1.js (with type1-reordering.js), each loaded only for a
                          font of its kind; named-glyphs.js cuts, and numbers again, the program
                          of a TrueType font that names its letters, loaded only for one), names (the
                          file's, of layers and places), what still leads to what went
    stamps.js             page numbers, watermark; stamps-layout.js is their part without pdf-lib
                          (where they go, the choices), all a screen needs until a PDF is made
    edit.js               Edit PDF's engine (Annotate saves with it); edit/ holds its items and
                          their geometry, drawing, history (Undo, Redo), text and pictures
    fill-form.js          Fill PDF form, sharing the field tree and appearance code with Flatten;
                          form/ holds which fields can be filled, what a field takes, what is on or
                          picked and how its look and rows are laid out (the app's core/form),
                          without pdf-lib or the DOM; Flatten reads buttons and choices with it too
    sign.js               Sign PDF; signature.js is its part without pdf-lib (the drawing, where
                          it goes and how big)
    layout.js             Page layout (Crop, Pages per sheet); layout/ holds its geometry, which
                          the screen shares, and how a page's content is read
    docinfo.js            Document info: a PDF's title, author, dates and hidden info, read,
                          changed or removed (DocumentInfo.kt)
    from-pdf.js           PDF to images or text; from-pdf/ holds the sizes, names and page choice
                          (export.js), page text, the PNG writer and the fonts' space widths
    mark-glyphs.js        the Usugami mark's outlines, made by tools/import-mark-glyphs.mjs from the
                          app's MarkGlyphs.kt: don't edit by hand
    mark-layout.js        the mark's look and place (MarkLayout.kt), without pdf-lib
    page-mark.js          puts the mark in PDFs, changes it or takes it off (PageMark.kt)
    ocr.js                text recognition → invisible text layer (PdfOcr.kt); ocr/ holds the
                          languages, loading the engine, the page picture, the lines read and the
                          text layer
    reader/               the reader's arithmetic and text: geometry.js, text.js (a page's glyphs for
                          selecting), selection.js, search.js and found.js (Find text)
    text/                 fonts, text layout and a canvas-like PDF drawing surface
    images/               decoding, page detection, crop/straighten, looks, encoders, image PDFs,
                          and the ID card's page (id-card.js)
    office/               Word, PowerPoint, Excel and EPUB to PDF
  js/tools/<tool>/        each tool's screens (index.js exports mount), its CSS next to it:
    images/               Scan document and Images to PDF, one module for both
    office/               Documents to PDF (Word, PowerPoint, Excel and EPUB)
    reader/               Read and annotate
    edit/                 the Annotate panel, page (stage.js) and controls, which the reader's
                          Annotate mounts (Edit PDF's own address leads to the reader)
    merge/, split/        Merge PDF, Split PDF
    reorganize/           Reorganize PDF
    page-layout/          Page layout
    fill-form/            Fill PDF form
    protect/              Protect PDF (its own controls on the batch screen of compress/)
    sign/                 Sign PDF
    page-numbers/         Add page numbers
    watermark/            Add watermark
    compress/             Compress PDF, and batch-screen.js, the several-PDFs screen that Flatten
                          PDF and Protect PDF use too
    redact/               Redact PDF
    flatten/              Flatten PDF
    document-info/        Document info
    from-pdf/             PDF to images or text
    split/frame.js        the host for a tool that works on one PDF (Split PDF, Page layout,
                          Document info, PDF to images or text, Fill PDF form, Sign PDF)
  locales/<lang>/<ns>.js  strings
  fonts/                  Noto fonts (OFL) and UsugamiOcr-Regular.ttf (glyph-less OCR font), for PDFs
  vendor/                 libraries, roboto/ (the text font of the app and the pages) and
                          noto-sans-devanagari/ (Devanagari for the app in Hindi)
                          (generated by npm run vendor; license texts as .txt or .md,
                          so browsers show them instead of downloading them)
```

Tools and their sections are listed in `js/core/tools.js` (the same as the app's Home: View, Create
PDF, Organize, Edit and sign, Optimize and protect, Convert from PDF). A tool another took over
keeps its address there (`MOVED_TOOLS`, with `MOVED_PARAMS`): Rotate PDF and Delete pages lead to
Reorganize PDF, the four converters to Documents to PDF, and Edit PDF to the reader in Annotate
(`#/tool/reader?annotate=1`); `sw.js`'s `TAKEN_OVER` keeps the new tool's files for a visitor who
used the old one. The reader (Read and annotate) opens what Home's row picks, Recent files' PDFs
(Back returns to the list) and a file opened with the installed app.

## Contracts between parts

### Files

`core/files.js` turns picked, dropped, pasted or shared files into **FileItem**s:
`{ name, type, size, lastModified, bytes: Uint8Array }`. Tools receive them, never `File` objects.

### PDFs

- Engines open PDFs with `loadPdf(bytes, { password })` and save with `savePdf(doc)` from
  `engine/pdf-common.js`: decrypted (what `savePdf` writes has no password, as in the app),
  unreferenced objects pruned, producer "Usugami". The one save with a password is
  `saveProtected(doc, password)` (AES-256, the whole file written anew, producer left as it was),
  which encrypts `doc` in place: never save or reuse it afterwards, also when it fails.
- pdf-lib keeps an object it can't read as the bytes it is written with (`PDFInvalidObject`),
  which no engine can look into. `loadPdf` reads those again with what viewers accept put the PDF
  way (a number with an exponent or two minus signs, a stream whose data says "stream"). An
  object that still can't be read stays as its bytes: `savePdf` keeps what those refer to, and a PDF with an object stream
  that can't be read at all, and with objects missing for it, is refused
  (`UserError('pdf_import_failed')`) rather than made into a PDF without them.
- `lib/pdf-lib.js` replaces five of pdf-lib 2.11.1's methods in memory (the vendored file is as
  npm gives it):
  - adding a cross-reference entry, so that saving with object streams doesn't slow down with the
    square of the number of objects (two minutes for 200,000);
  - reading an object stream, one object at a time, so that one it can't read doesn't lose those
    after it (pages, as likely as anything);
  - encrypting while writing, strings as well as streams: without it a protected file has
    readable strings, which readers then turn into rubbish;
  - reading a password-protected file's cross-reference streams and its unencrypted metadata as
    written: decrypting them lost the title and the other details, and scrambled the metadata;
  - reading a literal string of a password-protected file as the bytes it decrypts to: a
    backslash, bracket or carriage return among them changed the value or broke the saved file.

  `saveProtected` refuses to write anything when one of the five is not in place
  (`pdfLibIsMended()`), and `tests/pdf-common.test.mjs` fails when a new pdf-lib no longer has a
  method the wrapper replaces.
- Screens open a picked PDF with `core/pdfdoc.js`'s `openPdf(fileItem)`, which asks for the
  password when needed (and again when it's wrong) and gives a **PdfSource**
  `{ name, size, bytes, password, pageCount, pdfjs(), thumbnail(index, cssWidth), pageSize(index), close() }`.
- pdf.js detaches the buffer it is given: always open it through `lib/pdfjs.js`'s
  `openPdfJs(bytes, { password, ...other getDocument options })`, which passes a copy. Free a
  document with `doc.loadingTask.destroy()` (pdf.js 6's PDFDocumentProxy has no `destroy()`).

### Engines

Engines are async functions with plain inputs and outputs, no DOM UI, testable in a page:

```js
/**
 * @param {{ name: string, bytes: Uint8Array, password?: string }} input
 * @param {object} options        the tool's choices
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [hooks]
 * @returns {Promise<OutputFile | OutputFile[]>}
 */
```

An **OutputFile** is `{ name: string, bytes: Uint8Array, type: 'application/pdf' | 'application/zip' | ... }`
plus optional facts the result screen shows (for example Compress PDF's `keptOriginal`,
`originalSize`). Engines throw `UserError(key, ...args)` (core/errors.js) for problems the user can
act on (the message is the string `key`), `PasswordError` for passwords, and call
`checkCancelled(signal)` between pages.

### Tool screens

Each `js/tools/<tool>/index.js` exports:

```js
/** Renders the tool into ctx.root and returns a handle. */
export async function mount(ctx) {
  // ctx.root     an empty element filling the screen: render the top bar and everything else in it
  // ctx.tool     the tool's entry in core/tools.js
  // ctx.params   ctx.tool.params (e.g. { kind: 'word' }, { start: 'scan' }) plus any route params
  // ctx.files    FileItem[] handed over (shared to or opened with the app, Choose a tool, Home,
  //              Recent files), or null
  // ctx.back()   leave the tool (the router asks first if hasUnsavedWork() is true)
  // ctx.navigate(path, options)
  return {
    unmount() {},             // stop work, free memory (close PdfSources, revoke object URLs)
    hasUnsavedWork() { return false },
  };
}
```

A tool screen follows the app's flow: pick files (empty state with a pick button; on desktop
also drag-and-drop and paste), options, the main button (e.g. "Split PDF"), progress, then the
result screen from `core/output.js` with Open, Share, Save to Downloads, Save as…, and for several
PDFs Save to folder… and Share or save as ZIP, as in the app's ResultScreen.

Flatten PDF and Compress PDF are on `tools/compress/batch-screen.js`, and so is Protect PDF, which
gives it controls of its own in place of the choice (`docs/api/batch-ui.md`). The result screen has
three things for tools that need them (`docs/api/kit.md`): an OutputFile with `hasPassword: true`
is never read (no preview, watermark card or Print; its Recent files entry is marked `locked`, and
nothing more); `warning` is a lasting sheet under the file, with an optional button; and the
element's `forget()` drops a result for good, its Recent files entries included (Redact PDF's redo).

### Passwords

A password a person sets (Protect PDF) is held in the screen's two inputs, in the line that Show
password puts on screen, and in what one run is given, and nowhere else: not in a variable that
outlives the run, browser storage, the address, history state, a file name, an attribute, a log or
an error. The inputs stay `type="password"`, are emptied as a run starts and when the screen is
left, and are not in a form (`docs/api/protect.md`). A tool that takes a password follows the same
rules. The password that opens a source PDF stays with its PdfSource, in memory, while that is open.

## Strings

- Strings live in `site/app/locales/en/<namespace>.js`:
  `export default { key: 'Text with {1} and {2}', plural_key: { one: '{1} page', other: '{1} pages' } }`.
- **Keys are the app's strings.xml names** wherever the app has the string, with the English text
  copied exactly, so the other eight languages are imported from the app's `values-fr`, `values-es`,
  `values-hi`, `values-de`, `values-pt`, `values-in` (Indonesian, `id` here), `values-it` and `values-ar`. Android's `%1$s` / `%1$d` / `%s` become `{1}`, `{2}`, `{1}`, and `%%` becomes `%`.
  `<plurals>` become objects keyed by CLDR category (`one`, `other`, ...). Strings the app doesn't have
  get keys starting with `web_`.
- All namespaces of a language share one set of keys, and **each key is defined in exactly one
  `locales/en` file**. `common.js` (owned by the app shell) holds the strings used across screens:
  tool names, details and search keywords, Home, buttons, the result screen, errors; shared keys
  live there. `common.js`, `kit.js` and `mark.js` load at start, so their keys work everywhere.
  A tool's own strings go in `locales/en/<tool>.js`; never redefine a key from another file there.
- `await loadStrings('split')` (core/i18n.js) before rendering, then `t('key', arg1, arg2)` and
  `tp('plural_key', count, arg1, ...)`. Never build sentences from pieces; never hard-code
  user-visible English in JS or HTML of the app.
- Engines have no strings file of their own: their API notes list every `UserError` key they throw
  with its English text (from strings.xml), and the screen that calls the engine puts those keys in
  its namespace file.
- Format sizes, numbers and dates with core/i18n.js (`formatSize`, `formatNumber`, `formatDate`). In
  Arabic they are asked of `Intl` as `ar-u-nu-latn`, so every number reads 0-9 as in the app
  (`AppLanguage.localeTagOf`); a browser's own default for Arabic can be the Arabic-Indic digits. Never
  call `Intl.NumberFormat` or `DateTimeFormat` with the language code yourself.
- `node tests/strings.test.mjs` (Node only, part of `npm test`) checks that each key is defined
  once, that every literal key in `t()`, `tp()`, `tWeb()` and `new UserError()` exists, and, when
  the app's repository is next to this one (`../pdfer`; not on GitHub's runners), that every
  app-named string in all nine languages matches its Android `strings.xml` at `STRINGS_REF` in
  `tests/harness.mjs` (or `USUGAMI_STRINGS_REF`). `STRINGS_REF` names an Android commit, as the web
  app has strings that no release has yet. The version, language list, README, privacy policy and
  icons that `tests/site.test.mjs` and `tests/rtl.test.mjs` check still come from the release
  `APP_TAG` names (`v4.4.0`, or `USUGAMI_APP_TAG` to check another release). Each test reports a
  missing repository, commit or tag.
  When `APP_TAG` moves to the release that has these strings, remove `STRINGS_REF` and have the two
  tests that use it read `APP_TAG`. When the Android release changes, move `APP_TAG` to its tag
  and run the import checks again, `node tools/import-strings.mjs <lang> --check` for each language,
  `node tools/import-mark-glyphs.mjs --check` and `node tests/strings.test.mjs`. `node
  tools/import-strings.mjs en --check --app <folder>` shows the differences, with `<folder>` holding
  that release's `res` folders as the repository does (`releasedApp` in `tests/harness.mjs` makes
  one). Redact PDF's screen test checks its strings against the same commit. In every other
  language's folder it checks that there are only keys English has, each in the file English has it
  in, with the same `{1}` `{2}`, that every plural has `other` and exactly the forms the language's
  plural rules pick (French, Spanish, Portuguese and Italian also `many`, Indonesian `other` alone,
  Arabic `zero`, `one`, `two`, `few`, `many` and `other`), that `tp()` picks the right one for 0, 1, 2
  and 1 000 000 (and Arabic's for 3, 11, 100, 102 and 111), that no text is just its key, and that a
  browser set to `pt-PT`, `pt-BR`, `id-ID`, the old `in`, `it-IT` or `ar-EG` gets `pt`, `id`, `it` or
  `ar`.
- The browser tests open the app with a language chosen: `withPage` (tests/harness.mjs) writes
  `language: 'en'` into `usugami.settings` before the app starts, so that more than one language
  doesn't stop every test at the language screen. A test of the first launch itself passes
  `{ firstLaunch: true }`; one that makes its own browser context calls `seedLanguage(context)`.
- The language: the one chosen (on the first launch's language screen, `screens/language.js`, or
  in Settings), else the browser's first that the app has, by language alone (`pt-PT` and `pt-BR`
  are `pt`; `in` is `id`), else English. The first launch asks while none is chosen, as the
  Android app does, in the browser's language, and then goes on to the address it was opened at.
  A language chosen offline shows at once: `sw.js` keeps every language's `common.js`, `kit.js`
  and `mark.js` at install; a tool whose strings in that language weren't fetched yet shows them
  in English, as kept, until the tool is next opened online.

### To add a language

The web app has all nine of the Android app's (`locales/languages.js`, in the app's order). When the
app gets another, or its translations change (step 1 alone then):

1. `node tools/import-strings.mjs fr` (with the app's repository at `../pdfer`, or `--app <folder>`)
   writes `site/app/locales/fr/<ns>.js` from the app's `values-fr/strings.xml`, each key in the file
   its English is in (Indonesian is `id` here and `values-in` in the app). It leaves out what the
   app doesn't translate (`translatable="false"`) and any translation whose `{1}` `{2}` don't match
   the English, and lists the `web_` keys still missing.
   Run it again whenever the app's translations change: it keeps the `web_` translations. A
   language the app has not released yet can be read from its main branch: take a commit and make a
   folder with `git archive <commit> app/src/main/res` for `--app`. The strings test reads every
   language from `STRINGS_REF` (from `APP_TAG`'s release once that is gone), so it fails on the new
   one until that names a commit or release that has it. The app's glossary for the
   language gives the register (Italian: informal "tu", Arabic: Modern Standard Arabic) and what
   stays in Latin letters (brand names, PDF, EPUB, Word).
2. Translate the `web_` strings it lists (about 118, in the namespace file each belongs to; run
   `node tools/import-strings.mjs fr --missing` to see what is left). Start with what is on
   screen everywhere: the file size units `web_size_b` ... `web_size_pb` and `web_size_format`
   (use the units Android shows in that language, such as "ko" and "Mo" in French),
   `web_skip_to_content`, `web_choose_another_pdf`, then About and the licenses' descriptions.
3. Add the language to `LANGUAGES` in `locales/languages.js` (its own name, `dir`: `'rtl'` for a language
   written right to left, which also needs the list in the first-paint script of `app/index.html`
   (`tests/rtl.test.mjs` compares the two), and, if the app asks for its numbers in Latin digits as it
   does for Arabic, `intlLocale` in `core/i18n.js`).
4. Add the language's code to `LANGUAGES` in `site/app/sw.js`: `SHELL` keeps each language's
   `common.js`, `kit.js` and `mark.js` from it, so the app opens in that language offline
   (`tests/shell.test.mjs` fails until it matches `locales/languages.js`).
5. A script the site's Roboto doesn't have (Devanagari, Arabic) needs its font: `npm i -D --save-exact
   @fontsource/<font>`, a block for it in `tools/vendor.mjs` (`npm run vendor`), the `@font-face` rules
   with a `unicode-range` and a `:root:lang(xx)` `--u-font` in `tokens.css` (only that language names the family, so
   no other language downloads it), `isData()` in `sw.js`, the licenses screen and
   `THIRD_PARTY_NOTICES.md`.
6. If text recognition reads the language: add it to `OCR_LANGUAGES` and `OCR_LANGUAGE_NAMES`
   (`engine/ocr/languages.js`; the key `ocr_<language>` is the app's, and the other languages need it
   too), `OCR_LANGS` (`lib/tesseract.js`), `APPROXIMATE_SIZES` (`engine/ocr/loader.js`) and the
   package's data in `tools/vendor.mjs`. If it does not (Arabic), nothing is added: the Text language
   then starts on English.
7. `npm test`, then open the app with `npm run serve` in a new private window: with more than one
   language, the first launch shows the language screen (`#/language`), as the Android app does.
   Check Home, a tool, the result screen and Settings in the new language, and for a right-to-left
   one look at Right to left below.
8. The website's pages stay in English; they name the web app's languages on Home (the Languages
   and text recognition cards), on the text recognition pages (`tools/tool-pages.mjs`, then
   `node tools/build-tool-pages.mjs`) and in the README. The Android app's statements stay as
   its latest release makes them true. Translating the pages themselves is described in
   `docs/website.md`.

## CSS

- Tokens: `site/assets/css/tokens.css`, shared by the web app and the website pages: the Android
  app 3.0.0's look (`ui/Theme.kt`, `ui/kit/Tokens.kt`, `Type.kt`, `ui/Motion.kt`) as `--u-*`
  custom properties: colours (Usugami's own, such as `--u-ground`, `--u-sheet`, `--u-well`,
  `--u-hairline`, `--u-lilac`, and Material's roles, such as `--u-primary`, `--u-on-surface`,
  `--u-error`), type (`font: var(--u-type-title-medium)` with `letter-spacing:
  var(--u-track-title-medium)`, and taller lines with no letter spacing in Hindi and Arabic, whose letters join: the
  app's `joined` type), shape
  (`--u-radius-*`), space (`--u-space-*`, `--u-content`), motion (`--u-spring`, the easings and
  the `--u-dur-*` durations, all 0 ms under `prefers-reduced-motion`) and the only three shadows
  (`--u-shadow-lift`, `--u-shadow-menu`, `--u-shadow-snackbar`). Use the variables, never raw
  colours. Light values are in `:root`; the dark ones are written twice, with the same values,
  for a dark device (`prefers-color-scheme`) and for `<html data-theme="dark">`;
  `data-theme="light"` keeps light on a dark device. Only `--u-*` tokens change with the theme.
- The text font is Roboto 400, 500 and 700 (Latin), carried in `site/app/vendor/roboto/` with
  `font-display: swap`, as the app's screens are drawn in the phone's Roboto. In Hindi the web
  app draws Devanagari in Noto Sans Devanagari 400, 500 and 700 (`site/app/vendor/noto-sans-devanagari/`),
  declared as the family "Usugami Devanagari", which only `:root:lang(hi)`'s `--u-font` names, so
  no other language downloads it. `sw.js` keeps Roboto's three files with the shell and keeps the
  Devanagari files as data once a Hindi screen has used them. In Arabic the web app draws Arabic letters in
  Noto Sans Arabic 400, 500 and 700 (`site/app/vendor/noto-sans-arabic/`, the family "Usugami Arabic",
  named only by `:root:lang(ar)`'s `--u-font`; about 50 KB a weight, fetched for the weights a screen
  paints), kept as data the same way. The app draws Arabic in the phone's fonts, so the web carries one.
- The browser's bar colour is the ground, `#F1ECFA` light and `#141318` dark, written in the
  `theme-color` metas of every page, the pages' theme scripts, `js/main.js` (`THEME_COLORS`) and
  `manifest.webmanifest`: change them together.
- `site/app/css/app.css`: shell and shared components (owned by the app shell). A tool's own styles
  go in `js/tools/<tool>/<tool>.css`, loaded with `ensureCss(new URL('./<tool>.css', import.meta.url))`,
  with class names prefixed by the tool id.
- Logical properties (`margin-inline-start`, `inset-inline-end`, `padding-inline`), never `margin-left` for
  something that belongs to the start of a row: Arabic is written right to left, and the layout turns
  round with `<html dir="rtl">`. Left-to-right pages must not change: write `padding: 8px 24px 8px 20px`
  as `padding-block: 8px; padding-inline: 20px 24px`.

### Right to left

Arabic mirrors as the app's screens do (`ui/Unmirrored.kt`, `TurnIcon.kt`, the AutoMirrored icons of
Compose); `tests/rtl.test.mjs` checks the parts that went wrong or could.

- `<html dir>` follows `LANGUAGES[].dir`: set before the first paint by `index.html`'s inline script from
  the saved language (its hash is in the Content-Security-Policy: `node tools/check-site.mjs
  --require-csp` prints a new one), and by `core/i18n.js` when the language starts or changes. A first
  launch in an Arabic browser paints left to right until the app starts (about 90 ms).
- What turns round: rows, lists, chips, segmented controls, sliders (the fill starts at the right),
  progress bars, switches, menus (anchored to the end edge), screens (a tool slides in from the
  left), text alignment, arrow keys in rows and grids, and the icons that point a way:
  `MIRRORED` in `core/icons.js` is written by `tools/build-icons.mjs` and is the app's
  `Icons.AutoMirrored` set (arrow back, forward and right, open in new, undo, redo, sort, note add,
  library books, branding watermark, menu book, view quilt, text snippet) and the two chevrons
  Annotate uses for the previous and next page. The turn icons (`rotate_left`, `rotate_right`) and the
  page numbers' list icon stay as they are.
- What never turns round: a PDF page and everything laid on it (the reader's pages and handles,
  Annotate's page and its zoom, the crop frame and its handles, Redact's boxes, the Sign placer, the
  previews and position grids of Page layout and Page numbers, the watermark's preview), the PDF's
  own text, and the four nudge rows (left, up, down, right: Unmirrored.kt). Their boxes are
  `direction: ltr`, so `scrollLeft` counts from the left edge there and pointer maths needs no
  second case. A row that scrolls sideways in the page's own direction (the page strips of Annotate,
  Redact, Sign, Split, PDF to images or text) has a `scrollLeft` that is zero at its start and
  negative from there: use its absolute value.
- Numbers are 0-9 (`formatNumber`, `formatSize`, `formatDate`), and a page list typed with Arabic-Indic
  digits or the Arabic comma and semicolon is read (`engine/page-selection.js`, as the app's
  `PdfPageSelection`). A field of numbers, such as a page list, is `ltr` (`textField({ ltr: true })`),
  aligned to the field's start.
- A Latin name inside Arabic text (a file name, an address, a brand) keeps its own order: in a right to
  left language `t()` and `tp()` put each string argument with a Latin letter between isolation marks
  (U+2068, U+2069), as the web's own addition (the app writes the same strings plain, with a U+200E
  in 105 of them, which are copied). Where the text is not shown to be read (the tab's title, the name a
  file is saved under, the clipboard), use `tPlain()`. Elements that show a user's text (a file name on a
  card or row, the reader's title: `topBar({ userTitle: true })`) take `dir: userDir()`: `auto` in a right to
  left language (a Latin name then reads left to right, starts at the left and is cut at its end) and
  nothing in the others, so left-to-right screens stay as they were. A screen's own words never
  get it (a title that begins with "PDF" would turn round). Latin-only lines inside the Arabic screens
  (About's name, the copyright, the credit lines of Open-source licenses) are `dir="ltr"`.
- When the language's `common` strings can't be loaded the screens are English, and `<html lang dir>`
  says so (`en`, `ltr`; `getDirection()` follows): English isn't laid out right to left.
- No sideways overflow on the first screens at 360 and 412 px, and no change to left-to-right
  pages: a change to a rule that both use is checked against the left-to-right screens before and after.

## Tests

- `tests/harness.mjs`: `withPage(fn, opts)` serves the site in a sub-folder, opens headless
  Chromium (or `browser: 'firefox' | 'webkit'`) at phone size by default, fails on page errors,
  console errors and any request to another host. `allowConsole: [RegExp, ...]` lets matching
  console errors through (for example Firefox's `XML Parsing Error`, which it logs for every
  DOMParser syntax error; don't anchor the pattern with `^`, as Firefox's text starts with
  `[JavaScript Error: "`). `runInPage(page, url, 'app/js/engine/x.js', 'fn', ...args)` calls an
  engine inside the page: Uint8Arrays, other typed arrays, DataViews and ArrayBuffers pass both
  ways at any depth (inside arrays, plain objects, Maps and Sets), keeping their types.
- One file per area: `tests/<area>.test.mjs`, a plain Node script that throws on failure. Run one with
  `node tests/<area>.test.mjs`, all with `npm test`, some with `npm test -- organize compress`
  (files whose names contain either; a name that matches no file is an error), and
  `npm test -- --list` to see which would run. CI runs them in four parts side by side
  (`npm test -- --shard 2/4`), split by the rough times listed in `tests/run.mjs`: add a new
  file's time there.
- Infrastructure tests: `tests/harness.test.mjs` tests the harness and `tests/run.mjs`;
  `tests/vendor.test.mjs` checks that `site/app/vendor` is what `npm run vendor` makes (to see
  what a change to `tools/vendor.mjs` does first, `node tools/vendor.mjs --out .tmp/vendor-check`
  writes elsewhere), and that `THIRD_PARTY_NOTICES.md` has a row for each download badge;
  `tests/strings.test.mjs` checks the strings (see Strings); `tests/rtl.test.mjs` checks Arabic's layout
  (see Right to left; `--quick` runs Chromium only, `--only=<words>` one check).
- Fixtures: generate them in the test (pdf-lib can make PDFs; Office and EPUB files are ZIPs of XML,
  fflate can build them) or put small files in `tests/fixtures/`. The app's test images are in
  `pdfer/app/src/androidTest/assets/images/` (copy, don't move). Port the app's unit tests
  (`pdfer/core/src/test/`) for the algorithms you port.
- Check results by reading them back: pdf.js text extraction, page counts and sizes with pdf-lib,
  rendering to a canvas and sampling pixels.

## API notes from each part

Each part documents its public functions in `docs/api/<part>.md` so the screens built on it can use
it without reading its code.
