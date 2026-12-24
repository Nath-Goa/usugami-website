// What a form field is set to, and what a field takes (the app's core/form/FormAnswer.kt). An
// answer is { words: 'text' } (typed text, or a choice field's value that is none of its options)
// or { picked: [0, 2] } (options by number from 0: ascending, no repeats; empty for no answer): a
// string alone can't tell the second option from the typed text "2", nor hold several picks.
//
// An entry says what a field takes: { kind: 'text', multiline, limit } or
// { kind, options: [{ label, text }], many, words, optional }. Any object with those properties
// will do, so the engine's fields are entries. Everything made here is frozen.
import { isBlank } from './labels.js';

/** The kinds of field with options (ChoiceKind). A text field's kind is 'text'. */
export const ChoiceKind = Object.freeze({ CHECK: 'check', RADIO: 'radio', DROP_DOWN: 'drop-down', LIST: 'list' });

/**
 * Typed text as an answer (FormAnswer.Words).
 * @param {string} text
 */
export function words(text) {
  return Object.freeze({ words: text });
}

/**
 * Picked options as an answer (FormAnswer.Picked). The array is copied.
 * @param {number[]} options
 */
export function picked(options) {
  return Object.freeze({ picked: Object.freeze([...options]) });
}

/** No answer (FormAnswer.NONE). */
export const NONE = picked([]);

/**
 * Whether `answer` is typed words and not picks (`is FormAnswer.Words`).
 * @param {{ words?: string, picked?: readonly number[] }} answer
 * @returns {boolean}
 */
export function isWords(answer) {
  return typeof answer.words === 'string';
}

/**
 * Whether two answers are the same (the data classes' equals).
 * @param {object} a an answer
 * @param {object} b an answer
 * @returns {boolean}
 */
export function sameAnswer(a, b) {
  if (isWords(a) || isWords(b)) return a.words === b.words;
  return a.picked.length === b.picked.length && a.picked.every((option, i) => option === b.picked[i]);
}

/**
 * `answer` as one string, which restoreAnswer reads back: "=" and the text, or "0,3", or "" for no
 * answer (FormAnswer.saved).
 * @param {object} answer
 * @returns {string}
 */
export function savedAnswer(answer) {
  return isWords(answer) ? `=${answer.words}` : answer.picked.join(',');
}

/**
 * The answer savedAnswer wrote; null when `saved` is not one it writes (FormAnswer.restore).
 * @param {string} saved
 * @returns {object|null}
 */
export function restoreAnswer(saved) {
  if (saved === '') return NONE;
  if (saved[0] === '=') return words(saved.slice(1));
  const options = [];
  for (const part of saved.split(',')) {
    // Number('') is 0, and an Int of the app ends at 2147483647.
    if (!/^[0-9]+$/.test(part)) return null;
    const option = Number(part);
    if (option > 2147483647 || (options.length && option <= options[options.length - 1])) return null;
    options.push(option);
  }
  return picked(options);
}

/**
 * One thing to pick (FormOption): `label` is cleaned for the screen and may be empty, `text` is as
 * the PDF has it, for drawing.
 * @param {string} label
 * @param {string} text
 */
export function formOption(label, text) {
  return Object.freeze({ label, text });
}

/**
 * A text field holding at most `limit` characters (FormEntry.Words).
 * @param {{ multiline: boolean, limit: number }} field
 */
export function wordsEntry({ multiline, limit }) {
  return Object.freeze({ kind: 'text', multiline, limit });
}

/**
 * Buttons, a drop-down or a list box (FormEntry.Choice). `many` takes several picks, `words` also
 * takes typed text, and only an `optional` field can be left with no answer.
 * @param {{ kind: string, options: Array<{ label: string, text: string }>, many: boolean, words: boolean, optional: boolean }} field
 */
export function choiceEntry({ kind, options, many, words: typing, optional }) {
  const copy = Object.freeze(options.map((o) => formOption(o.label, o.text)));
  return Object.freeze({ kind, options: copy, many, words: typing, optional });
}

/**
 * `text` as a text field takes it (FormEntry.Words.typed): one kind of line break (none on one
 * line), no U+0000, cut at the entry's limit of code points.
 * @param {{ multiline?: boolean, limit: number }} entry
 * @param {string} text
 * @returns {string}
 */
export function typedText(entry, text) {
  const lines = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').replaceAll('\u0000', '');
  const value = entry.multiline ? lines : lines.replaceAll('\n', ' ');
  // As the app, which can't cut at a negative place.
  if (!(entry.limit >= 0)) throw new RangeError('limit');
  if (value.length <= entry.limit) return value;
  let end = 0;
  for (let count = 0; count < entry.limit && end < value.length; count++) end += value.codePointAt(end) > 0xffff ? 2 : 1;
  return value.slice(0, end);
}

/**
 * What typing `text` into an editable drop-down answers (FormEntry.Choice.typed): the first option
 * of that name, else the text.
 * @param {{ options: ReadonlyArray<{ label: string }> }} entry
 * @param {string} text
 */
export function typedAnswer(entry, text) {
  const line = text.replaceAll('\r\n', ' ').replaceAll('\r', ' ').replaceAll('\n', ' ').replaceAll('\u0000', '');
  if (isBlank(line)) return NONE;
  const option = entry.options.findIndex((o) => o.label === line);
  return option >= 0 ? picked([option]) : words(line);
}

/**
 * Whether the field can be set to `answer` (FormEntry.accepts).
 * @param {object} entry
 * @param {object} answer
 * @returns {boolean}
 */
export function accepts(entry, answer) {
  if (entry.kind === 'text') return isWords(answer) && typedText(entry, answer.words) === answer.words;
  if (isWords(answer)) return entry.words && sameAnswer(typedAnswer(entry, answer.words), answer);
  const list = answer.picked;
  if (list.length === 0) return entry.optional;
  if (!entry.many && list.length > 1) return false;
  return list.every((option, i) => Number.isInteger(option) && option >= 0 && option < entry.options.length
    && (i === 0 || list[i - 1] < option));
}

/**
 * The answer after a tap on `option` while the answer is `current` (FormEntry.Choice.tapped).
 * Throws RangeError for an option the field doesn't have.
 * @param {{ options: ReadonlyArray<object>, many: boolean, optional: boolean }} entry
 * @param {object} current an answer
 * @param {number} option
 */
export function tapped(entry, current, option) {
  if (!Number.isInteger(option) || option < 0 || option >= entry.options.length) throw new RangeError('option');
  const before = isWords(current) ? [] : current.picked;
  const at = before.indexOf(option);
  let next;
  // As Kotlin's list minus: the first of them goes.
  if (entry.many) next = at >= 0 ? before.filter((_, i) => i !== at) : [...before, option].sort((a, b) => a - b);
  else next = at >= 0 ? [] : [option];
  // The last pick of a field that must have one stays.
  return picked(next.length === 0 && !entry.optional ? before : next);
}

/**
 * `answer` as the screen shows it, one pick on each line; '' for no answer (FormEntry.Choice.shown).
 * A button without a name is `unnamed`, given its place from 1. A blank option of a list stands for
 * no answer, so it shows nothing.
 * @param {{ kind: string, options: ReadonlyArray<{ label: string }> }} entry
 * @param {object} answer
 * @param {(place: number) => string} unnamed
 * @returns {string}
 */
export function shownAnswer(entry, answer, unnamed) {
  if (isWords(answer)) return answer.words;
  const buttons = entry.kind === ChoiceKind.CHECK || entry.kind === ChoiceKind.RADIO;
  const lines = [];
  for (const i of answer.picked) {
    // Only a place in the list: not options['length'] or a negative number.
    if (!Number.isInteger(i) || i < 0 || i >= entry.options.length) continue;
    const { label } = entry.options[i];
    if (label !== '') lines.push(label);
    else if (buttons) lines.push(unnamed(i + 1));
  }
  return lines.join('\n');
}
