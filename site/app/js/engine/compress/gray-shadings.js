// Black and white for shadings (gradients), changed in place so every sh and shading pattern that
// draws one sees the change: the app's PdfGrayShadings.kt.
//
// With a /Function (types 1 to 3 always, the meshes 4 to 7 sometimes) the function is replaced by a
// new one that gives gray, /ColorSpace becomes /DeviceGray and /Background its gray; a mesh's data
// stays. The old function objects are never changed, since they may be shared:
// - RGB (whose gray is linear) and an exponential function: one between the grays of its two ends.
// - RGB and a stitching function: the same bounds, each part converted, so hard stops stay sharp.
// - Anything else: a sampled function of 1024 grays (64 by 64 for a type 1 shading's two inputs).
// A mesh without a function has each vertex colour turned into one gray in its data, when its
// numbers are whole bytes. Anything that can't be read is left in colour, whole, and reported.
import { zlibSync } from '../../lib/fflate.js';
import { checkCancelled } from '../../core/errors.js';
import { GrayMath, meshGray, pdfNumber } from './gray-math.js';
import { makeFunction } from './gray-functions.js';
import { filtersOf, decodeAll } from './filters.js';
import {
  N, resolve, get, intOf, floats, dictOf, numberOf, numbersArray, replaceData, PDFArray, PDFDict, PDFStream, PDFNumber,
} from './gray-objects.js';

/** What Black and white made of a picture or a shading. */
export const AS_IT_WAS = 'as it was';
export const CHANGED = 'changed';
export const LEFT = 'left';

const ONE_INPUT_SIZE = 1024;
const TWO_INPUT_SIZE = 64;
const MAX_DEPTH = 8;

/** The most a mesh's data may inflate to. */
const MAX_MESH_BYTES = 1 << 28;

const isCancel = (e) => e?.name === 'CancelledError';

export class GrayShadings {
  /**
   * @param {object} ctx pdf-lib's PDFContext
   * @param {() => Promise<void>} check gives the page its turn now and then; throws CancelledError once cancelled
   * @param {AbortSignal} [signal]
   */
  constructor(ctx, check, signal) {
    this.ctx = ctx;
    this.check = check;
    this.signal = signal;
  }

  /** Turns `shading` gray, read in `space` (its /ColorSpace as the content drawing it resolves it). */
  async convert(shading, space) {
    await this.check();
    if (space.isGray || space.kind === 'none') return AS_IT_WAS;
    if (space.kind === 'unknown' || space.kind === 'pattern') return LEFT;
    const ctx = this.ctx;
    const dict = dictOf(shading);
    const type = intOf(ctx, dict, 'ShadingType');
    try {
      let background = null;
      const bg = get(ctx, dict, 'Background');
      if (bg instanceof PDFArray) {
        const values = floats(ctx, bg);
        if (!values) return LEFT;
        background = grayNumber(space.gray(padded(values, space.components)));
      }
      const fn = get(ctx, dict, 'Function');
      if (fn !== undefined && type >= 1 && type <= 7) {
        const gray = this.grayFunction(dict.get(N('Function')), space, type === 1 ? 2 : 1, dict, 0);
        dict.set(N('Function'), gray);
        finish(ctx, dict, background);
        return CHANGED;
      }
      if (type >= 4 && type <= 7 && shading instanceof PDFStream) return await this.mesh(shading, space, type, background);
      return LEFT;
    } catch (e) {
      if (isCancel(e)) throw e;
      // Functions that can't be read or throw for some input; a tint transform that fails.
      return LEFT;
    }
  }

  /**
   * A new function giving the gray of `fn` (a function, or an array of one-output functions, one per
   * component of `space`) for `inputs` inputs: a dictionary, or a reference to a new stream.
   */
  grayFunction(fn, space, inputs, shading, depth) {
    const ctx = this.ctx;
    const dict = dictOf(resolve(ctx, fn));
    if (dict && space.linear && inputs === 1 && depth < MAX_DEPTH) {
      const type = intOf(ctx, dict, 'FunctionType');
      if (type === 2) {
        const made = this.exponential(dict, space);
        if (made) return made;
      } else if (type === 3) {
        const made = this.stitching(dict, space, shading, depth);
        if (made) return made;
      }
    }
    return this.sampled(fn, space, inputs, shading);
  }

  /** An exponential function between the grays of its ends: the same /Domain and /N; null when its ends don't fit. */
  exponential(dict, space) {
    const ctx = this.ctx;
    const n = space.components;
    const c0Value = get(ctx, dict, 'C0');
    const c1Value = get(ctx, dict, 'C1');
    const c0 = c0Value === undefined ? new Array(n).fill(0) : floats(ctx, c0Value);
    const c1 = c1Value === undefined ? new Array(n).fill(1) : floats(ctx, c1Value);
    if (!c0 || !c1 || c0.length !== n || c1.length !== n) return null;
    const domain = get(ctx, dict, 'Domain');
    const exponent = get(ctx, dict, 'N');
    if (!(domain instanceof PDFArray) || numberOf(exponent) === undefined) return null;
    return ctx.obj({
      FunctionType: 2,
      Domain: domain,
      N: exponent,
      C0: [grayNumber(space.gray(c0))],
      C1: [grayNumber(space.gray(c1))],
    });
  }

  /** A stitching function with the same /Domain, /Bounds and /Encode, each part converted; null when it isn't whole. */
  stitching(dict, space, shading, depth) {
    const ctx = this.ctx;
    const parts = get(ctx, dict, 'Functions');
    const domain = get(ctx, dict, 'Domain');
    const bounds = get(ctx, dict, 'Bounds');
    const encode = get(ctx, dict, 'Encode');
    if (![parts, domain, bounds, encode].every((v) => v instanceof PDFArray) || parts.size() === 0) return null;
    const grays = PDFArray.withContext(ctx);
    for (let i = 0; i < parts.size(); i++) {
      if (resolve(ctx, parts.get(i)) == null) return null;
      grays.push(this.grayFunction(parts.get(i), space, 1, shading, depth + 1));
    }
    return ctx.obj({ FunctionType: 3, Domain: domain, Functions: grays, Bounds: bounds, Encode: encode });
  }

  /**
   * A sampled function (type 0, Flate) of the gray of `fn` at 1024 points over its domain, or 64 by
   * 64 for two inputs (the first varying fastest), each sample round(255 * gray). /Domain is the
   * function's (the first one's, for an array), else the shading's, else 0 to 1.
   */
  sampled(fn, space, inputs, shading) {
    const ctx = this.ctx;
    const value = resolve(ctx, fn);
    const functions = [];
    if (value instanceof PDFArray) {
      for (let i = 0; i < value.size(); i++) functions.push(makeFunction(ctx, value.get(i)));
    } else {
      functions.push(makeFunction(ctx, value));
    }
    if (!functions.length) throw new Error('A shading with no functions');
    const first = dictOf(value instanceof PDFArray ? resolve(ctx, value.get(0)) : value);
    const domain = domainOf(ctx, first, inputs) ?? domainOf(ctx, shading, inputs) ?? Array.from({ length: 2 * inputs }, (_, i) => i % 2);
    const sizes = inputs === 2 ? [TWO_INPUT_SIZE, TWO_INPUT_SIZE] : [ONE_INPUT_SIZE];
    const count = sizes.reduce((a, b) => a * b, 1);
    const samples = new Uint8Array(count);
    const input = new Array(inputs).fill(0);
    const colour = new Array(space.components).fill(0);
    for (let index = 0; index < count; index++) {
      if ((index & 0xff) === 0) checkCancelled(this.signal);
      let rest = index;
      for (let i = 0; i < inputs; i++) {
        const at = rest % sizes[i];
        rest = Math.floor(rest / sizes[i]);
        input[i] = Math.fround(domain[2 * i] + (at * (domain[2 * i + 1] - domain[2 * i])) / (sizes[i] - 1));
      }
      if (functions.length === 1) {
        const out = functions[0].eval(input);
        for (let c = 0; c < colour.length; c++) colour[c] = c < out.length ? out[c] : 0;
      } else {
        for (let c = 0; c < colour.length; c++) colour[c] = c < functions.length ? (functions[c].eval(input)[0] ?? 0) : 0;
      }
      samples[index] = GrayMath.level(space.gray(colour));
    }
    const stream = ctx.flateStream(samples, {
      FunctionType: 0,
      Domain: domain.map((v) => Number(pdfNumber(v))),
      Range: [0, 1],
      BitsPerSample: 8,
      Size: sizes,
    });
    return ctx.register(stream);
  }

  /**
   * A mesh without a function: each vertex's colour turned into one gray of the same bits in new
   * data, /Decode's colour part 0 to 1. Left in colour when its numbers aren't whole bytes, its
   * /Decode is short or its data can't be read whole.
   */
  async mesh(stream, space, type, background) {
    const ctx = this.ctx;
    const dict = stream.dict;
    const components = space.components;
    const decode = floats(ctx, get(ctx, dict, 'Decode'));
    if (!decode || decode.length < 4 + 2 * components) return LEFT;
    const { bytes, complete } = await decodeAll(ctx, stream.getContents(), filtersOf(ctx, dict), { maxBytes: MAX_MESH_BYTES, signal: this.signal });
    if (!complete) return LEFT;
    const gray = meshGray(
      type, intOf(ctx, dict, 'BitsPerFlag'), intOf(ctx, dict, 'BitsPerCoordinate'), intOf(ctx, dict, 'BitsPerComponent'),
      components, decode.slice(4, 4 + 2 * components), (c) => space.gray(c), bytes,
      () => checkCancelled(this.signal),
    );
    if (!gray) return LEFT;
    replaceData(stream, zlibSync(gray, { level: 6 }), 'FlateDecode');
    dict.set(N('Decode'), numbersArray(ctx, [decode[0], decode[1], decode[2], decode[3], 0, 1].map((v) => Number(pdfNumber(v)))));
    finish(ctx, dict, background);
    return CHANGED;
  }
}

/** /ColorSpace /DeviceGray and the gray /Background: the last of a shading's changes. */
function finish(ctx, dict, background) {
  dict.set(N('ColorSpace'), N('DeviceGray'));
  if (background != null) {
    const array = PDFArray.withContext(ctx);
    array.push(background);
    dict.set(N('Background'), array);
  }
}

/** A gray as the PDF number the app writes for it. */
const grayNumber = (gray) => PDFNumber.of(Number(pdfNumber(GrayMath.unit(gray))));

const padded = (values, n) => (values.length >= n ? values : [...values, ...new Array(n - values.length).fill(0)]);

/** `dict`'s /Domain when it has two numbers for each of `inputs`. */
function domainOf(ctx, dict, inputs) {
  if (!(dict instanceof PDFDict)) return null;
  const d = floats(ctx, get(ctx, dict, 'Domain'));
  return d && d.length >= 2 * inputs ? d.slice(0, 2 * inputs) : null;
}
