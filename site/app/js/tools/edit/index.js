// Edit PDF is the reader's Annotate now, as in the app since 2.0.0: its address opens the reader in
// Annotate (#/tool/reader?annotate=1), with the PDF handed over if there is one, in place of this
// screen. core/tools.js leads #/tool/edit there itself (MOVED_TOOLS); this module answers for a
// page of the app that still loads it (a service worker's copy kept from before).
// The Annotate panel is panel.js; the reader's Annotate screen is tools/reader/annotate.js.

/** Opens the reader in Annotate in this screen's place. */
export function mount(ctx) {
  ctx.navigate('/tool/reader?annotate=1', {
    ...(ctx.files?.length ? { files: ctx.files } : {}),
    ...(ctx.from ? { from: ctx.from } : {}),
    replace: true,
  });
  return {};
}
