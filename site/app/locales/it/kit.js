// kit strings in "it", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1}: {2}',
  file_name: 'Nome del file',
  pdf_page_number: 'Pagina {1}',
  move_page_earlier: 'Sposta la pagina {1} prima',
  move_page_later: 'Sposta la pagina {1} dopo',
  compressed_from: 'Compresso da {1} ({2}% in meno)',
  original_kept: 'Già compatto: mantenuto l\'originale',
  gray_color_left: { one: 'La pagina {2} è ancora in parte a colori', many: '{1} pagine sono ancora in parte a colori: {2}', other: '{1} pagine sono ancora in parte a colori: {2}' },
  web_drop_hint: 'Oppure trascina qui i file',
  web_files_unreadable: { one: 'Impossibile leggere {1} file.', many: 'Impossibile leggere {1} file.', other: 'Impossibile leggere {1} file.' },
  web_page_moved: 'Nuova posizione: {1} di {2}',
  web_reorder_hint: 'Per cambiare l\'ordine, premi Ctrl e un tasto freccia, oppure trascina.',
  web_file_name_for: 'Nome del file per {1}',
  web_open_blocked: 'Il browser ha bloccato la nuova scheda. Consenti i pop-up per questo sito, oppure salva il file.',
  web_share_failed: 'Impossibile condividere da questo browser. Salva il file.',
  web_zip_download: 'Salva ZIP in Download',
  web_zip_ready: 'Il file ZIP è pronto.',
  web_print_preparing: 'Preparazione delle pagine per la stampa…',
  web_sheet_close: 'Chiudi',
};
