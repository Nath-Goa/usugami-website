// The reader's Annotate (the app's ReaderAnnotate.kt with its part of ReaderScreen.kt): the bar
// ("Annotate", its arrow "Back to reading"), then in one column at most 560 px wide the Annotate
// panel (tools/edit/panel.js, what Edit PDF was), the line saying that saving makes a new PDF, and
// File name ("Report_annotated"); Save PDF on the action bar once something is added. It scrolls as
// a page does. The panel is made the first time Annotate opens for a PDF and kept while the reader
// shows that PDF, so what was added stays, drawn on the reading pages too (paint()).
//
// The panel works on the PDF as the tools open it (the kit's openPdf, a PdfSource), apart from the
// reader's own pdf.js document; the screen (index.js) saves and shows the result.
import { h, ensureCss } from '../../core/dom.js';
import { t, loadStrings } from '../../core/i18n.js';
import { topBar, button, bottomBar, textField, linearProgress } from '../../core/ui.js';
import { openPdf } from '../../core/pdfdoc.js';
import { withSuffix, baseName } from '../../core/names.js';
import { UserError } from '../../core/errors.js';

/** Loads the panel's module, its strings and its look, once. */
let loadingPanel = null;
function loadPanel() {
  loadingPanel ??= Promise.all([
    import('../edit/panel.js'),
    loadStrings('edit'),
    ensureCss(new URL('../edit/edit.css', import.meta.url)),
  ]).then(([lib]) => lib).catch((e) => {
    // Tried again next time (back online, say).
    loadingPanel = null;
    throw e;
  });
  return loadingPanel;
}

/**
 * Makes Annotate for the PDF `item` ({ name, bytes, password? }), on page `page`.
 * Resolves `ready` with true once the panel shows, false when it couldn't be made (the error is
 * thrown to `onFailed`).
 * @param {{
 *   item: { name: string, bytes: Uint8Array, password?: string }, page: number,
 *   onBack(): void, onSave(): void, onChange(): void, onDrawn(): void, onFailed(error: unknown): void,
 * }} options
 */
export function createAnnotate({ item, page, onBack, onSave, onChange, onDrawn, onFailed }) {
  let gone = false;
  let src = null;
  let panel = null;
  let fileName = withSuffix(baseName(item.name), '_annotated', 'Usugami');
  const life = new AbortController();

  const bar = topBar({ title: t('reader_annotate'), onBack: () => onBack(), backLabel: t('reader_back_to_reading'), line: 'always' });
  bar.classList.add('reader-annotate-bar');
  const loading = linearProgress({ value: null, label: t('web_edit_opening') });
  loading.classList.add('edit-loading');
  const column = h('div', { class: 'edit-layout' }, loading);
  const main = h('main', { class: 'page edit-main reader-annotate-main', 'data-main': '', 'aria-busy': 'true' }, column);
  const saveBtn = button({ label: t('pdf_edit_action'), onClick: () => onSave() });
  const foot = bottomBar(saveBtn);
  foot.hidden = true;
  const el = h('div', { class: 'edit-screen reader-annotate' }, bar, main, foot);

  const ready = (async () => {
    try {
      const lib = await loadPanel();
      if (gone) return false;
      // The PDF as the tools open it: without Usugami's mark, a damaged page tree mended.
      src = await openPdf(item, { ask: false, signal: life.signal });
      if (gone || !src) return false;
      if (!(src.pageCount >= 1)) throw new UserError('pdf_import_failed');
      panel = await lib.createAnnotatePanel({
        src,
        page,
        onChange: () => { if (!gone) onChange(); },
        onDrawn: () => { if (!gone) onDrawn(); },
      });
      if (gone) return false;
    } catch (e) {
      if (!gone) onFailed(e);
      return false;
    }
    const note = h('p', { class: 'reader-save-note' }, t('reader_save_note'));
    const nameField = textField({
      label: t('file_name'),
      value: fileName,
      suffix: '.pdf',
      autocomplete: 'off',
      spellcheck: false,
      onInput: (v) => { fileName = v; },
    });
    nameField.classList.add('edit-name');
    column.replaceChildren(panel.el, note, nameField);
    main.removeAttribute('aria-busy');
    if (el.isConnected) panel.layout();
    onChange();
    return true;
  })();

  return {
    el,
    bar,
    ready,
    /** The panel, once made (null before). */
    get panel() { return panel; },
    /** The PDF as Annotate opened it (its password is the reader's). */
    get source() { return src; },
    get fileName() { return fileName; },
    /** Save PDF on the action bar: shown once something is added, on while it can be saved. */
    setSave({ shown, enabled }) {
      foot.hidden = !shown;
      saveBtn.disabled = !enabled;
    },
    /** Back on the screen: the page laid out again, the focus on the bar's title. */
    shown() {
      panel?.layout();
    },
    destroy() {
      if (gone) return;
      gone = true;
      life.abort();
      panel?.destroy();
      panel = null;
      src?.close();
      src = null;
      el.remove();
    },
  };
}
