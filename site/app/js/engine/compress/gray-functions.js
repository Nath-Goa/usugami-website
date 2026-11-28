// PDF functions (PDF 32000-1 7.10), read as PDFBox's PDFunction reads them, for Black and white:
// tint transforms give a spot colour's alternate colour, and a shading's function its colour along
// the gradient. Types 0 (sampled), 2 (exponential), 3 (stitching) and 4 (PostScript calculator),
// and /Identity. makeFunction throws FunctionError for one that can't be read; a function can also
// throw it for some inputs only (a calculator program whose stack runs out).
import {
  resolve, get, intOf, floats, dictOf, nameOf, decodeSync, PDFArray, PDFStream,
} from './gray-objects.js';

export class FunctionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FunctionError';
  }
}

/** Stitching functions inside stitching functions deeper than this can't be read. */
const MAX_DEPTH = 16;

/** The most samples a type 0 function may have. */
const MAX_SAMPLES = 1 << 24;

/** The most operations a calculator program may run for one input (a loop can't be written, but a long one can). */
const MAX_STEPS = 100000;

const clip = (v, min, max) => (v < min ? min : v > max ? max : v);

const interpolate = (x, x0, x1, y0, y1) => (x1 === x0 ? y0 : y0 + ((x - x0) * (y1 - y0)) / (x1 - x0));

/**
 * The function `value` names: `{ eval(input: number[]) => number[] }`.
 * @param {object} ctx pdf-lib's PDFContext
 */
export function makeFunction(ctx, value, depth = 0) {
  const v = resolve(ctx, value);
  if (nameOf(v) === 'Identity') return { eval: (input) => input.slice() };
  const dict = dictOf(v);
  if (!dict || depth > MAX_DEPTH) throw new FunctionError('Not a function');
  const domain = floats(ctx, get(ctx, dict, 'Domain'));
  if (!domain || domain.length < 2 || domain.length % 2) throw new FunctionError('A function without a /Domain');
  const rangeValue = get(ctx, dict, 'Range');
  const range = rangeValue === undefined ? null : floats(ctx, rangeValue);
  if (rangeValue !== undefined && (!range || range.length % 2)) throw new FunctionError('A damaged /Range');
  const inputs = domain.length / 2;
  let inner;
  switch (intOf(ctx, dict, 'FunctionType')) {
    case 0: inner = sampled(ctx, v, dict, domain, range); break;
    case 2: inner = exponential(ctx, dict); break;
    case 3: inner = stitching(ctx, dict, domain, depth); break;
    case 4: inner = calculator(ctx, v, range); break;
    default: throw new FunctionError('Unknown function type');
  }
  return {
    eval(input) {
      const x = new Array(inputs);
      for (let i = 0; i < inputs; i++) x[i] = clip(Number.isNaN(input[i]) || input[i] === undefined ? 0 : input[i], domain[2 * i], domain[2 * i + 1]);
      const out = inner(x);
      if (!range) return out;
      const n = Math.min(out.length, range.length / 2);
      for (let j = 0; j < n; j++) out[j] = clip(out[j], range[2 * j], range[2 * j + 1]);
      return out;
    },
  };
}

/** Type 2: C0 + x^N (C1 - C0). */
function exponential(ctx, dict) {
  const c0Value = get(ctx, dict, 'C0');
  const c1Value = get(ctx, dict, 'C1');
  const c0 = c0Value === undefined ? [0] : floats(ctx, c0Value);
  const c1 = c1Value === undefined ? [1] : floats(ctx, c1Value);
  const n = get(ctx, dict, 'N')?.asNumber?.();
  if (!c0 || !c1 || n === undefined || !Number.isFinite(n)) throw new FunctionError('A damaged exponential function');
  const count = Math.min(c0.length, c1.length);
  return ([x]) => {
    const xn = x ** n;
    const out = new Array(count);
    for (let j = 0; j < count; j++) out[j] = c0[j] + xn * (c1[j] - c0[j]);
    return out;
  };
}

/** Type 3: one of /Functions by /Bounds, its input mapped by /Encode. */
function stitching(ctx, dict, domain, depth) {
  const list = get(ctx, dict, 'Functions');
  const bounds = floats(ctx, get(ctx, dict, 'Bounds'));
  const encode = floats(ctx, get(ctx, dict, 'Encode'));
  if (!(list instanceof PDFArray) || list.size() === 0 || !bounds || !encode) throw new FunctionError('A damaged stitching function');
  const k = list.size();
  if (bounds.length < k - 1 || encode.length < 2 * k) throw new FunctionError('A damaged stitching function');
  const parts = [];
  for (let i = 0; i < k; i++) parts.push(makeFunction(ctx, list.get(i), depth + 1));
  return ([x]) => {
    let i = 0;
    while (i < k - 1 && x >= bounds[i]) i++;
    const low = i === 0 ? domain[0] : bounds[i - 1];
    const high = i === k - 1 ? domain[1] : bounds[i];
    return parts[i].eval([interpolate(x, low, high, encode[2 * i], encode[2 * i + 1])]);
  };
}

/** Type 0: samples in a table, multilinear between them (as PDFBox and pdf.js read them). */
function sampled(ctx, stream, dict, domain, range) {
  if (!(stream instanceof PDFStream) || !range) throw new FunctionError('A damaged sampled function');
  const m = domain.length / 2;
  const n = range.length / 2;
  const size = floats(ctx, get(ctx, dict, 'Size'));
  const bps = intOf(ctx, dict, 'BitsPerSample');
  if (!size || size.length < m || ![1, 2, 4, 8, 12, 16, 24, 32].includes(bps)) throw new FunctionError('A damaged sampled function');
  const sizes = size.slice(0, m).map((s) => Math.trunc(s));
  let total = n;
  for (const s of sizes) {
    if (!(s >= 1)) throw new FunctionError('A damaged sampled function');
    total *= s;
  }
  if (total > MAX_SAMPLES) throw new FunctionError('Too many samples');
  const encodeValue = floats(ctx, get(ctx, dict, 'Encode'));
  const encode = encodeValue && encodeValue.length >= 2 * m ? encodeValue : sizes.flatMap((s) => [0, s - 1]);
  const decodeValue = floats(ctx, get(ctx, dict, 'Decode'));
  const decode = decodeValue && decodeValue.length >= 2 * n ? decodeValue : range;
  let data;
  try {
    data = decodeSync(ctx, stream);
  } catch {
    throw new FunctionError('Samples that can\'t be read');
  }
  if (data.length * 8 < total * bps) throw new FunctionError('Too few samples');
  const samples = new Float64Array(total);
  const max = 2 ** bps - 1;
  for (let i = 0; i < total; i++) {
    const bit = i * bps;
    let value = 0;
    if (bps % 8 === 0) {
      for (let b = 0; b < bps / 8; b++) value = value * 256 + data[(bit >> 3) + b];
    } else {
      for (let b = 0; b < bps; b++) {
        const at = bit + b;
        value = value * 2 + ((data[at >> 3] >> (7 - (at & 7))) & 1);
      }
    }
    samples[i] = value;
  }
  return (x) => {
    // Each input encoded into the table, with its two neighbouring sample positions and the weight.
    const low = new Array(m);
    const weight = new Array(m);
    for (let i = 0; i < m; i++) {
      const e = clip(interpolate(x[i], domain[2 * i], domain[2 * i + 1], encode[2 * i], encode[2 * i + 1]), 0, sizes[i] - 1);
      low[i] = Math.min(Math.floor(e), Math.max(0, sizes[i] - 2));
      weight[i] = sizes[i] === 1 ? 0 : e - low[i];
    }
    const out = new Array(n).fill(0);
    // Every corner of the cell around the point, weighted.
    for (let corner = 0; corner < 1 << m; corner++) {
      let w = 1;
      let index = 0;
      let stride = 1;
      for (let i = 0; i < m; i++) {
        const up = (corner >> i) & 1;
        w *= up ? weight[i] : 1 - weight[i];
        const at = Math.min(sizes[i] - 1, low[i] + up);
        index += at * stride;
        stride *= sizes[i];
      }
      if (w === 0) continue;
      for (let j = 0; j < n; j++) out[j] += w * samples[index * n + j];
    }
    for (let j = 0; j < n; j++) out[j] = interpolate(out[j], 0, max, decode[2 * j], decode[2 * j + 1]);
    return out;
  };
}

// ---- Type 4: PostScript calculator ----------------------------------------------------------------

/** A calculator function: its program parsed once, run for each input. */
function calculator(ctx, stream, range) {
  if (!(stream instanceof PDFStream) || !range) throw new FunctionError('A damaged calculator function');
  let text;
  try {
    const bytes = decodeSync(ctx, stream, 1 << 20);
    text = '';
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  } catch {
    throw new FunctionError('A program that can\'t be read');
  }
  const program = parseProgram(text);
  const outputs = range.length / 2;
  return (x) => {
    const stack = [...x];
    run(program, stack, { steps: 0 });
    if (stack.length < outputs) throw new FunctionError('The program gave too few values');
    return stack.slice(stack.length - outputs).map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v));
  };
}

/** The program `{ ... }` as nested arrays of numbers, booleans and operator names. */
function parseProgram(text) {
  const tokens = text.match(/[{}]|[^\s{}%]+|%[^\n\r]*/g) ?? [];
  let i = 0;
  const block = () => {
    const out = [];
    while (i < tokens.length) {
      const t = tokens[i++];
      if (t.startsWith('%')) continue;
      if (t === '{') out.push(block());
      else if (t === '}') return out;
      else if (t === 'true' || t === 'false') out.push(t === 'true');
      else if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) out.push(Number(t));
      else if (OPERATORS.has(t)) out.push({ op: t });
      else throw new FunctionError(`Unknown operator ${t}`);
    }
    return out;
  };
  while (i < tokens.length && tokens[i] !== '{') i++;
  if (i >= tokens.length) throw new FunctionError('No program');
  i++;
  return block();
}

const OPERATORS = new Set([
  'abs', 'add', 'atan', 'ceiling', 'cos', 'cvi', 'cvr', 'div', 'exp', 'floor', 'idiv', 'ln', 'log', 'mod', 'mul',
  'neg', 'round', 'sin', 'sqrt', 'sub', 'truncate', 'and', 'bitshift', 'eq', 'false', 'ge', 'gt', 'le', 'lt', 'ne',
  'not', 'or', 'true', 'xor', 'if', 'ifelse', 'copy', 'dup', 'exch', 'index', 'pop', 'roll',
]);

function run(program, stack, budget) {
  const pop = () => {
    if (!stack.length) throw new FunctionError('Stack underflow');
    return stack.pop();
  };
  const num = () => {
    const v = pop();
    return typeof v === 'boolean' ? (v ? 1 : 0) : v;
  };
  for (let k = 0; k < program.length; k++) {
    if (++budget.steps > MAX_STEPS) throw new FunctionError('A program that runs too long');
    const t = program[k];
    if (typeof t === 'number' || typeof t === 'boolean') {
      stack.push(t);
      continue;
    }
    if (Array.isArray(t)) {
      // A procedure: only as the operand of if or ifelse.
      const next = program[k + 1];
      const after = program[k + 2];
      if (next && !Array.isArray(next) && next.op === 'if') {
        if (pop()) run(t, stack, budget);
        k += 1;
      } else if (Array.isArray(next) && after && after.op === 'ifelse') {
        run(pop() ? t : next, stack, budget);
        k += 2;
      } else {
        throw new FunctionError('A procedure out of place');
      }
      continue;
    }
    if (stack.length > 1000) throw new FunctionError('Stack overflow');
    switch (t.op) {
      case 'abs': stack.push(Math.abs(num())); break;
      case 'add': { const b = num(); stack.push(num() + b); break; }
      case 'atan': {
        const den = num();
        const angle = (Math.atan2(num(), den) * 180) / Math.PI;
        stack.push(angle < 0 ? angle + 360 : angle);
        break;
      }
      case 'ceiling': stack.push(Math.ceil(num())); break;
      case 'cos': stack.push(Math.cos((num() * Math.PI) / 180)); break;
      case 'cvi': stack.push(Math.trunc(num())); break;
      case 'cvr': stack.push(num()); break;
      case 'div': { const b = num(); stack.push(num() / b); break; }
      case 'exp': { const e = num(); stack.push(num() ** e); break; }
      case 'floor': stack.push(Math.floor(num())); break;
      case 'idiv': {
        const b = Math.trunc(num());
        const a = Math.trunc(num());
        if (b === 0) throw new FunctionError('Division by zero');
        stack.push(Math.trunc(a / b));
        break;
      }
      case 'ln': stack.push(Math.log(num())); break;
      case 'log': stack.push(Math.log10(num())); break;
      case 'mod': {
        const b = Math.trunc(num());
        const a = Math.trunc(num());
        if (b === 0) throw new FunctionError('Division by zero');
        stack.push(a % b);
        break;
      }
      case 'mul': { const b = num(); stack.push(num() * b); break; }
      case 'neg': stack.push(-num()); break;
      case 'round': stack.push(Math.floor(num() + 0.5)); break;
      case 'sin': stack.push(Math.sin((num() * Math.PI) / 180)); break;
      case 'sqrt': stack.push(Math.sqrt(num())); break;
      case 'sub': { const b = num(); stack.push(num() - b); break; }
      case 'truncate': stack.push(Math.trunc(num())); break;
      case 'and': case 'or': case 'xor': {
        const b = pop();
        const a = pop();
        if (typeof a === 'boolean' && typeof b === 'boolean') {
          stack.push(t.op === 'and' ? a && b : t.op === 'or' ? a || b : a !== b);
        } else {
          const x = Math.trunc(Number(a));
          const y = Math.trunc(Number(b));
          stack.push(t.op === 'and' ? x & y : t.op === 'or' ? x | y : x ^ y);
        }
        break;
      }
      case 'not': {
        const a = pop();
        stack.push(typeof a === 'boolean' ? !a : ~Math.trunc(a));
        break;
      }
      case 'bitshift': {
        const shift = Math.trunc(num());
        const a = Math.trunc(num());
        stack.push(shift >= 0 ? a << shift : a >> -shift);
        break;
      }
      case 'eq': { const b = pop(); stack.push(pop() === b); break; }
      case 'ne': { const b = pop(); stack.push(pop() !== b); break; }
      case 'ge': { const b = num(); stack.push(num() >= b); break; }
      case 'gt': { const b = num(); stack.push(num() > b); break; }
      case 'le': { const b = num(); stack.push(num() <= b); break; }
      case 'lt': { const b = num(); stack.push(num() < b); break; }
      case 'true': stack.push(true); break;
      case 'false': stack.push(false); break;
      case 'copy': {
        const n = Math.trunc(num());
        if (n < 0 || n > stack.length) throw new FunctionError('Stack underflow');
        stack.push(...stack.slice(stack.length - n));
        break;
      }
      case 'dup': { const a = pop(); stack.push(a, a); break; }
      case 'exch': { const b = pop(); const a = pop(); stack.push(b, a); break; }
      case 'index': {
        const n = Math.trunc(num());
        if (n < 0 || n >= stack.length) throw new FunctionError('Stack underflow');
        stack.push(stack[stack.length - 1 - n]);
        break;
      }
      case 'pop': pop(); break;
      case 'roll': {
        const j = Math.trunc(num());
        const n = Math.trunc(num());
        if (n < 0 || n > stack.length) throw new FunctionError('Stack underflow');
        if (n > 0) {
          const part = stack.splice(stack.length - n, n);
          const s = ((j % n) + n) % n;
          stack.push(...part.slice(n - s), ...part.slice(0, n - s));
        }
        break;
      }
      default:
        // 'if' and 'ifelse' without their procedures.
        throw new FunctionError(`${t.op} out of place`);
    }
  }
}
