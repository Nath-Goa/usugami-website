// Compress PDF (tools/compress/, engine/compress.js). Keys and English texts are the Android app's
// (strings.xml); those the app doesn't have start with web_. The result screen's "Compressed from …"
// and "Already compact…" lines are the kit's (kit.js); Couldn't process … is common.js's batch_failed.
export default {
  pdf_compress_action: 'Compress PDF',
  // The button with several PDFs (never fewer than 2).
  pdf_compress_action_many: { one: 'Compress {1} PDF', other: 'Compress {1} PDFs' },
  pdf_compress_note: 'Text and drawings stay sharp. Images are reduced where it saves space.',
  compression_for_all: 'Compression for all PDFs',
  compression_for_all_hint: 'Choose a level or size for each PDF below.',

  // A decimal upload limit for a single file or a batch.
  size_target: 'Target size',
  size_limit: 'Make it smaller than',
  size_mb: '{1} MB',
  size_limit_mb: 'Limit (MB)',
  size_limit_detail: 'Choose a size or enter one. If the PDF can’t fit, you’ll get the smallest copy Usugami can make.',
  size_invalid: 'Enter a number above zero with up to three decimal places.',
  size_under: 'Under {1}',
  size_original: 'Already under {1}. Original kept.',
  size_missed: 'Couldn’t get below {1}. This is the smallest result.',
  size_marked_over: 'With the watermark, this PDF is not under {1}.',

  // After compressing one PDF that didn't get smaller.
  pdf_no_reduction: 'This PDF is already compact; the original size was kept.',
  // One that had a password, or got the Usugami watermark: it couldn't keep the original, and the
  // new PDF is no smaller.
  pdf_not_smaller: "This PDF couldn't be made any smaller.",
  // Several PDFs: {1} counts those that had a password, or got the Usugami watermark, and came out no
  // smaller (never 0), {2} lists their names.
  batch_not_smaller: { one: "{2} couldn't be made any smaller.", other: "{1} PDFs couldn't be made any smaller: {2}." },

  // Black and white: the switch row under the levels; its detail for one PDF and for several.
  compress_gray: 'Black and white',
  compress_gray_detail: 'Turn colors into shades of gray',
  compress_gray_detail_many: 'Turn the colors of all PDFs into shades of gray',

  // One PDF made all gray that came out no smaller; several: {1} counts them (never 0), {2} names them.
  pdf_gray_not_smaller: "This PDF is black and white now, but it couldn't be made any smaller.",
  batch_gray_not_smaller: { one: "{2} is black and white now, but it couldn't be made any smaller.", other: "{1} PDFs are black and white now, but they couldn't be made any smaller: {2}." },

  // Black and white left some part of a PDF in colour; several: {1} counts them, {2} names them.
  pdf_gray_partial: "Some parts of this PDF couldn't be made gray and are still in color.",
  batch_gray_partial: { one: "Some parts of {2} couldn't be made gray and are still in color.", other: "Some parts of {1} PDFs couldn't be made gray and are still in color: {2}." },

  // ---- The web app's own strings ----

};
