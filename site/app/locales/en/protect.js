// Protect PDF's strings (js/tools/protect/). Keys and English texts are the Android app's
// (strings.xml). The tool's name, its note under a protected result, "Password" and the result
// screen's strings are in common.js and kit.js.
export default {
  protect_add: 'Add password',
  protect_remove: 'Remove password',
  protect_add_many: { one: 'Add password to {1} PDF', other: 'Add password to {1} PDFs' },
  protect_remove_many: { one: 'Remove password from {1} PDF', other: 'Remove password from {1} PDFs' },
  protect_again: 'Type it again',
  protect_show: 'Show password',
  protect_hide: 'Hide password',
  protect_advice: "A short password can be guessed. Usugami can't recover a forgotten one. Your original file stays as it was.",
  protect_note: 'Anyone with the password can open, print and change the PDF, and can take the password off again. Send the password separately from the file.',
  protect_mismatch: "The passwords don't match.",
  protect_too_long: 'This password is too long. Use fewer characters.',
  protect_character: "This password has a character that can't be used. Try letters, numbers and common symbols.",
  protect_direction: "A password with Arabic or Hebrew letters must begin and end with one, and can't have Latin letters.",
  protect_remove_note: 'Saves a copy that opens without a password. Your original file stays as it was.',
  protect_none: 'This PDF has no password.',
  protect_none_many: 'These PDFs have no password.',

  // ---- The web app's own strings ----

  // Read out before the password that Show password puts on the screen.
  web_protect_shown: 'Password as typed:',
};
