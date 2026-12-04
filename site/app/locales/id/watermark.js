// watermark strings in "id", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'Tambahkan tanda air',
  pdf_watermark_action_many: { other: 'Tambahkan tanda air ke {1} PDF' },
  watermark_text: 'Teks tanda air',
  watermark_text_hint: 'Ditulis besar melintang di tengah setiap halaman',
  watermark_color: 'Warna',
  color_gray: 'Abu-abu',
  watermark_opacity: 'Opasitas',
  opacity_translucent: 'Transparan',
  opacity_semi: 'Sedang',
  opacity_opaque: 'Pekat',
  watermark_preview: 'Pratinjau',
  watermark_preview_description: 'Halaman 1 dengan tanda air',
  watermark_for_all_hint: 'Setiap PDF mendapat tanda air ini. Pratinjau menampilkan PDF pertama.',
};
