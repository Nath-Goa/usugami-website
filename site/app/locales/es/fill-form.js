// fill-form strings in "es", in the order of locales/en/fill-form.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  form_hint: 'Toca un campo resaltado o elígelo abajo. Los campos se pueden seguir editando en la copia guardada.',
  form_none: 'No hay campos que Usugami pueda rellenar. Para escribir en un escaneo o un PDF aplanado, usa Leer y anotar.',
  form_left_out: { one: '{1} campo no se puede rellenar con Usugami. Puede que sea de solo lectura, un campo de contraseña, una firma o un botón.', many: '{1} campos no se pueden rellenar con Usugami. Puede que sean de solo lectura, campos de contraseña, firmas o botones.', other: '{1} campos no se pueden rellenar con Usugami. Puede que sean de solo lectura, campos de contraseña, firmas o botones.' },
  form_xfa: 'Este formulario usa XFA. Usugami no puede rellenarlo. Solicita un formulario PDF estándar (AcroForm).',
  form_field: 'Campo {1}',
  form_option: 'Opción {1}',
  form_no_answer: 'Sin respuesta',
  form_marked: 'Tiene campos editables',
  form_page: 'Formulario en la página {1}',
  form_no_fields_here: 'No hay campos editables en esta página. Elige una página marcada con un punto.',
};
