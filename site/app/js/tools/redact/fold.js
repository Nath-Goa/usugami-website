// A block of Redact PDF's screen that comes and goes, as the app's AnimatedVisibility does: it opens
// downwards while it fades in and closes upwards while it fades out. By default that is Motion's
// sectionEnter and sectionExit (its height on the ui spring, 240 ms; it fades in over 120 ms and
// out on the spring); with `short` it is Motion.short(): a fade and a change of height in 150 ms,
// which Remove all has instead (the brief: its one exception).
//
// The gap above a block is carried by the block itself (its content has the padding, or the block a
// margin), so that it opens and closes with it. Closed, the block is `hidden` (out of the page, the
// tab order and screen readers) and has the class `is-gone`; while it closes it is `inert` already;
// while it is open and still, `is-settled` (so a focus ring at its edge isn't clipped).
import { h, prefersReducedMotion, liveProperty } from '../../core/dom.js';

const SECTION_MS = 240;
const SHORT_MS = 150;

/**
 * @param {Node|Node[]} content
 * @param {{ cls?: string, short?: boolean, open?: boolean }} [options]
 * @returns {HTMLElement} el.setOpen(open, { animate }), el.isOpen, el.inner
 */
export function fold(content, { cls, short = false, open = false } = {}) {
  const inner = h('div', { class: 'redact-fold-inner' }, content);
  const el = h('div', { class: ['redact-fold', short ? 'is-short' : '', cls, open ? 'is-settled' : 'is-gone'] }, inner);
  let now = !!open;
  let timer = 0;
  let frame = 0;
  el.hidden = !open;
  el.inert = !open;
  el.setOpen = (next, { animate = true } = {}) => {
    next = !!next;
    if (next === now) return;
    now = next;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    const ms = animate && !prefersReducedMotion() ? (short ? SHORT_MS : SECTION_MS) : 0;
    el.inert = !next;
    if (next) {
      el.hidden = false;
      if (!ms) {
        el.classList.remove('is-gone');
        el.classList.add('is-settled');
        return;
      }
      el.classList.remove('is-settled');
      // Drawn closed once, so it opens from there.
      void el.offsetHeight;
      frame = requestAnimationFrame(() => {
        if (!now) return;
        el.classList.remove('is-gone');
        timer = setTimeout(() => { if (now) el.classList.add('is-settled'); }, ms);
      });
    } else {
      el.classList.remove('is-settled');
      el.classList.add('is-gone');
      if (ms) timer = setTimeout(() => { if (!now) el.hidden = true; }, ms);
      else el.hidden = true;
    }
  };
  liveProperty(el, 'isOpen', () => now);
  el.inner = inner;
  return el;
}
