// split strings in "pt", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'Dividir PDF',
  pdf_selected: 'Páginas selecionadas',
  pdf_selected_hint: 'Por exemplo: 1,3,5-8. Toque nas miniaturas das páginas para selecioná-las.',
  pdf_custom: 'Intervalos personalizados',
  pdf_custom_hint: 'Por exemplo: 1-3;5-7;9',
  pdf_fixed: 'Blocos fixos',
  pdf_fixed_hint: 'Páginas por PDF',
  pdf_fixed_example: 'Por exemplo: 5',
  pdf_every_page: 'Cada página',
  pdf_combine_selected: 'Combinar as páginas selecionadas em um só PDF',
  pdf_combine_ranges: 'Combinar todos os intervalos em um só PDF',
  pdf_ranges_format: 'Use intervalos como 1-3;5;7-9.',
  pdf_pages_chunk: 'O número de páginas por PDF deve ficar entre 1 e {1}.',
};
