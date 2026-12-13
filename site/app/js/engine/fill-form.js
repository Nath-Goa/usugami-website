// Fill PDF form (FormFilling.kt). Read and edit the original AcroForm. A field's value belongs
// to the field, and its appearances to its widgets, sometimes on more than one page.
import { checkCancelled, UserError } from '../core/errors.js';
import { baseName, sanitizeName, withSuffix } from '../core/names.js';
import { boxesOf, rotationOf, ticker } from './cleanup.js';
import { cleanInfoText, isSigned } from './docinfo.js';
import { annotationsOf, fieldEnvironment } from './flatten.js';
import {
  N, PDFBool, PDFHexString, PDFName, PDFStream, copyDict, get, getBool, getDict, getName,
  getNum, getText, nameOf, num, rectOf,
} from './flatten/cos.js';
import {
  buttonAppearance, drawable, fieldTree, inherited, normalAppearance, redrawField, shown,
  textAppearance, textValue,
} from './flatten/fields.js';
import { viewerPages } from './flatten/pages.js';
import { loadPdf, savePdf } from './pdf-common.js';
import { PageFrame } from './stamps-layout.js';

const READ_ONLY = 1;
const MULTILINE = 1 << 12;
const PRIVATE = (1 << 13) | (1 << 20); // Password or file picker.
const RICH_TEXT = 1 << 25;
const OFF = 'Off';

/** Apply /MaxLen in code points. Normalise line endings without cutting a surrogate pair. */
export function formText(field, text) {
  const value = text.replace(/\r\n?|\n/g, field.multiline ? '\n' : ' ').replace(/\0/g, '');
  return field.limit && value.length > field.limit ? [...value].slice(0, field.limit).join('') : value;
}

/** A widget as fractions of the turned crop box, from the top left. */
function place(frame, page, rect) {
  const [x, y] = frame.toShown(rect[0], rect[1]);
  const [u, v] = frame.toShown(rect[2], rect[3]);
  const left = Math.max(0, Math.min(x, u) / frame.shownWidth);
  const right = Math.min(1, Math.max(x, u) / frame.shownWidth);
  const top = Math.max(0, 1 - Math.max(y, v) / frame.shownHeight);
  const bottom = Math.min(1, 1 - Math.min(y, v) / frame.shownHeight);
  return left < right && top < bottom ? { page, left, top, right, bottom } : null;
}

/** A check's export text in /Opt need not be the PDF name that selects the tick in /AP. */
function checkStates(env, node) {
  const { ctx, acroForm } = env;
  let selected = nameOf(inherited(ctx, node.dict, 'V', acroForm));
  const names = new Set();
  for (const widget of node.widgets) {
    const states = getDict(ctx, getDict(ctx, widget, 'AP'), 'N');
    for (const key of states?.keys() ?? []) {
      const name = nameOf(key);
      if (name && name !== OFF) names.add(name);
    }
    selected ??= getName(ctx, widget, 'AS');
  }
  if (names.size > 1) return null;
  const on = [...names][0] ?? (selected && selected !== OFF ? selected : 'Yes');
  return { on, original: selected === on ? on : '' };
}

/** Each pass assigns the same field IDs, including when two names or labels are alike. */
async function read(input, { signal }) {
  const tick = ticker(signal);
  checkCancelled(signal);
  const doc = await loadPdf(input.bytes, { password: input.password });
  const env = fieldEnvironment(doc);
  const { ctx, acroForm } = env;
  const pages = viewerPages(doc);
  const fields = [];
  const xfa = !!acroForm?.has(N('XFA'));
  const state = { env, pages, fields, xfa, tick };
  await tick();
  // Even with ordinary fields alongside XFA a viewer could show the unchanged XFA instead.
  if (!acroForm || xfa) return state;
  const tree = fieldTree(ctx, acroForm);
  const places = new Map();
  for (const [page, pdfPage] of pages.entries()) {
    await tick();
    const { crop: [l, b, r, t] } = boxesOf(ctx, pdfPage.node);
    const frame = new PageFrame(l, b, r - l, t - b, rotationOf(ctx, pdfPage.node));
    // The widget's /P pointer is optional. The page's annotation list is what a viewer draws.
    for (const { dict } of annotationsOf(ctx, pdfPage)) {
      if (!dict || !tree.ownerOf.has(dict) || getName(ctx, dict, 'Subtype') !== 'Widget') continue;
      if (!shown(ctx, dict) || (getNum(ctx, dict, 'F') & (1 | 64))) continue;
      const rect = rectOf(ctx, get(ctx, dict, 'Rect'));
      const box = rect && place(frame, page, rect);
      if (box) {
        box.hasAppearance = drawable(ctx, normalAppearance(ctx, dict));
        places.set(dict, box);
      }
    }
  }
  for (const [id, node] of tree.all.entries()) {
    await tick();
    if (node.type !== 'text' && node.type !== 'checkbox') continue;
    const flags = num(inherited(ctx, node.dict, 'Ff', acroForm));
    if ((flags & READ_ONLY) || (node.type === 'text' && (flags & PRIVATE))) continue;
    const boxes = node.widgets.map((w) => places.get(w)).filter(Boolean);
    if (!boxes.length) continue;
    const name = getText(ctx, node.dict, 'TU')?.trim() || getText(ctx, node.dict, 'T');
    const label = [...cleanInfoText(name).trim()].slice(0, 200).join('');
    if (node.type === 'checkbox') {
      const states = checkStates(env, node);
      if (states) fields.push({ id, label, boxes, ...states });
    } else {
      const limit = Math.trunc(num(inherited(ctx, node.dict, 'MaxLen', acroForm)));
      fields.push({ id, label, boxes, original: textValue(ctx, node, acroForm),
        multiline: !!(flags & MULTILINE), limit: limit > 0 ? limit : null });
    }
  }
  return { ...state, tree };
}

/** Only the editable values, labels, constraints and positions leave the document. */
export async function formDetails(input, hooks = {}) {
  const { env, fields, xfa } = await read(input, hooks);
  return { fields, xfa, signed: !xfa && isSigned(env.doc, input.bytes) };
}

/** Keep the author's custom marks and supply both possible states if either was missing. */
function setCheck(env, node, on, value) {
  const { ctx } = env;
  const state = PDFName.of(value || OFF);
  node.dict.set(N('V'), state);
  for (const widget of node.widgets) {
    const rect = rectOf(ctx, get(ctx, widget, 'Rect'));
    if (!rect) continue;
    const ap = copyDict(ctx, getDict(ctx, widget, 'AP'));
    const states = copyDict(ctx, getDict(ctx, ap, 'N'));
    for (const name of [OFF, on]) {
      if (!(get(ctx, states, name) instanceof PDFStream)) {
        states.set(PDFName.of(name), buttonAppearance(env, node, widget, rect, name === on));
      }
    }
    ap.set(N('N'), states);
    widget.set(N('AP'), ap);
    widget.set(N('AS'), state);
  }
}

/** Only load the text engine when the form's own font cannot show the new value. */
async function fallback(env, node, value, tick) {
  const { canDraw, createFormCanvas, ensureFonts, layoutParagraphSync } = await import('./text/index.js');
  if (!canDraw(value)) throw new UserError('watermark_no_font');
  const { ctx, acroForm } = env;
  const multiline = num(inherited(ctx, node.dict, 'Ff', acroForm)) & MULTILINE;
  const align = ['left', 'center', 'right'][num(inherited(ctx, node.dict, 'Q', acroForm))] ?? 'left';
  await ensureFonts(value);
  for (const widget of node.widgets) {
    await tick();
    await textAppearance(env, widget, (w, h) => {
      const canvas = createFormCanvas(env.doc, w, h);
      const width = Math.max(1, w - 4);
      const height = Math.max(1, h - 4);
      let size = Math.min(12, height);
      let layout;
      // Reflow after reducing the size, so a narrow multi-line box can use the extra line.
      for (let attempt = 0; attempt < 6; attempt++) {
        layout = layoutParagraphSync({ text: value, base: { size }, width: multiline ? width : Infinity, align: multiline ? align : 'left' });
        const factor = Math.min(width / layout.contentWidth, height / layout.height);
        if (factor >= 1 || size <= 1) break;
        size = Math.max(1, size * factor);
      }
      const extra = multiline ? 0 : width - layout.contentWidth;
      const x = align === 'right' ? extra : align === 'center' ? extra / 2 : 0;
      layout.draw(canvas, 2 + x, 2 + (multiline ? 0 : Math.max(0, (height - layout.height) / 2)));
      return canvas.form.ref;
    });
  }
}

async function drawText(env, node, tick) {
  try {
    redrawField(env, node);
    if (node.widgets.every((w) => drawable(env.ctx, normalAppearance(env.ctx, w)))) return;
  } catch {
    // A missing /DA or a letter the form font lacks needs a new appearance.
  }
  await fallback(env, node, textValue(env.ctx, node, env.acroForm), tick);
}

/** The editable copy's name, without its extension. */
export function defaultFilledName(name) {
  return withSuffix(baseName(name), '_filled', 'Filled');
}

/**
 * Save a copy with the new /V values and appearances. The original is unchanged.
 * @param {{name: string, bytes: Uint8Array, password?: string}} input
 * @param {{changes: Map<number, string>, name?: string}} options values by field ID, empty for unchecked
 * @param {{signal?: AbortSignal, onProgress?: Function}} [hooks]
 */
export async function fillForm(input, { changes, name }, hooks = {}) {
  const { env, pages, fields, xfa, tree, tick } = await read(input, hooks);
  if (xfa) throw new UserError('form_xfa');
  if (!fields.length || !changes.size) throw new UserError('form_none');
  const { ctx, acroForm } = env;
  const editable = new Map(fields.map((f) => [f.id, f]));
  const refresh = getBool(ctx, acroForm, 'NeedAppearances');
  let done = 0;
  for (const [id, value] of changes) {
    await tick();
    const field = editable.get(id);
    if (!field || typeof value !== 'string' || (field.on ? value && value !== field.on : formText(field, value) !== value)) {
      throw new UserError('pdf_process_failed');
    }
    const node = tree.all[id];
    if (field.on) {
      setCheck(env, node, field.on, value);
    } else {
      const flags = num(inherited(ctx, node.dict, 'Ff', acroForm));
      node.dict.set(N('V'), PDFHexString.fromText(value));
      node.dict.delete(N('RV'));
      if (flags & RICH_TEXT) node.dict.set(N('Ff'), ctx.obj(flags & ~RICH_TEXT));
      for (const widget of node.widgets) widget.delete(N('AP'));
      await drawText(env, node, tick);
    }
    hooks.onProgress?.(++done, changes.size);
  }
  // Viewers that regenerate appearances can replace a Hindi answer with empty boxes. Honour
  // the form's request for the other fields here before switching viewer regeneration off.
  if (refresh) {
    for (const [id, node] of tree.all.entries()) {
      if (!node.terminal || changes.has(id)) continue;
      await tick();
      if (node.type === 'text') {
        if (!(num(inherited(ctx, node.dict, 'Ff', acroForm)) & PRIVATE)) await drawText(env, node, tick);
      } else {
        try { redrawField(env, node); } catch { /* Keep its existing appearance. */ }
      }
    }
    acroForm.set(N('NeedAppearances'), PDFBool.False);
  }
  await tick();
  const bytes = await savePdf(env.doc);
  checkCancelled(hooks.signal);
  return { name: sanitizeName(name, defaultFilledName(input.name)) + '.pdf', bytes, pageCount: pages.length, type: 'application/pdf' };
}
