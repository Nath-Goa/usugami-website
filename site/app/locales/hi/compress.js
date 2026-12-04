// compress strings in "hi", in the order of locales/en/compress.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_compress_action: 'PDF कंप्रेस करें',
  pdf_compress_action_many: { one: '{1} PDF कंप्रेस करें', other: '{1} PDF कंप्रेस करें' },
  pdf_compress_note: 'टेक्स्ट और ड्रॉइंग साफ़ रहते हैं। जहां जगह बचती है, वहां इमेज छोटी की जाती हैं।',
  compression_for_all: 'सभी PDF का कंप्रेशन',
  compression_for_all_hint: 'किसी एक को उसका अपना स्तर देने के लिए उसे नीचे बदलें।',
  pdf_no_reduction: 'यह PDF पहले से ही छोटी है; इसका मूल साइज़ रखा गया।',
  pdf_not_smaller: 'यह PDF और छोटी नहीं की जा सकी।',
  batch_not_smaller: { one: '{2} को और छोटा नहीं किया जा सका।', other: '{1} PDF और छोटी नहीं की जा सकीं: {2}।' },
  compress_gray: 'ब्लैक एंड व्हाइट',
  compress_gray_detail: 'रंगों को स्लेटी शेड में बदलें',
  compress_gray_detail_many: 'सभी PDF के रंगों को स्लेटी शेड में बदलें',
  pdf_gray_not_smaller: 'यह PDF अब ब्लैक एंड व्हाइट है, लेकिन इसे और छोटा नहीं किया जा सका।',
  batch_gray_not_smaller: { one: '{2} अब ब्लैक एंड व्हाइट है, लेकिन इसे और छोटा नहीं किया जा सका।', other: '{1} PDF अब ब्लैक एंड व्हाइट हैं, लेकिन इन्हें और छोटा नहीं किया जा सका: {2}।' },
  pdf_gray_partial: 'इस PDF के कुछ हिस्से स्लेटी नहीं किए जा सके और अब भी रंगीन हैं।',
  batch_gray_partial: { one: '{2} के कुछ हिस्से स्लेटी नहीं किए जा सके और अब भी रंगीन हैं।', other: '{1} PDF के कुछ हिस्से स्लेटी नहीं किए जा सके और अब भी रंगीन हैं: {2}।' },
};
