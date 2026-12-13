// The reader's preview (the app's ReaderScreen with preview = true, ReaderState.openPreview): a
// finished PDF looked at from a result screen, read-only, in a dialog over the whole window: its
// name in the bar, Find text, and More with Go to page and Open with another app; no Annotate.
// Back (the arrow, Escape, the browser's or the phone's Back) closes it, Find text's bar first;
// nothing of the screen under it changes, so no tool's history steps do.
import { h, ensureCss } from '../../core/dom.js';
import { t, loadStrings } from '../../core/i18n.js';
import { topBar, button, linearProgress, snackbar } from '../../core/ui.js';
import { openFile } from '../../core/output.js';
import { onRouteChange } from '../../core/router.js';
import { openForReading, closeDoc } from './open.js';
import { readerView } from './view.js';

/**
 * Opens `file` (an OutputFile or FileItem: { name, bytes }) in the preview.
 * @param {{ name: string, bytes: Uint8Array }} file
 * @param {{ returnFocus?: HTMLElement|null }} [options]  where the focus goes once it closes (else
 *   where it was when it opened)
 * @returns {{ closed: Promise<void>, close(): void }}
 */
export function openPreview(file, { returnFocus = null } = {}) {
  const previous = returnFocus ?? document.activeElement;
  const dialog = h('dialog', { class: 'ui-dialog reader-preview', 'aria-label': file.name, 'aria-modal': 'true' });
  let resolveClosed;
  const closed = new Promise((r) => { resolveClosed = r; });
  let done = false;
  let view = null;
  let doc = null;
  const controller = new AbortController();
  let stopWatching = null;

  // `left`: another screen took the result's place (a file opened with the app, a share), so the
  // focus stays with that screen.
  const close = ({ left = false } = {}) => {
    if (done) return;
    done = true;
    stopWatching?.();
    controller.abort();
    view?.destroy();
    view = null;
    closeDoc(doc);
    doc = null;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (!left && previous && previous.isConnected && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
    resolveClosed();
  };

  // Escape, and Back through the router (which closes the topmost dialog as Escape does): Find
  // text's bar first, then the preview. The router counts a dialog marked closing as closed, and
  // stays on its screen: the mark is taken off again at once when only the search closed.
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    // Text selected is let go first, then Find text's bar closes, then the preview.
    if (view?.selecting() || view?.finding()) {
      if (view.selecting()) view.letGoSelection();
      else view.closeFind();
      dialog.classList.add('is-closing');
      queueMicrotask(() => dialog.classList.remove('is-closing'));
      return;
    }
    dialog.classList.add('is-closing');
    close();
  });

  document.body.append(dialog);
  dialog.showModal();
  // The preview belongs to the screen it opened over: when a new screen shows (not a step), it goes.
  stopWatching = onRouteChange(() => close({ left: true }));

  (async () => {
    try {
      await Promise.all([loadStrings('reader', 'redact'), ensureCss(new URL('./reader.css', import.meta.url))]);
    } catch {
      // Shown with what is loaded.
    }
    if (done) return;
    // "Opening…" until the pages are ready.
    const cancel = button({ label: t('cancel'), variant: 'text', onClick: () => close() });
    dialog.replaceChildren(h('div', { class: 'reader reader--preview' },
      topBar({ title: file.name, userTitle: true, onBack: () => close(), line: 'always' }),
      h('div', { class: 'reader-area reader-plain' }, h('div', { class: 'reader-opening' },
        h('p', { class: 'reader-opening-text' }, t('reader_opening')),
        linearProgress({ value: null, label: t('reader_opening') }),
        cancel))));
    let opened = null;
    try {
      // A result has no password.
      opened = await openForReading({ name: file.name, bytes: file.bytes }, { signal: controller.signal, ask: false });
    } catch {
      opened = null;
    }
    if (done) {
      closeDoc(opened?.doc);
      return;
    }
    if (!opened) {
      close();
      snackbar(t('pdf_import_failed'));
      return;
    }
    doc = opened.doc;
    view = readerView({
      doc,
      sizes: opened.sizes,
      name: file.name,
      preview: true,
      actions: {
        back: () => close(),
        openElsewhere: () => openFile({ name: file.name, bytes: file.bytes, type: file.type || 'application/pdf' }),
      },
    });
    dialog.replaceChildren(view.el);
    view.bar.querySelector('.ui-topbar-nav')?.focus({ preventScroll: true });
  })();

  return { closed, close };
}
