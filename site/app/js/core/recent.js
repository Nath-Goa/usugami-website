// Recent files (RecentFiles.kt, RecentFileList.kt): the files the user saved from any tool, newest
// first, at most 50, to open or share again. A browser can't reopen a file it downloaded, so a copy
// of each is kept in this browser (IndexedDB), on this device only; removing a file from the list
// or clearing the list deletes the copies. When storage is unavailable (a private window, blocked
// site data) the list lives in memory for this visit; when it is full, the oldest files make room,
// and a file too large to keep isn't listed (and takes nothing off the list). Nothing here ever throws to its caller.
//
// A copy that needs a password to open is marked `locked: true` and nothing more: the password, a
// hint of it or its length is never kept.

/** The most files the list keeps (RecentFileList.MAX). */
export const MAX_RECENT = 50;

const DB_NAME = 'usugami';
const DB_VERSION = 1;
const LIST = 'recent';
const BYTES = 'recentBytes';

/** @typedef {{ id: string, name: string, type: string, size: number, savedAt: number, locked?: true }} RecentFile */

let dbPromise = null;
/** Used when IndexedDB can't be opened: the list for this visit only. */
const memory = { list: /** @type {RecentFile[]} */ ([]), bytes: new Map() };
let useMemory = false;
const listeners = new Set();
let channel = null;

function openDb() {
  if (useMemory) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      useMemory = true;
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LIST)) db.createObjectStore(LIST, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(BYTES)) db.createObjectStore(BYTES);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab with a newer version of the site wants to upgrade: let it.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      // The browser closed it (the site's data was cleared while the app was open): opened again
      // at the next use, rather than nothing more being listed until the page is reloaded.
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      useMemory = true;
      resolve(null);
    };
    request.onblocked = () => {
      // Waits for the other tab; meanwhile nothing is lost by waiting.
    };
  });
  return dbPromise;
}

/** Runs `fn(stores)` in one transaction and resolves with its result once committed. */
function transact(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([LIST, BYTES], mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException('Aborted', 'AbortError'));
    Promise.resolve(fn({ list: tx.objectStore(LIST), bytes: tx.objectStore(BYTES) }))
      .then((r) => { result = r; })
      .catch((e) => {
        try {
          tx.abort();
        } catch {
          // Already finished.
        }
        reject(e);
      });
  });
}

function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function sortNewest(list) {
  return list.sort((a, b) => b.savedAt - a.savedAt || (a.id < b.id ? 1 : -1));
}

function changed() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      setTimeout(() => { throw e; });
    }
  }
  try {
    channel?.postMessage('changed');
  } catch {
    // The other tabs look again next time.
  }
}

let lastSavedAt = 0;

/** The time of a save, always later than the one before in this page, so that files saved within the same millisecond keep the order they were saved in. */
function nextSavedAt() {
  lastSavedAt = Math.max(Date.now(), lastSavedAt + 1);
  return lastSavedAt;
}

function newId() {
  const random = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  return `${Date.now().toString(36)}-${random}`;
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The file's bytes as a Uint8Array (from any typed array or ArrayBuffer), or null. */
function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

function isQuotaError(e) {
  return e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22);
}

async function readAll(db) {
  if (!db) return memory.list.slice();
  return transact(db, 'readonly', ({ list }) => req(list.getAll()));
}

// Making room keeps a file's row on the list, marked `held` by the save under way, and deletes only
// its copy. A held row is never listed or opened. removeRecent() and clearRecent() delete it like any
// other, and it is written back only while its row is still there: what a person removed meanwhile,
// in this tab or another, never comes back.

/** Deletes the held rows of a save that never finished (its page was closed). */
function dropHeld(db) {
  return transact(db, 'readwrite', async ({ list }) => {
    for (const f of await req(list.getAll())) if (f.held) list.delete(f.id);
  });
}

/**
 * The oldest file makes room: resolves with { id, value } (its copy, to write back should the new
 * file not fit after all; null when it isn't to come back), or null when there is none left.
 */
async function makeRoom(db, token) {
  // The copy goes first, on its own: in full storage the mark can't be written beside it.
  const taken = await transact(db, 'readwrite', async ({ list, bytes: store }) => {
    const oldest = sortNewest(await req(list.getAll())).filter((f) => !f.held).pop();
    if (!oldest) return null;
    const value = await req(store.get(oldest.id));
    store.delete(oldest.id);
    return { id: oldest.id, value };
  });
  if (!taken) return null;
  // Then the mark, on the row only if nobody has removed it in between.
  try {
    await transact(db, 'readwrite', async ({ list }) => {
      const row = await req(list.get(taken.id));
      if (!row) taken.value = null;
      else if (taken.value) list.put({ ...row, held: token });
      else list.delete(taken.id);
    });
  } catch (e) {
    if (!isQuotaError(e)) throw e;
    // Not even the mark can be written: the file goes for good.
    await transact(db, 'readwrite', ({ list }) => { list.delete(taken.id); });
    taken.value = null;
  }
  return taken;
}

/** Writes back, newest first, the copies of the files that made room for one that then didn't fit. */
async function putBack(db, held, token) {
  for (const { id, blob } of held.reverse()) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // One transaction: the row is looked at and the copy written with nothing in between.
      await transact(db, 'readwrite', async ({ list, bytes: store }) => {
        const row = await req(list.get(id));
        if (row?.held !== token) return;
        delete row.held;
        list.put(row);
        store.put(bytes, id);
      });
    } catch {
      // Storage has filled up with other things meanwhile.
    }
  }
  if (held.length) changed();
}

// One save at a time in this page: a save takes any other's held rows for a closed page's.
let saving = Promise.resolve();

/**
 * Puts `outputFile` on top of the list: a file the user saved (Save, Save as, Save to folder),
 * kept in this browser. Saved again with the same name and contents, it moves up rather than
 * showing twice. The oldest go past 50. A file with `hasPassword` is listed as locked.
 * @param {{ name: string, type?: string, bytes: Uint8Array, hasPassword?: boolean }} outputFile
 * @returns {Promise<string|null>} the id of its entry (the one there already when it only moved up),
 *   or null when it isn't listed
 */
export function addRecent(outputFile) {
  let file = outputFile;
  // The copy is taken now: the caller may reuse its bytes.
  const given = asBytes(outputFile?.bytes);
  if (given) file = { name: outputFile.name, type: outputFile.type, hasPassword: outputFile.hasPassword, bytes: given.slice() };
  const saved = saving.then(() => add(file));
  saving = saved;
  return saved;
}

/** addRecent's work; never rejects. */
async function add(outputFile) {
  try {
    const bytes = asBytes(outputFile?.bytes);
    if (!outputFile?.name || !bytes) return null;
    const name = String(outputFile.name);
    const type = outputFile.type || 'application/pdf';
    const entry = { id: newId(), name, type, size: bytes.length, savedAt: nextSavedAt() };
    if (outputFile.hasPassword) entry.locked = true;
    const db = await openDb();
    if (!db) {
      const same = memory.list.find((f) => f.name === name && f.size === bytes.length && sameBytes(memory.bytes.get(f.id), bytes));
      if (same) {
        same.savedAt = entry.savedAt;
        if (entry.locked) same.locked = true;
      } else {
        memory.list.push(entry);
        memory.bytes.set(entry.id, bytes.slice());
      }
      sortNewest(memory.list);
      for (const old of memory.list.splice(MAX_RECENT)) memory.bytes.delete(old.id);
      changed();
      return same?.id ?? entry.id;
    }
    await dropHeld(db).catch(() => {});
    // What made room, kept aside: a file that never fits takes nothing off the list.
    const token = newId();
    const held = [];
    let listed = null;
    try {
      for (let attempt = 0; listed === null && attempt < MAX_RECENT + 1; attempt++) {
        try {
          listed = await transact(db, 'readwrite', async ({ list, bytes: store }) => {
            const rows = sortNewest(await req(list.getAll()));
            // It fits (or this is all undone): those that made room go for good.
            for (const f of rows) if (f.held === token) list.delete(f.id);
            const all = rows.filter((f) => !f.held);
            for (const f of all) {
              if (f.name === name && f.size === bytes.length && sameBytes(await req(store.get(f.id)), bytes)) {
                f.savedAt = entry.savedAt;
                if (entry.locked) f.locked = true;
                list.put(f);
                return f.id;
              }
            }
            list.put(entry);
            store.put(bytes, entry.id);
            for (const old of all.slice(MAX_RECENT - 1)) {
              list.delete(old.id);
              store.delete(old.id);
            }
            return entry.id;
          });
          changed();
        } catch (e) {
          if (!isQuotaError(e)) break;
          // Storage is full: the oldest file makes room, then the save is tried again.
          const made = await makeRoom(db, token);
          if (!made) break;
          // As a Blob, which the browser need not hold in memory.
          if (made.value) held.push({ id: made.id, blob: new Blob([made.value]) });
          changed();
        }
      }
    } finally {
      if (listed === null) await putBack(db, held, token);
    }
    return listed;
  } catch {
    // Recent files is a convenience: saving the file itself has already happened.
  }
  return null;
}

/**
 * The files on the list, newest first.
 * @returns {Promise<RecentFile[]>}
 */
export async function listRecent() {
  try {
    const db = await openDb();
    const all = sortNewest(await readAll(db)).filter((f) => !f.held);
    return all.slice(0, MAX_RECENT).map(({ id, name, type, size, savedAt, locked }) => ({
      id, name, type, size, savedAt, ...(locked === true ? { locked } : {}),
    }));
  } catch {
    return [];
  }
}

/**
 * The bytes kept for file `id`, or null when they are gone (cleared by the browser, say).
 * @param {string} id
 * @returns {Promise<Uint8Array|null>}
 */
export async function getRecentBytes(id) {
  try {
    const db = await openDb();
    if (!db) return memory.bytes.get(id)?.slice() ?? null;
    const value = await transact(db, 'readonly', async ({ list, bytes }) => ((await req(list.get(id)))?.held ? null : req(bytes.get(id))));
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (value && typeof Blob !== 'undefined' && value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
    return null;
  } catch {
    return null;
  }
}

/**
 * Takes file `id` off the list and deletes its copy. The saved file itself stays where it is.
 * @param {string} id
 * @returns {Promise<boolean>} false when the storage wouldn't let it go
 */
export async function removeRecent(id) {
  try {
    const db = await openDb();
    if (!db) {
      memory.list = memory.list.filter((f) => f.id !== id);
      memory.bytes.delete(id);
    } else {
      await transact(db, 'readwrite', ({ list, bytes }) => {
        list.delete(id);
        bytes.delete(id);
      });
    }
    changed();
    return true;
  } catch {
    // Left for next time.
    return false;
  }
}

/** Empties the list and deletes the copies. The saved files themselves stay where they are. */
export async function clearRecent() {
  try {
    const db = await openDb();
    if (!db) {
      memory.list = [];
      memory.bytes.clear();
    } else {
      await transact(db, 'readwrite', ({ list, bytes }) => {
        list.clear();
        bytes.clear();
      });
    }
    changed();
  } catch {
    // Left for next time.
  }
}

/**
 * Calls `fn()` whenever the list changes, in this tab or another. Returns an unsubscribe function.
 * @param {() => void} fn
 */
export function onRecentChange(fn) {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel('usugami-recent');
      channel.onmessage = () => {
        for (const l of listeners) l();
      };
    } catch {
      channel = null;
    }
  }
  listeners.add(fn);
  return () => listeners.delete(fn);
}
