// Fill PDF form. The page and the list underneath it share each answer, including fields
// repeated on other pages. A new PDF gets its own set of answers.
import { h } from '../../core/dom.js';
import { loadStrings, t } from '../../core/i18n.js';
import {
  alertDialog, checkboxRow, linearProgress, listItem, note, sectionHeading, sheet, textField, uid, wellNote,
} from '../../core/ui.js';
import { pageStrip, stripStyles } from '../redact/strip.js';
import { mountPdfTool, problemText } from '../split/frame.js';

function build(src, { engine, refresh }) {
  const changes = new Map();
  const reading = new AbortController();
  const column = h('div', { class: 'fill-form' }, linearProgress({ value: null, label: t('web_opening_pdf') }));
  const preview = h('div', { class: 'form-preview', dir: 'ltr' });
  const list = h('div', { class: 'form-list' });
  const heading = sectionHeading('');
  heading.id = uid('form-page');
  const marked = h('span', { id: uid('form-marked'), hidden: true }, t('form_marked'));
  const pages = new Map();
  let strip;
  let drawing;
  let canvas;
  let current;

  function clearPage() {
    drawing?.abort();
    if (canvas) canvas.width = canvas.height = 0;
    canvas = null;
    preview.replaceChildren();
  }

  async function showPage(index) {
    clearPage();
    current = index;
    strip?.setSelected(index);
    heading.textContent = t('form_page', index + 1);
    const controller = drawing = new AbortController();
    const widgets = pages.get(index) ?? [];
    const rows = [];
    const updates = new Map();
    const value = (field) => changes.get(field.id) ?? field.original;
    const change = (field, next) => {
      if (next === field.original) changes.delete(field.id);
      else changes.set(field.id, next);
      for (const update of updates.get(field)) update(next);
      refresh();
    };

    async function edit(field, label) {
      const entry = textField({
        label, value: value(field), multiline: field.multiline, autocomplete: 'off', spellcheck: false,
        onInput: (text) => {
          const kept = engine.formText(field, text);
          if (kept !== text) entry.setValue(kept);
        },
      });
      entry.input.dir = 'auto';
      const yes = await alertDialog({
        title: label, message: entry, confirm: t('ok'), dismiss: t('cancel'),
        describe: false, initialFocus: entry.input, canConfirm: () => true,
      });
      if (yes && !controller.signal.aborted) change(field, engine.formText(field, entry.input.value));
    }

    const targets = [];
    for (const { field, box } of widgets) {
      const label = field.label || t('form_field', field.id + 1);
      const activate = () => field.on ? change(field, value(field) ? '' : field.on) : edit(field, label);
      // The list offers a large tap target for each distinct field, even on a dense form.
      if (!updates.has(field)) {
        const answer = h('bdi');
        const row = field.on
          ? checkboxRow({ label, onChange: (checked) => change(field, checked ? field.on : '') })
          : listItem({ title: h('bdi', null, label), detail: answer, icon: 'edit_note', onClick: activate });
        updates.set(field, [(v) => {
          if (field.on) row.setChecked(!!v);
          else answer.textContent = v;
        }]);
        rows.push(row);
      }
      const target = h('button', {
        type: 'button', class: 'form-widget', 'aria-label': label, onClick: activate,
        style: {
          left: box.left * 100 + '%', top: box.top * 100 + '%',
          width: (box.right - box.left) * 100 + '%', height: (box.bottom - box.top) * 100 + '%',
        },
      });
      const text = h('bdi');
      target.append(text);
      updates.get(field).push((v) => {
        // The PDF preview can be blank when a field has a value but no appearance.
        const edited = changes.has(field.id);
        target.classList.toggle('is-edited', edited);
        if (field.on) target.setAttribute('aria-pressed', String(!!v));
        text.textContent = edited || !box.hasAppearance ? (field.on && v ? '✓' : v) : '';
      });
      targets.push(target);
    }
    for (const [field, actions] of updates) for (const update of actions) update(value(field));
    list.replaceChildren(rows.length ? sheet({ divided: true, content: rows }) : wellNote(t('form_no_fields_here')));
    try {
      const page = await src.render(index, { cssWidth: 760, maxCssHeight: 1080, signal: controller.signal });
      if (controller.signal.aborted) {
        page.width = page.height = 0;
        return;
      }
      canvas = page;
      canvas.setAttribute('aria-hidden', 'true');
      const paper = h('div', { class: 'form-paper ui-page', style: {
        maxWidth: 620 * page.width / page.height + 'px',
      } }, page, targets);
      preview.replaceChildren(paper);
    } catch (error) {
      if (!controller.signal.aborted) preview.replaceChildren(wellNote(problemText(error, 'pdf_import_failed')));
    }
  }

  const input = { name: src.name, bytes: src.bytes, password: src.password };
  engine.formDetails(input, { signal: reading.signal }).then((info) => {
    if (reading.signal.aborted) return;
    if (info.xfa || !info.fields.length) {
      column.replaceChildren(wellNote(t(info.xfa ? 'form_xfa' : 'form_none')));
      return;
    }
    for (const field of info.fields) for (const box of field.boxes) {
      if (!pages.has(box.page)) pages.set(box.page, []);
      pages.get(box.page).push({ field, box });
    }
    current = src.pageCount - 1;
    for (const index of pages.keys()) current = Math.min(current, index);
    column.replaceChildren();
    if (info.signed) column.append(wellNote(t('docinfo_signed_note')));
    column.append(note(t('form_hint')), heading);
    if (src.pageCount > 1) {
      strip = pageStrip({ source: src, count: src.pageCount, selected: current, labelledBy: heading.id, markedId: marked.id, onSelect: showPage });
      strip.setMarked(new Set(pages.keys()));
      column.append(marked, strip);
    }
    column.append(preview, list);
    showPage(current);
  }).catch((error) => {
    if (!reading.signal.aborted) column.replaceChildren(wellNote(problemText(error, 'pdf_import_failed')));
  });

  return {
    nodes: [column],
    ready: () => changes.size > 0,
    unsaved: () => changes.size > 0,
    prepare: () => new Map(changes),
    run: (pdf, edits, name, hooks) => engine.fillForm(pdf, { changes: edits, name }, hooks),
    destroy() {
      reading.abort();
      clearPage();
      strip?.destroy();
      changes.clear();
    },
  };
}

/** Mount the single-PDF screen and its shared signature warning and page strip. */
export async function mount(ctx) {
  await Promise.all([loadStrings('document-info'), stripStyles()]);
  return mountPdfTool(ctx, {
    id: 'fill-form', namespace: 'fill-form', action: 'web_pdf_document_info_action',
    css: new URL('./fill-form.css', import.meta.url),
    engine: () => import('../../engine/fill-form.js'),
    defaultName: (src, engine) => engine.defaultFilledName(src.name),
    build,
  });
}
