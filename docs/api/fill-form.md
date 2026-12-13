# Fill PDF form

`#/tool/fill-form` uses `tools/fill-form/index.js` and the single-PDF screen in
`tools/split/frame.js`. The engine in `js/engine/fill-form.js` shares the field tree,
appearance streams and page order with [Flatten PDF](flatten.md). Annotate places text
on the page. This tool changes the values in the form and keeps the fields editable.

## Read a form

`await formDetails({ name, bytes, password }, { signal })` returns
`{ fields, signed, xfa }`. Pass the original PDF bytes and, when needed, its password.
XFA, including a hybrid file, returns no editable fields. The screen explains XFA and
distinguishes it from a page meant for printing. A signature gets the same warning as
Document info.

- A field has `id` (its position in the field tree), `label`, `original` and `boxes`.
  The caller supplies a translated fallback for an empty label. Neither a label nor a
  partial name uniquely identifies a field.
- Each box holds `page` (zero based), `left`, `top`, `right` and `bottom`. These are
  fractions of the rotated, cropped page from its top left. Page annotations locate
  the widgets even when a widget omits its page reference. When `hasAppearance` is false,
  the editor shows the existing value over the blank field.
- Text fields also have `multiline` and `limit` (a positive character count or `null`).
  `formText(field, text)` normalises line breaks and enforces the limit in code points.
  A check box has `on`, the name of its checked appearance. An empty string means off.
- The editor skips read-only, hidden, password and file selection fields. Choice lists,
  radio buttons, signatures and other unsupported fields stay in the form.

## Save a copy

`await fillForm(input, { changes, name }, { signal, onProgress })` takes the **same
input** and a `Map` of field IDs to strings. `name` is the optional output base name.
`defaultFilledName(name)` suggests one ending in `_filled`. The engine rechecks the
edits against the form, updates each field value and draws every widget, including
copies on other pages. It keeps custom check marks, supplies missing states, and uses
the text engine for answers the field font cannot show. Progress counts edited fields.
The result has `name`, `bytes`, `pageCount` and `type`. As in Document info, saving
removes the password and may invalidate a digital signature.

The page and its labelled list share one draft in memory. Replacing the document or
leaving the editor discards it after the usual unsaved-changes question. Recent files
keeps the saved PDF like other results. See `tests/fill-form.test.mjs` for round trips,
rendering after Flatten, changing PDFs and editing by keyboard.
