// protect strings in "fr", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'Ajouter un mot de passe',
  protect_remove: 'Retirer le mot de passe',
  protect_add_many: { one: 'Ajouter un mot de passe à {1} PDF', many: 'Ajouter un mot de passe à {1} PDF', other: 'Ajouter un mot de passe à {1} PDF' },
  protect_remove_many: { one: 'Retirer le mot de passe de {1} PDF', many: 'Retirer le mot de passe de {1} PDF', other: 'Retirer le mot de passe de {1} PDF' },
  protect_again: 'Saisissez-le à nouveau',
  protect_show: 'Afficher le mot de passe',
  protect_hide: 'Masquer le mot de passe',
  protect_advice: 'Un mot de passe court peut être deviné. Usugami ne peut pas retrouver un mot de passe oublié. Votre fichier d\'origine reste tel qu\'il était.',
  protect_note: 'Toute personne qui a le mot de passe peut ouvrir, imprimer et modifier le PDF, et peut aussi en retirer le mot de passe. Envoyez le mot de passe séparément du fichier.',
  protect_mismatch: 'Les mots de passe ne correspondent pas.',
  protect_too_long: 'Ce mot de passe est trop long. Utilisez moins de caractères.',
  protect_character: 'Ce mot de passe contient un caractère qui ne peut pas être utilisé. Essayez des lettres, des chiffres et des symboles courants.',
  protect_direction: 'Un mot de passe contenant des lettres arabes ou hébraïques doit commencer et se terminer par l\'une de ces lettres, et ne peut pas contenir de lettres latines.',
  protect_remove_note: 'Enregistre une copie qui s\'ouvre sans mot de passe. Votre fichier d\'origine reste tel qu\'il était.',
  protect_none: 'Ce PDF n\'a pas de mot de passe.',
  protect_none_many: 'Ces PDF n\'ont pas de mot de passe.',
  web_protect_shown: 'Mot de passe saisi :',
};
