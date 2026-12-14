// The first image of a classic, strip-based TIFF embedded in a document. Browsers
// cannot all decode TIFF, while the PDF reader already understands its LZW and fax data.
import { decodePDFRawStream } from '../../lib/pdf-lib.js';
import { checkCancelled } from '../../core/errors.js';
import { fromExif } from '../images/image-transform.js';

const NEEDED = new Set([256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 292, 317, 338]);

/** Read only the sizes, coding and strip locations from the first directory. */
export function tiffInfo(bytes, maxPixels) {
  if (bytes.length < 8 || bytes[0] !== bytes[1] || (bytes[0] !== 73 && bytes[0] !== 77)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[0] === 73;
  const short = (at) => view.getUint16(at, little);
  const long = (at) => view.getUint32(at, little);
  if (short(2) !== 42) return null;
  const start = long(4);
  if (start < 8 || start + 2 > bytes.length) return null;
  const end = start + 2 + 12 * short(start);
  if (end > bytes.length) return null;
  const tags = new Map();
  for (let pos = start + 2; pos < end; pos += 12) {
    const tag = short(pos);
    if (!NEEDED.has(tag)) continue;
    const type = short(pos + 2);
    const count = long(pos + 4);
    if (tags.has(tag) || (type !== 3 && type !== 4) || !count || count > 65536) return null;
    if (tag !== 273 && tag !== 279 && count > (tag === 258 ? 4 : 1)) return null;
    const step = type === 3 ? 2 : 4;
    const offset = step * count > 4 ? long(pos + 8) : pos + 8;
    if (offset < 8 || offset + step * count > bytes.length) return null;
    tags.set(tag, Array.from({ length: count }, (_, n) => (type === 3 ? short : long)(offset + n * step)));
  }
  const value = (id, fallback) => tags.get(id)?.[0] ?? fallback;
  const width = value(256);
  const height = value(257);
  const rows = value(278, height);
  const offsets = tags.get(273);
  const lengths = tags.get(279);
  if (!width || !height || !rows || width > 1000000 || width * height > maxPixels) return null;
  if (offsets?.length !== Math.ceil(height / rows) || lengths?.length !== offsets.length) return null;
  if (offsets.some((v, i) => v < 8 || !lengths[i] || v + lengths[i] > bytes.length)) return null;
  if (value(284, 1) !== 1 || value(266, 1) !== 1) return null;
  const compression = value(259, 1);
  const photo = value(262);
  const samples = value(277, 1);
  const predictor = value(317, 1);
  const fax = compression === 3 || compression === 4;
  const t4 = value(292, 0);
  if (fax) {
    if (offsets.length !== 1 || ![0, 1].includes(photo) || samples !== 1 || value(258, 1) !== 1 || (t4 & 2)) return null;
  } else {
    if (![1, 5, 8, 32946, 32773].includes(compression) || ![1, 2].includes(predictor)) return null;
    if (!tags.get(258)?.every((bits) => bits === 8)) return null;
    if (photo === 2 ? ![3, 4].includes(samples) : ![0, 1].includes(photo) || ![1, 2].includes(samples)) return null;
  }
  return {
    width, height, rows, offsets, lengths, compression, photo, samples, predictor, fax, t4,
    orientation: value(274, 1), associated: value(338) === 1,
  };
}

/** One strip, bounded to its declared rows. TIFF PackBits uses 128 as a no-op. */
function strip(context, bytes, compression, size) {
  if (compression === 1) return bytes.length === size ? bytes.slice() : null;
  if (compression !== 32773) {
    const stream = context.stream(bytes, { Filter: compression === 5 ? 'LZWDecode' : 'FlateDecode' });
    return decodePDFRawStream(stream).getBytes(size + 1);
  }
  const out = new Uint8Array(size);
  let j = 0;
  for (let i = 0; i < bytes.length && j < size;) {
    const code = bytes[i++];
    if (code === 128) continue;
    const length = code < 128 ? code + 1 : 257 - code;
    if (j + length > size || i + (code < 128 ? length : 1) > bytes.length) return null;
    if (code < 128) {
      out.set(bytes.subarray(i, i + length), j);
      i += length;
    } else {
      out.fill(bytes[i++], j, j + length);
    }
    j += length;
  }
  return j === size ? out : null;
}

/** One image XObject and, only for translucent pixels, a soft mask. */
export function storeTiff(context, bytes, info, signal) {
  const { width, height, rows, offsets, lengths, compression, photo, samples, predictor, t4 } = info;
  const transform = fromExif(info.orientation);
  const image = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height };
  const data = (i) => bytes.subarray(offsets[i], offsets[i] + lengths[i]);
  if (info.fax) {
    const stream = context.stream(data(0), {
      ...image, ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'CCITTFaxDecode',
      DecodeParms: {
        Columns: width, Rows: height, K: compression === 4 ? -1 : (t4 & 1),
        EndOfLine: compression === 3, EncodedByteAlign: !!(t4 & 4), EndOfBlock: false, BlackIs1: photo === 1,
      },
    });
    return { ref: context.register(stream), width, height, transform };
  }
  const colours = photo === 2 ? 3 : 1;
  const pixels = new Uint8Array(width * height * colours);
  const opacity = samples > colours ? new Uint8Array(width * height) : null;
  let opaque = true;
  let position = 0;
  for (let i = 0; i < offsets.length; i++) {
    checkCancelled(signal);
    const size = Math.min(rows, height - i * rows) * width * samples;
    const part = strip(context, data(i), compression, size);
    if (part?.length !== size) return null;
    for (let from = 0; from < size; from += samples, position++) {
      // Undo horizontal differencing one row at a time, without changing the source bytes.
      if (predictor === 2 && position % width) {
        for (let c = 0; c < samples; c++) part[from + c] += part[from + c - samples];
      }
      const alpha = opacity ? part[from + colours] : 255;
      if (opacity) opacity[position] = alpha;
      if (alpha !== 255) opaque = false;
      for (let c = 0; c < colours; c++) {
        const value = photo === 0 ? 255 - part[from] : part[from + c];
        pixels[position * colours + c] = info.associated && alpha && alpha !== 255
          ? Math.min(255, Math.round(255 * value / alpha)) : value;
      }
    }
  }
  const dict = { ...image, BitsPerComponent: 8, ColorSpace: colours === 3 ? 'DeviceRGB' : 'DeviceGray' };
  if (!opaque) dict.SMask = context.register(context.flateStream(opacity, { ...dict, ColorSpace: 'DeviceGray' }));
  return { ref: context.register(context.flateStream(pixels, dict)), width, height, transform };
}
