// watermark strings in "de", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'Wasserzeichen hinzufügen',
  pdf_watermark_action_many: { one: 'Wasserzeichen zu {1} PDF hinzufügen', other: 'Wasserzeichen zu {1} PDFs hinzufügen' },
  watermark_text: 'Wasserzeichentext',
  watermark_text_hint: 'Erscheint groß quer über der Mitte jeder Seite',
  watermark_color: 'Farbe',
  color_gray: 'Grau',
  watermark_opacity: 'Deckkraft',
  opacity_translucent: 'Durchscheinend',
  opacity_semi: 'Halb deckend',
  opacity_opaque: 'Deckend',
  watermark_preview: 'Vorschau',
  watermark_preview_description: 'Seite 1 mit dem Wasserzeichen',
  watermark_for_all_hint: 'Jedes PDF bekommt dieses Wasserzeichen. Die Vorschau zeigt das erste.',
};
