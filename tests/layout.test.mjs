// Page layout (engine/layout.js and engine/layout/geometry.js): Crop's box and the crop boxes it
// gives pages, Pages per sheet's grid, cells and sheets. The geometry is the app's CropBoxTest and
// SheetLayoutTest, run in Node. The engine runs in the browser (Chromium, then the main cases in
// Firefox and WebKit) on PDFs made here, as the app's PageLayoutDeviceTest makes them, and more:
// results are read back with pdf-lib and drawn with pdf.js.
//
//   node tests/layout.test.mjs
import { inflateSync, deflateSync } from 'node:zlib';
import { withPage, assert, saveOutput, fixture } from './harness.mjs';
import {
  PDFDocument, PDFName, PDFString, PDFNumber, PDFDict, PDFArray, PDFRef, PDFRawStream, StandardFonts, rgb,
} from '../site/app/js/lib/pdf-lib.js';
import * as G from '../site/app/js/engine/layout/geometry.js';

const started = Date.now();
const f = Math.fround;
const N = (name) => PDFName.of(name);
const near = (a, b, tolerance, what) => assert(Math.abs(a - b) <= tolerance, `${what}: ${a} vs ${b}`);
const eq = (a, b, what) => assert(Object.is(a, b), `${what}: ${a} vs ${b}`);
const same = (a, b, what) => assert(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const throws = (fn, what) => {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  assert(threw, `${what}: throws`);
};

// =================================================================================================
// The app's CropBoxTest (pure: runs in Node)
// =================================================================================================
{
  const H = G.CropHandle;
  const share = G.cropShare(0.1, 0.2, 0.7, 0.9);
  // A crop box that doesn't start at 0,0: 50,100 to 450,700, on a media box with room round it.
  const frame = (turn) => new G.PageFrame(50, 100, 400, 600, turn);
  const media = [0, 0, 500, 800];
  const assertBox = (expected, actual, what) => {
    assert(actual, `${what}: a box`);
    assert(expected.every((v, i) => Math.abs(v - actual[i]) <= 1e-3), `${what}: ${actual} vs ${expected}`);
  };
  const assertShare = (expected, actual, what) => {
    const a = G.pack(expected);
    const b = G.pack(actual);
    assert(a.every((v, i) => Math.abs(v - b[i]) <= 1e-6), `${what}: ${b} vs ${a}`);
  };
  const sameShare = (a, b, what) => assert(G.sameShare(a, b), `${what}: ${G.pack(b)} vs ${G.pack(a)}`);

  // theBoxIsTheShareOfThePageAsShownForEveryTurn: worked by hand from the page's sides (shown
  // top 20% off, bottom 10% off, left 10%, right 30%).
  assertBox([90, 160, 330, 580], G.pageBox(frame(0), share, media), 'upright');
  assertBox([130, 160, 410, 520], G.pageBox(frame(90), share, media), 'a quarter turn');
  assertBox([170, 220, 410, 640], G.pageBox(frame(180), share, media), 'upside down');
  assertBox([90, 280, 370, 640], G.pageBox(frame(270), share, media), 'three quarters');
  assertBox([180, 70, 460, 170], G.pageBox(new G.PageFrame(100, 50, 400, 200, 90), G.cropShare(0.1, 0.2, 0.6, 0.9), [0, 0, 600, 300]), 'not square, not at 0,0');

  // theWholePageIsTheFrameItselfAndNothingLeavesTheMediaBox
  for (const turn of [0, 90, 180, 270]) {
    assertBox([50, 100, 450, 700], G.pageBox(frame(turn), G.WHOLE, media), `whole page ${turn}`);
    // A media box smaller than the crop box (a broken file may have one): the box stays on it.
    const small = [60, 110, 300, 690];
    for (const s of [G.WHOLE, share, G.cropShare(0, 0, 0.5, 0.5), G.cropShare(0.5, 0.5, 1, 1)]) {
      const box = G.pageBox(frame(turn), s, small);
      assert(box && G.inside(box, small), `${turn} ${G.pack(s)}: ${box} on the media box`);
    }
  }
  assertBox([60, 110, 300, 690], G.pageBox(frame(90), G.WHOLE, [60, 110, 300, 690]), 'whole page on a small media box');
  assert(G.pageBox(frame(0), G.cropShare(0, 0, 0.1, 0.1), [300, 0, 500, 400]) === null, 'a box wholly off the media box');

  // aBoxUnderThreePointsLeavesThePageAsItIs
  const tiny = new G.PageFrame(0, 0, 40, 50, 90);
  assert(G.pageBox(tiny, G.cropShare(0, 0, 0.05, 1), [0, 0, 40, 50]) === null, '2.5 points across: none');
  assert(G.pageBox(tiny, G.cropShare(0, 0, 0.1, 1), [0, 0, 40, 50]) !== null, '5 points across: a box');
  eq(G.MIN_SIDE, 3, 'the smallest side viewers accept');

  // aSideStopsAtThePagesEdgeAndShortOfTheSideOpposite
  {
    const start = G.cropShare(0.2, 0.2, 0.8, 0.8);
    eq(G.dragged(start, H.LEFT, -0.5, 0).left, 0, 'left stops at the edge');
    eq(G.dragged(start, H.BOTTOM, 0, 0.5).bottom, 1, 'bottom stops at the edge');
    const far = G.dragged(start, H.LEFT, 0.9, 0);
    near(far.left, 0.75, 1e-6, 'left stops short of the right');
    eq(far.right, f(0.8), 'the right stays');
    near(G.shareWidth(far), G.MIN_SHARE, 1e-6, 'the narrowest box');
    const up = G.dragged(start, H.BOTTOM, 0, -0.9);
    near(up.bottom, 0.25, 1e-6, 'bottom stops short of the top');
    eq(up.top, f(0.2), 'the top stays');
    assertShare(G.cropShare(0.3, 0.2, 0.8, 0.8), G.dragged(start, H.LEFT, 0.1, 0.3), 'a side ignores the drag along itself');
    assertShare(G.cropShare(0.2, 0, 0.8, 0.8), G.dragged(start, H.TOP, 0.3, -0.4), 'the top too');
  }

  // aCornerMovesBothItsSides
  {
    const start = G.cropShare(0.2, 0.2, 0.8, 0.8);
    const moved = G.dragged(start, H.TOP_RIGHT, 0.1, -0.1);
    near(moved.right, 0.9, 1e-6, 'corner: right');
    near(moved.top, 0.1, 1e-6, 'corner: top');
    eq(moved.left, f(0.2), 'corner: left stays');
    eq(moved.bottom, f(0.8), 'corner: bottom stays');
    const squeezed = G.dragged(start, H.BOTTOM_LEFT, 2, -2);
    near(squeezed.left, 0.75, 1e-6, 'squeezed left');
    near(squeezed.bottom, 0.25, 1e-6, 'squeezed bottom');
    sameShare(start, G.dragged(start, H.TOP_LEFT, NaN, NaN), 'a move that is not a number');
  }

  // aCornerWinsOverItsSidesAndTheMiddleGrabsNothing
  {
    const box = G.cropShare(0.2, 0.2, 0.8, 0.8);
    eq(G.grab(box, 0.201, 0.23, 0.04, 0.04), H.TOP_LEFT, 'within reach of the corner, nearer the side');
    eq(G.grab(box, 0.83, 0.79, 0.04, 0.04), H.BOTTOM_RIGHT, 'bottom right');
    eq(G.grab(box, 0.21, 0.5, 0.04, 0.04), H.LEFT, 'left side');
    eq(G.grab(box, 0.5, 0.78, 0.04, 0.04), H.BOTTOM, 'bottom side');
    eq(G.grab(box, 0.5, 0.5, 0.04, 0.04), null, 'the middle');
    eq(G.grab(box, 0.2, 0.1, 0.04, 0.04), null, "beyond a side's end");
    eq(G.grab(box, 0.5, 0.205, 0.1, 0.01), H.TOP, 'reaches that differ each way');
    eq(G.grab(box, 0.5, 0.22, 0.1, 0.01), null, 'out of reach that way');
    eq(G.grab(G.cropShare(0.2, 0.2, 0.26, 0.8), 0.24, 0.5, 0.05, 0.01), H.RIGHT, 'a narrow box: the nearer side');
    eq(G.grab(G.cropShare(0.2, 0.2, 0.26, 0.8), 0.22, 0.5, 0.05, 0.01), H.LEFT, 'a narrow box: the other');
  }

  // onTheWholePageEverythingIsGrabbedFromInsideIt
  {
    const reach = 0.05;
    const whole = G.WHOLE;
    eq(G.grab(whole, 0.02, 0.03, reach, reach), H.TOP_LEFT, 'whole: top left');
    eq(G.grab(whole, 0.98, 0.01, reach, reach), H.TOP_RIGHT, 'whole: top right');
    eq(G.grab(whole, 0.97, 0.99, reach, reach), H.BOTTOM_RIGHT, 'whole: bottom right');
    eq(G.grab(whole, 0, 1, reach, reach), H.BOTTOM_LEFT, 'whole: bottom left');
    eq(G.grab(whole, 0.03, 0.5, reach, reach), H.LEFT, 'whole: left');
    eq(G.grab(whole, 0.5, 0.04, reach, reach), H.TOP, 'whole: top');
    eq(G.grab(whole, 0.96, 0.5, reach, reach), H.RIGHT, 'whole: right');
    eq(G.grab(whole, 0.5, 0.99, reach, reach), H.BOTTOM, 'whole: bottom');
    eq(G.grab(whole, 0.5, 0.5, reach, reach), null, 'whole: the middle');
  }

  // aStepAtItsLimitChangesNothing
  {
    let box = G.WHOLE;
    sameShare(box, G.stepped(box, H.LEFT, false), 'less off a side already at the edge');
    sameShare(box, G.stepped(box, H.BOTTOM, false), 'less off the bottom at the edge');
    box = G.stepped(box, H.TOP, true);
    near(box.top, G.STEP, 1e-6, 'one step off the top');
    box = G.stepped(box, H.RIGHT, true);
    near(box.right, 1 - G.STEP, 1e-6, 'one step off the right');
    // Pressed until it stops: then a press changes nothing, and the box is the smallest it may be.
    for (let i = 0; i < 200; i++) box = G.stepped(box, H.LEFT, true);
    sameShare(box, G.stepped(box, H.LEFT, true), 'pressed until it stops');
    near(G.shareWidth(box), G.MIN_SHARE, 1e-5, 'the smallest box');
    assert(!G.isWhole(box), 'not the whole page');
    for (let i = 0; i < 200; i++) box = G.stepped(box, H.LEFT, false);
    eq(box.left, 0, 'pressed back to the edge');
    sameShare(box, G.stepped(box, H.LEFT, false), 'at the edge');
    assert(G.isWhole(G.stepped(G.stepped(box, H.TOP, false), H.RIGHT, false)), 'back to the whole page');
    // Made smallest by dragging the side opposite, where Float can't give the limit back exactly
    // (left 0.09999999 after ten presses, right then 0.14999999): the step still changes nothing.
    let left = G.WHOLE;
    for (let i = 0; i < 10; i++) left = G.stepped(left, H.LEFT, true);
    left = G.dragged(left, H.RIGHT, -2, 0);
    assert(G.stepped(left, H.LEFT, true) === left, 'left: the box itself comes back');
    let top = G.WHOLE;
    for (let i = 0; i < 10; i++) top = G.stepped(top, H.TOP, true);
    top = G.dragged(top, H.BOTTOM, 0, -2);
    assert(G.stepped(top, H.TOP, true) === top, 'top: the box itself comes back');
    throws(() => G.stepped(G.WHOLE, H.TOP_LEFT, true), 'a step button moves one side');
  }

  // aSavedBoxComesBackAndAnythingElseIsTheWholePage
  {
    sameShare(share, G.unpack(G.pack(share)), 'a saved box comes back');
    sameShare(share, G.unpack(JSON.parse(JSON.stringify(G.pack(share)))), 'also through JSON');
    for (const start of [G.cropShare(0.13, 0.37, 0.71, 0.93), G.cropShare(0.333, 0.1, 0.777, 0.6), G.WHOLE]) {
      for (const handle of Object.values(H)) for (const dx of [-2, 2]) for (const dy of [-2, 2]) {
        const d = G.dragged(start, handle, dx, dy);
        assert(G.shareWidth(d) > G.MIN_SHARE - 1e-5 && G.shareHeight(d) > G.MIN_SHARE - 1e-5, `${G.pack(d)}`);
        sameShare(d, G.unpack(G.pack(d)), `${G.pack(start)} ${handle} ${dx} ${dy}`);
      }
    }
    for (const bad of [
      [], [0.1, 0.1, 0.9], [0.1, 0.1, 0.9, 0.9, 0], [NaN, 0, 1, 1], [0, 0, Infinity, 1],
      [-0.1, 0, 1, 1], [0, 0, 1.2, 1], [0.9, 0, 0.1, 1], [0.5, 0.5, 0.52, 1], [0, 0.5, 1, 0.53],
      null, 'box', [0, 0, '1', 1],
    ]) {
      assert(G.unpack(bad) === G.WHOLE, `${JSON.stringify(bad)} is the whole page`);
    }
  }

  // theWholePageGiveOrTakeARoundingError
  assert(G.isWhole(G.WHOLE), 'WHOLE is whole');
  assert(G.isWhole(G.cropShare(0.0005, 0, 0.9995, 1)), 'a rounding error off');
  assert(!G.isWhole(G.cropShare(0.01, 0, 1, 1)), '1% off the left');
  assert(!G.isWhole(G.cropShare(0, 0, 1, 0.99)), '1% off the bottom');
  near(G.shareWidth(share), 0.6, 1e-6, 'width');
  near(G.shareHeight(share), 0.7, 1e-6, 'height');
  console.log('ok CropBoxTest');
}

// =================================================================================================
// The app's SheetLayoutTest (pure)
// =================================================================================================
{
  const a4Short = f(G.PageSize.A4.shortSide); // 595.28
  const a4Long = f(G.PageSize.A4.longSide); // 841.89
  const a4Page = [a4Short, a4Long];
  const slide = [960, 540]; // 16:9
  const oldSlide = [720, 540]; // 4:3
  const portrait = (columns, rows, paper = 'A4') => ({ columns, rows, width: f(G.PageSize[paper].shortSide), height: f(G.PageSize[paper].longSide) });
  const landscape = (columns, rows, paper = 'A4') => ({ columns, rows, width: f(G.PageSize[paper].longSide), height: f(G.PageSize[paper].shortSide) });
  const sameGrid = (expected, actual, what) => same(actual, expected, what);
  const scale = (grid, page) => G.slot(grid, 0, page[0], page[1]).scale;

  // a4PagesOnA4ComeOutBiggestTheWayTheSpecWorkedOut
  {
    const pages = Array(5).fill(a4Page);
    sameGrid(landscape(2, 1), G.grid(2, 'A4', pages), '2 A4 pages');
    near(scale(landscape(2, 1), a4Page), 0.664, 0.001, '2 side by side');
    near(scale(portrait(1, 2), a4Page), 0.473, 0.001, '2 one above the other');
    sameGrid(portrait(2, 2), G.grid(4, 'A4', pages), '4 A4 pages');
    near(scale(portrait(2, 2), a4Page), 0.462, 0.001, '4 portrait');
    near(scale(landscape(2, 2), a4Page), 0.327, 0.001, '4 landscape');
    sameGrid(landscape(3, 2), G.grid(6, 'A4', pages), '6 A4 pages');
    near(scale(landscape(3, 2), a4Page), 0.327, 0.001, '6 landscape');
    near(scale(portrait(2, 3), a4Page), 0.312, 0.001, '6 portrait');
    sameGrid(portrait(3, 3), G.grid(9, 'A4', pages), '9 A4 pages');
    near(scale(portrait(3, 3), a4Page), 0.303, 0.001, '9 portrait');
  }

  // slidesGetTheSheetThatDrawsThemBiggest
  sameGrid(portrait(1, 2), G.grid(2, 'A4', [slide, slide, slide]), '2 slides');
  sameGrid(landscape(2, 3), G.grid(6, 'A4', Array(6).fill(slide)), '6 slides: the fourth candidate');
  near(scale(landscape(2, 3), slide), 0.334, 0.001, '6 slides landscape');
  near(scale(portrait(2, 3), slide), 0.287, 0.001, '6 slides portrait');
  sameGrid(portrait(2, 3), G.grid(6, 'A4', Array(6).fill(oldSlide)), '6 old slides');
  sameGrid(landscape(2, 2, 'LETTER'), G.grid(4, 'LETTER', [slide]), '4 slides on Letter');

  // aPdfOfMostlyPortraitPagesIsLaidOutForThem
  {
    const cover = [a4Long, a4Short];
    sameGrid(landscape(2, 1), G.grid(2, 'A4', [cover, ...Array(9).fill(a4Page)]), 'a cover the other way round');
    sameGrid(portrait(1, 2), G.grid(2, 'A4', [a4Page, ...Array(9).fill(cover)]), 'mostly landscape pages');
  }

  // aTieOrNothingToMeasureGoesToTheFirstCandidate
  sameGrid(portrait(1, 2), G.grid(2, 'A4', []), 'nothing to measure');
  sameGrid(portrait(2, 3), G.grid(6, 'A4', [[0, 0], [100, 0]]), 'pages of no size');
  sameGrid(portrait(2, 2), G.grid(4, 'A4', Array(4).fill([300, 300])), 'square pages, 4');
  sameGrid(portrait(3, 3), G.grid(9, 'A4', Array(4).fill([300, 300])), 'square pages, 9');
  throws(() => G.grid(3, 'A4', [a4Page]), '3 pages per sheet');
  throws(() => G.grid(2, 'A5', [a4Page]), 'a paper not offered');
  sameGrid(portrait(1, 2), G.grid(2, 'A4', [{ width: 960, height: 540 }]), 'sizes as { width, height } too');

  // cellsGoAcrossThenDownInsideTheMarginsAndAGapApart
  {
    const gridOf = G.grid(9, 'A4', [a4Page]);
    const slots = [...Array(9).keys()].map((i) => G.slot(gridOf, i, a4Short, a4Long));
    assert(slots[1].x > slots[0].x && slots[2].x > slots[1].x, 'across');
    near(slots[0].y, slots[2].y, 0.001, 'a row is level');
    near(slots[0].x, slots[3].x, 0.001, 'a column is straight');
    assert(slots[3].y < slots[0].y, 'row 2 is below row 1');
    assert(slots[8].x > slots[6].x && slots[8].y < slots[5].y, 'the last cell');
    const e = 0.001;
    for (const paper of G.PAPERS) for (const count of G.COUNTS) for (const page of [a4Page, slide, oldSlide, [100, 2000]]) {
      const grid = G.grid(count, paper, [page]);
      const all = [...Array(count).keys()].map((i) => G.slot(grid, i, page[0], page[1]));
      for (const [i, s] of all.entries()) {
        const what = `${paper} ${count} ${page} cell ${i}: ${JSON.stringify(s)}`;
        assert(s.x >= G.MARGIN - e && s.y >= G.MARGIN - e, what);
        assert(s.x + s.width <= grid.width - G.MARGIN + e, what);
        assert(s.y + s.height <= grid.height - G.MARGIN + e, what);
        if ((i + 1) % grid.columns !== 0) assert(all[i + 1].x - (s.x + s.width) >= G.GAP - e, `${what}: gap across`);
        if (i + grid.columns < count) {
          const below = all[i + grid.columns];
          assert(s.y - (below.y + below.height) >= G.GAP - e, `${what}: gap down`);
        }
      }
    }
  }

  // aPageKeepsItsShapeAndIsCentredInItsCell
  {
    const grid = portrait(2, 3);
    const tall = G.slot(grid, 4, 100, 400);
    const wide = G.slot(grid, 4, 400, 100);
    near(tall.width / tall.height, 0.25, 0.0001, 'tall keeps its shape');
    near(wide.width / wide.height, 4, 0.0001, 'wide keeps its shape');
    near(tall.width, 100 * tall.scale, 0.001, 'width is scaled');
    near(tall.x + tall.width / 2, wide.x + wide.width / 2, 0.001, 'centred across');
    near(tall.y + tall.height / 2, wide.y + wide.height / 2, 0.001, 'centred down');
    near(wide.x, G.MARGIN, 0.001, 'cell 4 of 2×3 is the left one of the last row');
    near(tall.y, G.MARGIN, 0.001, 'and at the bottom');
    assert(G.slot(grid, 0, 80, 120).scale > 1, 'a receipt-sized page is scaled up');
    for (const [w, h] of [[0, 100], [100, 0], [-5, 100], [NaN, 100], [100, Infinity], [1e-38, 1e-38]]) {
      assert(G.slot(grid, 0, w, h) === null, `${w} × ${h}: no slot`);
    }
    throws(() => G.slot(grid, 6, 100, 100), 'no cell 6 on 2×3');
  }

  // thePageLandsUprightInItsSlotForEveryTurn
  {
    const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const close = (a, b, what) => assert(a.every((v, i) => Math.abs(v - b[i]) <= 0.01), `${what}: ${a} vs ${b}`);
    for (const turn of [0, 90, 180, 270]) {
      // A crop box with an offset, not square.
      const frame = new G.PageFrame(30, 40, 300, 500, turn);
      const grid = G.grid(6, 'A4', [[frame.shownWidth, frame.shownHeight]]);
      const s = G.slot(grid, 4, frame.shownWidth, frame.shownHeight);
      const m = G.sheetMatrix(frame, s);
      const what = `turn ${turn}`;
      close(G.mapped(m, [30, 40, 330, 540]), [s.x, s.y, s.x + s.width, s.y + s.height], `${what}: the crop box fills the slot`);
      // What shows at the page's top-left lands at the slot's top-left.
      const topLeft = { 0: [30, 540], 90: [30, 40], 180: [330, 40], 270: [330, 540] }[turn];
      close(apply(m, topLeft), [s.x, s.y + s.height], `${what}: top-left`);
      // Any point lands where it shows, scaled.
      const [shownX, shownY] = frame.toShown(100, 200);
      close(apply(m, [100, 200]), [s.x + s.scale * shownX, s.y + s.scale * shownY], `${what}: any point`);
    }
  }

  // usLetterPagesGetUsLetterAndTheRestA4
  eq(G.paperLike(612, 792), 'LETTER', 'Letter');
  eq(G.paperLike(792, 612), 'LETTER', 'Letter on its side');
  eq(G.paperLike(610.5, 793.9), 'LETTER', 'within 2 points');
  eq(G.paperLike(615, 792), 'A4', '3 points off');
  eq(G.paperLike(595, 842), 'A4', 'A4');
  eq(G.paperLike(1000, 700), 'A4', 'anything else');

  // theLastSheetMayNotBeFull
  eq(G.sheets(5, 4), 2, '5 at 4');
  eq(G.sheets(8, 4), 2, '8 at 4');
  eq(G.sheets(1, 9), 1, '1 at 9');
  eq(G.sheets(0, 2), 0, '0 at 2');
  throws(() => G.sheets(3, 0), 'no sheets of nothing');
  console.log('ok SheetLayoutTest');
}

// The paper the screen shows (PageLayoutChoices.paperFor) and the name (the view model's defaultName).
{
  eq(G.paperFor(null, null), 'A4', 'sizes not known yet');
  eq(G.paperFor(null, []), 'A4', 'no pages');
  eq(G.paperFor(null, [[612, 792], [595, 842]]), 'LETTER', 'as the first page');
  eq(G.paperFor(null, [{ width: 595, height: 842 }, [612, 792]]), 'A4', 'the first page only');
  eq(G.paperFor('A4', [[612, 792]]), 'A4', 'the one tapped');
  eq(G.paperFor('LETTER', null), 'LETTER', 'the one tapped, sizes not known');
  eq(G.defaultLayoutName({ name: 'Report.pdf' }), 'Report_layout', 'Report.pdf');
  eq(G.defaultLayoutName({ name: 'scan.final.PDF' }), 'scan.final_layout', 'only the extension goes');
  eq(G.defaultLayoutName(null), 'Usugami_layout', 'no PDF');
  eq(G.defaultLayoutName({ name: '' }), 'Usugami_layout', 'no name');
  const long = G.defaultLayoutName({ name: `${'é'.repeat(150)}.pdf` });
  assert(long.endsWith('_layout') && Buffer.byteLength(long) <= 200, `a long name is cut, not its ending: ${Buffer.byteLength(long)} bytes`);
  console.log('ok paper and name');
}

// =================================================================================================
// Fixtures: PDFs made with pdf-lib, as the app's TestPdfs.kt makes its own
// =================================================================================================

const A4 = [595.28, 841.89];
const WORDS = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE'];

/**
 * Five A4 pages saying "PAGE ONE" to "PAGE FIVE", with what can tie a document to its pages (the
 * app's chapters()): a bookmark to each page, on page 1 links to pages 3 and 4, a named
 * destination "four" to page 4, and a form field on page 1 ("keep", "KEEP VALUE") and one on page 4
 * ("secret", "SECRET VALUE"), each drawn by the app that filled it.
 */
async function chapters() {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = WORDS.map((word) => {
    const page = doc.addPage(A4);
    page.drawText(`PAGE ${word}`, { x: 72, y: 700, size: 14, font });
    return page;
  });
  const outline = ctx.nextRef();
  const items = pages.map(() => ctx.nextRef());
  pages.forEach((page, i) => ctx.assign(items[i], ctx.obj({
    Title: PDFString.of(`Chapter ${WORDS[i]}`), Parent: outline, Dest: [page.ref, 'Fit'],
    ...(i > 0 ? { Prev: items[i - 1] } : {}), ...(i < pages.length - 1 ? { Next: items[i + 1] } : {}),
  })));
  ctx.assign(outline, ctx.obj({ Type: 'Outlines', First: items[0], Last: items[items.length - 1], Count: pages.length }));
  doc.catalog.set(N('Outlines'), outline);
  for (const [target, y] of [[2, 600], [3, 560]]) {
    pages[0].node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [72, y, 272, y + 20], Border: [0, 0, 0], Dest: [pages[target].ref, 'Fit'] })));
  }
  doc.catalog.set(N('Dests'), ctx.obj({ four: [pages[3].ref, 'Fit'] }));
  const helv = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
  const fields = ctx.obj([]);
  doc.catalog.set(N('AcroForm'), ctx.register(ctx.obj({ Fields: fields, DR: { Font: { Helv: helv } }, DA: PDFString.of('/Helv 12 Tf 0 g') })));
  for (const [page, name, value] of [[pages[0], 'keep', 'KEEP VALUE'], [pages[3], 'secret', 'SECRET VALUE']]) {
    const look = ctx.register(ctx.flateStream(`/Tx BMC q BT /Helv 12 Tf 0 g 2 7 Td (${value}) Tj ET Q EMC`, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 250, 24], Resources: { Font: { Helv: helv } },
    }));
    const widget = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of(name), V: PDFString.of(value), Rect: [72, 400, 322, 424],
      F: 4, P: page.ref, DA: PDFString.of('/Helv 12 Tf 0 g'), AP: { N: look },
    }));
    page.node.addAnnot(widget);
    fields.push(widget);
  }
  return doc.save();
}

/**
 * A 600 × 800 page cropped to (100, 100)-(500, 700) and turned a quarter clockwise: it shows 600
 * wide and 400 high, the crop box's lower-left corner at its top-left. Blue all over, but red where
 * the top-left quarter of what shows lies on the page: x 100 to 300, y 100 to 400. Its page tree
 * lists it twice, as a damaged PDF can.
 */
async function turnedTwice() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  page.drawRectangle({ x: 0, y: 0, width: 600, height: 800, color: rgb(0, 0, 1) });
  page.drawRectangle({ x: 100, y: 100, width: 200, height: 300, color: rgb(1, 0, 0) });
  page.node.set(N('CropBox'), doc.context.obj([100, 100, 500, 700]));
  page.node.set(N('Rotate'), PDFNumber.of(90));
  const root = doc.catalog.Pages();
  root.get(N('Kids')).push(page.ref);
  root.set(N('Count'), PDFNumber.of(2));
  return doc.save();
}

/**
 * Page 1: 600 × 800 turned a quarter clockwise, so it shows 800 wide and 600 high with the page's
 * lower-left corner at its top-left: red there, 120 by 160 on the page, a fifth of what shows each
 * way. Page 2: 600 × 800 cropped to its lower 600 points, hiding a blue block above them; a green
 * square inside.
 */
async function turnedAndCropped() {
  const doc = await PDFDocument.create();
  const turned = doc.addPage([600, 800]);
  turned.node.set(N('Rotate'), PDFNumber.of(90));
  turned.drawRectangle({ x: 0, y: 0, width: 120, height: 160, color: rgb(1, 0, 0) });
  const cropped = doc.addPage([600, 800]);
  cropped.node.set(N('CropBox'), doc.context.obj([0, 0, 600, 600]));
  cropped.drawRectangle({ x: 100, y: 650, width: 400, height: 100, color: rgb(0, 0, 1) });
  cropped.drawRectangle({ x: 100, y: 100, width: 100, height: 100, color: rgb(0, 1, 0) });
  return doc.save();
}

/** The bytes of each image in sharedResources: one row of 16 gray pixels per line, findable in the file. */
const IMAGE_MARKERS = ['IMAGE ONE 111111', 'IMAGE TWO 222222', 'IMAGE THREE 3333'];

/**
 * Three A4 pages saying "PAGE ONE" to "PAGE THREE", each drawing its own 16 by 2 pixel gray image
 * large at (100, 300) to (500, 500). All three images are in one list of resources the pages
 * inherit from the page tree, as scanners' PDFs often do (the app's sharedResources(inherited)).
 */
async function sharedResources() {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const helv = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
  const images = {};
  IMAGE_MARKERS.forEach((marker, i) => {
    images[`Im${i + 1}`] = ctx.register(ctx.stream(new TextEncoder().encode(marker + marker), {
      Type: 'XObject', Subtype: 'Image', Width: 16, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceGray',
    }));
  });
  doc.catalog.Pages().set(N('Resources'), ctx.register(ctx.obj({ XObject: images, Font: { F1: helv } })));
  for (let i = 0; i < 3; i++) {
    const page = doc.addPage(A4);
    page.node.delete(N('Resources'));
    page.node.set(N('Contents'), ctx.register(ctx.flateStream(`q 400 0 0 200 100 300 cm /Im${i + 1} Do Q BT /F1 14 Tf 72 700 Td (PAGE ${WORDS[i]}) Tj ET`)));
  }
  return doc.save();
}

/** A PDF of one page per entry of `pages`: { size, content, ...entries for the page }. */
async function pagesOf(pages, build) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  for (const { size = [300, 300], content, ...entries } of pages) {
    const page = doc.addPage(size);
    if (content !== undefined) page.node.set(N('Contents'), ctx.register(ctx.flateStream(content)));
    for (const [key, value] of Object.entries(entries)) page.node.set(N(key), ctx.obj(value));
  }
  await build?.(doc);
  return doc.save();
}

async function locked(bytes, userPassword) {
  const doc = await PDFDocument.load(bytes);
  await doc.encrypt({ userPassword, ownerPassword: 'owner' });
  return doc.save({ useObjectStreams: false });
}

/** The first page of `doc` (pdf-lib), as its dictionary. */
const firstPage = (doc) => doc.context.lookup(doc.catalog.Pages().get(N('Kids')).get(0));

/** A stream of `bytes` exactly as given, with `entries` (its Filter, DecodeParms). */
const rawStream = (ctx, bytes, entries = {}) => ctx.register(PDFRawStream.of(ctx.obj(entries), bytes));

/** A Square comment at `rect`, drawn by its appearance: a block of `colour` ('r g b') filling it. */
function square(ctx, rect, colour) {
  const [x0, y0, x1, y1] = rect;
  const look = ctx.register(ctx.flateStream(`${colour} rg 0 0 ${x1 - x0} ${y1 - y0} re f`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, x1 - x0, y1 - y0] }));
  return ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: rect, F: 4, AP: { N: look } }));
}

/** `lines` comment lines, the same on every run: they make content long and draw nothing. */
function filler(lines) {
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let s = '';
  for (let i = 0; i < lines; i++) s += `%${Math.floor(next() * 1e12).toString(16)}${Math.floor(next() * 1e12).toString(16)}\n`;
  return s;
}
const deflate = (text) => new Uint8Array(deflateSync(Buffer.from(text, 'latin1')));
const RED_LEFT = '1 0 0 rg 0 0 150 300 re f\n';
const BLUE_RIGHT = '0 0 1 rg 150 0 150 300 re f\n';

/**
 * Content for a 300 × 300 page, flate-encoded and cut short at 60 %: it paints the left half red,
 * then has a long run of comment lines, and would paint the right half blue at its end, which is
 * cut off. The app's PDFBox reads what is left: red, no blue.
 */
function cutShort() {
  const z = deflate(RED_LEFT + filler(400) + BLUE_RIGHT);
  return z.subarray(0, Math.floor(z.length * 0.6));
}

/**
 * Deflate data (zlib header and all) that holds `text` in a stored block and then a block of the
 * kind deflate keeps reserved, which no inflater reads: damage after `text.length` bytes. The blue
 * after it can't be reached.
 */
function damagedAfter(text) {
  const data = Buffer.from(text, 'latin1');
  const n = data.length;
  return new Uint8Array([0x78, 0x01, 0x00, n & 0xff, n >> 8, ~n & 0xff, (~n >> 8) & 0xff, ...data, 0x07, 0xff, 0xff, ...Buffer.from(BLUE_RIGHT, 'latin1')]);
}

/** `text` coded with the PNG predictor "Up" in rows of `columns` bytes, each row after its type (2). */
function pngUp(text, columns) {
  const bytes = Buffer.from(text, 'latin1');
  const out = [];
  let above = new Uint8Array(columns);
  for (let at = 0; at < bytes.length; at += columns) {
    const row = new Uint8Array(columns);
    row.set(bytes.subarray(at, at + columns));
    out.push(2, ...row.map((b, i) => (b - above[i]) & 0xff));
    above = row;
  }
  return new Uint8Array(out);
}

// Reading results back (Node, pdf-lib)
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const numbers = (doc, value) => {
  const array = doc.context.lookup(value);
  return array instanceof PDFArray ? array.asArray().map((v) => doc.context.lookup(v).asNumber()) : undefined;
};
const kids = (doc) => doc.context.lookup(doc.catalog.get(N('Pages'))).get(N('Kids')).asArray();
const pageAt = (doc, i) => doc.context.lookup(kids(doc)[i]);
/** A stream's bytes, inflated when it is flate-encoded. */
const streamBytes = (stream) => {
  const filter = stream.dict.get(N('Filter'));
  return filter === N('FlateDecode') ? inflateSync(stream.contents) : Buffer.from(stream.contents);
};
const contentOf = (doc, page) => {
  const value = doc.context.lookup(page.get(N('Contents')));
  const streams = value instanceof PDFArray ? value.asArray().map((v) => doc.context.lookup(v)) : [value];
  return streams.map((s) => streamBytes(s).toString('latin1')).join('\n');
};
const xobjectsOf = (doc, resources) => {
  const res = doc.context.lookup(resources);
  const list = res && doc.context.lookup(res.get(N('XObject')));
  return list instanceof PDFDict ? list.entries().map(([name, ref]) => [name.decodeText(), ref, doc.context.lookup(ref)]) : [];
};
const text = (doc, value) => doc.context.lookup(value)?.decodeText?.();

// =================================================================================================
// The engine, in the browser
// =================================================================================================

// In the page: pdf.js draws the PDFs made; their text and the colours that show are read back.
const pageHelpers = `
window.__lay = {
  async lib() {
    return import(new URL('app/js/lib/pdfjs.js', document.baseURI.replace(/app\\/fonts\\/.*$/, '')).href);
  },
  colour(d, i, kind) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (kind === 'red') return r > 200 && g < 60 && b < 60;
    if (kind === 'green') return g > 200 && r < 60 && b < 60;
    return b > 200 && r < 60 && g < 60;
  },
  /** Each page drawn at scale: its size, its text sorted as read (down, then across), and where red, green and blue show. */
  async summary(bytes, scale = 1) {
    const { openPdfJs } = await this.lib();
    const pdf = await openPdfJs(bytes);
    const out = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const p = await pdf.getPage(n);
      const viewport = p.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await p.render({ canvas, viewport, background: '#ffffff' }).promise;
      const tc = await p.getTextContent();
      const items = tc.items.filter((t) => t.str.trim()).map((t) => ({ str: t.str, x: t.transform[4], y: t.transform[5] }));
      items.sort((a, b) => (Math.abs(a.y - b.y) > 1 ? b.y - a.y : a.x - b.x));
      const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      const colours = {};
      for (const kind of ['red', 'green', 'blue']) {
        let count = 0, box = null;
        for (let i = 0; i < d.length; i += 4) {
          if (!this.colour(d, i, kind)) continue;
          count++;
          const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
          if (!box) box = [x, y, x + 1, y + 1];
          else { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x + 1); box[3] = Math.max(box[3], y + 1); }
        }
        colours[kind] = { count, box };
      }
      out.push({ width: canvas.width, height: canvas.height, text: items.map((t) => t.str).join(' '), ...colours, png: canvas.toDataURL('image/png').split(',')[1] });
      p.cleanup();
    }
    await pdf.loadingTask.destroy();
    return out;
  },
  /** The darkest colour in each of boxes ({ x, y, w, h }, pixels from the top-left) of page n drawn at scale. */
  async darkest(bytes, n, scale, boxes) {
    const { openPdfJs } = await this.lib();
    const pdf = await openPdfJs(bytes);
    const p = await pdf.getPage(n);
    const viewport = p.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await p.render({ canvas, viewport, background: '#ffffff' }).promise;
    const c = canvas.getContext('2d');
    const out = boxes.map(({ x, y, w, h }) => {
      const d = c.getImageData(x, y, w, h).data;
      let best = null;
      for (let i = 0; i < d.length; i += 4) {
        if (!best || d[i] + d[i + 1] + d[i + 2] < best[0] + best[1] + best[2]) best = [d[i], d[i + 1], d[i + 2]];
      }
      return best;
    });
    p.cleanup();
    await pdf.loadingTask.destroy();
    return out;
  },
};`;

const b64 = (bytes) => Buffer.from(bytes).toString('base64');

/**
 * Runs `fn` of engine/layout.js in the page on `input` with `options` and hooks; returns its result
 * (bytes as a Uint8Array, with the progress reported) or { error, user, key, args, wrong, message }
 * (`user`: a UserError, PageSelectionError among them).
 * `extra.abortNow` aborts before it starts, `extra.abortAt` once the progress reaches it.
 */
async function run(page, base, fn, input, options = {}, extra = {}) {
  const r = await page.evaluate(async ({ base, fn, input, options, extra }) => {
    const engine = await import(new URL('app/js/engine/layout.js', base).href);
    const { UserError } = await import(new URL('app/js/core/errors.js', base).href);
    const bytes = Uint8Array.from(atob(input.bytes), (c) => c.charCodeAt(0));
    const controller = new AbortController();
    const progress = [];
    if (extra.abortNow) controller.abort();
    try {
      const out = await engine[fn]({ ...input, bytes }, options, {
        signal: controller.signal,
        onProgress: (done, total) => {
          progress.push([done, total]);
          if (extra.abortAt !== undefined && done >= extra.abortAt) controller.abort();
        },
      });
      let s = '';
      for (let i = 0; i < out.bytes.length; i += 0x8000) s += String.fromCharCode(...out.bytes.subarray(i, i + 0x8000));
      return { ...out, bytes: btoa(s), progress };
    } catch (e) {
      return { error: e.name, user: e instanceof UserError, key: e.key, args: e.args, wrong: e.wrong, message: e.message, cause: String(e.cause ?? ''), progress };
    }
  }, { base, fn, input: { ...input, bytes: b64(input.bytes) }, options, extra });
  return r.bytes ? { ...r, bytes: new Uint8Array(Buffer.from(r.bytes, 'base64')) } : r;
}

async function summary(page, bytes, scale = 1, name) {
  const pages = await page.evaluate(async ({ bytes, scale }) => window.__lay.summary(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)), scale), { bytes: b64(bytes), scale });
  if (name) for (const [i, p] of pages.entries()) await saveOutput(`layout-${name}-${i + 1}.png`, Buffer.from(p.png, 'base64'));
  return pages;
}

const ok = (out, what) => assert(!out.error, `${what}: made (${out.error} ${out.key ?? ''} ${out.message ?? ''} ${out.cause ?? ''})`);
const failsWith = (out, key, what) => assert(out.user && out.key === key, `${what}: ${key}, not ${JSON.stringify(out)}`);

/** The main cases, in any browser: Crop of a turned page, and the sheets of turned and cropped pages. */
async function mainCases(page, url, browser) {
  {
    const out = await run(page, url, 'cropPages', { name: 'turned.pdf', bytes: await turnedTwice() }, { share: G.cropShare(0, 0, 0.5, 0.5) });
    ok(out, `${browser}: turned page cropped`);
    eq(out.name, 'turned_layout.pdf', `${browser}: name`);
    eq(out.pageCount, 2, `${browser}: two pages still`);
    const doc = await load(out.bytes);
    const [first, second] = kids(doc);
    assert(first instanceof PDFRef && first === second, `${browser}: still one page listed twice`);
    const dict = doc.context.lookup(first);
    eq(dict.get(N('Rotate')).asNumber(), 90, `${browser}: still turned`);
    same(numbers(doc, dict.get(N('MediaBox'))), [0, 0, 600, 800], `${browser}: media box as it was`);
    same(numbers(doc, dict.get(N('CropBox'))).map((v) => Math.round(v * 10) / 10), [100, 100, 300, 400], `${browser}: cropped once, where it shows`);
    const [shown] = await summary(page, out.bytes, 1, `turned-${browser}`);
    // A quarter of what showed: 300 wide, 200 high.
    assert(shown.width === 300 && shown.height === 200, `${browser}: ${shown.width} × ${shown.height}`);
    assert(shown.red.count > 300 * 200 * 0.97, `${browser}: mostly red (${shown.red.count})`);
    eq(shown.blue.count, 0, `${browser}: no blue`);
  }
  {
    const out = await run(page, url, 'pagesPerSheet', { name: 'two.pdf', bytes: await turnedAndCropped() }, { perSheet: 2, paper: 'A4', border: false });
    ok(out, `${browser}: two pages on a sheet`);
    eq(out.pageCount, 1, `${browser}: one sheet`);
    const made = await load(out.bytes);
    assert(!/\bre\b/.test(contentOf(made, pageAt(made, 0))), `${browser}: no border asked for, none drawn`);
    const [sheet] = await summary(page, out.bytes, 1, `two-${browser}`);
    // A portrait A4 sheet: 595.3 × 841.9 points.
    assert(sheet.width >= 595 && sheet.width <= 596 && sheet.height >= 841 && sheet.height <= 842, `${browser}: ${sheet.width} × ${sheet.height}`);
    // Worked by hand: on a portrait A4 sheet, one page above the other (it draws them bigger than
    // side by side), each cell 559.3 × 398.4 points; the first page, 800 × 600 as shown, is scaled
    // by 0.664 to 531.3 × 398.4, 32.0 from the sheet's left and 18.0 from its top. Its red fifth
    // lies from (32, 18) to (138.3, 97.7).
    assert(sheet.red.box, `${browser}: red shows`);
    const [left, top, right, bottom] = sheet.red.box;
    near(left, 32, 2, `${browser}: red left`);
    near(top, 18, 2, `${browser}: red top`);
    near(right, 138, 2, `${browser}: red right`);
    near(bottom, 98, 2, `${browser}: red bottom`);
    eq(sheet.blue.count, 0, `${browser}: what the crop box hides doesn't show`);
    assert(sheet.green.box && sheet.green.box[1] > sheet.height / 2, `${browser}: the second page is in the lower cell`);
  }
}

await withPage(async (page, url) => {
  await page.goto(url + 'app/fonts/OFL.txt');
  await page.evaluate(pageHelpers);

  // --- PageLayoutDeviceTest: croppingSetsTheCropBoxOfTheChosenPagesAndKeepsTheRest ------------
  {
    const source = await chapters();
    await saveOutput('layout-chapters.pdf', source);
    for (const [what, options] of [['indexes', { pages: [1, 3, 1] }], ['typed', { pagesText: '2, 4,2' }]]) {
      // Page 2 named twice is cropped once, not again inside its new box.
      const out = await run(page, url, 'cropPages', { name: 'chapters.pdf', bytes: source }, { share: G.cropShare(0.1, 0.2, 0.9, 0.8), ...options, fileName: 'cropped' });
      ok(out, `${what}: cropped`);
      eq(out.name, 'cropped.pdf', `${what}: the name asked for`);
      eq(out.pageCount, 5, `${what}: five pages`);
      assert(!out.passwordRemoved, `${what}: it had no password`);
      const doc = await load(out.bytes);
      for (let i = 0; i < 5; i++) {
        const dict = pageAt(doc, i);
        const media = numbers(doc, dict.get(N('MediaBox')));
        near(media[2], A4[0], 0.01, `${what}: page ${i + 1} media width`);
        near(media[3], A4[1], 0.01, `${what}: page ${i + 1} media height`);
        if (i === 1 || i === 3) {
          // A share from the top is measured down the page, whose y runs up.
          const box = numbers(doc, dict.get(N('CropBox')));
          same(box.map((v) => Math.round(v * 10) / 10), [0.1 * A4[0], 0.2 * A4[1], 0.9 * A4[0], 0.8 * A4[1]].map((v) => Math.round(v * 10) / 10), `${what}: page ${i + 1} crop box`);
        } else {
          assert(!dict.has(N('CropBox')), `${what}: page ${i + 1} is untouched`);
        }
      }
      // Bookmarks, form fields and links stay.
      let bookmarks = 0;
      const outline = doc.context.lookup(doc.catalog.get(N('Outlines')));
      for (let item = doc.context.lookup(outline.get(N('First'))); item; item = doc.context.lookup(item.get(N('Next')))) bookmarks++;
      eq(bookmarks, 5, `${what}: five bookmarks`);
      const fields = doc.context.lookup(doc.context.lookup(doc.catalog.get(N('AcroForm'))).get(N('Fields'))).asArray();
      same(fields.map((r) => text(doc, doc.context.lookup(r).get(N('T')))), ['keep', 'secret'], `${what}: the form`);
      const links = doc.context.lookup(pageAt(doc, 0).get(N('Annots'))).asArray().filter((r) => doc.context.lookup(r).get(N('Subtype')) === N('Link'));
      eq(links.length, 2, `${what}: the links on page 1`);
      assert(doc.catalog.has(N('Dests')), `${what}: the named destination`);
      // The text stays, also where the box hides it: every page's content is as it was (pdf.js
      // leaves text outside the crop box out of what it reads, so it is looked for in the content).
      const before = await load(source);
      for (let i = 0; i < 5; i++) {
        const content = contentOf(doc, pageAt(doc, i));
        eq(content, contentOf(before, pageAt(before, i)), `${what}: page ${i + 1} content as it was`);
        assert(content.includes(Buffer.from(`PAGE ${WORDS[i]}`, 'latin1').toString('hex').toUpperCase()), `${what}: page ${i + 1} still says PAGE ${WORDS[i]}`);
      }
      const shown = await summary(page, out.bytes, 1, what === 'indexes' ? 'cropped' : undefined);
      [0, 2, 4].forEach((i) => assert(shown[i].text.includes(`PAGE ${WORDS[i]}`), `${what}: page ${i + 1} text: ${shown[i].text}`));
      // The pages cropped show their box: 80% across, 60% down.
      assert(shown[1].width === Math.ceil(0.8 * A4[0] - 1e-3) && shown[1].height === Math.ceil(0.6 * A4[1] - 1e-3), `${what}: page 2 shows ${shown[1].width} × ${shown[1].height}`);
      assert(shown[0].width === 596 && shown[0].height === 842, `${what}: page 1 shows whole`);
      console.log(`ok crop: chosen pages (${what}), the rest kept`);
    }
  }

  // --- The main cases (aTurnedPageAlreadyCroppedIsCroppedWhereItShows, turnedAndCroppedPagesLandUpright...) ---
  await mainCases(page, url, 'chromium');
  console.log('ok crop of a turned page listed twice; turned and cropped pages land upright');

  // --- Crop: every turn, with a crop box not at 0,0 (CropBoxTest's boxes, in a PDF) --------------
  {
    const turns = [0, 90, 180, 270];
    const source = await pagesOf(turns.map((turn) => ({ size: [500, 800], CropBox: [50, 100, 450, 700], Rotate: turn, content: '0 0 1 rg 0 0 500 800 re f' })));
    const out = await run(page, url, 'cropPages', { name: 'turns.pdf', bytes: source }, { share: G.cropShare(0.1, 0.2, 0.7, 0.9) });
    ok(out, 'every turn cropped');
    const doc = await load(out.bytes);
    const expected = [[90, 160, 330, 580], [130, 160, 410, 520], [170, 220, 410, 640], [90, 280, 370, 640]];
    turns.forEach((turn, i) => {
      const box = numbers(doc, pageAt(doc, i).get(N('CropBox')));
      assert(box.every((v, k) => Math.abs(v - expected[i][k]) < 1e-3), `turn ${turn}: ${box}`);
      eq(pageAt(doc, i).get(N('Rotate')).asNumber(), turn, `turn ${turn} kept`);
    });
    // As the screen sizes them: the share of each, as shown.
    const sizes = await page.evaluate(async ({ base, bytes }) => {
      const { shownPageSizes } = await import(new URL('app/js/engine/layout.js', base).href);
      return shownPageSizes({ bytes: Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)) });
    }, { base: url, bytes: b64(out.bytes) });
    same(sizes.map(([w, h]) => [Math.round(w), Math.round(h)]), [[240, 420], [360, 280], [240, 420], [360, 280]], 'every page shows 60% by 70% of what it showed');
    console.log('ok crop: every turn');
  }

  // --- Crop: a crop box and turn inherited from the page tree; a box too small to show -----------
  {
    const source = await pagesOf([{ size: [600, 800], content: '1 0 0 rg 0 0 600 800 re f' }, { size: [600, 800], content: '0 1 0 rg 0 0 600 800 re f' }], (doc) => {
      const root = doc.catalog.Pages();
      root.set(N('CropBox'), doc.context.obj([50, 50, 550, 750]));
      root.set(N('Rotate'), PDFNumber.of(90));
      root.set(N('MediaBox'), doc.context.obj([0, 0, 600, 800]));
      for (const ref of root.get(N('Kids')).asArray()) doc.context.lookup(ref).delete(N('MediaBox'));
    });
    const out = await run(page, url, 'cropPages', { name: 'inherited.pdf', bytes: source }, { share: G.cropShare(0, 0, 0.5, 0.5), pagesText: '1' });
    ok(out, 'inherited boxes cropped');
    const doc = await load(out.bytes);
    // 500 × 700 turned a quarter shows 700 × 500; its top-left quarter lies at x 50 to 300, y 50 to 400.
    same(numbers(doc, pageAt(doc, 0).get(N('CropBox'))), [50, 50, 300, 400], 'page 1: its own crop box, of what it showed');
    assert(!pageAt(doc, 0).has(N('Rotate')) && !pageAt(doc, 0).has(N('MediaBox')), 'page 1 still inherits its turn and size');
    assert(!pageAt(doc, 1).has(N('CropBox')), 'page 2 still inherits its crop box');

    const small = await pagesOf([{ size: [40, 50], Rotate: 90, content: '0 0 1 rg 0 0 40 50 re f' }, { size: [400, 500], content: '0 0 1 rg 0 0 400 500 re f' }]);
    const thin = await run(page, url, 'cropPages', { name: 'small.pdf', bytes: small }, { share: G.cropShare(0, 0, 0.05, 1) });
    ok(thin, 'a thin box');
    const t = await load(thin.bytes);
    assert(!pageAt(t, 0).has(N('CropBox')), 'a box of 2.5 points leaves the page as it is');
    same(numbers(t, pageAt(t, 1).get(N('CropBox'))).map((v) => Math.round(v * 100) / 100), [0, 0, 20, 500], 'a larger page is cropped all the same');
    console.log('ok crop: inherited boxes, a box too small');
  }

  // --- Crop: what can't be used ----------------------------------------------------------------
  {
    const source = await chapters();
    const input = { name: 'chapters.pdf', bytes: source };
    const share = G.cropShare(0.1, 0.1, 0.9, 0.9);
    failsWith(await run(page, url, 'cropPages', input, { share, pagesText: 'two' }), 'pdf_pages_format', 'letters');
    failsWith(await run(page, url, 'cropPages', input, { share, pagesText: '' }), 'pdf_pages_format', 'nothing typed');
    const range = await run(page, url, 'cropPages', input, { share, pagesText: '2,9' });
    failsWith(range, 'pdf_pages_range', 'a page past the end');
    same(range.args, [5], 'the page count is said');
    failsWith(await run(page, url, 'cropPages', input, { share, pagesText: '4-2' }), 'pdf_pages_reversed', 'a range backwards');
    // Mistakes of the caller's: "Couldn't process this PDF", as the app's checks say it.
    failsWith(await run(page, url, 'cropPages', input, { share, pages: [7] }), 'pdf_process_failed', 'a page index past the end');
    failsWith(await run(page, url, 'cropPages', input, { share, pages: [] }), 'pdf_process_failed', 'no pages');
    failsWith(await run(page, url, 'cropPages', input, { share: { left: 0, top: 0, right: 'all' } }), 'pdf_process_failed', 'no box');
    failsWith(await run(page, url, 'cropPages', input, {}), 'pdf_process_failed', 'no options');
    failsWith(await run(page, url, 'pagesPerSheet', input, { perSheet: 3 }), 'pdf_process_failed', '3 a sheet');
    failsWith(await run(page, url, 'pagesPerSheet', input, { perSheet: 4, paper: 'A5' }), 'pdf_process_failed', 'A5');
    // The whole page sets each page's crop box to what it shows already: nothing changes on screen.
    const whole = await run(page, url, 'cropPages', input, { share: G.WHOLE });
    ok(whole, 'the whole page');
    const w = await load(whole.bytes);
    same(numbers(w, pageAt(w, 0).get(N('CropBox'))).map((v) => Math.round(v * 100) / 100), [0, 0, A4[0], A4[1]], 'the whole page: its own box');
    console.log('ok crop: pages and boxes that can\'t be used');
  }

  // --- Names ----------------------------------------------------------------------------------------
  {
    const bytes = await turnedAndCropped();
    eq((await run(page, url, 'cropPages', { name: 'Report.pdf', bytes }, { share: G.cropShare(0.1, 0.1, 0.9, 0.9) })).name, 'Report_layout.pdf', 'Crop names it after the PDF');
    eq((await run(page, url, 'pagesPerSheet', { name: 'Report.pdf', bytes }, { perSheet: 2 })).name, 'Report_layout.pdf', 'so does Pages per sheet');
    eq((await run(page, url, 'pagesPerSheet', { name: 'Report.pdf', bytes }, { perSheet: 2, fileName: 'Hand: out.pdf ' })).name, 'Hand_ out.pdf', 'a name typed, made safe');
    eq((await run(page, url, 'cropPages', { name: 'Report.pdf', bytes }, { share: G.cropShare(0.1, 0.1, 0.9, 0.9), fileName: ' . ' })).name, 'Page_layout.pdf', 'nothing left of the name typed');
    console.log('ok names');
  }

  // --- PageLayoutDeviceTest: sheetsHoldThePagesInReadingOrderAsText (a password, a border) ---------
  {
    const source = await locked(await chapters(), 'user');
    const input = { name: 'locked.pdf', bytes: source };
    const none = await run(page, url, 'pagesPerSheet', input, { perSheet: 4 });
    assert(none.error === 'PasswordError' && !none.wrong, `a password is needed: ${JSON.stringify(none)}`);
    const wrong = await run(page, url, 'pagesPerSheet', { ...input, password: 'guess' }, { perSheet: 4 });
    assert(wrong.error === 'PasswordError' && wrong.wrong, `a wrong password is said: ${JSON.stringify(wrong)}`);
    const wrongCrop = await run(page, url, 'cropPages', { ...input, password: 'guess' }, { share: G.cropShare(0.1, 0.1, 0.9, 0.9) });
    assert(wrongCrop.error === 'PasswordError' && wrongCrop.wrong, 'Crop says so too');
    const out = await run(page, url, 'pagesPerSheet', { ...input, password: 'user' }, { perSheet: 4, paper: 'A4', border: true });
    ok(out, 'sheets of a locked PDF');
    await saveOutput('layout-sheets.pdf', out.bytes);
    eq(out.pageCount, 2, 'two sheets');
    assert(out.passwordRemoved === true, 'the screen is told the password is gone');
    const doc = await load(out.bytes);
    assert(!doc.context.trailerInfo.Encrypt, 'opens without a password');
    const counts = [];
    for (let i = 0; i < 2; i++) {
      const sheet = pageAt(doc, i);
      same(numbers(doc, sheet.get(N('MediaBox'))).map((v) => Math.round(v * 100) / 100), [0, 0, 595.28, 841.89], `sheet ${i + 1} is A4`);
      assert(!sheet.has(N('Rotate')) && !sheet.has(N('Annots')), `sheet ${i + 1}: not turned, no links or comments`);
      const forms = xobjectsOf(doc, sheet.get(N('Resources')));
      assert(forms.every(([, , x]) => x.dict.get(N('Subtype')) === N('Form')), `sheet ${i + 1}: forms only, no pictures`);
      counts.push(forms.length);
    }
    same(counts, [4, 1], 'four pages, then one');
    // Each page drawn with the matrix that places it in its slot, then its border as the app draws
    // it (PdfPageLayout: q, SheetLayout's BORDER_WIDTH 0.5 and BORDER_GRAY 0.5, the slot as a
    // rectangle, stroked, Q). The pages show A4 (as 32-bit floats), all five counted in the grid.
    const shownSize = [f(A4[0]), f(A4[1])];
    const grid = G.grid(4, 'A4', Array(5).fill(shownSize));
    const frame = new G.PageFrame(0, 0, ...shownSize, 0);
    const numbersNear = (text, op, expected, what) => {
      const parts = text.split(' ');
      eq(parts.pop(), op, `${what}: ${text}`);
      assert(parts.length === expected.length && parts.every((v, k) => Math.abs(Number(v) - expected[k]) <= 1e-3), `${what}: ${text} vs ${expected}`);
    };
    for (const [s, count] of [[0, 4], [1, 1]]) {
      const lines = contentOf(doc, pageAt(doc, s)).trim().split('\n');
      eq(lines.length, count * 10, `sheet ${s + 1}: each page and its border: ${lines.join(' | ')}`);
      for (let i = 0; i < count; i++) {
        const what = `sheet ${s + 1}, page ${i + 1}`;
        const [q1, cm, draw, Q1, q2, width, gray, rect, stroke, Q2] = lines.slice(i * 10, i * 10 + 10);
        const slot = G.slot(grid, i, ...shownSize);
        same([q1, draw, Q1, q2, width, gray, stroke, Q2], ['q', `/Form${i + 1} Do`, 'Q', 'q', '0.5 w', '0.5 G', 'S', 'Q'], what);
        numbersNear(cm, 'cm', G.sheetMatrix(frame, slot), `${what}: placed`);
        numbersNear(rect, 're', [slot.x, slot.y, slot.width, slot.height], `${what}: its border`);
      }
    }
    // As it shows: a mid-gray line along each side of each page's slot, and none just outside it.
    {
      const scale = 4;
      const height = shownSize[1];
      const boxes = [];
      for (let i = 0; i < 4; i++) {
        const s = G.slot(grid, i, ...shownSize);
        const middleX = Math.round((s.x + s.width / 2) * scale);
        const middleY = Math.round((height - s.y - s.height / 2) * scale);
        for (const x of [s.x, s.x + s.width]) boxes.push({ x: Math.round(x * scale) - 4, y: middleY, w: 9, h: 1 }, { x: Math.round(x * scale) + (x === s.x ? -14 : 6), y: middleY, w: 8, h: 1, outside: true });
        for (const y of [s.y, s.y + s.height]) boxes.push({ x: middleX, y: Math.round((height - y) * scale) - 4, w: 1, h: 9 }, { x: middleX, y: Math.round((height - y) * scale) + (y === s.y ? 6 : -14), w: 1, h: 8, outside: true });
      }
      const found = await page.evaluate(async ({ bytes, scale, boxes }) => window.__lay.darkest(Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)), 1, scale, boxes), { bytes: b64(out.bytes), scale, boxes });
      boxes.forEach((box, k) => {
        const [r, g, b] = found[k];
        if (box.outside) assert(Math.min(r, g, b) > 240, `nothing just outside a page's border at ${JSON.stringify(box)}: ${found[k]}`);
        else assert(Math.max(r, g, b) - Math.min(r, g, b) <= 8 && r >= 100 && r <= 160, `a mid-gray border at ${JSON.stringify(box)}: ${found[k]}`);
      });
    }
    for (const key of ['AcroForm', 'Outlines', 'Dests', 'Names']) assert(!doc.catalog.has(N(key)), `no ${key}`);
    const shown = await summary(page, out.bytes, 1, 'sheets');
    // Across, then down. The fields' values lie between the pages' headings.
    const at = WORDS.slice(0, 4).map((w) => shown[0].text.indexOf(`PAGE ${w}`));
    assert(at.every((i) => i >= 0) && at.every((v, i) => i === 0 || v > at[i - 1]), `in reading order: ${shown[0].text}`);
    assert(shown[0].text.includes('KEEP VALUE') && shown[0].text.includes('SECRET VALUE'), `the filled-in fields are drawn: ${shown[0].text}`);
    assert(!shown[0].text.includes('PAGE FIVE'), 'page five is on the next sheet');
    eq(shown[1].text.trim(), 'PAGE FIVE', 'the second sheet');
    console.log('ok sheets: reading order, text, fields drawn, border, password');
  }

  // --- Passwords made by another app (AES-256 and RC4), and a PDF only an owner password restricts ---
  {
    for (const name of ['flatten-locked.pdf', 'flatten-locked-rc4.pdf']) {
      const bytes = new Uint8Array(await fixture(name));
      const none = await run(page, url, 'cropPages', { name, bytes }, { share: G.cropShare(0.1, 0.1, 0.9, 0.9) });
      assert(none.error === 'PasswordError' && !none.wrong, `${name}: a password is needed`);
      const crop = await run(page, url, 'cropPages', { name, bytes, password: 'secret' }, { share: G.cropShare(0.1, 0.1, 0.9, 0.9) });
      ok(crop, `${name}: cropped`);
      assert(crop.passwordRemoved && !(await load(crop.bytes)).context.trailerInfo.Encrypt, `${name}: no password left`);
      const out = await run(page, url, 'pagesPerSheet', { name, bytes, password: 'secret' }, { perSheet: 2 });
      ok(out, `${name}: sheets`);
      const [sheet] = await summary(page, out.bytes);
      assert(sheet.text.includes('Jane Doe') && sheet.text.includes('Lisbon'), `${name}: its fields drawn on the sheet: ${sheet.text}`);
    }
    const ownerOnly = await locked(await turnedAndCropped(), '');
    const out = await run(page, url, 'pagesPerSheet', { name: 'restricted.pdf', bytes: ownerOnly }, { perSheet: 2 });
    ok(out, 'only restricted: opens without asking');
    assert(!out.passwordRemoved, 'no password to say is gone');
    console.log('ok passwords');
  }

  // --- PageLayoutDeviceTest: pagesOnASheetListOnlyTheirOwnPictures --------------------------------
  {
    const out = await run(page, url, 'pagesPerSheet', { name: 'shared.pdf', bytes: await sharedResources() }, { perSheet: 4, paper: 'A4' });
    ok(out, 'shared resources');
    const doc = await load(out.bytes);
    eq(doc.getPageCount(), 1, 'one sheet');
    const forms = xobjectsOf(doc, pageAt(doc, 0).get(N('Resources')));
    eq(forms.length, 3, 'three pages on it');
    const pictures = forms.map(([, , form]) => {
      const own = xobjectsOf(doc, form.dict.get(N('Resources')));
      eq(own.length, 1, 'one picture in each page\'s list');
      return streamBytes(own[0][2]).toString('latin1');
    });
    same([...new Set(pictures)].sort(), IMAGE_MARKERS.map((m) => m + m).sort(), 'each its own picture');
    const shown = await summary(page, out.bytes);
    WORDS.slice(0, 3).forEach((w) => assert(shown[0].text.includes(`PAGE ${w}`), `PAGE ${w} on the sheet`));
    console.log('ok sheets: each page lists only its own pictures');
  }

  // --- Which way the sheets go, and the paper --------------------------------------------------------
  {
    const sheetSize = async (pages, options) => {
      const out = await run(page, url, 'pagesPerSheet', { name: 'p.pdf', bytes: await pagesOf(pages) }, options);
      ok(out, JSON.stringify(options));
      const doc = await load(out.bytes);
      return { count: out.pageCount, size: numbers(doc, pageAt(doc, 0).get(N('MediaBox'))).slice(2).map((v) => Math.round(v * 100) / 100) };
    };
    const a4 = { size: A4, content: '0 0 1 rg 0 0 595 842 re f' };
    same(await sheetSize(Array(5).fill(a4), { perSheet: 2 }), { count: 3, size: [841.89, 595.28] }, '5 A4 pages, 2 a sheet: landscape, 3 sheets');
    same(await sheetSize(Array(5).fill(a4), { perSheet: 4 }), { count: 2, size: [595.28, 841.89] }, '5 A4 pages, 4 a sheet: portrait');
    same(await sheetSize(Array(6).fill({ size: [960, 540] }), { perSheet: 6, paper: 'A4' }), { count: 1, size: [841.89, 595.28] }, '6 slides: landscape');
    same(await sheetSize([{ size: [612, 792] }, a4], { perSheet: 2 }), { count: 1, size: [792, 612] }, 'a US Letter first page: Letter');
    same(await sheetSize([{ size: [612, 792] }, a4], { perSheet: 2, paper: 'A4' }), { count: 1, size: [841.89, 595.28] }, 'A4 chosen');
    same(await sheetSize([a4], { perSheet: 9, paper: 'LETTER' }), { count: 1, size: [612, 792] }, 'Letter chosen');
    // A square page and one 800 × 400 turned to show 400 × 800: side by side they come out bigger
    // (one above the other, were the turn not counted).
    same(await sheetSize([{ size: [400, 400], Rotate: 90 }, { size: [800, 400], Rotate: 270 }], { perSheet: 2 }), { count: 1, size: [841.89, 595.28] }, 'turned pages count as they show');
    console.log('ok sheets: orientation and paper');
  }

  // --- What comes along and what doesn't: details, language, layers, transparency, version ---------
  {
    const source = await pagesOf([
      {
        size: [300, 300],
        content: '/OC /L1 BDC 1 0 0 rg 20 20 100 100 re f EMC /OC /L2 BDC 0 0 1 rg 150 150 100 100 re f EMC',
        Group: { Type: 'Group', S: 'Transparency', CS: 'DeviceRGB' },
      },
    ], (doc) => {
      const ctx = doc.context;
      const on = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Shown') }));
      const off = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Hidden') }));
      doc.catalog.set(N('OCProperties'), ctx.obj({ OCGs: [on, off], D: { ON: [on], OFF: [off], Order: [on, off] } }));
      const pageNode = ctx.lookup(doc.catalog.Pages().get(N('Kids')).get(0));
      pageNode.set(N('Resources'), ctx.obj({ Properties: { L1: on, L2: off } }));
      doc.setTitle('Annual report');
      doc.setAuthor('Jane Doe');
      doc.catalog.set(N('Lang'), PDFString.of('en-GB'));
      doc.catalog.set(N('PageLabels'), ctx.obj({ Nums: [0, { S: 'r' }] }));
      doc.catalog.set(N('ViewerPreferences'), ctx.obj({ DisplayDocTitle: true }));
    });
    // Saved as PDF 2.0: the header written over, same length.
    const v2 = Buffer.from(Buffer.from(source).toString('latin1').replace('%PDF-1.7', '%PDF-2.0'), 'latin1');
    const out = await run(page, url, 'pagesPerSheet', { name: 'layers.pdf', bytes: new Uint8Array(v2) }, { perSheet: 2 });
    ok(out, 'layers and details');
    const doc = await load(out.bytes);
    const info = doc.context.lookup(doc.context.trailerInfo.Info);
    eq(text(doc, info.get(N('Title'))), 'Annual report', 'the title comes along');
    eq(text(doc, info.get(N('Author'))), 'Jane Doe', 'the author too');
    eq(text(doc, info.get(N('Producer'))), 'Usugami', 'made by Usugami');
    eq(text(doc, doc.catalog.get(N('Lang'))), 'en-GB', 'the language');
    eq(doc.catalog.get(N('Version')), N('2.0'), 'a PDF 2.0 stays one');
    assert(!doc.catalog.has(N('PageLabels')) && !doc.catalog.has(N('ViewerPreferences')), 'page labels and the rest stay behind');
    const layers = doc.context.lookup(doc.catalog.get(N('OCProperties')));
    const ocgs = doc.context.lookup(layers.get(N('OCGs'))).asArray();
    eq(ocgs.length, 2, 'the layers');
    const [[, , form]] = xobjectsOf(doc, pageAt(doc, 0).get(N('Resources')));
    const props = doc.context.lookup(doc.context.lookup(form.dict.get(N('Resources'))).get(N('Properties')));
    assert(props.get(N('L1')) === ocgs[0] && props.get(N('L2')) === ocgs[1], 'the page names the same layers as the document');
    eq(doc.context.lookup(form.dict.get(N('Group'))).get(N('S')), N('Transparency'), 'its transparency group');
    const [sheet] = await summary(page, out.bytes, 1, 'layers');
    assert(sheet.red.count > 100, 'the layer shown shows');
    eq(sheet.blue.count, 0, 'the hidden layer stays hidden');
    console.log('ok sheets: details, language, layers, group, version');
  }

  // --- Comments and fields drawn as they look; hidden ones not; a field drawn from its value --------
  {
    const source = await pagesOf([{ size: A4, content: '' }], (doc) => {
      const ctx = doc.context;
      const pageNode = ctx.lookup(doc.catalog.Pages().get(N('Kids')).get(0));
      const look = (colour) => ctx.register(ctx.flateStream(`${colour} rg 0 0 200 200 re f`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200] }));
      const helv = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
      const field = ctx.register(ctx.obj({
        Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('later'), V: PDFString.of('REDRAWN TEXT'), Rect: [72, 600, 322, 624], F: 4, DA: PDFString.of('/Helv 12 Tf 0 g'),
      }));
      pageNode.set(N('Annots'), ctx.obj([
        ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [100, 100, 300, 300], F: 4, AP: { N: look('1 0 0') } })),
        ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [350, 100, 550, 300], F: 2, AP: { N: look('0 0 1') } })),
        field,
      ]));
      doc.catalog.set(N('AcroForm'), ctx.register(ctx.obj({ Fields: [field], DR: { Font: { Helv: helv } }, DA: PDFString.of('/Helv 12 Tf 0 g'), NeedAppearances: true })));
    });
    const out = await run(page, url, 'pagesPerSheet', { name: 'comments.pdf', bytes: source }, { perSheet: 2 });
    ok(out, 'comments');
    const doc = await load(out.bytes);
    assert(!doc.catalog.has(N('AcroForm')) && !pageAt(doc, 0).has(N('Annots')), 'no form, no comments on the sheet');
    const [sheet] = await summary(page, out.bytes, 1, 'comments');
    assert(sheet.red.count > 1000, `the comment is drawn (${sheet.red.count})`);
    eq(sheet.blue.count, 0, 'the hidden comment is not');
    assert(sheet.text.includes('REDRAWN TEXT'), `the field is drawn from its value: ${sheet.text}`);
    console.log('ok sheets: comments and fields drawn');
  }

  // --- A page listed twice; pages with no size or no content; content in several streams ------------
  {
    const twice = await run(page, url, 'pagesPerSheet', { name: 'twice.pdf', bytes: await turnedTwice() }, { perSheet: 2 });
    ok(twice, 'a page listed twice');
    const t = await load(twice.bytes);
    eq(xobjectsOf(t, pageAt(t, 0).get(N('Resources'))).length, 1, 'drawn from one form');
    eq((contentOf(t, pageAt(t, 0)).match(/\/Form1 Do/g) ?? []).length, 2, 'twice');

    const source = await pagesOf([
      { size: [300, 300], content: '1 0 0 rg 0 0 300 300 re f' },
      { size: [300, 300], MediaBox: [0, 0, 0, 0], content: '0 0 1 rg 0 0 300 300 re f' },
      { size: [300, 300] },
      { size: [300, 300], content: '0 1 0 rg 0 0 300 300 re f' },
    ]);
    const out = await run(page, url, 'pagesPerSheet', { name: 'gaps.pdf', bytes: source }, { perSheet: 4, paper: 'A4' });
    ok(out, 'pages with no size or no content');
    const doc = await load(out.bytes);
    eq(xobjectsOf(doc, pageAt(doc, 0).get(N('Resources'))).length, 3, 'the page with no size leaves its cell empty');
    const [sheet] = await summary(page, out.bytes, 1, 'gaps');
    eq(sheet.blue.count, 0, 'nothing of the page with no size');
    assert(sheet.red.box && sheet.red.box[0] < sheet.width / 2 && sheet.red.box[3] < sheet.height / 2, 'page 1 top left');
    assert(sheet.green.box && sheet.green.box[0] > sheet.width / 2 && sheet.green.box[1] > sheet.height / 2, 'page 4 keeps its own cell, bottom right');

    const split = await pagesOf([{ size: [300, 300] }], (doc) => {
      const ctx = doc.context;
      const pageNode = ctx.lookup(doc.catalog.Pages().get(N('Kids')).get(0));
      pageNode.set(N('Contents'), ctx.obj([ctx.register(ctx.flateStream('1 0 0 rg 50 50')), ctx.register(ctx.stream('200 200 re f'))]));
    });
    const joined = await run(page, url, 'pagesPerSheet', { name: 'split.pdf', bytes: split }, { perSheet: 2 });
    ok(joined, 'content in two streams');
    const [s] = await summary(page, joined.bytes);
    assert(s.red.count > 1000, `read as one (${s.red.count})`);

    // Content that can't be read: in one stream it is copied as it is; split across streams, the
    // streams have to be read to be joined, and the PDF can't be made.
    // A zlib header, then a block of the kind deflate keeps reserved: no inflater reads it.
    const garbage = new Uint8Array([0x78, 0x9c, 0x07, 0xff, 0xff, 0xff, 0xff]);
    const unreadable = await pagesOf([{ size: [300, 300] }], (doc) => {
      const ctx = doc.context;
      ctx.lookup(doc.catalog.Pages().get(N('Kids')).get(0)).set(N('Contents'), ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'FlateDecode' }), garbage)));
    });
    ok(await run(page, url, 'pagesPerSheet', { name: 'bad.pdf', bytes: unreadable }, { perSheet: 2 }), 'one unreadable stream, copied as it is');
    const unreadableTwo = await pagesOf([{ size: [300, 300] }], (doc) => {
      const ctx = doc.context;
      ctx.lookup(doc.catalog.Pages().get(N('Kids')).get(0)).set(N('Contents'), ctx.obj([
        ctx.register(ctx.stream('0 0 1 rg')), ctx.register(PDFRawStream.of(ctx.obj({ Filter: 'FlateDecode' }), garbage)),
      ]));
    });
    failsWith(await run(page, url, 'pagesPerSheet', { name: 'bad.pdf', bytes: unreadableTwo }, { perSheet: 2 }), 'pdf_process_failed', 'two streams, one unreadable');
    console.log('ok sheets: a page twice, empty cells, content in several streams');
  }

  // --- Content cut short or damaged: what can be read of it is drawn, as the app draws it --------
  {
    /** The sheet made of one 300 × 300 page that `build(ctx, page)` gives its content; and the PDF read back. */
    const sheetOf = async (what, build) => {
      const source = await pagesOf([{ size: [300, 300] }], (doc) => build(doc.context, firstPage(doc)));
      const out = await run(page, url, 'pagesPerSheet', { name: 'cut.pdf', bytes: source }, { perSheet: 2 });
      ok(out, what);
      const [sheet] = await summary(page, out.bytes);
      return { sheet, doc: await load(out.bytes) };
    };
    const formText = (doc) => {
      const [[, , form]] = xobjectsOf(doc, pageAt(doc, 0).get(N('Resources')));
      let bytes;
      try {
        bytes = streamBytes(form);
      } catch (e) {
        assert(false, `the page's form is a stream that reads whole, not the one cut short (${e.message})`);
      }
      return bytes.toString('latin1');
    };

    // In one stream (pdf.js draws nothing of a stream cut short, so the stream can't be copied as
    // it is stored): what the app reads of it is written.
    {
      const { sheet, doc } = await sheetOf('one stream cut short', (ctx, p) => p.set(N('Contents'), rawStream(ctx, cutShort(), { Filter: 'FlateDecode' })));
      const content = formText(doc);
      assert(content.startsWith(RED_LEFT) && content.length > 1000 && !content.includes('0 0 1 rg'), `one stream cut short: what can be read of it (${content.length} bytes)`);
      assert(sheet.red.count > 1000 && sheet.blue.count === 0, `one stream cut short: drawn (${sheet.red.count} red, ${sheet.blue.count} blue)`);
    }
    // With a comment and no form: drawing the comment in puts the content in several streams.
    {
      const { sheet, doc } = await sheetOf('cut short, with a comment', (ctx, p) => {
        p.set(N('Contents'), rawStream(ctx, cutShort(), { Filter: 'FlateDecode' }));
        p.set(N('Annots'), ctx.obj([square(ctx, [175, 175, 275, 275], '0 1 0')]));
      });
      assert(!pageAt(doc, 0).has(N('Annots')), 'cut short, with a comment: no comment left on the sheet');
      assert(sheet.red.count > 1000 && sheet.green.count > 1000 && sheet.blue.count === 0, `cut short, with a comment: the page and its comment (${sheet.red.count} red, ${sheet.green.count} green, ${sheet.blue.count} blue)`);
    }
    {
      const { sheet } = await sheetOf('cut short, then another stream', (ctx, p) => p.set(N('Contents'), ctx.obj([rawStream(ctx, cutShort(), { Filter: 'FlateDecode' }), ctx.register(ctx.stream(' '))])));
      assert(sheet.red.count > 1000 && sheet.blue.count === 0, `cut short, then another stream: ${sheet.red.count} red, ${sheet.blue.count} blue`);
    }
    // A stream of nothing but its header: PDFBox reads nothing from it, and no error.
    {
      const { sheet } = await sheetOf('a stream that is only a header', (ctx, p) => p.set(N('Contents'), ctx.obj([
        ctx.register(ctx.stream('1 0 0 rg 0 0 300 300 re f')), rawStream(ctx, new Uint8Array([0x78, 0x9c]), { Filter: 'FlateDecode' }),
      ])));
      assert(sheet.red.count > 1000, `a stream that is only a header: the other drawn (${sheet.red.count})`);
    }
    // Damage after 3000 bytes: what comes before is kept. Within the first kilobyte (500 bytes),
    // PDFBox has written nothing yet and the app fails; so does this.
    {
      const text = (n) => (RED_LEFT + filler(200)).slice(0, n - 1) + '\n';
      const damaged = (n) => (ctx, p) => p.set(N('Contents'), ctx.obj([rawStream(ctx, damagedAfter(text(n)), { Filter: 'FlateDecode' }), ctx.register(ctx.stream(' '))]));
      const { sheet, doc } = await sheetOf('damage after 3000 bytes', damaged(3000));
      assert(formText(doc).startsWith(text(3000)), 'damage after 3000 bytes: the 3000 bytes kept');
      assert(sheet.red.count > 1000 && sheet.blue.count === 0, `damage after 3000 bytes: ${sheet.red.count} red, ${sheet.blue.count} blue`);
      const early = await pagesOf([{ size: [300, 300] }], (doc) => damaged(500)(doc.context, firstPage(doc)));
      failsWith(await run(page, url, 'pagesPerSheet', { name: 'early.pdf', bytes: early }, { perSheet: 2 }), 'pdf_process_failed', 'damage within the first kilobyte');
    }
    // A stream with a predictor (PNG "Up", rows of 8 bytes), which PDFBox undoes.
    {
      const { sheet } = await sheetOf('a predictor', (ctx, p) => p.set(N('Contents'), ctx.obj([
        ctx.register(ctx.stream('q')),
        rawStream(ctx, deflate(Buffer.from(pngUp(RED_LEFT, 8)).toString('latin1')), { Filter: 'FlateDecode', DecodeParms: { Predictor: 12, Columns: 8 } }),
        ctx.register(ctx.stream('Q')),
      ])));
      assert(sheet.red.count > 1000, `a predictor undone (${sheet.red.count})`);
    }
    // The pictures a page cut short draws, found in what can be read of it: only those go with it.
    {
      const source = await pagesOf([{ size: A4 }], (doc) => {
        const ctx = doc.context;
        const images = {};
        IMAGE_MARKERS.forEach((marker, i) => {
          images[`Im${i + 1}`] = ctx.register(ctx.stream(new TextEncoder().encode(marker + marker), {
            Type: 'XObject', Subtype: 'Image', Width: 16, Height: 2, BitsPerComponent: 8, ColorSpace: 'DeviceGray',
          }));
        });
        doc.catalog.Pages().set(N('Resources'), ctx.register(ctx.obj({ XObject: images })));
        const p = firstPage(doc);
        p.delete(N('Resources'));
        const z = deflate(`q 400 0 0 200 100 300 cm /Im1 Do Q\n${filler(400)}q 400 0 0 200 100 300 cm /Im2 Do Q\n`);
        p.set(N('Contents'), rawStream(ctx, z.subarray(0, Math.floor(z.length * 0.6)), { Filter: 'FlateDecode' }));
      });
      const out = await run(page, url, 'pagesPerSheet', { name: 'pictures.pdf', bytes: source }, { perSheet: 2 });
      ok(out, 'pictures of a page cut short');
      const doc = await load(out.bytes);
      const [[, , form]] = xobjectsOf(doc, pageAt(doc, 0).get(N('Resources')));
      const own = xobjectsOf(doc, form.dict.get(N('Resources')));
      same(own.map(([, , x]) => streamBytes(x).toString('latin1')), [IMAGE_MARKERS[0] + IMAGE_MARKERS[0]], 'only the picture it draws before it is cut short');
    }
    console.log('ok sheets: content cut short or damaged');
  }

  // --- Comments, links or an XFA form, and no form fields ------------------------------------------
  {
    // Comments in a PDF with no form: drawn in all the same.
    const comments = await pagesOf([{ size: A4, content: '' }], (doc) => {
      firstPage(doc).set(N('Annots'), doc.context.obj([square(doc.context, [100, 100, 300, 300], '1 0 0')]));
    });
    const out = await run(page, url, 'pagesPerSheet', { name: 'notes.pdf', bytes: comments }, { perSheet: 2 });
    ok(out, 'comments and no form');
    const doc = await load(out.bytes);
    assert(!doc.catalog.has(N('AcroForm')) && !pageAt(doc, 0).has(N('Annots')), 'comments and no form: none left on the sheet');
    const [sheet] = await summary(page, out.bytes);
    assert(sheet.red.count > 1000, `comments and no form: drawn (${sheet.red.count})`);

    // Only links, no form (a table of contents): nothing to draw of them, and the sheets are made.
    const links = await pagesOf([{ size: [300, 300], content: '0 0 1 rg 0 0 300 300 re f' }, { size: [300, 300], content: '0 1 0 rg 0 0 300 300 re f' }], (doc) => {
      const ctx = doc.context;
      const second = doc.catalog.Pages().get(N('Kids')).get(1);
      firstPage(doc).set(N('Annots'), ctx.obj([
        ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 100, 40], Border: [0, 0, 0], Dest: [second, 'Fit'] })),
        ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 50, 100, 80], Border: [0, 0, 0], A: { S: 'URI', URI: PDFString.of('https://example.org/') } })),
      ]));
    });
    const linked = await run(page, url, 'pagesPerSheet', { name: 'contents.pdf', bytes: links }, { perSheet: 2 });
    ok(linked, 'only links');
    const l = await load(linked.bytes);
    eq(linked.pageCount, 1, 'only links: one sheet');
    assert(!pageAt(l, 0).has(N('Annots')), 'only links: no links on the sheet');
    const [linkSheet] = await summary(page, linked.bytes);
    assert(linkSheet.blue.count > 1000 && linkSheet.green.count > 1000, 'only links: both pages drawn');

    // Only a dynamic XFA form (no fields): the pages as they are.
    const xfa = await pagesOf([{ size: [300, 300], content: '0 0 1 rg 0 0 300 300 re f' }], (doc) => {
      const ctx = doc.context;
      doc.catalog.set(N('AcroForm'), ctx.register(ctx.obj({ Fields: [], XFA: ctx.register(ctx.stream('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"></xdp:xdp>')) })));
      doc.catalog.set(N('NeedsRendering'), ctx.obj(true));
    });
    const dynamic = await run(page, url, 'pagesPerSheet', { name: 'xfa.pdf', bytes: xfa }, { perSheet: 2 });
    ok(dynamic, 'only an XFA form');
    const x = await load(dynamic.bytes);
    assert(!x.catalog.has(N('AcroForm')) && !x.catalog.has(N('NeedsRendering')), 'only an XFA form: no form on the sheets');
    const [xfaSheet] = await summary(page, dynamic.bytes);
    assert(xfaSheet.blue.count > 1000, 'only an XFA form: the page drawn');
    console.log('ok sheets: comments, links or an XFA form, and no fields');
  }

  // --- Damaged files -------------------------------------------------------------------------------
  {
    const share = G.cropShare(0.1, 0.1, 0.9, 0.9);
    for (const [what, bytes] of [
      ['not a PDF', new TextEncoder().encode('hello, this is not a PDF at all')],
      ['a header and nothing more', new TextEncoder().encode('%PDF-1.4\n')],
      ['a PDF of garbage', new TextEncoder().encode('%PDF-1.7\nnot really a PDF\n'.repeat(20))],
    ]) {
      failsWith(await run(page, url, 'cropPages', { name: 'x.pdf', bytes }, { share }), 'pdf_import_failed', `${what}: Crop`);
      failsWith(await run(page, url, 'pagesPerSheet', { name: 'x.pdf', bytes }, { perSheet: 2 }), 'pdf_import_failed', `${what}: Pages per sheet`);
      const sizes = await page.evaluate(async ({ base, bytes }) => {
        const { shownPageSizes } = await import(new URL('app/js/engine/layout.js', base).href);
        try {
          await shownPageSizes({ bytes: Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)) });
          return 'read';
        } catch (e) {
          return e.key;
        }
      }, { base: url, bytes: b64(bytes) });
      eq(sizes, 'pdf_import_failed', `${what}: sizes`);
    }
    // Cut short: whatever pdf-lib still finds, the engine says what it can, never a TypeError.
    const whole = await chapters();
    for (const cut of [0.3, 0.6, 0.9]) {
      const bytes = whole.slice(0, Math.floor(whole.length * cut));
      for (const out of [
        await run(page, url, 'cropPages', { name: 'cut.pdf', bytes }, { share }),
        await run(page, url, 'pagesPerSheet', { name: 'cut.pdf', bytes }, { perSheet: 2 }),
      ]) {
        assert(!out.error || out.user, `cut to ${cut}: ${JSON.stringify(out)}`);
      }
    }
    // A page tree that leads back into itself, with a wrong count: read as viewers read it.
    const looping = await PDFDocument.load(await pagesOf([
      { content: '1 0 0 rg 0 0 300 300 re f' }, { content: '0 1 0 rg 0 0 300 300 re f' }, { content: '0 0 1 rg 0 0 300 300 re f' },
    ]));
    {
      const rootRef = looping.catalog.get(N('Pages'));
      const root = looping.context.lookup(rootRef);
      root.get(N('Kids')).push(looping.context.register(looping.context.obj({ Type: 'Pages', Kids: [rootRef], Count: 3, Parent: rootRef })));
      root.set(N('Count'), PDFNumber.of(7));
    }
    const loopBytes = await looping.save({ addDefaultPage: false });
    const crop = await run(page, url, 'cropPages', { name: 'loop.pdf', bytes: loopBytes }, { share, pagesText: '3' });
    ok(crop, 'a looping tree: cropped');
    eq(crop.pageCount, 3, 'its three pages');
    const c = await load(crop.bytes);
    assert(!pageAt(c, 0).has(N('CropBox')) && pageAt(c, 2).has(N('CropBox')), 'page 3 is the one cropped');
    const sheets = await run(page, url, 'pagesPerSheet', { name: 'loop.pdf', bytes: loopBytes }, { perSheet: 4 });
    ok(sheets, 'a looping tree: sheets');
    const [sheet] = await summary(page, sheets.bytes);
    assert(sheet.red.count && sheet.green.count && sheet.blue.count, 'every page on the sheet');
    console.log('ok damaged files');
  }

  // --- Progress and cancelling ------------------------------------------------------------------------
  {
    const input = { name: 'chapters.pdf', bytes: await chapters() };
    const share = G.cropShare(0.1, 0.1, 0.9, 0.9);
    for (const [fn, options, total] of [['cropPages', { share }, 6], ['cropPages', { share, pagesText: '1-2' }, 3], ['pagesPerSheet', { perSheet: 4 }, 7]]) {
      const out = await run(page, url, fn, input, options);
      ok(out, `${fn} progress`);
      const p = out.progress;
      assert(p.length && p.every(([d, t], i) => t === total && d >= 1 && (i === 0 || d >= p[i - 1][0])), `${fn}: progress goes up to ${total}: ${JSON.stringify(p)}`);
      same(p[p.length - 1], [total, total], `${fn}: ends done`);
      const now = await run(page, url, fn, input, options, { abortNow: true });
      eq(now.error, 'CancelledError', `${fn}: cancelled before it starts`);
      const midway = await run(page, url, fn, input, options, { abortAt: 1 });
      eq(midway.error, 'CancelledError', `${fn}: cancelled midway`);
    }
    console.log('ok progress and cancelling');
  }
});

// The main cases in Firefox and WebKit too.
for (const browser of ['firefox', 'webkit']) {
  await withPage(async (page, url) => {
    await page.goto(url + 'app/fonts/OFL.txt');
    await page.evaluate(pageHelpers);
    await mainCases(page, url, browser);
    const out = await run(page, url, 'pagesPerSheet', { name: 'locked.pdf', bytes: await locked(await chapters(), 'user'), password: 'user' }, { perSheet: 4, border: true });
    ok(out, `${browser}: sheets of a locked PDF`);
    const shown = await summary(page, out.bytes);
    assert(shown.length === 2 && shown[0].text.includes('PAGE FOUR') && shown[0].text.includes('KEEP VALUE'), `${browser}: ${shown[0]?.text}`);
    console.log(`ok ${browser}`);
  }, { browser });
}

console.log(`layout: all passed in ${Math.round((Date.now() - started) / 1000)} s`);
