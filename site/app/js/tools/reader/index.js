// Read and annotate, the reader (the app's ReaderScreen with its part of UsugamiApp and
// PdfToolsViewModel): the file handed over (ctx.files[0]: a PDF, or a Word, Excel, PowerPoint or
// EPUB file, which is first made into the PDF it shows) in one scroll of pages, with Find text,
// Annotate, Go to page, and More: Save as PDF, Share, Print, Tools, Go to page and Open with another
// app, those that apply. Text is selected and copied on the pages (view.js, select.js). "Opening…"
// while it is read, its password asked for (Cancel leaves). The file and the page showing are kept
// in this module while the app is open, so coming back to #/tool/reader shows them again. Opened at
// its address with nothing to show, it offers the picker (a web extra).
//
// Annotate (annotate.js, what Edit PDF was) opens on the page showing; Back to reading returns to the
// page Annotate showed, what was added drawn on the pages. Once something is added, Save PDF shows
// on the action bar, while reading and in Annotate, and makes a new PDF with it ("Report_annotated");
// meanwhile More leaves out Share, Print and Open with another app, which would give the file without
// it, and a document's Save as PDF hides; leaving asks "Discard your changes?". ?annotate=1 opens the
// file in Annotate (Edit PDF's old address leads there).
import { h, ensureCss } from '../../core/dom.js';
import { t, tWeb, loadStrings } from '../../core/i18n.js';
import { topBar, button, emptyState, linearProgress, progressDialog, snackbar, alertDialog } from '../../core/ui.js';
import { pickFiles, fileKind, fileItem, ACCEPT } from '../../core/files.js';
import { preloadPdfJs } from '../../core/pdfdoc.js';
import { showResult, share, openFile, canShareFiles } from '../../core/output.js';
import { canPrint, printPdf } from '../../core/print.js';
import { setSharedPdfs } from '../../core/share-inbox.js';
import { baseName } from '../../core/names.js';
import { UserError, CancelledError } from '../../core/errors.js';
import { openForReading, closeDoc } from './open.js';
import { readerView } from './view.js';
import { createAnnotate } from './annotate.js';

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
  if (error instanceof UserError) {
    // The app's "this phone" words, as the web says them.
    if (error.key === 'watermark_no_font') return tWeb('watermark_no_font');
    return t(error.key, ...(error.args ?? []));
  }
  return t(fallback);
}

/** Renders the reader. */
export async function mount(ctx) {
  preloadPdfJs();
  await Promise.all([
    // Edit PDF's strings are Annotate's, and Save PDF's.
    loadStrings('reader', 'redact', 'office', 'edit'),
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
  // Annotate: made the first time it opens for the PDF showing, kept while that PDF shows.
  let annotate = null;
  let annotating = false;
  let annotatePage = 0;
  // ?annotate=1: the file opens in Annotate (once).
  let annotateOnOpen = ctx.params?.annotate === '1';
  let processing = false;    // Save PDF making its PDF
  let saveRun = null;
  let saveDialog = null;
  let readSaveBtn = null;    // Save PDF on the reading screen's action bar
  const screen = h('div', { class: 'reader-screen' });
  ctx.root.append(screen);

  const leave = () => {
    if (!gone) ctx.back();
  };

  const closeAnnotate = () => {
    annotate?.destroy();
    annotate = null;
    annotating = false;
  };

  const closeView = () => {
    closeAnnotate();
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
      const [engine, progress, pictures] = await Promise.all([
        import('../../engine/office/index.js'),
        import('../office/progress.js'),
        import('../office/pictures.js'),
      ]);
      out = await engine.convertOffice(kind, item, pictures.documentPictures(), {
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
      // Read as the menu opens: while what was added can be saved, Share, Print and Open with
      // another app would give the file without it, and Save PDF stands for Save as PDF.
      actions: {
        back: () => leave(),
        // A PDF opened as it is, not one made of a document: that one is shared and printed from
        // the result Save as PDF leads to.
        get share() { return plain && !canSave() && canShareFiles([file]) ? () => handOver(file) : null; },
        get print() { return plain && !canSave() && canPrint() ? () => printIt(item) : null; },
        tools: () => openTools(),
        get openElsewhere() { return plain && !canSave() ? () => openFile(file) : null; },
        get saveAsPdf() { return documentName && !canSave() ? () => saveAsPdf() : null; },
        annotate: () => startAnnotating(),
      },
    });
    screen.replaceChildren(view.el);
    focusTitle();
    if (annotateOnOpen) {
      annotateOnOpen = false;
      startAnnotating();
    }
  };

  // ---- Annotate ----

  /** Something was added that Save PDF would put in a new PDF. */
  const canSave = () => !!annotate?.panel?.hasAdditions();

  /** Save PDF, on both action bars, once something is added; on while nothing else is under way. */
  const refreshSave = () => {
    const shown = canSave();
    const enabled = shown && !processing && !annotate.panel.busy;
    annotate?.setSave({ shown, enabled });
    if (shown) {
      readSaveBtn ??= button({ label: t('pdf_edit_action'), onClick: () => save() });
      readSaveBtn.disabled = !enabled;
    }
    view?.setSave(shown ? readSaveBtn : null);
  };

  /** Annotate on the page showing: the selection let go, Find text closed (its step passed over later). */
  const startAnnotating = () => {
    if (!view || !kept || annotating || gone || processing || result) return;
    annotatePage = view.state().page;
    view.letGoSelection();
    if (view.finding()) view.closeFind({ fromHistory: true });
    if (!annotate) {
      const made = createAnnotate({
        item: kept.item,
        page: annotatePage,
        onBack: () => backToReading(),
        onSave: () => save(),
        onChange: () => refreshSave(),
        // A text laid out or a picture decoded: drawn on the pages too.
        onDrawn: () => { if (!annotating) view?.redrawInk(); },
        onFailed: (e) => {
          if (e instanceof CancelledError) return;
          snackbar(e instanceof UserError ? problemText(e, 'pdf_import_failed') : t('web_tool_load_failed', t('reader_annotate')));
          if (annotate === made) {
            if (annotating) backToReading();
            closeAnnotate();
            view?.setInk(null);
          }
        },
      });
      annotate = made;
      view.setInk((g, page, highlighters) => annotate?.panel?.paint(g, page, highlighters) ?? false);
    } else {
      annotate.panel?.setPage(annotatePage);
    }
    annotating = true;
    detachEmpty?.();
    screen.replaceChildren(annotate.el);
    window.scrollTo(0, 0);
    annotate.shown();
    focusTitle();
    ctx.pushStep?.('annotate');
    refreshSave();
  };

  /** Back to reading: the page Annotate showed, with what was added drawn on it. */
  const backToReading = ({ fromHistory = false } = {}) => {
    if (!annotating) return;
    annotating = false;
    annotatePage = annotate?.panel?.page ?? annotatePage;
    if (view && !result) {
      screen.replaceChildren(view.el);
      view.reattached();
      view.goToPage(annotatePage + 1);
      view.redrawInk();
      view.annotateButton?.focus({ preventScroll: true });
    }
    refreshSave();
    if (!fromHistory) ctx.popStep?.();
  };

  /** Save PDF: a new PDF with what was added, named as File name says; then the result. */
  const save = async () => {
    const a = annotate;
    const panel = a?.panel;
    if (!panel || !panel.hasAdditions() || panel.busy || processing || result || gone) return;
    // Once Save is tapped, nothing more goes on the pages: the PDF is made from them as they were.
    processing = true;
    panel.setLocked(true);
    refreshSave();
    const controller = new AbortController();
    saveRun = controller;
    const progress = progressDialog({ title: t('pdf_working'), onCancel: () => controller.abort() });
    saveDialog = progress;
    let out = null;
    let failure = null;
    try {
      out = await panel.save({
        name: a.fileName,
        signal: controller.signal,
        onProgress: (done, total) => progress.update(total > 0 ? done / total : null),
      });
    } catch (e) {
      if (!(e instanceof CancelledError) && !controller.signal.aborted) failure = e;
    } finally {
      await progress.close();
      processing = false;
      if (!gone && annotate === a) panel.setLocked(false);
      if (saveRun === controller) {
        saveRun = null;
        saveDialog = null;
      }
    }
    // Said once the progress dialog has gone: while it is open, a screen reader hears nothing outside it.
    if (failure && !gone) snackbar(problemText(failure, 'pdf_process_failed'));
    if (gone || !out || annotate !== a) {
      if (!gone) refreshSave();
      return;
    }
    if (view?.finding()) view.closeFind({ fromHistory: true });
    view?.letGoSelection();
    result = showResult(ctx.root, {
      files: [out],
      zipName: baseName(out.name),
      passwordRemoved: !!kept?.password,
      onBack: () => backFromResult(),
      onStartOver: () => startOver(),
    });
    ctx.pushStep?.('result');
    stepPushed = true;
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
  const openTools = async () => {
    if (!kept) return;
    // What was added would be left behind: asked first, as leaving is.
    if (canSave() && !(await alertDialog({ title: t('tool_discard_title'), confirm: t('discard'), dismiss: t('keep'), destructive: true }))) return;
    if (gone || !kept) return;
    closeAnnotate();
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
      onBack: () => backFromResult(),
      onStartOver: () => startOver(),
    });
    ctx.pushStep?.('result');
    stepPushed = true;
  };

  /** Start over on a result: the PDF is put away, what was added with it, and the reader with it. */
  const startOver = () => {
    leaveResult();
    closeAnnotate();
    kept = null;
    stepPushed = false;
    leave();
  };

  const leaveResult = () => {
    if (!result) return false;
    result.destroy();
    result = null;
    ctx.root.replaceChildren(screen);
    if (annotating) annotate?.shown();
    else view?.reattached();
    refreshSave();
    return true;
  };

  /** Back to editing on a result: where Save PDF or Save as PDF was tapped. */
  const backFromResult = () => {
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
      saveRun?.abort();
      // Its progress dialog goes with the screen at once, not once the work notices.
      saveDialog?.close();
      detachEmpty?.();
      result?.destroy();
      result = null;
      closeView();
    },
    // A result not saved, the PDF being made, or what was added not saved yet.
    hasUnsavedWork: () => processing || (result ? !result.isSaved() : canSave()),
    onStep(step) {
      if (step !== 'result' && result) {
        stepPushed = false;
        if (leaveResult()) focusTitle();
      }
      if (step == null) {
        if (view?.finding()) view.closeFind({ fromHistory: true });
        if (annotating) backToReading({ fromHistory: true });
      } else if (step === 'find') {
        if (annotating) backToReading({ fromHistory: true });
        // A search that has gone (Forward to it, or one closed by Annotate or a result): back over it.
        if (!view?.finding()) ctx.popStep?.();
      } else if (step === 'annotate' && !annotating) {
        ctx.popStep?.();
      } else if (step === 'result' && !result) {
        ctx.popStep?.();
      }
    },
    /** For tests: Annotate's panel's state (the edit tests' inspect()), or an empty one. */
    inspect() {
      return annotate?.panel?.inspect() ?? {
        page: 0, size: { width: 595, height: 842 }, mode: 'select', zoom: 1, keptPages: 0, selected: null,
        canUndo: false, canRedo: false, style: null, items: [],
      };
    },
    /** For tests: whether Annotate shows. */
    annotating: () => annotating,
  };
}

/** The file the reader keeps, for tests: { name, documentName, page, zoom } or null. */
export function keptFile() {
  return kept ? { name: kept.item.name, documentName: kept.documentName, page: kept.page, zoom: kept.zoom } : null;
}
