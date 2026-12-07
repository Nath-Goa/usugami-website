// merge strings in "id", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'File',
  pdf_page_mode: 'Halaman',
  pdf_page_mode_switch: 'Atur halaman satu per satu',
  pdf_file_mode_hint: 'Pindahkan PDF secara utuh ke urutan yang diinginkan.',
  pdf_page_mode_hint: 'Atur, putar, atau hapus halaman satu per satu.',
  pdf_sort_az: 'Urutkan A ke Z',
  pdf_sort_za: 'Urutkan Z ke A',
  merge_page_line: '{1}. {2}, halaman {3}',
  pdf_merge_action: 'Gabungkan PDF',
  pdf_need_two: 'Tambahkan minimal dua PDF untuk digabungkan.',
  web_adding_pdfs: 'Menambahkan PDF…',
};
