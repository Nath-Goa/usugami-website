// The result screen (ui/ResultScreen.kt, FromPdfResult.kt) and the ways a finished file leaves the
// app: a PDF opened in the reader's preview (a new tab where that can't load, and for other files),
// shared (Web Share, where the browser can share files), downloaded ("Save to Downloads"), saved
// with the browser's "Save as" picker or into a folder where it has them, printed (core/print.js),
// or several put in one ZIP file (data/ResultZip.kt, core/ZipArchive.kt). Every file saved goes on
// Recent files. With the PDFs, the Usugami watermark's card (core/result-mark.js): the PDFs show,
// open, share, save and print with the mark the setting asks for.
import { h, clear, yieldToUI, ensureCss, liveProperty } from './dom.js';
import { t, tp, tWeb, formatSize, loadStrings, userDir } from './i18n.js';
import { icon } from './icons.js';
import { sanitizeName } from './names.js';
import { topBar, button, iconButton, menu, snackbar, alertDialog, progressDialog, uid, sheet, listItem } from './ui.js';
import { seal, stackCount } from './pagegrid.js';
import { UserError, CancelledError, checkCancelled } from './errors.js';
import { canPrint, printPdf, forgetPrinted } from './print.js';
import {
  ResultMarker, markCard, drawFirstPage, getMarkSetting, wantedMark, setMarkOn, setMarkStyle, onMarkSettingChange,
} from './result-mark.js';

const PDF = 'application/pdf';
const ZIP = 'application/zip';

const isPdf = (file) => (file.type || PDF).toLowerCase() === PDF;
/**
 * A PDF that can be read here (PdfFile.isPlainPdf): one with a password (Protect PDF's, whose
 * password isn't kept) is never previewed, counted, marked or printed.
 */
const isPlainPdf = (file) => isPdf(file) && !file.hasPassword;

/** At most this many characters of a text file show on its card (ExportText.PREVIEW_CHARS). */
export const TEXT_PREVIEW_CHARS = 20_000;
/** A longer text isn't copied (ExportText.COPY_MAX_CHARS): the file is the way to it then. */
export const TEXT_COPY_MAX_CHARS = 200_000;
/** How many lines of the text the card shows until it is opened up (FromPdfResult.kt's PREVIEW_LINES). */
const TEXT_LINES = 12;

// The watermark card's styles and strings, ready by the time a result shows (the shell loads the
// strings at start too).
if (typeof document !== 'undefined') ensureCss(new URL('../../css/mark.css', import.meta.url));
loadStrings('mark').catch(() => {});

/** Result rows made at once (a screenful), then a batch at a time between frames. */
const FIRST_ROWS = 40;
const ROW_BATCH = 100;

/** How long a change of the watermark settles before the PDFs are rewritten (ResultMarker.SETTLE_MS). */
const SETTLE_MS = 250;

/** The arrival's length (ResultScreen.kt's Arrival): the last under-sheet settles at 320 + 440 ms. */
const ARRIVAL_MS = 800;
/** When the seal lands, and the phone gives its one confirm vibration. */
const SEAL_LANDS_MS = 520;
/** The confirm vibration, where the browser can vibrate: one short buzz. */
const CONFIRM_BUZZ_MS = 20;
/** The smallest the Open and Share labels shrink to before they end in "…" (HalfWidthLabel). */
const LABEL_MIN_PX = 11;

/** The results whose arrival has played, by their first file: it plays once per result. */
const greeted = new WeakSet();
/** The results whose warning has been read out. */
const warned = new WeakSet();
/** How long after a warning's sheet is in the page its words go in. */
const ANNOUNCE_MS = 100;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function confirmBuzz() {
  try {
    navigator.vibrate?.(CONFIRM_BUZZ_MS);
  } catch {
    // Not allowed here: the seal is seen all the same.
  }
}

// ---------------------------------------------------------------------------------------------
// What this browser can do

/** Whether this browser can share files (with the Web Share API), as far as can be told up front. */
export function canShareFiles(files) {
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    const probe = files?.length ? files.map(asFile) : [new File([new Uint8Array(1)], 'Usugami.pdf', { type: PDF })];
    return navigator.canShare({ files: probe });
  } catch {
    return false;
  }
}

/** Whether this browser has a "Save as" picker (showSaveFilePicker). */
export function canSaveAs() {
  return typeof window.showSaveFilePicker === 'function';
}

/** Whether this browser can save into a folder the user picks (showDirectoryPicker). */
export function canSaveToFolder() {
  return typeof window.showDirectoryPicker === 'function';
}

function asFile(file) {
  return new File([file.bytes], file.name, { type: file.type || PDF, lastModified: Date.now() });
}

/**
 * Puts a saved file on Recent files, if the shell's list is there; a failure there doesn't matter.
 * `onRecent(id)` is told of its entry.
 */
async function addToRecent(file, onRecent) {
  try {
    const recent = await import('./recent.js');
    const id = await recent.addRecent({ name: file.name, type: file.type || PDF, bytes: file.bytes, size: file.bytes.length, hasPassword: !!file.hasPassword });
    if (id) onRecent?.(id);
  } catch {
    // No list in this browser (private mode, say): the file is saved all the same.
  }
}

// ---------------------------------------------------------------------------------------------
// Opening, sharing, saving

const objectUrls = new Set();
// Downloads' URLs: each has its 60 s whatever screen shows; only forget() takes them sooner.
const downloadUrls = new Set();

// The Recent files entries each result put on the list, by its first file, so a screen showing the
// result again still knows them.
const listedByResult = new WeakMap();

// The preview open over a result, and how many times results have been forgotten: a preview still
// loading then doesn't open.
let preview = null;
let forgotten = 0;

function objectUrl(file) {
  const url = URL.createObjectURL(new Blob([file.bytes], { type: file.type || PDF }));
  objectUrls.add(url);
  // A tab opened on it may still be loading: let it go after a while.
  setTimeout(() => { URL.revokeObjectURL(url); objectUrls.delete(url); }, 5 * 60 * 1000);
  return url;
}

/**
 * Saves `file` ({ name, bytes, type }) into the browser's downloads, under its name, and lists it
 * on Recent files (unless `recent` is false). The browser picks a free name if one is taken
 * ("Report (1).pdf"). `onRecent(id)` is told of its entry on the list.
 * @param {{ recent?: boolean, onRecent?: (id: string) => void }} [options]
 * @returns {Promise<void>}
 */
export async function download(file, { recent = true, onRecent } = {}) {
  const url = URL.createObjectURL(new Blob([file.bytes], { type: file.type || PDF }));
  downloadUrls.add(url);
  const a = h('a', { href: url, download: file.name, rel: 'noopener', style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => { URL.revokeObjectURL(url); downloadUrls.delete(url); }, 60 * 1000);
  if (recent) await addToRecent(file, onRecent);
}

/**
 * Opens `file` in a new browser tab (its own PDF viewer). Call it straight from a click, as
 * browsers open tabs only then. A ZIP file is downloaded instead, without listing it on Recent
 * files again (opening a file there leaves the list as it is, as the app's does). Returns false
 * when the browser blocked the tab (a snackbar then says so).
 */
export function openFile(file) {
  if ((file.type || '').toLowerCase() === ZIP) {
    download(file, { recent: false });
    return true;
  }
  const tab = window.open(objectUrl(file), '_blank');
  if (!tab) snackbar(t('web_open_blocked'));
  return !!tab;
}

/**
 * Opens a file of a result: a PDF in the reader's preview (tools/reader/preview.js, loaded when
 * first asked for), over the screen, with Back closing it and the focus going back to
 * `returnFocus`; anything else, a PDF with a password (the browser's viewer asks for it), or a PDF
 * where the preview can't load (offline before the reader was ever used, say), as openFile does.
 * Open always does something.
 * @param {{ name: string, bytes: Uint8Array, type?: string }} file
 * @param {{ returnFocus?: HTMLElement }} [options]
 * @returns {Promise<void>}
 */
export async function openResultFile(file, { returnFocus } = {}) {
  const before = forgotten;
  if (isPlainPdf(file)) {
    try {
      const { openPreview } = await import('../tools/reader/preview.js');
      if (forgotten !== before) return;
      const shown = openPreview(file, { returnFocus });
      preview = shown ?? null;
      // Closed, it is let go of: it holds the file.
      shown?.closed?.then(() => { if (preview === shown) preview = null; });
      return;
    } catch {
      // The preview couldn't load or open: the browser's own tab.
    }
  }
  if (forgotten === before) openFile(file);
}

/**
 * Shares files with another app (Web Share API). Resolves true when shared, false when the share
 * sheet was closed. Throws UserError('web_share_failed') when the browser can't share them.
 */
export async function share(files) {
  const list = files.map(asFile);
  if (typeof navigator.share !== 'function' || !navigator.canShare?.({ files: list })) throw new UserError('web_share_failed');
  try {
    await navigator.share({ files: list });
    return true;
  } catch (e) {
    if (e?.name === 'AbortError') return false;
    if (e?.name === 'NotAllowedError') throw Object.assign(new UserError('web_share_failed'), { notAllowed: true });
    throw new UserError('web_share_failed');
  }
}

function pickerType(file) {
  const type = (file.type || PDF).toLowerCase();
  const ext = (file.name.match(/\.[^.]+$/)?.[0] ?? (type === ZIP ? '.zip' : '.pdf')).toLowerCase();
  return { accept: { [type]: [ext] } };
}

/**
 * Saves `file` where the user chooses with the browser's "Save as" picker, and lists it on Recent
 * files. Where there is no picker it is downloaded instead. Resolves true when saved, false when the
 * picker was cancelled. `onRecent(id)` is told of its entry on the list.
 */
export async function saveAs(file, { onRecent } = {}) {
  if (!canSaveAs()) {
    await download(file, { onRecent });
    return true;
  }
  let handle;
  try {
    handle = await window.showSaveFilePicker({ suggestedName: file.name, types: [pickerType(file)], id: 'usugami-save', startIn: 'downloads' });
  } catch (e) {
    if (e?.name === 'AbortError') return false;
    throw e;
  }
  await writeTo(handle, file.bytes);
  await addToRecent({ ...file, name: handle.name || file.name }, onRecent);
  return true;
}

async function writeTo(handle, bytes) {
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (e) {
    // A file left half written (the disk filled up) would look like a good one.
    try { await writable.abort(); } catch { /* already closed */ }
    throw e;
  }
}

/** `name` if no file in `dir` has it, otherwise "base (1).ext", "base (2).ext", ... as Android names copies. */
async function freeName(dir, name) {
  const exists = async (n) => {
    try {
      await dir.getFileHandle(n);
      return true;
    } catch (e) {
      if (e?.name === 'NotFoundError') return false;
      if (e?.name === 'TypeMismatchError') return true;
      throw e;
    }
  };
  if (!(await exists(name))) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; n < 10000; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!(await exists(candidate))) return candidate;
  }
  return `${base} (${Date.now()})${ext}`;
}

/**
 * Characters that don't show: format characters (a zero-width joiner, a direction mark, a soft
 * hyphen), control characters, noncharacters. Made when first needed, and without the
 * noncharacters where a browser doesn't know that class by name: a pattern it can't read, written
 * out here, would keep this whole file from loading.
 */
let unseen = null;
function unseenCharacters() {
  if (unseen) return unseen;
  try {
    unseen = new RegExp('[\\p{Cf}\\p{Cc}\\p{Noncharacter_Code_Point}]', 'gu');
  } catch {
    unseen = /[\p{Cf}\p{Cc}]/gu;
  }
  return unseen;
}

/**
 * `name` as a folder takes it. Chromium's folders refuse (TypeError: Name is not allowed) a name
 * with a character that doesn't show, or that starts with "~", though a download or "Save as"
 * takes it: Persian names often hold a zero-width non-joiner, names copied from a web page a
 * zero-width space or a direction mark.
 */
function folderName(name) {
  const plain = name.replace(unseenCharacters(), '');
  const dot = plain.lastIndexOf('.');
  const ext = dot > 0 ? plain.slice(dot) : '';
  return sanitizeName((dot > 0 ? plain.slice(0, dot) : plain).replace(/^~/, '_'), 'Usugami') + ext;
}

/**
 * Saves each of `files` into a folder the user picks (showDirectoryPicker), a file whose name is
 * taken there getting " (1)" after its name, and lists each on Recent files. Where the browser
 * can't, each is downloaded instead. Resolves with the folder and the names given, or null when
 * cancelled. `earlier` is what an earlier save of the same files returned, or noted through
 * `onCopied` before it failed: saving into that folder again copies only the files that aren't
 * there (not copied yet, or gone from it since), rather than adding "Name (1).pdf".
 * `onCopied(index, name, dir)` is told of each copy as soon as it is in the folder (PdfSaver's
 * onCopied), and `onRecent(id)` of each entry on Recent files. When a file can't be written (the
 * storage filled up), the empty file made for it is removed and the error thrown; the copies made
 * before it stay.
 * @returns {Promise<{ dir: FileSystemDirectoryHandle|null, names: (string|null)[] }|null>}
 */
export async function saveToFolder(files, { earlier, onCopied, onRecent } = {}) {
  if (!canSaveToFolder()) {
    for (const f of files) await download(f, { onRecent });
    return { dir: null, names: files.map((f) => f.name) };
  }
  let dir;
  try {
    dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'usugami-folder', startIn: 'downloads' });
  } catch (e) {
    if (e?.name === 'AbortError') return null;
    throw e;
  }
  let skip = null;
  if (earlier?.dir && earlier.names?.length === files.length) {
    try {
      if (await earlier.dir.isSameEntry(dir)) skip = earlier.names;
    } catch {
      // Can't tell: everything is saved.
    }
  }
  const names = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const already = skip?.[i];
    if (already) {
      try {
        await dir.getFileHandle(already);
        names.push(already);
        onCopied?.(i, already, dir);
        continue;
      } catch {
        // Gone from the folder since: saved again.
      }
    }
    let name;
    let handle;
    try {
      name = await freeName(dir, f.name);
      handle = await dir.getFileHandle(name, { create: true });
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      // The folder refuses the name: saved under the name without what it refuses.
      name = await freeName(dir, folderName(f.name));
      handle = await dir.getFileHandle(name, { create: true });
    }
    try {
      await writeTo(handle, f.bytes);
    } catch (e) {
      // The file just made for it (the name was free) would stay, empty, under a result's name.
      try { await dir.removeEntry(name); } catch { /* not there, or not removable */ }
      throw e;
    }
    await addToRecent({ ...f, name }, onRecent);
    names.push(name);
    onCopied?.(i, name, dir);
  }
  return { dir, names };
}

// ---------------------------------------------------------------------------------------------
// ZIP files (ZipArchive.kt): each file stored as it is (PDFs are compressed already), in order,
// with names made unique ignoring case and without folders.

/**
 * The names files get inside a ZIP file (ZipArchive.entryNames): their own, with folder separators
 * replaced, made unique ignoring case ("a.pdf", then "A (2).pdf").
 */
export function entryNames(names) {
  const taken = new Set();
  return names.map((raw) => {
    const name = String(raw).replace(/[/\\]/g, '_').trim() || 'file';
    let candidate = name;
    if (taken.has(candidate.toLowerCase())) {
      const dot = name.lastIndexOf('.');
      const base = dot > 0 ? name.slice(0, dot) : name;
      const ext = name.slice(base.length);
      let n = 2;
      while (taken.has(`${base} (${n})${ext}`.toLowerCase())) n++;
      candidate = `${base} (${n})${ext}`;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
  });
}

/** The ZIP file's name (ResultZip.fileName): the run's, made safe, such as "Report_split.zip". */
export function zipFileName(name) {
  return `${sanitizeName(name ?? '', 'Usugami')}.zip`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crcUpdate(crc, bytes, start, end) {
  let c = crc;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c;
}

function dosTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

const CHUNK = 1 << 20;

/**
 * Writes the ZIP file. `step()` runs between chunks of 1 MB (to yield, and to stop when cancelled),
 * and `progress(p)` follows the bytes read, as ZipProgress: each file is read twice, once for its
 * checksum and once to copy it.
 */
function* writeZip(files, names) {
  const enc = new TextEncoder();
  const { time, day } = dosTime(new Date());
  const heads = names.map((n) => enc.encode(n));
  let size = 22;
  for (let i = 0; i < files.length; i++) size += 30 + heads[i].length + files[i].bytes.length + 46 + heads[i].length;
  if (files.length > 0xffff || size > 0xffffffff) throw new UserError('zip_failed');
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  const totalBytes = files.reduce((s, f) => s + f.bytes.length, 0) * 2;
  let bytes = 0;
  let at = 0;
  const offsets = [];
  const crcs = [];
  for (let i = 0; i < files.length; i++) {
    const data = files[i].bytes;
    let crc = 0xffffffff;
    for (let p = 0; p < data.length; p += CHUNK) {
      const end = Math.min(data.length, p + CHUNK);
      crc = crcUpdate(crc, data, p, end);
      bytes += end - p;
      yield { files: i, totalFiles: files.length, bytes, totalBytes };
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    crcs.push(crc);
    offsets.push(at);
    // Local file header: stored, names in UTF-8 (flag 11), sizes and checksum up front.
    view.setUint32(at, 0x04034b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 0x0800, true);
    view.setUint16(at + 8, 0, true);
    view.setUint16(at + 10, time, true);
    view.setUint16(at + 12, day, true);
    view.setUint32(at + 14, crc, true);
    view.setUint32(at + 18, data.length, true);
    view.setUint32(at + 22, data.length, true);
    view.setUint16(at + 26, heads[i].length, true);
    view.setUint16(at + 28, 0, true);
    out.set(heads[i], at + 30);
    at += 30 + heads[i].length;
    for (let p = 0; p < data.length; p += CHUNK) {
      const end = Math.min(data.length, p + CHUNK);
      out.set(data.subarray(p, end), at);
      at += end - p;
      bytes += end - p;
      yield { files: i, totalFiles: files.length, bytes, totalBytes };
    }
    yield { files: i + 1, totalFiles: files.length, bytes, totalBytes };
  }
  const cdStart = at;
  for (let i = 0; i < files.length; i++) {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 20, true);
    view.setUint16(at + 8, 0x0800, true);
    view.setUint16(at + 10, 0, true);
    view.setUint16(at + 12, time, true);
    view.setUint16(at + 14, day, true);
    view.setUint32(at + 16, crcs[i], true);
    view.setUint32(at + 20, files[i].bytes.length, true);
    view.setUint32(at + 24, files[i].bytes.length, true);
    view.setUint16(at + 28, heads[i].length, true);
    view.setUint16(at + 30, 0, true);
    view.setUint16(at + 32, 0, true);
    view.setUint16(at + 34, 0, true);
    view.setUint16(at + 36, 0, true);
    view.setUint32(at + 38, 0, true);
    view.setUint32(at + 42, offsets[i], true);
    out.set(heads[i], at + 46);
    at += 46 + heads[i].length;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 4, 0, true);
  view.setUint16(at + 6, 0, true);
  view.setUint16(at + 8, files.length, true);
  view.setUint16(at + 10, files.length, true);
  view.setUint32(at + 12, at - cdStart, true);
  view.setUint32(at + 16, cdStart, true);
  view.setUint16(at + 20, 0, true);
  return out;
}

/**
 * One ZIP file of `files`, named after the run (`zipName`, such as "Report_split" →
 * "Report_split.zip"), each file stored as it is.
 * @returns {OutputFile} { name, bytes, type: 'application/zip' }
 */
export function zipFiles(files, zipName) {
  const gen = writeZip(files, entryNames(files.map((f) => f.name)));
  let r = gen.next();
  while (!r.done) r = gen.next();
  return { name: zipFileName(zipName), bytes: r.value, type: ZIP };
}

/**
 * zipFiles without holding up the screen: yields to it between chunks, reports progress as
 * onProgress({ files, totalFiles, bytes, totalBytes, fraction }), and stops with CancelledError
 * once `signal` is aborted.
 * @returns {Promise<OutputFile>}
 */
export async function zipFilesAsync(files, zipName, { onProgress, signal } = {}) {
  const gen = writeZip(files, entryNames(files.map((f) => f.name)));
  let r = gen.next();
  let last = performance.now();
  while (!r.done) {
    checkCancelled(signal);
    const p = r.value;
    onProgress?.({ ...p, fraction: p.totalBytes > 0 ? Math.min(1, p.bytes / p.totalBytes) : 0 });
    if (performance.now() - last > 30) {
      await yieldToUI();
      last = performance.now();
    }
    r = gen.next();
  }
  checkCancelled(signal);
  return { name: zipFileName(zipName), bytes: r.value, type: ZIP };
}

// ---------------------------------------------------------------------------------------------
// The result screen

const pageCounts = new WeakMap();

/** The number of pages of a PDF output, counted by pdf.js once (and only when asked). */
async function countPages(file) {
  if (typeof file.pageCount === 'number') return file.pageCount;
  if (file.hasPassword) return null;
  if (pageCounts.has(file)) return pageCounts.get(file);
  const promise = (async () => {
    const { openPdfJs } = await import('../lib/pdfjs.js');
    const doc = await openPdfJs(file.bytes);
    const n = doc.numPages;
    doc.loadingTask?.destroy();
    return n;
  })().catch(() => null);
  pageCounts.set(file, promise);
  return promise;
}

/** How much smaller Compress PDF made a file (Compressor.savedPercent): at least 1%, or null. */
export function savedPercent(original, now) {
  if (!(original > 0) || now >= original) return null;
  const pct = Math.floor(((original - now) * 100) / original);
  return pct >= 1 ? pct : null;
}

// The page's listeners that outlive a result screen left without destroy() (closing the tab, the
// watermark's setting) hold it only weakly: made out here, they reach nothing of showResult's.

/** Asks before the tab closes or reloads while the result screen `ref` holds is shown and unsaved. */
function unloadGuard(ref) {
  const guard = (e) => {
    const screen = ref.deref();
    if (!screen || !screen.isConnected || screen.isSaved()) {
      window.removeEventListener('beforeunload', guard);
      return;
    }
    e.preventDefault();
    e.returnValue = '';
  };
  return guard;
}

/** Passes each change of the watermark's setting to the result screen `ref` holds, while there is one. */
function followSetting(ref) {
  const stop = onMarkSettingChange((setting) => {
    const screen = ref.deref();
    if (screen?.onMarkSetting) screen.onMarkSetting(setting);
    else stop();
  });
  return stop;
}

/** Waits `ms`, or stops with CancelledError once `signal` is aborted. */
function settle(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * Shows the result screen in `root` (emptied first), as the app's (ResultScreen.kt): "Done" with a
 * back arrow ("Back to editing", onBack), the headline for what the files are (resultHeading: "Your
 * PDF is ready", "Your PDFs are ready", "Your image is ready", "Your images are ready", "Your text
 * file is ready", "Your text files are ready", as the first file's type says; or `heading`), then
 * the files on a top sheet, the first lying on its pages (the fanned stack) and carrying the seal,
 * each with its type's icon (PDF, image, text file), its pages and size (an image or text file:
 * its size alone) and what `details(file)` says (else, from a file's originalSize or keptOriginal,
 * how much smaller it got or that its original was kept); the Usugami watermark's card (under one
 * file, above several; only when some file is a PDF); for `text`, the Text card; the notes; then:
 * - one file: Open (primary) and Share (tonal) side by side, then one sheet of rows: Save to
 *   Downloads, Save as…, and Print for a PDF;
 * - several: Share all (primary), then the rows Save to Downloads, Save to folder…, Share or save
 *   as ZIP (Share ZIP, Save ZIP to Downloads, Save ZIP as…); each file has its own Open, Share,
 *   Save (Save to Downloads, Save as…) and, a PDF, Print as a row of quiet buttons under it (with
 *   wording 'images', as Images to PDF's: Open, and Print for a PDF, as glyph buttons at the end of
 *   its row).
 * Open shows a PDF in the reader's preview (openResultFile; a new tab where it can't load) and any
 * other file in a new tab. Print shows only while canPrint() (core/print.js), and is off only while
 * the watermark changes the PDFs. Share shows only where the browser can share files, Save as… and
 * Save to folder… only where it has those pickers. "Not saved yet…" shows until every file is
 * saved; Start over asks first until then. `message` is a note under the files; passwordRemoved
 * adds "The new PDF has no password."; `notes` (strings) are paragraphs after them (PDF to images
 * or text's exportNotes). `zipName` names the ZIP file (the run's name, such as "Report_split").
 *
 * `text`: the whole text of the text file shown (PDF to images or text), for its card
 * (FromPdfResult.kt's ResultTextCard): "Text" with Copy, the text's beginning (at most
 * TEXT_PREVIEW_CHARS characters, cut at a line break, as textPreview) on 12 lines with Show more
 * and Show less, and "This is the beginning. The file has all of the text." where the file has
 * more. Copy puts all of it on the clipboard, or says it is too long past TEXT_COPY_MAX_CHARS.
 *
 * Its arrival plays once per result (by its first file), as the screen first shows: the headline
 * rises, the first file comes down onto its pages, which fan out under it, and the seal lands
 * (with one short vibration where the browser can), its tick drawn last. Only pictures move:
 * every control is in place and usable from the first frame. With reduced motion it all shows at
 * rest at once, and the vibration comes at once.
 *
 * The Usugami watermark (core/result-mark.js), when some file is a PDF: the PDFs get the mark if
 * it is on ("Adding the Usugami watermark…" while that takes a while; its Cancel goes back to
 * editing, as cancelling the run does). Turned on, off or changed here (or anywhere else), the same
 * PDFs change after a moment, while Open, Share and Save wait; turned off, they are again the files
 * as they were made, byte for byte. Copies saved before a change stay as they were: the result
 * counts as not saved again. `onReady(files)` is called once the PDFs are as the setting asks, with
 * the files as they show (in the order given); not if the screen goes first.
 *
 * `wording`: what saving says, as the app's two view models do: 'pdf' (the PDF tools'
 * PdfToolsViewModel, the default) "Saved to Downloads" and "Saved" for the folder; 'images'
 * (Images to PDF's MainViewModel) "Saved to Downloads as Report.pdf", "Saved 3 PDFs to Downloads"
 * and "Saved 3 PDFs to the folder". A file's own Save says "Saved to Downloads as Report.pdf" in both.
 * With 'images', each of several PDFs has an Open button of its own and no Share or Save, as the
 * app's Images to PDF.
 *
 * A PDF with `hasPassword` (Protect PDF's) is never read: no watermark card, no Print, no page
 * count but its `pageCount`, and Open opens the browser's own tab, whose viewer asks for the
 * password. Share and the saves are as ever.
 *
 * `warning` ({ text, action?, onAction? }): a sheet right after the files, before the watermark's
 * card, that stays as long as the result shows: an info glyph in the error colour, `text` (read out
 * once by a screen reader, when the result first shows) and, with `action`, a text button calling
 * onAction(), off while the result is saving, zipping or marking.
 *
 * Returns the screen: el.isSaved(), el.destroy(), el.files (the files as they show now, which
 * Open, Share, Save and the ZIP file use), el.ready (a promise of them once ready), el.markCard,
 * el.forget().
 *
 * el.forget() drops the result for good, for a result that must not be had again (Redact PDF's
 * redo): it stops what is under way, waits for a save already started, closes the preview, revokes
 * every object URL (the downloads' too), clears the print frame and layer, takes the entries this
 * result put on Recent files off it with their copies, and empties the bytes of the files it was
 * given and of every version made of them. The screen's actions are off afterwards: show another
 * in its place. Rejects when an entry couldn't be removed. What was downloaded, saved or shared
 * can't be taken back.
 */
export function showResult(root, {
  files, title, message, details, onStartOver, onBack, zipName, passwordRemoved = false, heading, onReady, wording = 'pdf',
  text, notes, warning,
} = {}) {
  clear(root);
  const marker = new ResultMarker(files);
  // A result shown again shows at once the version it had, when that is what the setting asks for.
  marker.useKnown(wantedMark());
  const current = () => marker.files;
  const single = files.length === 1;
  const shareable = canShareFiles();
  // Read as the screen is made: a Print button shows only where the browser can print.
  const printable = canPrint();
  // Images to PDF's several PDFs: an Open button at the end of each row (FileRow); the PDF
  // tools': Open, Share and Save under each (OwnFileRow).
  const ownButtons = !single && wording !== 'images';
  const savedNames = new Set();
  let saved = false;
  let busy = false;
  let zipping = false;
  let marking = false;
  let inFolder = null;
  let destroyed = false;
  // Forgotten: nothing starts any more.
  let gone = false;
  let forgetting = null;
  // Work under way that reads or lists the result: forget() waits for it.
  const pending = new Set();
  const track = (promise) => {
    pending.add(promise);
    const done = () => pending.delete(promise);
    promise.then(done, done);
    return promise;
  };
  const listed = (files[0] && listedByResult.get(files[0])) ?? new Set();
  if (files[0]) listedByResult.set(files[0], listed);
  const onRecent = (id) => listed.add(id);
  // What holds bytes beyond the screen: a ZIP file made, its "ready to share" message, its maker.
  const zips = [];
  let zipReady = null;
  let zipController = null;
  let unsavedTimer = 0;
  const rows = [];
  // Saving waits for a save, a ZIP file or the watermark; sharing for a ZIP file or the watermark;
  // opening for the watermark.
  const busyButtons = [];
  const zipBlocked = [];
  const markBlocked = [];

  const bar = topBar({
    title: title ?? t('web_result_title'),
    onBack: onBack ? () => { if (!busy) onBack(); } : null,
    backLabel: t('back_to_editing'),
  });
  const headingId = uid('result');
  const headingEl = h('h2', { class: 'ui-result-heading', id: headingId, tabindex: '-1' }, heading ?? t(resultHeading(files, single)));
  // The files on a top sheet (one, or slices of one), the first on its pages, with the seal.
  const list = h('ul', { class: 'ui-result-files' + (single ? ' is-one' : ' is-many'), 'aria-labelledby': headingId });
  const sealEl = h('span', { class: 'ui-result-seal' }, seal({ size: 44 }));
  // The Usugami watermark changes the PDFs, so it comes with them: under one file, above several
  // (there can be thousands, and it must stay in reach).
  const card = marker.hasPdfs ? markCard({
    setting: getMarkSetting(),
    onOn: (on) => { if (!busy && !zipping) setMarkOn(on); },
    onStyle: (style) => { if (!busy && !zipping) setMarkStyle(style); },
    page: () => (gone ? null : track(marker.firstMade().then(drawFirstPage))),
  }) : null;
  const content = h('div', { class: 'ui-result-content' }, headingEl, single ? null : card, list, single ? card : null);
  // The screen's main landmark while it shows (the tool's own <main> is taken away with the rest),
  // where Skip to content leads.
  const main = h('main', { class: 'ui-result-scroll', 'data-main': '' }, content);
  const screen = h('div', { class: 'ui-result' }, bar, main);

  // The arrival, once per result: the screen carries .is-arriving while it plays (components.css).
  const key = files[0] ?? null;
  if (key && !greeted.has(key)) {
    greeted.add(key);
    if (reducedMotion()) {
      confirmBuzz();
    } else {
      screen.classList.add('is-arriving');
      setTimeout(() => screen.classList.remove('is-arriving'), ARRIVAL_MS);
      setTimeout(() => { if (!destroyed && screen.isConnected) confirmBuzz(); }, SEAL_LANDS_MS);
    }
  }
  let startOver = null;
  let pendingFollow = false;

  // A button turned off while the work it started runs drops the focus to the page; it comes back
  // to it once it is on again (unless the focus went somewhere else meanwhile).
  let lostFocus = null;
  const refresh = () => {
    const active = document.activeElement;
    for (const btn of busyButtons) btn.disabled = busy || zipping || marking || gone;
    for (const btn of zipBlocked) btn.disabled = zipping || marking || gone;
    for (const btn of markBlocked) btn.disabled = marking || gone;
    if (bar.back) bar.back.disabled = busy;
    if (startOver) startOver.disabled = busy;
    card?.setEnabled(!busy && !zipping && !gone);
    if (active?.disabled && screen.contains(active)) lostFocus = active;
    if (lostFocus && !lostFocus.disabled) {
      const now = document.activeElement;
      if (lostFocus.isConnected && (!now || now === document.body || now === lostFocus)) lostFocus.focus({ preventScroll: true });
      lostFocus = null;
    }
  };
  const setBusy = (b) => {
    busy = b;
    refresh();
    // A change of the setting made elsewhere meanwhile.
    if (!busy && !zipping && pendingFollow) follow({ wait: false });
  };
  const setZipping = (z) => {
    zipping = z;
    setBusy(busy);
  };
  const setMarking = (m) => {
    marking = m;
    card?.setWorking(m);
    refresh();
  };

  // The app keeps a result through Android stopping it (KeptResult); a browser keeps nothing
  // through a reload, so closing or reloading the tab asks first while the result isn't saved.
  const guard = unloadGuard(new WeakRef(screen));
  window.addEventListener('beforeunload', guard);

  const markSaved = (saving) => {
    for (const f of saving) savedNames.add(f);
    if (!single) for (const r of rows) r.setSaved(savedNames.has(r.file));
    if (!saved && current().every((f) => savedNames.has(f))) {
      saved = true;
      window.removeEventListener('beforeunload', guard);
      notSaved.classList.add('is-gone');
      clearTimeout(unsavedTimer);
      unsavedTimer = setTimeout(() => { notSaved.hidden = true; }, 260);
    }
  };

  /** The PDFs changed: the copies saved before are of them as they were, so the result isn't saved. */
  const unsave = () => {
    savedNames.clear();
    inFolder = null;
    for (const r of rows) r.setSaved(false);
    if (!saved) return;
    saved = false;
    window.addEventListener('beforeunload', guard);
    clearTimeout(unsavedTimer);
    notSaved.hidden = false;
    requestAnimationFrame(() => notSaved.classList.remove('is-gone'));
  };

  /** Runs a save: the other buttons wait, a failure says so. */
  const run = (fn, failure = 'msg_save_failed') => {
    if (busy || marking || gone) return Promise.resolve();
    setBusy(true);
    return track((async () => {
      try {
        await fn();
      } catch (e) {
        if (!(e instanceof CancelledError)) snackbar(e instanceof UserError ? t(e.key, ...e.args) : t(failure));
      } finally {
        setBusy(false);
      }
    })());
  };

  const doShare = async (sharing) => {
    if (marking || gone) return;
    try {
      await share(sharing);
    } catch (e) {
      snackbar(t(e instanceof UserError ? e.key : 'web_share_failed'));
    }
  };

  // Print: not while the watermark changes the PDF; reading it doesn't disturb a save.
  const doPrint = async (file) => {
    if (marking || gone) return;
    try {
      await printPdf(file);
    } catch (e) {
      if (!(e instanceof CancelledError)) snackbar(tWeb('print_failed'));
    }
  };

  // Open: a PDF in the reader's preview, the focus coming back to the button that opened it.
  const doOpen = (file, from) => {
    if (marking || gone) return;
    openResultFile(file, { returnFocus: from });
  };

  // `one`: a file's own Save, which says its name with either wording (saveOneToDownloads).
  const saveDownloads = (saving, { one = false } = {}) => run(async () => {
    for (let i = 0; i < saving.length && !gone; i++) {
      await download(saving[i], { onRecent });
      // Browsers take downloads one at a time better than at once.
      if (i < saving.length - 1) await new Promise((r) => setTimeout(r, 250));
    }
    if (gone) return;
    markSaved(saving);
    if (wording !== 'images' && !one) snackbar(t('pdf_saved_downloads'));
    else snackbar(saving.length === 1 ? t('msg_saved_downloads', saving[0].name) : tp('msg_saved_downloads_many', saving.length, saving.length));
  });

  const saveOneAs = (file) => run(async () => {
    if (await saveAs(file, { onRecent })) {
      markSaved([file]);
      snackbar(t('msg_saved'));
    }
  });

  const saveAllToFolder = () => run(async () => {
    const saving = current();
    // Saving into the same folder again copies only what isn't there, as the app does: what has
    // gone from it, and after a save that failed part-way, what that save didn't reach.
    const copied = { dir: null, names: saving.map(() => null) };
    let r;
    try {
      r = await saveToFolder(saving, {
        onRecent,
        earlier: inFolder,
        onCopied: (i, name, dir) => {
          copied.dir = dir;
          copied.names[i] = name;
        },
      });
    } catch (e) {
      if (copied.dir) inFolder = copied;
      throw e;
    }
    if (!r) return;
    inFolder = r;
    markSaved(saving);
    snackbar(wording === 'images' ? tp('msg_saved_folder', saving.length, saving.length) : t('msg_saved'));
  });

  const zipThen = async (then) => {
    if (gone) return;
    if (zipping) {
      snackbar(t('zip_busy'));
      return;
    }
    if (marking) return;
    const inside = current();
    const controller = new AbortController();
    zipController = controller;
    setZipping(true);
    const dialog = progressDialog({ title: t('zip_making'), onCancel: () => controller.abort() });
    let zip = null;
    try {
      zip = await zipFilesAsync(inside, zipName, {
        signal: controller.signal,
        onProgress: (p) => dialog.update(p.fraction, tp('progress_files', p.totalFiles, p.files, p.totalFiles)),
      });
    } catch (e) {
      if (!(e instanceof CancelledError)) snackbar(t('zip_failed'));
    } finally {
      dialog.close();
    }
    // Still the ZIP file's work until it is saved or shared: a change of the watermark waits.
    try {
      if (zip && !gone) {
        zips.push(zip);
        await then(zip, inside);
      }
    } finally {
      setZipping(false);
    }
  };
  const zipWith = (then) => () => track(zipThen(then));

  const zipShare = zipWith(async (zip) => {
    try {
      await share([zip]);
    } catch (e) {
      // Made too slowly for the browser to still count the tap: one more tap shares it.
      if (e.notAllowed) zipReady = snackbar(t('web_zip_ready'), { action: t('share'), onAction: () => doShare([zip]) });
      else snackbar(t('web_share_failed'));
    }
  });
  const zipDownload = zipWith((zip, inside) => run(async () => {
    await download(zip, { onRecent });
    markSaved(inside);
    snackbar(t('msg_saved_downloads', zip.name));
  }, 'zip_failed'));
  const zipSaveAs = zipWith((zip, inside) => run(async () => {
    if (await saveAs(zip, { onRecent })) {
      markSaved(inside);
      snackbar(t('msg_saved'));
    }
  }, 'zip_failed'));

  // The files, each as it shows now: a result shown again may show its PDFs with the mark at once,
  // and its rows say their size, open, share and save that version. The first screenful is made
  // at once, the others a batch at a time (Split into every page makes hundreds), so the screen
  // shows and answers meanwhile.
  const makeRow = (i) => {
    const row = fileRow(current()[i] ?? files[i], {
      single, own: ownButtons, shareable, printable, details, first: i === 0,
      onOpen: (from) => doOpen(row.file, from),
      onPrint: () => doPrint(row.file),
      onShare: () => doShare([row.file]),
      onSave: (anchor) => {
        if (marking || gone) return;
        if (!canSaveAs()) { saveDownloads([row.file], { one: true }); return; }
        menu(anchor, [
          { label: t('save_to_downloads'), icon: 'download', onClick: () => saveDownloads([row.file], { one: true }) },
          { label: t('save_as'), icon: 'save_as', onClick: () => saveOneAs(row.file) },
        ]);
      },
    });
    if (row.openButton) markBlocked.push(row.openButton);
    if (row.printButton) markBlocked.push(row.printButton);
    if (row.saveButton) busyButtons.push(row.saveButton);
    if (row.shareButton) zipBlocked.push(row.shareButton);
    if (ownButtons && savedNames.has(row.file)) row.setSaved(true);
    // The first file lies on its pages (.ui-stack: as many as a PDF has, two at most; always two
    // under several files) and carries the seal.
    if (i === 0) {
      row.el.classList.add('ui-stack');
      row.el.append(sealEl);
      row.onPages = (n) => {
        row.el.dataset.sheets = String(single ? (row.isPdf ? stackCount(n) : 0) : 2);
      };
      row.onPages(row.pages);
    }
    rows.push(row);
    return row;
  };
  for (let i = 0; i < Math.min(files.length, FIRST_ROWS); i++) list.append(makeRow(i).el);
  if (files.length > FIRST_ROWS) {
    (async () => {
      for (let i = FIRST_ROWS; i < files.length;) {
        await yieldToUI();
        if (destroyed || gone) return;
        const batch = document.createDocumentFragment();
        for (const end = Math.min(files.length, i + ROW_BATCH); i < end; i++) batch.append(makeRow(i).el);
        list.append(batch);
        refresh();
        countMore();
      }
    })();
  }

  // The text of a text file made (PDF to images or text), under it: "Text", Copy, its beginning.
  let textCard = null;
  if (typeof text === 'string') {
    textCard = resultTextCard(text);
    busyButtons.push(textCard.copyButton);
    content.append(textCard.el);
  }

  // The warning, right after the files: before the watermark's card under one file, and so before
  // everything that saves or shares. Its words go in once the result is ready (below).
  let warningText = null;
  if (warning) {
    // Its own live region, empty until then: a change in it is what a screen reader reads out.
    warningText = h('p', { class: 'ui-result-alert-text', 'aria-live': 'polite', 'aria-atomic': 'true' });
    const act = warning.action
      ? button({ label: warning.action, variant: 'text', cls: 'ui-result-alert-action', onClick: () => { if (!busy && !zipping && !marking && !gone) warning.onAction?.(); } })
      : null;
    if (act) busyButtons.push(act);
    list.after(sheet({ content: [icon('info_outline', { size: 24 }), warningText, act].filter(Boolean), cls: 'ui-result-alert' }));
  }

  // The notes: the tool's message and the password's, then each of `notes` a paragraph of its own.
  const note = [message, passwordRemoved ? tp('pdf_password_removed', files.length) : null].filter(Boolean).join(' ');
  const paragraphs = [note, ...[].concat(notes ?? [])].filter(Boolean);
  if (paragraphs.length) content.append(h('div', { class: 'ui-result-note' }, ...paragraphs.map((p) => h('p', {}, p))));

  // The main buttons: Open and Share side by side for one file, Share all for several.
  const actions = h('div', { class: 'ui-result-actions' });
  let pair = null;
  if (single) {
    const open = button({ label: t('open'), icon: 'open_in_new', variant: 'filled', onClick: () => doOpen(current()[0], open) });
    markBlocked.push(open);
    pair = h('div', { class: 'ui-result-pair' }, open);
    if (shareable) {
      const shareBtn = button({ label: t('share'), icon: 'share', variant: 'tonal', onClick: () => doShare(current()) });
      zipBlocked.push(shareBtn);
      pair.append(shareBtn);
    }
    actions.append(pair);
  } else if (shareable) {
    const all = button({ label: t('share_all'), icon: 'share', variant: 'filled', onClick: () => doShare(current()) });
    zipBlocked.push(all);
    actions.append(all);
  }

  // The ways to keep it: rows of one sheet, divided by hairlines from 56 px.
  const saveRow = (iconName, label, onClick) => {
    const row = listItem({ icon: iconName, title: label, action: true, onClick });
    row.button = row.querySelector('.ui-list-main');
    return row;
  };
  const saveRows = [];
  const keep = (row) => {
    busyButtons.push(row.button);
    saveRows.push(row);
  };
  keep(saveRow('download', t('save_to_downloads'), () => saveDownloads(current())));
  if (single) {
    if (canSaveAs()) keep(saveRow('save_as', t('save_as'), () => saveOneAs(current()[0])));
    // A row of its own (a third button beside Open and Share wouldn't fit longer languages): off
    // only while the watermark changes the PDF, as reading it doesn't disturb a save.
    if (printable && isPlainPdf(files[0])) {
      const printRow = saveRow('print', t('print'), () => doPrint(current()[0]));
      markBlocked.push(printRow.button);
      saveRows.push(printRow);
    }
  } else {
    if (canSaveToFolder()) keep(saveRow('save_as', t('save_all_to_folder'), saveAllToFolder));
    const zipRow = saveRow('folder_zip', t('zip_button'), () => {
      if (marking || gone) return;
      const items = [];
      if (shareable) items.push({ label: t('zip_share'), icon: 'share', onClick: zipShare });
      items.push({ label: t('web_zip_download'), icon: 'download', onClick: zipDownload });
      if (canSaveAs()) items.push({ label: t('zip_save'), icon: 'save_as', onClick: zipSaveAs });
      menu(zipRow.button, items);
    });
    zipRow.button.setAttribute('aria-haspopup', 'menu');
    zipRow.button.setAttribute('aria-expanded', 'false');
    keep(zipRow);
  }
  actions.append(sheet({ divided: true, content: saveRows, cls: 'ui-result-saves' }));
  content.append(actions);

  // Leaves as a section once everything is saved (and comes back if a change unsaves it).
  const notSaved = h('div', { class: 'ui-result-unsaved' }, h('p', { class: 'ui-result-unsaved-text' }, t('not_saved_note')));
  content.append(notSaved);

  if (onStartOver) {
    startOver = button({ label: t('start_over'), icon: 'restart_alt', variant: 'text', cls: 'ui-result-startover' });
    startOver.addEventListener('click', async () => {
      if (busy) return;
      if (!saved) {
        const ok = await alertDialog({ title: t('start_over_title'), message: t('not_saved_note'), confirm: t('start_over'), dismiss: t('cancel'), destructive: true });
        if (!ok) return;
      }
      onStartOver();
    });
    content.append(startOver);
  }

  root.append(screen);
  if (!document.getElementById('content')) main.id = 'content';
  // A screen reader starts at "Your PDF is ready".
  const focusHeading = () => headingEl.focus({ preventScroll: true });
  requestAnimationFrame(focusHeading);
  // Open and Share keep their one line: a long word shrinks rather than being cut (HalfWidthLabel).
  const stopFitting = pair ? fitLabels(pair) : () => {};

  // Pages are counted for the files on screen, two at a time, as their rows come.
  let counted = 0;
  let counting = 0;
  function countMore() {
    const work = async () => {
      counting++;
      try {
        while (counted < rows.length && screen.isConnected && !destroyed && !gone) {
          const r = rows[counted++];
          if (r.needsCount) r.setPages(await track(countPages(r.file)));
        }
      } finally {
        counting--;
      }
    };
    for (let k = counting; k < 2; k++) work();
  }
  setTimeout(countMore, 0);

  // ---- The Usugami watermark on the PDFs ----

  let job = null;
  let readyDone = false;
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });
  // Always after showResult has returned, so the screen calling it has the result screen by then.
  const finishReady = () => {
    if (readyDone || destroyed) return;
    readyDone = true;
    queueMicrotask(() => {
      if (destroyed) return;
      const shown = current();
      resolveReady(shown);
      onReady?.(shown);
    });
  };

  /**
   * Brings the PDFs to the mark the setting asks for (ResultMarker.follow): at once for the PDFs
   * just made (`first`, with "Adding the Usugami watermark…" while it takes a while), otherwise a
   * moment after the change (`wait`), so a quick run of changes rewrites them once. A change while
   * one is under way replaces it.
   */
  function follow({ first = false, wait = true } = {}) {
    if (destroyed || gone) return;
    job?.controller.abort();
    job = null;
    // Not while the PDFs, or a ZIP file of them, are being saved: once that is done.
    if (busy || zipping) {
      pendingFollow = true;
      return;
    }
    pendingFollow = false;
    const wanted = wantedMark();
    if (marker.isAt(wanted)) {
      // The rows show the versions showing (shown again, they may differ from the files made).
      const shown = current();
      rows.forEach((r, i) => { if (r.file !== shown[i]) r.update(shown[i]); });
      setMarking(false);
      finishReady();
      return;
    }
    const controller = new AbortController();
    const mine = { controller };
    job = mine;
    setMarking(true);
    const dialog = first && marker.marksAny(wanted)
      ? progressDialog({ title: t('mark_adding'), cancellable: !!onBack, onCancel: () => controller.abort() })
      : null;
    track((async () => {
      let outcome = null;
      try {
        if (wait) await settle(SETTLE_MS, controller.signal);
        outcome = await marker.bringTo(wanted, {
          signal: controller.signal,
          // One after another when there are several: "PDF 2 of 5" and its name.
          onFile: (i, n, name) => dialog?.update(n > 1 ? i / n : null, n > 1 ? t('batch_progress', i + 1, n) : undefined, n > 1 ? name : undefined),
        });
      } catch (e) {
        if (!(e instanceof CancelledError)) outcome = { changed: false, failed: true };
      } finally {
        if (dialog) await dialog.close();
      }
      if (job !== mine || destroyed) return;
      job = null;
      setMarking(false);
      if (controller.signal.aborted) {
        // Cancelled while the PDFs just made got the mark: they aren't the result, as in the app.
        if (first) onBack?.();
        return;
      }
      if (outcome?.changed) {
        const shown = current();
        rows.forEach((r, i) => r.update(shown[i]));
        if (!first) unsave();
      }
      if (outcome?.failed) snackbar(t('mark_failed'));
      if (dialog) focusHeading();
      finishReady();
    })());
  }

  let seenConnected = false;
  // Held weakly by the settings' listeners: a screen left without destroy() can still go.
  screen.onMarkSetting = card ? (setting) => {
    if (screen.isConnected) seenConnected = true;
    else if (seenConnected) {
      // Taken off the page without destroy(): it follows the setting no more.
      stopListening();
      return;
    }
    card.setSetting(setting);
    follow({ wait: true });
  } : null;
  const stopListening = card ? followSetting(new WeakRef(screen)) : () => {};

  refresh();
  if (card) follow({ first: true, wait: false });
  else finishReady();

  if (warningText) {
    // Read out once, as the result first shows: not again when the same result shows again.
    if (warned.has(key)) warningText.textContent = warning.text;
    else {
      // After the watermark's progress dialog, behind which nothing is heard, and a moment after
      // the sheet is in the page, so the screen reader knows the region before it changes.
      ready.then(() => setTimeout(() => {
        if (destroyed || gone || !screen.isConnected) return;
        if (key) warned.add(key);
        warningText.textContent = warning.text;
      }, ANNOUNCE_MS));
    }
  }

  screen.isSaved = () => saved;
  screen.destroy = () => {
    destroyed = true;
    job?.controller.abort();
    job = null;
    stopListening();
    stopFitting();
    screen.onMarkSetting = null;
    window.removeEventListener('beforeunload', guard);
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls.clear();
    screen.remove();
  };
  async function forget() {
    gone = true;
    forgotten++;
    job?.controller.abort();
    job = null;
    zipController?.abort();
    stopListening();
    screen.onMarkSetting = null;
    window.removeEventListener('beforeunload', guard);
    saved = true;
    zipReady?.dismiss();
    preview?.close();
    preview = null;
    refresh();
    await forgetPrinted();
    // A save already started lists its file before its entries are taken off.
    while (pending.size) await Promise.allSettled([...pending]);
    for (const url of [...objectUrls, ...downloadUrls]) URL.revokeObjectURL(url);
    objectUrls.clear();
    downloadUrls.clear();
    inFolder = null;
    savedNames.clear();
    textCard?.el.remove();
    textCard = null;
    text = null;
    // Whoever still holds one of the files holds no bytes of it.
    for (const file of [...files, ...marker.forget(), ...zips]) file.bytes = new Uint8Array(0);
    zips.length = 0;
    if (listed.size) {
      const { removeRecent } = await import('./recent.js');
      for (const id of [...listed]) if (await removeRecent(id)) listed.delete(id);
      if (listed.size) throw new Error('A file of this result is still on Recent files');
    }
  }

  liveProperty(screen, 'files', current);
  // Again after a failure, to try what was left.
  screen.forget = () => {
    forgetting ??= forget().catch((e) => {
      forgetting = null;
      throw e;
    });
    return forgetting;
  };
  screen.ready = ready;
  screen.markCard = card;
  return screen;
}

/** What the result screen says under a file by itself: how much smaller it got, or that its original was kept. */
function defaultExtra(file) {
  const pct = savedPercent(file.originalSize, file.bytes.length);
  if (pct != null) return t('compressed_from', formatSize(file.originalSize), pct);
  if (file.keptOriginal && (file.targetKB == null || file.bytes.length >= file.targetKB * 1000)) return t('original_kept');
  return null;
}

/**
 * The line under a PDF Black and white left partly in colour (FileDetails, in the error colour):
 * how many pages, and which, as typed ("2,5-7"), cut after eight of those with "…". Null for any
 * other file.
 */
function grayLine(file) {
  const pages = file.gray?.colorPages ?? [];
  if (!pages.length) return null;
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(j === i ? `${sorted[i] + 1}` : `${sorted[i] + 1}-${sorted[j] + 1}`);
    i = j + 1;
  }
  const text = parts.length > 8 ? parts.slice(0, 8).join(',') + '…' : parts.join(',');
  return tp('gray_color_left', pages.length, pages.length, text);
}

/** The headline's key for `files` (ResultScreen.kt's resultHeading): what they are is what the first is. */
function resultHeading(files, single) {
  const type = (files[0]?.type || PDF).toLowerCase();
  if (type.startsWith('image/')) return single ? 'result_heading_image_one' : 'result_heading_image_many';
  if (type.startsWith('text/')) return single ? 'result_heading_text_one' : 'web_result_heading_text_many';
  return single ? 'result_heading_one' : 'result_heading_many';
}

/**
 * What of `text` the Text card shows (ExportText.preview, as engine/from-pdf/export.js's
 * textPreview): all of it when it has at most TEXT_PREVIEW_CHARS characters, else its first ones cut
 * back to the last line break in them, never between the two halves of a character; without the
 * line breaks that end it. `whole`: whether that is all of the text.
 * @param {string} text
 * @returns {{ text: string, whole: boolean }}
 */
export function resultTextPreview(text) {
  let shown = text;
  if (text.length > TEXT_PREVIEW_CHARS) {
    const lineBreak = text.lastIndexOf('\n', TEXT_PREVIEW_CHARS);
    if (lineBreak > 0) shown = text.slice(0, lineBreak);
    else {
      const code = text.charCodeAt(TEXT_PREVIEW_CHARS - 1);
      shown = text.slice(0, code >= 0xd800 && code <= 0xdbff ? TEXT_PREVIEW_CHARS - 1 : TEXT_PREVIEW_CHARS);
    }
  }
  return { text: shown.replace(/\n+$/, ''), whole: text.length <= TEXT_PREVIEW_CHARS };
}

/**
 * The card under a text file (FromPdfResult.kt's ResultTextCard): "Text" with Copy, which puts all
 * of `text` on the clipboard; the text's first 12 lines, each paragraph set as its writing goes,
 * opened up with Show more (on the ui spring) and closed with Show less; "This is the beginning…"
 * where the file has more than the card. Not selectable: Copy copies it all.
 * Returns { el, copyButton }.
 */
function resultTextCard(text) {
  const preview = resultTextPreview(text);
  const copyButton = button({ label: t('copy'), icon: 'content_copy', variant: 'text', ariaLabel: t('copy_text'), cls: 'ui-result-text-copy' });
  copyButton.addEventListener('click', async () => {
    if (text.length > TEXT_COPY_MAX_CHARS) {
      snackbar(t('msg_text_too_long'));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      snackbar(t('msg_text_copied'));
    } catch {
      // No clipboard here, or the browser turned it down.
      snackbar(t('msg_copy_failed'));
    }
  });
  const titleEl = h('h3', { class: 'ui-result-text-title' }, t('web_result_text_title'));
  const body = h('p', { class: 'ui-result-text-body' }, preview.text);
  const more = h('p', { class: 'ui-result-text-more' }, t('result_text_more'));
  const toggle = button({ label: t('show_more'), variant: 'text', cls: 'ui-result-text-toggle' });
  toggle.setAttribute('aria-expanded', 'false');
  const space = h('div', { class: 'ui-result-text-space', 'aria-hidden': 'true' });
  const el = sheet({ content: [h('div', { class: 'ui-result-text-head' }, titleEl, copyButton), body, more, toggle, space], cls: 'ui-result-text-card' });
  let expanded = false;
  // Whether the first lines leave some of the text out, as its layout tells while they show alone.
  let cut = false;
  const show = () => {
    body.classList.toggle('is-clamped', !expanded);
    more.hidden = preview.whole || !(expanded || !cut);
    toggle.hidden = !(expanded || cut);
    space.hidden = !toggle.hidden;
    toggle.setLabel?.(t(expanded ? 'show_less' : 'show_more'));
    toggle.setAttribute('aria-expanded', String(expanded));
  };
  const measure = () => {
    if (expanded || !body.isConnected) return;
    const now = body.scrollHeight > body.clientHeight + 1;
    if (now !== cut) {
      cut = now;
      show();
    }
  };
  toggle.addEventListener('click', () => {
    const from = body.getBoundingClientRect().height;
    expanded = !expanded;
    show();
    // Opens and closes on the ui spring: from the height it had to the one it has now.
    const to = body.getBoundingClientRect().height;
    const css = getComputedStyle(document.documentElement);
    const duration = reducedMotion() ? 0 : parseFloat(css.getPropertyValue('--u-dur-ui')) || 0;
    if (!duration || Math.abs(to - from) < 0.5 || typeof body.animate !== 'function') return;
    const frames = [{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }];
    try {
      body.animate(frames, { duration, easing: css.getPropertyValue('--u-spring').trim() || 'ease' });
    } catch {
      // A browser without linear() curves.
      body.animate(frames, { duration, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
    }
  });
  show();
  // Measured once it is laid out, and again as its width changes.
  requestAnimationFrame(measure);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => measure()).observe(body);
  return { el, copyButton };
}

/** The icon a file of this type shows beside its name (OutputType.icon): a PDF, an image, a text file. */
function typeIcon(type) {
  const t0 = (type || PDF).toLowerCase();
  if (t0 === PDF) return 'picture_as_pdf';
  if (t0.startsWith('image/')) return 'image';
  if (t0.startsWith('text/')) return 'text_snippet';
  if (t0 === ZIP) return 'folder_zip';
  return 'description';
}

/**
 * One file of the result on the top sheet: its type's icon, name, pages and size, and for several
 * its own buttons (`own`: Open, Share, Save and Print under it; otherwise Open and Print at its end).
 * The first (`first`) keeps its details clear of the seal. row.update(file) shows another version
 * of it (the watermark put on or taken off); row.setPages(n) once its pages are counted.
 */
function fileRow(file, { single, own, shareable, printable, details, first, onOpen, onPrint, onShare, onSave }) {
  const pdf = isPdf(file);
  const plain = isPlainPdf(file);
  // A PDF's own Print, where the browser prints.
  const withPrint = printable && plain && !single;
  const sizeLine = h('span', { class: 'ui-result-details' });
  const extraEl = h('span', { class: 'ui-result-extra' });
  const warningEl = h('span', { class: 'ui-result-warning' });
  const limitEl = file.targetKB ? h('span', { class: 'ui-result-limit', 'aria-live': 'polite' }) : null;
  const savedMark = own ? h('span', { class: 'ui-result-saved' }, icon('check', { size: 16 }), h('span', {}, t('msg_saved'))) : null;
  if (savedMark) savedMark.hidden = true;
  // With Open and Print at the end of a row, the seal lies above them rather than over the details.
  const sealClass = first ? (withPrint && !own ? ' is-sealed is-clear' : ' is-sealed') : '';
  const text = h('div', { class: 'ui-result-text' + sealClass }, h('span', { class: 'ui-result-name', dir: userDir() }, file.name), sizeLine, savedMark);
  const lead = h('span', { class: 'ui-result-icon', 'aria-hidden': 'true' }, icon(typeIcon(file.type), { size: 24 }));
  const top = h('div', { class: 'ui-result-row-top' }, lead, text);
  const sheetEl = h('div', { class: 'ui-result-sheet' }, top);
  const look = single ? 'one' : own ? 'own' : 'glyph';
  const li = h('li', { class: `ui-result-file ui-result-file--${look}` }, sheetEl);
  const row = { el: li, file, isPdf: pdf, needsCount: plain && typeof file.pageCount !== 'number' };
  let pages = pdf && typeof file.pageCount === 'number' ? file.pageCount : null;
  row.pages = pages;
  const render = () => {
    const size = row.file.bytes.length;
    sizeLine.textContent = pages != null ? t('result_details', tp('page_count', pages, pages), formatSize(size)) : formatSize(size);
    const extra = details ? details(row.file) : defaultExtra(row.file);
    // In the row only while there is something to say.
    if (!extra) {
      extraEl.remove();
    } else {
      extraEl.textContent = extra;
      extraEl.classList.toggle('is-plain', !!row.file.keptOriginal && !details);
      if (extraEl.parentNode !== text) sizeLine.after(extraEl);
    }
    // Use the actual bytes on this row each time the Usugami mark goes on or comes off.
    if (limitEl) {
      const { targetKB, keptOriginal, marked } = row.file;
      const fits = size < targetKB * 1000;
      const key = fits ? (keptOriginal ? 'size_original' : 'size_under') : (marked ? 'size_marked_over' : 'size_missed');
      limitEl.textContent = t(key, t('size_mb', String(targetKB / 1000)));
      limitEl.classList.toggle('ui-result-warning', !fits);
      limitEl.classList.toggle('ui-result-details', fits);
      if (limitEl.parentNode !== text) (extraEl.parentNode === text ? extraEl : sizeLine).after(limitEl);
    }
    // The pages Black and white left partly in colour, after the size and that line, before "Saved".
    const warning = grayLine(row.file);
    if (!warning) {
      warningEl.remove();
    } else {
      warningEl.textContent = warning;
      if (warningEl.parentNode !== text) (limitEl ?? (extraEl.parentNode === text ? extraEl : sizeLine)).after(warningEl);
    }
  };
  render();
  row.setPages = (n) => {
    pages = n;
    row.pages = n;
    render();
    row.onPages?.(n);
  };
  row.setSaved = (b) => { if (savedMark) savedMark.hidden = !b; };
  row.update = (next) => {
    row.file = next;
    render();
  };
  if (own) {
    // Under the details and across the sheet, so a long name, a long translation or a large font
    // wraps the buttons onto another line instead of squeezing the name. Each names its file.
    row.openButton = button({ label: t('open'), icon: 'open_in_new', variant: 'text', ariaLabel: t('open_file', file.name), onClick: () => onOpen(row.openButton) });
    const buttons = h('div', { class: 'ui-result-row-buttons' }, row.openButton);
    if (shareable) {
      row.shareButton = button({ label: t('share'), icon: 'share', variant: 'text', ariaLabel: t('share_file', file.name), onClick: onShare });
      buttons.append(row.shareButton);
    }
    row.saveButton = button({ label: t('save'), icon: 'download', variant: 'text', ariaLabel: t('save_file', file.name) });
    row.saveButton.addEventListener('click', () => onSave(row.saveButton));
    buttons.append(row.saveButton);
    if (withPrint) {
      row.printButton = button({ label: t('print'), icon: 'print', variant: 'text', ariaLabel: t('print_file', file.name), onClick: onPrint });
      buttons.append(row.printButton);
    }
    sheetEl.append(buttons);
  } else if (!single) {
    // At the end of the row, the seal lying above it.
    row.openButton = iconButton({ icon: 'open_in_new', label: t('open_file', file.name), onClick: () => onOpen(row.openButton) });
    top.append(row.openButton);
    if (withPrint) {
      row.printButton = iconButton({ icon: 'print', label: t('print_file', file.name), onClick: onPrint });
      top.append(row.printButton);
    }
  }
  return row;
}

/**
 * Keeps the labels of the buttons in `pair` on one line, each shrinking (in 0.5 px steps, to 11 px)
 * until it fits, rather than being cut, as the app's HalfWidthLabel; past that it ends in "…".
 * Fitted again as the pair changes width. Returns a function that stops it.
 */
function fitLabels(pair) {
  const labels = [...pair.querySelectorAll('.ui-btn-label')];
  const fit = () => {
    if (!pair.isConnected) return;
    for (const label of labels) {
      label.style.fontSize = '';
      let size = parseFloat(getComputedStyle(label).fontSize) || 14;
      let guard = 40;
      while (label.scrollWidth > label.clientWidth + 0.5 && size > LABEL_MIN_PX && guard-- > 0) {
        size = Math.max(LABEL_MIN_PX, size - 0.5);
        label.style.fontSize = size + 'px';
      }
    }
  };
  if (typeof ResizeObserver !== 'function') {
    requestAnimationFrame(fit);
    return () => {};
  }
  let width = -1;
  const observer = new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    // Taken off the page without destroy(): it fits nothing more.
    if (!pair.isConnected && width >= 0) {
      observer.disconnect();
      return;
    }
    if (w === width) return;
    width = w;
    requestAnimationFrame(fit);
  });
  observer.observe(pair);
  return () => observer.disconnect();
}
