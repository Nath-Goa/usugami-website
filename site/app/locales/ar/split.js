// split strings in "ar", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'تقسيم ملف PDF',
  pdf_selected: 'الصفحات المحددة',
  pdf_selected_hint: 'مثال: ‎1,3,5-8. اضغط على معاينات الصفحات لتحديدها.',
  pdf_custom: 'نطاقات مخصصة',
  pdf_custom_hint: 'مثال: ‎1-3;5-7;9',
  pdf_fixed: 'أجزاء ثابتة الحجم',
  pdf_fixed_hint: 'عدد الصفحات في كل ملف PDF',
  pdf_fixed_example: 'مثال: 5',
  pdf_every_page: 'كل صفحة',
  pdf_combine_selected: 'دمج الصفحات المحددة في ملف PDF واحد',
  pdf_combine_ranges: 'دمج كل النطاقات في ملف PDF واحد',
  pdf_ranges_format: 'استخدم نطاقات مثل ‎1-3;5;7-9.',
  pdf_pages_chunk: 'يجب أن يكون عدد الصفحات في كل ملف PDF بين 1 و{1}.',
};
