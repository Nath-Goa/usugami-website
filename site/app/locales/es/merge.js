// merge strings in "es", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'Archivos',
  pdf_page_mode: 'Páginas',
  pdf_page_mode_switch: 'Ordenar páginas individuales',
  pdf_file_mode_hint: 'Coloca los PDF completos en el orden que quieras.',
  pdf_page_mode_hint: 'Ordena, gira o quita páginas individuales.',
  pdf_sort_az: 'Ordenar de la A a la Z',
  pdf_sort_za: 'Ordenar de la Z a la A',
  merge_page_line: '{1}. {2}, página {3}',
  pdf_merge_action: 'Unir PDF',
  pdf_need_two: 'Añade al menos dos PDF para unirlos.',
  web_adding_pdfs: 'Añadiendo PDF…',
};
