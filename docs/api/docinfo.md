# Document info engine (`site/app/js/engine/docinfo.js`)

A port of the app's Document info: `core/DocumentInfo.kt` (`InfoText`, `PdfDates`, `XmpPacket`),
`core/XmlTree.kt`, `data/DocumentInfo.kt` (reading and saving), the signature check of
`data/PageMark.kt` (`signatures`, `fits`), the form's rules of `ui/DocumentInfoState.kt` and
`infoTyped` and "Made with" of `ui/DocumentInfoOptions.kt`, and, as of the app's `afdc6bf4`, the other
names a field goes by in XMP (`XmpPacket.ALIASES`). No UI and no strings of its own: the Document
info screen (`docs/api/document-info-ui.md`) owns the strings listed below. Tests:
`tests/docinfo.test.mjs`.

What it does to a PDF, as the app does:

- **Reading**: each of the title, author, subject, keywords, creator, producer and the two dates is
  the trailer's `/Info` entry when it has one (an empty one counts as none), else the catalog's XMP
  packet's (`dc:title`, `dc:creator`, `dc:description`, `pdf:Keywords` else `dc:subject`,
  `xmp:CreatorTool`, `pdf:Producer`, `xmp:CreateDate`, `xmp:ModifyDate`; where a field's standard
  property says nothing, the first of the other names it goes by that does: `pdf:Title`, `xmp:Title`,
  `photoshop:Title`; `pdf:Author`, `xmp:Author`, `xmp:Authors`, `photoshop:Author`, `tiff:Artist`;
  `pdf:Subject`, `xmp:Description`, `photoshop:Caption`, `tiff:ImageDescription`; `xmp:Keywords`,
  `photoshop:Keywords`, as the app's `XmpPacket.ALIASES`). The packet is read only
  when `/Info` lacks something; one that can't be read counts as none.
- Text is **cleaned** (`cleanInfoText`): language escapes (`ESC en ESC`, also inside UTF-16) and
  U+0000 dropped, every run of line breaks, tabs and other control characters one space, trimmed.
  Strings with a byte order mark (UTF-16BE, UTF-16LE, PDF 2.0's UTF-8) are read by it, the others as
  PDFDocEncoding exactly as PDFBox reads it; a name as UTF-8, else Windows-1252. A literal string's
  escapes are read as PDFBox's parser reads them (not as pdf-lib does): a backslash at the end of a
  line skips every line break after it, so `(a\` CR LF `b)` is `ab`.
- Where Java decodes these differently on a phone and on a computer, the phone's way is followed,
  since the app runs on Android, whose charsets are ICU's (checked on an Android 12 emulator): in
  UTF-16 a lone high surrogate is one U+FFFD and the character after it is kept; malformed UTF-8 is
  a U+FFFD per bad byte, as browsers decode it; Windows-1252's 0x81, 0x8D, 0x8F, 0x90 and 0x9D are
  the control characters of the same number (so a space, once cleaned). Java on a computer (where
  PDFBox is usually tried out) gives U+FFFD and drops the character after the lone surrogate.
- A field shows at most **2000 characters** (UTF-16 code units, never half an emoji); `cut` names
  the fields that were longer. App names are cut to 200, a date that isn't one to 100.
- **Dates**: `D:YYYYMMDDHHmmSSOHH'mm'` (every part after the year optional, `D:` optional, `Z`,
  `Z00'00'` or an offset with or without apostrophes) and XMP's ISO 8601. A date that names no real
  moment (month 13, February 30, hour 24, an offset past 18 hours, year 0) or has anything after it
  is not read as a date: `millis` is null and the screen shows `raw`.
- **Saving changes only the fields asked for**, in `/Info` and in the XMP packet alike: a text sets
  a field, `""` removes it. In XMP each field's properties go from every description (as elements
  or attributes, under every name the field goes by, the standard property's and its aliases', so
  that a text changed or emptied stays nowhere in the packet under another name: Acrobat 5's
  `pdf:Author` and `xap:Author` beside `dc:creator`, image tools' `photoshop:Caption`) and come back
  in one new `rdf:Description` at the end (keywords twice: `pdf:Keywords`
  as typed and a `dc:subject` bag of them); everything else in the packet is written back as it was
  read, in UTF-8, not compressed. A PDF without XMP gets none; a packet that can't be read is
  dropped (`droppedXmp`, so the screen says `docinfo_xmp_dropped`). Nothing else changes: not the
  producer, the creator, the dates, the PDF version or the trailer's `/ID` (a PDF without a usable
  `/ID`, two strings, gets a random one).
- **Remove all info** takes out `/Info`, the catalog's `/SpiderInfo`, and wherever they are in the
  PDF (pages, pictures, forms, layers…) every XMP `/Metadata` stream, `/PieceInfo` and
  `/CreatorInfo`, and the `/LastModified` of pages and form XObjects; the `/ID` becomes a random
  one (16 bytes, twice). The texts given that aren't empty are then the PDF's only info. Pages,
  links, bookmarks, comments, form fields and signature fields stay.
- **The XMP reader is Usugami's own, strict one** (`XmlTree.kt`): no DOCTYPE or entity declaration,
  only XML's five entities and character references, prefixes declared, at most 64 deep and 200,000
  nodes, UTF-8 or UTF-16 that decodes cleanly, at most 2 MB. A compressed packet is decoded filter by
  filter, as the app does (Flate, LZW, ASCII85, ASCIIHex, RunLength, an Identity Crypt filter; PNG
  and TIFF predictors), each stopped once past its limit (2 MB for the last, 8 MB before it), so a
  few megabytes that inflate to gigabytes are refused before they fill memory. A filter named twice
  or one for pictures makes the packet unreadable. A Crypt filter is read as PDFBox reads it: its
  `/Name` is looked for in the stream's own dictionary (the parameters the app hands every filter),
  not in `/DecodeParms`; none or `/Identity` copies the data, any other value makes the packet
  unreadable. FlateDecode is read as PDFBox reads it too: the first two bytes are skipped as the
  zlib header, whatever they are, so deflate data stored without a header can't be read (and is
  dropped on saving, `droppedXmp`).
- **Passwords**: a PDF that needs one is opened with it (`PasswordError` otherwise); one only an
  owner password restricts opens without asking, also when `''` is given (the app's default
  password). The PDF made has no password (`passwordRemoved` when one was given). Three things
  pdf-lib gets wrong in a PDF it decrypts (`context.isDecrypted`) are mended first:
  - **literal strings it decrypted** keep their decrypted bytes as they are, where pdf-lib keeps
    every other literal string as the text written between its parentheses: read back, a backslash
    among the bytes would count as an escape (a CJK character such as 山, `5C 71` in UTF-16, would
    lose half), and written out, a parenthesis or backslash among them would break the string and
    what follows it. Each is written as a literal string's text of the same bytes (those in object
    streams, which pdf-lib reads as written, are left as they are);
  - the trailer's `/Info` and `/ID`, lost when the trailer is a cross-reference stream, and
  - XMP streams the file leaves unencrypted (`EncryptMetadata false`, or a packet that starts
    `<?xpacket ` in the clear), which PDFBox leaves alone and pdf-lib would turn into noise; these
    two from the file's own bytes read again without decrypting, only when there is something to
    mend.
- **Signed**: `signed` is true when a signature field's value or one of the catalog's `/Perms` has a
  `/ByteRange` that still fits the file (from its start to an end of file mark, but the
  `/Contents` string). Saving makes a new PDF, in which the signature no longer holds.
- **The page tree** is read as viewers read it (`engine/flatten/pages.js`' `viewerPages`, as the
  app mends it when a PDF is picked); the PDF made has the mended tree. A PDF with no page is
  refused as damaged.
- **Usugami's mark** is left on when reading, and taken off the PDF made (the result screen puts on
  the mark the setting asks for), as with every tool.
- **Saved without object streams**, as PDFBox saves: the PDF keeps its version (a PDF 1.4 stays
  1.4), and a PDF/A-1 file, whose XMP and identification Document info keeps, stays without the
  object streams PDF/A-1 forbids. Not with `savePdf`: that names Usugami the producer. pdf-lib's
  `save()` starts by inflating the catalog's whole XMP stream to see whether the PDF is PDF/A-1;
  as a packet kept unchanged may inflate to gigabytes, the catalog's `/Metadata` is taken out while
  `save()` starts and put back before anything is written (a test checks the packet is saved).

## `readDocumentInfo(input, options, hooks)`

```js
import { readDocumentInfo } from '../../engine/docinfo.js';

const info = await readDocumentInfo({ name: 'Report.pdf', bytes, password }, {}, { signal });
// info = {
//   fields: { title: 'Annual report', author: 'Asha Rao', subject: '', keywords: 'finance, report' },
//   cut: [],                                     // fields longer in the PDF than a field shows
//   created: { millis: 1794477612000, raw: "D:20261112153012+05'30'" },   // or null: not set
//   modified: { millis: null, raw: 'yesterday' }, // not a date: show raw
//   creator: 'Microsoft Word', producer: 'macOS Quartz PDFContext',       // or null: not set
//   version: '1.7', sizeBytes: 48213, signed: false, pageCount: 3,
// }
```

- `options.zone`: minutes east of UTC for dates written without an offset; the device's own time
  zone when not given (the app uses the phone's).
- `hooks.signal`: aborting throws `CancelledError`.
- The screen shows dates with `core/i18n.js`' `formatDate(millis, { dateStyle: 'medium', timeStyle:
  'short' })` (the app shows the date and the time, as the phone's 12- or 24-hour setting has it),
  the size with `formatSize`,
  "Made with" with `madeWithApps(creator, producer)` (two names joined by `docinfo_made_with_both`),
  `docinfo_not_set` for a null, and `docinfo_will_be_removed` in place of Created, Changed and Made
  with values once Remove all info is chosen.

## `saveDocumentInfo(input, options, hooks)`

```js
import { saveDocumentInfo, defaultInfoName } from '../../engine/docinfo.js';

const out = await saveDocumentInfo(
  { name: 'Report.pdf', bytes, password },
  { texts: { title: 'Annual report 2026', author: '' }, removeAll: false, name: defaultInfoName(input) },
  { onProgress: (done, total) => bar.set(done / total), signal },
);
// out = { name: 'Report_info.pdf', bytes, type: 'application/pdf', pageCount: 3,
//         droppedXmp: false, passwordRemoved: true }
```

- `options.texts`: `{ title?, author?, subject?, keywords? }` (or a `Map`): a field left out stays as
  it is, `''` empties it. Give the texts as `InfoForm` keeps them (cleaned and cut): the engine
  writes them as given, as the app's does.
- `options.removeAll`: Remove all info first; the texts that aren't empty are then the only info.
- `options.name`: the file's name, made safe with `core/names.js` (`Document_info` when nothing is
  left of it); `defaultInfoName(input)` when not given: `Report.pdf` gives `Report_info`
  (`FileNames.withSuffix(base, "_info", "Usugami")`), a nameless one `Usugami_info`.
- `hooks.onProgress(done, total)`: `(0, 3)` at the start, `(1, 3)` once open, `(2, 3)` once changed,
  `(3, 3)` once saved. `hooks.signal`: aborting throws `CancelledError` (checked between the steps
  and every 1000 objects while Remove all info walks the PDF, letting the page paint every ~25 ms).
- After the result shows: `docinfo_xmp_dropped` when `droppedXmp`; the result screen's
  `pdf_password_removed` when `passwordRemoved`.

Throws:

| Error | When | English text (strings.xml) |
|---|---|---|
| `PasswordError` (`.wrong`) | a password is needed, or the one given is wrong | (the screen asks for it: `core/pdfdoc.js`) |
| `UserError('pdf_import_failed')` | not readable as a PDF, no page in it, or reading its info fails | Couldn't open that PDF. It may be damaged or unsupported. (`common.js`) |
| `UserError('pdf_process_failed')` | saving fails | Couldn't process this PDF. Check the file and free storage. (`common.js`) |
| `CancelledError` | `signal` aborted | (say nothing) |

The app, when the info can't be read, says `pdf_import_failed` and puts the PDF away (or
`open_no_space` when storage ran out, which a browser doesn't report as such).

## `InfoForm`: the form's rules

DocumentInfoState without Android's saved state. The screen keeps one per PDF:

```js
const form = new InfoForm();
form.loaded(await readDocumentInfo(input));   // until then form.changed is false
field.value = form.shown('title');            // what was typed, else the PDF's, '' after Remove all info
field.oninput = () => {
  field.value = infoTyped(field.value);       // line breaks become spaces, cut to 2000
  form.setText('title', field.value);         // kept cleaned and cut, forgotten when it is the PDF's again
  saveButton.disabled = !form.changed;
};
form.removeAll();                             // fields emptied, what was typed kept for Undo
form.undoRemoveAll();                         // the fields as they were just before
form.removingAll;                             // whether Remove all info is chosen
form.hasUnsavedWork;                          // for the router's "leave?" question
await saveDocumentInfo(input, { ...form.change(), name });   // change(): null while nothing differs
```

A value cut because it was too long compares by its cleaned text, so a field typed in and put back
as it showed is no change (which would otherwise cut the value). `docinfo_cut` goes under a field
named in `info.cut`, but not once Remove all info is chosen.

## Pure helpers

| Function | The app's | What it does |
|---|---|---|
| `cleanInfoText(raw)` | `InfoText.clean` | see Reading above |
| `cutInfoText(text, max = 2000)` | `InfoText.cut` | cut without splitting a surrogate pair |
| `infoTyped(typed)` | `infoTyped` | line breaks (runs of CR/LF) one space, then cut |
| `unicodeText(bytes)` | `InfoText.unicode` | a PDF string with a byte order mark as text, else null |
| `infoTextBytes(text)` | `InfoText.bytes` | ASCII as it is, else FE FF + UTF-16BE |
| `keywordList(keywords)` | `InfoText.keywordList` | split at `,` and `;`, trimmed, empty ones and repeats dropped |
| `parsePdfDate(text, zone?)` | `PdfDates.parse` | epoch milliseconds or null |
| `readXmp(packet)` | `XmpPacket.read` | `{ title, author, subject, keywords, creatorTool, producer, created, modified }` or null |
| `xmpWithTexts(packet, texts)` | `XmpPacket.withTexts` | the packet patched, UTF-8, or null when unreadable |
| `madeWithApps(creator, producer)` | `AboutPdf` | the names to show; one when both say the same, ignoring case |
| `defaultInfoName(input)` | `defaultName(DOCUMENT_INFO)` | `Report_info` |

Constants: `INFO_FIELDS` (`['title', 'author', 'subject', 'keywords']`), `MAX_FIELD` (2000),
`MAX_SHOWN_APP` (200), `MAX_SHOWN_RAW_DATE` (100), `XMP_MAX_BYTES` (2 MB).

## Strings the Document info screen uses (from strings.xml)

They are in `locales/en/document-info.js`, but the shared ones marked `common.js`.

| Key | English |
|---|---|
| `tool_document_info` | Document info |
| `tool_document_info_detail` | See, change or remove the title, author and more |
| `search_keywords_document_info` | metadata, properties, details, title, author, subject, keywords, tags, creator, producer, date, privacy, anonymous, clean, remove info, XMP |
| `pdf_document_info_action` | Save PDF |
| `docinfo_reading` | Reading this PDF's info… |
| `docinfo_title` | Title |
| `docinfo_author` | Author |
| `docinfo_subject` | Subject |
| `docinfo_keywords` | Keywords |
| `docinfo_keywords_hint` | Separate keywords with commas. |
| `docinfo_cut` | This is too long to show in full. If you change it, only what you see here is kept. |
| `docinfo_about` | About this PDF |
| `docinfo_created` | Created |
| `docinfo_changed` | Changed |
| `docinfo_made_with` | Made with |
| `docinfo_made_with_both` | `{1} · {2}` (not translated) |
| `docinfo_pages` | Pages |
| `docinfo_version` | PDF version |
| `docinfo_size` | File size |
| `docinfo_not_set` | Not set |
| `docinfo_remove_all` | Remove all info |
| `docinfo_remove_all_hint` | Removes the title, author, subject, keywords, dates and app names, and the hidden info other apps keep in a PDF. Pages, comments, form fields and signatures are kept. |
| `docinfo_will_be_removed` | Will be removed |
| `docinfo_removing` | All info will be removed when you save. You can still type a new title, author, subject or keywords. |
| `docinfo_signed_note` | This PDF is digitally signed. Saving makes a new PDF, and the signature won't be valid in it. Your original file isn't changed. |
| `docinfo_xmp_dropped` | Some extra info in this PDF couldn't be read, so the new PDF doesn't have it. |
| `undo` | Undo (`common.js`) |
| `pdf_import_failed`, `pdf_process_failed`, `pdf_password_removed` | (`common.js`) |

## Where it differs from the app

- **Signed**: checked against the bytes picked. The app checks its imported copy, which it saves
  again when it mends a damaged page tree, after which a signature in it no longer fits; here the
  page tree is mended in memory only, so such a PDF still says it is signed.
- **The size** is the bytes picked; the app's is its copy's, the same unless it mended the page tree.
- **Reading fails** with `pdf_import_failed` in every case; the app says `open_no_space` when the
  phone's storage ran out, which a browser doesn't tell.
- The three pdf-lib mendings for decrypted PDFs (above) do in a browser what PDFBox does by itself.
- **Where pdf-lib's reading of the file can't be undone**, the text may still differ, in files no
  writer makes: a name written with `#23` (an escaped `#`) followed by two hex digits is decoded
  twice by pdf-lib (`/A#2341` reads `AA`, PDFBox `A#41`); where a literal string ends, PDFBox's
  guesses for broken files (a `)` followed by a line break and `/` ends it) aren't made; and in an
  encrypted file whose update stores an object anew that an object stream also holds, its strings
  are taken as the object stream's.
