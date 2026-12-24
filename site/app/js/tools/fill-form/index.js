// Fill PDF form. The page and the list underneath it share each answer, including fields
// repeated on other pages. A new PDF gets its own set of answers.
import { h } from '../../core/dom.js';
import { icon } from '../../core/icons.js';
import { loadStrings, t, tp } from '../../core/i18n.js';
import {
  checkboxRow, linearProgress, listItem, note, radioRows, sectionHeading, sheet, uid, wellNote,
} from '../../core/ui.js';
import { sameAnswer, shownAnswer, tapped } from '../../engine/form/answers.js';
import { pageStrip, stripStyles } from '../redact/strip.js';
import { mountPdfTool, problemText } from '../split/frame.js';
import { isButtons, onEnter, optionName, pickDialog, textDialog } from './dialogs.js';

/** Lines of a changed list box that the page shows, and of an answer that its row can show. */
const PAGE_LINES = 6;
const ROW_LINES = 20;

const fieldLabel = (field) => field.label || t('form_field', field.id + 1);

/** `lines`, each with its own text direction. */
const linesOf = (lines) => lines.flatMap((line, i) => (i ? ['\n', h('bdi', null, line)] : [h('bdi', null, line)]));

/** An answer as words, one pick on each line; '' for none. */
const answerText = (field, answer) => (field.kind === 'text'
  ? answer.words
  : shownAnswer(field, answer, (place) => t('form_option', place)));

/**
 * A field in the list under the page. A lone button that can be turned off is ticked right there;
 * every other field shows its answer and opens a box.
 * @returns {{ row: HTMLElement, show: (answer: object) => void }}
 */
function fieldRow(field, { tick, open }) {
  const label = fieldLabel(field);
  const name = h('bdi', null, label);
  if (isButtons(field) && field.options.length === 1 && field.optional) {
    if (field.kind === 'check') {
      const row = checkboxRow({ label: name, onChange: tick });
      onEnter(row, (input) => input.click());
      return { row, show: (answer) => row.setChecked(answer.picked.length > 0) };
    }
    // A radio button that can be turned off again: a press is a tap, also on a chosen one.
    const row = radioRows({ label, options: [{ value: 0, label: name }] });
    row.removeAttribute('role');
    row.removeAttribute('aria-label');
    const [input] = row.inputs;
    row.addEventListener('click', (e) => { if (e.target === input) tick(); });
    row.addEventListener('keydown', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter' && !/^Arrow/.test(e.key)) return;
      e.preventDefault();
      if (!e.repeat && !/^Arrow/.test(e.key)) input.click();
    });
    return { row, show: (answer) => { input.checked = answer.picked.length > 0; } };
  }
  const value = h('span', { class: 'form-answer' });
  const item = listItem({ title: name, detail: value, onClick: () => open(main) });
  const main = item.querySelector('.ui-list-main');
  const options = field.kind !== 'text' && field.options.length > 0;
  main.append(h('span', { class: 'form-opens', 'aria-hidden': 'true' }, icon(options ? 'arrow_drop_down' : 'edit')));
  // How many are picked, for a screen reader: the row may not have room for all their names.
  let count;
  if (field.many) {
    count = h('span', { id: uid('form-count'), hidden: true });
    main.setAttribute('aria-describedby', count.id);
    item.append(count);
  }
  return {
    row: item,
    show: (answer) => {
      const text = answerText(field, answer);
      if (field.kind === 'text') value.replaceChildren(h('bdi', null, text));
      else value.replaceChildren(...linesOf((text || t('form_no_answer')).split('\n').slice(0, ROW_LINES)));
      if (count) count.textContent = t('reorganize_selected_count', answer.picked.length, field.options.length);
    },
  };
}

/**
 * A widget on the page, over its own rectangle and no more.
 * @returns {{ target: HTMLElement, show: (answer: object, edited: boolean) => void }}
 */
function pageWidget(field, box, activate) {
  const label = fieldLabel(field);
  const buttons = isButtons(field);
  // One button of several says which it is.
  const name = buttons && field.options.length > 1 ? t('web_option_value', label, optionName(field, box.option)) : label;
  const target = h('button', {
    type: 'button', class: 'form-widget', 'aria-label': name, onClick: (e) => activate(e.currentTarget),
    style: {
      left: box.left * 100 + '%', top: box.top * 100 + '%',
      width: (box.right - box.left) * 100 + '%', height: (box.bottom - box.top) * 100 + '%',
    },
  });
  return {
    target,
    show: (answer, edited) => {
      // The PDF preview can be blank when a field has a value but no appearance.
      const drawn = edited || !box.hasAppearance;
      target.classList.toggle('is-edited', edited);
      if (buttons) {
        const on = answer.picked.includes(box.option);
        target.setAttribute('aria-pressed', String(on));
        let mark = null;
        if (drawn && on) mark = field.kind === 'radio' ? h('span', { class: 'form-dot' }) : icon('check');
        target.replaceChildren(...(mark ? [mark] : []));
        return;
      }
      const text = answerText(field, answer);
      if (field.kind !== 'text') target.setAttribute('aria-label', t('web_option_value', label, text || t('form_no_answer')));
      // A blank option stands for no answer: nothing is written on the page for it.
      const lines = field.kind === 'text' ? [text] : text.split('\n').slice(0, field.kind === 'list' ? PAGE_LINES : 1);
      target.style.setProperty('--lines', lines.length);
      target.replaceChildren(...(drawn && text ? lines.map((line) => h('bdi', null, line)) : []));
    },
  };
}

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
    // Down the page, then from its left: the order of the Tab key and of the list.
    const widgets = [...(pages.get(index) ?? [])].sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left);
    const rows = [];
    const updates = new Map();
    const value = (field) => changes.get(field.id) ?? field.original;
    const change = (field, next) => {
      if (sameAnswer(next, field.original)) changes.delete(field.id);
      else changes.set(field.id, next);
      for (const update of updates.get(field)) update(next);
      refresh();
    };

    async function open(field, opener) {
      // Not every browser focuses a button on a tap, and the focus goes back to it afterwards.
      opener.focus({ preventScroll: true });
      const label = fieldLabel(field);
      const next = field.kind === 'text'
        ? await textDialog(field, label, value(field), (text) => engine.formText(field, text))
        : await pickDialog(field, label, value(field));
      if (next && !controller.signal.aborted) change(field, next);
    }

    const targets = [];
    for (const { field, box } of widgets) {
      // The list offers a large tap target for each distinct field, even on a dense form.
      if (!updates.has(field)) {
        const { row, show } = fieldRow(field, {
          tick: () => change(field, tapped(field, value(field), 0)),
          open: (opener) => open(field, opener),
        });
        updates.set(field, [show]);
        rows.push(row);
      }
      const { target, show } = pageWidget(field, box, (opener) => {
        if (isButtons(field)) change(field, tapped(field, value(field), box.option));
        else open(field, opener);
      });
      updates.get(field).push((answer) => show(answer, changes.has(field.id)));
      targets.push(target);
    }
    for (const [field, actions] of updates) for (const update of actions) update(value(field));
    list.replaceChildren(rows.length ? sheet({ divided: true, inset: 16, content: rows }) : wellNote(t('form_no_fields_here')));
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
    const leftOut = info.leftOut ? note(tp('form_left_out', info.leftOut)) : null;
    if (info.xfa || !info.fields.length) {
      column.replaceChildren(wellNote(t(info.xfa ? 'form_xfa' : 'form_none')), ...(leftOut ? [leftOut] : []));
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
    column.append(note(t('form_hint')));
    if (leftOut) column.append(leftOut);
    column.append(heading);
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
  // 'reorganize' for the count of a list's picks, 'document-info' for the signed note.
  await Promise.all([loadStrings('document-info'), loadStrings('reorganize'), stripStyles()]);
  return mountPdfTool(ctx, {
    id: 'fill-form', namespace: 'fill-form', action: 'web_pdf_document_info_action',
    css: new URL('./fill-form.css', import.meta.url),
    engine: () => import('../../engine/fill-form.js'),
    defaultName: (src, engine) => engine.defaultFilledName(src.name),
    build,
  });
}
