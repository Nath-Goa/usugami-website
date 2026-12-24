// protect strings in "es", in the order of locales/en/protect.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  protect_add: 'Añadir contraseña',
  protect_remove: 'Quitar contraseña',
  protect_add_many: { one: 'Añadir contraseña a {1} PDF', many: 'Añadir contraseña a {1} PDF', other: 'Añadir contraseña a {1} PDF' },
  protect_remove_many: { one: 'Quitar contraseña de {1} PDF', many: 'Quitar contraseña de {1} PDF', other: 'Quitar contraseña de {1} PDF' },
  protect_again: 'Escríbela otra vez',
  protect_show: 'Mostrar contraseña',
  protect_hide: 'Ocultar contraseña',
  protect_advice: 'Una contraseña corta se puede adivinar. Usugami no puede recuperar una contraseña olvidada. Tu archivo original se queda como estaba.',
  protect_note: 'Cualquiera que tenga la contraseña puede abrir, imprimir y modificar el PDF, y también puede quitarle la contraseña. Envía la contraseña por separado del archivo.',
  protect_mismatch: 'Las contraseñas no coinciden.',
  protect_too_long: 'Esta contraseña es demasiado larga. Usa menos caracteres.',
  protect_character: 'Esta contraseña tiene un carácter que no se puede usar. Prueba con letras, números y símbolos comunes.',
  protect_direction: 'Una contraseña con letras árabes o hebreas debe empezar y terminar con una de ellas, y no puede tener letras latinas.',
  protect_remove_note: 'Guarda una copia que se abre sin contraseña. Tu archivo original se queda como estaba.',
  protect_none: 'Este PDF no tiene contraseña.',
  protect_none_many: 'Estos PDF no tienen contraseña.',
  web_protect_shown: 'Contraseña escrita:',
};
