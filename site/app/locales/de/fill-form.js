// fill-form strings in "de", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'Tippe auf ein markiertes Feld oder wähle es unten aus. Die Felder bleiben in der gespeicherten Kopie bearbeitbar.',
  form_none: 'Keine Felder, die Usugami ausfüllen kann. Verwende zum Schreiben auf einem Scan oder einem flachen PDF „Lesen und annotieren“.',
  form_left_out: { one: '{1} Feld kann mit Usugami nicht ausgefüllt werden. Es kann sich um ein schreibgeschütztes Feld, ein Passwortfeld, eine Unterschrift oder eine Schaltfläche handeln.', other: '{1} Felder können mit Usugami nicht ausgefüllt werden. Es kann sich um schreibgeschützte Felder, Passwortfelder, Unterschriften oder Schaltflächen handeln.' },
  form_xfa: 'Dieses Formular verwendet XFA. Usugami kann es nicht ausfüllen. Bitte um ein Standard-PDF-Formular (AcroForm).',
  form_field: 'Feld {1}',
  form_option: 'Option {1}',
  form_no_answer: 'Keine Antwort',
  form_marked: 'Mit bearbeitbaren Feldern',
  form_page: 'Formular auf Seite {1}',
  form_no_fields_here: 'Keine bearbeitbaren Felder auf dieser Seite. Wähle eine Seite mit einem Punkt.',
};
