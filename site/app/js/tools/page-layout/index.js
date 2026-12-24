// Page layout (the app's PageLayoutOptions.kt, with runPageLayout): on the one-PDF host, a sheet
// with the two modes. Crop: the note, the page shown (a strip of the pages), the crop box drawn on
// that page with its handles, a sheet of − and + buttons for each side, Whole page, and the pages to
// crop. Pages per sheet: 2, 4, 6 or 9, the paper (as the first page until one is tapped), a border
// round each page, the first sheet as it will be, how many sheets, and the note. The button says
// Crop PDF or Save PDF; the choices are remembered for that PDF only (the host builds them anew for
// each PDF). The engine is engine/layout.js (docs/api/layout.md).
import { h } from '../../core/dom.js';
import { t, tp } from '../../core/i18n.js';
import { segmented, sheet, note, sectionHeading, textField, switchRow, iconButton, button, uid } from '../../core/ui.js';
import { parsePageSelection } from '../../engine/page-selection.js';
import {
  WHOLE, isWhole, sameShare, stepped, CropHandle, COUNTS, PAPERS, paperFor, sheets, defaultLayoutName,
} from '../../engine/layout/geometry.js';
import { pageStrip, stripStyles } from '../redact/strip.js';
import { mountPdfTool, collapsible } from '../split/frame.js';
import { cropEditor } from './crop-editor.js';
import { sheetPreview } from './sheet-preview.js';

/** The four sides with their names and the names of their − and + buttons, in the app's order. */
const SIDES = [
  [CropHandle.LEFT, 'layout_crop_left', 'layout_crop_less_left', 'layout_crop_more_left'],
  [CropHandle.TOP, 'layout_crop_top', 'layout_crop_less_top', 'layout_crop_more_top'],
  [CropHandle.RIGHT, 'layout_crop_right', 'layout_crop_less_right', 'layout_crop_more_right'],
  [CropHandle.BOTTOM, 'layout_crop_bottom', 'layout_crop_less_bottom', 'layout_crop_more_bottom'],
];

/**
 * Turns `b` on or off. Off while it has the focus (a step that reached its limit, Whole page once
 * pressed), it is only marked off (aria-disabled), so the focus stays on it rather than falling to
 * the page; it is turned off for good once the focus leaves it.
 */
function setOn(b, on) {
  if (on) {
    b.disabled = false;
    b.removeAttribute('aria-disabled');
  } else if (document.activeElement === b) {
    b.setAttribute('aria-disabled', 'true');
  } else {
    b.removeAttribute('aria-disabled');
    b.disabled = true;
  }
}
const isOff = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';
function offOnBlur(b) {
  b.addEventListener('blur', () => {
    if (b.getAttribute('aria-disabled') !== 'true') return;
    b.removeAttribute('aria-disabled');
    b.disabled = true;
  });
}

/** A segmented track whose options a screen reader hears by other words ("2 pages per sheet"). */
function described(track, words) {
  track.querySelectorAll('.ui-segment').forEach((b, i) => {
    if (words[i]) b.setAttribute('aria-label', words[i]);
  });
  return track;
}

export async function mount(ctx) {
  // The options of the PDF open now, for the screen's tests.
  let current = null;

  const build = (src, { engine, refresh }) => {
    const count = src.pageCount;
    // The choices, for this PDF only (PageLayoutChoices): another PDF starts with these again.
    const s = {
      mode: 'crop',
      crop: WHOLE,
      pageShown: 0,
      somePages: false,
      pagesText: '',
      perSheet: COUNTS[0],
      paper: null,
      border: false,
    };
    // Every page's size as shown, from the PDF the previews show: the paper and the first sheet
    // follow them once they are known (null until then, and for a PDF they can't be read from).
    let sizes = null;
    let gone = false;

    // ---- The mode ----
    const modes = segmented({
      options: [{ value: 'crop', label: t('layout_mode_crop') }, { value: 'sheets', label: t('layout_mode_sheets') }],
      value: s.mode,
      label: t('tool_page_layout'),
      onChange: (mode) => {
        s.mode = mode;
        cropSection.setShown(mode === 'crop');
        sheetsSection.setShown(mode === 'sheets');
        if (mode === 'sheets') showSheets();
        refresh();
      },
    });
    modes.classList.add('layout-modes');
    const modeSheet = sheet({ content: modes, padded: true, cls: 'layout-mode-sheet' });

    // ---- Crop ----
    const cropParts = [note(t('layout_crop_note'))];

    let strip = null;
    if (count > 1) {
      const heading = sectionHeading(t('layout_crop_page'));
      heading.id = uid('layout-page');
      // Page layout marks no pages, so the strip's "marked" description is never used.
      strip = pageStrip({ source: src, count, selected: s.pageShown, labelledBy: heading.id, onSelect: (i) => showPage(i) });
      strip.classList.add('layout-strip');
      cropParts.push(heading, strip);
    }

    const editor = cropEditor({
      source: src,
      index: s.pageShown,
      crop: s.crop,
      sizeOf: (i) => sizes?.[i] ?? null,
      onCrop: (box) => setCrop(box),
    });
    cropParts.push(
      sectionHeading(t('layout_crop_box')),
      h('div', { class: 'layout-editor-block' }, editor, h('p', { class: 'layout-hint' }, t('layout_crop_box_hint'))),
    );

    // A row for each side: its name, then its − and + buttons; a screen reader hears the buttons' names.
    const steps = [];
    const rows = SIDES.map(([side, name, less, more]) => {
      const stepButton = (grows, label, glyph) => {
        const b = iconButton({
          icon: glyph,
          label: t(label),
          // Each press steps the box as it is then.
          onClick: () => { if (!isOff(b)) setCrop(stepped(s.crop, side, grows)); },
        });
        offOnBlur(b);
        steps.push({ b, side, more: grows });
        return b;
      };
      return h('div', { class: 'layout-side' },
        h('span', { class: 'layout-side-name', 'aria-hidden': 'true' }, t(name)),
        stepButton(false, less, 'remove'),
        stepButton(true, more, 'add'));
    });
    const whole = button({
      variant: 'text',
      label: t('layout_crop_whole'),
      onClick: () => { if (!isOff(whole)) setCrop(WHOLE); },
      cls: 'layout-whole',
    });
    offOnBlur(whole);
    cropParts.push(h('div', { class: 'layout-steps' }, sheet({ content: rows, divided: true, inset: 16, cls: 'layout-sides' }), whole));

    let pagesField = null;
    let someTrack = null;
    if (count > 1) {
      const heading = sectionHeading(t('layout_crop_pages'));
      heading.id = uid('layout-pages');
      pagesField = textField({
        label: t('web_layout_pages_field'),
        helper: t('layout_pages_hint'),
        ltr: true,
        value: s.pagesText,
        autocomplete: 'off',
        spellcheck: false,
        onInput: (v) => {
          s.pagesText = v;
          refresh();
        },
      });
      pagesField.classList.add('layout-pages-field');
      pagesField.input.setAttribute('autocapitalize', 'off');
      pagesField.input.setAttribute('autocorrect', 'off');
      const fieldBox = collapsible(pagesField, { shown: s.somePages, cls: 'layout-pages-section' });
      someTrack = segmented({
        options: [{ value: false, label: t('layout_pages_all') }, { value: true, label: t('layout_pages_some') }],
        value: s.somePages,
        labelledBy: heading.id,
        onChange: (some) => {
          // "Only this page" is one tap: an empty field starts with the page shown.
          if (some && !s.pagesText.trim()) {
            s.pagesText = String(s.pageShown + 1);
            pagesField.setValue(s.pagesText);
          }
          s.somePages = some;
          fieldBox.setShown(some);
          refresh();
        },
      });
      someTrack.classList.add('layout-some');
      cropParts.push(h('div', { class: 'layout-pages' }, heading, someTrack, fieldBox));
    }

    const cropSection = collapsible(h('div', { class: 'layout-section' }, ...cropParts), { shown: s.mode === 'crop', cls: 'layout-crop' });

    // ---- Pages per sheet ----
    const countHeading = sectionHeading(t('layout_mode_sheets'));
    countHeading.id = uid('layout-count');
    const counts = described(segmented({
      options: COUNTS.map((n) => ({ value: n, label: String(n) })),
      value: s.perSheet,
      labelledBy: countHeading.id,
      onChange: (n) => {
        s.perSheet = n;
        showSheets();
      },
    }), COUNTS.map((n) => tp('layout_sheets_count', n)));
    counts.classList.add('layout-counts');

    const paperHeading = sectionHeading(t('layout_sheets_paper'));
    paperHeading.id = uid('layout-paper');
    const papers = segmented({
      options: PAPERS.map((p) => ({ value: p, label: t(p === 'LETTER' ? 'size_letter' : 'size_a4') })),
      value: paperFor(s.paper, sizes),
      labelledBy: paperHeading.id,
      onChange: (p) => {
        s.paper = p;
        showSheets();
      },
    });
    papers.classList.add('layout-papers');
    const autoNote = note(t('layout_sheets_auto_note'));
    autoNote.classList.add('layout-auto-note');

    const borderRow = switchRow({
      label: t('layout_sheets_border'),
      checked: s.border,
      onChange: (b) => {
        s.border = b;
        showSheets();
      },
    });

    const preview = sheetPreview({ source: src, count });
    const made = h('p', { class: 'layout-made', 'aria-live': 'polite' });

    const sheetsSection = collapsible(h('div', { class: 'layout-section' },
      countHeading,
      counts,
      h('div', { class: 'layout-paper' }, paperHeading, papers, autoNote),
      sheet({ content: borderRow, cls: 'layout-border' }),
      sectionHeading(t('layout_sheets_preview')),
      h('div', { class: 'layout-preview' }, preview, made),
      note(t('layout_sheets_note'))), { shown: s.mode === 'sheets', cls: 'layout-sheets' });

    // ---- Keeping it all in step with the choices ----

    function setCrop(box) {
      if (sameShare(box, s.crop)) return;
      s.crop = box;
      showCrop();
      refresh();
    }

    function showCrop() {
      editor.setCrop(s.crop);
      for (const { b, side, more } of steps) setOn(b, !sameShare(stepped(s.crop, side, more), s.crop));
      setOn(whole, !isWhole(s.crop));
    }

    function showPage(i) {
      if (i === s.pageShown) return;
      s.pageShown = i;
      strip?.setSelected(i);
      editor.setPage(i);
    }

    function showSheets() {
      // The paper the sheets will have, also before one is chosen: the button asks for this one.
      const paper = paperFor(s.paper, sizes);
      papers.setValue(paper);
      if (sheetsSection.shown) preview.update({ perSheet: s.perSheet, paper, border: s.border, sizes });
      made.textContent = tp('layout_sheets_made', sheets(count, s.perSheet));
    }

    showCrop();
    showSheets();

    // The sizes, read with the engine from what the previews show.
    engine.shownPageSizes({ bytes: src.viewBytes, password: src.viewPassword }).then((read) => {
      if (gone || !Array.isArray(read)) return;
      sizes = read;
      editor.layout();
      showSheets();
    }, () => { /* unreadable: A4 stands in, as before they are known */ });

    const options = h('div', { class: 'layout-options' }, modeSheet, cropSection, sheetsSection);

    const tool = {
      nodes: [options],
      ready: () => (s.mode === 'crop' ? !isWhole(s.crop) && (!s.somePages || !!s.pagesText.trim()) : true),
      unsaved: () => false,
      label: () => (s.mode === 'crop' ? t('pdf_layout_crop_action') : null),
      prepare: () => {
        if (s.mode === 'crop') {
          // The pages typed, read now: what is wrong with them is said before any work starts.
          const pages = s.somePages ? parsePageSelection(s.pagesText, count).sort((a, b) => a - b) : null;
          return { mode: 'crop', share: s.crop, pages };
        }
        // The paper the row shows at the tap.
        return { mode: 'sheets', perSheet: s.perSheet, paper: paperFor(s.paper, sizes), border: s.border };
      },
      run: (input, plan, fileName, hooks) => (plan.mode === 'crop'
        ? engine.cropPages(input, { share: plan.share, ...(plan.pages ? { pages: plan.pages } : {}), fileName }, hooks)
        : engine.pagesPerSheet(input, { perSheet: plan.perSheet, paper: plan.paper, border: plan.border, fileName }, hooks)),
      destroy: () => {
        gone = true;
        strip?.destroy();
        editor.destroy();
        preview.destroy();
        if (current === tool) current = null;
      },
      // For the screen's tests.
      state: () => ({ ...s, crop: { ...s.crop }, sizes: sizes && sizes.map((x) => [...x]), count }),
      editor,
      preview,
    };
    current = tool;
    return tool;
  };

  // The strip's look is there before the first PDF's options show.
  await stripStyles();
  const handle = await mountPdfTool(ctx, {
    id: 'page-layout',
    namespace: 'page-layout',
    action: 'web_pdf_page_layout_action',
    css: new URL('./page-layout.css', import.meta.url),
    engine: () => import('../../engine/layout.js'),
    defaultName: (src) => defaultLayoutName({ name: src.name }),
    build,
  });
  Object.defineProperty(handle, 'layout', { get: () => current, enumerable: true });
  return handle;
}
