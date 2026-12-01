// Home (HomeScreen.kt): Scan document at the top, whose buttons take a photo or pick images to
// make pages of, then the files saved last (if any), a search field, and the tools in their
// sections, in the app's order (core/tools.js). Documents to PDF picks files at once and opens
// their converter. While something is typed, what it finds shows in one list instead, Scan
// document first when it is found, and Scan document and the files leave the top. On wider
// screens the cards make a grid, "/" goes to the search field, and files dropped or pasted open
// as shared files do.
import { h } from '../core/dom.js';
import { t, tp, tWeb } from '../core/i18n.js';
import { icon } from '../core/icons.js';
import { TOOLS, CONVERTERS, SHOWN_SECTIONS } from '../core/tools.js';
import { search } from '../core/search.js';
import { listRecent, onRecentChange } from '../core/recent.js';
import { topBar, button, card, iconButton, dropZone, snackbar } from '../core/ui.js';
// Imported up front (ui.js loads it anyway), so the picker opens within the tap: mobile Safari
// doesn't open one after an await, as the tap no longer counts.
import { pickFiles, fileKind, ACCEPT } from '../core/files.js';
import { listOfNames } from '../core/names.js';
import { recentRow, keepRowFocus } from './recent.js';

/** How many of the files saved last Home shows. */
const HOME_RECENT_FILES = 3;

/** What is typed into the search field: kept while a tool opened from the results shows. */
let savedQuery = '';
/** The tool whose card opened it last, so the focus goes back to that card on the way back. */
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

/** Renders Home. */
export async function mount(ctx) {
  const { root, navigate } = ctx;
  let step = ctx.step;
  let query = step === 'search' ? savedQuery : '';
  savedQuery = query;
  let mounted = true;
  /** Set while Home goes back a history step itself (the search emptied), not the user. */
  let popping = false;

  const openTool = (id) => {
    // Coming back, the focus returns to this card (restoreFocus).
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

  /** Scan document: the theme's main colour, a button that takes a photo and one that picks images. */
  const scanCard = () => {
    const id = 'scan-title-' + Math.random().toString(36).slice(2, 8);
    return h('section', { class: 'scan-card', 'aria-labelledby': id },
      h('div', { class: 'scan-card-head' },
        icon(TOOLS.scan.icon, { size: 48 }),
        h('div', null,
          h('h2', { class: 'scan-card-title', id }, t(TOOLS.scan.title)),
          h('p', { class: 'scan-card-detail' }, t(TOOLS.scan.detail)))),
      h('div', { class: 'scan-card-buttons' },
        // The phone's own camera app takes the photo; on a computer this picks an image.
        button({ label: t('add_from_camera'), icon: 'photo_camera', variant: 'filled', onClick: () => pickForScan({ camera: true, capture: 'environment', multiple: false }) }),
        button({ label: t('scan_upload'), icon: 'photo_library', variant: 'outlined', onClick: () => pickForScan({ multiple: true }) })));
  };

  const toolCard = (id) => {
    const el = card({
      icon: TOOLS[id].icon,
      title: t(TOOLS[id].title),
      detail: tWeb(TOOLS[id].detail),
      onClick: () => (id === 'documents' ? pickDocuments() : openTool(id)),
    });
    el.dataset.toolCard = id;
    return el;
  };

  // The top bar: Usugami, and Settings.
  const bar = topBar({
    title: t('home_title'),
    actions: [{ icon: 'settings_outline', label: t('settings'), onClick: () => navigate('/settings') }],
  });

  // Scan document and the files saved last.
  const recentBox = h('div', { class: 'home-recent' });
  const top = h('div', { class: 'home-top' }, scanCard(), recentBox);

  // Changes can come quickly one after another: only the last look at the list is drawn.
  let recentSeq = 0;
  const renderRecent = async () => {
    const mine = ++recentSeq;
    const files = await listRecent();
    if (mine !== recentSeq) return;
    top.classList.toggle('has-recent', files.length > 0);
    // A file removed with the keyboard: the focus goes to the row now in its place, else See all,
    // else the search field (none left).
    let seeAll = null;
    const refocus = keepRowFocus(() => recentBox.querySelector('.recent-list'), () => seeAll ?? input);
    if (!files.length) {
      recentBox.replaceChildren();
      recentBox.hidden = true;
      refocus();
      return;
    }
    recentBox.hidden = false;
    const headingId = 'home-recent-title';
    seeAll = button({ label: t('recent_see_all'), variant: 'text', onClick: () => navigate('/recent') });
    const now = new Date();
    recentBox.replaceChildren(
      h('section', { 'aria-labelledby': headingId },
        h('div', { class: 'home-recent-head' }, h('h2', { id: headingId }, t('recent_title')), seeAll),
        h('ul', { class: 'recent-list' }, files.slice(0, HOME_RECENT_FILES).map((f) => recentRow(f, now)))));
    refocus();
  };

  // The search field.
  const input = h('input', {
    type: 'search',
    id: 'home-search',
    placeholder: t('home_search_hint'),
    'aria-label': t('home_search_hint'),
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
    value: query,
  });
  const clearButton = iconButton({ icon: 'close', label: t('home_search_clear'), onClick: () => { setQuery(''); input.focus(); } });
  clearButton.classList.add('home-search-clear');
  const keyHint = h('kbd', { class: 'home-search-key', 'aria-hidden': 'true' }, '/');
  const searchBox = h('div', { class: 'home-search', role: 'search' },
    h('span', { class: 'home-search-icon', 'aria-hidden': 'true' }, icon('search')),
    input, keyHint, clearButton);

  // What a search finds, under a line saying how many (read out as the user types).
  const count = h('p', { class: 'home-results-count', 'aria-live': 'polite', role: 'status' });
  const found = h('div', { class: 'home-grid' });
  const results = h('div', { class: 'home-results' }, count, found);

  // The tools in their sections (a section with none yet doesn't show).
  const sections = h('div', { class: 'home-sections' }, SHOWN_SECTIONS.map((s) => {
    const id = 'home-section-' + s.id;
    return h('section', { 'aria-labelledby': id, dataset: { section: s.id } },
      h('h2', { class: 'home-section-heading', id }, t(s.heading)),
      h('div', { class: 'home-grid' }, s.tools.map(toolCard)));
  }));

  const renderSearch = () => {
    const searching = query.trim() !== '';
    top.hidden = searching;
    sections.hidden = searching;
    results.hidden = !searching;
    clearButton.hidden = query === '';
    keyHint.hidden = query !== '';
    if (!searching) {
      found.replaceChildren();
      count.textContent = '';
      return;
    }
    const ranked = search(CARDS, query, cardName, cardMore);
    // Scan document is a block of its own, not a row: it comes first, whatever its rank.
    const hits = ranked.includes('scan') ? ['scan', ...ranked.filter((id) => id !== 'scan')] : ranked;
    count.classList.toggle('is-none', hits.length === 0);
    count.textContent = hits.length ? tp('home_search_results', hits.length) : t('home_search_none', query.trim());
    found.replaceChildren(...hits.map((id) => (id === 'scan' ? scanCard() : toolCard(id))));
  };

  /** Sets the search, keeping a history step while there is one, so Back clears it first. */
  function setQuery(value) {
    const had = query !== '';
    query = value;
    savedQuery = value;
    if (input.value !== value) input.value = value;
    renderSearch();
    if (!had && value !== '' && step !== 'search') {
      ctx.pushStep('search');
      step = 'search';
    } else if (had && value === '' && step === 'search') {
      popping = true;
      ctx.popStep();
    }
  }

  input.addEventListener('input', () => setQuery(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      setQuery('');
    } else if (e.key === 'Enter') {
      // The keyboard's search key just closes the keyboard.
      input.blur();
    }
  });

  // "/" goes to the search field, as on many sites, but only while no control has the focus (the
  // page itself, or the screen's heading, which the focus moves to as Home opens): a "/" spoken or
  // typed while on a card or a button doesn't move the user away (WCAG 2.1.4).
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
  await renderRecent();
  renderSearch();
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
    /** Back from a tool opened here: the focus goes back to its card (the router asks). */
    restoreFocus() {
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
          input.value = '';
          renderSearch();
        }
      } else if (next === 'search' && query === '' && savedQuery) {
        query = savedQuery;
        input.value = query;
        renderSearch();
      }
    },
  };
}
