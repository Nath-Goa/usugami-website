// kit strings in "es", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1}: {2}',
  file_name: 'Nombre del archivo',
  pdf_page_number: 'Página {1}',
  move_page_earlier: 'Mover la página {1} una posición antes',
  move_page_later: 'Mover la página {1} una posición después',
  compressed_from: 'Comprimido desde {1} (un {2} % más pequeño)',
  original_kept: 'Ya es compacto: se conservó el original',
  gray_color_left: { one: 'La página {2} aún tiene partes en color', many: '{1} páginas aún tienen partes en color: {2}', other: '{1} páginas aún tienen partes en color: {2}' },
  web_drop_hint: 'O suelta los archivos aquí',
  web_files_unreadable: { one: 'No se pudo leer {1} archivo.', many: 'No se pudieron leer {1} archivos.', other: 'No se pudieron leer {1} archivos.' },
  web_page_moved: 'Nueva posición: {1} de {2}',
  web_reorder_hint: 'Para cambiar el orden, presiona Ctrl y una tecla de flecha, o arrastra.',
  web_file_name_for: 'Nombre del archivo de {1}',
  web_open_blocked: 'Tu navegador bloqueó la pestaña nueva. Permite las ventanas emergentes de este sitio o, en su lugar, guarda el archivo.',
  web_share_failed: 'No se pudo compartir desde este navegador. Guarda el archivo en su lugar.',
  web_zip_download: 'Guardar ZIP en Descargas',
  web_zip_ready: 'El archivo ZIP está listo.',
  web_print_preparing: 'Preparando las páginas para imprimir…',
  web_sheet_close: 'Cerrar',
};
