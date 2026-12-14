// Read back the actual image streams and render placements. A picture may be drawn
// several times, cropped differently each time, including from inside a shape.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withPage } from './harness.mjs';
import { strToU8, zipSync, unzipSync, zlibSync } from '../site/app/js/lib/fflate.js';
import { stripJpeg } from '../site/app/js/engine/images/jpeg.js';
import { encodeCcittG4 } from '../site/app/js/engine/images/ccitt.js';

const fixture = (name) => readFileSync(new URL('fixtures/' + name, import.meta.url));
const word = fixture('docx/report.docx');
const slides = fixture('deck.pptx');
const photo = unzipSync(word)['word/media/image1.jpg'];
const pictures = { word, powerpoint: slides, excel: workbook(photo), epub: book(photo) };
const names = { word: 'Report.docx', powerpoint: 'Deck.pptx', excel: 'Sheet.xlsx', epub: 'Story.epub' };

function packed(parts) {
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, data]) => [name,
    typeof data === 'string' ? strToU8(data) : data])), { level: 0 });
}

function workbook(bytes) {
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = (type, path) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${r}/${type}" Target="${path}"/></Relationships>`;
  const anchor = (row, width) => `<xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:row>${row}</xdr:row></xdr:from>
    <xdr:ext cx="${width}" cy="635000"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${row}" name="Garden"/><xdr:cNvPicPr/></xdr:nvPicPr>
    <xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr/></xdr:pic>
    <xdr:clientData/></xdr:oneCellAnchor>`;
  return packed({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    '_rels/.rels': rel('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${r}"><sheets><sheet name="Garden" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rel('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}" xmlns:r="${r}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Garden</t></is></c></row></sheetData><drawing r:id="rId1"/></worksheet>`,
    'xl/worksheets/_rels/sheet1.xml.rels': rel('drawing', '../drawings/drawing1.xml'),
    'xl/drawings/drawing1.xml': `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${r}">${anchor(2, 1270000)}${anchor(10, 635000)}</xdr:wsDr>`,
    'xl/drawings/_rels/drawing1.xml.rels': rel('image', '../media/photo.jpg'),
    'xl/media/photo.jpg': bytes,
  });
}

function book(bytes) {
  return packed({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'book.opf': '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Garden</dc:title><dc:identifier id="id">g</dc:identifier></metadata><manifest><item id="c" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="p" href="picture.jpg" media-type="image/jpeg"/></manifest><spine><itemref idref="c"/></spine></package>',
    'chapter.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Garden</h1><p><img src="picture.jpg" width="96" height="64" alt="Plot"/></p></body></html>',
    'picture.jpg': bytes,
  });
}

// Two rows in separate strips. The second pixel in each row is coded as a
// difference of zero. Group 4 instead has one strip, black on the left.
function tiff(compression) {
  const fax = compression === 4;
  const encode = (row) => {
    if (compression === 8) return zlibSync(row);
    if (compression === 32773) return Uint8Array.of(128, 5, ...row);
    if (compression === 5) {
      const bits = [256, ...row, 257].map((n) => n.toString(2).padStart(9, '0')).join('');
      return Uint8Array.from(bits.match(/.{8}/g), (s) => parseInt(s, 2));
    }
    return row;
  };
  const strips = fax ? [encodeCcittG4(Uint8Array.of(240, 240, 240, 240), 8, 4)] :
    [encode(Uint8Array.of(255, 0, 0, 0, 0, 0)), encode(Uint8Array.of(0, 0, 255, 0, 0, 0))];
  const tags = [
    [256, fax ? 8 : 2], [257, fax ? 4 : 2], [258, fax ? 1 : 8], [259, compression],
    [262, fax ? 0 : 2], [273, fax ? 176 : 160], [277, fax ? 1 : 3], [278, fax ? 4 : 1],
    [279, fax ? strips[0].length : 168], [317, fax ? 1 : 2],
  ];
  const out = Buffer.alloc(176 + strips.reduce((n, a) => n + a.length, 0));
  out.write('II');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(8, 4);
  out.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, v], index) => {
    const p = 10 + index * 12;
    out.writeUInt16LE(tag, p);
    out.writeUInt16LE(4, p + 2);
    out.writeUInt32LE(tag === 273 || tag === 279 ? strips.length : 1, p + 4);
    out.writeUInt32LE(v, p + 8);
  });
  let at = 176;
  strips.forEach((s, i) => {
    out.writeUInt32LE(at, 160 + 4 * i);
    out.writeUInt32LE(s.length, 168 + 4 * i);
    out.set(s, at);
    at += s.length;
  });
  return out;
}

const arg = process.argv.indexOf('--browser');
const browsers = arg < 0 ? ['chromium', 'firefox', 'webkit'] : [process.argv[arg + 1]];
let failed = 0;
for (const browser of browsers) {
  await withPage(async (page, url) => {
    const test = async (name, run) => {
      try {
        await run();
        console.log('ok', browser, name);
      } catch (e) {
        failed++;
        console.error('FAIL', browser, name, e);
      }
    };
    await page.goto(url + 'app/#/tool/documents');
    await page.waitForSelector('.office-run');
    await page.evaluate(async () => {
      const { PDFDocument, PDFName } = await import('./js/lib/pdf-lib.js');
      const { openPdfJs } = await import('./js/lib/pdfjs.js');
      const { convertOffice } = await import('./js/engine/office/index.js');
      const { OfficePdf, OfficeImages } = await import('./js/engine/office/office-pdf.js');
      const streams = async (file) => {
        const doc = await PDFDocument.load(file.bytes);
        return doc.context.enumerateIndirectObjects().flatMap(([, obj]) => {
          const get = (key) => obj.dict?.get(PDFName.of(key))?.toString();
          return get('Subtype') === '/Image' ? [{
            size: [+get('Width'), +get('Height')], filter: get('Filter'), mask: !!get('SMask'),
            colour: get('ColorSpace'), data: obj.contents,
          }] : [];
        });
      };
      const render = async (file, number = 1) => {
        const doc = await openPdfJs(file.bytes);
        try {
          const p = await doc.getPage(number);
          const viewport = p.getViewport({ scale: 1 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await p.render({ canvas, viewport }).promise;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          return (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
        } finally {
          await doc.loadingTask.destroy();
        }
      };
      window.docs = { OfficePdf, OfficeImages, convertOffice, streams, render, openPdfJs };
    });

    if (!process.argv.includes('--screen')) {
      for (const [kind, bytes] of Object.entries(pictures)) {
        await test(kind + ' keeps the original photo once and leaves the text selectable', async () => {
          const result = await page.evaluate(async ({ kind, name, bytes, clean }) => {
            const { convertOffice, streams, openPdfJs } = window.docs;
            const file = await convertOffice(kind, { name, bytes: new Uint8Array(bytes) }, { compressPictures: false, compression: 'extreme' });
            const images = await streams(file);
            const doc = await openPdfJs(file.bytes);
            const text = await (await doc.getPage(1)).getTextContent();
            await doc.loadingTask.destroy();
            const same = images.filter((s) => s.filter === '/DCTDecode' && s.data.length === clean.length && s.data.every((b, i) => b === clean[i]));
            return { photos: same.length, size: same[0]?.size, selectable: text.items.some((i) => i.str?.trim()) };
          }, { kind, name: names[kind], bytes: [...bytes], clean: [...stripJpeg(photo)] });
          assert.deepEqual(result, { photos: 1, size: [960, 640], selectable: true });
        });
      }

      await test('different crops share one EXIF-turned JPEG without its camera details or video', async () => {
        const result = await page.evaluate(async () => {
          const { OfficePdf, OfficeImages, render, streams } = window.docs;
          const { withExifOrientation, stripJpeg } = await import('./js/engine/images/jpeg.js');
          const c = document.createElement('canvas');
          c.width = 800;
          c.height = 480;
          const g = c.getContext('2d');
          g.fillStyle = 'red';
          g.fillRect(0, 0, 400, 480);
          g.fillStyle = 'blue';
          g.fillRect(400, 0, 400, 480);
          const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.95));
          const jpeg = new Uint8Array(await blob.arrayBuffer());
          const clean = stripJpeg(jpeg);
          const hidden = new TextEncoder().encode('PrivateCamera');
          const bytes = Uint8Array.of(255, 216, 255, 254, 0, hidden.length + 2, ...hidden, ...withExifOrientation(jpeg, 6).slice(2), ...hidden);
          const pdf = await OfficePdf.create();
          const images = new OfficeImages(() => bytes, pdf.doc, { compressPictures: false });
          const canvas = pdf.startPage(300, 160);
          const draw = async (x, crop) => {
            const picture = await images.picture('photo.jpg', 80, 120, crop);
            picture.draw(canvas, { x, y: 20, width: 80, height: 120 });
          };
          await draw(10, [0, 0.5, 0, 0]);
          await draw(110, [0, -0.25, 0, -0.25]);
          canvas.translate(500, 160);
          canvas.scale(-1, -1);
          await draw(210, null);
          const file = await pdf.finish();
          const photo = await streams(file);
          const px = await render(file);
          return {
            sizes: photo.map((s) => s.size),
            same: photo[0]?.data.length === clean.length && clean.every((b, i) => b === photo[0].data[i]),
            private: new TextDecoder().decode(file.bytes).includes('PrivateCamera'),
            pixels: [[50, 32], [50, 120], [150, 24], [150, 50], [150, 100], [250, 40], [250, 110]].map(([x, y]) => px(x, y)),
          };
        });
        assert.deepEqual(result.sizes, [[800, 480]]);
        assert(result.same && !result.private);
        const colour = ([r, g, b]) => r > 225 && b < 30 ? 'red' : b > 225 && r < 30 ? 'blue' : g > 225 ? 'white' : 'other';
        assert.deepEqual(result.pixels.map(colour), ['blue', 'blue', 'white', 'red', 'blue', 'blue', 'red']);
      });

      await test('a translucent picture keeps every pixel, alpha and shape clipping against a background', async () => {
        const result = await page.evaluate(async () => {
          const { OfficePdf, OfficeImages, render, streams } = window.docs;
          const { drawShape } = await import('./js/engine/office/drawingml.js');
          const c = document.createElement('canvas');
          c.width = 1600;
          c.height = 900;
          const g = c.getContext('2d');
          g.fillStyle = 'rgba(255,0,0,0.5)';
          g.fillRect(0, 0, 800, 900);
          g.fillStyle = 'blue';
          g.fillRect(800, 0, 800, 900);
          const bytes = new Uint8Array(await (await new Promise((resolve) => c.toBlob(resolve, 'image/png'))).arrayBuffer());
          const pdf = await OfficePdf.create();
          const images = new OfficeImages(() => bytes, pdf.doc, { compressPictures: false });
          const picture = await images.picture('stamp.png', 160, 90);
          const canvas = pdf.startPage(200, 130);
          canvas.fillStyle = 0xff00ff00;
          canvas.fillRect(0, 0, 200, 130);
          drawShape(canvas, {
            rect: { x: 20, y: 20, width: 160, height: 90 }, geometry: 'ellipse', picture: true,
            flipH: true, fill: { type: 'image', path: 'stamp.png' },
          }, { picture: () => picture });
          const file = await pdf.finish();
          const px = await render(file);
          const imagesInPdf = await streams(file);
          return {
            size: imagesInPdf.find((s) => s.mask)?.size, mask: imagesInPdf.find((s) => s.colour === '/DeviceGray')?.size,
            outside: px(22, 22), left: px(60, 65), right: px(140, 65),
          };
        });
        assert.deepEqual(result.size, [1600, 900]);
        assert.deepEqual(result.mask, result.size);
        assert.deepEqual(result.outside, [0, 255, 0]);
        assert.deepEqual(result.left, [0, 0, 255]);
        assert(Math.abs(result.right[0] - 128) < 3 && Math.abs(result.right[1] - 128) < 3 && result.right[2] < 5);
      });

      await test('TIFF strips keep their colours and the fax page keeps black on the left', async () => {
        const modes = [1, 5, 8, 32773, 4];
        const results = await page.evaluate(async (files) => {
          const { OfficePdf, OfficeImages, render, streams } = window.docs;
          const pdf = await OfficePdf.create();
          const images = new OfficeImages((name) => new Uint8Array(files[name]), pdf.doc, { compressPictures: false });
          const canvas = pdf.startPage(500, 100);
          for (let i = 0; i < files.length; i++) {
            const picture = await images.picture(String(i), 100, 100);
            picture.draw(canvas, { x: 100 * i, y: 0, width: 100, height: 100 });
          }
          const file = await pdf.finish();
          const px = await render(file);
          return {
            size: (await streams(file)).map((s) => s.size),
            rgb: [0, 1, 2, 3].map((i) => [px(100 * i + 80, 8), px(100 * i + 80, 92)]),
            fax: [px(408, 50), px(492, 50)],
          };
        }, modes.map((c) => [...tiff(c)]));
        assert.deepEqual(results.size, [[2, 2], [2, 2], [2, 2], [2, 2], [8, 4]]);
        assert.deepEqual(results.rgb, Array(4).fill([[255, 0, 0], [0, 0, 255]]));
        assert.deepEqual(results.fax, [[0, 0, 0], [255, 255, 255]]);
      });

      await test('GIF, BMP, WebP and turned HEIC pictures keep the original pixels', async () => {
        const formats = ['drawing.gif', 'drawing.bmp', 'clear.webp', 'photo.webp', 'turned.heic'];
        const result = await page.evaluate(async (files) => {
          const { OfficePdf, OfficeImages, streams, render } = window.docs;
          const pdf = await OfficePdf.create();
          const images = new OfficeImages((name) => new Uint8Array(files[name]), pdf.doc, { compressPictures: false });
          const canvas = pdf.startPage(5 * 128, 128);
          for (let i = 0; i < files.length; i++) {
            const picture = await images.picture(String(i), 24, 16);
            const turned = i === 4;
            picture.draw(canvas, { x: 128 * i, y: 0, width: turned ? 64 : 128, height: turned ? 128 : 64 });
          }
          const file = await pdf.finish();
          const px = await render(file);
          return {
            sizes: (await streams(file)).filter((s) => s.colour !== '/DeviceGray').map((s) => s.size),
            red: files.map((_, i) => px(i * 128 + (i === 4 ? 59 : 4), 4)),
            transparent: px(2 * 128 + 100, 50),
          };
        }, formats.map((name) => [...fixture('images/' + name)]));
        assert.deepEqual(result.sizes, [[128, 64], [128, 64], [128, 64], [128, 64], [64, 128]]);
        assert(result.red.every(([r, g, b]) => r > 155 && g < 100 && b < 100), JSON.stringify(result.red));
        assert.deepEqual(result.transparent, [255, 255, 255]);
      });

      await test('the selected level sets the sampling size for both frames', async () => {
        const sizes = await page.evaluate(async (data) => {
          const { OfficePdf, OfficeImages } = window.docs;
          const pdf = await OfficePdf.create();
          const sizes = [];
          for (const compression of ['less', 'recommended', 'extreme']) {
            const images = new OfficeImages(() => new Uint8Array(data), pdf.doc, { compression });
            for (const inches of [1, 1.2]) {
              const p = await images.image('Garden.jpg', 72 * inches, 48 * inches);
              sizes.push([p.width, p.height]);
            }
          }
          return sizes;
        }, [...photo]);
        // The 1.2-inch frame hits the three targets exactly. At one inch the decoder
        // keeps a power-of-two sample if another resize would save less than 20%.
        assert.deepEqual(sizes, [[240, 160], [240, 160], [150, 100], [180, 120], [120, 80], [120, 80]]);
      });
    }

    if (!process.argv.includes('--engine')) {
      await test('one choice reaches both Word files and is remembered independently of the scan switch', async () => {
        // Drop the same pair in all three browsers, including Firefox on Linux.
        const dataTransfer = await page.evaluateHandle((encoded) => {
          const data = new DataTransfer();
          const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
          for (const name of ['A.docx', 'B.docx']) data.items.add(new File([bytes], name, {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          }));
          return data;
        }, word.toString('base64'));
        await page.dispatchEvent('.office-content .ui-empty', 'drop', { dataTransfer });
        await dataTransfer.dispose();
        await page.waitForSelector('.office-content--many');
        const controls = page.locator('.office-content .ui-picture-compression');
        assert.equal(await controls.count(), 1);
        const toggle = controls.getByRole('switch', { name: 'Compress pictures' });
        assert.equal(await toggle.getAttribute('aria-checked'), 'true');
        await controls.getByRole('radio', { name: 'Less' }).click();
        await toggle.click();
        assert((await controls.textContent()).includes('Cropped areas can still be extracted.'));
        assert.equal(await controls.getByRole('radio').count(), 0);
        const saved = await page.evaluate(async () => {
          const { getSetting } = await import('./js/core/settings.js');
          return [getSetting('office.compression'), getSetting('office.compressPictures'), getSetting('images.compressPictures', true)];
        });
        assert.deepEqual(saved, ['less', false, true]);
        // Another tab changes the default for its own files. This batch must still use
        // the setting shown here, especially when it controls whether a crop is reversible.
        const other = await page.context().newPage();
        try {
          await other.goto(url + 'app/');
          await other.evaluate(async () => {
            const { setSetting } = await import('./js/core/settings.js');
            setSetting('office.compression', 'extreme');
            setSetting('office.compressPictures', true);
          });
          await page.waitForFunction(async () => (await import('./js/core/settings.js')).getSetting('office.compressPictures') === true);
        } finally {
          await other.close();
        }
        assert.equal(await toggle.getAttribute('aria-checked'), 'false');
        await page.click('.office-run');
        const output = await page.locator('.ui-result').evaluate(async (el, clean) => {
          const results = [];
          for (const file of el.files) {
            const streams = await window.docs.streams(file);
            results.push(streams.some((s) => s.filter === '/DCTDecode' && s.data.length === clean.length && s.data.every((b, i) => b === clean[i])));
          }
          return results;
        }, [...stripJpeg(photo)]);
        assert.deepEqual(output, [true, true]);
      });
    }
  }, { browser, viewport: { width: 360, height: 740 } });
}
if (failed) throw new Error(failed + ' document picture checks failed');
