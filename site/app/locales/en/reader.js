// Read and annotate, the reader (js/tools/reader/). Keys and English texts are the Android app's
// (strings.xml); those the app doesn't have start with web_. The tool's name, Share, Print, Back,
// Cancel and the result screen's strings are in common.js and kit.js; "Find text" and "Couldn't
// search this PDF." are Redact PDF's (redact.js), the converters' messages Documents to PDF's
// (office.js).
export default {
  // While a file opened is copied in and read.
  reader_opening: 'Opening…',
  // {1} is the file's name.
  reader_cant_open: "Usugami can't open {1}. It opens PDF, Word, Excel, PowerPoint and EPUB files.",
  reader_unreadable: "Usugami couldn't read that file. Please open it again.",
  // The page showing, on the pill at the bottom: "3 of 12", heard as "Page 3 of 12".
  reader_page_of: '{1} of {2}',
  reader_page_of_spoken: 'Page {1} of {2}',
  // When several pages show: "1-3 of 12", heard as "Pages 1 to 3 of 12".
  reader_pages_of: '{1}-{2} of {3}',
  reader_pages_of_spoken: 'Pages {1} to {2} of {3}',
  reader_page_failed: "This page can't be shown.",
  reader_go_to_page: 'Go to page',
  // {1} is the PDF's page count.
  reader_page_field: 'Page number, 1 to {1}',
  reader_go: 'Go',
  reader_zoom_in: 'Zoom in',
  reader_zoom_out: 'Zoom out',
  reader_find_hint: 'Find in this file',
  reader_find_previous: 'Previous match',
  reader_find_next: 'Next match',
  reader_find_close: 'Close search',
  // The match marked of those found: "1 of 60", heard as "Match 1 of 60".
  web_reader_find_count: '{1} of {2}',
  reader_find_count_spoken: 'Match {1} of {2}',
  reader_find_none: "Nothing found. Text in scans and pictures can't be searched.",
  // {1} is the most matches kept (2000).
  reader_find_capped: 'Showing the first {1} matches. Try a longer phrase.',
  reader_find_unread: {
    one: "The text on {1} page couldn't be read, so it wasn't searched.",
    other: "The text on {1} pages couldn't be read, so they weren't searched.",
  },
  reader_more: 'More',
  // The dialog while a Word, Excel, PowerPoint or EPUB file is made into the PDF the reader shows.
  reader_converting: 'Making a PDF of this file to show it…',
  reader_tools: 'Tools',
  reader_open_elsewhere: 'Open with another app',
  // Under the bar for such a file; {1} is its name ("Report.docx").
  reader_converted_note: 'This is {1} as Usugami lays it out as a PDF. It may look different in the app that made it.',
  reader_save_as_pdf: 'Save as PDF',
  reader_annotate: 'Annotate',
  // Annotate's back arrow, which returns to the page it showed.
  reader_back_to_reading: 'Back to reading',
  // Over Annotate's File name.
  reader_save_note: 'Saving makes a new PDF with what you added. The file you opened stays as it is.',
  // Text selected on the pages: the button that copies it, and what is said.
  web_reader_copy: 'Copy',
  reader_copy_page: 'Copy the text of this page',
  reader_copy_too_long: 'That is too much text to copy in one go. Select less, or use PDF to images or text to get all of it.',
  // {1} is the page's number.
  reader_copy_unread: "The text on page {1} couldn't be read, so nothing was copied.",
  reader_no_text: 'This page has no text to select. If it is a scan, PDF to images or text can read it.',

  // ---- The web app's own strings ----

  // The reader opened at its address with no file: the blank sheet that picks one.
  web_reader_pick: 'Choose a file',
  web_reader_pick_detail: 'PDF, Word, Excel, PowerPoint or EPUB',
  // The pages for screen readers and the keyboard: the area that scrolls.
  web_reader_pages: 'Pages',
};
