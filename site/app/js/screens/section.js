// A block of a screen that comes and goes "as a section" (Motion.kt's sectionEnter and
// sectionExit): it fades in over 120 ms while it opens downwards from its top on the ui spring, and
// leaves fading out while it closes upwards, both on the ui spring. The room it takes (its padding
// and margins inside it) travels with it. Under reduced motion it shows and hides at once.

/** Whether the person asked for less motion. */
export function reducedMotion() {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** A duration token of tokens.css in ms (--u-dur-ui...), or `fallback` when it can't be read. */
export function duration(name, fallback) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const ms = raw.endsWith('ms') ? parseFloat(raw) : raw.endsWith('s') ? parseFloat(raw) * 1000 : NaN;
  return Number.isFinite(ms) ? ms : fallback;
}

/** The ui spring's curve (--u-spring), or the standard easing where it can't be read. */
function spring() {
  return getComputedStyle(document.documentElement).getPropertyValue('--u-spring').trim() || 'cubic-bezier(0.4, 0, 0.2, 1)';
}

const running = new WeakMap();

/**
 * Shows or hides `el` as a section. `animate: false` (a screen being drawn the first time) changes
 * it at once. While it leaves it is still in the page, though hidden from screen readers and taking
 * no input; `hidden` is set once it has gone.
 * @param {HTMLElement} el
 * @param {boolean} show
 * @param {{ animate?: boolean }} [options]
 */
export function showSection(el, show, { animate = true } = {}) {
  const was = running.get(el);
  const shownNow = was ? was.show : !el.hidden;
  if (shownNow === show && !was) return;
  if (was) {
    if (was.show === show) return;
    was.animation.cancel();
    running.delete(el);
  }
  const still = !animate || reducedMotion() || !el.isConnected || typeof el.animate !== 'function';
  el.inert = false;
  el.removeAttribute('aria-hidden');
  if (still) {
    el.hidden = !show;
    return;
  }
  el.hidden = false;
  const height = el.getBoundingClientRect().height;
  if (!height) {
    el.hidden = !show;
    return;
  }
  const ui = duration('--u-dur-ui', 240);
  const appear = duration('--u-dur-appear', 120);
  let animation;
  if (show) {
    animation = el.animate([{ height: '0px', overflow: 'clip' }, { height: height + 'px', overflow: 'clip' }], { duration: ui, easing: spring() });
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: appear, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
  } else {
    // A section leaving is no longer there for a screen reader or a tap.
    el.inert = true;
    el.setAttribute('aria-hidden', 'true');
    animation = el.animate([{ height: height + 'px', overflow: 'clip', opacity: 1 }, { height: '0px', overflow: 'clip', opacity: 0 }], { duration: Math.max(100, ui), easing: spring() });
  }
  const entry = { show, animation };
  running.set(el, entry);
  animation.finished.then(() => {
    if (running.get(el) !== entry) return;
    running.delete(el);
    if (!show) {
      el.hidden = true;
      el.inert = false;
      el.removeAttribute('aria-hidden');
    }
  }, () => {});
}

/** Whether `el` shows, or is on its way in (not on its way out). */
export function sectionShown(el) {
  const was = running.get(el);
  return was ? was.show : !el.hidden;
}
