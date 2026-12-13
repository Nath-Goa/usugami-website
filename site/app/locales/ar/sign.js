// sign strings in "ar", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-ar/strings.xml (node tools/import-strings.mjs ar); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'توقيع ملف PDF',
  sign_signature: 'التوقيع',
  sign_draw: 'ارسم توقيعك',
  sign_change: 'تغيير التوقيع',
  sign_note: 'يُضاف توقيعك إلى الصفحة كصورة. وهذا ليس توقيعًا رقميًا معتمدًا.',
  sign_pad: 'لوحة التوقيع',
  sign_pad_hint: 'ضع توقيعك فوق الخط بإصبعك.',
  sign_ink: 'الحبر',
  sign_clear: 'مسح',
  sign_page: 'الصفحة المراد توقيعها',
  sign_place: 'ضع توقيعك',
  sign_place_hint: 'اسحب التوقيع، أو اضغط على المكان الذي تريده.',
  sign_preview_description: 'توقيعك على الصفحة {1}',
  sign_size_description: 'حجم التوقيع',
  sign_move_left: 'تحريك التوقيع إلى اليسار',
  sign_move_up: 'تحريك التوقيع إلى الأعلى',
  sign_move_down: 'تحريك التوقيع إلى الأسفل',
  sign_move_right: 'تحريك التوقيع إلى اليمين',
  web_sign_pad_hint: 'ضع توقيعك فوق الخط بالفأرة أو بقلم أو بإصبعك.',
  web_sign_place_hint: 'اسحب التوقيع، أو انقر على المكان الذي تريده.',
  web_sign_keys_hint: 'تحرّكه مفاتيح الأسهم.',
  web_sign_size_value: '{1}%',
};
