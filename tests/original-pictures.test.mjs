// An original must survive import and every page of a conversion. Read back the PDF's
// streams and rasterise the output so the stored dimensions alone can't hide a lost crop.
import assert from 'node:assert/strict';
import { withPage } from './harness.mjs';

const arg = process.argv.indexOf('--browser');
const browsers = arg < 0 ? ['chromium', 'firefox', 'webkit'] : [process.argv[arg + 1]];
let failed = 0;

for (const browser of browsers) {
  await withPage(async (page, url) => {
    await page.goto(url + 'app/#/tool/images');
    await page.waitForSelector('.images-editor');
    const test = async (name, fn) => {
      try {
        await fn();
        console.log('ok', browser, name);
      } catch (error) {
        console.error('FAIL', browser, name, error);
        failed++;
      }
    };

    await page.evaluate(async () => {
      const { importImage } = await import('./js/engine/images/decode.js');
      const { ImagesModel } = await import('./js/tools/images/model.js');
      const { convert } = await import('./js/tools/images/convert.js');
      const { PDFDocument, PDFName } = await import('./js/lib/pdf-lib.js');
      const { openPdfJs } = await import('./js/lib/pdfjs.js');
      const { stripJpeg, withExifOrientation } = await import('./js/engine/images/jpeg.js');
      const canvas = document.createElement('canvas');
      canvas.width = 4000;
      canvas.height = 480;
      const g = canvas.getContext('2d');
      g.fillStyle = '#181818';
      g.fillRect(0, 0, 4000, 480);
      g.fillStyle = '#fcfcfc';
      g.fillRect(2000, 0, 2000, 480);
      g.fillStyle = '#e02020';
      g.fillRect(0, 0, 4000, 44);
      g.fillStyle = '#006090';
      g.fillRect(0, 438, 4000, 42);
      const make = async (type) => {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.98));
        return new Uint8Array(await blob.arrayBuffer());
      };
      const jpeg = await make('image/jpeg');
      const text = new TextEncoder().encode('Location-Private');
      const turned = withExifOrientation(jpeg, 6);
      const bytes = Uint8Array.of(255, 216, 255, 254, 0, text.length + 2, ...text, ...turned.slice(2), ...text);
      const name = 'Turned.jpg';
      const { image } = await importImage({ name, bytes });
      const model = new ImagesModel();
      model.layout = { ...model.layout, pageSize: 'fit', margin: 'none' };
      const copy = async (items) => {
        model.setItems(items);
        const result = await convert(model, { fileName: 'Scan', compression: 'extreme', compressPictures: false, merge: false, ocrLanguage: null }, { say: (s) => { throw new Error(s); } });
        return result.files;
      };
      const stream = async (file, index = 0) => {
        const pdf = await PDFDocument.load(file.bytes);
        const x = pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject')).lookup(PDFName.of('Im' + index));
        const get = (s) => String(x.dict.lookup(PDFName.of(s)));
        return { size: [+get('Width'), +get('Height')], filter: get('Filter'), bits: +get('BitsPerComponent'), space: get('ColorSpace'), bytes: x.contents };
      };
      const samples = async (file, places) => {
        const doc = await openPdfJs(file.bytes);
        try {
          const p = await doc.getPage(1);
          const viewport = p.getViewport({ scale: 1000 / Math.max(p.view[2], p.view[3]) });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await p.render({ canvas, viewport }).promise;
          const ctx = canvas.getContext('2d');
          return places.map(([x, y]) => [...ctx.getImageData(x * canvas.width, y * canvas.height, 1, 1).data].slice(0, 3));
        } finally {
          await doc.loadingTask.destroy();
        }
      };
      window.photos = { image, model, copy, stream, samples, make, bytes, name, original: stripJpeg(jpeg) };
    });

    await test('a turned motion photo keeps the encoded picture, with no private markers or trailing video', async () => {
      const result = await page.evaluate(async () => {
        const { image, model, copy, stream, samples, original } = window.photos;
        const [file] = await copy([model.newItem(image)]);
        const s = await stream(file);
        return {
          size: s.size, filter: s.filter,
          identical: s.bytes.length === original.length && s.bytes.every((b, i) => b === original[i]),
          private: new TextDecoder().decode(file.bytes).includes('Location-Private'),
          colours: await samples(file, [[0.5, 0.25], [0.5, 0.75], [0.96, 0.5]]),
        };
      });
      assert.deepEqual(result.size, [4000, 480]);
      assert.equal(result.filter, '/DCTDecode');
      assert(result.identical && !result.private);
      const [dark, light, red] = result.colours;
      assert(dark[0] < 40 && light[0] > 240 && red[0] > 200 && red[1] < 60, 'turned once');
    });

    await test('second separate PDF reapplies its crop above the preview limit, turn and grayscale', async () => {
      const result = await page.evaluate(async () => {
        const { image, model, copy, stream, samples } = window.photos;
        const { cropImage, inset } = await import('./js/engine/images/crop.js');
        const corners = inset(0.1);
        const item = model.newItem(image);
        const cropped = await cropImage(image, corners);
        const second = { ...model.newItem(image), image: cropped, original: { image, corners }, look: 'grayscale', rotation: 270 };
        const files = await copy([item, second]);
        const { size, filter, space } = await stream(files[1]);
        return { count: files.length, preview: cropped.height, size, filter, space, colours: await samples(files[1], [[0.2, 0.04], [0.8, 0.96]]) };
      });
      assert.equal(result.count, 2);
      assert.equal(result.preview, 3000);
      assert.deepEqual(result.size, [384, 3200]);
      assert.equal(result.filter, '/FlateDecode');
      assert.equal(result.space, '/DeviceGray');
      // The Grayscale look adjusts the paper and tones. Check the dark and light halves
      // near the two edges, where coloured bands would be visible without the crop.
      assert(result.colours[0].every((v) => v < 60) && result.colours[1].every((v) => v > 240), JSON.stringify(result.colours));
    });

    await test('both ID sides and text recognition see the original size, even for a filtered back', async () => {
      const result = await page.evaluate(async () => {
        const { buildIdCardPdf } = await import('./js/engine/images/id-card.js');
        const { make, stream } = window.photos;
        const bytes = await make('image/png');
        const front = { name: 'Front.png', bytes };
        const back = { ...front, name: 'Back.png', brightness: 14 };
        const read = [];
        const [pdf] = await buildIdCardPdf([front, back], { compression: 'extreme', compressPictures: false }, {
          async onPage(doc, page, info) {
            const picture = await info.render({ maxSide: 4000 });
            read.push([info.side, picture.width, picture.height]);
            picture.width = 0;
          },
        });
        const images = [];
        for (const i of [0, 1]) {
          const s = await stream(pdf, i);
          images.push([s.size, s.filter, s.bits]);
        }
        return { read, images };
      });
      assert.deepEqual(result.read, [[0, 4000, 480], [1, 4000, 480]]);
      assert.deepEqual(result.images, Array(2).fill([[4000, 480], '/FlateDecode', 8]));
    });

    if (browser === 'chromium') {
      await test('a large JPEG survives the 25 megapixel editor limit without decoding again', async () => {
        const kept = await page.evaluate(async () => {
          const { importImage } = await import('./js/engine/images/decode.js');
          const { model, copy, stream } = window.photos;
          const canvas = document.createElement('canvas');
          canvas.width = 5100;
          canvas.height = 5000;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#123456';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.94));
          canvas.width = 0;
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const { image } = await importImage({ name: 'Large.jpg', bytes });
          let opened = 0;
          const create = window.createImageBitmap;
          window.createImageBitmap = (...args) => { opened++; return create(...args); };
          try {
            const [file] = await copy([model.newItem(image)]);
            const pdf = await stream(file);
            return { preview: [image.width, image.height], size: pdf.size, filter: pdf.filter, opened };
          } finally {
            window.createImageBitmap = create;
          }
        });
        assert.deepEqual(kept.preview, [2550, 2500]);
        assert.deepEqual(kept.size, [5100, 5000]);
        assert.equal(kept.filter, '/DCTDecode');
        assert.equal(kept.opened, 0);
      });
    }

    await test('the switch and the hidden level are remembered independently', async () => {
      const { open, saved, level } = await page.evaluate(async () => {
        const { openConvertSheet } = await import('./js/tools/images/convert.js');
        const { ImagesModel } = await import('./js/tools/images/model.js');
        const { model } = window.photos;
        model.setCompression('less', true);
        const sheet = openConvertSheet(model, () => {});
        const label = [...document.querySelectorAll('dialog[open] .ui-switch-label')].find((el) => el.textContent === 'Compress pictures');
        if (!label) {
          sheet.close();
          return {};
        }
        const group = document.querySelector('dialog[open] [role="radiogroup"]');
        const sw = label.closest('.ui-switch-row').querySelector('[role="switch"]');
        const open = [sw.getAttribute('aria-checked'), group.querySelector('[aria-checked="true"]').textContent];
        group.querySelectorAll('[role="radio"]')[2].click();
        sw.click();
        const hidden = !group.getClientRects().length;
        sheet.close();
        await sheet.closed;
        const next = new ImagesModel();
        return { open, saved: [hidden, next.compressPictures], level: next.compression };
      });
      assert.deepEqual(open, ['true', 'Less']);
      assert.deepEqual(saved, [true, false]);
      assert.equal(level, 'extreme');
    });
  }, { browser, viewport: { width: 360, height: 740 } });
}
if (failed) throw new Error(failed + ' failed picture checks');
