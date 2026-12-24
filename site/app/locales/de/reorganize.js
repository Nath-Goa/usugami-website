// reorganize strings in "de", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'Zum Beispiel: 2,5-7. Oder tippe unten auf die Seiten.',
  web_pdf_reorganize_action: 'PDF speichern',
  reorganize_add: 'Seiten hinzufügen',
  reorganize_add_pdf: 'Seiten aus einem PDF',
  reorganize_add_blank: 'Leere Seite',
  reorganize_blank: 'Leer',
  reorganize_page_from: 'Seite {1}, aus {2}',
  reorganize_page_blank: 'Seite {1}, leer',
  reorganize_select_all: 'Alle auswählen',
  reorganize_select_none: 'Auswahl aufheben',
  reorganize_pages_field: 'Ausgewählte Seiten',
  reorganize_pages_clear: 'Seitenauswahl leeren',
  reorganize_tap_pages: 'Tippe auf Seiten, um sie auszuwählen',
  reorganize_selected_count: 'Ausgewählt: {1} von {2}',
  reorganize_move_hint: 'Halte eine Seite gedrückt und ziehe sie, um sie zu verschieben. Hinzugefügte Seiten kommen hinter die letzte ausgewählte Seite.',
  rotate_selected_left: 'Ausgewählte Seiten nach links drehen',
  rotate_selected_right: 'Ausgewählte Seiten nach rechts drehen',
  remove_selected_pages: { one: '{1} Seite entfernen', other: '{1} Seiten entfernen' },
  web_adding_pages: 'Seiten werden hinzugefügt…',
};
