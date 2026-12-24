// Loading and saving PDFs with pdf-lib, the same way for every tool.
import {
  PDFDocument, PDFName, PDFRef, PDFDict, PDFArray, PDFStream, EncryptedPDFError,
  PDFInvalidObject, PDFObjectParser, PDFRawStream, PDFNumber, unreadInObjectStreams,
  PDFString, PDFHexString, PDFNull, PDFSecurity, PDFStreamWriter, SealableString, encryptedStrings,
  pdfLibIsMended,
} from '../lib/pdf-lib.js';
import { PasswordError, UserError } from '../core/errors.js';
import { unmark as takeMarkOff } from './page-mark.js';

// What loadPdf found, by document: Compress PDF can't keep such a PDF as it was.
const unmarkedDocs = new WeakSet();
const encryptedDocs = new WeakSet();

/**
 * Opens a PDF for changing. Password-protected PDFs are decrypted with `password`; the PDFs made
 * from them have no password (as in the app). Throws PasswordError when the password is missing or
 * wrong, and UserError('pdf_import_failed') when the file can't be read as a PDF, also one pdf-lib
 * opens but that has no catalog to read ('%PDF-1.4' and nothing more, a /Root that is a number).
 * No fontkit is registered: an engine that embeds a font with pdf-lib registers it itself, so the
 * other tools don't load it.
 *
 * Usugami's own mark (engine/page-mark.js), which a PDF it made before may carry, is taken off in
 * memory (PdfToolsEngine.loadUnmarked): what a tool makes then starts without it, also where a
 * page's content is copied into one stream, and gets the mark the setting asks for once it is made
 * (the result screen puts it on), or none, so marks never stack. `unmark: false` leaves it on.
 * `parseSpeed`: objects read before pdf-lib lets the screen in (pdf-lib's default when not given).
 * @param {Uint8Array} bytes
 * @param {{ password?: string, unmark?: boolean, parseSpeed?: number }} [options]
 */
export async function loadPdf(bytes, options = {}) {
  try {
    return await loadWith(bytes, options);
  } catch (e) {
    // pdf-lib takes a password for revision 5 byte by byte, not as UTF-8 as the standard says and
    // Android does, so one beyond ASCII is tried once more as its UTF-8 bytes.
    const { password } = options;
    if (!(e instanceof PasswordError) || !/[^\x00-\x7f]/.test(password ?? '')) throw e;
    const asBytes = Array.from(new TextEncoder().encode(password), (b) => String.fromCharCode(b)).join('');
    try {
      return await loadWith(bytes, { ...options, password: asBytes });
    } catch (again) {
      throw again instanceof PasswordError ? e : again;
    }
  }
}

async function loadWith(bytes, { password, unmark = true, parseSpeed } = {}) {
  let doc;
  try {
    doc = await PDFDocument.load(bytes, {
      ...(password != null ? { password } : {}),
      ...(parseSpeed != null ? { parseSpeed } : {}),
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
  } catch (e) {
    if (e instanceof EncryptedPDFError || /encrypt/i.test(e?.message ?? '')) {
      // Encrypted with an empty user password (only an owner password): opens without asking.
      if (password == null) {
        const opened = await loadWith(bytes, { password: '', unmark, parseSpeed });
        encryptedDocs.add(opened);
        return opened;
      }
      throw new PasswordError(false);
    }
    if (/password/i.test(e?.message ?? '')) throw new PasswordError(password != null && password !== '');
    throw new UserError('pdf_import_failed');
  }
  // The objects pdf-lib couldn't read are read again, more patiently, before anything looks at
  // the document: the catalog or a page may be among them.
  rereadUnread(doc, password != null);
  // pdf-lib looks for a catalog when the trailer names none; without one there is nothing to read.
  if (!(doc.catalog instanceof PDFDict)) throw new UserError('pdf_import_failed');
  if (password != null && password !== '') encryptedDocs.add(doc);
  if (unmark) {
    let found = false;
    try {
      found = takeMarkOff(doc);
    } catch {
      // A page tree too broken to walk: the tool says so when it works on it.
    }
    if (found) unmarkedDocs.add(doc);
  }
  return doc;
}

/** Whether loadPdf took Usugami's mark off `doc` (a PDF Usugami made with its mark on). */
export function wasUnmarked(doc) {
  return unmarkedDocs.has(doc);
}

/**
 * Whether `doc` was encrypted when loadPdf read it: opened with a password, or only restricted by
 * an owner password (opened without asking). pdf-lib forgets it once the PDF is decrypted.
 */
export function wasEncrypted(doc) {
  return encryptedDocs.has(doc);
}

/** Whether `bytes` is a PDF that needs a password to open (an empty user password counts as none). */
export async function needsPassword(bytes) {
  try {
    await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    return false;
  } catch (e) {
    if (!(e instanceof EncryptedPDFError || /encrypt/i.test(e?.message ?? ''))) return false;
    try {
      await PDFDocument.load(bytes, { password: '', updateMetadata: false, throwOnInvalidObject: false });
      return false;
    } catch {
      return true;
    }
  }
}

/**
 * A new, empty PDF. No fontkit is registered (see loadPdf): `doc.registerFontkit(fontkit)` before
 * `doc.embedFont(bytes)`, as engine/ocr/text-layer.js does.
 */
export async function createPdf() {
  return PDFDocument.create({ updateMetadata: false });
}

/**
 * Saves `doc` as the bytes of a new PDF: without a password, without objects nothing refers to
 * any more (pages deleted, the old encryption dictionary, old cross-reference streams), and with
 * Usugami as its producer. `objectsPerTick`: objects written before pdf-lib lets the screen in
 * (pdf-lib's default when not given).
 */
export async function savePdf(doc, { prune = true, objectStreams = true, objectsPerTick } = {}) {
  doc.setProducer('Usugami');
  if (prune) pruneUnreferenced(doc);
  return doc.save({
    useObjectStreams: objectStreams,
    addDefaultPage: false,
    updateFieldAppearances: false,
    ...(objectsPerTick != null ? { objectsPerTick } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// Saving with a password.

// pdf-lib denies everything that isn't named. The password is the owner's too, and readers need
// not honour any of these: none is taken away (/P -4).
const EVERY_PERMISSION = {
  printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true,
  contentAccessibility: true, documentAssembly: true,
};

/**
 * Saves `doc` locked with `password` (AES-256, V 5, R 6), everything written anew. Encrypts `doc`
 * in place: don't use it afterwards. The producer and the rest of the document stay as they are,
 * and a PDF/A is protected too (it is no longer a valid PDF/A), as in the app. The password is
 * taken as it is: engine/password-rule.js says which ones may be given.
 *
 * Throws UserError('pdf_process_failed') and writes nothing when the password is empty, when
 * pdf-lib can't be trusted to encrypt everything (pdfLibIsMended), when the document holds an
 * object pdf-lib couldn't read, and for any other failure: pdf-lib's own words are never passed on.
 * @param {PDFDocument} doc as loadPdf gives it
 * @param {string} password
 * @param {{ objectsPerTick?: number }} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function saveProtected(doc, password, { objectsPerTick = 50 } = {}) {
  const failed = () => new UserError('pdf_process_failed');
  if (!pdfLibIsMended() || typeof password !== 'string' || password === '') throw failed();
  try {
    const ctx = doc.context;
    if (doc.isEncrypted || ctx.security) throw failed();
    await doc.flush();
    // The trailer is written readable: what it holds directly becomes an object of its own.
    for (const key of ['Root', 'Info']) {
      const value = ctx.trailerInfo[key];
      if (value && !(value instanceof PDFRef)) ctx.trailerInfo[key] = ctx.register(value);
    }
    pruneUnreferenced(doc); // Before the encryption dictionary, which only the trailer names.
    readyToEncrypt(ctx);
    const security = PDFSecurity.create(ctx, {
      userPassword: password, ownerPassword: password, permissions: EVERY_PERMISSION, algorithm: 'AES-256',
    }).encrypt();
    ctx.security = security;
    // The writer itself, not doc.save: that one refuses PDF/A, and can append to the source's bytes.
    const bytes = await PDFStreamWriter.forContext(ctx, objectsPerTick).serializeToBuffer();
    if (!encryptedStrings(security)) throw failed();
    return bytes;
  } catch {
    throw failed();
  }
}

/**
 * Makes `ctx` fit to be encrypted object by object, where each one is: refuses an object pdf-lib
 * couldn't read (it can't be encrypted, and it may not be left out), gives every dictionary and
 * array held directly a single owner (a page's /Resources may be the very dictionary of another
 * page), wraps a string that is an object by itself, and takes the old encryption's /Crypt
 * filters off the streams, whose data is now what gets encrypted.
 */
function readyToEncrypt(ctx) {
  const owned = new Set();
  for (const [ref, object] of ctx.enumerateIndirectObjects()) {
    if (object instanceof PDFInvalidObject) throw new UserError('pdf_process_failed');
    if (object instanceof PDFString || object instanceof PDFHexString) {
      ctx.assign(ref, new SealableString(object.asBytes()));
      continue;
    }
    if (object instanceof PDFStream) dropCryptFilter(object.dict);
    const top = object instanceof PDFStream ? object.dict : object;
    if (!(top instanceof PDFDict || top instanceof PDFArray)) continue;
    // Two indirect objects that are one object in memory: no tool makes that.
    if (owned.has(top)) throw new UserError('pdf_process_failed');
    owned.add(top);
  }
  const stack = [...owned];
  let copies = 0;
  while (stack.length) {
    const container = stack.pop();
    const entries = container instanceof PDFDict ? container.entries() : container.asArray().entries();
    for (const [key, value] of entries) {
      if (!(value instanceof PDFDict || value instanceof PDFArray)) continue;
      let child = value;
      if (owned.has(child)) {
        // (A dictionary that holds itself would be copied for ever.)
        if (++copies > 1e6) throw new UserError('pdf_process_failed');
        child = value.clone(ctx);
        container.set(key, child);
      }
      owned.add(child);
      stack.push(child);
    }
  }
}

/** Takes /Crypt, and what belongs to it, out of the filters of a stream's dictionary. */
function dropCryptFilter(dict) {
  const filterKey = PDFName.of('Filter');
  const parmsKey = PDFName.of('DecodeParms');
  const filter = dict.lookup(filterKey);
  const filters = filter instanceof PDFArray ? filter.asArray() : [filter];
  const kept = filters.map((f, i) => i).filter((i) => dict.context.lookup(filters[i]) !== PDFName.of('Crypt'));
  if (kept.length === filters.length) return;
  const parms = dict.lookup(parmsKey);
  const parmsList = parms instanceof PDFArray ? parms.asArray() : [parms];
  if (kept.length) dict.set(filterKey, dict.context.obj(kept.map((i) => filters[i])));
  else dict.delete(filterKey);
  if (kept.length && parms) dict.set(parmsKey, dict.context.obj(kept.map((i) => parmsList[i] ?? PDFNull)));
  else dict.delete(parmsKey);
}

// ---------------------------------------------------------------------------------------------
// Objects pdf-lib can't read. With throwOnInvalidObject: false it keeps such an object as the
// bytes it is written with (PDFInvalidObject) and writes those back. Nothing can look inside
// them: what only such an object refers to would be dropped when the PDF is saved (a form's fonts
// and pictures, say), and no tool could change or clean what is in it. Viewers read most of them
// without trouble, so they are read again here, with what viewers accept put the PDF way.

const WHITE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITERS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
const isRegular = (c) => !WHITE.has(c) && !DELIMITERS.has(c);
const latin1 = new TextDecoder('latin1');
const EXPONENT = /^[+-]?(?:\d+\.?\d*|\.\d+)[eE][+-]?\d+$/;
const ENDSTREAM = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d];

/**
 * A number as PDF writes it, for one written as viewers also read it: with an exponent (1.0E-4,
 * 6.1e-17: PDF has none) or with two minus signs (--5, read as -5 by pdf.js and Adobe Reader).
 * Anything else is returned as it is.
 */
function plainNumber(token) {
  let t = token;
  if (/^--(?=[\d.])/.test(t)) t = t.slice(1);
  if (EXPONENT.test(t)) {
    const n = Number(t);
    if (!Number.isFinite(n) || Math.abs(n) >= 1e21) return token;
    t = n.toFixed(20).replace(/\.?0+$/, '');
  }
  return t;
}

/**
 * The object written as `data`, split where its stream starts: `head` is the text before the
 * `stream` keyword (all of it when there is none) with its numbers put the PDF way, `stream` the
 * index of the stream's first byte, or -1. Strings, names and comments are passed over untouched.
 */
function headOf(data) {
  const out = [];
  let from = 0;
  let i = 0;
  const n = data.length;
  const text = (a, b) => latin1.decode(data.subarray(a, b));
  while (i < n) {
    const c = data[i];
    if (c === 0x25) { // % a comment, to the end of the line
      while (i < n && data[i] !== 10 && data[i] !== 13) i++;
    } else if (c === 0x28) { // ( a string, with its nested brackets and escapes )
      let depth = 0;
      for (; i < n; i++) {
        if (data[i] === 0x5c) i++;
        else if (data[i] === 0x28) depth++;
        else if (data[i] === 0x29 && --depth === 0) break;
      }
      i++;
    } else if (c === 0x3c && data[i + 1] === 0x3c) { // << a dictionary opens
      i += 2;
    } else if (c === 0x3c) { // < a hexadecimal string >
      while (i < n && data[i] !== 0x3e) i++;
      i++;
    } else if (c === 0x2f) { // /Name
      i++;
      while (i < n && isRegular(data[i])) i++;
    } else if (!isRegular(c)) {
      i++;
    } else {
      let j = i;
      while (j < n && isRegular(data[j])) j++;
      const token = text(i, j);
      if (token === 'stream') {
        // The data starts after the line end that follows the keyword.
        let start = j;
        if (data[start] === 13 && data[start + 1] === 10) start += 2;
        else if (data[start] === 10 || data[start] === 13) start++;
        out.push(text(from, i));
        return { head: out.join(''), stream: start };
      }
      const plain = plainNumber(token);
      if (plain !== token) {
        out.push(text(from, i), plain);
        from = j;
      }
      i = j;
    }
  }
  out.push(text(from, n));
  return { head: out.join(''), stream: -1 };
}

const bytesOf = (textLatin1) => Uint8Array.from(textLatin1, (ch) => ch.charCodeAt(0));

/** Where `word` last starts in `data` at or after `from`, or -1. */
function lastIndexOf(data, word, from) {
  for (let i = data.length - word.length; i >= from; i--) {
    let k = 0;
    while (k < word.length && data[i + k] === word[k]) k++;
    if (k === word.length) return i;
  }
  return -1;
}

/** The object `head` says, or null when it can't be read or something other than white space follows. */
function parsed(head, ctx) {
  try {
    const parser = PDFObjectParser.forBytes(bytesOf(head), ctx);
    const object = parser.parseObject();
    // Anything else after it, and this isn't the object that was meant.
    const rest = typeof parser.bytes?.offset === 'function' ? head.slice(parser.bytes.offset()) : '';
    return /[^\0\t\n\f\r ]/.test(rest.replace(/%[^\r\n]*/g, '')) ? null : object;
  } catch {
    return null;
  }
}

// A string, a dictionary's or array's bracket, a hexadecimal string, a name, a word, or a comment.
const TOKEN = /%[^\r\n]*|\(|<<|>>|<[^>]*>|[[\]{}]|\/[^\0\t\n\f\r ()<>[\]{}/%]*|[^\0\t\n\f\r ()<>[\]{}/%]+|\S/g;

// The catalog, the page tree's nodes and the pages.
const PAGE_TREE = new Set(['Catalog', 'Pages', 'Page'].map((type) => PDFName.of(type)));

/** True if what `dict` leads on to (a page's content, a node's pages) is still all references. */
function linksWhole(dict) {
  return ['Contents', 'Kids', 'Pages'].every((key) => {
    const value = dict.get(PDFName.of(key));
    if (value === undefined) return true;
    if (value instanceof PDFArray) return value.asArray().every((item) => item instanceof PDFRef);
    return value instanceof PDFRef;
  });
}

// What a value can be, as a token on its own.
const VALUE = /^(?:[+-]?(?:\d+\.?\d*|\.\d+)|true|false|null|\/[^]*|\([^]*|<[^<]*)$/;

/**
 * The first object of `head` written again as viewers take it: what stands where a dictionary's
 * key belongs is passed over a token at a time, as pdf.js does, and what is no value is left out
 * of an array. Nothing that follows the object is kept.
 */
function asViewersRead(head) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(head); m; m = TOKEN.exec(head)) {
    let token = m[0];
    if (token[0] === '%') continue;
    if (token === '(') {
      let depth = 0;
      let i = m.index;
      for (; i < head.length; i++) {
        if (head[i] === '\\') i++;
        else if (head[i] === '(') depth++;
        else if (head[i] === ')' && --depth === 0) break;
      }
      token = head.slice(m.index, i + 1);
      TOKEN.lastIndex = i + 1;
    }
    tokens.push(token);
  }
  let at = 0;
  const value = (depth) => {
    const token = tokens[at++];
    if (depth > 100) throw new RangeError('Nested too deep');
    if (token === '<<') {
      const out = ['<<'];
      while (at < tokens.length && tokens[at] !== '>>') {
        const key = tokens[at++];
        if (key[0] !== '/' || tokens[at] === '>>' || at >= tokens.length) continue;
        out.push(key, value(depth + 1));
      }
      at++;
      out.push('>>');
      return out.join(' ');
    }
    if (token === '[') {
      const out = ['['];
      while (at < tokens.length && tokens[at] !== ']') {
        const item = value(depth + 1);
        if (item.startsWith('<<') || item.startsWith('[') || item.endsWith(' R') || VALUE.test(item)) out.push(item);
      }
      at++;
      out.push(']');
      return out.join(' ');
    }
    if (/^\d+$/.test(token) && /^\d+$/.test(tokens[at] ?? '') && tokens[at + 1] === 'R') {
      at += 2;
      return `${token} ${tokens[at - 2]} R`;
    }
    return token;
  };
  try {
    return tokens.length ? value(0) : '';
  } catch {
    return '';
  }
}

/**
 * The object written as `data`, read again: null when it still can't be read. A stream's data is
 * taken by its /Length, also one given as a reference (which pdf-lib doesn't follow: it looks for
 * the end by the words "stream" and "endstream", and loses its way when the data itself holds
 * the word "stream", as an uncompressed page saying "Upstream" does), else up to the last
 * "endstream".
 */
function reread(data, ctx) {
  const { head, stream } = headOf(data);
  let object = parsed(head, ctx);
  if (!object) {
    // A page, or what leads to it, with something a dictionary or array can't hold, as a damaged
    // byte leaves it: viewers pass over that, and leaving the object as bytes would leave pages
    // out of the PDF made. Only for these: anything else that stays as bytes is still written back.
    // Not where it is the content or the pages under a node that are damaged: the page would come
    // out blank, or pages missing, with nothing said.
    const read = parsed(asViewersRead(head), ctx);
    if (read instanceof PDFDict && PAGE_TREE.has(read.get(PDFName.of('Type'))) && linksWhole(read)) object = read;
  }
  if (!object) return null;
  if (stream < 0) return object;
  if (!(object instanceof PDFDict)) return null;
  let length = object.get(PDFName.of('Length'));
  if (length instanceof PDFRef) length = ctx.lookup(length);
  let end = -1;
  if (length instanceof PDFNumber && Number.isInteger(length.asNumber()) && length.asNumber() >= 0) {
    let k = stream + length.asNumber();
    const stated = k;
    while (k < data.length && WHITE.has(data[k])) k++;
    if (ENDSTREAM.every((b, at) => data[k + at] === b)) end = stated;
  }
  if (end < 0) {
    end = lastIndexOf(data, ENDSTREAM, stream);
    if (end < 0) return null;
    // The line end before the keyword isn't data.
    if (end > stream && data[end - 1] === 10) end--;
    if (end > stream && data[end - 1] === 13) end--;
  }
  return PDFRawStream.of(object, data.slice(stream, end));
}

/** Whether something reachable from the trailer of `doc` refers to an object that isn't there. */
function refersToNothing(doc) {
  const ctx = doc.context;
  const seen = new Set();
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter(Boolean);
  while (stack.length) {
    const obj = stack.pop();
    if (obj instanceof PDFRef) {
      if (seen.has(obj.tag)) continue;
      seen.add(obj.tag);
      const target = ctx.lookup(obj);
      if (target === undefined) return true;
      stack.push(target);
    } else if (obj instanceof PDFDict) {
      for (const [, v] of obj.entries()) stack.push(v);
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) stack.push(obj.get(i));
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  return false;
}

/**
 * Reads again the objects of `doc` that pdf-lib couldn't read (see above), and puts each one read
 * in the place of its bytes. One that still can't be read stays as it was.
 *
 * A PDF with an object stream that can't be read at all, and in which something refers to an
 * object that isn't there, is refused: the objects of that stream are missing (pages, as likely
 * as anything), and a PDF made from the rest would lose them without a word. (With nothing
 * missing, the stream was an earlier save's, replaced since.)
 *
 * In a PDF opened with a password only the objects from object streams are read again: the
 * others' strings and streams are still encrypted in the bytes kept.
 */
function rereadUnread(doc, hadPassword) {
  const ctx = doc.context;
  let lostStream = false;
  for (const [ref, object] of ctx.enumerateIndirectObjects()) {
    if (!(object instanceof PDFInvalidObject)) continue;
    const data = object.data;
    let read = null;
    if (!hadPassword || unreadInObjectStreams.has(object)) {
      try {
        read = reread(data, ctx);
      } catch {
        // Still not readable.
      }
    }
    const type = read instanceof PDFRawStream ? read.dict.get(PDFName.of('Type')) : null;
    if (type === PDFName.of('ObjStm') || (!read && /\/Type\s*\/ObjStm\b/.test(latin1.decode(data.subarray(0, 4096)).split(/\bstream\b/)[0]))) {
      lostStream = true;
      continue;
    }
    // A cross-reference stream that couldn't be read is of no use read now: nothing refers to it.
    if (!read || type === PDFName.of('XRef')) continue;
    ctx.assign(ref, read);
    // pdf-lib noted the catalog when it opened the document.
    if (ref === ctx.trailerInfo.Root && read instanceof PDFDict) doc.catalog = read;
  }
  if (lostStream && refersToNothing(doc)) throw new UserError('pdf_import_failed');
}

/**
 * Removes every indirect object that can't be reached from the trailer (Root, Info). An object
 * pdf-lib couldn't read, kept as its bytes, is searched for references ("12 0 R") so that what it
 * refers to stays; a few objects too many may stay for it, never one too few.
 */
export function pruneUnreferenced(doc) {
  const ctx = doc.context;
  const seen = new Set();
  const stack = [];
  const visit = (obj) => {
    if (obj instanceof PDFRef) {
      const key = obj.tag;
      if (seen.has(key)) return;
      seen.add(key);
      const target = ctx.lookup(obj);
      if (target) stack.push(target);
    } else if (obj instanceof PDFDict) {
      for (const [, v] of obj.entries()) visit(v);
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) visit(obj.get(i));
    } else if (obj instanceof PDFStream) {
      visit(obj.dict);
    } else if (obj instanceof PDFInvalidObject) {
      for (const m of latin1.decode(obj.data).matchAll(/(\d{1,10})\s+(\d{1,5})\s+R(?![A-Za-z0-9])/g)) visit(PDFRef.of(Number(m[1]), Number(m[2])));
    }
  };
  const trailer = ctx.trailerInfo;
  for (const v of [trailer.Root, trailer.Info]) if (v) visit(v);
  while (stack.length) visit(stack.pop());
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.tag)) ctx.delete(ref);
  }
}

export { PDFName };
