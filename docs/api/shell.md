# App shell API (`site/app/`)

The shell starts the web app, moves between screens, holds the shared strings, settings, icons,
Recent files and file names, receives files shared to the installed app, and draws Home, Recent
files, Settings (Language, Appearance), Donate and GitHub Sponsors, About, Open-source licenses and
Choose a tool, and the "Buy me a coffee" button at the bottom corner of its own screens. It
implements what `docs/api/core-contract.md` gives it, plus the extras below (marked *extra*).

The shell throws no `UserError`s. It defines `pdf_import_failed` (thrown by
`engine/pdf-common.js`) in `locales/en/common.js`:
`pdf_import_failed`: "Couldn't open that PDF. It may be damaged or unsupported."

## Files

| File | What it is |
|---|---|
| `index.html` | The page: a Content-Security-Policy `<meta>` first (only this site, `blob:`/`data:` for images, fonts, workers and fetches, `'wasm-unsafe-eval'` for pdf.js, libheif and Tesseract, `'unsafe-inline'` styles for the kit's style attributes, the inline script by its hash: `node tools/check-site.mjs` prints the new hash when it changes), `referrer` `no-referrer`, tokens.css, css/app.css, css/components.css, a `modulepreload` for every module Home starts with (tests/shell.test.mjs checks the list against the imports), js/main.js; theme, language and direction (`dir="rtl"` for a language written right to left) set before the first paint from `localStorage['usugami.settings']`, and plain-http `usugami.com` sent to https; manifest, icons, theme colours, a noscript message. |
| `js/main.js` | Boot: appearance, `initI18n()` + the `kit` and `mark` strings, skip link, the floating "Buy me a coffee" button (`core/coffee.js`, added after `#app`), router, share inbox, service worker; installed (`display-mode: standalone`, or on `appinstalled`) it asks for `navigator.storage.persist()`, so the service worker that keeps shared files on the device isn't cleared away. With more than one language and none chosen, the first launch shows `#/language?next=<the address opened>`. Sets `<html data-ready="true">` once started (tests wait for it). |
| `js/core/{dom,i18n,settings,router,icons,coffee,recent,names,search,share-inbox,print}.js`, `js/core/tools.js` | Below. |
| `js/lib/{pdfjs,tesseract}.js` | Wrappers of the vendored pdf.js and Tesseract (below). |
| `js/screens/{home,recent,settings,language,about,licenses,donate,sponsors,choose}.js` | The shell's screens, each `mount(ctx)` like a tool. |
| `css/app.css` | Page basics, screen transitions, the shell's screens. |
| `locales/languages.js`, `locales/en/common.js` | Languages; shared strings. |
| `manifest.webmanifest`, `sw.js`, `icons/` | Installable app, offline use, share target, app icons. |
| `tools/build-icons.mjs` | Writes `js/core/icons.js` and the PNG app icons. |

## core/dom.js

```js
h(tag, props?, ...children): HTMLElement
```
props: `class` (string or array; falsy entries dropped), `style` (object or string; `--vars` and
kebab-case allowed), `id`, `for`, `type`, `value`/`checked`/`selected` (set as properties),
`on<Event>` handlers (`onClick`, `onInput`, `onKeydown`, `onPointerdown`...), `aria-*` (false is
written as `"false"`), `data-*`, `role`, any attribute (`true` → empty attribute, `false`/`null`
→ left out), `dataset` (object), `ref` (called with the element). Children: strings, numbers,
nodes, nested arrays; `null`/`false`/`true` skipped. SVG tags (`svg`, `path`, `circle`, `rect`,
`g`, `line`, `text`, `image`...) are created in the SVG namespace.
```js
h('button', { class: ['x', on && 'is-on'], onClick: go, 'aria-label': t('back') }, icon('arrow_back'))
```
- `svg(tag, props?, ...children)` *extra*: always SVG namespace (for `a`, `title`, `style` inside an SVG).
- `clear(el)`: removes all children, returns `el`.
- `liveProperty(obj, name, get)` *extra*: a read-only property that is `get()` each time it is read
  (a field's `value`, a grid's `count`), returns `obj`. Use it, not `Object.defineProperty` with a
  getter of its own, on an element: Chromium keeps the first accessor given to elements built the
  same way in the shape they share, so a getter closing over one screen's state kept that screen
  in memory while any other screen had such an element. The accessor here is one per name, shared.
- `ensureCss(url): Promise<void>`: adds `<link rel="stylesheet">` once per URL (URL or string);
  resolves when loaded (or failed). `await ensureCss(new URL('./split.css', import.meta.url))`.
- `nextFrame(): Promise<void>`: next animation frame (or 100 ms, when the tab is hidden).
- `yieldToUI(): Promise<void>`: continues in a `MessageChannel` task, and once 50 ms have gone
  without a frame, after the next frame (each call yields: tests count them). Measured on a loop
  yielding every 30 ms: `scheduler.yield()` gave no frame and no timer for seconds (Chromium
  and Firefox: its continuations go first), `setTimeout` is slowed to once a second in a
  background tab and costs 4 ms a call; with a message task, 33 frames a second (none more than
  31 ms apart) and timers every 30-60 ms in Chromium and Firefox, 99% of the time on the work,
  and it keeps going in a background tab. Where messages are slow to arrive and there is no
  scheduler API (Playwright's WebKit on Windows: 30 ms a message, 15 ms a timer), a timer races
  each message.
  Safe in workers (a message task there) and in Node (timers).
- `announce(text)`: polite screen-reader announcement (`#announcer`, a live region; the same
  text twice is announced twice). While a modal dialog it isn't in is open (the rest of the page
  is inert then), it waits for that dialog to close (a progress dialog on its way out), up to 3 s;
  a dialog that stays gets the announcement in a live region of its own.
- `isWide(): boolean`: `(min-width: 840px)`.
- `onWideChange(fn(wide)): unsubscribe` *extra*.
- `prefersReducedMotion(): boolean` *extra*.

## core/i18n.js

- `initI18n(): Promise<void>`: picks the language (Settings `language`, else the first of
  `navigator.languages` in `LANGUAGES`, by its language alone: `ar-EG` is `ar`, `it-IT` is `it`, else `'en'`), sets `<html lang dir>`, loads `common`
  (when the language's `common.js` can't be loaded, offline say, `<html lang>` goes back to `en`,
  as the screens are then in English).
- `loadStrings(...namespaces): Promise<void>`: loads `locales/<lang>/<ns>.js` (and English for
  what is missing). Rejects when the English file is missing. `await loadStrings('split')`.
- `t(key, ...args): string`: `{1}`, `{2}`... replaced; a plural object gives its `other` form; an
  unknown key comes back as the key. `t('remove_file', 'Report.pdf')` → "Remove Report.pdf". In a
  language written right to left (Arabic), an argument that is a string with a Latin letter in it is
  put between U+2068 and U+2069 (first strong isolate, pop), so a file name or an address keeps its
  own order inside the Arabic round it (*extra*: the app does not isolate).
- `tPlain(key, ...args): string` *extra*: as `t`, without those marks, where the text is not read on the
  screen: the tab's title, a name a file is saved under, the clipboard.
- `tp(key, count, ...args): string`: the plural form for `count` (`Intl.PluralRules` in the
  current language: Italian `one`, `many`, `other`; Arabic `zero`, `one`, `two`, `few`, `many`, `other`). **With no args, `{1}` is the count**; with args they fill `{1}`, `{2}`... as
  Android's `getQuantityString(res, n, args...)`:
  `tp('page_count', 3)` → "3 pages"; `tp('share_unsupported', 2, 2, 'a.txt, b.txt')`.
- `tWeb(key, ...args)` *extra*: `web_<key>` when it exists, else `key`. For the app's strings that
  say "this phone": `tWeb('tool_documents_detail')` → "Word, PowerPoint, Excel and EPUB files, converted on this device".
  In another language, the app's translation of `key` shows while `web_<key>` has none of its own
  yet (rather than the English web wording). The `web_` strings whose meaning differs from the
  app's (`web_recent_lost_body`, `web_empty_share_hint`, `web_reorder_hint`, `web_edit_hint_draw`,
  `web_ocr_download_note`, `web_sign_pad_hint`, `web_sign_place_hint`) must be translated before a
  language ships.
- `hasString(key): boolean` *extra*.
- `getLanguage(): string` (`'en'`), `getDirection(): 'ltr'|'rtl'` *extra*: the direction the page
  reads; when a language's `common` strings can't be loaded, English stands in and `<html lang dir>`
  and `getDirection()` say `en` and `ltr` until they load.
- `userDir(): 'auto'|null` *extra*: the `dir` for an element that shows the user's own text (a file
  name): `auto` in a right to left language, so a Latin name reads left to right there, else none.
- `setLanguage(code): Promise<void>`: saves it, reloads the namespaces loaded so far, sets
  `<html lang dir>`, then the router draws the current screen again.
- `onLanguageChange(fn(code)): unsubscribe` *extra*.
- `LANGUAGES`: the nine of AppLanguage.kt, in its order, each under its own name and `dir` (`en` English,
  `fr` Français, `es` Español, `hi` हिन्दी, `de` Deutsch, `pt` Português (Brasil), `id` Bahasa
  Indonesia, `it` Italiano, `ar` العربية, the one with `dir: 'rtl'`), from `locales/languages.js`. The
  Android app has the same nine since its release 4.3.0.
- `formatSize(bytes)`: as Android's `formatShortFileSize`: 1000-based, 2 decimals below 1, 1
  below 10, none from 10: "532 B", "619 kB", "2.4 MB", "0.96 MB". Units are strings
  (`web_size_b` ... `web_size_pb`, `web_size_format`).
- `formatNumber(n, options?)`, `formatDate(date|ms, options = { dateStyle: 'medium' })`: `Intl`
  in the current language (number formats are made once per language and options). In Arabic the
  locale is `ar-u-nu-latn` (the app's `AppLanguage.localeTagOf`), so numbers and dates use the digits 0-9
  whatever the browser's default for Arabic is; `Intl.PluralRules` takes the plain code. Excel's
  headers and footers (`engine/office/xlsx.js`) do the same.

### Differences from the app (Italian and Arabic)

The app's strings, its Home search words and its Arabic rules are the app's own (read from its release
4.4.0, the tag `APP_TAG` of `tests/harness.mjs` names). Arabic is not read by text recognition, in
the app or on the web (neither ML Kit nor Usugami OCR's models read it), so that is no difference: in
Arabic the Text language starts on English and Arabic is not on its list, as in the app
(`defaultOcrLanguage('ar') === 'en'`). What the web cannot do as the app does, or does otherwise:

- **Italian** is read by Tesseract's `ita` data (about 1.6 MB, 5.7 MB with the engine, fetched when
  Italian is first chosen to read), not by the app's ML Kit or PaddleOCR Latin model: see `ocr.md`.
- **The Arabic screen font** is carried by the site (Noto Sans Arabic, about 50 KB a weight, fetched
  only while the page is in Arabic); the app draws its screens in the phone's fonts. A browser that
  fails to load it draws Arabic in the device's own.
- **Arabic in the PDFs the web makes** is drawn from the device's fonts, as a picture with the text
  kept invisible over it (`text.md`); the app draws it as text with the phone's fonts. A device with no
  Arabic font draws empty boxes, and the text is still found and copied.
- **Native controls follow the browser, not the app's language**: the file picker, the print screen,
  the context menu, the share sheet, scroll bars and a browser's own prompts. A `<input type=number>`
  would show the digits of the browser's locale (the web app has none: page numbers are typed in
  text fields and read in any script's digits). What the app mirrors natively in Compose (its
  switches, sliders, bars and sheets), the web mirrors with `dir`, rule by rule (see ARCHITECTURE.md,
  Right to left).
- **Latin names inside Arabic text are isolated** (U+2068 ... U+2069 in `t()` and `tp()`) so a file
  name keeps its order; the app does not do this, and writes only U+200E in 105 of its strings, which
  are copied as they are.
- A first launch in an Arabic browser paints left to right until the app starts (about 90 ms, before
  any language is saved).

## core/settings.js

All settings are one JSON object in `localStorage['usugami.settings']`; reading and writing never
throw (no storage: the values hold for the visit). The website pages read `appearance` from it.
- `getSetting(key, fallback)`, `setSetting(key, value)` (`undefined` removes it; listeners are
  told only when the value changes), `onSettingChange(key, fn(value)): unsubscribe` (also for
  changes made in another tab).
- Keys: `language` (`'en'`...), `appearance` (`'system' | 'light' | 'dark'`, applied at once by
  main.js through `<html data-theme>` and the theme-color metas), tool choices `'<toolId>.<name>'`
  (`sign.keep` is Sign PDF's "Keep my signature in this browser"; the signature itself is not a
  setting: it has a key of its own, `localStorage['usugami.signature']`, `docs/api/sign.md`).

## core/router.js

Routes (hash): `#/` Home, `#/tool/<id>` (any id in `core/tools.js`'s `TOOLS`; an id in its
`MOVED_TOOLS` leads to the tool that does that work now: `rotate` and `delete-pages` to
Reorganize PDF, `word`, `powerpoint`, `excel` and `epub` to Documents to PDF, `edit` (Edit PDF) to
the reader in Annotate, `#/tool/reader?annotate=1` (`MOVED_PARAMS` adds `annotate=1`; the old
address's own `?a=b` win over it); the address bar is put right in the same history entry, and
its `?a=b` kept; followed while that tool already shows, the router steps back over the new entry,
so the screen and its work stay and one Back leaves; an address whose module isn't there shows the
tool's "isn't available in the web app yet" screen),
`#/recent`, `#/settings`,
`#/settings/about`, `#/settings/about/licenses`, `#/settings/donate` (Donate),
`#/settings/donate/github` (GitHub Sponsors; route name `sponsors`), `#/choose` (Choose a tool),
`#/language` (first launch, only with more than one language). `?a=b` after a path becomes params. Unknown → Home.

- `navigate(path, { files?, params?, replace?, from?, force?, replaceScreen? }): Promise<void>` (resolves once the
  screen has mounted). `files` (FileItem[]) and `params` go to `mount(ctx)`. `replace` swaps the
  history entry. `from` *extra*: where the back arrow leads when there is no page to go back to
  (a tool opened from Choose a tool passes `'/choose'`, the reader opened from Recent files
  `'/recent'`; a tool opened from either is one screen deeper, for the screen change's way).
  `force` *extra*: mount again even if it is
  showing. Navigating to the screen showing with files replaces its entry. **navigate() doesn't
  ask about unsaved work**: code that leaves a tool by itself decides.
- `back(): Promise<void>`: as the app's back arrow and Android Back. If the screen's
  `hasUnsavedWork()` is true it first asks: the screen's own question when its handle has
  `discardQuestion()` (below), else `alertDialog({ title: t('tool_discard_title'),
  confirm: t('discard'), dismiss: t('keep'), destructive: true })` ("Discard your changes?",
  Discard / Keep, as the app). Then it goes to the previous page of the app, or (opened straight
  at an address) up to the parent: tool → Home (or Choose a tool, or Recent files: its `from`), licenses → About → Settings → Home,
  GitHub Sponsors → Donate → Settings.
- The browser's Back/Forward do the same, with the same question; Keep stays on the screen.
  Closing or reloading the tab with unsaved work gets the browser's own "Leave site?".
- **Back closes what is open first**, as Android's Back: with a kit menu or a dismissible dialog
  open (a choice, a password question, a bottom sheet, the signature pad...), the browser's Back
  closes it as Escape would (Cancel, Keep) and the screen stays (its history entry is put back).
  Back while the discard question is asked answers Keep. A dialog that can't be dismissed (a
  progress dialog) stays, and Back goes on as without it (asking about unsaved work).
- A menu still open when the screen changes goes with the screen.
- Each screen sets the tab's title: `web_page_title` ("{1} – Usugami") with the tool's name or the
  screen's heading; on Home, `web_home_title` ("Usugami: free PDF tools in your browser", the same
  as `index.html`'s `<title>`, which search engines show). Its element marked `data-main` gets
  `role="main"` when the screen has no `<main>`, and `id="content"` (where the skip link leads)
  when it has no id.
- `replaceScreen: true` *extra* (navigate): opens the screen in place of the one showing, unless
  that is Home: the history goes back over that screen's steps and its entry is replaced, so Back
  then leads where it would have from that screen (Home). Files shared to the app open so, as the
  app's openForShare.
- **A new language** (`setLanguage`) draws the screen showing again in it, with its params,
  unless that would lose work: a screen whose `hasUnsavedWork()` is true, or one handed `files`,
  keeps showing as it is (Edit PDF keeps its items and undo); the new language applies to the
  next screen mounted (strings read with `t()` from then on are in it already).
- `pushStep(step)` / `popStep()` *extra*: a history entry for an inner step of the screen (a
  result screen, Home's search), so the browser's Back returns to the step before instead of
  leaving. The router then calls `handle.onStep(step | null)` with the step now showing.
- `currentRoute(): { path, name, id, params, step, from } | null`, `currentHandle()`,
  `onRouteChange(fn(route)): unsubscribe` *extra* (called as each new screen starts showing),
  `parsePath(path)` *extra*, `startRouter(el)` (main.js only), `hashPath(hash?)` *extra* (the
  address after the #, decoded; one with a % that isn't a percent-escape is taken as it is, and
  leads Home like any address without a screen, rather than stopping the app at start).

`mount(ctx)` gets, besides the contract's `root, tool, params, files, back, navigate`:
`ctx.step` (the history step it opens on, usually null), `ctx.from` (`'/choose'` when opened from
Choose a tool, `'/recent'` for the reader opened from Recent files), `ctx.pushStep`, `ctx.popStep`. The screen root is
`<div class="screen" data-route="tool" data-tool="<id>" aria-busy="true">` until `mount()`
resolves (tests can wait for `:not([aria-busy])`); a thin progress bar shows after 300 ms of
loading. After mounting, the focus moves to the screen's first `h1` (the kit's top bar title).
Home's scroll position comes back when Home shows again.

**The screen change** (Part E, "Navigation and screen changes"; Motion.kt's `screenTransition`).
Depths as the app's: Home and the first-run language 0; a tool opened from Home, Recent files,
Settings and Choose a tool 1; About, Donate and a tool opened from Choose a tool 2; the licenses
and GitHub Sponsors 3. Going deeper (or as deep), the new screen is in its place from the first
frame (`.screen.screen-over`) and only its picture slides in from the end edge over the whole
width on the move spring (`--u-dur-move`, 360 ms), above the screen left, which dims to 0.88 over
`--u-screen-dim` in 600 ms (`--u-ease-enter`). Going back, the screen left slides out to the end
edge on the move spring, above the new one (`.screen.screen-under`), which comes back from 0.88 to
1 over 600 ms on `#app.is-dimming`'s screenDim. Mirrored right to left. The screen left is moved
out of `#app` into `<div class="screen-leaving" aria-hidden="true" inert>` after it, held in a
**closed shadow root** that adopts copies of the page's style sheets (each read whole from its
file once a screen has loaded it, its fonts left out, its `url()`s resolved from where it was
loaded), scrolled where it was: it is
no part of the page any more, so `document.querySelector`, the tests' selectors and screen
readers find exactly one screen at any time, and it takes no input. It goes once its slide has
ended (360 ms), when nothing of it can be seen any more. Nothing of this under
`prefers-reduced-motion: reduce`, on the first screen, when the same screen is drawn again (a new
language, `force`) or in a browser without shadow roots that adopt style sheets: the screens then
change at once. Input is never held up: the new screen takes taps from its first frame.

The handle may have, besides `unmount()` and `hasUnsavedWork()`:
- `onStep(step)` *extra*: see pushStep.
- `restoreFocus(): boolean` *extra*: called when the screen shows again on the way back; true
  when it put the focus somewhere itself (Home: the card of the tool that was opened), else the
  focus goes to the heading.
- `receiveFiles(files)` *extra*: files shared to the app while this tool shows go to it instead of
  mounting it again (Images to PDF should add shared images to its list, as the app does). For
  images, `/tool/scan` counts as `/tool/images` (one module, tools/images/index.js).
- `discardQuestion(): { title, message?, confirm?, dismiss?, destructive? } | null` *extra*: the
  screen's own wording of the question asked before its unsaved work is lost, by the back arrow,
  the browser's Back and `ctx.back()`; what it leaves out is the generic one's (Discard / Keep,
  `destructive: true`: Discard in the error colour, the focus on Keep). `destructive: false`
  gives plain buttons, the focus on the confirm button.
  Null (or no such function): "Discard your changes?". Images to PDF:
  `discardQuestion: () => ({ title: t('discard_title'), message: t('discard_body') })` ("Discard
  these images?", Discard in the error colour as the app's `confirmDiscard`). Called each time it asks, so it can depend on the screen's state.

A tool module that is missing (404), can't be loaded (offline) or throws in `mount()` gets a
screen of the shell's own: the tool's name in a bar with Back, and `web_tool_unavailable`
("{1} isn't available in the web app yet."), `web_tool_load_failed` ("Couldn't load {1}. Check
your internet connection and try again.") or `web_tool_crashed`, with Try again and Back to Home.

## core/icons.js

- `icon(name, { size = 24, label })`: inline `<svg class="icon">` in `currentColor` from Google's
  Material Icons (Round style, from @material-design-icons/svg, Apache-2.0; icons.js's header says
  so); `aria-hidden` unless `label` names it (`role="img"`).
  Icons that point a way get `icon-mirrored` and turn round in right-to-left languages: the app's
  AutoMirrored ones (arrow_back, arrow_forward, arrow_right_alt, open_in_new, undo, redo, sort, note_add,
  library_books, branding_watermark, menu_book, view_quilt, text_snippet) and the chevrons Annotate's
  panel uses for the previous and next page. Not rotate_left and rotate_right (the app draws its turn
  icons the same in every language) nor format_list_numbered (`tools/build-icons.mjs` writes the list;
  `tests/rtl.test.mjs` compares it with the app's). An unknown
  name draws a rounded-square placeholder and warns once in the console.
- `hasIcon(name)`, `iconNames()` *extra*.
- `ICON_SET` *extra*: `{ name: 'Material Icons', style: 'Round', package: '@material-design-icons/svg',
  version, license: 'Apache-2.0', copyright: 'Copyright Google LLC' }`, for the licenses screen.
- 246 icons: every icon of the Android app (snake_case, e.g. `document_scanner`), plus
  `settings_outline` and `info_outline` (the app's Outlined.Settings and Outlined.Info), plus
  many the web screens may need (zoom_in, drag_indicator, expand_more, upload_file, chevron_left...).
- **Adding icons**: use the name in your code, then run `node tools/build-icons.mjs --js`; the
  script picks up every name used in `site/app/js` (`icon('name')`, `icon: 'name'`,
  `iconName: 'name'`, `placeholderIcon = 'name'`, and names chosen in an expression such as
  `icon(busy ? 'sync' : 'done')`) and lists the names the Material set doesn't have.
  (`--android <path to the app>` checks that every Android icon is listed; `--png` renders only
  the app icons.) tests/shell.test.mjs fails when a name used isn't in icons.js.

## core/tools.js (the registry)

`TOOLS` holds every tool's address and strings: `id`, `title`, `detail` and `keywords` (keys of
`locales/en/common.js`), `icon`, `module` (its screen, `tools/<id>/index.js`), and `accepts`
(`'pdf'`, `'image'`, `'documents'`, or `'reader'` for Read and annotate, which opens a PDF or a
Word, PowerPoint, Excel or EPUB file). `SECTIONS` says which tools Home and Choose a tool list, and
in what order: HomeScreen.kt's sections, tool by tool.

| section (`heading`) | tools |
|---|---|
| View (`home_section_view`) | Read and annotate |
| Create PDF (`home_section_create`) | Images to PDF, Documents to PDF |
| Organize (`home_section_organize`) | Merge PDF, Split PDF, Reorganize PDF, Page layout |
| Edit and sign (`home_section_edit`) | Fill PDF form, Sign PDF, Add page numbers, Add watermark |
| Optimize and protect (`home_section_optimize`) | Compress PDF, Protect PDF, Redact PDF, Flatten PDF, Document info |
| Convert from PDF (`home_section_from_pdf`) | PDF to images or text |

Round three's four tools:

| id | address | name (`title`) | icon | accepts | strings in |
|---|---|---|---|---|---|
| `reader` | `#/tool/reader` | Read and annotate (`tool_reader`) | `menu_book` | `'reader'` | `locales/en/reader.js` |
| `page-layout` | `#/tool/page-layout` | Page layout (`tool_page_layout`) | `view_quilt` | `'pdf'` | `locales/en/page-layout.js` |
| `document-info` | `#/tool/document-info` | Document info (`tool_document_info`) | `info` | `'pdf'` | `locales/en/document-info.js` |
| `from-pdf` | `#/tool/from-pdf` | PDF to images or text (`tool_pdf_to_images_or_text`) | `image` | `'pdf'` | `locales/en/from-pdf.js` |

Their `tool_*`, `tool_*_detail` and `search_keywords_*` strings are in `common.js`, as every
tool's are.

- **Edit PDF** is no tool of its own any more, as in the app: it became the reader's Annotate.
  `edit` is in `MOVED_TOOLS` (`'reader'`) and `MOVED_PARAMS` (`{ annotate: '1' }`), and the
  reader's `alsoFoundBy` holds `web_tool_edit`, `web_tool_edit_detail` and `web_search_keywords_edit` (the
  app's `EditPdfWords`), so Edit PDF's name, line and words find Read and annotate. The three keys
  stay in `common.js` for that. (`MOVED_TOOLS`' values are tool ids, which `tests/site.test.mjs`
  reads to check a page's button names the tool it leads to: an address's parameters go in
  `MOVED_PARAMS`.)
- `takesPdfs(id)`: whether the tool takes PDFs: `accepts` `'pdf'` or `'reader'` (the app's
  `officeKind == null`), every section's tools but Create PDF's. `PDF_TOOLS`: those, in Home's order.
- Compress PDF's keywords are the app's own (`search_keywords_compress`, with "black and white,
  grayscale..."): `web_search_keywords_compress` is gone, now that Compress has Black and white.

## core/print.js

Printing a PDF, where the browser can (the app's `PdfPrinting`): the result, Recent files and the
reader show a Print button or menu row only while `canPrint()` is true.

- `canPrint(): boolean`: true wherever the browser has `window.print`.
- `printPdf(file): Promise<void>`: `file` is an OutputFile or FileItem (`{ name, bytes }`, with
  `password` for a locked PDF, which is used to open it), named by `file.name`; resolves once the
  print screen is up (in browsers whose `print()` waits, once it is closed). Where the browser's
  own viewer can't print it in a frame (the page's policy has `frame-src 'none'`; phones), its
  pages are drawn into pictures that only print shows, after 400 ms with "Getting ready to print…"
  and Cancel. Throws `UserError('print_failed')` when the PDF couldn't be sent to print (shown as
  `tWeb('print_failed')`, "…the device's storage may be full"), and `CancelledError` when Cancel was
  tapped while the pages were drawn: a caller then says nothing (Recent files' Print too). A file
  with `hasPassword` is refused without being read.
- `forgetPrinted(): Promise<void>`: stops a print being got ready and removes the frame, its URL
  and the print layer (the result screen's `forget()`).
  `tWeb('msg_no_printing')` says "Printing isn't available on this device." for a tap that could
  not start it.
- It is in `sw.js`'s `SHELL` because `output.js` imports it, and Recent files' screen (and so
  Home) too; with `errors.js`, it has a `modulepreload` link in `index.html`.

## core/coffee.js

The ways out to where Usugami takes donations. Buy Me a Coffee's own button is a script loaded
from its site, which the "no outside requests" rule and the page's Content-Security-Policy don't
allow: the button is drawn here instead, as an ordinary link in its colours (`--coffee` and
`--on-coffee` in tokens.css: yellow with black words and the `coffee` icon, the same in both themes).

- `DONATE_URL`: `https://buymeacoffee.com/usugami` (the app's `DonateScreen.DONATE_URL`).
- `linkButton({ href, label, icon, cls, iconSize = 18 })`: an `<a>` drawn as a button that opens
  another site in a new tab (`target="_blank"`, `rel="noopener noreferrer"`): the icon, the label
  (`.ui-btn-label`) and a visually hidden "(opens in a new tab)". `el.setLabel(text)`.
- `coffeeButton(cls)`: the "Buy me a coffee" button (`web_donate_coffee`), to `DONATE_URL`.
- `coffeeFloat()`: the same button fixed at the bottom corner of the window (`.coffee-float`).
  main.js adds it once, after `#app`, so Tab reaches it last. It follows the route
  (`onRouteChange`): shown on Home, Recent files, Settings, About and Open-source licenses; hidden
  (`hidden`) while files are worked on (every tool, and Choose a tool), on Donate and GitHub
  Sponsors (where it leads) and on the first launch's language screen. While it shows, `<html>`
  has the class `has-coffee-float`: app.css then leaves 72 px more under `.page`, so a screen's
  last rows scroll clear of it, sets `scroll-padding-block-end` (a control reached with Tab isn't
  left under it) and, in windows under 1000 px wide, lifts snackbars over it
  (`--snackbar-offset: 64px`). Under 600 px wide, and under 480 px high, it is a round 56 px
  button with the cup alone (its words stay its name); in larger windows it shows its words. It
  isn't printed. To show it on another screen, add the
  route's name to `FLOAT_ROUTES`, and check what that screen has at its bottom corner first.

## core/recent.js

A copy of each saved file is kept in this browser (IndexedDB database `usugami`, stores `recent`
and `recentBytes`), newest first, at most 50. Nothing here throws.
- `addRecent(outputFile): Promise<string|null>`: `{ name, type?, bytes, hasPassword? }` (any typed
  array or ArrayBuffer; the bytes are copied); the id of its entry (the one there already when it
  only moves up), or null when it isn't listed. With `hasPassword` the entry holds `locked: true`
  and nothing else about the password (an entry without the field isn't locked; no new database
  version). **Call it whenever the user saves a file** (Save to
  Downloads, Save as, Save to folder; not Share). The same name and contents saved again moves up
  instead of showing twice. When storage is full the oldest files make room; a file that still
  doesn't fit isn't listed. Without IndexedDB, the list lives in memory for the visit. When the
  browser closes the database (the site's data cleared while the app is open), it is opened again
  at the next use.
- `listRecent(): Promise<{ id, name, type, size, savedAt, locked? }[]>` (newest first).
- `getRecentBytes(id): Promise<Uint8Array|null>` (null: gone).
- `removeRecent(id)`, `clearRecent()`: also delete the copies. `removeRecent` resolves false when
  the storage wouldn't let the file go.
- `onRecentChange(fn): unsubscribe` *extra* (this tab and others), `MAX_RECENT` (50) *extra*.

## core/names.js

FileNames.kt, ported with its unit tests.
- `defaultPdfName(date = new Date())` → `'Usugami_20261031_172104'`.
- `sanitizeName(name, fallback)`: illegal characters (and control characters) → `_`, trimmed of
  spaces and dots, `.pdf` dropped, at most 200 UTF-8 bytes cut between whole characters, Windows
  device names get `_` (`'CON'` → `'CON_'`), `fallback` when empty. "Spaces" are Kotlin's
  `isWhitespace`, as the app's `trim()`: no-break, ideographic and other Unicode spaces and line
  separators too (`' Report '` → `'Report'`); a control character at an end isn't
  trimmed but becomes `_` (`'\u0001Report'` → `'_Report'`).
- `baseName('IMG_1.jpg')` → `'IMG_1'`; `withPdfExtension('a')` → `'a.pdf'`.
- `uniqueNames(['Report', 'report'], 'x')` → `['Report', 'report (2)']`.
- *extra*: `withSuffix(base, suffix, fallback, spare = 0)` (`'Report_redacted'`, cutting the base,
  never the suffix; `spare` bytes left free for an ending still to come),
  `withSuffixes(base, suffixes, fallback)` (Split's parts: the base is cut once, for the longest
  suffix, so they all begin alike: `withSuffixes('Report', ['_p1-3', '_p4-6'], 'x')`),
  `uniqueName(base, taken)` (also exported as `unique`, the app's name: `unique('a', ['A'])` →
  `'a (2)'`), `sanitize` (= `sanitizeName`), `naturalCompare(a, b)` ("IMG_2" before "IMG_10", for
  `sort`), `utf8Size(text)`.
- `fileNames` *extra*: `{ sanitize, withSuffix, withSuffixes, unique, baseName, uniqueNames }`, the
  same shape as engine/organize.js's `fileNames` (its own port); tests/shell.test.mjs checks that
  the two give the same names.
- Names in messages (app 1.6.2, `FileNames.listed` and NameList.kt): `listedNames(names)` →
  `{ listed, more }`, all of them when there are at most `LISTED_NAMES + 1` (4), else the first
  `LISTED_NAMES` (3) and how many more; `listOfNames(names)` → `'a.pdf, b.pdf'`, or
  `'a.pdf, b.pdf, c.pdf and 247 more'` (`names_and_more`, common.js), so a message about hundreds of
  files stays short (the message counts them all itself); `namesArg(names)` is the same for an
  engine's message arguments: the string, or `{ key: 'names_and_more', count, args }`, which the
  screen puts in words as it does the engine's messages. Every snackbar that names files uses them:
  `reportFileProblems`, `reportBatchFailures`, the share inbox's and drop zone's `share_unsupported`
  and `share_other_kind`, and Compress and Flatten's notes. names.js imports `tp` from i18n.js.

## core/search.js

ToolSearch.kt, ported with its unit tests (French, Spanish, Hindi and Arabic cases included).
- `words(text): string[]`: lower case, accents, nukta and zero-width joiners dropped, candrabindu
  as anusvara, split at anything but letters, digits and marks. Arabic is folded as people type it:
  vowel marks and the tatweel dropped, أ إ آ ٱ as ا, ؤ as و, ئ and ى as ي, ة as ه.
- `matches(query, text): boolean`: every word typed begins a word of the text; a word of the text
  that begins with the Arabic article ال (and has more than three letters) also counts without it
  ("ملف" finds "الملفات").
- `search(items, query, name(item), moreText(item)): items`: found by name first, then by
  description and keywords, each group in the items' order.

## core/share-inbox.js

Files shared to the installed app (share target, via sw.js) or opened with it (file handlers,
`launchQueue`), and dropped or pasted on Home, are routed as the app routes shared files; one file
opened with the installed app opens in the reader, as the app's Open with. The launcher
shortcuts come in here too.
- `receiveFiles(files, { unreadable = 0, opened = false })`: File objects or FileItems. Kind by the kit's
  `fileKind`. Takes the kind most of them are (ties: PDF, image, Word, PowerPoint, EPUB, Excel);
  snackbars name the files left out (`share_unsupported`, `share_other_kind`) and count those that
  couldn't be read (`msg_share_unreadable`). PDFs open Choose a tool; images `/tool/images`; Word,
  PowerPoint, Excel and EPUB files Documents to PDF (`/tool/documents`, in `SHARE_TARGETS`), which
  takes the converter of the kind most of them are, with the files as `ctx.files`, in
  place of the screen showing (`replaceScreen`: Back then leads Home, as in the app). PDFs shared
  while Choose a tool shows join those listed. When the screen showing has unsaved work it asks
  first, as the app: on a result not saved (`step` 'result') "Discard this PDF?"
  (`pdf_discard_title`) with `share_discard_body`, or `pdf_discard_shared_body` for images; else
  "Discard your changes?" with `share_discard_changes`, or `pdf_discard_shared_changes`. Keep
  makes the files wait until the user leaves that screen, and files shared meanwhile (or while
  the question is open) join them with no question; when the screen is left, all of them are
  sorted again as one share (the kind most are opens, the others are named). While the first
  launch's language screen shows, shared files wait for the choice the same way. A tool showing with `receiveFiles` gets them directly, with
  no question; images shared while Scan document shows (`/tool/scan`, the same screen as Images to
  PDF) go to it that way too. Over a result of other files than PDFs (images, a text file: no
  `picture_as_pdf` among `.ui-result-icon`s) the words are the app's for "what you just made":
  `files_discard_title`, `share_discard_body_files`, `files_discard_shared_body`.
- **A job under way** (a kit progress dialog shows, `dialog.ui-dialog--progress[open]`): files
  shared or opened wait for it to end, saying so once (`share_waits`, or `reader_open_waits` for a
  file opened); files shared meanwhile join them. Then they open as above (asking over a result
  not saved). The app waits the same way while a PDF is being made.
- **Opened with the installed app** (`opened: true`, from `launchQueue`): one file of a kind the
  reader opens (`READABLE_KINDS`: PDF, Word, PowerPoint, EPUB, Excel; `opensInReader(kinds)`)
  opens in the reader (`/tool/reader`, `ctx.files`), in place of the screen showing; a reader
  showing gives way to it (it is another file, not more for that one). Shares waiting are dropped,
  as the app's `open` drops them. Over unsaved work it asks in the words for a file opened
  (`reader_open_discard_changes`, `reader_open_discard_body`, `reader_open_discard_files`); Keep
  makes it wait until that screen is left. Several files, or an image (the app is never offered
  to open one, only to share it), are taken as a share: PDFs still go to Choose a tool.
- Pure, for tests: `kindOfShared(type, name, sharedAs)` (SharedFiles.kindOf), `chosenKind(kinds)`,
  `sortShared(items, kinds, nameOf)` → `{ kind, taken, unsupported, otherKind, target }`,
  `fallbackName(kind)`, `SHARED_KINDS`, `SHARE_TARGETS`, `READABLE_KINDS`, `opensInReader(kinds)`,
  `shortcutStep(target, scene)` (ShortcutRules.step, below), `SHORTCUTS`.
- `getSharedPdfs()`, `setSharedPdfs(items)`, `clearSharedPdfs()`: the PDFs on Choose a tool (the
  reader's Tools sets them to its PDF, then opens `/choose` in its place).
- **Launcher shortcuts** (the manifest's `shortcuts`, the app's AppShortcuts.kt and
  ShortcutRules.kt): `SHORTCUTS` = Scan `/tool/scan`, Images `/tool/images`, Merge `/tool/merge`,
  Compress `/tool/compress`. A shortcut opens the app at `./?shortcut=<id>`, or, with the app open
  already (`launch_handler` `focus-existing`), hands that address to `launchQueue` with no files.
  `runShortcut(id)` acts on it: `shortcutStep(target, { place, working, waiting, unsaved,
  editorIdle })` → `'busy'` (a job under way: `shortcut_busy`), `'stay'` (files waiting or a
  dialog showing: the app only comes to the front), `'ask'` (a tool with unsaved work: its
  `discardQuestion()`, else `tool_discard_title` / `pdf_discard_title` / `files_discard_title`
  with `shortcut_discard_changes` / `_body` / `_files`; Discard opens it), `'open'` (in place of
  the screen showing, `replaceScreen`, so Back leads Home), or `'add-photo'`. Web differences:
  `'add-photo'` (Scan over the editor's plain list) only brings the app to the front, as the
  camera can't open without a tap; and Merge or Compress over the editor ask first when it has
  images, which the web's editor doesn't keep once left (the app's wait for Back). At the first
  launch a shortcut waits for the language choice. The page's own `?shortcut=` leaves the address
  at once, and the same launch handed over again by `launchQueue` (within a second) is used once.
- `initShareInbox()` (main.js only).

**Passwords**: Choose a tool opens each shared PDF with the kit's `openPdf` (asking for passwords
in turn); a FileItem whose password was given there carries it as `item.password` when it reaches
the tool. Open it with `openPdf(item, { password: item.password })` so the user isn't asked twice.

## Vendor wrappers (js/lib/pdfjs.js, js/lib/tesseract.js)

- `openPdfJs(bytes, { password, ...more }): Promise<PDFDocumentProxy>`: pdf.js with this site's
  worker (one for every document: `pdfWorker()` *extra*, made again if it has gone; `worker: null`
  gives a document its own; ten PDFs used to be ten threads and 130 MB more), what a failed open
  held freed (pdf.js keeps it otherwise: a damaged PDF, or each password tried, left a worker and a
  copy of the file until the page closed), character maps, standard fonts, WebAssembly decoders and colour profiles, on a copy of
  `bytes` (pdf.js detaches the buffer it gets; `data` can't be overridden). Any other getDocument
  option in `more` is passed through and wins over the defaults (`useWorkerFetch: true`,
  `isEvalSupported: false`, `enableXfa: false`, `stopAtErrors: false`, `cMapPacked: true`), e.g.
  `openPdfJs(bytes, { fontExtraProperties: true })`. Rejects with `pdfjsLib.PasswordException`
  (code 1 needed, 2 wrong). **pdf.js 6.5.438's PDFDocumentProxy has no `destroy()`**: free a
  document with `doc.loadingTask.destroy()` (a PdfSource's `close()` does that). `pdfjsLib` is
  exported too.
- `createOcrWorker(lang, { logger, errorHandler, config } = {})`: a tesseract.js worker for
  `'en' | 'fr' | 'es' | 'hi' | 'de' | 'pt' | 'id' | 'it'` (`OCR_LANGS`: `eng`, `fra`, `spa`, `hin+eng`, `deu`,
  `por`, `ind`, `ita`; Arabic is not read), LSTM only, its worker,
  engine and data from this site (`cacheMethod: 'none'`; the service worker keeps them).
  `logger(message)` gets its progress. `errorHandler(error)`, when given, gets a failed job's
  error (the job's promise still rejects) instead of tesseract.js throwing it in the worker's
  message handler, where nothing can catch it (an uncaught page error). `config` (Tesseract
  parameters, createWorker's 4th argument) is set as the engine starts, for parameters
  setParameters can't change later: `{ config: { tessedit_char_whitelist: '0123456789' } }`. Each is
  passed on only when given. Call `worker.terminate()` when done.

## Screens (js/screens/)

Each exports `mount(ctx)`. Also exported, for reuse:
- `recent.js`: `recentRow(file, now?)` (RecentFileRow: an `<li class="recent-row">`, a slice of the
  list's one sheet (`<ul class="recent-list ui-slices">`), holding a kit row (`listItem`): the
  24 px glyph of the file's kind (`kindIcon(type)` *extra*: `picture_as_pdf`, `image`,
  `text_snippet`, `folder_zip`), the name (`.recent-name`, two lines at most) over "when · size"
  (`.recent-detail`, tabular), the whole row one button (`.recent-open`) but for the 48 px menu
  button at its end (`.recent-menu`); open, menu with Open, Share (only where
  the browser can share files, as the result screen), Remove from list; the row's button is named
  by its visible text; a failure says the UserError's words, `web_share_failed` or
  `web_recent_open_failed`; a share whose tap the browser no longer counts offers one more tap,
  `web_recent_share_ready`), `keepRowFocus(list | () => list, fallback)` *extra* (call before
  drawing the rows again: the focus goes to the row now in the place of the one removed, else
  `fallback()`; Home and Recent files use it), `savedWhen(ms, now?)` (time today, "Nov 3" this year, "Nov 3, 2025" before),
  `openRecent(file)`, `shareRecent(file)` (through the kit's output.js `openFile` / `share`; a file
  whose copy is gone gets "Can't open this file" with Remove from list / Keep).
- `settings.js`: `chooseDialog({ title, options: [{ value, label, lang? }], value }): Promise<value|null>`
  (the app's radio-choice dialog, built with the kit's `radioRows()`: a `radiogroup` named by the
  title, a radio row a choice, the focus starting on the one chosen; a tap chooses (also the one
  already chosen) and closes it, once; the arrow keys only move the choice, Enter or Space chooses
  the one focused; Cancel; the list scrolls when the dialog is too short; it isn't given as the
  dialog's description), `chooseAppearance()`,
  `chooseLanguage()`, `nativeName(language)`, `externalRow({ icon, title, detail, href })` (a list
  row opening a new tab, `rel="noopener noreferrer"`, with the 20 px open_in_new glyph in
  `onSurfaceVariant` 16 px after its words), `APPEARANCES`, `currentAppearance()`,
  `WEBSITE_SOURCE_URL` (https://github.com/Nath-Goa/usugami-website), `WEBSITE_NOTICES_URL`
  *extra* (its THIRD_PARTY_NOTICES.md on GitHub).
- `settings.js`'s rows are the app's, on one sheet (`sheet({ divided: true })`, `.settings-list`):
  Language, Appearance, Source code on GitHub, Donate (no detail line since the app's 4.0.3, as its
  page leads to GitHub Sponsors too), About Usugami.
- "Delete saved signature" (`core/kept-signature.js`, `docs/api/sign.md`) is a row after
  Appearance, only while a signature is stored in this browser, also when another tab stores or
  deletes it. It asks nothing: it removes the stored copy, turns Sign PDF's switch off and forgets
  the signature in use, here and in other tabs; the focus moves to the next row and a snackbar says
  "Saved signature deleted."
- `donate.js` (DonateScreen.kt's `DonateScreen`): how to donate through Buy Me a Coffee in four
  numbered steps on one sheet, the first with the address and the "Buy me a coffee" button
  (`coffeeButton('donate-coffee')`, in place of the app's "Open Buy Me a Coffee"), "Thank you!",
  then a text button, "Donate with GitHub Sponsors instead", to `#/settings/donate/github`.
  `donatePage(ctx, { title, intro, steps: [{ text, address?, link? }], after? })` draws such a
  page (the steps are an `<ol role="list" class="donate-steps ui-surface">`, each number a lilac
  circle at least 32 px across, the hairlines between steps starting where their words do). The
  yellow Buy Me a Coffee button stays, by the owner's wish, in place of the app's primary button.
- `sponsors.js` (`GitHubSponsorsScreen`): the other way, in four steps, the first with "Open
  GitHub" to `ANDROID_SOURCE_URL`: the app's repository, whose Sponsor button the second step
  names (its `.github/FUNDING.yml` lists both ways), as in the app.
- `feedbackRow(title?)` in `settings.js` opens the same two links from Settings, About and an
  empty search on Home. The email draft and the public GitHub Ideas draft carry only the
  translated subject and prompt. Both leave the final edit and send to the visitor.
- `about.js`: `APP_VERSION` (`'4.4.0'`, the version of the Android app the web app follows: change
  it with each release the web app catches up with), `ANDROID_SOURCE_URL`, `appIcon()`. The name under the
  icon is `about_edition_name_standard` ("Usugami™"), the one place in the app where the name
  carries the trademark sign, as on the Android app's About screen. About links the
  website's source code and its third-party notices as ordinary links (new tab), as the
  MIT/BSD/IJG/Leptonica licenses of code inside the libraries want their notices reachable.
- `language.js` (LanguageScreen.kt): no top bar; the app icon, "Choose your language" (display),
  its line, then one sheet of the languages' own names as rows (each marked with its language and
  written in its own direction, `nativeName()` of settings.js, so the Arabic row reads right to left
  on a left-to-right screen and the others left to right on an Arabic one; hairlines from 16 px). Nine rows. After the choice (a second tap is ignored), goes on to `ctx.params.next`
  (the address the app was opened at), else Home.
- `licenses.js`: `THIRD_PARTY` rows `{ name, version (a vendor/VERSIONS.json package, whose version
  shows) or fixedVersion, packages? (every VERSIONS.json package the row covers, when more than
  `version`), purpose (string key), license, copyright, text (license file served with the
  site, relative to site/app/, a `.txt` or `.md` the browser shows; fontkit's lists what is
  bundled in it too), home }`; `packagesOf(row)` *extra*. Add a row when adding a
  library: tests/shell.test.mjs fails when a VERSIONS.json package isn't covered. The screen also
  links the website's source code and THIRD_PARTY_NOTICES.md. The icons' row takes its name and
  version from icons.js's `ICON_SET`. The text lies on the ground as the app's legal texts
  (`.page--legal`: 24 px at the sides, 544 px at most, 10 px between blocks, headings in
  titleMedium, the rest bodyMedium), fading in over 250 ms.
- `about.js`'s screen: the header (icon, name, version, the edition's line), the privacy sheet (the
  lock glyph and the web's two lines), one sheet of rows, the copyright line.
- `recent.js`'s Recent files screen has Clear list as a text button in its top bar, as the app
  (a topBar action with a label and no icon). A row's tap opens its file (`openRecent(file)`): a
  PDF in the reader (`navigate('/tool/reader', { files: [fileItem], from: '/recent' })` from the
  list; from Home's rows without `from`, so Back leads Home), and Back comes back to the list with
  the focus on that row (`restoreFocus`, and Home's, through `focusOpenedRow(list, from)`: the
  mark names the list the row was tapped in, `'recent'` or `'home'`, and goes at the first look
  either way, so Recent files left by another way doesn't send Home's focus to that row); another file
  as the result's Open opens it (`output.js`'s `openFile`). A copy that is gone gets the "Can't open
  this file" dialog (`recent_lost_title`, `web_recent_lost_body`, Keep and Remove from list). The
  row's menu: Open, Share (where the browser shares files), Print (a PDF that isn't `locked`, while `canPrint()`:
  `printRecent(file)`; Cancel says nothing, a failure `tWeb('print_failed')`), Remove from list.
- `home.js` (HomeScreen.kt), top to bottom: the wordmark bar (`topBar({ wordmark: true })`) with
  Settings; the subtitle; Scan document (`.home-scan`): a lilac sheet (`.scan-card`) on two
  under-sheets (`.ui-stack data-sheets="2"`), the 44 px scanner glyph beside one `<h2>` holding the
  name and its line, Take photo and Upload images side by side (both labels shrink together in
  half-sp steps while a word doesn't fit, and the buttons stack, `.scan-card-buttons.is-stacked`,
  where they would go under 11 sp: WholeWords.kt), and the quiet "ID card: both sides on one page"
  (`.scan-card-id`), which calls `navigate('/tool/scan', { params: { card: '1' } })` (C6); Recent
  files (`.home-recent`: the heading and See all on one baseline over one sheet of the three
  newest rows); the search well (`searchField()`, `#home-search`, with the "/" key shown on
  computers); then the sections, each a heading (16 px above, 8 below) over one sheet of rows
  (`listItem`, `[data-tool-card="<id>"]`, 10 px above and below). Scan document and Recent files
  come and go as sections (`section.js`); the search's results cross-fade with the sections over
  150 ms: a count line (polite), Scan document first when found, one sheet of rows. Home is 592 px
  at most, each block carrying its own 16 px margin.
- `section.js` *extra*: `showSection(el, show, { animate })` (Motion.kt's sectionEnter and
  sectionExit: fading in over 120 ms while opening downwards on the ui spring; fading out while
  closing upwards; at once under reduced motion; a section leaving is inert and hidden from screen
  readers until it is gone), `sectionShown(el)`, `reducedMotion()`, `duration(token, fallback)`.
- `home.js`: the sections of `core/tools.js`'s `SECTIONS` (`SHOWN_SECTIONS`: all of them), in
  the app's order: View (Read and annotate), Create PDF (Images to PDF, Documents to PDF),
  Organize, Edit and sign, Optimize and protect, Convert from PDF (PDF to images or text). The
  search looks through Scan document and those tools, each by its name, then its
  detail and keywords (`tWeb`), with the names, details and keywords of the tools it stands for
  (`alsoFoundAs`: Documents to PDF's four converters, `CONVERTERS`) and the words that also find
  it (`alsoFoundBy`), and `search_keywords_batch` for the tools for several files; Scan document
  comes first whatever its rank (SearchResults). Documents to PDF's card picks Word, PowerPoint,
  Excel and EPUB files together, several at once (the four converters' accept lists, and
  `application/octet-stream` on Android as for EPUB), then opens `/tool/documents` with them,
  which sorts them; with none of these kinds Home stays and says `share_unsupported` (the app's
  onDocuments and pickDocuments). Read and annotate's row (onOpenFile) picks one PDF, Word,
  PowerPoint, Excel or EPUB file (the app's `ReaderTypes`), then opens `/tool/reader` with it; a
  file of another kind leaves Home as it is, saying the reader's `reader_cant_open` (its strings
  loaded for it; where they can't be, offline before the reader was ever used,
  `share_unsupported`). Read and annotate's search also finds Edit PDF's words (`alsoFoundBy`).
- `home.js`: "/" goes to the search field only while no control has the focus (the page, or the
  heading the router focused): a "/" typed or spoken on a card stays there (WCAG 2.1.4). Back from
  a tool opened from a row focuses that row (`restoreFocus`). Take photo opens the camera (a picker on computers) and goes to
  `navigate('/tool/scan', { files, params: { camera: '1' } })`, the scan's Photos screen (Take
  another, Done), then Crop page for each photo and one Filters screen; Upload images goes to
  `navigate('/tool/scan', { files })`, which starts at Crop page (docs/api/images-ui.md). The
  picker opens within the tap (files.js is imported up front: mobile Safari opens no picker after
  an await).
- `choose.js`: opens the shared PDFs with a `signal` its unmount aborts, so leaving takes a password
  question with it; PDFs opened for a list since replaced are closed. `takesShared(id, count)` (ShareScreen.takesShared: any tool of
  PDFs for one PDF, `takesPdfs`, Read and annotate among them; Merge PDF and the batch tools for
  several), `toolsForShared(count)`: under Home's headings in the app's order (PdfToolSections),
  those with no tool for PDFs left out (Create PDF always). For one PDF: View (Read and annotate),
  Organize (Merge, Split, Reorganize, Page layout), Edit and sign (Fill PDF form, Sign, Add page numbers, Add
  watermark), Optimize and protect (Compress, Protect, Redact, Flatten, Document info), Convert from
  PDF (PDF to images or text). For several: Merge PDF; Add page numbers, Add watermark; Compress PDF,
  Protect PDF, Flatten PDF. The reader's Tools opens it in the reader's place with the reader's PDF. The screen (ShareScreen.kt):
  the 4 px bar while files arrive and the tools once all are in come and go as sections; a sheet
  per PDF (`fileCard` with `pages`, so its other pages fan under the thumbnail); with several, the
  hint; then the sections as on Home (a heading over one sheet of rows).

## CSS (css/app.css)

Drawn in the `--u-*` tokens only (no old alias, no raw colour but Buy Me a Coffee's own yellow,
`--coffee`; no hover, no shadow; logical properties). For everyone: `[hidden]` always hides;
`.visually-hidden`; `.page` (a screen's content under its top bar: 16 px at the sides, 8 above,
16 below with the safe area, centred at most 560 px wide), `.page--legal` (the legal text: 24 px
at the sides, 544 px at most); `.icon`; `.screen` is the ground, so one screen covers another.
The rest (`.home-*`, `.scan-*`, `.recent-*`, `.choice-list`, `.about-*`, `.license*`, `.donate-*`,
`.language-*`, `.coffee-float`, `.choose-*`, `.shell-*`, `.screen-*`, `.route-progress`) is the
shell's own; the screen change's rules are under "The screen change" above (`:host()` rules
style the picture of the screen left inside its shadow root). `html` has a `scroll-padding` clear
of the sticky top bar, and of the bottom bar while a screen has one, so a control reached with Tab
isn't left under them. In Windows' contrast themes (forced colours) the shell's own parts drawn by
a background (filled buttons, the steps' circles, the coffee button) get a border; the kit's
sheets and wells draw their own.

## Strings (locales/en/common.js)

Shared by every screen; don't redefine these keys in another namespace. Copied from strings.xml
(same keys and English): `app_name back cancel cancelling ok open open_file share share_file
share_all save save_file keep discard undo redo`; Home (`app_name home_subtitle settings
scan_title scan_detail scan_upload add_from_camera scan_id_card home_section_* home_search_*`); every tool's
and converter's `tool_*`, `tool_*_detail`, `search_keywords_*` and `search_keywords_batch`
(`tool_documents`, `tool_documents_detail` for Documents to PDF; `tool_reader`, `tool_page_layout`,
`tool_document_info` and `tool_pdf_to_images_or_text` with their `_detail` and `search_keywords_*`;
`web_tool_edit`, `web_tool_edit_detail` and `web_search_keywords_edit`, which find Read and annotate); Recent files
(`recent_*`); Settings, Donate and About (`language_* settings_* appearance_* donate_* about*`); sharing
(`share_title share_several_hint share_unsupported share_other_kind msg_share_unreadable
share_waits tool_discard_title pdf_discard_title files_discard_title share_discard_*
pdf_discard_shared_* files_discard_shared_body`); a file opened with the installed app
(`reader_open_waits reader_open_discard_changes reader_open_discard_body
reader_open_discard_files`); picking
(`pick_pdf pick_pdfs add_pdfs pick_several_hint remove_file move_file_earlier move_file_later`);
opening PDFs (`pdf_import_failed[_many] pdf_certificate_unsupported[_many] pdf_wrong_password
pdf_password_* pdf_unlock pdf_password_removed open_no_space[_many]`); work (`pdf_working[_many]
batch_progress batch_failed progress_pages progress_files page_count pdf_process_failed
file_problem`); the result screen (`result_* save_to_downloads save_as save_all_to_folder zip_*
back_to_editing start_over start_over_title not_saved_note pdf_saved_downloads msg_saved*
msg_not_saved msg_save_failed`, and the result of images and text: `result_heading_image_one`, `result_heading_image_many`,
`result_heading_text_one`, `web_result_heading_text_many`, `web_result_text_title copy copy_text show_more show_less
result_text_more msg_text_copied msg_text_too_long msg_copy_failed`); Print (`print print_file
print_failed msg_no_printing`); the installed app's shortcuts (`shortcut_scan web_shortcut_images
shortcut_merge shortcut_compress shortcut_busy shortcut_discard_body shortcut_discard_changes
shortcut_discard_files`); errors (`msg_convert_failed msg_image_unreadable
msg_out_of_memory msg_out_of_space msg_unknown_error pdf_import_failed`). Web-only keys start with
`web_` (`web_more_options` "More options", `web_more_options_for`, `web_try_again`, `web_page_title` "{1} –
Usugami", `web_home_title`, `web_recent_open_failed`, `web_recent_share_ready`,
`web_opens_elsewhere`, `web_size_*`, `web_home_subtitle`, `web_tool_documents_detail` and
`web_tool_word_detail` (their lines on a device, where the app says phone), `web_print_failed` and
`web_msg_no_printing` (Print's two lines, read through `tWeb`),
`web_about_notices` "Third-party notices", `web_about_notices_detail`, `web_donate_coffee` "Buy
me a coffee" (the button's words), `web_licenses_notices`,
`web_lic_*`...).

## Service worker (sw.js) and manifest

- Its version line is exactly `const VERSION = 'dev';` (the deploy workflow puts the commit there).
- Code is kept per version, so offline the app never runs files of two versions together (a
  renamed export would break it): the shell in `usugami-shell-<VERSION>`, code kept as it is
  used (modules, CSS, strings, libraries, anything not data) in `usugami-code-<VERSION>`; data the
  same in every version (`fonts/`, `vendor/tesseract/lang/`) in `usugami-runtime`. Installing a
  new version fetches again the code the last one had kept (checked with the server: unchanged
  files cost a 304), then what that code now imports and the style sheets it loads with
  `ensureCss(new URL('….css', import.meta.url))`, read with the same patterns as the shell test
  (`keepWithImports`), so the tools used before still open offline, also when they import a module
  new in this version. A tool another took over (`TAKEN_OVER`: Rotate PDF's and Delete pages'
  `index.js`; Edit PDF's) brings the files of the tool that took it over and its strings, from
  which the rest follows: Reorganize PDF; for Edit PDF the reader, the Annotate panel
  (`tools/edit/panel.js`) and the reader, Redact PDF, Documents to PDF and Edit PDF strings the
  reader loads.
  Strings a tool newly loads (`loadStrings`) are not found that way. Activating it deletes the old
  versions' shells and code (and code an older worker left in `usugami-runtime`). Offline the
  shell answers first.
- `const LANGUAGES = ['en', 'fr', 'es', 'hi', 'de', 'pt', 'id', 'it', 'ar'];` in sw.js lists the codes of `locales/languages.js` (the test checks
  they agree): each language's `common`, `kit` and `mark` strings are in `SHELL`, so the app opens
  offline in the language chosen. The Devanagari and Arabic fonts and the text recognition data are
  not in `SHELL`: `isData()` keeps them when a screen first uses them.
- Install: keeps the shell in `usugami-shell-<VERSION>`: index, CSS (`mark.css` too), every module
  main.js and the shell's screens import (core, screens, the kit with output.js's result-mark.js and
  print.js,
  engine/mark-layout.js and its outlines, engine/mark-glyphs.js, and what files.js imports from
  engine/images/), fflate, the common,
  kit and mark strings, icons. A module added to that import graph, or imported by a module in
  `SHELL`, must be added to `SHELL` (tests/shell.test.mjs checks both, and the CSS those modules
  load), or the app can't start offline after its first visit. Each file is asked for with
  `cache: 'no-cache'` (a 304 for what the page has just loaded, not a second download). A file
  missing on the site (404, 410) doesn't stop the install. A file the network or the server
  failed to give (the connection dropped, a 5xx), or that there was no room to keep, does, and so
  does one of the code the last version had kept: the install fails, the last version stays in
  charge with its whole copy (activating the new one would delete it, and the app would no longer
  open offline), and the browser installs the new version again at the next visit.
- Same-origin GET: network first, and for code really the network: the request is made with
  `cache: 'no-cache'` (`asked()`), because the host lets the browser's HTTP cache answer for ten
  minutes (GitHub Pages: `max-age=600`), which just after a deployment would give the last
  version's modules beside the new one's. A copy that is still good costs a 304. Pages, requests
  that already say how to use the cache (a reload) and data that is the same in every version
  are asked as the browser asks them. A whole good answer (200, same origin) is kept (code in
  `usugami-code-<VERSION>`, data in `usugami-runtime`) as it is first fetched, not before: vendor libraries, fonts
  (`fonts/*.ttf`, and `vendor/noto-sans-devanagari/` and `vendor/noto-sans-arabic/` for the screens in Hindi and Arabic), text recognition's engine and language data (`vendor/tesseract/**`, 4.8–8.4 MB a
  language, fetched by the page and by Tesseract's worker), tool modules and their CSS. So text
  recognition in a language, a font or a tool used once works offline afterwards; one never used
  doesn't. On a first visit the page is used before the worker is installed and has taken control:
  what it loaded then (a tool, a font) is asked for again when the worker takes control
  (`controllerchange`, `keepWhatLoaded()` in main.js, the files not kept yet only), so it is kept
  too. Files a worker of the page loads (text recognition's language data) are not in that list. Writing the copy is part of the fetch event (`waitUntil`), so the worker isn't stopped
  halfway through a large file. Without a network, or when the server fails (5xx), the kept copy
  answers (any one, whatever it was asked with: `ignoreVary`), and the app's page (`app/`,
  `app/index.html`, with any query) gets the shell; another address under `app/` gets its own copy
  if one is kept (a license text opened in its tab), else nothing (`app/tool/split`: the shell's
  relative files would load nothing there).
  App addresses with a query (`?share=<id>`) aren't kept. Other origins and Range requests are
  never touched. Old shells are deleted on activate; the runtime copies stay (network first keeps
  them fresh).
- A connection that is up but gives nothing (a captive Wi-Fi, a lost signal): a request with a
  copy kept waits `NETWORK_WAIT` (4 s) for the network's answer, then the copy answers. The wait
  is for the answer's headers (`fetch` resolves there), so a slow file that has begun to arrive is
  never cut. A request with no copy (the first visit, a tool or a text language never used) waits
  as long as the browser does. The same holds for code, pages and data (fonts, text recognition's
  languages): all go through `networkFirst`. A page (or worker) one of whose requests the copy
  answered is in `waited`: its other requests with a copy are answered from it at once, so the
  app opens in one wait (4.1 s in the test; 8.1 s without `waited`, one wait for the page and one
  for its modules) and runs one version's files; its next page asks the network again. The
  request that ran late goes on: for data its answer then replaces the copy (`waitUntil`); for
  code and pages it is cancelled (an `AbortController`: a request left hanging would hold up the
  next page's request for the same address, in Chromium, until the browser's own timeout, so the
  app would open from its copy after the wait again even with the connection back), its answer
  being dropped anyway, as the copy is this version's (one commit) and a late answer is
  either the same file or a newer version's, which belongs to that version's worker (it fetches all
  its files when it installs) and kept here would mix two versions in this one's copy. Where some
  files of one page come in time and others don't just after a deploy, that page can still run
  files of two versions, as any network-first page could; the next one is whole.
- License texts: the files the Open-source licenses screen links (`licenses.js`'s `text: '…'`,
  read from the shell's copy of the screen: `vendor/*/LICENSE*`, `fonts/OFL.txt`) are kept when
  that screen is first opened (its module's request starts `keepLicenseTexts`), so they open
  offline from then on. Not in `SHELL`: 11 files, 91,468 bytes (31,401 compressed), where the shell
  is 75 files, 1,144,047 bytes (about 433,000 compressed): 8 % more for every visitor, for a
  screen few open. In `usugami-code-<VERSION>` (a new version fetches them again with the rest of
  the code), `fonts/OFL.txt` in `usugami-runtime`. Opened for the first time offline, the screen
  shows, but its texts don't open.
- Out of the worker's reach: About's "Privacy policy" (`../privacy/`) and "Get the Android app"
  (`../download/`) are pages of the website, outside the worker's scope (`app/`), so the app's
  worker can neither answer nor keep them: offline they get the browser's error page, as they open
  in a tab of their own. (A worker for the whole site would be needed; the website's pages are
  not an app that works offline.)
- Share target: `POST share-target` (multipart, field `files`). The files are kept in the cache
  `usugami-share` under `share/<id>/<n>` with `share/<id>/index`, and the app opens at
  `./?share=<id>`; share-inbox.js reads them, deletes them, and routes them. A POST whose `Origin`
  header names another site (a form there, sent by itself) is answered with the app's page and
  nothing of it is kept (`fromAnotherSite`); one with no origin, or `null`, is taken, as the
  system's own share may come.
- Manifest: name Usugami, start_url/scope/id `./`, standalone, colours from tokens.css, icons 192,
  512, maskable 512 and SVG, `share_target` (PDF, images, .docx, .pptx, .xlsx, .epub) and
  `file_handlers` for the same (consumed through `launchQueue`: one PDF or document opens in the
  reader, images and several files go as a share), `launch_handler` focus-existing. The share
  target takes files only (no `title`, `text`, `url`), so the app isn't offered for sharing text or
  links, as the Android app's filters. `shortcuts`: the app's four (AppShortcuts.kt), in its order,
  each `short_name` the app's short label (`shortcut_scan`...) and `name` its long one
  (`scan_title`, `tool_images`, `tool_merge`, `tool_compress`), opening `./?shortcut=<id>`
  (share-inbox.js). Each has the app's own icon for it, `icons/shortcut-<id>-96.png`, drawn by
  `tools/build-icons.mjs --png` from the app's `ic_shortcut_<id>_glyph.xml` on the brand colour. The description names what the web app does, without
  "rotate" (Reorganize PDF's work) or "edit" (the reader's Annotate).

## Tests

`node tests/shell.test.mjs` (`--quick`: Chromium only, no screenshots). Covers the ported unit
tests (ToolSearch, FileNames, SharedFiles), common.js against strings.xml, Home in Chromium,
Firefox and WebKit at 360 and 1366 px (every tool in its section, in the app's order, no outside
requests, no sideways scroll; 592 px and centred on a desktop), Home's blocks in order with one
divided sheet of rows a section, the Scan block on its under-sheets with its buttons side by side
and stacked under 200 % text at 320 px, the ID card button's address and `card=1`, the screen
change (one screen in the page, the new one over the old and the old taking no input, Back
sliding it away, nothing of it left once over, none at all under reduced motion), search (Scan document first whatever its rank, Documents to PDF
found by its converters' words, Read and annotate by Edit PDF's, Page layout by "crop", Document
info by "metadata", Compress PDF by "grayscale"), the registry's sections and `#/tool/edit` (the
reader in Annotate, also offline after a deploy), routes and Back with the unsaved-work
question and steps, Documents to PDF's picker on Home (the four kinds, several at once; none of
them: Home stays), the old addresses of the converters, Rotate PDF and Delete pages, missing tool
modules, Settings (appearance applied and kept from its radio rows by tap and by keys, language, About links, licenses), Donate and
GitHub Sponsors (steps, the two links, Back), the floating "Buy me a coffee" button (where it
shows and hides, its place, size and words at 360, 768 and 1366 px, the room under each screen's
content, snackbars above or beside it), Recent files
(order, de-duplication, 50 max, menu, a PDF into the reader and Back to its row, Print and its
Cancel, Clear list, lost copies, no storage), shared/dropped files routing with Choose a tool (its
lists for one PDF and several), files opened with the installed app (the reader; waiting for a
job; asking over work; several as a share), the launcher shortcuts (ShortcutRulesTest ported; at
start used once; asking, busy, the editor), Home's Read and annotate row, the manifest (its
shortcuts) and icons, the service worker offline and its share
target, and 320 px layouts. Screenshots go to `tests/output/shell-*.png`. Also: FileNames' Kotlin
whitespace and `names.js` against organize.js's `fileNames`; icons.js's header and every icon
name used; the shell precache against the start's import graph; the screen's own discard question
(back arrow, browser Back) and a language change keeping unsaved work; Take photo / Upload images
(params, the picker opened within the tap); images shared while Scan document shows; the lib
wrappers (`openPdfJs` options, `createOcrWorker` errorHandler and config); About/licenses links and
every VERSIONS.json package listed; Back closing a dialog or menu first and answering the discard
question as Keep (and Discard leading Home); tab titles, the main landmark and the skip link;
files shared opening in place of the screen showing, worded as the app at a result, joining
those waiting or on Choose a tool; the first launch in a German browser (asked in German, French
chosen, the address with its query kept and shared files waiting, web strings falling back to the
app's translation, kept after a reload); German and Hindi at 320 px; a language chosen offline,
and its tool's strings fetched once online again; two tabs and the language each shows; one pdf.js
worker and nothing left by failed opens; the license texts served as text and links with
noreferrer; the modulepreload list and the CSP; `yieldToUI` keeping frames and timers going and
announcements waiting for a modal dialog; contrast-theme outlines and scroll padding; a deploy
of a second version (offline, only its code); offline, no shell at `app/a/b/c`; a connection
that gives nothing (the app opens from its copy in one wait, a tool and a font from their copies,
and a slow answer that has begun is not cut); the license texts opened offline in their tabs once
Open-source licenses was opened; and text
recognition, fonts, a tool and a library working
offline after their first use (Chromium with its offline switch; with `--browser firefox` or
`webkit`, the site's server is stopped instead, as their offline switch doesn't reach service
workers).
