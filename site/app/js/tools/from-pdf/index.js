// PDF to images or text (the app's FromPdfOptions.kt, with runExportImages and runExportText): the
// pages of one PDF as JPG or PNG pictures at one of three sizes, or their text as one .txt file,
// pages without text read with text recognition. On the one-PDF host (tools/split/frame.js); the
// work is engine/from-pdf.js, the result the kit's (images, or the text file with its Text card).
import { h } from '../../core/dom.js';
import { t, tp, getLanguage, loadStrings } from '../../core/i18n.js';
import { segmented, switchRow, textField, uid, sheet, sectionHeading, fadeEdges, dropdown, note, alertDialog } from '../../core/ui.js';
import { pageGrid } from '../../core/pagegrid.js';
import { UserError } from '../../core/errors.js';
import { mountPdfTool, collapsible, updateSelection } from '../split/frame.js';
import {
  exportPages, chosenPages, tapPage, pagesLabel, exampleImageName, defaultExportName, progressLines,
  exportNotes, IMAGE_FORMATS, TEXT_FORMAT,
} from '../../engine/from-pdf/export.js';
import { defaultOcrLanguage, OCR_LANGUAGES, OCR_LANGUAGE_NAMES } from '../../engine/ocr/languages.js';

/** What the PDF is made into (ExportKind), its image formats and sizes, in the app's order, with their strings. */
const KINDS = [['images', 'export_kind_images'], ['text', 'export_kind_text']];
const FORMATS = [['jpg', 'export_format_jpg', 'export_format_jpg_summary'], ['png', 'export_format_png', 'export_format_png_summary']];
const SIZES = [
  ['small', 'web_export_size_small', 'export_size_small_summary'],
  ['medium', 'web_export_size_medium', 'export_size_medium_summary'],
  ['large', 'web_export_size_large', 'export_size_large_summary'],
];
const summaryOf = (list, value) => t(list.find(([v]) => v === value)[2]);

/** The ending of the files made: ".jpg", ".png" or ".txt". */
export function fileSuffix(kind, format) {
  return '.' + (kind === 'text' ? TEXT_FORMAT.extension : IMAGE_FORMATS[format].extension);
}

/** The problems that keep text recognition from starting: shown in a dialog, not a message. */
const OCR_PROBLEMS = new Set(['ocr_problem_download', 'ocr_problem_failed']);

/**
 * Waits for the working dialog to have gone (the host closes it once `run` has returned), so a
 * dialog opened next isn't under it, nor its focus given back to what was under it.
 */
async function afterWorkingDialog() {
  for (let i = 0; i < 200 && document.querySelector('.ui-dialog--progress'); i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * "Text recognition isn't available" (OcrProblemDialog with export_text_ocr_retry): nothing was
 * made, and turning off the switch is the way out.
 */
async function showOcrProblem(key) {
  await afterWorkingDialog();
  return alertDialog({
    title: t('ocr_problem_title'),
    message: h('div', { class: 'from-pdf-ocr-problem' }, h('p', null, t(key)), h('p', null, t('export_text_ocr_retry'))),
  });
}

/** The notes on a result (exportNotes), each a paragraph, in Usugami's language. */
function notesText(notes) {
  return notes.map((n) => (n.count == null ? t(n.key, ...n.args) : tp(n.key, n.count, ...n.args)));
}

/**
 * A file made, as the result shows it: an image or a text file has its size alone, not "1 page"
 * (ResultScreen.kt's FileDetails), and the result screen counts pages wherever it is given a count.
 */
function asShown({ pageCount, ...file }) {
  return file;
}

/** The lines under the working dialog's bar for the engine's progress (PdfToolsViewModel.tell), and how full the bar is. */
function told(done, total, stage) {
  const line = progressLines(done, total, stage).map((l) => t(l.key, ...l.args)).join('\n');
  // While text recognition downloads, its size not yet known, the bar is empty.
  if (stage === 'download') return [total > 0 ? done : 0, 100, line];
  return [done, total, line];
}

export async function mount(ctx) {
  // The text recognition strings (Text language, the download lines, its problems) are Images to
  // PDF's, as the app's are one set.
  await loadStrings('images');

  // Kept for the next PDF, as the app's (rememberSaveable without the PDF as its key): what to make
  // and how. The pages and the name belong to the PDF they were chosen for.
  let kind = 'images';
  let format = 'jpg';
  let size = 'medium';
  let readScans = true;
  // Text recognition reads Usugami's language unless another is picked, as in Create PDF.
  let language = defaultOcrLanguage(getLanguage());

  const build = (src, { engine, refresh }) => {
    const count = src.pageCount;
    let pages = '';
    let name = defaultExportName({ name: src.name });
    let gone = false;

    // Convert to: a sheet round the segmented track.
    const kindHeading = sectionHeading(t('export_kind_title'));
    kindHeading.id = uid('from-pdf-kind');
    const kinds = segmented({
      options: KINDS.map(([value, key]) => ({ value, label: t(key) })),
      value: kind,
      labelledBy: kindHeading.id,
      onChange: (v) => setKind(v),
    });
    const kindSheet = sheet({ content: kinds, padded: true, cls: 'from-pdf-kind-sheet' });

    // The pages (PagesChoice), for a PDF of more than one page: typed or tapped, the two in step.
    let pagesBlock = null;
    let grid = null;
    let stopFading = null;
    let countLine = null;
    const chosen = new Set();
    if (count > 1) {
      const pagesField = textField({
        label: t('web_export_pages'),
        helper: t('export_pages_hint'),
        ltr: true,
        value: pages,
        autocomplete: 'off',
        spellcheck: false,
        onInput: (v) => {
          pages = v;
          showPages();
        },
      });
      pagesField.classList.add('from-pdf-pages');
      pagesField.input.setAttribute('autocapitalize', 'off');
      pagesField.input.setAttribute('autocorrect', 'off');
      // Said as pages are typed or tapped: "To convert: 3 of 12".
      countLine = h('p', { class: 'from-pdf-count', 'aria-live': 'polite' });
      grid = pageGrid({
        count,
        thumbnail: (i, width, { signal }) => src.thumbnail(i, width, { signal }),
        selectable: true,
        selected: chosen,
        // Made in page order, so a tap writes them sorted.
        onToggle: (i) => {
          const next = tapPage(pages, count, i);
          if (next === pages) return;
          pages = next;
          pagesField.setValue(pages);
          showPages();
        },
        ariaLabel: t('web_export_pages'),
        moveButtons: false,
      });
      const picker = h('div', { class: 'from-pdf-picker' }, grid);
      // One row that scrolls sideways (PageRowPicker): up and down don't go to another row.
      picker.addEventListener('keydown', (e) => {
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target.closest?.('.ui-page')) e.stopPropagation();
      }, true);
      stopFading = fadeEdges(grid);
      pagesBlock = h('div', { class: 'from-pdf-pages-block' }, pagesField, countLine, picker);
    }

    function showPages() {
      if (!grid) return;
      const label = pagesLabel(pages, count);
      const text = t(label.key, ...label.args);
      if (countLine.textContent !== text) countLine.textContent = text;
      updateSelection(grid, chosen, chosenPages(pages, count));
      showName();
    }

    // Images: Format and Image size, each a track with what it means under it.
    const formatHeading = sectionHeading(t('export_format'));
    formatHeading.id = uid('from-pdf-format');
    const formatSummary = note('', { id: uid('from-pdf-format-summary') });
    const formats = segmented({
      options: FORMATS.map(([value, key]) => ({ value, label: t(key) })),
      value: format,
      labelledBy: formatHeading.id,
      onChange: (v) => {
        format = v;
        showImages();
        showName();
        refresh();
      },
    });
    formats.setAttribute('aria-describedby', formatSummary.id);
    const sizeHeading = sectionHeading(t('export_size'));
    sizeHeading.id = uid('from-pdf-size');
    sizeHeading.classList.add('from-pdf-size-heading');
    const sizeSummary = note('', { id: uid('from-pdf-size-summary') });
    const sizes = segmented({
      options: SIZES.map(([value, key]) => ({ value, label: t(key) })),
      value: size,
      labelledBy: sizeHeading.id,
      onChange: (v) => {
        size = v;
        showImages();
      },
    });
    sizes.setAttribute('aria-describedby', sizeSummary.id);
    const imagesBox = collapsible(
      h('div', { class: 'from-pdf-images' }, formatHeading, formats, formatSummary, sizeHeading, sizes, sizeSummary),
      { shown: kind === 'images', cls: 'from-pdf-section' },
    );

    function showImages() {
      formatSummary.textContent = summaryOf(FORMATS, format);
      sizeSummary.textContent = summaryOf(SIZES, size);
    }

    // Text: the note, and the switch with the language it reads in (the web app reads scans, so
    // Usugami Lite's line never shows).
    const languages = dropdown({
      label: t('ocr_language'),
      value: language,
      options: OCR_LANGUAGES.map((l) => ({ value: l, label: t(OCR_LANGUAGE_NAMES[l]) })),
      onChange: (v) => { language = v; },
    });
    const languageBox = collapsible(h('div', { class: 'from-pdf-language' }, languages), { shown: readScans, cls: 'from-pdf-language-section' });
    const scansRow = switchRow({
      label: t('export_text_read_scans'),
      detail: t('export_text_read_scans_detail'),
      checked: readScans,
      onChange: (b) => {
        readScans = b;
        languageBox.setShown(b);
      },
    });
    const textBox = collapsible(
      h('div', { class: 'from-pdf-text' },
        h('p', { class: 'from-pdf-text-note' }, t('export_text_note')),
        sheet({ content: [scansRow, languageBox], cls: 'from-pdf-scans-sheet' })),
      { shown: kind === 'text', cls: 'from-pdf-section' },
    );

    // This tool's own File name field (the host's isn't shown): its ending follows the choice, and
    // for images the line under it names the third page's image as it will be named.
    const nameHintId = uid('from-pdf-name-hint');
    const nameHint = note('', { id: nameHintId });
    const nameField = textField({
      label: t('file_name'),
      value: name,
      suffix: fileSuffix(kind, format),
      autocomplete: 'off',
      spellcheck: false,
      onInput: (v) => {
        name = v;
        showName();
      },
    });
    nameField.classList.add('from-pdf-name');
    nameField.input.setAttribute('autocapitalize', 'off');
    // Described by the example too, while it shows.
    const fieldSaid = nameField.input.getAttribute('aria-describedby') ?? '';
    const nameHintBox = collapsible(nameHint, { shown: kind === 'images', cls: 'from-pdf-name-hint' });

    function showName() {
      nameField.setSuffix(fileSuffix(kind, format));
      if (kind === 'images') {
        nameHint.textContent = t('export_images_name_hint', exampleImageName(name, pages, count) + fileSuffix('images', format));
      }
      nameField.input.setAttribute('aria-describedby', [fieldSaid, kind === 'images' ? nameHintId : null].filter(Boolean).join(' '));
    }

    function setKind(v) {
      if (v === kind) return;
      kind = v;
      imagesBox.setShown(kind === 'images');
      textBox.setShown(kind === 'text');
      nameHintBox.setShown(kind === 'images');
      showName();
      refresh();
    }

    const options = h('div', { class: 'from-pdf-options' },
      kindHeading, kindSheet, pagesBlock, imagesBox, textBox, nameField, nameHintBox);
    showImages();
    showPages();
    showName();

    return {
      nodes: [options],
      // The button stays on for as long as these options show.
      ready: () => true,
      // Typing isn't work to lose, as in the app (hasUnsavedWork).
      unsaved: () => false,
      label: () => t(kind === 'text' ? 'export_text_action' : 'export_images_action'),
      // The tool names its files itself, in its own field.
      suffix: () => null,
      // The pages to convert (all while none are typed): a problem is said in a snackbar, nothing made.
      prepare: () => ({ pages: exportPages(pages, count), kind, format, size, readScans, language, name }),
      run: async (input, plan, fileName, hooks) => {
        const onProgress = (done, total, stage) => hooks.onProgress(...told(done, total, stage));
        const progress = { signal: hooks.signal, onProgress };
        if (plan.kind === 'images') {
          const out = await engine.pdfToImages(src, { pages: plan.pages, format: plan.format, size: plan.size, name: plan.name }, progress);
          const notes = notesText(exportNotes(out));
          return { files: out.files.map(asShown), result: { zipName: out.zipName, notes, passwordRemoved: false } };
        }
        try {
          const out = await engine.pdfToText(src, { pages: plan.pages, name: plan.name, readScans: plan.readScans, language: plan.language }, progress);
          const notes = notesText(exportNotes(out, { readScans: plan.readScans }));
          return { files: [asShown(out.file)], result: { text: out.text, notes, passwordRemoved: false } };
        } catch (e) {
          if (!(e instanceof UserError) || !OCR_PROBLEMS.has(e.key)) throw e;
          // Nothing is made, so no result shows: the dialog says why, once the working one has gone.
          if (!gone) showOcrProblem(e.key);
          return [];
        }
      },
      destroy: () => {
        gone = true;
        stopFading?.();
        grid?.destroy();
      },
      // For tests and the screen's own checks.
      get kind() { return kind; },
      get pages() { return pages; },
      get name() { return name; },
    };
  };

  return mountPdfTool(ctx, {
    id: 'from-pdf',
    namespace: 'from-pdf',
    action: 'pdf_to_images_or_text_action',
    css: new URL('./from-pdf.css', import.meta.url),
    engine: () => import('../../engine/from-pdf.js'),
    defaultName: (src) => defaultExportName({ name: src.name }),
    build,
  });
}
