// compress strings in "pt", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'Compactar PDF',
  pdf_compress_action_many: { one: 'Compactar {1} PDF', many: 'Compactar {1} PDFs', other: 'Compactar {1} PDFs' },
  pdf_compress_note: 'Textos e desenhos continuam nítidos. As imagens são reduzidas quando isso economiza espaço.',
  compression_for_all: 'Compactação de todos os PDFs',
  compression_for_all_hint: 'Mude a compactação de um PDF abaixo para dar a ele um nível próprio.',
  pdf_no_reduction: 'Este PDF já está compacto; o tamanho original foi mantido.',
  pdf_not_smaller: 'Não foi possível reduzir mais este PDF.',
  batch_not_smaller: { one: 'Não foi possível reduzir mais {2}.', many: 'Não foi possível reduzir mais {1} PDFs: {2}.', other: 'Não foi possível reduzir mais {1} PDFs: {2}.' },
  compress_gray: 'Preto e branco',
  compress_gray_detail: 'Transformar as cores em tons de cinza',
  compress_gray_detail_many: 'Transformar as cores de todos os PDFs em tons de cinza',
  pdf_gray_not_smaller: 'Este PDF agora está em preto e branco, mas não foi possível reduzi-lo mais.',
  batch_gray_not_smaller: { one: '{2} agora está em preto e branco, mas não foi possível reduzi-lo mais.', many: '{1} PDFs agora estão em preto e branco, mas não foi possível reduzi-los mais: {2}.', other: '{1} PDFs agora estão em preto e branco, mas não foi possível reduzi-los mais: {2}.' },
  pdf_gray_partial: 'Algumas partes deste PDF não puderam ficar em tons de cinza e continuam coloridas.',
  batch_gray_partial: { one: 'Algumas partes de {2} não puderam ficar em tons de cinza e continuam coloridas.', many: 'Algumas partes de {1} PDFs não puderam ficar em tons de cinza e continuam coloridas: {2}.', other: 'Algumas partes de {1} PDFs não puderam ficar em tons de cinza e continuam coloridas: {2}.' },
};
