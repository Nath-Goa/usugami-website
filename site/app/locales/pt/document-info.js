// document-info strings in "pt", in the order of locales/en/document-info.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_pdf_document_info_action: 'Salvar PDF',
  docinfo_reading: 'Lendo as informações deste PDF…',
  docinfo_title: 'Título',
  docinfo_author: 'Autor',
  docinfo_subject: 'Assunto',
  docinfo_keywords: 'Palavras-chave',
  docinfo_keywords_hint: 'Separe as palavras-chave com vírgulas.',
  docinfo_cut: 'Este texto é longo demais para aparecer inteiro. Se você alterá-lo, só será mantido o que aparece aqui.',
  docinfo_about: 'Sobre este PDF',
  docinfo_created: 'Criado',
  docinfo_changed: 'Modificado',
  docinfo_made_with: 'Feito com',
  web_docinfo_pages: 'Páginas',
  docinfo_version: 'Versão do PDF',
  docinfo_size: 'Tamanho do arquivo',
  docinfo_not_set: 'Não informado',
  docinfo_will_be_removed: 'Será removido',
  docinfo_remove_all: 'Remover todas as informações',
  docinfo_remove_all_hint: 'Remove o título, o autor, o assunto, as palavras-chave, as datas e os nomes de apps, além das informações ocultas que outros apps guardam em um PDF. Páginas, comentários, campos de formulário e assinaturas são mantidos.',
  docinfo_removing: 'Todas as informações serão removidas quando você salvar. Você ainda pode digitar um novo título, autor, assunto ou palavras-chave.',
  docinfo_signed_note: 'Este PDF tem assinatura digital. Ao salvar, é criado um novo PDF, no qual a assinatura não será válida. Seu arquivo original não é alterado.',
  docinfo_xmp_dropped: 'Algumas informações extras deste PDF não puderam ser lidas e por isso não estão no novo PDF.',
};
