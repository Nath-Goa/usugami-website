// Fill PDF form (FormFilling.kt, FormButtons.kt, FormLists.kt). Read and edit the original
// AcroForm, as its own dictionaries. A field's value belongs to the field, and its appearances to
// its widgets, sometimes on more than one page. engine/form/ decides what a field takes, what is on
// or picked, what is written and which rows of a list show; this module reads, writes and draws.
import { CancelledError, PasswordError, UserError, checkCancelled } from '../core/errors.js';
import { baseName, sanitizeName, withSuffix } from '../core/names.js';
import { boxesOf, rotationOf, ticker } from './cleanup.js';
import { cleanInfoText, cutInfoText, isSigned } from './docinfo.js';
import { annotationsOf, fieldEnvironment } from './flatten.js';
import {
  N, PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFStream, copyDict, fmt, get,
  getArray, getBool, getDict, getName, getNum, nameOf, rectOf, textOf,
} from './flatten/cos.js';
import {
  attribute, buttonAppearance, buttonGroupOf, choiceIndexes, choiceOptions, drawable, fieldFont,
  fieldTree, frameOps, hasValue, inherited, intAttribute, lineOf, lookBox, normalAppearance,
  redrawField, setLook, settleButtons, shown, shownChoice, stringOf, textAppearance, textOps,
  textValue,
} from './flatten/fields.js';
import { viewerPages } from './flatten/pages.js';
import { ChoiceKind, accepts, isWords, sameAnswer, typedText, words } from './form/answers.js';
import { MAX_OPTIONS, readChoiceList } from './form/choice-list.js';
import { FieldType, Flags, canFill, leftOut } from './form/field-rules.js';
import { isBlank, optionLabel } from './form/labels.js';
import * as Rows from './form/list-layout.js';
import { contentInset } from './form/widget-look.js';
import { loadPdf, savePdf } from './pdf-common.js';
import { PageFrame } from './stamps-layout.js';

const RICH_TEXT = 1 << 25;
const PRIVATE = Flags.PASSWORD | Flags.FILE_SELECT;
const INT_MAX = 2147483647;
/** The colour behind a picked row of a list. */
const HIGHLIGHT = [153 / 255, 193 / 255, 215 / 255];
/** The room between a list's left edge and its rows, in points. */
const ROOM = 2;
/** A line's height at a font size of one where the field's font gives none. */
const LINE = 1.172;
/** Characters of an option that a list's row shows (PageText.MAX_LENGTH). */
const MAX_ROW = 500;
const TYPES = { Tx: FieldType.TEXT, Btn: FieldType.BUTTON, Ch: FieldType.CHOICE, Sig: FieldType.SIGNATURE };

/**
 * `text` as a text field takes it: one kind of line break (none on one line), no U+0000, cut at the
 * field's limit of code points (FormEntry.Words.typed).
 */
export function formText(field, text) {
  return typedText({ multiline: field.multiline, limit: field.limit ?? INT_MAX }, text);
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

const typeOf = (env, node) => TYPES[nameOf(inherited(env.ctx, node.dict, 'FT', env.acroForm))] ?? FieldType.OTHER;

const isDropDown = (flags) => (flags & Flags.COMBO) !== 0;

/** Entries in a choice field's own /Opt, readable or not: what reading it costs. */
const entriesOf = (env, node) => getArray(env.ctx, node.dict, 'Opt')?.size() ?? 0;

/** A drop-down or list box as ChoiceList reads it; null when there is nothing to choose (FormLists.listOf). */
function listOf(env, node, flags) {
  const { ctx } = env;
  const v = attribute(ctx, node, 'V');
  let values = [];
  if (v instanceof PDFArray) {
    for (let i = 0; i < v.size(); i++) {
      const text = stringOf(ctx.lookup(v.get(i)));
      if (text !== undefined) values.push(text);
    }
  } else {
    const text = stringOf(v);
    if (text !== undefined) values = [text];
  }
  return readChoiceList(
    isDropDown(flags) ? ChoiceKind.DROP_DOWN : ChoiceKind.LIST,
    choiceOptions(ctx, node.dict), values, choiceIndexes(ctx, node.dict),
    !!(flags & Flags.MULTI_SELECT), !!(flags & Flags.EDIT),
  );
}

/** `node` as a field to fill in, shown where its widgets are `usable`; null when it can't be. */
function fieldToFill(env, id, node, usable, room) {
  const { ctx } = env;
  const flags = intAttribute(ctx, node, 'Ff');
  const type = typeOf(env, node);
  if (!canFill(type, flags)) return null;
  const boxes = (option) => node.widgets.flatMap((widget, i) => {
    const box = usable.get(widget);
    return box ? [option ? { ...box, option: option(i) } : { ...box }] : [];
  });
  const named = (places, entry, original) => {
    if (!places.length) return null;
    const tip = stringOf(get(ctx, node.dict, 'TU'));
    const name = tip !== undefined && !isBlank(tip) ? tip : stringOf(get(ctx, node.dict, 'T')) ?? '';
    return { id, label: optionLabel(name), boxes: places, ...entry, original };
  };
  if (type === FieldType.TEXT) {
    const limit = intAttribute(ctx, node, 'MaxLen');
    const entry = {
      kind: 'text', many: false, words: false, optional: false,
      multiline: !!(flags & Flags.MULTILINE), limit: limit > 0 ? limit : INT_MAX,
    };
    return named(boxes(), entry, words(textValue(ctx, node, env.acroForm)));
  }
  if (type === FieldType.BUTTON) {
    const group = buttonGroupOf(ctx, node, flags);
    return group && named(boxes(group.optionOf), group.entry, group.original);
  }
  const places = boxes();
  const entries = places.length ? entriesOf(env, node) : 0;
  if (!places.length || entries > room.left) return null;
  // Taken before reading, so a field that fails to read still counts.
  room.left -= entries;
  const list = listOf(env, node, flags);
  return list && named(places, list.entry, list.original);
}

/** What an ownerless widget is counted as part of: the nearest dictionary with a name, or itself. */
function ownerOf(ctx, widget) {
  // At most 32 steps up: a damaged PDF's parents can lead round in a circle.
  for (let d = widget, step = 0; d instanceof PDFDict && step <= 32; step++, d = get(ctx, d, 'Parent')) {
    if (d.has(N('T'))) return d;
  }
  return widget;
}

/**
 * The same walk when reading and when saving. A field's number in the tree identifies it, even if
 * two have the same name. Use the pages' lists of annotations, since the widget's /P is optional.
 */
async function walk(env, pages, tree, tick) {
  const { ctx } = env;
  // The widgets there are to see, and those of them that can be tapped.
  const visible = new Map();
  const usable = new Map();
  for (const [page, pdfPage] of pages.entries()) {
    await tick();
    const { crop: [l, b, r, t] } = boxesOf(ctx, pdfPage.node);
    const frame = new PageFrame(l, b, r - l, t - b, rotationOf(ctx, pdfPage.node));
    for (const { dict } of annotationsOf(ctx, pdfPage)) {
      if (!dict || getName(ctx, dict, 'Subtype') !== 'Widget') continue;
      const flags = getNum(ctx, dict, 'F');
      if (!shown(ctx, dict) || flags & 1) continue;
      const rect = rectOf(ctx, get(ctx, dict, 'Rect'));
      const box = rect && place(frame, page, rect);
      if (!box) continue;
      try {
        box.hasAppearance = drawable(ctx, normalAppearance(ctx, dict));
      } catch {
        box.hasAppearance = false;
      }
      visible.set(dict, box);
      // ReadOnly on the widget itself: seen, but not to be tapped.
      if (!(flags & 64)) usable.set(dict, box);
    }
  }
  const owned = new Set();
  const seen = new Set();
  const room = { left: MAX_OPTIONS };
  const fields = [];
  for (const [id, node] of tree.all.entries()) {
    await tick();
    // As PDFBox, what has no type that it knows is no field.
    if (!node.terminal || typeOf(env, node) === FieldType.OTHER) continue;
    try {
      for (const widget of node.widgets) {
        owned.add(widget);
        if (visible.has(widget)) seen.add(id);
      }
      const field = fieldToFill(env, id, node, usable, room);
      if (field) fields.push(field);
    } catch {
      // A broken field need not keep the user from filling the others.
    }
  }
  const ownerless = new Set();
  for (const widget of visible.keys()) if (!owned.has(widget)) ownerless.add(ownerOf(ctx, widget));
  return { fields, leftOut: leftOut(seen, fields.map((f) => f.id), ownerless.size) };
}

async function read(input, { signal }) {
  const tick = ticker(signal);
  checkCancelled(signal);
  const doc = await loadPdf(input.bytes, { password: input.password });
  const env = fieldEnvironment(doc);
  const { ctx, acroForm } = env;
  const pages = viewerPages(doc);
  const xfa = !!acroForm?.has(N('XFA'));
  await tick();
  // Even with ordinary fields alongside XFA a viewer could show the unchanged XFA instead.
  if (xfa) return { env, pages, xfa, tick, fields: [], leftOut: 0 };
  // A page can show widgets though there is no form; they are counted as left out.
  const tree = fieldTree(ctx, acroForm);
  return { env, pages, xfa, tick, tree, ...await walk(env, pages, tree, tick) };
}

/** Whatever a damaged PDF makes go wrong is said as the app says it. */
async function guarded(run) {
  try {
    return await run();
  } catch (e) {
    if (e instanceof UserError || e instanceof PasswordError || e instanceof CancelledError) throw e;
    throw new UserError('pdf_process_failed');
  }
}

/**
 * The fields to fill in (formDetails). Only the editable values, labels, constraints and positions
 * leave the document.
 *
 * A field is { id, label, boxes, kind, original, options, many, words, optional } with kind 'text',
 * 'check', 'radio', 'drop-down' or 'list'; it is an entry of engine/form/answers.js and `original`
 * an answer of it. A text field has `multiline` and `limit` too, and no options. A box is
 * { page, left, top, right, bottom, hasAppearance }, and `option` for a button.
 *
 * @param {{name: string, bytes: Uint8Array, password?: string}} input
 * @param {{signal?: AbortSignal}} [hooks]
 * @returns {Promise<{ fields: object[], xfa: boolean, signed: boolean, leftOut: number }>}
 *   leftOut: the fields the pages show that can't be filled in
 */
export function formDetails(input, hooks = {}) {
  return guarded(async () => {
    const { env, fields, xfa, leftOut: left } = await read(input, hooks);
    return { fields, xfa, leftOut: left, signed: !xfa && isSigned(env.doc, input.bytes) };
  });
}

// --- Writing ---------------------------------------------------------------------------------

/** Writes the field's inherited flags on it, as the app does so that PDFBox reads them. */
function keepFlags(env, node) {
  if (!node.dict.has(N('Ff'))) node.dict.set(N('Ff'), env.ctx.obj(intAttribute(env.ctx, node, 'Ff')));
}

/**
 * Keeps the PDF's own marks: only a widget with no look for `on` gets one, and then one for Off if
 * it lacks that too. No Off look is added otherwise, as a PDF may leave a button that is off empty.
 */
function addMissingLooks(env, node, widget, on, radio) {
  const { ctx } = env;
  const ap = getDict(ctx, widget, 'AP');
  const normal = getDict(ctx, ap, 'N');
  const onName = PDFName.of(on);
  if (normal && ctx.lookup(normal.get(onName)) instanceof PDFStream) return;
  const found = rectOf(ctx, get(ctx, widget, 'Rect'));
  const rect = found && found[2] > found[0] && found[3] > found[1] ? found : [0, 0, 16, 16];
  // Copies: the dictionaries may be shared with other widgets.
  const states = copyDict(ctx, normal);
  for (const [name, lit] of [[PDFName.of('Off'), false], [onName, true]]) {
    if (ctx.lookup(states.get(name)) instanceof PDFStream) continue;
    states.set(name, buttonAppearance(env, node, widget, rect, lit, { outline: true, radio }));
  }
  const copy = copyDict(ctx, ap);
  copy.set(N('N'), states);
  widget.set(N('AP'), copy);
}

/** Sets a check box or radio button field to `answer`: its /V and every widget's /AS. */
function writeButton(env, node, answer) {
  const flags = intAttribute(env.ctx, node, 'Ff');
  const group = buttonGroupOf(env.ctx, node, flags);
  const states = group.shown(answer);
  node.dict.set(N('V'), PDFName.of(group.value(answer)));
  node.widgets.forEach((widget, i) => {
    addMissingLooks(env, node, widget, group.onName(i), !!(flags & Flags.RADIO));
    widget.set(N('AS'), PDFName.of(states[i]));
  });
}

function writeText(env, node, text) {
  keepFlags(env, node);
  node.dict.set(N('V'), PDFHexString.fromText(text));
  // A stale rich-text value takes precedence over /V in some viewers.
  node.dict.delete(N('RV'));
  const flags = intAttribute(env.ctx, node, 'Ff');
  if (flags & RICH_TEXT) node.dict.set(N('Ff'), env.ctx.obj(flags & ~RICH_TEXT));
  // An old appearance can be shared with a different field.
  for (const widget of node.widgets) widget.delete(N('AP'));
}

/** Sets /V and /I of a drop-down or list box, read as `list`, to `answer`. */
function writeChoice(env, node, list, answer) {
  const { ctx } = env;
  const { values, indexes } = list.write(answer);
  if (values.length === 0) {
    node.dict.delete(N('V'));
    // Without its own, the field would show a value its parent holds.
    if (attribute(ctx, node, 'V') !== undefined) node.dict.set(N('V'), ctx.obj([]));
  } else if (values.length === 1) node.dict.set(N('V'), PDFHexString.fromText(values[0]));
  else node.dict.set(N('V'), ctx.obj(values.map((v) => PDFHexString.fromText(v))));
  if (indexes.length === 0) node.dict.delete(N('I'));
  else node.dict.set(N('I'), ctx.obj([...indexes]));
  for (const widget of node.widgets) widget.delete(N('AP'));
}

// --- Drawing ---------------------------------------------------------------------------------

const textEngine = () => import('./text/index.js');

/** What a text field or drop-down shows: its value, or the name of what is picked. */
function shownText(env, node) {
  if (node.type === 'text') return textValue(env.ctx, node, env.acroForm);
  const v = attribute(env.ctx, node, 'V');
  const first = textOf(v instanceof PDFArray && v.size() ? env.ctx.lookup(v.get(0)) : v);
  return first === undefined ? '' : shownChoice(env.ctx, node, first);
}

/** Only load the text engine when the form's own font cannot show the value. */
async function fallback(env, node, value, tick) {
  const { ctx } = env;
  const widgets = node.widgets.filter((w) => lookBox(ctx, w));
  if (!widgets.length) return;
  // A field emptied has nothing to write, but keeps its background and border.
  if (isBlank(value)) {
    for (const widget of widgets) {
      const box = lookBox(ctx, widget);
      setLook(env, widget, box, frameOps(ctx, widget, box.width, box.height), ctx.obj({}));
    }
    return;
  }
  const { canDraw, createFormCanvas, ensureFonts, layoutParagraphSync } = await textEngine();
  if (!canDraw(value)) throw new UserError('watermark_no_font');
  const multiline = node.type === 'text' && !!(intAttribute(ctx, node, 'Ff') & Flags.MULTILINE);
  const align = ['left', 'center', 'right'][intAttribute(ctx, node, 'Q')] ?? 'left';
  await ensureFonts(value);
  for (const widget of widgets) {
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

/** Draws an edited text field or drop-down: in the form's font, else in one of Usugami's. */
async function drawEdited(env, node, tick) {
  try {
    redrawField(env, node);
    if (node.widgets.every((w) => !lookBox(env.ctx, w) || drawable(env.ctx, normalAppearance(env.ctx, w)))) return;
  } catch {
    // A missing /DA or a letter the form font lacks needs a new appearance.
  }
  await fallback(env, node, shownText(env, node), tick);
}

/** Draws again a field that wasn't filled in, as its form asked. One that can't be drawn keeps its look. */
async function drawUnedited(env, node, tick) {
  try {
    redrawField(env, node);
    return;
  } catch {
    // As below.
  }
  if (!hasValue(env.ctx, node, env.acroForm) || !node.widgets.some((w) => shown(env.ctx, w))) return;
  try {
    await fallback(env, node, shownText(env, node), tick);
  } catch (e) {
    if (e instanceof CancelledError) throw e;
  }
}

/** The font size a field's default appearance asks for; 0 for as big as fits. */
function askedSize(env, node) {
  const da = textOf(attribute(env.ctx, node, 'DA') ?? get(env.ctx, env.acroForm, 'DA'));
  const found = da && /(\d+(?:\.\d+)?)\s+Tf/.exec(da);
  return found ? Number(found[1]) : 0;
}

/** /TI, 0 when there is none; -1 for one that is no place in a list. */
function topIndex(env, node) {
  const v = get(env.ctx, node.dict, 'TI');
  if (!(v instanceof PDFNumber)) return 0;
  const top = Math.trunc(v.asNumber());
  return top >= 0 && top <= INT_MAX ? top : -1;
}

/** What a row shows: one line, however the PDF wrote the name. */
const rowText = (option) => cutInfoText(cleanInfoText(option.label), MAX_ROW);

/** The rows of each widget's window; /TI is the field's, so all start at the row that suits the first. */
function windows(widgets, list, picked, rowHeight, present, positions) {
  const count = list.options.length;
  let from = -1;
  return widgets.map(({ widget, box }) => {
    const visible = Rows.visibleRows(box.height, rowHeight);
    if (from < 0) from = Rows.top(count, visible, Rows.rowAt(positions, present), picked);
    return { widget, box, visible, from, rows: Rows.drawnRows(count, from, visible) };
  });
}

/** A list look's operators: the frame, the highlights and then `text`, the rows, cut off inside the border. */
function listOps(env, window, picked, step, text) {
  const { widget, box: { width, height }, from, rows } = window;
  const inset = contentInset(width, height, lineOf(env.ctx, widget));
  const ops = frameOps(env.ctx, widget, width, height);
  ops.push('q', `${fmt(inset)} ${fmt(inset)} ${fmt(width - 2 * inset)} ${fmt(height - 2 * inset)} re W n`,
    `${HIGHLIGHT.map(fmt).join(' ')} rg`);
  for (let i = 0; i < rows; i++) {
    if (picked.has(from + i)) ops.push(`${fmt(inset)} ${fmt(Rows.rowBottom(height, step, i))} ${fmt(width - 2 * inset)} ${fmt(step)} re f`);
  }
  ops.push(...text(inset), 'Q');
  return ops;
}

/** The list looks in the field's own font. Throws for a row that font can't show. */
function listInFormFont(env, node, list, widgets, picked, size, positions, present) {
  const font = fieldFont(env, node, widgets[0].widget);
  const { bboxHeight, descent } = font.font.metrics;
  const rowHeight = Rows.rowHeight((bboxHeight > 0 ? bboxHeight / 1000 : LINE), 1, size);
  const selected = new Set(picked);
  return windows(widgets, list, picked, rowHeight, present, positions).map((window) => {
    const ops = listOps(env, window, selected, rowHeight, (inset) => {
      const text = [];
      for (let i = 0; i < window.rows; i++) {
        const baseline = Rows.rowBottom(window.box.height, rowHeight, i) - descent * size / 1000;
        text.push(...textOps(font, size, Math.max(ROOM, inset), baseline, rowText(list.options[window.from + i])));
      }
      return text;
    });
    return { ...window, ops, resources: env.ctx.obj({ Font: { [font.name]: font.raw } }) };
  });
}

/**
 * The list looks in Usugami's own fonts. A row no font has is left empty, unless it is picked and
 * in sight: then, and when nothing can be drawn at all, UserError('watermark_no_font').
 */
async function listInOwnFonts(env, list, widgets, picked, size, positions, present, tick) {
  const { canDraw, createFormCanvas, ensureFonts, layoutParagraphSync } = await textEngine();
  const layout = (text) => layoutParagraphSync({ text, base: { size }, width: Infinity });
  const near = picked.length ? Math.min(picked[0], list.options.length - 1) : 0;
  const sample = list.options.slice(near, near + 100).map(rowText).filter((text) => canDraw(text));
  await ensureFonts(['Ag', ...sample].join('\n'), { size });
  const rowHeight = ['Ag', ...sample].reduce((most, text) => Math.max(most, layout(text || 'Ag').height), 0);
  const selected = new Set(picked);
  const looks = [];
  for (const window of windows(widgets, list, picked, rowHeight, present, positions)) {
    await tick();
    const texts = [];
    for (let i = 0; i < window.rows; i++) {
      let text = rowText(list.options[window.from + i]);
      if (!canDraw(text)) {
        if (selected.has(window.from + i) && i < window.visible) throw new UserError('watermark_no_font');
        text = '';
      }
      texts.push(text);
    }
    await ensureFonts(texts.join('\n'), { size });
    const drawn = texts.map((text) => (text ? layout(text) : null));
    const step = drawn.reduce((most, l) => Math.max(most, l?.height ?? 0), 0) || rowHeight;
    const canvas = createFormCanvas(env.doc, window.box.width, window.box.height);
    const ops = listOps(env, window, selected, step, (inset) => {
      drawn.forEach((l, i) => l?.draw(canvas, Math.max(ROOM, inset), window.box.height - Rows.textTop(window.box.height) + i * step));
      return ['/Answer Do'];
    });
    looks.push({ ...window, ops, resources: env.ctx.obj({ XObject: { Answer: canvas.form.ref } }) });
  }
  return looks;
}

/**
 * Gives each widget of a list box a look with the rows that fit, those `picked` highlighted
 * (FormLists.draw), and with `scroll` moves /TI so that the first pick shows. No widget is changed
 * if it throws.
 */
async function drawList(env, node, list, picked, tick, { scroll = false } = {}) {
  const widgets = node.widgets.map((widget) => ({ widget, box: lookBox(env.ctx, widget) })).filter((w) => w.box);
  if (!list.options.length || !widgets.length) return;
  const size = Rows.fontSize(askedSize(env, node));
  const positions = list.options.map((o) => o.at);
  const present = topIndex(env, node);
  let looks;
  try {
    looks = listInFormFont(env, node, list, widgets, picked, size, positions, present);
  } catch {
    try {
      looks = await listInOwnFonts(env, list, widgets, picked, size, positions, present, tick);
    } catch (e) {
      if (e instanceof UserError || e instanceof CancelledError) throw e;
      throw new UserError('watermark_no_font');
    }
  }
  if (scroll) {
    const top = Rows.newTop(positions, present, looks[0].visible, picked);
    if (top !== null) node.dict.set(N('TI'), env.ctx.obj(top));
  }
  for (const { widget, box, ops, resources } of looks) setLook(env, widget, box, ops, resources);
}

/**
 * settleButtons for a form that is about to stop asking viewers for its looks: a button that is on
 * and has no look of its own gets one first, or nobody would draw it and it would be turned off.
 */
function settleWithLooks(env, node, flags) {
  const group = buttonGroupOf(env.ctx, node, flags);
  group?.shown(group.original).forEach((state, i) => {
    const widget = node.widgets[i];
    // A widget with one look for every state keeps it.
    if (state === 'Off' || get(env.ctx, getDict(env.ctx, widget, 'AP'), 'N') instanceof PDFStream) return;
    addMissingLooks(env, node, widget, state, !!(flags & Flags.RADIO));
  });
  settleButtons(env, node);
}

/**
 * A viewer asked to build appearances itself can discard the text drawn here in another font.
 * Honour the request for the other fields before switching it off. `edited` are the numbers of the
 * fields already written.
 */
async function refresh(env, tree, edited, tick) {
  let room = MAX_OPTIONS;
  for (const [id, node] of tree.all.entries()) {
    if (!node.terminal || edited.has(id)) continue;
    await tick();
    const type = typeOf(env, node);
    try {
      const flags = intAttribute(env.ctx, node, 'Ff');
      if (type === FieldType.BUTTON) settleWithLooks(env, node, flags);
      else if (type === FieldType.TEXT && !(flags & PRIVATE)) await drawUnedited(env, node, tick);
      else if (type === FieldType.CHOICE && isDropDown(flags)) {
        keepFlags(env, node);
        await drawUnedited(env, node, tick);
      } else if (type === FieldType.CHOICE) {
        const entries = entriesOf(env, node);
        if (entries > room) continue;
        room -= entries;
        const list = listOf(env, node, flags);
        if (list) await drawList(env, node, list, list.original.picked ?? [], tick);
      }
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      // It keeps what it has.
    }
  }
  env.acroForm.set(N('NeedAppearances'), PDFBool.False);
}

/** The editable copy's name, without its extension. */
export function defaultFilledName(name) {
  return withSuffix(baseName(name), '_filled', 'Filled');
}

const isAnswer = (a) => !!a && (typeof a.words === 'string' || Array.isArray(a.picked));

/**
 * Save a copy with the new values and appearances (fillForm). The original is unchanged. An answer
 * equal to the field's original changes nothing.
 *
 * Throws UserError: 'form_xfa'; 'form_none' (no field to fill, or no changes);
 * 'pdf_process_failed' for an answer for no field offered or one its field doesn't accept, and for
 * a PDF that can't be worked on; 'watermark_no_font' when no font can show an answer. Also
 * PasswordError and CancelledError.
 *
 * @param {{name: string, bytes: Uint8Array, password?: string}} input
 * @param {{changes: Map<number, object>, name?: string}} options answers (engine/form/answers.js)
 *   by field id
 * @param {{signal?: AbortSignal, onProgress?: Function}} [hooks]
 */
export function fillForm(input, { changes, name }, hooks = {}) {
  return guarded(async () => {
    const { env, pages, fields, xfa, tree, tick } = await read(input, hooks);
    if (xfa) throw new UserError('form_xfa');
    if (!fields.length || !changes.size) throw new UserError('form_none');
    const { ctx, acroForm } = env;
    const editable = new Map(fields.map((f) => [f.id, f]));
    // The text fields and drop-downs to draw again, and the list boxes.
    const edited = new Set();
    const texts = [];
    const lists = [];
    let done = 0;
    for (const [id, answer] of changes) {
      await tick();
      const field = editable.get(id);
      if (!field || !isAnswer(answer)) throw new UserError('pdf_process_failed');
      if (!sameAnswer(answer, field.original)) {
        if (!accepts(field, answer)) throw new UserError('pdf_process_failed');
        const node = tree.all[id];
        edited.add(id);
        if (field.kind === 'text') {
          writeText(env, node, answer.words);
          texts.push(node);
        } else if (field.kind === ChoiceKind.CHECK || field.kind === ChoiceKind.RADIO) {
          writeButton(env, node, answer);
        } else {
          const list = listOf(env, node, intAttribute(ctx, node, 'Ff'));
          keepFlags(env, node);
          writeChoice(env, node, list, answer);
          if (field.kind === ChoiceKind.DROP_DOWN) texts.push(node);
          else lists.push({ node, list, picked: isWords(answer) ? [] : answer.picked });
        }
      }
      hooks.onProgress?.(++done, changes.size);
    }
    for (const node of texts) {
      await tick();
      await drawEdited(env, node, tick);
    }
    for (const { node, list, picked } of lists) {
      await tick();
      await drawList(env, node, list, picked, tick, { scroll: true });
    }
    if (getBool(ctx, acroForm, 'NeedAppearances')) await refresh(env, tree, edited, tick);
    await tick();
    const bytes = await savePdf(env.doc);
    checkCancelled(hooks.signal);
    return { name: sanitizeName(name, defaultFilledName(input.name)) + '.pdf', bytes, pageCount: pages.length, type: 'application/pdf' };
  });
}
