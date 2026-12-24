// Fill PDF form's logic, in Node, no browser and no PDF library: engine/form/. Each of the app's
// tests of core/form (FormAnswerTest, ButtonGroupTest, ChoiceListTest, ListBoxLayoutTest,
// WidgetLookTest, FieldRulesTest) under its own name with the same inputs and expected values, then
// what only JavaScript can get wrong: frozen answers and untouched arguments, hostile numbers,
// 32-bit floats, long lists, and labels.js beside docinfo.js's copy of InfoText.
//
//   node tests/form-logic.test.mjs
import { assert } from './harness.mjs';
import * as A from '../site/app/js/engine/form/answers.js';
import { readButtonGroup } from '../site/app/js/engine/form/button-group.js';
import * as C from '../site/app/js/engine/form/choice-list.js';
import * as L from '../site/app/js/engine/form/list-layout.js';
import * as R from '../site/app/js/engine/form/field-rules.js';
import * as W from '../site/app/js/engine/form/widget-look.js';
import { MAX_OPTION_LABEL, cleanLabel, isBlank, optionLabel } from '../site/app/js/engine/form/labels.js';
import { cleanInfoText, cutInfoText } from '../site/app/js/engine/docinfo.js';

const started = Date.now();
let count = 0;
async function test(name, fn) {
  const t = Date.now();
  await fn();
  count++;
  console.log(`ok - ${name} (${Date.now() - t} ms)`);
}
const show = (v) => JSON.stringify(v, (_, x) => (Object.is(x, -0) ? '-0' : Number.isNaN(x) ? 'NaN' : x));
const eq = (expected, actual, what = 'value') => assert(show(actual) === show(expected), `${what}: expected ${show(expected)}, got ${show(actual)}`);
const yes = (value, what = 'value') => assert(value === true, `${what}: expected true, got ${value}`);
const no = (value, what = 'value') => assert(value === false, `${what}: expected false, got ${value}`);
const isNull = (value, what = 'value') => assert(value === null, `${what}: expected null, got ${show(value)}`);
function throws(fn, what = 'call') {
  let error = null;
  try { fn(); } catch (e) { error = e; }
  assert(error instanceof RangeError, `${what}: expected a RangeError, got ${error}`);
}
/** Whether `value` and everything in it is frozen (functions aside). */
function frozen(value, what) {
  if (value === null || typeof value !== 'object') return;
  assert(Object.isFrozen(value), `${what} is not frozen`);
  for (const key of Object.keys(value)) frozen(value[key], `${what}.${key}`);
}

const picked = (...options) => A.picked(options);
const words = (text) => A.words(text);
const range = (n) => Array.from({ length: n }, (_, i) => i);

// =================================================================================================
// FormAnswerTest
// =================================================================================================

const choice = (labels, { kind = A.ChoiceKind.DROP_DOWN, many = false, words: typing = false, optional = true } = {}) =>
  A.choiceEntry({ kind, options: labels.map((l) => A.formOption(l, l)), many, words: typing, optional });

await test('answersSurviveSaving', () => {
  for (const answer of [words('Asha'), words(''), words('2'), words('=x'), words('0,3'), words('a\nb'), picked(2), picked(0, 3, 17), A.NONE]) {
    eq(answer, A.restoreAnswer(A.savedAnswer(answer)), A.savedAnswer(answer));
    yes(A.sameAnswer(answer, A.restoreAnswer(A.savedAnswer(answer))));
  }
  eq('=2', A.savedAnswer(words('2')));
  eq('==x', A.savedAnswer(words('=x')));
  eq('0,3', A.savedAnswer(picked(0, 3)));
  eq('', A.savedAnswer(A.NONE));
});

await test('aDamagedDraftIsNoAnswer', () => {
  for (const saved of ['x', '1,,2', '2,1', '1,1', '-1', '+1', '1,', ',1', ' 1', '99999999999', '\u0661']) {
    isNull(A.restoreAnswer(saved), saved);
  }
});

await test('typedTextKeepsItsLimitWithoutSplittingCharacters', () => {
  const short = A.wordsEntry({ multiline: false, limit: 3 });
  eq('A\uD83D\uDE00B', A.typedText(short, 'A\uD83D\uDE00BC'));
  eq('A B', A.typedText(short, 'A\r\nBC'));
  eq('A\nB', A.typedText(A.wordsEntry({ multiline: true, limit: 3 }), 'A\r\nBC'));
  const long = A.wordsEntry({ multiline: false, limit: 2147483647 });
  eq('a b c d', A.typedText(long, 'a\rb\nc\u0000 d'));
  eq('a\nb\nc', A.typedText(A.wordsEntry({ multiline: true, limit: 2147483647 }), 'a\rb\r\nc'));
});

await test('tappingPicksOneAndTurnsOffOnlyWhereAllowed', () => {
  const optional = choice(['A', 'B']);
  eq(picked(1), A.tapped(optional, A.NONE, 1));
  eq(picked(0), A.tapped(optional, picked(1), 0));
  eq(A.NONE, A.tapped(optional, picked(1), 1));
  eq(picked(0), A.tapped(optional, words('other'), 0));
  const stays = choice(['A', 'B'], { optional: false });
  eq(picked(1), A.tapped(stays, picked(1), 1));
  eq(picked(0), A.tapped(stays, picked(1), 0));
  throws(() => A.tapped(stays, A.NONE, 2));
});

await test('tappingAListOfManyAddsAndRemoves', () => {
  const list = choice(['A', 'B', 'C'], { kind: A.ChoiceKind.LIST, many: true });
  const two = A.tapped(list, A.tapped(list, A.NONE, 2), 0);
  eq(picked(0, 2), two);
  eq(picked(0, 1, 2), A.tapped(list, two, 1));
  eq(picked(2), A.tapped(list, two, 0));
  eq(A.NONE, A.tapped(list, picked(2), 2));
});

await test('typedWordsThatNameAnOptionPickIt', () => {
  const city = choice(['Pune', 'New Delhi', 'Pune'], { words: true });
  eq(picked(0), A.typedAnswer(city, 'Pune'));
  eq(picked(1), A.typedAnswer(city, 'New\r\nDelhi'));
  eq(words('pune'), A.typedAnswer(city, 'pune'));
  eq(words('Navi Mumbai East'), A.typedAnswer(city, 'Navi\nMumbai\u0000\rEast'));
  eq(A.NONE, A.typedAnswer(city, ''));
  eq(A.NONE, A.typedAnswer(city, '  \r\n\u0000 '));
});

await test('acceptsOnlyWhatTheFieldCanHold', () => {
  const single = choice(['A', 'B']);
  yes(A.accepts(single, picked(1)));
  yes(A.accepts(single, A.NONE));
  no(A.accepts(single, picked(2)));
  no(A.accepts(single, picked(-1)));
  no(A.accepts(single, picked(0, 1)));
  no(A.accepts(single, words('C')));
  no(A.accepts(choice(['A'], { optional: false }), A.NONE));

  const many = choice(['A', 'B', 'C'], { kind: A.ChoiceKind.LIST, many: true });
  yes(A.accepts(many, picked(0, 2)));
  no(A.accepts(many, picked(2, 0)));
  no(A.accepts(many, picked(1, 1)));
  no(A.accepts(many, picked(1, 3)));

  const editable = choice(['A'], { words: true });
  yes(A.accepts(editable, words('C')));
  no(A.accepts(editable, words('A')), 'The name of an option is a pick');
  no(A.accepts(editable, words(' ')));
  no(A.accepts(editable, words('a\nb')));

  const text = A.wordsEntry({ multiline: false, limit: 2 });
  yes(A.accepts(text, words('ab')));
  yes(A.accepts(text, words('')));
  no(A.accepts(text, words('abc')));
  no(A.accepts(text, words('\n')));
  no(A.accepts(text, A.NONE));
});

await test('answersAreShownByName', () => {
  const unnamed = (n) => `Option ${n}`;
  const radio = choice(['Yes', ''], { kind: A.ChoiceKind.RADIO });
  eq('Yes', A.shownAnswer(radio, picked(0), unnamed));
  eq('Option 2', A.shownAnswer(radio, picked(1), unnamed));
  eq('', A.shownAnswer(radio, A.NONE, unnamed));
  const list = choice(['', 'Mon', 'Tue'], { kind: A.ChoiceKind.LIST, many: true });
  eq('Mon\nTue', A.shownAnswer(list, picked(1, 2), unnamed));
  eq('', A.shownAnswer(list, picked(0), unnamed), 'A blank option is no answer');
  eq('typed', A.shownAnswer(list, words('typed'), unnamed));
});

// =================================================================================================
// ButtonGroupTest
// =================================================================================================

const widget = (states = [], { shown = 'Off', tip = null } = {}) => ({ states, shown, tip });
const radio = (widgets, field = {}) => readButtonGroup(A.ChoiceKind.RADIO, widgets, field);
const check = (widgets, field = {}) => readButtonGroup(A.ChoiceKind.CHECK, widgets, field);
const labels = (group) => group.entry.options.map((o) => o.label);
const tap = (group, current, option) => A.tapped(group.entry, current, option);

await test('radioPicksOneAndTurnsTheOthersOff', () => {
  const group = radio([widget(['a', 'Off']), widget(['b']), widget(['c'])], { value: 'a' });
  eq(['a', 'b', 'c'], labels(group));
  eq(picked(0), group.original);
  eq(A.ChoiceKind.RADIO, group.entry.kind);
  no(group.entry.many);
  no(group.entry.words);
  eq('b', group.value(picked(1)));
  eq(['Off', 'b', 'Off'], group.shown(picked(1)));
  eq('Off', group.value(A.NONE));
  eq(['Off', 'Off', 'Off'], group.shown(A.NONE));
  eq(1, group.optionOf(1));
  eq('b', group.onName(1));
  isNull(radio([]));
});

await test('noToggleToOffKeepsAChoiceButLetsAFirstOneBeUndone', () => {
  const widgets = [widget(['a']), widget(['b'])];
  const chosen = radio(widgets, { value: 'b', mustStay: true });
  no(chosen.entry.optional);
  eq(picked(1), tap(chosen, chosen.original, 1));
  const empty = radio(widgets, { mustStay: true });
  yes(empty.entry.optional);
  eq(A.NONE, tap(empty, picked(1), 1));
  yes(radio(widgets, { value: 'b' }).entry.optional);
  yes(check(widgets, { value: 'a', mustStay: true }).entry.optional);
});

await test('radiosInUnisonGoOnTogether', () => {
  const group = radio([widget(['x']), widget(['y']), widget(['x'], { tip: 'Both ends' })], { unison: true });
  eq(['x', 'y'], labels(group), 'The first widget that gives a label: its state name');
  eq(0, group.optionOf(2));
  eq(['x', 'Off', 'x'], group.shown(picked(0)));
  eq('y', group.value(picked(1)));
  eq(['Off', 'y', 'Off'], group.shown(picked(1)));
});

await test('radiosSharingANameWithoutUnisonAreSeparate', () => {
  const widgets = [widget(['yes']), widget(['yes'])];
  const group = radio(widgets);
  eq(['yes', 'yes (2)'], labels(group));
  eq('yes', group.value(picked(1)));
  eq(['Off', 'yes'], group.shown(picked(1)));
  // Reading it back: /V names both, /AS says which.
  const again = radio([widget(['yes']), widget(['yes'], { shown: 'yes' })], { value: 'yes' });
  eq(picked(1), again.original);
  eq(picked(0), radio(widgets, { value: 'yes' }).original, 'Without a lit one, the first');
});

await test('sharedExportTextsStaySeparateAndAreNumbered', () => {
  const group = radio([widget(['0']), widget(['1']), widget(['2'])], { exports: ['Yes', 'Yes', 'No'], value: '1' });
  eq(['Yes', 'Yes (2)', 'No'], labels(group));
  eq(['Yes', 'Yes', 'No'], group.entry.options.map((o) => o.text));
  eq(picked(1), group.original);
  eq('2', group.value(picked(2)));
  eq(['Off', '1', 'Off'], group.shown(picked(1)));
});

await test('numbersAsExportTextsNeverMoveTheChoice', () => {
  const widgets = [widget(['0'], { shown: '0' }), widget(['1']), widget(['2'])];
  const group = radio(widgets, { exports: ['1', '2', '3'], value: '0' });
  eq(picked(0), group.original);
  eq('0', group.value(group.original));
  eq(['0', 'Off', 'Off'], group.shown(group.original));
});

await test('aCheckBoxWithSeveralStatesIsAGroupThatClears', () => {
  const group = check([widget(['S']), widget(['L'], { shown: 'L' })], { value: 'L' });
  eq(A.ChoiceKind.CHECK, group.entry.kind);
  eq(['S', 'L'], labels(group));
  eq(picked(1), group.original);
  yes(group.entry.optional);
  eq(picked(0), tap(group, picked(1), 0));
  eq(A.NONE, tap(group, picked(0), 0));
  eq(['S', 'Off'], group.shown(picked(0)));
  eq('Off', group.value(A.NONE));
});

await test('checkBoxesWithTheSameStateAreOne', () => {
  const group = check([widget(['Yes']), widget(['Yes'])], { value: 'Yes' });
  eq(1, group.entry.options.length);
  eq(picked(0), group.original);
  eq(['Yes', 'Yes'], group.shown(picked(0)));
  eq(['Off', 'Off'], group.shown(A.NONE));
});

await test('offInVWinsOverALitWidget', () => {
  const group = radio([widget(['a'], { shown: 'a' }), widget(['b'])], { value: 'Off' });
  eq(A.NONE, group.original);
});

await test('aMissingOrUnknownValueFallsBackToTheLitWidget', () => {
  const widgets = [widget(['a']), widget(['b'], { shown: 'b' })];
  eq(picked(1), radio(widgets).original);
  eq(picked(1), radio(widgets, { value: 'nothing' }).original);
  eq(A.NONE, radio([widget(['a']), widget(['b'])], { value: 'nothing' }).original);
});

await test('aValueThatIsAnExportTextIsFound', () => {
  const widgets = [widget(['0']), widget(['1']), widget(['2'])];
  eq(picked(1), radio(widgets, { exports: ['Red', 'Green', 'Blue'], value: 'Green' }).original);
  const lit = [widget(['0']), widget(['1']), widget(['2'], { shown: '2' })];
  eq(picked(2), radio(lit, { exports: ['Red', 'Green', 'Green'], value: 'Green' }).original, 'The lit one of those with the text');
});

await test('aWidgetsOwnNameComesFromVThenAsThenTheFirstState', () => {
  const widgets = [widget(['a', 'b']), widget(['c', 'd'], { shown: 'd' }), widget(['e', 'f']), widget(['', 'Off', 'g'])];
  const group = radio(widgets, { value: 'b' });
  eq(['b', 'd', 'e', 'g'], widgets.map((_, i) => group.onName(i)));
  eq(picked(0), group.original);
});

await test('buttonsWithNoLookGetFreeNames', () => {
  const group = radio([widget(), widget(), widget(['1'])]);
  // Index 0 is free; index 1 is a sibling's name, so the next free number is 1 + 3.
  eq(['0', '4', '1'], range(3).map((i) => group.onName(i)));
  eq(['', '', '1'], labels(group), 'Made-up names are no labels');
  eq('4', group.value(picked(1)));
  eq(['Off', '4', 'Off'], group.shown(picked(1)));
  // /AS is kept where it names something, and a made-up name keeps clear of it.
  const lit = radio([widget(), widget([], { shown: '0' })]);
  eq(['2', '0'], range(2).map((i) => lit.onName(i)));
  eq(['', '0'], labels(lit));
  eq(picked(1), lit.original);
  // A tip or an /Opt text still names a button with no look.
  const named = radio([widget([], { tip: 'Left' }), widget()], { exports: ['l', 'Right'] });
  eq(['Left', 'Right'], labels(named));
});

await test('labelsAreTheTipThenTheOptTextThenTheStateName', () => {
  const widgets = [widget(['a'], { tip: ' First\r\nchoice ' }), widget(['b'], { tip: '  ' }), widget(['c'])];
  const group = radio(widgets, { exports: ['One', 'Two', null] });
  eq(['First choice', 'Two', 'c'], labels(group));
  eq(' First\r\nchoice ', group.entry.options[0].text);
  eq(200, labels(radio([widget(['a'], { tip: 'x'.repeat(500) })]))[0].length);
  const repeated = radio([widget(['a'], { tip: 'T' }), widget(['b'], { tip: 'T' }), widget(['c'], { tip: 'T' })]);
  eq(['T', 'T (2)', 'T (3)'], labels(repeated));
  const unison = radio([widget([], { shown: 'n' }), widget(['n'], { tip: 'Named' })], { unison: true });
  eq(['n'], labels(unison), 'The first widget that gives a label');
});

await test('optListOfTheWrongLengthIsIgnored', () => {
  const widgets = [widget(['0']), widget(['1'])];
  const group = radio(widgets, { exports: ['Red', 'Green', 'Blue'], value: 'Green' });
  eq(['0', '1'], labels(group));
  eq(A.NONE, group.original);
});

await test('aSingleBoxKeepsItsOwnState', () => {
  const accepted = check([widget(['Accepted'])]);
  eq('Accepted', accepted.value(picked(0)));
  eq(A.NONE, accepted.original);
  eq('Yes', check([widget()]).value(picked(0)));
  // With no look: the field's only known state, else /AS, else /V.
  const shared = check([widget(), widget(['Only'])]);
  eq(['Only', 'Only'], shared.shown(picked(0)));
  eq('On', check([widget([], { shown: 'On' })], { value: 'Other' }).onName(0));
  const kept = check([widget()], { value: 'Agreed' });
  eq('Agreed', kept.onName(0));
  eq(picked(0), kept.original);
  eq('Yes', check([widget([], { shown: null })], { value: 'Off' }).onName(0));
});

await test('manyButtonsAreReadInOrder', () => {
  const group = radio(range(10_000).map(() => widget()));
  eq(10_000, group.entry.options.length);
  eq('9999', group.value(picked(9999)));
});

// =================================================================================================
// ChoiceListTest
// =================================================================================================

const option = (exportValue, label, at) => ({ export: exportValue, label, at });
/** Options whose export value and label are the same text, at their own places. */
const plain = (...texts) => texts.map((text, i) => option(text, text, i));
const pairs = (...list) => list.map(([e, l], i) => option(e, l, i));
const countries = pairs(['IN', 'India'], ['XX', 'Elsewhere'], ['XX', 'Unknown'], ['FR', 'France']);

function list(options, values = [], { indexes = [], many = false, words: typing = false, kind } = {}) {
  const k = kind ?? (typing ? A.ChoiceKind.DROP_DOWN : A.ChoiceKind.LIST);
  const read = C.readChoiceList(k, options, values, indexes, many, typing);
  assert(read !== null, 'no list');
  return read;
}
const written = (values, indexes, value) => eq({ values, indexes }, value, 'written');
const DROP = A.ChoiceKind.DROP_DOWN;
const LIST = A.ChoiceKind.LIST;

await test('exportValuesAndLabelsStayPaired', () => {
  const l = list(countries, ['FR'], { kind: DROP });
  eq(['India', 'Elsewhere', 'Unknown', 'France'], labels(l));
  eq(picked(3), l.original);
  written(['IN'], [0], l.write(picked(0)));
  eq('France', C.labelFor(countries, 'FR', []));
  eq('ZZ', C.labelFor(countries, 'ZZ', []));
});

await test('positionsCountTheEntriesThatCantBeRead', () => {
  const options = [option('a', 'A', 1), option('b', 'B', 4)];
  written(['b'], [4], list(options).write(picked(1)));
  eq(picked(1), list(options, ['b'], { indexes: [4] }).original);
  eq(picked(1), list(options, ['b'], { indexes: [2] }).original, 'An /I no option is at is set aside');
});

await test('twoLabelsWithOneExportValueAreToldApartByIndex', () => {
  eq(picked(2), list(countries, ['XX'], { indexes: [2] }).original);
  eq(picked(1), list(countries, ['XX']).original);
  eq('Unknown', C.labelFor(countries, 'XX', [2]));
  eq('Elsewhere', C.labelFor(countries, 'XX', []));
  eq('Elsewhere', C.labelFor(countries, 'XX', [3]));
  written(['XX'], [2], list(countries).write(picked(2)));
  eq(picked(1, 2), list(countries, ['XX', 'XX'], { many: true }).original);
  eq(picked(1, 2), list(countries, ['XX', 'XX'], { indexes: [1, 2], many: true }).original);
});

await test('theValueWinsOverADifferentIndex', () => {
  eq(picked(3), list(countries, ['FR'], { indexes: [0] }).original);
  eq(picked(0, 3), list(countries, ['IN', 'FR'], { indexes: [0, 1], many: true }).original);
  // Each value as often as /V has it.
  eq(picked(0, 1), list(countries, ['IN', 'XX'], { indexes: [1, 2], many: true }).original);
  eq(picked(1), list(countries, ['XX'], { indexes: [1, 2] }).original);
});

await test('anIndexAloneIsNoAnswer', () => {
  eq(A.NONE, list(countries, [], { indexes: [0] }).original);
});

await test('aValueIsFoundByItsLabelWhenNoExportValueMatches', () => {
  eq(picked(3), list(countries, ['France']).original);
  const crossed = pairs(['a', 'b'], ['b', 'c']);
  eq(picked(1), list(crossed, ['b']).original, 'Export values come first');
  eq(picked(0, 1), list(crossed, ['b', 'b'], { many: true }).original);
});

await test('aValueNotInTheListIsShownButNotOffered', () => {
  const single = list(countries, ['Atlantis'], { kind: DROP });
  eq(words('Atlantis'), single.original);
  eq('Atlantis', A.shownAnswer(single.entry, single.original, () => ''));
  no(A.accepts(single.entry, single.original));
  yes(A.accepts(single.entry, picked(0)));
  const editable = list(countries, ['Atlantis'], { words: true });
  yes(A.accepts(editable.entry, editable.original));

  eq(picked(0), list(countries, ['Atlantis', 'IN'], { many: true }).original);
  eq(A.NONE, list(countries, ['Atlantis'], { many: true }).original);
  eq(A.NONE, list(countries, ['']).original, 'An empty /V is no answer');
  eq(picked(3), list(countries, ['FR', 'IN']).original, 'Only the first value of a single choice');
});

await test('typedWordsHaveNoIndex', () => {
  const editable = list(countries, [], { words: true });
  yes(editable.entry.words);
  eq(words('Narnia'), A.typedAnswer(editable.entry, 'Narnia'));
  eq(picked(3), A.typedAnswer(editable.entry, 'France'));
  written(['Narnia'], [], editable.write(words('Narnia')));
});

await test('severalPicksAreSortedAndWrittenAsAList', () => {
  const days = list(plain('Mon', 'Tue', 'Wed'), ['Wed', 'Mon'], { many: true });
  yes(days.entry.many);
  eq(picked(0, 2), days.original);
  written(['Mon', 'Wed'], [0, 2], days.write(days.original));
  written(['Tue'], [1], days.write(picked(1)));
});

await test('multiSelectIsForListBoxesAndTypingForDropDowns', () => {
  no(list(countries, [], { many: true, kind: DROP }).entry.many);
  no(list(countries, [], { words: true, kind: LIST }).entry.words);
  no(list(countries).entry.many);
});

await test('noAnswerWritesNothing', () => {
  const l = list(countries, ['IN']);
  yes(l.entry.optional);
  written([], [], l.write(A.NONE));
});

await test('aBlankOptionIsTheNoAnswer', () => {
  const options = pairs(['', ' '], ['a', 'A']);
  const single = list(options, ['a']);
  no(single.entry.optional);
  eq(2, single.entry.options.length, 'Nothing is added');
  no(A.accepts(single.entry, A.NONE));
  yes(A.accepts(single.entry, picked(0)));
  written([''], [0], single.write(picked(0)));
  eq(picked(0), list(options, ['']).original);
  // Several picks and typed text can always be cleared.
  yes(list(options, [], { many: true }).entry.optional);
  yes(list(options, [], { words: true }).entry.optional);
  // A blank export value with a name is an option like the others.
  yes(list(pairs(['', 'None of these'])).entry.optional);
});

await test('anEmptyListCantBeFilledUnlessTyped', () => {
  isNull(C.readChoiceList(LIST, [], [], [], false, false));
  isNull(C.readChoiceList(LIST, [], [], [], false, true));
  isNull(C.readChoiceList(DROP, [], [], [], false, false));
  const typed = list([], ['Pune'], { words: true });
  eq(words('Pune'), typed.original);
  eq(words('Goa'), A.typedAnswer(typed.entry, 'Goa'));
});

await test('labelsAreCleanedForTheScreenAndKeptForDrawing', () => {
  const long = 'x'.repeat(300);
  const options = list(pairs(['1', ' Two\r\nlines '], ['2', long])).entry.options;
  eq('Two lines', options[0].label);
  eq(' Two\r\nlines ', options[0].text);
  eq(200, options[1].label.length);
  eq(long, options[1].text);
});

await test('tenThousandOptionsReadInOrder', () => {
  const options = range(10_000).map((i) => option(`v${i}`, `Option ${i}`, i));
  const values = range(10_000).map((i) => `v${9_999 - i}`);
  const l = list(options, values, { many: true });
  eq(range(10_000), l.original.picked);
  eq('Option 9999', l.entry.options.at(-1).label);
  eq('v9999', l.write(l.original).values.at(-1));
  yes(A.accepts(l.entry, l.original));
});

await test('aListOverTheLimitIsNotOffered', () => {
  const full = range(C.MAX_OPTIONS).map((i) => option('v', 'v', i));
  assert(C.readChoiceList(LIST, full, [], [], false, false) !== null, 'the full list is offered');
  const over = [...full, option('v', 'v', full.length)];
  isNull(C.readChoiceList(LIST, over, [], [], false, false));
  isNull(C.readChoiceList(DROP, over, [], [], false, true));
});

await test('eachPickIsShownWithItsOwnName', () => {
  const options = [option('1', 'Canada', 0), option('1', 'United States', 1), option('2', 'Peru', 3)];
  eq(['United States'], C.labelsFor(options, ['1'], [1]));
  eq(['Canada', 'United States'], C.labelsFor(options, ['1', '1'], [0, 1]));
  eq(['Canada', 'Peru'], C.labelsFor(options, ['1', '2'], []));
  eq(['United States', 'typed'], C.labelsFor(options, ['1', 'typed'], [1, 99, -1]));
});

// =================================================================================================
// ListBoxLayoutTest
// =================================================================================================

await test('theListScrollsToTheFirstPick', () => {
  // Rows 3..7 show: a pick among them leaves the list where it is, one outside them moves it.
  eq(3, L.top(20, 5, 3, [3]));
  eq(3, L.top(20, 5, 3, [7, 12]));
  eq(8, L.top(20, 5, 3, [8]));
  eq(2, L.top(20, 5, 3, [2]));
  eq(15, L.top(20, 5, 0, [19]), 'No further than the end');
  eq(3, L.top(20, 5, 3, []));
  // A bad /TI.
  eq(1, L.top(20, 5, -2, [1]));
  eq(0, L.top(20, 5, 99, []));
  eq(10, L.top(20, 5, 19, [10]));
  // Short lists never scroll.
  eq(0, L.top(3, 5, 2, [2]));
  eq(0, L.top(3, 5, 2, []));
  eq(0, L.top(0, 5, 0, []));
});

await test('wholeRowsFitAndAtLeastOne', () => {
  eq(3, L.visibleRows(40, 12));
  eq(2, L.visibleRows(39, 12));
  eq(1, L.visibleRows(8, 12));
  eq(1, L.visibleRows(0, 12));
  eq(1, L.visibleRows(40, 0));
  eq(1, L.visibleRows(NaN, 12));
});

await test('aDamagedFontSizeIsTheUsualOne', () => {
  eq(9, L.fontSize(9));
  for (const bad of [0, -1, 5000, NaN, Infinity]) eq(12, L.fontSize(bad), `${bad}`);
});

await test('rowsRunDownFromTheTop', () => {
  eq(12, L.rowHeight(5, 5, 12));
  eq(6, L.drawnRows(20, 0, 5));
  eq(5, L.drawnRows(20, 15, 5));
  eq(3, L.drawnRows(3, 0, 5));
  eq(0, L.drawnRows(0, 0, 5));
  eq(1, L.drawnRows(1, 0, 2147483647));
  eq(500, L.drawnRows(100_000, 0, 2147483647));
  eq(48, L.textTop(50));
  eq(36, L.rowBottom(50, 12, 0));
  eq(12, L.rowBottom(50, 12, 2));
});

await test('theTopIndexCountsEveryEntry', () => {
  // Entries 1 and 3 of /Opt can't be read, so rows 0..4 are at these places.
  const at = [0, 2, 4, 5, 6];
  eq(1, L.rowAt(at, 2));
  eq(2, L.rowAt(at, 3), 'A skipped entry: the next row');
  eq(5, L.rowAt(at, 7));
  eq(-1, L.rowAt(at, -1));
  // Two rows show.
  isNull(L.newTop(at, 2, 2, [2]));
  isNull(L.newTop(at, 3, 2, [2]), 'A skipped entry already shows the pick');
  eq(5, L.newTop(at, 0, 2, [4]));
  eq(4, L.newTop(at, 0, 2, [2]));
  eq(0, L.newTop(at, 99, 2, []));
  eq(0, L.newTop(at, -4, 2, []));
  isNull(L.newTop(at, 0, 2, []));
});

// =================================================================================================
// WidgetLookTest
// =================================================================================================

await test('onlyQuarterTurnsCount', () => {
  for (const [given, turn] of [[0, 0], [90, 90], [180, 180], [270, 270], [360, 0], [-90, 270], [450, 90], [45, 0], [-1, 0]]) {
    eq(turn, W.rotation(given), `${given}`);
  }
  eq(0, W.rotation(-2147483648));
});

await test('aQuarterTurnSwapsTheSides', () => {
  eq([100, 20], W.box(100, 20, 0));
  eq([20, 100], W.box(100, 20, 90));
  eq([100, 20], W.box(100, 20, 180));
  eq([20, 100], W.box(100, 20, 270));
  isNull(W.box(0, 20, 0));
  isNull(W.box(Infinity, 20, 0));
  isNull(W.box(100, NaN, 0));
});

await test('theBorderStaysInsideTheBox', () => {
  eq(0.5, W.borderInset(100, 20, Math.fround(0.2)));
  eq(0.5, W.borderInset(100, 20, 1));
  eq(3, W.borderInset(100, 20, 6));
  isNull(W.borderInset(100, 20, 0));
  isNull(W.borderInset(100, 20, -2));
  isNull(W.borderInset(100, 20, NaN));
  isNull(W.borderInset(100, 20, 40));
  eq(1, W.contentInset(100, 20, 0));
  eq(3, W.contentInset(100, 20, 3));
  eq(0, W.contentInset(100, 20, 30));
  eq(0, W.contentInset(1, 20, 0));
});

await test('coloursThatCantBeReadAreIgnored', () => {
  eq([0.5], W.colour([0.5]));
  eq([0, 1, 0], W.colour([0, 1, 0]));
  eq([0, 0, 0, 1], W.colour([0, 0, 0, 1]));
  isNull(W.colour([]));
  isNull(W.colour([0, 0]));
  isNull(W.colour([0, null, 0]));
  isNull(W.colour([2]));
  isNull(W.colour([NaN]));
});

// =================================================================================================
// FieldRulesTest
// =================================================================================================

const { Flags, FieldType } = R;

await test('flagsAreTheOnesOfThePdfStandard', () => {
  // ISO 32000 numbers the bits from 1.
  const bits = {
    READ_ONLY: 1, MULTILINE: 13, PASSWORD: 14, FILE_SELECT: 21, NO_TOGGLE_TO_OFF: 15, RADIO: 16,
    PUSH_BUTTON: 17, RADIOS_IN_UNISON: 26, COMBO: 18, EDIT: 19, MULTI_SELECT: 22,
  };
  eq(Object.keys(Flags).length, Object.keys(bits).length);
  for (const [name, bit] of Object.entries(bits)) eq(2 ** (bit - 1), Flags[name], name);
});

await test('readOnlyPasswordSignatureAndPushButtonsAreLeftOut', () => {
  for (const type of [FieldType.TEXT, FieldType.BUTTON, FieldType.CHOICE]) {
    yes(R.canFill(type, 0), type);
    no(R.canFill(type, Flags.READ_ONLY), type);
  }
  yes(R.canFill(FieldType.TEXT, Flags.MULTILINE));
  no(R.canFill(FieldType.TEXT, Flags.PASSWORD));
  no(R.canFill(FieldType.TEXT, Flags.FILE_SELECT));
  yes(R.canFill(FieldType.BUTTON, Flags.RADIO | Flags.NO_TOGGLE_TO_OFF | Flags.RADIOS_IN_UNISON));
  no(R.canFill(FieldType.BUTTON, Flags.PUSH_BUTTON));
  yes(R.canFill(FieldType.CHOICE, Flags.COMBO | Flags.EDIT | Flags.MULTI_SELECT));
  no(R.canFill(FieldType.SIGNATURE, 0));
  no(R.canFill(FieldType.OTHER, 0));
});

await test('onlyVisibleFieldsAreCountedOnce', () => {
  // Field 3 has no widget to see, so it is neither offered nor counted.
  eq(2, R.leftOut(new Set([0, 1, 2]), new Set([1]), 0));
  eq(3, R.leftOut(new Set([0, 1, 2]), new Set([1]), 1));
  eq(0, R.leftOut(new Set([0, 1]), new Set([0, 1]), 0));
  eq(2, R.leftOut(new Set(), new Set(), 2));
});

// =================================================================================================
// What only JavaScript can get wrong
// =================================================================================================

await test('everythingMadeIsFrozenAndArgumentsStayAsTheyWere', () => {
  const picks = [1, 2];
  const answer = A.picked(picks);
  picks.push(3);
  eq([1, 2], answer.picked);
  for (const [value, what] of [[answer, 'picked'], [words('a'), 'words'], [A.NONE, 'NONE'], [A.restoreAnswer('0,1'), 'restored'],
    [choice(['A']), 'choice'], [A.wordsEntry({ multiline: true, limit: 1 }), 'text']]) frozen(value, what);

  const options = [option('b', 'B', 0), option('a', 'A', 1)];
  const values = ['a', 'b'];
  const indexes = [1, 0];
  const before = show([options, values, indexes]);
  const l = list(options, values, { indexes, many: true });
  const back = picked(1, 0);
  const value = l.write(back);
  eq({ values: ['a', 'b'], indexes: [0, 1] }, value);
  C.labelsFor(options, values, indexes);
  eq(before, show([options, values, indexes]), 'arguments');
  no(Object.isFrozen(options));
  no(Object.isFrozen(options[0]));
  for (const [v, what] of [[l, 'list'], [value, 'written'], [C.labelsFor(options, values, indexes), 'labels']]) frozen(v, what);

  const widgets = [{ states: ['z', 'a'], shown: 'a', tip: null }];
  const exports = ['x'];
  const given = show([widgets, exports]);
  const group = radio(widgets, { exports, value: 'z' });
  eq(given, show([widgets, exports]), 'widgets');
  no(Object.isFrozen(widgets[0]));
  frozen(group, 'group');
  frozen(group.shown(picked(0)), 'shown');

  const many = choice(['A', 'B'], { many: true });
  const current = picked(1);
  frozen(A.tapped(many, current, 0), 'tapped');
  eq([1], current.picked);
  frozen(W.box(2, 3, 90), 'box');
  frozen(W.colour([1]), 'colour');
  const rows = [3, 1];
  L.top(5, 1, 0, rows);
  eq([3, 1], rows);
});

await test('answersAreToldApart', () => {
  yes(A.sameAnswer(picked(0, 2), picked(0, 2)));
  no(A.sameAnswer(picked(0, 2), picked(2, 0)));
  no(A.sameAnswer(picked(0), picked(0, 1)));
  no(A.sameAnswer(words(''), A.NONE));
  no(A.sameAnswer(A.NONE, words('')));
  no(A.sameAnswer(words('0'), picked(0)));
  yes(A.sameAnswer(words(''), words('')));
  yes(A.isWords(words('')));
  eq(words(''), A.restoreAnswer('='));
  eq(picked(7), A.restoreAnswer('007'));
  eq(picked(2147483647), A.restoreAnswer('2147483647'));
  isNull(A.restoreAnswer('2147483648'));
  isNull(A.restoreAnswer('1e3'));
  isNull(A.restoreAnswer('1\n'));
});

await test('hostilePicksAndPlacesAreRefused', () => {
  const many = choice(['A', 'B', 'C'], { many: true });
  for (const bad of [-1, 3, 1.5, NaN, Infinity, '1', undefined, null]) {
    no(A.accepts(many, picked(bad)), `picked ${bad}`);
    no(A.accepts(many, picked(0, bad)), `0, ${bad}`);
    throws(() => A.tapped(many, A.NONE, bad), `tapped ${bad}`);
  }
  no(A.accepts(many, picked(1, 1)));
  eq('A', A.shownAnswer(many, picked(-1, 0, 99, NaN, 'length'), () => 'x'));

  const group = radio([widget(['a']), widget(['b'])]);
  for (const bad of [-1, 2, NaN, 0.5, 'length']) {
    throws(() => group.optionOf(bad), `optionOf ${bad}`);
    throws(() => group.onName(bad), `onName ${bad}`);
    throws(() => group.value(picked(bad)), `value ${bad}`);
    eq(['Off', 'Off'], group.shown(picked(bad)));
  }
  const l = list(countries);
  for (const bad of [-1, 4, NaN, 'length']) throws(() => l.write(picked(bad)), `write ${bad}`);
  throws(() => C.readChoiceList('check', [], [], [], false, false));
  throws(() => readButtonGroup('list', [widget()]));
  throws(() => A.typedText({ limit: -1 }, 'a'));
  throws(() => A.typedText({ limit: NaN }, 'a'));
  eq('', A.typedText({ limit: 0 }, 'a'));
  eq('\uD800', A.typedText({ limit: 1 }, '\uD800a'), 'half a pair is one code point');
  // /I that names a place twice, or none that exists.
  eq(picked(1, 2), list(countries, ['XX', 'XX'], { indexes: [2, 2], many: true }).original);
  eq(picked(1), list(countries, ['XX'], { indexes: [NaN] }).original);
  eq(picked(1), list(countries, ['XX'], { indexes: [-1] }).original);
  // A value or a state called as an object's own member.
  eq(words('__proto__'), list(countries, ['__proto__'], { kind: DROP }).original);
  eq(['constructor'], C.labelsFor(countries, ['constructor'], []));
  eq(['__proto__', 'toString'], labels(radio([widget(['__proto__']), widget(['toString'])])));
});

await test('aHundredThousandOptionsAndDuplicatePicksStayQuick', () => {
  const n = C.MAX_OPTIONS;
  const same = range(n).map((i) => option('v', `L${i}`, i));
  const values = range(n).map(() => 'v');
  const t = Date.now();
  const l = list(same, values, { many: true });
  eq(n, l.original.picked.length);
  eq(n - 1, l.original.picked.at(-1));
  const names = C.labelsFor(same, values, l.original.picked);
  eq(['L0', `L${n - 1}`], [names[0], names.at(-1)]);
  eq(n, l.write(l.original).indexes.length);
  yes(A.accepts(l.entry, l.original));
  eq(n, A.shownAnswer(l.entry, l.original, () => '').split('\n').length);
  const backwards = list(same, values, { indexes: range(n).map((i) => n - 1 - i), many: true });
  eq(0, backwards.original.picked[0]);
  eq(0, L.top(n, 5, 0, l.original.picked));
  eq(n - 5, L.top(n, 5, 0, [n - 1]));
  eq(500, L.drawnRows(n, 0, 1e12));
  // Values that all miss their export value and are found by label.
  eq(1000, list(range(1000).map((i) => option(`e${i}`, 'same', i)), range(1000).map(() => 'same'), { many: true }).original.picked.length);
  // Seconds, not the minutes of a quadratic walk, even on a busy machine.
  assert(Date.now() - t < 60_000, `${Date.now() - t} ms`);
});

await test('numbersTheAppCannotHaveStillGiveARow', () => {
  eq(0, L.top(NaN, 5, 0, []));
  eq(0, L.top(20, 5, NaN, []));
  eq(0, L.top(20, 5, 2.5, []));
  eq(3, L.top(20, 5, 3, [NaN]));
  eq(3, L.top(20, NaN, 0, [3]));
  eq(0, L.drawnRows(NaN, 0, 5));
  eq(2, L.drawnRows(20, 0, NaN));
  eq(-1, L.rowAt([0, 1], NaN));
  eq(2, L.rowAt([0, 1], Infinity));
  eq(2147483647, L.visibleRows(Infinity, 12));
  eq(1, L.visibleRows(-Infinity, 12));
  eq(1, L.visibleRows(40, NaN));
  eq(0, W.rotation(NaN));
  eq(0, W.rotation(Infinity));
  eq(90, W.rotation(90.7), 'the app reads a whole number');
  eq(90, W.rotation(4294967386), '32 bits');
});

await test('floatsAreThoseOfTheApp', () => {
  // 40.000001 and 1000.00001 are 40 and 1000 as floats.
  eq(3, L.visibleRows(39.9999999, 12));
  eq(1000, L.fontSize(1000.00001));
  eq(12, L.fontSize(1e-50));
  eq(1, L.visibleRows(40, 1e-50));
  eq(Math.fround(9.96), L.fontSize(9.96));
  // 7.6 - 4 holds three rows of 1.2 in doubles and only two in floats, as the app counts.
  eq(3, Math.trunc((7.6 - 4) / 1.2));
  eq(2, L.visibleRows(7.6, 1.2));
  const f = Math.fround;
  eq(f(f(f(5.78) / 3) * 10), L.rowHeight(5.78, 3, 10));
  eq(null, W.box(1e39, 1, 0));
  eq(null, W.box(1e-50, 1, 0));
  eq([1], W.colour([1.00000001]));
  isNull(W.colour([-1e-30]));
  isNull(W.colour(['1']));
  isNull(W.colour([undefined]));
  isNull(W.colour({ length: 1e9 }));
});

await test('labelsAreDocumentInfosText', () => {
  eq(200, MAX_OPTION_LABEL);
  yes(isBlank(' \u001c\u00a0\u2007\u3000'));
  no(isBlank('\ufeff'), 'Kotlin does not count U+FEFF as space');
  eq('x', A.typedAnswer(choice([], { words: true }), 'x').words);
  eq(words('\ufeff'), A.typedAnswer(choice([], { words: true }), '\ufeff'));
  eq(A.NONE, A.typedAnswer(choice([], { words: true }), '\u00a0\u001f'));
  // Never cut through a surrogate pair.
  eq('a'.repeat(199), optionLabel(`${'a'.repeat(199)}\uD83D\uDE00`));
  const bits = ['a', 'Z', ' ', '\u00a0', '\ufeff', '\u0000', '\u001b', 'en', '\u656e', '\n', '\r', '\t', '\u0085', '\u2028', '\u001f', '\uD83D', '\uDE00', '\u0915'];
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 20_000; i++) {
    const text = range(next(12)).map(() => bits[next(bits.length)]).join('') + 'y'.repeat(next(2) * (195 + next(8)));
    eq(cleanInfoText(text), cleanLabel(text), show(text));
    eq(cutInfoText(cleanInfoText(text), 200), optionLabel(text), show(text));
  }
});

console.log(`\n${count} tests passed (${((Date.now() - started) / 1000).toFixed(1)} s)`);
