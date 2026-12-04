// split strings in "de", in the order of locales/en/split.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_split_action: 'PDF aufteilen',
  pdf_selected: 'Ausgewählte Seiten',
  pdf_selected_hint: 'Zum Beispiel: 1,3,5-8. Tippe auf Seitenvorschauen, um sie auszuwählen.',
  pdf_custom: 'Eigene Bereiche',
  pdf_custom_hint: 'Zum Beispiel: 1-3;5-7;9',
  pdf_fixed: 'Feste Abschnitte',
  pdf_fixed_hint: 'Seiten pro PDF',
  pdf_fixed_example: 'Zum Beispiel: 5',
  pdf_every_page: 'Jede Seite',
  pdf_combine_selected: 'Ausgewählte Seiten zu einem PDF zusammenfügen',
  pdf_combine_ranges: 'Alle Bereiche zu einem PDF zusammenfügen',
  pdf_ranges_format: 'Verwende Bereiche wie 1-3;5;7-9.',
  pdf_pages_chunk: 'Die Seitenanzahl pro PDF muss zwischen 1 und {1} liegen.',
};
