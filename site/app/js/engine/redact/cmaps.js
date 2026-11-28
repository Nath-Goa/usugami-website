// The CJK tables Find text reads Chinese, Japanese and Korean fonts by, as the app's PDFBox reads
// them (PDType0Font.toUnicode): a named CMap's codes to the CIDs of its character collection
// (90ms-RKSJ-H, GBK-EUC-H, UniJIS-UCS2-H...), and a collection's CIDs to Unicode (Adobe-Japan1-UCS2
// and the others). They are the CMaps pdf.js carries (vendor/pdfjs/cmaps/), in pdf.js's packed
// form (.bcmap), fetched from this site the first time a font needs one.

const BASE = new URL('../../../vendor/pdfjs/cmaps/', import.meta.url);

/** The longest code or destination a packed CMap holds, in bytes, and a number written in it. */
const MAX_NUM_SIZE = 16;
const MAX_ENCODED_NUM_SIZE = 19;

/** At most this many codes a CMap maps (the largest pdf.js carries map about 100 000). */
const MAX_ENTRIES = 1 << 20;

/** The bytes of a packed CMap, read as pdf.js's BinaryCMapReader reads them. */
class Stream {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
    this.tmp = new Uint8Array(MAX_ENCODED_NUM_SIZE);
  }

  byte() {
    return this.pos < this.bytes.length ? this.bytes[this.pos++] : -1;
  }

  number() {
    let n = 0;
    let last;
    do {
      const b = this.byte();
      if (b < 0) throw new RangeError('A packed CMap ends too soon');
      last = !(b & 0x80);
      n = n * 128 + (b & 0x7F);
    } while (!last);
    return n;
  }

  signed() {
    const n = this.number();
    return n % 2 ? -Math.floor(n / 2) - 1 : n / 2;
  }

  hex(into, size) {
    if (this.pos + size + 1 > this.bytes.length) throw new RangeError('A packed CMap ends too soon');
    into.set(this.bytes.subarray(this.pos, this.pos + size + 1));
    this.pos += size + 1;
  }

  hexNumber(into, size) {
    const stack = this.tmp;
    let sp = 0;
    let last;
    do {
      const b = this.byte();
      if (b < 0 || sp >= stack.length) throw new RangeError('A packed CMap ends too soon');
      last = !(b & 0x80);
      stack[sp++] = b & 0x7F;
    } while (!last);
    let buffer = 0;
    let bits = 0;
    for (let i = size; i >= 0; i--) {
      while (bits < 8 && sp > 0) {
        buffer |= stack[--sp] << bits;
        bits += 7;
      }
      into[i] = buffer & 255;
      buffer >>= 8;
      bits -= 8;
    }
  }

  hexSigned(into, size) {
    this.hexNumber(into, size);
    const sign = into[size] & 1 ? 255 : 0;
    let c = 0;
    for (let i = 0; i <= size; i++) {
      c = ((c & 1) << 8) | into[i];
      into[i] = (c >> 1) ^ sign;
    }
  }

  string() {
    const length = this.number();
    let s = '';
    for (let i = 0; i < length; i++) s += String.fromCharCode(this.number());
    return s;
  }
}

const toInt = (a, size) => {
  let n = 0;
  for (let i = 0; i <= size; i++) n = n * 256 + a[i];
  return n;
};

/** a += b, both `size + 1` bytes, big-endian. */
const add = (a, b, size) => {
  let c = 0;
  for (let i = size; i >= 0; i--) {
    c += a[i] + b[i];
    a[i] = c & 255;
    c >>= 8;
  }
};

const increment = (a, size) => {
  let c = 1;
  for (let i = size; i >= 0 && c > 0; i--) {
    c += a[i];
    a[i] = c & 255;
    c >>= 8;
  }
};

/** A destination's bytes (UTF-16BE) as text. */
const textOf = (a, size) => {
  let s = '';
  for (let i = 0; i + 1 <= size; i += 2) s += String.fromCharCode((a[i] << 8) | a[i + 1]);
  return s;
};

/**
 * A packed CMap (pdf.js's .bcmap) as Find text needs it: { cids (code → CID), unicode (code →
 * text), uses (the CMap it builds on, or null), vertical }. Each code once, the last mapping of it
 * kept, as pdf.js keeps it. Throws on a damaged one.
 */
export function parseBinaryCMap(bytes) {
  const stream = new Stream(bytes);
  const cids = new Map();
  const unicode = new Map();
  const header = stream.byte();
  if (header < 0) throw new RangeError('An empty packed CMap');
  const vertical = !!(header & 1);
  let uses = null;
  const start = new Uint8Array(MAX_NUM_SIZE);
  const end = new Uint8Array(MAX_NUM_SIZE);
  const char = new Uint8Array(MAX_NUM_SIZE);
  const dst = new Uint8Array(MAX_NUM_SIZE);
  const tmp = new Uint8Array(MAX_NUM_SIZE);
  const room = (count) => {
    if (cids.size + unicode.size + count > MAX_ENTRIES) throw new RangeError('A packed CMap too large');
  };
  const cidRange = (low, high, cid) => {
    if (high < low) return;
    room(high - low + 1);
    for (let code = low; code <= high; code++) cids.set(code, cid + (code - low));
  };
  const bfRange = (low, high, size) => {
    if (high < low) return;
    room(high - low + 1);
    // The destination counts on, its last byte carrying into the one before (pdf.js's mapBfRange).
    const at = Uint8Array.from(dst.subarray(0, size + 1));
    for (let code = low; code <= high; code++) {
      unicode.set(code, textOf(at, size));
      if (at[size] === 255) {
        at[size] = 0;
        if (size > 0) at[size - 1] = (at[size - 1] + 1) & 255;
      } else {
        at[size]++;
      }
    }
  };
  // CIDs of UCS2 tables are two bytes (pdf.js's ucs2DataSize).
  const cidSize = 1;
  for (let b = stream.byte(); b >= 0; b = stream.byte()) {
    const type = b >> 5;
    if (type === 7) {
      // A comment, or the CMap this one builds on.
      if ((b & 0x1F) === 0) stream.string();
      else if ((b & 0x1F) === 1) uses = stream.string();
      continue;
    }
    const sequence = !!(b & 0x10);
    const size = b & 15;
    if (size + 1 > MAX_NUM_SIZE) throw new RangeError('A packed CMap with too long a code');
    const count = stream.number();
    switch (type) {
      case 0: // codespacerange
      case 1: // notdefrange
        stream.hex(start, size);
        stream.hexNumber(end, size);
        add(end, start, size);
        if (type === 1) stream.number();
        for (let i = 1; i < count; i++) {
          increment(end, size);
          stream.hexNumber(start, size);
          add(start, end, size);
          stream.hexNumber(end, size);
          add(end, start, size);
          if (type === 1) stream.number();
        }
        break;
      case 2: { // cidchar
        stream.hex(char, size);
        let cid = stream.number();
        room(1);
        cids.set(toInt(char, size), cid);
        for (let i = 1; i < count; i++) {
          increment(char, size);
          if (!sequence) {
            stream.hexNumber(tmp, size);
            add(char, tmp, size);
          }
          cid = stream.signed() + (cid + 1);
          room(1);
          cids.set(toInt(char, size), cid);
        }
        break;
      }
      case 3: { // cidrange
        stream.hex(start, size);
        stream.hexNumber(end, size);
        add(end, start, size);
        cidRange(toInt(start, size), toInt(end, size), stream.number());
        for (let i = 1; i < count; i++) {
          increment(end, size);
          if (!sequence) {
            stream.hexNumber(start, size);
            add(start, end, size);
          } else {
            start.set(end);
          }
          stream.hexNumber(end, size);
          add(end, start, size);
          cidRange(toInt(start, size), toInt(end, size), stream.number());
        }
        break;
      }
      case 4: { // bfchar
        stream.hex(char, cidSize);
        stream.hex(dst, size);
        room(1);
        unicode.set(toInt(char, cidSize), textOf(dst, size));
        for (let i = 1; i < count; i++) {
          increment(char, cidSize);
          if (!sequence) {
            stream.hexNumber(tmp, cidSize);
            add(char, tmp, cidSize);
          }
          increment(dst, size);
          stream.hexSigned(tmp, size);
          add(dst, tmp, size);
          room(1);
          unicode.set(toInt(char, cidSize), textOf(dst, size));
        }
        break;
      }
      case 5: { // bfrange
        stream.hex(start, cidSize);
        stream.hexNumber(end, cidSize);
        add(end, start, cidSize);
        stream.hex(dst, size);
        bfRange(toInt(start, cidSize), toInt(end, cidSize), size);
        for (let i = 1; i < count; i++) {
          increment(end, cidSize);
          if (!sequence) {
            stream.hexNumber(start, cidSize);
            add(start, end, cidSize);
          } else {
            start.set(end);
          }
          stream.hexNumber(end, cidSize);
          add(end, start, cidSize);
          stream.hex(dst, size);
          bfRange(toInt(start, cidSize), toInt(end, cidSize), size);
        }
        break;
      }
      default:
        throw new RangeError(`A packed CMap with an entry of unknown type ${type}`);
    }
  }
  return { cids, unicode, uses, vertical };
}

/** Whether `name` is one a CMap of this site can have (not a path, nothing else). */
const isCMapName = (name) => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_+-]*$/.test(name) && name.length <= 64;

/** The bytes of the CMap named `name` from this site, or null. */
async function fetchCMap(name) {
  const response = await fetch(new URL(`${name}.bcmap`, BASE));
  if (!response.ok) return null;
  return new Uint8Array(await response.arrayBuffer());
}

/** The CMaps read so far, by name: each a promise of { cid(code), unicode(code) } or null. */
const loaded = new Map();

/**
 * The CMap named `name` (a predefined one PDF fonts name, such as 90ms-RKSJ-H, or a collection's
 * table, such as Adobe-Japan1-UCS2), with the one it builds on: { cid(code) → CID | undefined,
 * unicode(code) → string | undefined, vertical }, its own mappings before those it builds on (as
 * pdf.js reads them). Null when this site has no such CMap or it can't be read (offline before it
 * was first used, say): it is asked for again next time. `fetchBytes(name)` gives a CMap's bytes
 * (tests read them from disk).
 */
export function loadCMap(name, fetchBytes = fetchCMap, depth = 0) {
  if (!isCMapName(name) || depth > 8) return Promise.resolve(null);
  if (!loaded.has(name)) {
    const promise = (async () => {
      const bytes = await fetchBytes(name);
      if (!bytes) return null;
      const own = parseBinaryCMap(bytes);
      const base = own.uses ? await loadCMap(own.uses, fetchBytes, depth + 1) : null;
      if (own.uses && !base) return null;
      return {
        vertical: own.vertical,
        cid: (code) => own.cids.get(code) ?? base?.cid(code),
        unicode: (code) => own.unicode.get(code) ?? base?.unicode(code),
      };
    })().catch(() => null).then((cmap) => {
      if (!cmap) loaded.delete(name);
      return cmap;
    });
    loaded.set(name, promise);
  }
  return loaded.get(name);
}
