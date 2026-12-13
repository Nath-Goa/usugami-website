// compress strings in "it", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-it/strings.xml (node tools/import-strings.mjs it); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'Comprimi PDF',
  pdf_compress_action_many: { one: 'Comprimi {1} PDF', many: 'Comprimi {1} PDF', other: 'Comprimi {1} PDF' },
  pdf_compress_note: 'Testo e disegni restano nitidi. Le immagini vengono ridotte dove si risparmia spazio.',
  compression_for_all: 'Compressione per tutti i PDF',
  compression_for_all_hint: 'Modifica un PDF qui sotto per dargli un livello tutto suo.',
  pdf_no_reduction: 'Questo PDF è già compatto: è stata mantenuta la dimensione originale.',
  pdf_not_smaller: 'Non è stato possibile ridurre ulteriormente questo PDF.',
  batch_not_smaller: { one: 'Non è stato possibile ridurre ulteriormente {2}.', many: 'Non è stato possibile ridurre ulteriormente {1} PDF: {2}.', other: 'Non è stato possibile ridurre ulteriormente {1} PDF: {2}.' },
  compress_gray: 'Bianco e nero',
  compress_gray_detail: 'Trasforma i colori in sfumature di grigio',
  compress_gray_detail_many: 'Trasforma i colori di tutti i PDF in sfumature di grigio',
  pdf_gray_not_smaller: 'Questo PDF ora è in bianco e nero, ma non è stato possibile ridurlo ulteriormente.',
  batch_gray_not_smaller: { one: '{2} ora è in bianco e nero, ma non è stato possibile ridurlo ulteriormente.', many: '{1} PDF ora sono in bianco e nero, ma non è stato possibile ridurli ulteriormente: {2}.', other: '{1} PDF ora sono in bianco e nero, ma non è stato possibile ridurli ulteriormente: {2}.' },
  pdf_gray_partial: 'Alcune parti di questo PDF non sono state rese in grigio e sono ancora a colori.',
  batch_gray_partial: { one: 'Alcune parti di {2} non sono state rese in grigio e sono ancora a colori.', many: 'Alcune parti di {1} PDF non sono state rese in grigio e sono ancora a colori: {2}.', other: 'Alcune parti di {1} PDF non sono state rese in grigio e sono ancora a colori: {2}.' },
};
