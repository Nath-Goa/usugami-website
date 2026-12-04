// The first launch's language choice (LanguageScreen.kt), shown only while the app comes in more
// than one language and none has been chosen: the language for its screens, which can be changed
// later in Settings.
import { h } from '../core/dom.js';
import { t, setLanguage, LANGUAGES } from '../core/i18n.js';
import { listItem, sheet } from '../core/ui.js';
import { nativeName } from './settings.js';
import { appIcon } from './about.js';

/** Renders the language choice. */
export async function mount(ctx) {
  // A second tap before the screen goes away must not switch again.
  let chosen = false;
  const choose = async (code) => {
    if (chosen) return;
    chosen = true;
    await setLanguage(code);
    // On to the screen the app was opened at (main.js passes it as ?next=), else Home. Files
    // shared meanwhile open then (core/share-inbox.js waits for this screen to be left).
    const next = typeof ctx.params?.next === 'string' && ctx.params.next.startsWith('/') && ctx.params.next !== '/language' ? ctx.params.next : '/';
    ctx.navigate(next, { replace: true });
  };
  // No top bar: the app icon, the title, the line, then one sheet of the languages' own names,
  // hairlines between them from 16 px.
  ctx.root.append(h('main', { class: 'language-page', 'data-main': '' },
    h('div', { class: 'language-icon' }, appIcon()),
    h('h1', { class: 'language-title' }, t('language_title')),
    h('p', { class: 'language-subtitle' }, t('language_subtitle')),
    sheet({ cls: 'language-list', divided: true, inset: 16, content: LANGUAGES.map((l) => listItem({ title: nativeName(l), onClick: () => choose(l.code) })) })));
  return { unmount() {}, hasUnsavedWork: () => false };
}
