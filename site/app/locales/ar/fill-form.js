// fill-form strings in "ar", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'اضغط على حقل مميّز أو اختره أدناه. تبقى الحقول قابلة للتعديل في النسخة المحفوظة.',
  form_none: 'لا توجد حقول نصية أو مربعات اختيار قابلة للتعديل. للكتابة على صورة ممسوحة ضوئيًا أو ملف PDF مسطّح، استخدم القراءة والتعليق التوضيحي.',
  form_xfa: 'يستخدم هذا النموذج تنسيق XFA. لا يستطيع Usugami تعبئته. اطلب نموذج PDF قياسيًا (AcroForm).',
  form_field: 'الحقل {1}',
  form_marked: 'تحتوي على حقول قابلة للتعديل',
  form_page: 'النموذج في الصفحة {1}',
  form_no_fields_here: 'لا توجد حقول قابلة للتعديل في هذه الصفحة. اختر صفحة عليها نقطة.',
};
