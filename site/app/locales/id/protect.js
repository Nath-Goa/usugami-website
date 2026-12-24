// protect strings in "id", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'Tambahkan sandi',
  protect_remove: 'Hapus sandi',
  protect_add_many: { other: 'Tambahkan sandi ke {1} PDF' },
  protect_remove_many: { other: 'Hapus sandi dari {1} PDF' },
  protect_again: 'Ketik sekali lagi',
  protect_show: 'Tampilkan sandi',
  protect_hide: 'Sembunyikan sandi',
  protect_advice: 'Sandi yang pendek bisa ditebak. Usugami tidak dapat memulihkan sandi yang terlupa. File asli Anda tetap seperti semula.',
  protect_note: 'Siapa pun yang memiliki sandi dapat membuka, mencetak, dan mengubah PDF, serta dapat menghapus sandinya lagi. Kirim sandi secara terpisah dari file.',
  protect_mismatch: 'Sandi tidak cocok.',
  protect_too_long: 'Sandi ini terlalu panjang. Gunakan lebih sedikit karakter.',
  protect_character: 'Sandi ini berisi karakter yang tidak dapat digunakan. Coba huruf, angka, dan simbol umum.',
  protect_direction: 'Sandi dengan huruf Arab atau Ibrani harus diawali dan diakhiri dengan salah satu huruf tersebut, dan tidak boleh berisi huruf Latin.',
  protect_remove_note: 'Menyimpan salinan yang dapat dibuka tanpa sandi. File asli Anda tetap seperti semula.',
  protect_none: 'PDF ini tidak memiliki sandi.',
  protect_none_many: 'Semua PDF ini tidak memiliki sandi.',
  web_protect_shown: 'Sandi yang diketik:',
};
