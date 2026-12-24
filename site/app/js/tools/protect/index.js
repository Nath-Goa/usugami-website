// Protect PDF (ProtectOptions.kt, with PdfToolsViewModel's runProtectAll): a password for one PDF
// or several, or copies without one, on Compress PDF's screen. This file is the screen's choices:
// the two modes, the password typed twice, and which PDFs are signed.
//
// The password is in the two inputs, in the shown line while Show password is on, and in the object
// take() hands a run, which the screen empties when the run ends. Nothing else here may hold it: no
// variable that outlives a call, no attribute, no storage, no log, no address, no file name.
import { h, ensureCss } from '../../core/dom.js';
import { t, loadStrings } from '../../core/i18n.js';
import { segmented, textField, button, uid } from '../../core/ui.js';
import { icon } from '../../core/icons.js';
import { withSuffix, baseName } from '../../core/names.js';
// Static, so the service worker keeps it with the screen.
import { passwordProblem } from '../../engine/password-rule.js';
import { mountPdfBatchTool } from '../compress/batch-screen.js';

const loadEngine = () => import('../../engine/protect.js');

const PROBLEMS = { too_long: 'protect_too_long', character: 'protect_character', direction: 'protect_direction' };

/** The name a PDF's copy gets until another is typed (defaultName(PROTECT)). */
export function defaultProtectName(input, removing) {
  return withSuffix(baseName(input?.name ?? ''), removing ? '_unlocked' : '_protected', 'Usugami');
}

/** A field whose text is never learnt, corrected, translated or offered to be remembered. */
function passwordField(label, enterKeyHint, onInput, onEnter) {
  const field = textField({ label: t(label), type: 'password', autocomplete: 'off', onInput, onChange: onInput, onEnter });
  field.input.setAttribute('translate', 'no');
  field.input.setAttribute('spellcheck', 'false');
  field.input.setAttribute('enterkeyhint', enterKeyHint);
  return field;
}

/**
 * The screen's choices (batch-screen.js's `controls`). `host.refresh()` has the button and the
 * names read again. With them, `removing` says which mode is chosen.
 */
function protectControls(host) {
  let removing = false;
  let shown = false;

  const note = (key) => h('p', { class: 'protect-note' }, t(key));

  // ---- The password ----

  let first;
  let second;
  // What each field says is wrong, so the same message isn't set (and read out) again.
  const said = new Map();
  const say = (field, key) => {
    if ((said.get(field) ?? null) === key) return;
    said.set(field, key);
    field.setError(key ? t(key) : null);
  };

  const lineId = uid('protect-shown');
  // Not a field: nothing offers to remember what it holds. No live region: it would read the
  // password out at each letter.
  const line = h('p', { class: 'protect-shown', id: lineId, translate: 'no', dir: 'auto', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' });
  const lineLabel = h('span', { class: 'ui-visually-hidden' }, t('web_protect_shown'));
  line.hidden = true;
  lineLabel.hidden = true;

  const eye = button({ label: t('protect_show'), icon: 'visibility', variant: 'text', cls: 'protect-eye', onClick: () => show(!shown) });
  eye.setAttribute('aria-controls', lineId);
  eye.setAttribute('aria-expanded', 'false');

  const show = (on) => {
    line.textContent = on ? first.input.value : '';
    line.hidden = !on;
    lineLabel.hidden = !on;
    if (on === shown) return;
    shown = on;
    eye.setAttribute('aria-expanded', String(on));
    eye.setLabel(t(on ? 'protect_hide' : 'protect_show'));
    eye.querySelector('svg')?.replaceWith(icon(on ? 'visibility_off' : 'visibility', { size: 20 }));
  };

  /** Says what is wrong with what is typed, as ProtectState.problem and mismatch. */
  const check = () => {
    const password = first.input.value;
    const again = second.input.value;
    const problem = passwordProblem(password);
    say(first, problem ? PROBLEMS[problem] : null);
    say(second, again !== '' && again !== password ? 'protect_mismatch' : null);
    if (shown) line.textContent = password;
  };
  const typed = () => {
    check();
    host.refresh();
  };

  // Enter does what the app's keyboard does: Next goes to the second field (not to the button after
  // it); Done only puts the keyboard away.
  first = passwordField('pdf_password_hint', 'next', typed, () => second.input.focus());
  second = passwordField('protect_again', 'done', typed, () => second.input.blur());

  /** Both fields emptied and the password hidden. */
  const empty = () => {
    first.setValue('');
    second.setValue('');
    check();
    show(false);
  };

  // ---- Signed PDFs: looked for one after another, never in the way of the button ----

  const signedNotes = h('div', { class: 'protect-signed' });
  /** The PDFs listed, and whether each one looked at is signed, by its id. */
  let listed = [];
  const signed = new Map();
  /** The look under way: { id, stop }. */
  let looking = null;
  let looksOff = false;
  let busy = false;

  const renderSigned = () => {
    const found = listed.filter((src) => signed.get(src.id));
    const message = t('docinfo_signed_note');
    const texts = listed.length === 1
      ? found.map(() => message)
      : found.map((src) => t('file_problem', src.name, message));
    const now = [...signedNotes.children].map((p) => p.textContent);
    if (JSON.stringify(now) !== JSON.stringify(texts)) signedNotes.replaceChildren(...texts.map((text) => h('p', { class: 'protect-note' }, text)));
    signedNotes.hidden = !texts.length;
  };

  const look = async () => {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        const src = looksOff ? null : listed.find((s) => !signed.has(s.id));
        if (!src) break;
        const stop = new AbortController();
        looking = { id: src.id, stop };
        let is = false;
        try {
          const engine = await loadEngine();
          is = await engine.signedPdf({ bytes: src.bytes, password: src.password }, { signal: stop.signal });
        } catch {
          // No note; the run says what is wrong with the PDF.
        }
        looking = null;
        // Stopped: by a run, or the PDF was taken off the list.
        if (stop.signal.aborted) continue;
        signed.set(src.id, is);
        renderSigned();
      }
    } finally {
      busy = false;
    }
  };

  const stopLooking = () => {
    looksOff = true;
    looking?.stop.abort();
  };

  // ---- The panel ----

  const modes = segmented({
    options: [{ value: 'add', label: t('protect_add') }, { value: 'remove', label: t('protect_remove') }],
    value: 'add',
    label: t('tool_protect'),
    onChange: (mode) => setRemoving(mode === 'remove'),
  });
  const addParts = [
    h('div', { class: 'protect-fields' }, first, second, eye, lineLabel, line),
    note('protect_advice'),
    note('protect_note'),
  ];
  const removeParts = [note('protect_remove_note')];
  const el = h('div', { class: 'protect-panel' }, modes, ...addParts, signedNotes);
  signedNotes.hidden = true;

  const arrange = () => {
    const parts = [modes, ...(removing ? removeParts : addParts), signedNotes];
    // The segments stay where they are, and keep the focus.
    while (el.lastChild !== modes) el.lastChild.remove();
    el.append(...parts.slice(1));
  };

  function setRemoving(on) {
    if (on === removing) return;
    removing = on;
    empty();
    arrange();
    host.refresh();
  }

  // A page put away may be read by whoever is there next: the password is hidden. One left (and
  // perhaps kept by the browser, to come back to) keeps nothing typed.
  const onVisibility = () => { if (document.visibilityState === 'hidden') show(false); };
  const onPageHide = () => {
    empty();
    host.refresh();
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  return {
    el,
    get removing() { return removing; },
    ready() {
      if (removing) return true;
      const password = first.input.value;
      return password !== '' && passwordProblem(password) === null && second.input.value === password;
    },
    take() {
      const given = { removing, password: removing ? '' : first.input.value };
      stopLooking();
      empty();
      return given;
    },
    empty,
    onSources(sources) {
      listed = sources;
      for (const id of [...signed.keys()]) if (!listed.some((s) => s.id === id)) signed.delete(id);
      if (looking && !listed.some((s) => s.id === looking.id)) looking.stop.abort();
      looksOff = false;
      renderSigned();
      look();
    },
    clear() {
      empty();
      stopLooking();
      listed = [];
      signed.clear();
      renderSigned();
      if (removing) {
        removing = false;
        modes.setValue('add');
        arrange();
      }
    },
    focus() {
      modes.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
    },
    destroy() {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      this.clear();
    },
  };
}

/** Renders Protect PDF into ctx.root. */
export async function mount(ctx) {
  // 'document-info' for the signed note.
  await Promise.all([loadStrings('protect'), loadStrings('document-info'), ensureCss(new URL('./protect.css', import.meta.url))]);
  let controls = null;
  const removing = () => !!controls?.removing;
  return mountPdfBatchTool(ctx, {
    id: 'protect',
    get action() { return removing() ? 'protect_remove' : 'protect_add'; },
    get actionMany() { return removing() ? 'protect_remove_many' : 'protect_add_many'; },
    defaultName: (src) => defaultProtectName(src, removing()),
    get fallback() { return removing() ? 'Unlocked' : 'Protected'; },
    get batchName() { return removing() ? 'Unlocked_PDFs' : 'Protected_PDFs'; },
    controls: (host) => (controls = protectControls(host)),
    // A copy with a password says so, and not that it has none; one without is an ordinary result.
    message: () => (removing() ? undefined : t('protect_result_note')),
    passwordRemoved: () => (removing() ? undefined : false),
    engine: loadEngine,
    work: (engine, src, { name, given }, hooks) => {
      const input = { name: src.name, bytes: src.bytes, password: src.password };
      return given.removing
        ? engine.removePassword(input, { name }, hooks)
        : engine.protectPdf(input, { name, password: given.password }, hooks);
    },
    notes: (engine, outcomes) => engine.protectNotes(outcomes),
  });
}
