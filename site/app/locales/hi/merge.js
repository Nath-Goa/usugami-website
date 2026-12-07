// merge strings in "hi", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'फ़ाइलें',
  pdf_page_mode: 'पेज',
  pdf_page_mode_switch: 'अलग-अलग पेज क्रम में लगाएं',
  pdf_file_mode_hint: 'पूरी PDF फ़ाइलों को अपने मनचाहे क्रम में लगाएं।',
  pdf_page_mode_hint: 'अलग-अलग पेजों को क्रम में लगाएं, घुमाएं या हटाएं।',
  pdf_sort_az: 'A से Z क्रम में लगाएं',
  pdf_sort_za: 'Z से A क्रम में लगाएं',
  merge_page_line: '{1}. {2}, पेज {3}',
  pdf_merge_action: 'PDF मर्ज करें',
  pdf_need_two: 'मर्ज करने के लिए कम से कम दो PDF जोड़ें।',
  web_adding_pdfs: 'PDF जोड़ी जा रही हैं…',
};
