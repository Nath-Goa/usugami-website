// Page layout's crop box editor (the app's CropEditor and drawCropBox in PageLayoutOptions.kt): the
// page shown as real paper, at most min(440, max(240, window height − 180)) px tall, inside 8 px of
// room for the handles; the part outside the box dimmed; the box's two-tone outline, a round handle
// on each corner and a bar in the middle of each side. A press within 24 px of a handle drags it
// (the engine's `grab` and `dragged`); a touch anywhere else scrolls the screen, so the large page
// doesn't trap scrolling. Keyboards use the step buttons under it, as the app's screen readers do.
import { h, liveProperty } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { uid } from '../../core/ui.js';
import { CancelledError } from '../../core/errors.js';
import { grab, dragged, shareWidth, shareHeight, CropHandle } from '../../engine/layout/geometry.js';

/** Room round the page, for the handles on its edges (PAGE_INSET). */
const INSET = 8;
/** How far from a handle a press still takes it (24 dp). */
const REACH = 24;
/** An A4 page's shape stands in until the page's own is known. */
const A4_ASPECT = 595 / 842;

// What is drawn on the page is the page's, the same in both themes, as ink on paper is (the app's
// own constants): the dimmed outside, the pale middle of the outline (CropLine, the light theme's
// lilac) and the handles' white edge. The ink itself is --u-paper-ink.
const DIM = 'rgba(0, 0, 0, 0.45)';
const CROP_LINE = '#E8DEF8';
const WHITE = '#FFFFFF';

/** The cursor a mouse shows over each handle. */
const CURSORS = {
  [CropHandle.LEFT]: 'ew-resize',
  [CropHandle.RIGHT]: 'ew-resize',
  [CropHandle.TOP]: 'ns-resize',
  [CropHandle.BOTTOM]: 'ns-resize',
  [CropHandle.TOP_LEFT]: 'nwse-resize',
  [CropHandle.BOTTOM_RIGHT]: 'nwse-resize',
  [CropHandle.TOP_RIGHT]: 'nesw-resize',
  [CropHandle.BOTTOM_LEFT]: 'nesw-resize',
};

/** How tall the page may be: 440 px at most, less on a short window, never under 240 px. */
export function tallestPage(windowHeight = window.innerHeight) {
  return Math.min(440, Math.max(240, windowHeight - 180));
}

/**
 * @param {object} o
 * @param {object} o.source   the PdfSource (render, pageSize)
 * @param {number} o.index    the page shown (zero-based)
 * @param {object} o.crop     the box ({ left, top, right, bottom }, shares from the top-left)
 * @param {(index: number) => [number, number]|null} o.sizeOf  the page's size as shown, once known
 * @param {(crop: object) => void} o.onCrop  a drag moved the box
 * @returns {HTMLElement} el.setCrop(crop), el.setPage(index), el.layout() (the page's size known
 *   anew), el.destroy(), el.frame (the element dragged on), el.pageRect() (where the page is on
 *   screen: { x, y, width, height }), el.drawn (whether a page's picture has been drawn), el.pictureOf
 *   (the page whose picture shows)
 */
export function cropEditor({ source, index, crop, sizeOf, onCrop }) {
  let page = index;
  let box = crop;
  let width = 0;           // the page's size on screen, CSS px
  let height = 0;
  let pdfjsAspect = null;  // the page's shape as pdf.js has it, while the engine's isn't known
  let drawnFor = '';       // the page and size the picture was drawn for
  let wanted = '';         // the page and size being drawn
  let pictureOf = null;    // the page whose picture shows
  let drawing = null;      // the AbortController of the picture being drawn
  let drawTimer = 0;
  let frameRequest = 0;
  let destroyed = false;
  let dragging = null;     // { handle, start, x, y, touch? }

  const stateId = uid('layout-crop-state');
  const state = h('span', { id: stateId, hidden: true });
  const paper = h('div', { class: 'layout-editor-page' });
  const overlay = h('canvas', { class: 'layout-editor-overlay', 'aria-hidden': 'true' });
  const frame = h('div', { class: 'layout-editor-frame', role: 'img', 'aria-describedby': stateId }, paper, overlay);
  const el = h('div', { class: 'layout-editor' }, frame, state);

  const aspect = () => {
    const size = sizeOf(page);
    const a = size ? size[0] / size[1] : pdfjsAspect;
    return Number.isFinite(a) && a > 0 ? a : A4_ASPECT;
  };

  const describe = () => {
    frame.setAttribute('aria-label', t('layout_crop_preview_description', page + 1));
    state.textContent = t('layout_crop_preview_state', Math.round(shareWidth(box) * 100), Math.round(shareHeight(box) * 100));
  };

  /**
   * Sizes the page to the room there is, and draws it again when its size changed. While another
   * page's picture still shows (the page shown has just changed), the frame keeps that picture's
   * shape until the new one is ready, as the app keeps the page last drawn instead of flashing
   * blank or stretching it.
   */
  const layout = () => {
    if (destroyed) return;
    const room = el.clientWidth;
    if (!(room > 0)) return;
    const a = aspect();
    const w = Math.max(1, Math.min(room - 2 * INSET, tallestPage() * a));
    const hgt = w / a;
    if (pictureOf === null || pictureOf === page) setSize(w, hgt);
    paint();
    drawPageSoon(w, hgt);
  };

  const setSize = (w, hgt) => {
    if (Math.abs(w - width) <= 0.5 && Math.abs(hgt - height) <= 0.5) return;
    width = w;
    height = hgt;
    frame.style.width = `${width + 2 * INSET}px`;
    frame.style.height = `${height + 2 * INSET}px`;
    const d = Math.min(3, window.devicePixelRatio || 1);
    overlay.width = Math.round((width + 2 * INSET) * d);
    overlay.height = Math.round((height + 2 * INSET) * d);
  };

  /** The page's picture, drawn for `w` × `h` on screen (not again for a pixel or two). */
  const drawPageSoon = (w, hgt) => {
    const key = `${page}@${Math.round(w)}x${Math.round(hgt)}`;
    if (key === drawnFor || key === wanted) return;
    wanted = key;
    clearTimeout(drawTimer);
    // At once for a new page; a moment after the last change of size while the window is resized.
    const sameKind = drawnFor.startsWith(`${page}@`);
    drawTimer = setTimeout(() => drawPage(key, page, w, hgt), sameKind ? 150 : 0);
  };

  const drawPage = (key, at, w, hgt) => {
    drawing?.abort();
    const controller = new AbortController();
    drawing = controller;
    source.render(at, { cssWidth: w, maxCssHeight: hgt, signal: controller.signal }).then((canvas) => {
      if (drawing !== controller || destroyed) return;
      drawing = null;
      drawnFor = key;
      wanted = '';
      // The page last drawn stays until this one is ready, instead of flashing blank.
      const old = paper.querySelector('canvas');
      if (old) {
        old.width = 0;
        old.height = 0;
      }
      paper.replaceChildren(canvas);
      pictureOf = at;
      el.classList.add('is-drawn');
      // The frame takes this page's shape now.
      layout();
    }, (e) => {
      if (drawing === controller) drawing = null;
      if (wanted === key) wanted = '';
      if (e instanceof CancelledError || destroyed) return;
      // A page that can't be drawn: blank paper of its own shape.
      paper.replaceChildren();
      pictureOf = null;
      drawnFor = key;
      el.classList.add('is-drawn');
      layout();
    });
  };

  /** Draws the box over the page, at the next frame. */
  const paint = () => {
    if (frameRequest) return;
    frameRequest = requestAnimationFrame(() => {
      frameRequest = 0;
      if (destroyed || !(width > 0)) return;
      const g = overlay.getContext('2d');
      const d = overlay.width / (width + 2 * INSET);
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, width + 2 * INSET, height + 2 * INSET);
      g.translate(INSET, INSET);
      drawCropBox(g, box, width, height, inkColour());
    });
  };

  const inkColour = () => getComputedStyle(frame).getPropertyValue('--u-paper-ink').trim() || '#4A3F6B';

  // ---- Dragging ----

  /** Where (clientX, clientY) is on the page, as shares of it. */
  const shareAt = (x, y) => {
    const r = frame.getBoundingClientRect();
    return [(x - r.left - INSET) / width, (y - r.top - INSET) / height];
  };

  const handleAt = (x, y) => {
    if (!(width > 0 && height > 0)) return null;
    const [sx, sy] = shareAt(x, y);
    return grab(box, sx, sy, REACH / width, REACH / height);
  };

  const begin = (x, y, extra) => {
    const handle = handleAt(x, y);
    if (!handle) return false;
    dragging = { handle, start: box, x, y, ...extra };
    el.classList.add('is-dragging');
    frame.style.cursor = CURSORS[handle];
    return true;
  };

  const move = (x, y) => {
    if (!dragging || !(width > 0 && height > 0)) return;
    onCrop(dragged(dragging.start, dragging.handle, (x - dragging.x) / width, (y - dragging.y) / height));
  };

  const end = () => {
    dragging = null;
    el.classList.remove('is-dragging');
  };

  // A mouse or a pen: pointer events. Touches go by touch events below, whose first one decides
  // whether the screen scrolls.
  frame.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.button !== 0 || dragging) return;
    if (!begin(e.clientX, e.clientY, { pointer: e.pointerId })) return;
    e.preventDefault();
    try { frame.setPointerCapture(e.pointerId); } catch { /* the pointer has gone already */ }
  });
  frame.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    if (dragging?.pointer === e.pointerId) {
      move(e.clientX, e.clientY);
      return;
    }
    if (!dragging) {
      const handle = handleAt(e.clientX, e.clientY);
      frame.style.cursor = handle ? CURSORS[handle] : '';
    }
  });
  const pointerUp = (e) => {
    if (dragging?.pointer !== e.pointerId) return;
    end();
  };
  frame.addEventListener('pointerup', pointerUp);
  frame.addEventListener('pointercancel', pointerUp);
  frame.addEventListener('lostpointercapture', pointerUp);

  const touchOf = (list, id) => [...list].find((touch) => touch.identifier === id);
  frame.addEventListener('touchstart', (e) => {
    if (dragging) {
      // A second finger while one drags: the drag goes on with the first.
      if (dragging.touch != null) e.preventDefault();
      return;
    }
    if (e.touches.length !== 1) return;
    const touch = e.changedTouches[0];
    // Not on a handle: not taken, so the screen scrolls.
    if (!begin(touch.clientX, touch.clientY, { touch: touch.identifier })) return;
    e.preventDefault();
  }, { passive: false });
  frame.addEventListener('touchmove', (e) => {
    if (dragging?.touch == null) return;
    const touch = touchOf(e.touches, dragging.touch);
    if (!touch) return;
    e.preventDefault();
    move(touch.clientX, touch.clientY);
  }, { passive: false });
  const touchEnd = (e) => {
    if (dragging?.touch == null) return;
    if (touchOf(e.changedTouches, dragging.touch)) end();
  };
  frame.addEventListener('touchend', touchEnd);
  frame.addEventListener('touchcancel', touchEnd);

  // ---- Size ----

  const resized = () => layout();
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(resized) : null;
  watch?.observe(el);
  window.addEventListener('resize', resized);

  const askPdfjs = (i) => {
    source.pageSize(i).then((s) => {
      if (destroyed || i !== page || !(s.width > 0 && s.height > 0)) return;
      pdfjsAspect = s.width / s.height;
      layout();
    }, () => {});
  };

  describe();
  askPdfjs(page);
  requestAnimationFrame(() => layout());

  el.setCrop = (next) => {
    box = next;
    describe();
    paint();
  };
  el.setPage = (i) => {
    if (i === page) return;
    page = i;
    pdfjsAspect = null;
    // A drag on the page before belongs to it.
    end();
    describe();
    askPdfjs(i);
    layout();
  };
  el.layout = layout;
  el.frame = frame;
  el.pageRect = () => {
    const r = frame.getBoundingClientRect();
    return { x: r.left + INSET, y: r.top + INSET, width, height };
  };
  liveProperty(el, 'drawn', () => el.classList.contains('is-drawn'));
  liveProperty(el, 'pictureOf', () => pictureOf);
  el.destroy = () => {
    destroyed = true;
    clearTimeout(drawTimer);
    cancelAnimationFrame(frameRequest);
    drawing?.abort();
    watch?.disconnect();
    window.removeEventListener('resize', resized);
    const old = paper.querySelector('canvas');
    if (old) {
      old.width = 0;
      old.height = 0;
    }
  };
  return el;
}

/**
 * `crop` on a page `width` × `height` (CSS px, from its top-left corner): what is outside dimmed,
 * the frame (ink under a pale line), a round handle on each corner and a bar in the middle of each
 * side (drawCropBox).
 */
function drawCropBox(g, crop, width, height, ink) {
  const left = crop.left * width;
  const top = crop.top * height;
  const right = crop.right * width;
  const bottom = crop.bottom * height;
  // One dimmed sheet with the box cut out: four strips side by side would show seams where they meet.
  g.beginPath();
  g.rect(0, 0, width, height);
  g.rect(left, top, right - left, bottom - top);
  g.fillStyle = DIM;
  g.fill('evenodd');
  // Two tones, so that the outline shows on the page and on what is dimmed alike.
  g.lineWidth = 4;
  g.strokeStyle = ink;
  g.strokeRect(left, top, right - left, bottom - top);
  g.lineWidth = 2;
  g.strokeStyle = CROP_LINE;
  g.strokeRect(left, top, right - left, bottom - top);
  for (const [x, y] of [[left, top], [right, top], [right, bottom], [left, bottom]]) {
    disc(g, x, y, 7, WHITE);
    disc(g, x, y, 5, ink);
  }
  const long = 24;
  const thick = 4;
  const edge = 2;
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;
  for (const [cx, cy, across] of [[midX, top, true], [midX, bottom, true], [left, midY, false], [right, midY, false]]) {
    const w = across ? long : thick;
    const hgt = across ? thick : long;
    roundRect(g, cx - w / 2 - edge, cy - hgt / 2 - edge, w + 2 * edge, hgt + 2 * edge, thick / 2 + edge, WHITE);
    roundRect(g, cx - w / 2, cy - hgt / 2, w, hgt, thick / 2, ink);
  }
}

function disc(g, x, y, r, colour) {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = colour;
  g.fill();
}

function roundRect(g, x, y, w, hgt, r, colour) {
  g.beginPath();
  if (typeof g.roundRect === 'function') g.roundRect(x, y, w, hgt, r);
  else {
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + hgt, r);
    g.arcTo(x + w, y + hgt, x, y + hgt, r);
    g.arcTo(x, y + hgt, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
  g.fillStyle = colour;
  g.fill();
}
