// merge strings in "fr", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'Fichiers',
  pdf_page_mode: 'Pages',
  pdf_page_mode_switch: 'Organiser les pages individuellement',
  pdf_file_mode_hint: 'Placez les PDF entiers dans l\'ordre souhaité.',
  pdf_page_mode_hint: 'Organisez, faites pivoter ou retirez les pages individuellement.',
  pdf_sort_az: 'Trier de A à Z',
  pdf_sort_za: 'Trier de Z à A',
  merge_page_line: '{1}. {2}, page {3}',
  pdf_merge_action: 'Fusionner les PDF',
  pdf_need_two: 'Ajoutez au moins deux PDF à fusionner.',
  web_adding_pdfs: 'Ajout des PDF…',
};
