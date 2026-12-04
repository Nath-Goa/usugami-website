// watermark strings in "es", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'Añadir marca de agua',
  pdf_watermark_action_many: { one: 'Añadir marca de agua a {1} PDF', many: 'Añadir marca de agua a {1} PDF', other: 'Añadir marca de agua a {1} PDF' },
  watermark_text: 'Texto de la marca de agua',
  watermark_text_hint: 'Se escribe en grande en el centro de cada página',
  watermark_color: 'Color',
  color_gray: 'Gris',
  watermark_opacity: 'Opacidad',
  opacity_translucent: 'Translúcida',
  opacity_semi: 'Semiopaca',
  opacity_opaque: 'Opaca',
  watermark_preview: 'Vista previa',
  watermark_preview_description: 'Página 1 con la marca de agua',
  watermark_for_all_hint: 'Todos los PDF llevarán esta marca de agua. La vista previa muestra el primero.',
};
