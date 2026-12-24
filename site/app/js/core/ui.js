// The app's kit, as the Android app 3.0.0 draws it (ui/kit/: Sheet.kt, Buttons.kt, Controls.kt,
// Fields.kt, Bars.kt, Overlays.kt, Press.kt; ui/Options.kt, SegmentLabel.kt). Every component is
// built from real elements with their roles, works with a keyboard and a screen reader, and takes
// text already translated. The look is in css/components.css.
import { h, clear, ensureCss, announce, liveProperty } from './dom.js';
import { t, tp, userDir } from './i18n.js';
import { icon } from './icons.js';
import { toFileItems, fileKind, kindOfName, kindOfType, ACCEPT } from './files.js';
import { listOfNames } from './names.js';

ensureCss(new URL('../../css/components.css', import.meta.url));

let seq = 0;
/** A unique id for labelling one element by another. */
export function uid(prefix = 'ui') {
  seq += 1;
  return `${prefix}-${seq}`;
}

/** h() with the attributes that are null, undefined or false left out. */
function el(tag, attrs, ...children) {
  const clean = {};
  for (const [k, v] of Object.entries(attrs ?? {})) if (v != null && v !== false) clean[k] = v === true ? '' : v;
  return h(tag, clean, ...children);
}

function on(target, type, fn, options) {
  if (fn) target.addEventListener(type, fn, options);
}

const isRtl = (node) => getComputedStyle(node).direction === 'rtl';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------------------------
// The one press feedback (Press.kt): what is pressed carries .is-pressed (components.css draws the
// tint, and the scale of buttons), at once as a pointer goes down, or Space or Enter on what has the
// focus. A button, icon button or page pill keeps it until its press scale has landed (the press
// spring, 140 ms), so a quick tap is seen; anything else lets go as the finger lifts. One listener for the
// whole document; nothing to do for a screen.

// Paper parts too: page tiles, swatches, the dashed blank sheet, a clickable empty state and the
// reader's page pill, and Add page numbers' spots (their :active rules are only a fallback).
const PRESSABLE = '.ui-btn, .ui-icon-btn, .ui-tool-btn, .ui-chip, .ui-segment, .ui-menu-item, .ui-card-main, .ui-list-main, .ui-surface--clickable, .ui-switch-row, .ui-check-row, .ui-radio-row, .ui-page, .ui-swatch, button.ui-blank, .ui-empty.is-clickable, .ui-page-pill, .page-numbers-spot';
const SCALED = '.ui-btn, .ui-icon-btn, .ui-page-pill';
const PRESS_LANDS = 140;
const pressedAt = new WeakMap();
let pointerPress = null;
let keyPress = null;

function pressableOf(target) {
  const el = target instanceof Element ? target.closest(PRESSABLE) : null;
  if (!el) return null;
  // Off: no press. A row is off when its control is.
  if (el.matches(':disabled, [aria-disabled="true"], .is-disabled') || el.querySelector(':scope > input:disabled, :scope > .ui-switch:disabled')) return null;
  return el;
}

function press(el) {
  pressedAt.set(el, performance.now());
  el.classList.add('is-pressed');
}

function release(el) {
  if (!el) return;
  const at = pressedAt.get(el);
  const wait = el.matches(SCALED) && at != null ? Math.max(0, PRESS_LANDS - (performance.now() - at)) : 0;
  const lift = () => {
    // Pressed again meanwhile: that press holds it.
    if (pressedAt.get(el) !== at || el === pointerPress || el === keyPress) return;
    el.classList.remove('is-pressed');
  };
  if (wait > 0) setTimeout(lift, wait); else lift();
}

function onPressDown(e) {
  if (e.button !== 0 || !e.isPrimary) return;
  const el = pressableOf(e.target);
  if (!el) return;
  const before = pointerPress;
  pointerPress = el;
  if (before && before !== el) release(before);
  press(el);
}

function onPressUp() {
  const el = pointerPress;
  pointerPress = null;
  release(el);
}

function onPressKey(e) {
  if (e.repeat || (e.key !== ' ' && e.key !== 'Enter')) return;
  if (e.type === 'keydown') {
    const el = pressableOf(e.target);
    if (!el || (e.target !== el && !el.contains(e.target))) return;
    // A key in a text field types; it presses nothing.
    if (e.target.matches('input:not([type=checkbox], [type=radio], [type=range]), textarea, [contenteditable]')) return;
    if (keyPress && keyPress !== el) { const was = keyPress; keyPress = null; release(was); }
    keyPress = el;
    press(el);
  } else if (keyPress) {
    const el = keyPress;
    keyPress = null;
    release(el);
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', onPressDown, { capture: true, passive: true });
  window.addEventListener('pointerup', onPressUp, { capture: true, passive: true });
  window.addEventListener('pointercancel', onPressUp, { capture: true, passive: true });
  document.addEventListener('keydown', onPressKey, true);
  document.addEventListener('keyup', onPressKey, true);
  // The focus gone (a key held while it moves away), or the window left mid-press: let go.
  document.addEventListener('focusout', () => { if (keyPress) { const el = keyPress; keyPress = null; release(el); } }, true);
  window.addEventListener('blur', onPressUp);
  document.addEventListener('focusin', keepClearOfBars);
}

// ---------------------------------------------------------------------------------------------
// Focus never under the sticky bars (WCAG 2.2 Focus Not Obscured). components.css gives <html>
// scroll padding for them, which browsers follow when Tab scrolls to a control, but not always
// (Firefox leaves one that is partly in that padding where it is): what is focused from the
// keyboard and still lies under the top bar or the action bar is scrolled clear, its focus ring
// included.

const RING_ROOM = 4;

function scrollerOf(node) {
  for (let n = node.parentElement; n; n = n.parentElement) {
    const y = getComputedStyle(n).overflowY;
    if ((y === 'auto' || y === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement;
}

function keepClearOfBars(e) {
  const el = e.target;
  if (!(el instanceof Element) || el.closest('.ui-topbar, .ui-bottombar, dialog')) return;
  let visible = false;
  try { visible = el.matches(':focus-visible'); } catch { /* a browser without :focus-visible */ }
  if (!visible) return;
  const r = el.getBoundingClientRect();
  if (!r.height) return;
  const vh = document.documentElement.clientHeight || window.innerHeight;
  let by = 0;
  for (const bar of document.querySelectorAll('.ui-bottombar')) {
    const b = bar.getBoundingClientRect();
    // Only a bar on screen, at the foot of the window.
    if (!b.height || b.bottom < vh - 2 || b.top >= vh) continue;
    by = Math.max(by, r.bottom + RING_ROOM - b.top);
  }
  if (by <= 0) {
    for (const bar of document.querySelectorAll('.ui-topbar')) {
      const b = bar.getBoundingClientRect();
      if (!b.height || b.top > 2 || b.bottom <= 0) continue;
      by = Math.min(by, r.top - RING_ROOM - b.bottom);
    }
  }
  if (by) scrollerOf(el)?.scrollBy({ top: by, behavior: 'instant' });
}

// ---------------------------------------------------------------------------------------------
// Text that shrinks to fit (SegmentLabel, BarTitle): one line, smaller until it fits, then "…".

// Weakly, and watched only while in the page: a screen left behind takes its texts with it (a
// strong list of every title ever made kept every screen, its PDFs and results, in memory).
const fitting = new WeakMap();
// The box each text is fitted in (its parent), watched too: a text shrunk to fit is only as wide as
// its words, so when the room around it grows (a phone turned, a wider window) only the box changes
// size, and the text grows back.
const fitRooms = new WeakMap();
let fitObserver = null;
// Texts taken off the page, by WeakRef: one put back is watched again once the window changes size.
const parkedFits = new Set();

// Made out here, so it holds no text of its own (the first one fitted would be kept by it).
function onFitResize(entries) {
  // Refitted after this delivery, so the font change can't loop back into the observer.
  const due = new Set();
  for (const e of entries) {
    let f = fitting.get(e.target);
    const key = f ? 'width' : 'room';
    f ??= fitRooms.get(e.target);
    if (!f || !f.observed) continue;
    if (!e.target.isConnected) {
      // Taken off the page after being on it (a removed node gets a last, empty size). Not yet put
      // on it: still watched, for when it is.
      if (f.seen) park(f);
      continue;
    }
    f.seen = true;
    const w = Math.round(e.contentRect.width);
    if (w !== f[key]) {
      f[key] = w;
      due.add(f.fit);
    }
  }
  if (due.size) requestAnimationFrame(() => due.forEach((fn) => fn()));
}

function park(f) {
  const node = f.node;
  fitObserver.unobserve(node);
  if (f.parent) fitObserver.unobserve(f.parent);
  f.parent = null;
  f.observed = false;
  f.width = -1;
  f.room = -1;
  if (typeof WeakRef === 'undefined') return;
  parkedFits.add(new WeakRef(node));
  if (parkedFits.size === 1) window.addEventListener('resize', unpark);
}

function unpark() {
  for (const ref of [...parkedFits]) {
    const node = ref.deref();
    if (!node || node.isConnected) parkedFits.delete(ref);
    if (node?.isConnected) watchFit(node);
  }
  if (!parkedFits.size) window.removeEventListener('resize', unpark);
}

function watchFit(node) {
  const f = fitting.get(node);
  if (!f || typeof ResizeObserver === 'undefined') return;
  fitObserver ??= new ResizeObserver(onFitResize);
  if (!f.observed) {
    f.observed = true;
    fitObserver.observe(node);
  }
  const parent = node.parentElement;
  if (!f.parent && parent && !fitting.has(parent)) {
    f.parent = parent;
    fitRooms.set(parent, f);
    fitObserver.observe(parent);
  }
}

function fitText(node, min) {
  const fit = () => {
    if (!node.isConnected) return;
    // Back on the page after a while off it (a result screen left for the tool again).
    watchFit(node);
    node.style.fontSize = '';
    let size = parseFloat(getComputedStyle(node).fontSize) || 14;
    let guard = 40;
    // The text's own width against its box's, in fractions of a pixel (as the app's text measures
    // itself): scrollWidth and clientWidth are whole numbers, so a text 0.2 px too wide counted as
    // fitting and its last letters became "…". The fitted texts have no padding.
    const range = document.createRange();
    range.selectNodeContents(node);
    const over = () => node.scrollWidth > node.clientWidth
      || range.getBoundingClientRect().width > node.getBoundingClientRect().width + 0.02;
    while (over() && size > min && guard-- > 0) {
      size = Math.max(min, size - 0.5);
      node.style.fontSize = size + 'px';
    }
  };
  fitting.set(node, { node, fit, width: -1, room: -1, parent: null, observed: false, seen: false });
  watchFit(node);
  return fit;
}

// ---------------------------------------------------------------------------------------------
// Buttons

/**
 * A button (Buttons.kt), a pill: 'filled' is the Primary button (the one that finishes the job, one
 * a screen), 'tonal' the Tonal one, 'outlined' the Paper one and 'text' the Quiet one (text alone,
 * 40 px in its 48 px box: its pill is a span inside). An `icon` is a 20 px glyph before the label.
 * Extra options: tone 'danger' (error text, for a destructive paper or quiet button: never a red
 * fill), cls (more classes). Returns the <button>; el.setLabel(text) changes its label.
 */
export function button({ label, icon: name, variant = 'filled', onClick, disabled, type = 'button', tone, cls, ariaLabel } = {}) {
  const b = el('button', {
    type,
    class: ['ui-btn', `ui-btn--${variant}`, tone === 'danger' ? 'ui-btn--danger' : '', cls ?? ''].filter(Boolean).join(' '),
    'aria-label': ariaLabel,
  });
  const text = el('span', { class: 'ui-btn-label' }, label ?? '');
  const parts = [name ? icon(name, { size: 20 }) : null, text];
  if (variant === 'text') b.append(el('span', { class: 'ui-btn-pill' }, ...parts));
  else b.append(...parts.filter(Boolean));
  b.disabled = !!disabled;
  on(b, 'click', onClick);
  // Left alone when it says that already: WebKit drops a click whose words were put in anew between
  // press and release (a field's change event, on the way to the button, reads the label again).
  b.setLabel = (s) => { if (text.textContent !== s) text.textContent = s; };
  return b;
}

/**
 * A 48 px icon button with a 24 px glyph in the colour of the text around it, named for screen
 * readers by `label` (also its tooltip). With `selected` (true/false) it is a toggle button;
 * el.setSelected(b) changes it. variant 'standard', or 'paper' (also 'tonal' and 'filled', the
 * names it had): the paper icon button, a solid 40 px disc of paper with a primary glyph, for over
 * a page or a photo (the crop button on a page tile).
 */
export function iconButton({ icon: name, label, onClick, disabled, selected, variant = 'standard', cls } = {}) {
  const paper = variant !== 'standard';
  const b = el('button', {
    type: 'button',
    class: ['ui-icon-btn', paper ? 'ui-icon-btn--paper' : '', paper && variant !== 'paper' ? `ui-icon-btn--${variant}` : '', cls ?? ''].filter(Boolean).join(' '),
    'aria-label': label,
    title: label,
  }, icon(name, { size: 24 }));
  b.disabled = !!disabled;
  b.setSelected = (s) => {
    b.setAttribute('aria-pressed', String(!!s));
    b.classList.toggle('is-selected', !!s);
  };
  if (selected != null) b.setSelected(selected);
  b.setLabel = (s) => { b.setAttribute('aria-label', s); b.title = s; };
  on(b, 'click', onClick);
  return b;
}

/**
 * A tool button (Edit PDF's tools, the reader's Copy): a 24 px glyph in a 52 x 32 pill over its name
 * (labelMedium, shrinking to 8 px before it ends in "…"). With `toggle`, a tool that stays on
 * (Draw, Highlight): `aria-pressed`, its pill lilac while on; el.setPressed(b). el.setLabel(text).
 */
export function toolButton({ icon: name, label, onClick, disabled, toggle = false, pressed = false, cls } = {}) {
  const text = el('span', { class: 'ui-tool-label' }, label ?? '');
  const b = el('button', { type: 'button', class: 'ui-tool-btn' + (cls ? ' ' + cls : '') },
    el('span', { class: 'ui-tool-pill', 'aria-hidden': 'true' }, icon(name, { size: 24 })), text);
  fitText(text, 8);
  b.disabled = !!disabled;
  b.setPressed = (s) => { if (toggle) b.setAttribute('aria-pressed', String(!!s)); };
  b.setPressed(pressed);
  b.setLabel = (s) => { text.textContent = s ?? ''; };
  on(b, 'click', onClick);
  return b;
}

/**
 * The bottom action bar holding the screen's main button (ActionBar): a top sheet with its two top
 * corners round, the content centred and at most 480 px wide, kept clear of the phone's gesture
 * bar. One primary button takes the whole width; buttons beside it share the row 12 px apart.
 */
export function bottomBar(...children) {
  return el('div', { class: 'ui-bottombar' }, ...children);
}

// ---------------------------------------------------------------------------------------------
// Top app bar

const topBars = new WeakSet();
let barScrollListening = false;

/** How much of a bar's hairline shows, as content scrolls `y` px under it: fully from 12 px. */
const barLine = (bar, y) => {
  bar.style.setProperty('--ui-bar-line', String(Math.min(1, Math.max(0, y / 12))));
  bar.classList.toggle('is-scrolled', y > 0);
};

/** Shows the hairline of the bars inside whatever scrolled, as far as it is scrolled down. */
function onBarScroll(e) {
  const scroller = e.target === document ? document.scrollingElement : e.target;
  const inside = e.target === document ? document : e.target;
  if (!scroller || typeof inside.querySelectorAll !== 'function') return;
  for (const bar of inside.querySelectorAll('.ui-topbar')) {
    if (topBars.has(bar)) barLine(bar, scroller.scrollTop);
  }
}

/**
 * The top bar (UsugamiTopBar): solid ground, 60 px; a back button (onBack; named backLabel, by
 * default "Back"), a one-line <h1> title that shrinks to 16 px and then ends in "…" (with
 * `wordmark`, Home's "Usugami" in headlineMedium), an optional second line, actions and an overflow
 * menu. An action with an icon is an icon button named by its label; one with a label and no icon
 * is a quiet button (Recent files' "Clear list"). A hairline along its foot: `line` 'scroll' (the
 * default: it shows as content scrolls 12 px under the bar), 'always' (the reader) or 'never'.
 * Returns the <header>; el.setTitle(text), el.setSubtitle(text|null), el.actions (the buttons, in
 * order), el.back.
 */
export function topBar({ title, subtitle, onBack, backLabel, actions = [], menu: items, backDisabled, line = 'scroll', wordmark = false, userTitle = false } = {}) {
  const bar = el('header', { class: 'ui-topbar' + (line === 'always' ? ' ui-topbar--line' : line === 'never' ? ' ui-topbar--no-line' : '') + (wordmark ? ' ui-topbar--wordmark' : '') });
  let back = null;
  if (onBack) {
    back = iconButton({ icon: 'arrow_back', label: backLabel ?? t('back'), onClick: onBack, cls: 'ui-topbar-nav', disabled: backDisabled });
    bar.append(back);
  }
  const heading = el('h1', { class: 'ui-topbar-title', dir: userTitle ? userDir() : null }, title ?? '');
  const sub = el('p', { class: 'ui-topbar-subtitle' }, subtitle ?? '');
  sub.hidden = !subtitle;
  const titles = el('div', { class: 'ui-topbar-titles' }, heading, sub);
  bar.append(titles);
  const fit = fitText(heading, 16);
  const buttons = actions.map((a) => (a.icon || !a.label
    ? iconButton({ icon: a.icon, label: a.label, onClick: a.onClick, disabled: a.disabled, selected: a.selected })
    : button({ label: a.label, variant: 'text', onClick: a.onClick, disabled: a.disabled, cls: 'ui-topbar-text' })));
  const tail = el('div', { class: 'ui-topbar-actions' }, ...buttons);
  if (items?.length) {
    const more = iconButton({ icon: 'more_vert', label: t('web_more_options') });
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => menu(more, typeof items === 'function' ? items() : items));
    tail.append(more);
  }
  bar.append(tail);
  bar.setTitle = (s) => { heading.textContent = s; fit(); };
  bar.setSubtitle = (s) => { sub.textContent = s ?? ''; sub.hidden = !s; };
  bar.actions = buttons;
  bar.back = back;

  // The line follows whatever scrolls it (an ancestor, or the page): one listener for all bars,
  // which finds them as the page scrolls (one per bar kept every bar, and its screen).
  topBars.add(bar);
  if (!barScrollListening) {
    barScrollListening = true;
    document.addEventListener('scroll', onBarScroll, { capture: true, passive: true });
  }
  // A bar put on a page already scrolled starts with its line.
  requestAnimationFrame(() => {
    for (let n = bar.parentElement; n; n = n.parentElement) {
      if (n.scrollTop > 0 && n.scrollHeight > n.clientHeight) { barLine(bar, n.scrollTop); return; }
    }
    const y = document.scrollingElement?.scrollTop ?? 0;
    if (y > 0) barLine(bar, y);
  });
  return bar;
}

// ---------------------------------------------------------------------------------------------
// Choosing one of several: segmented buttons, filter chips (radio groups), and dropdown chips.

/**
 * Wires up a radio group of buttons: roving focus, arrow keys choose (as radio buttons do).
 * onRender(index of the chosen one, or -1) follows every change, the first included.
 */
function radioGroup(group, options, buttons, value, onChange, onRender) {
  let current = value;
  const enabled = () => buttons.filter((b) => !b.disabled);
  const render = () => {
    const anyChecked = options.some((o) => o.value === current);
    buttons.forEach((b, i) => {
      const checked = options[i].value === current;
      b.setAttribute('aria-checked', String(checked));
      b.classList.toggle('is-selected', checked);
      b.tabIndex = checked || (!anyChecked && b === enabled()[0]) ? 0 : -1;
    });
    onRender?.(options.findIndex((o) => o.value === current));
  };
  const choose = (i, notify) => {
    const v = options[i].value;
    const changed = v !== current;
    current = v;
    render();
    if (notify && changed) onChange?.(v);
  };
  buttons.forEach((b, i) => {
    b.addEventListener('click', () => choose(i, true));
    b.addEventListener('keydown', (e) => {
      const list = enabled();
      const at = list.indexOf(b);
      if (at < 0) return;
      const rtl = isRtl(group);
      let next = null;
      if (e.key === 'ArrowRight') next = at + (rtl ? -1 : 1);
      else if (e.key === 'ArrowLeft') next = at + (rtl ? 1 : -1);
      else if (e.key === 'ArrowDown') next = at + 1;
      else if (e.key === 'ArrowUp') next = at - 1;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = list.length - 1;
      else return;
      e.preventDefault();
      next = (next + list.length) % list.length;
      const target = list[next];
      target.focus();
      choose(buttons.indexOf(target), true);
    });
  });
  render();
  group.setValue = (v) => { current = v; render(); };
  liveProperty(group, 'value', () => current);
  group.setDisabled = (v, d) => {
    // setDisabled(true) turns off the whole group; setDisabled(value, true) one option.
    if (d === undefined) buttons.forEach((b) => { b.disabled = !!v; });
    else { const i = options.findIndex((o) => o.value === v); if (i >= 0) buttons[i].disabled = !!d; }
    render();
  };
}

/**
 * The segmented track (SegmentedTrack): a well the row's width with a white thumb under the chosen
 * option, which slides to the next one chosen; no thumb while no option is the value (a batch whose
 * files have different levels). As in the app there is no check mark, and a label too long for its
 * segment shrinks to fit (down to 8 px) before it ends in "…". A radio group: arrow keys choose.
 * el.setValue(v), el.value.
 * @param {{ options: { value: any, label: string, icon?: string, disabled?: boolean }[], value: any, onChange?: (v: any) => void, label?: string }} o
 */
export function segmented({ options, value, onChange, label, labelledBy } = {}) {
  const group = el('div', { class: 'ui-segmented', role: 'radiogroup', 'aria-label': label, 'aria-labelledby': labelledBy });
  group.style.setProperty('--segments', String(options.length));
  const thumb = el('span', { class: 'ui-segmented-thumb', 'aria-hidden': 'true' });
  const buttons = options.map((o) => {
    const text = el('span', { class: 'ui-segment-label' }, o.label);
    const b = el('button', { type: 'button', role: 'radio', class: 'ui-segment' }, o.icon ? icon(o.icon, { size: 18 }) : null, text);
    b.disabled = !!o.disabled;
    fitText(text, 8);
    return b;
  });
  group.append(thumb, ...buttons);
  let at = -1;
  const place = (i) => {
    group.classList.toggle('is-empty', i < 0);
    if (i < 0) { at = -1; return; }
    if (at < 0) {
      // From no thumb (or at first) it is simply there; from one place to another it slides.
      group.classList.add('is-placing');
      requestAnimationFrame(() => requestAnimationFrame(() => group.classList.remove('is-placing')));
    }
    group.style.setProperty('--ui-at', String(i));
    at = i;
  };
  radioGroup(group, options, buttons, value, onChange, place);
  return group;
}

/**
 * Choice chips (ChoiceChip), one of them chosen: paper pills, the chosen one lilac with a primary
 * edge, 40 px tall in a 48 px touch box. They wrap onto more lines when they don't fit. A radio
 * group: arrow keys choose. el.setValue(v), el.value.
 */
export function chips({ options, value, onChange, label, labelledBy } = {}) {
  const group = el('div', { class: 'ui-chips', role: 'radiogroup', 'aria-label': label, 'aria-labelledby': labelledBy });
  const buttons = options.map((o) => {
    const b = el('button', { type: 'button', role: 'radio', class: 'ui-chip ui-chip--filter' },
      o.icon ? icon(o.icon, { size: 18 }) : null,
      el('span', { class: 'ui-chip-label' }, o.label));
    b.disabled = !!o.disabled;
    return b;
  });
  group.append(...buttons);
  radioGroup(group, options, buttons, value, onChange);
  return group;
}

/** A motion of tokens.css: its duration in ms (0 when the system asks for no animation) and curve. */
function motion(name, curve = '--u-spring') {
  const css = getComputedStyle(document.documentElement);
  const ms = parseFloat(css.getPropertyValue(`--u-dur-${name}`)) || 0;
  return { duration: reducedMotion() ? 0 : ms, easing: css.getPropertyValue(curve).trim() || 'ease' };
}

/** Animates `node`'s width from `from` px to what it is now (a chip whose text changed). */
function resizeFrom(node, from) {
  const to = node.getBoundingClientRect().width;
  const { duration, easing } = motion('ui');
  if (!duration || Math.abs(to - from) < 0.5 || typeof node.animate !== 'function') return;
  node.classList.add('is-sizing');
  let run;
  try {
    run = node.animate([{ width: from + 'px' }, { width: to + 'px' }], { duration, easing });
  } catch {
    // A browser without linear() curves.
    run = node.animate([{ width: from + 'px' }, { width: to + 'px' }], { duration, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
  }
  run.finished.catch(() => {}).finally(() => node.classList.remove('is-sizing'));
}

/**
 * A chip showing "Label: Value" with a ▾ that opens a menu of the options (Options.kt OptionChip,
 * DropdownChip): a paper pill 40 px tall in a 48 px box; the chosen option has a check mark and is
 * announced as checked. An option's `short` text, when it has one, is what the chip shows ("Fit"
 * for "Fit (same as image)"). When its text changes length the chip changes width smoothly, and the
 * chips after it move along. el.setValue(v); el.setDisabled(disabled, shownText?) turns it off,
 * showing shownText as its value meanwhile (the orientation chip says "Same as image" while the
 * page size is Fit).
 */
export function dropdown({ label, options, value, onChange, disabled } = {}) {
  let current = value;
  let note = null;
  const text = el('span', { class: 'ui-chip-label' });
  const chip = el('button', { type: 'button', class: 'ui-chip ui-chip--assist ui-dropdown', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
    text, el('span', { class: 'ui-chip-trailing', 'aria-hidden': 'true' }, icon('arrow_drop_down', { size: 18 })));
  const render = () => {
    const o = options.find((x) => x.value === current);
    const shown = t('web_option_value', label, note ?? (o ? (o.short ?? o.label) : ''));
    if (text.textContent === shown) return;
    const from = chip.isConnected ? chip.getBoundingClientRect().width : null;
    text.textContent = shown;
    if (from) resizeFrom(chip, from);
  };
  chip.addEventListener('click', () => {
    menu(chip, options.map((o) => ({
      label: o.label,
      icon: o.icon,
      checked: o.value === current,
      disabled: o.disabled,
      onClick: () => {
        const changed = o.value !== current;
        current = o.value;
        render();
        if (changed) onChange?.(o.value);
      },
    })), { radio: true });
  });
  chip.disabled = !!disabled;
  render();
  chip.setValue = (v) => { current = v; render(); };
  chip.setDisabled = (d, shown = null) => { chip.disabled = !!d; note = d ? shown : null; render(); };
  liveProperty(chip, 'value', () => current);
  return chip;
}

/**
 * Makes `row` (an element that scrolls sideways: the options' chips, a row of pages, the looks)
 * fade at a side where more of it lies beyond the edge, over min(48 px, 15 % of its width): nothing
 * at rest at its start, or when it all shows. It gets the class ui-fade-edges, which also gives it
 * 16 px of room above and below (taken back with margins), so focus rings and page edges show.
 * Something in it reached with the keyboard scrolls whole into view, clear of the fades.
 * Returns a function that stops it.
 */
export function fadeEdges(row) {
  row.classList.add('ui-fade-edges');
  const update = () => {
    const room = row.scrollWidth - row.clientWidth;
    // The start is the right-hand side in a right-to-left row, where scrollLeft runs negative.
    const done = Math.abs(row.scrollLeft);
    row.style.setProperty('--fade-start', room > 1 && done > 1 ? '1' : '0');
    row.style.setProperty('--fade-end', room > 1 && done < room - 1 ? '1' : '0');
  };
  row.addEventListener('scroll', update, { passive: true });
  // Something in it reached with the keyboard comes whole into view, clear of the fades (as the
  // app brings a focused chip into view): the browser scrolls a focused thing only when none of it
  // shows, so a chip half under the fade at the end kept its ring cut off there.
  const reveal = (e) => {
    const item = e.target;
    if (item === row || !item.matches?.(':focus-visible') || row.scrollWidth - row.clientWidth <= 1) return;
    const r = row.getBoundingClientRect();
    const b = item.getBoundingClientRect();
    const margin = Math.max(0, Math.min(48, r.width * 0.15, (r.width - b.width) / 2));
    let by = 0;
    if (b.left < r.left + margin) by = b.left - (r.left + margin);
    else if (b.right > r.right - margin) by = b.right - (r.right - margin);
    if (Math.abs(by) >= 1) row.scrollBy({ left: by, behavior: 'instant' });
  };
  row.addEventListener('focusin', reveal);
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
  watch?.observe(row);
  for (const child of row.children) watch?.observe(child);
  // Children added later (chips or pages put in after the row was made) are watched too.
  const added = typeof MutationObserver === 'function' ? new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) watch?.observe(n);
    update();
  }) : null;
  added?.observe(row, { childList: true });
  update();
  return () => {
    row.removeEventListener('scroll', update);
    row.removeEventListener('focusin', reveal);
    watch?.disconnect();
    added?.disconnect();
    row.classList.remove('ui-fade-edges');
  };
}

// ---------------------------------------------------------------------------------------------
// Switches, check boxes, radio buttons, sliders and text fields

/**
 * A row with a label (and a detail line under it) and a switch at its end (SwitchRow); tapping
 * anywhere on the row flips it. At least 56 px tall, 16 px at the sides. The switch is
 * role=switch, named by the label and described by the detail. el.setChecked(b), el.setDisabled(b),
 * el.setLabel(text), el.setDetail(text), el.checked, el.switch (the button).
 */
export function switchRow({ label, detail, checked, onChange, disabled } = {}) {
  const id = uid('switch');
  const sw = el('button', {
    type: 'button', role: 'switch', class: 'ui-switch',
    'aria-labelledby': id + '-label', 'aria-describedby': detail ? id + '-detail' : null,
  }, el('span', { class: 'ui-switch-thumb' }));
  const labelEl = el('span', { class: 'ui-switch-label', id: id + '-label' }, label);
  const detailEl = detail ? el('span', { class: 'ui-switch-detail', id: id + '-detail' }, detail) : null;
  const row = el('div', { class: 'ui-switch-row' }, el('div', { class: 'ui-switch-text' }, labelEl, detailEl), sw);
  let state = !!checked;
  const render = () => {
    sw.setAttribute('aria-checked', String(state));
    row.classList.toggle('is-checked', state);
  };
  row.addEventListener('click', () => {
    if (sw.disabled) return;
    state = !state;
    render();
    // The switch keeps the focus, so a keyboard user can flip it again.
    if (document.activeElement !== sw) sw.focus({ preventScroll: true });
    onChange?.(state);
  });
  sw.disabled = !!disabled;
  row.classList.toggle('is-disabled', !!disabled);
  render();
  row.setChecked = (b) => { state = !!b; render(); };
  row.setDisabled = (b) => { sw.disabled = !!b; row.classList.toggle('is-disabled', !!b); };
  row.setDetail = (s) => { if (detailEl) detailEl.textContent = s; };
  // The switch is named by this text, so its name changes with it.
  row.setLabel = (s) => { labelEl.textContent = s ?? ''; };
  liveProperty(row, 'checked', () => state);
  row.switch = sw;
  return row;
}

/**
 * A check box in a row that is the control ("Apply to all pages"): Material's 18 px box, then 12 px,
 * then the label in bodyLarge. A real <input type=checkbox> inside a <label>.
 * el.setChecked(b), el.setDisabled(b), el.checked, el.input.
 */
export function checkboxRow({ label, checked, onChange, disabled } = {}) {
  const input = el('input', { type: 'checkbox', class: 'ui-check-input' });
  input.checked = !!checked;
  input.disabled = !!disabled;
  const row = el('label', { class: 'ui-check-row' }, input, el('span', { class: 'ui-checkbox', 'aria-hidden': 'true' }), el('span', { class: 'ui-check-label' }, label));
  input.addEventListener('change', () => onChange?.(input.checked));
  row.setChecked = (b) => { input.checked = !!b; };
  row.setDisabled = (b) => { input.disabled = !!b; };
  liveProperty(row, 'checked', () => input.checked);
  row.input = input;
  return row;
}

/**
 * Radio rows, one of them chosen (the Language and Appearance dialogs): each a full-width row at
 * least 48 px tall, a 20 px ring, 16 px, the label in bodyLarge. A `role=radiogroup` named by
 * `label` (or `labelledBy`) of real radio inputs in labels; an option's `lang` marks its label's
 * language ("Français" lang="fr"). onChange(value) as one is chosen. el.setValue(v), el.value.
 */
export function radioRows({ options, value, onChange, label, labelledBy } = {}) {
  const name = uid('radio');
  let current = value;
  const group = el('div', { class: 'ui-radio-rows', role: 'radiogroup', 'aria-label': label, 'aria-labelledby': labelledBy });
  const inputs = options.map((o) => {
    const input = el('input', { type: 'radio', class: 'ui-radio-input', name });
    input.checked = o.value === current;
    input.disabled = !!o.disabled;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      current = o.value;
      onChange?.(o.value);
    });
    group.append(el('label', { class: 'ui-radio-row' }, input, el('span', { class: 'ui-radio', 'aria-hidden': 'true' }), el('span', { class: 'ui-radio-label', lang: o.lang }, o.label)));
    return input;
  });
  group.setValue = (v) => { current = v; inputs.forEach((input, i) => { input.checked = options[i].value === v; }); };
  liveProperty(group, 'value', () => current);
  group.inputs = inputs;
  return group;
}

/**
 * A labelled slider (UsugamiSlider, an <input type=range>) showing its value as `format(value)`
 * beside the label, which a screen reader hears too: a 6 px track, filled in primary from its start
 * (or, `centered`, from the middle of the range) to the thumb, which grows while held or focused.
 * onChange follows the thumb as it moves; onCommit gets the value once it is let go.
 * el.setValue(v), el.value, el.input, el.setDisabled(b).
 */
export function slider({ label, min = 0, max = 100, step = 1, value = min, onChange, onCommit, format = (v) => String(v), disabled, centered = false } = {}) {
  const id = uid('slider');
  const input = el('input', { type: 'range', class: 'ui-slider-input', id, min: String(min), max: String(max), step: String(step) });
  input.value = String(value);
  input.disabled = !!disabled;
  const shown = el('span', { class: 'ui-slider-value', 'aria-hidden': 'true' });
  const fill = el('span', { class: 'ui-slider-fill' });
  const wrap = el('div', { class: 'ui-slider' + (centered ? ' is-centered' : '') },
    el('div', { class: 'ui-slider-head' }, el('label', { class: 'ui-slider-label', for: id }, label), shown),
    el('div', { class: 'ui-slider-control' }, el('span', { class: 'ui-slider-rail', 'aria-hidden': 'true' }, fill), input));
  const render = () => {
    const v = Number(input.value);
    const text = format(v);
    shown.textContent = text;
    input.setAttribute('aria-valuetext', text);
    // From the input, not from the options: a screen may change its min and max afterwards.
    const lo = Number(input.min);
    const span = Number(input.max) - lo;
    const f = span > 0 ? Math.min(1, Math.max(0, (v - lo) / span)) : 0;
    wrap.style.setProperty('--ui-from', String(centered ? Math.min(f, 0.5) : 0));
    wrap.style.setProperty('--ui-to', String(centered ? Math.max(f, 0.5) : f));
    wrap.classList.toggle('is-disabled', input.disabled);
  };
  input.addEventListener('input', () => { render(); onChange?.(Number(input.value)); });
  input.addEventListener('change', () => onCommit?.(Number(input.value)));
  render();
  wrap.setValue = (v) => { input.value = String(v); render(); };
  wrap.setDisabled = (b) => { input.disabled = !!b; render(); };
  liveProperty(wrap, 'value', () => Number(input.value));
  wrap.input = input;
  return wrap;
}

/**
 * A text field cut into the paper as a well (WellField), with a label that floats above the value
 * once it is focused or filled: an optional suffix (".pdf"), helper text under it, or an error in
 * its place (its edge and label in the error colour; announced as it appears).
 * More options: type ('text', 'password', 'number', ...), autocomplete, maxLength, multiline (a
 * <textarea>), disabled, spellcheck, onChange (on blur after a change), compact (44 px, keeping its
 * resting edge while focused: the reader's Find), ltr (numbers such as "1,3-5", read left to right).
 * el.setValue(v), el.setError(text|null), el.setHelper(text), el.setLabel(text), el.setDisabled(b),
 * el.setSuffix(text|null), el.focus(), el.value, el.input.
 */
export function textField({
  label, value = '', suffix, prefix, helper, error, placeholder, inputmode, onInput, onEnter, onChange,
  type = 'text', autocomplete, maxLength, multiline, disabled, spellcheck, rows = 3, compact = false, ltr = false,
} = {}) {
  const id = uid('field');
  const supportId = id + '-support';
  const suffixId = id + '-suffix';
  const input = multiline
    ? el('textarea', { class: 'ui-field-input', id, rows: String(rows) })
    : el('input', { class: 'ui-field-input', id, type });
  if (inputmode) input.setAttribute('inputmode', inputmode);
  if (ltr) input.setAttribute('dir', 'ltr');
  if (autocomplete) input.setAttribute('autocomplete', autocomplete);
  if (maxLength) input.maxLength = maxLength;
  if (placeholder) input.placeholder = placeholder;
  if (spellcheck != null) input.spellcheck = !!spellcheck;
  if (type === 'password') {
    // A password keyboard shows no suggestions and learns nothing typed here.
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    input.spellcheck = false;
  }
  input.value = value ?? '';
  input.disabled = !!disabled;
  // The label names the input (for=) and is drawn over the well by components.css; as text it is
  // hidden from screen readers, so browse mode says it once, as the field's name, not again after it.
  const labelEl = el('label', { class: 'ui-field-label', for: id, 'aria-hidden': 'true' }, label ?? '');
  // The well's edge, drawn over it.
  const outline = el('span', { class: 'ui-field-outline', 'aria-hidden': 'true' });
  // The suffix is for the eye; a screen reader hears it in the field's description, "(.pdf)".
  let suffixEl = null;
  let suffixSaid = null;
  const box = el('div', { class: 'ui-field-box' },
    labelEl,
    prefix ? el('span', { class: 'ui-field-prefix', dir: 'auto' }, prefix) : null,
    input, outline);
  /** Shows `s` after the value (and says it in the field's description), or no suffix for null. */
  const setSuffix = (s) => {
    if (s) {
      if (!suffixEl) {
        suffixEl = el('span', { class: 'ui-field-suffix', 'aria-hidden': 'true', dir: 'auto' });
        suffixSaid = el('span', { id: suffixId });
        suffixSaid.hidden = true;
        input.after(suffixEl, suffixSaid);
      }
      suffixEl.textContent = s;
      suffixSaid.textContent = `(${s})`;
    } else {
      suffixEl?.remove();
      suffixSaid?.remove();
      suffixEl = suffixSaid = null;
    }
    input.setAttribute('aria-describedby', [suffixSaid ? suffixId : null, supportId].filter(Boolean).join(' '));
  };
  setSuffix(suffix);
  const support = el('div', { class: 'ui-field-support', id: supportId, 'aria-live': 'polite' });
  const field = el('div', { class: 'ui-field' + (multiline ? ' ui-field--multiline' : '') + (label ? '' : ' ui-field--nolabel') + (compact ? ' ui-field--compact' : '') }, box, support);
  field.classList.toggle('is-disabled', !!disabled);
  let helperText = helper ?? '';
  let errorText = error ?? null;
  const render = () => {
    // The label rests in the value's place while the field is empty and not focused (the
    // placeholder shows once it is focused).
    field.classList.toggle('is-filled', input.value !== '');
    field.classList.toggle('is-error', !!errorText);
    if (errorText) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    support.textContent = errorText || helperText || '';
    support.hidden = !support.textContent;
  };
  input.addEventListener('input', () => { render(); onInput?.(input.value); });
  if (onChange) input.addEventListener('change', () => onChange(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !multiline && !e.isComposing) {
      if (onEnter) { e.preventDefault(); onEnter(input.value); }
    }
  });
  // Tapping the box (around the input, the suffix) puts the cursor in the field.
  box.addEventListener('mousedown', (e) => {
    if (e.target !== input) { e.preventDefault(); input.focus(); }
  });
  render();
  field.setValue = (v) => { input.value = v ?? ''; render(); };
  field.setError = (s) => { errorText = s || null; render(); };
  field.setHelper = (s) => { helperText = s ?? ''; render(); };
  field.setLabel = (s) => {
    labelEl.textContent = s ?? '';
    field.classList.toggle('ui-field--nolabel', !s);
  };
  field.setDisabled = (b) => { input.disabled = !!b; field.classList.toggle('is-disabled', !!b); };
  field.setSuffix = setSuffix;
  field.focus = (o) => input.focus(o);
  liveProperty(field, 'value', () => input.value);
  field.input = input;
  return field;
}

/**
 * The search field (Home's): a well with a 24 px search glyph, the placeholder, one line, and a
 * Clear button (named `clearLabel`) while there is text. An <input type=search> named by `label`
 * (by default the placeholder); the keyboard's search key only closes the keyboard.
 * onInput(text) as it is typed (and cleared). el.setValue(v), el.value, el.input, el.clearButton.
 */
export function searchField({ placeholder, label, value = '', onInput, clearLabel, id } = {}) {
  const input = el('input', { type: 'search', class: 'ui-field-input', id, placeholder, 'aria-label': label ?? placeholder, enterkeyhint: 'search', autocomplete: 'off' });
  input.value = value ?? '';
  const clearBtn = iconButton({ icon: 'close', label: clearLabel ?? '' });
  const box = el('div', { class: 'ui-field-box' },
    el('span', { class: 'ui-field-lead', 'aria-hidden': 'true' }, icon('search', { size: 24 })),
    input, clearBtn, el('span', { class: 'ui-field-outline', 'aria-hidden': 'true' }));
  const field = el('div', { class: 'ui-field ui-field--nolabel ui-field--search' }, box);
  const render = () => {
    clearBtn.hidden = input.value === '';
    field.classList.toggle('is-filled', input.value !== '');
  };
  input.addEventListener('input', () => { render(); onInput?.(input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); input.blur(); } });
  clearBtn.addEventListener('click', () => { input.value = ''; render(); onInput?.(''); input.focus(); });
  box.addEventListener('mousedown', (e) => {
    if (e.target === box || e.target.closest('.ui-field-lead')) { e.preventDefault(); input.focus(); }
  });
  render();
  field.setValue = (v) => { input.value = v ?? ''; render(); };
  liveProperty(field, 'value', () => input.value);
  field.input = input;
  field.clearButton = clearBtn;
  return field;
}

/**
 * A busy ring (CircularProgress): 40 px, a 2.5 px primary stroke with round ends, no track; with
 * `onPaper`, ink purple, for over a white page or a photo (the dark theme's lilac doesn't show on
 * white). A `role=status` named by `label`.
 */
export function busyRing({ label, size = 40, onPaper = false } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const circle = document.createElementNS(ns, 'circle');
  for (const [k, v] of Object.entries({ cx: '20', cy: '20', r: '18.75', 'stroke-width': '2.5' })) circle.setAttribute(k, v);
  svg.append(circle);
  return el('span', { class: 'ui-busy' + (onPaper ? ' ui-busy--paper' : ''), role: 'status', 'aria-label': label }, svg);
}

/** A linear progress indicator; fraction null for one that runs without end. el.setValue(f|null). */
export function linearProgress({ value = null, label } = {}) {
  const bar = el('div', { class: 'ui-progress', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100' },
    el('div', { class: 'ui-progress-bar' }));
  bar.setValue = (f) => {
    const known = typeof f === 'number' && Number.isFinite(f);
    bar.classList.toggle('is-indeterminate', !known);
    if (known) {
      const pct = Math.max(0, Math.min(1, f)) * 100;
      bar.style.setProperty('--value', pct + '%');
      bar.setAttribute('aria-valuenow', String(Math.round(pct)));
    } else {
      bar.removeAttribute('aria-valuenow');
    }
  };
  bar.setValue(value);
  return bar;
}

// ---------------------------------------------------------------------------------------------
// Sheets, rows and notes

/**
 * A sheet (Sheet.kt): paper lying on the ground holding one group of related controls or rows,
 * 16 px corners and a hairline edge, its content clipped to its shape. `variant` 'plain' or
 * 'lilac' (the brand level: the Scan block, something chosen; one a screen) or 'lifted' (a row held
 * to be moved). With `onClick` (or `href`) the whole sheet is one button (or link) with no other
 * role, tinted while pressed; else a plain <div> with no role, or `role=group` with `group` (named
 * by `label`). `divided`: a hairline over each child after the first, from 56 px (or `inset`).
 * `padded`: 16 px inside. `content` is a node or nodes.
 */
export function sheet({ content, onClick, href, variant = 'plain', group = false, label, divided = false, inset, padded = false, disabled, cls } = {}) {
  const classes = ['ui-surface', variant !== 'plain' ? `ui-surface--${variant}` : '', onClick || href ? 'ui-surface--clickable' : '',
    divided ? 'ui-divided' : '', padded ? 'ui-surface--padded' : '', cls ?? ''].filter(Boolean).join(' ');
  const parts = [].concat(content ?? []);
  let root;
  if (href) root = el('a', { class: classes, href }, ...parts);
  else if (onClick) {
    root = el('button', { type: 'button', class: classes }, ...parts);
    root.disabled = !!disabled;
  } else root = el('div', { class: classes, role: group ? 'group' : null, 'aria-label': group ? label : null }, ...parts);
  if (inset != null) root.style.setProperty('--ui-divider-inset', inset + 'px');
  on(root, 'click', onClick);
  return root;
}

/** A hairline across a sheet from `inset` px (0: between unlike blocks of one sheet), hidden from screen readers. */
export function divider({ inset = 0 } = {}) {
  const line = el('div', { class: 'ui-divider', 'aria-hidden': 'true' });
  if (inset) line.style.setProperty('--ui-divider-inset', inset + 'px');
  return line;
}

/** A note on the ground (bodySmall, the secondary text colour, 8 px in): a <p>. Give it an id to describe a control with it. */
export function note(text, { id } = {}) {
  return el('p', { class: 'ui-note', id }, text);
}

/** A note set into the paper as a well (Document info): a `role=group` named by `label` when given. */
export function wellNote(content, { label } = {}) {
  return el('div', { class: 'ui-well-note', role: 'group', 'aria-label': label }, ...[].concat(content ?? []));
}

/**
 * A tool card as on Home: a sheet holding one row, its icon, title and detail; the whole row is one
 * button (or a link, with href). `trailing` is a node at the end, outside the button. Returns the card.
 */
export function card({ icon: name, title, detail, onClick, href, trailing } = {}) {
  const text = el('span', { class: 'ui-card-text' },
    el('span', { class: 'ui-card-title' }, title),
    detail ? el('span', { class: 'ui-card-detail' }, detail) : null);
  const lead = name ? el('span', { class: 'ui-card-icon', 'aria-hidden': 'true' }, icon(name, { size: 24 })) : null;
  const main = href
    ? el('a', { class: 'ui-card-main', href }, lead, text)
    : onClick ? el('button', { type: 'button', class: 'ui-card-main' }, lead, text) : el('div', { class: 'ui-card-main' }, lead, text);
  on(main, 'click', onClick);
  return el('div', { class: 'ui-card' + (onClick || href ? ' is-clickable' : '') }, main, trailing ? el('div', { class: 'ui-card-trailing' }, trailing) : null);
}

/**
 * How many sheets lie under a document's first page (Stack.kt's stackCount): none for one page (or
 * when it isn't known), one for two, two for more. components.css draws them from `data-sheets` (see
 * kit.md, "The fanned stack"). pagegrid.js passes it on.
 */
export function stackCount(pages) {
  if (!(pages > 1)) return 0;
  return pages === 2 ? 1 : 2;
}

/**
 * A picked file as the app's input cards show it: a thumbnail (a node, or a promise of one, shown
 * as it arrives over a placeholder), its name on up to two lines, a detail line ("3 pages · 619 kB"),
 * a Remove button named after it, and optional `actions` (nodes) under it. `options` (a node) goes
 * between the name and the actions. size 'large' (58×78, the default) or 'small' (44×58).
 * `pages`: how many pages the document has, once known; its other pages are then fanned under the
 * thumbnail (one sheet for two pages, two for more), as the app's input cards show a PDF.
 * el.setDetail(text), el.setName(text), el.setThumbnail(node|promise), el.setPages(n), el.body
 * (where options go).
 */
export function fileCard({ name, detail, thumbnail, onRemove, actions, options, pages, size = 'large', placeholderIcon = 'picture_as_pdf' } = {}) {
  const thumb = el('div', { class: 'ui-file-thumb ui-file-thumb--' + size, 'aria-hidden': 'true' }, icon(placeholderIcon, { size: 24 }));
  // The file's other pages, fanned under its thumbnail (components.css draws them from data-sheets).
  const setPages = (n) => {
    const sheets = stackCount(n);
    if (sheets) thumb.dataset.sheets = String(sheets);
    else delete thumb.dataset.sheets;
  };
  setPages(pages);
  const nameEl = el('span', { class: 'ui-file-name', dir: userDir() }, name);
  const detailEl = el('span', { class: 'ui-file-detail' }, detail ?? '');
  detailEl.hidden = !detail;
  const head = el('div', { class: 'ui-file-head' }, thumbnail !== null ? thumb : null, el('div', { class: 'ui-file-text' }, nameEl, detailEl));
  let removeBtn = null;
  if (onRemove) {
    removeBtn = iconButton({ icon: 'close', label: t('remove_file', name), onClick: onRemove });
    head.append(removeBtn);
  }
  const body = el('div', { class: 'ui-file-body' });
  if (options) body.append(options);
  const cardEl = el('div', { class: 'ui-file-card' }, head, body);
  if (actions?.length) cardEl.append(el('div', { class: 'ui-file-actions' }, ...actions));
  body.hidden = !options;
  let token = 0;
  const setThumbnail = (node) => {
    const mine = ++token;
    Promise.resolve(node).then((n) => {
      if (mine !== token || !n) return;
      n.classList?.add('ui-fade-in');
      clear(thumb);
      thumb.append(n);
      thumb.classList.add('has-picture');
    }, () => { /* the placeholder stays */ });
  };
  if (thumbnail) setThumbnail(thumbnail);
  cardEl.setDetail = (s) => { detailEl.textContent = s ?? ''; detailEl.hidden = !s; };
  cardEl.setName = (s) => { nameEl.textContent = s; removeBtn?.setLabel(t('remove_file', s)); };
  cardEl.setThumbnail = setThumbnail;
  cardEl.setPages = setPages;
  cardEl.body = body;
  cardEl.removeButton = removeBtn;
  return cardEl;
}

/**
 * A row of a sheet (SheetRow): a 24 px leading icon in primary (or any `leading` node), the title
 * and a detail line, and a trailing node; at least 56 px tall. With onClick (or href) the row is
 * one button (or link) named by its title and detail, the trailing node outside it; its press tint
 * and focus ring cover the whole row. Put rows in a sheet({ divided: true }) for the hairlines
 * between them. `action`: an action row ("Add PDFs", the result's rows): its words in one line of
 * bodyLarge, 52 px tall at least; 'primary' also draws them in primary.
 */
export function listItem({ icon: name, leading, title, detail, trailing, onClick, href, action } = {}) {
  const lead = leading ?? (name ? el('span', { class: 'ui-list-icon', 'aria-hidden': 'true' }, icon(name, { size: 24 })) : null);
  const text = el('span', { class: 'ui-list-text' },
    el('span', { class: 'ui-list-title' }, title),
    detail ? el('span', { class: 'ui-list-detail' }, detail) : null);
  const main = href
    ? el('a', { class: 'ui-list-main', href }, lead, text)
    : onClick ? el('button', { type: 'button', class: 'ui-list-main' }, lead, text) : el('div', { class: 'ui-list-main' }, lead, text);
  on(main, 'click', onClick);
  const cls = ['ui-list-item', onClick || href ? 'is-clickable' : '', action ? 'ui-list-item--action' : '', action === 'primary' ? 'ui-list-item--primary' : ''].filter(Boolean).join(' ');
  return el('div', { class: cls }, main, trailing ? el('div', { class: 'ui-list-trailing' }, trailing) : null);
}

/** A section heading on the ground over a group (Home's "Create PDF", say): a real heading, `level` (2) its level. */
export function sectionHeading(text, { level = 2 } = {}) {
  return el(`h${Math.min(6, Math.max(2, level))}`, { class: 'ui-section-heading' }, text);
}

// ---------------------------------------------------------------------------------------------
// Picking files: the empty state and dropping or pasting files

/**
 * What a screen shows before it has a file: an icon, a title, a detail line and buttons
 * (`actions`). With onClick and no actions the whole card is one button, as the app's "Choose PDF"
 * card. With onFiles it is also a drop zone (see dropZone: accept, multiple), and on computers it
 * says files can be dropped on it.
 */
export function emptyState({ icon: name = 'add', title, detail, actions = [], onClick, onFiles, accept, multiple = true } = {}) {
  const parts = [
    el('span', { class: 'ui-empty-icon', 'aria-hidden': 'true' }, icon(name, { size: 36 })),
    el('span', { class: 'ui-empty-title' }, title),
    detail ? el('span', { class: 'ui-empty-detail' }, detail) : null,
    onFiles ? el('span', { class: 'ui-empty-drop' }, t('web_drop_hint')) : null,
  ];
  let root;
  if (onClick && !actions.length) {
    root = el('button', { type: 'button', class: 'ui-empty is-clickable' }, ...parts);
    root.addEventListener('click', onClick);
  } else {
    root = el('div', { class: 'ui-empty' }, ...parts, actions.length ? el('div', { class: 'ui-empty-actions' }, ...actions) : null);
  }
  if (onFiles) root.detachDrop = dropZone(root, { accept, multiple, onFiles });
  return root;
}

/** Whether the FileItem is of the kind(s) `accept` names (a kind, a list of kinds, an accept string or a test). */
export function accepts(accept, item) {
  if (accept == null || accept === '' || accept === '*') return true;
  if (typeof accept === 'function') return !!accept(item);
  if (Array.isArray(accept)) return accept.some((a) => accepts(a, item));
  if (ACCEPT[accept]) return fileKind(item) === accept;
  // An accept string: ".pdf,application/pdf,image/*".
  const kind = fileKind(item);
  return accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).some((token) => {
    if (token.startsWith('.')) return kindOfName('x' + token) === kind || item.name?.toLowerCase().endsWith(token);
    if (token.endsWith('/*')) return (item.type ?? '').toLowerCase().startsWith(token.slice(0, -1)) || (token === 'image/*' && kind === 'image');
    return (item.type ?? '').toLowerCase() === token || kindOfType(token) === kind;
  });
}

// The paste zones, newest last. A zone is held weakly (through its target, see zoneHolder): one
// whose screen is gone is let go even if its detach() was never called. A zone whose target is off
// the page for a while (a result screen showing in its place) is passed over, and takes a paste
// again once it is back; only its detach() takes it off the list.
const pasteZones = [];
const zoneHolder = new WeakMap();
let pasteListening = false;

const zoneRef = (zone) => (typeof WeakRef === 'function' ? new WeakRef(zone) : { deref: () => zone });

function onPaste(e) {
  const files = e.clipboardData?.files;
  if (!files?.length) return;
  // Pasting into a text field is left to it, and nothing is taken while a dialog is open.
  const active = document.activeElement;
  if (active && (active.isContentEditable || /^(INPUT|TEXTAREA)$/.test(active.tagName) && !['range', 'checkbox', 'radio', 'button', 'file'].includes(active.type))) return;
  for (let i = pasteZones.length - 1; i >= 0; i--) {
    const z = pasteZones[i].deref();
    if (!z) { pasteZones.splice(i, 1); continue; }
    if (!z.target.isConnected) continue;
    if (!z.target.getClientRects().length || z.target.closest('[inert]')) continue;
    const dialog = document.querySelector('dialog[open]');
    if (dialog && !dialog.contains(z.target)) return;
    e.preventDefault();
    z.handle(files);
    return;
  }
}

// Drops a zone has taken the files of, so a zone around it only resets itself.
const droppedOn = new WeakSet();

// Files dropped outside a drop zone would otherwise open in the tab, leaving the app.
let guardInstalled = false;
function installDropGuard() {
  if (guardInstalled) return;
  guardInstalled = true;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
}

/**
 * Makes `target` take files dropped on it, and pasted while it shows (the most recent drop zone on
 * screen takes a paste). Files of another kind than `accept` (a kind such as 'pdf', a list of
 * kinds, or an accept string) are left out, and a snackbar names them; with multiple false only
 * the first is taken. onFiles(fileItems) gets the rest. While files are dragged over it, the target
 * has the class is-dragover. Returns a function that stops it.
 */
export function dropZone(target, { accept, multiple = true, onFiles, paste = true } = {}) {
  installDropGuard();
  let depth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const handle = async (fileList) => {
    const items = await toFileItems(fileList, {
      onUnreadable: (bad) => snackbar(tp('web_files_unreadable', bad.length, bad.length)),
    });
    const taken = items.filter((i) => accepts(accept, i));
    const left = items.filter((i) => !taken.includes(i));
    if (left.length) snackbar(tp('share_unsupported', left.length, left.length, listOfNames(left.map((i) => i.name))));
    const chosen = multiple ? taken : taken.slice(0, 1);
    if (chosen.length) onFiles?.(chosen);
  };
  const enter = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    target.classList.add('is-dragover');
  };
  const over = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const leave = () => {
    depth = Math.max(0, depth - 1);
    if (!depth) target.classList.remove('is-dragover');
  };
  const drop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    target.classList.remove('is-dragover');
    // The innermost zone takes the files; the drop goes on up so a zone around it lets go of its
    // highlight too (stopped there, the outer one stayed marked as a drop target).
    if (droppedOn.has(e)) return;
    droppedOn.add(e);
    if (e.dataTransfer.files?.length) handle(e.dataTransfer.files);
  };
  target.addEventListener('dragenter', enter);
  target.addEventListener('dragover', over);
  target.addEventListener('dragleave', leave);
  target.addEventListener('drop', drop);
  const zone = { target, handle };
  let entry = null;
  if (paste) {
    // Kept alive by its target only (a WeakMap entry), so the list doesn't keep the screen.
    if (!zoneHolder.has(target)) zoneHolder.set(target, new Set());
    zoneHolder.get(target).add(zone);
    for (let i = pasteZones.length - 1; i >= 0; i--) if (!pasteZones[i].deref()) pasteZones.splice(i, 1);
    entry = zoneRef(zone);
    pasteZones.push(entry);
    if (!pasteListening) {
      pasteListening = true;
      document.addEventListener('paste', onPaste);
    }
  }
  return () => {
    target.removeEventListener('dragenter', enter);
    target.removeEventListener('dragover', over);
    target.removeEventListener('dragleave', leave);
    target.removeEventListener('drop', drop);
    zoneHolder.get(target)?.delete(zone);
    const i = pasteZones.indexOf(entry);
    if (i >= 0) pasteZones.splice(i, 1);
  };
}

// ---------------------------------------------------------------------------------------------
// Dialogs: one modal <dialog> filling the screen, its surface inside. Escape and a tap outside
// close it (unless it can't be dismissed), Tab stays inside it, and the focus goes back to where
// it was when it closes.

let openModals = 0;

function focusables(root) {
  return Array.from(root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
    .filter((n) => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length && !n.closest('[hidden]'));
}

/**
 * Opens a modal dialog around `surface`. Returns { dialog, close(result), closed: Promise<result> }.
 * dismissible: Escape and a tap on the scrim close it with `dismissResult`.
 */
function openModal(surface, { cls = '', role = 'dialog', labelledBy, describedBy, dismissible = true, dismissResult = null, initialFocus } = {}) {
  const dialog = el('dialog', { class: 'ui-dialog ' + cls, role: role === 'dialog' ? null : role, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy, 'aria-modal': 'true' }, surface);
  const previous = document.activeElement;
  let resolveClosed;
  const closed = new Promise((r) => { resolveClosed = r; });
  let done = false;
  const close = (result) => {
    if (done) return;
    done = true;
    dialog.classList.add('is-closing');
    const finish = () => {
      if (dialog.open) dialog.close();
      dialog.remove();
      openModals = Math.max(0, openModals - 1);
      if (!openModals) document.documentElement.classList.remove('ui-modal-open');
      if (previous && previous.isConnected && typeof previous.focus === 'function' && !document.querySelector('dialog[open]:not(.is-closing)')?.contains(document.activeElement)) {
        previous.focus({ preventScroll: true });
      }
      resolveClosed(result);
    };
    const ms = parseFloat(getComputedStyle(dialog).getPropertyValue('--ui-exit')) || 0;
    if (ms > 0) setTimeout(finish, ms); else finish();
  };
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (dismissible) close(dismissResult);
  });
  // A tap on the scrim, outside the surface.
  let downOnScrim = false;
  dialog.addEventListener('pointerdown', (e) => { downOnScrim = e.target === dialog; });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && downOnScrim && dismissible) close(dismissResult);
    downOnScrim = false;
  });
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const list = focusables(surface);
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0];
    const last = list[list.length - 1];
    if (e.shiftKey && (document.activeElement === first || !surface.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !surface.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  });
  document.body.append(dialog);
  openModals++;
  document.documentElement.classList.add('ui-modal-open');
  dialog.showModal();
  const target = typeof initialFocus === 'function' ? initialFocus() : initialFocus;
  (target ?? focusables(surface)[0] ?? surface).focus?.({ preventScroll: true });
  return { dialog, close, closed };
}

/**
 * A Material alert dialog: title, message (text or a node), and its buttons at the end: `dismiss`
 * (if given) and `confirm`. destructive: the confirm button is in the error colour and the focus
 * starts on the other one. Escape or a tap outside dismisses. Resolves true when confirmed.
 * describe (true): the message is the dialog's description; false for a message that is controls
 * (a list of choices), which a screen reader would otherwise read out whole as the description.
 * canConfirm(): while it says no, the confirm button is off (asked again as anything in the message
 * is typed in), and Enter in a field of the message confirms when it says yes. initialFocus: the
 * element the focus starts on (a field of the message), else a button as above.
 */
export function alertDialog({ title, message, confirm, dismiss, destructive, describe = true, canConfirm, initialFocus } = {}) {
  const id = uid('alert');
  const cancelBtn = dismiss ? button({ label: dismiss, variant: 'text' }) : null;
  const okBtn = button({ label: confirm ?? t('ok'), variant: 'text', tone: destructive ? 'danger' : null });
  const surface = el('div', { class: 'ui-dialog-surface ui-alert' + (message == null ? ' ui-alert--bare' : '') },
    title ? el('h2', { class: 'ui-dialog-title', id: id + '-title' }, title) : null,
    message != null ? el('div', { class: 'ui-dialog-body', id: id + '-body' }, message) : null,
    el('div', { class: 'ui-dialog-actions' }, cancelBtn, okBtn));
  const modal = openModal(surface, {
    role: 'alertdialog',
    labelledBy: title ? id + '-title' : null,
    describedBy: message != null && describe ? id + '-body' : null,
    dismissResult: false,
    initialFocus: initialFocus ?? (destructive && cancelBtn ? cancelBtn : okBtn),
  });
  const can = () => !canConfirm || !!canConfirm();
  if (canConfirm) {
    const render = () => { okBtn.disabled = !can(); };
    render();
    // After the field's own handler (which may change what was typed).
    surface.addEventListener('input', render);
    surface.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT' || !surface.querySelector('.ui-dialog-body')?.contains(e.target)) return;
      e.preventDefault();
      if (can()) modal.close(true);
    });
  }
  cancelBtn?.addEventListener('click', () => modal.close(false));
  okBtn.addEventListener('click', () => { if (can()) modal.close(true); });
  return modal.closed.then((r) => r === true);
}

/**
 * Asks for a PDF's password (PdfToolScreen's PasswordDialog): "“name” is protected. Enter its
 * password to continue.", a password field, Cancel and Open PDF (off while the field is empty).
 * `wrong` shows "That password didn't open the PDF." under the field; typing clears it.
 * With `check(password): Promise<boolean>` the dialog stays open while the password is tried and
 * says so in place when it is wrong, resolving only with one that works; an error check throws
 * closes the dialog and rejects with it. Aborting `signal` (the screen asking is left) closes it.
 * Resolves with the password, or null when cancelled.
 */
export function passwordDialog({ fileName, wrong = false, check, signal } = {}) {
  const id = uid('password');
  const field = textField({
    label: t('pdf_password_hint'),
    type: 'password',
    autocomplete: 'off',
    error: wrong ? t('pdf_wrong_password') : null,
    onInput: () => { field.setError(null); render(); },
    onEnter: () => { if (canUnlock()) unlock(); },
  });
  const cancelBtn = button({ label: t('cancel'), variant: 'text' });
  const okBtn = button({ label: t('pdf_unlock'), variant: 'text' });
  const surface = el('div', { class: 'ui-dialog-surface ui-alert ui-password' },
    el('h2', { class: 'ui-dialog-title', id: id + '-title' }, t('pdf_password_title')),
    el('div', { class: 'ui-dialog-body' }, el('p', { id: id + '-body' }, t('pdf_password_body', fileName)), field),
    el('div', { class: 'ui-dialog-actions' }, cancelBtn, okBtn));
  let unlocking = false;
  const canUnlock = () => field.value !== '' && !unlocking;
  const render = () => { okBtn.disabled = !canUnlock(); };
  const modal = openModal(surface, { labelledBy: id + '-title', describedBy: id + '-body', dismissResult: null, initialFocus: field.input });
  // A very short window (400 % zoom) scrolls the dialog: the field typed in is brought into view.
  requestAnimationFrame(() => { if (document.activeElement === field.input) field.input.scrollIntoView?.({ block: 'nearest' }); });
  const unlock = async () => {
    const password = field.value;
    if (!check) { modal.close(password); return; }
    unlocking = true;
    render();
    surface.setAttribute('aria-busy', 'true');
    let ok = false;
    try {
      ok = await check(password);
    } catch (e) {
      failure = e;
      modal.close(null);
      return;
    }
    unlocking = false;
    surface.removeAttribute('aria-busy');
    if (ok) { modal.close(password); return; }
    field.setError(t('pdf_wrong_password'));
    field.input.select();
    render();
  };
  let failure = null;
  cancelBtn.addEventListener('click', () => modal.close(null));
  okBtn.addEventListener('click', () => { if (canUnlock()) unlock(); });
  render();
  // Gone with the screen that asked: nothing more is tried, and nobody is told of a failure.
  const onAbort = () => modal.close(null);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  return modal.closed.then((r) => {
    signal?.removeEventListener('abort', onAbort);
    if (signal?.aborted) return null;
    if (failure) throw failure;
    return r;
  });
}

/**
 * A modal bottom sheet (UsugamiBottomSheet): up from the bottom of the screen at every width, at
 * most 640 px wide and centred, its top corners round, with a handle (swiping it down closes the
 * sheet). `content` is a node (or nodes), `actions` buttons along its bottom. Escape or a tap on
 * the scrim closes it (dismissible), then onClose() is called. Returns { el (the surface), dialog,
 * body, close(), closed }.
 */
export function bottomSheet({ title, content, actions, onClose, dismissible = true, cls } = {}) {
  const id = uid('sheet');
  // The handle closes the sheet for screen readers on touch screens, which have no Escape and no
  // scrim to tap (Material's drag handle gives TalkBack a dismiss action). Out of the Tab order:
  // keyboards have Escape, and the focus still starts on the sheet's first control.
  const handle = dismissible
    ? el('button', { type: 'button', class: 'ui-sheet-handle', 'aria-label': t('web_sheet_close'), tabindex: '-1' })
    : el('div', { class: 'ui-sheet-handle', 'aria-hidden': 'true' });
  const head = el('div', { class: 'ui-sheet-head' }, handle, title ? el('h2', { class: 'ui-dialog-title', id: id + '-title' }, title) : null);
  const body = el('div', { class: 'ui-sheet-body' }, ...[].concat(content ?? []));
  const surface = el('div', { class: 'ui-dialog-surface ui-sheet' + (cls ? ' ' + cls : '') }, head, body,
    actions?.length ? el('div', { class: 'ui-dialog-actions ui-sheet-actions' }, ...actions) : null);
  const modal = openModal(surface, { cls: 'ui-dialog--sheet', labelledBy: title ? id + '-title' : null, dismissible });
  modal.closed.then(() => onClose?.());
  if (dismissible) handle.addEventListener('click', () => modal.close(null));
  // Swiping the handle or the title down drags the sheet, and far enough closes it.
  let startY = null;
  let dy = 0;
  head.addEventListener('pointerdown', (e) => {
    if (!dismissible || e.button > 0) return;
    // Not a text selection or a drag of the title.
    e.preventDefault();
    startY = e.clientY;
    dy = 0;
    head.setPointerCapture?.(e.pointerId);
  });
  head.addEventListener('pointermove', (e) => {
    if (startY == null) return;
    dy = Math.max(0, e.clientY - startY);
    // Under the finger; it settles back on Material's spring when let go.
    surface.style.transition = 'none';
    surface.style.transform = dy ? `translateY(${dy}px)` : '';
  });
  const end = () => {
    if (startY == null) return;
    startY = null;
    surface.style.transition = '';
    // Far enough: it goes on down from where it is.
    if (dy > Math.min(160, surface.offsetHeight / 3)) modal.close(null);
    else surface.style.transform = '';
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
  return { el: surface, dialog: modal.dialog, body, close: () => modal.close(null), closed: modal.closed };
}

/**
 * A dialog showing work under way, as the app's "Working on your PDF…": its title, a progress bar
 * (fraction null: one that runs without end), a line saying how far it is (announced as it
 * changes) and a second line, and Cancel when cancellable. Like the app's, it only shows once the
 * work has taken `delay` ms (400), so quick work doesn't flash a dialog; the screen takes no input
 * meanwhile. Escape doesn't cancel. A third line, `step` (the page, slide or chapter being made),
 * isn't read out as it changes. Returns { el, dialog, update(fraction|null, label?, detail?, step?),
 * setStep(text|null), setTitle(text), close() }; undefined leaves a line as it is, null or '' hides it.
 */
export function progressDialog({ title, cancellable = true, onCancel, delay = 400 } = {}) {
  const id = uid('progress');
  const bar = linearProgress({ value: null, label: title });
  const label = el('p', { class: 'ui-progress-label', 'aria-live': 'polite' });
  const detail = el('p', { class: 'ui-progress-detail' });
  const stepEl = el('p', { class: 'ui-progress-step' });
  label.hidden = true;
  detail.hidden = true;
  stepEl.hidden = true;
  const titleEl = el('h2', { class: 'ui-dialog-title', id: id + '-title' }, title ?? '');
  const cancelBtn = cancellable ? button({ label: t('cancel'), variant: 'text' }) : null;
  // Without a line to show, the lines' block takes no room (no gap under the bar), as the app's
  // dialog for one PDF is its bar alone.
  const textBlock = el('div', { class: 'ui-progress-text' }, label, detail, stepEl);
  textBlock.hidden = true;
  const surface = el('div', { class: 'ui-dialog-surface ui-alert ui-progress-dialog' },
    titleEl,
    el('div', { class: 'ui-dialog-body' }, bar, textBlock),
    cancelBtn ? el('div', { class: 'ui-dialog-actions' }, cancelBtn) : null);
  surface.tabIndex = -1;
  const modal = openModal(surface, { cls: 'ui-dialog--progress', labelledBy: id + '-title', dismissible: false, initialFocus: cancelBtn ?? surface });
  // Cancel can't take the focus while the dialog is still invisible: it gets it once it shows.
  const show = () => {
    modal.dialog.classList.add('is-shown');
    const now = document.activeElement;
    if (cancelBtn && !cancelBtn.disabled && (now === modal.dialog || now === surface || !surface.contains(now))) cancelBtn.focus({ preventScroll: true });
  };
  const timer = setTimeout(show, Math.max(0, delay));
  if (delay <= 0) show();
  cancelBtn?.addEventListener('click', () => {
    cancelBtn.disabled = true;
    cancelBtn.setLabel(t('cancelling'));
    onCancel?.();
  });
  const setLine = (node, s) => {
    node.textContent = s ?? '';
    node.hidden = !s;
    textBlock.hidden = label.hidden && detail.hidden && stepEl.hidden;
  };
  return {
    el: surface,
    dialog: modal.dialog,
    update(fraction, text, second, step) {
      bar.setValue(fraction);
      if (text !== undefined) setLine(label, text);
      if (second !== undefined) setLine(detail, second);
      if (step !== undefined) setLine(stepEl, step);
    },
    setStep(s) { setLine(stepEl, s); },
    setTitle(s) { titleEl.textContent = s; },
    close() {
      clearTimeout(timer);
      modal.close(null);
      return modal.closed;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Menus

let openMenu = null;

/**
 * A popup menu at `anchorEl`, as the app's DropdownMenu: items [{ label, icon?, onClick, disabled?,
 * checked? }]. Arrow keys, Home and End move through it, a letter jumps to an item starting with
 * it, Escape or a tap outside closes it, and the focus goes back to the anchor. With { radio: true }
 * the items are announced as checked or not (checked ones show a check mark at the end).
 * An item tapped again while the menu goes away does nothing more. Returns { el, close() }.
 */
export function menu(anchorEl, items, { radio = false } = {}) {
  openMenu?.close(false);
  const container = anchorEl.closest('dialog[open]') ?? document.body;
  const list = el('div', { class: 'ui-menu', role: 'menu' });
  const scrim = el('div', { class: 'ui-menu-scrim' });
  const buttons = [];
  let closed = false;
  const close = (focusAnchor = true) => {
    if (closed) return;
    closed = true;
    if (openMenu === handle) openMenu = null;
    scrim.remove();
    list.remove();
    window.removeEventListener('resize', onResize);
    if (anchorEl.hasAttribute('aria-expanded')) anchorEl.setAttribute('aria-expanded', 'false');
    if (focusAnchor && anchorEl.isConnected) anchorEl.focus({ preventScroll: true });
  };
  for (const item of items) {
    if (item === 'divider' || item?.divider) { list.append(el('div', { class: 'ui-menu-divider', role: 'separator' })); continue; }
    const b = el('button', {
      type: 'button',
      class: 'ui-menu-item' + (item.checked ? ' is-checked' : ''),
      role: radio ? 'menuitemradio' : 'menuitem',
      'aria-checked': radio ? String(!!item.checked) : null,
      tabindex: '-1',
    },
    item.icon ? el('span', { class: 'ui-menu-icon', 'aria-hidden': 'true' }, icon(item.icon, { size: 24 })) : null,
    el('span', { class: 'ui-menu-label' }, item.label),
    radio && item.checked ? el('span', { class: 'ui-menu-check', 'aria-hidden': 'true' }, icon('check', { size: 24 })) : null);
    b.disabled = !!item.disabled;
    b.addEventListener('click', () => {
      if (closed) return;
      close(true);
      item.onClick?.();
    });
    buttons.push(b);
    list.append(b);
  }
  const enabled = () => buttons.filter((b) => !b.disabled);
  list.addEventListener('keydown', (e) => {
    const ok = enabled();
    const at = ok.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); ok[(at + 1) % ok.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); ok[(at - 1 + ok.length) % ok.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); ok[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); ok[ok.length - 1]?.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      const from = Math.max(0, at);
      for (let i = 1; i <= ok.length; i++) {
        const b = ok[(from + i) % ok.length];
        if (b.textContent.trim().toLowerCase().startsWith(k)) { b.focus(); break; }
      }
    }
  });
  scrim.addEventListener('pointerdown', (e) => { e.preventDefault(); close(true); });
  scrim.addEventListener('click', (e) => e.preventDefault());
  container.append(scrim, list);
  const place = () => {
    const r = anchorEl.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    // Kept 48 px from the window's top and bottom, as Material's menus (8 px in a very short window).
    const edge = vh >= 240 ? 48 : 8;
    list.style.maxHeight = Math.max(120, vh - 2 * edge) + 'px';
    const mw = list.offsetWidth;
    const mh = Math.min(list.scrollHeight, vh - 2 * edge);
    const rtl = isRtl(anchorEl);
    // As the app's DropdownMenu: its start at the anchor's start, or where that runs past the
    // window, its end at the anchor's end (mirrored right to left); failing both, 8 px from the edge.
    const starts = r.left;
    const ends = r.right - mw;
    const fits = (x) => x >= 0 && x + mw <= vw;
    let left = [rtl ? ends : starts, rtl ? starts : ends].find(fits);
    left ??= Math.max(8, Math.min(rtl ? ends : starts, vw - mw - 8));
    // It grows from the anchor's corner it lines up with.
    const side = left === starts ? 'left' : left === ends ? 'right' : rtl ? 'right' : 'left';
    // A chip's 40 px pill lies in its 48 px box, which the menu opens from.
    const box = anchorEl.matches('.ui-chip') ? 4 : 0;
    let top = r.bottom + box;
    let below = true;
    if (top + mh > vh - edge) {
      below = false;
      top = r.top - box - mh >= edge ? r.top - box - mh : Math.max(edge, vh - mh - edge);
    }
    list.style.left = left + 'px';
    list.style.top = top + 'px';
    // It grows from the corner it opens from.
    list.style.setProperty('--ui-menu-origin', `${below ? 'top' : 'bottom'} ${side}`);
  };
  const onResize = () => place();
  window.addEventListener('resize', onResize);
  place();
  if (anchorEl.hasAttribute('aria-expanded')) anchorEl.setAttribute('aria-expanded', 'true');
  const first = buttons.find((b) => b.classList.contains('is-checked') && !b.disabled) ?? enabled()[0];
  first?.focus({ preventScroll: true });
  const handle = { el: list, close: () => close(true), dismiss: (focusAnchor = false) => close(focusAnchor) };
  openMenu = handle;
  return handle;
}

/**
 * Closes the popup menu that is open, if any (a screen being left takes its menu away, so its
 * items can't act on it). focus: give the focus back to its anchor, as Escape does.
 * @returns {boolean} whether a menu was open
 */
export function closeMenu({ focus = false } = {}) {
  if (!openMenu) return false;
  openMenu.dismiss(focus);
  return true;
}

/**
 * What Android's Back closes before it leaves a screen: the open menu, else the topmost kit dialog
 * or sheet that can be dismissed (as Escape does: alert dialogs, the password dialog, sheets; not
 * the progress dialog). For the router to call first on the browser's Back.
 * @returns {boolean} whether something was closed (Back then stays on the screen)
 */
export function closeTopOverlay() {
  if (closeMenu({ focus: true })) return true;
  const top = [...document.querySelectorAll('dialog.ui-dialog[open]:not(.is-closing)')].at(-1);
  if (!top) return false;
  top.dispatchEvent(new Event('cancel', { cancelable: true }));
  return top.classList.contains('is-closing');
}

// ---------------------------------------------------------------------------------------------
// Snackbars: one at a time at the bottom, the next once it has gone, each announced politely.

const snackQueue = [];
let snackHost = null;
let snackShowing = null;

function host() {
  if (snackHost?.isConnected) return snackHost;
  snackHost = el('div', { class: 'ui-snackbar-host' });
  // In the top layer where browsers have one, so a snackbar shows above an open dialog too.
  if (typeof snackHost.showPopover === 'function') snackHost.setAttribute('popover', 'manual');
  document.body.append(snackHost);
  return snackHost;
}

/**
 * How far up from the bottom of the screen a tool's bottom bar (bottomBar(): its main button)
 * reaches, or 0 when none is there: snackbars show above it, as the app's Scaffold puts its
 * snackbar host above its bottom bar. Only a bar on screen and at the bottom counts.
 */
function bottomBarRoom() {
  const bottom = document.documentElement.clientHeight || window.innerHeight;
  let room = 0;
  for (const bar of document.querySelectorAll('.ui-bottombar')) {
    const r = bar.getBoundingClientRect();
    if (!r.height || r.top >= bottom || r.bottom < bottom - 2) continue;
    if (getComputedStyle(bar).visibility === 'hidden') continue;
    room = Math.max(room, bottom - r.top);
  }
  return Math.ceil(room);
}

// While a snackbar shows, its place follows the bars that come and go (a result screen replacing
// the tool, a bar sliding in). Screens can still lift it with --snackbar-offset; the higher wins.
let liftTimer = 0;
function placeSnacks() {
  snackHost?.style.setProperty('--ui-snackbar-lift', bottomBarRoom() + 'px');
}
function followBars(on) {
  if (on && !liftTimer) {
    liftTimer = setInterval(placeSnacks, 250);
    window.addEventListener('resize', placeSnacks);
  } else if (!on && liftTimer) {
    clearInterval(liftTimer);
    liftTimer = 0;
    window.removeEventListener('resize', placeSnacks);
  }
}

function showNextSnack() {
  if (snackShowing || !snackQueue.length) return;
  const s = snackQueue.shift();
  snackShowing = s;
  const hostEl = host();
  placeSnacks();
  followBars(true);
  hostEl.append(s.el);
  if (hostEl.hasAttribute('popover')) {
    try { if (hostEl.matches(':popover-open')) hostEl.hidePopover(); hostEl.showPopover(); } catch { /* not shown in the top layer */ }
  }
  requestAnimationFrame(() => s.el.classList.add('is-shown'));
  announce(s.message);
  s.start();
}

/**
 * Shows a message at the bottom of the screen for a few seconds (longer for a long one, or one with
 * an action), one at a time. `action` is a button label; onAction() is called when it is tapped.
 * It shows above the screen's bottom bar (see bottomBar) while one is there.
 * Returns the snackbar element: el.dismiss(), el.result (a promise of 'action' or 'dismissed').
 */
export function snackbar(message, { action, onAction, duration } = {}) {
  const text = String(message ?? '');
  const ms = duration ?? (action ? 10000 : Math.max(4000, Math.min(10000, 2000 + text.length * 50)));
  const node = el('div', { class: 'ui-snackbar' }, el('span', { class: 'ui-snackbar-text' }, text));
  let resolve;
  node.result = new Promise((r) => { resolve = r; });
  let timer = null;
  let left = ms;
  let since = 0;
  let gone = false;
  const dismiss = (how = 'dismissed') => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    const i = snackQueue.indexOf(entry);
    if (i >= 0) snackQueue.splice(i, 1);
    node.classList.remove('is-shown');
    resolve(how);
    setTimeout(() => {
      node.remove();
      if (snackShowing === entry) {
        snackShowing = null;
        if (!snackQueue.length) {
          followBars(false);
          if (snackHost?.hasAttribute('popover')) { try { snackHost.hidePopover(); } catch { /* already hidden */ } }
        }
        showNextSnack();
      }
    }, 160);
  };
  if (action) {
    const b = button({ label: action, variant: 'text', cls: 'ui-snackbar-action' });
    b.addEventListener('click', () => { onAction?.(); dismiss('action'); });
    node.append(b);
  }
  const entry = {
    el: node,
    message: action ? `${text} ${action}` : text,
    start() { since = Date.now(); timer = setTimeout(() => dismiss(), left); },
  };
  // Held while pointed at or focused, so it can be read and its action reached.
  const pause = () => { if (timer) { clearTimeout(timer); timer = null; left = Math.max(1500, left - (Date.now() - since)); } };
  const resume = () => { if (!timer && !gone && snackShowing === entry) entry.start(); };
  node.addEventListener('pointerenter', pause);
  node.addEventListener('pointerleave', resume);
  node.addEventListener('focusin', pause);
  node.addEventListener('focusout', resume);
  node.dismiss = () => dismiss();
  snackQueue.push(entry);
  showNextSnack();
  return node;
}
