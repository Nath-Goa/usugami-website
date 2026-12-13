// Images, scans and office conversions use the same levels. Each caller saves its own choice.
import { h } from './dom.js';
import { t } from './i18n.js';
import { switchRow, segmented, uid } from './ui.js';

const LEVELS = ['less', 'recommended', 'extreme'];

/** The level is still remembered while its buttons are hidden. */
export function pictureCompression({ enabled, level, onChange, note = 'original_resolution_note', noteClass = 'ui-note' }) {
  const description = h('p', { class: noteClass, id: uid('picture-note'), 'aria-live': 'polite' });
  const row = switchRow({
    label: t('compress_pictures'), checked: enabled,
    onChange: (on) => { enabled = on; save(); },
  });
  const levels = h('div', {}, segmented({
    label: t('compression_title'), value: level,
    options: LEVELS.map((v) => ({ value: v, label: t(`compression_${v}`) })),
    onChange: (v) => { level = v; save(); },
  }));
  row.switch.setAttribute('aria-describedby', description.id);

  function render() {
    levels.hidden = !enabled;
    description.textContent = t(enabled ? `compression_${level}_summary` : note);
  }
  function save() {
    render();
    onChange(level, enabled);
  }
  render();
  return h('div', { class: 'ui-picture-compression' }, row, levels, description);
}
