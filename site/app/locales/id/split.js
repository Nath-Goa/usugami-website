// split strings in "id", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'Pisahkan PDF',
  pdf_selected: 'Halaman terpilih',
  pdf_selected_hint: 'Contoh: 1,3,5-8. Ketuk pratinjau halaman untuk memilihnya.',
  pdf_custom: 'Rentang kustom',
  pdf_custom_hint: 'Contoh: 1-3;5-7;9',
  pdf_fixed: 'Bagian tetap',
  pdf_fixed_hint: 'Halaman per PDF',
  pdf_fixed_example: 'Contoh: 5',
  pdf_every_page: 'Tiap halaman',
  pdf_combine_selected: 'Gabungkan halaman terpilih menjadi satu PDF',
  pdf_combine_ranges: 'Gabungkan semua rentang menjadi satu PDF',
  pdf_ranges_format: 'Gunakan rentang seperti 1-3;5;7-9.',
  pdf_pages_chunk: 'Jumlah halaman per PDF harus antara 1 dan {1}.',
};
