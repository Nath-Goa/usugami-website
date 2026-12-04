// watermark strings in "hi", in the order of locales/en/watermark.js. Strings with the Android app's
// keys come from its values-hi/strings.xml (node tools/import-strings.mjs hi); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_watermark_action: 'वॉटरमार्क जोड़ें',
  pdf_watermark_action_many: { one: '{1} PDF में वॉटरमार्क जोड़ें', other: '{1} PDF में वॉटरमार्क जोड़ें' },
  watermark_text: 'वॉटरमार्क का टेक्स्ट',
  watermark_text_hint: 'हर पेज के बीच में बड़े अक्षरों में लिखा जाएगा',
  watermark_color: 'रंग',
  color_gray: 'स्लेटी',
  watermark_opacity: 'अपारदर्शिता',
  opacity_translucent: 'पारदर्शी',
  opacity_semi: 'आधा पारदर्शी',
  opacity_opaque: 'अपारदर्शी',
  watermark_preview: 'झलक',
  watermark_preview_description: 'वॉटरमार्क के साथ पेज 1',
  watermark_for_all_hint: 'हर PDF पर यही वॉटरमार्क लगेगा। झलक में पहली PDF दिखती है।',
};
