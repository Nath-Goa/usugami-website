// The Annotate panel (EditPdfOptions.kt, as ReaderAnnotate.kt hosts it): what Annotate shows under
// its bar, for a caller to mount in any container. One page at a time, large, with what was added
// drawn on it: the row of pages (more than one), the sheet of five tools, the hint with Undo and
// Redo joined to the page, the filled-shape note, and the chosen item's sheet or the pen's. Text,
// shapes and pictures go in the middle of the page, chosen, ready to move; Draw and Highlight stay
// on. Everything but drawing itself also works with buttons and the keyboard.
//
// The caller keeps the bar, the file's name, Save PDF and what follows saving (the reader's
// Annotate, tools/reader/annotate.js), and may draw what was added on pages of its own (paint()).
// See docs/api/edit.md, "The Annotate panel".
import { h } from '../../core/dom.js';
import { t, tWeb, formatNumber } from '../../core/i18n.js';
import { iconButton, linearProgress, snackbar, dropZone, menu } from '../../core/ui.js';
import { icon } from '../../core/icons.js';
import { pickFiles } from '../../core/files.js';
import { UserError, CancelledError } from '../../core/errors.js';
import { EditHistory } from '../../engine/edit/history.js';
import {
  DEFAULT_STYLE, inkItem, newShape, newText, newPicture, clearOf, onPage, moved, copy, isBox,
} from '../../engine/edit/layout.js';
import * as engine from '../../engine/edit.js';
import { createStage, ZOOM_MAX } from './stage.js';
import { toolbar, properties, pageStrip, textDialog, SHAPES } from './controls.js';

/** The controls text is typed in, which keep their own keys (Undo, Delete, Escape). */
const TEXT_ENTRY = 'textarea, select, [contenteditable="true"], [contenteditable=""], '
  + 'input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"])'
  + ':not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="color"])';

/** The zoom steps the buttons go through, up to the page's largest. */
const ZOOM_STEPS = [1, 1.5, 2, 3, 4, ZOOM_MAX];

/** The message a problem shows: a UserError's own, else `fallback`'s. */
export function problemText(error, fallback) {
  if (error instanceof UserError) {
    // The app's "this phone" words, as the web says them.
    if (error.key === 'watermark_no_font') return tWeb('watermark_no_font');
    return t(error.key, ...(error.args ?? []));
  }
  return t(fallback);
}

/**
 * Each page's size as shown, exactly, from the PDF itself (items are placed in points on it); when
 * pdf-lib can't read the PDF, pdf.js's sizes stand in ({ sizes: null, fallback }) and saving says
 * what is wrong.
 */
async function pageSizes(src) {
  try {
    const sizes = await engine.shownPageSizes({ bytes: src.bytes, password: src.password });
    if (sizes.length === src.pageCount) return { sizes, fallback: [] };
  } catch {
    // Read with pdf.js below.
  }
  const fallback = await Promise.all(Array.from({ length: src.pageCount }, (_, i) => src.pageSize(i)
    .then((s) => ({ width: s.width, height: s.height, rotation: s.rotation, box: null })).catch(() => null)));
  return { sizes: null, fallback };
}

/**
 * Makes the Annotate panel for `src`, an open PdfSource (openPdf). Resolves once each page's size
 * is known, with the panel; its `el` goes where the caller wants it.
 * @param {{
 *   src: object, page?: number, style?: object,
 *   onPage?(index: number): void, onStyle?(style: object): void, onChange?(): void, onDrawn?(): void,
 * }} options  onDrawn: a text or picture just laid out or decoded, so what paint() draws changed
 */
export async function createAnnotatePanel({ src, page: firstPage = 0, style: firstStyle, onPage: tellPage, onStyle: tellStyle, onChange, onDrawn } = {}) {
  const { sizes, fallback } = await pageSizes(src);
  if (src.closed) throw new CancelledError();

  let pageIndex = Math.min(Math.max(0, firstPage | 0), src.pageCount - 1);
  let mode = 'select';      // what a touch on the page does: 'select', 'pen' or 'highlighter'
  let style = { ...DEFAULT_STYLE, ...(firstStyle ?? {}) };
  let adding = false;       // a picture being taken in
  let locked = false;       // the PDF being made: nothing more goes on the pages
  let gone = false;
  let dialog = null;        // the text dialog, while open

  const history = new EditHistory([], () => refresh());
  const previews = new Map();   // picture id → ImageBitmap, or 'pending' / 'failed'
  const layouts = new Map();    // colour and text → text layout, or 'pending'

  // ---- Looking up what to draw ----

  const look = {
    text(item) {
      const text = item.text.slice(0, engine.TEXT_MAX_LENGTH);
      const key = `${item.color}\n${text}`;
      const got = layouts.get(key);
      if (got && got !== 'pending') return got;
      if (!got) {
        // Its fonts already loaded (another colour picked, say): laid out at once, so the text
        // doesn't vanish for a frame.
        const now = engine.textLayoutNow(text, item.color);
        if (now) {
          layouts.set(key, now);
          return now;
        }
        layouts.set(key, 'pending');
        engine.textLayout(text, item.color).then((layout) => {
          layouts.set(key, layout);
          if (!gone) {
            stage.redraw();
            onDrawn?.();
          }
        }, () => layouts.delete(key));
      }
      return null;
    },
    picture(item) {
      const got = previews.get(item.picture.id);
      if (got && typeof got !== 'string') return got;
      if (!got) {
        previews.set(item.picture.id, 'pending');
        engine.decodePicture(item.picture, engine.PREVIEW_SIDE).then((bitmap) => {
          if (gone) { bitmap.close?.(); return; }
          previews.set(item.picture.id, bitmap);
          stage.redraw();
          onDrawn?.();
        }, () => previews.set(item.picture.id, 'failed'));
      }
      return null;
    },
  };

  // ---- State ----

  const sizeOf = (i) => sizes?.[i] ?? fallback[i] ?? null;
  const shownSize = () => sizeOf(pageIndex) ?? { width: 595, height: 842 };
  const known = () => !!sizeOf(pageIndex);
  const itemsOnPage = () => history.items.filter((it) => it.page === pageIndex);
  const chosen = () => history.items.find((it) => it.id === history.selected && it.page === pageIndex) ?? null;
  const validItems = () => history.items.filter((it) => it.page < src.pageCount);

  const hint = () => {
    // The app's finger wording on touch screens; with a mouse, the web's.
    const fine = matchMedia('(pointer: fine)').matches;
    if (mode !== 'select') return t(fine ? 'web_edit_hint_draw' : 'edit_hint_draw');
    if (chosen()) return t(fine ? 'web_edit_hint_selected_wide' : 'edit_hint_selected');
    if (itemsOnPage().length) return t('edit_hint_select');
    return t('edit_hint_start');
  };

  // ---- Adding ----

  const full = () => snackbar(t('edit_full'));

  /** Adds `item` (chosen, unless it is a stroke), or says the PDF can take no more. */
  const add = (item) => {
    if (locked || gone) return false;
    if (!history.add(item)) {
      full();
      return false;
    }
    // The new item has the focus, so the keys (arrows, Delete) work on it and a screen reader names it.
    if (item.type !== 'ink' && item.page === pageIndex) stage.nodeOf(item.id)?.focus({ preventScroll: true });
    return true;
  };

  const showPage = (i) => {
    if (gone || i < 0 || i >= src.pageCount) return;
    const changed = i !== pageIndex;
    pageIndex = i;
    const selected = history.items.find((it) => it.id === history.selected);
    if (selected && selected.page !== i) history.select(null);
    stage.setPage(src, i, sizeOf(i));
    refresh();
    strip?.reveal(i);
    if (changed) tellPage?.(i);
  };

  const setMode = (wanted) => {
    mode = mode === wanted ? 'select' : wanted;
    history.select(null);
    refresh();
  };

  const setStyle = (s) => {
    style = s;
    refresh();
    tellStyle?.({ ...style });
  };

  const undo = () => {
    if (locked) return;
    const page = history.undo();
    if (page != null) showPage(page);
  };

  const redo = () => {
    if (locked) return;
    const page = history.redo();
    if (page != null) showPage(page);
  };

  const unitSize = async (text) => {
    try {
      return await engine.unitSize(text);
    } catch (e) {
      snackbar(problemText(e, 'pdf_process_failed'));
      return null;
    }
  };

  const addText = async () => {
    if (!known() || locked) return;
    mode = 'select';
    refresh();
    const page = pageIndex;
    const { width, height } = shownSize();
    dialog = textDialog({ title: t('edit_text_add') });
    const text = await dialog;
    dialog = null;
    if (!text || gone || locked) return;
    const unit = await unitSize(text);
    if (!unit || gone || locked) return;
    const onThatPage = history.items.filter((it) => it.page === page);
    add(clearOf(newText(history.newId(), page, text, style.textSize, style.textColor, unit[0], unit[1], width, height), onThatPage, width, height));
  };

  const editText = async (item) => {
    if (!item || item.type !== 'text' || locked) return;
    dialog = textDialog({ title: t('edit_text_change'), initial: item.text });
    const text = await dialog;
    dialog = null;
    if (!text || gone || locked) return;
    const unit = await unitSize(text);
    // The text went (undone, say) while the dialog was open.
    const now = history.items.find((it) => it.id === item.id);
    if (!unit || !now || gone || locked) return;
    const size = sizeOf(now.page) ?? shownSize();
    history.replace(onPage(copy(now, { text, unitWidth: unit[0], unitHeight: unit[1] }), size.width, size.height));
  };

  const addShape = (shape) => {
    if (!known() || locked) return;
    mode = 'select';
    const { width, height } = shownSize();
    const item = newShape(history.newId(), pageIndex, shape.kind, shape.filled, style.shapeWidth, style.shapeColor, width, height);
    add(clearOf(item, itemsOnPage(), width, height));
  };

  const openShapes = (anchor) => {
    if (!known() || locked) return;
    menu(anchor, SHAPES.map((s) => ({ label: t(s.label), icon: s.icon, onClick: () => addShape(s) })));
  };

  /** Takes in the picture `file` and puts it in the middle of page `page`. */
  const addPicture = async (file, page = pageIndex) => {
    if (adding || locked || gone) return;
    if (history.full) {
      full();
      return;
    }
    adding = true;
    refresh();
    try {
      const picture = await engine.importPicture(file);
      if (gone) return;
      if (!picture) {
        snackbar(t('edit_picture_failed'));
        return;
      }
      const size = sizeOf(page) ?? shownSize();
      const item = newPicture(history.newId(), page, picture, picture.width / picture.height, size.width, size.height);
      mode = 'select';
      add(clearOf(item, history.items, size.width, size.height));
    } catch (e) {
      if (!(e instanceof CancelledError) && !gone) snackbar(t('edit_picture_failed'));
    } finally {
      adding = false;
      if (!gone) refresh();
    }
  };

  const pickPicture = async () => {
    if (!known() || adding || locked) return;
    if (history.full) {
      full();
      return;
    }
    mode = 'select';
    refresh();
    const page = pageIndex;
    const files = await pickFiles({ accept: 'image', multiple: false });
    if (files.length && !gone) await addPicture(files[0], page);
  };

  const onStroke = (points, page) => {
    const highlighter = mode === 'highlighter';
    add(inkItem({
      id: history.newId(), page, points,
      width: highlighter ? style.highlighterWidth : style.penWidth,
      color: highlighter ? style.highlighterColor : style.penColor,
      highlighter,
    }));
  };

  // ---- The blocks, top to bottom ----

  // 1. While a picture is copied in, a moving bar (it brings its own gap, so the gap goes with it).
  const addingBar = linearProgress({ value: null, label: t('web_edit_picture_adding') });
  const addingBox = h('div', { class: 'edit-adding' }, addingBar);
  addingBox.hidden = true;

  // 2. The row of pages, for a PDF of more than one.
  const count = src.pageCount;
  const strip = count > 1 ? pageStrip({
    count,
    thumbnail: (i, w, o) => src.thumbnail(i, w, o),
    onSelect: (i) => showPage(i),
  }) : null;

  // 3. The sheet of tools.
  const tools = toolbar({
    onText: () => addText(),
    onMode: (m) => setMode(m),
    onShape: (anchor) => openShapes(anchor),
    onPicture: () => pickPicture(),
  });

  // 4 and 5. The hint with Undo and Redo, joined to the page (and the web's zoom row under it).
  const hintEl = h('p', { class: 'edit-hint' });
  const undoBtn = iconButton({ icon: 'undo', label: t('undo'), onClick: undo });
  const redoBtn = iconButton({ icon: 'redo', label: t('redo'), onClick: redo });
  const hintRow = h('div', { class: 'edit-hintrow' }, hintEl, undoBtn, redoBtn);
  const stage = createStage({
    look,
    // A press only chooses: the page mustn't scroll under the finger or the mouse (EditPreview.kt
    // follows the finger exactly). An item chosen with the keys or a screen reader is scrolled to
    // by the stage.
    onSelect: (id) => {
      if (locked) return;
      // An item chosen from the keyboard while drawing: drawing ends, so the item's own controls
      // show (else neither they nor the pen's would).
      if (id != null && mode !== 'select') mode = 'select';
      history.select(id);
    },
    onBegin: () => { if (!locked) history.begin(); },
    onDrag: (was, next) => !locked && history.drag(was, next),
    onEnd: () => history.end(),
    onStroke: (points, page) => onStroke(points, page),
    inkRoom: () => history.inkRoom(),
    onFull: () => full(),
    busy: () => locked,
    onZoom: () => refresh(),
  });
  stage.frame.tabIndex = -1;
  // A picture dropped or pasted on the page goes on it.
  const detachPictures = dropZone(stage.el, {
    accept: 'image',
    multiple: false,
    onFiles: (items) => { if (known() && stage.el.isConnected) addPicture(items[0]); },
  });

  let prev = null;
  let next = null;
  let pageLabel = null;
  const navItems = [];
  if (count > 1) {
    prev = iconButton({ icon: 'chevron_left', label: t('web_edit_previous_page'), onClick: () => showPage(pageIndex - 1) });
    next = iconButton({ icon: 'chevron_right', label: t('web_edit_next_page'), onClick: () => showPage(pageIndex + 1) });
    prev.classList.add('edit-turn');
    next.classList.add('edit-turn');
    pageLabel = h('span', { class: 'edit-nav-label', 'aria-live': 'polite' });
    navItems.push(h('div', { class: 'edit-pagenav' }, prev, pageLabel, next));
  }
  const zoomStep = (dir) => {
    const z = stage.zoom;
    const target = dir > 0 ? ZOOM_STEPS.find((v) => v > z + 0.01) ?? ZOOM_MAX : [...ZOOM_STEPS].reverse().find((v) => v < z - 0.01) ?? 1;
    stage.setZoom(target);
  };
  const zoomOut = iconButton({ icon: 'zoom_out', label: t('web_edit_zoom_out'), onClick: () => zoomStep(-1) });
  const zoomIn = iconButton({ icon: 'zoom_in', label: t('web_edit_zoom_in'), onClick: () => zoomStep(1) });
  const zoomLabel = h('span', { class: 'edit-nav-label edit-zoom-label', 'aria-hidden': 'true' });
  const zoomGroup = h('div', { class: 'edit-zoom', role: 'group' }, zoomOut, zoomLabel, zoomIn);
  const nav = h('div', { class: 'edit-nav' }, ...navItems, zoomGroup);
  const pageBlock = h('div', { class: 'edit-canvas-group' }, hintRow, stage.el, nav);

  // 6. Covering text with a filled shape hides it only on the page as drawn: say so, and what
  // really removes it.
  const cover = h('div', { class: 'edit-cover' },
    h('span', { class: 'edit-cover-icon', 'aria-hidden': 'true' }, icon('info', { size: 18 })),
    h('p', {}, t('edit_cover_hint')));
  cover.hidden = true;

  // 7. The chosen item's sheet, or the pen's.
  const props = properties({
    onChange: (item) => { if (!locked) history.replace(item); },
    onMove: (dx, dy) => {
      const item = chosen();
      if (!item || locked) return;
      const size = shownSize();
      history.replace(moved(item, dx, dy, size.width, size.height));
    },
    onBegin: () => { if (!locked) history.begin(); },
    onStep: (item) => { if (!locked && history.items.some((it) => it.id === item.id)) history.stepItem(item); },
    onEnd: () => history.end(),
    onDelete: () => {
      const item = chosen();
      if (item && !locked) {
        history.remove(item.id);
        stage.frame.focus?.({ preventScroll: true });
      }
    },
    onEditText: () => editText(chosen()),
    onStyle: (s) => setStyle(s),
  });

  const el = h('div', { class: 'edit-panel' }, addingBox, strip, tools, pageBlock, cover, props);

  /** Puts everything on the screen in step with the items, the page and the mode. */
  function refresh() {
    if (gone) return;
    const size = shownSize();
    const item = chosen();
    // The chosen item is let go once it isn't on the page showing (Undo brought back another page's).
    if (history.selected != null && !item) {
      history.select(null);
      return;
    }
    tools.update({ mode, enabled: known() && !locked, importing: adding });
    hintEl.textContent = hint();
    undoBtn.disabled = !history.canUndo || locked;
    redoBtn.disabled = !history.canRedo || locked;
    stage.setMode(known() ? mode : 'select', style);
    stage.setItems(itemsOnPage(), item?.id ?? null);
    props.update({ item, mode, style, pageWidth: size.width, pageHeight: size.height });
    cover.hidden = !itemsOnPage().some((it) => isBox(it) && it.filled);
    strip?.update(pageIndex, new Set(history.items.map((it) => it.page)));
    if (pageLabel) pageLabel.textContent = t('web_edit_page_of', pageIndex + 1, count);
    if (prev) prev.disabled = pageIndex <= 0;
    if (next) next.disabled = pageIndex >= count - 1;
    const z = stage.zoom;
    // In the app's language, as the rest of the screen.
    zoomLabel.textContent = formatNumber(z, { style: 'percent', maximumFractionDigits: 0 });
    zoomOut.disabled = z <= 1.001 || !known();
    zoomIn.disabled = z >= ZOOM_MAX - 0.001 || !known();
    zoomGroup.setAttribute('aria-label', t('web_edit_zoom_level', zoomLabel.textContent));
    addingBox.hidden = !adding;
    onChange?.();
  }

  // ---- Keys (on computers) ----

  const onKey = (e) => {
    if (locked || gone || e.defaultPrevented || !el.isConnected) return;
    if (document.documentElement.classList.contains('ui-modal-open') || document.querySelector('.ui-menu')) return;
    const target = e.target instanceof Element ? e.target : null;
    // Only fields text is typed in keep these keys: a slider has no Undo of its own, so Ctrl+Z,
    // Delete and Escape work there too (a slider used with the mouse keeps the focus).
    const typing = !!target?.closest(TEXT_ENTRY);
    const onSlider = !!target?.closest('input[type="range"]');
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (ctrl && !e.altKey && (key === 'z' || key === 'y')) {
      // In a text field, its own Undo.
      if (typing) return;
      e.preventDefault();
      if (key === 'y' || e.shiftKey) redo(); else undo();
      return;
    }
    if (typing || ctrl || e.altKey) return;
    const item = chosen();
    if (e.key === 'Escape') {
      if (stage.drawing) return;
      if (mode !== 'select') { setMode(mode); e.preventDefault(); return; }
      if (item) { history.select(null); e.preventDefault(); }
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && item) {
      e.preventDefault();
      const node = stage.nodeOf(item.id);
      const hadFocus = node && document.activeElement === node;
      history.remove(item.id);
      if (hadFocus) stage.frame.focus({ preventScroll: true });
      return;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      // On a slider these are its own bigger steps.
      if (count < 2 || onSlider) return;
      e.preventDefault();
      showPage(pageIndex + (e.key === 'PageDown' ? 1 : -1));
      return;
    }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (item && arrows[e.key]) {
      if (onSlider || target?.closest('[role="radiogroup"], [role="toolbar"], [role="menu"], [role="slider"]')) return;
      e.preventDefault();
      const size = shownSize();
      // A step of the move buttons, or with Shift one point, for a precise place.
      const step = e.shiftKey ? 1 : 0.02 * Math.min(size.width, size.height);
      const [dx, dy] = arrows[e.key];
      history.replace(moved(item, dx * step, dy * step, size.width, size.height));
      stage.reveal(item.id);
    }
  };
  document.addEventListener('keydown', onKey);

  showPage(pageIndex);

  return {
    el,
    /** The page showing (0-based). */
    get page() { return pageIndex; },
    /** Shows page `index`; what is chosen on another page is let go. */
    setPage: (index) => showPage(index),
    /** The style the next item gets (EditStyle), a copy. */
    get style() { return { ...style }; },
    get canUndo() { return history.canUndo; },
    get canRedo() { return history.canRedo; },
    undo,
    redo,
    /** A picture is being taken in: saving waits. */
    get busy() { return adding; },
    /** Something was added that saving would put in the PDF. */
    hasAdditions: () => validItems().length > 0,
    /**
     * While the caller makes the PDF (`true`), nothing more goes on the pages: the text dialog
     * closes, a drag ends, the tools and Undo are off.
     */
    setLocked(b) {
      locked = !!b;
      if (locked) {
        dialog?.close();
        history.end();
      }
      refresh();
    },
    /**
     * Makes the new PDF: the source with what was added (editPages). `name` without ".pdf".
     * Throws as editPages (a UserError, PasswordError, CancelledError on `signal`).
     */
    async save({ name, signal, onProgress } = {}) {
      const items = validItems();
      if (!items.length) throw new RangeError('Nothing was added');
      return engine.editPages(
        { name: src.name, bytes: src.bytes, ...(src.password ? { password: src.password } : {}) },
        { items, name },
        { signal, onProgress },
      );
    },
    /** Lays the page out again (once the panel is back on the screen). */
    layout: () => stage.layout(),
    /**
     * Draws what was added to page `page` on the 2D context `g`, set to points on the page as shown,
     * as the PDF will have it: the highlighter's strokes (`highlighters` true) or everything else,
     * in the order added. True when it drew anything. A text or picture not ready yet is drawn once
     * it is (onDrawn says when).
     */
    paint(g, page, highlighters) {
      let drew = false;
      for (const item of history.items) {
        if (item.page !== page || (item.type === 'ink' && !!item.highlighter) !== !!highlighters) continue;
        g.save();
        try {
          engine.drawItem(g, item, look);
        } finally {
          g.restore();
        }
        drew = true;
      }
      return drew;
    },
    /** The page's frame, which takes the focus when nothing else should have it. */
    get frame() { return stage.frame; },
    /** What is being edited, for tests: the items (pictures by their size), the page showing and its size. */
    inspect() {
      return {
        page: pageIndex,
        size: { ...shownSize() },
        mode,
        zoom: stage.zoom,
        keptPages: stage.keptPages,
        selected: history.selected,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
        style: { ...style },
        items: history.items.map((it) => (it.type === 'picture'
          ? { ...it, picture: { width: it.picture.width, height: it.picture.height, jpeg: it.picture.jpeg } }
          : { ...it })),
      };
    },
    /** Takes the panel away: the page, its listeners and what was decoded go. The PdfSource stays the caller's. */
    destroy() {
      if (gone) return;
      gone = true;
      dialog?.close();
      document.removeEventListener('keydown', onKey);
      stage.destroy();
      strip?.destroy();
      tools.destroy();
      detachPictures();
      for (const v of previews.values()) if (v && typeof v !== 'string') v.close?.();
      previews.clear();
      layouts.clear();
      history.clear();
      el.remove();
    },
  };
}
