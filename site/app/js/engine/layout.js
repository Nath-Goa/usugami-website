// Page layout (the app's PdfPageLayout.kt, with the choices of PageLayoutOptions.kt): Crop gives
// pages a new crop box, the same share of each as it shows, and changes nothing else; Pages per
// sheet makes a new PDF of A4 or US Letter sheets holding 2, 4, 6 or 9 pages each, as forms, so
// text stays text and pictures keep their pixels. The geometry, which the screen shares, is in
// layout/geometry.js. The PDFs made have no password.
import {
  PDFArray, PDFDict, PDFName, PDFStream, PDFRawStream, PDFString, PDFHexString,
} from '../lib/pdf-lib.js';
import { UserError, PasswordError, CancelledError } from '../core/errors.js';
import { loadPdf, savePdf, createPdf } from './pdf-common.js';
import { parsePageSelection } from './page-selection.js';
// Imported here, not when a PDF needs it: the service worker keeps what a module imports, so the
// looks are drawn offline too, also for the first PDF with comments after one without.
import { flattenDocument } from './flatten.js';
import { sanitizeName } from '../core/names.js';
import {
  nm, resolve, dictOf, arrayOf, nameOf, ticker, readPages, repairPageTree, rotationOf, boxesOf,
  inherited, drawnOnly, decodeStream, Copier,
} from './cleanup.js';
import { readContent, joinContent } from './layout/content.js';
import {
  PageFrame, pageBox, paperLike, grid as sheetGrid, slot as sheetSlot, sheetMatrix, defaultLayoutName,
  COUNTS, PAPERS, BORDER_WIDTH, BORDER_GRAY,
} from './layout/geometry.js';

export * from './layout/geometry.js';

const PDF = 'application/pdf';
const f = Math.fround;

// ---------------------------------------------------------------------------------------------
// Shared by both

/** Problems the screens can explain pass through; anything else is "Couldn't process this PDF". */
async function guarded(work) {
  try {
    return await work();
  } catch (e) {
    if (e instanceof UserError || e instanceof PasswordError || e instanceof CancelledError) throw e;
    const error = new UserError('pdf_process_failed');
    error.cause = e;
    throw error;
  }
}

async function open(input, tick) {
  if (!input || !(input.bytes instanceof Uint8Array)) throw new Error('A PDF is needed: { name, bytes, password }');
  await tick();
  const doc = await loadPdf(input.bytes, { password: input.password || undefined });
  await tick();
  return doc;
}

function progress(hooks, total) {
  let done = 0;
  return (steps = 1) => {
    done = Math.min(total, done + steps);
    hooks?.onProgress?.(done, total);
  };
}

function output(name, bytes, pageCount, input) {
  const file = { name: `${name}.pdf`, bytes, type: PDF, pageCount };
  // The screen says so, as the app does ("The new PDF has no password").
  if (input?.password) file.passwordRemoved = true;
  return file;
}

/** The name typed (cleaned, "Page_layout" if nothing is left of it), or the tool's own. */
function fileNameOf(input, options) {
  return sanitizeName(options?.fileName ?? defaultLayoutName(input), 'Page_layout');
}

/**
 * The page as viewers show it: its crop box (cut to its media box; the media box when it has none,
 * or one that is no box on it) turned by its /Rotate, and its media box. Read as 32-bit floats, as
 * PDFBox reads them for the app.
 */
function frameOf(ctx, page) {
  const { media, crop } = boxesOf(ctx, page);
  const c = crop.map(f);
  return {
    frame: new PageFrame(c[0], c[1], f(c[2] - c[0]), f(c[3] - c[1]), rotationOf(ctx, page)),
    media: media.map(f),
    crop: c,
  };
}

/** A 32-bit float as the shortest number that is still that float: 595.2756, not 595.2755737304688. */
function shortFloat(v) {
  if (!Number.isFinite(v) || v === 0) return v === 0 ? 0 : v;
  for (let digits = 1; digits <= 9; digits++) {
    const n = Number(v.toPrecision(digits));
    if (Math.fround(n) === v) return n;
  }
  return v;
}

/** A number in a content stream: at most 4 decimals, as PDFBox writes them for the app. */
function fmt(v) {
  if (!Number.isFinite(v)) throw new Error('A number that is not finite can\'t be written');
  if (Math.abs(v) >= 1e21) return BigInt(Math.round(v)).toString();
  let s = v.toFixed(4);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

// ---------------------------------------------------------------------------------------------
// Crop

/** Four numbers (the app's CropShare); anything else is a mistake of the caller's. */
function checkShare(share) {
  const sides = [share?.left, share?.top, share?.right, share?.bottom];
  if (sides.some((v) => typeof v !== 'number' || !Number.isFinite(v))) throw new Error(`A crop box is four numbers, not ${JSON.stringify(share)}`);
  const [left, top, right, bottom] = sides.map(f);
  return { left, top, right, bottom };
}

/**
 * The pages to crop, zero-based, as a Set; null for all. `pages` (indexes) when given, else
 * `pagesText` as typed ("2,5-7"), read as the other tools read it (PageSelectionError, a
 * UserError, for text it can't use). Indexes outside the PDF are a mistake of the caller's.
 */
function chosenPages(options, pageCount) {
  if (options.pages != null) {
    const pages = [...options.pages];
    if (!pages.length || pages.some((p) => !Number.isInteger(p) || p < 0 || p >= pageCount)) {
      throw new Error(`No such pages among ${pageCount}: ${JSON.stringify(options.pages)}`);
    }
    return new Set(pages);
  }
  if (options.pagesText != null) return new Set(parsePageSelection(options.pagesText, pageCount));
  return null;
}

/**
 * Crop: the PDF with each chosen page cropped to `share` of what it shows now (its crop box, turned
 * by its /Rotate), cut to its media box (PageCropping.crop). Only /CropBox changes, set on the page
 * itself: its content, /Rotate, /MediaBox, its other boxes, links, bookmarks, form fields and
 * everything else of the PDF stay, and what the box hides is still in the file. A page named twice
 * is cropped once, so is one the page tree (damaged) lists twice, which is one page: cropping it at
 * one place crops it at all of them. A page whose box would be under 3 points wide or tall is left
 * as it is.
 *
 * @param {{ name: string, bytes: Uint8Array, password?: string }} input
 * @param {{ share: { left: number, top: number, right: number, bottom: number },
 *   pages?: number[] | null, pagesText?: string | null, fileName?: string }} options
 *   `share`: shares of the page as shown, from its top-left corner (see geometry.js). `pages`:
 *   zero-based, or `pagesText` as typed ("2,5-7"); neither: every page. `fileName` without
 *   ".pdf" (default: defaultLayoutName(input), "Report_layout").
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [hooks]
 * @returns {Promise<{ name: string, bytes: Uint8Array, type: 'application/pdf', pageCount: number, passwordRemoved?: true }>}
 */
export function cropPages(input, options = {}, hooks = {}) {
  return guarded(async () => {
    const share = checkShare(options?.share);
    const tick = ticker(hooks?.signal);
    const doc = await open(input, tick);
    const ctx = doc.context;
    // The pages viewers find, a damaged page tree mended first, as the app mends it when a PDF is
    // picked (UserError('pdf_import_failed') when there is none to find).
    const all = repairPageTree(doc).pages;
    const chosen = chosenPages(options, all.length);
    const step = progress(hooks, (chosen ? chosen.size : all.length) + 1);
    // Cropping again would crop inside the new box: what shows of the page has changed.
    const cropped = new Set();
    for (const [index, { dict }] of all.entries()) {
      if (chosen && !chosen.has(index)) continue;
      step();
      if (cropped.has(dict)) continue;
      cropped.add(dict);
      await tick();
      const { frame, media } = frameOf(ctx, dict);
      const box = pageBox(frame, share, media);
      if (!box) continue;
      // Written as PDFBox writes PDRectangle(x, y, width, height): the far corner is x + width.
      const [left, bottom, right, top] = box;
      const written = [left, bottom, f(left + f(right - left)), f(bottom + f(top - bottom))];
      dict.set(nm('CropBox'), ctx.obj(written.map(shortFloat)));
    }
    await tick();
    const name = fileNameOf(input, options);
    const bytes = await savePdf(doc);
    step();
    return output(name, bytes, readPages(doc).pages.length, input);
  });
}

// ---------------------------------------------------------------------------------------------
// Pages per sheet

/**
 * Draws the looks of the comments and filled-in form fields into their pages and takes them off
 * (the app's Redactor.drawAnnotationsIntoPages), with Flatten PDF's engine, run only for a PDF
 * that has any. Links show nothing of their own. Before any page is copied: drawing a look adds
 * it to its page's resources.
 */
async function drawLooks(doc, pages, signal) {
  const ctx = doc.context;
  const form = dictOf(ctx, doc.catalog.get(nm('AcroForm')));
  const annotated = pages.some(({ dict }) => (arrayOf(ctx, dict.get(nm('Annots')))?.size() ?? 0) > 0);
  if (!form && !annotated) return;
  try {
    await flattenDocument(doc, { signal });
  } catch (e) {
    // Nothing to draw: no field, and no annotation but links; or only a dynamic XFA form, which
    // has no fields of its own.
    if (e instanceof UserError && (e.key === 'flatten_nothing' || e.key === 'flatten_xfa_only')) return;
    throw e;
  }
}

/** The streams a page's content is in, in order (PDFBox skips what isn't one). */
function contentStreams(ctx, page) {
  const contents = resolve(ctx, page.get(nm('Contents')));
  if (contents instanceof PDFStream) return [contents];
  if (!(contents instanceof PDFArray)) return [];
  const streams = [];
  for (let i = 0; i < contents.size(); i++) {
    const s = resolve(ctx, contents.get(i));
    if (s instanceof PDFStream) streams.push(s);
  }
  return streams;
}

/**
 * A stand-in for `page` whose content is `bytes`, in one stream with no filter: drawnOnly then
 * finds what the page draws in its content as the app reads it, also where a stream is cut short.
 */
function readAs(ctx, page, bytes) {
  const copy = page.clone(ctx);
  copy.set(nm('Contents'), PDFRawStream.of(ctx.obj({}), bytes));
  return copy;
}

/**
 * `page` as a form XObject in the sheets' document (PageSheets.pageForm): its content, in the
 * page's own coordinates, clipped to its crop box (`bbox`), with copies of the resources it draws
 * with (only the pictures and forms it draws, as Split copies a page: pages often share one list
 * that holds every page's) and of its transparency group. No /Matrix: the matrix it is drawn with
 * places it. Content in one stream that reads whole is copied as it is stored. Content cut short
 * or damaged (layout/content.js: what can be read of it is kept), and content in several streams,
 * joined with a line break between them as PDFBox joins them, is written as the app reads it.
 * Throws when one of several streams can't be read at all, as the app fails; one stream that
 * can't be read at all is copied as it is stored, and shows as the page does.
 */
function pageForm(srcCtx, destCtx, copier, page, bbox) {
  const streams = contentStreams(srcCtx, page);
  // The content as the app reads it (undefined when nothing of it can be read): what the form
  // holds unless the stream is copied as it is stored, and where the pictures it draws are found.
  let content;
  let stored = false;
  if (streams.length === 1) {
    try {
      content = decodeStream(srcCtx, streams[0]);
      stored = true;
    } catch {
      try {
        content = readContent(srcCtx, streams[0]);
      } catch {
        stored = true;
      }
    }
  } else {
    content = joinContent(srcCtx, streams);
  }
  let form;
  if (stored) {
    // A copy of its own, also when other pages use the same stream: its box and resources are this page's.
    form = copier.copy(streams[0]);
    for (const key of ['Type', 'Subtype', 'FormType', 'BBox', 'Matrix', 'Resources', 'Group', 'Length']) form.dict.delete(nm(key));
  } else {
    form = destCtx.flateStream(content);
  }
  form.dict.set(nm('Type'), nm('XObject'));
  form.dict.set(nm('Subtype'), nm('Form'));
  form.dict.set(nm('BBox'), destCtx.obj(bbox.map(shortFloat)));
  const raw = inherited(srcCtx, page, nm('Resources'));
  const resources = dictOf(srcCtx, raw);
  let copied;
  if (resources) {
    // Content that can't be read: drawnOnly then keeps every picture the page lists.
    const own = drawnOnly(srcCtx, content === undefined ? page : readAs(srcCtx, page, content), resources);
    // Resources the page draws all of are copied once for every page that shares them.
    copied = copier.copy(own === resources ? raw : own);
  }
  form.dict.set(nm('Resources'), copied ?? destCtx.obj({}));
  const group = page.get(nm('Group'));
  if (group !== undefined && resolve(srcCtx, group) !== undefined) {
    const copy = copier.copy(group);
    if (copy !== undefined) form.dict.set(nm('Group'), copy);
  }
  return destCtx.register(form);
}

/** The PDF version `doc` declares: its header's, or its catalog's /Version when later (PDF 1.4 on). */
function versionOf(doc) {
  const header = /%PDF-(\d+)\.(\d+)/.exec(String(doc.context.header));
  let best = header ? { value: Number(`${header[1]}.${header[2]}`), text: `${header[1]}.${header[2]}` } : { value: 1.4, text: '1.4' };
  if (best.value >= 1.4) {
    const declared = nameOf(doc.context, doc.catalog.get(nm('Version')))?.decodeText();
    const value = Number.parseFloat(declared ?? '');
    if (Number.isFinite(value) && value > best.value) best = { value, text: declared };
  }
  return best;
}

/**
 * Pages per sheet: a new PDF of sheets of `paper` holding `perSheet` of the PDF's pages each
 * (PageSheets.impose), across then down, each page as it shows (turned by its /Rotate, cut to its
 * crop box) scaled to fit its cell and centred. Every page counts in which way round the sheets go
 * (geometry.js' grid); the last sheet may not be full. Each page is drawn as a form XObject holding
 * its content, so text stays text and pictures keep their pixels; the looks of its comments and
 * filled-in form fields are drawn into it first. With `border`, a thin gray line (0.5 pt, 50 %
 * gray) round each page. Links, bookmarks, form fields, page labels, tags and attached files are
 * not carried over; the document details, language and layers are. A page with no size to draw
 * leaves its cell empty.
 *
 * @param {{ name: string, bytes: Uint8Array, password?: string }} input
 * @param {{ perSheet: 2|4|6|9, paper?: 'A4'|'LETTER'|null, border?: boolean, fileName?: string }} options
 *   `paper` null or left out: US Letter when the first page is US Letter, else A4 (paperLike);
 *   the screen sends the one its row shows (paperFor). `fileName` without ".pdf"
 *   (default: defaultLayoutName(input), "Report_layout").
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [hooks]
 * @returns {Promise<{ name: string, bytes: Uint8Array, type: 'application/pdf', pageCount: number, passwordRemoved?: true }>}
 *   pageCount: the sheets made
 */
export function pagesPerSheet(input, options = {}, hooks = {}) {
  return guarded(async () => {
    const perSheet = options?.perSheet;
    if (!COUNTS.includes(perSheet)) throw new Error(`Pages per sheet must be one of ${COUNTS.join(', ')}, not ${perSheet}`);
    const chosenPaper = options?.paper ?? null;
    if (chosenPaper !== null && !PAPERS.includes(chosenPaper)) throw new Error(`Sheets are A4 or US Letter, not ${chosenPaper}`);
    const border = options?.border === true;
    const tick = ticker(hooks?.signal);
    const src = await open(input, tick);
    const ctx = src.context;
    await drawLooks(src, repairPageTree(src).pages, hooks?.signal);
    // Read again: drawing the looks may have laid out a damaged page tree again.
    const pages = readPages(src).pages;
    if (!pages.length) throw new UserError('pdf_import_failed');
    const step = progress(hooks, pages.length + 2);
    step();
    const shown = pages.map(({ dict }) => frameOf(ctx, dict));
    const sizes = shown.map(({ frame }) => [frame.shownWidth, frame.shownHeight]);
    const paper = chosenPaper ?? paperLike(sizes[0][0], sizes[0][1]);
    const layout = sheetGrid(perSheet, paper, sizes);

    const dest = await createPdf();
    const destCtx = dest.context;
    // One copier for the whole run, so fonts and pictures pages share are copied once. What would
    // lead back to the pages themselves (a resource naming a page) is cut: they stay behind.
    const sourcePages = new Set(pages.map((p) => p.dict));
    const copier = new Copier(ctx, destCtx, {
      redirect: (obj) => {
        if (sourcePages.has(obj) || obj === src.catalog) return null;
        if (obj instanceof PDFDict && nameOf(ctx, obj.get(nm('Type'))) === nm('Pages')) return null;
        return undefined;
      },
    });
    // The version the source declares, when it is later than the one pdf-lib writes.
    const version = versionOf(src);
    if (version.value > 1.7) dest.catalog.set(nm('Version'), PDFName.of(version.text));
    // Before any page, so that the layers the pages' resources name are these same copies.
    const layers = src.catalog.get(nm('OCProperties'));
    if (dictOf(ctx, layers)) {
      const copy = copier.copy(layers);
      if (copy !== undefined) dest.catalog.set(nm('OCProperties'), copy);
    }

    // Each page's form, by its page: a page the tree lists twice is drawn twice from one form.
    const forms = new Map();
    for (let first = 0; first < pages.length; first += perSheet) {
      await tick();
      const sheet = dest.addPage([shortFloat(layout.width), shortFloat(layout.height)]);
      const xobjects = new Map();
      const ops = [];
      for (let index = first; index < Math.min(first + perSheet, pages.length); index++) {
        await tick();
        const { dict } = pages[index];
        const { frame, crop } = shown[index];
        // A page with no size to draw leaves its cell empty; the next page keeps its own cell.
        const place = sheetSlot(layout, index - first, frame.shownWidth, frame.shownHeight);
        step();
        if (!place) continue;
        let form = forms.get(dict);
        if (!form) {
          form = pageForm(ctx, destCtx, copier, dict, crop);
          forms.set(dict, form);
        }
        // Named as PDFBox names them; a form drawn twice on one sheet keeps its name.
        if (!xobjects.has(form)) xobjects.set(form, `Form${xobjects.size + 1}`);
        const m = sheetMatrix(frame, place);
        ops.push('q', `${m.map(fmt).join(' ')} cm`, `/${xobjects.get(form)} Do`, 'Q');
        if (border) {
          ops.push('q', `${fmt(BORDER_WIDTH)} w`, `${fmt(BORDER_GRAY)} G`,
            `${fmt(place.x)} ${fmt(place.y)} ${fmt(place.width)} ${fmt(place.height)} re`, 'S', 'Q');
        }
      }
      const resources = destCtx.obj({});
      if (xobjects.size) {
        const list = destCtx.obj({});
        for (const [ref, name] of xobjects) list.set(PDFName.of(name), ref);
        resources.set(nm('XObject'), list);
      }
      sheet.node.set(nm('Resources'), resources);
      sheet.node.set(nm('Contents'), destCtx.register(destCtx.flateStream(ops.length ? `${ops.join('\n')}\n` : '')));
    }

    // The document details and its language come along.
    const info = dictOf(ctx, ctx.trailerInfo.Info);
    const infoCopy = info ? copier.copy(info) : undefined;
    destCtx.trailerInfo.Info = destCtx.register(infoCopy ?? destCtx.obj({}));
    const lang = resolve(ctx, src.catalog.get(nm('Lang')));
    if (lang instanceof PDFString || lang instanceof PDFHexString) dest.catalog.set(nm('Lang'), lang);

    await tick();
    const name = fileNameOf(input, options);
    const bytes = await savePdf(dest);
    step();
    return output(name, bytes, dest.getPageCount(), input);
  });
}

/**
 * The size of each of `input`'s pages as shown ([width, height] in points, as the engine reads
 * them: its crop box, cut to its media box, turned by its /Rotate), in order: what the screen lays
 * out its preview and picks the paper with (the app's shownPageSizes), so the first sheet shown is
 * the one made. `input` is what the previews show ({ bytes, password }; a PdfSource's viewBytes and
 * viewPassword). Throws PasswordError, or UserError('pdf_import_failed').
 * @returns {Promise<Array<[number, number]>>}
 */
export function shownPageSizes(input) {
  return guarded(async () => {
    const doc = await open(input, async () => {});
    const { pages } = repairPageTree(doc);
    return pages.map(({ dict }) => {
      const { frame } = frameOf(doc.context, dict);
      return [frame.shownWidth, frame.shownHeight];
    });
  });
}
