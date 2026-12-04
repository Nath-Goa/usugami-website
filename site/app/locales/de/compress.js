// compress strings in "de", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'PDF komprimieren',
  pdf_compress_action_many: { one: '{1} PDF komprimieren', other: '{1} PDFs komprimieren' },
  pdf_compress_note: 'Text und Zeichnungen bleiben scharf. Bilder werden verkleinert, wo es Platz spart.',
  compression_for_all: 'Komprimierung für alle PDFs',
  compression_for_all_hint: 'Stelle unten für ein einzelnes PDF eine eigene Stufe ein.',
  pdf_no_reduction: 'Dieses PDF ist bereits kompakt, daher wurde die Originalgröße beibehalten.',
  pdf_not_smaller: 'Dieses PDF konnte nicht weiter verkleinert werden.',
  batch_not_smaller: { one: '{2} konnte nicht weiter verkleinert werden.', other: '{1} PDFs konnten nicht weiter verkleinert werden: {2}.' },
  compress_gray: 'Schwarz-Weiß',
  compress_gray_detail: 'Farben in Graustufen umwandeln',
  compress_gray_detail_many: 'Farben aller PDFs in Graustufen umwandeln',
  pdf_gray_not_smaller: 'Dieses PDF ist jetzt schwarz-weiß, konnte aber nicht weiter verkleinert werden.',
  batch_gray_not_smaller: { one: '{2} ist jetzt schwarz-weiß, konnte aber nicht weiter verkleinert werden.', other: '{1} PDFs sind jetzt schwarz-weiß, konnten aber nicht weiter verkleinert werden: {2}.' },
  pdf_gray_partial: 'In diesem PDF konnten einige Teile nicht in Graustufen umgewandelt werden und sind noch farbig.',
  batch_gray_partial: { one: 'In {2} konnten einige Teile nicht in Graustufen umgewandelt werden und sind noch farbig.', other: 'In {1} PDFs konnten einige Teile nicht in Graustufen umgewandelt werden und sind noch farbig: {2}.' },
};
