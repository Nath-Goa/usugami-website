// Page layout's screen (js/tools/page-layout/). Keys and English texts are the Android app's
// (strings.xml, PageLayoutOptions.kt). The tool's name, "Choose PDF", "File name", "A4", "US Letter",
// "Page 3" and the result screen's strings are in common.js and kit.js.
export default {
  // The main button: Crop PDF in Crop, the tool's own Save PDF in Pages per sheet.
  web_pdf_page_layout_action: 'Save PDF',
  pdf_layout_crop_action: 'Crop PDF',

  // The two modes.
  layout_mode_crop: 'Crop',
  layout_mode_sheets: 'Pages per sheet',

  // Crop.
  layout_crop_note: 'Cropping only hides what is outside the box, which stays in the file. To remove it for good, use Redact PDF.',
  layout_crop_page: 'Page shown',
  layout_crop_box: 'Crop box',
  layout_crop_box_hint: 'Drag the sides or corners of the box. It takes the same share of every page you crop.',

  // The crop box editor, for a screen reader: {1} is the page number; then the share kept, in %.
  layout_crop_preview_description: 'Page {1} with the crop box',
  layout_crop_preview_state: 'Keeps {1}% of the width and {2}% of the height',

  // The four rows of step buttons, and the buttons' names.
  layout_crop_left: 'Left',
  layout_crop_top: 'Top',
  layout_crop_right: 'Right',
  layout_crop_bottom: 'Bottom',
  layout_crop_more_left: 'Crop more off the left',
  layout_crop_less_left: 'Crop less off the left',
  layout_crop_more_top: 'Crop more off the top',
  layout_crop_less_top: 'Crop less off the top',
  layout_crop_more_right: 'Crop more off the right',
  layout_crop_less_right: 'Crop less off the right',
  layout_crop_more_bottom: 'Crop more off the bottom',
  layout_crop_less_bottom: 'Crop less off the bottom',
  layout_crop_whole: 'Whole page',

  // Pages to crop.
  layout_crop_pages: 'Pages to crop',
  layout_pages_all: 'All pages',
  layout_pages_some: 'Some pages',
  web_layout_pages_field: 'Pages',
  layout_pages_hint: 'For example: 2,5-7',

  // Pages per sheet.
  layout_sheets_paper: 'Paper size',
  layout_sheets_auto_note: 'Usugami turns the sheet whichever way the pages come out bigger.',
  layout_sheets_border: 'Border around each page',
  layout_sheets_preview: 'First sheet',
  layout_sheets_note: "Text stays sharp and can still be selected and searched. Comments and filled-in form fields are drawn as they look. Links, bookmarks and form fields don't work on the sheets.",

  // How each count is heard ("2 pages per sheet"), the line under the preview, and the preview for a screen reader.
  layout_sheets_count: {
    one: '{1} page per sheet',
    other: '{1} pages per sheet',
  },
  layout_sheets_made: {
    one: 'Your PDF will have {1} sheet.',
    other: 'Your PDF will have {1} sheets.',
  },
  layout_sheets_preview_description: {
    one: 'The first sheet, with {1} page',
    other: 'The first sheet, with {1} pages',
  },
};
