// Document info's screen (js/tools/document-info/). Keys and English texts are the Android app's
// (strings.xml, DocumentInfoOptions.kt). The tool's name, "Undo", "Couldn't open that PDF…",
// "The new PDF has no password.", "File name" and the result screen's strings are in common.js and
// kit.js.
export default {
  // The main button, the tool's own words.
  pdf_document_info_action: 'Save PDF',

  // While the PDF's info is read.
  docinfo_reading: "Reading this PDF's info…",

  // The four fields, and what stands under them.
  docinfo_title: 'Title',
  docinfo_author: 'Author',
  docinfo_subject: 'Subject',
  docinfo_keywords: 'Keywords',
  docinfo_keywords_hint: 'Separate keywords with commas.',
  docinfo_cut: 'This is too long to show in full. If you change it, only what you see here is kept.',

  // "About this PDF": what else it says of itself, and what Remove all info makes of it.
  docinfo_about: 'About this PDF',
  docinfo_created: 'Created',
  docinfo_changed: 'Changed',
  docinfo_made_with: 'Made with',
  // The two apps' names when both the creator and the producer are set and differ.
  docinfo_made_with_both: '{1} · {2}',
  docinfo_pages: 'Pages',
  docinfo_version: 'PDF version',
  docinfo_size: 'File size',
  docinfo_not_set: 'Not set',
  docinfo_will_be_removed: 'Will be removed',

  // Remove all info, its note once chosen, and the note of a signed PDF.
  docinfo_remove_all: 'Remove all info',
  docinfo_remove_all_hint: 'Removes the title, author, subject, keywords, dates and app names, and the hidden info other apps keep in a PDF. Pages, comments, form fields and signatures are kept.',
  docinfo_removing: 'All info will be removed when you save. You can still type a new title, author, subject or keywords.',
  docinfo_signed_note: "This PDF is digitally signed. Saving makes a new PDF, and the signature won't be valid in it. Your original file isn't changed.",

  // After saving, when a packet of extra info in the PDF could not be read and was left out.
  docinfo_xmp_dropped: "Some extra info in this PDF couldn't be read, so the new PDF doesn't have it.",
};
