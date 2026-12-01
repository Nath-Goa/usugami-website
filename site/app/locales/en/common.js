// The strings used across the app's screens: tool names, details and search keywords, Home,
// Recent files, Settings, About, Choose a tool, buttons, the result screen and errors.
// Keys and English texts are the Android app's (app/src/main/res/values/strings.xml), so other
// languages can be copied from its values-fr, values-es and values-hi. Android's %1$s becomes {1}.
// Strings the app doesn't have start with web_. A tool's own strings go in locales/en/<tool>.js;
// never redefine a key from this file there.
export default {
  // Everywhere
  app_name: 'Usugami',
  back: 'Back',
  cancel: 'Cancel',
  cancelling: 'Cancelling…',
  ok: 'OK',
  open: 'Open',
  open_file: 'Open {1}',
  share: 'Share',
  share_file: 'Share {1}',
  share_all: 'Share all',
  save: 'Save',
  save_file: 'Save {1}',
  keep: 'Keep',
  discard: 'Discard',
  undo: 'Undo',
  redo: 'Redo',

  // Home
  home_title: 'Usugami',
  home_subtitle: 'Your files stay on this phone. No ads, account, or uploads.',
  settings: 'Settings',
  scan_title: 'Scan document',
  scan_detail: 'Take photos or upload images, then crop and clean them up',
  scan_upload: 'Upload images',
  add_from_camera: 'Take photo',
  home_section_view: 'View',
  home_section_create: 'Create PDF',
  home_section_organize: 'Organize',
  home_section_edit: 'Edit and sign',
  home_section_optimize: 'Optimize and protect',
  home_section_from_pdf: 'Convert from PDF',
  home_search_hint: 'Search tools',
  home_search_clear: 'Clear search',
  home_search_results: { one: '{1} tool found', other: '{1} tools found' },
  home_search_none: 'No tools match "{1}"',

  // Tools: names and what they do (Home, Choose a tool, each tool's top bar)
  tool_images: 'Images to PDF',
  tool_images_detail: 'Camera scans and images to PDF, with text recognition',
  tool_documents: 'Documents to PDF',
  tool_documents_detail: 'Word, PowerPoint, Excel and EPUB files, converted on this phone',
  tool_word: 'Word to PDF',
  tool_word_detail: 'Documents (.docx), converted on this phone',
  tool_powerpoint: 'PowerPoint to PDF',
  tool_powerpoint_detail: 'Slides (.pptx), one page each',
  tool_excel: 'Excel to PDF',
  tool_excel_detail: 'Spreadsheets (.xlsx), sheet by sheet',
  tool_epub: 'EPUB to PDF',
  tool_epub_detail: 'E-books (.epub), laid out as pages',
  tool_merge: 'Merge PDF',
  tool_merge_detail: 'Combine files and arrange individual pages',
  tool_split: 'Split PDF',
  tool_split_detail: 'Extract pages or split into smaller files',
  tool_reorganize: 'Reorganize PDF',
  tool_reorganize_detail: 'Move, turn, delete and add pages',
  tool_edit: 'Edit PDF',
  tool_edit_detail: 'Add text, drawings, shapes and pictures',
  tool_sign: 'Sign PDF',
  tool_sign_detail: 'Draw your signature and place it',
  tool_page_numbers: 'Add page numbers',
  tool_page_numbers_detail: 'Number pages at the top or bottom',
  tool_watermark: 'Add watermark',
  tool_watermark_detail: 'Stamp text across every page',
  tool_compress: 'Compress PDF',
  tool_compress_detail: 'Shrink images, keep text sharp',
  tool_redact: 'Redact PDF',
  tool_redact_detail: 'Black out text and pictures for good',
  tool_flatten: 'Flatten PDF',
  tool_flatten_detail: 'Make forms and comments part of the page',

  // Hidden words that also find a tool in Home's search, separated by commas.
  search_keywords_images: 'photo, picture, JPEG, JPG, PNG, HEIC, WebP, scan, scanner, camera, gallery, document, black and white, OCR',
  search_keywords_scan: "scan, scanner, CamScanner, camera, photo, document, paper, receipt, crop, enhance, filter, brightness, contrast, black and white, ID card, identity card, passport, driving licence, driver's license",
  search_keywords_word: 'doc, docx, document, Office, convert',
  search_keywords_powerpoint: 'ppt, pptx, slides, presentation, Office, convert',
  search_keywords_excel: 'xls, xlsx, spreadsheet, sheet, table, workbook, cells, Office, Google Sheets, convert',
  search_keywords_epub: 'epub, ebook, e-book, book, novel',
  search_keywords_merge: 'join, combine, append, put together',
  search_keywords_split: 'separate, cut, divide, extract, break up',
  search_keywords_reorganize: 'reorder, rearrange, order, sort, move, insert, blank page, rotate, turn, flip, sideways, upside down, landscape, portrait, orientation, delete, remove, erase, discard, get rid of',
  search_keywords_edit: 'annotate, write, type, pen, draw, highlight, markup, arrow, photo',
  search_keywords_sign: 'signature, initials, autograph, e-sign',
  search_keywords_page_numbers: 'numbering, paginate, pagination, footer, header',
  search_keywords_watermark: 'stamp, confidential, draft, copyright, overlay',
  search_keywords_compress: 'shrink, reduce size, smaller, optimize, file size, email, black and white, grayscale, gray, grey, monochrome',
  search_keywords_redact: 'redact, black out, hide, censor, conceal, private, sensitive',
  search_keywords_flatten: 'form, fields, annotations, comments, lock, fillable',
  search_keywords_batch: 'batch, many, several, multiple, bulk, at once, all at once',

  // Recent files
  recent_title: 'Recent files',
  recent_see_all: 'See all',
  recent_remove: 'Remove from list',
  recent_clear: 'Clear list',
  recent_clear_title: 'Clear the list?',
  recent_clear_body: 'The files stay where you saved them. Only this list is cleared.',
  recent_empty: 'Files you save show here, so you can open and share them again.',
  recent_lost_title: "Can't open this file",
  recent_lost_body: "Usugami can no longer open {1}. If the file still exists, you can find it with your phone's Files app.",

  // Settings, language and appearance
  language_title: 'Choose your language',
  language_subtitle: 'You can change it later in Settings.',
  settings_language: 'Language',
  settings_appearance: 'Appearance',
  appearance_system: 'System default',
  appearance_light: 'Light',
  appearance_dark: 'Dark',
  settings_github: 'Source code on GitHub',
  settings_donate: 'Donate',
  settings_donate_detail: 'Buy Me a Coffee',
  settings_about_detail: 'Version, privacy policy and licenses',

  // Donate: through Buy Me a Coffee, or (on a page of its own) GitHub Sponsors
  donate_intro: 'Usugami is free and has no ads. If you find it useful, you can support it through Buy Me a Coffee:',
  donate_coffee_step_open: "Go to Usugami's page on Buy Me a Coffee:",
  donate_coffee_detail: 'buymeacoffee.com/usugami',
  donate_coffee_step_amount: 'Choose how many coffees to buy.',
  donate_coffee_step_message: 'Add your name and a message, if you like.',
  donate_coffee_step_pay: 'Tap Support, then pay.',
  donate_thanks: 'Thank you!',
  donate_github_instead: 'Donate with GitHub Sponsors instead',
  donate_github_title: 'GitHub Sponsors',
  donate_github_intro: 'Usugami is free and has no ads. If you find it useful, you can support it through GitHub Sponsors:',
  donate_github_step_open: "Go to Usugami's page on GitHub:",
  donate_open_github: 'Open GitHub',
  donate_github_step_sponsor: 'Tap Sponsor, then Sponsor next to Nath-Goa.',
  donate_github_step_amount: 'Choose Monthly or One-time, and your amount.',
  donate_github_step_pay: 'Sign in to GitHub if it asks, then pay.',

  // About
  about: 'About Usugami',
  about_title: 'About',
  about_version: 'Version {1}',
  // The name at the top of About, the one place in the app where it carries the trademark sign.
  about_edition_name_standard: 'Usugami™',
  about_privacy_policy: 'Privacy policy',
  about_licenses: 'Open-source licenses',
  about_licenses_detail: 'The libraries and fonts Usugami is built with',
  about_license: 'License',
  about_license_detail: 'GNU GPL v3 or later',
  about_source: 'Source code',
  about_source_detail: 'github.com/Nath-Goa/usugami',
  about_copyright: '© 2026 Nathan Kumtakar',

  // Files shared to Usugami, and Choose a tool
  share_title: 'Choose a tool',
  share_several_hint: 'Merge them, or work on each of them at once. For the other tools, keep one PDF.',
  share_unsupported: { one: "Usugami can't open {2}, so it was left out.", other: "Usugami can't open {1} files, so they were left out: {2}." },
  share_other_kind: { one: '{2} was left out: Usugami opens files of one kind at a time.', other: '{1} files were left out: {2}. Usugami opens files of one kind at a time.' },
  msg_share_unreadable: { one: "Couldn't read {1} shared file.", other: "Couldn't read {1} shared files." },
  share_waits: 'The files you shared will open once this is done.',
  tool_discard_title: 'Discard your changes?',
  pdf_discard_title: 'Discard this PDF?',
  share_discard_body: "The files you shared are ready to open, but this PDF isn't saved yet. Save it first if you want to keep it.",
  share_discard_changes: 'The files you shared are ready to open. Opening them discards your changes to this PDF.',
  pdf_discard_shared_body: "The images you shared are ready to convert, but this PDF isn't saved yet. Save it first if you want to keep it.",
  pdf_discard_shared_changes: 'The images you shared are ready to convert. Opening them discards your changes to this PDF.',

  // Picking files
  pick_pdf: 'Choose PDF',
  pick_pdfs: 'Choose PDFs',
  add_pdfs: 'Add PDFs',
  pick_several_hint: 'You can choose several at once.',
  remove_file: 'Remove {1}',
  move_file_earlier: 'Move {1} earlier',
  move_file_later: 'Move {1} later',

  // Opening PDFs and passwords
  pdf_import_failed: "Couldn't open that PDF. It may be damaged or unsupported.",
  pdf_import_failed_many: "Couldn't open these PDFs. They may be damaged or unsupported.",
  pdf_certificate_unsupported: 'This PDF is locked with a certificate (digital ID). Usugami can only open PDFs locked with a password.',
  pdf_certificate_unsupported_many: 'These PDFs are locked with a certificate (digital ID). Usugami can only open PDFs locked with a password.',
  pdf_wrong_password: "That password didn't open the PDF.",
  pdf_password_title: 'PDF password',
  pdf_password_body: '"{1}" is protected. Enter its password to continue.',
  pdf_password_hint: 'Password',
  pdf_unlock: 'Open PDF',
  pdf_password_removed: { one: 'The new PDF has no password.', other: 'The new PDFs have no password.' },
  open_no_space: "There isn't enough free storage to open that file. Free up some space and try again.",
  open_no_space_many: "There isn't enough free storage to open these files. Free up some space and try again.",

  // Working
  pdf_working: 'Working on your PDF…',
  pdf_working_many: 'Working on your PDFs…',
  batch_progress: 'PDF {1} of {2}',
  batch_failed: { one: "Couldn't process {2}. Check the file and free storage.", other: "Couldn't process {1} files: {2}. Check the files and free storage." },
  progress_pages: { one: '{1} of {2} page', other: '{1} of {2} pages' },
  progress_files: { one: '{1} of {2} file', other: '{1} of {2} files' },
  page_count: { one: '{1} page', other: '{1} pages' },
  pdf_process_failed: "Couldn't process this PDF. Check the file and free storage.",
  file_problem: '{1}: {2}',
  names_and_more: { one: '{1} and {2} more', other: '{1} and {2} more' },

  // The result screen
  result_title: 'Done',
  result_heading_one: 'Your PDF is ready',
  result_heading_many: 'Your PDFs are ready',
  result_details: '{1} · {2}',
  save_to_downloads: 'Save to Downloads',
  save_as: 'Save as…',
  save_all_to_folder: 'Save to folder…',
  zip_button: 'Share or save as ZIP',
  zip_share: 'Share ZIP',
  zip_save: 'Save ZIP as…',
  zip_making: 'Making the ZIP file…',
  zip_failed: "Couldn't make the ZIP file. Check that there is enough free storage.",
  zip_busy: 'A ZIP file is already being made. Try again once it is done.',
  back_to_editing: 'Back to editing',
  start_over: 'Start over',
  start_over_title: 'Start over?',
  not_saved_note: 'Not saved yet. Starting over deletes it, so save it first if you want to keep it.',
  pdf_saved_downloads: 'Saved to Downloads',
  msg_saved_downloads: 'Saved to Downloads as {1}',
  msg_saved_downloads_many: { one: 'Saved {1} PDF to Downloads', other: 'Saved {1} PDFs to Downloads' },
  msg_saved: 'Saved',
  msg_not_saved: 'Not saved',
  msg_saved_folder: { one: 'Saved {1} PDF to the folder', other: 'Saved {1} PDFs to the folder' },
  msg_save_failed: "Couldn't save the PDF. Check that there is enough free storage.",

  // Errors
  msg_convert_failed: "Couldn't create the PDF: {1}",
  msg_image_unreadable: '"{1}" could not be read',
  msg_out_of_memory: 'not enough memory for an image this large',
  msg_out_of_space: 'not enough free storage',
  msg_unknown_error: 'an unexpected error occurred',

  // ---- The web app's own strings (the Android app has none like them) ----

  // Everywhere
  web_skip_to_content: 'Skip to content',
  web_more_options: 'More options',
  web_more_options_for: 'More options for {1}',
  web_try_again: 'Try again',
  web_go_home: 'Back to Home',
  web_opens_elsewhere: '(opens in a new tab)',
  // The browser tab's title on a screen other than Home. {1} is the screen's name ("Merge PDF").
  web_page_title: '{1} – Usugami',
  // The browser tab's title on Home (and in search results): the app's name and what it is.
  web_home_title: 'Usugami: free PDF tools in your browser',
  // File sizes, as Android writes them: "619 kB", "2.4 MB".
  web_size_format: '{1} {2}',
  web_size_b: 'B',
  web_size_kb: 'kB',
  web_size_mb: 'MB',
  web_size_gb: 'GB',
  web_size_tb: 'TB',
  web_size_pb: 'PB',

  // Home, and the tools' lines where the app says "phone"
  web_home_subtitle: 'Your files stay on this device. No ads, account, or uploads.',
  web_tool_documents_detail: 'Word, PowerPoint, Excel and EPUB files, converted on this device',
  web_tool_word_detail: 'Documents (.docx), converted on this device',
  // Compress PDF's search words without the Android app's "black and white" ones: the web app's
  // Compress PDF has no Black and white switch yet (drop this line when it gets one).
  web_search_keywords_compress: 'shrink, reduce size, smaller, optimize, file size, email',

  // A tool whose screen couldn't be opened. {1} is the tool's name.
  web_tool_unavailable: "{1} isn't available in the web app yet.",
  web_tool_load_failed: "Couldn't load {1}. Check your internet connection and try again.",
  web_tool_crashed: "{1} couldn't be opened because of an unexpected error. Try again, or reload the page.",

  // Recent files: the web app keeps a copy of each saved file in this browser.
  web_recent_lost_body: "Usugami can no longer open {1} in this browser. If you saved the file, you can find it in your Downloads.",
  web_recent_note: 'Usugami keeps a copy of each file on this list in this browser, on this device only. Clearing the list deletes the copies.',
  // Opening a listed file failed in an unexpected way.
  web_recent_open_failed: "Couldn't open the file. Try again.",
  // Its copy took too long to read for the browser to still count the tap. {1} is its name.
  web_recent_share_ready: '{1} is ready to share.',

  // Files shared to Usugami or opened with it
  web_share_receiving: 'Opening the files you shared…',

  // Settings and About
  web_source_detail: 'github.com/Nath-Goa/usugami-website',
  web_about_edition: 'The web version, working in your browser',
  web_about_privacy: 'No ads, no tracking, no account. Your files are processed in this browser and never uploaded.',
  web_about_storage: 'Your settings, and copies of the files on your Recent files list, are kept in this browser on this device only.',
  web_about_android: 'Android app source code',
  web_about_get_android: 'Get the Android app',
  web_about_get_android_detail: 'Free, for Android 8.0 or newer',
  web_about_notices: 'Third-party notices',
  web_about_notices_detail: 'The copyright and license of each part made by others',

  // Donate: the words on Buy Me a Coffee's own button, which opens Usugami's page there
  web_donate_coffee: 'Buy me a coffee',

  // Open-source licenses
  web_licenses_intro: 'Usugami is built with these libraries, fonts and data, made by other people. Each comes with its own license.',
  web_license_usugami: 'Usugami is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License, version 3 or (at your option) any later version.',
  web_license_text: 'License text',
  web_license_project: 'Project page',
  web_licenses_notices: 'Some of them include code by others too. The third-party notices name every part, with its copyright and license.',
  web_lic_pdflib: 'Reads and writes PDFs',
  web_lic_fontkit: 'Reads fonts and shapes text, Hindi included',
  web_lic_fflate: 'Reads and writes ZIP files: Word, PowerPoint, Excel and EPUB files, and Share or save as ZIP',
  web_lic_pdfjs: 'Shows PDF pages and finds their text',
  web_lic_tesseract: 'Text recognition (OCR)',
  web_lic_tesseract_core: 'The text recognition engine: Tesseract OCR, with Leptonica and the image libraries it is built with',
  web_lic_tessdata: 'Text recognition data for English, French, Spanish and Hindi',
  web_lic_libheif: 'Reads HEIC and HEIF photos',
  web_lic_noto: 'Fonts for the text Usugami puts into PDFs, and its invisible text recognition font made from Noto Sans',
  web_lic_roboto: 'The font of the web app and the website',
  web_lic_icons: 'Icons',

  // ---- Shared by several tools ----
  compression_title: 'Compression',
  compression_less: 'Less',
  compression_recommended: 'Recommended',
  compression_extreme: 'Extreme',
  // The bar under the top bar while picked PDFs are being opened.
  web_opening_pdfs: 'Opening the PDFs…',
  pdf_need_page: 'Keep at least one page.',
  // Pages typed that can't be used (engine/page-selection.js). {1} is the number of pages in the
  // PDF: the highest page number allowed.
  pdf_invalid_pages: 'Check the page numbers and try again.',
  pdf_pages_format: 'Use page numbers such as 1,3-5.',
  pdf_pages_range: 'Pages must be between 1 and {1}.',
  pdf_pages_reversed: 'Write ranges from low to high, such as 3-8.',
  // ---- The web app's own strings ----
  // On the chosen PDF's card: picks another PDF to work on in its place.
  web_choose_another_pdf: 'Choose another PDF',
  // The bar shown while a PDF picked is being opened.
  web_opening_pdf: 'Opening the PDF…',
  edit_move_left: 'Move left',
  edit_move_up: 'Move up',
  edit_move_down: 'Move down',
  edit_move_right: 'Move right',
  sign_size: 'Size',
  sign_done: 'Done',
  color_black: 'Black',
  color_blue: 'Blue',
  color_red: 'Red',
  color_green: 'Green',
  watermark_no_font: 'This phone has no font for some of these characters. Try different text.',
  // The app's strings say "phone" and "finger"; the web app runs on computers too.
  web_watermark_no_font: 'This device has no font for some of these characters. Try different text.',
  web_fonts_unavailable: "Usugami couldn't load its fonts. Check your connection and try again.",
  convert: 'Convert to PDF',
  // {1} is a page number, not a count.
  rotate_page_left: 'Rotate page {1} left',
  rotate_page_right: 'Rotate page {1} right',
  remove_page: 'Remove page {1}',
  // How a page shows, said by screen readers.
  rotated_right: 'Turned right',
  rotated_left: 'Turned left',
  rotated_upside_down: 'Upside down',
  // ---- Options ----
  option_page_size: 'Page size',
  option_orientation: 'Orientation',
  size_a4: 'A4',
  size_letter: 'US Letter',
  size_legal: 'US Legal',
  size_a3: 'A3',
  size_a5: 'A5',
  orientation_portrait: 'Portrait',
  orientation_landscape: 'Landscape',
  // ---- Making the PDF ----
  creating_pdf: 'Creating and compressing PDF…',
  pdf_reset_pages: 'Reset pages',
};
