// page-numbers strings in "pt", in the order of locales/en/page-numbers.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_page_numbers_action: 'Numerar páginas',
  pdf_page_numbers_action_many: { one: 'Numerar páginas de {1} PDF', many: 'Numerar páginas de {1} PDFs', other: 'Numerar páginas de {1} PDFs' },
  page_numbers_position: 'Posição',
  position_top_left: 'Em cima à esquerda',
  position_top_center: 'Em cima no centro',
  position_top_right: 'Em cima à direita',
  position_bottom_left: 'Embaixo à esquerda',
  position_bottom_center: 'Embaixo no centro',
  position_bottom_right: 'Embaixo à direita',
  page_numbers_size: 'Tamanho',
  number_size_small: 'Pequeno',
  number_size_medium: 'Médio',
  number_size_large: 'Grande',
  page_numbers_skip: 'Páginas sem número',
  page_numbers_skip_hint: 'Opcional. Por exemplo: 1 ou 1-2,5',
  page_numbers_note: 'Cada página mantém seu próprio número: se a página 1 ficar sem número, a página 2 recebe o número 2.',
  page_numbers_all_skipped: 'Deixe pelo menos uma página para numerar.',
  page_numbers_for_all_hint: 'Todos os PDFs são numerados da mesma forma. As páginas sem número ficam sem número em cada PDF que as tiver.',
  batch_nothing_to_number: { one: 'Não sobrou nenhuma página para numerar em {2}, então ele ficou de fora.', many: 'Não sobrou nenhuma página para numerar em {1} PDFs, então eles ficaram de fora: {2}.', other: 'Não sobrou nenhuma página para numerar em {1} PDFs, então eles ficaram de fora: {2}.' },
};
