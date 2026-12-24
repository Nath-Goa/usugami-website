// The reader's view of one PDF (the app's ReaderScreen with ReaderPages): the bar (the file's
// name; Find text and More, with the hairline always), the pages in one scroll on the desk, zoomed
// by pinching, double-tapping, Ctrl and the wheel or keys, the page pill that opens Go to page, Find
// text's bar and its marks on the pages, the More menu with what applies, the note on a document
// shown as a PDF, text selected and copied (select.js), with Copy on the action bar under the pages
// over the screen's Save PDF, and what Annotate added drawn on the pages. Used by the reader's
// screen (index.js) and its preview (preview.js).
//
// How the pages lie (engine/reader/geometry.js has the arithmetic): a list W wide, each page
// W − 16 wide in its shape, 8 apart, scaled by the zoom from its top-left corner inside a box of
// the zoomed size, so the browser's own scrolling moves it both ways (scrollLeft is the app's panX,
// scrollTop / zoom how far down the list shows). Only the pages near the view are in the page, and
// only those draw: a picture of each at most 1600 pixels wide and 4 million pixels, then, once the
// pages stop moving while zoomed in, a sharp part of each page showing, one pixel to the screen's.
import { h, prefersReducedMotion } from '../../core/dom.js';
import { t, tp } from '../../core/i18n.js';
import { topBar, iconButton, button, toolButton, bottomBar, textField, linearProgress, menu, snackbar, alertDialog } from '../../core/ui.js';
import * as G from '../../engine/reader/geometry.js';
import { chunks, found as makeFound, merge, step as stepFound, MAX_MATCHES } from '../../engine/reader/found.js';
import { CancelledError } from '../../core/errors.js';
import { textSelection } from './select.js';

/** The margin beside each page, and the gap between two. */
const MARGIN = 8;
/** Room kept under the last page for the page pill, which floats over the pages. */
const PILL_ROOM = 56;
/** The tallest a page is laid out: a page over about 200 times as tall as wide is narrower, centred. */
const MAX_ITEM_HEIGHT = 200_000;
/** The zooms Zoom in and Zoom out go between: half, the screen's width, a double tap's, the most. */
const ZOOM_STEPS = [G.MIN_ZOOM, 1, G.DOUBLE_TAP_ZOOM, G.MAX_ZOOM];
/** How long after the pages stop moving their sharp parts are drawn. */
const TILE_DELAY_MS = 150;
/** Pictures of pages no longer near the view kept to show at once when scrolled back to: about six. */
const WAITING_BYTES = 24 * 1024 * 1024;
/** How long a double tap's zoom takes (Motion.medium). */
const ZOOM_MS = 250;
/** Two taps this close in time and place are a double tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 40;

/** The device's pixels per CSS pixel, kept to 3: more draws pages no sharper, only slower. */
function density() {
  return Math.min(3, Math.max(1, window.devicePixelRatio || 1));
}

/** How wide a page `w` × `h` points is laid out when the others are `itemWidth` wide (the app's pageWidth). */
function pageWidth(w, h, itemWidth) {
  const shape = w / h;
  return itemWidth / shape > MAX_ITEM_HEIGHT ? Math.max(1, MAX_ITEM_HEIGHT * shape) : itemWidth;
}

/** Frees a canvas's pixels at once (WebKit keeps them until collected otherwise). */
function freeCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
}

/**
 * Makes the reader's view.
 * @param {{
 *   doc: object, sizes: number[][], name: string, documentName?: string|null, preview?: boolean,
 *   actions: { back: () => void, share?: (() => void)|null, print?: (() => void)|null, tools?: (() => void)|null,
 *     openElsewhere?: (() => void)|null, saveAsPdf?: (() => void)|null, annotate?: (() => void)|null },
 *     read each time the menu opens, so a getter may change what it offers
 *   start?: { page?: number, zoom?: number },
 *   steps?: { push: () => void, pop: () => void } | null,
 * }} options
 * @returns {{ el: HTMLElement, bar: HTMLElement, destroy(): void, finding: () => boolean, closeFind(o?): void,
 *   state(): { page: number, zoom: number }, setHandingOver(b: boolean): void, goToPage(n: number): void }}
 */
export function readerView({ doc, sizes, name, documentName = null, preview = false, actions, start = {}, steps = null }) {
  const count = sizes.length;
  let alive = true;

  // ---- The bar, and Find text's bar in its place ----
  const head = h('div', { class: 'reader-head' });
  const moreBtn = iconButton({ icon: 'more_vert', label: t('reader_more'), onClick: () => openMenu() });
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.setAttribute('aria-expanded', 'false');
  const bar = topBar({
    title: name,
    userTitle: true,
    onBack: () => actions.back(),
    line: 'always',
    actions: [
      { icon: 'search', label: t('redact_find'), onClick: () => openFind() },
      // Not in a preview: a finished PDF is only looked at.
      ...(actions.annotate ? [{ icon: 'edit_note', label: t('reader_annotate'), onClick: () => actions.annotate?.() }] : []),
    ],
  });
  bar.classList.add('reader-bar');
  bar.querySelector('.ui-topbar-actions').append(moreBtn);
  const findBtn = bar.actions[0];
  const annotateBtn = actions.annotate ? bar.actions[1] : null;
  head.append(bar);

  // ---- The note on a document shown as a PDF ----
  let note = null;
  let noteSave = null;
  if (documentName) {
    const save = actions.saveAsPdf
      ? button({ label: t('reader_save_as_pdf'), variant: 'text', cls: 'reader-note-save', onClick: () => actions.saveAsPdf() })
      : null;
    note = h('div', { class: 'reader-note', role: 'group' },
      h('p', { class: 'reader-note-text' }, t('reader_converted_note', documentName)), save);
    noteSave = save;
  }

  // ---- The pages ----
  const list = h('div', { class: 'reader-list' });
  const sizer = h('div', { class: 'reader-sizer' }, list);
  const scroll = h('div', { class: 'reader-scroll', tabindex: '0', role: 'region', 'aria-label': t('web_reader_pages') }, sizer);
  const pillText = h('span', { 'aria-hidden': 'true' });
  const pill = h('button', { type: 'button', class: 'ui-page-pill reader-pill', onClick: () => goToPageDialog() }, pillText);
  const searchBar = linearProgress({ value: 0, label: t('redact_find') });
  searchBar.classList.add('reader-searching');
  searchBar.hidden = true;
  const handing = linearProgress({ value: null });
  handing.classList.add('reader-handing');
  handing.hidden = true;
  const zoomIn = iconButton({ icon: 'zoom_in', label: t('reader_zoom_in'), variant: 'paper', onClick: () => zoomStep(true) });
  const zoomOut = iconButton({ icon: 'zoom_out', label: t('reader_zoom_out'), variant: 'paper', onClick: () => zoomStep(false) });
  // The screen reader's "Copy the text of this page" (a page action in the app): the page showing.
  const copyPageBtn = iconButton({ icon: 'content_copy', label: t('reader_copy_page'), variant: 'paper', onClick: () => selection.copyPage(pageShowing()) });
  const zoomButtons = h('div', { class: 'reader-zoom' }, zoomIn, zoomOut, copyPageBtn);
  const area = h('div', { class: 'reader-area' }, scroll, searchBar, handing, zoomButtons, h('div', { class: 'reader-pill-row' }, pill));
  // The action bar under the pages: Copy while text is selected, over the screen's Save PDF.
  const copyBtn = toolButton({ icon: 'content_copy', label: t('web_reader_copy'), cls: 'reader-copy', onClick: () => selection.copy() });
  const saveSlot = h('div', { class: 'reader-save' });
  const actionBar = bottomBar(copyBtn, saveSlot);
  actionBar.classList.add('reader-actions');
  copyBtn.hidden = true;
  saveSlot.hidden = true;
  actionBar.hidden = true;
  const el = h('div', { class: ['reader', preview ? 'reader--preview' : null] }, head, note, area, actionBar);

  // ---- Layout: the list in list pixels (CSS px at zoom 1) ----
  let W = 0;            // the page area's width and height, CSS px
  let H = 0;
  let itemWidth = 0;    // a page's width at zoom 1
  const widths = new Float64Array(count);
  const heights = new Float64Array(count);
  const tops = new Float64Array(count);
  let listHeight = 0;
  let zoom = Math.min(G.MAX_ZOOM, Math.max(G.MIN_ZOOM, start.zoom || 1));
  let pan = 0;          // screen px the content is moved left, zoomed in (scrollLeft)
  let listTop = 0;      // the list y at the top of the view
  let laidOut = false;
  let startPage = Math.min(Math.max(0, start.page ?? 0), count - 1);

  const layout = () => {
    itemWidth = Math.max(1, W - 2 * MARGIN);
    let y = MARGIN;
    for (let i = 0; i < count; i++) {
      const [w, hgt] = sizes[i];
      const own = pageWidth(w, hgt, itemWidth);
      widths[i] = own;
      heights[i] = Math.min(MAX_ITEM_HEIGHT, Math.max(1, (own * hgt) / w));
      tops[i] = y;
      y += heights[i] + MARGIN;
    }
    listHeight = y + PILL_ROOM;
  };

  /** Sizes the box, scales the list and scrolls to the model's zoom, pan and listTop. */
  const apply = () => {
    sizer.style.width = `${W * Math.max(1, zoom)}px`;
    sizer.style.height = `${listHeight * zoom}px`;
    const shift = zoom < 1 ? ((1 - zoom) * W) / 2 : 0;
    list.style.width = `${W}px`;
    list.style.height = `${listHeight}px`;
    list.style.transform = `translate(${shift}px, 0) scale(${zoom})`;
    list.style.setProperty('--reader-zoom', String(zoom));
    scroll.scrollLeft = zoom > 1 ? pan : 0;
    scroll.scrollTop = listTop * zoom;
    // As the browser kept them (the ends of the scroll).
    pan = zoom > 1 ? scroll.scrollLeft : 0;
    listTop = scroll.scrollTop / zoom;
    zoomIn.disabled = zoom >= G.MAX_ZOOM - 0.001;
    zoomOut.disabled = zoom <= G.MIN_ZOOM + 0.001;
    schedule();
  };

  /** The page items near the view, in list pixels from the top of the view. */
  const itemsInView = () => {
    const out = [];
    const bottom = listTop + H / zoom;
    for (let i = firstFrom(listTop); i < count && tops[i] < bottom; i++) out.push(G.item(i, tops[i] - listTop, heights[i]));
    return out;
  };

  /** The first page whose foot is below list height `y`. */
  const firstFrom = (y) => {
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid] + heights[mid] <= y) lo = mid + 1; else hi = mid;
    }
    return lo;
  };

  // ---- Go to page, and the pages showing (the pill) ----
  // The page Go to page went to, and where the list was left: the pill says that page while the
  // list stays there (a page near the end can't come to the top).
  let wentTo = null;
  const pageWentTo = () => (wentTo && Math.abs(scroll.scrollTop - wentTo.scrollTop) < 1 && wentTo.zoom === zoom ? wentTo.page : null);
  /** The page showing (0 for the first): where Find text searches from. */
  const pageShowing = () => {
    if (!laidOut) return startPage;
    return pageWentTo() ?? G.pageInView(itemsInView(), H / zoom) ?? firstFrom(listTop);
  };
  const pagesShowing = () => {
    const pages = G.pagesInView(itemsInView(), H / zoom);
    const asked = pageWentTo();
    if (pages && (asked == null || (asked >= pages.first && asked <= pages.last))) return pages;
    const one = pageShowing();
    return { first: one, last: one };
  };
  const renderPill = () => {
    const { first, last } = pagesShowing();
    const a = Math.min(Math.max(1, first + 1), count);
    const b = Math.min(Math.max(a, last + 1), count);
    pillText.textContent = b > a ? t('reader_pages_of', a, b, count) : t('reader_page_of', a, count);
    pill.setAttribute('aria-label', b > a ? t('reader_pages_of_spoken', a, b, count) : t('reader_page_of_spoken', a, count));
  };

  const goToPage = (n) => {
    const page = Math.min(Math.max(1, n), count) - 1;
    listTop = tops[page];
    apply();
    wentTo = { page, scrollTop: scroll.scrollTop, zoom };
    renderPill();
  };

  /** `text` with each decimal digit of any script (Unicode Nd) written as 0-9: its place in its row of ten. */
  const latinDigits = (text) => text.replace(/\p{Nd}/gu, (c) => {
    const code = c.codePointAt(0);
    let zero = code;
    while (code - zero < 9 && /^\p{Nd}$/u.test(String.fromCodePoint(zero - 1))) zero--;
    return String(code - zero);
  });

  const goToPageDialog = () => {
    if (!alive) return;
    const field = textField({
      label: t('reader_page_field', count),
      inputmode: 'numeric',
      autocomplete: 'off',
      onInput: (v) => {
        // Digits only, few enough for a number. The digits of another script (an Arabic or Hindi
        // keyboard's) count as 0-9, as they do in the app (isDigit, toIntOrNull).
        const digits = latinDigits(v).replace(/\D/g, '').slice(0, 9);
        if (digits !== v) field.setValue(digits);
      },
    });
    field.input.setAttribute('enterkeyhint', 'go');
    const valid = () => {
      const n = Number(field.value);
      return field.value !== '' && Number.isInteger(n) && n >= 1 && n <= count;
    };
    // Go is on only for a page of the PDF; Enter in the field goes there too.
    const answer = alertDialog({
      title: t('reader_go_to_page'), message: field, confirm: t('reader_go'), dismiss: t('cancel'), describe: false,
      canConfirm: valid, initialFocus: field.input,
    });
    answer.then((go) => {
      if (go && alive && valid()) goToPage(Number(field.value));
    });
  };

  // ---- Pages near the view: their elements and pictures ----
  /** Page index → { el, picture, tile, failed, marks } for the pages in the page now. */
  const shown = new Map();
  /** Pictures of pages no longer near the view: index → canvas, the oldest first. */
  const waiting = new Map();
  let waitingBytes = 0;

  const giveBack = (index, canvas) => {
    if (!canvas) return;
    canvas.remove();
    waiting.delete(index);
    waiting.set(index, canvas);
    waitingBytes += canvas.width * canvas.height * 4;
    for (const [i, c] of waiting) {
      if (waitingBytes <= WAITING_BYTES) break;
      waiting.delete(i);
      waitingBytes -= c.width * c.height * 4;
      freeCanvas(c);
    }
  };
  const takeWaiting = (index, w, hgt) => {
    const c = waiting.get(index);
    if (!c) return null;
    waiting.delete(index);
    waitingBytes -= c.width * c.height * 4;
    if (c.width === w && c.height === hgt) return c;
    freeCanvas(c);
    return null;
  };
  const clearWaiting = () => {
    for (const c of waiting.values()) freeCanvas(c);
    waiting.clear();
    waitingBytes = 0;
  };

  const pictureSize = (i) => G.baseSize(sizes[i][0], sizes[i][1], widths[i] * density());

  const makePage = (i) => {
    const pageEl = h('div', { class: 'reader-page', role: 'img', 'aria-label': t('reader_page_of_spoken', i + 1, count) });
    pageEl.style.left = `${MARGIN + (itemWidth - widths[i]) / 2}px`;
    pageEl.style.top = `${tops[i]}px`;
    pageEl.style.width = `${widths[i]}px`;
    pageEl.style.height = `${heights[i]}px`;
    // What Annotate added, Find text's marks, then the text selected.
    const ink = h('div', { class: 'reader-ink', 'aria-hidden': 'true' });
    const marks = h('div', { class: 'reader-marks', 'aria-hidden': 'true' });
    const selected = h('div', { class: 'reader-marks reader-selection', 'aria-hidden': 'true' });
    pageEl.append(ink, marks, selected);
    const rec = { el: pageEl, picture: null, tile: null, failed: false, marks, ink, selected };
    const [pw, ph] = pictureSize(i);
    const kept = takeWaiting(i, pw, ph);
    if (kept) setPicture(rec, kept);
    renderMarks(i, rec);
    drawInk(i, rec);
    return rec;
  };

  const setPicture = (rec, canvas) => {
    canvas.className = 'reader-picture';
    rec.picture = canvas;
    rec.el.prepend(canvas);
  };

  const dropPage = (i) => {
    const rec = shown.get(i);
    if (!rec) return;
    shown.delete(i);
    giveBack(i, rec.picture);
    freeCanvas(rec.tile?.canvas);
    for (const c of [...rec.ink.children]) freeCanvas(c);
    rec.el.remove();
    selection?.pageDropped(i);
  };

  const showFailed = (rec) => {
    rec.failed = true;
    freeCanvas(rec.tile?.canvas);
    rec.tile = null;
    if (!rec.el.querySelector('.reader-page-failed')) rec.el.append(h('p', { class: 'reader-page-failed' }, t('reader_page_failed')));
  };

  /** The pages near the view are in the page (a screen's height above and below), the others go. */
  const syncPages = () => {
    const span = H / zoom;
    const from = firstFrom(Math.max(0, listTop - span));
    const until = listTop + 2 * span;
    const want = new Set();
    for (let i = from; i < count && tops[i] < until; i++) want.add(i);
    for (const i of [...shown.keys()]) if (!want.has(i)) dropPage(i);
    for (const i of want) {
      if (!shown.has(i)) {
        const rec = makePage(i);
        shown.set(i, rec);
        list.append(rec.el);
        selection?.pageShown(i);
      }
    }
    pumpPictures();
  };

  // One page drawn at a time, the one nearest the middle of the view first.
  let drawing = null; // { index, task }
  const pumpPictures = () => {
    if (drawing || !alive) return;
    const middle = listTop + H / zoom / 2;
    let best = -1;
    let bestDistance = Infinity;
    for (const [i, rec] of shown) {
      if (rec.picture || rec.failed) continue;
      const d = Math.abs(tops[i] + heights[i] / 2 - middle);
      if (d < bestDistance) {
        best = i;
        bestDistance = d;
      }
    }
    if (best < 0) return;
    const [pw, ph] = pictureSize(best);
    const job = { index: best, cancelled: false, task: null };
    drawing = job;
    drawPart(best, pw, ph, pw / sizes[best][0], 0, 0, job).then((canvas) => {
      const rec = shown.get(best);
      if (!alive) freeCanvas(canvas);
      else if (rec && !rec.picture && widths[best] && pictureSize(best)[0] === pw) setPicture(rec, canvas);
      else giveBack(best, canvas);
    }, (e) => {
      const rec = shown.get(best);
      if (alive && rec && !(e instanceof CancelledError) && !job.cancelled) showFailed(rec);
    }).finally(() => {
      if (drawing === job) drawing = null;
      if (alive) {
        pumpPictures();
        scheduleTiles();
      }
    });
  };

  /**
   * Page `index` drawn `w` × `hgt` pixels on white, `scale` pixels to the point, from `left`, `top`
   * pixels into it. Rejects CancelledError when `job` is cancelled.
   */
  const drawPart = async (index, w, hgt, scale, left, top, job) => {
    const page = await doc.getPage(index + 1);
    if (job.cancelled || !alive) throw new CancelledError();
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, hgt);
    // With alpha, as an opaque canvas makes Chromium smooth text with coloured fringes; white first.
    const ctx = canvas.getContext('2d', { alpha: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const viewport = page.getViewport({ scale });
    try {
      const task = page.render({
        canvas,
        viewport,
        background: '#ffffff',
        ...(left || top ? { transform: [1, 0, 0, 1, -left, -top] } : {}),
      });
      job.task = task;
      await task.promise;
    } catch (e) {
      freeCanvas(canvas);
      if (job.cancelled || e?.name === 'RenderingCancelledException') throw new CancelledError();
      throw e;
    } finally {
      try {
        page.cleanup();
      } catch {
        // The PDF was closed meanwhile.
      }
    }
    if (job.cancelled || !alive) {
      freeCanvas(canvas);
      throw new CancelledError();
    }
    return canvas;
  };

  // ---- The sharp parts, drawn once the pages stop moving ----
  let tileTimer = 0;
  let tiling = null;
  const scheduleTiles = () => {
    clearTimeout(tileTimer);
    tileTimer = setTimeout(() => drawTiles(), TILE_DELAY_MS);
  };

  const drawTiles = async () => {
    if (!alive || tiling || drawing) return;
    const d = density();
    const screenPan = G.clampPan(pan, zoom, W);
    for (const [i, rec] of shown) {
      if (rec.failed) continue;
      const it = G.item(i, (tops[i] - listTop) * d, heights[i] * d);
      const ownLeft = (MARGIN + (itemWidth - widths[i]) / 2) * d;
      const ownWidth = widths[i] * d;
      const showsAt = tops[i] - listTop < H / zoom && tops[i] + heights[i] - listTop > 0;
      const [pictureWidth] = pictureSize(i);
      if (!showsAt || ownWidth * zoom <= 1.05 * pictureWidth) {
        if (rec.tile) {
          freeCanvas(rec.tile.canvas);
          rec.tile = null;
        }
        continue;
      }
      if (rec.tile && rec.tile.ownWidth === ownWidth && G.serves(rec.tile.tile, it, ownLeft, ownWidth, zoom, screenPan * d, W * d, H * d)) continue;
      const tile = G.tile(it, ownLeft, ownWidth, zoom, screenPan * d, W * d, H * d);
      if (!tile) continue;
      const scale = (tile.scale * ownWidth) / sizes[i][0];
      const job = { index: i, cancelled: false, task: null };
      tiling = job;
      let canvas = null;
      try {
        canvas = await drawPart(i, tile.pixelWidth, tile.pixelHeight, scale, tile.pixelLeft, tile.pixelTop, job);
      } catch {
        canvas = null;
      } finally {
        if (tiling === job) tiling = null;
      }
      if (!alive) {
        freeCanvas(canvas);
        return;
      }
      const now = shown.get(i);
      if (!canvas || now !== rec || rec.failed) {
        freeCanvas(canvas);
        continue;
      }
      canvas.className = 'reader-tile';
      canvas.style.left = `${tile.left / d}px`;
      canvas.style.top = `${tile.top / d}px`;
      canvas.style.width = `${tile.width / d}px`;
      canvas.style.height = `${tile.height / d}px`;
      freeCanvas(rec.tile?.canvas);
      rec.tile = { canvas, tile, ownWidth };
      // Over the picture, under what was added and the marks.
      rec.ink.before(canvas);
    }
  };

  // ---- Keeping up with the scroll ----
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!alive || !laidOut) return;
      syncPages();
      renderPill();
      scheduleTiles();
      selection?.moved();
    });
  };
  scroll.addEventListener('scroll', () => {
    // Not while out of the page (a result screen in its place), which scrolls it back to the start.
    if (!laidOut || !scroll.isConnected || !scroll.clientHeight) return;
    pan = zoom > 1 ? scroll.scrollLeft : 0;
    listTop = scroll.scrollTop / zoom;
    schedule();
  }, { passive: true });

  // ---- Zoom ----
  let animation = 0;
  const stopAnimation = () => {
    cancelAnimationFrame(animation);
    animation = 0;
  };

  /** Zooms to `target` about the point (fx, fy) of the page area, at once. */
  const zoomTo = (target, fx, fy) => {
    const z = G.zoomAbout(zoom, G.clampPan(pan, zoom, W), target / zoom, fx, fy, W);
    listTop += z.scrollBy;
    // The screen's width is exactly 1, with nothing moved sideways.
    if (target === 1) {
      zoom = 1;
      pan = 0;
    } else {
      zoom = z.zoom;
      pan = z.panX;
    }
    apply();
  };

  /** Zooms to `target` about (fx, fy) over a moment (at once with reduced motion). */
  const animateZoom = (target, fx, fy) => {
    stopAnimation();
    const from = zoom;
    if (prefersReducedMotion()) {
      zoomTo(target, fx, fy);
      return;
    }
    const began = performance.now();
    const stepFrame = (now) => {
      const f = Math.min(1, (now - began) / ZOOM_MS);
      // Ease out, as the app's spring settles.
      const eased = 1 - (1 - f) ** 3;
      zoomTo(f >= 1 ? target : from + (target - from) * eased, fx, fy);
      animation = f < 1 ? requestAnimationFrame(stepFrame) : 0;
    };
    animation = requestAnimationFrame(stepFrame);
  };

  /** Zoom in or out to the next step, about the middle of the view. */
  const zoomStep = (larger) => {
    const target = larger ? ZOOM_STEPS.find((s) => s > zoom + 0.01) : [...ZOOM_STEPS].reverse().find((s) => s < zoom - 0.01);
    if (target == null) return;
    stopAnimation();
    zoomTo(target, W / 2, H / 2);
    renderPill();
  };

  /** Double tap: 2.5× about the spot, or back to the screen's width. */
  const doubleTap = (fx, fy) => animateZoom(Math.abs(zoom - 1) < 0.05 ? G.DOUBLE_TAP_ZOOM : 1, fx, fy);

  const pointIn = (clientX, clientY) => {
    const r = area.getBoundingClientRect();
    return [clientX - r.left, clientY - r.top];
  };

  // Two fingers zoom and move the pages; let go near the screen's width, it is exactly that.
  let pinch = null;
  let lastTap = null;
  let tapStart = null;
  let lastTouch = 0;
  const touches = (e) => [...e.touches].map((tc) => pointIn(tc.clientX, tc.clientY));
  scroll.addEventListener('touchstart', (e) => {
    lastTouch = Date.now();
    if (e.touches.length >= 2) {
      stopAnimation();
      const [a, b] = touches(e);
      pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]), centre: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
      tapStart = null;
      lastTap = null;
    } else if (e.touches.length === 1 && !pinch) {
      const [p] = touches(e);
      tapStart = { at: p, time: Date.now() };
    }
  }, { passive: true });
  scroll.addEventListener('touchmove', (e) => {
    if (tapStart && e.touches.length === 1) {
      const [p] = touches(e);
      if (Math.hypot(p[0] - tapStart.at[0], p[1] - tapStart.at[1]) > 10) tapStart = null;
    }
    if (!pinch || e.touches.length < 2) return;
    if (e.cancelable) e.preventDefault();
    const [a, b] = touches(e);
    const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const centre = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const factor = pinch.distance > 0 ? distance / pinch.distance : 1;
    const moved = [centre[0] - pinch.centre[0], centre[1] - pinch.centre[1]];
    const zoomNow = zoom;
    // About where the fingers are now, the pages moved as far as they moved.
    const z = G.zoomAbout(zoomNow, G.clampPan(pan, zoomNow, W) - moved[0], factor, centre[0], centre[1], W);
    zoom = z.zoom;
    pan = z.panX;
    listTop += z.scrollBy - moved[1] / zoomNow;
    pinch = { distance, centre };
    apply();
  }, { passive: false });
  const touchEnd = (e) => {
    lastTouch = Date.now();
    if (pinch && e.touches.length === 0) {
      const { centre } = pinch;
      pinch = null;
      if (Math.abs(zoom - 1) < 0.05 && zoom !== 1) zoomTo(1, centre[0], centre[1]);
      return;
    }
    if (pinch || e.touches.length || !tapStart) return;
    const tap = tapStart;
    tapStart = null;
    if (Date.now() - tap.time > 500) return;
    if (lastTap && tap.time - lastTap.time < DOUBLE_TAP_MS && Math.hypot(tap.at[0] - lastTap.at[0], tap.at[1] - lastTap.at[1]) < DOUBLE_TAP_SLOP) {
      lastTap = null;
      if (e.cancelable) e.preventDefault();
      doubleTap(tap.at[0], tap.at[1]);
    } else {
      lastTap = tap;
    }
  };
  scroll.addEventListener('touchend', touchEnd, { passive: false });
  scroll.addEventListener('touchcancel', () => {
    pinch = null;
    tapStart = null;
  }, { passive: true });
  // Safari's own pinch zoom of the page: the pages zoom instead.
  const noGesture = (e) => e.preventDefault();
  scroll.addEventListener('gesturestart', noGesture);
  // With a mouse, a double click.
  scroll.addEventListener('dblclick', (e) => {
    if (Date.now() - lastTouch < 800) return;
    const [x, y] = pointIn(e.clientX, e.clientY);
    doubleTap(x, y);
  });
  // Ctrl (or ⌘) and the wheel, or a touchpad's pinch, zoom about the pointer.
  scroll.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    stopAnimation();
    const unit = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 0.5 : 0.0025;
    const factor = Math.min(2, Math.max(0.5, Math.exp(-e.deltaY * unit)));
    const [x, y] = pointIn(e.clientX, e.clientY);
    zoomTo(zoom * factor, x, y);
  }, { passive: false });

  // Keys: Ctrl (⌘) with + and − zoom, with 0 back to the screen's width, with F Find text.
  const onKey = (e) => {
    if (!alive || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    // A dialog over the reader has the keys (a preview is a dialog of its own).
    const top = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (top && !top.contains(el)) return;
    const inField = e.target instanceof HTMLElement && e.target.matches('input, textarea');
    if (e.key === '+' || e.key === '=') zoomStep(true);
    else if (e.key === '-' || e.key === '_') zoomStep(false);
    else if (e.key === '0') {
      stopAnimation();
      zoomTo(1, W / 2, H / 2);
    } else if ((e.key === 'f' || e.key === 'F') && !e.shiftKey && !inField && !finding) openFind();
    else return;
    e.preventDefault();
  };
  el.addEventListener('keydown', onKey);

  // ---- Laid out once the area has its size, and again when it changes ----
  const relayout = () => {
    const w = scroll.clientWidth;
    const hgt = scroll.clientHeight;
    if (!w || !hgt) return;
    if (laidOut && w === W && hgt === H) return;
    const anchor = laidOut ? pageShowing() : startPage;
    const within = laidOut && heights[anchor] ? (listTop - tops[anchor]) / heights[anchor] : 0;
    const widthChanged = w !== W;
    W = w;
    H = hgt;
    layout();
    if (widthChanged) {
      // The pictures are of another width: drawn again.
      for (const i of [...shown.keys()]) dropPage(i);
      clearWaiting();
    }
    // At first, the page asked for at the top (the first with the margin above it, as the app's list starts).
    listTop = laidOut ? tops[anchor] + within * heights[anchor] : anchor > 0 ? tops[anchor] : 0;
    laidOut = true;
    apply();
    syncPages();
    renderPill();
  };
  const resizing = new ResizeObserver(() => relayout());
  resizing.observe(scroll);
  requestAnimationFrame(() => relayout());

  // ---- Text selected (select.js), what Annotate added, and the action bar ----
  const geo = {
    /** Where the point (x, y) of page `i` (points on it as shown) is in the page area. */
    toArea(i, x, y) {
      const lx = MARGIN + (itemWidth - widths[i]) / 2 + (x / sizes[i][0]) * widths[i];
      const ly = tops[i] + (y / sizes[i][1]) * heights[i];
      return [lx * zoom - G.clampPan(pan, zoom, W), (ly - listTop) * zoom];
    },
    /**
     * The page under the point (x, y) of the page area, and the point on it (points), with how many
     * points a screen pixel is there. With `nearest` (a handle dragged), also the page level with it
     * beside it, or the nearest page when it is between two or past the last; without it, a point
     * beside the pages is on none.
     */
    pageUnder(x, y, nearest) {
      if (!laidOut || !count) return null;
      const lx = (x + G.clampPan(pan, zoom, W)) / zoom;
      const ly = y / zoom + listTop;
      let i = firstFrom(ly);
      if (ly < tops[i]) {
        if (!nearest) return null;
        if (i > 0 && ly - (tops[i - 1] + heights[i - 1]) < tops[i] - ly) i -= 1;
      } else if (ly > tops[i] + heights[i] && !nearest) {
        return null;
      }
      const left = MARGIN + (itemWidth - widths[i]) / 2;
      if (!nearest && (lx < left || lx >= left + widths[i])) return null;
      const perList = sizes[i][0] / widths[i];
      return { page: i, x: (lx - left) * perList, y: ((ly - tops[i]) * sizes[i][1]) / heights[i], perPixel: perList / zoom };
    },
    height: () => H,
    /** Scrolls the pages `dy` screen pixels on (back, when negative). */
    scrollBy(dy) {
      listTop += dy / zoom;
      apply();
    },
  };

  const updateActionBar = () => {
    actionBar.hidden = copyBtn.hidden && saveSlot.hidden;
  };

  const selection = textSelection({
    doc,
    count,
    sizes,
    area,
    scroll,
    geo,
    pageLayer: (i) => shown.get(i)?.selected ?? null,
    onChange: (selecting) => {
      if (!alive) return;
      copyBtn.hidden = !selecting;
      updateActionBar();
      if (!selecting) return;
      // Text just selected low on the screen: the bar with Copy makes the page area shorter, so the
      // pages move up until the end handle shows above the bar and can be taken.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        relayout();
        const end = alive ? selection.endHandle() : null;
        const over = end ? end[1] + 24 - H : 0;
        if (over > 0) geo.scrollBy(over);
      }));
    },
  });

  // Escape lets go of the text selected first (before closing Find text); Ctrl+C copies it.
  el.addEventListener('keydown', (e) => {
    if (!alive || !selection.active() || e.isComposing || e.defaultPrevented) return;
    const top = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (top && !top.contains(el)) return;
    const inField = e.target instanceof HTMLElement && e.target.matches('input, textarea');
    if (e.key === 'Escape') {
      e.preventDefault();
      selection.letGo();
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'c' || e.key === 'C') && !inField) {
      e.preventDefault();
      selection.copy();
    }
  });

  /**
   * Draws what Annotate added (the painter's) on page `i`, as the PDF will have it: the highlighter's
   * strokes on a picture of their own multiplied with the page (as the PDF multiplies them), under
   * the rest.
   */
  let inkPainter = null;
  function drawInk(i, rec = shown.get(i)) {
    if (!rec) return;
    const [pw, ph] = pictureSize(i);
    ['highlight', 'ink'].forEach((layer, k) => {
      const old = rec.ink.children[k] ?? null;
      let canvas = old;
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.className = `reader-ink-picture reader-ink-picture--${layer}`;
        canvas.width = 0;
        canvas.height = 0;
        rec.ink.append(canvas);
      }
      const g = canvas.getContext('2d');
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, pw, ph);
      g.scale(pw / sizes[i][0], ph / sizes[i][1]);
      // Nothing to draw: the picture keeps no pixels.
      if (!inkPainter || !inkPainter(g, i, layer === 'highlight')) {
        canvas.width = 0;
        canvas.height = 0;
      }
    });
  }

  // ---- More ----
  const openMenu = () => {
    if (!alive) return;
    const items = [];
    const add = (labelKey, iconName, act) => { if (act) items.push({ label: t(labelKey), icon: iconName, onClick: act }); };
    add('reader_save_as_pdf', 'picture_as_pdf', actions.saveAsPdf);
    add('share', 'share', actions.share);
    add('print', 'print', actions.print);
    add('reader_tools', 'apps', actions.tools);
    add('reader_go_to_page', 'pageview', () => goToPageDialog());
    add('reader_open_elsewhere', 'open_in_new', actions.openElsewhere);
    menu(moreBtn, items);
  };

  // ---- Find text ----
  let finding = false;
  let found = makeFound();
  let searchId = 0;
  let searchAbort = null;
  let lastMoves = 0;
  // As Redact PDF's Find text: what is looked for (a name, often) goes to no spelling service.
  const findField = textField({ placeholder: t('reader_find_hint'), compact: true, autocomplete: 'off', spellcheck: false, onEnter: () => runSearch() });
  findField.input.setAttribute('autocorrect', 'off');
  findField.input.setAttribute('autocapitalize', 'off');
  findField.classList.add('reader-find-field');
  findField.input.setAttribute('aria-label', t('reader_find_hint'));
  findField.input.setAttribute('enterkeyhint', 'search');
  // Escape closes the search, as Back does, wherever the focus is in the reader (once nothing is selected).
  el.addEventListener('keydown', (e) => {
    if (!alive || !finding || e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
    // A dialog over the reader has the keys (a preview is a dialog of its own).
    const top = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (top && !top.contains(el)) return;
    e.preventDefault();
    closeFind();
  });
  const countText = h('span', { 'aria-hidden': 'true' });
  const countSpoken = h('span', { class: 'visually-hidden' });
  const countEl = h('span', { class: 'reader-find-count', role: 'status' }, countText, countSpoken);
  const prevBtn = iconButton({ icon: 'keyboard_arrow_up', label: t('reader_find_previous'), onClick: () => moveMatch(-1) });
  const nextBtn = iconButton({ icon: 'keyboard_arrow_down', label: t('reader_find_next'), onClick: () => moveMatch(1) });
  const findBar = topBar({ onBack: () => closeFind(), backLabel: t('reader_find_close'), line: 'always' });
  findBar.classList.add('reader-bar', 'reader-findbar');
  findBar.setAttribute('role', 'search');
  findBar.querySelector('.ui-topbar-titles').replaceWith(h('div', { class: 'reader-find-box' }, findField));
  findBar.querySelector('.ui-topbar-actions').append(countEl, prevBtn, nextBtn);

  const renderCount = () => {
    const has = found.matches.length > 0 && found.current >= 0;
    countEl.hidden = !has;
    prevBtn.hidden = !has;
    nextBtn.hidden = !has;
    const text = has ? t('web_reader_find_count', found.current + 1, found.matches.length) : '';
    const spoken = has ? t('reader_find_count_spoken', found.current + 1, found.matches.length) : '';
    if (countText.textContent !== text) countText.textContent = text;
    if (countSpoken.textContent !== spoken) countSpoken.textContent = spoken;
  };

  /** Find text's matches drawn on page `i`: the match marked in orange, the others in yellow. */
  const renderMarks = (i, rec = shown.get(i)) => {
    if (!rec) return;
    const boxes = [];
    found.matches.forEach((m, k) => {
      if (m[0].page !== i) return;
      for (const b of m) {
        const mark = h('div', { class: ['reader-match', k === found.current ? 'is-current' : null] });
        mark.style.left = `${b.left * 100}%`;
        mark.style.top = `${b.top * 100}%`;
        mark.style.width = `${(b.right - b.left) * 100}%`;
        mark.style.height = `${(b.bottom - b.top) * 100}%`;
        boxes.push(mark);
      }
    });
    rec.marks.replaceChildren(...boxes);
  };

  const renderFound = () => {
    if (!alive) return;
    renderCount();
    searchBar.hidden = !(finding && found.searching);
    if (found.searching) searchBar.setValue(found.pagesDone / Math.max(1, count));
    for (const i of shown.keys()) renderMarks(i);
    if (found.moves !== lastMoves) {
      lastMoves = found.moves;
      const box = found.matches[found.current]?.[0];
      if (box) showMatch(box);
    }
  };

  /** The match marked shown a third of the way down and, zoomed in, a quarter of the screen in from the left. */
  const showMatch = (box) => {
    const i = box.page;
    if (!(i >= 0 && i < count) || !laidOut) return;
    listTop = tops[i] + box.top * heights[i] - H / zoom / 3;
    if (zoom > 1) {
      const left = MARGIN + (itemWidth - widths[i]) / 2 + box.left * widths[i];
      pan = G.clampPan(left * zoom - W / 4, zoom, W);
    }
    apply();
  };

  const stopSearch = () => {
    searchId++;
    searchAbort?.abort();
    searchAbort = null;
  };

  /** Searches for what is typed, from the page showing (an empty field clears). */
  const runSearch = async () => {
    const query = findField.value;
    const from = pageShowing();
    stopSearch();
    const mine = searchId;
    if (!query.trim()) {
      found = makeFound({ moves: found.moves });
      renderFound();
      return;
    }
    // The pages, not the on-screen keyboard, show what was found: on a touch screen the keyboard
    // goes; with a keyboard and mouse the focus stays in the field, for Enter again or Escape.
    if (matchMedia('(pointer: coarse)').matches) findField.input.blur();
    const controller = new AbortController();
    searchAbort = controller;
    found = makeFound({ query, searching: true, moves: found.moves });
    renderFound();
    try {
      const engine = await import('../../engine/reader/search.js');
      if (mine !== searchId) return;
      if (!engine.searchable(query)) {
        found = makeFound({ query, moves: found.moves });
        renderFound();
        snackbar(t('reader_find_none'));
        return;
      }
      for (const chunk of chunks(Math.min(Math.max(0, from), count - 1), count)) {
        const r = await engine.findOnPages(doc, query, chunk, { signal: controller.signal });
        // Stopped, or replaced, while the pages were read: nothing of it is shown.
        if (mine !== searchId || !alive) return;
        const merged = merge(found, chunk, r.matches, r.unread.length);
        found = merged.found;
        renderFound();
        if (merged.capped) {
          snackbar(t('reader_find_capped', MAX_MATCHES));
          return;
        }
      }
      found = { ...found, searching: false };
      renderFound();
      if (!found.matches.length) snackbar(t('reader_find_none'));
      if (found.unread > 0) snackbar(tp('reader_find_unread', found.unread));
    } catch (e) {
      if (mine !== searchId || !alive || e instanceof CancelledError || e?.name === 'CancelledError') return;
      found = makeFound({ query, moves: found.moves });
      renderFound();
      snackbar(t('redact_find_failed'));
    }
  };

  const moveMatch = (by) => {
    found = stepFound(found, by);
    renderFound();
  };

  function openFind() {
    if (finding || !alive) return;
    finding = true;
    bar.replaceWith(findBar);
    renderCount();
    findField.focus();
    steps?.push();
  }

  /** Closes Find text's bar and clears its matches; fromHistory: the browser's Back did, its step is gone. */
  function closeFind({ fromHistory = false } = {}) {
    if (!finding) return;
    finding = false;
    stopSearch();
    findField.setValue('');
    found = makeFound({ moves: found.moves });
    lastMoves = found.moves;
    renderFound();
    findBar.replaceWith(bar);
    findBtn.focus({ preventScroll: true });
    if (!fromHistory) steps?.pop();
  }

  const api = {
    el,
    get bar() { return finding ? findBar : bar; },
    finding: () => finding,
    closeFind,
    goToPage,
    state: () => ({ page: pageShowing(), zoom }),
    setHandingOver(b) { handing.hidden = !b; },
    /** Annotate's button in the bar (null in a preview). */
    annotateButton: annotateBtn,
    /** Text is selected. */
    selecting: () => selection.active(),
    /** Lets go of the text selected (Annotate, Back). */
    letGoSelection: () => selection.letGo(),
    /**
     * The screen's Save PDF on the action bar, under Copy (null: none). While there is one, the
     * note's Save as PDF hides: Save PDF saves the PDF with what was added.
     */
    setSave(saveButton) {
      saveSlot.replaceChildren(...(saveButton ? [saveButton] : []));
      saveSlot.hidden = !saveButton;
      if (noteSave) noteSave.hidden = !!saveButton;
      updateActionBar();
    },
    /**
     * What Annotate added, drawn on the pages: painter(context, page, highlighters) draws in points
     * the highlighter's strokes (highlighters true) or everything else, true when it drew anything;
     * null for none.
     */
    setInk(painter) {
      inkPainter = painter;
      for (const i of shown.keys()) drawInk(i);
    },
    /** Draws what was added again (it changed). */
    redrawInk() {
      for (const i of shown.keys()) drawInk(i);
    },
    /** Back in the page after a result screen took its place: where it was, as it was. */
    reattached() {
      if (!alive || !laidOut) return;
      apply();
      renderPill();
    },
    /** For tests and the screen: what the pill says, the zoom, the page showing. */
    debug: () => ({ zoom, pan, listTop, page: pageShowing(), pill: pillText.textContent, found, selection: selection.state() }),
    /** For tests: where page `i`'s point (x, y) in points is on the screen (client pixels). */
    clientPoint(i, x, y) {
      const r = area.getBoundingClientRect();
      const [ax, ay] = geo.toArea(i, x, y);
      return [r.left + ax, r.top + ay];
    },
    destroy() {
      if (!alive) return;
      alive = false;
      stopSearch();
      stopAnimation();
      cancelAnimationFrame(frame);
      clearTimeout(tileTimer);
      resizing.disconnect();
      selection.destroy();
      for (const job of [drawing, tiling]) {
        if (!job) continue;
        job.cancelled = true;
        try { job.task?.cancel(); } catch { /* done already */ }
      }
      for (const i of [...shown.keys()]) dropPage(i);
      clearWaiting();
    },
  };
  // Tests read the view's state through its element.
  el.readerView = api;
  return api;
}
