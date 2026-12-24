// Annotate's controls (EditPdfOptions.kt): the sheet of tools, the colours, the chosen item's sheet
// (or the pen's while drawing), the row of pages (SignOptions.kt's PageStrip) and the text dialog.
import { h, announce, liveProperty } from '../../core/dom.js';
import { t, tWeb, formatNumber } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { iconButton, toolButton, slider, switchRow, textField, alertDialog, divider, fadeEdges, uid } from '../../core/ui.js';
import {
  EDIT_COLORS, PEN_WIDTHS, HIGHLIGHTER_WIDTHS, NUDGE, TEXT_MAX_LENGTH, ShapeKind,
  isBox, size as itemSize, sizeRange, resized, moved, onPage, copy, sameItem, describeKey, canDrawText,
} from '../../engine/edit.js';

/** What a screen reader calls `item`. */
export function describe(item) {
  const [key, arg] = describeKey(item);
  return arg != null ? t(key, arg) : t(key);
}

// In the app's language, as every number on the screen.
const formatPoints = (v) => t('web_edit_points', formatNumber(v, { maximumFractionDigits: 1 }));

/** Whether a button is off for now (aria-disabled, so it keeps the focus it may have). */
const isOff = (b) => b.getAttribute('aria-disabled') === 'true';

// ---- The sheet of tools ----

/** The shapes, in the app's order, with their names and icons. */
export const SHAPES = [
  { kind: ShapeKind.RECTANGLE, filled: false, label: 'edit_item_rectangle', icon: 'crop_square' },
  { kind: ShapeKind.RECTANGLE, filled: true, label: 'edit_item_filled_rectangle', icon: 'square' },
  { kind: ShapeKind.ELLIPSE, filled: false, label: 'edit_item_ellipse', icon: 'panorama_fish_eye' },
  { kind: ShapeKind.LINE, filled: false, label: 'edit_item_line', icon: 'horizontal_rule' },
  { kind: ShapeKind.ARROW, filled: false, label: 'edit_item_arrow', icon: 'arrow_right_alt' },
];

/**
 * Text, Draw, Highlight, Shape and Picture on one sheet, each an icon in a pill over its name
 * (the kit's tool button). Draw and Highlight stay on (toggle buttons, their pill lilac while on).
 */
export function toolbar({ onText, onMode, onShape, onPicture }) {
  const text = toolButton({ icon: 'text_fields', label: t('web_edit_text'), cls: 'edit-tool', onClick: () => onText() });
  const draw = toolButton({ icon: 'gesture', label: t('edit_draw'), toggle: true, cls: 'edit-tool', onClick: () => onMode('pen') });
  const highlight = toolButton({ icon: 'border_color', label: t('edit_highlight'), toggle: true, cls: 'edit-tool', onClick: () => onMode('highlighter') });
  const shape = toolButton({ icon: 'category', label: t('edit_shape'), cls: 'edit-tool', onClick: () => onShape(shape) });
  shape.setAttribute('aria-haspopup', 'menu');
  shape.setAttribute('aria-expanded', 'false');
  const picture = toolButton({ icon: 'add_photo_alternate', label: t('edit_picture'), cls: 'edit-tool', onClick: () => onPicture() });
  const all = [text, draw, highlight, shape, picture];
  const row = h('div', { class: 'edit-tools', role: 'toolbar', 'aria-label': t('web_edit_tools') }, ...all);
  const el = h('div', { class: 'ui-surface edit-tools-sheet' }, row);
  // A toolbar is one stop for Tab; the arrow keys move along it.
  let at = 0;
  const focusAt = (i) => {
    at = (i + all.length) % all.length;
    all.forEach((b, j) => { b.tabIndex = j === at ? 0 : -1; });
    all[at].focus();
  };
  all.forEach((b, j) => {
    b.tabIndex = j === 0 ? 0 : -1;
    b.addEventListener('focus', () => {
      at = j;
      all.forEach((x, k) => { x.tabIndex = k === j ? 0 : -1; });
    });
  });
  row.addEventListener('keydown', (e) => {
    const rtl = getComputedStyle(row).direction === 'rtl';
    if (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) { e.preventDefault(); e.stopPropagation(); focusAt(at + 1); }
    else if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) { e.preventDefault(); e.stopPropagation(); focusAt(at - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
    else if (e.key === 'End') { e.preventDefault(); focusAt(all.length - 1); }
  });
  el.destroy = () => {};
  el.update = ({ mode, enabled, importing }) => {
    for (const b of all) b.disabled = !enabled;
    picture.disabled = !enabled || importing;
    draw.setPressed(mode === 'pen');
    highlight.setPressed(mode === 'highlighter');
  };
  el.shapeButton = shape;
  el.pictureButton = picture;
  return el;
}

// ---- Colours ----

/**
 * The six colours (the kit's swatches, Annotate's 48 px size), each a radio button named after its
 * colour. Six fit across a phone.
 */
export function colorSwatches({ value, onSelect }) {
  const name = uid('edit-colors');
  const group = h('div', { class: 'ui-swatches edit-colors', role: 'radiogroup', 'aria-label': t('web_edit_color') });
  const buttons = EDIT_COLORS.map((c) => {
    const b = h('button', {
      type: 'button',
      role: 'radio',
      class: ['ui-swatch', 'ui-swatch--small', 'edit-swatch', `edit-swatch--${c.id}`],
      'aria-label': t(c.label),
      title: t(c.label),
      'aria-checked': 'false',
      dataset: { color: c.color, group: name },
      // A tick in black on the light colours (yellow, white), white on the others.
      style: { '--ui-swatch': c.color, ...(c.id === 'yellow' || c.id === 'white' ? { '--ui-swatch-ink': '#000000' } : {}) },
    }, h('span', { class: 'ui-swatch-disc', 'aria-hidden': 'true' }, icon('check', { size: 24 })));
    b.addEventListener('click', () => {
      set(c.color);
      onSelect(c.color);
    });
    return b;
  });
  group.append(...buttons);
  let current = null;
  const set = (color) => {
    // A colour that isn't one of the six shows as black, as the app does.
    const chosen = EDIT_COLORS.find((c) => c.color === String(color).toLowerCase()) ?? EDIT_COLORS[0];
    current = chosen.color;
    buttons.forEach((b, i) => {
      const on = EDIT_COLORS[i].color === current;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
  };
  group.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    e.stopPropagation();
    const rtl = getComputedStyle(group).direction === 'rtl';
    let step = keys[e.key];
    if (rtl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) step = -step;
    const at = EDIT_COLORS.findIndex((c) => c.color === current);
    const next = EDIT_COLORS[(at + step + EDIT_COLORS.length) % EDIT_COLORS.length];
    set(next.color);
    buttons[EDIT_COLORS.indexOf(next)].focus();
    onSelect(next.color);
  });
  set(value);
  // 8 px in from the sheet's side, as the app's EditColors.
  const box = h('div', { class: 'edit-colors-box' }, group);
  box.setValue = set;
  box.group = group;
  return box;
}

// ---- A slider that is one change for Undo ----

/**
 * A slider with its name before it (LabeledSlider: 96 px for the name, the slider filling the
 * rest), whose drag (or each step with the keys) is one change: onBegin() before the first value,
 * onValue(v) for each, onEnd(last) once let go, with the last value onValue had (or null).
 */
function changeSlider({ label, range, value, step, onBegin, onValue, onEnd, part }) {
  let moving = false;
  let last = null;
  const s = slider({
    label,
    min: range.min,
    max: range.max > range.min ? range.max : range.min + 1,
    step,
    value,
    format: formatPoints,
    onChange: (v) => {
      if (!moving) {
        moving = true;
        onBegin();
      }
      last = v;
      onValue(v);
    },
    onCommit: () => finish(),
  });
  s.classList.add('edit-slider');
  if (part) s.dataset.part = part;
  const finish = () => {
    if (!moving) return;
    moving = false;
    const v = last;
    last = null;
    onEnd(v);
  };
  // Let go of without a change event (the pointer left the window, say): the change ends there.
  s.input.addEventListener('pointerup', () => setTimeout(finish, 0));
  s.input.addEventListener('blur', finish);
  // A range of one value has nothing to choose.
  s.setRange = (r, v) => {
    s.input.min = String(r.min);
    s.input.max = String(r.max > r.min ? r.max : r.min + 1);
    s.setDisabled(!(r.max > r.min));
    if (!moving) s.setValue(Math.min(Math.max(v, r.min), r.max));
  };
  s.setRange(range, value);
  s.finish = finish;
  liveProperty(s, 'moving', () => moving);
  return s;
}

// ---- The chosen item's sheet, or the pen's ----

/**
 * One sheet holding the chosen item's controls (its name over a hairline, with Edit text and
 * Delete; then the four move buttons, its size, line width, fill and colour), or while drawing the
 * pen's or highlighter's line width and colour. With neither it isn't there.
 * @param {{
 *   onChange(item): void, onMove(dx, dy): void, onBegin(): void, onStep(item): void, onEnd(): void,
 *   onDelete(): void, onEditText(): void, onStyle(style): void,
 * }} hooks
 */
export function properties(hooks) {
  const itemBox = h('div', { class: 'edit-props-item' });
  const penBox = h('div', { class: 'edit-props-pen' });
  const el = h('div', { class: 'ui-surface edit-props' }, itemBox, penBox);
  itemBox.hidden = true;
  penBox.hidden = true;

  let built = null;        // what the item's controls were made for: { id, shape }
  let penBuilt = null;
  let parts = null;
  let pen = null;
  // Kept current by update(): the controls read them when used.
  let state = { item: null, mode: 'select', style: null, pageWidth: 595, pageHeight: 842 };
  // The controls change nothing once their item is no longer chosen (it went, or another page shows).
  const ifChosen = (fn) => { if (state.item) fn(state.item); };

  /** What decides which controls an item gets. */
  const shapeOf = (item) => `${item.type}:${isBox(item)}:${item.type === 'shape' && item.filled}:${item.type === 'ink' && item.highlighter}`;

  const lineWidthOf = (item) => {
    if (item.type === 'ink') return item.width;
    if (item.type === 'shape') return isBox(item) && item.filled ? null : item.width;
    return null;
  };
  const colorOf = (item) => (item.type === 'picture' ? null : item.color);

  /** Focuses control `part` (its data-part) of the item's controls, if it has one. */
  const focusPart = (part) => {
    const holder = itemBox.querySelector(`[data-part="${part}"]`);
    if (!holder) return;
    const target = holder.matches('button, input') ? holder
      : holder.querySelector('[role="switch"], input, [role="radio"][tabindex="0"], button');
    target?.focus({ preventScroll: true });
  };

  const buildItem = (item) => {
    const title = h('p', { class: 'edit-props-title' });
    // Icons only, so the item's name keeps its room in any language.
    const editBtn = item.type === 'text' ? iconButton({ icon: 'edit', label: t('edit_text_change'), onClick: () => ifChosen(() => hooks.onEditText()) }) : null;
    if (editBtn) editBtn.dataset.part = 'edit';
    const deleteBtn = iconButton({ icon: 'delete', label: t('edit_delete'), cls: 'edit-delete', onClick: () => ifChosen(() => hooks.onDelete()) });
    deleteBtn.dataset.part = 'delete';
    const head = h('div', { class: 'edit-props-head' }, title, editBtn, deleteBtn);
    const nudges = [
      ['west', 'edit_move_left', -1, 0],
      ['north', 'edit_move_up', 0, -1],
      ['south', 'edit_move_down', 0, 1],
      ['east', 'edit_move_right', 1, 0],
    ].map(([name, label, dx, dy]) => {
      const b = iconButton({
        icon: name,
        label: t(label),
        onClick: () => ifChosen(() => {
          if (isOff(b)) return;
          const step = NUDGE * Math.min(state.pageWidth, state.pageHeight);
          hooks.onMove(dx * step, dy * step);
        }),
      });
      b.classList.add('edit-nudge');
      b.dataset.dx = String(dx);
      b.dataset.dy = String(dy);
      b.dataset.part = name;
      return b;
    });
    const nudgeRow = h('div', { class: 'edit-nudges' }, ...nudges);
    const range = sizeRange(item, state.pageWidth, state.pageHeight);
    const sizeSlider = changeSlider({
      label: t('web_sign_size'),
      part: 'size',
      range,
      value: itemSize(item),
      step: item.type === 'text' ? 0.5 : 1,
      onBegin: () => hooks.onBegin(),
      onValue: (v) => ifChosen((it) => hooks.onStep(resized(it, v, state.pageWidth, state.pageHeight))),
      onEnd: (v) => {
        hooks.onEnd();
        ifChosen((it) => { if (it.type === 'text') hooks.onStyle({ ...state.style, textSize: v ?? it.size }); });
      },
    });
    let widthSlider = null;
    const lw = lineWidthOf(item);
    if (lw != null) {
      const highlighter = item.type === 'ink' && item.highlighter;
      widthSlider = changeSlider({
        label: t('edit_thickness'),
        part: 'width',
        range: highlighter ? HIGHLIGHTER_WIDTHS : PEN_WIDTHS,
        value: lw,
        step: 0.5,
        onBegin: () => hooks.onBegin(),
        onValue: (v) => ifChosen((it) => hooks.onStep(onPage(copy(it, { width: v }), state.pageWidth, state.pageHeight))),
        onEnd: (v) => {
          hooks.onEnd();
          ifChosen((it) => {
            const chosen = v ?? lineWidthOf(it);
            if (it.type === 'shape') hooks.onStyle({ ...state.style, shapeWidth: chosen });
            else if (it.highlighter) hooks.onStyle({ ...state.style, highlighterWidth: chosen });
            else hooks.onStyle({ ...state.style, penWidth: chosen });
          });
        },
      });
    }
    let fill = null;
    if (isBox(item)) {
      fill = switchRow({
        label: t('edit_fill'),
        checked: item.filled,
        onChange: (b) => ifChosen((it) => hooks.onChange(copy(it, { filled: b }))),
      });
      fill.classList.add('edit-fill');
      fill.dataset.part = 'fill';
    }
    let colors = null;
    if (colorOf(item) != null) {
      colors = colorSwatches({
        value: colorOf(item),
        onSelect: (color) => ifChosen((it) => {
          hooks.onChange(copy(it, { color }));
          if (it.type === 'text') hooks.onStyle({ ...state.style, textColor: color });
          else if (it.type === 'ink') hooks.onStyle(it.highlighter ? { ...state.style, highlighterColor: color } : { ...state.style, penColor: color });
          else hooks.onStyle({ ...state.style, shapeColor: color });
        }),
      });
      colors.dataset.part = 'colors';
    }
    const body = h('div', { class: 'edit-props-body' }, ...[nudgeRow, sizeSlider, widthSlider, fill, colors].filter(Boolean));
    itemBox.replaceChildren(head, divider(), body);
    return { title, nudges, sizeSlider, widthSlider, fill, colors };
  };

  const buildPen = (highlighter) => {
    const width = changeSlider({
      label: t('edit_thickness'),
      range: highlighter ? HIGHLIGHTER_WIDTHS : PEN_WIDTHS,
      value: highlighter ? state.style.highlighterWidth : state.style.penWidth,
      step: 0.5,
      onBegin: () => {},
      onValue: (v) => hooks.onStyle(state.mode === 'highlighter' ? { ...state.style, highlighterWidth: v } : { ...state.style, penWidth: v }),
      onEnd: () => {},
    });
    const colors = colorSwatches({
      value: highlighter ? state.style.highlighterColor : state.style.penColor,
      onSelect: (color) => hooks.onStyle(state.mode === 'highlighter' ? { ...state.style, highlighterColor: color } : { ...state.style, penColor: color }),
    });
    penBox.replaceChildren(width, colors);
    return { width, colors };
  };

  /** Shows the controls for `item` (chosen, or null), or the pen's while drawing. */
  el.update = (next) => {
    const was = state.item;
    state = { ...state, ...next };
    const item = state.item;
    if (item && state.mode === 'select') {
      const shape = shapeOf(item);
      if (!built || built.id !== item.id || built.shape !== shape) {
        // The same item's controls made again (Filled turned on or off): the focus stays on the
        // control it was on, as the app's row stays where it is.
        const active = document.activeElement;
        const keep = built?.id === item.id && itemBox.contains(active) ? active.closest('[data-part]')?.dataset.part : null;
        parts?.sizeSlider.finish();
        parts?.widthSlider?.finish();
        parts = buildItem(item);
        built = { id: item.id, shape };
        if (keep) focusPart(keep);
      }
      const label = describe(item);
      parts.title.textContent = label;
      // A screen reader says it is chosen as soon as it is.
      if (!was || was.id !== item.id) announce(t('edit_selected', label));
      for (const b of parts.nudges) {
        const dx = Number(b.dataset.dx);
        const dy = Number(b.dataset.dy);
        const step = NUDGE * Math.min(state.pageWidth, state.pageHeight);
        // Off once the item is against that edge of the page, but kept in the focus order, so a
        // keyboard user who pressed it up to the edge isn't thrown out of it.
        const off = sameItem(moved(item, dx * step, dy * step, state.pageWidth, state.pageHeight), item);
        if (off) b.setAttribute('aria-disabled', 'true');
        else b.removeAttribute('aria-disabled');
      }
      parts.sizeSlider.setRange(sizeRange(item, state.pageWidth, state.pageHeight), itemSize(item));
      const lw = lineWidthOf(item);
      if (parts.widthSlider && lw != null && !parts.widthSlider.moving) parts.widthSlider.setValue(lw);
      parts.fill?.setChecked(item.filled);
      if (parts.colors) parts.colors.setValue(colorOf(item));
      itemBox.hidden = false;
    } else {
      if (parts) {
        parts.sizeSlider.finish();
        parts.widthSlider?.finish();
      }
      parts = null;
      built = null;
      itemBox.hidden = true;
      itemBox.replaceChildren();
    }
    const drawing = !item && state.mode !== 'select';
    if (drawing) {
      const highlighter = state.mode === 'highlighter';
      if (penBuilt !== state.mode) {
        pen = buildPen(highlighter);
        penBuilt = state.mode;
      } else if (!pen.width.moving) {
        pen.width.setValue(highlighter ? state.style.highlighterWidth : state.style.penWidth);
      }
      pen.colors.setValue(highlighter ? state.style.highlighterColor : state.style.penColor);
      penBox.hidden = false;
    } else {
      penBox.hidden = true;
      penBox.replaceChildren();
      penBuilt = null;
      pen = null;
    }
    const wasHidden = el.hidden;
    el.hidden = itemBox.hidden && penBox.hidden;
    // The sheet comes in as a section does; what it holds changing under it doesn't.
    if (wasHidden && !el.hidden) {
      el.classList.remove('is-entering');
      void el.offsetWidth;
      el.classList.add('is-entering');
    }
  };
  el.addEventListener('animationend', () => el.classList.remove('is-entering'));
  el.hidden = true;
  return el;
}

// ---- The row of pages ----

/**
 * The PDF's pages in a row (SignOptions.kt PageStrip): each a 72 px tile (the kit's page tile)
 * with its page as real paper and its number, a radio button named after it; the chosen one lilac
 * with a primary edge; those with something added marked with a dot and said "Edited". The row
 * fades at an edge with more beyond it. Previews are drawn as they come into view.
 */
export function pageStrip({ count, thumbnail, onSelect }) {
  const list = h('div', { class: 'edit-strip', role: 'radiogroup', 'aria-label': t('web_edit_pages') });
  const editedId = uid('edit-edited');
  // `hidden`: only an edited page's aria-describedby reads it; it is not a line of the screen.
  const editedNote = h('span', { class: 'visually-hidden', id: editedId, hidden: true }, t('edit_page_edited'));
  const tiles = [];
  let selected = 0;
  let marked = new Set();
  const controllers = new Map();
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const i = Number(e.target.dataset.index);
      const tile = tiles[i];
      if (e.isIntersecting && !tile.drawn && !controllers.has(i)) {
        const controller = new AbortController();
        controllers.set(i, controller);
        thumbnail(i, 64, { signal: controller.signal, maxCssHeight: 84 }).then((canvas) => {
          canvas.classList.add('ui-fade-in');
          tile.thumb.replaceChildren(canvas);
          tile.drawn = true;
        }, () => {}).finally(() => controllers.delete(i));
      } else if (!e.isIntersecting && controllers.has(i)) {
        controllers.get(i).abort();
        controllers.delete(i);
      }
    }
  }, { root: null, rootMargin: '300px' });
  for (let i = 0; i < count; i++) {
    const thumb = h('span', { class: 'ui-paper edit-strip-thumb', 'aria-hidden': 'true' });
    const number = h('span', { class: 'edit-strip-number' }, String(i + 1));
    const dot = h('span', { class: 'edit-strip-dot' });
    const b = h('button', {
      type: 'button', role: 'radio', class: 'ui-page edit-strip-page', 'aria-checked': 'false',
      'aria-label': t('pdf_page_number', i + 1), tabindex: '-1', dataset: { index: i },
      onClick: () => onSelect(i),
    }, thumb, h('span', { class: 'edit-strip-label', 'aria-hidden': 'true' }, number, dot));
    tiles.push({ el: b, thumb, drawn: false });
    list.append(b);
    observer.observe(b);
  }
  const stopFade = fadeEdges(list);
  const box = h('div', { class: 'edit-strip-box' }, list, editedNote);
  list.addEventListener('keydown', (e) => {
    const rtl = getComputedStyle(list).direction === 'rtl';
    const next = { ArrowDown: 1, ArrowUp: -1, ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1, Home: 'first', End: 'last' }[e.key];
    if (next == null) return;
    e.preventDefault();
    e.stopPropagation();
    const target = next === 'first' ? 0 : next === 'last' ? count - 1 : Math.min(count - 1, Math.max(0, selected + next));
    onSelect(target);
    tiles[target].el.focus();
  });
  let shown = '';
  box.update = (index, edited) => {
    // Only when the page or the edited pages changed: this runs at each step of a drag.
    const key = `${index}:${[...edited].sort((a, b) => a - b).join(',')}`;
    if (key === shown) return;
    shown = key;
    selected = index;
    marked = edited;
    tiles.forEach((tile, i) => {
      const on = i === index;
      tile.el.setAttribute('aria-checked', String(on));
      tile.el.tabIndex = on ? 0 : -1;
      tile.el.classList.toggle('is-selected', on);
      const isMarked = marked.has(i);
      tile.el.classList.toggle('is-marked', isMarked);
      if (isMarked) tile.el.setAttribute('aria-describedby', editedId);
      else tile.el.removeAttribute('aria-describedby');
    });
  };
  box.reveal = (index) => {
    const tile = tiles[index]?.el;
    if (!tile) return;
    const r = tile.getBoundingClientRect();
    const view = list.getBoundingClientRect();
    if (r.left < view.left || r.right > view.right) {
      // Sideways only: the screen itself doesn't move.
      list.scrollLeft += r.left < view.left ? r.left - view.left - 8 : r.right - view.right + 8;
    }
  };
  box.destroy = () => {
    observer.disconnect();
    stopFade();
    for (const c of controllers.values()) c.abort();
    controllers.clear();
  };
  return box;
}

// ---- The text dialog ----

/**
 * Asks for the text to add, or the new text of a text already on the page (EditTextDialog): a
 * dialog with a well field of 2 to 6 lines; Done is off while the text is blank or has characters
 * no font can draw (said under the field). Returns a promise of the text, trimmed, or null when
 * cancelled; its close() cancels it.
 */
export function textDialog({ initial = '', title }) {
  const field = textField({
    label: t('web_edit_text'),
    value: initial.slice(0, TEXT_MAX_LENGTH),
    multiline: true,
    rows: 2,
    maxLength: TEXT_MAX_LENGTH,
    onInput: () => check(),
  });
  field.input.setAttribute('autocapitalize', 'sentences');
  field.classList.add('edit-text-field');
  const answer = alertDialog({ title, message: field, confirm: t('web_sign_done'), dismiss: t('cancel'), describe: false });
  const dialog = field.closest('dialog');
  dialog?.classList.add('edit-text-dialog');
  const actions = dialog ? [...dialog.querySelectorAll('.ui-dialog-actions .ui-btn')] : [];
  const done = actions.at(-1) ?? null;
  const check = () => {
    const drawable = canDrawText(field.value);
    // Shown here: a message under the dialog would be hidden by it and by the keyboard.
    field.setError(drawable ? null : tWeb('watermark_no_font'));
    if (done) done.disabled = !field.value.trim() || !drawable;
  };
  // Ctrl+Enter is Done, as a multi-line field keeps Enter for new lines.
  field.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && done && !done.disabled) {
      e.preventDefault();
      done.click();
    }
  });
  check();
  field.input.focus();
  const end = field.input.value.length;
  field.input.setSelectionRange?.(end, end);
  // Read as it closes: Done tapped twice before the dialog has gone gives one answer.
  const result = answer.then((ok) => (ok && field.value.trim() && canDrawText(field.value) ? field.value.trim() : null));
  result.close = () => {
    if (dialog?.open && !dialog.classList.contains('is-closing')) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  };
  return result;
}
