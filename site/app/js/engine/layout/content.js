// A page's content read as the app reads it (PDFBox's PDPage.getContents, COSStream.createInputStream,
// FlateFilter, LZWFilter and Predictor, in pdfbox-android 2.0.27): what can be read of a stream that
// is cut short, or damaged past its first kilobyte, is kept, so one such page doesn't stop the
// sheets being made, and the page draws what the app draws of it. Pages per sheet reads a page's
// content to join streams into one form, and to find the pictures the page draws.
import { PDFArray, PDFDict, PDFName, PDFNull, PDFRawStream, decodePDFRawStream } from '../../lib/pdf-lib.js';
import { Inflate } from '../../lib/fflate.js';
import { nm, resolve, numberOf } from '../cleanup.js';

/** Decoded content larger than this is taken for unreadable rather than filling memory (as cleanup.js). */
export const MAX_DECODED = 128 * 1024 * 1024;

/** PDFBox inflates into a buffer of this size; damage before the first one is filled fails. */
export const FIRST_WRITE = 1024;

/** The compressed data is fed in pieces of this size, so that a small bomb fails early. */
const STEP = 16 * 1024;

const NEWLINE = new Uint8Array([0x0a]);

class TooLarge extends Error {}

function concat(chunks, total) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * Inflates the first `length` bytes of `raw` (raw deflate) as far as they go. It is never told
 * that the data ends, so data cut short gives all it holds, as zlib gives it; damage throws.
 */
function inflateStart(raw, length) {
  const chunks = [];
  let total = 0;
  const inflater = new Inflate((chunk) => {
    total += chunk.length;
    if (total > MAX_DECODED) throw new TooLarge('Stream too large');
    if (chunk.length) chunks.push(chunk);
  });
  for (let at = 0; at < length; at += STEP) inflater.push(raw.subarray(at, Math.min(at + STEP, length)), false);
  return concat(chunks, total);
}

/**
 * FlateDecode as PDFBox's FlateFilter decodes it for the app: the first two bytes (the zlib header)
 * skipped, whatever they are, and the checksum not read; data cut short gives what it holds.
 * Damaged data gives what came before the damage, or throws when that is under FIRST_WRITE bytes:
 * PDFBox inflates a kilobyte at a time, keeps what it has written when the damage comes, and fails
 * when it has written nothing yet.
 */
export function inflateLeniently(data) {
  const raw = data.subarray(Math.min(2, data.length));
  try {
    return inflateStart(raw, raw.length);
  } catch (error) {
    if (error instanceof TooLarge) throw error;
    // The longest start of the data that reads without meeting the damage: every longer start
    // meets it too (zlib reads a stream from its start, and a start cut short only stops).
    let good = 0;
    let bad = raw.length;
    while (bad - good > 1) {
      const middle = Math.floor((good + bad) / 2);
      try {
        inflateStart(raw, middle);
        good = middle;
      } catch (e) {
        if (e instanceof TooLarge) throw e;
        bad = middle;
      }
    }
    const kept = inflateStart(raw, good);
    if (kept.length < FIRST_WRITE) throw error;
    return kept;
  }
}

/** A dictionary's entry as PDFBox's COSDictionary.getInt reads it: a number cut to an int, else `fallback`. */
function intOf(ctx, dict, key, fallback) {
  const value = dict ? numberOf(ctx, dict.get(nm(key))) : undefined;
  if (value === undefined) return fallback;
  if (Number.isNaN(value)) return 0;
  return Math.max(-2147483648, Math.min(2147483647, Math.trunc(value)));
}

/** Java's int division, which rounds toward zero. */
const idiv = (a, b) => Math.trunc(a / b);
/** A byte as Java holds it: -128 to 127. */
const signed = (b) => (b << 24) >> 24;

function getBitSeq(by, startBit, bitSize) {
  const mask = (1 << bitSize) - 1;
  return (by >>> startBit) & mask;
}

function calcSetBitSeq(by, startBit, bitSize, val) {
  let mask = (1 << bitSize) - 1;
  const truncatedVal = val & mask;
  mask = ~(mask << startBit);
  return (by & mask) | (truncatedVal << startBit);
}

/** One row undone in place (PDFBox's Predictor.decodePredictorRow), `last` being the row above, decoded. */
function decodeRow(predictor, colors, bitsPerComponent, columns, row, last) {
  if (predictor === 1) return;
  const bytesPerPixel = idiv(colors * bitsPerComponent + 7, 8);
  const length = row.length;
  switch (predictor) {
    case 2: // TIFF
      if (bitsPerComponent === 8) {
        for (let p = bytesPerPixel; p < length; p++) row[p] = row[p] + row[p - bytesPerPixel];
      } else if (bitsPerComponent === 16) {
        for (let p = bytesPerPixel; p < length - 1; p += 2) {
          const sum = ((row[p] << 8) + row[p + 1]) + ((row[p - bytesPerPixel] << 8) + row[p - bytesPerPixel + 1]);
          row[p] = (sum >> 8) & 0xff;
          row[p + 1] = sum & 0xff;
        }
      } else if (bitsPerComponent === 1 && colors === 1) {
        for (let p = 0; p < length; p++) {
          for (let bit = 7; bit >= 0; bit--) {
            if (p === 0 && bit === 7) continue;
            const sub = (row[p] >> bit) & 1;
            const left = bit === 7 ? row[p - 1] & 1 : (row[p] >> (bit + 1)) & 1;
            if (((sub + left) & 1) === 0) row[p] &= ~(1 << bit);
            else row[p] |= 1 << bit;
          }
        }
      } else {
        const elements = columns * colors;
        for (let p = colors; p < elements; p++) {
          const bytePosSub = idiv(p * bitsPerComponent, 8);
          const bitPosSub = 8 - ((p * bitsPerComponent) % 8) - bitsPerComponent;
          const bytePosLeft = idiv((p - colors) * bitsPerComponent, 8);
          const bitPosLeft = 8 - (((p - colors) * bitsPerComponent) % 8) - bitsPerComponent;
          const sub = getBitSeq(signed(row[bytePosSub]), bitPosSub, bitsPerComponent);
          const left = getBitSeq(signed(row[bytePosLeft]), bitPosLeft, bitsPerComponent);
          row[bytePosSub] = calcSetBitSeq(signed(row[bytePosSub]), bitPosSub, bitsPerComponent, sub + left);
        }
      }
      break;
    case 11: // PNG Sub
      for (let p = bytesPerPixel; p < length; p++) row[p] = row[p] + row[p - bytesPerPixel];
      break;
    case 12: // PNG Up
      for (let p = 0; p < length; p++) row[p] = row[p] + last[p];
      break;
    case 13: // PNG Average
      for (let p = 0; p < length; p++) {
        const left = p - bytesPerPixel >= 0 ? row[p - bytesPerPixel] : 0;
        row[p] = row[p] + idiv(left + last[p], 2);
      }
      break;
    case 14: { // PNG Paeth
      for (let p = 0; p < length; p++) {
        const a = p - bytesPerPixel >= 0 ? row[p - bytesPerPixel] : 0;
        const b = last[p];
        const c = p - bytesPerPixel >= 0 ? last[p - bytesPerPixel] : 0;
        const value = a + b - c;
        const pa = Math.abs(value - a);
        const pb = Math.abs(value - b);
        const pc = Math.abs(value - c);
        if (pa <= pb && pa <= pc) row[p] = row[p] + a;
        else if (pb <= pc) row[p] = row[p] + b;
        else row[p] = row[p] + c;
      }
      break;
    }
    default: // 10 (PNG None), and what isn't a predictor: the row as it is
      break;
  }
}

/**
 * `bytes` with the predictor of `parms` undone, as PDFBox's PredictorOutputStream undoes it for
 * FlateDecode and LZWDecode: PNG predictors (10 and up) read each row's own from the byte before
 * it, a last row cut short is filled up with zeros. No predictor (or 1): `bytes` itself.
 */
function unpredict(ctx, bytes, parms) {
  const predictor = intOf(ctx, parms, 'Predictor', -1);
  if (predictor <= 1) return bytes;
  const colors = Math.min(intOf(ctx, parms, 'Colors', 1), 32);
  const bitsPerComponent = intOf(ctx, parms, 'BitsPerComponent', 8);
  const columns = intOf(ctx, parms, 'Columns', 1);
  // PDFBox would loop for ever, or fail, on rows of no length; these can't be read.
  if (colors < 1 || bitsPerComponent < 1 || columns < 1) throw new Error('A predictor with rows of no size');
  const rowLength = idiv(columns * colors * bitsPerComponent + 7, 8);
  const perRow = predictor >= 10;
  const rows = perRow ? Math.ceil(bytes.length / (rowLength + 1)) : Math.ceil(bytes.length / rowLength);
  if (rows * rowLength > MAX_DECODED) throw new Error('Stream too large');
  const out = new Uint8Array(rows * rowLength);
  let written = 0;
  let current = new Uint8Array(rowLength);
  let last = new Uint8Array(rowLength);
  let rowPredictor = predictor;
  let filled = 0;
  let predictorRead = false;
  const writeRow = () => {
    decodeRow(rowPredictor, colors, bitsPerComponent, columns, current, last);
    out.set(current, written);
    written += rowLength;
    [last, current] = [current, last];
    filled = 0;
    predictorRead = false;
  };
  for (let at = 0; at < bytes.length;) {
    if (perRow && filled === 0 && !predictorRead) {
      // Read as Java reads a byte: one of 128 or more is no predictor.
      rowPredictor = signed(bytes[at]) + 10;
      at++;
      predictorRead = true;
    } else {
      const n = Math.min(rowLength - filled, bytes.length - at);
      current.set(bytes.subarray(at, at + n), filled);
      filled += n;
      at += n;
      if (filled === rowLength) writeRow();
    }
  }
  if (filled > 0) {
    current.fill(0, filled);
    writeRow();
  }
  return out.subarray(0, written);
}

/** pdf-lib's decoders, for the filters PDFBox also reads without a predictor of its own. */
const PLAIN = new Map([
  ['ASCIIHexDecode', 'ASCIIHexDecode'], ['AHx', 'ASCIIHexDecode'],
  ['ASCII85Decode', 'ASCII85Decode'], ['A85', 'ASCII85Decode'],
  ['RunLengthDecode', 'RunLengthDecode'], ['RL', 'RunLengthDecode'],
]);

function viaPdfLib(ctx, bytes, filter, parms) {
  const dict = PDFDict.withContext(ctx);
  dict.set(nm('Filter'), nm(filter));
  if (parms) dict.set(nm('DecodeParms'), parms);
  const decoded = decodePDFRawStream(PDFRawStream.of(dict, bytes)).decode();
  if (decoded.length > MAX_DECODED) throw new Error('Stream too large');
  return decoded;
}

/** The first of `keys` `dict` has (PDFBox's getDictionaryObject(first, second)). */
function entryOf(ctx, dict, ...keys) {
  for (const key of keys) {
    const value = resolve(ctx, dict.get(nm(key)));
    if (value !== undefined && value !== PDFNull) return value;
  }
  return undefined;
}

/** The decode parameters of filter `index` (PDFBox's Filter.getDecodeParams), or undefined. */
function parmsOf(ctx, dict, index) {
  const filter = entryOf(ctx, dict, 'F', 'Filter');
  const parms = entryOf(ctx, dict, 'DP', 'DecodeParms');
  if (filter instanceof PDFName && parms instanceof PDFDict) return parms;
  if (filter instanceof PDFArray && parms instanceof PDFArray && index < parms.size()) {
    const parm = resolve(ctx, parms.get(index));
    if (parm instanceof PDFDict) return parm;
  }
  return undefined;
}

/**
 * The decoded bytes of content stream `stream`, as the app reads them: through each of its filters
 * in turn, leniently as above. Throws (the app fails too) when a filter can't be read at all, or
 * isn't one for content (a picture's, or none PDFBox knows).
 */
export function readContent(ctx, stream) {
  let bytes = stream.getContents();
  const filterValue = resolve(ctx, stream.dict.get(nm('Filter')));
  let filters = [];
  if (filterValue instanceof PDFName) filters = [filterValue];
  else if (filterValue instanceof PDFArray) {
    filters = filterValue.asArray().map((f) => resolve(ctx, f));
    if (filters.some((f) => !(f instanceof PDFName))) throw new Error('Not a filter');
  }
  filters.forEach((filter, index) => {
    const name = filter.decodeText();
    const parms = parmsOf(ctx, stream.dict, index);
    if (name === 'FlateDecode' || name === 'Fl') {
      bytes = unpredict(ctx, inflateLeniently(bytes), parms);
    } else if (name === 'LZWDecode' || name === 'LZW') {
      const early = intOf(ctx, parms, 'EarlyChange', 1);
      const own = PDFDict.withContext(ctx);
      own.set(nm('EarlyChange'), ctx.obj(early === 0 ? 0 : 1));
      bytes = unpredict(ctx, viaPdfLib(ctx, bytes, 'LZWDecode', own), parms);
    } else if (PLAIN.has(name)) {
      bytes = viaPdfLib(ctx, bytes, PLAIN.get(name), undefined);
    } else if (name !== 'Crypt') {
      // Crypt: the identity filter here (the PDF itself is decrypted when opened).
      throw new Error(`A filter that isn't for content: ${name}`);
    }
  });
  return bytes;
}

/**
 * The content of `streams` (a page's, in order) read as one, as PDFBox joins them: each followed
 * by a line break. Throws as readContent throws.
 */
export function joinContent(ctx, streams) {
  const parts = [];
  let total = 0;
  for (const stream of streams) {
    const bytes = readContent(ctx, stream);
    parts.push(bytes, NEWLINE);
    total += bytes.length + 1;
  }
  const joined = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}
