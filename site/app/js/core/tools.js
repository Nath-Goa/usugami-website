// Every tool of the web app, as Home lists them (the same tools, order and sections as the
// Android app's HomeScreen.kt). String keys are the app's strings.xml names (see locales/en/common.js).
//
// Fields:
//   id        route: #/tool/<id>
//   title, detail, keywords   string keys (keywords: hidden comma-separated words for Home's search).
//             Home shows a detail and reads keywords through tWeb, so a web_ twin of the key
//             stands in where the web app differs from the Android app (web_tool_documents_detail:
//             "converted on this device", not "on this phone")
//   icon      icon name in core/icons.js
//   module    the tool's screen module, relative to site/app/js/
//   accepts   the kind of file the tool opens: 'pdf', 'image', 'documents' (Word, PowerPoint,
//             Excel and EPUB files), or 'reader' (the reader opens all of them: a PDF, or a Word,
//             PowerPoint, Excel or EPUB file, shown as a PDF)
//   multiple  takes several files at once
//   batch     makes a PDF of each file, one after another (Compress, Page numbers, Watermark,
//             Flatten, Protect, Documents to PDF): each file gets its own name, "PDF 2 of 5" progress
//   params    passed to the module's mount() as ctx.params
//   alsoFoundAs   tools it stands for (keys of CONVERTERS): Home's search also finds it by their
//             names, as its name, and by their details and keywords, as its other text
//             (HomeCard.alsoFoundAs)
//   alsoFoundBy   string keys that also find it, as its other text, never its name (HomeCard.alsoFoundBy)

export const TOOLS = {
  scan: {
    id: 'scan', title: 'scan_title', detail: 'scan_detail', keywords: 'search_keywords_scan',
    icon: 'document_scanner', module: 'tools/images/index.js', accepts: 'image', multiple: true,
    params: { start: 'scan' },
  },
  // Read and annotate: Home's row picks a PDF, Word, PowerPoint, Excel or EPUB file to open in it.
  // Edit PDF became its Annotate, as in the app: Edit PDF's name, detail and keywords find it
  // (HomeScreen.kt's EditPdfWords), and Edit PDF's address leads to it (MOVED_TOOLS).
  reader: {
    id: 'reader', title: 'tool_reader', detail: 'tool_reader_detail', keywords: 'search_keywords_reader',
    icon: 'menu_book', module: 'tools/reader/index.js', accepts: 'reader',
    alsoFoundBy: ['web_tool_edit', 'web_tool_edit_detail', 'web_search_keywords_edit'],
  },
  images: {
    id: 'images', title: 'tool_images', detail: 'tool_images_detail', keywords: 'search_keywords_images',
    icon: 'picture_as_pdf', module: 'tools/images/index.js', accepts: 'image', multiple: true,
  },
  // One card for the Word, PowerPoint, Excel and EPUB converters (DocumentsCard): Home's card picks
  // files of the four kinds together, and the converter of the kind most of them are takes them.
  // Its own keywords are Word to PDF's, as in the app.
  documents: {
    id: 'documents', title: 'tool_documents', detail: 'tool_documents_detail', keywords: 'web_search_keywords_word',
    icon: 'description', module: 'tools/office/index.js', accepts: 'documents', multiple: true, batch: true,
    alsoFoundAs: ['word', 'powerpoint', 'excel', 'epub'],
  },
  merge: {
    id: 'merge', title: 'tool_merge', detail: 'tool_merge_detail', keywords: 'search_keywords_merge',
    icon: 'collections', module: 'tools/merge/index.js', accepts: 'pdf', multiple: true,
  },
  split: {
    id: 'split', title: 'tool_split', detail: 'tool_split_detail', keywords: 'search_keywords_split',
    icon: 'splitscreen', module: 'tools/split/index.js', accepts: 'pdf',
  },
  reorganize: {
    id: 'reorganize', title: 'tool_reorganize', detail: 'tool_reorganize_detail', keywords: 'search_keywords_reorganize',
    icon: 'grid_view', module: 'tools/reorganize/index.js', accepts: 'pdf',
  },
  'page-layout': {
    id: 'page-layout', title: 'tool_page_layout', detail: 'tool_page_layout_detail', keywords: 'search_keywords_page_layout',
    icon: 'view_quilt', module: 'tools/page-layout/index.js', accepts: 'pdf',
  },
  'fill-form': {
    id: 'fill-form', title: 'tool_fill_form', detail: 'tool_fill_form_detail', keywords: 'search_keywords_fill_form',
    icon: 'checklist', module: 'tools/fill-form/index.js', accepts: 'pdf',
  },
  sign: {
    id: 'sign', title: 'tool_sign', detail: 'tool_sign_detail', keywords: 'search_keywords_sign',
    icon: 'draw', module: 'tools/sign/index.js', accepts: 'pdf',
  },
  'page-numbers': {
    id: 'page-numbers', title: 'tool_page_numbers', detail: 'tool_page_numbers_detail', keywords: 'search_keywords_page_numbers',
    icon: 'format_list_numbered', module: 'tools/page-numbers/index.js', accepts: 'pdf', multiple: true, batch: true,
  },
  watermark: {
    id: 'watermark', title: 'tool_watermark', detail: 'tool_watermark_detail', keywords: 'search_keywords_watermark',
    icon: 'branding_watermark', module: 'tools/watermark/index.js', accepts: 'pdf', multiple: true, batch: true,
  },
  compress: {
    id: 'compress', title: 'tool_compress', detail: 'tool_compress_detail', keywords: 'search_keywords_compress',
    icon: 'compress', module: 'tools/compress/index.js', accepts: 'pdf', multiple: true, batch: true,
  },
  protect: {
    id: 'protect', title: 'tool_protect', detail: 'tool_protect_detail', keywords: 'search_keywords_protect',
    icon: 'lock', module: 'tools/protect/index.js', accepts: 'pdf', multiple: true, batch: true,
  },
  redact: {
    id: 'redact', title: 'tool_redact', detail: 'tool_redact_detail', keywords: 'search_keywords_redact',
    icon: 'visibility_off', module: 'tools/redact/index.js', accepts: 'pdf',
  },
  flatten: {
    id: 'flatten', title: 'tool_flatten', detail: 'tool_flatten_detail', keywords: 'search_keywords_flatten',
    icon: 'layers', module: 'tools/flatten/index.js', accepts: 'pdf', multiple: true, batch: true,
  },
  'document-info': {
    id: 'document-info', title: 'tool_document_info', detail: 'tool_document_info_detail', keywords: 'search_keywords_document_info',
    icon: 'info', module: 'tools/document-info/index.js', accepts: 'pdf',
  },
  'from-pdf': {
    id: 'from-pdf', title: 'tool_pdf_to_images_or_text', detail: 'tool_pdf_to_images_or_text_detail', keywords: 'search_keywords_pdf_to_images_or_text',
    icon: 'image', module: 'tools/from-pdf/index.js', accepts: 'pdf',
  },
};

/**
 * The four converters behind Documents to PDF (tools/office/), one for each kind of document: the
 * name its screen shows once files of its kind are in ("Word to PDF"), and the words Home's search
 * finds Documents to PDF by. They are no longer tools of their own on Home, as in the app.
 */
export const CONVERTERS = {
  word: { kind: 'word', title: 'tool_word', detail: 'web_tool_word_detail', keywords: 'web_search_keywords_word' },
  powerpoint: { kind: 'powerpoint', title: 'tool_powerpoint', detail: 'web_tool_powerpoint_detail', keywords: 'web_search_keywords_powerpoint' },
  excel: { kind: 'excel', title: 'tool_excel', detail: 'web_tool_excel_detail', keywords: 'web_search_keywords_excel' },
  epub: { kind: 'epub', title: 'tool_epub', detail: 'web_tool_epub_detail', keywords: 'web_search_keywords_epub' },
};

/**
 * Home's sections in order, each a heading over its tools (Scan document sits above them), as the
 * app's HomeSections: View, Create PDF, Organize, Edit and sign, Optimize and protect, Convert from
 * PDF. The sections but Create PDF are also Choose a tool's (the app's PdfToolSections).
 */
export const SECTIONS = [
  { id: 'view', heading: 'home_section_view', tools: ['reader'] },
  { id: 'create', heading: 'home_section_create', tools: ['images', 'documents'] },
  { id: 'organize', heading: 'home_section_organize', tools: ['merge', 'split', 'reorganize', 'page-layout'] },
  { id: 'edit', heading: 'home_section_edit', tools: ['fill-form', 'sign', 'page-numbers', 'watermark'] },
  { id: 'optimize', heading: 'home_section_optimize', tools: ['compress', 'protect', 'redact', 'flatten', 'document-info'] },
  { id: 'from-pdf', heading: 'home_section_from_pdf', tools: ['from-pdf'] },
];

/** Home's sections that have tools, in order: the ones it shows (all of them now). */
export const SHOWN_SECTIONS = SECTIONS.filter((s) => s.tools.length > 0);

/**
 * Tools the web app had under another id: their old addresses (#/tool/rotate, kept in bookmarks and
 * linked from older pages) lead to the tool that does their work now. Rotate PDF and Delete pages
 * became part of Reorganize PDF, Word, PowerPoint, Excel and EPUB to PDF one Documents to PDF, and
 * Edit PDF the reader's Annotate, as in the Android app.
 */
export const MOVED_TOOLS = {
  rotate: 'reorganize',
  'delete-pages': 'reorganize',
  word: 'documents',
  powerpoint: 'documents',
  excel: 'documents',
  epub: 'documents',
  edit: 'reader',
};

/**
 * What an old address adds to the address it leads to (its own parameters win): #/tool/edit opens
 * the reader in Annotate, #/tool/reader?annotate=1.
 */
export const MOVED_PARAMS = {
  edit: { annotate: '1' },
};

/**
 * Whether the tool takes PDFs: those of every section but Create PDF, the reader among them (it
 * opens a PDF as it is). The app's PdfTool with no officeKind.
 * @param {string} id
 */
export function takesPdfs(id) {
  const tool = TOOLS[id];
  return !!tool && (tool.accepts === 'pdf' || tool.accepts === 'reader');
}

/** The tools that work on PDFs, in Home's order, for "Choose a tool" (PDFs shared to or opened with the app). */
export const PDF_TOOLS = SECTIONS.flatMap((s) => s.tools).filter(takesPdfs);
