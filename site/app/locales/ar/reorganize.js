// reorganize strings in "ar", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'مثال: ‎2,5-7. أو اضغط على الصفحات أدناه.',
  web_pdf_reorganize_action: 'حفظ ملف PDF',
  reorganize_add: 'إضافة صفحات',
  reorganize_add_pdf: 'صفحات من ملف PDF',
  reorganize_add_blank: 'صفحة فارغة',
  reorganize_blank: 'فارغة',
  reorganize_page_from: 'الصفحة {1}، من {2}',
  reorganize_page_blank: 'الصفحة {1}، فارغة',
  reorganize_select_all: 'تحديد الكل',
  reorganize_select_none: 'إلغاء التحديد',
  reorganize_pages_field: 'الصفحات المحددة',
  reorganize_pages_clear: 'مسح الصفحات المحددة',
  reorganize_tap_pages: 'اضغط على الصفحات لتحديدها',
  reorganize_selected_count: 'المحدد: {1} من {2}',
  reorganize_move_hint: 'اضغط مطولًا على صفحة واسحبها لنقلها. وتُضاف الصفحات التي تضيفها بعد آخر صفحة محددة.',
  rotate_selected_left: 'تدوير الصفحات المحددة إلى اليسار',
  rotate_selected_right: 'تدوير الصفحات المحددة إلى اليمين',
  remove_selected_pages: { zero: 'إزالة الصفحات المحددة ({1})', one: 'إزالة الصفحات المحددة ({1})', two: 'إزالة الصفحات المحددة ({1})', few: 'إزالة الصفحات المحددة ({1})', many: 'إزالة الصفحات المحددة ({1})', other: 'إزالة الصفحات المحددة ({1})' },
  web_adding_pages: 'جارٍ إضافة الصفحات…',
};
