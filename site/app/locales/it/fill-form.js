// fill-form strings in "it", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'Tocca un campo evidenziato o sceglilo qui sotto. I campi restano modificabili nella copia salvata.',
  form_none: 'Nessun campo che Usugami possa compilare. Per scrivere su una scansione o un PDF appiattito, usa Leggi e annota.',
  form_left_out: { one: '{1} campo non può essere compilato con Usugami. Potrebbe essere di sola lettura, un campo password, una firma o un pulsante.', many: '{1} campi non possono essere compilati con Usugami. Potrebbero essere di sola lettura, campi password, firme o pulsanti.', other: '{1} campi non possono essere compilati con Usugami. Potrebbero essere di sola lettura, campi password, firme o pulsanti.' },
  form_xfa: 'Questo modulo usa XFA. Usugami non può compilarlo. Richiedi un modulo PDF standard (AcroForm).',
  form_field: 'Campo {1}',
  form_option: 'Opzione {1}',
  form_no_answer: 'Nessuna risposta',
  form_marked: 'Contiene campi modificabili',
  form_page: 'Modulo a pagina {1}',
  form_no_fields_here: 'Nessun campo modificabile in questa pagina. Scegli una pagina contrassegnata da un punto.',
};
