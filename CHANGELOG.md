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
- A PDF with a damaged byte in a page's description lost that page, with nothing said, in
  **Merge PDF**, **Split PDF**, **Compress PDF** and other tools, and **Reorganize PDF** failed
  on it. The page is now read as viewers read it.
- **Add page numbers**, **Add watermark** and **Edit PDF** failed, and **Sign PDF** refused the
  file, when part of a PDF's page tree lacks its type.
- **Sign PDF** put the signature on the page after the one you chose when an earlier page
  lacks its type.
- **Edit PDF** couldn't save a PDF that gives no size for a page.
- A PDF protected with the older AES-256 of Acrobat 9 was said to have a wrong password when
  its password has accented or non-Latin letters.
- The copy **Fill PDF form** saves lost the tick of a check box that has no drawing of its
  own, in a form that asks viewers to draw its fields.
- **Fill PDF form** changed a text field you opened and closed with **OK** without typing,
  when its text was longer than the field allows or had line breaks as some programs write
  them. A long answer could be cut.
- In Safari, the arrow keys in the field list of **Fill PDF form** could leave the chosen row
  half hidden.
- A saved file too large to keep in **Recent files** could take every other file off the
  list. Now a file leaves the list to make room only when the new one fits.
- A tool opened online but not yet given a PDF said a good PDF may be damaged when you
  picked one offline.
