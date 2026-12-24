// pdf-lib (Cantoo's fork), served from site/app/vendor. Import PDF building blocks from here:
//   import { PDFDocument, PDFName, rgb } from '../lib/pdf-lib.js';
//
// Five of its methods are replaced here, in memory (the vendored file is as npm gives it). Each
// replacement is made only when the method it stands in for is there, so a later version of
// pdf-lib that names things otherwise works as it comes; tests/pdf-common.test.mjs says so then,
// and saveProtected (engine/pdf-common.js) refuses to write anything (pdfLibIsMended).
import {
  PDFCrossRefStream, PDFObjectStreamParser, PDFInvalidObject, PDFRef, PDFWriter, PDFStreamWriter,
  PDFObjectParser, PDFObjectStream, PDFStream, PDFRawStream, PDFDict, PDFArray, PDFName, PDFNumber,
  PDFBool, PDFNull, PDFString, PDFHexString,
} from '../../vendor/pdf-lib/pdf-lib.esm.min.js';

export * from '../../vendor/pdf-lib/pdf-lib.esm.min.js';

/**
 * The objects of object streams that pdf-lib couldn't read and that are kept as they are written
 * (see below): they are plain text also in a PDF that had a password, whose streams are decrypted
 * whole.
 */
export const unreadInObjectStreams = new WeakSet();

// Saving with object streams: pdf-lib 2.11.1 looks through the whole cross-reference table for
// every entry it adds, so the time grows with the square of the number of objects (two minutes
// for 200,000). Entries nearly always come in order: one that belongs at the end goes there at
// once, and only the others are looked up a place.
const crossRefs = PDFCrossRefStream?.prototype;
const appendEntry = crossRefs?.appendEntry;
if (typeof appendEntry === 'function') {
  crossRefs.appendEntry = function appendEntryInOrder(entry) {
    const entries = this.entries;
    if (!Array.isArray(entries)) return appendEntry.call(this, entry);
    const last = entries[entries.length - 1];
    if (!last || last.ref.objectNumber <= entry.ref.objectNumber) entries.push(entry);
    else appendEntry.call(this, entry);
    return undefined;
  };
}

// Reading an object stream: pdf-lib gives up the whole stream at the first object in it that it
// can't read (a number written 1.0E-4, say, which viewers take), and every object after that one
// is missing from the document without a word: pages, fonts, pictures. Each object is read on its
// own instead, and one that can't be read is kept as it is written, as pdf-lib keeps such an
// object outside a stream (engine/pdf-common.js then reads it again, more patiently).
const objectStreams = PDFObjectStreamParser?.prototype;
const parseIntoContext = objectStreams?.parseIntoContext;
if (typeof parseIntoContext === 'function' && typeof objectStreams.parseOffsetsAndObjectNumbers === 'function') {
  objectStreams.parseIntoContext = async function parseEachIntoContext() {
    const bytes = this.bytes;
    const usable = !this.alreadyParsed && typeof this.parseObject === 'function' && typeof bytes?.moveTo === 'function'
      && typeof bytes.slice === 'function' && Number.isFinite(bytes.length) && Number.isFinite(this.firstOffset);
    if (!usable) return parseIntoContext.call(this);
    this.alreadyParsed = true;
    const members = this.parseOffsetsAndObjectNumbers();
    // Where each object ends: where the next one in the stream starts.
    const starts = members.map((m) => this.firstOffset + m.offset).sort((a, b) => a - b);
    for (const { objectNumber, offset } of members) {
      const start = this.firstOffset + offset;
      const ref = PDFRef.of(objectNumber, 0);
      let object;
      try {
        bytes.moveTo(start);
        object = this.parseObject(ref);
      } catch {
        const end = starts.find((s) => s > start) ?? bytes.length;
        object = PDFInvalidObject.of(bytes.slice(start, end));
        unreadInObjectStreams.add(object);
      }
      this.context.assign(ref, object);
      if (this.shouldWaitForTick?.()) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return undefined;
  };
}

// Writing a PDF with a password: pdf-lib 2.11.1 (core/writers/PDFWriter.ts, encrypt) encrypts
// the data of streams and nothing else. Every string of an object that isn't packed into an object
// stream (the catalog, the pages, every stream's dictionary, a signature) is written readable, in
// a file that says it is encrypted, and readers then "decrypt" it into rubbish. Those strings are
// encrypted here, with the function the library uses for streams (a new random IV each time).
// A signature's /Contents too, as the Android app's library does: the rewrite has broken the
// signature already, and readable it would name the signer.
// An object stream is encrypted whole, so the strings in it are left alone; the writer never
// passes the cross-reference stream here, and the trailer's /ID stays readable, as they must.
// Each object is changed where it is: saveProtected first gives every dictionary and array one
// owner, and anything met twice stops the save here rather than being encrypted twice.

/**
 * A string that is an indirect object by itself: the writer holds on to the object it is given, so
 * its ciphertext has to go into that very object.
 */
export class SealableString extends PDFHexString {
  constructor(bytes) {
    super('');
    this.held = PDFHexString.fromBytes(bytes);
  }

  asBytes() { return this.held.asBytes(); }

  asString() { return this.held.asString(); }

  toString() { return this.held.toString(); }

  clone() { return new SealableString(this.asBytes()); }

  sizeInBytes() { return this.held.sizeInBytes(); }

  copyBytesInto(buffer, offset) { return this.held.copyBytesInto(buffer, offset); }
}

const isText = (value) => value instanceof PDFString || value instanceof PDFHexString;
const isContainer = (value) => value instanceof PDFDict || value instanceof PDFArray;
// What holds no text: names are never encrypted in a PDF.
const isPlain = (value) => value instanceof PDFName || value instanceof PDFNumber || value instanceof PDFRef
  || value instanceof PDFBool || value === PDFNull;

/** What has been encrypted for each security handler: nothing may be encrypted twice. */
const encryptedFor = new WeakMap();

/** Encrypts the strings of the indirect object `object`, in it and in what it holds directly. */
function encryptStrings(object, encrypt, done) {
  const once = (part) => {
    if (done.has(part)) throw new Error('Met twice while encrypting');
    done.add(part);
  };
  const sealed = (value) => PDFHexString.fromBytes(encrypt(value.asBytes()));
  if (object instanceof SealableString) {
    once(object);
    object.held = sealed(object);
    return;
  }
  const top = object instanceof PDFStream ? object.dict : object;
  if (!isContainer(top)) {
    if (!isPlain(top)) throw new Error('An object that cannot be encrypted');
    return;
  }
  const stack = [top];
  while (stack.length) {
    const container = stack.pop();
    once(container);
    const entries = container instanceof PDFDict ? container.entries() : container.asArray().entries();
    for (const [key, value] of entries) {
      if (isText(value)) container.set(key, sealed(value));
      else if (isContainer(value)) stack.push(value);
      // A stream or an unread object inside another object would be written as it is.
      else if (!isPlain(value)) throw new Error('An object that cannot be encrypted');
    }
  }
}

const writers = PDFWriter?.prototype;
const encryptStream = writers?.encrypt;
if (typeof encryptStream === 'function') {
  writers.encrypt = function encryptStringsToo(ref, object, security) {
    // The strings of the encryption dictionary are what opens the file: never encrypted.
    if (ref === this.context.trailerInfo.Encrypt) return;
    if (object instanceof PDFInvalidObject) throw new Error('An object that cannot be read cannot be encrypted');
    if (!encryptedFor.has(security)) encryptedFor.set(security, new WeakSet());
    if (!(object instanceof PDFObjectStream)) {
      encryptStrings(object, security.getEncryptFn(ref.objectNumber, ref.generationNumber), encryptedFor.get(security));
    }
    encryptStream.call(this, ref, object, security);
  };
}

/** Whether the writer called the replacement above while writing with `security`. */
export const encryptedStrings = (security) => encryptedFor.has(security);

// Reading a PDF with a password: pdf-lib 2.11.1 (core/parser/PDFObjectParser.ts,
// parseDictOrStream) decrypts every stream, also those that are never encrypted: cross-reference
// streams (lost with their trailer, so the title and the other details went missing) and the XMP
// metadata of a file that says /EncryptMetadata false. Those two are read again as they are
// written. The dictionary of such metadata keeps its decrypted strings.
const parsers = PDFObjectParser?.prototype;
const parseDictOrStream = parsers?.parseDictOrStream;
if (typeof parseDictOrStream === 'function') {
  parsers.parseDictOrStream = function parseClearStreams(ref) {
    const crypto = this.cryptoFactory;
    if (!crypto || !ref) return parseDictOrStream.call(this, ref);
    const start = this.bytes.offset();
    const object = parseDictOrStream.call(this, ref);
    if (!(object instanceof PDFRawStream)) return object;
    const type = object.dict.get(PDFName.of('Type'));
    const crossRef = type === PDFName.of('XRef');
    // (Before V 4 there is no such choice, and the factory's flag is false.)
    const clearMetadata = type === PDFName.of('Metadata') && crypto.algorithm >= 4 && crypto.encryptMetadata === false;
    if (!crossRef && !clearMetadata) return object;
    this.bytes.moveTo(start);
    this.cryptoFactory = undefined;
    try {
      const written = parseDictOrStream.call(this, ref);
      return crossRef ? written : PDFRawStream.of(object.dict, written.contents);
    } finally {
      this.cryptoFactory = crypto;
    }
  };
}

// Reading a literal (...) string of a PDF with a password: pdf-lib 2.11.1
// (core/parser/PDFObjectParser.ts, parseString, lines 128-166) decrypts it and hands the plaintext
// to PDFString.of, which takes it as what stands between the brackets in a file. A byte that is a
// backslash then starts an escape, and a bracket or a carriage return changes what is read back or
// breaks the file written: everyday letters in UTF-16 text (U+0628, U+0928, U+5C0F). Those bytes
// are escaped here; CR too, which a reader takes for LF when it stands as itself (ISO 32000-1,
// 7.3.4.2). Without decryption (no password, and inside object streams) the string is as written.
const parseString = parsers?.parseString;
if (typeof parseString === 'function') {
  parsers.parseString = function parseDecryptedString(ref) {
    const string = parseString.call(this, ref);
    // The same condition as the library's own.
    if (!this.cryptoFactory || !ref) return string;
    // asString, not asBytes: the value as the library made it, one character (0 to 255) a byte.
    return PDFString.of(string.asString().replace(/[\\()\r]/g, (c) => (c === '\r' ? '\\r' : `\\${c}`)));
  };
}

/** Whether all five replacements above are in place now (false: pdf-lib has changed, and they must be looked at again). */
export function pdfLibIsMended() {
  return crossRefs?.appendEntry?.name === 'appendEntryInOrder'
    && objectStreams?.parseIntoContext?.name === 'parseEachIntoContext'
    && writers?.encrypt?.name === 'encryptStringsToo'
    // The writer with object streams uses the same method.
    && PDFStreamWriter?.prototype.encrypt === writers.encrypt
    && parsers?.parseDictOrStream?.name === 'parseClearStreams'
    && parsers?.parseString?.name === 'parseDecryptedString';
}

export const pdfLibMended = pdfLibIsMended();
