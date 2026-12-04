// flatten strings in "es", in the order of locales/en/flatten.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_flatten_action: 'Acoplar PDF',
  pdf_flatten_action_many: { one: 'Acoplar {1} PDF', many: 'Acoplar {1} PDF', other: 'Acoplar {1} PDF' },
  flatten_note: 'Los campos de formulario, los comentarios y los dibujos pasan a formar parte de la página, así que ya no se pueden cambiar ni rellenar. Los enlaces siguen funcionando.',
  flatten_nothing: 'Este PDF no tiene campos de formulario ni comentarios que acoplar.',
  flatten_xfa_only: 'El formulario de este PDF es un formulario XFA dinámico, que Usugami no puede acoplar.',
  flatten_xfa_only_many: 'Los formularios de estos PDF son formularios XFA dinámicos, que Usugami no puede acoplar.',
  flatten_xfa_dropped: 'Este PDF tenía un formulario XFA dinámico, que se quitó. Sus demás campos de formulario y comentarios se acoplaron.',
  flatten_xfa_dropped_many: 'Estos PDF tenían un formulario XFA dinámico, que se quitó. Sus demás campos de formulario y comentarios se acoplaron.',
  flatten_fields_kept: { one: '{1} campo de formulario tiene texto que Usugami no puede dibujar con su fuente, así que se dejó rellenable para conservar ese texto.', many: '{1} campos de formulario tienen texto que Usugami no puede dibujar con su fuente, así que se dejaron rellenables para conservar ese texto.', other: '{1} campos de formulario tienen texto que Usugami no puede dibujar con su fuente, así que se dejaron rellenables para conservar ese texto.' },
  flatten_fields_kept_many: 'Algunos campos de formulario tienen texto que Usugami no puede dibujar con su fuente, así que se dejaron rellenables para conservar ese texto.',
  batch_nothing_to_flatten: { one: '{2} no tiene campos de formulario ni comentarios que acoplar, así que se dejó fuera.', many: '{1} PDF no tienen campos de formulario ni comentarios que acoplar, así que se dejaron fuera: {2}.', other: '{1} PDF no tienen campos de formulario ni comentarios que acoplar, así que se dejaron fuera: {2}.' },
};
