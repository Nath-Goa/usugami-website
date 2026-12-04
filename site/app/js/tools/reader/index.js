// Read and annotate, the reader (the app's ReaderScreen with its part of UsugamiApp and
// PdfToolsViewModel): the file handed over (ctx.files[0]: a PDF, or a Word, Excel, PowerPoint or
// EPUB file, which is first made into the PDF it shows) in one scroll of pages, with Find text, Go to
// page, and More: Save as PDF, Share, Print, Tools, Go to page and Open with another app, those that
// apply. "Opening…" while it is read, its password asked for (Cancel leaves). The file and the page
// showing are kept in this module while the app is open, so coming back to #/tool/reader shows them
// again. Opened at its address with nothing to show, it offers the picker (a web extra).
//
// Not yet (round three's second wave): selecting and copying text, and Annotate.
import { h, ensureCss } from '../../core/dom.js';
import { t, tWeb, loadStrings } from '../../core/i18n.js';
import { topBar, button, emptyState, linearProgress, progressDialog, snackbar } from '../../core/ui.js';
import { pickFiles, fileKind, fileItem, ACCEPT } from '../../core/files.js';
import { preloadPdfJs } from '../../core/pdfdoc.js';
import { showResult, share, openFile, canShareFiles } from '../../core/output.js';
import { canPrint, printPdf } from '../../core/print.js';
import { setSharedPdfs } from '../../core/share-inbox.js';
import { baseName } from '../../core/names.js';
import { UserError, CancelledError } from '../../core/errors.js';
import { openForReading, closeDoc } from './open.js';
import { readerView } from './view.js';

/** The kinds the reader opens, and each document kind's converter. */
const OFFICE = { docx: 'word', pptx: 'powerpoint', xlsx: 'excel', epub: 'epub' };
const KINDS = ['pdf', 'docx', 'pptx', 'xlsx', 'epub'];

/**
 * What the reader shows, kept while the app is open: { item (the PDF: the file opened, or the one
 * made of a document), password, documentName (the document's name, or null), page, zoom }.
 */
let kept = null;

/** The name a PDF is handed to another app under: as it is, ending in ".pdf" ("notes.txt" → "notes.txt.pdf"). */
export function handOverName(name) {
  const n = String(name || 'Document');
  return /\.pdf$/i.test(n) ? n : `${n}.pdf`;
}

/** The message a problem shows: a UserError's own, else `fallback`'s. */
function problemText(error, fallback) {
  return error instanceof UserError ? t(error.key, ...(error.args ?? [])) : t(fallback);
}

/** Renders the reader. */
export async function mount(ctx) {
  preloadPdfJs();
  await Promise.all([
    loadStrings('reader', 'redact', 'office'),
    ensureCss(new URL('./reader.css', import.meta.url)),
  ]);

  let gone = false;
  let opening = 0;           // the latest file being opened: an older one is let go
  let openAbort = null;
  let view = null;           // the readerView showing
  let doc = null;            // its pdf.js document
  let result = null;         // Save as PDF's result screen, while it shows
  let stepPushed = false;
  let emptyEl = null;
  let detachEmpty = null;
  const screen = h('div', { class: 'reader-screen' });
  ctx.root.append(screen);

  const leave = () => {
    if (!gone) ctx.back();
  };

  const closeView = () => {
    if (view) {
      if (kept) Object.assign(kept, view.state());
      view.destroy();
      view = null;
    }
    closeDoc(doc);
    doc = null;
  };

  /** The bar and a body under it, for the screens around the pages (the picker, Opening…). */
  const plainScreen = (title, ...body) => {
    detachEmpty?.();
    detachEmpty = null;
    screen.replaceChildren(
      topBar({ title, onBack: () => leave() }),
      h('main', { class: 'page page--narrow reader-plain', 'data-main': '' }, ...body));
  };

  const focusTitle = () => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && screen.contains(active)) return;
    const heading = screen.querySelector('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  };

  /** Opened at its address with nothing to show: the blank sheet that picks a file (a web extra). */
  const showEmpty = () => {
    closeView();
    emptyEl = emptyState({
      icon: 'add',
      title: t('web_reader_pick'),
      detail: t('web_reader_pick_detail'),
      onClick: () => pick(),
      onFiles: (items) => open(items[0], { handed: false }),
      accept: KINDS,
      multiple: false,
    });
    const el = emptyEl;
    plainScreen(t(ctx.tool.title), el);
    detachEmpty = () => el.detachDrop?.();
  };

  const pick = async () => {
    if (gone) return;
    const items = await pickFiles({ accept: KINDS.map((k) => ACCEPT[k]).join(','), multiple: false });
    if (items.length && !gone) open(items[0], { handed: false });
  };

  /** "Opening…" with a moving bar, and Cancel, which leaves. */
  const showOpening = (title) => {
    closeView();
    plainScreen(title, h('div', { class: 'reader-opening' },
      h('p', { class: 'reader-opening-text' }, t('reader_opening')),
      linearProgress({ value: null, label: t('reader_opening') }),
      button({ label: t('cancel'), variant: 'text', onClick: () => { cancelOpening(); leave(); } })));
  };

  const cancelOpening = () => {
    opening++;
    openAbort?.abort();
    openAbort = null;
  };

  /**
   * The file couldn't be shown (said already) or its password was cancelled: a file handed over
   * leaves the reader with it, as the app's reader goes once it has no file; one picked here
   * leaves the picker showing.
   */
  const failed = (handed) => {
    kept = null;
    if (handed) leave();
    else {
      showEmpty();
      emptyEl?.focus?.({ preventScroll: true });
    }
  };

  /** Opens `item` ({ name, bytes, password? }); `handed`: given to the reader, not picked on it. */
  const open = async (item, { handed, documentName = null, start = null } = {}) => {
    if (gone || !item) return;
    cancelOpening();
    const mine = opening;
    const controller = new AbortController();
    openAbort = controller;
    const kind = documentName ? 'pdf' : fileKind(item);
    if (kind !== 'pdf' && !OFFICE[kind]) {
      snackbar(t('reader_cant_open', item.name));
      if (!view) failed(handed);
      return;
    }
    if (OFFICE[kind]) {
      convert(item, OFFICE[kind], { handed, mine, controller });
      return;
    }
    showOpening(documentName ?? item.name);
    let opened = null;
    try {
      opened = await openForReading(item, { signal: controller.signal });
    } catch (e) {
      if (mine !== opening || gone || e instanceof CancelledError) return;
      snackbar(problemText(e, 'pdf_import_failed'));
      failed(handed);
      return;
    }
    if (mine !== opening || gone) {
      closeDoc(opened?.doc);
      return;
    }
    if (!opened) {
      failed(handed);
      return;
    }
    const pdf = { ...item, password: opened.password || undefined };
    const same = kept && kept.item === item;
    kept = { item: pdf, password: opened.password, documentName, page: start?.page ?? (same ? kept.page : 0), zoom: start?.zoom ?? (same ? kept.zoom : 1) };
    showReader(opened);
  };

  /** A Word, PowerPoint, Excel or EPUB file made into the PDF the reader shows (an EPUB on A5 pages). */
  const convert = async (item, kind, { handed, mine, controller }) => {
    closeView();
    plainScreen(t(ctx.tool.title));
    const dialog = progressDialog({ title: t('reader_converting'), delay: 0, onCancel: () => { cancelOpening(); leave(); } });
    let out = null;
    let failure = null;
    try {
      const [engine, progress] = await Promise.all([
        import('../../engine/office/index.js'),
        import('../office/progress.js'),
      ]);
      out = await engine.convertOffice(kind, item, kind === 'epub' ? { bookPage: 'a5' } : {}, {
        signal: controller.signal,
        onProgress: (done, total, info) => {
          const v = progress.officeProgressView({ done, total: total ?? null, compressing: !!info?.compressing }, kind);
          dialog.update(v.fraction, undefined, undefined, v.text ?? null);
        },
      });
    } catch (e) {
      failure = e;
      if (failure && !(failure instanceof CancelledError)) {
        try {
          const { officeErrorKey } = await import('../../engine/office/kinds.js');
          failure = { key: officeErrorKey(e, kind) };
        } catch {
          failure = { key: 'office_convert_failed' };
        }
      }
    } finally {
      await dialog.close();
    }
    if (mine !== opening || gone) return;
    if (failure instanceof CancelledError || controller.signal.aborted) return;
    if (failure || !out) {
      // Said once the dialog has gone: while it is open, the rest of the page is out of a screen reader's reach.
      snackbar(t(failure?.key ?? 'office_convert_failed'));
      failed(handed);
      return;
    }
    // The PDF takes the document's place: named after it ("report.pdf"), saved nowhere yet.
    const made = fileItem(`${baseName(item.name)}.pdf`, out.bytes, 'application/pdf');
    open(made, { handed, documentName: item.name });
  };

  /** The pages of the PDF opened. */
  const showReader = ({ doc: opened, sizes }) => {
    closeView();
    detachEmpty?.();
    detachEmpty = null;
    doc = opened;
    const { item, documentName } = kept;
    const plain = !documentName;
    const file = { name: handOverName(item.name), bytes: item.bytes, type: 'application/pdf' };
    view = readerView({
      doc,
      sizes,
      name: documentName ?? item.name,
      documentName,
      start: { page: kept.page, zoom: kept.zoom },
      steps: {
        push: () => { ctx.pushStep?.('find'); },
        pop: () => { ctx.popStep?.(); },
      },
      actions: {
        back: () => leave(),
        // A PDF opened as it is, not one made of a document: that one is shared and printed from
        // the result Save as PDF leads to.
        share: plain && canShareFiles([file]) ? () => handOver(file) : null,
        print: plain && canPrint() ? () => printIt(item) : null,
        tools: () => openTools(),
        openElsewhere: plain ? () => openFile(file) : null,
        saveAsPdf: documentName ? () => saveAsPdf() : null,
      },
    });
    screen.replaceChildren(view.el);
    focusTitle();
  };

  /** Share: the file under its own name, a thin moving bar while the browser takes it. */
  const handOver = async (file) => {
    view?.setHandingOver(true);
    try {
      await share([file]);
    } catch (e) {
      if (!gone) snackbar(problemText(e, 'web_share_failed'));
    } finally {
      view?.setHandingOver(false);
    }
  };

  const printIt = async (item) => {
    try {
      await printPdf({ name: handOverName(item.name), bytes: item.bytes, password: item.password });
    } catch (e) {
      // Cancel while the pages were drawn says nothing, as on the result screen.
      if (gone || e instanceof CancelledError) return;
      snackbar(canPrint() ? tWeb('print_failed') : tWeb('msg_no_printing'));
    }
  };

  /** Tools: Choose a tool, with the reader's PDF in it; Back from there goes where Back from here would. */
  const openTools = () => {
    if (!kept) return;
    setSharedPdfs([kept.item]);
    ctx.navigate('/choose', { replaceScreen: true });
  };

  /** Save as PDF: the PDF made of the document becomes a result, named after it ("Report.pdf"). */
  const saveAsPdf = () => {
    if (!kept || result || gone) return;
    // Find text's bar goes with the page it was over; its step stays under the result's.
    if (view?.finding()) view.closeFind({ fromHistory: true });
    const base = baseName(kept.item.name);
    const out = { name: `${base}.pdf`, bytes: kept.item.bytes, type: 'application/pdf', pageCount: doc?.numPages };
    result = showResult(ctx.root, {
      files: [out],
      zipName: base,
      onBack: () => backToReading(),
      onStartOver: () => {
        // The PDF is put away, and the reader with it.
        leaveResult();
        kept = null;
        stepPushed = false;
        leave();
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
    view?.reattached();
    return true;
  };

  const backToReading = () => {
    if (leaveResult()) focusTitle();
    if (stepPushed) {
      stepPushed = false;
      ctx.popStep?.();
    }
  };

  // A reload on a step: the result and the search are gone, so their step goes too.
  if (ctx.step) ctx.popStep?.();
  const handed = ctx.files?.[0];
  if (handed && KINDS.includes(fileKind(handed))) open(handed, { handed: true });
  else if (handed) {
    snackbar(t('reader_cant_open', handed.name));
    if (kept) open(kept.item, { handed: true, documentName: kept.documentName });
    else showEmpty();
  } else if (kept) open(kept.item, { handed: true, documentName: kept.documentName, start: { page: kept.page, zoom: kept.zoom } });
  else showEmpty();

  return {
    unmount() {
      gone = true;
      cancelOpening();
      detachEmpty?.();
      result?.destroy();
      result = null;
      closeView();
    },
    hasUnsavedWork: () => !!result && !result.isSaved(),
    onStep(step) {
      if (step !== 'result' && result) {
        stepPushed = false;
        if (leaveResult()) focusTitle();
      }
      if (step == null) {
        if (view?.finding()) view.closeFind({ fromHistory: true });
      } else if (step === 'find' && !view?.finding()) {
        // A search that has gone (Forward to it, or one closed by Save as PDF): back over it.
        ctx.popStep?.();
      } else if (step === 'result' && !result) {
        ctx.popStep?.();
      }
    },
  };
}

/** The file the reader keeps, for tests: { name, documentName, page, zoom } or null. */
export function keptFile() {
  return kept ? { name: kept.item.name, documentName: kept.documentName, page: kept.page, zoom: kept.zoom } : null;
}
