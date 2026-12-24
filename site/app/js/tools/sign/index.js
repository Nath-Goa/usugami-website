// Sign PDF (PdfToolScreen.kt with SignOptions.kt and SignaturePad.kt): choose a PDF, draw a
// signature, pick the page, drag the signature into place on a preview of it and choose its size,
// then Sign PDF. The signature stays for the whole visit, so another PDF can be signed without
// drawing it again; core/kept-signature.js holds it, and stores it in this browser only while
// "Keep my signature in this browser" is on. The form is the tool host's (docs/api/organize-ui-a.md, "The one-PDF host"): the dashed blank sheet, the PDF's
// file sheet, the tool's blocks 16 px apart, the File name field last, the action bar.
import { h, ensureCss } from '../../core/dom.js';
import { t, tp, loadStrings, formatSize } from '../../core/i18n.js';
import {
  topBar, button, bottomBar, emptyState, fileCard, textField, snackbar, progressDialog, dropZone, linearProgress,
  sheet, note, sectionHeading, switchRow,
} from '../../core/ui.js';
import {
  signatureInUse, setSignatureInUse, keepsSignature, setKeepSignature, openStoredSignature, onStoredSignatureChange,
} from '../../core/kept-signature.js';
import { icon } from '../../core/icons.js';
import { pickFiles } from '../../core/files.js';
import { openPdf, preloadPdfJs } from '../../core/pdfdoc.js';
import { showResult } from '../../core/output.js';
import { baseName, withSuffix } from '../../core/names.js';
import { UserError, CancelledError } from '../../core/errors.js';
import { openSignaturePad, closeSignaturePad } from './pad.js';
import { Signature } from '../../engine/signature.js';
import { pageStrip, signaturePlacer, signatureSvg } from './placer.js';
// The host's sections that open and close (the file adding bar, the page and the place).
import { collapsible } from '../split/frame.js';

/** The engine that signs (with pdf-lib), loaded on its own: only Sign PDF needs it. */
let engine = null;
/** Loads the signing engine (once; again after a failure). */
function loadEngine() {
  engine ??= import('../../engine/sign.js').catch((e) => {
    engine = null;
    throw e;
  });
  return engine;
}

/**
 * Turns a control off for a moment without `disabled`, which would throw the keyboard focus out of
 * it; its click handler checks for itself.
 */
function setOff(el, off) {
  if (off) el.setAttribute('aria-disabled', 'true');
  else el.removeAttribute('aria-disabled');
}

/** The signature in use (a Signature), or null. */
const currentSignature = () => Signature.from(signatureInUse());

/** The signature in use, as { strokes, ink } (for tests), or null. */
export function keptSignature() {
  return currentSignature()?.toJSON() ?? null;
}

/** Renders Sign PDF into ctx.root. */
export async function mount(ctx) {
  // pdf.js (about 460 kB) loads while a PDF is being chosen; pdfdoc.js imports it only on demand.
  preloadPdfJs();
  await Promise.all([
    loadStrings('sign'),
    ensureCss(new URL('../split/frame.css', import.meta.url)),
    ensureCss(new URL('./sign.css', import.meta.url)),
  ]);

  const state = {
    src: null,
    // A signature usually goes at the end, so the last page is chosen first.
    page: 0,
    // null: not moved yet, so it sits where it starts out on whichever page is chosen.
    placement: null,
    fileName: '',
    opening: false,
    processing: false,
    view: 'edit',
    result: null,
    lastOutput: null,
  };
  let unmounted = false;
  /** Aborted when the screen goes: a password dialog still open closes with it. */
  const life = new AbortController();
  // The screen's frame (top bar, form, action bar), made again after the result has been shown.
  let framed = false;
  let page = null;
  let body = null;
  let loading = null;
  let runBtn = null;
  let detachDrop = null;
  let empty = null;
  /** The signing under way and its progress dialog, both stopped when the screen goes. */
  let running = null;
  let runningDialog = null;
  let strip = null;
  let placer = null;
  let parts = null;
  // A kept signature is there as soon as the screen is.
  openStoredSignature();

  const ready = () => !!state.src && !!signatureInUse() && !state.opening && !state.processing;
  const updateButton = () => { if (runBtn) runBtn.disabled = !ready(); };

  /** What a PDF being opened changes: the bar over the form, Choose PDF at half strength, the button. */
  function syncBusy() {
    loading?.setShown(state.opening);
    page?.toggleAttribute('aria-busy', state.opening);
    // Off but kept in the focus order (`disabled` would throw the focus out, and a cancelled
    // password dialog would then have nowhere to give it back).
    if (empty) setOff(empty, state.opening);
    updateButton();
  }

  function dropEditor() {
    detachDrop?.();
    detachDrop = null;
    // The empty card's drop zone goes with it (the kit keeps paste targets until told).
    empty?.detachDrop?.();
    empty = null;
    strip?.destroy();
    strip = null;
    placer?.destroy();
    placer = null;
    parts = null;
  }

  // ---- Opening, removing and starting over

  async function openItem(item) {
    if (!item || state.opening) return;
    state.opening = true;
    syncBusy();
    let src = null;
    try {
      src = await openPdf(item, { password: item.password, signal: life.signal });
    } catch (e) {
      // One PDF picked is told about without its name, as the app's addPdfs.
      if (!(e instanceof CancelledError) && !unmounted) snackbar(e instanceof UserError ? t(e.key, ...(e.args ?? [])) : t('pdf_import_failed'));
    }
    state.opening = false;
    if (unmounted) {
      src?.close();
      return;
    }
    if (src) {
      state.src?.close();
      state.src = src;
      state.page = Math.max(0, src.pageCount - 1);
      state.placement = null;
      state.fileName = withSuffix(baseName(src.name), '_signed', 'Usugami');
      render();
    } else {
      syncBusy();
    }
    // The card picked from has gone: the focus goes on to the signature, what comes next. Nothing
    // opened (the password dialog cancelled, say): it stays on Choose PDF.
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      if (src) parts?.signatureCard.focus({ preventScroll: true });
      else empty?.focus({ preventScroll: true });
    }
  }

  async function pick() {
    if (state.opening) return;
    const items = await pickFiles({ accept: 'pdf', multiple: false });
    if (items.length) openItem(items[0]);
  }

  function removePdf() {
    state.src?.close();
    state.src = null;
    state.placement = null;
    render();
    focusHeading();
  }

  function focusHeading() {
    const title = ctx.root.querySelector('h1');
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }

  // ---- The signature

  async function drawSignature() {
    const signature = await openSignaturePad({ initial: currentSignature() });
    if (unmounted) return;
    if (!signature || signature.isEmpty) {
      // Closed because the signature was deleted in another tab: the card it opened from has gone.
      if (document.activeElement === document.body) parts?.signatureCard.focus({ preventScroll: true });
      return;
    }
    const kept = setSignatureInUse(signature, { confirmed: true });
    if (!kept) snackbar(t('web_sign_keep_failed'));
    updateSignatureParts({ animate: true });
    updateButton();
    parts?.signatureCard.focus({ preventScroll: true });
  }

  /**
   * The signature's sheet, one button: "Draw your signature" in a row of its own, or, once there is
   * a signature, the signature itself on a white panel and a pencil ("Change signature").
   */
  function signatureCard() {
    const signature = currentSignature();
    if (!signature) {
      return sheet({
        onClick: drawSignature,
        cls: 'sign-card sign-card--draw',
        content: h('span', { class: 'sign-card-row' },
          h('span', { class: 'sign-card-icon', 'aria-hidden': 'true' }, icon('draw', { size: 24 })),
          h('span', { class: 'sign-card-label' }, t('sign_draw'))),
      });
    }
    // On real paper, like the pad, so black ink shows in the dark theme too.
    const card = sheet({
      onClick: drawSignature,
      cls: 'sign-card sign-card--change',
      content: h('span', { class: 'sign-card-row' },
        h('span', { class: 'sign-card-ink ui-paper' }, signatureSvg(signature, { fit: 'meet', cls: 'sign-card-svg' })),
        h('span', { class: 'sign-card-edit', 'aria-hidden': 'true' }, icon('edit', { size: 24 }))),
    });
    card.setAttribute('aria-label', t('sign_change'));
    return card;
  }

  /**
   * The signature's sheet, and choosing the page and the place once there is a signature to place:
   * that section opens under the note (`animate`: as a section, on the ui spring, when the signature
   * has just been drawn; not when the screen is drawn again).
   */
  function updateSignatureParts({ animate = false } = {}) {
    if (!parts) return;
    const card = signatureCard();
    parts.signatureCard.replaceWith(card);
    parts.signatureCard = card;
    const src = state.src;
    const signature = currentSignature();
    const has = !!signature;
    if (!has && placer) {
      // Deleted in another tab: no picture of it stays on the page.
      strip?.destroy();
      strip = null;
      placer.destroy();
      placer = null;
      parts.stack.replaceChildren();
    } else if (has && !placer) {
      const items = [];
      if (src.pageCount > 1) {
        strip = pageStrip({
          src, selected: state.page, label: t('sign_page'),
          onSelect: (i) => {
            state.page = i;
            placer?.setPage(i);
          },
        });
        const heading = sectionHeading(t('sign_page'));
        heading.classList.add('sign-title');
        items.push(h('div', { class: 'sign-pages' }, heading, strip));
      }
      placer = signaturePlacer({
        src, signature, page: state.page, placement: state.placement,
        onPlacement: (p) => { state.placement = p; },
      });
      items.push(placer.el, placer.controls);
      parts.stack.replaceChildren(...items);
    } else if (placer) {
      placer.setSignature(signature);
    }
    parts.placement.setShown(has, { animate });
    parts.shown = signatureInUse();
  }

  // ---- Screens

  /** The top bar, the form and the action bar, made when the screen shows and again after a result. */
  function buildFrame() {
    const bar = topBar({ title: t('tool_sign'), onBack: () => ctx.back() });
    // The bar that shows while a PDF is being added, over the rest of the form.
    loading = collapsible(linearProgress({ value: null, label: t('web_opening_pdf') }), { shown: state.opening, cls: 'sign-loading' });
    body = h('div', { class: 'sign-body' });
    // The screen's main landmark, which the skip link goes to.
    page = h('main', { class: 'page sign-page', 'data-main': '' }, loading, body);
    runBtn = button({ label: t('pdf_sign_action'), onClick: run, cls: 'sign-run' });
    ctx.root.replaceChildren(bar, page, bottomBar(runBtn));
    framed = true;
    page.toggleAttribute('aria-busy', state.opening);
  }

  function render() {
    // Choose PDF made again keeps the focus it had.
    const hadEmpty = !!empty && empty.contains(document.activeElement);
    dropEditor();
    state.view = 'edit';
    if (!framed) buildFrame();
    updateButton();
    if (!state.src) {
      empty = emptyState({
        icon: 'add', title: t('pick_pdf'), onClick: () => { if (!state.opening) pick(); },
        onFiles: (items) => openItem(items[0]), accept: 'pdf', multiple: false,
      });
      setOff(empty, state.opening);
      body.replaceChildren(empty);
      if (hadEmpty) empty.focus({ preventScroll: true });
      return;
    }
    const src = state.src;
    // The file sheet: the first page as real paper, its other pages fanned under it.
    const pdfCard = fileCard({
      name: src.name,
      detail: t('result_details', tp('page_count', src.pageCount), formatSize(src.size)),
      thumbnail: src.thumbnail(0, 44, { maxCssHeight: 58 }).catch(() => null),
      pages: src.pageCount,
      onRemove: removePdf,
    });
    pdfCard.classList.add('sign-file');
    const nameField = textField({
      label: t('file_name'), value: state.fileName, suffix: '.pdf', autocomplete: 'off', spellcheck: false,
      onInput: (v) => { state.fileName = v; },
    });
    nameField.classList.add('sign-name');
    const signatureCardEl = signatureCard();
    // Once there is a signature, the page and the place are 16 px under the note, in a section of
    // their own that opens (the app's AnimatedVisibility).
    const stack = h('div', { class: 'sign-placement-inner' });
    const placement = collapsible(stack, { shown: !!signatureInUse(), cls: 'sign-placement' });
    const heading = sectionHeading(t('sign_signature'));
    heading.classList.add('sign-title');
    const noteEl = note(t('sign_note'));
    noteEl.classList.add('sign-note');
    const keepRow = switchRow({
      label: t('web_sign_keep'),
      detail: t('web_sign_keep_detail'),
      checked: keepsSignature(),
      onChange: (on) => { if (!setKeepSignature(on)) snackbar(t('web_sign_keep_failed')); },
    });
    const keepSheet = sheet({ cls: 'sign-keep', content: keepRow });
    const signatureSection = h('section', { class: 'sign-signature' }, heading, signatureCardEl, noteEl, keepSheet, placement);
    body.replaceChildren(pdfCard, signatureSection, nameField);
    parts = { signatureCard: signatureCardEl, placement, stack, keepRow, shown: signatureInUse() };
    updateSignatureParts();
    // On a computer, another PDF dropped (or pasted) here takes this one's place.
    detachDrop = dropZone(page, { accept: 'pdf', multiple: false, onFiles: (items) => openItem(items[0]) });
    syncBusy();
  }

  async function run() {
    if (!ready()) return;
    const src = state.src;
    state.processing = true;
    updateButton();
    const controller = new AbortController();
    running = controller;
    const dialog = progressDialog({ title: t('pdf_working'), onCancel: () => controller.abort() });
    runningDialog = dialog;
    let out = null;
    let failure = null;
    try {
      // Offline before the engine was ever fetched: said as the router says a tool that can't load.
      const { signPdf } = await loadEngine().catch(() => { throw new UserError('web_tool_load_failed', t('tool_sign')); });
      out = await signPdf(
        { name: src.name, bytes: src.bytes, password: src.password },
        { signature: currentSignature(), page: state.page, placement: state.placement, name: state.fileName },
        { signal: controller.signal },
      );
    } catch (e) {
      if (!(e instanceof CancelledError) && !controller.signal.aborted) failure = e;
    } finally {
      await dialog.close();
      state.processing = false;
      if (running === controller) {
        running = null;
        runningDialog = null;
      }
    }
    if (unmounted) return;
    // Said once the progress dialog has gone: while it is open, a screen reader hears nothing outside it.
    if (failure) snackbar(failure instanceof UserError ? t(failure.key, ...(failure.args ?? [])) : t('pdf_process_failed'));
    if (out) {
      showResultView(out);
      ctx.pushStep?.('result');
    } else {
      updateButton();
    }
  }

  function showResultView(out) {
    dropEditor();
    // The result takes the screen's place: the frame is built again when editing comes back.
    framed = false;
    page = null;
    body = null;
    loading = null;
    runBtn = null;
    state.view = 'result';
    state.lastOutput = out;
    state.result = showResult(ctx.root, {
      files: [out],
      passwordRemoved: !!state.src?.password,
      onBack: () => {
        backToEditing();
        ctx.popStep?.();
      },
      onStartOver: () => {
        startOver();
        ctx.popStep?.();
      },
    });
  }

  function putAwayResult() {
    state.result?.destroy();
    state.result = null;
  }

  function backToEditing() {
    if (state.view !== 'result') return;
    putAwayResult();
    render();
    focusHeading();
  }

  function startOver() {
    putAwayResult();
    state.lastOutput = null;
    state.src?.close();
    state.src = null;
    state.placement = null;
    render();
    focusHeading();
  }

  // Another tab turned the switch on or off, or deleted the signature.
  const stopWatching = onStoredSignatureChange(() => {
    if (!parts) return;
    parts.keepRow.setChecked(keepsSignature());
    if (parts.shown === signatureInUse()) return;
    // A pad opened from a signature since deleted would bring it back with Done.
    if (parts.shown && !signatureInUse()) closeSignaturePad();
    const focused = parts.signatureCard.contains(document.activeElement)
      || parts.placement.contains(document.activeElement);
    updateSignatureParts();
    updateButton();
    if (focused) parts.signatureCard.focus({ preventScroll: true });
  });

  render();
  // A reload on the result step: the result is gone, so its history step goes too.
  if (ctx.step) ctx.popStep?.();
  if (ctx.files?.length) openItem(ctx.files[0]);
  // The signing engine loads while the screen is used, so Sign PDF doesn't wait for it.
  setTimeout(() => { if (!unmounted) loadEngine().catch(() => {}); }, 0);

  return {
    unmount() {
      unmounted = true;
      stopWatching();
      life.abort();
      // A signing under way stops, and its progress dialog goes with the screen at once rather than
      // once the work notices (the next screen would be covered meanwhile).
      running?.abort();
      runningDialog?.close();
      closeSignaturePad();
      dropEditor();
      putAwayResult();
      state.src?.close();
      state.src = null;
    },
    hasUnsavedWork() {
      return state.processing || (state.view === 'result' && !!state.result && !state.result.isSaved());
    },
    onStep(step) {
      if (step == null) backToEditing();
      else if (step === 'result' && state.view === 'edit' && state.lastOutput && state.src) showResultView(state.lastOutput);
    },
  };
}

