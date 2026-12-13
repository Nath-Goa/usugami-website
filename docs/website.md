# The website pages

The website is four hand-written HTML pages, plus a page for each tool made from them, all sharing
one stylesheet. They tell people what Usugami is, send them to the web app (`site/app/`) or the
Android app, and hold the privacy policy; the tool pages are what people find when they search for
a task ("merge PDF", "compress PDF"). There is no framework and no build step when deploying: the
tool pages are written by `tools/build-tool-pages.mjs` and committed. JavaScript is used for two
small jobs only: following the theme chosen in the web app, and finding the site's root on the 404
page.

| File | What it is |
|---|---|
| `site/index.html` | Home: what Usugami is, the web app first and then the Android app, screenshots, every tool of the Android app in the sections and order of its Home (Scan document above them, then View, Create PDF, Organize, Edit and sign, Optimize and protect, Convert from PDF; a note under each tool the web app doesn't have, such as PDF to EPUB, PDF to Word and Translate PDF) and what works everywhere (the Usugami watermark among it), privacy highlights, the three editions in brief, Translate PDF (`#translate-pdf`), source code and license |
| `site/download/index.html` | Download: the latest version, the three editions compared, Translate PDF (`#translate-pdf`, with its limits), Google Play, GitHub, Obtainium and F-Droid, install steps, verifying the download, the source code of the app and of this website (with their third-party notices), badge credits |
| `site/privacy/index.html` | Privacy: the Android app's policy (all of `PRIVACY.md`), then "Usugami on the web": this website, the web app, what it downloads (text recognition, fonts), everything it stores on the device, and how to delete it |
| `site/merge-pdf/index.html` and the other tool pages | One page per tool, written by `tools/build-tool-pages.mjs` (see [The tool pages](#the-tool-pages)) |
| `site/404.html` | Page not found, served by GitHub Pages for any unknown address |
| `site/robots.txt` | Allows everything and names the sitemap (read only at the domain's root) |
| `site/sitemap.xml` | Every page's address for search engines, written with the tool pages |
| `site/assets/css/tokens.css` | The look's tokens (colours, type, shape, space, motion) and the fonts (Roboto; Noto Sans Devanagari for Hindi, Noto Sans Arabic for Arabic), shared with the web app (not owned by the pages: a change there changes the web app too) |
| `site/assets/css/site.css` | The pages' layout and components, phone first |
| `site/assets/img/` | Icons, screenshots, badges and the social preview image |
| `tools/build-tool-pages.mjs`, `tools/tool-pages.mjs` | The script that writes the tool pages and the sitemap, and the tool pages' words |
| `tools/check-site.mjs` | Checks the whole site for the rules in `ARCHITECTURE.md` (see below) |
| `tests/site.test.mjs` | Opens every page in Chromium, Firefox and WebKit and checks it (see below) |
| `tests/site-look.test.mjs` | Checks `site.css` against the look's rules, in the file and in the browser (see "Styles") |

The content comes from the Android app's repository: `README.md` (features, editions, install,
verify, Obtainium, Translate PDF), `PRIVACY.md`, `CHANGELOG.md`, `app/build.gradle.kts` (the
version) and `fastlane/metadata/android/en-US/`. When those change (a new release, a new size, a
new edition, a new install note, a policy update), change the pages to match. Things that date:
the latest version and its date on Download (4.3.0, 13 December 2026, the date its CHANGELOG.md
gives), the editions' sizes (Usugami.apk about 20 MB, Usugami-lite.apk about 5.2 MB,
Usugami-ocr.apk about 17 MB: the real size of each file of the GitHub release, in whole MB for the
two big editions and with one decimal for Lite; Home's hero note, copied into the tool pages, gives
Usugami.apk's), the "developer verification" answer ("As of December 2026"), and the policies'
effective dates (the Android app's 9 December 2026, the web part's 13 December 2026, the day the
Arabic screens' font was added to it: the web part's changes with its own text, the Android app's
with the policy's own date, not with every release; 4.2.0 left `PRIVACY.md` as it was, and 4.3.0
changed only its list of the languages the Latin text-recognition model reads, which gained
Italian, and kept its date). With the app's repository next to this one, `tests/site.test.mjs`
compares the version and its date, the nine languages and the whole policy with it as released
(the tag `v4.3.0`, `APP_TAG` of `tests/harness.mjs`), so it fails on the maintainer's PC until the
pages follow a change there; the editions' sizes it compares with the release's real bytes, which
are in the test (the GitHub release assets, with the date they were read), and with the app's
README only within 1 MB, because the README's figures are rounded and are not always updated with
the release. The pages say of the Android app only what its release says: the app's main branch
may go on (a new language, a changed policy) before its next release without the test failing on
a page that is right. When the app releases a new version, move `APP_TAG` (and the bytes in the
test), then move the pages to that tag: the version and its date, the sizes, what Home's cards and
Download say of the languages and of text recognition, and, word for word, the Android part of
Privacy.

What the pages say of the Android app must be true of each edition. Since 4.0.0, Usugami.apk has
the internet permission, only so that Android's download manager can fetch Translate PDF's
language packs (Usugami's own code opens no connection), and is for ARM phones like Usugami OCR;
"no internet permission" is said only of Usugami Lite and Usugami OCR (the tests check every
sentence). Translate PDF is in Usugami.apk only: Home and Download each have a short part on it,
and it has a card on Home (under Convert from PDF, with its note) but no tool page and nothing in
the web app (the tests fail if a tool page names it). Usugami is on Google Play since 1 December 2026 (the owner said so, with Usugami 4.0.3). Download's
first badge and Home's Android card show Google's "Get it on Google Play" badge, linked to the
listing, `https://play.google.com/store/apps/details?id=io.github.nath_goa.usugami`. The badge is
Google's file, unaltered (`assets/img/badges/get-it-on-google-play.png`, with its clear space
inside it), never shown smaller than the other badges, and Download's credits carry Google's
trademark line. The store is called "Google Play", never "the Play Store", and no page names the
app bundle (.aab); the tests check both, outside the Android app's policy on Privacy, which is
kept word for word and names the phone's Play Store app (where "Rate on Google Play" leads). The app on Google Play is Usugami OCR, signed by Google
Play with its own key, so it and an APK of Usugami or Usugami OCR can't be installed over each
other: say so wherever a page tells how to get, update or switch the app. Google Play services
(text recognition, Translate PDF) and Google Play Protect (the install steps) are not the store. Of the Android app, the pages say "no
analytics of its own", as the policy does: Google's libraries hand usage records to Google Play
services, which may send them to Google.

The Privacy page's web part ("Usugami on the web") comes from the web app itself instead: what it
keeps in `localStorage` (`app/js/core/settings.js`: language, appearance, the tools' last choices,
the Usugami watermark switch, size and opacity), in IndexedDB (`app/js/core/recent.js`: copies of
the files saved, for Recent files), in the service worker's caches (`app/sw.js`: offline copies;
`app/js/core/share-inbox.js`: shared files until read), and what it downloads on first use (text
recognition, about 5 to 8 MB per language with the engine, `docs/api/ocr.md`; fonts, `app/fonts/`,
and in Hindi and in Arabic the screens' fonts, `app/vendor/noto-sans-devanagari/` and
`app/vendor/noto-sans-arabic/`).
When any of that changes, change the page; the tests fail if the app's code starts using a kind of
browser storage the page doesn't describe, or if the Settings item names a tool choice the app
doesn't save with `setSetting` (or leaves out one it saves). Other facts about the web app that
the page states: Open shows a PDF in the web app's own preview or reader (`core/output.js`
`openResultFile`, `tools/reader/preview.js`), and another file, or Open with another app, in a new
browser tab (`openFile`); Print draws the pages in the page and hands them to the browser's print
(`core/print.js`); Copy writes the clipboard only when asked; the tests also fail if the code starts
using the clipboard, the print screen, a new tab or Share without the page saying so; files reach
the app by picking, dropping, pasting, sharing, or opening them with the installed app
(`manifest.webmanifest` `share_target` and `file_handlers`); only the tools used once work offline
(`sw.js`); and a share reaches the app only through its service worker.

## How the pages are put together

Every page has the same parts, in this order, written out in full in each file. There is no
template system for the four hand-written pages, so a change to a shared part is made in all four;
then run `node tools/build-tool-pages.mjs`, which copies the head, header and footer from Download
into the tool pages (the tests fail until you do):

1. `<head>`: charset, viewport, a `Content-Security-Policy` meta (see below), a `referrer` meta
   (`no-referrer`, so links to Google Play, GitHub, Obtainium, F-Droid or Buy Me a Coffee don't tell those
   sites the visitor came from Usugami), title and description, `color-scheme`, two `theme-color` metas (light and
   dark: the ground, `#F1ECFA` and `#141318`), the theme script, favicons (`icon.svg`, `icon-32.png`, `apple-touch-icon.png`),
   `tokens.css`, `site.css`, the canonical and Open Graph tags (the page's absolute address on
   `https://usugami.com/`, its title and description again, and `og:image`
   `https://usugami.com/assets/img/social-preview.png` with its `og:image:alt`), and structured
   data for search results (see [Search engines](#search-engines)). The 404 page has the
   `referrer` meta but no canonical, Open Graph or structured data, and `noindex`.
2. A skip link ("Skip to content", to `#main`), then the header: the icon and "Usugami™" (to Home),
   and the navigation (Home, Web app, Download, Privacy). The trademark sign is written in one
   place on a page: after the name in the header, as `<span class="tm">™</span>`. Everywhere else
   (titles, Home's `h1`, descriptions, the text, the footer) the name stands without it. The current page's link has
   `aria-current="page"`. The navigation is written twice: `.nav-wide` (a row of links, 720 px
   and wider) and `.nav-menu`, a `<details>` menu for phones that opens without JavaScript. Only
   one is displayed at a time, so screen readers meet it once.
3. `<main id="main">` with the page's sections. Each page has exactly one `h1`, and headings go
   down one level at a time (the tests check this).
4. The footer: the icon, two groups of links (`.footer-nav`): "Android app" (Google Play, source code,
   releases, questions and ideas, report a problem) and "This website and the web app" (its source
   code, https://github.com/Nath-Goa/usugami-website, its third-party notices,
   `.../blob/main/THIRD_PARTY_NOTICES.md`, and privacy), "No cookies · No tracking · No ads", the
   license line (which links the notices again), and the hidden language switcher. Only `site/`
   is deployed, and some of the bundled libraries' and fonts' licenses ask for their notices to be
   reachable, so every page must keep the two links to the website's repository (the tests check
   it, and the Download page's Source code section has them too).
5. Last in the footer, the "Buy me a coffee" button (`<a class="coffee-float">`, see below).

Links are always relative (`download/`, `../privacy/#on-the-web`), never starting with `/`, so the
site works at the root of usugami.com and in the `usugami-website/` sub-folder on github.io. Links
to other sites (GitHub, Obtainium, F-Droid, Buy Me a Coffee) are ordinary `https://` links.

### The "Buy me a coffee" button

Every page ends its footer with a link to `https://buymeacoffee.com/usugami` that `site.css` keeps
at the bottom corner of the window (`.coffee-float`: `position: fixed`, 16 px from the bottom and
from the end side, so the left side in a right-to-left language). It is Buy Me a Coffee's button
drawn by the site itself: its yellow with black words (`--coffee` and `--on-coffee` in
`tokens.css`, the same in both themes) and the Material `coffee` icon. **Never paste Buy Me a
Coffee's own button or widget code**: it is a `<script>` from their site, which the pages'
Content-Security-Policy blocks and `tools/check-site.mjs` refuses, and it would break the
no-outside-requests promise on the Privacy page. Like the pages' other links to other sites it
opens in the same tab, with no `Referer`.

Under 600 px wide, and in windows under 480 px high (a phone held sideways, a laptop zoomed to
200%), it is a round 56 px button with the cup alone, because its words would cover the page
there; the words stay in the markup (a `<span>`, hidden as `.visually-hidden` is) and are its name
for screen readers. In larger windows it shows them. The footer has 56 px more padding
under its last line, so nothing ends up under the button at the end of a page; `html` has a
`scroll-padding` that keeps a link reached with Tab clear of it; it isn't printed. It sits in the
`<footer>` so it is inside a landmark and last in the Tab order; the footer must not get a
`transform`, `filter` or `contain` (the button would then be placed inside the footer instead of
the window). In a translated copy,
translate its words. The web app draws the same button on its own screens (`docs/api/shell.md`,
core/coffee.js) and explains both ways to donate in Settings → Donate.

Icons are inline SVG paths from Material Symbols Rounded (`@material-design-icons/svg/round`,
Apache-2.0), the same set as the web app: `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"
focusable="false"><path d="..."/></svg>`. To add one, copy the inner part of
`node_modules/@material-design-icons/svg/round/<name>.svg`.

### Styles

The pages are drawn in the Android app 3.0.0's look, as the web app's kit draws it
(`site/app/css/components.css`, `app.css`, `docs/api/kit.md`), whose numbers `site.css` copies; the
pages don't load the kit's style sheets and run no script. Thin paper on a desk: one ground from top
to bottom (no tinted bands, no gradient), sheets (`.card`: `--u-sheet`, 16 px corners, a 1 px
`--u-hairline` edge, no shadow), wells for code and notes (`--u-well`, 12 px corners), pill buttons
and chips, and lilac for Scan document's card and the Android app's card on Home. The only shadow is
the phone menu's (`--u-shadow-menu`). Nothing fills on hover (a link may underline); a press is
`:active`: a button scales to 0.97 under its own text colour at 10 %, a chip or a row takes
`--u-press-tint`. The keyboard focus is 2 px of `--u-focus`, solid: 1 px out from a button's pill,
inside a chip's pill, a circle in the menu button's 48 px box, 2 px out elsewhere.

`site.css` reads only the `--u-*` tokens of `tokens.css`, its own `--page-*` values (defined at its
top, as `--u-*` tokens or plain lengths: the spaces from 4 to 48 px, the gutter of 16 px, 24 from
720 px, the content's 1120 px, the sections' 48 px, 80 from 840 px), `--coffee`, `--on-coffee` and
`--font-mono`. It writes no colour of its own: only Windows' contrast themes use the system's colours.
Type is the app's: `h1` display, `h2` headline, `h3` titleLarge, `h4` titleMedium, a group's
heading the section style, buttons and chips labelLarge, notes bodySmall, in Roboto at 400 and 500
(700 for the few bold words, `strong`); body text is bodyLarge's 16 px with lines of 1.5, as pages are
read rather than operated. The eyebrow over a heading and the footer's labels are in sentence case,
in `--u-on-surface-variant`. `tests/site-look.test.mjs` checks these rules in the file, and in the
pages the tokens' colours, the focus ring, the font, every text's contrast, the under-sheets, the
badges and the contrast themes.

It is phone first: the base styles are for 320 px and up, and `min-width` media queries add columns at
600, 720, 840, 960 and 1080 px. It uses logical properties (`margin-inline-start`,
`inset-block-start`) so a right-to-left language could come later (the web app has one, Arabic; these pages
are in English only, and `site.css` has no right-to-left rules). No text lives in the CSS.

Main components: `.btn` (`.btn-filled` the primary, `.btn-tonal`, `.btn-outlined` the paper button;
pills at least 52 px tall; `.btn-large` is the same; on the lilac Android card a `.btn-tonal` is drawn
as the paper button, since the tonal fill can hardly be told from the lilac), `.card`, `.icon-badge` (a row's 24 px glyph in
primary, no square behind it), `.section` (`.section-band` is kept in the markup and drawn as any
section), `.section-head` with `.eyebrow`, `.pills` (chips that say a thing), `.shots` (the
screenshots: a swipeable row with scroll snapping on phones, four columns from 840 px, a thin edge),
`.feature-grid` and `.feature` (`.compact` for the Everywhere group; `.feature-lead` holds Scan
document's card, `.feature-scan`, and draws its two under-sheets; `.feature-android` and its
`.feature-note` for a tool only the Android app has), `.points` (Home's privacy highlights and its
Translate PDF part), `.editions` (`.compare` on Download: on wide screens the rows of the three cards
line up with CSS subgrid, eleven rows: the name, the file, eight compared facts and the button, so a
fact more needs `site.css` changed with it; `.tag` is a small lilac chip), `.source-grid` (from 960 px
its four cards sit two by two: Google Play and GitHub, then Obtainium and F-Droid), `.source-pair` (two
cards side by side from 840 px), `.link-list`, `.steps` (numbered steps, each number on a lilac disc),
`.disclosure` (`<details>` blocks: a sheet whose first row opens it; inside a sheet, its edge alone),
`.note` (a well), `.kv`, `.toc` (the page's sections as chips: 40 px pills in 48 px boxes), `.prose`,
`.doc-toc` (the policy's sticky section list from 1080 px, in windows at least 660 px high, 740 px with
a touch screen, so its last entries never lie under the Buy me a coffee button; those heights hold its
eleven entries, and an entry more needs them raised), `.nowrap` (a file name kept on one line),
`.link-note` (a note inside a `.link-list` link, after its text, such as "(the main edition)": not
underlined and kept whole, so on phones it moves under the link's text), `.source-action` (a button in
a card's text, such as "Add to F-Droid"), the footer's `.footer-nav`, `.footer-group`, `.footer-label`
and `.footer-promise` (chips), `.tm` (the trademark sign after the name in the header) and
`.coffee-float` (the "Buy me a coffee" button, above: the web app's, without a shadow).

The header is the app's top bar: 60 px of the ground with a hairline along its foot, and no blur. On
phones its menu button (`<details>`, no script) opens a menu: the top sheet with 12 px corners and the
menu's shadow, 48 px rows, the current page lilac, as it is among the wide screens' links.

Scan document's card lies on two under-sheets (`--u-fan-1`, then the farther `--u-fan-2`), as on the
app's Home and as the kit's `.ui-stack` draws them: copies of the card's box turned about its
bottom-start corner so their far top corners rise 8 and 16 px, the angle worked out from the width
(`.feature-lead` is the size container, and isolates them so they lie under the card's fill). The
card holds more than the app's Scan block and is taller, so the under-sheets are at most 216 px tall,
lying under its top: on a 320 px phone the side they show at its start stays inside the margin. No
other part of the pages is a fanned stack; the hero shows the app's Home upright on a lilac disc.

Everything people tap is at least 48 px tall at every width (a tablet held sideways is wide but
touched), except the policy's section list, which is 40 px with a mouse and 48 px under
`(pointer: coarse)`, and Download's three badges, which keep their sizes and are 35 px tall at
320 px (47 px at 412).

A tool page's list of every tool (`.tool-index`) runs its groups down columns, two from 600 px and
four from 1080 px, each group kept whole, so Create PDF's long list leaves no hole under the short
groups beside it; the reading order stays the markup's.

Printed, a page is white in the ink drawn on paper (`--u-paper-ink`) in both themes: every text
takes the ink and no fill lies under it, and the header, the menu, the hero's picture, the
under-sheets and the coffee button are left out.

Home's feature groups (View 1 card, Create PDF 2, Organize 4, Edit and sign 4, Optimize and
protect 4, Convert from PDF 4, Everywhere 12; Scan document's card, `.feature-scan`, lies above them
in `.feature-lead`) never leave a row part filled, whatever their number of cards: one card to a row on
phones; two from 720 px, where a last card on its own takes the whole row (with its list beside
its name); three from 1080 px, on a six-column grid, where the cards after the last full row of
three come two to a row instead (3n + 2 cards end with one row of two, 3n + 1 cards with two
rows of two), and a group of one card takes the whole row, its list beside its name. The rules use
only `:nth-child`, `:nth-last-child` and `:only-child`, so adding or removing a card needs no change;
the tests check that every row reaches both edges at 720 to 1440 px.

Windows' contrast themes drop fills: a block for `forced-colors: active` gives buttons, sheets, wells
and chips real edges, draws the under-sheets and the dots as edges and marks, and marks the current
page in `Highlight`. Under `prefers-reduced-motion: reduce` the tokens' durations are 0, so a press
and a disclosure's arrow move at once, and the page doesn't scroll smoothly to an anchor.

Code blocks on Download: the lines to paste into AppVerifier (`pre.select-all`) wrap instead of
scrolling; the command blocks keep their lines and scroll sideways on phones, so each has
`tabindex="0"`, `role="region"` and an `aria-label` (Safari doesn't let the keyboard reach a
scroller by itself).

`--u-page` (`#FFFFFF` in both themes) is behind the user's pages and page pictures (thumbnails, page
strips), as the Android app's `PdfThumbnail` fills its box with white.

### The theme script

Each page has the same small inline script in its `<head>`, before the stylesheets. It reads
`JSON.parse(localStorage['usugami.settings']).appearance` (written by the web app's Settings) in a
`try` block: `"light"` or `"dark"` sets `<html data-theme>` (and the `theme-color` metas, to `#F1ECFA`
or `#141318`), anything
else (no setting, `"system"`, storage blocked, bad JSON) leaves the device's theme. The pages
never write to storage and set no cookies.

### Content-Security-Policy

Each page has a `<meta http-equiv="Content-Security-Policy">` that allows only the site's own
files (`default-src 'self'`), no inline styles, and only its own inline scripts, listed by their
SHA-256 hash. The browser itself then refuses any outside resource, which backs up the
no-tracking promise. **If you change an inline script (even its comments or spaces), its hash
changes**: run `node tools/check-site.mjs`, which prints the new `'sha256-...'` value to put in
`script-src` in place of the old one. Translators should leave the scripts as they are, so the
hashes stay the same. Don't add `style="..."` attributes or `<style>` elements; use `site.css`.

### The 404 page

GitHub Pages serves `site/404.html` for every unknown address at any depth (for example
`.../usugami-website/a/b/c`), so links relative to the address would point to the wrong place. The
404 page's first script works out the site's root from the address: on `*.github.io`, or when the
first folder of the path is `usugami-website` on a host other than usugami.com (local previews
with `node tools/serve.mjs --prefix usugami-website`), the root is that first folder; anywhere
else it is `/`. On usugami.com (and www.usugami.com) the root is always `/`, even for an address
that starts with `usugami-website/` (someone who kept the old sub-folder path and only changed the
domain). It then writes `<base href="(root)">` and the stylesheet and icon links
with `document.write`, so that every relative link on the page starts from the root. The
stylesheets aren't in the markup because browsers fetch the addresses in the markup before
scripts run, at the wrong place. The icon in the header and footer is inline SVG for the same
reason. The skip link (`#main`) is the one `#` link, and it would resolve against the root too, so the
same script points it at the page's own address (plus `#main`) once the page is read; without JavaScript there
is no `<base>`, and the link works as it is written.

Without JavaScript, a `<noscript>` block loads the stylesheets relative to the address, which works
for addresses one level deep (the most common typo, such as `.../usugami-website/downlod`), and a
note links to `https://usugami.com/`. **If the repository is renamed**, change `usugami-website`
in that script (and then its hash in the page's Content-Security-Policy). The tests open the 404
page through a proxy at usugami.com, www.usugami.com and github.io addresses and check its base,
styles and links.

## Images

| File | Source |
|---|---|
| `img/icon.svg` | `pdfer/docs/icon.svg`, the launcher icon (a lilac circle; on it a deep-purple disc partly covered by a tilted sheet of thin paper that it shows through). The same file is `app/icons/icon.svg`, and `404.html` has it written inline, twice: change all of them together |
| `img/icon-32.png`, `icon-192.png`, `icon-512.png` | Rendered from `icon.svg` with Playwright, transparent corners |
| `img/apple-touch-icon.png` (180 px), `icon-maskable-512.png` | The artwork on a full lilac square (`#E8DEF8`), for iOS and for a maskable web app icon (the artwork sits inside the safe zone) |
| `img/screenshots/*.png` | `pdfer/docs/screenshots/` (540 x 1200), alt text from the README |
| `img/screenshots/*.webp` | The same screenshots encoded by Chromium as WebP at quality 0.85 (`canvas.toDataURL('image/webp', 0.85)`): 142 KiB for the four instead of 605 KiB, with text as sharp. Pages show them through `<picture>` with the PNG as the fallback. |
| `img/badges/*.png` | `pdfer/docs/badges/`: Google's "Get it on Google Play" (Google's artwork and trademark, not an open license, used unchanged under its badge guidelines), "Get it on GitHub" (Kunzisoft/Github-badge, CC BY-SA 3.0, based on the F-Droid badge by flocke) and the Obtainium badge (GPL-3.0). Their credits are on the Download page and in section 9 of `THIRD_PARTY_NOTICES.md` (`tests/vendor.test.mjs` fails for a badge without a row there) and must stay in both. |
| `img/social-preview.png` | `pdfer/docs/social-preview.png` (1280 x 640), the pages' `og:image` |

To render the PNG icons again after changing `icon.svg`, open each size in Playwright and take a
screenshot with a transparent background, for example:

```js
import { chromium } from 'playwright';
const svg = (await import('node:fs')).readFileSync('site/assets/img/icon.svg', 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage();
for (const size of [32, 192, 512]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0">${svg.replace('<svg ', `<svg style="display:block;width:${size}px;height:${size}px" `)}</body>`);
  await page.screenshot({ path: `site/assets/img/icon-${size}.png`, omitBackground: true });
}
await browser.close();
```

For the full-square versions, draw `<rect width="108" height="108" fill="#E8DEF8"/>` behind the
artwork's `<g>` with `viewBox="18 18 72 72"` (Apple) or `viewBox="0 0 108 108"` (maskable).
Rendered this way, each file comes out byte for byte the same on the same Chromium, and
`icon-32.png`, `icon-192.png`, `icon-512.png` and `icon-maskable-512.png` are the very files
`node tools/build-icons.mjs --png` writes to `app/icons/` (there `favicon-32.png`); run that for
the web app's icons after replacing `app/icons/icon.svg`. The icon is expected to keep its shape:
one `<circle ... fill="#rrggbb">` for the ground and one `<g>` holding the artwork.

Every `<img>` has `width` and `height` (no layout shift) and `alt` (empty when the image only
decorates). Images below the fold have `loading="lazy"`; the hero's fanned screenshots are lazy
too, because they are hidden on phones and lazy hidden images aren't downloaded. Screenshots are
`<picture><source type="image/webp" srcset="....webp"><img src="....png" ...></picture>`, keeping the
`<img>`'s classes and attributes (`picture` is `display: block` in `site.css`). After changing a
screenshot, encode its WebP again the same way; the tests check that a phone loads less than
166 KiB of images on Home.

## Translating the pages

The web app comes in nine languages (`site/app/locales/`, chosen on its first launch and in
Settings): the Android app's nine since its 4.3.0 (English, French, Spanish, Hindi, German,
Portuguese (Brazil), Indonesian, Italian and Arabic). The website's pages are in English only. They name the web app's languages on Home
(the Languages card, and the text recognition card for the languages it reads: eight, not Arabic) and on the text
recognition pages (`tools/tool-pages.mjs`), which `tests/site.test.mjs` checks against
`app/locales/languages.js` and `app/js/engine/ocr/languages.js`.
Should the pages be translated one day, copy them into a folder per language:

1. Copy the pages: `site/index.html` to `site/fr/index.html`, `site/download/index.html` to
   `site/fr/download/index.html`, and `site/privacy/index.html` to `site/fr/privacy/index.html`.
   (Likewise `es/`, `hi/`, `de/`, `pt/`, `id/`, `it/` and `ar/`.) The 404 page stays English only: GitHub Pages
   serves only the root `404.html`. The tool pages are written by `tools/build-tool-pages.mjs`,
   which writes English only today: it would need each language's words and to copy the translated Download's parts.
2. Make every relative path one level deeper: `assets/` becomes `../assets/`, `../assets/`
   becomes `../../assets/`, and the same for the links to `app/`, `download/` and `privacy/`
   (keep links between the translated pages inside the language folder: from `fr/index.html`,
   `download/` is `fr/download/`). Run `node tools/check-site.mjs`: it reports any path that
   doesn't exist and any `#anchor` that is missing.
3. Set `<html lang="fr">` (`es`, `hi`, `de`, `pt`, `id`, `it`; `<html lang="ar" dir="rtl">` for Arabic) and translate the text: titles,
   descriptions, headings, paragraphs, `alt` texts and `aria-label`s. Keep the ids (`#install`, `#verify`, ...) in English
   so links keep working, and leave the scripts unchanged (their hashes are in the
   Content-Security-Policy). Use the app's own translations for its words: tool names, details and
   button names are in `pdfer/app/src/main/res/values-fr/strings.xml` (`values-es`, `values-hi`,
   `values-de`, `values-pt`, `values-it`, `values-ar`, and `values-in` for Indonesian).
   Home's feature texts are translated in the app's `fastlane/metadata/android/fr-FR/`, `es-ES/`,
   `hi-IN/`, `de-DE/`, `pt-BR/`, `id/`, `it-IT/` and `ar/` (`full_description.txt`, `short_description.txt`). For
   Hindi, `:root:lang(hi)` in `tokens.css` draws Devanagari in the site's Noto Sans Devanagari
   ("Usugami Devanagari", from `app/vendor/noto-sans-devanagari/`), the same font as the web app in
   Hindi (the site's Roboto has Latin letters only), with taller lines and no letter spacing (so
   `.eyebrow` has none either). `:root:lang(ar)` does the same for Arabic with the site's Noto Sans
   Arabic ("Usugami Arabic", from `app/vendor/noto-sans-arabic/`). An Arabic page also reads right to
   left: `site.css` is written with logical properties but has never been run that way, so look at
   every page (the fanned screenshots, the swipeable list, the menus, the arrows) and keep Latin
   names, version numbers and addresses left to right inside the Arabic text, as the app does.
4. Show the language switcher: in every page's footer, remove `hidden` from
   `<nav class="lang-switch">` and un-comment the links (each page links to the same page in the
   other languages, `aria-current="true"` on its own language). The commented links name French,
   Spanish and Hindi only: add German, Portuguese, Indonesian, Italian and Arabic the same way, and change the
   number of `hreflang`s `tools/build-tool-pages.mjs` expects in Download's footer, which it
   copies.
5. Add `hreflang` alternates to every page's `<head>`, listing every
   language including its own and `x-default` (absolute URLs are allowed here):
   `<link rel="alternate" hreflang="fr" href="https://usugami.com/fr/">`.

## Suggestions and choosing an edition

Home links straight to the tools for shrinking an attachment, filling in or signing a form and scanning a page.
Home, Download and each tool page offer a draft addressed to support@usugami.com and a public
GitHub Ideas link. Both contain only the prompt. The site uses ordinary links and keeps
its no-referrer setting. The guide on Home and above the comparison on Download helps readers choose
by task. Only the OCR edition appears on Google Play.

## The tool pages

Each tool the web app has gets a page of its own at the site's root, named for what people search
for, in the order of Home: `pdf-reader/` (Read and annotate), `scan-to-pdf/`, `images-to-pdf/`,
`documents-to-pdf/`, `merge-pdf/`, `split-pdf/`, `reorganize-pdf/`, `crop-pdf/` (Page layout),
`fill-pdf-form/`, `sign-pdf/`, `add-page-numbers-to-pdf/`, `watermark-pdf/`, `compress-pdf/`, `redact-pdf/`,
`flatten-pdf/`, `pdf-metadata/` (Document info) and `pdf-to-images/` (PDF to images or text). A
page says what the tool does in the web app and how to use it, and its first button opens the tool
there (`../app/#/tool/<id>`). On Home, each tool's name in its feature card links to its page
(`<a class="feature-link">`; the whole top of the card takes the tap, with a chevron at its end).
A tool only the Android app has (PDF to EPUB and PDF to Word, in all three editions since 4.1.0;
Translate PDF, in Usugami.apk only) has a card on Home (`card feature feature-android`) whose name is
not a link, with the app's line under it and a `<p class="feature-note">` that ends "The web app
doesn’t have it.": no page, and in no page's More PDF tools.

The other pages are each a kind of one of those (`variantOf` in `tools/tool-pages.mjs`, in place of
`card`): a kind of file it takes, a job it does, or a tool it took over, as people search for them.
Such a page has no feature card on Home: it takes its tool page's icon and group, opens the same
tool, and follows that page in More PDF tools and the sitemap, which is how it is reached (Home's
cards also link some from their text). It must say what the tool does with that kind of file or for
that job, not the tool's page over again: search engines drop pages that only repeat another, and
the tests fail if two pages share a title, a description or an `h1`. Add one only for something
with words of its own to say.

- Of Images to PDF: `jpg-to-pdf/`, `png-to-pdf/`, `heic-to-pdf/` (a JPG's turn and location, a
  PNG's transparency, the HEIC decoder), and `ocr-pdf/`, text recognition, which is a part of
  Images to PDF and Scan document (Home's card for it is under Everywhere, its name not a link,
  with a link to the page in its text).
- Of Documents to PDF: `word-to-pdf/`, `powerpoint-to-pdf/`, `excel-to-pdf/` and `epub-to-pdf/`.
  The four converters were tools of their own until Documents to PDF took them over, as in the
  Android app; their buttons open Documents to PDF, where files of the page's kind open its
  converter. The web app's old addresses (`#/tool/word` and the others) lead there too.
- Of Reorganize PDF: `rotate-pdf/` and `delete-pdf-pages/`, tools of their own until Reorganize PDF
  took over their work; they say how that job is done there (select the pages, then turn or remove
  them). `#/tool/rotate` and `#/tool/delete-pages` lead to Reorganize PDF too.
- Of Read and annotate: `edit-pdf/`, Edit PDF until it became Annotate in the reader. Its button
  ("Open Read and annotate") opens Edit PDF's old address, `#/tool/edit`, which leads to the
  reader in Annotate (`MOVED_TOOLS` and `MOVED_PARAMS` in `app/js/core/tools.js`).

The addresses stay for good once in the sitemap: a page whose tool goes becomes a kind of the tool
that does its job now, and keeps its address.

`node tools/build-tool-pages.mjs` (or `npm run tool-pages`) writes them, and `site/sitemap.xml`
with them. Their words are in `tools/tool-pages.mjs`: per tool the address (`slug`), Home's feature
card (`card`; or `variantOf`, the id of the tool page it goes with, for a page about one kind of
file or one job of a tool), the web app's tool it opens (`opens`) and, where "Open <tool>" would read badly, the
button's own text (`button`, such as "Watermark a PDF"), its name, title, description, heading, lead,
steps, what it can do and its questions; and the parts every tool page shares (`SHARED`). Everything
else comes from the hand-written pages: the head (Content-Security-Policy and theme script
included), header and footer from Download, without its `aria-current`; the groups, their order
and each tool's icon from Home's feature cards (the groups, any number of them, read as
`group-<id>`, but not Everywhere; Scan document's card above them, in `.feature-lead`, goes first
in Create PDF; cards read by their class list); the two buttons with their notes and the promise
pills from Home's hero. So after changing those parts of Download or Home, run the
script again; `tests/site.test.mjs` fails while a tool page or the sitemap differs from what the
script would write, and `node tools/build-tool-pages.mjs --check` says which. Don't edit the
generated files by hand.

A tool page is: the hero (the tool's icon and group, the `h1`, a lead, **Open <tool>** and **Get the
Android app**, the pills), "How to ..." (numbered steps, the first one generated: open the tool
with the button), what the tool can do (`.tool-list`), how files are handled (with a link to
`../privacy/#on-the-web`), Questions (the tool's own, then the shared ones), and More PDF tools
(`.tool-index`: every tool by group, the page's own marked `aria-current="page"`).

Every statement on a tool page must be true of the web app as it is: take option names, labels
and numbers from the app's strings (`site/app/locales/en/`) and code, as Home's feature cards do,
and change the page when the tool changes. The script refuses words that would break the page or
the site's style: straight quotes or apostrophes (write ’ “ ”), em dashes, a bare `&`, tags other
than `<strong>`, `<em>` and `<code>`, a title over 65 characters or not ending in ": Usugami", and
a description outside 110 to 160 characters. It also refuses two pages with one id, address or
card, a page with both `card` and `variantOf` or neither, and a `variantOf` that doesn't name a
tool page with a card. On Home it refuses a card whose name links to no page or to another page
than its own, a card that is neither linked nor `feature-android`, a `feature-android` card whose
name is a link, and a card it can't read. `tests/site.test.mjs` also checks that every bold word
in a tool page's steps, features and questions that names a control is a text of the web app
(`site/app/locales/en/`, `checkToolPageLabels`).

## Search engines

- **Titles and descriptions**: each page's `<title>` (at most about 60 characters, ending in
  ": Usugami" on the inner pages) and `<meta name="description">` (at most 160 characters, as much
  as results show; 110 to 160 on the tool pages, which the script checks), repeated in `og:title`
  and `og:description`.
- **Canonical addresses**: every page but the 404 names its address on `https://usugami.com/`, the
  web app's page (`app/index.html`) included.
- **Structured data** (`<script type="application/ld+json">` in the `<head>`, which browsers don't
  run, so the Content-Security-Policy doesn't block it): Home has `WebSite` (the site's name for
  results); Download, Privacy and the tool pages have a `BreadcrumbList` from Home to the page. No
  `SoftwareApplication`: Google wants ratings or reviews with it, and the site has none.
- **The sitemap** (`site/sitemap.xml`) lists Home, the web app, the tool pages (in the order of
  More PDF tools: by group, each tool's page followed by its kinds), Download and Privacy, without
  dates (an old date is worse than none); `robots.txt` names it. Search
  engines find it there; it can also be submitted in Google Search Console and Bing Webmaster
  Tools.
- **The web app's title**: `app/index.html`'s `<title>` and the tab's title on the app's Home
  (`web_home_title` in `app/locales/en/common.js`, set by `core/router.js`) are the same,
  "Usugami: free PDF tools in your browser", because search engines read the title after the
  app has run.

## The domain

usugami.com is set as the custom domain in the repository's Pages settings (there is no `CNAME`
file, and the checker refuses one), and `https://nath-goa.github.io/usugami-website/` redirects
there. The pages' canonical and Open Graph tags give their addresses on `https://usugami.com/`
(the tests check each one). HTTPS is enforced: `http://usugami.com/`, `http://www.usugami.com/`,
`https://www.usugami.com/` and the github.io address all redirect (301) to `https://usugami.com/`
(checked 2026-11-09). Keep "Enforce HTTPS" ticked in the Pages settings: on plain http the web app
can't work offline, be installed or receive shared files (no service worker), and its settings and
Recent files would be kept for the http address only. Still to do:

- Add the `hreflang` alternates when there are translations (and the translated pages to the
  sitemap: `tools/build-tool-pages.mjs` writes it).

## Checking the site: `tools/check-site.mjs`

```sh
node tools/check-site.mjs                        # the whole site
node tools/check-site.mjs site/index.html site/download   # only some files or folders
```

It uses Node's built-in modules only, prints the problems by file and line, and exits with code 1
if there are any. It scans `site/**/*.html`, `.css`, `.js`, `.mjs` and `.webmanifest` and fails on:

- **Root-relative URLs** (`/...`) in any `href`, `src`, `srcset`, `action`, CSS `url()` or
  `@import`, JavaScript `import`, `fetch`, `new URL`, `importScripts`, `Worker`,
  `serviceWorker.register`, and manifest `src`, `start_url`, `scope`, `action`, `url` and `id`.
- **Outside resources** (`http://`, `https://`, `//`) in the same places, except `<a href>` and
  `<link rel="alternate">` / `rel="canonical"` (ordinary links to other sites are fine). The
  JavaScript scan skips `site/app/vendor/`, whose libraries contain default URLs that the app
  overrides.
- **Cookies and tracking**: `document.cookie`, `cookieStore`, `navigator.sendBeacon`, the `ping`
  attribute, and the names of analytics and tracking services as they appear in code (Google
  Analytics and Tag Manager, Plausible, Matomo, Umami, Fathom, Mixpanel, Segment, Hotjar, Clarity,
  PostHog, Sentry, the Facebook pixel and others).
- **A `CNAME` file** in `site/` or the repository root.
- **Missing targets**: every relative `href`, `src`, `srcset`, CSS `url()`, `import`, and
  `new URL(..., import.meta.url)` that names a file (has an extension) must exist, with the same
  upper and lower case (GitHub Pages is case-sensitive, Windows isn't). A link to a folder needs its
  `index.html`; a `new URL` without an extension may be a folder used as a base or a route the
  service worker answers (a share target), so it isn't required to exist. Bare imports such as
  `'pdf-lib'` are refused (browsers need `./`).
- **Missing anchors**: `#id` links on the same page or another page (`download/#install`) must
  match an `id` there. App routes such as `#/tool/split` are skipped.
- **Content-Security-Policy**: an inline script whose hash isn't in the page's `script-src` (the
  message gives the hash to add), and inline styles the policy would block.
- **Structured data** (`<script type="application/ld+json">`) that isn't valid JSON, or an item
  without `"@context": "https://schema.org"` and an `@type`.
- **Duplicate ids** on a page.

Comments in HTML, CSS and JavaScript are ignored, so commented-out examples don't count.

From a script: `import { checkSite, stripJsComments } from './tools/check-site.mjs'`, then
`checkSite({ siteDir, only })` returns `{ problems: [{ file, line, message }], files }`. `siteDir`
defaults to `site/`; `only` is a list of files or folders (absolute or relative to the working
directory) to check, while links are still resolved against the whole site. For example:

```js
const { problems } = checkSite({ only: ['site/index.html'] });
if (problems.length) console.log(problems.map((p) => `${p.file}:${p.line} ${p.message}`).join('\n'));
```

`stripJsComments(source)` returns JavaScript with its `//` and `/* */` comments blanked out (strings,
template literals and regular expressions kept, line breaks kept so line numbers stay right).

## Tests: `tests/site.test.mjs`

```sh
node tests/site.test.mjs
node tests/site-look.test.mjs   # the look's rules in site.css (see "Styles")
```

It runs `checkSite` on the website pages, tool pages included (no problems allowed, and each page
must have its Content-Security-Policy), then on a small site full of deliberate mistakes (each must
be reported, and nothing else). It then reads the pages and checks what they must say: the tool
pages and the sitemap are as `tools/build-tool-pages.mjs` would write them; every footer links to
the website's source code, its third-party notices and the app's source code, and every page has
the `no-referrer` meta and exactly one link to `https://buymeacoffee.com/usugami` (the "Buy me a coffee"
button); `robots.txt` allows every page and names the sitemap, which lists Home,
the web app, the tool pages, Download and Privacy in that order; each of those has one canonical
address on `https://usugami.com/`, Open Graph tags with the same title and description and the
image's alt text, a title of at most 65 characters and a description of at most 160, and its
structured data (`WebSite` on Home, a `BreadcrumbList` from Home elsewhere, none on the web app);
the 404 page has none of it (its noscript note links to `https://usugami.com/`); no two pages
share a title, a description or an `h1`; each of Home's
tool cards links to its tool page, and each tool page opens a tool the web app has as its first
link, says files aren't uploaded, links to Download, the Privacy page's web part and every other
tool page; a page about one kind of file (`variantOf`) opens the tool its tool page opens and
follows that page (a page may open its tool by an old address that leads there, as Edit PDF's does); the script puts a made-up variant after its tool, under its icon and group,
and refuses each mistake in `tools/tool-pages.mjs` and in Home's cards it should; Home's hero opens the web app first; Home's
features are the web app's Home (`SECTIONS` in `app/js/core/tools.js`): Scan document above the
groups, then each section with its id and heading and its tools in order, each named, linked and
described as the web app's Home does (`locales/en/common.js`, a `web_` twin first), and any other
card in a section a `feature-android` card, its name not a link, whose note ends "The web app
doesn’t have it."; Home names Text recognition, Translate PDF, Print, the Usugami
watermark ("Off unless you turn it on") and that files are never uploaded, and links to the web app,
Download, Privacy and the website's source and notices, promises offline use only for the tools
used once, and says the web app is "in English for now" exactly while `app/locales/languages.js`
lists English alone, and names in its text recognition card and on `ocr-pdf/` every language the
web app reads (`app/js/engine/ocr/languages.js`: eight) and says there that Arabic is not read;
names in its Languages card the nine languages of both apps (`app/locales/languages.js`, which must be
the nine of the app's `locales_config.xml` at the tag, in its order), that Arabic reads right to left
in both, and that the web app sets Arabic in Noto Sans Arabic where the Android app uses the phone's fonts;
Download links to the three APKs, the
releases, the three Obtainium links, `nathank.me/usugami/`, the web app and the website's source
and notices, has the one-tap `fdroidrepos://` link with the repository fingerprint and the
by-hand steps (Settings → Repositories → +), gives the F-Droid address and fingerprint, what the
repository serves (Usugami OCR, without Translate PDF) and the signing certificate, and every
`<pre>` either wraps (`select-all`) or is focusable and named; what the pages say of the Android
app is the app's 4.3.0: the editions' sizes (about 20, 5.2 and 17 MB on Download, Home's edition
cards and its hero note), Usugami.apk's internet permission and why (Home, Download, Privacy),
"no internet permission" only in sentences about Usugami Lite or Usugami OCR (or in their edition
cards), ARM phones for Usugami.apk and Usugami OCR, the nine languages and the eight that text recognition reads (Italian
since 4.3.0, never Arabic: Home's cards, Download's notes on text recognition, Usugami OCR's and Translate PDF's
languages), Translate PDF's parts on
Home and Download (Usugami.apk only, the 40 MB pack, no internet after it, scanned pages, what the
translator can change, the system log) and on no tool page, PDF to EPUB's and PDF to Word's
cards on Home ("Only in the Android app, in all three editions.", and the web, e-mail and phone
links they keep as links since 4.2.0, with the app's limits on them) and on no tool page, Redact PDF's
page saying that Black out the whole line follows the writing under every box and leaves a box's thickness as drawn (so a box lower than its line leaves the rest of the line readable), the version and its
date on Download,
and the policy's effective date and Translate PDF section, in both lists of sections; and no page
says what 4.0.0 made untrue (the old sizes, "Four languages", a 30 MB pack, Usugami-ocr.apk
"bigger than Usugami.apk", "works on most phones"). With the app's repository next to this one
(`../pdfer`, or `USUGAMI_APP_REPO`), the sizes are compared with the release's bytes (and its README
within 1 MB), the version with `build.gradle.kts`, its date with `CHANGELOG.md`, the languages with
`locales_config.xml` (nine, equal to the web app's in its order) and with the README's sentences on
text recognition, and the policy, word for word, with `PRIVACY.md`; Privacy's web part names the text-recognition download (about 5 to 8 MB, from
this same website), fonts (and the Arabic screens' font), local storage with the Usugami watermark settings, IndexedDB, the
service worker and shared files, files opened with the installed app, Open showing a file in a
browser tab, and that a share needs the service worker. It also scans the web app's own JavaScript (not `vendor/`,
comments left out) for `localStorage`, `sessionStorage`, `indexedDB`, `caches.open/match/keys`
and `storage.getDirectory`, and fails if the Privacy page doesn't describe one that is used (so a
new kind of storage needs a line on the Privacy page first), and for the `setSetting` keys: the
Settings item must name each tool choice saved and nothing else. Then it opens Home, Download,
Privacy, every tool page and the 404 page (at `no/such/page/here`) in the `usugami-website/` sub-folder at
320 x 640, 412 x 915, 768 x 1024 and 1280 x 800 in Chromium, and at 360 x 740 in Firefox and
WebKit (every tool page at 320 x 640 in Chromium; in the other runs two of them, the tool's page
and the kind's with the longest heading, since all come from one template), and checks: no page errors, console errors or outside requests; no sideways scrolling; every image
loads and has `width`, `height` and `alt`; `lang`, title, description, viewport, theme-color and
icon; every internal link, stylesheet and image answers 200, and every `#anchor` exists; one `h1`
and no skipped heading levels; no cookies or storage writes; touch targets of at least 48 px on
phones (Home's linked card tops too) and at 1280 px; the "Buy me a coffee" button on every page (a plain link in the footer,
black on its yellow, fixed 16 px from the bottom corner at the top and at the end of the page,
round without its words under 600 px wide or 480 px high and with them in larger windows, nothing over it, and the footer's
last line clear of it; in the dark theme too; and in short windows, round, with no entry of the Privacy page's section list
under it); the phone menu, the skip link and the swipeable screenshots; the wide navigation and the
lined-up edition rows; Home's feature rows each filling the width (also at 720, 900, 1079, 1080
and 1440 px) and its screenshots shown as WebP, with under 166 KiB of images loaded on a phone;
Download's code blocks (those that scroll sideways can be focused, in WebKit too) and the
Obtainium "(the main edition)" note kept whole; no `Referer` sent when the footer's source link is
followed (Chromium, Firefox and WebKit, with github.com stubbed); the 404 page's links leading to
the root, its skip link keeping its address, and, through a proxy, its root at usugami.com, www.usugami.com and github.io addresses;
and the theme following the web app's `appearance` setting (and ignoring bad values), with
`--u-page` staying white in dark mode. Full-page screenshots go to
`tests/output/site-<page>-<browser>-<width>.png`, with dark ones (`-dark.png`) at 320, 412 and
1280 px: look at them after changing the pages.
