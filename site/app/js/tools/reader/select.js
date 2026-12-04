// Text selected on the reader's pages (the app's ReaderSelection with its part of ReaderPages): a
// long press on a word selects it, and with a mouse a drag selects from where it started to where
// it is; a round handle hangs under each end, to drag that end glyph by glyph, onto other pages too,
// the pages scrolling when it is held near their top or bottom. Copy puts the text on the
// clipboard, as PDF to images or text writes it, and lets go. A tap or click elsewhere, Escape,
// Annotate and Back let go too. The arithmetic is engine/reader/selection.js's (TextSelection.kt);
// the pages' text is read with engine/reader/text.js, only for the pages the selection needs.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { snackbar } from '../../core/ui.js';
import * as S from '../../engine/reader/selection.js';

/** How far from a long press a word is still taken, in CSS pixels on the screen. */
const PRESS_REACH = 8;
/** How long a finger held still is a long press. */
const PRESS_MS = 500;
/** A finger that moves more than this is no press. */
const TOUCH_SLOP = 10;
/** A mouse that moves more than this, button down, starts a selection. */
const MOUSE_SLOP = 3;
/** A handle: a filled circle this big, its centre this far under the end it hangs from. */
export const HANDLE_RADIUS = 9;
export const HANDLE_HANG = 12;
// A finger down within 24 px of a handle's centre takes it: each handle is a 48 px round target (reader.css).
/** A handle held this near the top or bottom of the page area scrolls the pages. */
const SCROLL_EDGE = 56;

/**
 * Makes the selection of a reader view.
 * @param {{
 *   doc: object, count: number, sizes: number[][], area: HTMLElement, scroll: HTMLElement,
 *   geo: {
 *     pageUnder(x: number, y: number, nearest: boolean): ({ page: number, x: number, y: number, perPixel: number }|null),
 *     toArea(page: number, x: number, y: number): [number, number],
 *     height(): number, scrollBy(dy: number): void,
 *   },
 *   pageLayer(page: number): (HTMLElement|null),
 *   onChange(active: boolean): void,
 * }} options
 */
export function textSelection({ doc, count, sizes, area, scroll, geo, pageLayer, onChange }) {
  let alive = true;
  let anchor = null;   // the end that stays put while the other is dragged
  let moving = null;   // the end a handle moves
  let dragging = false;
  let heldAt = null;   // { page, x, y }: where the dragged end waits for its page's text
  let generation = 0;  // a new selection, or letting go: what was being read for the old one is dropped
  let wasActive = false;
  /** Page → its text ({ glyphs }), the promise of it, or 'failed'. */
  const texts = new Map();
  let engine = null;

  const active = () => !!anchor && !!moving;
  const ends = () => (active() ? (S.comparePlaces(anchor, moving) <= 0 ? [anchor, moving] : [moving, anchor]) : null);
  const textOf = (page) => {
    const v = texts.get(page);
    return v && typeof v === 'object' && Array.isArray(v.glyphs) ? v : null;
  };

  /** Page `page`'s text: read once (null where it can't be read). */
  const read = (page) => {
    const had = texts.get(page);
    if (had === 'failed') return Promise.resolve(null);
    if (had) return Promise.resolve(had);
    const promise = (async () => {
      engine ??= await import('../../engine/reader/text.js');
      const pdfPage = await doc.getPage(page + 1);
      try {
        return await engine.readPageText(pdfPage);
      } finally {
        try {
          pdfPage.cleanup();
        } catch {
          // The PDF was closed meanwhile.
        }
      }
    })().then((text) => {
      if (texts.get(page) === promise) texts.set(page, text);
      return text;
    }, () => {
      if (texts.get(page) === promise) texts.set(page, 'failed');
      return null;
    });
    texts.set(page, promise);
    return promise;
  };

  // ---- Drawn: the boxes on the pages, and the handles over them ----

  const handles = [true, false].map((startEnd) => {
    const el = h('div', { class: 'reader-handle', 'aria-hidden': 'true' }, h('span', { class: 'reader-handle-dot' }));
    el.hidden = true;
    el.addEventListener('pointerdown', (e) => takeHandle(e, startEnd));
    area.append(el);
    return el;
  });

  /** The boxes of the text selected on page `page`, in its layer. */
  const renderPage = (page) => {
    const layer = pageLayer(page);
    if (!layer) return;
    const e = ends();
    const glyphs = textOf(page);
    const range = e && glyphs ? S.onPage(e[0], e[1], page, glyphs.glyphs.length) : null;
    if (e && !glyphs && page >= e[0].page && page <= e[1].page) need(page);
    const [w, hgt] = sizes[page];
    const boxes = range ? S.lineBoxes(glyphs, range).map((b) => {
      const box = h('div', { class: 'reader-selected' });
      box.style.left = `${(b.left / w) * 100}%`;
      box.style.top = `${(b.top / hgt) * 100}%`;
      box.style.width = `${((b.right - b.left) / w) * 100}%`;
      box.style.height = `${((b.bottom - b.top) / hgt) * 100}%`;
      return box;
    }) : [];
    layer.replaceChildren(...boxes);
  };

  /** Where a handle's centre is in the page area, or null while its page's text isn't read. */
  const handleCentre = (startEnd) => {
    const e = ends();
    if (!e) return null;
    const at = startEnd ? e[0] : e[1];
    const glyphs = textOf(at.page);
    if (!glyphs || !glyphs.glyphs[at.glyph]) return null;
    const [x, y] = startEnd ? S.startHandle(glyphs, at.glyph) : S.endHandle(glyphs, at.glyph);
    const [ax, ay] = geo.toArea(at.page, x, y);
    return [ax, ay + HANDLE_HANG];
  };

  /** The handles where the ends are now (called as the pages move). */
  const renderHandles = () => {
    handles.forEach((el, k) => {
      const centre = handleCentre(k === 0);
      el.hidden = !centre;
      if (centre) el.style.transform = `translate(${centre[0]}px, ${centre[1]}px)`;
    });
  };

  const renderAll = () => {
    for (let page = 0; page < count; page++) if (pageLayer(page)) renderPage(page);
    renderHandles();
  };

  const changed = () => {
    renderAll();
    const now = active();
    if (now !== wasActive) {
      wasActive = now;
      onChange?.(now);
    }
  };

  /** Reads page `page`'s text for the selection, then draws it (and moves an end waiting for it). */
  const need = (page) => {
    if (texts.has(page)) return;
    const mine = generation;
    read(page).then((text) => {
      if (!alive || mine !== generation || !active()) return;
      if (text && heldAt?.page === page && dragging) dragTo(page, heldAt.x, heldAt.y);
      else changed();
    });
  };

  // ---- Selecting ----

  /**
   * A long press at (x, y) on page `page` (points), a word within `reach` points taken: the word
   * there is selected. On a page without text, or one whose text can't be read, the user is told;
   * on blank paper of a page with text, nothing happens.
   */
  const select = async (page, x, y, reach) => {
    const mine = ++generation;
    const text = await read(page);
    if (!alive || mine !== generation) return;
    const word = text ? S.wordAt(text, x, y, reach) : null;
    if (!word) {
      if (!text || !text.glyphs.length) snackbar(t('reader_no_text'));
      return;
    }
    dragging = false;
    heldAt = null;
    forgetAllBut(page);
    anchor = S.place(page, word.first);
    moving = S.place(page, word.last);
    changed();
  };

  /** Lets go of the selection (a tap, Escape, Copy done, Annotate). */
  const letGo = () => {
    generation++;
    anchor = null;
    moving = null;
    dragging = false;
    heldAt = null;
    stopEdge();
    forgetAllBut(-1);
    changed();
  };

  /** Keeps only page `keep`'s text (and those being read go too). */
  const forgetAllBut = (keep) => {
    for (const page of [...texts.keys()]) if (page !== keep) texts.delete(page);
  };

  /** The dragged end goes to the glyph a handle held at (x, y) on page `page` stands on. */
  const dragTo = (page, x, y) => {
    if (!dragging || !active()) return;
    const text = textOf(page);
    if (!text) {
      // Read first; the end goes there once it is.
      heldAt = { page, x, y };
      if (texts.get(page) !== 'failed') need(page);
      return;
    }
    heldAt = null;
    const glyph = S.glyphNear(text, x, y);
    if (glyph == null) return;
    if (!S.samePlace(moving, S.place(page, glyph))) {
      moving = S.place(page, glyph);
      changed();
    }
  };

  // ---- Dragging a handle, or the mouse, and the pages scrolling at the edges ----

  let drag = null;     // { pointer, grab: [dx, dy], at: [x, y] } in area pixels
  let edgeFrame = 0;
  let edgeTime = 0;

  const areaPoint = (e) => {
    const r = area.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const follow = () => {
    if (!drag) return;
    const point = geo.pageUnder(drag.at[0] + drag.grab[0], drag.at[1] + drag.grab[1], true);
    if (point) dragTo(point.page, point.x, point.y);
  };

  /** Near the top or bottom, the pages scroll under the finger each frame, up to a screen's height a second at the very edge. */
  const edgeStep = (now) => {
    edgeFrame = 0;
    if (!drag || !alive) return;
    const height = geo.height();
    const y = drag.at[1];
    const over = y < SCROLL_EDGE ? -(SCROLL_EDGE - y) : y > height - SCROLL_EDGE ? y - (height - SCROLL_EDGE) : 0;
    const elapsed = edgeTime ? Math.min(50, now - edgeTime) : 16;
    edgeTime = now;
    if (over) {
      const speed = (Math.min(1, Math.abs(over) / SCROLL_EDGE) * height) / 1000;
      geo.scrollBy(Math.sign(over) * speed * elapsed);
      follow();
      edgeFrame = requestAnimationFrame(edgeStep);
    } else {
      edgeTime = 0;
    }
  };
  const startEdge = () => {
    if (!edgeFrame) edgeFrame = requestAnimationFrame(edgeStep);
  };
  function stopEdge() {
    cancelAnimationFrame(edgeFrame);
    edgeFrame = 0;
    edgeTime = 0;
  }

  const startDrag = (e, grab, holder) => {
    drag = { pointer: e.pointerId, grab, at: areaPoint(e) };
    try {
      holder.setPointerCapture?.(e.pointerId);
    } catch {
      // A pointer already gone.
    }
  };

  const onDragMove = (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (e.cancelable) e.preventDefault();
    drag.at = areaPoint(e);
    follow();
    startEdge();
  };

  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== drag.pointer)) return;
    drag = null;
    dragging = false;
    heldAt = null;
    stopEdge();
    // Only the ends' pages and those showing keep their text.
    const e2 = ends();
    for (const page of [...texts.keys()]) if (!pageLayer(page) && page !== e2?.[0].page && page !== e2?.[1].page) texts.delete(page);
  };

  /** A handle taken: that end is dragged, from the middle of its glyph (held still, it stays on it). */
  function takeHandle(e, startEnd) {
    if (!active() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    const [first, last] = ends();
    anchor = startEnd ? last : first;
    moving = startEnd ? first : last;
    dragging = true;
    const glyphs = textOf(moving.page);
    const box = glyphs?.glyphs[moving.glyph]?.box;
    const at = areaPoint(e);
    const centre = box ? geo.toArea(moving.page, (box.left + box.right) / 2, (box.top + box.bottom) / 2) : at;
    startDrag(e, [centre[0] - at[0], centre[1] - at[1]], e.currentTarget);
  }

  for (const el of handles) {
    el.addEventListener('pointermove', onDragMove);
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
    el.addEventListener('lostpointercapture', endDrag);
  }

  // ---- Presses on the pages: a finger held still, a mouse dragged, a tap or click ----

  let press = null;    // { pointer, type, at, timer, moved, pressed }

  const onPointerDown = (e) => {
    if (!alive) return;
    if (press && press.pointer !== e.pointerId) {
      // A second finger: a pinch, no press.
      clearTimeout(press.timer);
      press = null;
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const at = areaPoint(e);
    press = { pointer: e.pointerId, type: e.pointerType, at, timer: 0, moved: false, pressed: false };
    if (e.pointerType !== 'mouse') {
      const mine = press;
      press.timer = setTimeout(() => {
        if (press !== mine || mine.moved || drag) return;
        mine.pressed = true;
        const point = geo.pageUnder(mine.at[0], mine.at[1], false);
        if (point) select(point.page, point.x, point.y, PRESS_REACH * point.perPixel);
      }, PRESS_MS);
    }
  };

  const onPointerMove = (e) => {
    if (!press || e.pointerId !== press.pointer) return;
    const at = areaPoint(e);
    const moved = Math.hypot(at[0] - press.at[0], at[1] - press.at[1]);
    if (press.type !== 'mouse') {
      if (moved > TOUCH_SLOP) {
        press.moved = true;
        clearTimeout(press.timer);
      }
      return;
    }
    if (!(e.buttons & 1)) return;
    if (!press.moved && moved > MOUSE_SLOP) {
      press.moved = true;
      startMouseSelection(e, press.at);
    }
  };

  /** A mouse dragged on a page: the glyph where it went down to the glyph under it. */
  const startMouseSelection = async (e, at) => {
    const point = geo.pageUnder(at[0], at[1], false);
    if (!point) return;
    const mine = ++generation;
    startDrag(e, [0, 0], scroll);
    const mouse = drag;
    // Held until the text of the page it went down on is read; a mouse let go meanwhile still
    // selects up to where it was let go.
    const text = await read(point.page);
    if (!alive || mine !== generation) return;
    const glyph = text ? S.glyphNear(text, point.x, point.y) : null;
    if (glyph == null) {
      if (drag === mouse) drag = null;
      if (!text || !text.glyphs.length) snackbar(t('reader_no_text'));
      return;
    }
    forgetAllBut(point.page);
    anchor = S.place(point.page, glyph);
    moving = anchor;
    dragging = true;
    if (drag === mouse) {
      changed();
      follow();
      return;
    }
    drag = mouse;
    follow();
    drag = null;
    dragging = false;
    heldAt = null;
    changed();
  };

  const onPointerUp = (e) => {
    if (drag && e.pointerId === drag.pointer) endDrag(e);
    if (!press || e.pointerId !== press.pointer) return;
    const done = press;
    press = null;
    clearTimeout(done.timer);
    // A tap or a click elsewhere lets go.
    if (!done.moved && !done.pressed && active()) letGo();
  };

  const onPointerCancel = (e) => {
    if (drag && e.pointerId === drag.pointer) endDrag(e);
    if (press && e.pointerId === press.pointer) {
      clearTimeout(press.timer);
      press = null;
    }
  };

  scroll.addEventListener('pointerdown', onPointerDown);
  scroll.addEventListener('pointermove', onPointerMove);
  scroll.addEventListener('pointermove', onDragMove);
  scroll.addEventListener('pointerup', onPointerUp);
  scroll.addEventListener('pointercancel', onPointerCancel);
  // A long press on a phone would also open the browser's menu for the picture under it.
  let lastTouch = 0;
  scroll.addEventListener('touchstart', () => { lastTouch = Date.now(); }, { passive: true });
  scroll.addEventListener('contextmenu', (e) => {
    if (Date.now() - lastTouch < 2000) e.preventDefault();
  });

  // ---- Copy ----

  let copying = false;

  /**
   * The text from `first` to `last`, the pages' parts joined by a line break; null, with the user
   * told, once it passes the most copied at once or at a page whose text can't be read (so nothing
   * is copied with a page missing). Null too once the selection changes meanwhile.
   */
  const selectedText = async (first, last) => {
    let out = '';
    const mine = generation;
    for (let page = first.page; page <= last.page; page++) {
      const glyphs = await read(page);
      const e = ends();
      if (mine !== generation || !e || !S.samePlace(e[0], first) || !S.samePlace(e[1], last)) return null;
      if (!glyphs) {
        snackbar(t('reader_copy_unread', page + 1));
        return null;
      }
      const range = S.onPage(first, last, page, glyphs.glyphs.length);
      if (!range) continue;
      const part = S.text(glyphs, range);
      if (!part) continue;
      if (out) out += '\n';
      out += part;
      if (out.length > S.COPY_MAX_CHARS) {
        snackbar(t('reader_copy_too_long'));
        return null;
      }
    }
    return out;
  };

  /** `text` on the clipboard, said. */
  const putOnClipboard = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      snackbar(t('msg_text_copied'));
      return true;
    } catch {
      snackbar(t('msg_copy_failed'));
      return false;
    }
  };

  /** Copy: the selection's text on the clipboard, then the selection is let go. Once at a time. */
  const copy = async () => {
    const e = ends();
    if (!e || copying) return;
    copying = true;
    try {
      const text = await selectedText(e[0], e[1]);
      if (text == null || !alive) return;
      if (text) await putOnClipboard(text);
      if (alive) letGo();
    } finally {
      copying = false;
    }
  };

  /** Copy the text of this page (page `page`), as Copy copies a selection; a page without text says so. */
  const copyPage = async (page) => {
    if (copying) return;
    copying = true;
    try {
      const glyphs = await read(page);
      if (!alive) return;
      const text = glyphs ? S.pageText(glyphs) : '';
      if (!active()) texts.delete(page);
      if (!text) snackbar(t('reader_no_text'));
      else if (text.length > S.COPY_MAX_CHARS) snackbar(t('reader_copy_too_long'));
      else await putOnClipboard(text);
    } finally {
      copying = false;
    }
  };

  return {
    active,
    letGo,
    copy,
    copyPage,
    /** Draws the selection on page `page`, just put in the page (its text is read if needed). */
    pageShown: (page) => { if (active()) renderPage(page); },
    /** Page `page` left the page: its text goes, unless an end of the selection is on it. */
    pageDropped: (page) => {
      if (anchor?.page !== page && moving?.page !== page) texts.delete(page);
    },
    /** The pages moved or zoomed: the handles follow. */
    moved: () => { if (active()) renderHandles(); },
    /** Where the end handle's centre is in the page area, or null. */
    endHandle: () => handleCentre(false),
    /** For tests: the ends, and the text selected (null while nothing is). */
    state: () => {
      const e = ends();
      return e ? { start: { ...e[0] }, end: { ...e[1] }, dragging } : null;
    },
    /** What `select` does, for a press at (x, y) points on page `page` (tests and the keyboard). */
    selectAt: (page, x, y) => select(page, x, y, PRESS_REACH),
    destroy() {
      if (!alive) return;
      alive = false;
      clearTimeout(press?.timer);
      stopEdge();
      for (const el of handles) el.remove();
      texts.clear();
    },
  };
}
