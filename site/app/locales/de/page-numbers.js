// page-numbers strings in "de", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'Seitenzahlen hinzufügen',
  pdf_page_numbers_action_many: { one: 'Seitenzahlen zu {1} PDF hinzufügen', other: 'Seitenzahlen zu {1} PDFs hinzufügen' },
  page_numbers_position: 'Position',
  position_top_left: 'Oben links',
  position_top_center: 'Oben mittig',
  position_top_right: 'Oben rechts',
  position_bottom_left: 'Unten links',
  position_bottom_center: 'Unten mittig',
  position_bottom_right: 'Unten rechts',
  page_numbers_size: 'Größe',
  number_size_small: 'Klein',
  number_size_medium: 'Mittel',
  number_size_large: 'Groß',
  page_numbers_skip: 'Seiten überspringen',
  page_numbers_skip_hint: 'Optional. Zum Beispiel: 1 oder 1-2,5',
  page_numbers_note: 'Jede Seite behält ihre eigene Nummer: Überspringst du Seite 1, bekommt Seite 2 die Nummer 2.',
  page_numbers_all_skipped: 'Lass mindestens eine Seite zum Nummerieren übrig.',
  page_numbers_for_all_hint: 'Jedes PDF wird gleich nummeriert. Seiten, die du überspringst, werden in jedem PDF übersprungen, in dem es sie gibt.',
  batch_nothing_to_number: { one: 'In {2} bleibt keine Seite zum Nummerieren übrig, daher wurde das PDF weggelassen.', other: 'In {1} PDFs bleibt keine Seite zum Nummerieren übrig, daher wurden sie weggelassen: {2}.' },
};
