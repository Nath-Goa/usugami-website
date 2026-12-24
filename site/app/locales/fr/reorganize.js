// reorganize strings in "fr", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'Par exemple : 2,5-7. Ou touchez les pages ci-dessous.',
  web_pdf_reorganize_action: 'Enregistrer le PDF',
  reorganize_add: 'Ajouter des pages',
  reorganize_add_pdf: 'Pages d\'un PDF',
  reorganize_add_blank: 'Page blanche',
  reorganize_blank: 'Blanche',
  reorganize_page_from: 'Page {1}, provenant de {2}',
  reorganize_page_blank: 'Page {1}, blanche',
  reorganize_select_all: 'Tout sélectionner',
  reorganize_select_none: 'Tout désélectionner',
  reorganize_pages_field: 'Pages sélectionnées',
  reorganize_pages_clear: 'Effacer la sélection',
  reorganize_tap_pages: 'Touchez les pages pour les sélectionner',
  reorganize_selected_count: 'Sélection : {1} sur {2}',
  reorganize_move_hint: 'Appuyez de manière prolongée sur une page et faites-la glisser pour la déplacer. Les pages que vous ajoutez se placent après la dernière page sélectionnée.',
  rotate_selected_left: 'Faire pivoter les pages sélectionnées vers la gauche',
  rotate_selected_right: 'Faire pivoter les pages sélectionnées vers la droite',
  remove_selected_pages: { one: 'Supprimer {1} page', many: 'Supprimer {1} pages', other: 'Supprimer {1} pages' },
  web_adding_pages: 'Ajout des pages…',
};
