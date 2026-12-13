// merge strings in "it", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'File',
  pdf_page_mode: 'Pagine',
  pdf_page_mode_switch: 'Riordina le singole pagine',
  pdf_file_mode_hint: 'Sposta interi PDF nell\'ordine che preferisci.',
  pdf_page_mode_hint: 'Riordina, ruota o rimuovi singole pagine.',
  pdf_sort_az: 'Ordina dalla A alla Z',
  pdf_sort_za: 'Ordina dalla Z alla A',
  merge_page_line: '{1}. {2}, pagina {3}',
  pdf_merge_action: 'Unisci PDF',
  pdf_need_two: 'Aggiungi almeno due PDF da unire.',
  web_adding_pdfs: 'Aggiunta dei PDF…',
};
