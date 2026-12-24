// document-info strings in "id", in the order of locales/en/document-info.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_pdf_document_info_action: 'Simpan PDF',
  docinfo_reading: 'Membaca info PDF ini…',
  docinfo_title: 'Judul',
  docinfo_author: 'Penulis',
  docinfo_subject: 'Subjek',
  docinfo_keywords: 'Kata kunci',
  docinfo_keywords_hint: 'Pisahkan kata kunci dengan koma.',
  docinfo_cut: 'Teks ini terlalu panjang untuk ditampilkan seluruhnya. Jika diubah, hanya bagian yang terlihat di sini yang dipertahankan.',
  docinfo_about: 'Tentang PDF ini',
  docinfo_created: 'Dibuat',
  docinfo_changed: 'Diubah',
  docinfo_made_with: 'Dibuat dengan',
  web_docinfo_pages: 'Halaman',
  docinfo_version: 'Versi PDF',
  docinfo_size: 'Ukuran file',
  docinfo_not_set: 'Tidak disetel',
  docinfo_will_be_removed: 'Akan dihapus',
  docinfo_remove_all: 'Hapus semua info',
  docinfo_remove_all_hint: 'Menghapus judul, penulis, subjek, kata kunci, tanggal, dan nama aplikasi, serta info tersembunyi yang disimpan aplikasi lain di dalam PDF. Halaman, komentar, kolom formulir, dan tanda tangan dipertahankan.',
  docinfo_removing: 'Semua info akan dihapus saat PDF disimpan. Judul, penulis, subjek, atau kata kunci baru masih dapat diketik.',
  docinfo_signed_note: 'PDF ini memiliki tanda tangan digital. Menyimpan akan membuat PDF baru, dan tanda tangannya tidak akan valid di PDF tersebut. File asli tidak diubah.',
  docinfo_xmp_dropped: 'Sebagian info tambahan di PDF ini tidak dapat dibaca, jadi tidak ada di PDF baru.',
};
