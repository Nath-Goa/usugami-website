// flatten strings in "pt", in the order of locales/en/flatten.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_flatten_action: 'Achatar PDF',
  pdf_flatten_action_many: { one: 'Achatar {1} PDF', many: 'Achatar {1} PDFs', other: 'Achatar {1} PDFs' },
  flatten_note: 'Campos de formulário, comentários e desenhos passam a fazer parte da página e não podem mais ser alterados nem preenchidos. Os links continuam funcionando.',
  flatten_nothing: 'Este PDF não tem campos de formulário nem comentários para achatar.',
  flatten_xfa_only: 'O formulário deste PDF é um formulário XFA dinâmico, que o Usugami não consegue achatar.',
  flatten_xfa_only_many: 'Os formulários destes PDFs são formulários XFA dinâmicos, que o Usugami não consegue achatar.',
  flatten_xfa_dropped: 'Este PDF tinha um formulário XFA dinâmico, que foi removido. Os demais campos de formulário e comentários foram achatados.',
  flatten_xfa_dropped_many: 'Estes PDFs tinham um formulário XFA dinâmico, que foi removido. Os demais campos de formulário e comentários foram achatados.',
  flatten_fields_kept: { one: '{1} campo de formulário tem texto que o Usugami não consegue desenhar com a fonte do campo, por isso ele continua preenchível para manter esse texto.', many: '{1} campos de formulário têm texto que o Usugami não consegue desenhar com a fonte deles, por isso eles continuam preenchíveis para manter esse texto.', other: '{1} campos de formulário têm texto que o Usugami não consegue desenhar com a fonte deles, por isso eles continuam preenchíveis para manter esse texto.' },
  flatten_fields_kept_many: 'Alguns campos de formulário têm texto que o Usugami não consegue desenhar com a fonte deles, por isso eles continuam preenchíveis para manter esse texto.',
  batch_nothing_to_flatten: { one: '{2} não tem campos de formulário nem comentários para achatar, então ficou de fora.', many: '{1} PDFs não têm campos de formulário nem comentários para achatar, então ficaram de fora: {2}.', other: '{1} PDFs não têm campos de formulário nem comentários para achatar, então ficaram de fora: {2}.' },
};
