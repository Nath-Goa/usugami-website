// fill-form strings in "hi", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'हाइलाइट किए गए फ़ील्ड पर टैप करें या नीचे से चुनें। सहेजी गई कॉपी में भी फ़ील्ड बदले जा सकते हैं।',
  form_none: 'कोई ऐसा टेक्स्ट फ़ील्ड या चेकबॉक्स नहीं मिला जिसे बदला जा सके। स्कैन या फ़्लैट PDF पर लिखने के लिए पढ़ें और एनोटेट करें का इस्तेमाल करें।',
  form_xfa: 'यह फ़ॉर्म XFA का इस्तेमाल करता है। Usugami इसे नहीं भर सकता। मानक PDF फ़ॉर्म (AcroForm) माँगें।',
  form_field: 'फ़ील्ड {1}',
  form_marked: 'इसमें बदलाव करने लायक फ़ील्ड हैं',
  form_page: 'पेज {1} पर फ़ॉर्म',
  form_no_fields_here: 'इस पेज पर कोई फ़ील्ड बदला नहीं जा सकता। बिंदु वाला पेज चुनें।',
};
