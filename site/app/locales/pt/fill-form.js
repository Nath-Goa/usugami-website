// fill-form strings in "pt", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'Toque em um campo destacado ou escolha um abaixo. Os campos continuam editáveis na cópia salva.',
  form_none: 'Nenhum campo de texto ou caixa de seleção editável. Para escrever em uma digitalização ou em um PDF achatado, use Ler e anotar.',
  form_xfa: 'Este formulário usa XFA. O Usugami não pode preenchê-lo. Peça um formulário PDF padrão (AcroForm).',
  form_field: 'Campo {1}',
  form_marked: 'Tem campos editáveis',
  form_page: 'Formulário na página {1}',
  form_no_fields_here: 'Não há campos editáveis nesta página. Escolha uma página marcada com um ponto.',
};
