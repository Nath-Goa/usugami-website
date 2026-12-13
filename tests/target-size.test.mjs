// An upload limit is exclusive and belongs to a PDF, even when a batch has mixed settings.
// --engine or --screen runs only that part, --browser picks a Playwright browser.
import assert from 'node:assert/strict';
import { withPage } from './harness.mjs';
import { PDFDocument, rgb } from '../site/app/js/lib/pdf-lib.js';

const browserArg = process.argv.indexOf('--browser');
const browsers = browserArg > 0 ? [process.argv[browserArg + 1]] : ['chromium', 'firefox', 'webkit'];
let failures = 0;
async function test(name, run) {
  try {
    await run();
    console.log('ok ' + name);
  } catch (e) {
    failures++;
    console.error('FAIL ' + name, e);
  }
}

async function sample() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([360, 480]);
  page.drawText('Upload form', { x: 45, y: 420, color: rgb(0, 0.5, 1) });
  // Enough text to stay over one kB after saving, even though the input is under ten.
  for (let i = 0; i < 24; i++) {
    page.drawText('Answer ' + i + ': ' + (119 * i ** 3 + 16), { x: 36, y: 390 - 14 * i, size: 10 });
  }
  return Buffer.from(await pdf.save());
}
const text = await sample();

if (!process.argv.includes('--screen')) {
  await test('decimal MB become whole kB, using the keyboard’s digits, without rounding up', async () => {
    const { targetFromMB } = await import('../site/app/js/engine/compress/target-size.js');
    for (const [typed, expected] of [
      ['1', 1000], [' .25 ', 250], ['2,005', 2005], ['١٠٫٠٠', 10000], ['१.५', 1500],
      ['5000', 5000000], ['0.001', 1], ['2.', 2000], ['0.1000', 100], ['2147483.647', 2147483647],
    ]) assert.equal(targetFromMB(typed), expected, typed);
    for (const bad of ['', '0', '-1', '+2', '1e2', '.', '0.0001', 'NaN', '1.2.3', '1,2.3', '1 000', '2147483.648']) {
      assert.equal(targetFromMB(bad), null, bad);
    }
  });

  await test('a fitting PDF stays byte-identical, equality needs a new attempt and a miss has a lasting message', async () => {
    const { compressPdf, compressNotes } = await import('../site/app/js/engine/compress.js');
    const bytes = new Uint8Array(12000).fill(32);
    bytes.set(text);
    const input = { bytes, name: 'Upload.pdf' };
    const fits = await compressPdf(input, { targetKB: 13 });
    assert(fits.keptOriginal);
    assert.deepEqual(fits.bytes, bytes);
    assert.deepEqual(compressNotes([{ result: fits }]), []);
    const equal = await compressPdf(input, { targetKB: 12 });
    assert(!equal.keptOriginal);
    assert(equal.bytes.length < 12000);
    const miss = await compressPdf({ ...input, bytes: text }, { targetKB: 1 });
    assert.equal(miss.targetKB, 1);
    assert(miss.bytes.length >= 1000 && miss.bytes.length <= text.length);
    assert.deepEqual(compressNotes([{ result: miss }]), [], 'no contradictory already-compact message');
    for (const bad of [0, -100, 0.2, Infinity, NaN]) {
      await assert.rejects(compressPdf(input, { targetKB: bad }), RangeError);
    }
  });

  await test('a generous limit still removes a password and the old mark, and honours Black and white', async () => {
    const { compressPdf } = await import('../site/app/js/engine/compress.js');
    const { markPdf } = await import('../site/app/js/engine/page-mark.js');
    const options = { targetKB: 5000 };
    const run = (bytes, password) => compressPdf({ bytes, password, name: 'Report.pdf' }, options);
    const locked = await PDFDocument.load(text);
    await locked.encrypt({ userPassword: 'read', ownerPassword: 'edit' });
    const open = await run(await locked.save(), 'read');
    assert.equal(open.targetKB, 5000);
    assert(!open.keptOriginal);
    assert(!(await PDFDocument.load(open.bytes)).isEncrypted);
    const plain = await run(await markPdf(text, { size: 20, opacity: 30 }));
    assert.equal(plain.targetKB, 5000);
    assert.equal(await markPdf(plain.bytes, null), null);
    const gray = await compressPdf({ bytes: text, name: 'G.pdf' }, { targetKB: 1, gray: true });
    assert(gray.gray.changed);
    assert(!gray.keptOriginal);
    assert(gray.bytes.length >= gray.targetKB * 1000);
  });

  for (const browser of browsers) await test(browser + ' chooses the first fitting image, can go below Extreme, preserves text and cancels between attempts', async () => {
    await withPage(async (page, url) => {
      await page.goto(url + 'app/');
      const result = await page.evaluate(async () => {
        const { PDFDocument, PDFName } = await import('./js/lib/pdf-lib.js');
        const { compressPdf } = await import('./js/engine/compress.js');
        const { openPdfJs } = await import('./js/lib/pdfjs.js');
        const doc = await PDFDocument.create();
        const first = doc.addPage([360, 360]);
        const pixels = new Uint8Array(1200 * 900 * 3);
        let seed = 567;
        for (let i = 0; i < pixels.length; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          pixels[i] = seed >>> 24;
        }
        const ctx = doc.context;
        const stream = ctx.register(ctx.stream(pixels, {
          Type: 'XObject', Subtype: 'Image', Width: 1200, Height: 900,
          BitsPerComponent: 8, ColorSpace: 'DeviceRGB',
        }));
        first.node.setXObject(PDFName.of('Photo'), stream);
        first.node.addContentStream(ctx.register(ctx.flateStream('q 288 0 0 216 36 72 cm /Photo Do Q\n')));
        first.drawText('Selectable invoice', { x: 40, y: 300, size: 14 });
        const input = { bytes: await doc.save(), name: 'Invoice.pdf' };
        const original = input.bytes.slice();
        const step = async (opts) => {
          const events = [];
          const file = await compressPdf(input, opts, { onProgress: (d, n) => events.push(d / n) });
          const pdf = await PDFDocument.load(file.bytes);
          const photo = pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject')).lookup(PDFName.of('Photo'));
          return {
            length: file.bytes.length, width: photo.dict.lookup(PDFName.of('Width')).asNumber(), file,
            steady: events.length > 0 && events.every((p, i) => p >= (events[i - 1] ?? 0) && p <= 1) && events.at(-1) === 1,
          };
        };
        const high = await step({ targetKB: 2000 });
        const medium = await step({ level: 'recommended' });
        const after = await step({ targetKB: Math.floor(medium.length / 1000) });
        const extreme = await step({ level: 'extreme' });
        const miss = await step({ targetKB: 1 });
        const viewer = await openPdfJs(miss.file.bytes);
        const content = await (await viewer.getPage(1)).getTextContent();
        await viewer.loadingTask.destroy();
        const controller = new AbortController();
        let cancelled;
        try {
          await compressPdf(input, { targetKB: 1 }, {
            signal: controller.signal,
            onProgress: (d, n) => { if (d / n > 0.13 && d < n) controller.abort(); },
          });
        } catch (e) { cancelled = e.name; }
        return {
          firstWidth: high.width, midWidth: medium.width, finalWidth: after.width,
          met: after.length < Math.floor(medium.length / 1000) * 1000, steady: after.steady && high.steady,
          smaller: miss.length < extreme.length, lastWidth: miss.width, cancelled,
          text: content.items.map((i) => i.str).join(''), intact: original.every((v, i) => input.bytes[i] === v),
        };
      });
      assert.equal(result.firstWidth, 960);
      assert.equal(result.midWidth, 600);
      assert.equal(result.finalWidth, 500);
      assert(result.met && result.steady && result.smaller && result.intact, JSON.stringify(result));
      assert.equal(result.lastWidth, 200);
      assert.equal(result.cancelled, 'CancelledError');
      assert(result.text.includes('Selectable invoice'));
    }, { browser });
  });
}

if (!process.argv.includes('--engine')) for (const browser of browsers) {
  await test(browser + ' keeps a separate limit on the second PDF and checks the final watermarked size', async () => {
    await withPage(async (page, url) => {
      await page.goto(url + 'app/#/tool/compress');
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.compress-page .ui-empty')]);
      await chooser.setFiles(['One.pdf', 'Two.pdf'].map((name) => ({ name, buffer: text, mimeType: 'application/pdf' })));
      await page.waitForSelector('.compress-content--many .ui-batch-item');
      const all = page.locator('.compress-options .compress-target');
      const each = page.locator('.ui-batch-item .compress-target');
      assert.equal(await each.count(), 2);
      await all.click();
      const dialog = page.locator('dialog[open]');
      const okay = dialog.getByRole('button', { name: 'OK', exact: true });
      const accept = async () => {
        await okay.click();
        await dialog.waitFor({ state: 'detached' });
      };
      assert(await okay.isDisabled());
      assert.deepEqual(await dialog.getByRole('radio').allTextContents(), ['1 MB', '2 MB', '5 MB', '10 MB']);
      await dialog.getByRole('radio', { name: '2 MB', exact: true }).click();
      await accept();
      assert.deepEqual(await each.allTextContents(), ['Under 2 MB', 'Under 2 MB']);
      await each.nth(1).click();
      await dialog.locator('input').fill('0.0001');
      assert(await okay.isDisabled());
      await dialog.locator('input').fill('٠٫٠٠١');
      await accept();
      assert.equal(await all.textContent(), 'Target size');
      assert.deepEqual(await each.allTextContents(), ['Under 2 MB', 'Under 0.001 MB']);
      await each.first().click();
      await dialog.getByRole('radio', { name: '5 MB', exact: true }).click();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
      assert.equal(await each.first().textContent(), 'Under 2 MB');
      await page.locator('.ui-batch-item .ui-segment').first().click();
      assert.equal(await each.first().textContent(), 'Target size', 'a level replaces a limit');
      await each.first().click();
      await dialog.locator('input').fill('0,002');
      await accept();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.click('.compress-run');
      const lines = page.locator('.ui-result-file .ui-result-limit');
      await lines.first().waitFor();
      assert.deepEqual(await lines.allTextContents(), [
        'Already under 0.002 MB. Original kept.', 'Couldn’t get below 0.001 MB. This is the smallest result.',
      ]);
      const files = await page.locator('.ui-result').evaluate((el) => el.files.map((f) => [f.name, f.targetKB, f.bytes.length]));
      assert.deepEqual(files.map(([name, kb]) => [name, kb]), [['One_compressed.pdf', 2], ['Two_compressed.pdf', 1]]);
      assert.equal(files[0][2], text.length);
      await page.click('.ui-mark [role="switch"]');
      await page.waitForFunction(() => document.querySelector('.ui-result-limit')?.textContent.includes('With the watermark'));
      assert.equal(await lines.first().textContent(), 'With the watermark, this PDF is not under 0.002 MB.');
      await page.click('.ui-mark [role="switch"]');
      await page.waitForFunction(() => document.querySelector('.ui-result-limit')?.textContent.startsWith('Already under'));
      assert((await lines.last().textContent()).includes('0.001 MB'));
    }, { browser, viewport: { width: 320, height: 720 } });
  });
}
if (failures) throw new Error(failures + ' size target checks failed');
