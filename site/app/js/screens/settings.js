// Settings (SettingsScreen.kt): the language the app shows, its appearance (as the device is set,
// light or dark), feedback, source code, donations and About. Language and Appearance
// open a dialog of choices, applied at once and saved. While a signature is kept in this browser,
// a row under Appearance deletes it.
import { h } from '../core/dom.js';
import { t, getLanguage, setLanguage, LANGUAGES } from '../core/i18n.js';
import { getSetting, setSetting, onSettingChange } from '../core/settings.js';
import { icon } from '../core/icons.js';
import { topBar, listItem, alertDialog, radioRows, sheet, snackbar } from '../core/ui.js';
import { hasStoredSignature, deleteStoredSignature, onStoredSignatureChange } from '../core/kept-signature.js';

/** Where the web app's source code is published. */
export const WEBSITE_SOURCE_URL = 'https://github.com/Nath-Goa/usugami-website';

/**
 * The notices of everything by others the site includes (THIRD_PARTY_NOTICES.md), with the code
 * bundled inside the libraries, whose licenses (MIT, BSD, IJG, Leptonica...) want them reachable.
 */
export const WEBSITE_NOTICES_URL = 'https://github.com/Nath-Goa/usugami-website/blob/main/THIRD_PARTY_NOTICES.md';

/** How each appearance is named in Settings. */
export const APPEARANCES = [
  { value: 'system', label: 'appearance_system' },
  { value: 'light', label: 'appearance_light' },
  { value: 'dark', label: 'appearance_dark' },
];

/** The appearance chosen: 'system' until another is. */
export function currentAppearance() {
  const value = getSetting('appearance', 'system');
  return APPEARANCES.some((a) => a.value === value) ? value : 'system';
}

/** A language's own name, marked as being in that language, so a screen reader reads it so. */
export function nativeName(language) {
  return h('span', { lang: language.code, dir: language.dir }, language.name);
}

/**
 * A dialog of choices (UsugamiDialog with RadioRow): its title, the choices as radio rows (each a
 * whole row, the ring, 16 px, the label in bodyLarge) and Cancel. Tapping one chooses it and closes
 * the dialog, once; from the keyboard the arrow keys move through them and Enter or Space chooses
 * the one focused. Cancel, Escape or Back keep what was chosen. The list scrolls when it doesn't fit.
 * Resolves with the value chosen, or null.
 * @param {{ title: string, options: { value: string, label: string|Node, lang?: string }[], value: string }} o
 */
export async function chooseDialog({ title, options, value }) {
  let chosen = null;
  let byKey = false;
  const close = () => rows.closest('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
  const pick = (v) => {
    // Once: a second tap before the dialog has gone finds it answered.
    if (chosen !== null) return;
    chosen = v;
    close();
  };
  const rows = radioRows({
    label: title,
    value,
    options,
  });
  rows.classList.add('choice-list');
  // A tap chooses, also the choice already made; an arrow key only moves the choice.
  rows.addEventListener('click', (e) => {
    const at = rows.inputs.indexOf(e.target);
    if (at >= 0 && !byKey) pick(options[at].value);
  });
  rows.addEventListener('keydown', (e) => {
    if (/^Arrow|^Home$|^End$/.test(e.key)) {
      byKey = true;
      setTimeout(() => { byKey = false; });
    } else if (e.key === 'Enter' || e.key === ' ') {
      const at = rows.inputs.indexOf(document.activeElement);
      if (at < 0) return;
      e.preventDefault();
      pick(options[at].value);
    }
  });
  // The list of choices isn't a description of the dialog: read as one, the choices would be
  // read out run together before the one focused.
  const closed = alertDialog({ title, message: rows, confirm: t('cancel'), describe: false });
  // The focus starts on the choice made, as a radio group's does.
  (rows.inputs[options.findIndex((o) => o.value === value)] ?? rows.inputs[0])?.focus();
  await closed;
  return chosen;
}

/** Asks for the appearance and applies it at once (main.js follows the setting). */
export async function chooseAppearance() {
  const value = currentAppearance();
  const chosen = await chooseDialog({
    title: t('settings_appearance'),
    options: APPEARANCES.map((a) => ({ value: a.value, label: t(a.label) })),
    value,
  });
  if (chosen && chosen !== value) setSetting('appearance', chosen);
}

/** Asks for the language and switches to it (the screen is then drawn again in it). */
export async function chooseLanguage() {
  const value = getLanguage();
  const chosen = await chooseDialog({
    title: t('settings_language'),
    options: LANGUAGES.map((l) => ({ value: l.code, label: nativeName(l), lang: l.code })),
    value,
  });
  // Saved even when it is the language showing: another tab may have saved a different one.
  if (chosen) await setLanguage(chosen);
}

/**
 * A row that opens another site (or page) in a new tab (ListRow with `external`): its words, then
 * 16 px and the 20 px "opens elsewhere" glyph in the quiet colour.
 */
export function externalRow({ icon: name, title, detail, href }) {
  const row = listItem({
    icon: name,
    title: [title, h('span', { class: 'visually-hidden' }, ' ' + t('web_opens_elsewhere'))],
    detail,
    href,
    trailing: h('span', { class: 'settings-external', 'aria-hidden': 'true' }, icon('open_in_new', { size: 20 })),
  });
  const link = row.querySelector('a');
  if (link) {
    link.target = '_blank';
    // The other site isn't told it was opened from Usugami.
    link.rel = 'noopener noreferrer';
  }
  return row;
}

/**
 * Open an editable draft in the visitor's own mail app or in a public discussion. Both links
 * use only the translated prompts. In particular, Home never hands over the search text.
 */
export function feedbackRow(title = t('feedback_title')) {
  return listItem({ title, icon: 'feedback', onClick() {
    const address = 'support@usugami.com';
    const subject = encodeURIComponent(t('feedback_subject'));
    const body = encodeURIComponent(t('feedback_body'));
    const mail = listItem({ icon: 'mail', title: t('feedback_email', address),
      href: 'mailto:' + address + '?subject=' + subject + '&body=' + body });
    const thread = externalRow({ icon: 'comment', title: t('feedback_public'),
      href: 'https://github.com/Nath-Goa/usugami/discussions/new?category=ideas&title=' + subject + '&body=' + body });
    alertDialog({
      title, confirm: t('cancel'), describe: false,
      message: h('div', { class: 'feedback-choices' }, h('p', null, t('feedback_note')), mail, thread),
    });
  } });
}

/** Renders Settings. */
export async function mount(ctx) {
  const language = () => LANGUAGES.find((l) => l.code === getLanguage()) ?? LANGUAGES[0];
  const appearanceLabel = () => t(APPEARANCES.find((a) => a.value === currentAppearance()).label);

  const appearanceRow = () => listItem({ icon: 'brightness_medium', title: t('settings_appearance'), detail: appearanceLabel(), onClick: chooseAppearance });
  let appearance = appearanceRow();
  // One sheet of rows, with hairlines between them from 56 px.
  const list = sheet({ cls: 'settings-list', divided: true, content: [
    listItem({ icon: 'language', title: t('settings_language'), detail: nativeName(language()), onClick: chooseLanguage }),
    appearance,
    feedbackRow(),
    externalRow({ icon: 'code', title: t('settings_github'), detail: t('web_source_detail'), href: WEBSITE_SOURCE_URL }),
    listItem({ icon: 'volunteer_activism', title: t('settings_donate'), onClick: () => ctx.navigate('/settings/donate') }),
    listItem({ icon: 'info_outline', title: t('about'), detail: t('settings_about_detail'), onClick: () => ctx.navigate('/settings/about') }),
  ] });
  ctx.root.append(
    topBar({ title: t('settings'), onBack: () => ctx.back() }),
    h('div', { class: 'page', 'data-main': '' }, list));

  // "Delete saved signature", after Appearance, only while one is stored (here or by another tab).
  let signature = null;
  function syncSignature() {
    const stored = hasStoredSignature();
    if (stored && !signature) {
      signature = listItem({
        icon: 'delete',
        title: t('settings_signature_delete'),
        onClick() {
          const next = signature.nextElementSibling;
          deleteStoredSignature();
          // The row has gone: the focus goes on to the next one.
          next?.querySelector('button, a')?.focus();
          snackbar(t('settings_signature_deleted'));
        },
      });
      appearance.after(signature);
    } else if (!stored && signature) {
      // The focus goes on to the next row, not to nowhere.
      if (signature.contains(document.activeElement)) signature.nextElementSibling?.querySelector('button, a')?.focus();
      signature.remove();
      signature = null;
    }
  }
  syncSignature();
  const stopSignature = onStoredSignatureChange(syncSignature);

  // The row says the appearance chosen, also when it changes in another tab.
  const stop = onSettingChange('appearance', () => {
    const focused = appearance.contains(document.activeElement);
    const next = appearanceRow();
    appearance.replaceWith(next);
    appearance = next;
    if (focused) appearance.querySelector('button, a')?.focus();
  });
  return {
    unmount() {
      stop();
      stopSignature();
    },
    hasUnsavedWork: () => false,
  };
}
