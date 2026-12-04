// Edit PDF: the Annotate panel (panel.js, EditPdfOptions.kt) on a screen of its own, with its bar,
// the PDF's sheet, the File name and Save PDF, as Edit PDF was before the reader hosted Annotate
// (PdfToolScreen.kt and the edit parts of PdfToolsViewModel.kt). The panel does the editing; this
// screen opens the PDF, names the new one, makes it and shows the result.
import { h, ensureCss } from '../../core/dom.js';
import { t, tp, tWeb, loadStrings, formatSize } from '../../core/i18n.js';
import {
  topBar, button, bottomBar, emptyState, fileCard, textField, linearProgress, progressDialog,
  snackbar, alertDialog,
} from '../../core/ui.js';
import { pickFiles } from '../../core/files.js';
import { openPdf, preloadPdfJs } from '../../core/pdfdoc.js';
import { showResult } from '../../core/output.js';
import { withSuffix, baseName } from '../../core/names.js';
import { UserError, CancelledError } from '../../core/errors.js';

/**
 * The editor's heavier parts: the Annotate panel with the engine (pdf-lib and the text engine),
 * the page and its controls. Only the "Choose PDF" sheet shows without them, so they load while it
 * shows and are waited for once a PDF is chosen.
 * @type {Promise<object> | null}
 */
let loadingEditor = null;

/** Loads the Annotate panel's module (once): `createAnnotatePanel`. */
export function loadEditor() {
  loadingEditor ??= import('./panel.js').catch((e) => {
    // Tried again next time (back online, say).
    loadingEditor = null;
    throw e;
  });
  return loadingEditor;
}

/**
 * Turns a control off for a moment without `disabled`, which would throw the keyboard focus out of
 * it; its click handler checks for itself.
 */
function setOff(el, off) {
  if (off) el.setAttribute('aria-disabled', 'true');
  else el.removeAttribute('aria-disabled');
}

/** The message a problem shows: a UserError's own, else `fallback`'s. */
function problemText(error, fallback) {
  if (error instanceof UserError) {
    // The app's "this phone" words, as the web says them.
    if (error.key === 'watermark_no_font') return tWeb('watermark_no_font');
    return t(error.key, ...(error.args ?? []));
  }
  return t(fallback);
}

/** Gives `el` the focus when nothing (or something no longer on the screen) has it. */
function focusIfLost(el) {
  const active = document.activeElement;
  if (el?.isConnected && (!active || active === document.body || !active.isConnected)) el.focus({ preventScroll: true });
}

export async function mount(ctx) {
  // pdf.js (about 460 kB) loads while a PDF is being chosen; pdfdoc.js imports it only on demand.
  preloadPdfJs();
  await Promise.all([loadStrings('edit'), ensureCss(new URL('./edit.css', import.meta.url))]);

  let src = null;           // the PdfSource being edited
  let panel = null;         // the Annotate panel, while a PDF is open
  let card = null;
  let fileName = '';
  let opening = 0;          // the latest PDF being opened; an older one is let go
  let importing = false;    // a PDF being opened
  let processing = false;   // the PDF being made
  let result = null;
  let stepPushed = false;
  let gone = false;
  /** Aborted when the screen goes: a password dialog still open closes. */
  const life = new AbortController();
  let run = null;
  let runDialog = null;     // the progress dialog of the save under way
  let empty = null;

  const saveBtn = button({ label: t('pdf_edit_action'), onClick: () => save() });
  const bar = topBar({ title: t(ctx.tool.title), onBack: () => ctx.back() });
  const loading = linearProgress({ value: null, label: t('web_edit_opening') });
  loading.classList.add('edit-loading');
  loading.hidden = true;
  const body = h('div', { class: 'edit-body' });
  const content = h('main', { class: 'page edit-main', 'data-main': '' }, loading, body);
  const screen = h('div', { class: 'edit-screen' }, bar, content, bottomBar(saveBtn));
  ctx.root.append(screen);

  const ready = () => !!panel && panel.hasAdditions() && !importing && !panel.busy && !processing;

  /** Save PDF on once something is on a page; Choose PDF off while a PDF opens. */
  function refresh() {
    saveBtn.disabled = !ready();
    // Off while a PDF opens, but kept in the focus order: `disabled` would throw the focus out of
    // it, and a cancelled password dialog would then have nowhere to give it back.
    if (empty) setOff(empty, importing);
  }

  // ---- Choosing the PDF ----

  const setImporting = (b) => {
    importing = b;
    loading.hidden = !b;
    content.toggleAttribute('aria-busy', b);
    refresh();
  };

  const confirmDiscard = () => alertDialog({ title: t('tool_discard_title'), confirm: t('discard'), dismiss: t('keep'), destructive: true });

  const closeSource = () => {
    panel?.destroy();
    panel = null;
    card = null;
    src?.close();
    src = null;
  };

  const showEmpty = () => {
    empty?.detachDrop?.();
    empty = emptyState({
      icon: 'add',
      title: t('pick_pdf'),
      onClick: () => pick(),
      onFiles: (items) => choose(items[0]),
      accept: 'pdf',
      multiple: false,
    });
    body.replaceChildren(empty);
    refresh();
  };

  /** The PDF's sheet, the Annotate panel and the File name, in one column. */
  const buildEditor = () => {
    const count = src.pageCount;
    card = fileCard({
      name: src.name,
      detail: t('result_details', tp('page_count', count), formatSize(src.size)),
      thumbnail: src.thumbnail(0, 44, { maxCssHeight: 58 }).catch(() => null),
      pages: count,
      onRemove: () => remove(),
    });
    card.classList.add('edit-card');
    card.tabIndex = -1;
    const nameField = textField({
      label: t('file_name'),
      value: fileName,
      suffix: '.pdf',
      autocomplete: 'off',
      spellcheck: false,
      onInput: (v) => { fileName = v; },
    });
    nameField.classList.add('edit-name');
    return h('div', { class: 'edit-layout' }, card, panel.el, nameField);
  };

  const choose = async (item) => {
    if (gone || !item || processing || importing || result) return;
    const mine = ++opening;
    setImporting(true);
    let opened = null;
    let made = null;
    try {
      // The editor's code loads alongside: both are needed before it can show.
      const parts = loadEditor();
      parts.catch(() => {});
      opened = await openPdf(item, { ...(item.password != null ? { password: item.password } : {}), signal: life.signal });
      if (opened && !(opened.pageCount >= 1)) {
        opened.close();
        opened = null;
        if (mine === opening && !gone) snackbar(t('pdf_import_failed'));
      }
      if (opened) {
        let lib = null;
        try {
          lib = await parts;
        } catch {
          if (mine === opening && !gone) snackbar(t('web_tool_load_failed', t(ctx.tool.title)));
        }
        if (lib && mine === opening && !gone) {
          made = await lib.createAnnotatePanel({ src: opened, onChange: () => refresh() });
        }
      }
    } catch (e) {
      if (mine === opening && !gone && !(e instanceof CancelledError)) snackbar(problemText(e, 'pdf_import_failed'));
    }
    if (!made || mine !== opening || gone) {
      made?.destroy();
      opened?.close();
      if (mine === opening && !gone) {
        setImporting(false);
        // Nothing opened (the password dialog cancelled, say): the focus stays on Choose PDF.
        focusIfLost(empty);
      }
      return;
    }
    closeSource();
    src = opened;
    panel = made;
    fileName = withSuffix(baseName(src.name), '_edited', 'Usugami');
    setImporting(false);
    empty?.detachDrop?.();
    empty = null;
    body.replaceChildren(buildEditor());
    panel.layout();
    refresh();
    card.focus({ preventScroll: true });
  };

  const pick = async () => {
    if (importing || processing || gone) return;
    const items = await pickFiles({ accept: 'pdf', multiple: false });
    if (items.length && !gone) await choose(items[0]);
  };

  // As the app, whose style lives with the open PDF's options: the next PDF starts from the
  // defaults (a new panel starts from them).
  const startOver = () => {
    closeSource();
    fileName = '';
    showEmpty();
  };

  const remove = async () => {
    if (processing || importing) return;
    if (panel?.hasAdditions() && !(await confirmDiscard())) return;
    if (gone) return;
    startOver();
    empty?.focus?.({ preventScroll: true });
  };

  // ---- Saving ----

  const save = async () => {
    if (!ready() || result) return;
    const source = src;
    const working = panel;
    // Once Save is tapped, nothing more goes on the pages: the PDF is made from them as they were.
    processing = true;
    working.setLocked(true);
    refresh();
    const controller = new AbortController();
    run = controller;
    const progress = progressDialog({ title: t('pdf_working'), onCancel: () => controller.abort() });
    runDialog = progress;
    let out = null;
    let failure = null;
    try {
      out = await working.save({
        name: fileName,
        signal: controller.signal,
        onProgress: (done, total) => progress.update(total > 0 ? done / total : null),
      });
    } catch (e) {
      if (!(e instanceof CancelledError) && !controller.signal.aborted) failure = e;
    } finally {
      await progress.close();
      processing = false;
      if (!gone && panel === working) working.setLocked(false);
      if (run === controller) {
        run = null;
        runDialog = null;
      }
    }
    // Said once the progress dialog has gone: while it is open, a screen reader hears nothing outside it.
    if (failure && !gone) snackbar(problemText(failure, 'pdf_process_failed'));
    if (gone || !out || src !== source) {
      refresh();
      return;
    }
    result = showResult(ctx.root, {
      files: [out],
      zipName: baseName(out.name),
      passwordRemoved: !!source.password,
      onBack: () => backToEditing(),
      onStartOver: () => {
        leaveResult();
        startOver();
        if (stepPushed) {
          stepPushed = false;
          ctx.popStep?.();
        }
        empty?.focus?.({ preventScroll: true });
      },
    });
    ctx.pushStep?.('result');
    stepPushed = true;
  };

  const leaveResult = () => {
    if (!result) return false;
    result.destroy();
    result = null;
    ctx.root.replaceChildren(screen);
    panel?.layout();
    refresh();
    return true;
  };

  const backToEditing = () => {
    if (leaveResult()) saveBtn.focus({ preventScroll: true });
    if (stepPushed) {
      stepPushed = false;
      ctx.popStep?.();
    }
  };

  showEmpty();
  // A reload on the result step: the result is gone, so its history step goes too.
  if (ctx.step) ctx.popStep?.();
  if (ctx.files?.length) choose(ctx.files[0]);
  // Loaded once the empty sheet shows, so the editor is ready by the time a PDF is chosen.
  else setTimeout(() => { if (!gone) loadEditor().catch(() => {}); }, 0);

  return {
    unmount() {
      gone = true;
      opening++;
      life.abort();
      run?.abort();
      // Its progress dialog goes with the screen at once, not once the work notices.
      runDialog?.close();
      empty?.detachDrop?.();
      result?.destroy();
      result = null;
      closeSource();
    },
    hasUnsavedWork() {
      if (processing) return true;
      if (result) return !result.isSaved();
      return !!panel?.hasAdditions();
    },
    onStep(step) {
      if (step == null) {
        stepPushed = false;
        if (leaveResult()) saveBtn.focus({ preventScroll: true });
      } else if (!result) {
        ctx.popStep?.();
      } else {
        stepPushed = true;
      }
    },
    /** What is being edited, for tests: the items (pictures by their size), the page showing and its size. */
    inspect() {
      return panel?.inspect() ?? {
        page: 0, size: { width: 595, height: 842 }, mode: 'select', zoom: 1, keptPages: 0, selected: null,
        canUndo: false, canRedo: false, style: null, items: [],
      };
    },
  };
}
