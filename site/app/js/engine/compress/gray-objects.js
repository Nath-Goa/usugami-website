// What Black and white needs of pdf-lib's objects: looking values up through references, reading
// numbers and names, decoding a small stream at once (a function's samples, a palette's table) and
// putting new data in place of a stream's, so every reference to it sees the change.
import {
  PDFName, PDFArray, PDFDict, PDFNumber, PDFRef, PDFStream, PDFString, PDFHexString, PDFBool,
} from '../../lib/pdf-lib.js';
import { Inflate } from '../../lib/fflate.js';
import {
  filtersOf, paramInt, predictorSink, lzwDecode, runLengthDecode, asciiHexDecode, ascii85Decode, READABLE, StreamError,
} from './filters.js';

export const N = (key) => PDFName.of(key);

/** `v` with its references followed (a few deep); undefined for a reference to nothing. */
export function resolve(ctx, v) {
  for (let i = 0; i < 8 && v instanceof PDFRef; i++) v = ctx.lookup(v);
  return v instanceof PDFRef ? undefined : v;
}

/** `dict[key]`, references followed. */
export const get = (ctx, dict, key) => (dict instanceof PDFDict ? resolve(ctx, dict.get(N(key))) : undefined);

/** The first of `keys` that `dict` has, references followed (an inline image's /CS or /ColorSpace). */
export function getAny(ctx, dict, ...keys) {
  for (const key of keys) {
    const v = get(ctx, dict, key);
    if (v !== undefined) return v;
  }
  return undefined;
}

export const isDict = (v) => v instanceof PDFDict;
export const isStream = (v) => v instanceof PDFStream;
export const isArray = (v) => v instanceof PDFArray;

/** The dictionary of a dictionary or a stream; undefined for anything else. */
export const dictOf = (v) => (v instanceof PDFStream ? v.dict : v instanceof PDFDict ? v : undefined);

/** The text of a name, or undefined. */
export const nameOf = (v) => (v instanceof PDFName ? v.decodeText() : undefined);

/** A number's value, or undefined. */
export const numberOf = (v) => (v instanceof PDFNumber ? v.asNumber() : undefined);

/** An integer entry, or `fallback`. */
export function intOf(ctx, dict, key, fallback = -1) {
  const n = numberOf(get(ctx, dict, key));
  return n !== undefined && Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/** A boolean entry, or `fallback`. */
export function boolOf(ctx, dict, key, fallback = false) {
  const v = get(ctx, dict, key);
  return v instanceof PDFBool ? v.asBoolean() : fallback;
}

/** The numbers of an array (references followed), or null when one isn't a number. */
export function floats(ctx, array) {
  if (!(array instanceof PDFArray)) return null;
  const out = new Array(array.size());
  for (let i = 0; i < out.length; i++) {
    const n = numberOf(resolve(ctx, array.get(i)));
    if (n === undefined || !Number.isFinite(n)) return null;
    out[i] = n;
  }
  return out;
}

/** Item `i` of an array, references followed; undefined past its end. */
export const item = (ctx, array, i) => (array instanceof PDFArray && i < array.size() ? resolve(ctx, array.get(i)) : undefined);

/** A string's bytes (literal or hex), or undefined. */
export const stringBytes = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.asBytes() : undefined);

/** An array of PDF numbers. */
export function numbersArray(ctx, values) {
  const a = PDFArray.withContext(ctx);
  for (const v of values) a.push(PDFNumber.of(v));
  return a;
}

/** The filter names of a /Filter (a name or an array of names); [] for none, null for anything else. */
export function filterNames(ctx, value) {
  const v = resolve(ctx, value);
  if (v == null) return [];
  if (v instanceof PDFName) return [v.decodeText()];
  if (v instanceof PDFArray) {
    const out = [];
    for (let i = 0; i < v.size(); i++) {
      const n = resolve(ctx, v.get(i));
      if (!(n instanceof PDFName)) return null;
      out.push(n.decodeText());
    }
    return out;
  }
  return null;
}

/**
 * A stream's data with its filters undone, at once, for small streams (functions, palettes,
 * a /DA's font): at most `maxBytes`. Throws StreamError for a filter it can't undo, data that grows
 * past the limit or data cut short or damaged (`complete` false is never handed back: a function
 * read from part of its samples would give wrong colours).
 * @returns {Uint8Array}
 */
export function decodeSync(ctx, stream, maxBytes = 1 << 24) {
  return decodeBytesSync(ctx, stream.getContents(), filtersOf(ctx, stream.dict), maxBytes);
}

/** decodeSync for data as stored and its filters (from filtersOf): an inline image's, say. */
export function decodeBytesSync(ctx, data, filters, maxBytes = 1 << 24) {
  let bytes = data;
  for (const filter of filters) {
    if (!READABLE.has(filter.name)) throw new StreamError(`Unsupported filter ${filter.name}`);
    const chunks = [];
    let size = 0;
    const collector = {
      push(chunk) {
        size += chunk.length;
        if (size > maxBytes) throw new StreamError('Stream too large');
        chunks.push(chunk.slice());
        return false;
      },
    };
    const predictor = paramInt(ctx, filter.params, 'Predictor', 1);
    const usesPredictor = (filter.name === 'FlateDecode' || filter.name === 'LZWDecode') && predictor > 1;
    const target = usesPredictor ? predictorSink(ctx, filter.params, collector) : collector;
    let complete;
    switch (filter.name) {
      case 'FlateDecode': complete = inflateSync(bytes, target); break;
      case 'LZWDecode': {
        const r = lzwDecode(bytes, paramInt(ctx, filter.params, 'EarlyChange', 1) !== 0, maxBytes);
        target.push(r.bytes);
        complete = r.complete;
        break;
      }
      case 'RunLengthDecode': {
        const r = runLengthDecode(bytes, maxBytes);
        target.push(r.bytes);
        complete = r.complete;
        break;
      }
      case 'ASCIIHexDecode': target.push(asciiHexDecode(bytes)); complete = true; break;
      default: {
        const r = ascii85Decode(bytes);
        target.push(r.bytes);
        complete = r.complete;
      }
    }
    if (usesPredictor) complete = target.finish() && complete;
    if (!complete) throw new StreamError('Damaged stream');
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    bytes = out;
  }
  return bytes;
}

/** zlib (or raw deflate) data inflated into `sink` at once: whether it reached its last block. */
function inflateSync(bytes, sink) {
  let body = bytes;
  if (bytes.length >= 2 && (bytes[0] & 0x0f) === 8 && (bytes[0] >> 4) <= 7 && ((bytes[0] << 8) | bytes[1]) % 31 === 0) {
    if (bytes[1] & 0x20) return false;
    body = bytes.subarray(2);
  }
  let ended = false;
  const inflater = new Inflate();
  inflater.ondata = (chunk, final) => {
    if (final) ended = true;
    if (chunk.length) sink.push(chunk);
  };
  try {
    inflater.push(body, false);
    if (!ended) inflater.push(new Uint8Array(0), true);
  } catch (e) {
    if (e instanceof StreamError) throw e;
    // Damaged: what was inflated has been passed on.
  }
  return ended;
}

/**
 * Puts `bytes` in place of `stream`'s data, stored with `filter` (a name, or null for none), so
 * every reference to it (a form, a pattern, a glyph, a picture with its masks) sees the change;
 * whatever else told how the old data was stored goes (the app's replaceData).
 */
export function replaceData(stream, bytes, filter = 'FlateDecode') {
  stream.updateContents(bytes);
  const dict = stream.dict;
  if (filter) dict.set(N('Filter'), N(filter));
  else dict.delete(N('Filter'));
  for (const key of ['DecodeParms', 'F', 'FFilter', 'FDecodeParms', 'DL']) dict.delete(N(key));
}

export { PDFName, PDFArray, PDFDict, PDFNumber, PDFRef, PDFStream, PDFString, PDFHexString, PDFBool, StreamError };
