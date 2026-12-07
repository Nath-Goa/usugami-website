// sign strings in "fr", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'Signer le PDF',
  sign_signature: 'Signature',
  sign_draw: 'Dessiner votre signature',
  sign_change: 'Modifier la signature',
  sign_note: 'Votre signature est ajoutée à la page sous forme d\'image. Ce n\'est pas une signature numérique certifiée.',
  sign_pad: 'Zone de signature',
  sign_pad_hint: 'Signez au-dessus de la ligne avec votre doigt.',
  sign_ink: 'Encre',
  sign_clear: 'Effacer',
  sign_page: 'Page à signer',
  sign_place: 'Placer votre signature',
  sign_place_hint: 'Faites glisser la signature, ou touchez l\'endroit où la placer.',
  sign_preview_description: 'Votre signature sur la page {1}',
  sign_size_description: 'Taille de la signature',
  sign_move_left: 'Déplacer la signature vers la gauche',
  sign_move_up: 'Déplacer la signature vers le haut',
  sign_move_down: 'Déplacer la signature vers le bas',
  sign_move_right: 'Déplacer la signature vers la droite',
  web_sign_pad_hint: 'Signez au-dessus de la ligne avec la souris, un stylet ou le doigt.',
  web_sign_place_hint: 'Faites glisser la signature, ou cliquez à l\'endroit où la placer.',
  web_sign_keys_hint: 'Les touches fléchées la déplacent.',
  web_sign_size_value: '{1} %',
};
