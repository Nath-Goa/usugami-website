// kit strings in "id", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  option_value: '{1}: {2}',
  file_name: 'Nama file',
  pdf_page_number: 'Halaman {1}',
  move_page_earlier: 'Pindahkan halaman {1} ke posisi sebelumnya',
  move_page_later: 'Pindahkan halaman {1} ke posisi berikutnya',
  compressed_from: 'Dikompres dari {1} ({2}% lebih kecil)',
  original_kept: 'Sudah ringkas: file asli dipertahankan',
  gray_color_left: { other: '{1} halaman masih berwarna sebagian: {2}' },
};
