// Files shared to the installed app (Web Share Target, received by sw.js) or opened with it
// (manifest file_handlers, window.launchQueue), routed as the Android app routes files shared to
// it (MainActivity, MainViewModel.share, SharedFiles.kt): images open Images to PDF; Word,
// PowerPoint, Excel and EPUB files Documents to PDF; PDFs Choose a tool. Files of several kinds:
// the kind most of them are (PDFs first on a tie), naming the files left out and those that
// can't be opened. A file opened with the installed app opens in the reader, as the app's Open
// with does. And the launcher shortcuts (the manifest's shortcuts, the app's AppShortcuts.kt and
// ShortcutRules.kt): Scan, Images, Merge and Compress.
import { t, tp } from './i18n.js';
import { listOfNames } from './names.js';
import { navigate, currentRoute, currentHandle, onRouteChange } from './router.js';

/** The kinds in the order they win a tie (SharedKind's order). */
export const SHARED_KINDS = ['pdf', 'image', 'docx', 'pptx', 'epub', 'xlsx'];

/** Where files of each kind open. */
export const SHARE_TARGETS = {
  pdf: '/choose',
  image: '/tool/images',
  docx: '/tool/documents',
  pptx: '/tool/documents',
  epub: '/tool/documents',
  xlsx: '/tool/documents',
};

// The old binary formats are taken too: the converter then says how to make them into ones it reads.
const WORD_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  'application/vnd.ms-word.document.macroenabled.12',
  'application/vnd.ms-word.template.macroenabled.12',
  'application/msword',
]);
const POWERPOINT_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  'application/vnd.openxmlformats-officedocument.presentationml.template',
  'application/vnd.ms-powerpoint.presentation.macroenabled.12',
  'application/vnd.ms-powerpoint.slideshow.macroenabled.12',
  'application/vnd.ms-powerpoint',
]);
const EXCEL_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template',
  'application/vnd.ms-excel.sheet.macroenabled.12',
  'application/vnd.ms-excel.template.macroenabled.12',
  'application/vnd.ms-excel',
]);

function kindOfType(type) {
  if (!type) return null;
  const tt = String(type).split(';')[0].trim().toLowerCase();
  if (tt === 'application/pdf' || tt === 'application/x-pdf') return 'pdf';
  if (tt.startsWith('image/')) return 'image';
  if (WORD_TYPES.has(tt)) return 'docx';
  if (POWERPOINT_TYPES.has(tt)) return 'pptx';
  if (tt === 'application/epub+zip') return 'epub';
  if (EXCEL_TYPES.has(tt)) return 'xlsx';
  return null;
}

function kindOfName(name) {
  if (!name) return null;
  const dot = name.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = name.slice(dot + 1).trim().toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (['jpg', 'jpeg', 'jpe', 'png', 'webp', 'gif', 'heic', 'heif', 'bmp', 'avif'].includes(ext)) return 'image';
  if (['docx', 'docm', 'dotx', 'dotm', 'doc'].includes(ext)) return 'docx';
  if (['pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'ppt', 'pps'].includes(ext)) return 'pptx';
  if (ext === 'epub') return 'epub';
  if (['xlsx', 'xlsm', 'xltx', 'xltm', 'xls'].includes(ext)) return 'xlsx';
  return null;
}

/**
 * What a shared file is, from its `type` (such as 'application/pdf'), else its `name`'s
 * extension, else `sharedAs`, the type the whole share was sent as (SharedFiles.kindOf).
 * Types that say nothing about the file ('application/octet-stream', '*\/*') are passed over.
 * @returns {'pdf'|'image'|'docx'|'pptx'|'xlsx'|'epub'|'other'}
 */
export function kindOfShared(type, name, sharedAs) {
  return kindOfType(type) ?? kindOfName(name) ?? kindOfType(sharedAs) ?? 'other';
}

/**
 * The kind a share of files of `kinds` is taken as: the kind most of them are; on a tie PDFs
 * before images, before Word, PowerPoint, EPUB and Excel files (SharedFiles.chosen). Null when
 * none is of a kind Usugami takes.
 * @param {string[]} kinds
 * @returns {string|null}
 */
export function chosenKind(kinds) {
  const counts = new Map();
  for (const k of kinds) if (SHARED_KINDS.includes(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
  let best = null;
  for (const k of SHARED_KINDS) {
    if (counts.has(k) && (best === null || counts.get(k) > counts.get(best))) best = k;
  }
  return best;
}

/**
 * Sorts the files of a share: which kind is taken, the files taken, the names of those Usugami
 * can't open and of those of another kind it left out, and where the taken files open.
 * @template T
 * @param {T[]} items
 * @param {string[]} kinds   each item's kind (kindOfShared or files.js fileKind)
 * @param {(item: T) => string} nameOf
 * @returns {{ kind: string|null, taken: T[], unsupported: string[], otherKind: string[], target: string|null }}
 */
export function sortShared(items, kinds, nameOf) {
  const kind = chosenKind(kinds);
  const taken = [];
  const unsupported = [];
  const otherKind = [];
  items.forEach((item, i) => {
    if (!SHARED_KINDS.includes(kinds[i])) unsupported.push(nameOf(item));
    else if (kinds[i] === kind) taken.push(item);
    else otherKind.push(nameOf(item));
  });
  return { kind, taken, unsupported, otherKind, target: kind ? SHARE_TARGETS[kind] : null };
}

/** A name for a shared file that came without one, to say which it is (MainViewModel.fallbackName). */
export function fallbackName(kind) {
  return { pdf: 'Document.pdf', docx: 'Document.docx', pptx: 'Presentation.pptx', epub: 'Book.epub', xlsx: 'Spreadsheet.xlsx' }[kind] ?? 'File';
}

// ---- Receiving ----

/** The PDFs shared, waiting on Choose a tool. */
let sharedPdfs = [];
/**
 * Files shared that wait until the user leaves the screen showing ({ item, kind }[]): a tool with
 * unsaved work they chose to keep (more shares then join them without asking again, as the app's
 * stayOnPdf), or the first launch's language choice. Null when none wait.
 */
let waiting = null;
/** A file opened with the installed app that waits for the language choice (FileItem), else null. */
let waitingOpened = null;
/** A launcher shortcut used at the first launch, which waits for the language choice (its id), else null. */
let waitingShortcut = null;
/**
 * Files shared while the question about unsaved work is open, or while a job of the screen showing
 * is under way ({ item, kind }[]), else null: they join the files it is about.
 */
let asked = null;
/** Set while a launcher shortcut's question about unsaved work is open. */
let shortcutAsking = false;
let unwatchRoute = null;

/** The PDFs on Choose a tool (FileItems), in the order they came. */
export function getSharedPdfs() {
  return sharedPdfs.slice();
}

/** Replaces the PDFs on Choose a tool (after one is removed, say, or the reader's Tools). */
export function setSharedPdfs(items) {
  sharedPdfs = items.slice();
}

/** Forgets the PDFs shared: the user left Choose a tool. */
export function clearSharedPdfs() {
  sharedPdfs = [];
}

async function kit() {
  const [ui, files] = await Promise.all([import('./ui.js'), import('./files.js')]);
  return { ui, files };
}

function say(ui, message) {
  try {
    ui.snackbar(message);
  } catch {
    // No snackbar: nothing more to say.
  }
}

/** The kinds the reader opens (OpenedFiles.READABLE): a PDF as it is, the others made into one. */
export const READABLE_KINDS = ['pdf', 'docx', 'pptx', 'epub', 'xlsx'];

/** The reader's address. */
const READER = '/tool/reader';

/**
 * Whether files of `kinds` opened with the installed app open in the reader: one file of a kind it
 * opens, as the app's Open with hands it one. Several files, or an image (which the app is never
 * offered to open, only to share), are taken as a share.
 * @param {string[]} kinds
 */
export function opensInReader(kinds) {
  return kinds.length === 1 && READABLE_KINDS.includes(kinds[0]);
}

/**
 * Whether a job of the screen showing is under way (its progress dialog shows): files shared or
 * opened then wait for it to end, as the app's do while a PDF is being made.
 */
function jobUnderWay() {
  return !!document.querySelector('dialog.ui-dialog--progress[open]:not(.is-closing)');
}

/** Resolves once no job's progress shows any more. */
function jobOver() {
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (jobUnderWay()) return;
      clearInterval(timer);
      resolve();
    }, 250);
  });
}

/**
 * Whether the result showing holds only files that aren't PDFs (images, a text file, their ZIP
 * file): the questions then speak of "what you just made" (the app's notPdf).
 */
function resultNotPdf() {
  const icons = Array.from(document.querySelectorAll('#app .ui-result .ui-result-icon [data-icon]'), (e) => e.dataset.icon);
  return icons.length > 0 && !icons.includes('picture_as_pdf');
}

/**
 * The question asked before files shared (`kind`), or a file opened (`opened`), take the place of
 * the screen showing with unsaved work, in the app's words: over changes to a tool's PDF, over a
 * PDF made, or over other files made.
 */
function discardWords(kind, opened) {
  const atResult = currentRoute()?.step === 'result';
  const notPdf = atResult && resultNotPdf();
  const pick = (changes, pdf, files) => (!atResult ? changes : notPdf ? files : pdf);
  const title = pick('tool_discard_title', 'pdf_discard_title', 'files_discard_title');
  let message;
  if (opened) message = pick('reader_open_discard_changes', 'reader_open_discard_body', 'reader_open_discard_files');
  else if (kind === 'image') message = pick('pdf_discard_shared_changes', 'pdf_discard_shared_body', 'files_discard_shared_body');
  else message = pick('share_discard_changes', 'share_discard_body', 'share_discard_body_files');
  return { title: t(title), message: t(message) };
}

/**
 * Opens files shared to or opened with the app, as the Android app does. `files` are File
 * objects or FileItems; `unreadable` counts files that couldn't be read at all. `opened`: the
 * installed app was asked to open them (launchQueue): one PDF, Word, PowerPoint, Excel or EPUB file
 * then opens in the reader, as the app's Open with does.
 * @param {(File|{name:string,type:string,size:number,lastModified:number,bytes:Uint8Array})[]} files
 * @param {{ unreadable?: number, opened?: boolean }} [options]
 */
export async function receiveFiles(files, { unreadable = 0, opened = false } = {}) {
  const { ui, files: fileKit } = await kit();
  let items = [];
  let failed = unreadable;
  const list = Array.from(files ?? []);
  const raw = list.filter((f) => !(f && f.bytes instanceof Uint8Array));
  items = list.filter((f) => f && f.bytes instanceof Uint8Array);
  for (const file of raw) {
    try {
      items.push(...await fileKit.toFileItems([file]));
    } catch {
      failed++;
    }
  }
  const kinds = items.map((item) => {
    let kind = 'other';
    try {
      kind = fileKit.fileKind(item);
    } catch {
      kind = 'other';
    }
    // The old .doc, .ppt and .xls go to their converter, which says how to make them readable.
    return SHARED_KINDS.includes(kind) ? kind : kindOfShared(item.type, item.name);
  });
  items.forEach((item, i) => {
    if (!item.name) item.name = fallbackName(kinds[i]);
  });
  if (opened && failed === 0 && opensInReader(kinds)) {
    // Another file, not more for those shared: the shares waiting go (MainViewModel.open).
    waiting = null;
    await open('opened', READER, items, ui);
    return;
  }
  // (Shares that come while a file opened waits for the language choice wait with it.)
  const joining = waiting ?? asked ?? (waitingOpened ? (waiting = []) : null);
  if (joining) {
    // Files wait already (the user kept the tool's work, is being asked about it, a job is under
    // way, or the language is chosen first): these join them, with no question, and all are
    // sorted together.
    const sorted = sortShared(items, kinds, (item) => item.name);
    if (sorted.unsupported.length) say(ui, tp('share_unsupported', sorted.unsupported.length, sorted.unsupported.length, listOfNames(sorted.unsupported)));
    if (failed > 0) say(ui, tp('msg_share_unreadable', failed, failed));
    items.forEach((item, i) => {
      if (SHARED_KINDS.includes(kinds[i])) joining.push({ item, kind: kinds[i] });
    });
    return;
  }
  const sorted = sortShared(items, kinds, (item) => item.name);
  if (sorted.unsupported.length) say(ui, tp('share_unsupported', sorted.unsupported.length, sorted.unsupported.length, listOfNames(sorted.unsupported)));
  if (sorted.otherKind.length) say(ui, tp('share_other_kind', sorted.otherKind.length, sorted.otherKind.length, listOfNames(sorted.otherKind)));
  if (failed > 0) say(ui, tp('msg_share_unreadable', failed, failed));
  if (!sorted.target) return;
  await open(sorted.kind, sorted.target, sorted.taken, ui);
}

/** Sorts files that waited ({ item, kind }[]) as one share, naming those of other kinds left out. */
function sortWaited(entries, ui) {
  const sorted = sortShared(entries.map((x) => x.item), entries.map((x) => x.kind), (item) => item.name);
  if (sorted.otherKind.length) say(ui, tp('share_other_kind', sorted.otherKind.length, sorted.otherKind.length, listOfNames(sorted.otherKind)));
  return sorted;
}

/**
 * Opens what waits once the screen showing is left: a file opened (in the reader), else the files
 * shared (the kind most of them are, the others named, as the app sorts its shared files once it
 * can open them), and a shortcut used at the first launch.
 */
function watchRoute(ui) {
  unwatchRoute ??= onRouteChange(() => {
    const w = waiting;
    const o = waitingOpened;
    const s = waitingShortcut;
    waiting = null;
    waitingOpened = null;
    waitingShortcut = null;
    unwatchRoute?.();
    unwatchRoute = null;
    setTimeout(async () => {
      if (o) {
        // The file opened goes first; the files shared wait for the reader to be left.
        await open('opened', READER, [o], ui);
        if (w?.length) wait(w, ui);
        return;
      }
      if (w?.length) {
        const sorted = sortWaited(w, ui);
        if (sorted.target) await open(sorted.kind, sorted.target, sorted.taken, ui);
        return;
      }
      if (s) runShortcut(s);
    }, 0);
  });
}

/** Keeps files ({ item, kind }[]) until the screen showing is left, then opens what waits. */
function wait(entries, ui) {
  waiting = entries.slice();
  watchRoute(ui);
}

/**
 * The addresses showing the screen files shared for `target` open in: Scan document and Images to
 * PDF are one screen (tools/images/index.js), so images shared during a scan join the editor's
 * pages there.
 */
const SAME_SCREEN = {
  '/tool/images': ['/tool/images', '/tool/scan'],
};

/**
 * Keeps `entries` in `asked` (files shared meanwhile join them) until `promise` settles, and gives
 * its value.
 */
async function holding(entries, promise) {
  asked = entries;
  try {
    return await promise;
  } finally {
    asked = null;
  }
}

/**
 * Opens `target` with the files, in place of the screen showing (as the app's openForShare: Back
 * then leads Home, not to it): once a job under way has ended (saying so), and asking first when
 * that screen has unsaved work. `kind` 'opened': a file opened with the app, for the reader (the
 * reader showing gives way to it: it is another file, not more for the one showing).
 */
async function open(kind, target, files, ui) {
  const opened = kind === 'opened';
  const route = currentRoute();
  const handle = currentHandle();
  // The first launch asks for the language first: the files wait for the choice.
  if (route?.name === 'language') {
    if (opened) {
      waitingOpened = files[0];
      watchRoute(ui);
    } else wait(files.map((item) => ({ item, kind })), ui);
    return;
  }
  const here = !opened && !!route && (SAME_SCREEN[target] ?? [target]).includes(route.path);
  // The tool showing takes more files itself (Images to PDF adds shared images to its list).
  if (here && typeof handle?.receiveFiles === 'function') {
    await handle.receiveFiles(files);
    return;
  }
  // Files shared meanwhile join these. A file opened leaves them to wait for the reader to be left.
  const all = opened ? [] : files.map((item) => ({ item, kind }));
  /** After waiting: these files, with those shared meanwhile; false when nothing is left to open. */
  const regroup = () => {
    if (opened || all.length <= files.length) return true;
    const sorted = sortWaited(all, ui);
    if (!sorted.target) return false;
    ({ kind, target } = sorted);
    files = sorted.taken;
    return true;
  };
  if (jobUnderWay()) {
    // A PDF is being made: the files open once it is done (said once).
    say(ui, t(opened ? 'reader_open_waits' : 'share_waits'));
    await holding(all, jobOver());
    if (!regroup()) return;
    await open(kind, target, files, ui);
    if (opened && all.length) wait(all, ui);
    return;
  }
  let unsaved = false;
  try {
    unsaved = !!handle?.hasUnsavedWork?.();
  } catch {
    unsaved = false;
  }
  if (unsaved) {
    const { title, message } = discardWords(kind, opened);
    // Files shared while it is asked join these (the app asks once).
    const discard = await holding(all, ui.alertDialog({ title, message, confirm: t('discard'), dismiss: t('keep'), destructive: true }));
    if (!discard) {
      // The files wait until the user leaves this screen.
      if (opened) {
        waitingOpened = files[0];
        watchRoute(ui);
        if (all.length) waiting = [...(waiting ?? []), ...all];
      } else wait(all, ui);
      return;
    }
    if (!regroup()) return;
  }
  if (opened) {
    await navigate(READER, { files, force: true, replaceScreen: true });
    // Files shared while it was asked about wait for the reader to be left.
    if (all.length) wait(all, ui);
  } else if (kind === 'pdf') {
    // PDFs shared while Choose a tool shows join those listed there (the app's addShared).
    sharedPdfs = route?.path === '/choose' ? [...sharedPdfs, ...files] : files.slice();
    navigate('/choose', { force: true, replaceScreen: true });
  } else {
    navigate(target, { files, force: true, replaceScreen: true });
  }
}

// ---- Launcher shortcuts ----

/**
 * The shortcuts a long press on the installed app's icon shows (the manifest's shortcuts, as the
 * app's AppShortcuts.kt: Scan, Images, Merge, Compress, in that order), each the address of the
 * screen it opens. A shortcut opens the app at ./?shortcut=<id>, or, with the app open already,
 * hands that address to the launch queue.
 */
export const SHORTCUTS = {
  scan: '/tool/scan',
  images: '/tool/images',
  merge: '/tool/merge',
  compress: '/tool/compress',
};

/**
 * What a shortcut to `target` does where `scene` says the app is (ShortcutRules.step): 'open' its
 * screen, 'ask' first over unsaved work, 'add-photo' to the images in the editor, 'stay' (only
 * come to the front), or 'busy' (say that a job is under way).
 * @param {'scan'|'images'|'merge'|'compress'} target
 * @param {{ place: 'home'|'choose-tool'|'editor'|'tool', working: boolean, waiting: boolean, unsaved: boolean, editorIdle: boolean }} scene
 *   place: Home (also Recent files, Settings and About), Choose a tool, Scan document or Images to
 *   PDF, or another tool (the reader among them); working: a job is under way; waiting: files wait,
 *   or a question already shows; unsaved: a tool's work would be lost; editorIdle: the editor's
 *   plain list shows (no inner screen of it)
 * @returns {'open'|'ask'|'add-photo'|'stay'|'busy'}
 */
export function shortcutStep(target, scene) {
  // Not remembered: it would ask "Discard?" minutes later, when the job ends.
  if (scene.working) return 'busy';
  if (scene.waiting) return 'stay';
  if (scene.place === 'tool') return scene.unsaved ? 'ask' : 'open';
  if (scene.place === 'editor') {
    if (target === 'images') return 'stay';
    if (target === 'scan') return scene.editorIdle ? 'add-photo' : 'stay';
    // The tool opens over the editor, whose images wait for Back, as PDFs shared do.
    return 'open';
  }
  return 'open';
}

/** Where the app is for a shortcut used now (UsugamiApp's shortcutScene). */
function shortcutScene() {
  const route = currentRoute();
  const handle = currentHandle();
  const tool = route?.name === 'tool' ? route.id : null;
  const place = tool === 'images' || tool === 'scan' ? 'editor' : tool ? 'tool' : route?.name === 'choose' ? 'choose-tool' : 'home';
  let unsaved = false;
  try {
    unsaved = !!handle?.hasUnsavedWork?.();
  } catch {
    unsaved = false;
  }
  return {
    place,
    working: jobUnderWay(),
    // Files waiting, or a question (any dialog) showing: those come first.
    waiting: !!(waiting?.length || waitingOpened || asked || shortcutAsking || document.querySelector('dialog[open]:not(.is-closing)')),
    unsaved,
    editorIdle: place === 'editor' && route.step == null,
  };
}

/**
 * The question a shortcut asks over unsaved work: the screen's own (handle.discardQuestion(), the
 * editor's "Discard these images?"), else the app's words over changes, a PDF made or other files made.
 */
function shortcutQuestion() {
  try {
    const own = currentHandle()?.discardQuestion?.();
    if (own && typeof own === 'object' && own.title) return { title: own.title, message: own.message, confirm: own.confirm ?? t('discard'), dismiss: own.dismiss ?? t('keep'), destructive: true };
  } catch {
    // The usual words, then.
  }
  const atResult = currentRoute()?.step === 'result';
  const notPdf = atResult && resultNotPdf();
  return {
    title: t(!atResult ? 'tool_discard_title' : notPdf ? 'files_discard_title' : 'pdf_discard_title'),
    message: t(!atResult ? 'shortcut_discard_changes' : notPdf ? 'shortcut_discard_files' : 'shortcut_discard_body'),
    confirm: t('discard'),
    dismiss: t('keep'),
    destructive: true,
  };
}

/**
 * Acts on the launcher shortcut `id` ('scan', 'images', 'merge' or 'compress'; anything else is
 * none): opens its screen in place of the one showing, as its Home row would (Back then leads
 * Home), asking first over unsaved work. At the first launch it waits for the language choice.
 * The web can't open the camera without a tap: where the app would add a photo to the editor's
 * images, the app only comes to the front. And the editor's images aren't kept once it is left, so
 * Merge and Compress ask first over them, as over a tool's work.
 * @param {string} id
 */
export async function runShortcut(id) {
  if (!Object.prototype.hasOwnProperty.call(SHORTCUTS, id)) return;
  const { ui } = await kit();
  if (currentRoute()?.name === 'language') {
    waitingShortcut = id;
    watchRoute(ui);
    return;
  }
  const scene = shortcutScene();
  let step = shortcutStep(id, scene);
  if (step === 'add-photo') step = 'stay';
  if (step === 'open' && scene.place === 'editor' && scene.unsaved) step = 'ask';
  if (step === 'busy') {
    say(ui, t('shortcut_busy'));
    return;
  }
  if (step === 'stay') return;
  if (step === 'ask') {
    shortcutAsking = true;
    let discard = false;
    try {
      discard = await ui.alertDialog(shortcutQuestion());
    } finally {
      shortcutAsking = false;
    }
    if (!discard) return;
  }
  await navigate(SHORTCUTS[id], { force: true, replaceScreen: true });
}

// ---- Picking up ----

/** Where sw.js keeps a share's files: site/app/share/<id>/<n>. */
const shareBase = new URL('../../share/', import.meta.url);

/** The files the service worker kept for a share (sw.js, share target), deleted once read. */
async function takeFromServiceWorker(id) {
  const files = [];
  let unreadable = 0;
  try {
    const cache = await caches.open('usugami-share');
    const indexUrl = new URL(`${id}/index`, shareBase).href;
    const indexResponse = await cache.match(indexUrl);
    const index = indexResponse ? await indexResponse.json() : { files: [], unreadable: 0 };
    unreadable += Number(index.unreadable) || 0;
    for (const entry of index.files ?? []) {
      const url = new URL(`${id}/${Number(entry.i)}`, shareBase).href;
      try {
        const response = await cache.match(url);
        if (!response) {
          unreadable++;
          continue;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        files.push({ name: String(entry.name || ''), type: String(entry.type || ''), size: bytes.length, lastModified: Number(entry.lastModified) || Date.now(), bytes });
      } catch {
        unreadable++;
      }
      await cache.delete(url);
    }
    await cache.delete(indexUrl);
    // Shares never picked up (the app was closed first) don't stay.
    const hourAgo = Date.now() - 3600_000;
    for (const request of await cache.keys()) {
      const m = new URL(request.url).pathname.match(/\/share\/(\d+)-/);
      if (m && Number(m[1]) < hourAgo) await cache.delete(request);
    }
  } catch {
    return { files, unreadable };
  }
  return { files, unreadable };
}

/**
 * Picks up a share the service worker received (the page was opened with ?share=<id>), a launcher
 * shortcut (?shortcut=<id>), and files opened with the installed app and shortcuts used while it is
 * open (launchQueue). Call once the router has started.
 */
export async function initShareInbox() {
  const url = new URL(location.href);
  const id = url.searchParams.get('share');
  const shortcut = url.searchParams.get('shortcut');
  // The launch queue may hand over the launch that opened the page too: a shortcut is used once.
  let launchedAt = shortcut != null ? location.href : null;
  if (id != null || shortcut != null) {
    // The address goes back to the app's own, so a reload doesn't look for the share again.
    url.searchParams.delete('share');
    url.searchParams.delete('shortcut');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }
  if (id && /^[\w-]+$/.test(id) && typeof caches !== 'undefined') {
    const { files, unreadable } = await takeFromServiceWorker(id);
    if (files.length || unreadable) await receiveFiles(files, { unreadable });
  }
  if (shortcut != null) runShortcut(shortcut).catch((e) => console.warn(e));
  if ('launchQueue' in window && typeof window.launchQueue?.setConsumer === 'function') {
    window.launchQueue.setConsumer(async (params) => {
      const handles = params?.files ?? [];
      if (!handles.length) {
        // A shortcut used while the app is open: the app comes to the front with its address.
        let used = null;
        try {
          used = params?.targetURL ? new URL(params.targetURL).searchParams.get('shortcut') : null;
        } catch {
          used = null;
        }
        if (used == null) return;
        if (launchedAt != null && params.targetURL === launchedAt) {
          launchedAt = null;
          return;
        }
        launchedAt = null;
        await runShortcut(used);
        return;
      }
      const files = [];
      let unreadable = 0;
      for (const handle of handles) {
        try {
          files.push(await handle.getFile());
        } catch {
          unreadable++;
        }
      }
      await receiveFiles(files, { unreadable, opened: true });
    });
    // The launch that opened the page is handed over at once, if at all.
    setTimeout(() => { launchedAt = null; }, 1000);
  }
}
