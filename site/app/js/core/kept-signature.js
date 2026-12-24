// The signature Sign PDF has in use, the switch "Keep my signature in this browser" and the copy it
// stores (the app's SavedSignature.kt, SignatureFile.kt and the signature members of
// PdfToolsViewModel.kt). A signature is what a person signs contracts with, so:
//   - it is stored only while the switch is on, under one key of its own, and nowhere else;
//   - the choice is written before the copy is touched, and read back from storage before a write;
//   - a stored value is read as if anyone had written it, and deleted unless it is exactly right;
//   - nothing here is logged, and no error carries the drawing.
// Imports nothing from engine/: Settings and main.js load this, and the engine comes with Sign PDF.
import { getSetting, setSetting } from './settings.js';

/** The stored copy: {"version":1,"ink":"black","strokes":[[x,y,…],…]}, points in pad units. */
const KEY = 'usugami.signature';
/** The switch, one of the settings (core/settings.js keeps them all under SETTINGS_KEY). */
const KEEP = 'sign.keep';
const SETTINGS_KEY = 'usugami.settings';

const VERSION = 1;
// engine/signature.js's INKS, MAX_POINTS, PAD_WIDTH and PAD_HEIGHT (tests/sign.test.mjs compares).
const INKS = ['black', 'blue'];
const MAX_POINTS = 5000;
const PAD_WIDTH = 1000;
const PAD_HEIGHT = 500;
/** More text than the largest signature makes: refused before it is parsed. */
const MAX_TEXT = 400_000;

/** The signature drawn or opened for this visit ({ strokes, ink }, or a Signature), or null. */
let inUse = null;
/** Whether the one in use has been in storage: it then goes when another tab turns the switch off. */
let linked = false;
const listeners = new Set();

/** Whether `strokes` and `ink` are a signature that may be stored and read back. */
function valid(ink, strokes) {
  if (!INKS.includes(ink) || !Array.isArray(strokes) || !strokes.length || strokes.length > MAX_POINTS) return false;
  let points = 0;
  for (const s of strokes) {
    if (!Array.isArray(s) || !s.length || s.length % 2) return false;
    points += s.length / 2;
    if (points > MAX_POINTS) return false;
    for (let i = 0; i < s.length; i++) {
      // Number.isFinite is false for anything that isn't a number.
      if (!Number.isFinite(s[i]) || s[i] < 0 || s[i] > (i % 2 ? PAD_HEIGHT : PAD_WIDTH)) return false;
    }
  }
  return true;
}

/** The signature in a stored `text`, or null for anything that isn't exactly one. Never throws. */
function decode(text) {
  if (typeof text !== 'string' || text.length > MAX_TEXT) return null;
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    // These three and no others (a "__proto__" key is one of its own here, and counts).
    if (Object.keys(v).length !== 3 || !['version', 'ink', 'strokes'].every((k) => Object.hasOwn(v, k))) return null;
    return v.version === VERSION && valid(v.ink, v.strokes) ? { strokes: v.strokes, ink: v.ink } : null;
  } catch {
    return null;
  }
}

/** Removes the stored copy. */
function remove() {
  try {
    globalThis.localStorage?.removeItem(KEY);
  } catch {
    // Storage is blocked: nothing can be read from it either. tidyStoredSignature tries again.
  }
}

/**
 * The switch as storage has it now, not as this page remembers it: true or false, or null when
 * storage can't be read.
 */
function storedChoice() {
  let raw;
  try {
    raw = globalThis.localStorage.getItem(SETTINGS_KEY);
  } catch {
    return null;
  }
  return choiceIn(raw);
}

/** The switch in the settings' text `raw` (false for none, or a damaged one). */
function choiceIn(raw) {
  try {
    return JSON.parse(raw)?.[KEEP] === true;
  } catch {
    return false;
  }
}

/** Reads the stored copy; one that is refused is removed. */
function readStored() {
  let raw;
  try {
    raw = globalThis.localStorage.getItem(KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const signature = decode(raw);
  if (!signature) remove();
  return signature;
}

/**
 * Stores the one in use, in place of the copy before. False when that failed, the copy before
 * removed too, so an older signature never stands in for the one just confirmed.
 */
function store() {
  try {
    // The choice must be on disk: not one that couldn't be saved, or that another tab has undone.
    if (storedChoice() === true) {
      const strokes = Array.from(inUse.strokes, (s) => Array.from(s)).filter((s) => s.length);
      const text = JSON.stringify({ version: VERSION, ink: inUse.ink, strokes });
      // Never written unless it would be read back.
      if (decode(text)) {
        globalThis.localStorage.setItem(KEY, text);
        linked = true;
        return true;
      }
    }
  } catch {
    // Full or blocked. Not logged: the error could quote what was being written.
  }
  remove();
  return false;
}

/** Whether the stored copy, with the switch on, is the very drawing in use. */
function stillStored() {
  if (storedChoice() !== true) return false;
  const kept = readStored();
  const drawing = (s) => JSON.stringify([s.ink, Array.from(s.strokes, (p) => Array.from(p)).filter((p) => p.length)]);
  return !!kept && drawing(kept) === drawing(inUse);
}

function forget() {
  inUse = null;
  linked = false;
}

function changed() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      setTimeout(() => { throw e; });
    }
  }
}

/** The signature in use, for this visit ({ strokes, ink }), or null. */
export function signatureInUse() {
  return inUse;
}

/**
 * Puts `signature` in use. With `confirmed` (the pad's Done) it is also stored while the switch is
 * on. False when it should have been stored and couldn't be.
 */
export function setSignatureInUse(signature, { confirmed = false } = {}) {
  inUse = signature;
  linked = false;
  return !signature || !confirmed || !keepsSignature() || store();
}

/** Whether the switch is on. */
export function keepsSignature() {
  return getSetting(KEEP, false) === true;
}

/**
 * The switch. Off: the stored copy is gone when this returns; the signature in use stays. On: the
 * one in use is stored; false when that failed.
 */
export function setKeepSignature(on) {
  if (on) {
    // A copy left from before while the switch was off doesn't come back with it.
    if (storedChoice() !== true) remove();
    setSetting(KEEP, true);
    return !inUse || store();
  }
  // The choice first: a page closed in between leaves a copy that tidyStoredSignature removes.
  setSetting(KEEP, false);
  remove();
  // With storage full the choice may not have been saved: there is room for it now.
  if (storedChoice() === true) setSetting(KEEP, false);
  // This tab keeps its drawing for the visit, whatever another tab does next.
  linked = false;
  return true;
}

/** With the switch on and no signature in use, takes the stored one into use. */
export function openStoredSignature() {
  if (inUse || !keepsSignature() || storedChoice() !== true) return;
  inUse = readStored();
  linked = !!inUse;
}

/** Whether a copy is stored that could be used (a damaged one is removed here). */
export function hasStoredSignature() {
  return !!readStored();
}

/** "Delete saved signature": the stored copy, the switch and the signature in use. */
export function deleteStoredSignature() {
  setKeepSignature(false);
  forget();
  changed();
}

/**
 * At start: removes a copy left with the switch off (a page closed between the two writes), and one
 * that is damaged.
 */
export function tidyStoredSignature() {
  if (storedChoice() === true) readStored();
  else remove();
}

/**
 * Calls `fn()` when the stored copy, the switch or the signature in use was changed from outside
 * the screen showing: in another tab, or by deleteStoredSignature.
 * @returns {() => void} unsubscribe
 */
export function onStoredSignatureChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof window !== 'undefined') {
  // Another tab of this site. Its switch turned off, or "Delete saved signature", takes the
  // signature this tab holds too. One it stored anew does not replace this tab's.
  // (core/settings.js, imported above, has listened first and read the new settings.)
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== SETTINGS_KEY && e.key !== null) return;
    // Two tabs at once (one storing as the other turns the switch off) can leave a copy with the
    // switch off: the one that hears of the copy removes it. Not on hearing of the switch alone:
    // this tab can still see the copy the other is removing, and its own removal would then reach
    // that tab as a deletion, which takes the drawing that tab keeps.
    if (e.key === KEY && e.newValue !== null && storedChoice() === false) remove();
    if (e.key === SETTINGS_KEY) {
      if (linked && choiceIn(e.oldValue) && !choiceIn(e.newValue)) forget();
    } else if (e.newValue === null && storedChoice() === false) {
      // The stored one removed with the switch off. (Removed with it on, a failed store: this
      // tab's stays.)
      forget();
    }
    changed();
  });
  // A page brought back by Back or Forward heard none of that while it was away.
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    // core/settings.js reads the settings again, as it does for another tab's change.
    if (storedChoice() !== null) window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_KEY }));
    // It may have been deleted, and the switch turned on again, meanwhile: one that has been in
    // storage stays only while that same drawing is still kept there.
    if (linked && !stillStored()) forget();
    changed();
  });
}
