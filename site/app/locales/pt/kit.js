// kit strings in "pt", in the order of locales/en/kit.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_option_value: '{1}: {2}',
  file_name: 'Nome do arquivo',
  pdf_page_number: 'Página {1}',
  move_page_earlier: 'Mover a página {1} para a posição anterior',
  move_page_later: 'Mover a página {1} para a próxima posição',
  compressed_from: 'Compactado de {1} ({2}% menor)',
  original_kept: 'Já está compacto: o original foi mantido',
  gray_color_left: { one: 'A página {2} ainda tem partes coloridas', many: '{1} páginas ainda têm partes coloridas: {2}', other: '{1} páginas ainda têm partes coloridas: {2}' },
  web_drop_hint: 'Ou solte os arquivos aqui',
  web_files_unreadable: { one: 'Não foi possível ler {1} arquivo.', many: 'Não foi possível ler {1} arquivos.', other: 'Não foi possível ler {1} arquivos.' },
  web_page_moved: 'Nova posição: {1} de {2}',
  web_reorder_hint: 'Para mudar a ordem, pressione Ctrl e uma tecla de seta ou arraste.',
  web_file_name_for: 'Nome do arquivo para {1}',
  web_open_blocked: 'O navegador bloqueou a nova aba. Permita pop-ups neste site ou salve o arquivo.',
  web_share_failed: 'Não foi possível compartilhar por este navegador. Em vez disso, salve o arquivo.',
  web_zip_download: 'Salvar ZIP em Downloads',
  web_zip_ready: 'O arquivo ZIP está pronto.',
  web_print_preparing: 'Preparando as páginas para impressão…',
  web_sheet_close: 'Fechar',
};
