// The boxes a field opens to be answered (the app's FormDialogs.kt): the kit's dialog with its
// radio rows, check box rows and text field. Each resolves with an answer of
// engine/form/answers.js, or null when nothing was chosen.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { alertDialog, checkboxRow, radioRows, textField } from '../../core/ui.js';
import { NONE, isWords, picked, tapped, typedAnswer } from '../../engine/form/answers.js';

/** The row "No answer" among a field's options, which count from 0. */
const NONE_ROW = -1;

export const isButtons = (field) => field.kind === 'check' || field.kind === 'radio';

/** What option `i` is called: a button without a name by its place; a blank one of a list is no answer. */
export function optionName(field, i) {
  const { label } = field.options[i];
  if (label !== '') return label;
  return isButtons(field) ? t('form_option', i + 1) : t('form_no_answer');
}

/** A kit row is a radio or check box, so Enter does what Space does. */
export function onEnter(el, run) {
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    run(e.target);
  });
}

/** The rows scroll in a box of their own, which opens with `input`'s row at its top. */
function openAt(rows, input) {
  if (input) rows.scrollTop = input.closest('label').offsetTop;
}

/** Typing a text field's value. `clean` is what the field takes of a text. */
export async function textDialog(field, title, current, clean) {
  const entry = textField({
    label: title, value: current.words, multiline: field.multiline, autocomplete: 'off', spellcheck: false,
    onInput: (text) => {
      const kept = clean(text);
      if (kept !== text) entry.setValue(kept);
    },
  });
  entry.input.dir = 'auto';
  // As the box holds it: it has its own line breaks, and none on one line.
  const shown = entry.input.value;
  const yes = await alertDialog({
    title, message: entry, confirm: t('ok'), dismiss: t('cancel'),
    describe: false, initialFocus: entry.input, canConfirm: () => true,
  });
  // Unchanged text leaves the field as the PDF has it, one longer than its limit too.
  return yes && entry.input.value !== shown ? Object.freeze({ words: clean(entry.input.value) }) : null;
}

/** Several picks of a list box: ticked, then OK. */
async function severalDialog(field, title, current) {
  let draft = current;
  const marked = new Set(isWords(current) ? [] : current.picked);
  const boxes = field.options.map((_, i) => checkboxRow({
    label: h('bdi', null, optionName(field, i)),
    checked: marked.has(i),
    onChange: () => { draft = tapped(field, draft, i); },
  }));
  const rows = h('div', { class: 'form-rows', role: 'group', 'aria-label': title }, boxes);
  onEnter(rows, (input) => input.click());
  const first = boxes[isWords(current) ? 0 : current.picked[0] ?? 0]?.input;
  const closed = alertDialog({
    title: h('bdi', null, title), message: h('div', { class: 'form-pick' }, rows),
    confirm: t('ok'), dismiss: t('cancel'), describe: false, initialFocus: () => first,
  });
  openAt(rows, first);
  return (await closed) ? draft : null;
}

/**
 * The options of a drop-down, list box or group of buttons. A tap on one is the answer; an editable
 * drop-down also has a field to type in, and OK.
 */
export async function pickDialog(field, title, current) {
  if (field.many) return severalDialog(field, title, current);
  let chosen = null;
  // The option an arrow key moved to, which OK takes; typing after it takes its place.
  let moved = null;
  let byKey = false;
  const answerOf = (row) => (row === NONE_ROW ? NONE : picked([row]));
  // As the app's: a list with a blank option has its "No answer" already.
  const none = field.optional && field.options.length > 0
    && (isButtons(field) || field.options.every((o) => o.label !== ''));
  const values = field.options.map((_, i) => i);
  if (none) values.unshift(NONE_ROW);
  const marked = isWords(current) ? undefined : current.picked[0] ?? (none ? NONE_ROW : undefined);
  const rows = radioRows({
    label: title,
    value: marked,
    options: values.map((value) => ({
      value, label: h('bdi', null, value === NONE_ROW ? t('form_no_answer') : optionName(field, value)),
    })),
    onChange: (row) => { moved = row; },
  });
  rows.classList.add('form-rows');

  // What an editable drop-down's text starts as.
  const initial = isWords(current) ? current.words : field.options[current.picked[0]]?.label ?? '';
  const entry = field.words ? textField({
    label: title, value: initial, autocomplete: 'off', spellcheck: false, onInput: () => { moved = null; },
  }) : null;
  if (entry) entry.input.dir = 'auto';
  const shown = entry?.input.value;

  const pick = (row) => {
    // Once: a second tap before the dialog has gone finds it answered.
    if (chosen) return;
    chosen = answerOf(row);
    rows.closest('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
  };
  // A tap chooses, also the choice already made; an arrow key only moves the choice (as Settings').
  rows.addEventListener('click', (e) => {
    const at = rows.inputs.indexOf(e.target);
    if (at >= 0 && !byKey) pick(values[at]);
  });
  rows.addEventListener('keydown', (e) => {
    if (/^Arrow|^Home$|^End$/.test(e.key)) {
      byKey = true;
      setTimeout(() => { byKey = false; });
    } else if (e.key === 'Enter' || e.key === ' ') {
      const at = rows.inputs.indexOf(e.target);
      if (at < 0) return;
      e.preventDefault();
      pick(values[at]);
    }
  });

  const at = values.indexOf(marked);
  // With options to pick from, a keyboard opened for the field would hide them.
  const first = field.options.length ? rows.inputs[Math.max(0, at)] : entry?.input;
  const closed = alertDialog({
    title: h('bdi', null, title),
    message: h('div', { class: 'form-pick' }, entry, field.options.length ? rows : null),
    ...(entry ? { confirm: t('ok'), dismiss: t('cancel'), canConfirm: () => true } : { confirm: t('cancel') }),
    describe: false,
    initialFocus: () => first,
  });
  if (at >= 0) openAt(rows, rows.inputs[at]);
  const yes = await closed;
  if (chosen) return chosen;
  if (!yes || !entry) return null;
  if (moved !== null) return answerOf(moved);
  // Unchanged text keeps the pick, which may not be the first option of that name.
  return entry.input.value === shown ? null : typedAnswer(field, entry.input.value);
}
