// Which buttons of a check box or radio button field go on together, what they are called and which
// is on (the app's core/form/ButtonGroup.kt). Widgets are numbered in the field's /Kids order.
// /Opt never decides the grouping and is never written to /V.
import { ChoiceKind, NONE, choiceEntry, formOption, picked } from './answers.js';
import { isBlank, optionLabel } from './labels.js';

const OFF = 'Off';
/** Whether `name` is a state name that means on. */
const isOn = (name) => typeof name === 'string' && name !== '' && name !== OFF;

/**
 * The buttons of a field (ButtonGroup.read), or null without widgets.
 *
 * One widget is { states, shown, tip } (ButtonWidget): the names of its normal looks (none when /N
 * is missing or is a single stream), its /AS, and its own /TU (null when the widget is the field
 * itself, whose /TU names the field). null and undefined both mean "not there".
 *
 * The group has `entry` (see answers.js), `original` (an answer), and
 * - optionOf(widget): the option the widget stands for;
 * - onName(widget): the state name the widget has when it is on;
 * - value(answer): the field's /V for the answer;
 * - shown(answer): each widget's /AS for it. Radio buttons that share a state name without going on
 *   in unison are told apart here only: the names are never changed.
 *
 * @param {string} kind 'check' or 'radio'
 * @param {Array<{ states: string[], shown?: string|null, tip?: string|null }>} widgets
 * @param {object} [field]
 * @param {Array<string|null>|null} [field.exports] its /Opt, null where an entry can't be read
 * @param {string|null} [field.value] its /V
 * @param {boolean} [field.unison] its RadiosInUnison flag
 * @param {boolean} [field.mustStay] its NoToggleToOff flag
 */
export function readButtonGroup(kind, widgets, { exports = null, value = null, unison = false, mustStay = false } = {}) {
  if (kind !== ChoiceKind.CHECK && kind !== ChoiceKind.RADIO) throw new RangeError('kind');
  const count = widgets.length;
  if (count === 0) return null;
  const radio = kind === ChoiceKind.RADIO;
  const opt = exports != null && exports.length === count ? exports : null;
  const states = widgets.map((widget) => new Set(widget.states.filter(isOn)));
  const all = new Set();
  for (const own of states) for (const name of own) all.add(name);
  const only = all.size === 1 ? all.values().next().value : null;

  // Each widget's own state name; a radio button that has none yet gets a number below.
  const known = widgets.map((widget, i) => {
    const own = states[i];
    const lit = isOn(widget.shown) ? widget.shown : null;
    if (own.size > 0) {
      if (own.has(value)) return value;
      return own.has(widget.shown) ? widget.shown : own.values().next().value;
    }
    if (radio) return lit;
    return only ?? lit ?? (isOn(value) ? value : 'Yes');
  });
  const taken = new Set(known.filter((name) => name !== null));
  const names = known.map((name, i) => {
    if (name !== null) return name;
    let number = i;
    while (taken.has(String(number))) number += count;
    return String(number);
  });

  // One option for each name, or one for each radio button that doesn't go on in unison.
  const options = [];
  const members = [];
  const byName = new Map();
  for (let i = 0; i < count; i++) {
    let option = members.length;
    if (!radio || unison) {
      if (byName.has(names[i])) option = byName.get(names[i]);
      else byName.set(names[i], option);
    }
    if (option === members.length) members.push([]);
    members[option].push(i);
    options.push(option);
  }

  const sources = (i) => [widgets[i].tip, opt?.[i], known[i] !== null ? names[i] : null];
  const seen = new Map();
  const shownOptions = members.map((widgetsOfOption) => {
    let label = '';
    let text = '';
    search: for (const i of widgetsOfOption) {
      for (const raw of sources(i)) {
        if (raw == null) continue;
        const clean = optionLabel(raw);
        if (isBlank(clean)) continue;
        label = clean;
        text = raw;
        break search;
      }
    }
    if (label !== '') {
      const times = (seen.get(label) ?? 0) + 1;
      seen.set(label, times);
      if (times > 1) label = `${label} (${times})`;
    }
    return formOption(label, text);
  });

  // The first of the matching widgets that is lit, else the first of them; -1 for none.
  const lit = (i) => widgets[i].shown === names[i];
  const best = (matches) => {
    let first = -1;
    for (let i = 0; i < count; i++) {
      if (!matches(i)) continue;
      if (lit(i)) return i;
      if (first < 0) first = i;
    }
    return first;
  };
  let selected = -1;
  if (value !== OFF) {
    selected = best((i) => names[i] === value);
    if (selected < 0) selected = best((i) => value != null && value !== '' && opt?.[i] === value);
    if (selected < 0) selected = names.findIndex((_, i) => lit(i));
  }
  const original = selected < 0 ? NONE : picked([options[selected]]);
  // A first mistaken tap can be undone even where a choice, once made, stays.
  const optional = !radio || !mustStay || selected < 0;
  const entry = choiceEntry({ kind, options: shownOptions, many: false, words: false, optional });
  const values = members.map((widgetsOfOption) => names[widgetsOfOption[0]]);

  const checked = (list, i) => {
    if (!Number.isInteger(i) || i < 0 || i >= list.length) throw new RangeError('index');
    return list[i];
  };
  return Object.freeze({
    entry,
    original,
    optionOf: (widget) => checked(options, widget),
    onName: (widget) => checked(names, widget),
    value: (answer) => (answer.picked.length === 0 ? OFF : checked(values, answer.picked[0])),
    shown: (answer) => {
      const on = answer.picked[0];
      return Object.freeze(names.map((name, i) => (options[i] === on ? name : OFF)));
    },
  });
}
