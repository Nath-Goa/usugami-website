// A page's picture as a PNG file in red, green and blue, without an alpha channel, as Android's
// encoder writes an opaque bitmap (FromPdf.kt's write): the browsers' own PNG encoders write the
// alpha channel too. Each row goes through the PNG filter that suits it best (the libpng
// heuristic), and the rows are deflated a band at a time, the screen let in between.
import { Zlib } from '../../lib/fflate.js';
import { checkCancelled } from '../../core/errors.js';
import { filterRow } from '../images/encode.js';
import { pause } from '../images/canvas.js';

/** Rows read out of the canvas at a time, so a large page needs no second full-size copy. */
const BAND = 128;

/** How long, in milliseconds, the work goes on before the screen is let in. */
const SLICE = 24;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(parts) {
  let c = 0xffffffff;
  for (const bytes of parts) for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG chunk: its length, type, data and checksum. */
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  const name = new Uint8Array([...type].map((c) => c.charCodeAt(0)));
  view.setUint32(0, data.length);
  out.set(name, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32([name, data]));
  return out;
}

/**
 * The picture on `canvas` (an HTMLCanvasElement or OffscreenCanvas with a 2D context) as the bytes
 * of a PNG file: 8 bits each of red, green and blue, any transparency flattened onto white.
 * Throws CancelledError once `signal` is aborted, and what the canvas throws when its pixels can't
 * be read (a RangeError when memory runs short).
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas
 * @param {{ signal?: AbortSignal, level?: number }} [options] level: deflate's, 0 to 9 (6, as zlib's default)
 * @returns {Promise<Uint8Array>}
 */
export async function encodePng(canvas, { signal, level = 6 } = {}) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  const rowBytes = width * 3;
  const parts = [];
  let size = 0;
  const zlib = new Zlib({ level }, (data) => {
    parts.push(data);
    size += data.length;
  });
  let previous = new Uint8Array(rowBytes);
  let current = new Uint8Array(rowBytes);
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(rowBytes));
  const flat = (v, a) => (a === 255 ? v : Math.trunc((v * a + 255 * (255 - a) + 127) / 255));
  let started = performance.now();
  for (let top = 0; top < height; top += BAND) {
    const rows = Math.min(BAND, height - top);
    const data = ctx.getImageData(0, top, width, rows).data;
    // A band of its own each time: the deflater may hold on to what it is given.
    const band = new Uint8Array(rows * (rowBytes + 1));
    for (let r = 0; r < rows; r++) {
      for (let x = 0, i = r * width * 4, j = 0; x < width; x++, i += 4) {
        const a = data[i + 3];
        current[j++] = flat(data[i], a);
        current[j++] = flat(data[i + 1], a);
        current[j++] = flat(data[i + 2], a);
      }
      const filter = filterRow(current, previous, 3, candidates);
      const at = r * (rowBytes + 1);
      band[at] = filter;
      band.set(candidates[filter], at + 1);
      const swap = previous;
      previous = current;
      current = swap;
    }
    zlib.push(band, top + rows >= height);
    if (performance.now() - started > SLICE) {
      checkCancelled(signal);
      await pause();
      checkCancelled(signal);
      started = performance.now();
    }
  }
  checkCancelled(signal);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // bits a sample
  header[9] = 2; // red, green and blue
  // Deflate, adaptive filters, not interlaced: bytes 10 to 12 stay 0.
  const idat = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    idat.set(part, at);
    at += part.length;
  }
  const pieces = [new Uint8Array(SIGNATURE), chunk('IHDR', header), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(pieces.reduce((s, p) => s + p.length, 0));
  at = 0;
  for (const p of pieces) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
