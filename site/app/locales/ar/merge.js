// merge strings in "ar", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'الملفات',
  pdf_page_mode: 'الصفحات',
  pdf_page_mode_switch: 'ترتيب الصفحات المنفردة',
  pdf_file_mode_hint: 'رتب ملفات PDF كاملة بالترتيب الذي تريده.',
  pdf_page_mode_hint: 'رتب الصفحات المنفردة أو أدرها أو أزلها.',
  pdf_sort_az: 'ترتيب أبجدي',
  pdf_sort_za: 'ترتيب أبجدي عكسي',
  merge_page_line: '{1}. {2}، الصفحة {3}',
  pdf_merge_action: 'دمج ملفات PDF',
  pdf_need_two: 'أضف ملفي PDF على الأقل للدمج.',
  web_adding_pdfs: 'جارٍ إضافة ملفات PDF…',
};
