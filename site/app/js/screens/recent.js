// Recent files (RecentFilesScreen.kt): every file on the list, newest first, as slices of one
// sheet, each opened with a tap and shared, printed (a PDF, where the browser prints) or taken off
// the list from its menu, and Clear list, which asks first. A PDF opens in the reader, and Back
// comes back to the list it was tapped in; other files open as the result's Open opens them. Home
// shows the last three with the same rows (recentRow).
import { h } from '../core/dom.js';
import { t, tWeb, formatSize, formatDate, userDir } from '../core/i18n.js';
import { listRecent, getRecentBytes, removeRecent, clearRecent, onRecentChange } from '../core/recent.js';
import { topBar, alertDialog, menu, snackbar, iconButton, listItem, note } from '../core/ui.js';
import { fileItem } from '../core/files.js';
import { canPrint, printPdf } from '../core/print.js';
import { CancelledError } from '../core/errors.js';
import { navigate, currentRoute } from '../core/router.js';

const ZIP = 'application/zip';
const PDF = 'application/pdf';

/**
 * The listed file opened last in the reader: its id, and the list it was tapped in ('recent' for
 * Recent files, 'home' for Home's rows), so the focus goes back to its row there.
 * @type {{ id: string, from: 'recent'|'home' }|null}
 */
let openedInReader = null;

/**
 * The id of the listed file opened last in the reader when it was tapped in `from`'s list, once:
 * the screen coming back puts the focus on its row. The mark goes either way, so a later trip back
 * to the other list (Recent files left by another way, then Home) doesn't take it.
 * @param {'recent'|'home'} from
 */
export function takeOpenedRecent(from) {
  const mark = openedInReader;
  openedInReader = null;
  return mark && mark.from === from ? mark.id : null;
}

/** Whether a listed file is a PDF (the reader opens it, and it can be printed). */
function isPdf(file) {
  return file.type === PDF || (!file.type && /\.pdf$/i.test(file.name ?? ''));
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * When a file was saved, in short: the time for one saved today, else the day, with the year for
 * one saved before this year (RecentFilesScreen.savedWhen).
 * @param {number} time  milliseconds
 * @param {Date} [now]
 */
export function savedWhen(time, now = new Date()) {
  const saved = new Date(time);
  if (sameDay(saved, now)) return formatDate(saved, { hour: 'numeric', minute: '2-digit' });
  if (saved.getFullYear() === now.getFullYear()) return formatDate(saved, { month: 'short', day: 'numeric' });
  return formatDate(saved, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** The file as the kit's output functions take it, or null when its copy is gone. */
async function outputFile(file) {
  const bytes = await getRecentBytes(file.id);
  return bytes ? { name: file.name, type: file.type, bytes, ...(file.locked ? { hasPassword: true } : {}) } : null;
}

/** Says the file can't be opened any more, and offers to take it off the list. */
async function lost(file) {
  const remove = await alertDialog({
    title: t('recent_lost_title'),
    message: t('web_recent_lost_body', file.name),
    confirm: t('recent_remove'),
    dismiss: t('keep'),
  });
  if (remove) await removeRecent(file.id);
}

/**
 * Opens a listed file: a PDF in the reader, from which Back comes back to the list it was tapped
 * in (Recent files, or Home's three rows); another file as the result screen's Open does.
 */
export async function openRecent(file) {
  const out = await outputFile(file);
  if (!out) return lost(file);
  if (isPdf(file)) {
    const fromList = currentRoute()?.name === 'recent';
    openedInReader = { id: file.id, from: fromList ? 'recent' : 'home' };
    await navigate('/tool/reader', { files: [fileItem(out.name, out.bytes, PDF)], ...(fromList ? { from: '/recent' } : {}) });
    return;
  }
  const output = await import('../core/output.js');
  await output.openFile(out);
}

/**
 * Prints a listed PDF; one whose copy is gone gets the dialog that says so, as Open does. Cancel
 * while the pages are made ready says nothing, as on the result screen.
 */
export async function printRecent(file) {
  const out = await outputFile(file);
  if (!out) return lost(file);
  try {
    await printPdf(out);
  } catch (e) {
    if (e instanceof CancelledError || e?.name === 'CancelledError') return;
    console.warn(e);
    snackbar(tWeb('print_failed'));
  }
}

/**
 * Shares a listed file, as the result screen's Share does. Reading its copy can take long enough
 * for the browser to stop counting the tap: a snackbar then offers one more tap to share it.
 */
export async function shareRecent(file) {
  const out = await outputFile(file);
  if (!out) return lost(file);
  const output = await import('../core/output.js');
  try {
    await output.share([out]);
  } catch (e) {
    if (!e?.notAllowed) throw e;
    snackbar(t('web_recent_share_ready', file.name), {
      action: t('share'),
      onAction: () => failSoftly(output.share([out]), 'web_share_failed'),
    });
  }
}

/**
 * Whether this browser can share files at all (the result screen shows Share only then too). The
 * same check as core/output.js's canShareFiles, which isn't loaded until a file is opened.
 */
function canShare() {
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({ files: [new File([new Uint8Array(1)], 'Usugami.pdf', { type: 'application/pdf' })] });
  } catch {
    return false;
  }
}

/** Shows what went wrong: a UserError's own words, else `fallback` (a whole sentence). */
function failSoftly(promise, fallback = 'web_recent_open_failed') {
  promise.catch((e) => {
    console.warn(e);
    snackbar(e?.name === 'UserError' && e.key ? t(e.key, ...(e.args ?? [])) : t(fallback));
  });
}

/** The glyph of a file's kind (FileIcon): a ZIP file, a PDF, an image or a text file. */
export function kindIcon(type) {
  if (type === ZIP) return 'folder_zip';
  if (/^image\//.test(type ?? '')) return 'image';
  if (/^text\//.test(type ?? '')) return 'text_snippet';
  return 'picture_as_pdf';
}

/**
 * A file on the list (RecentFileRow), a slice of the list's one sheet: an icon for its kind, its
 * name (two lines at most), when it was saved and its size. A tap anywhere on the row opens it; its
 * menu also shares it (where this browser can share files), prints it (a PDF without a password,
 * where the browser can print) or takes it off the list.
 * @param {{ id: string, name: string, type: string, size: number, savedAt: number, locked?: true }} file
 */
export function recentRow(file, now = new Date()) {
  const when = savedWhen(file.savedAt, now);
  const size = file.size >= 0 ? formatSize(file.size) : null;
  const details = size ? t('result_details', when, size) : when;
  const more = iconButton({ icon: 'more_vert', label: t('web_more_options_for', file.name), cls: 'recent-menu' });
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  more.title = t('web_more_options');
  more.addEventListener('click', () => {
    menu(more, [
      { label: t('open'), icon: 'open_in_new', onClick: () => failSoftly(openRecent(file)) },
      canShare() ? { label: t('share'), icon: 'share', onClick: () => failSoftly(shareRecent(file), 'web_share_failed') } : null,
      isPdf(file) && !file.locked && canPrint() ? { label: t('print'), icon: 'print', onClick: () => failSoftly(printRecent(file)) } : null,
      { label: t('recent_remove'), icon: 'remove_circle_outline', onClick: () => removeRecent(file.id) },
    ].filter(Boolean));
  });
  // The button is named by what it shows: the file's name, then when it was saved and its size.
  const row = listItem({ icon: kindIcon(file.type), title: file.name, detail: details, onClick: () => failSoftly(openRecent(file)), trailing: more });
  row.classList.add('recent-item');
  const open = row.querySelector('.ui-list-main');
  open.classList.add('recent-open');
  row.querySelector('.ui-list-text')?.classList.add('recent-text');
  const name = row.querySelector('.ui-list-title');
  name?.classList.add('recent-name');
  if (userDir()) name?.setAttribute('dir', 'auto');
  row.querySelector('.ui-list-detail')?.classList.add('recent-detail');
  return h('li', { class: 'recent-row', dataset: { id: file.id } }, row);
}

/**
 * Where the focus goes when the row that had it leaves a list (its file removed): the row now in
 * its place, else the one before, else `fallback`. Call `before()` ahead of the change and the
 * function it returns after it.
 * @param {HTMLElement | (() => HTMLElement|null)} list   the list (.recent-list) the rows are in,
 *   or a function giving it (when the list itself is drawn again)
 * @param {() => HTMLElement|null} fallback
 */
export function keepRowFocus(list, fallback) {
  const listEl = () => (typeof list === 'function' ? list() : list);
  const rows = () => Array.from(listEl()?.querySelectorAll('.recent-row') ?? []);
  const focusedRow = document.activeElement?.closest?.('.recent-row');
  const at = focusedRow && listEl()?.contains(focusedRow) ? rows().indexOf(focusedRow) : -1;
  const id = focusedRow?.dataset.id;
  const part = document.activeElement?.classList?.contains('recent-menu') ? '.recent-menu' : '.recent-open';
  return () => {
    if (at < 0 || listEl()?.contains(document.activeElement)) return;
    const now = rows();
    if (now.some((r) => r.dataset.id === id)) {
      // Still listed (drawn again): the focus goes back to it, on the same part of the row.
      now.find((r) => r.dataset.id === id)?.querySelector(part)?.focus();
      return;
    }
    const row = now[Math.min(at, now.length - 1)];
    (row?.querySelector('.recent-open') ?? fallback())?.focus();
  };
}

/**
 * Puts the focus on the row of the file opened last in the reader, in `list` (a .recent-list), if
 * it was tapped in `from`'s list and is there; whether it did.
 * @param {HTMLElement|null} list
 * @param {'recent'|'home'} from
 */
export function focusOpenedRow(list, from) {
  const id = takeOpenedRecent(from);
  if (!id || !list) return false;
  const target = Array.from(list.querySelectorAll('.recent-row')).find((r) => r.dataset.id === id)?.querySelector('.recent-open');
  if (!target) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'nearest' });
  return document.activeElement === target;
}

/** Renders the Recent files screen. */
export async function mount(ctx) {
  const listEl = h('ul', { class: 'recent-list ui-slices' });
  const empty = h('p', { class: 'recent-empty', 'aria-live': 'polite' });
  // Web only: where the copies are kept, and that clearing the list deletes them.
  const storage = note(t('web_recent_note'));
  storage.classList.add('recent-note');
  let files = [];

  const confirmClear = async () => {
    if (!files.length) return;
    const ok = await alertDialog({
      title: t('recent_clear_title'),
      message: t('recent_clear_body'),
      confirm: t('recent_clear'),
      dismiss: t('cancel'),
      // "Clear list" in the danger colour, as the app's.
      destructive: true,
    });
    if (ok) await clearRecent();
  };
  const bar = topBar({
    title: t('recent_title'),
    onBack: () => ctx.back(),
    // A text button, as the app's (an action with a label and no icon).
    actions: [{ label: t('recent_clear'), onClick: confirmClear }],
  });
  const clearButton = bar.actions[0];

  // Changes can come quickly one after another: only the last look at the list is drawn.
  let seq = 0;
  const render = async () => {
    const mine = ++seq;
    const list = await listRecent();
    if (mine !== seq) return;
    files = list;
    const now = new Date();
    // The file with the focus left the list: the focus goes to the one now in its place, or the heading.
    const refocus = keepRowFocus(listEl, () => bar.querySelector('h1'));
    listEl.replaceChildren(...files.map((f) => recentRow(f, now)));
    listEl.hidden = !files.length;
    storage.hidden = !files.length;
    if (clearButton) clearButton.hidden = !files.length;
    // Also once the list is cleared: a screen reader hears it.
    empty.textContent = files.length ? '' : t('recent_empty');
    empty.hidden = !!files.length;
    refocus();
  };

  ctx.root.append(bar, h('div', { class: 'page recent-page', 'data-main': '' }, empty, listEl, storage));
  await render();
  const stop = onRecentChange(() => { render(); });
  // Today moves on: "17:21" for a file saved yesterday becomes its day.
  const onVisible = () => { if (document.visibilityState === 'visible') render(); };
  document.addEventListener('visibilitychange', onVisible);
  return {
    unmount() {
      stop();
      document.removeEventListener('visibilitychange', onVisible);
    },
    hasUnsavedWork: () => false,
    /** Back from the reader: the focus goes back to the row of the file it showed (the router asks). */
    restoreFocus: () => focusOpenedRow(listEl, 'recent'),
  };
}

