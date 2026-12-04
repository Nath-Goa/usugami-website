// flatten strings in "hi", in the order of locales/en/flatten.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_flatten_action: 'PDF फ़्लैटन करें',
  pdf_flatten_action_many: { one: '{1} PDF फ़्लैटन करें', other: '{1} PDF फ़्लैटन करें' },
  flatten_note: 'फ़ॉर्म फ़ील्ड, टिप्पणियां और ड्रॉइंग पेज का हिस्सा बन जाती हैं, इसलिए उन्हें बदला या भरा नहीं जा सकता। लिंक काम करते रहते हैं।',
  flatten_nothing: 'इस PDF में फ़्लैटन करने के लिए कोई फ़ॉर्म फ़ील्ड या टिप्पणी नहीं है।',
  flatten_xfa_only: 'इस PDF का फ़ॉर्म एक डायनैमिक XFA फ़ॉर्म है, जिसे Usugami फ़्लैटन नहीं कर सकता।',
  flatten_xfa_only_many: 'इन PDF के फ़ॉर्म डायनैमिक XFA फ़ॉर्म हैं, जिन्हें Usugami फ़्लैटन नहीं कर सकता।',
  flatten_xfa_dropped: 'इस PDF में एक डायनैमिक XFA फ़ॉर्म था, जिसे हटा दिया गया। इसके बाकी फ़ॉर्म फ़ील्ड और टिप्पणियां फ़्लैटन कर दी गईं।',
  flatten_xfa_dropped_many: 'इन PDF में डायनैमिक XFA फ़ॉर्म था, जिसे हटा दिया गया। इनके बाकी फ़ॉर्म फ़ील्ड और टिप्पणियां फ़्लैटन कर दी गईं।',
  flatten_fields_kept: { one: '{1} फ़ॉर्म फ़ील्ड में ऐसा टेक्स्ट है जिसे Usugami उसके फ़ॉन्ट से नहीं बना सकता, इसलिए वह टेक्स्ट बचाने के लिए उसे भरने लायक ही छोड़ दिया गया।', other: '{1} फ़ॉर्म फ़ील्ड में ऐसा टेक्स्ट है जिसे Usugami उनके फ़ॉन्ट से नहीं बना सकता, इसलिए वह टेक्स्ट बचाने के लिए उन्हें भरने लायक ही छोड़ दिया गया।' },
  flatten_fields_kept_many: 'कुछ फ़ॉर्म फ़ील्ड में ऐसा टेक्स्ट है जिसे Usugami उनके फ़ॉन्ट से नहीं बना सकता, इसलिए वह टेक्स्ट बचाने के लिए उन्हें भरने लायक ही छोड़ दिया गया।',
  batch_nothing_to_flatten: { one: '{2} में फ़्लैटन करने के लिए कोई फ़ॉर्म फ़ील्ड या टिप्पणी नहीं है, इसलिए उसे छोड़ दिया गया।', other: '{1} PDF में फ़्लैटन करने के लिए कोई फ़ॉर्म फ़ील्ड या टिप्पणी नहीं है, इसलिए उन्हें छोड़ दिया गया: {2}।' },
};
