// Images to PDF's editor (EditorScreen.kt, Options.kt's OptionsRow): the pages with live previews,
// the page size, orientation and margin chips over them, Sort and Remove all in the bar, and Add
// images and Convert to PDF at the bottom; before the first image, a screen with Photos, Files and
// Take photo. On computers, images can also be dropped on it or pasted. An ID card's two sides are
// one page (one tile), which it counts, sorts and moves as one; the bar's line counts images.
import { h } from '../../core/dom.js';
import { t, tp, tWeb } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { topBar, button, dropdown, linearProgress, bottomBar, menu, alertDialog, dropZone, fadeEdges } from '../../core/ui.js';
import { pageList } from './page-list.js';

/** The page size, orientation and margin choices, in the app's order (PageSize, PageOrientation, Margin). */
export const PAGE_SIZE_OPTIONS = [
  { value: 'fit', label: 'size_fit', short: 'size_fit_short' },
  { value: 'a4', label: 'size_a4' },
  { value: 'letter', label: 'size_letter' },
  { value: 'legal', label: 'size_legal' },
  { value: 'a3', label: 'size_a3' },
  { value: 'a5', label: 'size_a5' },
];
export const ORIENTATION_OPTIONS = [
  { value: 'auto', label: 'orientation_auto' },
  { value: 'portrait', label: 'orientation_portrait' },
  { value: 'landscape', label: 'orientation_landscape' },
];
export const MARGIN_OPTIONS = [
  { value: 'none', label: 'margin_none' },
  { value: 'small', label: 'margin_small' },
  { value: 'big', label: 'margin_big' },
];

const translated = (options) => options.map((o) => ({ value: o.value, label: t(o.label), short: o.short ? t(o.short) : undefined }));

/** Whether a mouse (or pen) is what points here, so the hint speaks of dragging rather than long presses. */
const finePointer = () => window.matchMedia?.('(pointer: fine)').matches;

/**
 * @param {object} o
 * @param {import('./model.js').ImagesModel} o.model
 * @param {{ back(), addPhotos(), addFiles(), takePhoto(), convert(), files(items), addCardBack(card) }} o.actions
 * @returns {{ el: HTMLElement, update(), attach(), detach(), focusAfterCrop(id), destroy() }}
 */
export function createEditor({ model, actions }) {
  const bar = topBar({
    title: t('web_editor_title'),
    onBack: () => actions.back(),
    actions: [
      { icon: 'sort', label: t('sort'), onClick: () => sortMenu() },
      { icon: 'delete_sweep', label: t('clear_all'), onClick: () => confirmClear() },
    ],
  });
  const [sortButton, clearButton] = bar.actions;
  sortButton.setAttribute('aria-haspopup', 'menu');
  sortButton.setAttribute('aria-expanded', 'false');

  const progress = linearProgress({ value: null, label: t('adding_images') });
  progress.classList.add('images-import-progress');

  // ---- Options ----
  const sizeChip = dropdown({
    label: t('option_page_size'), options: translated(PAGE_SIZE_OPTIONS), value: model.layout.pageSize,
    onChange: (v) => model.setLayout({ ...model.layout, pageSize: v }),
  });
  const orientationChip = dropdown({
    label: t('option_orientation'), options: translated(ORIENTATION_OPTIONS), value: model.layout.orientation,
    onChange: (v) => model.setLayout({ ...model.layout, orientation: v }),
  });
  const marginChip = dropdown({
    label: t('option_margin'), options: translated(MARGIN_OPTIONS), value: model.layout.margin,
    onChange: (v) => model.setLayout({ ...model.layout, margin: v }),
  });
  const options = h('div', { class: 'images-options' }, sizeChip, orientationChip, marginChip);
  // Its edges fade where more of it lies beyond them (OptionsRow's fadingEdges); it lies on a band
  // of the ground that stays under the top bar, 4 px above and below its chips' 48 px.
  fadeEdges(options);
  const optionsBar = h('div', { class: 'images-options-bar' }, options);

  // ---- Pages ----
  const hint = h('p', { class: 'images-reorder-hint' });
  const pages = pageList({
    onCrop: (id) => { lastCropped = id; model.openCrop(id); },
    onRotate: (id, degrees) => model.rotate(id, degrees),
    onRemove: (id) => removePage(id),
    onAddCardBack: (card) => { lastAddBack = card; actions.addCardBack(card); },
    onMove: (from, to) => model.move(from, to),
    onAddMore: (anchor) => addMenu(anchor),
  });
  const content = h('div', { class: 'images-content' }, optionsBar, hint, pages);

  // ---- Before the first image ----
  const emptyTitle = h('h2', { class: 'images-empty-title' });
  // Off while images are being added (aria-disabled, so the focus stays on the button pressed).
  const ready = (fn) => (e) => { if (e.currentTarget.getAttribute('aria-disabled') !== 'true') fn(); };
  const photosButton = button({ label: t('add_from_photos'), icon: 'photo_library', variant: 'filled', onClick: ready(() => actions.addPhotos()) });
  const filesButton = button({ label: t('web_add_from_files'), icon: 'folder_open', variant: 'outlined', onClick: ready(() => actions.addFiles()) });
  const cameraButton = button({ label: t('add_from_camera'), icon: 'photo_camera', variant: 'outlined', onClick: ready(() => actions.takePhoto()) });
  const empty = h('div', { class: 'images-empty' },
    // The dashed blank sheet where the pages will go (BlankSheet), 88 x 112.
    h('div', { class: 'ui-blank ui-blank--picture images-empty-icon', 'aria-hidden': 'true' }, icon('add_photo_alternate', { size: 32 })),
    emptyTitle,
    h('p', { class: 'images-empty-body' }, tWeb('empty_body')),
    h('div', { class: 'images-empty-buttons' }, photosButton, filesButton, cameraButton),
    h('p', { class: 'images-empty-hint' }, tWeb('empty_share_hint')));

  // ---- Bottom bar ----
  const addButton = button({ label: t('add_images'), icon: 'add', variant: 'outlined', cls: 'images-add-button', onClick: () => addMenu(addButton) });
  addButton.setAttribute('aria-haspopup', 'menu');
  addButton.setAttribute('aria-expanded', 'false');
  const convertButton = button({ label: t('convert'), icon: 'picture_as_pdf', variant: 'filled', cls: 'images-convert-button', onClick: () => actions.convert() });
  const bottom = bottomBar(addButton, convertButton);
  bottom.classList.add('images-bottombar');

  const main = h('main', { class: 'images-main' }, empty, content);
  const el = h('div', { class: 'images-editor' }, bar, progress, main, bottom);
  let lastCropped = null;
  /** The card whose Add back side was pressed, until the editor shows again. */
  let lastAddBack = null;
  let detachDrop = null;
  let wasEmpty = null;

  function addMenu(anchor) {
    menu(anchor, [
      { label: t('add_from_photos'), icon: 'photo_library', onClick: () => actions.addPhotos() },
      { label: t('web_add_from_files'), icon: 'folder_open', onClick: () => actions.addFiles() },
      { label: t('add_from_camera'), icon: 'photo_camera', onClick: () => actions.takePhoto() },
    ]);
  }

  function sortMenu() {
    menu(sortButton, [
      { label: t('sort_name_az'), onClick: () => model.sort('name_asc') },
      { label: t('sort_name_za'), onClick: () => model.sort('name_desc') },
      { label: t('sort_reverse'), onClick: () => model.sort('reverse') },
    ]);
  }

  /**
   * Remove all asks first (EditorScreen's confirmClear, whose Remove all is a danger button: the
   * error colour, the focus starting on Keep). The button pressed goes with the pages, so the focus
   * lands on the screen's heading, as on a screen opened.
   */
  async function confirmClear() {
    if (!model.items.length) return;
    const ok = await alertDialog({ title: t('clear_title'), message: t('discard_body'), confirm: t('clear_all'), dismiss: t('keep'), destructive: true });
    if (!ok) return;
    model.clearAll();
    const heading = bar.querySelector('h1');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  /** Removes the page that holds image id: that image, or both sides of an ID card. */
  function removePage(id) {
    const index = model.pages().findIndex((page) => page.some((i) => i.id === id));
    model.removePage(id);
    // The focus goes on to the next page's Remove, or the one before, as a list does.
    queueMicrotask(() => {
      const left = model.pages();
      const next = left[Math.min(index, left.length - 1)];
      if (next) pages.focusPage(next[0].id, 'remove');
      else if (!content.hidden) pages.focusAddMore();
    });
  }

  function update() {
    const items = model.items;
    // An ID card's two sides are one page: the bar counts images, the rest pages.
    const pageGroups = model.pages();
    const isEmpty = items.length === 0;
    const importing = model.pending > 0;
    bar.setSubtitle(isEmpty ? null : tp('image_count', items.length));
    sortButton.hidden = pageGroups.length < 2;
    clearButton.hidden = isEmpty;
    progress.hidden = !importing;
    empty.hidden = !isEmpty;
    content.hidden = isEmpty;
    bottom.hidden = isEmpty;
    el.classList.toggle('is-empty', isEmpty);
    emptyTitle.textContent = t(importing ? 'adding_images' : 'empty_title');
    for (const b of [photosButton, filesButton, cameraButton]) {
      if (importing) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    }
    convertButton.disabled = importing;
    hint.hidden = pageGroups.length < 2;
    hint.textContent = finePointer() ? t('web_reorder_hint_mouse') : t('reorder_hint');
    const fit = model.layout.pageSize === 'fit';
    sizeChip.setValue(model.layout.pageSize);
    orientationChip.setValue(model.layout.orientation);
    orientationChip.setDisabled(fit, fit ? t('orientation_fit_note') : null);
    marginChip.setValue(model.layout.margin);
    pages.update(pageGroups, { layout: model.layout, cropping: model.cropping });
    if (wasEmpty === true && !isEmpty && el.isConnected) {
      // The pages start at their top, under the chips, as the app's new grid does (the empty
      // screen may have been scrolled to reach its buttons).
      window.scrollTo(0, 0);
      // The button pressed has gone with the empty screen: the focus goes to the first page.
      const focused = document.activeElement;
      if (focused && el.contains(focused) && focused.closest('.images-empty')) pages.focusPage(items[0].id, 'handle');
    }
    wasEmpty = isEmpty;
  }

  return {
    el,
    update,
    /** On screen: it takes dropped and pasted images. */
    attach() {
      detachDrop?.();
      detachDrop = dropZone(main, { accept: () => true, multiple: true, onFiles: (files) => actions.files(files) });
    },
    detach() {
      detachDrop?.();
      detachDrop = null;
    },
    /**
     * Back from the crop screen: the focus returns to the page's crop button; back from a card's
     * prompt that added no back (No back side), to that card's Add back side. Else false (the
     * caller focuses the heading).
     */
    focusAfterCrop() {
      const id = lastCropped;
      const card = lastAddBack;
      lastCropped = null;
      lastAddBack = null;
      if (id != null && pages.focusPage(id, 'crop')) return true;
      const front = card != null ? model.items.find((i) => i.card === card) : null;
      return !!front && pages.focusPage(front.id, 'addback');
    },
    destroy() {
      detachDrop?.();
      pages.destroy();
    },
  };
}
