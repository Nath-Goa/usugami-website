// The alternative to a compression level, for a single PDF, a batch, or one row of it.
// BatchChoices reserves negative numbers for limits in kB, as in SizeTarget.kt.
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { alertDialog, button, chips, note, textField } from '../../core/ui.js';
import { targetFromMB } from '../../engine/compress/target-size.js';

/** Wrap the level's label with a button that shows the current limit. */
export function targetHeading(label, onChange, name) {
  let limit = null;
  const pick = button({ variant: 'outlined', cls: 'compress-target', onClick: async () => {
    const next = await ask(limit);
    if (next && pick.isConnected) onChange(-next);
  } });
  pick.setAttribute('aria-haspopup', 'dialog');
  const row = h('div', { class: 'compress-target-heading' }, label, pick);
  row.setValue = (value) => {
    limit = value < 0 ? -value : null;
    const caption = limit ? t('size_under', t('size_mb', String(limit / 1000))) : t('size_target');
    pick.setLabel(caption);
    if (name) pick.setAttribute('aria-label', caption + ' · \u2068' + name + '\u2069');
  };
  return row;
}

/** A preset only edits the field. Nothing changes until the user accepts. */
async function ask(limit) {
  let kb = limit;
  const presets = chips({
    label: t('size_target'), value: kb,
    options: [1, 2, 5, 10].map((mb) => ({ label: t('size_mb', String(mb)), value: mb * 1000 })),
    onChange: (value) => {
      field.setValue(String(value / 1000));
      field.input.dispatchEvent(new Event('input', { bubbles: true }));
    },
  });
  const field = textField({
    label: t('size_limit_mb'), value: kb ? String(kb / 1000) : '',
    inputmode: 'decimal', autocomplete: 'off', ltr: true,
    onInput: (value) => {
      kb = targetFromMB(value);
      presets.setValue(kb);
      field.setError(value && !kb ? t('size_invalid') : null);
    },
  });
  const yes = await alertDialog({
    title: t('size_limit'), message: h('div', { class: 'compress-limits' }, presets, field, note(t('size_limit_detail'))),
    confirm: t('ok'), dismiss: t('cancel'), canConfirm: () => !!kb, initialFocus: field.input, describe: false,
  });
  return yes ? kb : null;
}
