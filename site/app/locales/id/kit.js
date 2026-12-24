// kit strings in "id", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1}: {2}',
  file_name: 'Nama file',
  pdf_page_number: 'Halaman {1}',
  move_page_earlier: 'Pindahkan halaman {1} ke posisi sebelumnya',
  move_page_later: 'Pindahkan halaman {1} ke posisi berikutnya',
  compressed_from: 'Dikompres dari {1} ({2}% lebih kecil)',
  original_kept: 'Sudah ringkas: file asli dipertahankan',
  gray_color_left: { other: '{1} halaman masih berwarna sebagian: {2}' },
  web_drop_hint: 'Atau seret file ke sini',
  web_files_unreadable: { other: 'Tidak dapat membaca {1} file.' },
  web_page_moved: 'Dipindahkan ke posisi {1} dari {2}',
  web_reorder_hint: 'Untuk memindahkannya, tekan Ctrl dan tombol panah, atau tarik.',
  web_file_name_for: 'Nama file untuk {1}',
  web_open_blocked: 'Browser Anda memblokir tab baru. Izinkan pop-up untuk situs ini, atau simpan file sebagai gantinya.',
  web_share_failed: 'Tidak dapat membagikan dari browser ini. Simpan file sebagai gantinya.',
  web_zip_download: 'Simpan ZIP ke Download',
  web_zip_ready: 'File ZIP sudah siap.',
  web_print_preparing: 'Menyiapkan halaman untuk dicetak…',
  web_sheet_close: 'Tutup',
};
