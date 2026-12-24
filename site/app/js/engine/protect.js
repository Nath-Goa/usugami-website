// Protect PDF: copies that need a password to open (AES-256, PDF 2.0's revision 6), and copies
// without one. A port of the app's Protecting.kt (and what PdfToolsViewModel says and names for
// it). The password lives in the call's own variables only: nothing here keeps it, logs it, names a
// file after it or puts it in an error or a progress report.
import { loadPdf, savePdf, saveProtected, wasEncrypted, pruneUnreferenced } from './pdf-common.js';
import { viewerPages } from './flatten/pages.js';
import { PDFInvalidObject, unreadInObjectStreams } from '../lib/pdf-lib.js';
import { isSigned } from './docinfo.js';
import { passwordProblem } from './password-rule.js';
import { UserError, PasswordError, CancelledError, checkCancelled } from '../core/errors.js';
import { sanitizeName, withSuffix, baseName, namesArg } from '../core/names.js';

const failed = () => new UserError('pdf_process_failed');

/**
 * The name the copy of the PDF `name` gets until another is typed (defaultName(PROTECT)):
 * "Report_protected", or "Report_unlocked" for Remove password. A name that ends so already gets
 * the ending again, as in the app. No extension.
 * @param {string} name the source's file name
 * @param {boolean} removing whether the password is being removed
 */
export function defaultProtectName(name, removing) {
  return withSuffix(baseName(name ?? 'Usugami'), removing ? '_unlocked' : '_protected', 'Usugami');
}

const outputName = (input, name, removing) =>
  `${sanitizeName(name ?? defaultProtectName(input.name, removing), removing ? 'Unlocked' : 'Protected')}.pdf`;

/** loadPdf, with nothing but its own two errors let out. */
async function open(input, options) {
  try {
    // An empty string is no password: given as one, a PDF that only restricts would not count as
    // encrypted (wasEncrypted).
    return await loadPdf(input.bytes, { ...options, password: input.password || undefined });
  } catch (e) {
    if (e instanceof PasswordError || e instanceof UserError) throw e;
    throw failed();
  }
}

/**
 * The pages viewers find (as Document info counts them), whatever the tree's /Count says. A damaged
 * page tree is laid out again in `doc`, as every tool does and as the app does when a PDF is picked.
 */
function countPages(doc) {
  try {
    return viewerPages(doc).length;
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw failed();
  }
}

/**
 * Refuses a PDF that holds an object pdf-lib couldn't read, unless `allowed` says it may be saved.
 * What nothing refers to goes first, as the save drops it. Looked at before the pages are counted:
 * mending a damaged page tree would drop such a page without a word. And before savePdf names the
 * producer: an unreadable /Info would be replaced there, its title lost.
 */
function requireReadable(doc, allowed = () => false) {
  let left = true;
  try {
    pruneUnreferenced(doc);
    left = doc.context.enumerateIndirectObjects()
      .some(([, object]) => object instanceof PDFInvalidObject && !allowed(object));
  } catch {
    // Unknown: refused.
  }
  if (left) throw failed();
}

/** Runs `save` on a document just opened and gives the OutputFile's facts. */
async function write(doc, pageCount, save, { signal, onProgress }) {
  let bytes;
  checkCancelled(signal);
  onProgress?.(1, 2);
  checkCancelled(signal);
  try {
    // Nothing is tried after a failure: the document may be half encrypted by then.
    bytes = await save(doc);
  } catch {
    checkCancelled(signal);
    throw failed();
  }
  checkCancelled(signal);
  onProgress?.(2, 2);
  checkCancelled(signal);
  return { bytes, type: 'application/pdf', pageCount };
}

/**
 * A copy of the PDF that needs `password` to open, in place of any password it had. An earlier
 * Usugami watermark stays, and nothing else is changed, but that a damaged page tree is laid out
 * again as every tool does.
 *
 * An empty password, or one engine/password-rule.js refuses, is refused before the PDF is read,
 * whatever the caller did: UserError('pdf_process_failed').
 * @param {{ name: string, bytes: Uint8Array, password?: string }} input `password`: the source's own
 * @param {{ name?: string, password: string }} options `name`: without ".pdf"; `password`: the new one
 * @param {{ signal?: AbortSignal, onProgress?: (done: number, total: number) => void }} [hooks]
 * @returns {Promise<{ name: string, bytes: Uint8Array, type: string, pageCount: number, hasPassword: true }>}
 */
export async function protectPdf(input, { name, password } = {}, hooks = {}) {
  if (typeof password !== 'string' || password === '' || passwordProblem(password) !== null) throw failed();
  checkCancelled(hooks.signal);
  const doc = await open(input, { unmark: false });
  checkCancelled(hooks.signal);
  requireReadable(doc);
  const pageCount = countPages(doc);
  const out = await write(doc, pageCount, (d) => saveProtected(d, password), hooks);
  return { name: outputName(input, name, false), ...out, hasPassword: true };
}

/**
 * A copy of the PDF without a password, and without the restrictions of one that only restricts.
 * Usugami's watermark is taken off, as by every tool, for the result screen to put on again if the
 * setting asks for it. A damaged page tree is laid out again, as every tool does.
 * UserError('protect_none') for a PDF that has none: a PDF opened with a
 * password counts as having one. UserError('pdf_process_failed') for one with an object that would
 * stay encrypted.
 * @param {{ name: string, bytes: Uint8Array, password?: string }} input
 * @param {{ name?: string }} [options] `name`: without ".pdf"
 * @param {{ signal?: AbortSignal, onProgress?: (done: number, total: number) => void }} [hooks]
 * @returns {Promise<{ name: string, bytes: Uint8Array, type: string, pageCount: number }>}
 */
export async function removePassword(input, { name } = {}, hooks = {}) {
  checkCancelled(hooks.signal);
  const doc = await open(input);
  checkCancelled(hooks.signal);
  if (!input.password && !wasEncrypted(doc)) throw new UserError('protect_none');
  // Saved without the password, such an object would be ciphertext still, unless it came out of an
  // object stream, which is decrypted whole.
  requireReadable(doc, (object) => unreadInObjectStreams.has(object));
  const pageCount = countPages(doc);
  const out = await write(doc, pageCount, (d) => savePdf(d), hooks);
  return { name: outputName(input, name, true), ...out };
}

/**
 * Whether the PDF has a digital signature that still holds, which a copy of it would break. False
 * when it can't be read, a wrong or missing password included.
 * @param {{ bytes: Uint8Array, password?: string }} input
 * @param {{ signal?: AbortSignal }} [hooks] aborted: CancelledError
 * @returns {Promise<boolean>}
 */
export async function signedPdf(input, { signal } = {}) {
  checkCancelled(signal);
  let signed = false;
  try {
    const doc = await open(input, { unmark: false });
    checkCancelled(signal);
    signed = isSigned(doc, input.bytes);
  } catch {
    // Unknown: nothing is said.
  }
  checkCancelled(signal);
  return signed;
}

/**
 * What the app says after Protect PDF (PdfToolsViewModel's runProtectAll and reportFailures), shaped
 * as flattenNotes' messages. `outcomes` lists each PDF in order: { name, result } or { name, error }.
 * Nothing is said of those that were made.
 * @param {{ name: string, result?: object, error?: Error }[]} outcomes
 * @returns {{ key: string, count?: number, args: any[] }[]}
 */
export function protectNotes(outcomes) {
  const errors = outcomes.filter((o) => o.error && !(o.error instanceof CancelledError));
  if (outcomes.length === 1) {
    return errors.map(({ error }) => (error instanceof UserError
      ? { key: error.key, args: error.args }
      : { key: 'pdf_process_failed', args: [] }));
  }
  const none = [];
  const others = [];
  for (const { name, error } of errors) {
    (error instanceof UserError && error.key === 'protect_none' ? none : others).push(name);
  }
  const messages = [];
  if (none.length) {
    const text = { key: none.length === 1 ? 'protect_none' : 'protect_none_many', args: [] };
    messages.push({ key: 'file_problem', args: [namesArg(none), text] });
  }
  if (others.length) messages.push({ key: 'batch_failed', count: others.length, args: [others.length, namesArg(others)] });
  return messages;
}
