// sign strings in "hi", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'PDF पर साइन करें',
  sign_signature: 'हस्ताक्षर',
  sign_draw: 'अपना हस्ताक्षर बनाएं',
  sign_change: 'हस्ताक्षर बदलें',
  sign_note: 'आपका हस्ताक्षर पेज पर इमेज के रूप में जुड़ता है। यह कोई प्रमाणित डिजिटल हस्ताक्षर नहीं है।',
  sign_pad: 'हस्ताक्षर पैड',
  sign_pad_hint: 'लाइन के ऊपर अपनी उंगली से साइन करें।',
  sign_ink: 'स्याही',
  sign_clear: 'मिटाएं',
  sign_page: 'किस पेज पर साइन करें',
  sign_place: 'हस्ताक्षर की जगह चुनें',
  sign_place_hint: 'हस्ताक्षर को खींचकर ले जाएं, या जहां लगाना हो वहां टैप करें।',
  sign_preview_description: 'पेज {1} पर आपका हस्ताक्षर',
  sign_size_description: 'हस्ताक्षर का साइज़',
  sign_move_left: 'हस्ताक्षर बाईं ओर ले जाएं',
  sign_move_up: 'हस्ताक्षर ऊपर ले जाएं',
  sign_move_down: 'हस्ताक्षर नीचे ले जाएं',
  sign_move_right: 'हस्ताक्षर दाईं ओर ले जाएं',
  web_sign_pad_hint: 'माउस, पेन या उंगली से लाइन के ऊपर साइन करें।',
  web_sign_place_hint: 'हस्ताक्षर को खींचकर ले जाएं, या जहां लगाना हो वहां क्लिक करें।',
  web_sign_keys_hint: 'ऐरो कीज़ इसे खिसकाती हैं।',
  web_sign_size_value: '{1}%',
};
