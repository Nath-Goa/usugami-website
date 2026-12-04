// flatten strings in "id", in the order of locales/en/flatten.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_flatten_action: 'Ratakan PDF',
  pdf_flatten_action_many: { other: 'Ratakan {1} PDF' },
  flatten_note: 'Kolom formulir, komentar, dan coretan menjadi bagian dari halaman, sehingga tidak dapat diubah atau diisi lagi. Link tetap berfungsi.',
  flatten_nothing: 'PDF ini tidak memiliki kolom formulir atau komentar untuk diratakan.',
  flatten_xfa_only: 'Formulir di PDF ini adalah formulir XFA dinamis, yang tidak dapat diratakan oleh Usugami.',
  flatten_xfa_only_many: 'Formulir di semua PDF ini adalah formulir XFA dinamis, yang tidak dapat diratakan oleh Usugami.',
  flatten_xfa_dropped: 'Formulir XFA dinamis di PDF ini telah dihapus. Kolom formulir dan komentar lainnya telah diratakan.',
  flatten_xfa_dropped_many: 'Formulir XFA dinamis di semua PDF ini telah dihapus. Kolom formulir dan komentar lainnya telah diratakan.',
  flatten_fields_kept: { other: '{1} kolom formulir berisi teks yang tidak dapat digambar Usugami dengan font formulirnya, sehingga dibiarkan tetap dapat diisi agar teks itu tidak hilang.' },
  flatten_fields_kept_many: 'Beberapa kolom formulir berisi teks yang tidak dapat digambar Usugami dengan font formulirnya, sehingga dibiarkan tetap dapat diisi agar teks itu tidak hilang.',
  batch_nothing_to_flatten: { other: '{1} PDF tidak memiliki kolom formulir atau komentar untuk diratakan, jadi tidak disertakan: {2}.' },
};
