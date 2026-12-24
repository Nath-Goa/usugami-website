// document-info strings in "fr", in the order of locales/en/document-info.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_pdf_document_info_action: 'Enregistrer le PDF',
  docinfo_reading: 'Lecture des infos de ce PDF…',
  docinfo_title: 'Titre',
  docinfo_author: 'Auteur',
  docinfo_subject: 'Sujet',
  docinfo_keywords: 'Mots-clés',
  docinfo_keywords_hint: 'Séparez les mots-clés par des virgules.',
  docinfo_cut: 'Ce texte est trop long pour être affiché en entier. Si vous le modifiez, seul ce que vous voyez ici sera conservé.',
  docinfo_about: 'À propos de ce PDF',
  docinfo_created: 'Création',
  docinfo_changed: 'Modification',
  docinfo_made_with: 'Créé avec',
  web_docinfo_pages: 'Pages',
  docinfo_version: 'Version PDF',
  docinfo_size: 'Taille du fichier',
  docinfo_not_set: 'Non renseigné',
  docinfo_will_be_removed: 'Sera effacé',
  docinfo_remove_all: 'Effacer toutes les infos',
  docinfo_remove_all_hint: 'Efface le titre, l\'auteur, le sujet, les mots-clés, les dates et les noms des applications, ainsi que les infos cachées que d\'autres applications gardent dans un PDF. Les pages, les commentaires, les champs de formulaire et les signatures sont conservés.',
  docinfo_removing: 'Toutes les infos seront effacées à l\'enregistrement. Vous pouvez encore saisir un titre, un auteur, un sujet ou des mots-clés.',
  docinfo_signed_note: 'Ce PDF est signé numériquement. L\'enregistrement crée un nouveau PDF, dans lequel la signature ne sera pas valide. Votre fichier d\'origine n\'est pas modifié.',
  docinfo_xmp_dropped: 'Certaines infos supplémentaires de ce PDF n\'ont pas pu être lues : le nouveau PDF ne les contient donc pas.',
};
