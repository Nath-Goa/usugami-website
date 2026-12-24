// reorganize strings in "id", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'Contoh: 2,5-7. Atau ketuk halaman di bawah.',
  web_pdf_reorganize_action: 'Simpan PDF',
  reorganize_add: 'Tambahkan halaman',
  reorganize_add_pdf: 'Halaman dari PDF',
  reorganize_add_blank: 'Halaman kosong',
  reorganize_blank: 'Kosong',
  reorganize_page_from: 'Halaman {1}, dari {2}',
  reorganize_page_blank: 'Halaman {1}, kosong',
  reorganize_select_all: 'Pilih semua',
  reorganize_select_none: 'Batalkan pilihan',
  reorganize_pages_field: 'Halaman yang dipilih',
  reorganize_pages_clear: 'Kosongkan pilihan halaman',
  reorganize_tap_pages: 'Ketuk halaman untuk memilihnya',
  reorganize_selected_count: 'Dipilih: {1} dari {2}',
  reorganize_move_hint: 'Sentuh lama halaman, lalu tarik untuk memindahkannya. Halaman yang ditambahkan diletakkan setelah halaman terakhir yang dipilih.',
  rotate_selected_left: 'Putar halaman yang dipilih ke kiri',
  rotate_selected_right: 'Putar halaman yang dipilih ke kanan',
  remove_selected_pages: { other: 'Hapus {1} halaman' },
  web_adding_pages: 'Menambahkan halaman…',
};
