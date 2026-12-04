// split strings in "fr", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'Diviser le PDF',
  pdf_selected: 'Sélection',
  pdf_selected_hint: 'Par exemple : 1,3,5-8. Touchez les aperçus des pages pour les sélectionner.',
  pdf_custom: 'Plages personnalisées',
  pdf_custom_hint: 'Par exemple : 1-3;5-7;9',
  pdf_fixed: 'Plages fixes',
  pdf_fixed_hint: 'Pages par PDF',
  pdf_fixed_example: 'Par exemple : 5',
  pdf_every_page: 'Chaque page',
  pdf_combine_selected: 'Combiner les pages sélectionnées en un seul PDF',
  pdf_combine_ranges: 'Combiner toutes les plages en un seul PDF',
  pdf_ranges_format: 'Utilisez des plages comme 1-3;5;7-9.',
  pdf_pages_chunk: 'Le nombre de pages par PDF doit être compris entre 1 et {1}.',
};
