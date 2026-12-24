// fill-form strings in "id", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-in/strings.xml (node tools/import-strings.mjs id); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'Ketuk kolom yang disorot atau pilih di bawah. Kolom tetap bisa diedit dalam salinan yang disimpan.',
  form_none: 'Tidak ada kolom yang bisa diisi Usugami. Untuk menulis di hasil pindai atau PDF datar, gunakan Baca dan beri anotasi.',
  form_left_out: { other: '{1} kolom tidak bisa diisi dengan Usugami. Kolom tersebut mungkin hanya-baca, kolom sandi, tanda tangan, atau tombol.' },
  form_xfa: 'Formulir ini memakai XFA. Usugami tidak bisa mengisinya. Minta formulir PDF standar (AcroForm).',
  form_field: 'Kolom {1}',
  form_option: 'Opsi {1}',
  form_no_answer: 'Tanpa jawaban',
  form_marked: 'Ada kolom yang bisa diedit',
  form_page: 'Formulir di halaman {1}',
  form_no_fields_here: 'Tidak ada kolom yang bisa diedit di halaman ini. Pilih halaman bertanda titik.',
};
