// Fill PDF form. Write a real field tree, open the saved copy as a form again, and check its
// appearances after Flatten. Run with --engine or --screen to exercise only one layer.
import assert from 'node:assert/strict';
import { withPage } from './harness.mjs';
import { PDFDocument, PDFName, PDFString, PDFHexString, degrees } from '../site/app/js/lib/pdf-lib.js';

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
const input = (bytes) => ({ bytes, name: 'Permit.pdf' });

if (runEngine) {
  const { formDetails, fillForm, formText } = await import('../site/app/js/engine/fill-form.js');

  await test('cropped and turned widget, repeated value, private fields and inherited length', async () => {
    const { fields } = await formDetails(input(sample));
    assert.deepEqual(fields.map((f) => f.label), ['Applicant', 'Name', 'Agreed', 'Copy']);
    const first = fields[0].boxes[0];
    assert.equal(first.page, 0);
    for (const [side, value] of Object.entries({ left: 0.1, top: 0.1, right: 0.2, bottom: 0.6 })) {
      assert(Math.abs(first[side] - value) < 0.00001, side + ' ' + first[side]);
    }
    assert.equal(fields[0].boxes[1].page, 1);
    assert.equal(fields[0].original, 'Old');
    assert.equal(formText(fields[0], 'a\r\nb😀cdefg'), 'a\nb😀cdef');
    assert.equal(formText(fields[1], 'East\r\nWing\0'), 'East Wing');
  });

  await test('two widgets change together, the other Name stays, custom check and missing appearances survive a second save', async () => {
    // Positions in the field tree, counting Group itself as zero.
    const edits = new Map([[1, 'Ana'], [3, 'Accept'], [4, 'Yes']]);
    const copy = await fillForm(input(sample), { changes: edits });
    assert.equal(copy.name, 'Permit_filled.pdf');
    assert.deepEqual(await values(copy.bytes), {
      name: 'Ana', rich: false, appearances: [true, true], other: 'Second',
      mark: ['Accept', 'Accept'], plain: ['Yes', 'Yes'], states: ['Off', 'Yes'],
    });
    const again = await fillForm(input(copy.bytes), { name: 'Revised', changes: new Map([[1, ''], [3, ''], [4, '']]) });
    assert.equal(again.name, 'Revised.pdf');
    const v = await values(again.bytes);
    assert.equal(v.name, '');
    assert.deepEqual(v.mark, ['Off', 'Off']);
    assert.deepEqual(v.plain, ['Off', 'Off']);
    assert.equal((await values(sample)).name, 'Old');
  });

  await test('no fields for flat or hybrid XFA, wrong IDs and cancellation produce no result', async () => {
    const hybrid = input(await pdf({ xfa: true }));
    assert.equal((await formDetails(hybrid)).xfa, true);
    assert.deepEqual((await formDetails(input(await pdf({ blank: true })))).fields, []);
    const changes = new Map([[1000, 'secret']]);
    await assert.rejects(fillForm(hybrid, { changes }), { key: 'form_xfa' });
    await assert.rejects(fillForm(input(sample), { changes }), { key: 'pdf_process_failed' });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(formDetails(input(sample), { signal: controller.signal }), { name: 'CancelledError' });
  });

  await test('a Hindi answer in a Latin form appears on both pages after Flatten, with the supplied blue check', async () => {
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      const result = await page.evaluate(async (data) => {
        const { formDetails, fillForm } = await import('./js/engine/fill-form.js');
        const { flattenPdf } = await import('./js/engine/flatten.js');
        const { openPdfJs } = await import('./js/lib/pdfjs.js');
        const source = { bytes: new Uint8Array(data), name: 'Form.pdf' };
        const copy = await fillForm(source, { changes: new Map([[1, 'नमस्ते'], [3, 'Accept']]) });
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
      assert.equal(result.answer, 'नमस्ते');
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
      await page.getByText('No editable text fields or check boxes.', { exact: false }).waitFor();
      assert(await save.isDisabled());
      assert(!await page.locator('.fill-form').evaluate((el) => el.textContent.includes('Carla')));
      await choose('.onepdf-another', sample);
      await page.waitForSelector('.form-preview button');
      assert(await save.isDisabled(), 'same file name starts with a clean draft');
      assert.equal(await page.locator('.form-list bdi').last().textContent(), 'Old');
    }, { browser, viewport: { width: 360, height: 740 } });
  });
}
if (failures.length) throw new Error('Failed: ' + failures.join(', '));
