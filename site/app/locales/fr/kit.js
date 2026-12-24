// kit strings in "fr", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1} : {2}',
  file_name: 'Nom du fichier',
  pdf_page_number: 'Page {1}',
  move_page_earlier: 'Avancer la page {1}',
  move_page_later: 'Reculer la page {1}',
  compressed_from: 'Compressé à partir de {1} ({2} % plus léger)',
  original_kept: 'Déjà compact : l\'original a été conservé',
  gray_color_left: { one: 'La page {2} est encore partiellement en couleur', many: '{1} pages sont encore partiellement en couleur : {2}', other: '{1} pages sont encore partiellement en couleur : {2}' },
  web_drop_hint: 'Ou déposez des fichiers ici',
  web_files_unreadable: { one: 'Impossible de lire {1} fichier.', many: 'Impossible de lire {1} fichiers.', other: 'Impossible de lire {1} fichiers.' },
  web_page_moved: 'Nouvelle position : {1} sur {2}',
  web_reorder_hint: 'Pour changer l\'ordre, appuyez sur Ctrl et une touche fléchée, ou faites glisser.',
  web_file_name_for: 'Nom du fichier pour {1}',
  web_open_blocked: 'Votre navigateur a bloqué le nouvel onglet. Autorisez les fenêtres pop-up pour ce site, ou enregistrez plutôt le fichier.',
  web_share_failed: 'Impossible de partager depuis ce navigateur. Enregistrez plutôt le fichier.',
  web_zip_download: 'Enregistrer le ZIP dans Téléchargements',
  web_zip_ready: 'Le fichier ZIP est prêt.',
  web_print_preparing: 'Préparation des pages à imprimer…',
  web_sheet_close: 'Fermer',
};
