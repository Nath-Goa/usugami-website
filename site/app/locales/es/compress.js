// compress strings in "es", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-es/strings.xml (node tools/import-strings.mjs es); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'Comprimir PDF',
  pdf_compress_action_many: { one: 'Comprimir {1} PDF', many: 'Comprimir {1} PDF', other: 'Comprimir {1} PDF' },
  pdf_compress_note: 'El texto y los dibujos se mantienen nítidos. Las imágenes se reducen cuando así se ahorra espacio.',
  compression_for_all: 'Compresión de todos los PDF',
  compression_for_all_hint: 'Cambia uno de abajo para darle su propio nivel.',
  pdf_no_reduction: 'Este PDF ya es compacto; se conservó el tamaño original.',
  pdf_not_smaller: 'No se pudo reducir más este PDF.',
  batch_not_smaller: { one: 'No se pudo reducir más {2}.', many: 'No se pudieron reducir más {1} PDF: {2}.', other: 'No se pudieron reducir más {1} PDF: {2}.' },
  compress_gray: 'Blanco y negro',
  compress_gray_detail: 'Convierte los colores en tonos de gris',
  compress_gray_detail_many: 'Convierte los colores de todos los PDF en tonos de gris',
  pdf_gray_not_smaller: 'Este PDF ahora está en blanco y negro, pero no se pudo reducir más.',
  batch_gray_not_smaller: { one: '{2} ahora está en blanco y negro, pero no se pudo reducir más.', many: '{1} PDF ahora están en blanco y negro, pero no se pudieron reducir más: {2}.', other: '{1} PDF ahora están en blanco y negro, pero no se pudieron reducir más: {2}.' },
  pdf_gray_partial: 'Algunas partes de este PDF no se pudieron pasar a gris y siguen en color.',
  batch_gray_partial: { one: 'Algunas partes de {2} no se pudieron pasar a gris y siguen en color.', many: 'Algunas partes de {1} PDF no se pudieron pasar a gris y siguen en color: {2}.', other: 'Algunas partes de {1} PDF no se pudieron pasar a gris y siguen en color: {2}.' },
};
