// page-numbers strings in "fr", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'Numéroter les pages',
  pdf_page_numbers_action_many: { one: 'Numéroter les pages de {1} PDF', many: 'Numéroter les pages de {1} PDF', other: 'Numéroter les pages de {1} PDF' },
  page_numbers_position: 'Position',
  position_top_left: 'En haut à gauche',
  position_top_center: 'En haut au centre',
  position_top_right: 'En haut à droite',
  position_bottom_left: 'En bas à gauche',
  position_bottom_center: 'En bas au centre',
  position_bottom_right: 'En bas à droite',
  page_numbers_size: 'Taille',
  number_size_small: 'Petite',
  number_size_medium: 'Moyenne',
  number_size_large: 'Grande',
  page_numbers_skip: 'Pages sans numéro',
  page_numbers_skip_hint: 'Facultatif. Par exemple : 1 ou 1-2,5',
  page_numbers_note: 'Chaque page garde son propre numéro : si la page 1 n\'en a pas, la page 2 porte le numéro 2.',
  page_numbers_all_skipped: 'Laissez au moins une page à numéroter.',
  page_numbers_for_all_hint: 'Chaque PDF est numéroté de la même façon. Les pages sans numéro le restent dans chaque PDF qui les contient.',
  batch_nothing_to_number: { one: 'Il ne reste aucune page à numéroter dans {2} : ce PDF a été laissé de côté.', many: 'Il ne reste aucune page à numéroter dans {1} PDF, laissés de côté : {2}.', other: 'Il ne reste aucune page à numéroter dans {1} PDF, laissés de côté : {2}.' },
};
