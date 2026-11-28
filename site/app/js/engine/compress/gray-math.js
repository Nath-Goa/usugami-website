// Black and white's colour arithmetic (the app's GrayMath.kt, GraySpace.kt, GrayPixels.kt and
// MeshGray.kt): how a colour becomes a shade of gray, how each kind of PDF colour space reads a
// colour, a picture's rows turned into one byte of gray a pixel, and a mesh shading's vertex colours
// turned gray in its data. Nothing here reads a PDF: engine/compress/gray.js reads the colour
// spaces from the file into these.
import { CancelledError } from '../../core/errors.js';

/**
 * A colour that can't be turned gray: a space with no gray (/None, one that can't be read, a coloured
 * pattern) or a tint transform that fails for it (the app's IllegalArgumentException). What uses it
 * is left as it was.
 */
export class ColourError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ColourError';
  }
}

const f32 = Math.fround;

/** `value` kept in 0 to 1; NaN (a damaged function's result, say) counts as 0. */
export function unit(value) {
  if (Number.isNaN(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * How Black and white turns a colour into a shade of gray: 0 is black, 1 is white, and every value
 * read is kept in 0 to 1 first. RGB is Rec. 601 luma on the values as stored, with the 8-bit weights
 * 77, 150 and 29 of 256 (the standard's own DeviceRGB to DeviceGray, what luminosity soft masks
 * use): it is linear, so a gradient between two colours becomes the gradient between their grays.
 * Results are single-precision, as the app's Float.
 */
export const GrayMath = {
  /** The gray of an RGB colour. */
  rgb(r, g, b) {
    return unit(f32((77 * unit(r) + 150 * unit(g) + 29 * unit(b)) / 256));
  },

  /** rgb for 8-bit channels (0 to 255), rounded to the nearest level: white stays 255. */
  rgb8(r, g, b) {
    return (r * 77 + g * 150 + b * 29 + 128) >> 8;
  },

  /**
   * The gray of a CMYK colour: the luma of R = (1 - c)(1 - k) and so on. Not the standard's clamped
   * 1 - min(1, 0.3c + 0.59m + 0.11y + k), which makes every dark mix pure black: this keeps black
   * ink alone exact (K = 1 is 0) and different dark inks apart.
   */
  cmyk(c, m, y, k) {
    return unit(f32((1 - unit(k)) * (1 - (77 * unit(c) + 150 * unit(m) + 29 * unit(y)) / 256)));
  },

  /** The gray of a CIE Lab colour from its lightness `l` (0 to 100): the sRGB gray of that lightness. */
  lab(l) {
    const lightness = Number.isNaN(l) ? 0 : Math.min(100, Math.max(0, l));
    const luminance = lightness > 8 ? ((lightness + 16) / 116) ** 3 : lightness / 903.3;
    const gray = luminance <= 0.0031308 ? 12.92 * luminance : 1.055 * luminance ** (1 / 2.4) - 0.055;
    return unit(f32(gray));
  },

  /**
   * A CalGray value, or one component of CalRGB, brought to the 2.2 gamma the other formulas read:
   * value ^ (gamma / 2.2). A gamma that isn't a positive number counts as 1, the standard's default.
   */
  gamma(value, gamma) {
    const exponent = gamma > 0 && Number.isFinite(gamma) ? f32(gamma / 2.2) : f32(1 / 2.2);
    return unit(f32(unit(value) ** exponent));
  },

  unit,

  /** A gray as one 8-bit level, rounded to the nearest. */
  level(gray) {
    return Math.trunc(f32(f32(unit(gray) * 255) + 0.5));
  },
};

/**
 * A number as the app writes it in PDF syntax (PdfSyntax.number): at most four decimals, no
 * exponent, no trailing zeros, "0" for what rounds to nothing.
 */
export function pdfNumber(value) {
  if (!Number.isFinite(value)) throw new RangeError(`PDF numbers must be finite: ${value}`);
  const scaled = Math.floor(value * 10000 + 0.5);
  if (scaled === 0) return '0';
  const magnitude = Math.abs(scaled);
  let s = (scaled < 0 ? '-' : '') + Math.floor(magnitude / 10000);
  const fraction = magnitude % 10000;
  if (fraction !== 0) s += '.' + String(fraction).padStart(4, '0').replace(/0+$/, '');
  return s;
}

/** A gray written as a PDF number: in 0 to 1, four decimals. */
export const grayNumber = (gray) => pdfNumber(unit(gray));

// ---- Colour spaces -------------------------------------------------------------------------------

/**
 * A PDF colour space as Black and white sees it: how many components a colour in it has, and the
 * gray of a colour. ICC profiles are not read (the app has no colour engine): an ICCBased space
 * counts by its number of components as gray, RGB or CMYK.
 */
export class GraySpace {
  constructor(kind, components) {
    this.kind = kind;
    this.components = components;
  }

  /** The gray of colour `c` (`components` values). Throws ColourError when there is none. */
  gray() {
    throw new ColourError('This colour space has no gray');
  }

  /** The colour `cs` sets: zeros, but black for DeviceCMYK, full tint for a spot colour. */
  get initial() {
    return new Array(this.components).fill(0);
  }

  /** A picture's /Decode when it has none: 0 1 for each component (Lab and Indexed differ). */
  defaultDecode() {
    return Array.from({ length: this.components * 2 }, (_, i) => (i % 2 === 0 ? 0 : 1));
  }

  /** The gray of a mix of colours is the same mix of their grays: true for RGB alone. */
  get linear() {
    return false;
  }

  /** Gray already: what is drawn in it is left exactly as it is. */
  get isGray() {
    return this.kind === 'gray' || this.kind === 'calGray' || (this.kind === 'indexed' && this.base.isGray);
  }
}

class DeviceGraySpace extends GraySpace {
  constructor() { super('gray', 1); }

  gray(c) { return unit(c[0]); }
}

class RgbSpace extends GraySpace {
  constructor() { super('rgb', 3); }

  gray(c) { return GrayMath.rgb(c[0], c[1], c[2]); }

  get linear() { return true; }
}

class CmykSpace extends GraySpace {
  /** DeviceCMYK starts black (0 0 0 1); an ICCBased space of four starts with no ink. */
  constructor(kind) { super(kind, 4); }

  gray(c) { return GrayMath.cmyk(c[0], c[1], c[2], c[3]); }

  get initial() { return this.kind === 'cmyk' ? [0, 0, 0, 1] : [0, 0, 0, 0]; }
}

/** DeviceGray, and an ICCBased space of one component. */
export const GRAY = new DeviceGraySpace();
/** DeviceRGB, and an ICCBased space of three components. */
export const RGB = new RgbSpace();
/** DeviceCMYK. */
export const CMYK = new CmykSpace('cmyk');
/** An ICCBased space of four components: CMYK in everything but its initial colour (no ink, white). */
export const ICC_CMYK = new CmykSpace('iccCmyk');

/** CalGray: gray already, but read through its gamma as the base or alternate of another space. */
export class CalGraySpace extends GraySpace {
  constructor(gamma) {
    super('calGray', 1);
    this.gamma = gamma;
  }

  gray(c) { return GrayMath.gamma(c[0], this.gamma); }
}

/** CalRGB: each component through its gamma (1 where it has none), then as RGB. */
export class CalRgbSpace extends GraySpace {
  constructor(gamma) {
    super('calRgb', 3);
    this.gamma = gamma;
  }

  gray(c) {
    const g = (i) => (i < this.gamma.length ? this.gamma[i] : 1);
    return GrayMath.rgb(GrayMath.gamma(c[0], g(0)), GrayMath.gamma(c[1], g(1)), GrayMath.gamma(c[2], g(2)));
  }
}

/** CIE Lab, whose a* and b* run over aMin to aMax and bMin to bMax (/Range). */
export class LabSpace extends GraySpace {
  constructor(aMin, aMax, bMin, bMax) {
    super('lab', 3);
    Object.assign(this, { aMin, aMax, bMin, bMax });
  }

  gray(c) { return GrayMath.lab(c[0]); }

  get initial() {
    const inRange = (v, min, max) => (min <= max ? Math.min(max, Math.max(min, v)) : v);
    return [0, inRange(0, this.aMin, this.aMax), inRange(0, this.bMin, this.bMax)];
  }

  defaultDecode() { return [0, 100, this.aMin, this.aMax, this.bMin, this.bMax]; }
}

/** A palette: `grays` holds the gray of each entry. The colour is an entry's number, kept within the palette. */
export class IndexedSpace extends GraySpace {
  constructor(base, grays) {
    super('indexed', 1);
    this.base = base;
    this.grays = grays;
  }

  gray(c) {
    if (!this.grays.length) return 0;
    const v = c[0];
    const index = Number.isNaN(v) ? 0 : Math.min(this.grays.length - 1, Math.max(0, Math.floor(v + 0.5)));
    return this.grays[index];
  }

  defaultDecode(bits) { return [0, (1 << bits) - 1]; }

  /**
   * The palette of `[/Indexed base hival lookup]`: entry i is the base's components bytes from
   * i * components in `lookup`, each mapped onto the base's default decode for 8 bits. A table cut
   * short reads 0 for the bytes it lacks; hival is kept in 0 to 255. Throws ColourError for a base
   * with no gray, or a tint transform that fails for an entry.
   */
  static of(base, hival, lookup) {
    const n = base.components;
    const decode = base.defaultDecode(8);
    const colour = new Array(n).fill(0);
    const count = Math.min(255, Math.max(0, hival)) + 1;
    const grays = new Float32Array(count);
    for (let entry = 0; entry < count; entry++) {
      for (let i = 0; i < n; i++) {
        const at = entry * n + i;
        const byte = at < lookup.length ? lookup[at] : 0;
        colour[i] = f32(decode[2 * i] + (byte * (decode[2 * i + 1] - decode[2 * i])) / 255);
      }
      grays[entry] = base.gray(colour);
    }
    return new IndexedSpace(base, grays);
  }
}

/**
 * Separation or DeviceN: `transform` (the tint transform) gives the alternate space's colour, whose
 * gray is taken. `cs` sets full tint. Fewer values than the alternate takes read 0 for the rest. A
 * transform that throws makes gray() throw ColourError; cancelling goes through as it is.
 */
export class TintSpace extends GraySpace {
  constructor(components, alternate, transform) {
    super('tint', components);
    this.alternate = alternate;
    this.transform = transform;
  }

  gray(c) {
    let out;
    try {
      out = this.transform(c);
    } catch (e) {
      if (e instanceof CancelledError || e?.name === 'CancelledError') throw e;
      throw new ColourError('The tint transform failed');
    }
    const n = this.alternate.components;
    const values = out.length >= n ? out : [...out, ...new Array(n - out.length).fill(0)];
    return this.alternate.gray(values);
  }

  get initial() { return new Array(this.components).fill(1); }
}

/** Separation /None, or DeviceN of /None alone: paints nothing, so it is left alone. */
export class NoneSpace extends GraySpace {
  constructor(components) { super('none', components); }

  gray() { throw new ColourError('A /None colour paints nothing'); }
}

/** A pattern space; `base` is the space of an uncoloured pattern's colour, null for coloured patterns. */
export class PatternSpace extends GraySpace {
  constructor(base) {
    super('pattern', base ? base.components : 0);
    this.base = base;
  }

  gray(c) {
    if (!this.base) throw new ColourError('A coloured pattern has no colour of its own');
    return this.base.gray(c);
  }
}

/** A space that can't be read (or, with no components, one that isn't there): left, and reported. */
export class UnknownSpace extends GraySpace {
  constructor(components) { super('unknown', components); }

  gray() { throw new ColourError('This colour space can\'t be read'); }
}

/** Whether a colour in `space` has a gray: not for /None, an unreadable space, or a spot colour whose alternate is one. */
export function readable(space) {
  switch (space.kind) {
    case 'unknown': case 'none': return false;
    case 'pattern': return space.base ? readable(space.base) : false;
    case 'tint': return space.alternate.kind !== 'pattern' && readable(space.alternate);
    default: return true;
  }
}

// ---- Picture rows --------------------------------------------------------------------------------

const MODE_RGB = 0;
const MODE_CMYK = 1;
const MODE_TABLE = 2;
const MODE_MEMO = 3;
const MODE_GENERIC = 4;
const MODE_PACKED = 5;

/** Colours a spot colour's space remembers, worked out already. */
const MEMO_LIMIT = 65536;

/**
 * Rows of a picture's samples, as its stream stores them once its lossless filters are undone,
 * turned into one byte of gray a pixel. Samples of 1, 2, 4, 8 or 16 bits are unpacked (rows start
 * on a byte), mapped through `decode` (the picture's /Decode, or the space's default) and given to
 * the space for their gray. 8-bit RGB and CMYK with the default decode take a direct path; a space
 * of one component of at most 8 bits is worked out once for every sample, and so is any other
 * colour of at most 12 bits in all (RGB of 1, 2 or 4 bits; a spot colour excepted: its transform
 * may fail for some colour only, which row() then says); a spot colour remembers up to 65 536
 * colours. `colorKey` is a colour-key /Mask in raw sample values.
 *
 * Throws ColourError for bits it can't read, a /Decode or colour key with too few numbers, or a space
 * with no gray; a spot colour whose transform fails throws it too (here for one component of at most
 * 8 bits, else from row()).
 */
export class GrayPixels {
  constructor(space, bits, decode = null, colorKey = null) {
    if (![1, 2, 4, 8, 16].includes(bits)) throw new ColourError(`${bits} bits per component`);
    const components = space.components;
    if (!(components > 0) || ['unknown', 'pattern', 'none'].includes(space.kind)) throw new ColourError(`No gray for a picture in ${space.kind}`);
    if (decode && decode.length < 2 * components) throw new ColourError('A /Decode with too few numbers');
    if (colorKey && colorKey.length < 2 * components) throw new ColourError('A colour key with too few numbers');
    this.space = space;
    this.bits = bits;
    this.components = components;
    this.maxRaw = (1 << bits) - 1;
    const fallback = space.defaultDecode(bits);
    this.decode = decode ? decode.slice(0, 2 * components) : fallback;
    this.colorKey = colorKey ? colorKey.slice(0, 2 * components) : null;
    const isDefault = this.decode.length === fallback.length && this.decode.every((v, i) => f32(v) === f32(fallback[i]));
    if (bits === 8 && isDefault && space === RGB) this.mode = MODE_RGB;
    else if (bits === 8 && isDefault && (space === CMYK || space === ICC_CMYK)) this.mode = MODE_CMYK;
    else if (components === 1 && bits <= 8) this.mode = MODE_TABLE;
    else if (space.kind === 'tint' && components * bits <= 64) this.mode = MODE_MEMO;
    else if (components * bits <= 12) this.mode = MODE_PACKED;
    else this.mode = MODE_GENERIC;
    this.raw = new Int32Array(components);
    this.values = new Array(components).fill(0);
    if (this.mode === MODE_TABLE) {
      this.table = new Uint8Array(this.maxRaw + 1);
      for (let s = 0; s <= this.maxRaw; s++) this.table[s] = this.generic([s]);
    }
    if (this.mode === MODE_MEMO) this.memo = new Map();
    if (this.mode === MODE_PACKED) {
      // Every colour there can be, by its samples one after another.
      this.table = new Uint8Array(1 << (components * bits));
      const samples = new Int32Array(components);
      for (let key = 0; key < this.table.length; key++) {
        for (let i = 0; i < components; i++) samples[i] = (key >> ((components - 1 - i) * bits)) & this.maxRaw;
        this.table[key] = this.generic(samples);
      }
    }
  }

  /** The bytes of one row of `width` pixels: rows start on a byte. */
  rowBytes(width) {
    const bitCount = width * this.components * this.bits;
    if (!(width >= 0) || bitCount > 0x7fffffff) throw new ColourError(`A row of ${width} pixels`);
    return Math.ceil(bitCount / 8);
  }

  /**
   * One row of `packed` samples to a byte of gray per pixel in `gray`; with a colour key, `masked`
   * gets a bit per pixel (first pixel in the high bit), 1 where the key leaves the pixel unpainted.
   */
  row(packed, width, gray, masked = null) {
    if (packed.length < this.rowBytes(width) || gray.length < width) throw new ColourError(`Too little room for a row of ${width} pixels`);
    const maskBytes = (width + 7) >> 3;
    if (masked) {
      if (masked.length < maskBytes) throw new ColourError('Too little room for a mask row');
      masked.fill(0, 0, maskBytes);
    }
    const { components, raw, colorKey: key, mode, bits } = this;
    if (mode === MODE_RGB && !key) {
      for (let x = 0, i = 0; x < width; x++, i += 3) gray[x] = (packed[i] * 77 + packed[i + 1] * 150 + packed[i + 2] * 29 + 128) >> 8;
      return;
    }
    if (mode === MODE_TABLE && bits === 8 && !key) {
      const table = this.table;
      for (let x = 0; x < width; x++) gray[x] = table[packed[x]];
      return;
    }
    for (let x = 0; x < width; x++) {
      let inKey = key != null;
      for (let i = 0; i < components; i++) {
        const sample = this.sample(packed, x * components + i);
        raw[i] = sample;
        if (inKey && (sample < key[2 * i] || sample > key[2 * i + 1])) inKey = false;
      }
      if (inKey && masked) masked[x >> 3] |= 0x80 >> (x & 7);
      let level;
      switch (mode) {
        case MODE_RGB: level = GrayMath.rgb8(raw[0], raw[1], raw[2]); break;
        case MODE_CMYK: level = GrayMath.level(GrayMath.cmyk(raw[0] / 255, raw[1] / 255, raw[2] / 255, raw[3] / 255)); break;
        case MODE_TABLE: level = this.table[raw[0]]; break;
        case MODE_MEMO: level = this.memoized(); break;
        case MODE_PACKED: {
          let key = 0;
          for (let i = 0; i < components; i++) key = (key << bits) | raw[i];
          level = this.table[key];
          break;
        }
        default: level = this.generic(raw);
      }
      gray[x] = level;
    }
  }

  sample(packed, index) {
    switch (this.bits) {
      case 8: return packed[index];
      case 16: return (packed[2 * index] << 8) | packed[2 * index + 1];
      default: {
        const bit = index * this.bits;
        return (packed[bit >> 3] >> (8 - this.bits - (bit & 7))) & this.maxRaw;
      }
    }
  }

  /** The gray level of raw samples, through the decode and the space. */
  generic(samples) {
    const { decode, values, maxRaw } = this;
    for (let i = 0; i < this.components; i++) {
      const min = decode[2 * i];
      values[i] = f32(min + (samples[i] * (decode[2 * i + 1] - min)) / maxRaw);
    }
    return GrayMath.level(this.space.gray(values));
  }

  memoized() {
    const { raw, bits, components, memo } = this;
    let key;
    if (components * bits <= 52) {
      key = 0;
      for (let i = 0; i < components; i++) key = key * (1 << bits) + raw[i];
    } else {
      key = Array.prototype.join.call(raw, ',');
    }
    const known = memo.get(key);
    if (known !== undefined) return known;
    const level = this.generic(raw);
    if (memo.size < MEMO_LIMIT) memo.set(key, level);
    return level;
  }
}

// ---- Mesh shadings -------------------------------------------------------------------------------

/**
 * A mesh shading's data (types 4 to 7) with one gray value of the same bits in place of each vertex's
 * or patch corner's colour, flags and coordinates copied byte for byte: the app's MeshGray.convert.
 * Only data whose every number is whole bytes (coordinates of 8 to 32 bits, components of 8 or 16,
 * flags of 8) is converted, as PDF makers write it and viewers agree on it; else null, as for a type
 * other than 4 to 7, no components or a `decode` (the colour part of /Decode) with too few numbers.
 * A record cut short at the end is dropped. `gray` gets each colour's decoded components in an array
 * it must not keep. `check` is called now and then (cancelling).
 * @returns {Uint8Array|null}
 */
export function meshGray(type, bitsPerFlag, bitsPerCoordinate, bitsPerComponent, components, decode, gray, input, check = () => {}) {
  if (type < 4 || type > 7) return null;
  if (type !== 5 && bitsPerFlag !== 8) return null;
  if (![8, 16, 24, 32].includes(bitsPerCoordinate)) return null;
  if (bitsPerComponent !== 8 && bitsPerComponent !== 16) return null;
  if (!(components >= 1) || decode.length < 2 * components) return null;
  const point = 2 * (bitsPerCoordinate / 8);
  const component = bitsPerComponent / 8;
  const colourIn = components * component;
  const maxRaw = bitsPerComponent === 8 ? 255 : 65535;
  const flag = type === 5 ? 0 : 1;
  const values = new Array(components).fill(0);
  const out = new Uint8Array(input.length);
  let size = 0;
  let at = 0;
  let count = 0;
  for (;;) {
    if ((++count & 0x3ff) === 0) check();
    if (flag === 1 && at + 1 > input.length) break;
    const first = flag === 0 || (input[at] & 3) === 0;
    let points;
    let colours;
    if (type === 4 || type === 5) {
      points = 1;
      colours = 1;
    } else if (type === 6) {
      points = first ? 12 : 8;
      colours = first ? 4 : 2;
    } else {
      points = first ? 16 : 12;
      colours = first ? 4 : 2;
    }
    const length = flag + points * point + colours * colourIn;
    if (at + length > input.length) break;
    const coordinates = flag + points * point;
    out.set(input.subarray(at, at + coordinates), size);
    size += coordinates;
    for (let c = 0; c < colours; c++) {
      const start = at + coordinates + c * colourIn;
      for (let i = 0; i < components; i++) {
        const offset = start + i * component;
        let raw = input[offset];
        if (component === 2) raw = (raw << 8) | input[offset + 1];
        const min = decode[2 * i];
        values[i] = f32(min + (raw * (decode[2 * i + 1] - min)) / maxRaw);
      }
      const level = Math.floor(unit(gray(values)) * maxRaw + 0.5);
      if (component === 2) out[size++] = (level >> 8) & 0xff;
      out[size++] = level & 0xff;
    }
    at += length;
  }
  return out.slice(0, size);
}
