// The whole-document proof for a PDF saved with a password (pdf-common.test.mjs, and the proofs
// with other readers, run outside the repo): every string and every stream reachable from the
// trailer. The trailer's /ID and the encryption dictionary are not walked: they stay readable.
import {
  PDFDict, PDFArray, PDFStream, PDFRawStream, PDFRef, PDFString, PDFHexString, decodePDFRawStream,
} from '../site/app/js/lib/pdf-lib.js';

/** The data of `stream` decoded, or as it is stored where pdf-lib can't decode it (pictures). */
function dataOf(stream) {
  if (!(stream instanceof PDFRawStream)) return stream.getContents();
  try {
    return decodePDFRawStream(stream).decode();
  } catch {
    return stream.contents;
  }
}

/**
 * What `doc` holds: Maps from where it is ("Root/Outlines/First/Title") to its bytes. The places
 * don't name object numbers, and the keys are taken in order, so that a copy another program has
 * numbered anew gives the same ones.
 */
export function walk(doc) {
  const ctx = doc.context;
  const strings = new Map();
  const streams = new Map();
  const seen = new Set();
  const stack = [['Info', ctx.trailerInfo.Info], ['Root', ctx.trailerInfo.Root]].filter(([, v]) => v);
  while (stack.length) {
    const [path, value] = stack.pop();
    if (value instanceof PDFRef) {
      if (seen.has(value.tag)) continue;
      seen.add(value.tag);
      const target = ctx.lookup(value);
      if (target !== undefined) stack.push([path, target]);
    } else if (value instanceof PDFString || value instanceof PDFHexString) {
      strings.set(path, Buffer.from(value.asBytes()));
    } else if (value instanceof PDFDict) {
      const entries = value.entries().sort(([a], [b]) => (a.asString() < b.asString() ? 1 : -1));
      for (const [k, v] of entries) stack.push([`${path}${k.asString()}`, v]);
    } else if (value instanceof PDFArray) {
      for (let i = value.size() - 1; i >= 0; i--) stack.push([`${path}[${i}]`, value.get(i)]);
    } else if (value instanceof PDFStream) {
      streams.set(path, Buffer.from(dataOf(value)));
      stack.push([path, value.dict]);
    }
  }
  return { strings, streams };
}

/** The strings of `found` (a walk) long enough that chance can't put them in a file. */
export const longStrings = (found) => [...found.strings].filter(([, bytes]) => bytes.length >= 6);

/** Where a string of `found` can be read in `file`, raw or as hexadecimal in either case. */
export function readableIn(file, found) {
  const bytes = Buffer.from(file);
  const lower = Buffer.from(bytes.toString('latin1').toLowerCase(), 'latin1');
  return longStrings(found)
    .filter(([, s]) => bytes.includes(s) || lower.includes(s.toString('hex')))
    .map(([path, s]) => `${path}: ${JSON.stringify(s.toString('latin1').slice(0, 60))}`);
}

/** Where two walks differ (none: every string and every stream's data is the same). */
export function differences(a, b) {
  const out = [];
  for (const kind of ['strings', 'streams']) {
    for (const path of new Set([...a[kind].keys(), ...b[kind].keys()])) {
      const [x, y] = [a[kind].get(path), b[kind].get(path)];
      if (!x || !y || !x.equals(y)) out.push(`${kind} ${path}`);
    }
  }
  return out;
}

// Encrypted files with their ciphertext written as literal (...) strings, as Acrobat and iText
// write it (qpdf, PDFBox and pdf-lib write hexadecimal): the same bytes in the other form.

const ESCAPES = { n: 10, r: 13, t: 9, b: 8, f: 12 };

/** The bytes of the string that starts at `text[at]`, "(" or "<", and where it ends. */
function stringAt(text, at) {
  if (text[at] === '<') {
    const end = text.indexOf('>', at);
    return { bytes: Buffer.from(text.slice(at + 1, end), 'hex'), end: end + 1 };
  }
  const bytes = [];
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    let c = text[i];
    if (c === '\\') {
      c = text[++i];
      const octal = /^[0-7]{1,3}/.exec(text.slice(i, i + 3))?.[0];
      if (octal) {
        bytes.push(parseInt(octal, 8));
        i += octal.length - 1;
      } else bytes.push(ESCAPES[c] ?? c.charCodeAt(0));
      continue;
    }
    if (c === ')' && --depth === 0) return { bytes: Buffer.from(bytes), end: i + 1 };
    if (c !== '(' || depth++ > 0) bytes.push(c.charCodeAt(0));
  }
  throw new Error('a string without an end');
}

/** Both forms: every byte as an octal escape, or raw with what must be escaped (CR would be read as LF). */
const literalOf = {
  octal: (bytes) => `(${[...bytes].map((b) => `\\${b.toString(8).padStart(3, '0')}`).join('')})`,
  raw: (bytes) => `(${bytes.toString('latin1').replace(/[\\()\r]/g, (c) => (c === '\r' ? '\\r' : `\\${c}`))})`,
};

/**
 * `file`, encrypted, written without object streams and with one cross-reference table (pdf-lib or
 * qpdf), with every string of its objects written as a literal in `form` ('octal' or 'raw'). The
 * encryption dictionary and the trailer stay as they are. The table is made anew.
 */
export function asLiteral(file, form) {
  const text = Buffer.from(file).toString('latin1');
  const table = text.lastIndexOf('\nxref') + 1;
  const offsets = [...text.slice(table).matchAll(/^(\d{10}) \d{5} n/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
  let out = text.slice(0, offsets[0]);
  const moved = new Map();
  offsets.forEach((start, n) => {
    const object = text.slice(start, offsets[n + 1] ?? table);
    moved.set(start, out.length);
    if (/\/Filter\s*\/Standard\b/.test(object)) {
      out += object;
      return;
    }
    const stream = /[\s>]stream\r?\n/.exec(object);
    const end = stream ? stream.index + 1 : object.length;
    let from = 0;
    for (let i = 0; i < end;) {
      if (object.startsWith('<<', i) || object.startsWith('>>', i)) i += 2;
      else if (object[i] === '(' || object[i] === '<') {
        const found = stringAt(object, i);
        out += object.slice(from, i) + literalOf[form](found.bytes);
        i = found.end;
        from = i;
      } else i++;
    }
    out += object.slice(from);
  });
  const rest = text.slice(table)
    .replace(/^(\d{10})( \d{5} n)/gm, (_, at, tail) => `${String(moved.get(Number(at))).padStart(10, '0')}${tail}`)
    .replace(/startxref\s+\d+/, `startxref\n${out.length}`);
  return new Uint8Array(Buffer.from(out + rest, 'latin1'));
}
