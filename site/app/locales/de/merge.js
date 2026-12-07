// merge strings in "de", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'Dateien',
  pdf_page_mode: 'Seiten',
  pdf_page_mode_switch: 'Einzelne Seiten anordnen',
  pdf_file_mode_hint: 'Bring ganze PDFs in die gewünschte Reihenfolge.',
  pdf_page_mode_hint: 'Ordne einzelne Seiten neu an, drehe oder entferne sie.',
  pdf_sort_az: 'A–Z sortieren',
  pdf_sort_za: 'Z–A sortieren',
  merge_page_line: '{1}. {2}, Seite {3}',
  pdf_merge_action: 'PDFs zusammenfügen',
  pdf_need_two: 'Füge mindestens zwei PDFs hinzu, um sie zusammenzufügen.',
  web_adding_pdfs: 'PDFs werden hinzugefügt…',
};
