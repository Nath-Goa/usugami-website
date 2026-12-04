// Page pictures for Merge PDF's page list and Reorganize PDF's blank pages: a page as real paper
// turned as it will be (MergePages: the 55 x 72 white page itself turns, the page drawn in it, as
// the app's graphicsLayer { rotationZ } over paper()), and a blank page's own picture (BlankPage).
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';

/**
 * A page `width` × `height` CSS px as real paper, its picture drawn by `load(draw)` where
 * draw({ signal }) resolves with a canvas. el, setRotation(degrees), load(draw), unload().
 */
export function turnedThumb({ width, height }) {
  // The PDF glyph in paperInk until the page fades in over it (PdfThumbnail).
  const placeholder = h('span', { class: 'merge-thumb-placeholder', 'aria-hidden': 'true' }, icon('picture_as_pdf', { size: 24 }));
  const turnEl = h('div', { class: 'merge-thumb-turn ui-paper' }, placeholder);
  const el = h('div', { class: 'merge-thumb', style: { width: width + 'px', height: height + 'px' }, 'aria-hidden': 'true' }, turnEl);
  let angle = 0;
  let node = null;
  let controller = null;

  return {
    el,
    /** Turns the page to `degrees`, the short way round from where it is (animatePdfPageRotationAsState). */
    setRotation(degrees) {
      const target = ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
      const now = ((angle % 360) + 360) % 360;
      let delta = target - now;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      angle += delta;
      turnEl.style.transform = `rotate(${angle}deg)`;
    },
    load(draw) {
      if (node || controller) return;
      const mine = new AbortController();
      controller = mine;
      Promise.resolve().then(() => draw({ signal: mine.signal })).then((canvas) => {
        if (controller !== mine || mine.signal.aborted || !canvas) return;
        controller = null;
        node = canvas;
        canvas.classList.add('ui-fade-in');
        turnEl.append(canvas);
        el.classList.add('has-picture');
      }, () => {
        if (controller === mine) controller = null;
      });
    },
    unload() {
      controller?.abort();
      controller = null;
      if (node) {
        node.remove();
        node = null;
        el.classList.remove('has-picture');
      }
    },
  };
}

/** A colour token's value, as the page's style sheet has it now (light or dark). */
function token(name, fallback) {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  } catch {
    return fallback;
  }
}

/**
 * A blank page's picture: real paper of its own shape (`width` × `height` points), saying `label`
 * ("Blank") in labelMedium, gray on the white, drawn to fit `cssWidth` × `cssHeight` CSS px at the
 * screen's density.
 * @returns {HTMLCanvasElement}
 */
export function blankPicture(width, height, label, cssWidth, cssHeight = cssWidth * 4 / 3) {
  const density = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const aspect = width > 0 && height > 0 && Number.isFinite(width / height) ? width / height : 0.75;
  let w = cssWidth;
  let hgt = w / aspect;
  if (hgt > cssHeight) {
    hgt = cssHeight;
    w = hgt * aspect;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * density));
  canvas.height = Math.max(1, Math.round(hgt * density));
  canvas.className = 'ui-page-canvas';
  const g = canvas.getContext('2d');
  // The page (--u-page, white in both themes); the word in paperInk, faded to the app's gray.
  g.fillStyle = token('--u-page', 'white');
  g.fillRect(0, 0, canvas.width, canvas.height);
  const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
  // labelMedium: 12 px, medium weight, smaller on a narrow page.
  const size = Math.max(8, Math.min(12, w / 6)) * density;
  g.font = `500 ${size}px ${family}`;
  g.fillStyle = token('--u-paper-ink', 'black');
  g.globalAlpha = 0.65;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, canvas.width / 2, canvas.height / 2, canvas.width - 4 * density);
  return canvas;
}
