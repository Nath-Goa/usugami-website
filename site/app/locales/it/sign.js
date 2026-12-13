// sign strings in "it", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'Firma PDF',
  sign_signature: 'Firma',
  sign_draw: 'Disegna la tua firma',
  sign_change: 'Cambia firma',
  sign_note: 'La tua firma viene aggiunta alla pagina come immagine. Non è una firma digitale certificata.',
  sign_pad: 'Area della firma',
  sign_pad_hint: 'Firma sopra la linea con il dito.',
  sign_ink: 'Inchiostro',
  sign_clear: 'Cancella',
  sign_page: 'Pagina da firmare',
  sign_place: 'Posiziona la firma',
  sign_place_hint: 'Trascina la firma, oppure tocca dove deve andare.',
  sign_preview_description: 'La tua firma a pagina {1}',
  sign_size_description: 'Dimensione della firma',
  sign_move_left: 'Sposta la firma a sinistra',
  sign_move_up: 'Sposta la firma in alto',
  sign_move_down: 'Sposta la firma in basso',
  sign_move_right: 'Sposta la firma a destra',
  web_sign_pad_hint: 'Firma sopra la linea con il mouse, una penna o il dito.',
  web_sign_place_hint: 'Trascina la firma, oppure fai clic dove deve andare.',
  web_sign_keys_hint: 'I tasti freccia la spostano.',
  web_sign_size_value: '{1}%',
};
