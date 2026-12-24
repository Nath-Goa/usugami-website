// document-info strings in "es", in the order of locales/en/document-info.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_pdf_document_info_action: 'Guardar PDF',
  docinfo_reading: 'Leyendo la información de este PDF…',
  docinfo_title: 'Título',
  docinfo_author: 'Autor',
  docinfo_subject: 'Asunto',
  docinfo_keywords: 'Palabras clave',
  docinfo_keywords_hint: 'Separa las palabras clave con comas.',
  docinfo_cut: 'Es demasiado largo para mostrarlo entero. Si lo cambias, solo se conserva lo que ves aquí.',
  docinfo_about: 'Acerca de este PDF',
  docinfo_created: 'Creado',
  docinfo_changed: 'Modificado',
  docinfo_made_with: 'Hecho con',
  web_docinfo_pages: 'Páginas',
  docinfo_version: 'Versión de PDF',
  docinfo_size: 'Tamaño del archivo',
  docinfo_not_set: 'Sin especificar',
  docinfo_will_be_removed: 'Se quitará',
  docinfo_remove_all: 'Quitar toda la información',
  docinfo_remove_all_hint: 'Quita el título, el autor, el asunto, las palabras clave, las fechas y los nombres de las apps, y la información oculta que otras apps guardan en un PDF. Se conservan las páginas, los comentarios, los campos de formulario y las firmas.',
  docinfo_removing: 'Se quitará toda la información al guardar. Aún puedes escribir un nuevo título, autor, asunto o palabras clave.',
  docinfo_signed_note: 'Este PDF tiene una firma digital. Al guardar se crea un PDF nuevo, y en él la firma no será válida. Tu archivo original no cambia.',
  docinfo_xmp_dropped: 'No se pudo leer parte de la información adicional de este PDF, así que el PDF nuevo no la incluye.',
};
