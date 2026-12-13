// watermark strings in "ar", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'إضافة علامة مائية',
  pdf_watermark_action_many: { zero: 'إضافة علامة مائية إلى ملفات PDF ({1})', one: 'إضافة علامة مائية إلى ملفات PDF ({1})', two: 'إضافة علامة مائية إلى ملفات PDF ({1})', few: 'إضافة علامة مائية إلى ملفات PDF ({1})', many: 'إضافة علامة مائية إلى ملفات PDF ({1})', other: 'إضافة علامة مائية إلى ملفات PDF ({1})' },
  watermark_text: 'نص العلامة المائية',
  watermark_text_hint: 'يُكتب بحجم كبير في منتصف كل صفحة',
  watermark_color: 'اللون',
  color_gray: 'رمادي',
  watermark_opacity: 'العتامة',
  opacity_translucent: 'شفاف',
  opacity_semi: 'شبه معتم',
  opacity_opaque: 'معتم',
  watermark_preview: 'معاينة',
  watermark_preview_description: 'الصفحة 1 مع العلامة المائية',
  watermark_for_all_hint: 'تُضاف هذه العلامة المائية إلى كل ملف PDF. وتعرض المعاينة أول ملف.',
};
