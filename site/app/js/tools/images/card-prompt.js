// The ID card flow's prompt (IdCardScreen.kt): what to do for the side asked for, and buttons that
// take a photo of it with the phone's camera app (a picker on computers) or choose an image of it.
// The ✕ ends the flow: on the front's prompt it cancels, on the back's it keeps the card with its
// front alone, as No back side does. While the side's photo or image is being added and its page
// looked for, the two buttons wait and a line says so; ending the flow stays possible.
import { h, announce } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { icon } from '../../core/icons.js';
import { topBar, button } from '../../core/ui.js';

/**
 * @param {object} o
 * @param {import('./model.js').ImagesModel} o.model  its `card` is the flow (see the model)
 * @param {{ takePhoto(), chooseImage(), end() }} o.actions  call takePhoto and chooseImage from a click
 * @returns {{ el, update(), focus(), back(), destroy() }}
 */
export function createCardPrompt({ model, actions }) {
  /** The side's photo or image is on its way, or its page being looked for. */
  const busy = () => model.cameraOpen || model.openingCrop || model.pending > model.cropping.size;
  // The side asked for, kept until its crop screen has come: the model already wants the back once
  // the front is in, a moment before.
  let side = model.card?.side ?? 'front';
  let shown = null;

  const bar = topBar({ title: t('card_title'), onBack: () => actions.end() });
  // A ✕, not an arrow: it ends the flow (the kit's bar has only the arrow).
  bar.back.querySelector('.icon')?.replaceWith(icon('close', { size: 24 }));

  const glyph = h('div', { class: 'ui-blank images-card-blank', 'aria-hidden': 'true' });
  const heading = h('h2', { class: 'images-card-heading' });
  const hint = h('p', { class: 'images-card-hint' });
  const note = h('p', { class: 'images-card-note' }, t('card_note'));
  // Off while the side is on its way (aria-disabled, so the focus stays on the button pressed).
  const ready = (fn) => (e) => { if (e.currentTarget.getAttribute('aria-disabled') !== 'true') fn(); };
  const take = button({ label: t('add_from_camera'), icon: 'photo_camera', variant: 'filled', onClick: ready(() => actions.takePhoto()) });
  const choose = button({ label: t('card_choose_image'), icon: 'photo_library', variant: 'outlined', onClick: ready(() => actions.chooseImage()) });
  const noBack = button({ label: t('card_no_back'), variant: 'outlined', onClick: () => actions.end() });
  // Room kept for the line, so the buttons stay where they are when it shows.
  const ring = h('span', { class: 'images-spinner images-spinner--tiny images-card-ring', 'aria-hidden': 'true' });
  const adding = h('span', { class: 'images-card-adding-text' });
  const status = h('p', { class: 'images-card-status', 'aria-live': 'polite' }, ring, adding);
  const body = h('div', { class: 'images-card-body' },
    glyph, heading, hint, note,
    h('div', { class: 'images-card-buttons' }, take, choose, noBack),
    status);
  const el = h('div', { class: 'images-card-prompt' }, bar, h('main', { class: 'images-card-main' }, body));

  function drawSide() {
    if (shown === side) return;
    shown = side;
    const front = side === 'front';
    glyph.replaceChildren(icon(front ? 'badge' : 'credit_card', { size: 32 }));
    heading.textContent = t(front ? 'card_front' : 'card_back');
    hint.textContent = t(front ? 'card_front_hint' : 'card_back_hint');
    note.hidden = !front;
    noBack.hidden = front;
    bar.back.setLabel(t(front ? 'cancel' : 'card_no_back'));
  }

  function update() {
    const waiting = busy();
    if (!waiting && model.card) side = model.card.side;
    drawSide();
    for (const b of [take, choose]) {
      if (waiting) b.setAttribute('aria-disabled', 'true');
      else b.removeAttribute('aria-disabled');
    }
    el.classList.toggle('is-busy', waiting);
    const text = waiting ? t('card_adding') : '';
    if (adding.textContent !== text) adding.textContent = text;
  }

  update();
  return {
    el,
    update,
    /** The title takes the focus, and the pane is named: "ID card, Front side". */
    focus() {
      const title = bar.querySelector('h1');
      title.setAttribute('tabindex', '-1');
      title.focus({ preventScroll: true });
      announce(t('scan_pane_title', t('card_title'), heading.textContent));
    },
    back: () => actions.end(),
    destroy() {},
  };
}
