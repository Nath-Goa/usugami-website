// sign strings in "id", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'Tanda tangani PDF',
  sign_signature: 'Tanda tangan',
  sign_draw: 'Buat tanda tangan',
  sign_change: 'Ganti tanda tangan',
  sign_note: 'Tanda tangan Anda ditambahkan ke halaman sebagai gambar. Ini bukan tanda tangan digital bersertifikat.',
  sign_pad: 'Area tanda tangan',
  sign_pad_hint: 'Buat tanda tangan di atas garis dengan jari.',
  sign_ink: 'Tinta',
  sign_clear: 'Hapus',
  sign_page: 'Halaman untuk ditandatangani',
  sign_place: 'Letakkan tanda tangan',
  sign_place_hint: 'Tarik tanda tangan, atau ketuk tempat untuk meletakkannya.',
  sign_preview_description: 'Tanda tangan Anda di halaman {1}',
  sign_size_description: 'Ukuran tanda tangan',
  sign_move_left: 'Geser tanda tangan ke kiri',
  sign_move_up: 'Geser tanda tangan ke atas',
  sign_move_down: 'Geser tanda tangan ke bawah',
  sign_move_right: 'Geser tanda tangan ke kanan',
  web_sign_pad_hint: 'Buat tanda tangan di atas garis dengan mouse, pena, atau jari.',
  web_sign_place_hint: 'Tarik tanda tangan, atau klik tempat untuk meletakkannya.',
  web_sign_keys_hint: 'Tombol panah menggesernya.',
  web_sign_size_value: '{1}%',
};
