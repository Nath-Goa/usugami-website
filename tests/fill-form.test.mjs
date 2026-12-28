// Fill PDF form. Write a real field tree, open the saved copy as a form again, and check its
// appearances after Flatten. Run with --engine or --screen to exercise only one layer.
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { withPage } from './harness.mjs';
import { PDFDocument, PDFName, PDFString, PDFHexString, StandardFonts, degrees } from '../site/app/js/lib/pdf-lib.js';

const runEngine = !process.argv.includes('--screen');
const runScreen = !process.argv.includes('--engine');
const browserArg = process.argv.indexOf('--browser');
const browsers = browserArg > 0 ? [process.argv[browserArg + 1]] : ['chromium', 'firefox', 'webkit'];
const N = (key) => PDFName.of(key);
const text = (s) => PDFHexString.fromText(s);
const failures = [];
async function test(label, run) {
  try {
    await run();
    console.log('ok ' + label);
  } catch (e) {
    failures.push(label);
    console.error('FAIL ' + label, e);
  }
}

// No /P pointers. One text field has two widgets on different pages, its flags on its parent.
// Neither the text field's partial name nor a position on a page is a unique ID.
async function pdf({ xfa = false, blank = false, need = false } = {}) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const put = (d) => ctx.register(ctx.obj(d));
  const first = doc.addPage([320, 440]);
  first.setCropBox(10, 20, 300, 400);
  first.setRotation(degrees(90));
  const last = doc.addPage([300, 400]);
  if (!blank) {
    const field = (page, rect, props) => {
      const ref = put({ Type: 'Annot', Subtype: 'Widget', F: 4, Rect: rect, ...props });
      page.node.addAnnot(ref);
      return ref;
    };
    const parent = put({ T: text('Group'), FT: 'Tx', MaxLen: 8, Ff: 1 << 12 });
    const owner = put({ Parent: parent, T: text('Name'), TU: text('Applicant'), V: text('Old'), RV: text('Stale') });
    ctx.lookup(parent).set(N('Kids'), ctx.obj([owner]));
    const before = ctx.register(ctx.flateStream('1 0 0 rg 0 0 150 40 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 150, 40] }));
    const a = field(first, [40, 60, 190, 100], { Parent: owner, AP: { N: before } });
    const b = field(last, [25, 220, 275, 260], { Parent: owner, AP: { N: before } });
    ctx.lookup(owner).set(N('Kids'), ctx.obj([a, b]));
    const second = field(last, [25, 290, 275, 330], { FT: 'Tx', T: text('Name'), V: text('Second') });
    const stamp = (ops) => ctx.register(ctx.flateStream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] }));
    const box = field(last, [25, 150, 45, 170], {
      FT: 'Btn', T: text('Agreed'), V: 'Off', AS: 'Off', Opt: [text('Yes, I agree')],
      AP: { N: { Off: stamp(''), Accept: stamp('0 0 1 rg 2 2 16 16 re f') } },
    });
    const plain = field(last, [25, 100, 45, 120], { FT: 'Btn', T: text('Copy'), V: 'Off' });
    const protectedFields = [
      { Ff: 1 }, { Ff: 1 << 13 }, { Ff: 1 << 20 }, { F: 2 }, { F: 32 }, { F: 64 }, { F: 1 }, { FT: 'Btn', Ff: 1 << 15 },
    ].map((props, i) => field(last, [15, 10, 230, 50], { FT: 'Tx', T: text('Private ' + i), ...props }));
    const hidden = put({ FT: 'Tx', T: text('Locked'), Ff: 1 });
    ctx.lookup(hidden).set(N('Kids'), ctx.obj([field(last, [25, 65, 265, 90], { T: text('Child'), Parent: hidden })]));
    doc.catalog.set(N('AcroForm'), put({
      Fields: [parent, second, box, plain, hidden, ...protectedFields],
      DA: PDFString.of('/Helv 12 Tf 0 g'), NeedAppearances: need,
      DR: { Font: { Helv: put({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }) } },
      ...(xfa ? { XFA: ctx.register(ctx.flateStream('<sample/>')) } : {}),
    }));
  }
  return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}

async function values(bytes) {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.catalog.lookup(N('AcroForm')).lookup(N('Fields'));
  const field = (i) => arr.lookup(i);
  const person = field(0).lookup(N('Kids')).lookup(0);
  const seen = (widget) => widget.lookup(N('AP'))?.lookup(N('N'));
  return {
    name: person.lookup(N('V')).decodeText(),
    rich: person.has(N('RV')),
    appearances: [0, 1].map((i) => !!seen(person.lookup(N('Kids')).lookup(i))),
    other: field(1).lookup(N('V')).decodeText(),
    mark: [field(2).lookup(N('V')).decodeText(), field(2).lookup(N('AS')).decodeText()],
    plain: [field(3).lookup(N('V')).decodeText(), field(3).lookup(N('AS'))?.decodeText()],
    states: seen(field(3))?.keys().map((k) => k.decodeText()).sort(),
  };
}

const sample = await pdf();

// The app's choiceFormPdf (TestPdfs.kt): a radio group "plan" (states 0, 1, 2; texts "1", "2",
// "3"; no Off look; NoToggleToOff), a check box "size" (states S, L), a drop-down "country" of
// codes and names, an editable drop-down "city", a list box "days" that takes several, and a
// read-only field, a push button, a signature field and a hidden field. `change` may alter it.
async function choiceForm({ need = false, change } = {}) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([595, 842]);
  page.drawText('CHOICE FORM', { x: 72, y: 760, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
  const put = (d) => ctx.register(ctx.obj(d));
  const fields = [];
  const byName = {};
  const widget = (rect, extra) => {
    const ref = put({ Type: 'Annot', Subtype: 'Widget', Rect: rect, F: 4, ...extra });
    page.node.addAnnot(ref);
    return ref;
  };
  const mark = (radio) => ctx.register(ctx.flateStream(`4 4 12 ${radio ? 12 : 6} re f`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20], Resources: {} }));
  const buttons = (name, flags, states, y, radio, more = {}) => {
    const ref = put({ FT: 'Btn', T: text(name), Ff: flags, V: 'Off', ...more });
    const kids = states.map((state, i) => widget([72 + 48 * i, y, 92 + 48 * i, y + 20], { Parent: ref, AP: { N: { [state]: mark(radio) } }, AS: 'Off' }));
    ctx.lookup(ref).set(N('Kids'), ctx.obj(kids));
    fields.push(ref);
    byName[name] = ref;
  };
  buttons('plan', (1 << 14) | (1 << 15), ['0', '1', '2'], 700, true, { Opt: ['1', '2', '3'].map((t) => PDFString.of(t)) });
  buttons('size', 0, ['S', 'L'], 660, false);
  const place = (name, rect, props) => {
    const ref = widget(rect, { T: text(name), ...props });
    fields.push(ref);
    byName[name] = ref;
  };
  const colours = (border, fill) => ({ BC: [border], BG: fill });
  place('country', [72, 610, 272, 634], {
    FT: 'Ch', Ff: 1 << 17, DA: PDFString.of('/Helv 12 Tf 0 g'), V: text('pt'),
    Opt: [['pt', 'Portugal'], ['es', 'Spain'], ['ch', 'Switzerland'], ['ch', 'Schweiz']].map((pair) => pair.map(text)),
  });
  place('city', [72, 570, 272, 594], {
    FT: 'Ch', Ff: (1 << 17) | (1 << 18), DA: PDFString.of('/Helv 12 Tf 0 g'), V: text('Lisbon'),
    Opt: [text('Lisbon'), text('Porto')], MK: colours(0, [1, 1, 0.8]),
  });
  place('days', [72, 490, 272, 554], {
    FT: 'Ch', Ff: 1 << 21, DA: PDFString.of('/Helv 0 Tf 0 g'), MK: colours(0, [1, 1, 1]),
    Opt: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Holiday', 'Weekend', 'Never'].map(text),
  });
  place('number', [72, 450, 272, 474], { FT: 'Tx', Ff: 1 });
  place('photo', [72, 410, 152, 434], { FT: 'Btn', Ff: 1 << 16 });
  place('signature', [72, 370, 272, 400], { FT: 'Sig' });
  place('hidden', [72, 330, 272, 354], { FT: 'Tx', F: 6 });
  const acroForm = ctx.obj({
    Fields: fields, DA: PDFString.of('/Helv 12 Tf 0 g'), NeedAppearances: need,
    DR: { Font: { Helv: put({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }) } },
  });
  doc.catalog.set(N('AcroForm'), ctx.register(acroForm));
  change?.({ doc, ctx, page, acroForm, fields: acroForm.lookup(N('Fields')), field: (name) => ctx.lookup(byName[name]), widget, put });
  return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}

const input = (bytes) => ({ bytes, name: 'Permit.pdf' });

if (runEngine) {
  const engine = await import('../site/app/js/engine/fill-form.js');
  const { formDetails, fillForm, formText } = engine;
  const { NONE, picked, typedAnswer, words } = await import('../site/app/js/engine/form/answers.js');
  const { flattenPdf } = await import('../site/app/js/engine/flatten.js');

  const fieldsOf = async (bytes) => Object.fromEntries((await formDetails(input(bytes))).fields.map((f) => [f.label, f]));
  /** Fills the fields of `bytes` named in `answers` and saves a copy: its bytes. */
  const fill = async (bytes, answers) => {
    const fields = await fieldsOf(bytes);
    const changes = new Map(Object.entries(answers).map(([label, answer]) => [fields[label].id, answer]));
    return Buffer.from((await fillForm(input(bytes), { changes })).bytes);
  };
  const plain = (v) => {
    if (v === undefined) return undefined;
    if (v instanceof PDFName) return '/' + v.decodeText();
    if (v.decodeText) return v.decodeText();
    if (v.asNumber) return v.asNumber();
    if (v.asArray) return v.asArray().map((e) => plain(v.context.lookup(e)));
    return String(v);
  };
  /** The field called `name` in `bytes`: get(key) its entries, states() its widgets' /AS. */
  async function fieldIn(bytes, name) {
    const doc = await PDFDocument.load(bytes);
    const find = (list) => {
      for (let i = 0; i < list.size(); i++) {
        const dict = list.lookup(i);
        if (dict.lookup(N('T'))?.decodeText() === name) return dict;
        const found = dict.has(N('Kids')) && find(dict.lookup(N('Kids')));
        if (found) return found;
      }
      return null;
    };
    const dict = find(doc.catalog.lookup(N('AcroForm')).lookup(N('Fields')));
    const kids = dict.lookup(N('Kids'));
    const widgets = kids ? kids.asArray().map((k) => doc.context.lookup(k)) : [dict];
    return {
      dict,
      widgets,
      get: (key) => plain(dict.lookup(N(key))),
      states: () => widgets.map((w) => plain(w.lookup(N('AS')))),
      looks: () => widgets.map((w) => w.lookup(N('AP')).lookup(N('N')).keys().map((k) => k.decodeText())),
      needAppearances: String(doc.catalog.lookup(N('AcroForm')).lookup(N('NeedAppearances'))),
    };
  }

  await test('cropped and turned widget, repeated value, private fields and inherited length', async () => {
    const { fields, leftOut, signed, xfa } = await formDetails(input(sample));
    assert.deepEqual(fields.map((f) => f.label), ['Applicant', 'Name', 'Agreed', 'Copy', 'Private 7']);
    // The last is a radio button with no look at all.
    assert.deepEqual(fields.map((f) => f.kind), ['text', 'text', 'check', 'check', 'radio']);
    assert(!signed && !xfa);
    // Password, file, two read-only ones and the widget that is read-only itself.
    assert.equal(leftOut, 5);
    const first = fields[0].boxes[0];
    assert.equal(first.page, 0);
    for (const [side, value] of Object.entries({ left: 0.1, top: 0.1, right: 0.2, bottom: 0.6 })) {
      assert(Math.abs(first[side] - value) < 0.00001, side + ' ' + first[side]);
    }
    assert.equal(fields[0].boxes[1].page, 1);
    assert.deepEqual(fields[0].original, words('Old'));
    assert.equal(fields[0].limit, 8);
    assert.equal(fields[0].multiline, true);
    assert.equal(fields[1].limit, 2147483647);
    assert.equal(formText(fields[0], 'a\r\nb😀cdefg'), 'a\nb😀cdef');
    assert.equal(formText(fields[1], 'East\r\nWing\0'), 'East Wing');
    assert.deepEqual(fields[2].options.map((o) => o.label), ['Yes, I agree']);
    assert.deepEqual(fields[2].original, NONE);
    assert.equal(fields[2].boxes[0].option, 0);
  });

  await test('two widgets change together, the other Name stays, custom check and missing appearances survive a second save', async () => {
    // Positions in the field tree, counting Group itself as zero.
    const edits = new Map([[1, words('Ana')], [3, picked([0])], [4, picked([0])]]);
    const copy = await fillForm(input(sample), { changes: edits });
    assert.equal(copy.name, 'Permit_filled.pdf');
    assert.deepEqual(await values(copy.bytes), {
      name: 'Ana', rich: false, appearances: [true, true], other: 'Second',
      mark: ['Accept', 'Accept'], plain: ['Yes', 'Yes'], states: ['Off', 'Yes'],
    });
    const again = await fillForm(input(copy.bytes), { name: 'Revised', changes: new Map([[1, words('')], [3, NONE], [4, NONE]]) });
    assert.equal(again.name, 'Revised.pdf');
    const v = await values(again.bytes);
    assert.equal(v.name, '');
    assert.deepEqual(v.mark, ['Off', 'Off']);
    assert.deepEqual(v.plain, ['Off', 'Off']);
    assert.equal((await values(sample)).name, 'Old');
  });

  await test('no fields for flat or hybrid XFA, wrong IDs and cancellation produce no result', async () => {
    const hybrid = input(await pdf({ xfa: true }));
    const read = await formDetails(hybrid);
    assert.deepEqual([read.xfa, read.fields.length, read.leftOut], [true, 0, 0]);
    assert.deepEqual((await formDetails(input(await pdf({ blank: true })))).fields, []);
    const changes = new Map([[1000, words('secret')]]);
    await assert.rejects(fillForm(hybrid, { changes }), { key: 'form_xfa' });
    await assert.rejects(fillForm(input(sample), { changes }), { key: 'pdf_process_failed' });
    await assert.rejects(fillForm(input(sample), { changes: new Map() }), { key: 'form_none' });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(formDetails(input(sample), { signal: controller.signal }), { name: 'CancelledError' });
  });

  await test('an answer the field does not accept is refused', async () => {
    const form = await choiceForm();
    const fields = await fieldsOf(form);
    const read = (await formDetails(input(form))).fields;
    const cases = [
      ['days', picked([10])], ['plan', picked([3])], ['plan', picked([0, 1])], ['country', picked([0, 1])],
      ['size', picked([-1])], ['country', words('Madrid')], ['days', words('Monday')], ['plan', words('1')],
      ['days', picked([2, 2])], ['days', picked([3, 1])], ['city', { picked: 'Porto' }],
    ];
    for (const [label, answer] of cases) {
      await assert.rejects(fillForm(input(form), { changes: new Map([[fields[label].id, answer]]) }), { key: 'pdf_process_failed' }, label + JSON.stringify(answer));
    }
    // The read-only field isn't offered, so it has no number to answer.
    const taken = new Set(read.map((f) => f.id));
    const readOnly = [0, 1, 2, 3, 4, 5, 6, 7, 8].find((id) => !taken.has(id));
    for (const id of [readOnly, 5, 99]) {
      if (taken.has(id)) continue;
      await assert.rejects(fillForm(input(form), { changes: new Map([[id, words('x')]]) }), { key: 'pdf_process_failed' });
    }
    // A radio button that must stay chosen can't be cleared.
    const chosen = await fill(form, { plan: picked([1]) });
    await assert.rejects(fill(chosen, { plan: NONE }), { key: 'pdf_process_failed' });
  });

  await test('an answer equal to the original changes nothing', async () => {
    const form = await choiceForm();
    const saved = await fill(form, { country: picked([0]), city: picked([0]), plan: NONE });
    const country = await fieldIn(saved, 'country');
    assert.equal(country.get('I'), undefined);
    assert(!country.dict.has(N('AP')));
    assert((await fieldIn(saved, 'plan')).looks().every((l) => l.length === 1), 'no look added');
  });

  // --- The twins of the app's device tests --------------------------------------------------

  await test('counts the fields it cannot fill, and reads each kind', async () => {
    const details = await formDetails(input(await choiceForm()));
    assert.deepEqual(details.fields.map((f) => [f.label, f.kind, f.many, f.words, f.optional]), [
      ['plan', 'radio', false, false, true], ['size', 'check', false, false, true],
      ['country', 'drop-down', false, false, true], ['city', 'drop-down', false, true, true],
      ['days', 'list', true, false, true],
    ]);
    // The read-only field, the push button and the signature; the hidden field isn't shown at all.
    assert.equal(details.leftOut, 3);
    const [plan, size, country, city, days] = details.fields;
    assert.deepEqual(plan.options.map((o) => o.label), ['1', '2', '3']);
    assert.deepEqual(plan.boxes.map((b) => b.option), [0, 1, 2]);
    assert.deepEqual(size.options.map((o) => o.label), ['S', 'L']);
    assert.deepEqual(country.options.map((o) => o.label), ['Portugal', 'Spain', 'Switzerland', 'Schweiz']);
    assert.deepEqual([plan.original, size.original, country.original, city.original, days.original],
      [NONE, NONE, picked([0]), picked([0]), NONE]);
    assert.deepEqual(typedAnswer(city, 'Porto'), picked([1]));
    assert.deepEqual(typedAnswer(city, 'Madrid'), words('Madrid'));
  });

  await test('leftOut counts ownerless widgets by name, also with no form', async () => {
    const orphans = async (form) => {
      const doc = await PDFDocument.create();
      const ctx = doc.context;
      const page = doc.addPage([300, 300]);
      const parent = ctx.register(ctx.obj({ T: text('loose') }));
      for (const [y, props] of [[10, { Parent: parent }], [50, { Parent: parent }], [90, {}], [130, { F: 2 }]]) {
        page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [10, y, 60, y + 20], ...props })));
      }
      if (form) doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [] }));
      return Buffer.from(await doc.save({ updateFieldAppearances: false }));
    };
    for (const form of [true, false]) assert.equal((await formDetails(input(await orphans(form)))).leftOut, 2);
  });

  await test('radio answers survive saving: /V, /AS and the original, with and without unison', async () => {
    for (const option of [0, 1, 2]) {
      const saved = await fill(await choiceForm(), { plan: picked([option]) });
      const plan = await fieldIn(saved, 'plan');
      assert.equal(plan.get('V'), '/' + option);
      assert.deepEqual(plan.states(), [0, 1, 2].map((i) => (i === option ? '/' + i : '/Off')));
      assert.deepEqual((await fieldsOf(saved)).plan.original, picked([option]));
    }
    // Two widgets with one state: they light together only with RadiosInUnison.
    for (const unison of [false, true]) {
      const form = await choiceForm({
        change: ({ ctx, field }) => {
          const dict = field('plan');
          dict.delete(N('Opt'));
          if (unison) dict.set(N('Ff'), ctx.obj((1 << 14) | (1 << 15) | (1 << 25)));
          const second = ctx.lookup(dict.lookup(N('Kids')).get(1));
          second.set(N('AP'), ctx.obj({ N: { 0: second.lookup(N('AP')).lookup(N('N')).get(N('1')) } }));
        },
      });
      const entry = (await fieldsOf(form)).plan;
      assert.equal(entry.options.length, unison ? 2 : 3);
      const saved = await fill(form, { plan: picked([0]) });
      assert.deepEqual((await fieldIn(saved, 'plan')).states(), ['/0', unison ? '/0' : '/Off', '/Off']);
    }
  });

  await test('without NoToggleToOff a radio group can be cleared', async () => {
    const form = await choiceForm({ change: ({ ctx, field }) => field('plan').set(N('Ff'), ctx.obj(1 << 15)) });
    assert.equal((await fieldsOf(form)).plan.optional, true);
    const cleared = await fill(await fill(form, { plan: picked([1]) }), { plan: NONE });
    const plan = await fieldIn(cleared, 'plan');
    assert.deepEqual([plan.get('V'), plan.states()], ['/Off', ['/Off', '/Off', '/Off']]);
  });

  await test('states "1", "2", "3" with /Opt select one button, also when the form asks viewers to draw', async () => {
    const form = await choiceForm({
      need: true,
      change: ({ ctx, field }) => field('plan').lookup(N('Kids')).asArray().forEach((ref, i) => {
        const w = ctx.lookup(ref);
        w.set(N('AP'), ctx.obj({ N: { [i + 1]: w.lookup(N('AP')).lookup(N('N')).get(N(String(i))) } }));
      }),
    });
    const saved = await fill(form, { plan: picked([0]) });
    const plan = await fieldIn(saved, 'plan');
    assert.deepEqual([plan.get('V'), plan.states(), plan.needAppearances], ['/1', ['/1', '/Off', '/Off'], 'false']);
    assert.deepEqual(plan.looks().map((l) => l.sort()), [['1'], ['2'], ['3']]);
  });

  await test('a check box with several states picks one, and no look is added for Off', async () => {
    const form = await choiceForm();
    const large = await fill(form, { size: picked([1]) });
    let size = await fieldIn(large, 'size');
    assert.deepEqual([size.get('V'), size.states()], ['/L', ['/Off', '/L']]);
    size = await fieldIn(await fill(large, { size: NONE }), 'size');
    assert.deepEqual([size.get('V'), size.states()], ['/Off', ['/Off', '/Off']]);
    const saved = await fill(form, { plan: picked([1]), size: picked([0]) });
    assert.deepEqual((await fieldIn(saved, 'plan')).looks(), [['0'], ['1'], ['2']]);
    assert.deepEqual((await fieldIn(saved, 'size')).looks(), [['S'], ['L']]);
  });

  await test('a drop-down keeps the code, and /I tells two equal codes apart', async () => {
    const saved = await fill(await choiceForm(), { country: picked([3]) });
    const country = await fieldIn(saved, 'country');
    assert.deepEqual([country.get('V'), country.get('I')], ['ch', [3]]);
    assert.deepEqual((await fieldsOf(saved)).country.original, picked([3]));
    assert.equal((await flattenPdf(input(saved))).keptFields, 0);
  });

  await test('a list keeps several answers in /V and /I, scrolls with /TI, and saving twice keeps them', async () => {
    const saved = await fill(await choiceForm(), { days: picked([1, 5]) });
    let days = await fieldIn(saved, 'days');
    assert.deepEqual([days.get('V'), days.get('I')], [['Tuesday', 'Saturday'], [1, 5]]);
    const last = await fill(saved, { days: picked([8, 9]) });
    days = await fieldIn(last, 'days');
    assert.deepEqual([days.get('V'), days.get('I')], [['Weekend', 'Never'], [8, 9]]);
    assert(days.get('TI') >= 1 && days.get('TI') <= 8, 'TI ' + days.get('TI'));
    const second = await fill(last, { plan: picked([2]) });
    assert.deepEqual((await fieldsOf(second)).days.original, picked([8, 9]));
    assert.deepEqual((await fieldIn(second, 'days')).get('V'), ['Weekend', 'Never']);
    days = await fieldIn(await fill(last, { days: NONE }), 'days');
    assert.deepEqual([days.dict.has(N('V')), days.dict.has(N('I'))], [false, false]);
  });

  await test('a removed value does not show a parent’s', async () => {
    const form = await choiceForm({
      change: ({ ctx, fields, field, put }) => {
        const days = field('days');
        const at = fields.asArray().findIndex((r) => ctx.lookup(r) === days);
        const ref = fields.get(at);
        const parent = put({ T: text('group'), V: text('Monday'), Kids: [ref] });
        days.set(N('Parent'), parent);
        fields.set(at, parent);
        days.set(N('V'), text('Friday'));
      },
    });
    const cleared = await fill(form, { days: NONE });
    assert.deepEqual((await fieldIn(cleared, 'days')).get('V'), []);
    assert.deepEqual((await fieldsOf(cleared)).days.original, NONE);
  });

  await test('an inherited radio flag is honoured', async () => {
    const form = await choiceForm({
      change: ({ ctx, fields, field, put }) => {
        const plan = field('plan');
        const ref = fields.get(0);
        const parent = put({ T: text('group'), Ff: plan.lookup(N('Ff')), Kids: [ref] });
        plan.delete(N('Ff'));
        plan.set(N('Parent'), parent);
        fields.set(0, parent);
        assert(ctx.lookup(ref) === plan);
      },
    });
    const entry = (await fieldsOf(form)).plan;
    assert.deepEqual([entry.kind, entry.options.length], ['radio', 3]);
    const plan = await fieldIn(await fill(form, { plan: picked([2]) }), 'plan');
    assert.deepEqual([plan.get('V'), plan.states()], ['/2', ['/Off', '/Off', '/2']]);
  });

  await test('an empty editable drop-down has no /V', async () => {
    const saved = await fill(await choiceForm(), { city: NONE });
    const city = await fieldIn(saved, 'city');
    assert(!city.dict.has(N('V')) && !city.dict.has(N('I')));
    assert(city.dict.has(N('AP')), 'it keeps a look');
  });

  await test('a custom check state, and export text that is not the state', async () => {
    const custom = await choiceForm({
      change: ({ ctx, field }) => {
        const kids = field('size').lookup(N('Kids'));
        field('size').set(N('Kids'), ctx.obj([kids.get(0)]));
        const w = ctx.lookup(kids.get(0));
        w.set(N('AP'), ctx.obj({ N: { Accepted: w.lookup(N('AP')).lookup(N('N')).get(N('S')) } }));
        field('size').set(N('Opt'), ctx.obj([PDFString.of('Agreed')]));
      },
    });
    const entry = (await fieldsOf(custom)).size;
    assert.equal(entry.options.length, 1);
    const size = await fieldIn(await fill(custom, { size: picked([0]) }), 'size');
    assert.deepEqual([size.get('V'), size.states(), size.get('Opt')], ['/Accepted', ['/Accepted'], ['Agreed']]);
  });

  await test('inherited read-only and password flags are respected; private and hidden fields cannot be changed', async () => {
    const form = await choiceForm({
      change: ({ ctx, field }) => {
        for (const name of ['country', 'city']) field(name).set(N('Ff'), ctx.obj(1));
        field('days').set(N('F'), ctx.obj(2));
        for (const name of ['plan', 'size']) field(name).set(N('Ff'), ctx.obj(1));
      },
    });
    assert.deepEqual((await formDetails(input(form))).fields, []);
    await assert.rejects(fillForm(input(form), { changes: new Map([[0, words('x')]]) }), { key: 'form_none' });
  });

  await test('the length limit counts characters without splitting a surrogate pair', async () => {
    const [field] = (await formDetails(input(sample))).fields;
    const three = { ...field, limit: 3 };
    assert.equal(formText(three, 'A😀BC'), 'A😀B');
    assert.equal(formText({ ...three, multiline: false }, 'A\r\nBC'), 'A B');
  });

  await test('a ticked box with no look of its own stays ticked in a form that asked viewers to draw it', async () => {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const page = doc.addPage([300, 300]);
    const widgets = [
      { FT: 'Tx', T: text('name'), DA: PDFString.of('/Helv 12 Tf 0 g'), Rect: [20, 200, 200, 224] },
      { FT: 'Btn', T: text('valued'), V: 'Yes', AS: 'Yes', Rect: [20, 160, 36, 176] },
      { FT: 'Btn', T: text('lit'), AS: '0', Rect: [20, 120, 36, 136] },
    ].map((dict) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', F: 4, ...dict })));
    for (const ref of widgets) page.node.addAnnot(ref);
    doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: widgets, NeedAppearances: true }));
    const saved = await fill(Buffer.from(await doc.save({ updateFieldAppearances: false })), { name: words('x') });
    const annots = (await PDFDocument.load(saved)).getPages()[0].node.Annots();
    for (const [i, on] of [[1, '/Yes'], [2, '/0']]) {
      const widget = annots.lookup(i);
      assert.equal(String(widget.get(N('AS'))), on);
      assert.ok(widget.lookup(N('AP')).lookup(N('N')).lookup(N(on.slice(1))), 'it has a look to show');
    }
  });

  await test('editing the second page of a nested form leaves the first alone', async () => {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const parent = ctx.register(ctx.obj({ T: text('group'), FT: 'Tx', DA: PDFString.of('/Helv 12 Tf 0 g') }));
    const kids = ['near', 'far'].map((name) => {
      const page = doc.addPage([300, 300]);
      const ref = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Parent: parent, T: text(name), V: text(name + ' value'), Rect: [20, 20, 200, 44] }));
      page.node.addAnnot(ref);
      return ref;
    });
    ctx.lookup(parent).set(N('Kids'), ctx.obj(kids));
    doc.catalog.set(N('AcroForm'), ctx.obj({ Fields: [parent] }));
    const form = Buffer.from(await doc.save({ updateFieldAppearances: false }));
    const saved = await fill(form, { far: words('Second') });
    const after = (await formDetails(input(saved))).fields;
    assert.deepEqual(after.map((f) => [f.boxes[0].page, f.original.words]), [[0, 'near value'], [1, 'Second']]);
  });

  // --- Damaged and hostile files ------------------------------------------------------------

  /** Reads, fills every field offered, reads again and flattens, in a thread of its own that a hang can't outlast. */
  function survive(bytes, seconds = 60) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./fill-form-hostile.mjs', import.meta.url), {
        workerData: new Uint8Array(bytes), resourceLimits: { maxOldGenerationSizeMb: 1024 },
      });
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error(`still running after ${seconds} s`));
      }, seconds * 1000);
      const end = (run, value) => {
        clearTimeout(timer);
        worker.terminate();
        run(value);
      };
      worker.on('message', (m) => end(resolve, m));
      worker.on('error', (e) => end(reject, e));
      worker.on('exit', (code) => end(reject, new Error('stopped with ' + code)));
    });
  }
  const set = (name, key, value) => ({ ctx, field }) => field(name).set(N(key), ctx.obj(value));
  const widgetsOf = (ctx, field, name) => {
    const kids = field(name).lookup(N('Kids'));
    return kids ? kids.asArray().map((r) => ctx.lookup(r)) : [field(name)];
  };
  const onWidgets = (name, run) => ({ ctx, field }) => widgetsOf(ctx, field, name).forEach((w) => run(w, ctx));
  const all = ['plan', 'size', 'country', 'city', 'days'];
  const without = (...names) => all.filter((n) => !names.includes(n));
  const hostile = [
    ['a /Kids cycle', ({ ctx, fields, put }) => {
      const a = put({ T: text('a') });
      const b = put({ T: text('b'), Parent: a, Kids: [a] });
      ctx.lookup(a).set(N('Kids'), ctx.obj([b]));
      fields.push(a);
    }, all],
    ['a field that is its own parent', ({ ctx, fields, field, widget }) => {
      const loop = widget([300, 300, 400, 320], { FT: 'Tx', T: text('loop'), DA: PDFString.of('/Helv 12 Tf 0 g') });
      ctx.lookup(loop).set(N('Parent'), loop);
      ctx.lookup(loop).set(N('Kids'), ctx.obj([loop]));
      fields.push(loop);
      field('days').set(N('Parent'), fields.get(4));
    }, all],
    ['/Opt with 1,000,000 entries', ({ ctx, field }) => field('days').set(N('Opt'), ctx.obj(new Array(1_000_000).fill(text('x')))), without('days')],
    ['options of the wrong length or not strings', set('days', 'Opt', [[], [text('one')], [text('a'), 7], [7, text('b')], 9, null, [[text('deep')]], text('plain')]), all],
    ['/I out of range, negative or not numbers', set('days', 'I', [99, -1]), all],
    ['/I of names', set('days', 'I', ['Monday', {}]), all],
    ['a huge /TI', set('days', 'TI', 1e18), all],
    ['a negative /TI', set('days', 'TI', -5), all],
    ['/V of the wrong type', (f) => {
      set('days', 'V', { a: 1 })(f);
      set('city', 'V', 12)(f);
      set('plan', 'V', [1, 2])(f);
      set('country', 'V', [[text('pt')]])(f);
    }, all],
    ['a widget with no /Rect', onWidgets('days', (w) => w.delete(N('Rect'))), without('days')],
    ['a /Rect that is not numbers', onWidgets('days', (w, ctx) => w.set(N('Rect'), ctx.obj(['NaN', null, {}, 4]))), without('days')],
    ['a list box of no size', onWidgets('days', (w, ctx) => w.set(N('Rect'), ctx.obj([72, 490, 72, 490]))), without('days')],
    ['an enormous list box', (f) => {
      onWidgets('days', (w, ctx) => w.set(N('Rect'), ctx.obj([-1e15, -1e15, 1e15, 1e15])))(f);
      f.field('days').set(N('Opt'), f.ctx.obj(Array.from({ length: 50_000 }, (_, i) => text('row ' + i))));
    }, all],
    ['missing /AP', (f) => all.forEach((n) => onWidgets(n, (w) => w.delete(N('AP')))(f)), all],
    ['an /AP /N that is no dictionary', (f) => all.forEach((n) => onWidgets(n, (w, ctx) => w.set(N('AP'), ctx.obj({ N: 7 })))(f)), all],
    ['a huge /DA size and a /MaxLen of no number', (f) => {
      set('days', 'DA', PDFString.of('/Helv 99999999999 Tf 0 g'))(f);
      set('city', 'MaxLen', 'x')(f);
    }, all],
  ];
  for (const need of [false, true]) {
    for (const [what, change, offered] of hostile) {
      if (need && what === '/Opt with 1,000,000 entries') continue;
      await test(`hostile${need ? ', NeedAppearances' : ''}: ${what}`, async () => {
        const result = await survive(await choiceForm({ need, change }));
        assert.equal(result.error, undefined, result.error);
        assert.deepEqual(result.labels, offered);
        for (const outcome of result.outcomes) assert(['ok', 'watermark_no_font', 'pdf_process_failed'].includes(outcome), outcome);
      });
    }
  }

  await test('room for 100,000 options a form, in field order', async () => {
    const many = (n) => Array.from({ length: n }, () => text('x'));
    const form = await choiceForm({
      change: ({ ctx, field }) => {
        field('country').set(N('Opt'), ctx.obj(many(60_000)));
        field('city').set(N('Opt'), ctx.obj(many(60_000)));
      },
    });
    const details = await formDetails(input(form));
    assert.deepEqual(details.fields.map((f) => f.label), ['plan', 'size', 'country', 'days']);
    assert.equal(details.leftOut, 4);
  });

  // --- What is drawn ------------------------------------------------------------------------

  /**
   * In the app's page: fills the fields of `bytes` named in `answers`, flattens the copy, and counts
   * pixels of the flattened page at one a point. `areas` are [name, [x, y, w, h] in PDF points,
   * 'dark' | 'highlight']. Also compares, inside the rectangle
   * `same`, the copy as a viewer shows it with the flattened one.
   */
  async function drawn(page, bytes, answers, areas = [], same = null) {
    return page.evaluate(async ({ data, answers, areas, same }) => {
      const { formDetails, fillForm } = await import('./js/engine/fill-form.js');
      const { flattenPdf } = await import('./js/engine/flatten.js');
      const { openPdfJs } = await import('./js/lib/pdfjs.js');
      const source = { bytes: new Uint8Array(data), name: 'Form.pdf' };
      const fields = (await formDetails(source)).fields;
      const changes = new Map(Object.entries(answers).map(([label, a]) => [fields.find((f) => f.label === label).id, a]));
      const copy = changes.size ? await fillForm(source, { changes }) : source;
      const flat = await flattenPdf(copy);
      const render = async (file) => {
        const view = await openPdfJs(file.slice());
        const pdfPage = await view.getPage(1);
        const viewport = pdfPage.getViewport({ scale: 1 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await pdfPage.render({ canvas, viewport }).promise;
        const text = (await pdfPage.getTextContent()).items.map((i) => i.str).join(' ');
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
        await view.loadingTask.destroy();
        return { pixels, text };
      };
      const before = await render(copy.bytes);
      const after = await render(flat.bytes);
      const { data: a, width, height } = after.pixels;
      const match = {
        dark: (i) => a[i] < 100 && a[i + 1] < 100 && a[i + 2] < 100,
        highlight: (i) => Math.abs(a[i] - 153) < 8 && Math.abs(a[i + 1] - 193) < 8 && Math.abs(a[i + 2] - 215) < 8,
      };
      const found = {};
      for (const [name, [x, y, w, h], kind] of areas) {
        const out = { n: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
        for (let row = height - y - h; row < height - y; row++) {
          for (let column = x; column < x + w; column++) {
            if (!match[kind]((row * width + column) * 4)) continue;
            out.n++;
            out.minX = Math.min(out.minX, column); out.maxX = Math.max(out.maxX, column);
            out.minY = Math.min(out.minY, row); out.maxY = Math.max(out.maxY, row);
          }
        }
        found[name] = out;
      }
      let differ = 0;
      const b = before.pixels.data;
      const [sx, sy, sw, sh] = same ?? [0, 0, width, height];
      for (let row = height - sy - sh; row < height - sy; row++) {
        for (let column = sx; column < sx + sw; column++) {
          const i = (row * width + column) * 4;
          if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) differ++;
        }
      }
      const at = (x, y) => [...a.slice(((height - y) * width + x) * 4, ((height - y) * width + x) * 4 + 3)];
      return { found, text: after.text, kept: flat.keptFields, differ: differ / (sw * sh), inside: at(172, 582), bytes: [...copy.bytes] };
    }, { data: [...bytes], answers, areas, same });
  }

  const button = (i) => ['b' + i, [72 + 48 * i, 700, 20, 20], 'dark'];

  await test('drawn: the chosen radio button only, and a numbered radio group a form asks to have drawn', async () => {
    const form = await choiceForm();
    const numbered = await choiceForm({ need: true, change: ({ field }) => field('plan').set(N('V'), N('0')) });
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      for (const option of [0, 1, 2]) {
        const r = await drawn(page, form, { plan: picked([option]) }, [button(0), button(1), button(2)]);
        for (const i of [0, 1, 2]) {
          if (i === option) assert(r.found['b' + i].n > 50, 'button marked ' + i);
          else assert.equal(r.found['b' + i].n, 0, 'button empty ' + i);
        }
      }
      // The first button's export text is "1": Flatten must not light the second.
      const r = await drawn(page, numbered, {}, [button(0), button(1), button(2)]);
      assert(r.found.b0.n > 50);
      assert.deepEqual([r.found.b1.n, r.found.b2.n], [0, 0]);
    });
  });

  await test('drawn: the name of a choice, typed and Hindi words in a drop-down, a blanked field’s frame', async () => {
    const form = await choiceForm();
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      let r = await drawn(page, form, { country: picked([3]) });
      assert(r.text.includes('Schweiz') && !r.text.includes('Switzerland') && !r.text.includes('Portugal'), r.text);
      assert.equal(r.kept, 0);
      for (const typed of ['Madrid', 'दिल्ली']) {
        r = await drawn(page, form, { city: words(typed) }, [['city', [75, 573, 194, 18], 'dark']]);
        assert(r.found.city.n > 20, typed + ' is drawn: ' + r.found.city.n);
        if (typed === 'Madrid') assert(r.text.includes(typed), r.text);
        const city = await fieldIn(Buffer.from(r.bytes), 'city');
        assert.equal(city.get('V'), typed);
        assert(!city.dict.has(N('I')));
        assert.deepEqual((await fieldsOf(Buffer.from(r.bytes))).city.original, words(typed));
      }
      r = await drawn(page, form, { city: NONE }, [['border', [72, 570, 200, 3], 'dark'], ['inside', [75, 573, 194, 18], 'dark']]);
      assert(r.found.border.n > 150, 'border ' + r.found.border.n);
      assert.equal(r.found.inside.n, 0);
      assert(r.inside[0] > 240 && r.inside[2] >= 180 && r.inside[2] <= 230, 'pale yellow ' + r.inside);
    });
  });

  await test('drawn: a list’s highlighted rows, scrolled, turned, the same after Flatten', async () => {
    const form = await choiceForm();
    const turned = await choiceForm({
      change: ({ ctx, field }) => {
        field('days').set(N('Rect'), ctx.obj([350, 300, 414, 500]));
        field('days').lookup(N('MK')).set(N('R'), ctx.obj(90));
      },
    });
    const days = ['days', [72, 490, 200, 64], 'highlight'];
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      let r = await drawn(page, form, { days: picked([1, 5]) }, [days], days[1]);
      assert(r.found.days.n > 1000, 'highlight ' + r.found.days.n);
      for (const word of ['Monday', 'Tuesday', 'Wednesday']) assert(r.text.includes(word), r.text);
      assert(r.differ <= 0.0002, 'as before Flatten: ' + r.differ);
      r = await drawn(page, form, { days: picked([8, 9]) }, [days]);
      assert(r.found.days.n > 2000, 'two rows ' + r.found.days.n);
      assert(r.text.includes('Weekend'), r.text);
      r = await drawn(page, turned, { days: picked([0]) }, [['row', [350, 300, 64, 200], 'highlight']], [350, 300, 64, 200]);
      const look = (await fieldIn(Buffer.from(r.bytes), 'days')).widgets[0].lookup(N('AP')).lookup(N('N'));
      assert.deepEqual(look.dict.lookup(N('BBox')).asArray().map((n) => n.asNumber()), [0, 0, 200, 64]);
      // A quarter turn anticlockwise: the first row runs up the left side.
      const row = r.found.row;
      assert(row.n > 1000 && row.maxY - row.minY > 150 && row.maxX < 382, JSON.stringify(row));
      assert(r.differ <= 0.0002, 'turned, as before Flatten: ' + r.differ);
    });
  });

  await test('drawn: a list in Hindi takes Usugami’s own font, with its highlight and frame', async () => {
    const form = await choiceForm({ change: ({ ctx, field }) => field('days').set(N('Opt'), ctx.obj(['सोमवार', 'मंगलवार', 'बुधवार'].map(text))) });
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      const r = await drawn(page, form, { days: picked([1]) }, [['high', [72, 490, 200, 64], 'highlight'], ['ink', [73, 491, 198, 62], 'dark']]);
      assert(r.found.high.n > 1000, 'highlight ' + r.found.high.n);
      assert(r.found.ink.n > 50, 'ink ' + r.found.ink.n);
      assert.equal(r.kept, 0);
    });
  });

  await test('drawn: a picked row no font can show is refused; one not picked is left empty', async () => {
    const form = await choiceForm({ change: ({ ctx, field }) => field('days').set(N('Opt'), ctx.obj(['\u0378', 'Friday'].map(text))) });
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      await assert.rejects(drawn(page, form, { days: picked([0]) }), /watermark_no_font/);
      const r = await drawn(page, form, { days: picked([1]) }, [['high', [72, 490, 200, 64], 'highlight']]);
      assert(r.found.high.n > 1000 && r.text.includes('Friday'), r.text);
    });
  });

  await test('drawn: a new radio look has a ring', async () => {
    const form = await choiceForm();
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      const chosen = await fill(form, { plan: picked([0]) });
      // Widgets with no look at all, so both looks are made.
      const bare = await choiceForm({ change: onWidgets('plan', (w) => w.delete(N('AP'))) });
      const r = await drawn(page, bare, { plan: picked([1]) }, [button(0), button(1)]);
      assert(r.found.b0.n > 10, 'an empty ring ' + r.found.b0.n);
      assert(r.found.b1.n > r.found.b0.n + 30, 'ring and dot ' + r.found.b1.n);
      assert(chosen.length);
    });
  });

  await test('a Hindi answer in a Latin form appears on both pages after Flatten, with the supplied blue check', async () => {
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      const result = await page.evaluate(async (data) => {
        const { formDetails, fillForm } = await import('./js/engine/fill-form.js');
        const { flattenPdf } = await import('./js/engine/flatten.js');
        const { openPdfJs } = await import('./js/lib/pdfjs.js');
        const source = { bytes: new Uint8Array(data), name: 'Form.pdf' };
        const copy = await fillForm(source, { changes: new Map([[1, { words: 'नमस्ते' }], [3, { picked: [0] }]]) });
        const read = await formDetails(copy);
        const flat = await flattenPdf(copy);
        const view = await openPdfJs(flat.bytes);
        const printed = [];
        for (let i = 1; i <= 2; i++) {
          const page = await view.getPage(i);
          const canvas = document.createElement('canvas');
          const viewport = page.getViewport({ scale: 2 });
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvas, viewport }).promise;
          const ink = (x, y, w, h, blue = false) => {
            const data = canvas.getContext('2d').getImageData(x * 2, y * 2, w * 2, h * 2).data;
            let n = 0;
            for (let j = 0; j < data.length; j += 4) {
              if (data[j] < 100 && data[j + 1] < 100 && (blue ? data[j + 2] > 200 : data[j + 2] < 100)) n++;
            }
            return n;
          };
          printed.push(i === 1 ? ink(40, 30, 40, 150) : ink(25, 140, 250, 40));
          if (i === 2) printed.push(ink(25, 230, 20, 20, true));
        }
        await view.loadingTask.destroy();
        return { answer: read.fields[0]?.original, printed, kept: flat.keptFields };
      }, [...await pdf({ need: true })]);
      assert.deepEqual(result.answer, { words: 'नमस्ते' });
      assert.equal(result.kept, 0);
      assert(result.printed.every((n) => n > 30), JSON.stringify(result.printed));
    });
  });
}

if (runScreen) for (const browser of browsers) {
  await test(browser + ' taps a field on the page and checks a box in the list, then saves the editable form', async () => {
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      await page.waitForSelector('html[data-ready="true"]');
      await page.fill('#home-search', 'fillable');
      const tool = page.locator('.home-results .ui-list-main').filter({ hasText: 'Fill PDF form' });
      assert(await tool.isVisible(), 'found on Home');
      await tool.click();
      const choose = async (selector, bytes) => {
        const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.click(selector)]);
        await picker.setFiles({ name: 'Permit.pdf', mimeType: 'application/pdf', buffer: bytes });
      };
      await choose('.ui-empty', sample);
      const save = page.locator('.onepdf > .ui-bottombar .ui-btn');
      await page.locator('.form-preview button').first().click();
      assert(await save.isDisabled());
      await page.locator('dialog textarea').fill('Carla');
      await page.getByRole('button', { name: 'OK', exact: true }).click();
      await page.locator('.redact-strip-page').nth(1).click();
      const other = page.locator('.form-preview button[aria-label="Name"]');
      assert.equal(await other.textContent(), 'Second', 'show an existing value even without an appearance');
      assert.equal(await page.locator('.form-preview button[aria-label="Applicant"]').textContent(), 'Carla');
      const box = page.getByRole('checkbox', { name: 'Agreed', exact: true });
      await box.focus();
      await page.keyboard.press('Space');
      assert(await box.isChecked());
      await save.click();
      const result = await page.locator('.ui-result').evaluate((el) => {
        const file = el.files[0];
        return { name: file.name, data: [...file.bytes] };
      });
      assert.equal(result.name, 'Permit_filled.pdf');
      const saved = await values(Uint8Array.from(result.data));
      assert.equal(saved.name, 'Carla');
      assert.deepEqual(saved.mark, ['Accept', 'Accept']);
      assert.equal(saved.other, 'Second');
      assert(!await page.evaluate(() => Object.values(localStorage).some((s) => s.includes('Carla'))));
      await page.goBack();
      await page.waitForSelector('.form-preview');
      await page.click('.onepdf-another');
      await choose('dialog[open] .ui-btn:has-text("Discard")', await pdf({ blank: true }));
      await page.getByText('No fields Usugami can fill in.', { exact: false }).waitFor();
      assert(await save.isDisabled());
      assert(!await page.locator('.fill-form').evaluate((el) => el.textContent.includes('Carla')));
      await choose('.onepdf-another', sample);
      await page.waitForSelector('.form-preview button');
      assert(await save.isDisabled(), 'same file name starts with a clean draft');
      assert.equal(await page.locator('.form-list bdi').last().textContent(), 'Old');
    }, { browser, viewport: { width: 360, height: 740 } });
  });
}
// --- The screen with the choice form ------------------------------------------------------------

/** choiceForm with a text field, a lone check box, a lone radio button and a list to pick one of. */
const everyKind = ({ change, ...options } = {}) => choiceForm({
  ...options,
  change: (form) => {
    const { ctx, fields, widget } = form;
    const own = (name, rect, props) => fields.push(widget(rect, { T: text(name), ...props }));
    const on = () => ctx.register(ctx.flateStream('4 4 12 12 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20], Resources: {} }));
    own('note', [320, 700, 520, 724], { FT: 'Tx', DA: PDFString.of('/Helv 12 Tf 0 g'), V: text('Draft') });
    own('agree', [320, 660, 340, 680], { FT: 'Btn', V: 'Off', AS: 'Off', AP: { N: { Yes: on() } } });
    own('urgent', [320, 620, 340, 640], { FT: 'Btn', Ff: 1 << 15, V: 'Off', AS: 'Off', AP: { N: { Yes: on() } } });
    own('meal', [320, 520, 520, 600], { FT: 'Ch', DA: PDFString.of('/Helv 10 Tf 0 g'), Opt: ['Fish', 'Soup', 'Rice'].map(text) });
    change?.(form);
  },
});

/** A list of options as /Opt wants it: a name, or [export, name]. */
const opt = (ctx, entries) => ctx.obj(entries.map((e) => (Array.isArray(e) ? ctx.obj(e.map(text)) : text(e))));

async function openForm(page, url, bytes) {
  // A result shares the tool's URL. Firefox can stay on the result after a same-hash
  // navigation. Reload only for a second form so the first visit can finish loading its fonts.
  const tool = url + 'app/#/tool/fill-form';
  if (page.url() === tool) await page.reload();
  else await page.goto(tool);
  await page.waitForSelector('html[data-ready="true"]');
  await page.waitForSelector('#app > .screen:not([aria-busy])');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.click('.ui-empty')]);
  await picker.setFiles({ name: 'Choices.pdf', mimeType: 'application/pdf', buffer: bytes });
  await page.waitForSelector('.fill-form .form-hint, .fill-form .ui-note, .fill-form .ui-well-note');
}

const ui = (page) => {
  const dialog = page.locator('dialog[open]:not(.is-closing)');
  const item = (label) => page.locator('.form-list .ui-list-item').filter({ has: page.locator('.ui-list-title', { hasText: new RegExp(`^${label}$`) }) });
  return {
    dialog,
    item,
    row: (label) => item(label).locator('.ui-list-main'),
    answer: (label) => item(label).locator('.form-answer').textContent(),
    widget: (name) => page.locator(`.form-preview button[aria-label="${name}"]`),
    radio: (name) => dialog.getByRole('radio', { name, exact: true }),
    /** A tap on a row of the dialog, by its words. */
    tap: (name) => dialog.locator('.form-rows label').filter({ hasText: new RegExp(`^${name}$`) }).click(),
    box: (name) => dialog.getByRole('checkbox', { name, exact: true }),
    button: (name) => dialog.getByRole('button', { name, exact: true }),
    closed: () => page.waitForFunction(() => !document.querySelector('dialog')),
    save: page.locator('.onepdf > .ui-bottombar .ui-btn'),
    focused: () => page.evaluate(() => {
      const el = document.activeElement;
      return (el.closest('label') ?? el).textContent;
    }),
  };
};

/** Saves, and gives back the PDF made. */
async function savePdfOf(page) {
  await page.locator('.onepdf > .ui-bottombar .ui-btn').click();
  const data = await page.locator('.ui-result').evaluate((el) => [...el.files[0].bytes]);
  return Buffer.from(data);
}

/** Everything the site keeps in the browser: local and session storage and every database. */
const stored = (page) => page.evaluate(async () => {
  const dbs = {};
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((done, fail) => { const r = indexedDB.open(name); r.onsuccess = () => done(r.result); r.onerror = () => fail(r.error); });
    for (const store of db.objectStoreNames) {
      const all = await new Promise((done) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => done(r.result); });
      dbs[name + '/' + store] = all.map((v) => JSON.stringify(v, (k, x) => (ArrayBuffer.isView(x) || x instanceof ArrayBuffer ? x.byteLength : x)));
    }
    db.close();
  }
  return { local: { ...localStorage }, session: { ...sessionStorage }, dbs };
});

if (runScreen) for (const browser of browsers) {
  const phone = { browser, viewport: { width: 360, height: 740 } };

  await test(browser + ' radios on the page, toggle rows, and each dialog by keyboard, saved and reopened', async () => {
    await withPage(async (page, url) => {
      await openForm(page, url, await everyKind());
      const { dialog, row, answer, widget, radio, box, tap, button, closed, save, focused } = ui(page);
      assert.equal(await page.locator('.fill-form > .ui-note').nth(1).textContent(),
        "3 fields can't be filled in with Usugami. They may be read-only, password fields, signatures or buttons.");
      assert(await page.locator('.fill-form > .ui-note').first().textContent().then((t) => t.startsWith('Tap a highlighted')), 'the note is under the hint');
      const before = await stored(page);
      // Down the page, then from its left: the order of the list, and of the Tab key on the page.
      assert.deepEqual(await page.locator('.form-list .ui-list-title, .form-list .ui-check-label, .form-list .ui-radio-label').allTextContents(),
        ['note', 'plan', 'size', 'agree', 'urgent', 'country', 'meal', 'city', 'days']);
      await widget('note').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'plan: 1');

      // Two radio buttons side by side: each picks itself, and the gap between them nothing.
      const second = widget('plan: 2');
      await second.click();
      assert.equal(await second.getAttribute('aria-pressed'), 'true');
      assert.equal(await widget('plan: 1').getAttribute('aria-pressed'), 'false');
      assert.equal(await answer('plan'), '2');
      assert.equal(await page.locator('.form-preview .form-dot').count(), 1);
      for (const n of [1, 2, 3]) assert(await widget('plan: ' + n).evaluate((el) => el.classList.contains('is-edited')), 'the group turns white');
      const [a, b] = [await widget('plan: 1').boundingBox(), await second.boundingBox()];
      await page.mouse.click((a.x + a.width + b.x) / 2, a.y + a.height / 2);
      assert.equal(await answer('plan'), '2', 'a tap between two picks neither');
      await page.mouse.click(a.x + a.width - 1, a.y + a.height / 2);
      assert.equal(await answer('plan'), '1');
      await page.mouse.click(b.x + 1, b.y + b.height / 2);
      assert.equal(await answer('plan'), '2');
      // Tapped again it is cleared.
      await second.click();
      assert.equal(await answer('plan'), 'No answer');
      assert(await save.isDisabled());
      await second.click();

      // The page's size boxes: a tick on the one chosen.
      await widget('size: L').click();
      assert.equal(await page.locator('.form-preview .icon[data-icon="check"]').count(), 1);

      // Toggle rows: Space and Enter, a radio button off again too.
      const agree = page.locator('.form-list').getByRole('checkbox', { name: 'agree', exact: true });
      await agree.focus();
      await page.keyboard.press('Space');
      assert(await agree.isChecked());
      await page.keyboard.press('Enter');
      assert(!await agree.isChecked());
      await page.keyboard.press('Enter');
      const urgent = page.locator('.form-list').getByRole('radio', { name: 'urgent', exact: true });
      await urgent.focus();
      await page.keyboard.press('Space');
      assert(await urgent.isChecked());
      assert.equal(await widget('urgent').getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Space');
      assert(!await urgent.isChecked(), 'Space turns it off');
      await page.keyboard.press('Enter');
      assert(await urgent.isChecked());
      await page.keyboard.press('Enter');
      assert(!await urgent.isChecked());
      await page.keyboard.press('ArrowDown');
      assert(!await urgent.isChecked(), 'an arrow key does not toggle');
      await page.locator('.form-list .ui-radio-row').click();
      assert(await urgent.isChecked());

      // Text.
      await row('note').focus();
      await page.keyboard.press('Enter');
      await dialog.locator('input.ui-field-input').fill('Final');
      await page.keyboard.press('Enter');
      await closed();
      assert.equal(await answer('note'), 'Final');
      assert.equal(await focused(), 'noteFinal');

      // A drop-down: opens on its pick, arrows move, Enter picks, the focus comes back.
      // As Settings' rows that open a dialog: the name and the answer, no popup announced.
      assert.equal(await row('country').getAttribute('aria-haspopup'), null);
      assert.equal(await row('country').textContent(), 'countryPortugal');
      await row('country').focus();
      await page.keyboard.press('Space');
      await dialog.waitFor();
      assert(await radio('Portugal').isChecked());
      assert.equal(await focused(), 'Portugal');
      assert.equal(await dialog.getByRole('radiogroup', { name: 'country' }).count(), 1);
      assert.equal(await radio('No answer').count(), 1);
      assert.equal(await dialog.getByRole('button').allTextContents().then((all) => all.join()), 'Cancel');
      await page.keyboard.press('Escape');
      await closed();
      assert.equal(await answer('country'), 'Portugal');
      await page.keyboard.press('Enter');
      await dialog.waitFor();
      await page.keyboard.press('ArrowDown');
      assert(await dialog.isVisible(), 'an arrow key only moves');
      await page.keyboard.press('Enter');
      await closed();
      assert.equal(await answer('country'), 'Spain');
      assert.equal(await focused(), 'countrySpain');
      await widget('country: Spain').click();
      await dialog.waitFor();
      await tap('Schweiz');
      await closed();
      assert.equal(await answer('country'), 'Schweiz');
      assert.equal(await widget('country: Schweiz').textContent(), 'Schweiz');

      // A list to pick one of, from the page too.
      await widget('meal: No answer').click();
      await dialog.waitFor();
      assert(await radio('No answer').isChecked());
      await radio('Soup').focus();
      await page.keyboard.press('Space');
      await closed();
      assert.equal(await answer('meal'), 'Soup');

      // An editable drop-down: the field is not focused while there are options; typed words.
      await row('city').click();
      await dialog.waitFor();
      assert.equal(await focused(), 'Lisbon');
      assert(await radio('Lisbon').isChecked());
      await button('OK').click();
      await closed();
      assert.equal(await answer('city'), 'Lisbon');
      await row('city').click();
      await dialog.locator('input.ui-field-input').fill('Braga');
      await page.keyboard.press('Enter');
      await closed();
      assert.equal(await answer('city'), 'Braga');
      // The arrows and then OK take the option moved to.
      await row('city').click();
      await radio('Lisbon').focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await focused(), 'OK');
      await page.keyboard.press('Enter');
      await closed();
      assert.equal(await answer('city'), 'Porto');
      await row('city').click();
      await dialog.locator('input.ui-field-input').fill('Braga');
      await button('OK').click();
      await closed();

      // Several: Space and Enter tick, OK keeps them, Cancel doesn't, and the count is said.
      const days = row('days');
      const count = () => days.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')).textContent);
      assert.equal(await count(), 'Selected: 0 of 10');
      await days.focus();
      await page.keyboard.press('Enter');
      await dialog.waitFor();
      assert.equal(await focused(), 'Monday');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      assert(await box('Tuesday').isChecked() && await box('Thursday').isChecked());
      await button('OK').click();
      await closed();
      assert.equal(await answer('days'), 'Tuesday\nThursday');
      assert.equal(await count(), 'Selected: 2 of 10');
      assert.equal(await focused(), 'daysTuesday\nThursday');
      await days.click();
      await tap('Monday');
      await button('Cancel').click();
      await closed();
      assert.equal(await answer('days'), 'Tuesday\nThursday');
      assert.deepEqual(await page.locator('.form-preview button[aria-label^="days"] bdi').allTextContents(), ['Tuesday', 'Thursday']);

      // Targets.
      for (const target of await page.locator('.form-list .ui-list-main, .form-list .ui-check-row, .form-list .ui-radio-row').all()) {
        assert((await target.boundingBox()).height >= 48, 'a row of 48 px');
      }

      // The answers stay on the way to the result and back.
      assert.deepEqual(await stored(page), before, 'nothing is kept while filling');
      const bytes = await savePdfOf(page);
      await page.goBack();
      await page.waitForSelector('.form-preview button');
      assert.equal(await answer('days'), 'Tuesday\nThursday');
      assert.equal(await answer('city'), 'Braga');
      await save.click();
      await Promise.all([
        page.waitForEvent('download'),
        page.locator('.ui-result').getByRole('button', { name: /Download|Save/ }).first().click(),
      ]);
      await page.locator('.ui-result-unsaved').waitFor({ state: 'hidden' });
      const after = await stored(page);
      assert.deepEqual(after.local, before.local);
      assert.deepEqual(after.session, before.session);
      const changed = Object.keys(after.dbs).filter((k) => JSON.stringify(after.dbs[k]) !== JSON.stringify(before.dbs[k] ?? []));
      assert(changed.every((k) => /recent/i.test(k)), 'only Recent files changed: ' + changed);
      assert(!JSON.stringify(after).includes('Braga'));

      // The saved copy opens with every answer as saved.
      await openForm(page, url, bytes);
      await page.waitForSelector('.form-preview button');
      assert.equal(await answer('note'), 'Final');
      assert.equal(await answer('plan'), '2');
      assert.equal(await widget('plan: 2').getAttribute('aria-pressed'), 'true');
      assert.equal(await widget('size: L').getAttribute('aria-pressed'), 'true');
      assert.equal(await answer('size'), 'L');
      assert(await agree.isChecked() && await urgent.isChecked());
      assert.equal(await answer('country'), 'Schweiz');
      assert.equal(await answer('city'), 'Braga');
      assert.equal(await answer('days'), 'Tuesday\nThursday');
      assert.equal(await answer('meal'), 'Soup');
      assert(await save.isDisabled(), 'a fresh draft');
    }, phone);
  });

  await test(browser + ' a blank option, two of one name, a radio that must stay, no options and unnamed buttons', async () => {
    await withPage(async (page, url) => {
      const bytes = await choiceForm({ change: ({ ctx, field }) => {
        field('city').set(N('Opt'), opt(ctx, [['a', 'Paris'], ['b', 'Paris']]));
        field('city').set(N('V'), text('b'));
        field('city').set(N('I'), ctx.obj([1]));
        field('country').set(N('Opt'), opt(ctx, ['', 'Spain']));
        field('country').set(N('V'), text('Spain'));
        field('plan').set(N('V'), PDFName.of('0'));
        field('plan').delete(N('Opt'));
        ctx.lookup(field('plan').lookup(N('Kids')).get(0)).set(N('AS'), PDFName.of('0'));
      } });
      await openForm(page, url, bytes);
      const { dialog, row, answer, radio, tap, button, closed, save } = ui(page);
      await row('city').click();
      assert(await dialog.getByRole('radio', { name: 'Paris' }).nth(1).isChecked());
      await button('OK').click();
      await closed();
      assert(await save.isDisabled(), 'unchanged text keeps the second Paris');

      await row('country').click();
      assert.equal(await radio('No answer').count(), 1, 'the blank option is the only No answer');
      assert.equal(await dialog.getByRole('radio').count(), 2);
      await tap('No answer');
      await closed();
      assert.equal(await answer('country'), 'No answer');

      // Once chosen in the file, a radio group that must stay on has no "No answer".
      await row('plan').click();
      assert.equal(await radio('No answer').count(), 0);
      assert.equal(await dialog.getByRole('radio').count(), 3);
      await button('Cancel').click();
      await closed();

      await openForm(page, url, await choiceForm({ change: ({ field }) => { field('city').delete(N('Opt')); } }));
      await row('city').click();
      assert.equal(await dialog.getByRole('radio').count(), 0);
      assert(await dialog.locator('input.ui-field-input').evaluate((el) => el === document.activeElement), 'nothing to hide: the field has the focus');
      await dialog.locator('input.ui-field-input').fill('Oslo');
      await button('OK').click();
      await closed();
      assert.equal(await answer('city'), 'Oslo');
    }, phone);
  });

  await test(browser + ' says what is left out when nothing can be filled', async () => {
    await withPage(async (page, url) => {
      const bytes = await choiceForm({ change: ({ ctx, fields, field }) => {
        for (const name of ['plan', 'size', 'country', 'city', 'days']) field(name).set(N('Ff'), ctx.obj(1 | (name === 'plan' ? 1 << 15 : 0) | (name === 'country' || name === 'city' ? 1 << 17 : 0)));
        assert(fields.size() > 0);
      } });
      await openForm(page, url, bytes);
      const all = await page.locator('.fill-form > *').allTextContents();
      assert.equal(all.length, 2);
      assert(all[0].startsWith('No fields Usugami can fill in.'));
      assert(all[1].startsWith("8 fields can't be filled in"), all[1]);
    }, phone);
  });

  await test(browser + ' an arrow key keeps the row it moves to in view', async () => {
    await withPage(async (page, url) => {
      const bytes = await choiceForm({ change: ({ ctx, field }) => {
        field('country').set(N('Opt'), opt(ctx, Array.from({ length: 40 }, (_, i) => 'Item ' + i)));
      } });
      await openForm(page, url, bytes);
      const { dialog, row } = ui(page);
      await row('country').focus();
      await page.keyboard.press('Enter');
      await dialog.locator('.form-rows input:focus').waitFor({ state: 'attached' });
      // The dialog grows as it comes in: rows measured meanwhile are at different sizes.
      await page.evaluate(() => Promise.all(document.querySelector('dialog').getAnimations({ subtree: true }).map((a) => a.finished)));
      for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowDown');
      // A row left half under the box's edge stays there, so waiting hides no fault.
      await page.waitForFunction(() => document.activeElement.closest('label').getBoundingClientRect().bottom
        - document.activeElement.closest('.form-rows').getBoundingClientRect().bottom <= 1, null, { timeout: 5000 });
    }, phone);
  });

  await test(browser + ' a list of 5,000 options opens at its pick, and long names wrap', async () => {
    await withPage(async (page, url) => {
      const long = 'A very long name for one option '.repeat(5).trim();
      const bytes = await choiceForm({ change: ({ ctx, field }) => {
        field('country').set(N('Opt'), opt(ctx, Array.from({ length: 5000 }, (_, i) => (i === 4000 ? long : 'Item ' + i))));
        field('country').set(N('V'), text(long));
        field('days').set(N('Opt'), opt(ctx, Array.from({ length: 5000 }, (_, i) => 'Day ' + i)));
        field('days').set(N('V'), text('Day 3000'));
      } });
      await openForm(page, url, bytes);
      const { dialog, row, answer, tap, button, closed } = ui(page);
      for (const name of ['country', 'days']) {
        let started = Date.now();
        await row(name).click();
        await dialog.locator('.form-rows input:checked').waitFor({ state: 'attached' });
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        console.log(`  ${name}: 5,000 options open in ${Date.now() - started} ms`);
        assert(Date.now() - started < 10000, 'opens without freezing');
        // The dialog grows as it comes in: two boxes measured meanwhile are at different sizes.
        await page.evaluate(() => Promise.all(document.querySelector('dialog').getAnimations({ subtree: true }).map((a) => a.finished)));
        const list = await dialog.locator('.form-rows').boundingBox();
        const chosen = await dialog.locator('.form-rows label:has(input:checked)').boundingBox();
        assert(chosen.y >= list.y - 1 && chosen.y < list.y + list.height / 2, 'the pick is at the top: ' + (chosen.y - list.y));
        if (name === 'country') {
          assert(chosen.height > 60, 'the name wraps');
          assert(await dialog.locator('.form-rows').evaluate((el) => el.scrollWidth <= el.clientWidth), 'nothing runs sideways');
        }
        started = Date.now();
        await page.keyboard.press('Tab');
        console.log(`  ${name}: Tab in ${Date.now() - started} ms`);
        assert(Date.now() - started < 10000, 'Tab does not freeze');
        if (name === 'days') {
          await tap('Day 3001');
          await button('OK').click();
        } else await button('Cancel').click();
        await closed();
      }
      assert.equal(await answer('days'), 'Day 3000\nDay 3001');
      assert((await row('country').boundingBox()).height > 80, 'the answer wraps in its row');
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }, phone);
  });

  await test(browser + ' in Arabic at 320 px the rows and dialogs mirror and nothing runs sideways', async () => {
    await withPage(async (page, url, context) => {
      await context.addInitScript(() => { localStorage.setItem('usugami.settings', JSON.stringify({ language: 'ar' })); });
      await openForm(page, url, await everyKind());
      const { dialog, row, item, closed } = ui(page);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
        && [...document.querySelectorAll('.form-list *, dialog .form-pick *')].every((e) => {
          const r = e.getBoundingClientRect();
          return !r.width || (r.left >= -1 && r.right <= innerWidth + 1);
        }));
      assert(await fits());
      // The arrow trails at the left; the toggle's box leads at the right.
      const trailing = await item('country').locator('.form-opens').boundingBox();
      const words = await item('country').locator('.ui-list-text').boundingBox();
      assert(trailing.x < words.x);
      const toggle = page.locator('.form-list .ui-check-row').first();
      assert((await toggle.locator('.ui-checkbox').boundingBox()).x > (await toggle.locator('.ui-check-label').boundingBox()).x);
      // The page keeps the PDF's own left and right.
      const plan = page.locator('.form-preview button[aria-label*="plan"]');
      assert((await plan.nth(0).boundingBox()).x < (await plan.nth(1).boundingBox()).x);
      await row('country').click();
      const chosen = dialog.locator('.form-rows label').nth(1);
      assert((await chosen.locator('.ui-radio').boundingBox()).x > (await chosen.locator('.ui-radio-label').boundingBox()).x);
      assert(await fits());
      await page.keyboard.press('Escape');
      await closed();
      await row('city').click();
      assert(await fits());
    }, { browser, viewport: { width: 320, height: 640 }, firstLaunch: true });
  });

  await test(browser + ' a text box closed with OK as it opened leaves the field as the PDF has it', async () => {
    await withPage(async (page, url) => {
      // As Acrobat writes a line break, and a value longer than the field's own limit: the box
      // shows both in its own way, which is not an edit.
      const doc = await PDFDocument.create();
      const at = doc.addPage([300, 400]);
      const form = doc.getForm();
      const add = (name, y, value, set) => {
        const field = form.createTextField(name);
        field.addToPage(at, { x: 20, y, width: 200, height: 40 });
        set?.(field);
        field.acroField.dict.set(N('V'), text(value));
        return field;
      };
      add('lines', 300, 'one\rtwo\r\nthree', (f) => f.enableMultiline());
      add('long', 200, 'abcdefgh', (f) => f.acroField.dict.set(N('MaxLen'), doc.context.obj(4)));
      add('single', 100, 'two\nlines');
      const typed = form.createDropdown('typed');
      typed.addOptions(['Fish', 'Soup']);
      typed.enableEditing();
      typed.addToPage(at, { x: 20, y: 40, width: 200, height: 24 });
      typed.acroField.dict.set(N('V'), text('two\nlines'));
      await openForm(page, url, Buffer.from(await doc.save({ updateFieldAppearances: false })));
      const { row, button, closed, save } = ui(page);
      for (const name of ['lines', 'long', 'single', 'typed']) {
        await row(name).click();
        await button('OK').click();
        await closed();
        assert(await save.isDisabled(), name + ' is unchanged');
      }
    }, phone);
  });
}
if (failures.length) throw new Error('Failed: ' + failures.join(', '));
