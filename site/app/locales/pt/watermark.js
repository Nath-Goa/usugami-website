// watermark strings in "pt", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'Adicionar marca-d\'água',
  pdf_watermark_action_many: { one: 'Adicionar marca-d\'água a {1} PDF', many: 'Adicionar marca-d\'água a {1} PDFs', other: 'Adicionar marca-d\'água a {1} PDFs' },
  watermark_text: 'Texto da marca-d\'água',
  watermark_text_hint: 'Escrito em letras grandes no meio de cada página',
  watermark_color: 'Cor',
  color_gray: 'Cinza',
  watermark_opacity: 'Opacidade',
  opacity_translucent: 'Translúcida',
  opacity_semi: 'Semiopaca',
  opacity_opaque: 'Opaca',
  watermark_preview: 'Visualização',
  watermark_preview_description: 'Página 1 com a marca-d\'água',
  watermark_for_all_hint: 'Todos os PDFs recebem esta marca-d\'água. A visualização mostra o primeiro.',
};
