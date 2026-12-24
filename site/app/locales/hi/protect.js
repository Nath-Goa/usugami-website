// protect strings in "hi", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'पासवर्ड जोड़ें',
  protect_remove: 'पासवर्ड हटाएं',
  protect_add_many: { one: '{1} PDF में पासवर्ड जोड़ें', other: '{1} PDF फ़ाइलों में पासवर्ड जोड़ें' },
  protect_remove_many: { one: '{1} PDF से पासवर्ड हटाएं', other: '{1} PDF फ़ाइलों से पासवर्ड हटाएं' },
  protect_again: 'दोबारा डालें',
  protect_show: 'पासवर्ड दिखाएं',
  protect_hide: 'पासवर्ड छिपाएं',
  protect_advice: 'छोटे पासवर्ड का अनुमान लगाया जा सकता है। भूला हुआ पासवर्ड Usugami वापस नहीं ला सकता। आपकी मूल फ़ाइल जैसी थी, वैसी ही रहती है।',
  protect_note: 'जिसके पास भी पासवर्ड है, वह PDF को खोल सकता है, प्रिंट कर सकता है और उसमें बदलाव कर सकता है, और पासवर्ड हटा भी सकता है। पासवर्ड को फ़ाइल से अलग भेजें।',
  protect_mismatch: 'पासवर्ड मेल नहीं खाते।',
  protect_too_long: 'यह पासवर्ड बहुत लंबा है। कम अक्षर इस्तेमाल करें।',
  protect_character: 'इस पासवर्ड में ऐसा अक्षर या चिह्न है जिसे इस्तेमाल नहीं किया जा सकता। अक्षर, अंक और आम चिह्न आज़माएं।',
  protect_direction: 'अरबी या हिब्रू अक्षरों वाला पासवर्ड इन्हीं में से किसी अक्षर से शुरू और ख़त्म होना चाहिए, और उसमें लैटिन अक्षर नहीं हो सकते।',
  protect_remove_note: 'ऐसी कॉपी सेव करता है जो बिना पासवर्ड के खुलती है। आपकी मूल फ़ाइल जैसी थी, वैसी ही रहती है।',
  protect_none: 'इस PDF में कोई पासवर्ड नहीं है।',
  protect_none_many: 'इन PDF फ़ाइलों में कोई पासवर्ड नहीं है।',
  web_protect_shown: 'टाइप किया गया पासवर्ड:',
};
