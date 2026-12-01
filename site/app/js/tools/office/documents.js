// Documents to PDF's picking and sorting (the app's DocumentSorter and DocumentPicks): one picker
// for Word, PowerPoint, Excel and EPUB files together; of the files picked, those of the kind most
// of them are go to that kind's converter, and the others are named and left out, as for files
// shared to the app.
import { tp } from '../../core/i18n.js';
import { ACCEPT, fileKind, chosenKind } from '../../core/files.js';
import { listOfNames } from '../../core/names.js';
import { snackbar } from '../../core/ui.js';

/** The converter (engine/office/kinds.js's kind) for each kind of file core/files.js tells apart. */
export const CONVERTER_OF = Object.freeze({ docx: 'word', pptx: 'powerpoint', xlsx: 'excel', epub: 'epub' });

/**
 * What the picker offers: the types the four converters' own pickers offer, joined
 * (DocumentSorter.pickerTypes). On Android that is also "binary data", as files.js offers it for
 * EPUB files there: some file providers don't know EPUB. Home's Documents to PDF card picks with
 * the same list (screens/home.js).
 * @param {string} [userAgent]
 */
export function documentsAccept(userAgent = globalThis.navigator?.userAgent ?? '') {
  const types = Object.keys(CONVERTER_OF).map((kind) => ACCEPT[kind]);
  if (/Android/i.test(userAgent)) types.push('application/octet-stream');
  return types.join(',');
}

/** The converter a file is for ('word', 'powerpoint', 'excel' or 'epub'), or null for none. */
export function converterOf(item) {
  let kind = 'other';
  try {
    kind = fileKind(item);
  } catch {
    kind = 'other';
  }
  return CONVERTER_OF[kind] ?? null;
}

/**
 * Sorts files as DocumentSorter.sort does: `kind`, the converter the kind most of them are opens
 * (Word before PowerPoint before EPUB before Excel when as many are of two kinds; null when none is
 * of these kinds), and its files in their order (`taken`); by name, those of none of these kinds
 * (`unsupported`, PDFs and images too) and those of another of them (`otherKind`), left out.
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} [nameOf]
 * @returns {{ kind: 'word'|'powerpoint'|'excel'|'epub'|null, taken: T[], unsupported: string[], otherKind: string[] }}
 */
export function sortDocuments(items, nameOf = (item) => item?.name ?? '') {
  const kinds = items.map(converterOf);
  // core/files.js's order of kinds: Word, PowerPoint, EPUB, then Excel (SharedKind's).
  const fileKinds = Object.fromEntries(Object.entries(CONVERTER_OF).map(([file, converter]) => [converter, file]));
  const chosen = chosenKind(kinds.filter(Boolean).map((k) => fileKinds[k]));
  const kind = chosen ? CONVERTER_OF[chosen] : null;
  const taken = [];
  const unsupported = [];
  const otherKind = [];
  items.forEach((item, i) => {
    if (!kinds[i]) unsupported.push(nameOf(item));
    else if (kinds[i] === kind) taken.push(item);
    else otherKind.push(nameOf(item));
  });
  return { kind, taken, unsupported, otherKind };
}

/** Says which files were left out, and why, in the order a share says them (MainViewModel.pickDocuments). */
export function sayLeftOut({ unsupported = [], otherKind = [] }) {
  if (unsupported.length) snackbar(tp('share_unsupported', unsupported.length, unsupported.length, listOfNames(unsupported)));
  if (otherKind.length) snackbar(tp('share_other_kind', otherKind.length, otherKind.length, listOfNames(otherKind)));
}
