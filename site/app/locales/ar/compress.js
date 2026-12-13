// compress strings in "ar", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'ضغط ملف PDF',
  pdf_compress_action_many: { zero: 'ضغط ملفات PDF ({1})', one: 'ضغط ملفات PDF ({1})', two: 'ضغط ملفات PDF ({1})', few: 'ضغط ملفات PDF ({1})', many: 'ضغط ملفات PDF ({1})', other: 'ضغط ملفات PDF ({1})' },
  pdf_compress_note: 'يبقى النص والرسومات واضحين، ويتم تصغير الصور حيثما كان ذلك يوفر مساحة.',
  compression_for_all: 'الضغط لكل ملفات PDF',
  compression_for_all_hint: 'اختر مستوى مختلفًا لأحد الملفات أدناه ليحصل على مستوى خاص به.',
  pdf_no_reduction: 'هذا الملف مضغوط بالفعل، لذا تم الإبقاء على حجمه الأصلي.',
  pdf_not_smaller: 'تعذر تصغير حجم ملف PDF هذا أكثر.',
  batch_not_smaller: { zero: 'تعذر تصغير حجم {1} من ملفات PDF أكثر: {2}.', one: 'تعذر تصغير حجم {2} أكثر.', two: 'تعذر تصغير حجم ملفي PDF أكثر: {2}.', few: 'تعذر تصغير حجم {1} ملفات PDF أكثر: {2}.', many: 'تعذر تصغير حجم {1} ملفًا بصيغة PDF أكثر: {2}.', other: 'تعذر تصغير حجم {1} ملف PDF أكثر: {2}.' },
  compress_gray: 'أبيض وأسود',
  compress_gray_detail: 'تحويل الألوان إلى درجات الرمادي',
  compress_gray_detail_many: 'تحويل ألوان كل ملفات PDF إلى درجات الرمادي',
  pdf_gray_not_smaller: 'أصبح ملف PDF هذا بالأبيض والأسود، لكن تعذر تصغير حجمه أكثر.',
  batch_gray_not_smaller: { zero: 'أصبح {1} من ملفات PDF بالأبيض والأسود، لكن تعذر تصغير حجمها أكثر: {2}.', one: 'أصبح {2} بالأبيض والأسود، لكن تعذر تصغير حجمه أكثر.', two: 'أصبح ملفا PDF بالأبيض والأسود، لكن تعذر تصغير حجمهما أكثر: {2}.', few: 'أصبحت {1} ملفات PDF بالأبيض والأسود، لكن تعذر تصغير حجمها أكثر: {2}.', many: 'أصبح {1} من ملفات PDF بالأبيض والأسود، لكن تعذر تصغير حجمها أكثر: {2}.', other: 'أصبح {1} من ملفات PDF بالأبيض والأسود، لكن تعذر تصغير حجمها أكثر: {2}.' },
  pdf_gray_partial: 'تعذر تحويل بعض أجزاء ملف PDF هذا إلى الرمادي، وما زالت بالألوان.',
  batch_gray_partial: { zero: 'تعذر تحويل بعض أجزاء {1} من ملفات PDF إلى الرمادي، وما زالت بالألوان: {2}.', one: 'تعذر تحويل بعض أجزاء {2} إلى الرمادي، وما زالت بالألوان.', two: 'تعذر تحويل بعض أجزاء ملفي PDF إلى الرمادي، وما زالت بالألوان: {2}.', few: 'تعذر تحويل بعض أجزاء {1} ملفات PDF إلى الرمادي، وما زالت بالألوان: {2}.', many: 'تعذر تحويل بعض أجزاء {1} من ملفات PDF إلى الرمادي، وما زالت بالألوان: {2}.', other: 'تعذر تحويل بعض أجزاء {1} من ملفات PDF إلى الرمادي، وما زالت بالألوان: {2}.' },
};
