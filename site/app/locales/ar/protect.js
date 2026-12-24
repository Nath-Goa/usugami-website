// protect strings in "ar", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'إضافة كلمة مرور',
  protect_remove: 'إزالة كلمة المرور',
  protect_add_many: { zero: 'إضافة كلمة مرور إلى ملفات PDF ({1})', one: 'إضافة كلمة مرور إلى ملفات PDF ({1})', two: 'إضافة كلمة مرور إلى ملفات PDF ({1})', few: 'إضافة كلمة مرور إلى ملفات PDF ({1})', many: 'إضافة كلمة مرور إلى ملفات PDF ({1})', other: 'إضافة كلمة مرور إلى ملفات PDF ({1})' },
  protect_remove_many: { zero: 'إزالة كلمة المرور من ملفات PDF ({1})', one: 'إزالة كلمة المرور من ملفات PDF ({1})', two: 'إزالة كلمة المرور من ملفات PDF ({1})', few: 'إزالة كلمة المرور من ملفات PDF ({1})', many: 'إزالة كلمة المرور من ملفات PDF ({1})', other: 'إزالة كلمة المرور من ملفات PDF ({1})' },
  protect_again: 'أدخلها مرة أخرى',
  protect_show: 'إظهار كلمة المرور',
  protect_hide: 'إخفاء كلمة المرور',
  protect_advice: 'يمكن تخمين كلمة المرور القصيرة. لا يستطيع Usugami استعادة كلمة مرور منسية. يبقى ملفك الأصلي كما كان.',
  protect_note: 'يستطيع كل من لديه كلمة المرور أن يفتح ملف PDF ويطبعه ويغيّره، ويستطيع أيضًا إزالة كلمة المرور منه. أرسل كلمة المرور منفصلةً عن الملف.',
  protect_mismatch: 'كلمتا المرور غير متطابقتين.',
  protect_too_long: 'كلمة المرور هذه طويلة جدًا. استخدم عددًا أقل من الأحرف.',
  protect_character: 'تحتوي كلمة المرور هذه على حرف أو رمز لا يمكن استخدامه. جرّب الحروف والأرقام والرموز الشائعة.',
  protect_direction: 'إذا احتوت كلمة المرور على أحرف عربية أو عبرية، فيجب أن تبدأ بأحد هذه الأحرف وتنتهي بأحدها، ولا يمكن أن تتضمن أحرفًا لاتينية.',
  protect_remove_note: 'يحفظ نسخة تُفتح دون كلمة مرور. يبقى ملفك الأصلي كما كان.',
  protect_none: 'ملف PDF هذا بلا كلمة مرور.',
  protect_none_many: 'ملفات PDF هذه بلا كلمة مرور.',
  web_protect_shown: 'كلمة المرور كما كُتبت:',
};
