// A drop-down or list box: its options in /Opt order (the Sort flag is for editors, not viewers)
// and its answer (the app's core/form/ChoiceList.kt). One option is { export, label, at }
// (ListOption): the value written to /V, the label shown for it (as the PDF has it) and its place
// in /Opt, counting entries that can't be read, which is what /I and /TI count.
import { ChoiceKind, NONE, choiceEntry, formOption, isWords, picked, words } from './answers.js';
import { optionLabel } from './labels.js';

/** Options read per form in all. A field that would pass it is not offered: its options are never cut short. */
export const MAX_OPTIONS = 100_000;

/** A queue that stays quick however long: taking from the front of an array moves all of it. */
function queues(options, name, value) {
  const map = new Map();
  options.forEach((option, i) => {
    const key = name(option);
    let queue = map.get(key);
    if (!queue) map.set(key, (queue = { items: [], head: 0 }));
    queue.items.push(value(option, i));
  });
  return map;
}

/**
 * The field (ChoiceList.read), or null when there are more than MAX_OPTIONS options, or none and
 * nothing can be typed. It has `options`, `entry` (see answers.js), `original` (an answer) and
 * write(answer), which gives { values, indexes } (ChoiceValue) for an answer the entry accepts:
 * `values` are /V (none: removed; one: a string; more: an array) and `indexes` are /I (none:
 * removed).
 * @param {string} kind 'drop-down' or 'list'
 * @param {Array<{ export: string, label: string, at: number }>} options
 * @param {string[]} values the strings of /V
 * @param {number[]} indexes /I
 * @param {boolean} many the MultiSelect flag (list boxes only)
 * @param {boolean} typing the Edit flag (drop-downs only)
 */
export function readChoiceList(kind, options, values, indexes, many, typing) {
  if (kind !== ChoiceKind.DROP_DOWN && kind !== ChoiceKind.LIST) throw new RangeError('kind');
  const several = Boolean(many) && kind === ChoiceKind.LIST;
  const editable = Boolean(typing) && kind === ChoiceKind.DROP_DOWN;
  if (options.length > MAX_OPTIONS || (options.length === 0 && !editable)) return null;
  const own = Object.freeze(options.map((o) => Object.freeze({ export: o.export, label: o.label, at: o.at })));
  const shown = own.map((o) => formOption(optionLabel(o.label), o.label));
  // A field that already has a blank option has its "No answer": nothing is added.
  const optional = several || editable || shown.every((o) => o.label !== '');
  const entry = choiceEntry({ kind, options: shown, many: several, words: editable, optional });

  const option = (i) => {
    if (!Number.isInteger(i) || i < 0 || i >= own.length) throw new RangeError('option');
    return own[i];
  };
  const write = (answer) => {
    if (isWords(answer)) return choiceValue([answer.words], []);
    const chosen = answer.picked.map(option);
    return choiceValue(chosen.map((o) => o.export), chosen.map((o) => o.at).sort((a, b) => a - b));
  };
  const original = originalAnswer(own, several ? values : values.slice(0, 1), indexes, several);
  return Object.freeze({ options: own, entry, original, write });
}

const choiceValue = (values, indexes) => Object.freeze({ values: Object.freeze(values), indexes: Object.freeze(indexes) });

/**
 * The label shown for the value `value` (ChoiceList.labelFor): of the options that have it as export
 * value, the one /I (`indexes`) names, else the first; `value` itself when none has. For one value:
 * for several, labelsFor.
 * @param {ReadonlyArray<{ export: string, label: string, at: number }>} options
 * @param {string} value
 * @param {number[]} indexes
 * @returns {string}
 */
export function labelFor(options, value, indexes) {
  const named = new Set(indexes);
  let first = null;
  for (const option of options) {
    if (option.export !== value) continue;
    if (named.has(option.at)) return option.label;
    first ??= option;
  }
  return first ? first.label : value;
}

/**
 * The labels shown for `values`, in their order (ChoiceList.labels): as labelFor one by one, except
 * that each value takes its own option of those /I (`indexes`) names, so that two picks with one
 * export value show both their names. One pass over the options, however many are picked.
 * @param {ReadonlyArray<{ export: string, label: string, at: number }>} options
 * @param {string[]} values
 * @param {number[]} indexes
 * @returns {string[]}
 */
export function labelsFor(options, values, indexes) {
  const named = new Set(indexes);
  const chosen = options.filter((o) => named.has(o.at));
  const own = queues(chosen, (o) => o.export, (o) => o.label);
  const first = new Map();
  for (const o of options) if (!first.has(o.export)) first.set(o.export, o.label);
  return Object.freeze(values.map((value) => {
    const queue = own.get(value);
    if (!queue) return first.get(value) ?? value;
    // A blank label is a label: only a queue run out falls back to the first of the named.
    return queue.head < queue.items.length ? queue.items[queue.head++] : queue.items[0];
  }));
}

function originalAnswer(options, values, indexes, several) {
  if (values.length === 0) return NONE;
  const chosen = byIndex(options, values, indexes) ?? byName(options, values);
  if (chosen.length > 0) return picked(chosen.sort((a, b) => a - b));
  return several || values[0] === '' ? NONE : words(values[0]);
}

/** The options /I names, if their export values are exactly `values`, each as often; else null, as /V wins. */
function byIndex(options, values, indexes) {
  if (indexes.length !== values.length) return null;
  const places = new Map();
  options.forEach((option, i) => places.set(option.at, i));
  const left = new Map();
  for (const value of values) left.set(value, (left.get(value) ?? 0) + 1);
  const used = new Set();
  const chosen = [];
  for (const at of indexes) {
    const i = places.get(at);
    if (i === undefined) return null;
    const name = options[i].export;
    const count = left.get(name) ?? 0;
    if (count === 0 || used.has(i)) return null;
    used.add(i);
    left.set(name, count - 1);
    chosen.push(i);
  }
  return chosen;
}

/** Each value's first option not yet taken, by export value, then by label. Values of no option are left out. */
function byName(options, values) {
  const used = new Set();
  const exports = queues(options, (o) => o.export, (_, i) => i);
  const labels = queues(options, (o) => o.label, (_, i) => i);
  // An option taken by one name is dropped from the other's queue when it gets to the front.
  const free = (queue) => {
    while (queue && queue.head < queue.items.length) {
      const i = queue.items[queue.head++];
      if (!used.has(i)) return i;
    }
    return null;
  };
  const chosen = [];
  for (const value of values) {
    const i = free(exports.get(value)) ?? free(labels.get(value));
    if (i === null) continue;
    used.add(i);
    chosen.push(i);
  }
  return chosen;
}
