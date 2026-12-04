// kit strings in "de", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  option_value: '{1}: {2}',
  file_name: 'Dateiname',
  pdf_page_number: 'Seite {1}',
  move_page_earlier: 'Seite {1} nach vorne verschieben',
  move_page_later: 'Seite {1} nach hinten verschieben',
  compressed_from: 'Komprimiert, vorher {1} ({2} % kleiner)',
  original_kept: 'Bereits kompakt: Das Original wurde beibehalten',
  gray_color_left: { one: 'Seite {2} ist noch teilweise farbig', other: '{1} Seiten sind noch teilweise farbig: {2}' },
};
