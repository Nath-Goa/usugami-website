// reorganize strings in "it", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'Ad esempio: 2,5-7. Oppure tocca le pagine qui sotto.',
  web_pdf_reorganize_action: 'Salva PDF',
  reorganize_add: 'Aggiungi pagine',
  reorganize_add_pdf: 'Pagine da un PDF',
  reorganize_add_blank: 'Pagina vuota',
  reorganize_blank: 'Vuota',
  reorganize_page_from: 'Pagina {1}, da {2}',
  reorganize_page_blank: 'Pagina {1}, vuota',
  reorganize_select_all: 'Seleziona tutto',
  reorganize_select_none: 'Deseleziona tutto',
  reorganize_pages_field: 'Pagine selezionate',
  reorganize_pages_clear: 'Cancella la selezione delle pagine',
  reorganize_tap_pages: 'Tocca le pagine per selezionarle',
  reorganize_selected_count: 'Selezionate: {1} di {2}',
  reorganize_move_hint: 'Tieni premuta una pagina e trascinala per spostarla. Le pagine che aggiungi vanno dopo l\'ultima pagina selezionata.',
  rotate_selected_left: 'Ruota a sinistra le pagine selezionate',
  rotate_selected_right: 'Ruota a destra le pagine selezionate',
  remove_selected_pages: { one: 'Rimuovi {1} pagina', many: 'Rimuovi {1} pagine', other: 'Rimuovi {1} pagine' },
  web_adding_pages: 'Aggiunta delle pagine…',
};
