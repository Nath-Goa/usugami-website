// kit strings in "ar", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1}: {2}',
  file_name: 'اسم الملف',
  pdf_page_number: 'الصفحة {1}',
  move_page_earlier: 'تقديم الصفحة {1} في الترتيب',
  move_page_later: 'تأخير الصفحة {1} في الترتيب',
  compressed_from: 'تم الضغط من {1} (أصغر بنسبة {2}%)',
  original_kept: 'مضغوط بالفعل: تم الإبقاء على الأصل',
  gray_color_left: { zero: 'ما زالت {1} صفحة ملونة جزئيًا: ‎{2}', one: 'ما زالت الصفحة ‎{2} ملونة جزئيًا', two: 'ما زالت صفحتان ملونتين جزئيًا: ‎{2}', few: 'ما زالت {1} صفحات ملونة جزئيًا: ‎{2}', many: 'ما زالت {1} صفحةً ملونة جزئيًا: ‎{2}', other: 'ما زالت {1} صفحة ملونة جزئيًا: ‎{2}' },
  web_drop_hint: 'أو أسقط الملفات هنا',
  web_files_unreadable: { zero: 'تعذرت قراءة {1} ملف.', one: 'تعذرت قراءة {1} ملف.', two: 'تعذرت قراءة {1} ملفين.', few: 'تعذرت قراءة {1} ملفات.', many: 'تعذرت قراءة {1} ملفًا.', other: 'تعذرت قراءة {1} ملف.' },
  web_page_moved: 'الموضع الجديد: {1} من {2}',
  web_reorder_hint: 'للنقل، اضغط Ctrl مع مفتاح سهم، أو اسحب.',
  web_file_name_for: 'اسم الملف لـ«{1}»',
  web_open_blocked: 'حظر المتصفح علامة التبويب الجديدة. اسمح بالنوافذ المنبثقة لهذا الموقع، أو احفظ الملف بدلًا من ذلك.',
  web_share_failed: 'تعذرت المشاركة من هذا المتصفح. احفظ الملف بدلًا من ذلك.',
  web_zip_download: 'حفظ ملف ZIP في التنزيلات',
  web_zip_ready: 'ملف ZIP جاهز.',
  web_print_preparing: 'جارٍ تجهيز الصفحات للطباعة…',
  web_sheet_close: 'إغلاق',
};
