// flatten strings in "it", in the order of locales/en/flatten.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_flatten_action: 'Appiattisci PDF',
  pdf_flatten_action_many: { one: 'Appiattisci {1} PDF', many: 'Appiattisci {1} PDF', other: 'Appiattisci {1} PDF' },
  flatten_note: 'Campi modulo, commenti e disegni diventano parte della pagina, quindi non si possono più modificare né compilare. I collegamenti continuano a funzionare.',
  flatten_nothing: 'Questo PDF non ha campi modulo o commenti da appiattire.',
  flatten_xfa_only: 'Il modulo di questo PDF è un modulo XFA dinamico, che Usugami non può appiattire.',
  flatten_xfa_only_many: 'I moduli di questi PDF sono moduli XFA dinamici, che Usugami non può appiattire.',
  flatten_xfa_dropped: 'Questo PDF aveva un modulo XFA dinamico, che è stato rimosso. Gli altri campi modulo e commenti sono stati appiattiti.',
  flatten_xfa_dropped_many: 'Questi PDF avevano un modulo XFA dinamico, che è stato rimosso. Gli altri campi modulo e commenti sono stati appiattiti.',
  flatten_fields_kept: { one: '{1} campo modulo ha un testo che Usugami non riesce a disegnare con il suo font, quindi è rimasto compilabile per conservare quel testo.', many: '{1} campi modulo hanno un testo che Usugami non riesce a disegnare con il loro font, quindi sono rimasti compilabili per conservare quel testo.', other: '{1} campi modulo hanno un testo che Usugami non riesce a disegnare con il loro font, quindi sono rimasti compilabili per conservare quel testo.' },
  flatten_fields_kept_many: 'Alcuni campi modulo hanno un testo che Usugami non riesce a disegnare con il loro font, quindi sono rimasti compilabili per conservare quel testo.',
  batch_nothing_to_flatten: { one: '{2} non ha campi modulo o commenti da appiattire, quindi è stato escluso.', many: '{1} PDF non hanno campi modulo o commenti da appiattire, quindi sono stati esclusi: {2}.', other: '{1} PDF non hanno campi modulo o commenti da appiattire, quindi sono stati esclusi: {2}.' },
};
