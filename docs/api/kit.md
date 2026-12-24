# UI kit API (core/ui.js, files.js, pdfdoc.js, pagegrid.js, output.js, print.js, batch.js)

The kit is what tool screens are built from: the Android app 3.0.0's kit (`ui/kit/`: sheets and
their rows, buttons, controls, wells, bars, dialogs and sheets; real paper, the dashed blank sheet,
the fanned stack and the seal), picking and opening files, PDF page previews, the page grid, the
result screen and the run over several files. Everything in
`docs/api/core-contract.md` is here with the same names; this file adds the options and functions
the contract doesn't list. Styles are in `site/app/css/components.css` (linked by `index.html`;
`ui.js` also makes sure it is loaded), drawn in the `--u-*` tokens of `site/assets/css/tokens.css`.
Its strings are in `locales/en/kit.js`, which the shell loads at start beside `common.js`.

Text passed to a component is already translated (`t()`); components never hard-code English.
Every component returns its element; extra methods are set on it (`el.setValue(v)`, ...).

```js
import { topBar, button, segmented, snackbar } from '../../core/ui.js';
import { pickFiles, fileKind } from '../../core/files.js';
import { openPdf } from '../../core/pdfdoc.js';
import { pageGrid, seal, pageNumberBadge, stackCount } from '../../core/pagegrid.js';
import { showResult } from '../../core/output.js';
import { batchList, runBatch, BatchChoices } from '../../core/batch.js';
```

---

## core/ui.js

### The look, in short

Thin paper on a desk (Part C of the 3.0.0 brief): the screen is the pale lilac **ground**; groups
of controls lie on lighter **sheets** (16 px corners, a hairline edge, no shadow); inside a sheet,
hairlines and **wells** (everything typed or chosen in is cut into the paper); one ink-purple
**primary button** a screen. Only menus, the message bar and a page tile held to be moved cast a
shadow. Red is for errors and deleting, never a fill.

**Press feedback** (Press.kt), for every kit control, with nothing for a screen to do: ui.js sets
`.is-pressed` on what is pressed (a pointer down, or Space or Enter on what has the focus), and
components.css draws one of four kinds: a press-tint fill over the whole row (rows, list items,
menu items, switch, check and radio rows); the press tint inside the shape (clickable sheets,
chips, segments, tool buttons, page tiles, swatches, the dashed blank sheet, a clickable empty
state); the button's own text colour at 10 % and the button scaled to 0.97 (the four text buttons
and the reader's page pill); a 40 px disc at 10 % behind a glyph scaled to 0.92 (icon buttons).
The tint is there at once and fades over 150 ms once let go; a button, icon button or page pill
keeps it until its press scale has landed (140 ms), so a quick tap is seen. Nothing on hover.
Nothing for what is `disabled` or `aria-disabled="true"`.

**Keyboard focus** (`:focus-visible` only): a 2 px solid outline in `--u-focus` that follows the
shape: inside a row with 16 px corners; inside a sheet, chip, segment or tool button; 1–3 px
outside a text button's pill; a 46 px circle in an icon button's box; a text field's edge turning
1.5 px primary; a slider's thumb growing to 26 px. A row's ring (on its `::after`) has no border at
all until it is focused, not a transparent one, which a Windows contrast theme would paint on every
row.

**Where the web differs from the app, on purpose:**
- A menu goes at once when it closes; it doesn't play its opening backwards (the brief: "closing
  reverses"). A closed menu is gone from the page and from screen readers at that moment, and the
  focus is back on its anchor, with nothing left half-faded to be tapped or read.
- A button pressed from the keyboard while it has the focus ring scales to 0.97 with its ring
  (Press.kt draws the ring outside the scale). The ring is an outline of the button itself, so for
  the 140 ms of the press it is 3 % smaller too; drawing the fill on an inner layer instead would
  change all four buttons for that moment.
- The message bar's `action` exists for one web-only case (see `snackbar`).

**Motion**: the springs and tweens of `tokens.css` (`--u-spring`, `--u-dur-*`), plus Material's
fast spatial spring (`--ui-fast-spatial`, 160 ms: a switch's thumb, a menu growing), its default
spatial one (226 ms: a bottom sheet rising) and its fast effects one (110 ms: a menu's fade, a
bottom sheet going). Under `prefers-reduced-motion: reduce` every one is 0 ms, and what runs
without end (an indeterminate bar, the busy ring) stands still, whole.

### Buttons and bars

**`button({ label, icon?, variant = 'filled', onClick?, disabled?, type = 'button', tone?, cls?, ariaLabel? })`**
A `<button>`, a pill with its label in labelLarge (it may wrap to two lines). `variant`:
- `'filled'`: the **Primary** button, the one that finishes the job (one a screen): primary, 52 px tall at least.
- `'tonal'`: the **Tonal** button, secondary container, 52 px.
- `'outlined'`: the **Paper** button, paper with a stronger hairline and primary text, 52 px.
- `'text'`: the **Quiet** button, text alone in primary: the `<button>` is its 48 px box, and the
  40 px pill that shows the press and the focus is a span inside it (`.ui-btn-pill`).

`icon`: a 20 px glyph before the label (the padding then 16 px instead of 24). `tone: 'danger'`:
error text for a destructive paper or quiet button (never a red fill: "Clear list" in its dialog).
Disabled: `disabledFill` and faint text (primary, tonal), the edge weaker (paper), faint text
(quiet); `aria-disabled="true"` looks the same. The label is `.ui-btn-label`. `el.setLabel(text)`.
```js
button({ label: t('add_pdfs'), variant: 'outlined', onClick: addMore })
```

**`iconButton({ icon, label, onClick?, disabled?, selected?, variant = 'standard' | 'paper', cls? })`**
A 48 px button with a 24 px glyph in the colour of the text around it (`onSurface` in bars and
sheets), named by `label` (also its tooltip); disabled, the glyph at 38 %. With `selected`
(true/false) it is a toggle (`aria-pressed`, primary while on). `variant: 'paper'` (also the old
names `'tonal'` and `'filled'`, which keep their class too): the **paper icon button**, a solid
40 px disc of paper as it shows on the ground, a stronger hairline and a primary glyph, for over a
page or a photo (the crop button on a page tile). `el.setSelected(b)`, `el.setLabel(text)`.

**`toolButton({ icon, label, onClick?, disabled?, toggle = false, pressed = false, cls? })`**
Edit PDF's tools and the reader's Copy: a 24 px glyph in a 52 x 32 pill over its name
(labelMedium, shrinking to 8 px before "…"), in `onSurfaceVariant`. With `toggle` (a tool that
stays on: Draw, Highlight) it has `aria-pressed`, and its pill is lilac while on. A row of tools
gives each an equal share (`flex: 1`). `el.setPressed(b)`, `el.setLabel(text)`.

**`bottomBar(...children)`** — the bottom action bar holding the screen's main button, as the
app's ActionBar: a top sheet (`actionBar`) with its two top corners round (20 px) and a hairline
along its top and round those corners only; 16 px at the sides and 12 above and below, plus the
gesture bar's room; its content centred and at most 480 px wide, at every window width (it no
longer reads `--ui-column`). Buttons in it share the row 12 px apart, a lone one takes it all. It
is sticky at the foot of the page; what shows beside its round corners is `--ui-bar-behind` (the
ground; a screen whose background is another colour sets it), as nothing scrolls under the app's
bar. Snackbars show above it while it is on screen (see `snackbar`); nothing to do for that. A
control reached with Tab is scrolled clear of the sticky top and bottom bars (scroll padding on
`<html>` while they are there).
```js
const run = button({ label: t('pdf_split_action'), onClick: split });
ctx.root.append(topBar(...), page, bottomBar(run));
```

**`topBar({ title, subtitle?, onBack?, backLabel?, actions?: [{ icon?, label, onClick, disabled?, selected? }], menu?: items | () => items, backDisabled?, line = 'scroll', wordmark = false })`**
The top bar: solid ground, 60 px; a back button (named `backLabel`, default "Back") 4 px from the
edge; a one-line `<h1>` title in titleLarge that shrinks to 16 px before ending in "…" (it starts
56 px from the edge after the back button, 16 without); an optional second line (labelMedium,
`onSurfaceVariant`); actions and an overflow "More options" menu (`menu` items as for `menu()`).
An action with an `icon` is an icon button named by its `label`; one with a `label` and no `icon`
is a quiet button showing it (class `ui-topbar-text`), as Recent files' "Clear list" in the app.
`line`: the hairline along its foot, `'scroll'` (it shows as the content scrolls 0 to 12 px under
the bar; one listener for every bar, which holds none of them: a screen left behind is freed with
its bar), `'always'` (the reader) or `'never'`. `wordmark`: Home's "Usugami" in headlineMedium.
`userTitle`: the title is the user's own text (the reader's file name): in a right to left language it
takes its direction from its first letter (`dir="auto"`), a Latin name reading left to right.
`el.setTitle(text)`, `el.setSubtitle(text|null)`, `el.actions` (the action buttons, in order:
icon buttons or quiet buttons; both take `.disabled` and `setLabel(text)`), `el.back`.
```js
topBar({ title: t('recent_title'), onBack, actions: [{ label: t('recent_clear'), onClick: confirmClear }] })
```

### Sheets, rows and notes

**`sheet({ content?, onClick?, href?, variant = 'plain' | 'lilac' | 'lifted', group = false, label?, divided = false, inset?, padded = false, disabled?, cls? })`**
A sheet (class `ui-surface`): the sheet colour, 16 px corners, a hairline edge, no shadow, its
content clipped to its shape. The edge is drawn inside the sheet over its content and takes no room
(its `::after`, as the app's `Modifier.border`): a sheet is as tall as its rows, its content and
dividers measured from its edge. A plain sheet is a `<div>` with no role (with `group`, `role=group`
named by `label`). With `onClick` (or `href`) the whole sheet is one `<button>` (or `<a>`) with no
other role, tinted while pressed, its focus ring inside its corners; disabled, at half strength.
`'lilac'`: the brand level (the Scan block, something chosen; one a screen), no edge, its text
`onLilac` and the secondary text of rows in it `onLilacVariant`. `'lifted'`: a row held to be
moved (Merge's list), the top sheet with a stronger edge, at once. `divided`: a hairline over each
child after the first, from 56 px (`inset` px), none over a hidden child. `padded`: 16 px inside
(rows bring their own padding). A sheet never lies on a sheet.

**`divider({ inset = 0 })`** — a hairline across a sheet from `inset` px (0 between unlike blocks of
one sheet, 56 under an icon row's text); `aria-hidden`, never an `<hr>`.

**Slices of one sheet** (a long list: Recent files, the result's files): a `<ul class="ui-slices">`
of `<li>`s, 0 apart; the first slice round at the top, the last at the bottom, the list's hairline
edge drawn inside it over the slices, taking no room (the list's `::after`, as a sheet's: the list
is as tall as its rows), a divider over every slice after the first from 56 px (the CSS variable
`--ui-divider-inset` on the list); each slice clipped to its own shape. `ui-slices--top` lays them on the top sheet (the result's list).

**`listItem({ icon?, leading?, title, detail?, trailing?, onClick?, href?, action? })`** — a row of
a sheet (SheetRow): a 24 px icon in primary (or any `leading` node), 16 px, the title (titleMedium)
and detail (bodySmall, `onSurfaceVariant`), then `trailing` (outside the button; an icon button
there sits 4 px from the edge, anything else 16). At least 56 px tall, 16 px at the sides and 12
above and below. With `onClick` (or `href`) the row is one button (or link) named by its texts;
its press tint and focus ring cover the whole row, trailing part included. `action`: an action
row ("Add PDFs", the result's rows), its words in one line of bodyLarge, 52 px tall at least;
`'primary'` also draws them in primary. Rows have no chevrons. A row's button `disabled`, or
marked `aria-disabled="true"` to keep the focus on it, shows its content at 38 % and takes no press.

**`card({ icon, title, detail?, onClick?, href?, trailing? })`** — a sheet holding one such row
(Home's tools today); the row is one button (or link with `href`); `trailing` (a node) sits
outside it at the end.

**`sectionHeading(text, { level = 2 })`** — a heading on the ground over a section: the section
style (17 / 22 px, 500), `onSurface`, 8 px further in than the screen margin, 24 px above and 10
below (Home sets 16 and 8). A real `<h2>` (or `level`).

**`note(text, { id? })`** — a `<p>` on the ground explaining the choices around it: bodySmall,
`onSurfaceVariant`, 8 px in. Give it an `id` and point a control's `aria-describedby` at it.

**`wellNote(content, { label? })`** — a block of text set into the paper (Document info): the
well, 12 px corners, 16 px inside, bodyMedium; `role=group`, named by `label`. Labels inside it in
`.ui-well-note-label` are drawn in `onSurfaceVariant`.

### Choosing

**`segmented({ options: [{ value, label, icon?, disabled? }], value, onChange?(v), label?, labelledBy? })`**
The segmented track: a 48 px well the row's width with a white thumb (40 px, 8 px corners, an
`outline` edge) under the chosen option, sliding to the next one chosen on the ui spring; no
thumb while `value` is none of the options (a batch with mixed levels: it fades away, and comes
back in place). Segments share the width; their labels (labelLarge, no letter spacing) shrink to
fit down to 8 px before "…" (the text's width measured to the fraction of a pixel, as the app's
text measures itself, and grown back when the segment gets wider); no check mark. The segments fill the track: 48 px to tap. A
`radiogroup` of `radio` buttons: arrow keys, Home and End choose. `label` names the group for
screen readers (or `labelledBy`, an element id). `el.setValue(v)` (doesn't call onChange),
`el.value`, `el.setDisabled(true|false)` or `el.setDisabled(value, true|false)` for one option.
```js
const levels = segmented({ label: t('compression_title'), value: 1,
  options: [{ value: 0, label: t('compression_less') }, { value: 1, label: t('compression_recommended') }, { value: 2, label: t('compression_extreme') }],
  onChange: (v) => setLevel(v) });
```

**`chips({ options, value, onChange?, label?, labelledBy? })`** — choice chips, one chosen (Split's
modes): paper pills 40 px tall with a stronger hairline, the chosen one lilac with a primary edge;
no check mark. They wrap onto more lines 8 px apart, each chip's 48 px box meeting the next row's.
Same API as `segmented`.

**`dropdown({ label, options: [{ value, label, short?, icon?, disabled? }], value, onChange?, disabled? })`**
The drop-down chip (OptionChip): "Page size: A4 ▾" on paper, 40 px tall in a 48 px box, opening a
menu of the options, the chosen one checked (`menuitemradio`). An option's `short` is what the
chip shows ("Fit" for "Fit (same as image)"). When its text changes length the chip changes width
on the ui spring, and the chips after it move along. `el.setValue(v)`, `el.value`,
`el.setDisabled(disabled, shownText?)` — turned off (faint text, the same fill), showing
`shownText` as its value meanwhile (the orientation chip says "Same as image" while the size is Fit).

**`fadeEdges(row)`** → `stop()` — makes a row that scrolls sideways (the options' chips, a row of
pages, the looks) fade at a side where more of it lies beyond the edge, over min(48 px, 15 % of
its width), each side coming and going over 120 ms; nothing at rest at its start or when it all
shows. It adds the class `ui-fade-edges`, which also gives the row 16 px of room above and below
(taken back with margins) so focus rings and page edges show. It sets `--fade-start` and
`--fade-end` (registered numbers) on the row, and follows the row's size and its children's,
those added later too.

### Switches, check boxes, radio buttons, sliders and fields

**`switchRow({ label, detail?, checked, onChange?(b), disabled? })`** — a row that is a switch: the
label (bodyLarge) and its detail (bodySmall) and Material's switch (52 x 32) at its end; at least
56 px tall, 16 px at the sides and 8 above and below; a tap anywhere on the row flips it, with the
row's press tint, and the row shows the focus ring of its switch. The switch is `role=switch`,
named by the label and described by the detail. Disabled, only the switch says so.
`el.setChecked(b)`, `el.setDisabled(b)`, `el.setLabel(text)` (the switch is named by it, so its
name changes too), `el.setDetail(text)` (when made with a detail), `el.checked`, `el.switch`.

**`checkboxRow({ label, checked?, onChange?(b), disabled? })`** — a check box in a row that is the
control ("Apply to all pages"): an 18 px box (2 px edge; checked, primary with a tick), 12 px, the
label in bodyLarge; 16 px at the sides, 8 above and below. A `<label>` holding a real
`<input type=checkbox>` (drawn by the span beside it). `el.setChecked(b)`, `el.setDisabled(b)`,
`el.checked`, `el.input`.

**`radioRows({ options: [{ value, label, lang?, disabled? }], value, onChange?(v), label?, labelledBy? })`**
Radio rows for a dialog (Language, Appearance): each a full-width row at least 48 px tall with no
padding of its own, a 20 px ring (2 px; chosen, primary with a 12 px dot), 16 px, the label in
bodyLarge. A `role=radiogroup` of `<label>`s holding real radio inputs (arrow keys move and
choose); an option's `lang` marks its label's language ("Français", `lang="fr"`).
`el.setValue(v)`, `el.value`, `el.inputs`.

**`slider({ label, min = 0, max = 100, step = 1, value, onChange?(v), onCommit?(v), format?(v), disabled?, centered = false })`**
A labelled `<input type=range>`: the label (labelLarge) and its value as `format(v)` (labelLarge,
tabular, `onSurfaceVariant`, also read out) over a 48 px control: a 6 px track in the stronger
hairline, inset 13 px at each end, filled in primary from its start to the thumb (`centered`:
from the middle of the range to the thumb, either way, square ends); the thumb a 22 px disc ringed
2 px in primary, 26 px while held or focused (its focus shows that way). `onChange` follows the
thumb, `onCommit` gets the value once let go. `el.setValue(v)`, `el.value`, `el.input`,
`el.setDisabled(b)`.

**`textField({ label, value?, suffix?, prefix?, helper?, error?, placeholder?, inputmode?, onInput?(v), onEnter?(v), onChange?(v), type?, autocomplete?, maxLength?, multiline?, rows?, disabled?, spellcheck?, compact?, ltr? })`**
The well field (WellField): a well with 12 px corners and no line under it, 56 px tall; its label
rests in the value's place (bodyLarge) while it is empty and not focused, and floats above the
value (bodySmall) otherwise, in primary while focused; the placeholder shows once it is focused
(or when there is no label). `suffix` ".pdf" at its end, `helper` under it, or `error` in its
place (the edge, the label and the helper in the error colour; `aria-invalid`, announced
politely). Focused, the edge is 1.5 px primary. Disabled, the well at 60 % and faint text.
A screen reader hears the field once: the label names the input (`for=`) but is `aria-hidden` as
text, and the suffix is drawn `aria-hidden` and said in the description instead, "(.pdf)".
`compact`: 44 px, keeping its resting edge while focused (the reader's Find). `ltr`: what is typed is
numbers and signs ("1,3-5"), read left to right in every language: the input is `dir="ltr"`, and in a
right-to-left language it sits at the field's start edge (page lists). The suffix and prefix are
`dir="auto"`. `el.setValue(v)`,
`el.setError(text|null)`, `el.setHelper(text)`, `el.setLabel(text)` (the field and what is typed
stay), `el.setDisabled(b)`, `el.setSuffix(text|null)` (shown and said anew, or none), `el.focus()`,
`el.value`, `el.input`.
```js
const name = textField({ label: t('file_name'), value: defaultPdfName(), suffix: '.pdf', onInput: (v) => (fileName = v) });
```

**`searchField({ placeholder, label?, value?, onInput?(text), clearLabel?, id? })`** — Home's search:
a well with a 24 px search glyph, the placeholder, one line, and an icon button named
`clearLabel` while there is text (it empties the field, calls `onInput('')` and keeps the focus
there). An `<input type=search>` named by `label` (by default the placeholder); the keyboard's
search key only closes the keyboard. `el.setValue(v)`, `el.value`, `el.input`, `el.clearButton`.

**`linearProgress({ value = null, label? })`** — a 4 px bar on a well, primary with round ends;
`null` runs without end as Material's two sweeping lines. `el.setValue(f|null)`.

**`busyRing({ label, size = 40, onPaper = false })`** — the busy ring: a 2.5 px primary arc with
round ends, no track; `onPaper` for over a white page or a photo (ink purple: the dark theme's
lilac doesn't show on white). `role=status`, named by `label`.

### Picking files

**`emptyState({ icon = 'add', title, detail?, actions = [], onClick?, onFiles?, accept?, multiple = true })`**
What a tool shows before it has a file, drawn as the app's dashed blank sheet ("a sheet goes
here", PdfToolScreen's BlankSheet): no fill, a 1.5 px dashed hairlineStrong outline (6 px dashes,
4 px gaps) inside 16 px corners, 168 px tall at least, 16 px inside; a 32 px glyph in primary, 12 px,
the title in titleMedium, the detail in bodySmall 4 px under it. With `onClick` and no `actions`
the whole sheet is one button (the app's "Choose PDF"), with the press tint inside its corners and
the focus ring 2 px in; off (`disabled`, or `aria-disabled="true"` to keep the focus on it), at
half strength and not tinted. With `onFiles(fileItems)` it is also a drop zone
(see `dropZone`), and on computers it says "Or drop files here"; files held over it light it up
lilac with a 2 px primary edge. `el.detachDrop()`. On desktops it is at most 640 px wide, centred
in whatever column the tool gives it.
```js
emptyState({ icon: 'add', title: t('pick_pdfs'), detail: t('pick_several_hint'),
  onClick: async () => add(await pickFiles({ accept: 'pdf', multiple: true })),
  onFiles: add, accept: 'pdf' })
```

**`fileCard({ name, detail?, thumbnail?, onRemove?, actions?, options?, pages?, size?, placeholderIcon? })`**
A picked file as the app's BatchList card: one sheet, 16 px inside, its parts 8 px apart; at the
top the file's first page as real paper (44 x 58, white in both themes, 2 px corners, its edge
just outside, the PDF glyph in paperInk until the page fades in over 150 ms; `size` no longer
changes it), 12 px, the name (titleMedium, two lines at most) and detail (bodySmall, tabular), and
the 48 px Remove button named "Remove report.pdf". With `pages` (the document's page count, once
known) its other pages are fanned under the thumbnail, one sheet for two pages and two for more, as
the app's input cards show a 3-page PDF; `el.setPages(n)` changes it once the pages are counted
(`batchList` passes `item.pages`). Every screen with a PDF's card passes it: Compress, Office, Page
numbers, Reorganize, Split. The card isolates its stacking, so the sheets lie on the card, under the
page. `thumbnail: null` leaves the page out. Also `el.setDetail(text)`, `el.setName(text)`,
`el.setThumbnail(node|promise)`, `el.body`.

**`dropZone(target, { accept?, multiple = true, onFiles(fileItems), paste = true })`** → `detach()`
Files dropped on `target`, or pasted while it shows (the latest drop zone on screen takes a paste;
not while a text field has the focus or a dialog of another screen is open). Files not matching
`accept` are left out and named in a snackbar (`share_unsupported`); with `multiple: false` only the
first is taken. `target` has the class `is-dragover` while files are dragged over it. A zone inside
another takes the files dropped on it, and the drop still reaches the outer zone, which only lets go
of its highlight. A paste zone is held weakly: a screen left without `detach()` is freed with it.
A zone whose target is off the page for a while (a result screen in its place) is passed over and
takes a paste again once it is back; only `detach()` takes it off the list.
`accept`: a kind (`'pdf'`, `'image'`, `'docx'`, `'pptx'`, `'xlsx'`, `'epub'`), a list of kinds, an
accept string (`'.pdf,image/*'`) or a function of a FileItem.

**`accepts(accept, fileItem)`** → boolean — the test `dropZone` uses.

### Dialogs

All dialogs are modal `<dialog>`s: the page behind is inert, Tab stays inside, Escape and a tap on
the scrim dismiss (unless said otherwise) and the focus returns where it was. A dialog is the top
sheet with 24 px corners and a hairline edge, no shadow, 280 to 560 px wide (about 320 on a 411 px
phone), 24 px inside: its title in headlineSmall, 16 px, its text in bodyMedium `onSurfaceVariant`,
24 px, then quiet buttons at the end, 8 px apart (a second line of them 12 px below). The page
behind dims black, 32 % (55 % in the dark theme). Nothing inside animates as it opens.

**`alertDialog({ title, message: string | Node, confirm = 'OK', dismiss?, destructive?, describe = true, canConfirm?, initialFocus? })`** → `Promise<boolean>`
`destructive`: the confirm button a quiet one in the error colour, focus starting on the dismiss button. `describe: false`
for a message that is controls (Settings' list of choices): the dialog then has no
`aria-describedby`, which would read the whole list out as its description. `canConfirm()`: the
confirm button is off while it says no (asked again on each input in the dialog), and Enter in a
field of the message confirms when it says yes (the reader's Go to page). `initialFocus`: the
element the focus starts on, such as that field's input. With no `message` (a question alone,
"Discard your changes?") it is as wide as its title and buttons, 280 px at least, and the buttons
come right after the title's 16 px, as the app's AlertDialog with no text (`.ui-alert--bare`).
```js
if (await alertDialog({ title: t('tool_discard_title'), message: t('...'), confirm: t('discard'), dismiss: t('cancel'), destructive: true })) leave();
```

**`passwordDialog({ fileName, wrong = false, check?(password): Promise<boolean>, signal? })`** → `Promise<string|null>`
"PDF password", '"name" is protected…', a password field, Cancel and Open PDF (off while empty).
`wrong` shows "That password didn't open the PDF." (typing clears it). With `check`, the dialog
stays open while the password is tried and says so in place when it is wrong; it resolves only
with a password `check` accepted (an error `check` throws rejects the promise). Aborting `signal`
closes it with `null` (and no error), so leaving a screen also takes its question away. `openPdf` uses it.
In a very short window (a phone sideways, 400 % zoom: under 421 px tall) alert, password and
progress dialogs scroll whole instead of squeezing their body, and the password field is scrolled
into view.

**`bottomSheet({ title?, content: Node | Node[], actions?: Node[], onClose?, dismissible = true, cls? })`** → `{ el, dialog, body, close(), closed }`
The modal bottom sheet, up from the bottom at every width: the top sheet, at most 640 px wide and
centred, its top corners 28 px, no edge, over the scrim; a 32 x 4 handle with 22 px above and below
it (swipe it down to close); 24 px inside at the sides and at the foot, its title in headlineSmall.
It rises on Material's default spatial spring and settles back there after a drag that wasn't far
enough; it goes on the fast effects one. `el` is the surface, `body` the scrolling part, `closed`
a promise. When
`dismissible`, the handle is a button named "Close" (`web_sheet_close`) for screen readers on touch
screens, which have no Escape or scrim to tap (Material's drag handle gives TalkBack a dismiss
action); it is out of the Tab order, so the focus still starts on the sheet's first control.

**`progressDialog({ title, cancellable = true, onCancel?, delay = 400 })`** → `{ el, dialog, update(fraction|null, label?, detail?, step?), setStep(text|null), setTitle(text), close() }`
Work under way: a bar (`null` = without end), a line (`label`, announced as it changes), a second
line (`detail`, the file's name) and a third (`step`, the page, slide or chapter being made: "Page 3",
"Slide 2 of 6"; not announced, as it changes too often). `undefined` leaves a line as it is; `null`
or `''` hides it; with no line showing, the lines' block (`.ui-progress-text`) is hidden too, so
the dialog is its bar alone, as the app's for one PDF. The lines are in the dialog's text colour
(the app's AlertDialog onSurfaceVariant). Shows only after `delay` ms, as the app's, but takes no input from the start;
Cancel gets the focus once it shows. Escape doesn't cancel; Cancel turns into "Cancelling…" and
calls `onCancel`. `close()` returns a promise.
```js
const dialog = progressDialog({ title: t('pdf_working'), onCancel: () => controller.abort() });
try { out = await splitPdf(input, opts, { signal: controller.signal, onProgress: (d, n) => dialog.update(d / n) }); }
finally { dialog.close(); }
```

**`menu(anchorEl, items: [{ label, icon?, onClick, disabled?, checked? } | 'divider'], { radio = false })`** → `{ el, close(), dismiss(focusAnchor = false) }`
A popup menu below (or above) the anchor, kept 48 px from the window's top and bottom; sideways
as the app's DropdownMenu, its start at the anchor's start or, where that would run past the
window, its end at the anchor's end (mirrored right to left; 8 px from the edge when neither fits).
The top sheet, 12 px corners, Material's menu shadow, 8 px above and below its items; items 48 px tall in
labelLarge, their icons 24 px in `onSurfaceVariant`, the press tint and focus ring of a row. It
grows from the corner it opens from (from 0.8 on the fast spatial spring, fading in over 110 ms);
it goes at once (on purpose: see "Where the web differs"), so a menu closed is gone from the page. Arrow keys, Home, End and a letter move through it;
Escape, Tab or a tap outside close it and the focus returns to the anchor (whose `aria-expanded`
it keeps right). `radio`: items are `menuitemradio`, checked ones with a check mark.

**`closeMenu({ focus = false })`** → boolean — closes the open menu, if any (`focus`: back to its
anchor). For the router to call as it leaves a screen, so a menu's items can't act on a screen gone.

**`closeTopOverlay()`** → boolean — what Android's Back closes before it leaves a screen: the open
menu (focus back to its anchor), else the topmost kit dialog or sheet that can be dismissed (as
Escape: alert dialogs, the password dialog, sheets; not the progress dialog). True when something
was closed: for the router to call first on the browser's Back, staying on the screen when it
returns true.

### Messages

**`snackbar(message, { action?, onAction?, duration? })`** → element (`el.dismiss()`, `el.result`: `Promise<'action'|'dismissed'>`)
One at a time at the bottom, the next once it goes (as Compose's SnackbarHost), each said to
screen readers politely: the dark ink (`inverseSurface`), 12 px corners, Material's shadow, 12 px
from the screen's edges, at most 600 px wide, 48 px for one line (68 for two); it grows in from
0.8 over 150 ms and fades out over 75. The app's have no action and no close button, and neither
should a screen's. **Web-only exception:** `action` exists for one case the app never meets: the
browser shares a file only within a tap, so when sharing has to wait (a ZIP made on the result,
`web_zip_ready`; a Recent file read back, `web_recent_share_ready`) and the browser refuses with
`notAllowed`, the message offers Share for the fresh tap it needs. Use it for nothing else. It is
a quiet button in `inversePrimary`. Shown 4 s, longer for a long message (up to 10 s), 10 s with an action;
held while pointed at or focused. Above open dialogs where the browser has popovers.
**Above the bottom bar**, as the app's Scaffold puts its snackbars: while one shows, the kit
measures the `.ui-bottombar` elements (made by `bottomBar()`) that are on screen and reach the
bottom of the window, and lifts it 12 px above the highest (the bar's room for the phone's gesture
bar counted once), following bars that come, go or slide in (checked every 250 ms and on resize).
A long word (a file name without spaces) wraps inside the bar.
Every screen gets this without code of its own. A screen can still lift snackbars further with the
CSS variable `--snackbar-offset` on `<html>` (added to the gesture bar's room); the higher of the
two wins, so screens that set it today keep working. The measured lift is `--ui-snackbar-lift` on
the snackbar host.

**`uid(prefix)`** — a unique id, for labelling one element by another.

---

## core/files.js

A **FileItem** is `{ name, type, size, lastModified, bytes: Uint8Array }`.

**`pickFiles({ accept = 'pdf', multiple = false, capture? })`** → `Promise<FileItem[]>` (empty when cancelled)
The system picker (a hidden `<input type=file>`). Call it straight from a click: it awaits nothing
before opening the picker. `accept`: a kind or an accept string; `capture: 'environment'` opens the
phone's camera app (images). A `cancel` event waits 1.5 s for a `change` that brings files (Firefox,
as Playwright drives it, sends both, cancel first, the change up to half a second later on a busy
page): files that arrive then (or are already on the input) are taken. A real cancel shows nothing
either way. On Android the EPUB picker also offers `application/octet-stream`, as the app's
(`OfficeKind.pickerTypes`: some providers call an EPUB "binary data"; the content decides).
```js
const items = await pickFiles({ accept: 'image', multiple: true });
const photo = await pickFiles({ accept: 'image', capture: 'environment' });
```

**`toFileItems(files, { onUnreadable?(files) })`** → `Promise<FileItem[]>` — reads a FileList or File[];
files that can't be read are left out (and passed to `onUnreadable`). A file without a type gets its
kind's (`application/pdf`, the Word type, `image/heic`, ...). A ZIP among them loads fflate first
(not loaded at start), so its kind is read from its entries.

**`fileItem(name, bytes, type?)`** → FileItem — for bytes made in the app or in tests.

**`fileKind(item)`** → `'pdf' | 'image' | 'docx' | 'pptx' | 'xlsx' | 'epub' | 'other'`
By content first: "%PDF-" in the first 1 KB; images by signature (JPEG, PNG, WebP, GIF, BMP, and
HEIF/AVIF by their ftyp brands, ImageFileType.kt); ZIP files by their `mimetype` entry (EPUB) or
the main part named in `[Content_Types].xml` (Word, PowerPoint, Excel; embedded workbooks don't
count), else by the main part itself. Then by extension, then by MIME type (SharedFiles.kt).
The old binary formats (.doc, .ppt, .xls) count as their kind, as in the app. Before fflate is
loaded (a FileItem not made by `toFileItems`), a ZIP is read from its central directory: the names
of its parts, and `mimetype` and `[Content_Types].xml` when stored uncompressed (an EPUB's
`mimetype` always is); a compressed `[Content_Types].xml` is then skipped, and the main part's
name, the extension and the type decide.

**`kindOfContent(bytes)`**, **`kindOfName(name)`**, **`kindOfType(mime)`** → kind or `null` — the three steps.

**`imageType(bytes)`** → `'jpeg' | 'png' | 'webp' | 'gif' | 'bmp' | 'heif' | 'avif' | null` (ImageFileType.of):
`engine/images/image-type.js`'s `imageFileType` on the first 64 bytes (one port, used by the kit and
Images to PDF alike). A FileItem without a type gets `IMAGE_MIME`'s for its image type.

**`chosenKind(kinds)`** → kind or `null` — the kind files shared together are taken as
(SharedFiles.chosen): the most common, ties going PDF, image, Word, PowerPoint, EPUB, Excel.

**`ACCEPT`** — accept strings per kind: `ACCEPT.pdf`, `.image` (`image/*` first, so phones offer the
gallery, then `engine/images/image-type.js`'s `IMAGE_ACCEPT`: JPEG, PNG, WebP, BMP, GIF, HEIC, HEIF and
AVIF by type and extension), `.docx`, `.pptx`, `.xlsx`, `.epub` (types and extensions, as the app's pickers).
files.js imports only `image-type.js` (no imports of its own) for images, so app start doesn't load
`decode.js` and its ~50 kB of image code. fflate is imported on demand.

---

## core/pdfdoc.js

**`preloadPdfJs()`** → `Promise<{ openPdfJs, pdfjsLib }>` — starts loading pdf.js (about 460 kB)
without waiting for it. pdfdoc.js doesn't import pdf.js until a PDF is opened, so a tool (and
anything importing pdfdoc.js for `reportFileProblems`) shows at once; call this as the tool mounts,
so a PDF picked a moment later opens without waiting for the download. A failed load is tried again
next time (and `openPdf` then throws `pdf_import_failed`).

**`openPdf(fileItem, { ask = true, password?, signal? })`** → `Promise<PdfSource | null>`
Opens the PDF as the app's PdfToolsEngine.inspect and previewView do. When it needs a password:
asks as the app does (a wrong one says so and asks again; the password must open it in pdf-lib
too, as every tool opens it), `null` when cancelled. With `ask: false` it throws `PasswordError`
(`wrong` true when a password was given). `password`, else **`fileItem.password`** (Choose a tool
sets it after asking for a shared PDF's password), is tried first, so the tool doesn't ask again;
when it doesn't open the PDF the dialog asks, saying it was wrong. Aborting `signal` while the
dialog is open closes it and resolves `null`. Throws:
- `UserError('pdf_import_failed')` — "Couldn't open that PDF. It may be damaged or unsupported."
  (not a PDF, empty, too damaged for pdf.js, no pages)
- `UserError('pdf_certificate_unsupported')` — "This PDF is locked with a certificate (digital ID).
  Usugami can only open PDFs locked with a password."
- `CancelledError` when `signal` is aborted (other than during the dialog).

How it opens (so screens agree with what engines cut):
1. pdf.js opens the PDF itself (with the password), in its worker.
2. pdf-lib reads it as the engines do (`engine/pdf-common.js`'s `loadPdf(bytes, { password })`),
   the page tree is mended as they mend it (`engine/cleanup.js`'s `repairPageTree`), and
   **`pageCount` is the number of pages found that way** (what `splitPdf` and the others cut).
3. Usugami's own corner mark is taken off: `loadPdf` does it as it reads (`wasUnmarked(doc)` tells);
   where it doesn't, `engine/page-mark.js`'s `unmark(doc)` does, imported only when the file names
   `/UsugamiMark` at all (skipped if that module or export is missing). The read is done in parts
   (`parseSpeed` 1500, pdf-lib's "Fast"), so a large PDF lets the screen in between.
4. Only when the tree was mended, the mark taken off, or pdf.js counts other pages, the result is
   saved (`savePdf`, no password) and pdf.js shows that copy instead: the **view**. A normal PDF is
   never saved again; it costs one pdf-lib read on top of pdf.js's (on the main thread, after
   pdf.js has opened it in its worker).
   A PDF pdf-lib can't read at all is shown as pdf.js reads it (`pageCount` pdf.js's): the tool
   says what is wrong once it works on it.

A **PdfSource**:
| | |
|---|---|
| `name`, `size`, `bytes`, `item` | the FileItem's; `bytes` are **the PDF as picked**, never the view (engines read them; Compress PDF keeps the original as is); they stay usable (pdf.js got a copy) |
| `password` | the password it opened with, `''` for none (pass it to engines' `loadPdf`) |
| `pageCount` | its pages as the engines find them (damaged page trees mended) |
| `viewBytes` | what the previews show: `bytes` itself, or the view (a copy without the password, Usugami's mark and the page tree's damage) |
| `viewPassword` | the password `viewBytes` opens with: `password`, or `''` for the view |
| `hasView` | whether `viewBytes` is that copy |
| `pdfjs()` | `Promise<PDFDocumentProxy>` of `viewBytes` (open until `close()`) |
| `thumbnail(index, cssWidth, { signal?, maxCssHeight? })` | `Promise<HTMLCanvasElement>`: the page as shown (crop box, its rotation) on white, fitting `cssWidth` × `maxCssHeight` (default 4/3 of the width) CSS px at the screen's density (up to 3×). Cached (48 MB across PDFs), two drawn at a time, the latest asked for first; aborting `signal` drops it (rejects `CancelledError`). Each call gets a canvas of its own (class `ui-page-canvas`). Drawn on a canvas with alpha, filled white first: an opaque canvas makes Chromium smooth text with colour fringes. Once drawn, the page is cleaned up in pdf.js (`page.cleanup()`: its operator list and decoded images, full size for a scanned page, are let go; deferred while another drawing of it runs). |
| `render(index, { cssWidth?, maxCssHeight?, scale?, signal? })` | a larger preview, not cached, ahead of waiting thumbnails; `scale` = pixels per point; the page cleaned up after, as for thumbnails |
| `pageSize(index)` | `Promise<{ width, height, rotation, viewWidth, viewHeight }>` in points: width/height as shown (turned), rotation 0/90/180/270, view* the crop box before turning |
| `close()` | frees pdf.js's copy (through its loading task) and the thumbnails; thumbnails asked for afterwards reject `CancelledError`, `pdfjs()` rejects; calling it again does nothing; `closed` tells |

```js
const src = await openPdf(ctx.files[0]);
if (!src) return; // password cancelled
const sizes = await src.pageSize(0);
card.setThumbnail(src.thumbnail(0, 58));
const out = await splitPdf({ name: src.name, bytes: src.bytes, password: src.password }, opts);
```

**`openPdfs(fileItems, { ask = true, report = true, signal? })`** → `Promise<{ sources, failed: [{ item, error }] }>`
One after another, passwords asked in turn (as the app asks for locked PDFs picked together);
a cancelled password leaves that PDF out quietly. With `report`, failures are named in snackbars.

**`reportFileProblems([{ name, error }], { fallback = 'pdf_import_failed' })`** — PdfToolsViewModel.sayOf:
files with the same problem named together in one snackbar, `"{names}: {text}"` (`file_problem`),
the text worded for one file (the error's key) or several (key + `_many` when there is one). With
more than four, the first three are named and the others counted (`listOfNames`, core/names.js):
"1.pdf, 2.pdf, 3.pdf and 3 more: …". `reportBatchFailures` names files the same way.

pdf.js note: in pdf.js 6 a `PDFDocumentProxy` has no `destroy()`; free one with `doc.loadingTask.destroy()`.
A screen drawing pages itself through `pdfjs()` should call `page.cleanup()` once it has its canvas
(and when it moves to another page), as `thumbnail` does: pdf.js otherwise keeps every drawn page's
decoded images until the PDF is closed.

---

## core/pagegrid.js

**`pageGrid(options)`** → element (`role=list`)
| option | |
|---|---|
| `count` | pages |
| `thumbnail(i, cssWidth, { signal })` | `Promise<Node>` (a canvas or img); asked for only when the page comes within 600 px of the screen, aborted and let go when it is far again |
| `label(i)` | text under the page (default its number) |
| `tileLabel(i)` | its name for screen readers (default "Page 3"); with `reorderable`, described by the hidden hint "To move it, press Ctrl and an arrow key, or drag it." (hidden, so the list holds only its items, and a grid whose pages can't move says nothing of moving them) |
| `selectable`, `selected: Set<number>`, `onToggle(i)` | tapping a page (or Space/Enter) calls `onToggle`; change the set there. `selectable: true`: any number chosen, the grid a `list` of `role=checkbox` pages (`aria-checked`). **`selectable: 'single'`**: one page chosen at a time (no tool asks for it today; Reorganize PDF did until it took any number of pages): the grid is a `listbox` of `role=option` pages (`aria-selected`), the tiles `role=none`; arrow keys (and Home/End) move the focus, Space or Enter chooses, Ctrl+arrows move the page; keep at most one page in the set (the page chosen before is drawn again too). A listbox holds only its options, so there are no move buttons in this mode (`moveButtons` is ignored). |
| `onActivate(i)` | a tap in a grid that isn't selectable |
| `selectedStyle` | `'primary'` (a chosen tile is lilac with a 2 px primary edge and its number in primary: Split PDF, Reorganize PDF) or `'delete'` (a 2 px error edge, the page faded behind a delete sign on a disc of paper; no tool asks for it since Reorganize PDF took over Delete pages) |
| `seal` | a chosen page shows the 20 px seal in its page's top corner at the end, 4 px in, fading and growing from 0.6 over 150 ms (Reorganize's tiles; the app's page row picker has none) |
| `reorderable`, `onMove(from, to)` | called for each step of a move (as the app moves pages live while dragging); return `false` to refuse |
| `onMoveStart()`, `onMoveEnd(from, to)` | around a drag (for one undo step per drag) |
| `rotation(i)` | degrees clockwise, the picture turned (the short way, animated) and fitted |
| `badge(i)`, `overlay(i)` | a node at the page's top corner at the start (a `pageNumberBadge`, say) / over the picture, or null; return the same node again to leave it in place (a new node replaces it) |
| `ariaLabel` | the grid's name |
| `moveButtons` (true) | each page's "Move page 3 earlier/later" paper icon buttons over the page (shown on hover or focus; always there for screen readers; only the buttons take a tap, the page between them stays the page's) |

**The tile** (PageGrids.kt's ReorganizeTile, Sheet.kt's `tile`): a small sheet, `sheet` with a 1 px
hairline drawn over what it holds, 12 px corners that clip it; in it the page as real paper in
6 px all round (a 3 : 4 white box the page fits in, its edge just outside, 2 px corners; the PDF
glyph in paperInk until the page fades in over 150 ms; turned on the ui spring), then its number
in labelLarge, tabular, 6 px from the foot. Chosen: lilac with a 2 px primary edge, the number in
primary (the colours change over 120 ms). Pressed: the press tint inside the tile. The focus ring
lies just inside the chosen edge (`outline-offset: -4px`). Held to be moved, it lifts: 1.04 on the
ui spring, the top sheet with a stronger hairline (unless chosen) and the lift's shadow, the one
shadow a tile has; let go, it settles back on the flick spring.

Moving: a long press (450 ms, timed by the events' own times, so a tap handled late while the page
is busy stays a tap) and drag on touch screens (a quick swipe still scrolls), a drag with
a mouse, Ctrl (⌘) + arrow keys on a focused page (Ctrl+Home/End: first/last), or the move
buttons. Arrow keys alone move the focus. The click that ends a drag chooses nothing; the next
press or key on the grid is a tap again at once, also when the drag was let go outside the grid
(which gives the grid no click of its own). The page dragged near the top or bottom edge scrolls the
grid (or the page). Moves are announced ("Moved to place 5 of 12"). Columns: at least 96 px wide,
8 px apart, as the app's (128 px and 12 px from 840 px, where the web gives the grid far more room
than the app's 560 px column). Tiles off screen skip layout and painting (`content-visibility:
auto`, always on: switched on and off a tile would be laid out at its placeholder size for a
moment), sized as a tile on screen measures (`--ui-tile-h` on the grid), so a grid of thousands of
pages opens without holding up the screen. What a tile draws beyond itself is drawn by the tile:
its lift while dragged (`scale`, shadow). Their icons and seals are parsed once and copied.
Measuring a tile far off screen right after the grid is made gives the placeholder size.

Methods: `el.refresh(indexes?)` (labels, names, selection, rotations, badges and overlays again: of
the pages given, a number or a list/Set of them, or of all when omitted), `el.setCount(n)`
(rebuilds the tiles; thumbnails come from the cache), `el.setSelected(set)`, `el.reload(i?)` (draws
again), `el.focusIndex(i)`, `el.scrollToIndex(i)`, `el.move(from, to)`, `el.destroy()`, `el.count`.
A tile redraw touches only what changed (its icon nodes, such as the `'delete'` look's sign, are
made once and kept), so a refresh of thousands of pages where little changed is quick; call
`el.refresh([i, j])` after a tap that changes two pages. Each tile element (`.ui-page-tile`) also
has `.tile.update()`, which redraws that one page.
```js
const grid = pageGrid({ count: pages.length, thumbnail: (i, w, o) => src.thumbnail(pages[i].page, w, o),
  rotation: (i) => pages[i].rotation, reorderable: true, onMove: (a, b) => pages.splice(b, 0, ...pages.splice(a, 1)),
  onMoveStart: () => history.begin(), onMoveEnd: () => history.end() });
```

**`seal({ size = 20 })`** → `<svg class="ui-seal">` — the seal (Stack.kt's Seal): a primary disc with
an onPrimary tick, its stroke the size / 14.5 (3 px at 44), round caps and joins; 44 px on the
result, 20 px on chosen tiles and look samples. `aria-hidden`: the control itself says it is chosen
or finished. The tick (`.ui-seal-tick`) has a path length of 1: `stroke-dashoffset` 1 hides it, 0
draws it whole (the result's arrival draws it in).

**`pageNumberBadge(n)`** → element — a page's number on its tile (EditorScreen.kt's
PageNumberBadge): a pill in `--u-pill` (solid in both themes), the number in labelMedium, tabular,
in `--u-on-pill`, 8 x 2 px of padding (20 px tall); a screen reader says "Page 3", not the bare
number. `el.setNumber(n)`.

**`stackCount(pages)`** → 0, 1 or 2 — how many sheets lie under a document's first page (none for
one page, one for two, two for more), for `data-sheets` (see "Paper and its ornaments" below). It
is defined in ui.js (with `fileCard`, which uses it) and exported from both modules.

---

## core/output.js

An **OutputFile** is `{ name, bytes, type }`, optionally with `pageCount` (else counted with pdf.js
for the result screen), `originalSize` and `keptOriginal` (Compress PDF), and `hasPassword` (Protect
PDF: it needs a password to open, which isn't kept).

A file with **`hasPassword: true`** is never read: the result screen has no watermark card for it
(the mark setting changes nothing), no Print, no page count but its `pageCount`, and its Open goes
straight to `openFile` (the browser's viewer asks for the password). Share, Save, folder and ZIP are
as ever; `printPdf` and `drawFirstPage` refuse it too. Saved, its entry on Recent files is `locked`.

**`showResult(root, { files, title?, heading?, message?, details?(file), onStartOver?, onBack?, zipName?, passwordRemoved?, onReady?(files), wording = 'pdf', text?, notes?, warning? })`** → element
Empties `root` and shows the app's result screen (ResultScreen.kt): "Done" (`title`) with a back
arrow named "Back to editing" (`onBack`; off while saving). The list is 16 px in at the sides, 8 px
under the bar, at most 480 px wide, centred:
- the headline in display for what the files are, as the first file's `type` says
  (ResultScreen.kt's `resultHeading`): "Your PDF is ready"/"Your PDFs are ready", "Your image is
  ready"/"Your images are ready" (`image/*`), "Your text file is ready"/"Your text files are ready"
  (`text/*`); `heading` overrides it. 8 px in, then 28 px of room for the stack and the seal;
- the files on a **top sheet**: one file a sheet of its own, several the slices of one (round only
  at the top of the first and the bottom of the last, a full-width hairline between them). The
  first lies on its pages, the **fanned stack** (one under-sheet for a two-page PDF, two for more,
  none for one page or an image; always two under several files) and carries the 44 px **seal**
  across its top edge (16 px in from its end, 22 px above it; the details keep clear of it). Each
  file: its type's 24 px glyph in primary (PDF, image, text), 16 px, the name in titleMedium (two
  lines at most), "3 pages · 619 kB" in bodySmall, tabular (an image or text file: its size), and
  `details(file)` (else "Compressed from 2.4 MB (62% smaller)" in primary from `originalSize`, or
  "Already compact: the original was kept" from `keptOriginal`);
- for **`warning`** (`{ text, action?, onAction? }`), a sheet 12 px under the files, before the card
  under one file, that stays as long as the result shows (`.ui-result-alert`, padded 16 px): an info
  glyph in the error colour, `text`, and with `action` a quiet button calling `onAction()`, off while
  the result saves, zips or marks. `text` is its own polite live region, filled once the result is
  ready, so a screen reader says it once (not again when the same result shows again): the caller
  doesn't announce it;
- the Usugami watermark's card, 12 px under one file (above several, see below), only when some
  file is a PDF (images and text files have neither the card nor the 28 px under it);
- for **`text`** (a string: the whole text of the one text file shown, PDF to images or text), the
  **Text card** 12 px below (FromPdfResult.kt's `ResultTextCard`, `.ui-result-text-card`): a sheet
  padded 4 px; "Text" in titleSmall 12 px in and a quiet **Copy** (copy glyph, named "Copy the
  text"); the text's beginning in bodyMedium on its first 12 lines (each paragraph set as its
  writing goes, not selectable); **Show more** / **Show less** (`aria-expanded`) opening it on the ui
  spring, or 12 px of room when it all shows; "This is the beginning. The file has all of the
  text." where the file has more than the card. The beginning is `resultTextPreview(text)` (at most
  `TEXT_PREVIEW_CHARS`, 20,000, cut at a line break, as `engine/from-pdf/export.js`'s
  `textPreview`; a test checks they agree). Copy puts all of `text` on the clipboard and says "Text
  copied"; past `TEXT_COPY_MAX_CHARS` (200,000) "This text is too long to copy in one go…"; a
  clipboard that says no, "Couldn't copy the text…". Off while saving;
- `message` and "The new PDF has no password." (`passwordRemoved`), then each of **`notes`**
  (strings: PDF to images or text's `exportNotes`) a paragraph of its own, a line apart, in
  bodySmall, 8 px in, 12 px above (`.ui-result-note > p`);
- 16 px, then for one file **Open** (primary) and **Share** (tonal), equal halves 10 px apart, each
  label shrinking (to 11 px) rather than being cut; for several **Share all** (primary, across);
- 12 px, the ways to save as **rows of one sheet** (`listItem({ action: true })` rows in
  `sheet({ divided: true })`, `.ui-result-saves`): one file **Save to Downloads**, **Save as…**, and
  **Print** for a PDF where the browser prints;
  several **Save to Downloads**, **Save to folder…**, **Share or save as ZIP** (a menu: Share ZIP,
  Save ZIP to Downloads, Save ZIP as…);
- "Not saved yet…", which leaves as a section (fading as its height closes) once saved;
- 8 px, **Start over** (a quiet button, at its width at the start).

Several files from a PDF tool: each has its own Open, Share and Save as quiet buttons under its
details (6 px across, 18 px glyphs; Save offers Downloads and Save as…, or downloads at once where
there is no Save as picker), named after it ("Share Report_p1.jpg"), and is marked "✓ Saved" once
saved; a PDF also has **Print** ("Print Report_p1.pdf"). With wording `'images'` (Images to PDF)
each instead has 48 px Open and Print glyph buttons at the end of its row ("Open Report.pdf",
"Print Report.pdf"), the seal lying above them, as the app's.

**Open** shows a PDF in the reader's preview (`openResultFile`), and an image, a text file or a
PDF whose preview can't load (offline before the reader was ever used) in a new tab. **Print**
(core/print.js) shows only while `canPrint()`, and is off only while the watermark changes the
PDFs (reading the PDF doesn't disturb a save); a failure says `tWeb('print_failed')` ("…or the
device's storage may be full."), a Cancel nothing.

**The arrival** plays once per result (by its first file), as the screen first shows: the
headline fades in (120 ms) and rises 8 px (move spring) from 120 ms; the first file fades in
(100 ms) and comes down 20 px from 1.03 times its size (settle spring) from 180 ms; its pages fan
out at 260 and 320 ms (settle spring); the seal shows at 520 ms at 1.6 times its size and lands
(press spring), with one short vibration where the browser can vibrate; its tick is drawn over
160 ms from 560 ms. The screen carries `.is-arriving` meanwhile (800 ms). Only pictures move: every
control is in place and usable from the first frame. With reduced motion it all shows at rest at
once, and the vibration comes at once. A result shown again (the same first file) is at rest.

Share shows only where the browser shares files; Save as… and Save to folder… only where it has
those pickers (`showSaveFilePicker`, `showDirectoryPicker`); without Share, several files have no
main button, only the rows. Saving says so in a snackbar, worded as the app's view model for the tool does
(`wording`): **`'pdf'`** (the default: every PDF tool, PdfToolsViewModel) "Saved to Downloads" for
Save to Downloads (one PDF or several) and "Saved" for Save to folder…; **`'images'`** (Images to PDF,
MainViewModel) "Saved to Downloads as Report.pdf" / "Saved 3 PDFs to Downloads" and "Saved 3 PDFs to
the folder". In both, Save as… says "Saved" and a file's own Save "Saved to Downloads as Report.pdf".
Failures "Couldn't save the PDF…" / "Couldn't make the ZIP file…". A button or row pressed is off
while its work runs; the focus comes back to it after (unless it moved elsewhere meanwhile).
"Not saved yet…" shows until every file is saved; **Start over** asks first
until then ("Start over?", the note, Cancel and a red Start over; the focus starts on Cancel), then
calls `onStartOver`. While unsaved, closing or reloading the tab asks first. The
ZIP file is named `zipName` + ".zip" (made safe; "Usugami.zip" without one) — pass the run's name
("Report_split", "Compressed_PDFs"). The focus starts on the heading. Rows after the first skip
layout off screen (`content-visibility`, always on), for a Split into hundreds of PDFs; the first,
whose stack and seal reach beyond it, never does.
`el.isSaved()` (for `hasUnsavedWork`), `el.destroy()` (also revokes the tabs' object URLs), `el.files`.

**`el.forget()`** → `Promise<void>` drops the result for good (Redact PDF's redo): call it on the
old screen, await it, then show the new result. It stops the watermark and a ZIP being made, waits
for a save already started (a picker left open too), closes the preview, revokes every object URL
(a download's too, inside its 60 s), clears the print frame and layer (`forgetPrinted()`), takes the
entries this result put on Recent files off it with their copies (from every screen that showed it,
marked or not, its ZIP too), and sets `bytes` to empty on the files given and every version made of
them. Afterwards the screen's actions are off and `isSaved()` is true. It rejects when an entry
couldn't be removed (call it again to retry). Files downloaded, saved or shared, and a tab already
showing one, can't be taken back.
The page's listeners (closing the tab while unsaved, the watermark's setting) hold the screen
weakly: one left without `destroy()` is still freed.

**The Usugami watermark** (`docs/api/mark.md` has it all): the watermark's card (`el.markCard`,
css/mark.css) when some file is a PDF, 12 px under one file, or between the headline and several
files with 28 px under it (in reach however many there are), as the app's; the PDFs
show, open, share, save and go in the ZIP with the mark the setting asks for, changing when it
changes. **`el.files`** is a getter of the versions showing now (the files as made, or with the
mark); each row shows, opens, shares and saves its version (a result shown again, the browser's
Forward, shows the marked versions at once). **`onReady(files)`** is called once the PDFs are as the
setting asks, with the versions showing, in order (not if the screen goes first); **`el.ready`** is
a promise of the same.
```js
const result = showResult(ctx.root, { files: outputs, zipName: 'Compressed_PDFs', passwordRemoved: !!src.password,
  onBack: () => renderTool(), onStartOver: () => startOver() });
```

**`openResultFile(file, { returnFocus? })`** → `Promise<void>` — the result's Open: a PDF in
`tools/reader/preview.js`'s `openPreview(file, { returnFocus })` (loaded when first asked for; Back
closes it and the focus goes to `returnFocus`), anything else, or a PDF whose preview fails to load
or open, through `openFile`. Call it from a click. Open always does something; where the preview
took long to load, the browser may block the tab, and `openFile` says so.
**`resultTextPreview(text)`** → `{ text, whole }`, **`TEXT_PREVIEW_CHARS`**, **`TEXT_COPY_MAX_CHARS`**: the Text card's beginning and limits.
**`download(file, { recent = true, onRecent? })`** → `Promise<void>` — a download under its name; goes on Recent files
unless `recent` is false. `onRecent(id)` is told of its entry there (`saveAs` and `saveToFolder` too).
**`openFile(file)`** → boolean — opens it in a new tab (call from a click; a ZIP is downloaded, without
going on Recent files again: opening a file from Recent files leaves the list as it is, as the app's
does); false and a snackbar "Your browser blocked the new tab…" when blocked.
**`share(files)`** → `Promise<boolean>` — Web Share with files; false when the sheet was closed.
Throws `UserError('web_share_failed')` — "Couldn't share from this browser. Save the file instead."
(also with `.notAllowed` when the browser no longer counts the tap).
**`saveAs(file, { onRecent? })`** → `Promise<boolean>` — the Save as picker (downloads where there is none); false when cancelled.
**`saveToFolder(files, { earlier?, onCopied?, onRecent? })`** → `Promise<{ dir, names } | null>` — a folder picker; a name taken
gets " (1)"; `earlier` (what a previous call returned, or `{ dir, names }` noted through `onCopied`
before a call failed, with null for the files not copied) skips files still in that same folder;
`onCopied(index, name, dir)` is told of each copy as it is made (PdfSaver's `onCopied`), so a save
that fails part-way can be taken up where it stopped rather than adding "Name (1).pdf". A file
that can't be written (the storage filled up) leaves no empty file under its name. A name the
folder refuses (Chromium: one with a character that doesn't show, such as a zero-width
non-joiner, or starting with "~") is saved without what it refuses.
Downloads each where there is no folder picker; null when cancelled.
**`zipFiles(files, zipName)`** → OutputFile — one ZIP (stored entries, UTF-8 names unique ignoring case,
sizes in the local headers). Throws `UserError('zip_failed')` past 65,535 files or 4 GB.
**`zipFilesAsync(files, zipName, { onProgress?({ files, totalFiles, bytes, totalBytes, fraction }), signal? })`** → `Promise<OutputFile>`
— the same, yielding to the screen; progress counts each byte twice (checksum, copy) as ZipArchive;
`CancelledError` when aborted.
**`entryNames(names)`**, **`zipFileName(name)`**, **`savedPercent(original, now)`** (≥ 1 or null),
**`canShareFiles(files?)`**, **`canSaveAs()`**, **`canSaveToFolder()`**.

Every save (download, Save as, folder, ZIP) goes on Recent files through `core/recent.js`'s `addRecent`
(a failure there is ignored); shares don't.

---

## core/print.js

The app's Print (data/PdfPrinting.kt): the result's Print row and buttons, and Recent files' and the
reader's. Strings: `print`, `print_file` (common.js), `web_print_failed` read as
`tWeb('print_failed')`, `web_print_preparing` (kit.js).

**`canPrint()`** → boolean — whether to show a Print button or menu row: the page has `print()`.
Read it as a screen is drawn.

**`printPdf(file)`** → `Promise<void>` — the browser's print screen for `file` (`{ name, bytes,
password? }`), from a tap (a file with `hasPassword` is refused unread). Resolves once the print screen is up (or, where `print()` waits, once it
closes); a second call while one gets ready gets the same promise. Throws `UserError('print_failed')`
when the PDF can't be read or drawn (show `tWeb(e.key)`), `CancelledError` after Cancel (say
nothing). **`forgetPrinted()`** → `Promise<void>` stops a print being got ready and removes the
frame, its URL and the print layer. Two ways, chosen for each call:
- **The browser's own viewer**, in a hidden 1 px frame of the PDF (`.ui-print-frame`): the PDF
  printed as it is, its pages and sizes, text as text. Only where the page's Content-Security-Policy
  lets a `blob:` frame load (`frame-src blob:`; `object-src 'none'` can stay) and the browser is
  desktop Chromium with its viewer (`navigator.pdfViewerEnabled`, `userAgentData`, not mobile):
  Chrome and Edge print the PDF's own pages from it (tried by hand: the print preview counts the
  PDF's sheets). A frame that doesn't come to show the PDF falls back to the second way. The frame
  stays until the next print, as the print screen may still read it.
- **The pages drawn** everywhere else (Firefox, Safari, phones, and Chromium while the policy has
  `frame-src 'none'`, as `app/index.html` has now): pdf.js draws each page (with the comments and
  fields marked for print) into a PNG at 150 dpi (110 for more than 100 pages, 3,000 px at most on
  a side) in `.ui-print-layer`, a layer only print shows; `@page` sizes name each page's own size
  (one sheet a page where the browser takes named pages; elsewhere every sheet is the first page's
  size and each picture is fitted to it, with `max-width: 100vw` and `max-height: 100vh`: those
  are the first sheet's, so Chromium, whose sheets are each their page's size, prints without them,
  told apart by `@supports (app-region: drag)`, a property only it has; Firefox takes named pages
  but prints every sheet the first page's size unless a setting allows mixed sizes, so it keeps
  them, as WebKit does); `html.is-printing` hides everything else in print; the
  page's title is the file's name meanwhile (the job's name, and what "Save as PDF" suggests).
  "Getting the pages ready to print…" with "3 of 12 pages" and Cancel shows after 400 ms.
  Everything goes on `afterprint` (or at the next print). The pages are pictures: their text
  can't be selected in a PDF saved from the print screen.

---

## core/batch.js

**`batchList({ items: [{ id, name, detail?, pages?, thumbnail?, icon? }], nameOf(id), onRename(id, name), onRemove(id), onAdd?, addLabel?, choice?, options?(id), suffix = '.pdf', thumbnails = true })`** → element
The app's BatchList: a `fileCard` per file, 12 px apart (thumbnail, with the file's other pages
fanned under it when `pages` says how many there are; name, detail, "Remove name"), then `options(id)`
(a node), then its own `choice` — `{ label, options: [{ value, label }], valueOf(id), onChange(id, v) }`
as segmented buttons under `label` — then "File name" with ".pdf" (`nameOf(id)`, typing calls
`onRename`), named for screen readers after its file, "File name for Report.pdf"
(`web_file_name_for`), as its Remove button is. `onAdd`: an "Add PDFs" button (`addLabel`) after
the list. One column at every width, as the app lists files.
`el.setItems(items)` (cards keep what is typed; only cards out of place are moved, so a card being
typed in keeps the focus while PDFs are added or removed around it; the focus of a removed card
moves to the next Remove button), `el.refreshChoices()` (after a choice for all), `el.refreshNames()`,
`el.setAddDisabled(b)`.

**`runBatch(items, work(item, index, { signal, onProgress, onStep }), { title?, report = true, named = {}, fallback = 'pdf_process_failed', delay? })`**
→ `Promise<{ outputs: OutputFile[], failures: [{ item, error }], cancelled }>`
Runs `work` on each item in turn with the progress dialog: "Working on your PDFs…", "PDF 2 of 5"
and the item's `name`, the bar moving with `onProgress(done, total)` or `onProgress(fraction)`.
`onProgress(done, null)`: how many there are isn't known yet (a Word document's pages): the bar
runs without end for one file, and stays at the file's start for several. `onStep(text | null)`
sets the dialog's third line ("Page 3", "Slide 2 of 6", "Chapter 1 of 9"; not announced), cleared as
the next file starts.
A failure doesn't stop the others; once done they are named in snackbars: an error key in `named`
by its plural with the names (`{ page_numbers_all_skipped: 'batch_nothing_to_number' }`), a
`UserError` with `"{names}: {text}"` (same reason together, `key_many` wording for several), others
together with `batch_failed`. Cancel stops it: `{ outputs: [], failures: [], cancelled: true }`.
With one item it works as the tools do for one file: "Working on your PDF…" and the error's own
message (`fallback` for an error that isn't a UserError).
```js
const { outputs, cancelled } = await runBatch(sources, (src, i, hooks) =>
  compressPdf({ name: src.name, bytes: src.bytes, password: src.password }, { level: choices.choiceOf(src.id), name: nameFor(src) }, hooks));
if (outputs.length) showResult(ctx.root, { files: outputs, zipName: 'Compressed_PDFs' });
```

**`reportBatchFailures(failures, { many, named, fallback })`** — the reporting alone.

**`BatchChoices`** (BatchChoices.kt), immutable: `new BatchChoices(files = [{ id, name, choice }], all = 0)`,
`.choiceOf(id)`, `.nameOf(id)` (null: the tool's own), `.common` (null while they differ),
`.following(ids)`, `.withAll(choice)`, `.withChoice(id, choice)`, `.withName(id, name)`,
`.equals(other)`, `.toJSON()`, `BatchChoices.from(json, all)`.
```js
let choices = new BatchChoices([], 1).following(sources.map((s) => s.id));
choices = choices.withAll(2);       // "Compression for all PDFs"
choices = choices.withChoice(id, 0); // one PDF's own level
```

---

## Errors thrown

| key | English | by |
|---|---|---|
| `pdf_import_failed` | Couldn't open that PDF. It may be damaged or unsupported. | `openPdf` |
| `pdf_certificate_unsupported` | This PDF is locked with a certificate (digital ID). Usugami can only open PDFs locked with a password. | `openPdf` |
| `web_share_failed` | Couldn't share from this browser. Save the file instead. | `share` |
| `zip_failed` | Couldn't make the ZIP file. Check that there is enough free storage. | `zipFiles`, `zipFilesAsync` |

Also `PasswordError` (`openPdf` with `ask: false`) and `CancelledError` (aborted signals).

## Strings

`locales/en/kit.js` defines: `web_option_value`, `file_name`, `pdf_page_number`, `move_page_earlier`,
`move_page_later`, `compressed_from`, `original_kept`, `web_drop_hint`, `web_files_unreadable`,
`web_page_moved`, `web_reorder_hint`, `web_file_name_for`, `web_open_blocked`, `web_share_failed`,
`web_zip_download`, `web_zip_ready`, `web_print_preparing`, `web_sheet_close`. Don't redefine them in a tool's namespace. The kit also uses these from
`common.js`: back, cancel, cancelling, ok, open, open_file, share, share_file, share_all, save,
save_file, remove_file, add_pdfs, web_more_options, share_unsupported, pdf_import_failed(_many),
pdf_certificate_unsupported(_many), pdf_password_title, pdf_password_body, pdf_password_hint,
pdf_unlock, pdf_wrong_password, pdf_password_removed, pdf_working(_many), batch_progress,
batch_failed, progress_files, page_count, pdf_process_failed, file_problem, result_*,
save_to_downloads, save_as, save_all_to_folder, zip_*, back_to_editing, start_over*,
not_saved_note, msg_saved*, pdf_saved_downloads, msg_save_failed, print, print_file,
web_print_failed (as tWeb('print_failed')), progress_pages, web_result_text_title, copy, copy_text, show_more,
show_less, result_text_more, msg_text_copied, msg_text_too_long, msg_copy_failed.

## Styles worth knowing (components.css)

- **Tokens.** The kit (components.css and mark.css) draws with the `--u-*` tokens of `tokens.css`
  only (colours, type, radii, spaces, motions, the three shadows); none of its rules uses the older
  names `tokens.css` keeps as aliases.
- **Classes a screen can use** without a builder: `ui-surface` (a sheet; `--lilac`, `--lifted`,
  `--padded`, `--clickable` on a `<button>` or `<a>`), `ui-divided` (hairlines between its
  children from `--ui-divider-inset`, 56 px by default), `ui-divider` (`--inset`), `ui-slices`
  (`--top`), `ui-section-heading`, `ui-note`, `ui-well-note`, `ui-fade-edges` (with `fadeEdges`),
  and the paper parts below.
- **Paper and its ornaments** (Sheet.kt, Stack.kt; the only ornaments are the fanned stack and the
  seal, each in its one place):
  - `ui-paper` — real paper: white (`--u-page`) in both themes, its 1 px `--u-page-edge` just
    outside (an edge, not a shadow), 2 px corners, `--u-paper-ink` for anything drawn on it. A
    page fading in over it (`.ui-fade-in`) takes 150 ms.
  - `ui-blank` — the dashed blank sheet: no fill, a 1.5 px dashed `--u-hairline-strong` outline
    (6 px dashes, 4 px gaps, drawn as a mask, as a CSS border can't set dashes) inside 16 px
    corners. On a `<button>` ("Add more", opening the add menu: `aria-haspopup="menu"`) it is
    pressable (the tint inside its corners, the ring 2 px in; off at half strength); hold a 32 px
    glyph (`icon('add', { size: 32 })`, drawn in primary) and a `.ui-blank-label` (labelLarge, 8 px
    under it). `ui-blank--picture`: the 88 x 112 picture of an empty state. The screen sets its
    size (the "Add more" cell: a tile's width, `aspect-ratio: 0.85`).
  - `ui-stack` — the fanned stack under a sheet (the Scan block, the result's first file): on a
    block wrapping the sheet (its width must not come from what it holds), `data-sheets` 1 or 2
    (2 when not given; `stackCount(pages)`). Each under-sheet is a copy of the box behind it (fan1,
    the farther fan2 under it, a hairline edge), turned about the bottom-start corner (clockwise
    about the bottom-end corner right to left) so its far top corner rises 8 and 16 px
    (`--ui-stack-rise-1`, `--ui-stack-rise-2`; corners `--ui-stack-radius`, 16 px), worked out from
    the element's width (it is its own query container, so it isolates its stacking). Leave 18 px
    free above it, with nothing in between that clips. Under a file thumbnail (`.ui-file-thumb`
    with `data-sheets`, 44 x 58) the rises are 4.5 and 9 px and the corners 2 px; the card holding
    it isolates its stacking.
  - `ui-seal` — see `seal()`.
  - `ui-page-number` — see `pageNumberBadge()`.
  - `ui-swatches` / `ui-swatch` — colour swatches: a `role=radiogroup` of `role=radio` buttons
    (`aria-checked`), each named by its colour, holding a `.ui-swatch-disc` with a 24 px check icon;
    the colour is `--ui-swatch` on the button, the tick's `--ui-swatch-ink` (black on light colours
    such as yellow and white; white without it). 52 px boxes 4 px apart, wrapped rows touching; the
    chosen ring 2 px of primary along the box's edge (over 150 ms), the swatch's own 1 px edge
    (`outlineVariant`, `hairlineStrong` in the dark) round the 38 px disc; the tick fades and grows
    from 0.6 over 150 ms; pressed, a press-tint disc; the focus ring just inside the chosen ring.
    `ui-swatch--small`: 48 px boxes, 34 px discs (Annotate).
  - `ui-page-pill` — the reader's page pill ("3 of 12"): a `<button>` named "Page 3 of 12" with its
    words `aria-hidden`, in `--u-pill` (solid), with a 1 px `--u-pill-edge` (dark only),
    labelLarge tabular in `--u-on-pill`, 36 px tall; pressed as a button (0.97, onPill at 10 %),
    its ring 1 px outside. The reader places it (centred, 12 px above the bottom safe area).
  Pressable parts drawn here (`.ui-page`, `.ui-empty.is-clickable`, `button.ui-blank`,
  `.ui-swatch`, `.ui-page-pill`) are in ui.js's press list, so Enter and Space press them as a
  pointer does; their `:active` rules are only a fallback.
- **Pressables.** An element with a kit class of the press list (`.ui-btn`, `.ui-icon-btn`,
  `.ui-tool-btn`, `.ui-chip`, `.ui-segment`, `.ui-menu-item`, `.ui-card-main`, `.ui-list-main`,
  `.ui-surface--clickable`, `.ui-switch-row`, `.ui-check-row`, `.ui-radio-row`, `.ui-page`,
  `.ui-swatch`, `button.ui-blank`, `.ui-empty.is-clickable`, `.ui-page-pill`) gets the press
  feedback; a row draws its tint and focus ring on `::after`, which leaves `::before` free for a
  divider.
- **Focus clear of the bars.** `<html>` has scroll padding while a top bar or an action bar is on
  the page, and what is focused from the keyboard and still lies under one of them (Firefox leaves
  a control partly in that padding where it is) is scrolled clear, its ring included.
- **Thumbnails on white** in both themes, as the app's PdfThumbnail: `.ui-paper`,
  `.ui-page-picture`, `.ui-file-thumb` and the watermark card's page use `--u-page`. A tool's own
  page boxes (strips, previews) should be `.ui-paper` too.
- **Windows contrast themes** (`forced-colors: active`): buttons, chips, the segmented track,
  sheets, cards, wells, file cards, result sheets, page tiles, the page-number badge and the page
  pill get real borders in the system colours, the dashed blank sheet and the empty state a dashed
  one, real paper an outline; hairlines and dividers are drawn in `CanvasText`; the segmented thumb
  gives way to the chosen segment drawn in `Highlight`, as are a chosen chip, a toggled icon or
  tool button, a chosen page's edge, a switch on, a check box checked, a radio chosen, the
  slider's fill, the seal (its tick in `HighlightText`) and a chosen swatch's ring (a swatch keeps
  its colour); under-sheets are `Canvas` with a `CanvasText` edge.
- **Reduced motion** (`prefers-reduced-motion: reduce`): every duration is 0 (the `--u-dur-*`
  tokens and the kit's `--ui-dur-*`), what runs without end stands still, whole, and the result's
  arrival doesn't play.
- `--ui-bar-behind` (what shows beside the action bar's round corners), `--ui-tile-h` (set by the
  page grid). `--ui-column` is no longer read: the action bar's content is centred, 480 px at most.
