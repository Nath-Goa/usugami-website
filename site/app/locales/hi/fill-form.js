// fill-form strings in "hi", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'हाइलाइट किए गए फ़ील्ड पर टैप करें या नीचे से चुनें। सहेजी गई कॉपी में भी फ़ील्ड बदले जा सकते हैं।',
  form_none: 'ऐसा कोई फ़ील्ड नहीं है जिसे Usugami भर सके। स्कैन या फ़्लैट PDF पर लिखने के लिए पढ़ें और एनोटेट करें का इस्तेमाल करें।',
  form_left_out: { one: '{1} फ़ील्ड Usugami से नहीं भरा जा सकता। यह सिर्फ़ पढ़ने के लिए बना फ़ील्ड, पासवर्ड फ़ील्ड, हस्ताक्षर या बटन हो सकता है।', other: '{1} फ़ील्ड Usugami से नहीं भरे जा सकते। ये सिर्फ़ पढ़ने के लिए बने फ़ील्ड, पासवर्ड फ़ील्ड, हस्ताक्षर या बटन हो सकते हैं।' },
  form_xfa: 'यह फ़ॉर्म XFA का इस्तेमाल करता है। Usugami इसे नहीं भर सकता। मानक PDF फ़ॉर्म (AcroForm) माँगें।',
  form_field: 'फ़ील्ड {1}',
  form_option: 'विकल्प {1}',
  form_no_answer: 'कोई जवाब नहीं',
  form_marked: 'इसमें बदलाव करने लायक फ़ील्ड हैं',
  form_page: 'पेज {1} पर फ़ॉर्म',
  form_no_fields_here: 'इस पेज पर कोई फ़ील्ड बदला नहीं जा सकता। बिंदु वाला पेज चुनें।',
};
