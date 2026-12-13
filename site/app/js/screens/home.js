// Home (HomeScreen.kt): the wordmark bar with Settings; the subtitle; Scan document, a lilac sheet
// on two under-sheets whose buttons take a photo or pick images to make pages of, and a quieter one
// that scans an ID card's two sides onto one page; the files saved last (if any) under Recent files
// and See all; the search well; and the tools in their sections, each a heading over one sheet of
// rows, in the app's order (core/tools.js). Documents to PDF picks files at once and opens their
// converter; Read and annotate picks one PDF, Word, PowerPoint, Excel or EPUB file and opens the
// reader with it. While something is typed, what it finds shows in one list instead (a count line, Scan
// document first when it is found, one sheet of rows), and Scan document and the files leave the
// top. "/" goes to the search field, and files dropped or pasted open as shared files do.
import { h } from '../core/dom.js';
import { t, tp, tWeb, loadStrings, hasString } from '../core/i18n.js';
import { icon } from '../core/icons.js';
import { TOOLS, CONVERTERS, SHOWN_SECTIONS } from '../core/tools.js';
import { search } from '../core/search.js';
import { listRecent, onRecentChange } from '../core/recent.js';
import { topBar, button, sheet, listItem, sectionHeading, searchField, dropZone, snackbar } from '../core/ui.js';
// Imported up front (ui.js loads it anyway), so the picker opens within the tap: mobile Safari
// doesn't open one after an await, as the tap no longer counts.
import { pickFiles, fileKind, ACCEPT } from '../core/files.js';
import { listOfNames } from '../core/names.js';
import { recentRow, keepRowFocus, focusOpenedRow } from './recent.js';
import { showSection, reducedMotion } from './section.js';
import { feedbackRow } from './settings.js';

/** How many of the files saved last Home shows. */
const HOME_RECENT_FILES = 3;

/** What is typed into the search field: kept while a tool opened from the results shows. */
let savedQuery = '';
/** The tool whose row opened it last, so the focus goes back to that row on the way back. */
let lastOpened = null;

/** Every card the search looks through, Scan document first, as on Home. */
const CARDS = ['scan', ...SHOWN_SECTIONS.flatMap((s) => s.tools)];

/**
 * A card's name, then what it does and its hidden keywords (SearchResults): with those of the
 * tools it stands for (Documents to PDF: the four converters'), and the words that also find it.
 * The tools for several files also answer to "batch".
 */
function cardName(id) {
  const tool = TOOLS[id];
  return [tool.title, ...(tool.alsoFoundAs ?? []).map((c) => CONVERTERS[c].title)].map((key) => t(key)).join(' ');
}

function cardMore(id) {
  const tool = TOOLS[id];
  const texts = [
    tWeb(tool.detail),
    tWeb(tool.keywords),
    ...(tool.alsoFoundAs ?? []).flatMap((c) => [tWeb(CONVERTERS[c].detail), tWeb(CONVERTERS[c].keywords)]),
    ...(tool.alsoFoundBy ?? []).map((key) => tWeb(key)),
  ];
  if (tool.batch) texts.push(t('search_keywords_batch'));
  return texts.join(' ');
}

/** The kinds of file Documents to PDF takes (core/files.js's kinds). */
const DOCUMENT_KINDS = ['docx', 'pptx', 'xlsx', 'epub'];

/**
 * What Documents to PDF's picker offers: the four converters' types together, and on Android
 * "binary data" as for EPUB files (as tools/office/documents.js's documentsAccept, which the tool's
 * own screen picks with; that module is a tool's, not kept with Home for offline use).
 */
function documentsAccept() {
  const types = DOCUMENT_KINDS.map((kind) => ACCEPT[kind]);
  if (/Android/i.test(globalThis.navigator?.userAgent ?? '')) types.push('application/octet-stream');
  return types.join(',');
}

/** The kinds of file the reader opens (OpenedFiles.READABLE): a PDF as it is, a document made into one. */
const READER_KINDS = ['pdf', ...DOCUMENT_KINDS];

/** What Read and annotate's picker offers (ReaderTypes): PDFs and the documents the reader makes into PDFs. */
function readerAccept() {
  return [ACCEPT.pdf, documentsAccept()].join(',');
}

/**
 * "Usugami can't open <name>. It opens PDF, Word, Excel, PowerPoint and EPUB files." (the reader's
 * string, loaded for it); where the reader's strings can't be loaded (offline before it was ever
 * used), the shell's own words for a file left out.
 */
async function cantOpenText(name) {
  await loadStrings('reader').catch(() => {});
  return hasString('reader_cant_open') ? t('reader_cant_open', name) : tp('share_unsupported', 1, 1, name);
}

/** Between the Scan block's two buttons (ScanButtonGap). */
const SCAN_BUTTON_GAP = 10;
/** A Scan button's width besides its label: its padding (16 each side), glyph and the gap after it. */
const SCAN_BUTTON_CHROME = 16 + 16 + 20 + 8;
/**
 * The smallest the labels get side by side (ScanLabelSmallest), and the smallest any label gets
 * (WholeWords.kt's SmallestWholeWords), at the default text size (labelLarge's 14 px): both grow
 * with the text size, as sp do.
 */
const SCAN_LABEL_SMALLEST = 11 / 14;
const SMALLEST_WHOLE_WORDS = 8 / 14;

let measureContext = null;

/** How wide `text` is in `font` (a canvas measures it), with the label's 0.1 px tracking. */
function textWidth(text, font) {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return 0;
  measureContext.font = font;
  return measureContext.measureText(text).width + 0.1 * text.length;
}

/**
 * The largest size from `base` down, in steps of half a sp, at which no word of `labels` is wider
 * than `width` (wholeWordsFontSize: a label may wrap between words, never inside one).
 */
function wholeWordsSize(labels, width, base, family) {
  const words = labels.flatMap((l) => l.split(/\s+/)).filter(Boolean);
  const step = base / 28;
  const smallest = base * SMALLEST_WHOLE_WORDS;
  const fits = (s) => words.every((w) => textWidth(w, `500 ${s}px ${family}`) <= width);
  let size = base;
  while (size > smallest && !fits(size)) size -= step;
  return Math.max(size, smallest);
}

/**
 * Lays out the Scan block's two buttons as the app does: side by side, both labels one size
 * smaller together when a word doesn't fit; one above the other, each across the block, when they
 * would have to get smaller than 11 sp.
 */
function fitScanButtons(row, labels) {
  const fit = () => {
    const width = row.clientWidth;
    const first = row.querySelector('.ui-btn');
    if (!width || !first) return;
    const style = getComputedStyle(first);
    const base = parseFloat(style.fontSize) || 14;
    const family = style.fontFamily || 'sans-serif';
    const beside = wholeWordsSize(labels, (width - SCAN_BUTTON_GAP) / 2 - SCAN_BUTTON_CHROME, base, family);
    const stacked = beside < base * SCAN_LABEL_SMALLEST - 0.01;
    const size = stacked ? wholeWordsSize(labels, width - SCAN_BUTTON_CHROME, base, family) : beside;
    row.classList.toggle('is-stacked', stacked);
    if (size >= base - 0.01) row.style.removeProperty('--scan-label-size');
    else row.style.setProperty('--scan-label-size', size.toFixed(2) + 'px');
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(fit).observe(row);
  // The font may arrive after the first layout.
  document.fonts?.ready?.then(fit, () => {});
}

/** Renders Home. */
export async function mount(ctx) {
  const { root, navigate } = ctx;
  let step = ctx.step;
  let query = step === 'search' ? savedQuery : '';
  savedQuery = query;
  let mounted = true;
  /** Set while Home goes back a history step itself (the search emptied), not the user. */
  let popping = false;
  /** Set once Home is on screen: from then on blocks come and go as sections. */
  let drawn = false;

  const openTool = (id) => {
    // Coming back, the focus returns to this row (restoreFocus).
    lastOpened = id;
    navigate('/tool/' + id);
  };

  /**
   * Picks images for a scan. A photo opens the scan's Photos screen (Take another, Done), then each
   * photo is cropped in turn and one Filters screen ends the scan; uploaded images start at the
   * crop screen, one after another (tools/images/).
   */
  const pickForScan = async ({ camera = false, ...options }) => {
    const files = await pickFiles({ accept: 'image', ...options });
    if (!files.length) return;
    if (camera) navigate('/tool/scan', { files, params: { camera: '1' } });
    else navigate('/tool/scan', { files });
  };

  /**
   * Read and annotate (onOpenFile): picks one PDF, Word, PowerPoint, Excel or EPUB file, then opens
   * the reader with it. A file of another kind leaves Home as it is, saying so; nor does the reader
   * open once Home has gone while the picker showed.
   */
  const pickForReader = async () => {
    const files = await pickFiles({ accept: readerAccept(), multiple: false });
    if (!files.length || !mounted) return;
    const [file] = files;
    if (!READER_KINDS.includes(fileKind(file))) {
      const text = await cantOpenText(file.name);
      if (mounted) snackbar(text);
      return;
    }
    lastOpened = 'reader';
    navigate('/tool/reader', { files: [file] });
  };

  /** The ID card's two sides on one page (onScanCard): the images tool starts its card flow. */
  const scanCard = () => navigate('/tool/scan', { params: { card: '1' } });

  /**
   * Documents to PDF (onDocuments): picks Word, PowerPoint, Excel and EPUB files together, several
   * at once, then opens the converter of the kind most of them are, which names those left out.
   * With none of these kinds Home stays, saying so, as in the app; nor does it open once Home has
   * gone while the picker showed.
   */
  const pickDocuments = async () => {
    const files = await pickFiles({ accept: documentsAccept(), multiple: true });
    if (!files.length || !mounted) return;
    if (!files.some((f) => DOCUMENT_KINDS.includes(fileKind(f)))) {
      const names = files.map((f) => f.name);
      snackbar(tp('share_unsupported', names.length, names.length, listOfNames(names)));
      return;
    }
    lastOpened = 'documents';
    navigate('/tool/documents', { files });
  };

  /**
   * Scan document (ScanDocumentCard): a lilac sheet with two more lying under it, the scanner
   * glyph beside its name and line (one heading), the two buttons, and the ID card's quiet button.
   */
  const scanBlock = () => {
    const id = 'scan-title-' + Math.random().toString(36).slice(2, 8);
    const photo = t('add_from_camera');
    const upload = t('scan_upload');
    const buttons = h('div', { class: 'scan-card-buttons' },
      // The phone's own camera app takes the photo; on a computer this picks an image.
      button({ label: photo, icon: 'photo_camera', variant: 'filled', onClick: () => pickForScan({ camera: true, capture: 'environment', multiple: false }) }),
      button({ label: upload, icon: 'photo_library', variant: 'outlined', onClick: () => pickForScan({ multiple: true }) }));
    const card = button({ label: t('scan_id_card'), icon: 'badge', variant: 'text', cls: 'scan-card-id', onClick: scanCard });
    const block = sheet({
      variant: 'lilac',
      cls: 'scan-card',
      content: [
        h('div', { class: 'scan-card-head' },
          icon(TOOLS.scan.icon, { size: 44 }),
          // One heading for a screen reader: the name and its line.
          h('h2', { class: 'scan-card-heading' },
            h('span', { class: 'scan-card-title', id }, t(TOOLS.scan.title)),
            h('span', { class: 'scan-card-detail' }, ' ' + t(TOOLS.scan.detail)))),
        buttons,
        card,
      ],
    });
    // A landmark named by the tool's name alone.
    const section = h('section', { class: 'scan-block', 'aria-labelledby': id },
      h('div', { class: 'ui-stack', dataset: { sheets: '2' } }, block));
    fitScanButtons(buttons, [photo, upload]);
    return section;
  };

  /** A tool's row (ToolCard): one button holding its name and what it does. */
  const toolRow = (id) => {
    const row = listItem({
      icon: TOOLS[id].icon,
      title: t(TOOLS[id].title),
      detail: tWeb(TOOLS[id].detail),
      onClick: () => {
        if (id === 'documents') pickDocuments();
        else if (id === 'reader') pickForReader();
        else openTool(id);
      },
    });
    row.classList.add('home-tool');
    row.dataset.toolCard = id;
    return row;
  };

  /** One sheet of tool rows, with hairlines between them. */
  const toolSheet = (ids) => sheet({ cls: 'home-tools', divided: true, content: ids.map(toolRow) });

  // The top bar: the wordmark, and Settings.
  const bar = topBar({
    title: t('home_title'),
    wordmark: true,
    actions: [{ icon: 'settings_outline', label: t('settings'), onClick: () => navigate('/settings') }],
  });

  // Scan document and the files saved last.
  const scanTop = h('div', { class: 'home-scan' }, scanBlock());
  const recentBox = h('div', { class: 'home-recent', hidden: true });
  const top = h('div', { class: 'home-top' }, scanTop, recentBox);

  // Changes can come quickly one after another: only the last look at the list is drawn.
  let recentSeq = 0;
  let recentCount = 0;
  const renderRecent = async () => {
    const mine = ++recentSeq;
    const files = await listRecent();
    if (mine !== recentSeq || !mounted) return;
    recentCount = files.length;
    // A file removed with the keyboard: the focus goes to the row now in its place, else See all,
    // else the search field (none left).
    let seeAll = null;
    const refocus = keepRowFocus(() => recentBox.querySelector('.recent-list'), () => seeAll ?? field.input);
    if (files.length) {
      const headingId = 'home-recent-title';
      seeAll = button({ label: t('recent_see_all'), variant: 'text', cls: 'home-recent-all', onClick: () => navigate('/recent') });
      const now = new Date();
      recentBox.replaceChildren(
        h('section', { 'aria-labelledby': headingId },
          h('div', { class: 'home-recent-head' }, h('h2', { class: 'ui-section-heading', id: headingId }, t('recent_title')), seeAll),
          h('ul', { class: 'recent-list ui-slices' }, files.slice(0, HOME_RECENT_FILES).map((f) => recentRow(f, now)))));
    }
    // The last file removed leaves as it was.
    showSection(recentBox, files.length > 0 && query.trim() === '', { animate: drawn });
    refocus();
  };

  // The search well.
  const field = searchField({
    id: 'home-search',
    placeholder: t('home_search_hint'),
    clearLabel: t('home_search_clear'),
    value: query,
    onInput: (v) => setQuery(v),
  });
  const input = field.input;
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('spellcheck', 'false');
  // On a computer, "/" goes here (shown while nothing is typed and it isn't focused).
  const keyHint = h('kbd', { class: 'home-search-key', 'aria-hidden': 'true' }, '/');
  field.clearButton.before(keyHint);
  const searchBox = h('div', { class: 'home-search', role: 'search' }, field);

  // What a search finds, under a line saying how many (read out as the user types).
  const count = h('p', { class: 'home-results-count', 'aria-live': 'polite', role: 'status' });
  const found = h('div', { class: 'home-found' });
  const results = h('div', { class: 'home-results', hidden: true }, count, found);

  // The tools in their sections (a section with none yet doesn't show).
  const sections = h('div', { class: 'home-sections' }, SHOWN_SECTIONS.map((s) => {
    const id = 'home-section-' + s.id;
    const heading = sectionHeading(t(s.heading));
    heading.id = id;
    return h('section', { 'aria-labelledby': id, dataset: { section: s.id } }, heading, toolSheet(s.tools));
  }));

  /** Fades `el` in over 150 ms (the search's cross-fade), unless motion is reduced. */
  const fadeIn = (el) => {
    if (!drawn || reducedMotion() || typeof el.animate !== 'function') return;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
  };

  let wasSearching = null;
  const renderSearch = () => {
    const searching = query.trim() !== '';
    showSection(scanTop, !searching, { animate: drawn });
    showSection(recentBox, !searching && recentCount > 0, { animate: drawn });
    keyHint.hidden = query !== '';
    if (searching !== wasSearching) {
      sections.hidden = searching;
      results.hidden = !searching;
      fadeIn(searching ? results : sections);
      wasSearching = searching;
    }
    if (!searching) {
      found.replaceChildren();
      count.textContent = '';
      return;
    }
    const ranked = search(CARDS, query, cardName, cardMore);
    // Scan document is a block of its own, not a row: it comes first, whatever its rank.
    const scan = ranked.includes('scan');
    const tools = ranked.filter((id) => id !== 'scan');
    const total = ranked.length;
    count.classList.toggle('is-none', total === 0);
    count.textContent = total ? tp('home_search_results', total) : t('home_search_none', query.trim());
    found.replaceChildren(
      ...(!total ? [sheet({ content: feedbackRow(t('feedback_ask')) })] : []),
      ...(scan ? [h('div', { class: 'home-found-scan' }, scanBlock())] : []),
      ...(tools.length ? [toolSheet(tools)] : []));
  };

  /** Sets the search, keeping a history step while there is one, so Back clears it first. */
  function setQuery(value) {
    const had = query !== '';
    query = value;
    savedQuery = value;
    if (field.value !== value) field.setValue(value);
    renderSearch();
    if (!had && value !== '' && step !== 'search') {
      ctx.pushStep('search');
      step = 'search';
    } else if (had && value === '' && step === 'search') {
      popping = true;
      ctx.popStep();
    }
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      setQuery('');
    }
  });

  // "/" goes to the search field, as on many sites, but only while no control has the focus (the
  // page itself, or the screen's heading, which the focus moves to as Home opens): a "/" spoken or
  // typed while on a row or a button doesn't move the user away (WCAG 2.1.4).
  const onKey = (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const at = document.activeElement;
    const idle = !at || at === document.body || at === document.documentElement || at === page || at === root
      || (at.matches?.('h1') && at.getAttribute('tabindex') === '-1' && root.contains(at));
    if (!idle) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    input.focus();
    input.select();
  };
  document.addEventListener('keydown', onKey);

  const page = h('div', { class: 'page home-page', 'data-main': '' },
    h('p', { class: 'home-subtitle' }, tWeb('home_subtitle')),
    top, searchBox, results, sections);
  root.append(bar, page);
  renderSearch();
  await renderRecent();
  drawn = true;
  const stopRecent = onRecentChange(() => { renderRecent(); });
  // On a computer, files dropped or pasted on Home open as files shared to the app do.
  const stopDrop = dropZone(page, {
    accept: () => true,
    multiple: true,
    onFiles: async (items) => {
      const { receiveFiles } = await import('../core/share-inbox.js');
      await receiveFiles(items);
    },
  });

  return {
    unmount() {
      mounted = false;
      document.removeEventListener('keydown', onKey);
      stopRecent();
      stopDrop();
    },
    hasUnsavedWork: () => false,
    /**
     * Back from a tool opened here: the focus goes back to its row, or to the row of the file saved
     * last that the reader showed (the router asks).
     */
    restoreFocus() {
      if (focusOpenedRow(recentBox.querySelector('.recent-list'), 'home')) {
        lastOpened = null;
        return true;
      }
      if (!lastOpened) return false;
      const shown = Array.from(root.querySelectorAll(`[data-tool-card="${lastOpened}"]`)).find((el) => el.getClientRects().length);
      const target = shown?.matches('button, a') ? shown : shown?.querySelector('button, a, [tabindex]');
      lastOpened = null;
      if (!target) return false;
      target.focus({ preventScroll: true });
      return document.activeElement === target;
    },
    /** Back while searching clears the search (the app's BackHandler); Forward brings it back. */
    onStep(next) {
      step = next;
      if (next === null) {
        if (popping) {
          popping = false;
          // Typed again before the step was gone: it is wanted after all.
          if (query !== '') {
            ctx.pushStep('search');
            step = 'search';
          }
        } else if (query !== '') {
          query = '';
          savedQuery = '';
          field.setValue('');
          renderSearch();
        }
      } else if (next === 'search' && query === '' && savedQuery) {
        query = savedQuery;
        field.setValue(query);
        renderSearch();
      }
    },
  };
}
