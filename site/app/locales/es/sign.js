// sign strings in "es", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'Firmar PDF',
  sign_signature: 'Firma',
  sign_draw: 'Dibuja tu firma',
  sign_change: 'Cambiar la firma',
  sign_note: 'Tu firma se añade a la página como una imagen. No es una firma digital certificada.',
  sign_pad: 'Área de firma',
  sign_pad_hint: 'Firma con el dedo encima de la línea.',
  sign_ink: 'Tinta',
  sign_clear: 'Borrar',
  sign_page: 'Página para firmar',
  sign_place: 'Coloca tu firma',
  sign_place_hint: 'Arrastra la firma o toca donde debe ir.',
  sign_preview_description: 'Tu firma en la página {1}',
  sign_size_description: 'Tamaño de la firma',
  sign_move_left: 'Mover la firma a la izquierda',
  sign_move_up: 'Mover la firma hacia arriba',
  sign_move_down: 'Mover la firma hacia abajo',
  sign_move_right: 'Mover la firma a la derecha',
  web_sign_pad_hint: 'Firma encima de la línea con el ratón, un lápiz óptico o el dedo.',
  web_sign_place_hint: 'Arrastra la firma o haz clic donde debe ir.',
  web_sign_keys_hint: 'Las teclas de flecha la mueven.',
  web_sign_size_value: '{1} %',
};
