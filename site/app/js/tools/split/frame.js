// The tool host for one PDF: the app's PdfToolScreen for a tool that works on one PDF (Split PDF,
// and Page layout, Document info and PDF to images or text). Its top bar, the dashed blank sheet
// that picks the PDF, the chosen PDF's file sheet, the tool's own options, the File name field,
// the action bar with the main button, the working dialog while the PDF is made, and the result.
// The tool gives its options and its work through `spec.build` (see docs/api/organize-ui-a.md,
// "The one-PDF host").
import { h, ensureCss, prefersReducedMotion, liveProperty } from '../../core/dom.js';
import { t, tp, loadStrings, formatSize } from '../../core/i18n.js';
import {
  topBar, button, bottomBar, emptyState, fileCard, textField, linearProgress, progressDialog,
  snackbar, alertDialog, dropZone, divider, listItem,
} from '../../core/ui.js';
import { pickFiles } from '../../core/files.js';
import { openPdf, preloadPdfJs } from '../../core/pdfdoc.js';
import { showResult } from '../../core/output.js';
import { UserError, CancelledError } from '../../core/errors.js';

/** The ui spring's time (Motion.ui(), --u-dur-ui): how long a section takes to open or close. */
const SECTION_MS = 240;

/**
 * A section that opens downwards while fading in and closes upwards while fading out, as the app's
 * Motion.sectionEnter and sectionExit (its height on the ui spring; it fades in over 120 ms and out
 * on the spring). Closed, it is out of the tab order and hidden from screen readers.
 * el.setShown(shown, { animate }), el.shown, el.inner (holds the content).
 * @param {Node|Node[]} content
 * @param {{ shown?: boolean, cls?: string }} [options]
 * @returns {HTMLElement}
 */
export function collapsible(content, { shown = true, cls } = {}) {
  const inner = h('div', { class: 'onepdf-collapse-inner' }, content);
  const el = h('div', { class: ['onepdf-collapse', cls, shown ? 'is-settled' : 'is-collapsed'] }, inner);
  let now = shown;
  let timer = 0;
  if (!shown) {
    el.hidden = true;
    el.inert = true;
  }
  el.setShown = (show, { animate = true } = {}) => {
    show = !!show;
    if (show === now) return;
    now = show;
    clearTimeout(timer);
    const ms = animate && !prefersReducedMotion() ? SECTION_MS : 0;
    if (show) {
      el.hidden = false;
      el.inert = false;
      if (!ms) {
        el.classList.remove('is-collapsed');
        el.classList.add('is-settled');
        return;
      }
      el.classList.remove('is-settled');
      // Drawn closed once, so it opens from there.
      void el.offsetHeight;
      el.classList.remove('is-collapsed');
      timer = setTimeout(() => el.classList.add('is-settled'), ms);
    } else {
      el.classList.remove('is-settled');
      el.inert = true;
      el.classList.add('is-collapsed');
      if (ms) timer = setTimeout(() => { el.hidden = true; }, ms);
      else el.hidden = true;
    }
  };
  liveProperty(el, 'shown', () => now);
  el.inner = inner;
  return el;
}

/**
 * Makes `shown` (the Set a page grid was given as `selected`) hold the pages of `next`, and redraws
 * only those pages (the kit's `grid.refresh(indexes)`): typing in a long PDF's field then stays
 * quick.
 * @param {HTMLElement} grid  a pageGrid
 * @param {Set<number>} shown
 * @param {Iterable<number>} next
 */
export function updateSelection(grid, shown, next) {
  const want = new Set(next);
  const changed = [];
  for (const i of shown) if (!want.has(i)) changed.push(i);
  for (const i of want) if (!shown.has(i)) changed.push(i);
  if (!changed.length) return;
  shown.clear();
  for (const i of want) shown.add(i);
  grid.refresh(changed);
}

/**
 * Turns a control off for a moment (a PDF opening or being made) without `disabled`, which would
 * throw the keyboard focus out of it, to the page itself, where a dialog closing would leave it too.
 * Its click handler checks for itself; frame.css shows it as off.
 */
function setOff(el, off) {
  if (off) el.setAttribute('aria-disabled', 'true');
  else el.removeAttribute('aria-disabled');
}

/** The message a problem shows: a UserError's own, else `fallback`'s. */
export function problemText(error, fallback) {
  return error instanceof UserError ? t(error.key, ...(error.args ?? [])) : t(fallback);
}

/**
 * Mounts the screen of a tool that works on one PDF.
 * @param {object} ctx  the router's mount context
 * @param {{
 *   id: string,
 *   namespace: string,
 *   action: string,
 *   css?: URL,
 *   engine?: () => Promise<object>,
 *   defaultName?: (src: object, engine: object) => string,
 *   build: (src: object, api: { engine: object, refresh: () => void }) => {
 *     nodes: Node[], ready: () => boolean, unsaved?: () => boolean, prepare: () => any,
 *     run: (input: object, plan: any, fileName: string, hooks: object) => Promise<object|object[]|{ files: object[], result?: object }>,
 *     label?: () => string|null, suffix?: () => string|null, nameHint?: () => string|null,
 *     destroy?: () => void,
 *   },
 * }} spec
 * @returns {Promise<{ unmount(): void, hasUnsavedWork(): boolean, onStep(step: string|null): void }>}
 */
export async function mountPdfTool(ctx, spec) {
  // pdf.js (about 460 kB) loads while a PDF is being chosen; pdfdoc.js imports it only on demand.
  preloadPdfJs();
  await Promise.all([
    loadStrings(spec.namespace),
    ensureCss(new URL('./frame.css', import.meta.url)),
    spec.css ? ensureCss(spec.css) : null,
  ]);

  let src = null;          // the PdfSource being worked on
  let tool = null;         // what spec.build made for it
  let card = null;
  let another = null;      // the file sheet's "Choose another PDF" row
  let nameField = null;
  let nameSuffix = null;   // the suffix nameField was made with
  let fileName = '';
  let importing = false;
  let processing = false;
  let run = null;          // the AbortController of the work under way
  let result = null;       // the result screen while it shows
  let stepPushed = false;
  let gone = false;
  let opening = 0;         // the latest PDF being opened; an older one is let go
  let empty = null;
  // Leaving the tool takes a password question still open away with it.
  const leaving = new AbortController();

  let mainLabel = t(spec.action);
  const main = button({ label: mainLabel, onClick: () => start() });
  const bar = topBar({ title: t(ctx.tool.title), onBack: () => ctx.back() });
  const loading = collapsible(linearProgress({ value: null, label: t('web_opening_pdf') }), { shown: false, cls: 'onepdf-loading' });
  const body = h('div', { class: 'onepdf-body' });
  const content = h('main', { class: 'page onepdf-main', 'data-main': '' }, loading, body);
  const screen = h('div', { class: ['onepdf', `${spec.id}-screen`] }, bar, content, bottomBar(main));
  ctx.root.append(screen);

  // What the tool says of the main button's words and of the File name field (ToolAction): read
  // again on each refresh(). A tool without them gets the spec's action and ".pdf".
  const toolSays = (what, fallback) => {
    const said = tool?.[what]?.();
    return said === undefined ? fallback : said;
  };

  /**
   * The File name field, the last block of the form: with the suffix the tool says (".pdf", ".jpg",
   * ".txt"), changed in place when that changes, and taken away when the tool says null (a tool
   * that names its files itself). The line under it is the tool's `nameHint()`.
   */
  const syncName = () => {
    if (!src || !tool) return;
    const suffix = toolSays('suffix', '.pdf');
    const hint = toolSays('nameHint', null) ?? '';
    if (suffix == null) {
      nameField?.remove();
      nameField = null;
      nameSuffix = null;
      return;
    }
    if (nameField) {
      if (suffix !== nameSuffix) nameField.setSuffix(suffix);
      nameSuffix = suffix;
      nameField.setHelper(hint);
      return;
    }
    nameField = textField({
      label: t('file_name'),
      value: fileName,
      suffix,
      helper: hint,
      autocomplete: 'off',
      spellcheck: false,
      onInput: (v) => { fileName = v; },
    });
    nameField.classList.add('onepdf-name');
    nameSuffix = suffix;
    body.append(nameField);
  };

  const refresh = () => {
    // Busy, the buttons are only marked off: the one pressed keeps the focus.
    main.disabled = !src || !tool || !tool.ready();
    const label = toolSays('label', null) ?? t(spec.action);
    if (label !== mainLabel) main.setLabel((mainLabel = label));
    setOff(main, importing || processing);
    if (empty) setOff(empty, importing);
    if (another) setOff(another, importing || processing);
    syncName();
  };

  // Split PDF's options are never work to lose (its `unsaved` is always false), so nothing below
  // asks "Discard your changes?" today: the questions are for a tool whose options are.
  const hasChanges = () => !!(src && tool?.unsaved?.());

  const confirmDiscard = () => alertDialog({
    title: t('tool_discard_title'),
    confirm: t('discard'),
    dismiss: t('keep'),
    destructive: true,
  });

  const focusIfLost = (target) => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected || !screen.contains(active)) target?.focus?.({ preventScroll: true });
  };

  // Back on the tool from its result: the main button, else the top bar's back arrow (the title
  // can't take the focus).
  const focusTool = () => (main.disabled ? bar.querySelector('.ui-topbar-nav') : main)?.focus?.({ preventScroll: true });

  const setImporting = (b) => {
    importing = b;
    loading.setShown(b);
    content.toggleAttribute('aria-busy', b);
    refresh();
  };

  const closeSource = () => {
    try { tool?.destroy?.(); } catch (e) { setTimeout(() => { throw e; }); }
    tool = null;
    src?.close();
    src = null;
    card = null;
    another = null;
    nameField = null;
    nameSuffix = null;
  };

  // Files dropped or pasted onto the screen while a PDF is open take its place (asked first when
  // it has changes). Without one, the "Choose PDF" card takes them: one drop zone at a time, as
  // one inside another would keep the outer one marked after a drop on the inner.
  let detachDrop = null;
  const screenDrop = (on) => {
    if (on && !detachDrop) {
      detachDrop = dropZone(screen, {
        accept: 'pdf',
        multiple: false,
        onFiles: (items) => { if (!result && !processing) choose(items[0]); },
      });
    } else if (!on && detachDrop) {
      detachDrop();
      detachDrop = null;
      screen.classList.remove('is-dragover');
    }
  };

  const showEmpty = () => {
    screenDrop(false);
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

  const showChosen = () => {
    empty?.detachDrop?.();
    empty = null;
    screenDrop(true);
    // A web extra, in the look of the file sheet's foot (FileSheet's "Add PDFs" row): another PDF
    // in this one's place without removing it first.
    const anotherRow = listItem({ icon: 'upload_file', title: t('web_choose_another_pdf'), onClick: () => pickAnother(), action: 'primary' });
    another = anotherRow.querySelector('.ui-list-main');
    another.classList.add('onepdf-another');
    card = fileCard({
      name: src.name,
      detail: t('result_details', tp('page_count', src.pageCount), formatSize(src.size)),
      thumbnail: src.thumbnail(0, 44, { maxCssHeight: 58 }).catch(() => null),
      pages: src.pageCount,
      onRemove: () => remove(),
      actions: [h('div', { class: 'onepdf-card-foot' }, divider(), anotherRow)],
    });
    card.tabIndex = -1;
    card.classList.add('onepdf-card');
    nameField = null;
    nameSuffix = null;
    body.replaceChildren(card, ...tool.nodes);
    refresh();
  };

  /**
   * Opens `item` as the PDF to work on, in place of the one there, whose changes are asked about
   * first (unless `asked`). The one there stays when the new one can't be opened.
   */
  const choose = async (item, { asked = false } = {}) => {
    if (gone || !item || processing || importing || result) return;
    if (!asked && hasChanges() && !(await confirmDiscard())) return;
    if (gone || processing || importing || result) return;
    const mine = ++opening;
    setImporting(true);
    let opened = null;
    let engine = null;
    // The tool's engine loads while the PDF opens (and its password is asked for).
    const loadingEngine = Promise.resolve()
      .then(() => (spec.engine ? spec.engine() : import('../../engine/organize.js')))
      .then((m) => { engine = m; }, (e) => e ?? new Error('engine'));
    try {
      // A password given on Choose a tool (item.password) is tried first, so it isn't asked again.
      opened = await openPdf(item, { signal: leaving.signal });
      const failed = await loadingEngine;
      if (opened && failed) {
        opened.close();
        opened = null;
        // Offline before the tool was ever used whole.
        if (mine === opening && !gone) snackbar(t('web_tool_load_failed', t(ctx.tool.title)));
      }
    } catch (e) {
      if (mine === opening && !gone && !(e instanceof CancelledError)) snackbar(problemText(e, 'pdf_import_failed'));
    } finally {
      if (mine === opening && !gone) setImporting(false);
    }
    if (!opened) {
      // Nothing opened (a password asked for and cancelled, say): the focus stays where it was, or
      // goes back to the card picked from.
      if (mine === opening && !gone) focusIfLost(empty ?? card);
      return;
    }
    // Left, or another PDF picked meanwhile: this one belongs to nothing now.
    if (mine !== opening || gone) {
      opened.close();
      return;
    }
    if (!(opened.pageCount >= 1)) {
      opened.close();
      snackbar(t('pdf_import_failed'));
      return;
    }
    closeSource();
    src = opened;
    fileName = spec.defaultName
      ? spec.defaultName(src, engine)
      : engine.defaultName(spec.id, { name: src.name, pageCount: src.pageCount });
    // Made anew for each PDF: what the options hold belongs to the PDF they were chosen for.
    tool = spec.build(src, { engine, refresh });
    showChosen();
    // The card tapped or the button in the card that was replaced: the focus goes to the new card.
    focusIfLost(card);
  };

  const pick = async () => {
    if (importing || processing || gone) return;
    const items = await pickFiles({ accept: 'pdf', multiple: false });
    if (items.length && !gone) await choose(items[0]);
  };

  // A web extra: another PDF without removing this one first. Changes made to this one are asked
  // about first, so the picker opens straight from that tap.
  const pickAnother = async () => {
    if (importing || processing || gone) return;
    if (hasChanges()) {
      if (!(await confirmDiscard()) || gone) return;
      const items = await pickFiles({ accept: 'pdf', multiple: false });
      if (items.length && !gone) await choose(items[0], { asked: true });
      return;
    }
    await pick();
  };

  const startOver = () => {
    closeSource();
    fileName = '';
    showEmpty();
  };

  const remove = async () => {
    if (processing || importing) return;
    if (hasChanges() && !(await confirmDiscard())) return;
    if (gone) return;
    startOver();
    empty?.focus({ preventScroll: true });
  };

  /** Runs the tool: its choices checked first (a problem said in a snackbar), then the work, then the result. */
  const start = async () => {
    if (!src || !tool || importing || processing || result || !tool.ready()) return;
    let plan;
    try {
      plan = tool.prepare();
    } catch (e) {
      snackbar(problemText(e, 'pdf_invalid_pages'));
      return;
    }
    processing = true;
    refresh();
    const controller = new AbortController();
    run = controller;
    const dialog = progressDialog({ title: t('pdf_working'), onCancel: () => controller.abort() });
    const source = src;
    // Without a File name field (a tool that names its files itself), the default name.
    const name = fileName;
    let files = null;
    let shown = null;
    let failure = null;
    try {
      const input = { name: source.name, bytes: source.bytes, ...(source.password ? { password: source.password } : {}) };
      const made = await tool.run(input, plan, name, {
        signal: controller.signal,
        // A job that says how far it is fills the bar; its line ("Image 3 of 40") under it, not
        // read out as it changes (ToolProgressText). A total of 0: the bar runs on its own.
        onProgress: (done, total, line) => dialog.update(total > 0 ? done / total : null, undefined, undefined, line),
      });
      // A list of files, one file, or { files, result }: what the result shows besides (C2).
      if (made && !Array.isArray(made) && Array.isArray(made.files)) {
        files = made.files;
        shown = made.result ?? null;
      } else {
        files = [].concat(made ?? []);
      }
    } catch (e) {
      failure = e;
    } finally {
      await dialog.close();
      processing = false;
      if (run === controller) run = null;
    }
    // Said once the dialog has gone: while it is open, the rest of the page (the snackbar and the
    // announcer with it) is out of a screen reader's reach.
    if (failure && !(failure instanceof CancelledError) && !controller.signal.aborted && !gone) snackbar(problemText(failure, 'pdf_process_failed'));
    if (gone || !files?.length || src !== source) {
      refresh();
      return;
    }
    showResultScreen(files, name, source, shown);
  };

  const showResultScreen = (files, name, source, shown) => {
    result = showResult(ctx.root, {
      zipName: name,
      passwordRemoved: files.some((f) => f.passwordRemoved) || !!source.password,
      // The tool's own: text, notes, zipName, wording and the like.
      ...(shown ?? {}),
      files,
      onBack: () => backToEditing(),
      onStartOver: () => {
        leaveResult();
        startOver();
        if (stepPushed) {
          stepPushed = false;
          ctx.popStep?.();
        }
        empty?.focus({ preventScroll: true });
      },
    });
    ctx.pushStep?.('result');
    stepPushed = true;
  };

  /** The result goes and the tool shows again as it was. False when no result showed. */
  const leaveResult = () => {
    if (!result) return false;
    result.destroy();
    result = null;
    ctx.root.replaceChildren(screen);
    // A paste on the result screen let go of the screen's paste zone while it was out of the page:
    // it is made again, so a PDF pasted on the tool still takes the open one's place.
    if (src) {
      screenDrop(false);
      screenDrop(true);
    }
    refresh();
    return true;
  };

  const backToEditing = () => {
    if (leaveResult()) focusTool();
    if (stepPushed) {
      stepPushed = false;
      ctx.popStep?.();
    }
  };

  showEmpty();
  // A reload on the result step: the result is gone, so its history step goes too.
  if (ctx.step) ctx.popStep?.();
  if (ctx.files?.length) choose(ctx.files[0]);

  return {
    unmount() {
      gone = true;
      opening++;
      leaving.abort();
      run?.abort();
      screenDrop(false);
      empty?.detachDrop?.();
      result?.destroy();
      result = null;
      closeSource();
    },
    hasUnsavedWork() {
      if (processing) return true;
      if (result) return !result.isSaved();
      return hasChanges();
    },
    onStep(step) {
      if (step == null) {
        stepPushed = false;
        if (leaveResult()) focusTool();
      } else if (!result) {
        // Forward to a result that has gone: back to where it was.
        ctx.popStep?.();
      } else {
        stepPushed = true;
      }
    },
  };
}
