// kit strings in "hi", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1}: {2}',
  file_name: 'फ़ाइल का नाम',
  pdf_page_number: 'पेज {1}',
  move_page_earlier: 'पेज {1} को पहले ले जाएं',
  move_page_later: 'पेज {1} को बाद में ले जाएं',
  compressed_from: '{1} से कंप्रेस की गई ({2}% छोटी)',
  original_kept: 'पहले से छोटी है: मूल फ़ाइल रखी गई',
  gray_color_left: { one: 'पेज {2} अब भी कुछ हद तक रंगीन है', other: '{1} पेज अब भी कुछ हद तक रंगीन हैं: {2}' },
  web_drop_hint: 'या फ़ाइलें यहां ड्रॉप करें',
  web_files_unreadable: { one: '{1} फ़ाइल नहीं पढ़ी जा सकी।', other: '{1} फ़ाइलें नहीं पढ़ी जा सकीं।' },
  web_page_moved: '{2} में से स्थान {1} पर ले जाया गया',
  web_reorder_hint: 'इसे खिसकाने के लिए Ctrl और कोई ऐरो की दबाएं, या इसे खींचें।',
  web_file_name_for: '{1} के लिए फ़ाइल का नाम',
  web_open_blocked: 'आपके ब्राउज़र ने नया टैब रोक दिया। इस साइट के लिए पॉप-अप की अनुमति दें, या इसके बजाय फ़ाइल सेव करें।',
  web_share_failed: 'इस ब्राउज़र से शेयर नहीं किया जा सका। इसके बजाय फ़ाइल सेव करें।',
  web_zip_download: 'ZIP को डाउनलोड में सेव करें',
  web_zip_ready: 'ZIP फ़ाइल तैयार है।',
  web_print_preparing: 'प्रिंट के लिए पेज तैयार किए जा रहे हैं…',
  web_sheet_close: 'बंद करें',
};
