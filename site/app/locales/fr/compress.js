// compress strings in "fr", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-fr/strings.xml (node tools/import-strings.mjs fr); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'Compresser le PDF',
  pdf_compress_action_many: { one: 'Compresser {1} PDF', many: 'Compresser {1} PDF', other: 'Compresser {1} PDF' },
  pdf_compress_note: 'Le texte et les dessins restent nets. Les images sont réduites lorsque cela permet de gagner de la place.',
  compression_for_all: 'Compression de tous les PDF',
  compression_for_all_hint: 'Changez-en un ci-dessous pour lui donner son propre niveau.',
  pdf_no_reduction: 'Ce PDF est déjà compact ; sa taille d\'origine a été conservée.',
  pdf_not_smaller: 'Impossible de réduire davantage ce PDF.',
  batch_not_smaller: { one: 'Impossible de réduire davantage {2}.', many: 'Impossible de réduire davantage {1} PDF : {2}.', other: 'Impossible de réduire davantage {1} PDF : {2}.' },
  compress_gray: 'Noir et blanc',
  compress_gray_detail: 'Convertir les couleurs en niveaux de gris',
  compress_gray_detail_many: 'Convertir les couleurs de tous les PDF en niveaux de gris',
  pdf_gray_not_smaller: 'Ce PDF est maintenant en noir et blanc, mais il n\'a pas pu être réduit davantage.',
  batch_gray_not_smaller: { one: '{2} est maintenant en noir et blanc, mais n\'a pas pu être réduit davantage.', many: '{1} PDF sont maintenant en noir et blanc, mais n\'ont pas pu être réduits davantage : {2}.', other: '{1} PDF sont maintenant en noir et blanc, mais n\'ont pas pu être réduits davantage : {2}.' },
  pdf_gray_partial: 'Certaines parties de ce PDF n\'ont pas pu passer en niveaux de gris et restent en couleur.',
  batch_gray_partial: { one: 'Certaines parties de {2} n\'ont pas pu passer en niveaux de gris et restent en couleur.', many: 'Certaines parties de {1} PDF n\'ont pas pu passer en niveaux de gris et restent en couleur : {2}.', other: 'Certaines parties de {1} PDF n\'ont pas pu passer en niveaux de gris et restent en couleur : {2}.' },
};
