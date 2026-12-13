// watermark strings in "it", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'Aggiungi filigrana',
  pdf_watermark_action_many: { one: 'Aggiungi filigrana a {1} PDF', many: 'Aggiungi filigrana a {1} PDF', other: 'Aggiungi filigrana a {1} PDF' },
  watermark_text: 'Testo della filigrana',
  watermark_text_hint: 'Scritto in grande al centro di ogni pagina',
  watermark_color: 'Colore',
  color_gray: 'Grigio',
  watermark_opacity: 'Opacità',
  opacity_translucent: 'Trasparente',
  opacity_semi: 'Semiopaca',
  opacity_opaque: 'Opaca',
  watermark_preview: 'Anteprima',
  watermark_preview_description: 'Pagina 1 con la filigrana',
  watermark_for_all_hint: 'Tutti i PDF ricevono questa filigrana. L\'anteprima mostra il primo.',
};
