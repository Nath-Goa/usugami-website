# Fill PDF form

`#/tool/fill-form` uses `tools/fill-form/index.js` and the single-PDF screen in
`tools/split/frame.js`. The engine in `js/engine/fill-form.js` shares the field tree,
appearance streams and page order with [Flatten PDF](flatten.md), and works on the
dictionaries of the form, not through pdf-lib's form API. Annotate places text on the
page. This tool changes the values in the form and keeps the fields editable.

`js/engine/form/` holds what needs neither pdf-lib nor the DOM, as the app's `core/form`
does: entries and answers (`answers.js`), buttons (`button-group.js`), choices
(`choice-list.js`), rows of a list box (`list-layout.js`), which fields can be filled
(`field-rules.js`), borders and turns (`widget-look.js`) and labels (`labels.js`).

## Read a form

`await formDetails({ name, bytes, password }, { signal })` returns
`{ fields, xfa, signed, leftOut }`. XFA, including a hybrid file, gives no fields and
`leftOut` 0. `leftOut` counts the fields the pages show that can't be filled in: one for
each such field, and one for each named group of widgets that belongs to no field.

A field:

| Property | What it is |
| --- | --- |
| `id` | its position in the field tree; neither a label nor a partial name is unique |
| `label` | `/TU`, else `/T`, cleaned, at most 200 characters; may be empty |
| `boxes` | `{ page, left, top, right, bottom, hasAppearance }`, fractions of the turned, cropped page from its top left; a button's box also has `option`, the option it ticks |
| `kind` | `'text'`, `'check'`, `'radio'`, `'drop-down'` or `'list'` |
| `original` | the answer the PDF holds: `{ words }` or `{ picked: [option indexes] }` |
| `options` | `[{ label, text }]`, for every kind but `'text'`; `text` is what picking it shows or writes |
| `many` | several options can be picked |
| `words` | typed text is taken as well as a pick (an editable drop-down) |
| `optional` | it can be left with no answer |
| `multiline`, `limit` | text fields only; `limit` is in code points, 2147483647 without `/MaxLen` |

A field is an entry of `engine/form/answers.js` as it stands: `typedAnswer(field, text)`,
`tapped(field, current, option)`, `accepts`, `sameAnswer` and `shownAnswer` take it.
`formText(field, text)` normalises line breaks and cuts a text at the limit.

Offered: text fields, check boxes, radio buttons, drop-downs and list boxes. Left out:
read-only, password and file selection fields, push buttons, signatures, a field with no
widget that can be tapped (hidden, invisible, no view, outside the crop box, or read-only
itself), a choice with nothing to choose, and a choice past the 100,000 options a form is
read for, counted in field order.

## Save a copy

`await fillForm(input, { changes, name }, { signal, onProgress })` takes the **same
input** and a `Map` of field ids to answers. `name` is the optional output base name
(`defaultFilledName(name)` suggests one ending in `_filled`). The result has `name`,
`bytes`, `pageCount` and `type`. An answer equal to the field's `original` changes
nothing. As in Document info, saving removes the password and may invalidate a digital
signature.

- **Buttons**: `/V`, and every widget's `/AS`. The PDF's own marks stay; a widget gets looks
  (the mark, and Off) only where it has none for its on state.
- **Choices**: `/V` and `/I`, which tells apart options that share a value. Typed words
  remove `/I`; no pick removes both. A list box's `/TI` moves so that the first pick shows.
- **Text and drop-downs** are drawn in the form's font, else in one of Usugami's. An
  emptied field keeps its background and border.
- **List boxes** get rows (at most 500), highlights, border and turn, in the form's font,
  else Usugami's; a row no font has is left empty unless it is picked and in sight.
- **NeedAppearances**: the other text fields, drop-downs and list boxes are drawn too, the
  buttons' `/AS` set from their values, and the request switched off.

`fillForm` throws `UserError` with `form_xfa`; `form_none` (no field, or no changes);
`pdf_process_failed` (an id for no field offered, an answer the field doesn't accept, or a
PDF that can't be worked on); `watermark_no_font`; `web_fonts_unavailable` (one of
Usugami's fonts couldn't be loaded). It also throws `PasswordError` and `CancelledError`.

## The screen

`tools/fill-form/index.js` shows the page with a button over each widget, over the widget's
rectangle and no more, and under it a list of the page's fields, both ordered down the page and
then from its left. `tools/fill-form/dialogs.js` holds the boxes a field opens, made of the kit's
`alertDialog`, `radioRows`, `checkboxRow` and `textField`.

- A check box or radio button on the page picks that button (`tapped`); a text field, drop-down or
  list box opens its box. A changed field turns white: a tick or a dot on the chosen button, the
  words or the picked names for the rest.
- A lone button that can be turned off is a toggle row in the list. Every other field is a row
  with its name and answer that opens its box.
- One pick: a tap (or Space or Enter) applies it, and the only button is Cancel. "No answer" comes
  first where the field is `optional`, unless a list's blank option already says it.
- Several picks: check box rows, OK and Cancel; the list's row says how many are picked.
- An editable drop-down has a text field above its options and OK. OK on unchanged text keeps the
  pick, which may be the second option of one name.
- The rows of a long list are all laid out. `content-visibility: auto` is not used on them:
  Chromium's first Tab among thousands of such rows unlocks them one by one and freezes the page.
- `form_left_out` says `leftOut`, under the hint, or under `form_none` when nothing can be filled.

The page and its labelled list share one draft in memory. Replacing the document or
leaving the editor discards it after the usual unsaved-changes question. Recent files
keeps the saved PDF like other results. See `tests/fill-form.test.mjs` for round trips,
rendering after Flatten, damaged PDFs and editing by keyboard.
