// merge strings in "pt", in the order of locales/en/merge.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_file_mode: 'Arquivos',
  pdf_page_mode: 'Páginas',
  pdf_page_mode_switch: 'Organizar páginas individuais',
  pdf_file_mode_hint: 'Coloque os PDFs inteiros na ordem que quiser.',
  pdf_page_mode_hint: 'Organize, gire ou remova páginas individuais.',
  pdf_sort_az: 'Ordenar de A a Z',
  pdf_sort_za: 'Ordenar de Z a A',
  merge_page_line: '{1}. {2}, página {3}',
  pdf_merge_action: 'Juntar PDFs',
  pdf_need_two: 'Adicione pelo menos dois PDFs para juntar.',
  web_adding_pdfs: 'Adicionando PDFs…',
};
