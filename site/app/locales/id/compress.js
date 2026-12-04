// compress strings in "id", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'Kompres PDF',
  pdf_compress_action_many: { other: 'Kompres {1} PDF' },
  pdf_compress_note: 'Teks dan grafis tetap tajam. Gambar diperkecil jika dapat menghemat ruang.',
  compression_for_all: 'Kompresi untuk semua PDF',
  compression_for_all_hint: 'Ubah salah satu di bawah untuk memberinya tingkat tersendiri.',
  pdf_no_reduction: 'PDF ini sudah ringkas; ukuran aslinya dipertahankan.',
  pdf_not_smaller: 'PDF ini tidak dapat diperkecil lagi.',
  batch_not_smaller: { other: '{1} PDF tidak dapat diperkecil lagi: {2}.' },
  compress_gray: 'Hitam putih',
  compress_gray_detail: 'Ubah warna menjadi skala abu-abu',
  compress_gray_detail_many: 'Ubah warna semua PDF menjadi skala abu-abu',
  pdf_gray_not_smaller: 'PDF ini sekarang hitam putih, tetapi tidak dapat diperkecil lagi.',
  batch_gray_not_smaller: { other: '{1} PDF sekarang hitam putih, tetapi tidak dapat diperkecil lagi: {2}.' },
  pdf_gray_partial: 'Beberapa bagian PDF ini tidak dapat dijadikan abu-abu dan masih berwarna.',
  batch_gray_partial: { other: 'Beberapa bagian dari {1} PDF tidak dapat dijadikan abu-abu dan masih berwarna: {2}.' },
};
