// kit strings in "de", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1}: {2}',
  file_name: 'Dateiname',
  pdf_page_number: 'Seite {1}',
  move_page_earlier: 'Seite {1} nach vorne verschieben',
  move_page_later: 'Seite {1} nach hinten verschieben',
  compressed_from: 'Komprimiert, vorher {1} ({2} % kleiner)',
  original_kept: 'Bereits kompakt: Das Original wurde beibehalten',
  gray_color_left: { one: 'Seite {2} ist noch teilweise farbig', other: '{1} Seiten sind noch teilweise farbig: {2}' },
  web_drop_hint: 'Oder Dateien hier ablegen',
  web_files_unreadable: { one: '{1} Datei konnte nicht gelesen werden.', other: '{1} Dateien konnten nicht gelesen werden.' },
  web_page_moved: 'Auf Position {1} von {2} verschoben',
  web_reorder_hint: 'Zum Verschieben drücke Strg und eine Pfeiltaste, oder ziehe sie.',
  web_file_name_for: 'Dateiname für {1}',
  web_open_blocked: 'Dein Browser hat den neuen Tab blockiert. Erlaube Pop-ups für diese Website oder speichere stattdessen die Datei.',
  web_share_failed: 'Aus diesem Browser konnte nicht geteilt werden. Speichere stattdessen die Datei.',
  web_zip_download: 'ZIP in Downloads speichern',
  web_zip_ready: 'Die ZIP-Datei ist fertig.',
  web_print_preparing: 'Seiten werden zum Drucken vorbereitet…',
  web_sheet_close: 'Schließen',
};
