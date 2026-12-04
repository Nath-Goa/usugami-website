// kit strings in "hi", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  option_value: '{1}: {2}',
  file_name: 'फ़ाइल का नाम',
  pdf_page_number: 'पेज {1}',
  move_page_earlier: 'पेज {1} को पहले ले जाएं',
  move_page_later: 'पेज {1} को बाद में ले जाएं',
  compressed_from: '{1} से कंप्रेस की गई ({2}% छोटी)',
  original_kept: 'पहले से छोटी है: मूल फ़ाइल रखी गई',
  gray_color_left: { one: 'पेज {2} अब भी कुछ हद तक रंगीन है', other: '{1} पेज अब भी कुछ हद तक रंगीन हैं: {2}' },
};
