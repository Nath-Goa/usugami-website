# Changelog

## [Unreleased]

### Added

- **Tell us what's missing** opens an email draft or a public GitHub discussion from Settings
  and About. **Ask for this tool** offers the same choice when a search finds nothing.
  The draft leaves out the search, files and device details.
- Find tools in all nine languages by the task, such as signing a form or shrinking a PDF to email.
- Tool pages and Download offer editable feedback drafts. The edition guide explains which
  APK to choose for a small download, searchable scans or translation.
- Start a scan, sign a form or shrink an attachment directly from the website’s Home page.
- **Fill PDF form** lets you type in fields and tick boxes on the page or in a list.
  The saved copy stays editable. The new guide links straight to the tool from Home.
- **Compress PDF** can aim for a size in MB for each file. The result shows when a limit
  could not be met and checks the size again if you add a watermark.
- **Images to PDF and scans** can keep original resolution. Turn off **Compress pictures**
  for photos, cropped scans and ID cards. The switch and last level are remembered. Hidden
  photo metadata and motion video stay out of the PDF.
- **Documents to PDF** can keep the original resolution of pictures in Word, PowerPoint,
  Excel and EPUB files. Whole pictures, including any cropped areas, can be extracted
  when compression is off. Documents and the reader share a separate switch and level.
- **Protect PDF** saves a copy of a PDF that needs a password to open (AES-256), or a copy
  without its password. One password covers several PDFs at once.
- **Sign PDF** can keep your signature in this browser for next time. It is off until you turn
  it on, and you can delete it in Settings. Anyone who uses this browser profile can use it.
- **Fill PDF form** fills in radio buttons, drop-down lists, including those you can type in,
  list boxes and check boxes with several choices. It tells you how many fields it can't
  fill in.

### Changed

- The web app uses PDF.js 6.5.438 (it was 6.4.299), fflate 0.8.4 (0.8.3), libheif-js 1.23.7
  (1.23.5) and the latest Roboto and Noto Sans font packages.
- About and Download follow Android 4.4.0. The edition sizes come from the signed APKs
  on GitHub. Privacy explains feedback drafts and form answers on Android and the web.
- When a font in a redacted PDF still holds traces of the redacted pages, the warning on the
  result now sits under the file and has a button that redoes the redaction with every page
  saved as a picture. The new PDF takes the first one's place, and the first is removed from
  Recent files. Copies you have already downloaded, saved or shared stay as they are.
- For a copy that has a password, the result screen offers no preview, watermark or Print,
  and Recent files offers no Print. **Open** on the result screen uses a browser tab, whose
  viewer asks for the password.
- Privacy describes the kept signature and what the web app does with PDF passwords.

### Fixed

- In a password-protected PDF written by some other programs, titles, bookmarks, form answers
  and notes with brackets or backslashes, or with Arabic, Hindi or Chinese letters stored as
  those bytes, could come out changed, or the saved PDF could be damaged. This happened in
  every tool except Document info.
- A password-protected PDF with a cross-reference stream lost its title and other details in
  every tool except Document info.
- Metadata that a password-protected PDF leaves unencrypted was scrambled by every tool except
  Document info. It is now read as it is.
- **Flatten PDF**, and the copy **Fill PDF form** saves, could show two radio buttons of a
  group as chosen when a form that asks viewers to draw its fields numbers the buttons
  from 1.
- **Flatten PDF**, and the copy **Fill PDF form** saves, could show the wrong name in a
  drop-down list when two choices have the same value.
