// protect strings in "it", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'Aggiungi password',
  protect_remove: 'Rimuovi password',
  protect_add_many: { one: 'Aggiungi password a {1} PDF', many: 'Aggiungi password a {1} PDF', other: 'Aggiungi password a {1} PDF' },
  protect_remove_many: { one: 'Rimuovi password da {1} PDF', many: 'Rimuovi password da {1} PDF', other: 'Rimuovi password da {1} PDF' },
  protect_again: 'Digitala di nuovo',
  protect_show: 'Mostra password',
  protect_hide: 'Nascondi password',
  protect_advice: 'Una password breve può essere indovinata. Usugami non può recuperare una password dimenticata. Il file originale resta com\'era.',
  protect_note: 'Chiunque abbia la password può aprire, stampare e modificare il PDF, e può anche rimuovere la password. Invia la password separatamente dal file.',
  protect_mismatch: 'Le password non corrispondono.',
  protect_too_long: 'Questa password è troppo lunga. Usa meno caratteri.',
  protect_character: 'Questa password contiene un carattere che non può essere usato. Prova con lettere, numeri e simboli comuni.',
  protect_direction: 'Una password con lettere arabe o ebraiche deve iniziare e finire con una di queste lettere e non può contenere lettere latine.',
  protect_remove_note: 'Salva una copia che si apre senza password. Il file originale resta com\'era.',
  protect_none: 'Questo PDF non ha password.',
  protect_none_many: 'Questi PDF non hanno password.',
  web_protect_shown: 'Password digitata:',
};
