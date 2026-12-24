// protect strings in "de", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'Passwort hinzufügen',
  protect_remove: 'Passwort entfernen',
  protect_add_many: { one: 'Passwort zu {1} PDF hinzufügen', other: 'Passwort zu {1} PDFs hinzufügen' },
  protect_remove_many: { one: 'Passwort von {1} PDF entfernen', other: 'Passwort von {1} PDFs entfernen' },
  protect_again: 'Noch einmal eingeben',
  protect_show: 'Passwort anzeigen',
  protect_hide: 'Passwort verbergen',
  protect_advice: 'Ein kurzes Passwort kann erraten werden. Usugami kann ein vergessenes Passwort nicht wiederherstellen. Deine Originaldatei bleibt unverändert.',
  protect_note: 'Wer das Passwort hat, kann das PDF öffnen, drucken und ändern und das Passwort auch wieder entfernen. Sende das Passwort getrennt von der Datei.',
  protect_mismatch: 'Die Passwörter stimmen nicht überein.',
  protect_too_long: 'Dieses Passwort ist zu lang. Verwende weniger Zeichen.',
  protect_character: 'Dieses Passwort enthält ein Zeichen, das nicht verwendet werden kann. Versuche es mit Buchstaben, Zahlen und gängigen Symbolen.',
  protect_direction: 'Ein Passwort mit arabischen oder hebräischen Buchstaben muss mit einem davon beginnen und enden und darf keine lateinischen Buchstaben enthalten.',
  protect_remove_note: 'Speichert eine Kopie, die sich ohne Passwort öffnen lässt. Deine Originaldatei bleibt unverändert.',
  protect_none: 'Dieses PDF hat kein Passwort.',
  protect_none_many: 'Diese PDFs haben kein Passwort.',
  web_protect_shown: 'Eingegebenes Passwort:',
};
