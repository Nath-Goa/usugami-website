// Compress PDF (tools/compress/, engine/compress.js). Keys and English texts are the Android app's
// (strings.xml); those the app doesn't have start with web_. The result screen's "Compressed from …"
// and "Already compact…" lines are the kit's (kit.js); Couldn't process … is common.js's batch_failed.
export default {
  pdf_compress_action: 'Compress PDF',
  // The button with several PDFs (never fewer than 2).
  pdf_compress_action_many: { one: 'Compress {1} PDF', other: 'Compress {1} PDFs' },
  pdf_compress_note: 'Text and drawings stay sharp. Images are reduced where it saves space.',
  compression_for_all: 'Compression for all PDFs',
  compression_for_all_hint: 'Change one below to give it a level of its own.',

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
