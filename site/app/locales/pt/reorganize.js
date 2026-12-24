// reorganize strings in "pt", in the order of locales/en/reorganize.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  reorganize_pages_hint: 'Por exemplo: 2,5-7. Ou toque nas páginas abaixo.',
  web_pdf_reorganize_action: 'Salvar PDF',
  reorganize_add: 'Adicionar páginas',
  reorganize_add_pdf: 'Páginas de um PDF',
  reorganize_add_blank: 'Página em branco',
  reorganize_blank: 'Em branco',
  reorganize_page_from: 'Página {1}, de {2}',
  reorganize_page_blank: 'Página {1}, em branco',
  reorganize_select_all: 'Selecionar tudo',
  reorganize_select_none: 'Desmarcar tudo',
  reorganize_pages_field: 'Páginas selecionadas',
  reorganize_pages_clear: 'Limpar a seleção de páginas',
  reorganize_tap_pages: 'Toque nas páginas para selecioná-las',
  reorganize_selected_count: 'Selecionadas: {1} de {2}',
  reorganize_move_hint: 'Mantenha uma página pressionada e arraste para movê-la. As páginas que você adicionar ficam depois da última página selecionada.',
  rotate_selected_left: 'Girar as páginas selecionadas para a esquerda',
  rotate_selected_right: 'Girar as páginas selecionadas para a direita',
  remove_selected_pages: { one: 'Remover {1} página', many: 'Remover {1} páginas', other: 'Remover {1} páginas' },
  web_adding_pages: 'Adicionando páginas…',
};
