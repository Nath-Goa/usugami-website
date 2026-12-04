// kit strings in "pt", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  option_value: '{1}: {2}',
  file_name: 'Nome do arquivo',
  pdf_page_number: 'Página {1}',
  move_page_earlier: 'Mover a página {1} para a posição anterior',
  move_page_later: 'Mover a página {1} para a próxima posição',
  compressed_from: 'Compactado de {1} ({2}% menor)',
  original_kept: 'Já está compacto: o original foi mantido',
  gray_color_left: { one: 'A página {2} ainda tem partes coloridas', many: '{1} páginas ainda têm partes coloridas: {2}', other: '{1} páginas ainda têm partes coloridas: {2}' },
};
