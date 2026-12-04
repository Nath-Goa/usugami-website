// flatten strings in "fr", in the order of locales/en/flatten.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_flatten_action: 'Aplatir le PDF',
  pdf_flatten_action_many: { one: 'Aplatir {1} PDF', many: 'Aplatir {1} PDF', other: 'Aplatir {1} PDF' },
  flatten_note: 'Les champs de formulaire, les commentaires et les dessins sont intégrés à la page : ils ne peuvent plus être modifiés ni remplis. Les liens continuent de fonctionner.',
  flatten_nothing: 'Ce PDF n\'a ni champs de formulaire ni commentaires à aplatir.',
  flatten_xfa_only: 'Le formulaire de ce PDF est un formulaire XFA dynamique, qu\'Usugami ne peut pas aplatir.',
  flatten_xfa_only_many: 'Les formulaires de ces PDF sont des formulaires XFA dynamiques, qu\'Usugami ne peut pas aplatir.',
  flatten_xfa_dropped: 'Ce PDF contenait un formulaire XFA dynamique, qui a été retiré. Ses autres champs de formulaire et ses commentaires ont été aplatis.',
  flatten_xfa_dropped_many: 'Ces PDF contenaient un formulaire XFA dynamique, qui a été retiré. Leurs autres champs de formulaire et leurs commentaires ont été aplatis.',
  flatten_fields_kept: { one: '{1} champ de formulaire contient du texte qu\'Usugami ne peut pas dessiner avec sa police : il est resté remplissable pour garder ce texte.', many: '{1} champs de formulaire contiennent du texte qu\'Usugami ne peut pas dessiner avec leur police : ils sont restés remplissables pour garder ce texte.', other: '{1} champs de formulaire contiennent du texte qu\'Usugami ne peut pas dessiner avec leur police : ils sont restés remplissables pour garder ce texte.' },
  flatten_fields_kept_many: 'Des champs de formulaire contiennent du texte qu\'Usugami ne peut pas dessiner avec leur police : ils sont restés remplissables pour garder ce texte.',
  batch_nothing_to_flatten: { one: '{2} n\'a ni champs de formulaire ni commentaires à aplatir : ce PDF a été laissé de côté.', many: '{1} PDF n\'ont ni champs de formulaire ni commentaires à aplatir et ont été laissés de côté : {2}.', other: '{1} PDF n\'ont ni champs de formulaire ni commentaires à aplatir et ont été laissés de côté : {2}.' },
};
