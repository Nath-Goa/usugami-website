// Redact PDF's screen: the app's RedactOptions.kt and the redact parts of PdfToolScreen.kt and
// PdfToolsViewModel.kt. Choose a PDF; type a word or phrase in Find text to box it on every page,
// or drag on a page to draw a box over what to hide; tap a box to move, resize or delete it (also
// with buttons, or the keyboard), or add one with Add box; under Hide more, two switches: Black out
// the whole line (each box saved from edge to edge of its page, along the lines it lies on) and
// Save every page as a picture;
// then Redact PDF makes the new PDF, in which the pages with boxes are pictures with the boxes
// solid black (engine/redact.js).
//
// The boxes, the page showing, the chosen box and the two switches are kept here as the app's view
// model keeps them, and every button acts on them as they are when it is pressed, not as the
// screen last showed them: two quick presses of Delete box delete one box, two of Move right move
// it twice, and Redact PDF reads the switches as they are then. The boxes stay as drawn: Black out
// the whole line stretches them only as they are drawn and handed to the engine (engine saved and
// wholeLines), from the lines of their pages, read once a page while the switch is on and only for
// the pages with boxes (the app's redactLines); Find text and Redact PDF wait, their buttons off and
// Find text's bar showing, while those of a page with a box are being read. Like
// the boxes, the switches and the lines read belong to the PDF: off again, and forgotten, whenever
// Redact PDF starts for another PDF (another PDF chosen, the PDF removed, Start over, the tool
// left), kept for the same one (back from the result).
//
// A result whose PDF kept a font that still tells something of the redacted pages carries a warning
// that stays with it, with a button that redoes the same redaction with every page a picture, and
// then has the first result forgotten (lastRun, redo).
import { h, clear, ensureCss, announce } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { t, tp, loadStrings, formatSize } from '../../core/i18n.js';
import {
  topBar, button, iconButton, textField, fileCard, emptyState, bottomBar, progressDialog,
  snackbar, alertDialog, linearProgress, uid, note, sectionHeading, sheet, divider, switchRow,
} from '../../core/ui.js';
import { pickFiles } from '../../core/files.js';
import { openPdf } from '../../core/pdfdoc.js';
import { showResult } from '../../core/output.js';
import { UserError, CancelledError } from '../../core/errors.js';
import { createEditor } from './editor.js';
import { fold } from './fold.js';
import { pageStrip, stripStyles } from './strip.js';

/** Renders Redact PDF into ctx.root. See docs/api/redact-ui.md. */
export async function mount(ctx) {
  // The engine (pdf-lib and the rest) loads while a PDF is being chosen.
  const engineLoad = import('../../engine/redact.js');
  engineLoad.catch(() => {});
  // The page strip's styles are a file of their own (Page layout imports the strip alone): fetched
  // here too, so a tool opened once opens styled offline, with or without a PDF of several pages.
  await Promise.all([loadStrings('redact'), ensureCss(new URL('./redact.css', import.meta.url)), stripStyles()]);

  /** What the app's view model keeps for Redact PDF, and the screen's own state. */
  const s = {
    source: null,
    boxes: [],
    page: 0,
    selected: -1,
    // What Find text looked for in this PDF, as typed: form fields holding it go too.
    searched: [],
    // The pages Find text couldn't read all of, kept for the PDF: the user must look at them.
    unread: [],
    // Hide more (the app's redactWholeLines and redactEveryPage): off to begin with, for each PDF.
    wholeLines: false,
    everyPage: false,
    // The lines of text of the pages with boxes, read while Black out the whole line is on (the
    // app's redactLines): page → the engine's PageLines. They go with the PDF.
    lines: new Map(),
    query: '',
    fileName: '',
    opening: false,
    finding: false,
    processing: false,
    result: null,
  };
  let E = null;
  let unmounted = false;
  /** Aborted when the screen goes: a password dialog still open closes with it. */
  const life = new AbortController();
  let openToken = 0;
  let findController = null;
  let runController = null;
  /** Reading the lines of the pages with boxes (readLines): { controller }, or null. */
  let linesJob = null;
  /** How many pages' lines have been read for this PDF (for tests: each page is read once). */
  let linesRead = 0;
  /** The boxes Redact PDF last handed to the engine (for tests: what was saved, against the preview). */
  let lastSaved = null;
  let resultEl = null;
  /**
   * What the result showing was made from ({ boxes, searched, name, everyPage }, the boxes as
   * saved), for the redo: in memory alone, and gone with the result. The PDF itself is s.source.
   */
  let lastRun = null;
  let showing = 'editor';
  let editorScroll = 0;
  /** The parts of the screen for the PDF chosen (built by buildLoaded). */
  let ui = null;
  /** "Choose PDF", while there is no PDF. */
  let empty = null;

  // ---- The screen's frame: top bar, page, bottom bar ----

  const makeBar = () => topBar({ title: t('tool_redact'), onBack: () => ctx.back() });
  let bar = makeBar();
  // The screen's main landmark, where Skip to content goes.
  const page = h('main', { class: 'page redact-page', 'data-main': '' });
  const opening = linearProgress({ value: null, label: t('pdf_working') });
  opening.classList.add('redact-opening');
  // The bar that shows first while a PDF is added enters and leaves as a section, with the 16 px
  // under it that it carries (brief: the host's form).
  const openingFold = fold(opening, { cls: 'redact-opening-fold' });
  const runButton = button({ label: t('pdf_redact_action'), onClick: () => run(), disabled: true });
  const bottom = bottomBar(runButton);
  ctx.root.classList.add('redact-screen');
  ctx.root.append(bar, page, bottom);

  // Messages show above the bottom bar, as the app's snackbar host sits above its button: the
  // kit's snackbar lifts itself over a bottom bar showing (and not over the result screen).

  // ---- The app's view model, for Redact PDF ----

  const inRange = (b) => s.source && b.page >= 0 && b.page < s.source.pageCount;

  function showPage(index) {
    if (!s.source) return;
    const next = Math.max(0, Math.min(s.source.pageCount - 1, index));
    if (next === s.page) return;
    s.page = next;
    s.selected = -1;
    changed({ page: true });
  }

  function selectBox(index) {
    s.selected = index >= 0 && index < s.boxes.length ? index : -1;
    changed();
  }

  /** Adds `box` and chooses it; says so instead when there are as many boxes as Usugami keeps. */
  function addBox(box) {
    if (s.boxes.length >= E.MAX_BOXES) {
      snackbar(t('redact_too_many', E.MAX_BOXES));
      return false;
    }
    s.boxes = [...s.boxes, E.clamp(box)];
    s.selected = s.boxes.length - 1;
    changed();
    return true;
  }

  /**
   * Puts `box` in the place of box `was`, at `index` when the change began, wherever it is now.
   * Once `was` itself has gone (deleted, or changed by something else meanwhile), nothing changes.
   */
  function changeBox(index, was, box) {
    const at = E.findBox(s.boxes, index, was);
    if (at < 0) return;
    const next = s.boxes.slice();
    next[at] = E.clamp(box);
    s.boxes = next;
    changed();
  }

  /** Changes the chosen box by `step` from where it is now: a second quick press goes on from the first. */
  function stepChosen(step) {
    const index = s.selected;
    const box = s.boxes[index];
    if (!box) return;
    changeBox(index, box, step(box));
  }

  /** Deletes the chosen box. Pressed again at once, it finds none chosen. */
  function deleteChosen() {
    const index = s.selected;
    if (index < 0 || index >= s.boxes.length) return false;
    s.boxes = s.boxes.filter((_, i) => i !== index);
    s.selected = -1;
    changed();
    return true;
  }

  function clearBoxes() {
    s.boxes = [];
    s.searched = [];
    s.selected = -1;
    changed();
  }

  /** Black out the whole line: the preview's dark goes along the lines at once. */
  function setWholeLines(on) {
    s.wholeLines = !!on;
    ui?.wholeRow.setChecked(s.wholeLines);
    changed();
  }

  function setEveryPage(on) {
    s.everyPage = !!on;
    ui?.everyRow.setChecked(s.everyPage);
  }

  // ---- Choosing and putting away the PDF ----

  async function pick() {
    if (s.opening || s.processing) return;
    const items = await pickFiles({ accept: 'pdf' });
    if (items[0]) open(items[0]);
  }

  async function open(item) {
    if (s.opening || s.processing || unmounted) return;
    const token = ++openToken;
    s.opening = true;
    renderBody();
    let source = null;
    try {
      try {
        E = await engineLoad;
      } catch {
        snackbar(t('web_tool_load_failed', t('tool_redact')));
        return;
      }
      source = await openPdf(item, { ...(item.password != null ? { password: item.password } : {}), signal: life.signal });
      if (!source) return;
      if (token !== openToken || unmounted) {
        source.close();
        return;
      }
      await setSource(source);
    } catch (e) {
      source?.close();
      if (token !== openToken || unmounted || e instanceof CancelledError) return;
      snackbar(e instanceof UserError ? t(e.key, ...e.args) : t('pdf_import_failed'));
    } finally {
      if (token === openToken && !unmounted) {
        s.opening = false;
        renderBody();
      }
    }
  }

  async function setSource(source) {
    const pdf = await source.pdfjs();
    s.source = source;
    s.boxes = [];
    s.searched = [];
    s.unread = [];
    s.page = 0;
    s.selected = -1;
    // The switches belong to the PDF they were set for, and the lines read to its pages (the app's
    // clearRedaction).
    s.wholeLines = false;
    s.everyPage = false;
    forgetLines();
    s.query = '';
    s.fileName = E.redactedName(source.name);
    buildLoaded(pdf);
    // Choose PDF, pressed to get here, has gone: the focus goes to the PDF's card in its place.
    focusIfLost(ui?.card);
  }

  /** Focuses `target` when the focus has nowhere to be (it was on something that went). */
  function focusIfLost(target) {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected || !ctx.root.contains(active)) target?.focus?.({ preventScroll: true });
  }

  /** Redact PDF starts again: its boxes, and its switches, belong to the PDF they were drawn on or set for. */
  function startOver() {
    openToken++;
    findController?.abort();
    findController = null;
    runController?.abort();
    s.finding = false;
    s.opening = false;
    putAwayResult();
    destroyLoaded();
    s.source?.close();
    s.source = null;
    s.boxes = [];
    s.searched = [];
    s.unread = [];
    s.page = 0;
    s.selected = -1;
    s.wholeLines = false;
    s.everyPage = false;
    forgetLines();
    s.query = '';
    s.fileName = '';
    renderBody();
    showEditor();
  }

  async function removePdf() {
    if (s.processing) return;
    if (hasUnsavedWork()) {
      const discard = await alertDialog({ title: t('tool_discard_title'), confirm: t('discard'), dismiss: t('keep'), destructive: true });
      if (!discard || unmounted) return;
    }
    startOver();
    // The focus goes where the PDF was: to the button that chooses another.
    empty?.focus({ preventScroll: true });
  }

  // ---- Find text ----

  async function find() {
    const query = s.query;
    if (!s.source || !query.trim() || s.finding || s.processing || readingLines()) return;
    const source = s.source;
    // The keyboard goes away on a phone, so the page and the message under it show.
    if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) ui?.findField.input.blur();
    s.finding = true;
    ui?.findProgress.setValue(null);
    updateFind();
    updateRun();
    const controller = new AbortController();
    findController = controller;
    try {
      const found = await E.findText(source, query, {
        signal: controller.signal,
        onProgress: (done, total) => ui?.findProgress.setValue(total ? done / total : null),
      });
      if (controller.signal.aborted || s.source !== source || unmounted) return;
      // Whatever was found: the pages with text it couldn't read are named under the field.
      if (found.unread?.length) {
        s.unread = [...new Set([...s.unread, ...found.unread])].sort((a, b) => a - b);
        updateUnread();
      }
      const r = E.addFound(s.boxes, found);
      if (!found.length) {
        snackbar(t('redact_find_none'));
      } else if (r.tooMany) {
        snackbar(t('redact_find_too_many', E.MAX_BOXES));
      } else {
        s.boxes = r.boxes;
        if (!s.searched.includes(query)) s.searched = [...s.searched, query];
        // Shows a page with matches, unless the one showing has some.
        const moved = !r.pages.includes(s.page);
        if (moved) s.page = r.pages[0];
        s.selected = -1;
        changed({ page: moved });
        snackbar(tp('redact_found', r.matches, r.matches));
      }
    } catch (e) {
      if (controller.signal.aborted || e instanceof CancelledError || unmounted) return;
      snackbar(t('redact_find_failed'));
    } finally {
      // A search for another PDF may have started since this one was abandoned.
      if (findController === controller) {
        findController = null;
        s.finding = false;
        updateFind();
        updateRun();
      }
    }
  }

  /** Stops the search under way; the boxes stay as they were. */
  function stopFind() {
    if (!findController) return;
    findController.abort();
    findController = null;
    s.finding = false;
    updateFind();
    updateRun();
  }

  // ---- The lines of the pages with boxes (Black out the whole line) ----

  /** The pages with boxes whose lines are wanted and not read: none while Black out the whole line is off. */
  function wantedLines() {
    if (!E || !s.wholeLines || !s.source) return new Set();
    return E.unreadPages(s.boxes.filter(inRange), s.lines);
  }

  /**
   * Whether the lines of a page with a box are wanted and not read yet: Find text and Redact PDF
   * wait meanwhile, Find text showing its bar, so that what is saved is always what the preview
   * shows (the app's finding, which is true while its searching is or its lines are wanted).
   */
  function readingLines() {
    return wantedLines().size > 0;
  }

  /** Stops reading lines (nothing is wanted any more, or the PDF goes). */
  function stopLines() {
    linesJob?.controller.abort();
    linesJob = null;
  }

  /** The PDF goes: its lines with it, so another PDF starts with none read. */
  function forgetLines() {
    stopLines();
    s.lines = new Map();
    linesRead = 0;
  }

  /**
   * Reads the lines of the pages with boxes that want them (wantedLines), each page once for the
   * PDF, from the pdf.js document the preview draws (the view Find text reads, with its password),
   * the page showing first, one page at a time with the browser getting its turn between them
   * (engine readPageLines). Boxes added meanwhile are read after. A page whose lines can't be read
   * gets none (PageLines.PLAIN): its boxes go across, as they always did. It stops once nothing is
   * wanted any more (the switch turned off, the boxes gone); the pages read stay read.
   */
  function readLines() {
    const wanted = wantedLines();
    if (!wanted.size) {
      if (linesJob) stopLines();
      return;
    }
    if (linesJob) return;
    const source = s.source;
    const job = { controller: new AbortController() };
    linesJob = job;
    const { signal } = job.controller;
    (async () => {
      try {
        const pdf = await source.pdfjs();
        for (;;) {
          if (signal.aborted || s.source !== source) break;
          const pages = wantedLines();
          if (!pages.size) break;
          const next = pages.has(s.page) ? s.page : Math.min(...pages);
          const read = await E.readPageLines(pdf, [next], { signal });
          if (signal.aborted || s.source !== source) break;
          for (const [i, lines] of read) s.lines.set(i, lines);
          linesRead += read.size;
          if (!unmounted) {
            ui?.editor.update();
            updateFind();
            updateRun();
          }
        }
      } catch {
        // Cancelled, or the PDF closed: if it is still this PDF, its pages are taken as having no
        // lines to go by, so nothing waits for ever.
        if (!signal.aborted && s.source === source) for (const i of wantedLines()) s.lines.set(i, E.PageLines.PLAIN);
      } finally {
        if (linesJob === job) linesJob = null;
        if (!unmounted && s.source === source) {
          ui?.editor.update();
          updateFind();
          updateRun();
        }
      }
    })();
  }

  // ---- Redact PDF ----

  function run() {
    if (!s.source || s.finding || s.processing || s.opening) return;
    const drawn = s.boxes.filter(inRange);
    if (!drawn.length) return;
    // As the switches are now: each box along its whole lines, every page a picture.
    const wholeLines = s.wholeLines;
    // Never on a guess: the lines of every page with a box are known, those the preview drew from
    // (the button is off until then, as Find text is).
    if (wholeLines && E.unreadPages(drawn, s.lines).size) return;
    redact({ boxes: E.saved(drawn, wholeLines, s.lines), searched: [...s.searched], name: s.fileName, everyPage: s.everyPage });
  }

  /**
   * The warning's button: the redaction showing made again, with every page a picture, in its place
   * (the app's redoRedactAsPictures).
   */
  function redo() {
    if (s.processing || !s.source || !lastRun || !resultEl) return;
    redact({ ...lastRun, everyPage: true }, resultEl);
  }

  /**
   * Redacts the PDF as `request` says. `first` is the result screen a redo replaces: it stays as it
   * is until the new PDF is made (failed or cancelled, nothing changes), and is then forgotten
   * before the new one is shown.
   */
  async function redact(request, first = null) {
    const source = s.source;
    s.processing = true;
    updateRun();
    const controller = new AbortController();
    runController = controller;
    const dialog = progressDialog({ title: t('pdf_working'), onCancel: () => controller.abort() });
    // The warning's button is off while its redo runs, as the result's Save buttons are while saving.
    const redoButton = first?.querySelector('.ui-result-alert-action');
    if (redoButton) redoButton.disabled = true;
    let out = null;
    let failure = null;
    try {
      lastSaved = request.boxes;
      out = await E.redactPdf(source, request.boxes.map((box) => ({ pageIndex: box.page, box })), {
        signal: controller.signal,
        onProgress: (done, total) => dialog.update(total ? done / total : null),
        searched: request.searched,
        name: request.name,
        everyPage: request.everyPage,
      });
    } catch (e) {
      failure = e;
    } finally {
      // On again before the dialog goes, which gives it back the focus it had.
      if (redoButton) redoButton.disabled = false;
      // Gone before anything else shows: while it is up the rest of the screen is inert, so a
      // message wouldn't be heard and the result's heading couldn't take the focus.
      await dialog.close();
      if (runController === controller) runController = null;
      s.processing = false;
      if (!unmounted) updateRun();
    }
    if (failure && !(failure instanceof CancelledError) && !controller.signal.aborted && !unmounted) {
      snackbar(failure instanceof UserError ? t(failure.key, ...failure.args) : t('pdf_process_failed'));
    }
    // Back pressed during a redo put the first result away from under the dialog: the editor shows.
    if (first && !unmounted && resultEl !== first) focusIfLost(bar.querySelector('h1'));
    if (!out || unmounted || s.source !== source) return;
    if (first) {
      if (controller.signal.aborted || resultEl !== first) return;
      // The redo worked: the switch reads on back at the editor, as the app's does, so the next run
      // from these boxes doesn't make the weaker PDF again unasked.
      setEveryPage(true);
      // The first result goes for good before the new one is shown: its links, its entries on Recent
      // files and its bytes (WP9). forget() rejects only when an entry couldn't be taken off the
      // list; the new result shows all the same, with a warning that says so.
      await first.forget().catch(() => { out.firstLeft = true; });
      if (unmounted || s.source !== source || resultEl !== first) return;
      announce('');
    }
    lastRun = request;
    s.result = out;
    showResultScreen();
    // A redo takes the first result's history step, and doesn't say its notes again.
    if (first) return;
    ctx.pushStep('result');
    // The file's name held what Find text looked for, so the PDF is named Redacted_PDF: said in a
    // note under the result (showResultScreen), and read out once here, as the PDF first shows (not
    // when the same result shows again). The font-order warning is read out by the result itself.
    const notes = resultNotes(out);
    if (notes) announce(notes.join(' '));
  }

  /** What the result says under the PDF (the app's messages after Redact PDF), or null. */
  function resultNotes(out) {
    const notes = [];
    if (out.nameChanged) notes.push(t('redact_name_changed', E.REDACTED_NAME));
    return notes.length ? notes : null;
  }

  /**
   * The warning a result carries while it shows, or undefined: the result it replaced is still on
   * Recent files (no button), or a font of its PDF still tells
   * something of the redacted pages. Its button redoes the redaction, offered when the run didn't
   * already make every page a picture and the PDF is still here.
   */
  function resultWarning(out) {
    if (out.firstLeft) return { text: t('web_redact_redo_left') };
    if (!(out.fontsTelling > 0)) return undefined;
    const canRedo = !!s.source && !!lastRun && !lastRun.everyPage;
    return { text: t('redact_font_order'), ...(canRedo ? { action: t('redact_redo_pictures'), onAction: redo } : {}) };
  }

  // ---- The result screen, a step of this screen ----

  function showResultScreen() {
    if (!s.result) return;
    if (showing === 'editor') editorScroll = window.scrollY;
    showing = 'result';
    resultEl?.destroy();
    resultEl = showResult(ctx.root, {
      files: [s.result],
      passwordRemoved: !!s.source?.password,
      // The app says these in messages; here notes of the result's own, under the PDF and above
      // its buttons, to read at leisure and covering nothing.
      notes: resultNotes(s.result),
      warning: resultWarning(s.result),
      onBack: () => {
        putAwayResult();
        showEditor();
        ctx.popStep();
      },
      onStartOver: () => {
        startOver();
        ctx.popStep();
      },
    });
    window.scrollTo(0, 0);
  }

  function putAwayResult() {
    // A redo under way goes with the result it was to replace.
    if (s.result) runController?.abort();
    lastRun = null;
    resultEl?.destroy();
    resultEl = null;
    s.result = null;
    // What was said of that result (the font-order note) isn't left in the live region for the next.
    announce('');
  }

  function showEditor() {
    if (showing === 'editor') return;
    showing = 'editor';
    clear(ctx.root);
    // A new bar: the one put away has stopped following the page's scrolling.
    bar = makeBar();
    ctx.root.append(bar, page, bottom);
    ui?.editor.relayout();
    window.scrollTo(0, editorScroll);
    const heading = bar.querySelector('h1');
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  // ---- Drawing the screen ----

  /** The empty state, or the PDF and its options, as the state is. */
  function renderBody() {
    openingFold.setOpen(s.opening);
    if (s.source && ui) {
      if (ui.el.parentNode !== page) {
        clear(page);
        page.append(openingFold, ui.el);
      }
    } else {
      empty ??= emptyState({
        icon: 'add',
        title: t('pick_pdf'),
        onClick: pick,
        onFiles: (items) => open(items[0]),
        accept: 'pdf',
        multiple: false,
      });
      // Picking is off while a PDF is being opened: a second pick then would be ignored. Not with
      // `disabled`, which would throw the keyboard focus out of the button just pressed (and the
      // password dialog would give it back to nothing); pick() and open() check for themselves.
      if (s.opening) empty.setAttribute('aria-disabled', 'true');
      else empty.removeAttribute('aria-disabled');
      if (empty.parentNode !== page) {
        clear(page);
        page.append(openingFold, empty);
      }
    }
    updateRun();
  }

  function destroyLoaded() {
    if (!ui) return;
    ui.editor.destroy();
    ui.strip?.destroy();
    ui = null;
  }

  /** Builds the options for the PDF just chosen (RedactOptions), between its card and its name. */
  function buildLoaded(pdf) {
    destroyLoaded();
    const source = s.source;
    const count = source.pageCount;

    const card = fileCard({
      name: source.name,
      detail: t('result_details', tp('page_count', count, count), formatSize(source.size)),
      thumbnail: source.thumbnail(0, 58).catch(() => null),
      pages: count,
      onRemove: removePdf,
    });
    // It takes the focus from Choose PDF once the PDF has opened.
    card.tabIndex = -1;

    const noteEl = note(t('redact_note'));
    noteEl.classList.add('redact-note');

    // Find text: a word or phrase to box on every page, with a button and the keyboard's search key.
    const findField = textField({
      label: t('redact_find'),
      helper: t('redact_find_hint'),
      autocomplete: 'off',
      // What is typed here is what is to be hidden: no spelling check or corrections, which may
      // send it to a spelling service or a keyboard's dictionary (the app's autoCorrectEnabled = false).
      spellcheck: false,
      onInput: (v) => {
        s.query = v;
        updateFind();
      },
      onEnter: () => find(),
    });
    findField.input.setAttribute('autocorrect', 'off');
    findField.input.setAttribute('autocapitalize', 'off');
    findField.input.setAttribute('enterkeyhint', 'search');
    findField.classList.add('redact-find');
    const findButton = iconButton({ icon: 'search', label: t('redact_find_action'), onClick: () => find(), cls: 'redact-find-button' });
    // A long PDF takes a while to search: meanwhile the button stops the search instead.
    const stopButton = iconButton({ icon: 'close', label: t('cancel'), onClick: () => stopFind(), cls: 'redact-find-button' });
    stopButton.hidden = true;
    findField.querySelector('.ui-field-box').append(findButton, stopButton);
    // While searching, a bar takes the place of the hint, so the field doesn't jump.
    const findProgress = linearProgress({ value: null, label: t('redact_find') });
    const findBusy = h('div', { class: 'redact-find-progress', hidden: true }, findProgress);
    findField.append(findBusy);

    // The pages Find text couldn't read all of (the app's notice under Find text), said as it comes:
    // an 18 px glyph in the error colour, 8 px, the words. It opens as a section, with its gap.
    const unreadText = h('span', {});
    const unread = h('p', { class: 'redact-unread', role: 'status', hidden: true }, icon('info', { size: 18 }), unreadText);
    const unreadFold = fold(unread, { cls: 'redact-unread-fold' });

    const markedId = uid('redact-marked');
    // Only the pages with boxes are described by it: `hidden`, not visually hidden, so that it isn't
    // read on its own after the strip (a hidden element still gives its text to aria-describedby).
    const marked = h('span', { id: markedId, hidden: true }, t('redact_page_marked'));
    let strip = null;
    let pages = null;
    if (count > 1) {
      const headingId = uid('redact-page');
      const heading = sectionHeading(t('redact_page'));
      heading.id = headingId;
      heading.classList.add('redact-title');
      strip = pageStrip({ source, count, selected: s.page, labelledBy: headingId, markedId, onSelect: (i) => showPage(i) });
      pages = h('section', { class: 'redact-pages' }, heading, strip, marked);
    }

    // The page, its boxes, and how to change them.
    const keysId = uid('redact-keys');
    const keys = note(t('web_redact_keys_hint'), { id: keysId });
    keys.classList.add('redact-keys');
    const editor = createEditor({
      engine: E,
      state: () => s,
      describedBy: keysId,
      onSelect: (i) => selectBox(i),
      onAdd: (box) => {
        if (addBox(box)) editor.focusBox(s.selected);
      },
      onChange: (index, was, box) => changeBox(index, was, box),
      onKeyStep: (index, step) => {
        if (s.selected !== index) selectBox(index);
        stepChosen(step);
      },
      onKeyDelete: (index) => {
        if (s.selected !== index) selectBox(index);
        deleteFocusingNext({ toNext: true });
      },
      onPage: (i) => showPage(i),
      onReady: () => updateActions(),
    });
    const markHeading = sectionHeading(t('redact_mark'));
    markHeading.classList.add('redact-title');
    const head = h('div', { class: 'redact-head' }, markHeading, editor.zoomBar);
    const hint = note(t('redact_mark_hint'));
    hint.classList.add('redact-hint');
    const stage = h('div', { class: 'redact-stage' }, editor.el, hint, keys);

    const controls = boxControls();
    const addButton = button({
      label: t('redact_add_box'),
      icon: 'add',
      variant: 'outlined',
      onClick: () => {
        // Boxes can be added and then moved and sized with buttons, without drawing.
        const frame = editor.frame();
        if (!frame) return;
        const onPage = s.boxes.filter((b) => b.page === s.page).length;
        if (addBox(E.defaultBox(s.page, frame.shownWidth, frame.shownHeight, onPage))) editor.focusBox(s.selected);
      },
    });
    const removeAll = button({
      label: t('redact_remove_all'),
      variant: 'text',
      tone: 'danger',
      cls: 'redact-remove-all',
      onClick: async () => {
        const n = s.boxes.length;
        if (!n) return;
        const ok = await alertDialog({
          title: t('redact_remove_all_title'),
          message: tp('redact_remove_all_body', n, n),
          confirm: t('redact_remove_all'),
          dismiss: t('cancel'),
          destructive: true,
        });
        if (ok && !unmounted) {
          clearBoxes();
          addButton.focus({ preventScroll: true });
        }
      },
    });
    // It comes and goes with the short tween (a fade and a change of height in 150 ms), not as a section.
    const removeFold = fold(removeAll, { short: true, cls: 'redact-remove-fold' });
    const actions = h('div', { class: 'redact-actions' }, addButton, removeFold);

    // Two ways to hide more than the boxes do, each saying what it costs, so neither is on unasked:
    // a heading and one sheet with the two switches (the app's RedactSwitch rows).
    const moreId = uid('redact-more');
    const moreHeading = sectionHeading(t('redact_more'));
    moreHeading.id = moreId;
    moreHeading.classList.add('redact-title');
    const wholeRow = switchRow({ label: t('redact_whole_lines'), detail: t('redact_whole_lines_hint'), checked: s.wholeLines, onChange: (on) => setWholeLines(on) });
    const everyRow = switchRow({ label: t('redact_every_page'), detail: t('redact_every_page_hint'), checked: s.everyPage, onChange: (on) => setEveryPage(on) });
    const more = h('section', { class: 'redact-more', 'aria-labelledby': moreId }, moreHeading, sheet({ content: [wholeRow, divider(), everyRow] }));

    const nameField = textField({
      label: t('file_name'),
      value: s.fileName,
      suffix: '.pdf',
      autocomplete: 'off',
      onInput: (v) => { s.fileName = v; },
    });
    const tail = h('div', { class: 'redact-tail' }, nameField);

    const el = h('div', { class: 'redact-layout' }, card, noteEl, findField, unreadFold, pages, head, stage, controls.el, actions, more, tail);
    ui = { el, card, editor, strip, findField, findButton, stopButton, findProgress, findBusy, unread, unreadText, unreadFold, controls, addButton, removeAll, removeFold, wholeRow, everyRow, nameField };
    renderBody();
    editor.setPdf(pdf);
    editor.showPage(s.page);
    updateFind();
    updateUnread();
    changed();
  }

  /**
   * Buttons that move, size and delete the chosen box a step at a time, for those who can't drag
   * (BoxControls): on one sheet, the four steps in a centred row, a hairline, then Width and Height
   * each with its two buttons in a row that wraps; and Delete box 8 px under the sheet, a quiet
   * button in the error colour. Each acts on the box as it is when pressed. They open under the page
   * as a section when a box is chosen and close when none is; while they go away they keep
   * showing the box they were for, as the app's.
   */
  function boxControls() {
    const steps = [];
    const stepButton = (iconName, label, step) => {
      const b = iconButton({ icon: iconName, label: t(label), onClick: () => {
        stepChosen(step);
        // A button that can't go further is off; the keyboard carries on from the box.
        if (b.disabled && document.activeElement !== b) ui?.editor.focusBox(s.selected);
      } });
      b.dataset.step = label;
      steps.push({ b, step });
      return b;
    };
    const STEP = E.STEP;
    const arrows = h('div', { class: 'redact-arrows' },
      stepButton('west', 'redact_move_left', (box) => E.moved(box, -STEP, 0)),
      stepButton('north', 'redact_move_up', (box) => E.moved(box, 0, -STEP)),
      stepButton('south', 'redact_move_down', (box) => E.moved(box, 0, STEP)),
      stepButton('east', 'redact_move_right', (box) => E.moved(box, STEP, 0)));
    // Width and height each stay together, one under the other on a narrow screen.
    const sizes = h('div', { class: 'redact-sizes' },
      h('div', { class: 'redact-size' },
        h('span', { class: 'redact-size-label', 'aria-hidden': 'true' }, t('redact_width')),
        stepButton('remove', 'redact_narrower', (box) => E.resized(box, -STEP, 0)),
        stepButton('add', 'redact_wider', (box) => E.resized(box, STEP, 0))),
      h('div', { class: 'redact-size' },
        h('span', { class: 'redact-size-label', 'aria-hidden': 'true' }, t('redact_height')),
        stepButton('remove', 'redact_shorter', (box) => E.resized(box, 0, -STEP)),
        stepButton('add', 'redact_taller', (box) => E.resized(box, 0, STEP))));
    const del = button({ label: t('redact_delete_box'), icon: 'delete', variant: 'text', tone: 'danger', onClick: () => deleteFocusingNext() });
    del.dataset.step = 'redact_delete_box';
    const body = h('div', { class: 'redact-controls-body' }, sheet({ content: [arrows, divider(), sizes] }), del);
    const el = fold(body, { cls: 'redact-controls' });
    return {
      el,
      update(chosen) {
        // A button stays on while its step still changes the box.
        if (chosen) for (const { b, step } of steps) b.disabled = E.same(step(chosen), chosen);
        el.setOpen(!!chosen);
      },
    };
  }

  /**
   * Deletes the chosen box and moves the focus on, where it was in the editor or its buttons. The
   * Delete key goes on to the next box of the page (each press deletes the box it is on). Delete
   * box leaves the page itself with the focus and no box chosen, as the app does, so a second quick
   * press finds none to delete. With no box left on the page, Add box takes the focus.
   */
  function deleteFocusingNext({ toNext = false } = {}) {
    const index = s.selected;
    const hadFocus = ui && (ui.editor.hasFocus() || ui.controls.el.contains(document.activeElement));
    const onPage = s.boxes.map((b, i) => (b.page === s.page ? i : -1)).filter((i) => i >= 0);
    const at = onPage.indexOf(index);
    if (!deleteChosen()) return;
    if (!hadFocus || !ui) return;
    const left = s.boxes.map((b, i) => (b.page === s.page ? i : -1)).filter((i) => i >= 0);
    if (!left.length) {
      ui.addButton.focus({ preventScroll: true });
      return;
    }
    if (toNext && ui.editor.focusBox(left[Math.min(Math.max(0, at), left.length - 1)])) return;
    ui.editor.focusFallback();
  }

  // ---- Keeping the screen up to date ----

  function changed({ page: pageChanged = false } = {}) {
    // A box on a page whose lines aren't read yet wants them; with none wanted, the reading stops.
    readLines();
    if (!ui || unmounted) {
      updateRun();
      return;
    }
    if (pageChanged) {
      ui.editor.showPage(s.page);
      ui.strip?.setSelected(s.page);
    }
    ui.editor.update();
    ui.strip?.setMarked(new Set(s.boxes.filter(inRange).map((b) => b.page)));
    const chosen = s.boxes[s.selected]?.page === s.page ? s.boxes[s.selected] : null;
    ui.controls.update(chosen);
    updateActions();
    updateFind();
    updateRun();
  }

  function updateActions() {
    if (!ui) return;
    ui.addButton.disabled = !ui.editor.isReady() || s.processing;
    const any = s.boxes.length > 0;
    // Remove all is there only while there are boxes: its fold opens and closes with the short
    // tween (hidden and inert while closed, so it is out of the tab order and the reader's too).
    ui.removeAll.disabled = !any;
    ui.removeFold.setOpen(any);
  }

  function updateFind() {
    if (!ui) return;
    const stopHadFocus = document.activeElement === ui.stopButton;
    const findHadFocus = document.activeElement === ui.findButton;
    // While the lines of a page with a box are read, Find text waits, its bar under it, as for a
    // search (only a search can be stopped).
    const reading = !s.finding && readingLines();
    const busy = s.finding || reading;
    if (reading && ui.findBusy.hidden) ui.findProgress.setValue(null);
    ui.findButton.disabled = !s.source || busy || !s.query.trim();
    ui.findButton.hidden = s.finding;
    ui.stopButton.hidden = !s.finding;
    ui.findBusy.hidden = !busy;
    ui.findField.setHelper(busy ? '' : t('redact_find_hint'));
    // The focus stays on the button that takes the other's place.
    if (findHadFocus && s.finding) ui.stopButton.focus({ preventScroll: true });
    else if (stopHadFocus && !s.finding) (ui.findButton.disabled ? ui.findField.input : ui.findButton).focus({ preventScroll: true });
  }

  /** Names the pages with text Find text couldn't read, or says it of the whole PDF when it is every page. */
  function updateUnread() {
    if (!ui) return;
    const count = s.source?.pageCount ?? 0;
    const pages = s.unread.filter((i) => i >= 0 && i < count);
    if (!pages.length) {
      // It goes as a section does; meanwhile it keeps saying what it said.
      ui.unreadFold.setOpen(false);
      return;
    }
    // The words first, then the section opens (with the gap above it) and the notice is said.
    ui.unreadText.textContent = pages.length >= count ? t('redact_find_unread_all') : tp('redact_find_unread', pages.length, E.pageList(pages));
    ui.unread.hidden = false;
    ui.unreadFold.setOpen(true);
  }

  function updateRun() {
    runButton.disabled = !(s.source && s.boxes.some(inRange) && !s.finding && !readingLines() && !s.processing && !s.opening);
  }

  function hasUnsavedWork() {
    return s.boxes.length > 0 || (!!resultEl && !resultEl.isSaved());
  }

  renderBody();
  // A PDF handed over (shared to the app, Choose a tool, dropped on Home) opens at once.
  const handed = ctx.files?.find((f) => f?.bytes) ?? null;
  // A reload on the result step: the result is gone, so its history step goes too.
  if (ctx.step) ctx.popStep();
  if (handed) open(handed);

  return {
    unmount() {
      unmounted = true;
      life.abort();
      empty?.detachDrop?.();
      openToken++;
      findController?.abort();
      runController?.abort();
      stopLines();
      putAwayResult();
      destroyLoaded();
      s.source?.close();
      s.source = null;
    },
    hasUnsavedWork,
    onStep(step) {
      if (step === 'result' && s.result) {
        if (showing !== 'result') showResultScreen();
        return;
      }
      // Back from the result goes back to editing; its PDF goes, as the app's.
      putAwayResult();
      showEditor();
      if (step === 'result') ctx.popStep();
    },
    /** What the screen holds, for tests and for checking from the console. */
    redact: {
      state: () => ({
        boxes: s.boxes.map((b) => ({ ...b })), page: s.page, selected: s.selected, searched: [...s.searched], unread: [...s.unread],
        wholeLines: s.wholeLines, everyPage: s.everyPage, lines: [...s.lines.keys()].sort((a, b) => a - b), readingLines: readingLines(),
        finding: s.finding, processing: s.processing, fileName: s.fileName, pageCount: s.source?.pageCount ?? 0,
      }),
      addBox: (box) => addBox(box),
      showPage: (i) => showPage(i),
      selectBox: (i) => selectBox(i),
      clearBoxes: () => clearBoxes(),
      ready: () => !!ui?.editor.isReady(),
      result: () => s.result,
      lastRun: () => lastRun && structuredClone(lastRun),
      linesRead: () => linesRead,
      savedBoxes: () => lastSaved?.map((b) => ({ ...b })) ?? null,
      zoom: () => ui?.editor.zoom() ?? 1,
      setZoom: (z) => ui?.editor.setZoom(z),
    },
  };
}
