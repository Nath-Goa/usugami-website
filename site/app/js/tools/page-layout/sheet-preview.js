// Pages per sheet's first sheet as the PDF will have it (the app's SheetPreview in
// PageLayoutOptions.kt): a white sheet at most 214 px on its longer side, turned as the pages come
// out biggest, with the first pages where they will land (`grid` and `slot` of the engine's
// geometry, so the sheet shown is the sheet made), each in a pageEdge-coloured block until its
// picture is drawn, and with the border, a line round each. The pictures come in one after another;
// each is kept while the choices change, and drawn again sharper when fewer to a sheet make it bigger.
import { h, liveProperty } from '../../core/dom.js';
import { tp } from '../../core/i18n.js';
import { CancelledError } from '../../core/errors.js';
import { grid as sheetGrid, slot as sheetSlot, BORDER_WIDTH } from '../../engine/layout/geometry.js';

/** How long the sheet is at most, on its longer side (SheetPreviewLongest). */
export const LONGEST = 214;
/** An A4 page stands in for a page whose size isn't known yet. */
const A4_PAGE = [595, 842];

/**
 * @param {object} o
 * @param {object} o.source  the PdfSource (thumbnail)
 * @param {number} o.count   the PDF's pages
 * @returns {HTMLElement} el.update({ perSheet, paper, border, sizes }), el.destroy(), el.sheet,
 *   el.grid (the grid shown), el.slots (each page's place in CSS px: { x, y, width, height })
 */
export function sheetPreview({ source, count }) {
  let choices = null;
  let grid = null;
  let slots = [];
  let destroyed = false;
  // Page index to { canvas, width, height } (the CSS size it was drawn for), and the drawings under way.
  const pictures = new Map();
  const drawing = new Map();

  const sheet = h('div', { class: 'layout-sheet', role: 'img' });
  const el = h('div', { class: 'layout-sheet-wrap' }, sheet);

  const render = () => {
    if (!choices || destroyed) return;
    const { perSheet, paper, border, sizes } = choices;
    const onSheet = Math.min(perSheet, count);
    // Every page counts in which way round the sheet goes, as for the PDF made; until their sizes
    // are known, A4 pages stand in.
    grid = sheetGrid(perSheet, paper, sizes ?? Array(Math.max(1, Math.min(count, perSheet))).fill(A4_PAGE));
    sheet.setAttribute('aria-label', tp('layout_sheets_preview_description', onSheet));
    const room = el.clientWidth;
    if (!(room > 0)) return;
    const aspect = grid.width / grid.height;
    const width = Math.min(room, aspect >= 1 ? LONGEST : LONGEST * aspect);
    const height = width / aspect;
    sheet.style.width = `${width}px`;
    sheet.style.height = `${height}px`;
    const scale = width / grid.width;
    const line = Math.max(1, BORDER_WIDTH * scale);
    sheet.style.setProperty('--layout-border-width', `${line}px`);
    sheet.classList.toggle('has-border', !!border);
    const cells = [...sheet.children];
    slots = [];
    for (let i = 0; i < onSheet; i++) {
      const [w, hgt] = sizes?.[i] ?? A4_PAGE;
      const s = sheetSlot(grid, i, w, hgt);
      let cell = cells[i];
      if (!cell) {
        cell = h('div', { class: 'layout-slot' });
        sheet.append(cell);
      }
      if (!s) {
        cell.hidden = true;
        slots.push(null);
        continue;
      }
      // The sheet's y runs up from its bottom; the screen's down from its top.
      const place = { x: s.x * scale, y: (grid.height - s.y - s.height) * scale, width: s.width * scale, height: s.height * scale };
      slots.push(place);
      cell.hidden = false;
      cell.style.left = `${place.x}px`;
      cell.style.top = `${place.y}px`;
      cell.style.width = `${place.width}px`;
      cell.style.height = `${place.height}px`;
      picture(i, cell, place);
    }
    for (const extra of cells.slice(onSheet)) extra.remove();
    // Pages off the sheet now: their drawings stop; their pictures are kept for when they come back.
    for (const [i, controller] of drawing) {
      if (i >= onSheet) {
        controller.abort();
        drawing.delete(i);
      }
    }
  };

  /** Shows page `i`'s picture in `cell`, drawn again when the one there is smaller than `place`. */
  const picture = (i, cell, place) => {
    const have = pictures.get(i);
    // A page that can't be drawn stays a block.
    if (have?.failed) return;
    if (have && have.canvas.parentNode !== cell) cell.replaceChildren(have.canvas);
    cell.classList.toggle('has-picture', !!have);
    const big = have && have.width >= place.width - 1 && have.height >= place.height - 1;
    if (big || drawing.has(i)) return;
    const controller = new AbortController();
    drawing.set(i, controller);
    source.thumbnail(i, place.width, { maxCssHeight: place.height, signal: controller.signal }).then((canvas) => {
      if (drawing.get(i) === controller) drawing.delete(i);
      if (destroyed) return;
      const old = pictures.get(i)?.canvas;
      if (old) {
        old.width = 0;
        old.height = 0;
        old.remove();
      }
      if (!have) canvas.classList.add('ui-fade-in');
      pictures.set(i, { canvas, width: place.width, height: place.height });
      render();
    }, (e) => {
      if (drawing.get(i) === controller) drawing.delete(i);
      // One given up on is asked for again when needed; one that can't be drawn isn't.
      if (!(e instanceof CancelledError) && !destroyed && !pictures.has(i)) pictures.set(i, { failed: true });
    });
  };

  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => render()) : null;
  watch?.observe(el);

  el.update = (next) => {
    choices = next;
    render();
  };
  el.sheet = sheet;
  liveProperty(el, 'grid', () => grid);
  liveProperty(el, 'slots', () => slots.map((s) => s && { ...s }));
  el.destroy = () => {
    destroyed = true;
    watch?.disconnect();
    for (const controller of drawing.values()) controller.abort();
    drawing.clear();
    for (const { canvas } of pictures.values()) {
      if (!canvas) continue;
      canvas.width = 0;
      canvas.height = 0;
    }
    pictures.clear();
  };
  return el;
}
