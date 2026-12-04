// watermark strings in "fr", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'Ajouter le filigrane',
  pdf_watermark_action_many: { one: 'Ajouter le filigrane à {1} PDF', many: 'Ajouter le filigrane à {1} PDF', other: 'Ajouter le filigrane à {1} PDF' },
  watermark_text: 'Texte du filigrane',
  watermark_text_hint: 'Écrit en grand au milieu de chaque page',
  watermark_color: 'Couleur',
  color_gray: 'Gris',
  watermark_opacity: 'Opacité',
  opacity_translucent: 'Translucide',
  opacity_semi: 'Semi-opaque',
  opacity_opaque: 'Opaque',
  watermark_preview: 'Aperçu',
  watermark_preview_description: 'Page 1 avec le filigrane',
  watermark_for_all_hint: 'Chaque PDF reçoit ce filigrane. L\'aperçu montre le premier.',
};
