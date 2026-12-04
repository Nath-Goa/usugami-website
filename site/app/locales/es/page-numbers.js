// page-numbers strings in "es", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'Numerar páginas',
  pdf_page_numbers_action_many: { one: 'Numerar las páginas de {1} PDF', many: 'Numerar las páginas de {1} PDF', other: 'Numerar las páginas de {1} PDF' },
  page_numbers_position: 'Posición',
  position_top_left: 'Arriba a la izquierda',
  position_top_center: 'Arriba en el centro',
  position_top_right: 'Arriba a la derecha',
  position_bottom_left: 'Abajo a la izquierda',
  position_bottom_center: 'Abajo en el centro',
  position_bottom_right: 'Abajo a la derecha',
  page_numbers_size: 'Tamaño',
  number_size_small: 'Pequeño',
  number_size_medium: 'Mediano',
  number_size_large: 'Grande',
  page_numbers_skip: 'Páginas sin número',
  page_numbers_skip_hint: 'Opcional. Por ejemplo: 1 o 1-2,5',
  page_numbers_note: 'Cada página conserva su propio número: si la página 1 no lleva número, la página 2 lleva el 2.',
  page_numbers_all_skipped: 'Deja al menos una página con número.',
  page_numbers_for_all_hint: 'Todos los PDF se numeran igual. Las páginas sin número se omiten en cada PDF que las tenga.',
  batch_nothing_to_number: { one: 'No queda ninguna página que numerar en {2}, así que se dejó fuera.', many: 'No queda ninguna página que numerar en {1} PDF, así que se dejaron fuera: {2}.', other: 'No queda ninguna página que numerar en {1} PDF, así que se dejaron fuera: {2}.' },
};
