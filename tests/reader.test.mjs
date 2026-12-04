// The reader's engine (site/app/js/engine/reader/), in Node, no browser: the app's
// ReaderGeometryTest ported case for case (geometry.js), and Find text's lots of pages, as the
// app's ReaderDeviceTest.aLongPdfIsSearchedAFewPagesAtATime checks them through its view model
// (found.js: the chunks, the matches going in by page, the match marked, Next and Previous, the cap).
//
//   node tests/reader.test.mjs
import { assert } from './harness.mjs';
import * as G from '../site/app/js/engine/reader/geometry.js';
import { CHUNK, MAX_MATCHES, chunks, found, merge, step } from '../site/app/js/engine/reader/found.js';
import * as S from '../site/app/js/engine/reader/selection.js';

const started = Date.now();
let count = 0;
function test(name, fn) {
  const t = Date.now();
  fn();
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}
const eq = (a, b, what) => assert(JSON.stringify(a) === JSON.stringify(b), `${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
const near = (a, b, tolerance, what) => assert(Math.abs(a - b) <= tolerance, `${what}: expected ${b} ± ${tolerance}, got ${a}`);
const Item = G.item;
const range = (r) => (r ? [r.first, r.last] : null);

// =================================================================================================
// ReaderGeometryTest
// =================================================================================================

test('the page in view is the one that fills most', () => {
  // Page 3 shows its last 300 pixels, page 4 fills 1500 of a 2000-pixel viewport.
  const items = [Item(3, -900, 1200), Item(4, 320, 1500), Item(5, 1840, 1500)];
  eq(G.pageInView(items, 2000), 4, 'most');
  // Two pages that fill as much: the first.
  eq(G.pageInView([Item(7, -500, 1000), Item(8, 520, 1000)], 1000), 7, 'as much: the first');
  // A short page wholly in view loses to a long one showing more.
  eq(G.pageInView([Item(0, 0, 200), Item(1, 220, 2000)], 1000), 1, 'a long page showing more');
  eq(G.pageInView([], 1000), null, 'none');

  // A point in a gap between two pages belongs to neither.
  eq(G.itemAt(items, 400)?.index, 4, 'in page 4');
  eq(G.itemAt(items, 310), null, 'in a gap');
  eq(G.itemAt(items, -10)?.index, 3, 'above the screen');
  eq(G.itemAt(items, 5000), null, 'past the last');
});

test('the pages in view are those half shown or filling half the screen', () => {
  // Zoomed out, three whole pages of three.
  eq(range(G.pagesInView([Item(0, 20, 900), Item(1, 940, 900), Item(2, 1860, 900)], 3000)), [0, 2], 'three whole');
  // Only the first page's last ninth on the screen, pages 2 and 3 whole.
  eq(range(G.pagesInView([Item(0, -800, 900), Item(1, 120, 900), Item(2, 1040, 900)], 2000)), [1, 2], 'a ninth');
  // A page at the screen's width, and a third of the next under it: that page alone.
  eq(range(G.pagesInView([Item(0, 20, 1469), Item(1, 1510, 1469)], 2000)), [0, 0], 'that page alone');
  // Exactly half of a page counts; a pixel less doesn't.
  eq(range(G.pagesInView([Item(0, 0, 1000), Item(1, 1000, 1000)], 1500)), [0, 1], 'exactly half');
  eq(range(G.pagesInView([Item(0, 0, 1000), Item(1, 1000, 1000)], 1499)), [0, 0], 'a pixel less');
  // Zoomed in: a page showing a third of itself but filling most of the screen counts.
  eq(range(G.pagesInView([Item(4, -2000, 2900), Item(5, 920, 2900)], 1000)), [4, 4], 'filling most');
  // Two pages zoomed in, each filling a little under half of the screen: none, where pageInView gives the first.
  const split = [Item(2, -2520, 3000), Item(3, 520, 3000)];
  eq(G.pagesInView(split, 1000), null, 'none');
  eq(G.pageInView(split, 1000), 2, 'pageInView: the first');
  eq(G.pagesInView([], 1000), null, 'no pages');
});

test("a page's picture keeps its shape within the caps", () => {
  // A4 on a screen whose page item is 1080 pixels wide.
  eq(G.baseSize(595.28, 841.89, 1080), [1080, 1527], 'A4');
  // A page 3 times as tall as it is wide on a tablet: within 4 million pixels, in its shape.
  const [w, h] = G.baseSize(100, 300, 1600);
  assert(w * h <= G.BASE_MAX_PIXELS, `${w} × ${h}`);
  near(h / w, 3, 0.01, 'its shape');
  assert(w * h > G.BASE_MAX_PIXELS * 0.99, 'Not shrunk more than it must be');
  // A strip 20 times as tall as it is wide: its long side within 4096 pixels, in its shape (but
  // for rounding down a pixel).
  const [sw, sh] = G.baseSize(100, 2000, 1080);
  assert(sh >= G.BASE_MAX_SIDE - 1 && sh <= G.BASE_MAX_SIDE, `${sw} × ${sh}`);
  assert(sw >= Math.trunc(sh / 20) - 1 && sw <= Math.trunc(sh / 20) + 1, `${sw} × ${sh}`);
  // A tablet's 2560 pixels are cut to 1600.
  eq(G.baseSize(500, 500, 2560), [1600, 1600], 'cut to 1600');
  // A page box of no size is taken as A4 rather than divided by; a page item of no width still gets a pixel.
  eq(G.baseSize(0, NaN, 1080), [1080, 1528], 'no size: A4');
  eq(G.baseSize(595, 842, 0), [1, 1], 'no width');
});

/** The list point under (x, y) on the screen, with the list scrolled `scrolled` list pixels forward. */
const under = (x, y, zoom, panX, scrolled) => {
  const [lx, ly] = G.toList(x, y, zoom, panX);
  return [lx, ly + scrolled];
};

test('zooming about a point keeps what is under it', () => {
  const width = 1080;
  // In and out, about a point: what is under the fingers stays there, once the list has scrolled
  // as far as it is told.
  for (const [zoom, pan, factor] of [[1, 0, 2], [3, 1000, 0.5], [2, 500, 1.3], [4.5, 2000, 0.9]]) {
    const [focusX, focusY] = [400, 900];
    const before = under(focusX, focusY, zoom, pan, 0);
    const zoomed = G.zoomAbout(zoom, pan, factor, focusX, focusY, width);
    near(zoomed.zoom, zoom * factor, 1e-4, 'the zoom');
    const after = under(focusX, focusY, zoomed.zoom, zoomed.panX, zoomed.scrollBy);
    near(after[0], before[0], 0.01, `Across, at ${zoom} × ${factor}`);
    near(after[1], before[1], 0.01, `Down, at ${zoom} × ${factor}`);
    // And it is back on the screen where it was.
    const [x, y] = G.toScreen(after[0], after[1] - zoomed.scrollBy, zoomed.zoom, zoomed.panX);
    near(x, focusX, 0.01, 'x');
    near(y, focusY, 0.01, 'y');
  }

  // At the limits the zoom stops, and nothing moves.
  const most = G.zoomAbout(G.MAX_ZOOM, 900, 2, 300, 700, width);
  eq(most.zoom, G.MAX_ZOOM, 'most');
  eq(most.panX, 900, 'most: pan');
  eq(most.scrollBy, 0, 'most: scroll');
  const centred = G.clampPan(0, G.MIN_ZOOM, width);
  const least = G.zoomAbout(G.MIN_ZOOM, centred, 0.5, 300, 700, width);
  eq(least.zoom, G.MIN_ZOOM, 'least');
  eq(least.panX, centred, 'least: pan');
  eq(least.scrollBy, 0, 'least: scroll');
  // Past a limit, it zooms as far as the limit, still about the point.
  const past = G.zoomAbout(4, 1000, 2, 300, 700, width);
  eq(past.zoom, G.MAX_ZOOM, 'past');
  const [beforeX, beforeY] = under(300, 700, 4, 1000, 0);
  const [afterX, afterY] = under(300, 700, past.zoom, past.panX, past.scrollBy);
  near(afterX, beforeX, 0.01, 'past: across');
  near(afterY, beforeY, 0.01, 'past: down');
  // Zoomed out past the screen's width, the pages are centred, and what is under the point keeps its height.
  const out = G.zoomAbout(1, 0, 0.1, 300, 700, width);
  eq(out.zoom, G.MIN_ZOOM, 'out');
  eq(out.panX, -width / 4, 'out: centred');
  near(under(300, 700, out.zoom, out.panX, out.scrollBy)[1], 700, 0.01, 'out: its height');
});

test('the pan stays on the page and centres when zoomed out', () => {
  const width = 1000;
  // Zoomed in twice, the content may move left by up to one screen's width.
  eq(G.clampPan(-50, 2, width), 0, 'not right of the edge');
  eq(G.clampPan(400, 2, width), 400, 'within');
  eq(G.clampPan(1500, 2, width), 1000, 'a screen at most');
  // At the screen's width, not at all.
  eq(G.clampPan(123, 1, width), 0, 'at 1');
  // Zoomed out to half, the pages are centred: a quarter of the screen each side.
  const half = G.clampPan(300, 0.5, width);
  eq(G.toScreen(0, 0, 0.5, half)[0], 250, 'left edge');
  eq(G.toScreen(width, 0, 0.5, half)[0], 750, 'right edge');
  // Zooming out at the right edge keeps the pages' edge at the screen's.
  const zoomed = G.zoomAbout(3, 2000, 0.5, 100, 500, width);
  eq(zoomed.zoom, 1.5, 'zoom');
  eq(zoomed.panX, 500, 'pan');
  eq(G.toScreen(width, 0, zoomed.zoom, zoomed.panX)[0], width, 'the edge');
});

test('a tile covers what shows and no more', () => {
  const [width, height] = [1080, 2000];
  const [itemLeft, itemWidth] = [21, 1038];
  // A page three times as tall as wide, at zoom 3, its middle showing.
  const item = Item(0, -1000, 3114);
  const tile = G.tile(item, itemLeft, itemWidth, 3, 1080, width, height);
  // What shows (339 to 699 across, 1000 to 1667 down) and a fifth of the screen each way (72 and 133 list pixels).
  near(tile.left, 267, 0.34, 'left');
  near(tile.left + tile.width, 771, 0.34, 'right');
  near(tile.top, 866.67, 0.34, 'top');
  near(tile.top + tile.height, 1800, 0.34, 'bottom');
  // One pixel to the screen pixel, within 6 million pixels.
  eq(tile.scale, 3, 'scale');
  near(tile.pixelWidth, tile.width * 3, 0.01, 'pixel width');
  near(tile.pixelHeight, tile.height * 3, 0.01, 'pixel height');
  assert(tile.pixelWidth * tile.pixelHeight <= G.TILE_MAX_PIXELS, 'within the cap');
  eq(tile.pixelLeft, Math.round(tile.left * 3), 'pixelLeft');

  // At the page's top-left corner, cut to the page.
  const corner = G.tile(Item(0, 40, 3114), itemLeft, itemWidth, 3, 0, width, height);
  eq(corner.left, 0, 'corner left');
  eq(corner.top, 0, 'corner top');
  near(corner.left + corner.width, (1080 + 216) / 3 - itemLeft, 0.34, 'corner right');
  // A page off the screen, below or above, gets none.
  eq(G.tile(Item(1, 680, 3114), itemLeft, itemWidth, 3, 1080, width, height), null, 'below');
  eq(G.tile(Item(1, -4000, 3114), itemLeft, itemWidth, 3, 1080, width, height), null, 'above');

  // It still serves after a small scroll or move across, not after a zoom of 10% or a scroll past its edge.
  assert(G.serves(tile, Item(0, -1050, 3114), itemLeft, itemWidth, 3, 1080, width, height), 'a small scroll');
  assert(G.serves(tile, item, itemLeft, itemWidth, 3, 1180, width, height), 'a small move across');
  assert(G.serves(tile, item, itemLeft, itemWidth, 3.1, 1080, width, height), 'a zoom of 3%');
  assert(!G.serves(tile, item, itemLeft, itemWidth, 3.3, 1080, width, height), 'a zoom of 10%');
  assert(!G.serves(tile, Item(0, -1200, 3114), itemLeft, itemWidth, 3, 1080, width, height), 'past its edge');
  // A tile cut to the page's edge still serves there.
  assert(G.serves(corner, Item(0, 40, 3114), itemLeft, itemWidth, 3, 0, width, height), 'cut to the edge');

  // A big screen: less margin, then fewer pixels, never over 6 million, still covering what shows.
  const big = Item(0, -2000, 20_000);
  const shrunk = G.tile(big, 16, 2528, 4, 3000, 2560, 3200);
  assert(shrunk.pixelWidth * shrunk.pixelHeight <= G.TILE_MAX_PIXELS, 'shrunk: within the cap');
  assert(shrunk.scale < 4, 'shrunk: fewer pixels');
  assert(G.serves(shrunk, big, 16, 2528, 4, 3000, 2560, 3200), 'shrunk: still serves');
  // A screen of 4 million pixels keeps all of what shows one pixel to the screen pixel, with less margin.
  const tablet = G.tile(big, 16, 2528, 4, 3000, 2560, 1600);
  eq(tablet.scale, 4, 'tablet scale');
  const pixels = tablet.pixelWidth * tablet.pixelHeight;
  assert(pixels >= 2560 * 1600 && pixels <= G.TILE_MAX_PIXELS, `tablet pixels ${pixels}`);
});

// =================================================================================================
// Find text a few pages at a time (ReaderDeviceTest.aLongPdfIsSearchedAFewPagesAtATime)
// =================================================================================================

/** A match on `page`: one box. */
const match = (page) => [{ page, left: 0.1, top: 0.1, right: 0.2, bottom: 0.12 }];

test('the chunks run from the page showing to the end, then from the first page up to it', () => {
  eq(CHUNK, 16, 'CHUNK');
  eq(chunks(30, 40), [{ first: 30, last: 39 }, { first: 0, last: 15 }, { first: 16, last: 29 }], 'from page 31 of 40');
  eq(chunks(0, 20), [{ first: 0, last: 15 }, { first: 16, last: 19 }], 'from the first');
  eq(chunks(0, 0), [], 'no pages');
  eq(chunks(5, 6), [{ first: 5, last: 5 }, { first: 0, last: 4 }], 'from the last');
});

test("a long PDF's matches come in by page, the match marked staying the same", () => {
  // 40 pages, each with a match, searched from page 31.
  let now = found({ query: 'needle', searching: true });
  const seen = [];
  for (const chunk of chunks(30, 40)) {
    const matches = [];
    for (let p = chunk.first; p <= chunk.last; p++) matches.push(match(p));
    const r = merge(now, chunk, matches, 0);
    assert(!r.capped, 'not capped');
    now = r.found;
    seen.push(now);
  }
  const first = seen.find((f) => f.current >= 0);
  eq(first.matches[first.current][0].page, 30, 'its match is marked as soon as pages 31 to 40 are in');
  eq(first.pagesDone, 10, 'the pages from 31 on first');
  assert(first.searching, 'still searching');
  // All 40 in the end, in page order, the same match still marked.
  eq(now.matches.map((m) => m[0].page), Array.from({ length: 40 }, (_, i) => i), 'in page order');
  eq(now.matches[now.current][0].page, 30, 'the same match marked');
  eq(now.pagesDone, 40, 'pages done');
  eq(now.unread, 0, 'unread');
  // Followed once, when it was marked, not again as the pages before it came in.
  eq(now.moves, first.moves, 'followed once');

  // Next, and round from the last to the first; Previous, back to the last. Each is followed.
  let moved = step(now, 1);
  eq(moved.matches[moved.current][0].page, 31, 'Next');
  eq(moved.moves, now.moves + 1, 'followed');
  for (let i = 0; i < 9; i++) moved = step(moved, 1);
  eq(moved.matches[moved.current][0].page, 0, 'round to the first');
  moved = step(moved, -1);
  eq(moved.matches[moved.current][0].page, 39, 'Previous, back to the last');
  // With nothing found, Next does nothing.
  eq(step(found({ query: 'x' }), 1), found({ query: 'x' }), 'nothing to step to');
  // With none marked, Next marks the first and Previous the last.
  const unmarked = found({ matches: [match(0), match(1)] });
  eq(step(unmarked, 1).current, 0, 'Next: the first');
  eq(step(unmarked, -1).current, 1, 'Previous: the last');
});

test("matches only before the page showing mark the PDF's first; unread pages are counted", () => {
  let now = found({ query: 'q', searching: true });
  // Nothing from page 10 to the end.
  now = merge(now, { first: 10, last: 19 }, [], 2).found;
  eq(now.current, -1, 'none marked');
  eq(now.unread, 2, 'unread counted');
  now = merge(now, { first: 0, last: 9 }, [match(3), match(7)], 1).found;
  eq(now.current, 0, "the PDF's first");
  eq(now.unread, 3, 'unread added');
  eq(now.moves, 1, 'followed');
});

test('more than 2000 matches: the first kept, the search over', () => {
  eq(MAX_MATCHES, 2000, 'MAX_MATCHES');
  let now = found({ query: 'e', searching: true });
  const many = (page, n) => Array.from({ length: n }, () => match(page));
  let r = merge(now, { first: 5, last: 5 }, many(5, 1500), 0);
  assert(!r.capped, 'not yet');
  now = r.found;
  r = merge(now, { first: 0, last: 4 }, many(1, 700), 0);
  assert(r.capped, 'capped');
  eq(r.found.matches.length, 2000, 'kept');
  assert(!r.found.searching, 'over');
  // The match marked (page 6's first) is still the one marked: the 500 kept from earlier pages came before it.
  eq(r.found.current, 500, 'the match marked moved along');
  eq(r.found.matches[r.found.current][0].page, 5, 'still on page 6');
});

// =================================================================================================
// TextSelectionTest (selection.js)
// =================================================================================================

/**
 * A line of `text` across the page, as the reader reads it: each character a glyph 10 points wide
 * and 12 tall, from `left`, its top at `top`; a space leaves a gap and starts the next word, and is
 * itself left out. `wordStarts`: characters that start a word besides.
 */
function across(text, line, top, left = 0, wordStarts = new Set()) {
  const glyphs = [];
  let x = left;
  let starts = true;
  [...text].forEach((c, i) => {
    if (c === ' ') {
      starts = true;
    } else {
      glyphs.push(S.textGlyph(c, S.glyphBox(x, top, x + 10, top + 12, true), line, starts || wordStarts.has(i)));
      starts = false;
    }
    x += 10;
  });
  return glyphs;
}

/** A line of `text` down the page, each glyph 12 wide and 10 tall. */
const down = (text, line, left, top = 0) => [...text].map((c, i) => S.textGlyph(c, S.glyphBox(left, top + 10 * i, left + 12, top + 10 * (i + 1), false), line, i === 0));
const pageOf = (...lines) => ({ glyphs: lines.flat() });
const words = (page, r) => (r ? S.text(page, r) : null);
const P = S.place;

test('a long press takes the word under it', () => {
  const page = pageOf(across('Hello world', 0, 0), across('漢字かな', 1, 20));
  eq(range(S.wordAt(page, 85, 6, 3)), [5, 9], 'in "world"');
  eq(words(page, S.wordAt(page, 85, 6, 3)), 'world', 'its text');
  eq(range(S.wordAt(page, 52, 6, 3)), [0, 4], 'in the gap, within reach');
  eq(range(S.wordAt(page, 15, -2, 3)), [0, 4], 'above, within reach');
  eq(S.wordAt(page, 15, 16, 1), null, 'below, beyond reach');
  eq(S.wordAt(page, 300, 300, 3), null, 'far from any text');
  eq(words(page, S.wordAt(page, 15, 26, 3)), '字', 'a Chinese character alone');
  eq(words(page, S.wordAt(page, 25, 26, 3)), 'か', 'a kana alone');
  eq(S.wordAt({ glyphs: [] }, 0, 0, 100), null, 'no text');
  const column = pageOf(down('縦書き', 0, 100), down('Up', 1, 80));
  eq(words(column, S.wordAt(column, 106, 15, 3)), '書', 'down the page');
  eq(words(column, S.wordAt(column, 86, 15, 3)), 'Up', 'a word down the page');
});

test('a handle stands on the nearest glyph of the nearest line', () => {
  const page = pageOf(across('Hello world', 0, 0), across('Second line here', 1, 20));
  eq(S.glyphNear(page, 15, 6), 1, 'on a glyph');
  eq(S.glyphNear(page, 400, 4), 9, 'past the end of the first line');
  eq(S.glyphNear(page, 25, 17), 10 + 2, 'between the lines, nearer the second');
  eq(S.glyphNear(page, 25, 14), 2, 'between the lines, nearer the first');
  eq(S.glyphNear(page, -50, 500), 10, 'far below, left of it');
  eq(S.glyphNear(page, 51, 6), 4, 'in a gap, the nearer: the first word');
  eq(S.glyphNear(page, 59, 6), 5, 'in a gap, the nearer: the second word');
  const columns = pageOf(down('縦書き', 0, 100), down('右から', 1, 70));
  eq(S.glyphNear(columns, 118, 25), 2, 'columns: the nearest across');
  eq(S.glyphNear(columns, 60, 14), 3 + 1, 'columns: its glyph nearest down it');
  eq(S.glyphNear({ glyphs: [] }, 0, 0), null, 'no text');
});

test("a selection over pages takes each page's part", () => {
  const from = P(1, 5);
  const to = P(3, 2);
  for (const [a, b] of [[from, to], [to, from]]) {
    eq(range(S.onPage(a, b, 1, 10)), [5, 9], 'the first page from the glyph on');
    eq(range(S.onPage(a, b, 2, 7)), [0, 6], 'a page between, whole');
    eq(range(S.onPage(a, b, 3, 8)), [0, 2], 'the last up to the glyph');
    eq(S.onPage(a, b, 0, 10), null, 'before');
    eq(S.onPage(a, b, 4, 10), null, 'after');
    eq(S.onPage(a, b, 2, 0), null, 'a page between without text');
  }
  eq(range(S.onPage(P(2, 6), P(2, 3), 2, 9)), [3, 6], 'one page, either order');
  eq(range(S.onPage(P(2, 4), P(2, 4), 2, 9)), [4, 4], 'one glyph');
  eq([P(1, 3), P(0, 9), P(1, 0)].sort(S.comparePlaces), [P(0, 9), P(1, 0), P(1, 3)], 'places by page, then glyph');
});

test('lines get one box each', () => {
  const page = pageOf(across('Hello world', 0, 0), across('Second line', 1, 20));
  eq(S.lineBoxes(page, { first: 6, last: 12 }), [S.glyphBox(70, 0, 110, 12, true), S.glyphBox(0, 20, 30, 32, true)], 'two lines');
  const column = pageOf(down('縦書き', 0, 100));
  eq(S.lineBoxes(column, { first: 0, last: 2 }), [S.glyphBox(100, 0, 112, 30, false)], 'a column down the page');
});

test('text has spaces, line breaks and plain letters', () => {
  const page = pageOf(
    across('Hello world', 0, 0),
    across('ﬁne', 1, 20),
    across('漢字', 2, 40, 0, new Set([1])),
    across('中文 and', 3, 60),
  );
  eq(S.text(page, { first: 0, last: page.glyphs.length - 1 }), 'Hello world\nfine\n漢字\n中文 and', 'all of it');
  eq(S.pageText(page), 'Hello world\nfine\n漢字\n中文 and', 'the whole page');
  eq(S.text(page, { first: 3, last: 5 }), 'lo w', 'part of a line');
  eq(S.text(page, { first: 7, last: 10 }), 'rld\nfi', 'part of a line, then part of the next');
  eq(S.text(pageOf(down('縦書き', 0, 100)), { first: 0, last: 2 }), '縦書き', 'down the page');
});

test('handles swap ends in right-to-left text', () => {
  const latin = pageOf(across('Hello', 0, 0));
  eq(S.startHandle(latin, 0), [0, 12], 'left to right: start');
  eq(S.endHandle(latin, 4), [50, 12], 'left to right: end');
  const hebrew = { glyphs: [...'שלום'].map((c, i) => S.textGlyph(c, S.glyphBox(90 - 10 * i, 0, 100 - 10 * i, 12, true), 0, i === 0)) };
  eq(S.startHandle(hebrew, 0), [100, 12], 'Hebrew: start');
  eq(S.endHandle(hebrew, 3), [60, 12], 'Hebrew: end');
  const alone = { glyphs: [S.textGlyph('ש', S.glyphBox(0, 0, 10, 12, true), 0, true)] };
  eq(S.startHandle(alone, 0), [10, 12], 'alone: start');
  eq(S.endHandle(alone, 0), [0, 12], 'alone: end');
  const column = pageOf(down('縦書き', 0, 100));
  eq(S.startHandle(column, 0), [106, 0], 'down: start');
  eq(S.endHandle(column, 2), [106, 30], 'down: end');
});

console.log(`reader: ${count} tests passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
