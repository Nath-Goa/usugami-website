// Redact PDF's screen (js/tools/redact/). Keys and English texts are the Android app's
// (strings.xml); those the app doesn't have start with web_. The tool's name, "Choose PDF",
// "File name", "Page 3" and the result screen's strings are in common.js and kit.js.
export default {
  // What is boxed is removed for good, as the redacted pages become pictures.
  pdf_redact_action: 'Redact PDF',
  redact_note: 'Redacted pages are saved as pictures, so their text can no longer be selected.',
  redact_find: 'Find text',
  redact_find_hint: 'Every match on every page gets a box for you to check.',
  redact_find_action: 'Find',
  redact_find_none: "Nothing found. Text in scans and pictures can't be searched: draw boxes over it instead.",
  // {1} is the most boxes Usugami keeps (2000).
  redact_find_too_many: 'Too many matches: Usugami keeps up to {1} boxes. Try a longer phrase.',
  redact_too_many: 'Usugami keeps up to {1} boxes.',
  redact_find_failed: "Couldn't search this PDF.",
  // Shown once a redacted PDF is made, when one of its fonts still tells something of the pages with
  // boxes: a font left as it was that gives its letters numbers in the order the document first used
  // them (PDFs from LibreOffice do), or a font numbered again that still tells through the text a
  // letter copies out as, or through its box (the size of its largest letter). The text names those
  // three. The switch it quotes at the end is redact_every_page.
  redact_font_order: 'A font in this PDF still holds traces of the pages you redacted: the order in which the document first used its letters, the text a letter copies out as, or the size of its largest letter. These can tell some of the letters of those pages. Redacting again with every page saved as a picture rules that out. Copies you have already saved or shared stay as they are.',
  redact_redo_pictures: 'Redo with "Save every page as a picture"',
  // Shown once a redacted PDF is made, when the PDF's own name held what Find text looked for and
  // no other name was typed. {1} is the name it gets instead, Redacted_PDF.
  redact_name_changed: "The file's name held what you searched for, so the redacted PDF is named {1}.",
  // Under Find text, once a search met text it can't read (a font that doesn't say which letters
  // its shapes stand for). Counts the pages, so never 0; {1} lists them as page lists are typed,
  // such as "3" or "2, 5-7".
  redact_find_unread: {
    one: "Find text can't read some of the text on page {1}. Check that page yourself and draw boxes where needed.",
    other: "Find text can't read some of the text on pages {1}. Check those pages yourself and draw boxes where needed.",
  },
  // The same, when it is so on every page of the PDF.
  redact_find_unread_all: "Find text can't read some of the text in this PDF. Check every page yourself and draw boxes where needed.",
  redact_found: {
    one: 'Found {1} match and boxed it. Check it before saving.',
    other: 'Found {1} matches and boxed them. Check them before saving.',
  },
  redact_page: 'Page',
  redact_page_marked: 'Has boxes',
  redact_mark: 'Mark what to hide',
  redact_mark_hint: 'Drag on the page to draw a box. Tap a box to change it.',
  redact_page_failed: "This page can't be shown, so it can't be redacted.",
  // {1} is a page number, {2} the number of boxes on it.
  redact_preview_description: {
    one: 'Page {1}, {2} box',
    other: 'Page {1}, {2} boxes',
  },
  // {1} is the box's number, {2} how many boxes the page has.
  redact_box_chosen: 'Box {1} of {2} chosen',
  redact_add_box: 'Add box',
  redact_remove_all: 'Remove all',
  redact_remove_all_title: 'Remove all boxes?',
  // Counts boxes, so never 0: the question is only asked when there are some.
  redact_remove_all_body: {
    one: 'The box will be removed.',
    other: 'All {1} boxes will be removed, on every page.',
  },
  redact_move_left: 'Move box left',
  redact_move_up: 'Move box up',
  redact_move_down: 'Move box down',
  redact_move_right: 'Move box right',
  redact_width: 'Width',
  redact_height: 'Height',
  redact_narrower: 'Make box narrower',
  redact_wider: 'Make box wider',
  redact_shorter: 'Make box shorter',
  redact_taller: 'Make box taller',
  redact_delete_box: 'Delete box',
  // Heading over two switches of Redact PDF that hide more than the boxes alone.
  redact_more: 'Hide more',
  // A switch: every box is saved from the left edge of its page to the right edge, as high as it
  // was drawn, so the whole line it is on is blacked out (a box on writing that runs down the page,
  // whoever drew it, goes from the top edge to the bottom one instead, and one on writing running
  // both ways goes both ways). The hint must say that the other words of the line are hidden too.
  redact_whole_lines: 'Black out the whole line',
  redact_whole_lines_hint: 'Each box is stretched to both edges of the page, so the other words on its line are hidden too. That way nobody can guess the hidden words from the size of the box.',
  // A switch: the pages without boxes are saved as pictures too. Its name is quoted in redact_font_order.
  redact_every_page: 'Save every page as a picture',
  redact_every_page_hint: 'The pages without boxes become pictures too, so nothing they share with the redacted pages stays in the file. Their text can no longer be selected, and the file gets bigger.',
  // The page's action for a screen reader that steps through the boxes (RedactOptions.kt).
  redact_next_box: 'Choose next box',

  // ---- The web app's own strings ----

  // A box on the page, as a button a keyboard or screen reader reaches. {1} is its number, {2} how
  // many boxes the page has.
  web_redact_box: 'Box {1} of {2}',
  // Under the page on computers.
  web_redact_keys_hint: 'With a box chosen, arrow keys move it, Shift and arrow keys resize it, and Delete removes it.',
  // The zoom buttons over the page.
  web_redact_zoom: 'Zoom',
  web_redact_zoom_in: 'Zoom in',
  web_redact_zoom_out: 'Zoom out',
  web_redact_zoom_fit: 'Fit page',
  web_redact_redo_left: "Couldn't remove the first version from Recent files. Open Recent files and remove it there.",
};
