// reorganize strings in "hi", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'उदाहरण के लिए: 2,5-7। या नीचे दिए पेजों पर टैप करें।',
  web_pdf_reorganize_action: 'PDF सेव करें',
  reorganize_add: 'पेज जोड़ें',
  reorganize_add_pdf: 'किसी PDF से पेज',
  reorganize_add_blank: 'खाली पेज',
  reorganize_blank: 'खाली',
  reorganize_page_from: 'पेज {1}, {2} से',
  reorganize_page_blank: 'पेज {1}, खाली',
  reorganize_select_all: 'सभी चुनें',
  reorganize_select_none: 'कोई न चुनें',
  reorganize_pages_field: 'चुने गए पेज',
  reorganize_pages_clear: 'पेजों का चयन मिटाएं',
  reorganize_tap_pages: 'पेज चुनने के लिए उन पर टैप करें',
  reorganize_selected_count: 'चुने गए: {2} में से {1}',
  reorganize_move_hint: 'किसी पेज को खिसकाने के लिए उसे दबाकर रखें और खींचें। आप जो पेज जोड़ेंगे, वे आखिरी चुने गए पेज के बाद आएंगे।',
  rotate_selected_left: 'चुने गए पेजों को बाईं ओर घुमाएं',
  rotate_selected_right: 'चुने गए पेजों को दाईं ओर घुमाएं',
  remove_selected_pages: { one: '{1} पेज हटाएं', other: '{1} पेज हटाएं' },
  web_adding_pages: 'पेज जोड़े जा रहे हैं…',
};
