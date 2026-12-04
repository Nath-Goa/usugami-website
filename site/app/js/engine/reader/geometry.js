// The reader's arithmetic: the app's core/ReaderGeometry.kt, line for line.
//
// Pages lie one under another in a list, each a page item as wide as the list but for its margins,
// as tall as its shape makes it. Three kinds of coordinates: **screen**, pixels of the reader's page
// area, W × H; **list**, pixels of the page list, which is laid out W wide and H / zoom tall, then
// scaled by zoom from its top-left corner and moved left by panX screen pixels (screen x = list x ·
// zoom − panX, screen y = list y · zoom, y from the list's top edge as it shows); **page**, points
// on a page as shown, from its top-left corner.
//
// No DOM: the screen (js/tools/reader/) and tests/reader.test.mjs (in Node) use it.

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 5;
export const DOUBLE_TAP_ZOOM = 2.5;

/** A page's picture is at most this wide and this many pixels (16 MB as a bitmap). */
export const BASE_MAX_WIDTH = 1600;
export const BASE_MAX_PIXELS = 4_000_000;

/**
 * And at most this long on its longer side: a picture larger than the graphics chip takes in one
 * piece (4096 on some) may show blank; such a page gets a softer picture, and the sharp tile drawn
 * for a page showing makes up for it.
 */
export const BASE_MAX_SIDE = 4096;

/** The sharp part is at most this many pixels (24 MB). */
export const TILE_MAX_PIXELS = 6_000_000;

const coerceIn = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/**
 * How far the content is moved left at `zoom` on a screen `width` wide: `panX` kept between 0 and
 * (zoom − 1)·width, so the pages' edges never leave the screen's; zoomed out, the pages are
 * centred: −(1 − zoom)·width / 2.
 */
export function clampPan(panX, zoom, width) {
  return zoom >= 1 ? coerceIn(panX, 0, Math.max(0, (zoom - 1) * width)) : -(1 - zoom) * width / 2;
}

/**
 * The zoom changed by `factor` about the screen point (`focusX`, `focusY`), kept within
 * MIN_ZOOM..MAX_ZOOM, on a screen `width` wide: { zoom, panX, scrollBy }, scrollBy being how far the
 * list must scroll forward (list pixels; negative, back) for what is under the point to stay under
 * it. `panX` is the pan as applied (see clampPan).
 */
export function zoomAbout(zoom, panX, factor, focusX, focusY, width) {
  const zoomed = coerceIn(zoom * factor, MIN_ZOOM, MAX_ZOOM);
  const pan = clampPan((focusX + panX) / zoom * zoomed - focusX, zoomed, width);
  return { zoom: zoomed, panX: pan, scrollBy: focusY / zoom - focusY / zoomed };
}

/** The list point [x, y] under the screen point (x, y) at `zoom` and `panX` (as applied). */
export function toList(x, y, zoom, panX) {
  return [(x + panX) / zoom, y / zoom];
}

/** The screen point [x, y] over the list point (x, y) at `zoom` and `panX` (as applied). */
export function toScreen(x, y, zoom, panX) {
  return [x * zoom - panX, y * zoom];
}

/** A page item showing: page `index`, its `top` in the list's viewport and its `height` (list pixels). */
export function item(index, top, height) {
  return { index, top, height };
}

/** How much of `it` shows in a viewport `viewportHeight` list pixels tall (0 or less: none). */
function heightShown(it, viewportHeight) {
  return Math.min(it.top + it.height, viewportHeight) - Math.max(it.top, 0);
}

/** The page that fills most of a viewport `viewportHeight` list pixels tall; the first of those that fill as much. Null for none. */
export function pageInView(items, viewportHeight) {
  let best = null;
  let bestShown = 0;
  for (const it of items) {
    const shown = heightShown(it, viewportHeight);
    if (shown > bestShown) {
      best = it;
      bestShown = shown;
    }
  }
  return best ? best.index : null;
}

/**
 * The pages showing in a viewport `viewportHeight` list pixels tall, from the first to the last of
 * those at least half of which shows, or that fill at least half of the viewport (a page zoomed in,
 * taller than the screen): { first, last }. Null for none: two pages zoomed in, each filling a
 * little under half.
 */
export function pagesInView(items, viewportHeight) {
  let first = Infinity;
  let last = -Infinity;
  for (const it of items) {
    const shown = heightShown(it, viewportHeight);
    if (shown > 0 && (2 * shown >= it.height || 2 * shown >= viewportHeight)) {
      first = Math.min(first, it.index);
      last = Math.max(last, it.index);
    }
  }
  return first <= last ? { first, last } : null;
}

/** The page item at list height `y`, if any (gaps between pages belong to none). */
export function itemAt(items, y) {
  return items.find((it) => y >= it.top && y < it.top + it.height) ?? null;
}

/**
 * The size [width, height] of a page's picture: `itemWidth` pixels wide (the page item at zoom 1),
 * cut to BASE_MAX_WIDTH, BASE_MAX_PIXELS and BASE_MAX_SIDE, in the page's shape; at least 1 × 1.
 */
export function baseSize(shownWidth, shownHeight, itemWidth) {
  // A page box that isn't a finite size of at least a point each way is taken as A4.
  const usable = Number.isFinite(shownWidth) && Number.isFinite(shownHeight) && shownWidth >= 1 && shownHeight >= 1;
  const w = usable ? shownWidth : 595;
  const h = usable ? shownHeight : 842;
  let width = Math.max(1, Math.min(Math.trunc(itemWidth), BASE_MAX_WIDTH));
  let height = width * h / w;
  if (width * height > BASE_MAX_PIXELS) {
    const shrink = Math.sqrt(BASE_MAX_PIXELS / (width * height));
    width *= shrink;
    height *= shrink;
  }
  const longer = Math.max(width, height);
  if (longer > BASE_MAX_SIDE) {
    const shrink = BASE_MAX_SIDE / longer;
    width *= shrink;
    height *= shrink;
  }
  // Rounded down, so that the picture stays within the caps.
  return [Math.max(1, Math.trunc(width)), Math.max(1, Math.trunc(height))];
}

/**
 * A part of a page drawn sharp: the rectangle `left`, `top`, `width` × `height` in the page item's
 * own list pixels, drawn `pixelWidth` × `pixelHeight` pixels, `scale` to the list pixel, for `zoom`.
 * Its corner is a whole pixel of the page drawn at `scale` (`pixelLeft`, `pixelTop`).
 */
function makeTile(left, top, width, height, pixelWidth, pixelHeight, zoom, scale) {
  return {
    left, top, width, height, pixelWidth, pixelHeight, zoom, scale,
    pixelLeft: Math.round(left * scale),
    pixelTop: Math.round(top * scale),
  };
}

/** What shows of `it` on the screen, in its own list pixels; null when nothing does. */
function showing(it, itemLeft, itemWidth, zoom, panX, width, height) {
  const left = Math.max(0, panX / zoom - itemLeft);
  const right = Math.min(itemWidth, (panX + width) / zoom - itemLeft);
  const top = Math.max(0, -it.top);
  const bottom = Math.min(it.height, height / zoom - it.top);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

/**
 * `area` in whole pixels of the item drawn at `scale`: grown out to whole pixels, but not past the
 * item's last whole pixel; at least one pixel each way.
 */
function snapped(area, scale, itemWidth, itemHeight) {
  const lastX = Math.max(1, Math.floor(itemWidth * scale));
  const lastY = Math.max(1, Math.floor(itemHeight * scale));
  const left = coerceIn(Math.floor(area.left * scale), 0, lastX - 1);
  const top = coerceIn(Math.floor(area.top * scale), 0, lastY - 1);
  const right = coerceIn(Math.ceil(area.right * scale), left + 1, lastX);
  const bottom = coerceIn(Math.ceil(area.bottom * scale), top + 1, lastY);
  return { left, top, right, bottom, pixelCount: (right - left) * (bottom - top) };
}

/**
 * The part of the page item `it` (`itemLeft` from the list's left edge, `itemWidth` wide) that shows
 * on a `width` × `height` screen at `zoom` and `panX` (as applied), grown by a fifth of the screen
 * each way, cut to the item, drawn one pixel to the screen pixel; shrunk (less margin, then fewer
 * pixels) to stay within TILE_MAX_PIXELS. Null when none of it shows.
 */
export function tile(it, itemLeft, itemWidth, zoom, panX, width, height) {
  if (!(zoom > 0) || !(itemWidth > 0) || it.height <= 0) return null;
  const shows = showing(it, itemLeft, itemWidth, zoom, panX, width, height);
  if (!shows) return null;
  const marginX = width / 5 / zoom;
  const marginY = height / 5 / zoom;
  const grown = (part) => ({
    left: Math.max(0, shows.left - marginX * part),
    top: Math.max(0, shows.top - marginY * part),
    right: Math.min(itemWidth, shows.right + marginX * part),
    bottom: Math.min(it.height, shows.bottom + marginY * part),
  });
  // The whole margin when it fits, else as much of it as fits.
  let margin = 1;
  if (snapped(grown(1), zoom, itemWidth, it.height).pixelCount > TILE_MAX_PIXELS) {
    let low = 0;
    let high = 1;
    for (let i = 0; i < 20; i++) {
      const middle = (low + high) / 2;
      if (snapped(grown(middle), zoom, itemWidth, it.height).pixelCount > TILE_MAX_PIXELS) high = middle; else low = middle;
    }
    margin = low;
  }
  let scale = zoom;
  let part = snapped(grown(margin), scale, itemWidth, it.height);
  // Still too many with no margin at all (a screen of over 6 million pixels): fewer pixels.
  while (part.pixelCount > TILE_MAX_PIXELS) {
    scale *= Math.sqrt(TILE_MAX_PIXELS / part.pixelCount) * 0.99;
    part = snapped(shows, scale, itemWidth, it.height);
  }
  return makeTile(
    part.left / scale,
    part.top / scale,
    (part.right - part.left) / scale,
    (part.bottom - part.top) / scale,
    part.right - part.left,
    part.bottom - part.top,
    zoom,
    scale,
  );
}

/**
 * Whether `t` still serves `it` at `zoom` and `panX` (as applied): it was drawn within 5% of this
 * zoom, and it covers what shows of the item (but for a pixel at its edges).
 */
export function serves(t, it, itemLeft, itemWidth, zoom, panX, width, height) {
  if (Math.abs(zoom / t.zoom - 1) > 0.05) return false;
  const shows = showing(it, itemLeft, itemWidth, zoom, panX, width, height);
  if (!shows) return true;
  const slack = 1 / t.scale;
  return shows.left >= t.left - slack && shows.top >= t.top - slack &&
    shows.right <= t.left + t.width + slack && shows.bottom <= t.top + t.height + slack;
}
