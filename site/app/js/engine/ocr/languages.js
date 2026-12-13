// The languages text recognition reads (the app's OcrLanguage), apart from the engine, so a screen
// can offer them without loading it. engine/ocr.js exports these too.

/**
 * The languages text recognition offers (the app's OcrLanguage), in its order. Arabic is an app
 * language but not one of these: neither of the app's recognizers reads it, and nor does this one.
 */
export const OCR_LANGUAGES = ['en', 'fr', 'es', 'hi', 'de', 'pt', 'id', 'it'];

/** The string key naming each language in "Text language" (strings.xml). */
export const OCR_LANGUAGE_NAMES = {
  en: 'ocr_english', fr: 'ocr_french', es: 'ocr_spanish', hi: 'ocr_hindi',
  de: 'ocr_german', pt: 'ocr_portuguese', id: 'ocr_indonesian', it: 'ocr_italian',
};

/**
 * Text recognition starts on the app's language (README), English when it has no model for it: in
 * Arabic, which nothing here reads, it starts on English, as in the app (AppLanguage.ARABIC).
 */
export function defaultOcrLanguage(appLanguage) {
  const code = String(appLanguage ?? '').toLowerCase().split(/[-_]/)[0];
  return OCR_LANGUAGES.includes(code) ? code : 'en';
}
