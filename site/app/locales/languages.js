// The languages the web app's screens come in: the Android app's nine (AppLanguage.kt), in its
// order, each with its own name. Each has a folder locales/<code>/ with the same namespace files as
// locales/en/ (a string missing in a language falls back to English). Indonesian is `id` here and
// `values-in` in the app; Portuguese is the app's pt-BR (values-pt).
//
// To add another, once the Android app has it (docs/ARCHITECTURE.md, "To add a language"):
//   1. node tools/import-strings.mjs <code>   writes locales/<code>/ from the app's strings.xml
//      and lists the web_ strings (the app has none like them) still to translate by hand;
//   2. translate those web_ strings (the file size units web_size_* first, as Android writes them
//      in that language);
//   3. add the language here, in the app's order: { code, name (its own name), dir }; for 'rtl' also
//      the first-paint list in app/index.html, for Latin digits intlLocale in core/i18n.js; fonts
//      and recognition data: ARCHITECTURE.md steps 5 and 6;
//   4. add its code to LANGUAGES in sw.js, so the app opens in it offline (tests/shell.test.mjs
//      fails until the two lists agree);
//   5. npm test, and open the app once in a private window: the first launch's language screen.
// With more than one language, the app asks for one the first time it opens, as the Android app
// does, and Settings lists them.

export const LANGUAGES = [
  { code: 'en', name: 'English', dir: 'ltr' },
  { code: 'fr', name: 'Français', dir: 'ltr' },
  { code: 'es', name: 'Español', dir: 'ltr' },
  { code: 'hi', name: 'हिन्दी', dir: 'ltr' },
  { code: 'de', name: 'Deutsch', dir: 'ltr' },
  { code: 'pt', name: 'Português (Brasil)', dir: 'ltr' },
  { code: 'id', name: 'Bahasa Indonesia', dir: 'ltr' },
  { code: 'it', name: 'Italiano', dir: 'ltr' },
  { code: 'ar', name: 'العربية', dir: 'rtl' },
];
