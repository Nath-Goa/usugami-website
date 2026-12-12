# Redact PDF engine (`site/app/js/engine/redact.js`)

The engine behind Redact PDF, ported from the app's `data/Redaction.kt` (Redactor), `core/Redaction.kt`
(boxes, PageText), `core/Areas.kt`, `data/XObjectCleanup.kt` and the redact parts of
`ui/PdfToolsViewModel.kt`. No UI: the screen (`js/tools/redact/`) is built on it.

- **Find text** boxes a word or phrase on every page: capitals and accents don't matter, every gap
  between words or lines is one space (a phrase is found across a line break), letter-spaced words
  (`J A N E  D O E`) and words broken after a hyphen at a line's end are found, and so is a word of
  the query that isn't letters alone (it has a digit or one of `@ . _ / : = & ? # % + ~`: an email
  address, a web address, an account number) where it runs on over a line's end without a hyphen,
  as a narrow table cell breaks one at any character (a plain word still ends at its line's end:
  "dential end" is two words). Typographic quotes, dashes and ligatures match what a keyboard
  types; Arabic and Hebrew are compared without their vowel marks and points, Arabic without the
  stroke that stretches a word (tatweel), and alef finds alef with a hamza or a madda (the app's
  `PageText.fold` and `find` of 4.1.0). Right-to-left text drawn left to right is read
  in reading order. Chinese, Japanese and Korean are found as they are written (the app's core
  PageText): a word wrapped onto the next line at any character, a name with or without its space,
  writing down the page, full-width letters by plain ones. Text on a line that isn't level (a scan
  lying askew made searchable, a watermark written across the page) is read along its own line,
  and a match on it gets a box for each few of its letters: a box closes once it would grow thicker
  than 1.5 times its tallest letter (the app's `boxesFor`), so the boxes follow the slant rather
  than one upright box blacking out everything around it. It
  reads the glyphs pdf.js draws, page content and annotation appearances (filled-in fields, stamps)
  alike, glyph by glyph, so boxes hug each line of a match. It also finds the query in what
  comments say (their text, author, subject, rich text: `/RC`, whose character references are read
  by number and by all of HTML 4's names, `&eacute;` as `é`, as the app's `Html.fromHtml` reads
  them), where links and buttons lead (a web or email
  address, a file), the scripts they run, the words a button shows only when it is pressed or
  pointed at (`/MK /AC`, `/RC`), the name of the place in another PDF a link jumps to (a `/D` of
  any action but `GoTo`) or the file inside this one it opens, and in form fields that hold it
  where no page shows it: those get a box so their page is redacted (`leaks.js`
  `findInComments`, the app's `Redactor.findInComments` of 4.1.0). A comment gets a box over it, a
  link, a button or a field the smallest box at its corner. A page whose text has the query gets
  one smallest box more for all of these it has, however many: its boxes over the text may be
  taken off again (a name found inside another word, "Lee" in "sleeve"), and the comment by that
  name would stay. A field whose value has the query (`/V`, also kept as a stream, or `/RV`, its
  rich text) and whose look doesn't show it as text (a barcode made from other fields, a password
  shown as dots, a look never drawn again after the value changed) is boxed whole, whether or not
  the page's text has the query; one whose look does show it gets only the box over its text. The
  pages with text it couldn't read come with what it found (`unread`), for the screen to name.
- **Redact** replaces each page with boxes by a picture of itself at 200 dpi (at most 12 million
  pixels), drawn as viewers show it, with the boxes painted solid black. Pages without boxes stay
  exactly as they were, unless they keep, out of sight, part of what a box hides (they draw the same
  content stream, or an image or form a box covers part of, without showing that part): those become
  pictures too, without boxes. So do, as in the app's 4.1.0 (`Redactor.keepingHidden`): a page with
  a copy of a form field that has a value (`/V` or `/RV`) and that a box covers where a page shows
  it, when that copy is hidden (`/F` hidden or no view) or lies outside what its page shows (the
  field would keep its value in the file with nothing to draw a box on; not when a page without
  boxes shows the field, where it is there to box); and a page whose scans share a table of letter
  shapes (`/JBIG2Globals`) with a scan a redacted page can draw, or have a copy of that table (the
  same filter and bytes in an object of its own, as the parts of a split PDF merged again bring),
  found in its resources, all they lead to and its annotations' looks, drawn or only listed: which
  shapes are whose can't be told without reading the scans, and the table stays while one scan
  uses it. A page object the page tree lists twice (two pages on the screen)
  gets the boxes drawn on either. Images, forms, patterns and soft masks only pictured pages drew are
  emptied even where shared resources still list them, also when a page that stays paints with a
  pattern, sets a soft mask, writes in a Type 3 font or shows a comment whose resources are that
  shared list (as LibreOffice writes them): of a page that stays and is read with certainty, only
  what it names and draws counts (cleanup.js `keptUses`, the app's `d8c3e358`). What the pages
  that stay draw through that list (a Type 3 font's glyphs, a pattern's cell) is read once for all
  of them, not again for each page, and the browser gets its turn between pages, so a long
  LibreOffice PDF neither freezes the page nor holds off Cancel. Of the form's own list
  (`/AcroForm /DR`) only what the glyphs of a Type 3 font in it draw counts (cleanup.js
  `formFonts`, the app's `XObjectCleanup.formFonts`): LibreOffice gives a PDF with a form control one
  list for everything, every page's and the form's, and counted whole it kept every picture of the
  PDF. The shadings and the named lists of what marked content says (an entry of `/Properties`
  that isn't a layer: its `/ActualText`, a placed graphic's metadata) in the resources of the pages
  that become pictures, and all they lead to, are emptied too where no page that stays names them
  (`content.js` `listedBy`, the app's `XObjectCleanup.listedBy`): a shading that is a stream becomes
  an empty one, the others empty dictionaries. And fonts forget
  what only those pages showed (see Fonts). Then what else could still hold it goes (see What
  else goes): the document details and the file's /ID, all of the catalog that isn't needed to
  show the pages, bookmarks, tags, attached files, JavaScript, article threads, the redacted pages'
  comments and form fields, named destinations to redacted pages, and what digital signatures say
  of their signers; the names of layers, page labels and places say nothing any more.
  A comment or field that goes is emptied where it is, and a field is found from its widget up
  (not only through `/AcroForm /Fields`), so nothing on a page that stays keeps it in the file: a
  button that resets or hides the fields it lists, a sibling's `/Parent`, a widget on no page.
  What a broken PDF lists among a redacted page's annotations but is neither an annotation (a
  `/Subtype` the PDF format names) nor a form field (no `/Subtype` or `/S`, and one of `/T`, `/TU`,
  `/TM`, `/FT`, `/V`, `/DV`, `/RV`, `/Opt`, `/Parent`: a field above others may have no name of
  its own, only a tooltip, a default value or choices, and is emptied like any other) stays whole,
  such as the page tree, a font or the form, as does the page tree a
  broken widget names as its field, and a field a widget of a page that stays belongs to, also
  where the field doesn't list that widget. So the pages that stay keep their place, text and fields.
- **Save every page as a picture** (`everyPage`, the app's `Redactor.redact(everyPage = true)`):
  every page becomes a picture at the same 200 dpi, the pages without boxes too (without boxes on
  them), so nothing the PDF was made of stays: no font, text, link or form field of a page, no
  shared picture. The fonts the pages showed text with are emptied (see Fonts), also one the form
  still lists in `/AcroForm /DR` for a field no page shows. Off, nothing of this changes.
- **Black out the whole line** is the screen's: it hands `redactPdf` each box along every whole line
  it lies on (`saved` and `wholeLines`, see Box helpers), as the app's view model does just before
  saving (Android 4.2.0). Which way a box goes comes from the lines of text of its page, read once
  a page with Find text's reader (`readPageLines`): across the page (left edge to right) for a box
  on a line across or on no line running down; down it (top edge to bottom) for a box on a line
  that runs down (writing in columns, a page turned on its side), drawn by hand or by Find text;
  both, two boxes, for a box on lines running both ways. Where a page's lines aren't known (a scan
  without text, a page that can't be read, no text under the box) it goes across, or down for Find
  text's box down the page, as 4.1.0 did. Where the lines are known it can hide less than 4.1.0: a
  box drawn over a column gets only its band down, where 4.1.0 stretched it across the page (the
  app's CHANGELOG says so). The limits, as the app's CHANGELOG (4.2.0, Changed) states them:
  - A line runs down only when it is neither across the page nor level, so a narrow letter raised
    off a level line (a note's number) is on its line across, for a box drawn by hand and for one
    Find text makes (4.2.0, Fixed: 4.1.0's Find text boxed such a number as a line down the page).
    On a line that isn't level left to right (a turned page, a column) the web and the app can
    class such a number differently: see Differences from the app.
  - Slanted writing (a watermark) counts as running down when it is steeper than 45 degrees and as
    running across when flatter; its band is upright either way.
  - On a page with text that couldn't be placed or read as letters, every box keeps its band across
    and also gets one down where it lies on a line that runs down.
  - A page with more than 2,048 pieces of lines, some of them running down, gives every box on it
    both bands. A box that only just covers a line running the other way gets both bands too.
  - A band is as thick as its box. The smallest box (Find text's mark at the corner of a comment, a
    link or a field) is never stretched. A box Find text put on a line down the page (`down`) keeps
    its band down wherever it is moved.
  - The screen reads the lines only while the switch is on, only for the pages with a box, once per
    PDF, and forgets them with the PDF; Find text and Redact PDF wait while the lines of a page with
    a box are being read (see redact-ui.md). The boxes kept are as in 4.1.0: no new switch, no new
    string.

Everything runs in the page (main thread), yielding to the browser with core/dom.js's `yieldToUI()`
between pages and inside long encodes, so the screen paints and takes input; files are never
uploaded. pdf.js documents it opens are closed with `loadingTask.destroy()` (pdf.js 6's document has
no `destroy()`), and the pages it draws are cleaned up once drawn (`page.cleanup()`), so their
decoded images don't stay in memory.

**What is read.** As in the app, Find text and the pictures read what the screen's previews show
(PdfToolsEngine.previewView): pdf.js opens a PdfSource's `viewBytes` with its `viewPassword`, the PDF
without its password, Usugami's own mark and a damaged page tree (core/pdfdoc.js). The new PDF is
made from the PDF itself (`bytes`, `password`), read by pdf-lib with the mark taken off in memory
(pdf-common's `loadPdf`) and its page tree mended (cleanup.js `repairPageTree`, as the app's
PdfToolsEngine.inspect does when a PDF is opened). A plain FileItem has no view: it is read as it is,
or, when its page tree has to be mended or it carries the mark, from a copy without them made the
same way. So an old mark is neither found nor kept in the pictures (the result screen puts on the
mark the setting asks for), and a page tree that loops, miscounts, has a page without its type or a
lone page in its place is redacted like any other.

**What else goes** (`redact/leaks.js` `removeLeaks`, with `redact/name-cleanup.js` and
`redact/leftovers.js`: the app's `Redactor.removeLeaks`, `NameCleanup` and `Leftovers` of 4.1.0):

- **The trailer**: no document information at all (no `/Info`: the new PDF is saved without the
  `Producer: Usugami` that pdf-common's `savePdf` writes), and a new, random `/ID` (16 random
  bytes, twice), so the redacted PDF can't be matched to the original by it. pdf-lib keeps no other
  entry of a trailer it reads.
- **The catalog** keeps only what is needed to show the pages (`KEPT_CATALOG_KEYS`): `/Type`,
  `/Version`, `/Extensions`, `/Pages`, `/PageLabels`, `/Names` (with `/Dests` alone), `/Dests`,
  `/ViewerPreferences`, `/PageLayout`, `/PageMode` (not `UseOutlines` nor `UseAttachments`),
  `/OpenAction` (a destination given as an array; an action or a destination by its name goes),
  `/AcroForm`, `/Lang`, `/OutputIntents`, `/OCProperties`, and `/URI` while a web link that stays
  gives only a part of an address (no scheme, as `terms.html`). Everything else goes, an entry an
  app added for itself too: the XMP metadata, bookmarks, tags, articles, attached files and
  scripts, private data, `/DSS` and `/Perms`, and the parts a PDF for printing is made of
  (`/DPartRoot`, one for each person it is sent to, with what is known of each; a page that stays
  loses its `/DPart`). Where another app cut pages out by pointing the catalog at a node further
  down the page tree, what the pages take from above (size, turn, resources) is set on that node,
  and the rest of the old tree goes.
- **Names** (`name-cleanup.js`): every layer is named `Layer 1`, `Layer 2`… in the order the PDF
  lists them, the layers no list has too (found wherever the PDF holds them), and keeps only
  `/Type`, `/Name`, `/Intent` and `/Usage` (of which only when it shows: `/Export`, `/Zoom`,
  `/Print`, `/View`, `/Language`, `/PageElement`); `/OCProperties` keeps `/OCGs`, `/D` and
  `/Configs`, each way of showing them only which are on, off or locked and how they are listed
  (`/BaseState /ON /OFF /Intent /Order /AS /ListMode /RBGroups /Locked`), the headings of their lists
  becoming `Group 1`, `Group 2`…; the layers switch on and off as before. A page label loses its
  prefix (`/P`: "Smith-3" is 3). The named destinations that stay are named `d0000001`,
  `d0000002`… (those of the name tree in its order, with each node's `/Limits` set again, then
  those of the older `/Dests`), and the links and jumps on pages that stay that named them by the
  old names jump by the new ones. A link from another document that jumped to a place by its old
  name opens the PDF at its first page instead.
- **What a page that stays still leads to** (`leftovers.js` `sweep`, once everything else is
  done, through all the catalog still leads to): a link or jump to a redacted page by the name of a
  place there (a name that went), or to a place on such a page (`/XYZ` with a spot, `/FitH` with a
  height), leads to the page itself (`[page /XYZ null null null]`); one by a name no list has
  loses that destination (a PDF another app split kept them, without the list). A destination of
  the name tree or the older list that names a page that isn't one of the PDF's (another app cut it
  out) goes as a redacted page's does, and one that gives its page as a number is read as that
  page; a list with a stray name at its end loses it. A page that isn't one of the PDF's pages, nor
  of the tree that lists them (cut out, or hidden as a template) is emptied where something still
  leads to it. A link's structure destination (`/SD`, to a tag) goes; the article an action opens
  (`/S /Thread`) is emptied with its parts; the film or sound an action plays in a comment that went
  (`/R`, `/AN`, `/TI`, `/TA`), a file kept inside an action that opens or jumps into it (`/EF`,
  `/RF`), the files attached to a picture, a form or a pattern (`/AF`) and those attached to a
  marked part of a page's content (an entry of `/Properties` that is a list of files, a named
  list's `/MCAF`) go.
- **Tags and articles** are emptied where they are (`emptyTags`, `emptyThreads`): every element of
  the tags down its `/K` (only what says it is one, or has a kind and a parent; not the pages,
  pictures and comments they are about), and each article with its title and parts, so that
  whatever else still leads to them (LaTeX writes links to tags; an app's own key) finds nothing.
- **The page tree's resources**: a node of the page tree that no page that stays takes its
  resources from loses its `/Resources` (LibreOffice puts the one list of everything there too).
- **Form fields no page shows** (as the app's `removeLeaks` of 4.1.0): the fields are walked from
  the form's own list (`/AcroForm /Fields`) and from the top field above each widget that list
  doesn't lead to (`fieldRoots`): a PDF whose pages were copied from another often has no list, or
  no form at all, and a field with no place on any page is then reached only from a widget of a
  page that stays, up (`/Parent`) and down again (`/Kids`). Of those, a field with no widget on a
  page that holds what Find text looked for is taken out and emptied, and every other field with no
  widget on a page keeps only its name, its kind and how it is set (`BARE_FIELD_KEYS`: `/Type`,
  `/Subtype`, `/T`, `/FT`, `/Ff`, `/Parent`, `/Kids`, `/DA`, `/Q`, `/MaxLen`, `/Rect`, `/F`),
  losing its value, default value, tooltip, choices and the rest: such a field (a value worked out
  from other fields, a copy for a barcode) may hold what a redacted page showed, and no page shows
  it for a box to be drawn over. Not a field a widget of a page that stays belongs to, nor the
  page tree a broken widget names, nor what is no field (a font or a stream a damaged list names).
  A signature field loses its signature (`/V`, with the signer's name, reason and place) and what
  it locks (`/Lock`, `/SV`) whether the form lists it or it is only a widget of a page that stays.

**Fonts** (`redact/fonts.js`, one call from `redactPdf`; Reorganize PDF, Merge PDF's page mode and
Split PDF call it too, see organize.md; the app does the same in `data/FontCleanup.kt`). A font a
redacted page shared with a page that stays would keep its `/ToUnicode` map, widths and glyphs for
the letters only the redacted page used, and LibreOffice, ReportLab and others number a font's
glyphs as the text first uses them, so that the map reads like the hidden text. Before the pages
become pictures, the fonts they show text with are found (page content, forms, patterns, Type 3
glyph drawings, annotation looks), and the codes the pages that stay show with them:

- a font no page that stays shows text with becomes a bare standard font where it is (its program,
  widths and map go with it);
- a font they do use loses the codes only the pages that go show (with `everyFont`, every code
  the pages that stay don't show): their entries in `/ToUnicode` (only the
  `bfchar` and `bfrange` sections are written again, in one form that depends only on the entries
  that stay, as the app's `FontForgetting.withoutCodes` does since 4.2.0: the entries as they were
  written and in their order, a hundred to a section, with no blank line where a section was emptied,
  so two maps that differ only in the codes that went give the same bytes; a
  map the cut would leave without any entry keeps one, the lowest code dropped given U+FFFD: pdf.js
  takes an empty map for none and reads the codes that stay through the encoding instead, and a
  space would be PDFBox's space) and in
  `/Widths`, or for a composite font with `Identity-H`/`-V` whose descendant font is its own, in
  `/W` (where its glyphs keep the numbers the font has as sold, as Word's do, /W named the letters
  through the font anyone can get) and in a `/CIDToGIDMap` stream, whose entries for those CIDs
  lead to glyph 0 (only with the font's own TrueType program, and where some CID still leads to a
  glyph: pdf.js reads a map that leads none anywhere as no map). Its descriptor (a composite
  font's descendant's) loses `/CharSet` and `/CIDSet`, the lists of every glyph the program has
  by name or by CID, which would still name those dropped; no viewer needs either (the app's
  `forgetCodes`, 4.1.0). In a Type 1
  font the width pdf.js takes for its space stays (the first of codes 32, 0x2212, `1`, `i`, `I`
  whose width isn't 0, `Font._spaceWidth`): where it has no program, or can't read it, pdf.js
  draws a code the encoding gives no glyph name and whose width is 0 that wide. Widths stay
  whole where those left would all be one and
  weren't before (with `/MissingWidth`, or `/DW`, counted): pdf.js then takes the font for a
  fixed-pitch one, and draws one that isn't embedded so, as a part showing only digits would be.
  Their glyph names in `/Encoding /Differences` become `/.notdef` (each code stays listed: pdf.js
  reads a font whose list is empty, and has no `/BaseEncoding`, as one without an encoding), but
  for a font one of the standard 14's names names (or a name PDFBox takes for one, such as
  `Arial`), embedded or not, and a font without a descriptor: PDFBox reads those by the names the
  list gives (whether it is the standard font, else each glyph is stretched to `/Widths`; whether
  it is symbolic), so their list stays whole. And
  their glyphs are blanked where a code leads to its
  glyph beyond doubt: a composite font with `Identity-H`/`-V` and TrueType outlines (`CIDFontType2`,
  `/CIDToGIDMap` `Identity` or a stream; the program's own `cmap` table loses the blanked
  glyphs' characters too), a one-byte TrueType font that is symbolic, has no `/Encoding`
  and whose program has a single (1, 0) `cmap` table (as LibreOffice and ReportLab make them), a
  one-byte TrueType font that names its letters (`/WinAnsiEncoding` or `/MacRomanEncoding`, or a
  dictionary of either with `/Differences`, not symbolic: what Word and cairo write; `namedParts`
  in `named-glyphs.js`, the app's `FontCleanup.namedGlyphs`; the file is fetched only for such a
  font, and a font it can't be fetched for stays whole and is counted), and
  a Type 3 font whose `/Differences` name every code that stays. A font that names its letters is
  found by the name of each code's letter, in the program's Unicode table, else its Mac one: each
  code that stays must be found so, by a name of the Latin sets, or the font is left whole; what stays
  is taken widely (every glyph any table, the glyph names or the code itself gives it), what is
  blanked narrowly (the glyphs the dropped codes' names lead to and no glyph that stays; its
  characters leave the `cmap` too). The TrueType program is written
  again with the same tables, `glyf` and `loca` anew, checksums set; a blanked glyph's numbers go
  from the tables that list some for each glyph (its width and side bearing in `hmtx` and `vmtx`,
  where a glyph that stays past the last full entry doesn't still take that entry's width; its
  widths at set sizes in `hdmx`; its byte in `LTSH`), set to 0 where they stand, and a `post` table
  that names the glyphs is cut to the form that names none (version 3), as the app's
  `FontForgetting.metricsWithout` and `postWithoutNames` (4.1.0) do. Where the fonts are numbered
  again and code 32 stays only for the width of a space (no page that stays shows it, the map gives
  no space), its glyph is emptied too but keeps its advance and its side bearing, and loses its
  character in the program's `cmap` (`blankGlyphs`' `hollow`, the app's `FontForgetting` hollow glyph
  of 4.2.0), so the space is as wide and the glyph tells nothing;
- every other kind keeps its program byte for byte (Type 1, CFF/`FontFile3`, TrueType fonts with a
  Unicode or another encoding than those): only its map, widths and differences are cut. A composite font's
  `/W2` (vertical metrics) is left. Forgetting writes only TrueType programs: the app also blanks
  the outlines of the letters gone in a CFF and a Type 1 program (`CffForgetting`,
  `Type1Forgetting`), which the web doesn't (see Differences); where numbering fonts again
  understands such a font it writes its program anew with only the glyphs that stay.
- the codes that give a font's space are never forgotten, even where only the pages that go show
  one: viewers and text extraction size the gaps between words by the space's width. They are the
  codes the map gives a space, those `/Differences` names `space`, and those PDFBox (the app's
  reader) takes the space's width from (code 32 where the map gives none, and its glyph). Code 32
  kept only for PDFBox keeps its width and its glyph, but its letter in the map goes as any
  other's (no reader takes the space from it there): in a subset font, whose codes number the
  letters as the text first uses them, it is often a letter only the pages that go showed. Where
  PDFBox may size a space by the average of the font's widths instead (no width for the space,
  as in a Type 3 font without one or TeX's bitmap fonts), the widths stay whole where cutting
  them would change that average; where the map isn't understood, they stay whole. That average
  is the constant 500 that PDFBox gives a CFF font (a Type 1 font with a `/FontFile3` program) and
  a Type 0 font of `CIDFontType0`, whatever its widths say, so for those the widths are cut
  freely (a `/W` list no longer starts at an unused CID 0): so they are by Reorganize PDF, Merge
  PDF and Split PDF, which share this code and, since 4.2.0, write such a list as the app does.

A page that stays must look and copy out exactly as before, so anything not fully understood leaves
fonts whole: an operator with operands the PDF format doesn't give it (`BX` and `EX`, which mark a
stretch a viewer may not know every operator of and draw nothing, are read, as the app's
FontCleanup reads them since 4.1.0: Acrobat 4 and 5 put shadings in one; Reorganize, Merge and
Split still take them for content they can't read, see Differences), a resource name that leads
nowhere, text shown in a pattern's or soft mask's own drawing without a font set there, a CMap
other than `Identity`, a map with `usecmap`, a range that counts past its last byte or a string of
an odd number of digits (pdf.js drops the last one where the format adds a 0), a descriptor
or program two fonts share, and the font a field, or a comment with `/DA`, is written in on a page
that stays: the one its `/DA` (or its parents', or the form's) names, in the form's `/DR`, a
field's, or the own list of one of its looks, with `/Type /Font` or without (viewers draw a field's
text again with it when a value is typed in or the form has `/NeedAppearances`, and pdf.js and
pdf-lib take the look's; PDFBox and pdf.js need no `/Type`). Only the font `/DA` names, as the
app's FontCleanup since 4.1.0 (`namedFieldFonts`): LibreOffice gives the form, each field and each
look the list of every font of the PDF, and keeping all a list held whole let no font forget
anything. Where `/DA` can't be read, all those lists hold stays whole; Reorganize, Merge and Split
keep all they hold whole as before. While a page that stays has a field, every font of the form's
`/DR` that isn't embedded (no `/FontFile`, `/FontFile2` or `/FontFile3`) stays whole too: Chrome's
viewer (PDFium) writes a letter the field's own font hasn't with any such font that has it. A
page that stays and can't be read keeps whole the fonts it can reach (through its resources and
its annotations, as below); the fonts it can't reach are cut all the same, as the app does since
4.1.0 (before, one such page kept every font of the PDF as it was). The form's
own list (`/AcroForm /DR`) counts only while a page stays: when every page becomes a picture
(`everyPage`, or a box on every page), a font of it the pages showed text with is emptied like any
other (the app's FontCleanup builds that list from the pages that stay). Whether a page
can reach a font is found by following every entry of its resources and its annotations, those
named `/P` and `/Parent` too: in a list of resources they are names a PDF's maker chose (a font
or a picture named `/P`), not links up to a page, and `content.js`'s `collect` follows them there
for the same reason, as it reads each state of an annotation's look by itself. It costs the
reading of each such page's content: about a millisecond a page of text (a 300-page PDF went from
0.4 to 0.65 s for one box). The pages that stay are read only until they have shown every code
the pages that go show; when they have, no font changes. Redact reads them all (`telling`):

**The order of a font's codes** (`fontTells`: the app's `FontCleanup.tells`, `shownFirstThere` and
`mayTellUnseen`, as it counts while numbering fonts again). LibreOffice, cairo and others number a
font's letters in the order the document first shows them (1 for the first letter of page 1, 2 for
the next new one…), and cairo lists the entries of a font's /ToUnicode map, and a TrueType font's
glyphs, in that order. A code a page that stays shows too keeps its number, so a low number on a
later page still says an earlier page showed that letter first. A font counts as telling when a
page that goes was the first to show one of its codes (or what those pages show isn't known), and:
- the codes the pages show count up from 0 or 1 with none left out, 3 or more, in whatever order
  they are shown (cairo writes a group's text after the page's); or
- the codes, each the first time shown, in the pages' order (the pages that go and those that stay
  together), rise all the way when numbered by the code itself, by the place of its entry in the
  /ToUnicode map as written (`mapLetters`, the app's `FontForgetting.letters`), or, in a TrueType
  font that names its letters by its encoding (`namedTrueType`, the app's `FontRenumbering.named`),
  by the glyph it leads to (PDFBox's `codeToGID`: the program's Unicode table, then its (1, 0) table;
  the post table's names aren't read here): over at least 8 of them, or over 3 counting up one by
  one from 0 or 1; or
- it is such a TrueType font whose map lists no code the pages don't show (or what they show isn't
  known), or a Type 1 font naming its encoding whose map is out of the order of its codes
  (`mayTellUnseen`: cairo's map, listing a group's letters after the page's, which the reading meets
  where the group is drawn).

A font that can't be read for that counts by `tellsOrder` alone (the codes rising, a code a page that
goes showed first kept). These are found while the fonts are as they were, before anything is cut.
Redact then numbers again those it understands beyond doubt (see the next paragraph), and counts
the others (`fontsTelling`), for the screen to say `redact_font_order` once the PDF is made: as
the app counts them (its `FontCleanup.forget` of Android 4.2.0), the fonts still telling once it
has numbered what it could, that is a Type 1, CFF or Type 3 font of a shape the next paragraph
doesn't list, and a font of a known shape that met one of the refusals below. A page that
stays and can't be read counts as showing every code of the fonts it can reach, once all are read;
what was read of them still counts, as in the app. Three more counts, which a font numbered again
can still earn (the app's, each pinned by a test of tests/redact-renumber.test.mjs):
- a code a page that stays shows that a page that goes showed first, where what the page that stays
  copies out may be what only the page that goes typed (`unspoken`, the app's `FontCleanup.unspoken`):
  the code is shown only inside an `/ActualText` span, a form or an annotation's look (the reading
  tells a code a page shows bare, outside a marked-content span with `/ActualText`, from one it
  doesn't: `Reading.bare`, for a name in a `BDC` that leads to no `/Properties` counts as a span),
  or it is shown bare and its `/ToUnicode` entry is a group of letters (`isGroup`: more than one
  character, one of them not ASCII, a variation selector or a joiner not counted), which is the
  text the page that went typed for the glyph. An entry of ASCII letters alone (`ffi`) is what any
  page would have typed, and is not counted;
- a TrueType font whose box, its descriptor's `/FontBBox` and the program's `head`, is the box of a
  letter only a redacted page showed (renumber.js's `Boxes`, the app's `FontRenumbering.Boxes`):
  some writers (cairo, with LibreOffice 24.2's PDFs) put the box of every letter of the document
  into every subset, and numbering again leaves a box as it is. Fonts that share one `/FontBBox`
  are judged together (an edge that a glyph of one reached and no glyph of any reaches now says
  something; one that can't be read makes the others say it), as are those whose box can't be
  found out. A font of any other program has no such rule. This refuses some fonts Android 4.1.0
  numbered again, as the app does: each is counted and left (its program is cut all the same, as
  forgetting alone cuts it; a font that names its letters is cut before the box is looked at again,
  as the app's is, which is how its box is found out);
- the fonts of a face LibreOffice wrote as several subsets, beginning a new one at every 255
  letters of the document by first use, where a page that goes may have shaped the split
  (`splitFonts`, the app's `FontCleanup.splitFonts`): each subset a page that stays shows is
  counted when two or more are, as nothing here can move a letter from one subset to the next. Only
  where every subset but the last holds exactly 255 codes, in the order they were first shown;
  cairo's way of splitting, a Type 0 family, and a PDF Redact PDF saved before are not counted.

All three are found while reading, with no module loaded: they are counted when `renumber.js`
doesn't load, too.

**Numbering fonts again** (`redact/renumber.js`, the app's `data/FontRenumbering.kt` of Android 4.2.0
(that of 4.1.0 and the kinds 4.2.0 added), ported whole, with `reordering.js` for the app's
`core/FontReordering.kt`, `cff-reordering.js` for `core/CffReordering.kt` and `type1-reordering.js`
for `core/Type1Reordering.kt` (each with the reader of CFF or Type 1 programs it stands on, from
`CffForgetting` and `Type1Forgetting`), `tokens.js` for `core/ContentTokens.kt`, `sha256.js` for
Java's SHA-256, and `kinds.js`, the kinds' shapes alone; Redact only: `redactPdf` hands `forgetFonts`
what loads the module (`renumber`, a dynamic import), and `fonts.js` imports only `kinds.js`, so
Reorganize, Merge and Split, which never number fonts again, load none of them, nor does Redact for a
PDF whose pages that become pictures show no font of a kind of `kinds.js`; as in the app, only with
`telling`, without `everyFont` and without a shared `cache`). Once the fonts have forgotten, a font a
page that stays shares with one that goes is written again: its codes, its glyphs in the program,
its widths, its `/ToUnicode` map and everything ordered by them, in an order that depends only on
the letters left, and the strings the pages that stay show with it (in their content, forms and
annotation looks) are written again to match, so they look and copy out as before with other bytes.
The kinds are the rows of `kinds.js`'s `SHAPES` (what each is, which fonts are watched, which wanted,
which module holds its own steps), joined in `renumber.js` with their ways of being written again
(`WAYS`) into `KINDS`; one `prepare` serves the TrueType kinds, a kind of its own module brings its
`prepare` and `verified`, and a further kind is a row more in `SHAPES` and its ways in `WAYS`:
- `SIMPLE`, LibreOffice's TrueType subsets (one byte a code, no `/Encoding`, symbolic, codes from 0),
  numbered again when a page that goes showed one of its codes first;
- `COMPOSITE`, cairo's (and pdf-lib's) Type0 fonts, Identity-H over a CIDFontType2 font whose codes
  are its glyphs' numbers: codes, `/W`, the map, the glyphs and the strings, where the font tells;
  also cairo's with no space in its `/ToUnicode` (see the pinned code below);
- `NAMED`, cairo's TrueType fonts that name their letters by WinAnsi: the codes are the letters'
  own and stay, as do the pages; the program's glyphs and tables and the map are written again,
  where the font tells (the glyphs a code leads to are found every way a viewer looks, the post
  table's names too);
- `TYPE3`, LibreOffice's font of emoji pictures (a Type 3 font from a bitmap emoji font such as
  Noto Color Emoji: an `/Encoding` of `/Differences` named `gid` and digits, a procedure of pictures a
  glyph; `renumber-type3.js`): its glyphs are named by what they draw (a hash of their pictures,
  `I` and 16 hexadecimal digits), numbered by the codes' order, their procedures renamed to match,
  each kept code's width and procedure the same but for the picture names. cairo's Type 3 fonts,
  colour-layer emoji (Segoe UI Emoji) and any other Type 3 font stay counted;
- `CFF_NAMED` and `CFF_CID`, the two shapes cairo writes of a CFF program (`/FontFile3`): a Type 1
  font with a WinAnsi or MacRoman encoding whose program names its glyphs (the codes stay, the glyphs
  and the names are written again; no page is changed), and a Type 0 font of Identity-H over a
  CIDFontType0C (codes, `/W`, map and glyphs again, the strings too); `renumber-cff.js` with
  `cff-reordering.js`, whose reader refuses every CFF program not written as cairo writes it
  (predefined charsets and encodings, unknown operators, a font dictionary, synthetic fonts, more
  than one font); any other CFF font stays counted;
- `TYPE1_CODED` and `TYPE1_NAMED`, LibreOffice's Type 1 fonts (an OpenType of PostScript outlines
  embedded as Type 1: one byte a code, no `/Encoding`, symbolic; the font number LibreOffice gives
  each, the program's `/UniqueID`, is left out of the new program) and cairo's (a Latin encoding by
  name, whose codes stay); `renumber-type1.js` with `type1-reordering.js`. Real Type 1 fonts (Charter,
  pdfTeX's), a letter with no entry in the map (Thai Loma), `seac`, subroutines beyond LibreOffice's
  five, an `/XUID` and Hebrew subsets whose first 32 letters the pages that stay don't explain
  stay counted.

The app has no sound rule for a glyph that stands for several letters, and nothing here numbers
one again beyond the kinds above: a font where a code is such a glyph and that is no kind above
stays as forgetting leaves it, and is counted.

A font a form only lists (`/AcroForm /DR`, where LibreOffice lists every font of the PDF) is numbered
again where no field may be written in it; the app's `FieldFonts` (`renumber.js`), noted dictionary
by dictionary while the survey reads, says which may: the names the `/DA` strings set with `Tf`,
under whatever list, and `Helv` and `ZaDb`, which a field without a `/DA` is drawn with. When a
`/DA` can't be read (it is no plain text, has a byte of 0 or past 127, a byte order mark among
them, or sets no font), or a field or comment has rich text (`/DS`, `/RV`, `/RC`, the flag in
`/Ff`), XFA or a script (`/JS`), any font of a form's list may be written in, and each is left whole
and counted. A font only listed under another name than those is numbered again. Where a
fixed-pitch composite font's code 32 and the width pdf.js takes for its space would change
(`spaceWidths`), the font is counted.

A cairo font with no space in its map (`unmapped`): PDFBox sizes a space by code 32's width, which
cairo gives to its 32nd letter by first use, so another letter at code 32 may be another width.
Where all the letters are as wide, the plain way is checked and holds. Where the pages that stay
show the font's first 32 letters one after the other, before any page that goes could show it
(`settled` at least 32; fonts.js's `settledCodes`, the app's `FontCleanup.settledCodes`), that
letter keeps its code 32 and the others are numbered around it (the pinned retry, for `SIMPLE`,
`COMPOSITE`, `CFF_CID` and `TYPE1_CODED`: tried after the plain way is refused, and the only way for
a `TYPE1_CODED` font whose last character is 32 or more). Otherwise the font stays and is counted.

All or nothing, font by font: everything is made in memory and checked first, then one synchronous
step puts it in place (each content stream replaced under its reference, each entry set, noted so
that it is undone should anything throw), and the reader's operators of what was replaced are
dropped. The app has PDFBox read each new font code by code; here `fonts.js`'s own readers (widths,
maps, the glyph each code leads to, spaces, fixed pitch) and a glyph outline reader written apart
from `reordering.js` compare the old font with the new one, code by code and point by point for a
TrueType font; `reordering.holds` checks each glyph written by its digest. For a CFF or a Type 1
program there is no such reader (the web has no CFF or Type 1 outline reader, where the app has
PDFBox's): the new program is built from the old glyphs' bytes (every charstring and every
subroutine a kept glyph calls copied byte for byte, unused ones one return byte; Type 1's decrypted
glyphs and subroutines copied, and only LibreOffice's five subroutines 0 to 4 allowed), so a
mistake can only touch the program's structure, never a glyph, and `holds` reads the new program
back with the strict reader and compares header, names, strings, charset, encoding, every
charstring and every subroutine, the dictionaries' other entries, and (Type 1) the three lengths;
the dictionary side is read as for the other kinds (per kept code the width, the letters the map
gives, the glyph the new code leads to, `FirstChar`, `LastChar`, the tags). The tests have pdf.js
draw and copy out each kept page, fontkit read a CFF program, and compare three versions of each
PDF. Each page or form is read again alone and must give the same places of its strings, and
each new content stream must read as the old one but for the strings replaced. Read again, a
content stream is decoded as the app's `decodesCleanly` decodes it (`java.util.zip`'s `Inflater`):
its zlib data and their checksum where they end, so that bytes after them which `/Length` counts
(a line end before `endstream`) are let be, and its bytes must be those first read, by their length
and Adler-32. A font's space, which must stay as wide, is taken as PDFBox's `getSpaceWidth` takes
it: the width its map's space or code 32 is listed with, else the advance of the glyph code 32 leads
to, glyph 0 (`.notdef`) where it leads to none or past the program's glyphs, and only then the mean
width (so a subset without a space, cairo's bold or styled runs, is numbered again as in the app);
pdf.js's takes the first non-zero of code 32, U+2212, `1`, `i`, `I` before and after. Whatever isn't
understood beyond doubt leaves the font exactly as forgetting left it, and it is counted: a string
that isn't sure to be read as these bytes by every viewer, a form drawn with fonts of the same name,
word spacing (`Tw`, `"`), an inline image, a `Q` with nothing saved, something that could show the
font's codes and wasn't read (a page not read to its end, a graphics state's `/Font`, a Type 3
glyph of another font, a pattern or soft mask showing its text), a font a form field may be drawn
with (see above), `/Names /Pages` or `/Templates`, a TrueType program with a table not known
(`GSUB`, …) or tables that share bytes, a descriptor, program or descendant two fonts use, a map
that isn't a plain stream or uses `/UseCMap`, a kept code without letters (but for the kinds that
keep their codes), in a CFF or Type 1 font, a name cairo made up for a font it has no name for (`CairoFont-…`, or in
a CFF font an ascent and descent that are its box's top and bottom: the box can't be written
again without moving what Poppler draws), a box that says too much (see above), and a `/BaseFont` or `/FontName` whose new
name MuPDF would take for a DynaLab font where the old one it replaces wasn't, or the other way
round (`reordering.dynaLab`, MuPDF's `is_dynalab`: the name holds HuaTian or MingLi, or it or its
part after the tag begins DF or DLC; MuPDF then draws a TrueType font through its own hinting, so
the letters would look a little different), which, as new tags never begin DF or DLC
(`reordering.tag` hashes the digest again until it doesn't), refuses a font whose old tag does (the
app's fix after 4.1.0, commit 564b051c).
`tick` is awaited between fonts, codes, pages and streams (and in the plans of a CFF or Type 1
program every 64 glyphs, a tick's cancel passing through the reader's catch-all), never while
anything is put in place, so a cancel leaves the document as it was. Nothing is kept between two
calls. What it costs: nothing for a PDF without such a font (no font of the shapes above among
those the pages that go showed: no file is loaded and the pages are read as before); for one with
such a font, about 0.1 ms a page of text that stays for LibreOffice's font and 0.5 ms
for cairo's composite one (in Chromium on a laptop, Redact PDF whole, page 1 boxed,
the median of five runs, extra over no numbering again, the app's PDFs with their page that stays
written 45 times over, 10, 100 and 300 pages: LibreOffice's letter 6, 15 and 34 ms, a composite
font 11, 52 and 136, a WinAnsi TrueType font that names its letters 14, 2 and 5; at 300 pages
LibreOffice's Type 1 font 208 ms, its emoji 375, cairo's Type 0 CFF font 144, cairo's CFF font named
by its glyphs 10, cairo's two Type 1 fonts 5, a form's listed font 53, cairo's two fonts with no
space in their map 415; a PDF with no such font 0, and it fetches none of these files; the first PDF
that needs a module also fetches and compiles it, 0 to 45 ms from a local server; the page's
timer went at most 67 ms without a turn, as without numbering again, and Chromium reported no long
task). A Type 3 font of 3000 pictures takes about 0.3 s more in Node, most of it packing
the glyph procedures again and hashing the pictures. Most of it is reading the pages that
stay a second time with each string's place, and packing their content streams again, which are
packed at fflate's level 3 (`CONTENT_LEVEL`: a page of text about 6 % larger than at pdf-lib's level
6, in half the time). The survey (`surveyOf`) awaits `tick` every 1000 steps; with that, the longest
stretch of `forgetFonts` between two ticks, on PDFs of 300 pages of each kind, is 6 to 16 ms in Node.
What loads, and when (sizes as in the repository: raw, then gzip -9): at Redact's open, `fonts.js`
(137 KB, 40 KB) and `kinds.js` (12 KB, 4 KB), which count the fonts and tell the kinds apart; for a
PDF with a LibreOffice TrueType, cairo TrueType or form font, `renumber.js` (86 KB, 26 KB),
`reordering.js` (51 KB, 15 KB), `tokens.js` (13 KB, 4 KB) and `sha256.js` (4 KB, 2 KB); on top of
those, only for a font of the kind: `renumber-cff.js` (14 KB, 4 KB) and `cff-reordering.js` (62 KB, 18
KB), `renumber-type1.js` (13 KB, 4 KB) and `type1-reordering.js` (41 KB, 12 KB), or
`renumber-type3.js` (20 KB, 6 KB); and `named-glyphs.js` (10 KB, 4 KB) for a TrueType font that
names its letters, which `forgetFonts` loads to cut such a font, and `renumber.js` to number it again.
They are loaded the first time a PDF needs them
(`loadRenumbering` in `redact.js`; `loadChunk` in `renumber.js`, once a font of the kind remains
after the survey and the early refusals; both dynamic imports); the service worker doesn't follow
an `import()`, so none is fetched at install, and keeps each as it is first used, as it keeps any
module (and fetches them again for a new version, with what they import), so they work offline
afterwards. Offline before that first use, the import fails, and the fonts of the kind are left as
forgetting alone leaves them and counted (the others are numbered again all the same), so the
screen says `redact_font_order`; the next PDF tries the import again. While a module loads, `tick`
is awaited every twentieth of a second, so a Cancel on a slow or stalled network is heard at once, not
when the import ends.

`await forgetFonts(reader, nodes, going, tick, { everyFont, cache, telling, namedFieldFonts, stretches, renumber })` → the number of fonts
that still tell something of the pages that go with `telling` (Redact; the order of their codes, the
text a code copies out as, the box, a split face, see above; with `renumber`, those still telling
once the others are numbered again, and without it, where it doesn't load, those that tell as
forgetting alone leaves them), else 0: `reader` a `ContentReader`
of the document, `nodes` the page dictionaries, `going` the places in `nodes` of the pages that go
(the redacted pages that become pictures, the pages Reorganize and Merge leave out), `tick` an
async function awaited before each page is read and each font is cut, which throws when the work
is cancelled and lets the screen in now and then (cleanup.js's `ticker(signal)`, which Redact,
Split, Reorganize and Merge pass): a 2000-page PDF whose page left out has a letter no other page
has kept the screen still for 0.3 s (Reorganize) to 0.6 s (Merge), and Cancel unheard, before it
did. Call it while those pages still have their content, resources and
annotations. It changes only the fonts' dictionaries, putting new streams, arrays and dictionaries
in them: no stream's data is written into (numbering again, a content stream written again is a
new stream put under the old one's reference). With `everyFont`, every font the pages that stay can
reach counts as if a page that went had shown each of its codes, so they keep only what those
pages show: for a part of a split, whose fonts came whole and none of whose pages goes. `cache`
(a `FontCache`) is shared by the parts of one split (see organize.md). Redact passes
`namedFieldFonts` (of the lists a field is written with, only the font its `/DA` names stays whole,
and the form's fonts that aren't embedded), `stretches` (`BX` and `EX` are read) and `renumber` (the
module `renumber.js`, or an async function that loads it, called only when a font the pages that go
show has a shape of `kinds.js`, with `tick` awaited every twentieth of a second while it loads; should
it throw, the fonts are left and counted as without `renumber`; see Numbering fonts again). With
it, `forgetFonts` also hands `renumber` the boxes of the fonts before they forget (`new Boxes`) and
after (`leaking()`), and for each font which of its codes the pages that stay show, those the pages
that go show, whether a page that goes showed one first and whether the font tells, and how many
of its first codes the pages that stay settle (`wanted` of `renumber(...)`). Where the boxes can't
be made or read, every font whose program is TrueType is taken as one whose box says too much.

## Boxes and coordinates

A **box** is `{ page, left, top, right, bottom }`: fractions (0–1) of the page **as shown** (its crop
box turned by its /Rotate), measured from its top-left corner, as on a screen. This is the app's
`RedactBox`; draw a box over a preview at `left × previewWidth`, `top × previewHeight`. A box Find
text put over a line that runs down the page as shown (writing in columns, or a page turned on its
side) also has `down: true` (the app's `RedactBox.down`): along its whole line it goes from the top
edge to the bottom one wherever it is moved (`wholeLines`). `moved`, `resized`, `withCorner`, `clamp`
and `pack` keep it; a box that isn't one has no `down` at all. A box drawn by hand gets no `down`:
which way its lines run is found from its page's lines each time (`PageLines`), so the boxes kept
and packed are as in 4.1.0.

A **PageLines** (the app's core `PageLines`) is what Black out the whole line knows of one page:
the pieces of its lines (fractions of the page as shown, no margin) and whether each runs down
the page. It is made once a page (`PageLines.of`, by `readPageLines`) and asked each time a box is
drawn, saved or moved (`under(box)`: `ACROSS`, `DOWN`, both or 0). A page where nothing runs down
keeps no pieces (`PageLines.PLAIN`, or with `ACROSS` always set where some of its text couldn't be
read); a page with more than `MAX_PIECES` (2048) pieces, some running down, keeps none and counts
every box as lying on both kinds. A line runs down the page when its glyphs are neither across
it nor level (`runsDown`: a raised note number on a level line, whose advance may look steep,
has a level baseline and is on its line across; for one on a line that isn't level left to right
see Differences from the app).

A **rect** is `{ x, y, width, height }` in the page's own, unturned coordinates (PDF user space,
points, y up; `(x, y)` is the lower-left corner).

A **frame** is `{ left, bottom, width, height, rotation, shownWidth, shownHeight }`: the page's crop
box (cut to its media box) and turn, as pdf.js reads them. `boxToRect` and `rectToBox` turn one into
the other with it.

## Engine functions

### `findText(input, query, hooks?) → Promise<Found[]>`

- `input`: `{ name?, bytes: Uint8Array, password?, viewBytes?, viewPassword? }` (a FileItem with a
  password, or a PdfSource: pdf.js then reads its `viewBytes`, see What is read).
- `query`: what to find; blank (after trimming) gives `[]`.
- `hooks`: `{ onProgress?(done, total), signal?: AbortSignal }` (one step per page).
- Returns `Found[]`, one entry **per line of each match** (on a line that isn't level, per few of
  its letters), in page order: `{ pageIndex, rect, box, match }` — `match` numbers the matches (a
  match broken over two lines, or boxed in pieces along a slant, is several entries with the same
  `match`).
- The array also has `unread`: the zero-based indices, in order, of the pages with text it couldn't
  read (the app's `TextSearch.unread`): a glyph that reads as nothing, as U+FFFD or as a control
  code, which is what pdf.js gives where a font doesn't say which letter a glyph stands for, a
  page that shows text where text extraction doesn't read (outside a text object, as only a
  damaged or hand-made PDF does; in the cell of a tiling pattern it paints with, or one such a
  pattern paints with; in the group of a soft mask it sets: `glyphs.js` `pageGlyphs` marks the
  glyphs `drawnUnread`, the app's `Finder.processOperator` of 4.1.0), or a page pdf.js can't read
  at all. The screen names them (`redact_find_unread`, with `pageList`). The reader's search
  (`engine/reader/search.js`) names the same pages.
- Throws `PasswordError` (`wrong` true when a password was given), `UserError('redact_find_failed')`,
  `CancelledError`.

```js
const found = await findText(source, 'Jane Doe', { signal, onProgress });
// [{ pageIndex: 0, rect: { x: 69.3, y: 633.1, width: 31.1, height: 23.7 },
//    box: { page: 0, left: 0.116, top: 0.22, right: 0.169, bottom: 0.248 }, match: 0 }, ...]
```

### `addFound(existing, found) → { boxes, added, matches, pages, tooMany }`

The view model's merging of a search into the boxes already drawn: boxes already there (`same`) aren't
added again. `existing` are boxes; `found` is what `findText` returned. `matches` is the number of
matches for `redact_found`; `pages` the page indices with matches (show the first unless the current
page has some); `tooMany` when more than `MAX_BOXES` (2000) would be kept (then `boxes` is `existing`).

```js
const r = addFound(boxes, found);
if (!found.length) snackbar(t('redact_find_none'));
else if (r.tooMany) snackbar(t('redact_find_too_many', MAX_BOXES));
else { boxes = r.boxes; searched.push(query); snackbar(tp('redact_found', r.matches, r.matches)); }
```

### `redactPdf(input, boxesByPage, hooks?) → Promise<OutputFile>`

- `boxesByPage`, any of:
  - a `Map` or object from page index (zero-based) to a list of rects (`{ x, y, width, height }`, user
    space) or boxes (`{ left, top, right, bottom }`, fractions as shown);
  - a list of `findText` entries (`{ pageIndex, rect }`), of `{ pageIndex, box }`, or of boxes with a
    `page`;
  - `{ boxes, searched, name, everyPage, renumber }` with `boxes` one of the above. `renumber:
    false` (in this form only; not a choice of the screen's) numbers no font again: every font that
    tells is left as forgetting alone leaves it and counted (see Numbering fonts again), for
    measuring what numbering again costs and for the tests.
  The boxes are blacked out as given: for Black out the whole line, give them through `saved` (with
  the lines `readPageLines` read of their pages).
- `hooks`: `{ onProgress?(done, total), signal?, searched?: string[], name?: string, everyPage?: boolean }`.
  - `searched`: what Find text looked for in this PDF (as typed, every query kept since the boxes were
    cleared). Form fields that hold it and that no page that stays shows are removed too.
  - `name`: the file name typed (without `.pdf`); default `redactedName(input.name)`
    (`Report.pdf` → `Report_redacted`). It is made safe as the app does (`Redacted` when blank).
    When it is that default (or not given) and the input's name holds one of `searched`
    (`nameHolds(baseName(input.name), term)`), the PDF is named `Redacted_PDF.pdf` instead and
    `nameChanged` is true (the app's `runRedact`); a name typed by hand is used as it is.
  - `everyPage`: Save every page as a picture (see above); `true` only, anything else is off.
- Boxes are cut to their page and made at least `MIN_SIZE`; boxes on pages past the end are ignored.
  At least one box must remain, else it throws a `RangeError` (the screen's button is off then).
- Returns `{ name: 'Report_redacted.pdf', bytes, type: 'application/pdf', pageCount, redactedPages,
  picturedPages, fontsTelling, nameChanged }`: `redactedPages` are the pages with boxes, `picturedPages` those plus
  the pages that became pictures because they kept hidden content out of sight (every page with
  `everyPage`), `fontsTelling` how many fonts still tell something of the redacted pages once those understood
  beyond doubt are numbered again (the order the document first used their letters in, the text a
  letter copies out as, the size of the largest letter: see Numbering fonts again; 0 for most PDFs,
  and with `everyPage`): above 0, the screen says
  `redact_font_order`; `nameChanged` whether the PDF is named `Redacted_PDF` because its name held
  what was searched (the screen then says `redact_name_changed` with `REDACTED_NAME`).
- Throws `PasswordError`, `UserError('pdf_import_failed')`, `UserError('redact_page_failed')`,
  `CancelledError`. The result has no password (as in the app).

```js
const lines = wholeLines ? await readPageLines(await source.pdfjs(), unreadPages(boxes, new Map()), { signal }) : new Map();
const toSave = saved(boxes, wholeLines, lines);
const out = await redactPdf(source, toSave.map((b) => ({ pageIndex: b.page, box: b })),
  { signal, onProgress, searched, name: fileNameField.value, everyPage });
const notes = [
  ...(out.nameChanged ? [t('redact_name_changed', REDACTED_NAME)] : []),
  ...(out.fontsTelling > 0 ? [t('redact_font_order')] : []),
];
showResult(root, { files: [out], notes: notes.length ? notes : null });
if (notes.length) announce(notes.join(' '));
```

### `pageFrames(source) → Promise<Frame[]>`

Every page's frame. `source` is a pdf.js document (`await pdfSource.pdfjs()`) or an input (its view
is read, see What is read). A page pdf.js can't find throws `UserError('pdf_import_failed')`.

### `renderPreview(pdf, pageIndex, cssWidth, { signal?, pixelRatio? }) → Promise<HTMLCanvasElement>`

Draws a page of a pdf.js document exactly as the redacted picture will show it (annotations and
filled-in fields included, which a plain thumbnail may leave out), `cssWidth` CSS pixels wide, sharp
at the device's pixel ratio. The canvas has `canvas.frame` (the page's frame) and its CSS width set.
Boxes drawn over it cover exactly what they will hide. The page is cleaned up once drawn
(`page.cleanup()`, deferred by pdf.js while another drawing of it is under way), so pdf.js doesn't
keep its decoded images until the PDF is closed; drawing it again reads it again.

### `readPageLines(source, pages, hooks?) → Promise<Map<number, PageLines>>`

The lines of text of `pages` (zero-based page indices) for Black out the whole line, the app's
`Redactor.lines`: read with Find text's own reader (`glyphs.js`' `lineGlyphs`: pdf.js's glyphs,
page content and annotation looks, on the page as shown, in the order Find text reads them), so a
page gives the lines Find text would find on it. Only those pages are read, one after another,
the browser getting its turn between pages (`yieldToUI`), as Find text does.

- `source`: a pdf.js document (the screen passes the preview's, `await pdfSource.pdfjs()`: the same
  view Find text reads, opened with its password) or an input (its view is opened, as findText
  opens it, and closed again).
- `hooks`: `{ onProgress?(done, total), signal?: AbortSignal }` (one step per page).
- Returns a Map with every page asked for. A page that can't be read, is past the end or shows no
  text that runs down gets `PageLines.PLAIN` (a box there goes across, as in 4.1.0); every page
  does when the PDF can't be opened. A page some of whose glyphs read as no letters or have no
  place on the page, or that shows text where text extraction doesn't read (outside a text object,
  in a tiling pattern's cell or a soft mask's group: `drawnUnread`, see pageGlyphs), is `allRead`
  false: every box there keeps its band across besides any down (the app's `index !in unread`).
- Throws only `CancelledError`.

```js
const lines = await readPageLines(await source.pdfjs(), [1, 4], { signal });
wholeLines(box, lines.get(box.page)); // [box across], [box down], or [across, down]
```

### `readPageTexts(input) → Promise<string[]>`

Each page's text as Find text reads it (folded: accents dropped, spaces single), from the input's
view. For checks and tests.

## Box helpers (the app's `core/Redaction.kt`)

All take and return boxes; none change their arguments.

| Function | What it does |
| --- | --- |
| `makeBox(page, left, top, right, bottom, down = false)` | A box (values kept as 32-bit floats, as in the app; `down: true` only when `down`) |
| `between(page, x0, y0, x1, y1)` | The box with those corners in either order, cut to the page (for drawing a box by dragging) |
| `clamp(box)` | At least `MIN_SIZE` wide and tall, moved as little as needed to be on the page |
| `moved(box, dx, dy)` | Moved, same size, stopping at the edges (arrow buttons: `±STEP`) |
| `resized(box, dw, dh)` | Wider/taller around its centre, at least `MIN_SIZE` (size buttons: `±STEP`) |
| `withCorner(box, right, bottom)` | Bottom-right corner dragged; top-left stays |
| `wholeLines(box, lines)` | The box along every whole line it lies on, as thick as it was (Black out the whole line, the app's `Redaction.wholeLines`), with `lines` the PageLines of its page (null: not known): `[across]` (left edge to right) for a box on a line across or on none, or where the lines aren't known; `[down]` (top edge to bottom) for a box on a line that runs down, or a box `down`; `[across, down]` for a box on lines running both ways. A box of the smallest size (at most `MIN_SIZE` × 1.01 both ways, Find text's mark at a comment, link or field) stays as it is: `[box]`. The one place the rule is written: the screen's preview and the boxes it saves take it from here |
| `saved(boxes, whole, lines)` | The boxes to save (the app's `Redaction.saved`): `boxes` as they are, or with `whole` each through `wholeLines` with `lines.get(box.page)` (`lines` a Map from page to PageLines) |
| `unreadPages(boxes, lines)` | The pages (a Set) of `boxes` whose lines aren't in the Map `lines` though a box there needs them: every page with a box but the smallest marks (the app's `Redaction.unreadPages`) |
| `PageLines` | Class (see Boxes and coordinates): `PageLines.of(glyphs, shownWidth, shownHeight, allRead)`, `under(box)`, `size`, `PageLines.PLAIN`; `ACROSS` 1, `DOWN` 2; `MAX_PIECES` 2048 and `LEVEL_SLOPE` 0.18 (boxes.js only) |
| `linePieces(glyphs)`, `runsDown(glyph)` | Glyphs (`{ left, top, right, bottom, across, level? }`, points on the page as shown) in reading order as pieces of lines (the app's `Redaction.lines`, which Find text's boxes also use), and whether a glyph's line runs down the page (boxes.js only) |
| `defaultBox(page, shownWidth, shownHeight, offset)` | "Add box": 2 inches wide, a line tall, centred, lower for each box already on the page (`offset`) |
| `hit(boxes, page, x, y, reachX, reachY)` | Index of the box tapped (smallest wins), counting `reach` around each; −1 for none |
| `findBox(boxes, index, was)` | Where box `was` (at `index` when touched) is now; −1 once changed or deleted |
| `same(a, b)` | Same box give or take 1e-4 (a button stays enabled while `!same(step(box), box)`) |
| `pack(boxes)` / `unpack(numbers)` | Boxes as five numbers each, for keeping them in a setting (a box `down` keeps its page as −1 − page, as the app's) |
| `boxToRect(frame, box)` / `rectToBox(frame, page, rect)` | Box ↔ user-space rect |
| `pixelSize(shownWidth, shownHeight)` | `[w, h]` pixels a redacted page is drawn at (200 dpi, ≤ 12 MP) |
| `pixelBounds(box, w, h)` | `[left, top, right, bottom]` pixels a box blacks out (rounded outwards) |
| `PageFrame` | Class: `new PageFrame(left, bottom, width, height, rotation)`, `toShown(x, y)`, `toPage(x, y)`, `shownWidth`, `shownHeight`, `matrix` |
| `pageList(pages, most = 8)` | Zero-based pages as a notice lists them: `"3"`, `"2, 5-7"`, the first `most` and `"…"` |
| `redactedName(fileName)` | Default file name: `withSuffix(base, '_redacted', 'Usugami')` |
| `nameHolds(name, term)` | Whether the file name holds `term` (the app's `Redaction.nameHolds`): folded as Find text folds, each run of letters and digits a word, all of it however its words are joined (`John_Smith`, `JohnSmith`), or one of its words of 3 letters or more |
| `normalizeQuery(query)` | The query as compared (folded, trimmed, single spaces); blank means nothing to find |

Constants: `REDACTED_NAME` `'Redacted_PDF'`, `DPI` 200, `MAX_PIXELS` 12 000 000, `MIN_SIZE` 0.005, `STEP` 0.005, `MAX_BOXES` 2000,
`TEXT_MARGIN` 0.15.

The app's screen also drops a drawn box smaller than 6 dp either way (a slip), keeps the boxes, the
page and the chosen box across rotation, and clears them all when the PDF changes.

## Errors thrown (keys for the screen's strings file)

| Key | English (strings.xml / common.js) | When |
| --- | --- | --- |
| `redact_find_failed` | Couldn't search this PDF. | Find text can't read the PDF |
| `pdf_import_failed` | Couldn't open that PDF. It may be damaged or unsupported. (common.js) | Redact can't open the PDF, or it has no pages to speak of (no catalog, a page tree without `/Kids`), or pdf.js and pdf-lib find a different number of pages |
| `redact_page_failed` | This page can't be shown, so it can't be redacted. | A page with a box can't be drawn |

Also `PasswordError` (ask for the password: `wrong` says whether one was given), `CancelledError`
(ignore quietly) and `RangeError` (no box on any page: a programming error).

Strings the screen shows from these results (from strings.xml, for its namespace file):
`redact_found` (one: "Found {1} match and boxed it. Check it before saving.", other: "Found {1}
matches and boxed them. Check them before saving."), `redact_find_none` ("Nothing found. Text in scans
and pictures can't be searched: draw boxes over it instead."), `redact_find_too_many` ("Too many
matches: Usugami keeps up to {1} boxes. Try a longer phrase."), `redact_too_many` ("Usugami keeps up
to {1} boxes."), `redact_find_unread` (one: "Find text can't read some of the text on page {1}. Check
that page yourself and draw boxes where needed.", other: "Find text can't read some of the text on
pages {1}. Check those pages yourself and draw boxes where needed."; {1} is `pageList(unread)`) and
`redact_find_unread_all` ("Find text can't read some of the text in this PDF. Check every page
yourself and draw boxes where needed."), when every page is unread, and `redact_font_order` ("A font
in this PDF still holds traces of the pages you redacted: the order in which the document first used
its letters, the text a letter copies out as, or the size of its largest letter. These can tell some
of the letters of those pages. To rule that out, redact the PDF again with "Save every page as a
picture" turned on."), when `fontsTelling` is above 0,
and `redact_name_changed` ("The file's name held what you searched for, so the redacted PDF is
named {1}."; {1} is `REDACTED_NAME`), when `nameChanged`.

## Helpers under `engine/redact/` (internal)

`boxes.js` (geometry), `page-text.js` (folding and matching), `bidi.js` (reading order),
`glyphs.js` (glyph positions from pdf.js's operator list; lines and words as PDFBox reads them;
its `readingLines` also gives the reader's text selection its lines, and `lineGlyphs` Black out
the whole line its glyphs),
`content.js` (content stream tokenizer, image/form placements, emptying unused XObjects),
`hidden.js` (pages keeping hidden content out of sight), `leaks.js` (comment search, leak removal),
`fonts.js` (what fonts must forget: reading which codes pages show, cutting `/ToUnicode`, blanking
glyphs), `renumber.js` (numbering fonts again, Redact only, loaded when needed), `kinds.js` (the
shapes of the fonts it numbers again), `renumber-cff.js`, `renumber-type1.js` and
`renumber-type3.js` (the steps of each of those kinds, each loaded only for a font of its kind),
`named-glyphs.js` (the glyphs a TrueType font that names its letters leads its codes to; loaded only for one),
`reordering.js` (a TrueType program's glyphs and codes written again in an order of their own;
pure), `cff-reordering.js` and `type1-reordering.js` (the same for a CFF and a Type 1 program, with
the readers they stand on; pure, loaded with their kind's module), `tokens.js` (content operators
with each string's place), `sha256.js`, `picture.js` (rendering, black boxes, PNG-predictor deflate or
JPEG, page replacement),
`leftovers.js` (what something that stays still leads to: tags, articles, pages cut out, the
page tree's resources), `name-cleanup.js` (layers, page labels and named destinations), `names.js`
(the file name), `objects.js` (pdf-lib helpers). Rich text's named characters (`&eacute;`) come from
`engine/html-entities.js`, the table EPUB to PDF reads too.

## Differences from the app

- Pages are drawn by pdf.js, not Android's renderer; annotations are drawn by pdf.js too (the app
  draws them into a copy first). A sticky note without an appearance stream gets no icon in the picture
  (Android/PDFBox draws a default one).
- Text positions come from pdf.js's glyphs (exact advances) rather than PDFBox's; line and word
  grouping follows PDFBox's rules (the average letter width starting again where the font or its
  size changes, as PDFTextStripper does). The bidirectional reordering has no explicit embeddings.
- A font's space width, which tells a word break from letter spacing, is the width of a space of
  that font once one has been drawn on the page, else a quarter of an em. PDFBox takes it from the
  font's own widths (0.278 em for Helvetica, 0.6 for Courier), which pdf.js only hands over with
  `fontExtraProperties`; where words are drawn without a space between them, a gap may then be read
  as a word break here that PDFBox reads as letter spacing.
- Standard 14 fonts without a font box use those fonts' published boxes (pdf.js keeps none). A
  font's box is its descriptor's `/FontBBox`, in thousandths of an em whatever the font program's
  own matrix (pdf.js 6 gives no ascent or descent): the app scales by the font's matrix, which
  for an OpenType font LibreOffice embeds as Type 1 (2048 units to the em) leaves the tops of the
  letters outside the box.
- A line's direction is taken to half a degree, not to the nearest quarter turn as PDFBox takes
  it, so a tilted line stays one line; a level or upright line is measured exactly as before.
- A space the next glyph is drawn right on top of is no space: Chromium writes a soft hyphen, a
  zero-width space or non-joiner and a word joiner so (the character is in an `/ActualText` span,
  which pdf.js doesn't hand over). The app reads it as a space.
- An accent merged into its letter stays in the letter's text when it counts in a search (Thai
  and Indic vowel signs and tone marks), as PDFBox's `mergeDiacritic` keeps it; a mark that takes
  no room and is set at its letter's end (or a little past it) is merged too, where PDFBox leaves
  it to chance. The marks of right-to-left scripts merged into a letter are left out (the app
  keeps them in the letter's text): Find text drops Hebrew points and Arabic vowel marks, hamza and
  madda as the app does, typed or on the page, so a search finds the same; only the marks of the
  other such scripts (Syriac, Thaana, N'Ko, the extended Arabic marks the app's `fold` doesn't
  drop) are matched here as if absent where the app matches them as written.
- Vertical writing needs no joining of letters here (the app's `carriesOn` and
  `Redaction.follows`): pdf.js gives a vertical font's glyphs their direction, so a column is a
  line already. Letters set one by one down the page with a horizontal font (Chromium's vertical
  text) are found through the breaks beside Chinese and Japanese characters.
- `unread` has the pages with a glyph that reads as nothing, as U+FFFD or as a control code, and
  those pdf.js can't read. The app also knows a composite font without a list of its letters;
  pdf.js reads such glyphs as other letters without saying so, and those pages aren't named.
- Text shown outside a text object or in a soft mask's group is drawn by pdf.js with the rest of
  the page, and handed over with it: Find text finds it here, where pdf.js draws it (and where the
  redacted picture is drawn from), and names its page all the same, as the app does, which finds
  neither. A tiling pattern's cell pdf.js keeps apart: it isn't read, as in the app. Whether a
  cell shows text is told from what pdf.js draws of it (the cell, the forms and soft masks it
  draws, the patterns it paints with); the app also counts what the cell's resources only list,
  and a cell it can't read. A soft mask's group is told the same way, from what pdf.js draws of it:
  with a `/Group` entry pdf.js marks it as the mask's, and without one it is the form pdf.js reads
  just before the graphics state that sets the mask. A mask whose group's resources only list a
  form that shows text, which the group never draws, doesn't name its page here; the app's
  `drawsText` counts what the resources list and names it. pdf.js hands over nothing of what a
  stream only lists, and the reader's search, which names the same pages, has only pdf.js's reading
  of the PDF. That text is never drawn, so nothing of it shows on the page or in its picture.
- Fonts forget what only redacted pages showed (see Fonts), and the fonts that number their letters
  by first use are numbered again (see Numbering fonts again), as the app's FontCleanup and
  FontRenumbering of Android 4.2.0 do, every kind of its table: a form's fonts, cairo's Type 0
  fonts with no space in their map, LibreOffice's emoji pictures, the two CFF shapes cairo writes,
  and LibreOffice's and cairo's Type 1 fonts, with the new counts (a box that says too much, a code
  only a text replacement says, a face split at 255 letters). Where the app has PDFBox read each
  new font, here the web's own readers and a glyph outline reader check a TrueType one; for a CFF
  and a Type 1 font there is no second reader in the product, so the glyph bytes are copied from
  the old program and the new one is read back and compared (pdf.js, fontkit and the three
  browsers check it in the tests). The new font's bytes needn't be the app's for the same PDF; like
  the app's, they depend only on the letters left. The readers refuse what isn't a font of the
  shapes the app met (only cairo's CFF fonts and LibreOffice's and cairo's Type 1 fonts exist as
  samples there too; nothing from Word, Chrome, LaTeX or Acrobat is numbered again): the rest stays
  as forgetting leaves it and is counted. The files of the CFF, Type 1 and Type 3 kinds are fetched
  when a font of the kind first needs them (the app has them all): offline before that, those fonts
  are counted and left, the others numbered again. `named-glyphs.js` is fetched the same way, for a
  font that names its letters (`NAMED`): by forgetting, to cut its program (Reorganize, Merge and
  Split fetch it too), and by numbering again. A box that says too much is judged for such a font
  after its program is cut, as in the app. In one narrow case a font the app numbers again stays as it is, and untold: whether a
  named TrueType font tells is found from its character tables only (not from its post table's
  glyph names, which PDFBox reads last), so a font whose codes lead to their glyphs only through
  that table, with no usable character table and no map in the order of first use, isn't counted,
  and so not numbered again; its map's order and `mayTellUnseen` still count it as the app does.
- A CFF or Type 1 program that is not numbered again keeps the outlines of the letters only redacted
  pages showed, as it is written: the app blanks them (`CffForgetting.blankGlyphs`,
  `Type1Forgetting.dropGlyphs`, 4.1.0) wherever the program is understood, and the web cuts only that
  font's map, widths and differences, and counts it (`fontsTelling`) where it tells. A font numbered
  again has only the glyphs that stay. Every page as a picture removes the font altogether.
- With Usugami's mark switched on, the result screen saves the PDF again with the mark
  (page-mark.js, through pdf-common's `savePdf`), which gives it a document information of
  `Producer: Usugami` alone; the app's mark adds none. Nothing of the original Info stays either way.
- A page with an unreadable content stream that shares resources with a redacted page keeps those
  resources (it might draw them), exactly as in the app.
- A copy of a scan's table of letter shapes (`/JBIG2Globals`) is told by its filter and its bytes
  as stored compared one by one; the app compares a SHA-256 of them (the same tables either way).
- Reorganize, Merge and Split take content with `BX` and `EX` for content they can't read, and keep
  every font of the lists a field is written with whole (the app's FontCleanup, which its page
  tools share, reads `BX` and `EX` and keeps only the fonts `/DA` names since 4.1.0): their tests
  (organize.test.mjs, `fontsStayWholeWhenAPageKeptCantBeRead` and `aFontOfAFormsListStaysWholeWithoutType`)
  hold them to that, so only Redact PDF has the app's 4.1.0 rules here.
- Black out the whole line reads a page's lines with this reader, the app with PDFBox, so the same
  page can give other lines: the glyphs' places differ as for Find text (pdf.js's advances, fonts'
  boxes from `/FontBBox`, a line's direction to half a degree, not PDFBox's quarter turn); vertical
  writing is a column already (no joining of letters, see above), so a column's pieces may be longer or shorter
  than the app's; a page is `allRead` false where a glyph reads as nothing, U+FFFD or a control
  code, or can't be placed, or where text is drawn where text extraction doesn't read (as the app;
  told as for Find text, see above), but not for a composite font without a list of its letters
  or a form pdf.js can't read, which the app counts and pdf.js doesn't say (such a page's boxes can
  lack the band across that the app adds; a box on a line down there still gets its band down). A
  page pdf.js can't read gets `PLAIN` on its own; the app reads the pages wanted in one pass and
  gives `PLAIN` to every page of it when the pass fails (here the other pages keep their lines:
  each is read on its own, so the screen stays usable between pages, and one page's failure
  changes nothing of another's).
- A note number raised with a text rise (`Ts`) by more than its advance, on a line that isn't
  level left to right, is classed differently. Here a glyph's `across` comes from its real
  advance, raised by the rise like its start, so the number goes with its line: down on a page
  turned a quarter (/Rotate 90 or 270) or in Western text turned into a column, across on a page
  upside down (/Rotate 180). PDFBox raises the advance's start and not its end, and the app takes
  `across` from that advance (its `level`, from the baseline, which the web computes the same way,
  saves only a line level left to right), so it takes the number for running across on a page
  turned a quarter and down on one upside down. What that changes: a box tight on the number gets
  the band along its line here and the other one in the app (which leaves the rest of the number's
  line readable there); a box round it, which also lies on its line, gets only the band along the
  line here and both bands in the app (strips of other lines that the app blacks out stay readable
  here); Find text's box over it is `down` here on a page turned a quarter and not upside down,
  the app's the other way round (on such a page 4.2.0's Fixed note holds here, not in the app).
  The web keeps the CHANGELOG's rule, the line's own direction; tests/redact.test.mjs pins it (the
  turned page of `columnsPdf`). The app could take `across` from the baseline in `glyphBox`.
