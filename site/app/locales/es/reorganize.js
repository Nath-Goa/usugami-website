// reorganize strings in "es", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'Por ejemplo: 2,5-7. O toca las páginas de abajo.',
  web_pdf_reorganize_action: 'Guardar PDF',
  reorganize_add: 'Añadir páginas',
  reorganize_add_pdf: 'Páginas de un PDF',
  reorganize_add_blank: 'Página en blanco',
  reorganize_blank: 'En blanco',
  reorganize_page_from: 'Página {1}, de {2}',
  reorganize_page_blank: 'Página {1}, en blanco',
  reorganize_select_all: 'Seleccionar todo',
  reorganize_select_none: 'Deseleccionar todo',
  reorganize_pages_field: 'Páginas seleccionadas',
  reorganize_pages_clear: 'Borrar la selección de páginas',
  reorganize_tap_pages: 'Toca las páginas para seleccionarlas',
  reorganize_selected_count: 'Seleccionadas: {1} de {2}',
  reorganize_move_hint: 'Mantén presionada una página y arrástrala para moverla. Las páginas que añadas van después de la última página seleccionada.',
  rotate_selected_left: 'Girar las páginas seleccionadas a la izquierda',
  rotate_selected_right: 'Girar las páginas seleccionadas a la derecha',
  remove_selected_pages: { one: 'Quitar {1} página', many: 'Quitar {1} páginas', other: 'Quitar {1} páginas' },
  web_adding_pages: 'Añadiendo páginas…',
};
