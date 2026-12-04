// page-numbers strings in "hi", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'पेज नंबर जोड़ें',
  pdf_page_numbers_action_many: { one: '{1} PDF में पेज नंबर जोड़ें', other: '{1} PDF में पेज नंबर जोड़ें' },
  page_numbers_position: 'जगह',
  position_top_left: 'ऊपर बाएं',
  position_top_center: 'ऊपर बीच में',
  position_top_right: 'ऊपर दाएं',
  position_bottom_left: 'नीचे बाएं',
  position_bottom_center: 'नीचे बीच में',
  position_bottom_right: 'नीचे दाएं',
  page_numbers_size: 'साइज़',
  number_size_small: 'छोटा',
  number_size_medium: 'मध्यम',
  number_size_large: 'बड़ा',
  page_numbers_skip: 'बिना नंबर वाले पेज',
  page_numbers_skip_hint: 'ज़रूरी नहीं। उदाहरण के लिए: 1 या 1-2,5',
  page_numbers_note: 'हर पेज पर उसका अपना नंबर लगता है: पेज 1 छोड़ने पर भी पेज 2 पर नंबर 2 ही लगेगा।',
  page_numbers_all_skipped: 'कम से कम एक पेज पर नंबर लगने दें।',
  page_numbers_for_all_hint: 'हर PDF पर एक ही तरह से नंबर लगेंगे। बिना नंबर वाले पेज हर उस PDF में छोड़े जाएंगे जिसमें वे हैं।',
  batch_nothing_to_number: { one: '{2} में नंबर लगाने के लिए कोई पेज नहीं बचा, इसलिए उसे छोड़ दिया गया।', other: '{1} PDF में नंबर लगाने के लिए कोई पेज नहीं बचा, इसलिए उन्हें छोड़ दिया गया: {2}।' },
};
