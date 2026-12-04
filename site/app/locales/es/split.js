// split strings in "es", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'Dividir PDF',
  pdf_selected: 'Páginas seleccionadas',
  pdf_selected_hint: 'Por ejemplo: 1,3,5-8. Toca las vistas previas de las páginas para seleccionarlas.',
  pdf_custom: 'Rangos a medida',
  pdf_custom_hint: 'Por ejemplo: 1-3;5-7;9',
  pdf_fixed: 'Bloques fijos',
  pdf_fixed_hint: 'Páginas por PDF',
  pdf_fixed_example: 'Por ejemplo: 5',
  pdf_every_page: 'Cada página',
  pdf_combine_selected: 'Combinar las páginas seleccionadas en un PDF',
  pdf_combine_ranges: 'Combinar todos los rangos en un PDF',
  pdf_ranges_format: 'Usa rangos como 1-3;5;7-9.',
  pdf_pages_chunk: 'El número de páginas por PDF debe estar entre 1 y {1}.',
};
