// protect strings in "pt", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'Adicionar senha',
  protect_remove: 'Remover senha',
  protect_add_many: { one: 'Adicionar senha a {1} PDF', many: 'Adicionar senha a {1} PDFs', other: 'Adicionar senha a {1} PDFs' },
  protect_remove_many: { one: 'Remover senha de {1} PDF', many: 'Remover senha de {1} PDFs', other: 'Remover senha de {1} PDFs' },
  protect_again: 'Digite-a novamente',
  protect_show: 'Mostrar senha',
  protect_hide: 'Ocultar senha',
  protect_advice: 'Uma senha curta pode ser adivinhada. O Usugami não consegue recuperar uma senha esquecida. Seu arquivo original continua como estava.',
  protect_note: 'Quem tiver a senha pode abrir, imprimir e alterar o PDF, e também pode remover a senha. Envie a senha separadamente do arquivo.',
  protect_mismatch: 'As senhas não coincidem.',
  protect_too_long: 'Esta senha é longa demais. Use menos caracteres.',
  protect_character: 'Esta senha tem um caractere que não pode ser usado. Tente letras, números e símbolos comuns.',
  protect_direction: 'Uma senha com letras árabes ou hebraicas precisa começar e terminar com uma delas, e não pode ter letras latinas.',
  protect_remove_note: 'Salva uma cópia que abre sem senha. Seu arquivo original continua como estava.',
  protect_none: 'Este PDF não tem senha.',
  protect_none_many: 'Estes PDFs não têm senha.',
  web_protect_shown: 'Senha digitada:',
};
