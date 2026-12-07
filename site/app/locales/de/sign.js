// sign strings in "de", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'PDF unterschreiben',
  sign_signature: 'Unterschrift',
  sign_draw: 'Unterschrift zeichnen',
  sign_change: 'Unterschrift ändern',
  sign_note: 'Deine Unterschrift wird als Bild auf der Seite eingefügt. Das ist keine zertifizierte digitale Signatur.',
  sign_pad: 'Unterschriftsfeld',
  sign_pad_hint: 'Unterschreibe mit dem Finger über der Linie.',
  sign_ink: 'Tinte',
  sign_clear: 'Löschen',
  sign_page: 'Seite zum Unterschreiben',
  sign_place: 'Unterschrift platzieren',
  sign_place_hint: 'Ziehe die Unterschrift oder tippe auf die Stelle, an der sie stehen soll.',
  sign_preview_description: 'Deine Unterschrift auf Seite {1}',
  sign_size_description: 'Größe der Unterschrift',
  sign_move_left: 'Unterschrift nach links verschieben',
  sign_move_up: 'Unterschrift nach oben verschieben',
  sign_move_down: 'Unterschrift nach unten verschieben',
  sign_move_right: 'Unterschrift nach rechts verschieben',
  web_sign_pad_hint: 'Unterschreibe mit der Maus, einem Stift oder dem Finger über der Linie.',
  web_sign_place_hint: 'Ziehe die Unterschrift oder klicke auf die Stelle, an der sie stehen soll.',
  web_sign_keys_hint: 'Die Pfeiltasten verschieben sie.',
  web_sign_size_value: '{1} %',
};
