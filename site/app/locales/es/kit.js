// kit strings in "es", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  option_value: '{1}: {2}',
  file_name: 'Nombre del archivo',
  pdf_page_number: 'Página {1}',
  move_page_earlier: 'Mover la página {1} una posición antes',
  move_page_later: 'Mover la página {1} una posición después',
  compressed_from: 'Comprimido desde {1} (un {2} % más pequeño)',
  original_kept: 'Ya es compacto: se conservó el original',
  gray_color_left: { one: 'La página {2} aún tiene partes en color', many: '{1} páginas aún tienen partes en color: {2}', other: '{1} páginas aún tienen partes en color: {2}' },
};
