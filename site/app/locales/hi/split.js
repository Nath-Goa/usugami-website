// split strings in "hi", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'PDF स्प्लिट करें',
  pdf_selected: 'चुने गए पेज',
  pdf_selected_hint: 'पेज चुनने के लिए उनकी झलक पर टैप करें। उदाहरण के लिए: 1,3,5-8',
  pdf_custom: 'कस्टम रेंज',
  pdf_custom_hint: 'उदाहरण के लिए: 1-3;5-7;9',
  pdf_fixed: 'तय हिस्से',
  pdf_fixed_hint: 'हर PDF में पेज',
  pdf_fixed_example: 'उदाहरण के लिए: 5',
  pdf_every_page: 'हर पेज',
  pdf_combine_selected: 'चुने गए पेजों को एक PDF में मिलाएं',
  pdf_combine_ranges: 'सभी रेंज को एक PDF में मिलाएं',
  pdf_ranges_format: '1-3;5;7-9 जैसी रेंज इस्तेमाल करें।',
  pdf_pages_chunk: 'हर PDF में पेज की संख्या 1 से {1} के बीच होनी चाहिए।',
};
