// Document info (the app's DocumentInfoOptions.kt, DocumentInfoState.kt and runDocumentInfo): the
// title, author, subject and keywords of one PDF to see, change or empty; what else it says of itself
// (dates, the apps that made it, pages, PDF version, size); and Remove all info, with its Undo. On the
// one-PDF host (tools/split/frame.js). What is read, kept and saved is engine/docinfo.js (see
// docs/api/docinfo.md); the form's rules are its `InfoForm`.
import { h, announce } from '../../core/dom.js';
import { t, formatDate, formatSize, formatNumber } from '../../core/i18n.js';
import { button, textField, sheet, sectionHeading, wellNote, linearProgress, snackbar, uid } from '../../core/ui.js';
import { CancelledError } from '../../core/errors.js';
import { mountPdfTool, problemText } from '../split/frame.js';

/**
 * The four fields in the app's order, each with the lines it grows to before it scrolls, the keyboard's
 * capital letters and whether it is the last (the keyboard's Done, not its Next).
 */
const FIELDS = [
  { id: 'title', label: 'docinfo_title', lines: 3, capitals: 'sentences' },
  { id: 'author', label: 'docinfo_author', lines: 1, capitals: 'words' },
  { id: 'subject', label: 'docinfo_subject', lines: 3, capitals: 'sentences' },
  { id: 'keywords', label: 'docinfo_keywords', lines: 4, capitals: 'sentences' },
];

/** A date as the PDF says it, shown with its time as a phone shows one; the PDF's own words for one that isn't a date. */
function shownDate(date) {
  if (date.millis == null) return date.raw || null;
  return formatDate(date.millis, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Whether a touch screen is the way in (its keyboard is closed by Done; a computer's focus stays where it is). */
const touchFirst = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;

/**
 * Grows a text area to the lines in it, up to `lines`, where it scrolls (maxLines in Compose). The
 * well's own height is 56 px for one line, 24 px more for each.
 */
function fit(input, lines) {
  input.style.height = 'auto';
  const style = getComputedStyle(input);
  const line = parseFloat(style.lineHeight) || 24;
  const room = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const most = Math.round(lines * line + room);
  input.style.height = Math.min(input.scrollHeight, most) + 'px';
  input.style.overflowY = input.scrollHeight > most ? 'auto' : 'hidden';
}

/**
 * The field for one of the four: it holds its own text (a value fed back would drop what is typed
 * quickly), never takes a line break (Enter goes to the next field; a break pasted is a space), and
 * grows up to its lines. `onTyped(text)` gets what is left of what was typed; `onEnter()` the key.
 */
function infoField({ spec, engine, value, helper, onTyped, onEnter, last }) {
  const multiline = spec.lines > 1;
  const field = textField({
    label: t(spec.label),
    value,
    helper,
    multiline,
    rows: 1,
    autocomplete: 'off',
    // A name isn't a word to correct.
    spellcheck: spec.id === 'author' ? false : undefined,
    onInput: (typed) => {
      const kept = engine.infoTyped(typed);
      if (kept !== typed) {
        // The caret stays after what it was after, line breaks counted as the spaces they became.
        const caret = field.input.selectionStart ?? typed.length;
        field.setValue(kept);
        const at = Math.min(engine.infoTyped(typed.slice(0, caret)).length, kept.length);
        field.input.setSelectionRange(at, at);
      }
      if (multiline) fit(field.input, spec.lines);
      onTyped(kept);
    },
  });
  field.classList.add('docinfo-field');
  const input = field.input;
  input.setAttribute('autocapitalize', spec.capitals);
  input.setAttribute('enterkeyhint', last ? 'done' : 'next');
  // Enter moves on, and no line break ends up in the text, from the key or from a keyboard that
  // reports it as an edit (a phone's, while it composes).
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    onEnter();
  });
  input.addEventListener('beforeinput', (e) => {
    if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
    e.preventDefault();
    onEnter();
  });
  // The lines change with the width (a window resized, a phone turned).
  if (multiline && typeof ResizeObserver === 'function') {
    let width = 0;
    const watch = new ResizeObserver(() => {
      const now = input.clientWidth;
      if (now === width) return;
      width = now;
      fit(input, spec.lines);
    });
    watch.observe(input);
    field.stopWatching = () => watch.disconnect();
  }
  return field;
}

/** One row of "About this PDF": the label at the start, the value at the end, a term and its description. */
function aboutRow(label) {
  const value = h('dd', { class: 'docinfo-row-value' });
  const row = h('div', { class: 'docinfo-row' }, h('dt', { class: 'docinfo-row-label' }, label), value);
  return { row, value };
}

/** Renders Document info into ctx.root. */
export function mount(ctx) {
  const build = (src, { engine, refresh }) => {
    const form = new engine.InfoForm();
    const reading = new AbortController();
    let info = null;       // what the PDF says of itself, once read
    let gone = false;
    let fields = [];       // the four field elements, once the info is there
    let about = null;      // the values of the three rows Remove all info changes
    let slot = null;       // where Remove all info and, once chosen, its note stand
    let removeButton = null;
    let undoButton = null;

    const column = h('div', { class: 'docinfo' });

    // While the info is read: the bar, then the line under it.
    const showReading = () => {
      const line = h('p', { class: 'docinfo-reading', id: uid('docinfo-reading') }, t('docinfo_reading'));
      const bar = linearProgress({ value: null });
      bar.setAttribute('aria-labelledby', line.id);
      column.replaceChildren(h('div', { class: 'docinfo-reading-block' }, bar, line));
    };

    /** The note under a field: that its value was cut (not once all is to go), else the keywords' hint. */
    const helperOf = (spec) => {
      if (info.cut.includes(spec.id) && !form.removingAll) return t('docinfo_cut');
      return spec.id === 'keywords' ? t('docinfo_keywords_hint') : '';
    };

    /** The fields start over from what the form shows (Remove all info and its Undo). */
    const syncFields = () => {
      FIELDS.forEach((spec, i) => {
        fields[i].setValue(form.shown(spec.id));
        fields[i].setHelper(helperOf(spec));
        if (spec.lines > 1) fit(fields[i].input, spec.lines);
      });
    };

    /** What Remove all info takes says so once it is chosen; a row with no value keeps "Not set". */
    const removable = (value) => (value != null && form.removingAll ? t('docinfo_will_be_removed') : value ?? t('docinfo_not_set'));

    const syncAbout = () => {
      const [first, second] = engine.madeWithApps(info.creator, info.producer);
      const madeWith = second != null ? t('docinfo_made_with_both', first, second) : first ?? null;
      about.created.textContent = removable(info.created ? shownDate(info.created) : null);
      about.changed.textContent = removable(info.modified ? shownDate(info.modified) : null);
      about.madeWith.textContent = removable(madeWith);
    };

    const setRemoving = (on) => {
      if (on === form.removingAll) return;
      if (on) form.removeAll();
      else form.undoRemoveAll();
      syncFields();
      syncAbout();
      slot.replaceChildren(on ? removingNote : removeBlock);
      // The button that had the focus has gone: the one that took its place has it. A screen reader
      // says the note as it comes (the app's polite live region), and the button as it is reached.
      if (on) announce(t('docinfo_removing'));
      (on ? undoButton : removeButton).focus({ preventScroll: true });
      refresh();
    };

    // Remove all info, with what it does under it; once chosen, its note and Undo take its place.
    removeButton = button({ label: t('docinfo_remove_all'), variant: 'outlined', tone: 'danger', onClick: () => setRemoving(true) });
    const hint = h('p', { class: 'docinfo-hint', id: uid('docinfo-hint') }, t('docinfo_remove_all_hint'));
    removeButton.setAttribute('aria-describedby', hint.id);
    const removeBlock = h('div', { class: 'docinfo-remove' }, removeButton, hint);
    undoButton = button({ label: t('undo'), variant: 'text', onClick: () => setRemoving(false), cls: 'docinfo-undo' });
    const removingNote = wellNote([h('p', { class: 'docinfo-removing-text' }, t('docinfo_removing')), undoButton]);
    removingNote.classList.add('docinfo-removing');
    slot = h('div', { class: 'docinfo-remove-slot' }, removeBlock);

    const showInfo = () => {
      const parts = [];
      if (info.signed) {
        const signed = wellNote(t('docinfo_signed_note'));
        signed.classList.add('docinfo-signed');
        parts.push(signed);
      }
      fields = FIELDS.map((spec, i) => infoField({
        spec,
        engine,
        value: form.shown(spec.id),
        helper: helperOf(spec),
        last: i === FIELDS.length - 1,
        onTyped: (text) => {
          form.setText(spec.id, text);
          refresh();
        },
        onEnter: () => {
          if (i < FIELDS.length - 1) fields[i + 1].focus();
          else if (touchFirst()) fields[i].input.blur();
        },
      }));
      parts.push(...fields);

      // "About this PDF": the rows can't be changed here, but go with Remove all info.
      const rows = {
        created: aboutRow(t('docinfo_created')),
        changed: aboutRow(t('docinfo_changed')),
        madeWith: aboutRow(t('docinfo_made_with')),
        pages: aboutRow(t('docinfo_pages')),
        version: aboutRow(t('docinfo_version')),
        size: aboutRow(t('docinfo_size')),
      };
      about = { created: rows.created.value, changed: rows.changed.value, madeWith: rows.madeWith.value };
      rows.pages.value.textContent = formatNumber(src.pageCount, { useGrouping: false });
      rows.version.value.textContent = info.version;
      rows.size.value.textContent = formatSize(info.sizeBytes);
      const list = h('dl', { class: 'ui-surface ui-divided docinfo-about', style: { '--ui-divider-inset': '16px' } },
        ...Object.values(rows).map((r) => r.row));
      syncAbout();
      parts.push(sectionHeading(t('docinfo_about')), list, slot);
      column.replaceChildren(...parts);
      for (const [i, spec] of FIELDS.entries()) if (spec.lines > 1) fit(fields[i].input, spec.lines);
    };

    // The info is read while the form shows its bar; a PDF whose info can't be read is said so.
    showReading();
    const input = { name: src.name, bytes: src.bytes, ...(src.password ? { password: src.password } : {}) };
    engine.readDocumentInfo(input, {}, { signal: reading.signal }).then((read) => {
      if (gone) return;
      info = read;
      form.loaded(read);
      showInfo();
      refresh();
    }, (error) => {
      if (gone || error instanceof CancelledError || reading.signal.aborted) return;
      // The app says so and puts the PDF away; here the PDF stays on its sheet, which has its ×.
      const text = problemText(error, 'pdf_import_failed');
      snackbar(text);
      const failed = wellNote(text);
      failed.classList.add('docinfo-failed');
      column.replaceChildren(failed);
    });

    return {
      nodes: [column],
      // On once the info is read and something differs from it.
      ready: () => form.changed,
      // What is typed, or Remove all info, is work to lose (hasUnsavedWork).
      unsaved: () => form.hasUnsavedWork,
      prepare: () => form.change(),
      run: async (pdf, change, fileName, hooks) => {
        const made = await engine.saveDocumentInfo(pdf, { ...change, name: fileName }, hooks);
        // Extra info the PDF kept that couldn't be read is left out of the new one, which is said.
        return { files: [made], result: { notes: made.droppedXmp ? [t('docinfo_xmp_dropped')] : [] } };
      },
      destroy: () => {
        gone = true;
        reading.abort();
        for (const field of fields) field.stopWatching?.();
      },
      // For tests and the screen's own checks.
      get form() { return form; },
    };
  };

  return mountPdfTool(ctx, {
    id: 'document-info',
    namespace: 'document-info',
    action: 'pdf_document_info_action',
    css: new URL('./document-info.css', import.meta.url),
    engine: () => import('../../engine/docinfo.js'),
    defaultName: (src, engine) => engine.defaultInfoName({ name: src.name }),
    build,
  });
}
