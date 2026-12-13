// split strings in "it", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'Dividi PDF',
  pdf_selected: 'Pagine selezionate',
  pdf_selected_hint: 'Ad esempio: 1,3,5-8. Tocca le anteprime delle pagine per selezionarle.',
  pdf_custom: 'Intervalli personalizzati',
  pdf_custom_hint: 'Ad esempio: 1-3;5-7;9',
  pdf_fixed: 'Blocchi fissi',
  pdf_fixed_hint: 'Pagine per PDF',
  pdf_fixed_example: 'Ad esempio: 5',
  pdf_every_page: 'Ogni pagina',
  pdf_combine_selected: 'Unisci le pagine selezionate in un unico PDF',
  pdf_combine_ranges: 'Unisci tutti gli intervalli in un unico PDF',
  pdf_ranges_format: 'Usa intervalli come 1-3;5;7-9.',
  pdf_pages_chunk: 'Le pagine per PDF devono essere comprese tra 1 e {1}.',
};
