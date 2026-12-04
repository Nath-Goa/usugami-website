// flatten strings in "de", in the order of locales/en/flatten.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_flatten_action: 'PDF glätten',
  pdf_flatten_action_many: { one: '{1} PDF glätten', other: '{1} PDFs glätten' },
  flatten_note: 'Formularfelder, Kommentare und Zeichnungen werden Teil der Seite und lassen sich danach nicht mehr ändern oder ausfüllen. Links funktionieren weiterhin.',
  flatten_nothing: 'Dieses PDF enthält keine Formularfelder oder Kommentare zum Glätten.',
  flatten_xfa_only: 'Das Formular dieses PDFs ist ein dynamisches XFA-Formular, das Usugami nicht glätten kann.',
  flatten_xfa_only_many: 'Die Formulare dieser PDFs sind dynamische XFA-Formulare, die Usugami nicht glätten kann.',
  flatten_xfa_dropped: 'Dieses PDF hatte ein dynamisches XFA-Formular, das entfernt wurde. Die übrigen Formularfelder und Kommentare wurden geglättet.',
  flatten_xfa_dropped_many: 'Diese PDFs hatten ein dynamisches XFA-Formular, das entfernt wurde. Ihre übrigen Formularfelder und Kommentare wurden geglättet.',
  flatten_fields_kept: { one: '{1} Formularfeld enthält Text, den Usugami mit der Schriftart des Felds nicht darstellen kann. Es bleibt deshalb ausfüllbar, damit dieser Text erhalten bleibt.', other: '{1} Formularfelder enthalten Text, den Usugami mit ihrer Schriftart nicht darstellen kann. Sie bleiben deshalb ausfüllbar, damit dieser Text erhalten bleibt.' },
  flatten_fields_kept_many: 'Einige Formularfelder enthalten Text, den Usugami mit ihrer Schriftart nicht darstellen kann. Sie bleiben deshalb ausfüllbar, damit dieser Text erhalten bleibt.',
  batch_nothing_to_flatten: { one: '{2} hat keine Formularfelder oder Kommentare zum Glätten, daher wurde das PDF weggelassen.', other: '{1} PDFs haben keine Formularfelder oder Kommentare zum Glätten, daher wurden sie weggelassen: {2}.' },
};
