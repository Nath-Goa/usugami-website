// kit strings in "fr", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  option_value: '{1} : {2}',
  file_name: 'Nom du fichier',
  pdf_page_number: 'Page {1}',
  move_page_earlier: 'Avancer la page {1}',
  move_page_later: 'Reculer la page {1}',
  compressed_from: 'Compressé à partir de {1} ({2} % plus léger)',
  original_kept: 'Déjà compact : l\'original a été conservé',
  gray_color_left: { one: 'La page {2} est encore partiellement en couleur', many: '{1} pages sont encore partiellement en couleur : {2}', other: '{1} pages sont encore partiellement en couleur : {2}' },
};
