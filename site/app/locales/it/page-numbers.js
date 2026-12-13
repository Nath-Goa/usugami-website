// page-numbers strings in "it", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'Numera le pagine',
  pdf_page_numbers_action_many: { one: 'Numera le pagine di {1} PDF', many: 'Numera le pagine di {1} PDF', other: 'Numera le pagine di {1} PDF' },
  page_numbers_position: 'Posizione',
  position_top_left: 'In alto a sinistra',
  position_top_center: 'In alto al centro',
  position_top_right: 'In alto a destra',
  position_bottom_left: 'In basso a sinistra',
  position_bottom_center: 'In basso al centro',
  position_bottom_right: 'In basso a destra',
  page_numbers_size: 'Dimensione',
  number_size_small: 'Piccola',
  number_size_medium: 'Media',
  number_size_large: 'Grande',
  page_numbers_skip: 'Pagine da saltare',
  page_numbers_skip_hint: 'Facoltativo. Ad esempio: 1 o 1-2,5',
  page_numbers_note: 'Ogni pagina mantiene il proprio numero: se salti la pagina 1, la pagina 2 resta comunque numerata 2.',
  page_numbers_all_skipped: 'Lascia almeno una pagina da numerare.',
  page_numbers_for_all_hint: 'Tutti i PDF vengono numerati allo stesso modo. Le pagine da saltare vengono saltate in ogni PDF che le ha.',
  batch_nothing_to_number: { one: 'Nessuna pagina da numerare in {2}, quindi è stato escluso.', many: 'Nessuna pagina da numerare in {1} PDF, quindi sono stati esclusi: {2}.', other: 'Nessuna pagina da numerare in {1} PDF, quindi sono stati esclusi: {2}.' },
};
