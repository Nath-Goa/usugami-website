// document-info strings in "de", in the order of locales/en/document-info.js. Strings with the Android app's
// keys come from its values-de/strings.xml (node tools/import-strings.mjs de); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  web_pdf_document_info_action: 'PDF speichern',
  docinfo_reading: 'Infos zu diesem PDF werden gelesen…',
  docinfo_title: 'Titel',
  docinfo_author: 'Autor',
  docinfo_subject: 'Thema',
  docinfo_keywords: 'Stichwörter',
  docinfo_keywords_hint: 'Trenne Stichwörter durch Kommas.',
  docinfo_cut: 'Der Text ist zu lang, um ganz angezeigt zu werden. Wenn du ihn änderst, bleibt nur das erhalten, was du hier siehst.',
  docinfo_about: 'Über dieses PDF',
  docinfo_created: 'Erstellt',
  docinfo_changed: 'Geändert',
  docinfo_made_with: 'Erstellt mit',
  web_docinfo_pages: 'Seiten',
  docinfo_version: 'PDF-Version',
  docinfo_size: 'Dateigröße',
  docinfo_not_set: 'Nicht angegeben',
  docinfo_will_be_removed: 'Wird entfernt',
  docinfo_remove_all: 'Alle Infos entfernen',
  docinfo_remove_all_hint: 'Entfernt Titel, Autor, Thema, Stichwörter, Datumsangaben und App-Namen sowie versteckte Infos, die andere Apps in einem PDF ablegen. Seiten, Kommentare, Formularfelder und Unterschriften bleiben erhalten.',
  docinfo_removing: 'Alle Infos werden beim Speichern entfernt. Du kannst trotzdem Titel, Autor, Thema oder Stichwörter neu eingeben.',
  docinfo_signed_note: 'Dieses PDF ist digital signiert. Beim Speichern entsteht ein neues PDF, in dem die Signatur nicht gültig ist. Deine Originaldatei bleibt unverändert.',
  docinfo_xmp_dropped: 'Einige zusätzliche Infos in diesem PDF konnten nicht gelesen werden und fehlen deshalb im neuen PDF.',
};
