// page-numbers strings in "id", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'Tambahkan nomor halaman',
  pdf_page_numbers_action_many: { other: 'Tambahkan nomor halaman ke {1} PDF' },
  page_numbers_position: 'Posisi',
  position_top_left: 'Kiri atas',
  position_top_center: 'Tengah atas',
  position_top_right: 'Kanan atas',
  position_bottom_left: 'Kiri bawah',
  position_bottom_center: 'Tengah bawah',
  position_bottom_right: 'Kanan bawah',
  page_numbers_size: 'Ukuran',
  number_size_small: 'Kecil',
  number_size_medium: 'Sedang',
  number_size_large: 'Besar',
  page_numbers_skip: 'Halaman yang dilewati',
  page_numbers_skip_hint: 'Opsional. Contoh: 1 atau 1-2,5',
  page_numbers_note: 'Setiap halaman tetap memakai nomornya sendiri: jika halaman 1 dilewati, halaman 2 diberi nomor 2.',
  page_numbers_all_skipped: 'Sisakan setidaknya satu halaman untuk diberi nomor.',
  page_numbers_for_all_hint: 'Setiap PDF diberi nomor dengan cara yang sama. Halaman yang dilewati tidak diberi nomor di setiap PDF yang memilikinya.',
  batch_nothing_to_number: { other: 'Tidak ada halaman tersisa untuk diberi nomor dalam {1} PDF, jadi PDF tersebut tidak disertakan: {2}.' },
};
