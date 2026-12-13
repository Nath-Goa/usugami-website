// page-numbers strings in "ar", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'إضافة أرقام الصفحات',
  pdf_page_numbers_action_many: { zero: 'إضافة أرقام الصفحات إلى ملفات PDF ({1})', one: 'إضافة أرقام الصفحات إلى ملفات PDF ({1})', two: 'إضافة أرقام الصفحات إلى ملفات PDF ({1})', few: 'إضافة أرقام الصفحات إلى ملفات PDF ({1})', many: 'إضافة أرقام الصفحات إلى ملفات PDF ({1})', other: 'إضافة أرقام الصفحات إلى ملفات PDF ({1})' },
  page_numbers_position: 'الموضع',
  position_top_left: 'أعلى اليسار',
  position_top_center: 'أعلى الوسط',
  position_top_right: 'أعلى اليمين',
  position_bottom_left: 'أسفل اليسار',
  position_bottom_center: 'أسفل الوسط',
  position_bottom_right: 'أسفل اليمين',
  page_numbers_size: 'الحجم',
  number_size_small: 'صغير',
  number_size_medium: 'متوسط',
  number_size_large: 'كبير',
  page_numbers_skip: 'الصفحات المراد تخطيها',
  page_numbers_skip_hint: 'اختياري. مثال: ‎1 أو ‎1-2,5',
  page_numbers_note: 'تحتفظ كل صفحة برقمها: إذا تخطيت الصفحة 1، تحمل الصفحة 2 الرقم 2.',
  page_numbers_all_skipped: 'اترك صفحة واحدة على الأقل لترقيمها.',
  page_numbers_for_all_hint: 'يُرقَّم كل ملف PDF بالطريقة نفسها. وتُتخطى الصفحات المحددة في كل ملف توجد فيه.',
  batch_nothing_to_number: { zero: 'لم تبق أي صفحة للترقيم في {1} من ملفات PDF، لذا تم استبعادها: {2}.', one: 'لم تبق أي صفحة للترقيم في {2}، لذا تم استبعاده.', two: 'لم تبق أي صفحة للترقيم في ملفي PDF، لذا تم استبعادهما: {2}.', few: 'لم تبق أي صفحة للترقيم في {1} من ملفات PDF، لذا تم استبعادها: {2}.', many: 'لم تبق أي صفحة للترقيم في {1} من ملفات PDF، لذا تم استبعادها: {2}.', other: 'لم تبق أي صفحة للترقيم في {1} من ملفات PDF، لذا تم استبعادها: {2}.' },
};
