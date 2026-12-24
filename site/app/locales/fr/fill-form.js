// fill-form strings in "fr", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'Touchez un champ en surbrillance ou choisissez-le ci-dessous. Les champs restent modifiables dans la copie enregistrée.',
  form_none: 'Aucun champ qu\'Usugami puisse remplir. Pour écrire sur un document numérisé ou un PDF aplati, utilisez Lire et annoter.',
  form_left_out: { one: '{1} champ ne peut pas être rempli avec Usugami. Il peut s\'agir d\'un champ en lecture seule, d\'un champ de mot de passe, d\'une signature ou d\'un bouton.', many: '{1} champs ne peuvent pas être remplis avec Usugami. Il peut s\'agir de champs en lecture seule, de champs de mot de passe, de signatures ou de boutons.', other: '{1} champs ne peuvent pas être remplis avec Usugami. Il peut s\'agir de champs en lecture seule, de champs de mot de passe, de signatures ou de boutons.' },
  form_xfa: 'Ce formulaire utilise XFA. Usugami ne peut pas le remplir. Demandez un formulaire PDF standard (AcroForm).',
  form_field: 'Champ {1}',
  form_option: 'Option {1}',
  form_no_answer: 'Aucune réponse',
  form_marked: 'Champs modifiables',
  form_page: 'Formulaire à la page {1}',
  form_no_fields_here: 'Aucun champ modifiable sur cette page. Choisissez une page marquée d’un point.',
};
