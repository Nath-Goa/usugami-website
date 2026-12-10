// What a PDF would keep of things Redact PDF takes out, because something that stays still leads to
// them (the app's Leftovers). Taking an entry out of the catalog removes one way to what it held; a
// link on a page that stays can be another (to the tags, by a structure destination; to an article,
// by its action; to a page another app cut out of the PDF, by a destination). Saving writes all
// that can still be reached, so what goes is emptied where it is, as the comments and fields of a
// redacted page are: whatever still leads there finds nothing.
import {
  N, get, getName, resolve, textOf, nameOf, PDFDict, PDFArray, PDFStream, PDFString, PDFHexString, PDFName, PDFNull,
} from './objects.js';

/** What the tags are made of, where it says what it is: the tree, its elements, and what says which part of a page or which comment one is. */
const TAG_TYPES = new Set(['StructTreeRoot', 'StructElem', 'MCR', 'OBJR']);
/** What only the root of the tags has. */
const ROOT_KEYS = ['K', 'ParentTree', 'IDTree', 'RoleMap', 'ClassMap'];

/** The jumps that name where they lead: in this PDF, in another, in one kept inside. */
const GO_TO = new Set(['GoTo', 'GoToR', 'GoToE']);
/** The actions that play a sound, a film or other media in a comment, and what of it they hold themselves. */
const PLAYING = new Set(['Rendition', 'RichMediaExecute']);
const PLAYED = ['R', 'AN', 'TI', 'TA'];
/** The actions that open or read a file, and where a file specification keeps the file itself. */
const OPENING = new Set(['Launch', 'GoToR', 'GoToE', 'ImportData', 'SubmitForm']);
const KEPT_INSIDE = ['EF', 'RF'];
/** What a file specification has: the file's names, or the file itself. */
const FILE_KEYS = ['F', 'UF', 'EF', 'RF'];

const isPlainDict = (o) => o instanceof PDFDict;

/** Empties `dict` where it is. */
function clear(dict) {
  for (const key of dict.keys()) dict.delete(key);
}

/** Whether `dict` has `key`, whatever it holds. */
const has = (dict, key) => dict.has(N(key));

/**
 * Empties the tags for screen readers under `root` (the catalog's /StructTreeRoot): every element,
 * with its title, its alternate and actual text and the files attached to it, and what says which
 * part of a page it is. Only the tree itself is walked, down its /K: not the pages, pictures and
 * comments the tags are about (/Pg, /Stm, /Obj), which are left alone.
 */
export function emptyTags(ctx, root) {
  const seen = new Set();
  const top = resolve(ctx, root);
  const pending = top === undefined ? [] : [top];
  while (pending.length) {
    const item = resolve(ctx, pending.pop());
    if (item instanceof PDFArray) {
      if (seen.has(item)) continue;
      seen.add(item);
      for (let i = 0; i < item.size(); i++) pending.push(item.get(i));
    } else if (isPlainDict(item)) {
      if (seen.has(item)) continue;
      seen.add(item);
      // Only what the tags are made of: a damaged tree may lead to a page or a comment where an
      // element should be (a comment needn't say what it is, but has a /Subtype, which no tag has).
      const type = getName(item, 'Type');
      if (has(item, 'Subtype') || (type !== null && !TAG_TYPES.has(type))) continue;
      // One that doesn't say what it is must at least have what every element has, its kind (/S,
      // a name) and the element above it (/P): a damaged tree may lead to a list of resources, a
      // graphics state, an action or a border, some of which have an /S of their own. The root
      // must then have something only the root of the tags has.
      if (!has(item, 'Type')) {
        const marked = item === top ? ROOT_KEYS.some((key) => has(item, key))
          : get(item, 'S') instanceof PDFName && isPlainDict(get(item, 'P'));
        if (!marked) continue;
      }
      const kids = item.get(N('K'));
      if (kids !== undefined) pending.push(kids);
      clear(item);
    }
  }
}

/** Whether `item` is a part of an article: it says so, or it says nothing and has a part's place on a page. */
function isBead(item) {
  if (!isPlainDict(item)) return false;
  const type = getName(item, 'Type');
  return type !== null ? type === 'Bead' : get(item, 'R') instanceof PDFArray;
}

/**
 * Empties the article `thread` and the part `bead`, with every article and part those lead to: a
 * part names its article (/T), the parts before and after it (/V, /N), round to where they start
 * again. One list of work for both, however long the chain. An article or a part needn't say what
 * it is (/Type), but then it must have what every one has: a part its place on a page (/R), an
 * article its first part (/F, which is such a part). A damaged link may lead to something else (a
 * function has an /N, a comment an /F, a look an /R), which stays as it is.
 */
function emptyArticles(ctx, thread, bead, seen) {
  const articles = [];
  const parts = [];
  if (thread !== undefined) articles.push(thread);
  if (bead !== undefined) parts.push(bead);
  while (articles.length || parts.length) {
    if (parts.length) {
      const part = resolve(ctx, parts.pop());
      if (!isBead(part) || seen.has(part)) continue;
      seen.add(part);
      for (const key of ['N', 'V']) {
        const v = part.get(N(key));
        if (v !== undefined) parts.push(v);
      }
      const of = part.get(N('T'));
      if (of !== undefined) articles.push(of);
      clear(part);
      continue;
    }
    const article = resolve(ctx, articles.pop());
    if (!isPlainDict(article)) continue;
    const type = getName(article, 'Type');
    if ((type !== null && type !== 'Thread') || (type === null && !isBead(get(article, 'F')))) continue;
    if (seen.has(article)) continue;
    seen.add(article);
    const info = get(article, 'I');
    if (isPlainDict(info)) clear(info);
    const first = article.get(N('F'));
    if (first !== undefined) parts.push(first);
    clear(article);
  }
}

/**
 * Empties the articles in `threads` (the catalog's /Threads): each with its title, author, subject
 * and keywords, and each of its parts (beads), which say where on which page a column of it is.
 */
export function emptyThreads(ctx, threads) {
  const list = resolve(ctx, threads);
  if (!(list instanceof PDFArray)) return;
  const seen = new Set();
  for (let i = 0; i < list.size(); i++) emptyArticles(ctx, list.get(i), undefined, seen);
}

/**
 * What became of the PDF's named destinations, for sweep. Those that led to a redacted page went:
 * each name, as a text (`strings`, of the name tree) or as a name (`names`, of the older list),
 * with the page it led to (its reference), if that is one of `redacted` (and null for a page that
 * is none of the PDF's any more). Those that stay have names that say nothing (`movedStrings`,
 * `movedNames`: the old name and the new, see name-cleanup.js).
 */
export class Renamed {
  constructor(ctx, redacted) {
    this.ctx = ctx;
    this.redacted = redacted;
    this.strings = new Map();
    this.names = new Map();
    this.movedStrings = new Map();
    this.movedNames = new Map();
  }

  /**
   * What takes the place of `destination` (a link's /Dest, a jump's /D), if it must change: the
   * page alone, the destination's new name, or nothing (for a name that leads nowhere). A text
   * names a destination of the name tree and a name one of the older list; where it isn't in its
   * own, viewers look in the other, and so is it here. Returns undefined when it stays, else
   * { destination } (null: take the entry out).
   */
  instead(destination) {
    const ctx = this.ctx;
    let text;
    const isText = destination instanceof PDFString || destination instanceof PDFHexString;
    if (isText) text = textOf(destination);
    else if (destination instanceof PDFName) text = nameOf(destination);
    else if (destination instanceof PDFArray) {
      // Where on a redacted page a link led (a heading's place, how far in) goes as well.
      if (!this.placed(destination)) return undefined;
      const page = destination.get(0);
      return this.redacted.has(resolve(ctx, page)) ? { destination: this.whole(page) } : undefined;
    } else return undefined;
    if (text === null) return undefined;
    // Its own list first, whole: the same name may be in both, for different places.
    for (const own of isText ? [true, false] : [false, true]) {
      const gone = own ? this.strings : this.names;
      if (gone.has(text)) {
        const page = gone.get(text);
        return { destination: page ? this.whole(page) : null };
      }
      const fresh = (own ? this.movedStrings : this.movedNames).get(text);
      if (fresh !== undefined) return { destination: own ? PDFString.of(fresh) : PDFName.of(fresh) };
    }
    // A name no list has leads nowhere, and may be the heading of a page all the same (the links
    // of a PDF another app split, which kept them and dropped the list): it goes.
    return { destination: null };
  }

  /** Whether `destination` says where on its page it leads: anything but the whole page. */
  placed(destination) {
    for (let i = 2; i < destination.size(); i++) {
      const part = resolve(this.ctx, destination.get(i));
      if (part !== undefined && part !== PDFNull) return true;
    }
    return false;
  }

  /** `page` (its reference) as a destination that says no place on it: /XYZ with nothing set. */
  whole(page) {
    return this.ctx.obj([page, N('XYZ'), null, null, null]);
  }
}

/**
 * Looks through everything `catalog` still leads to, once the rest of the redaction is done:
 * - a page that isn't one of the PDF's pages (`pages`: its pages and the tree they are listed in),
 *   such as one another app cut out, or hid as a template, and a bookmark, a link or a form field
 *   still leads to, is emptied: it had all its text and pictures, where no box could be drawn on it;
 * - a link's structure destination (/SD), which leads to a tag, goes (the link still jumps by its
 *   own destination), and so do the article an action opens and its parts;
 * - a link or a jump to a redacted page by the name of a place there (`renamed`) leads to the page
 *   instead: the name can repeat a heading; so does one to a place on such a page; and one to a
 *   place that stays jumps by its new name;
 * - the files attached to a picture or a form (/AF) go, as those attached to pages and comments
 *   do, and so do those attached to a marked part of a page's content (an entry of a list of
 *   resources' /Properties that is a bare list of files, or a named list's /MCAF), a file kept
 *   inside an action that opens or jumps into it, and the sound or film an action plays in a
 *   comment that went with its page.
 * Returns whether a web link that stays gives its address as only a part of one, to be read after
 * the catalog's base address (/URI), which is then still needed.
 */
export function sweep(ctx, catalog, pages, renamed) {
  let relative = false;
  const threads = new Set();
  const seen = new Set();
  const pending = [catalog];
  while (pending.length) {
    const item = resolve(ctx, pending.pop());
    if (item instanceof PDFArray) {
      if (seen.has(item)) continue;
      seen.add(item);
      for (let i = 0; i < item.size(); i++) pending.push(item.get(i));
      continue;
    }
    const stream = item instanceof PDFStream;
    const dict = stream ? item.dict : item;
    if (!isPlainDict(dict) || seen.has(dict)) continue;
    seen.add(dict);
    const type = getName(dict, 'Type');
    if (!stream && (type === 'Page' || type === 'Pages' || type === 'Template') && !pages.has(dict)) {
      clear(dict);
      continue;
    }
    const action = getName(dict, 'S');
    if (GO_TO.has(action) || get(dict, 'D') instanceof PDFArray) dict.delete(N('SD'));
    // A jump within this PDF: one into another file names a place there.
    if (action === 'GoTo') replace(dict, 'D', renamed);
    if (getName(dict, 'Subtype') === 'Link') replace(dict, 'Dest', renamed);
    if (action === 'Thread') {
      emptyArticles(ctx, dict.get(N('D')), undefined, threads);
      emptyArticles(ctx, undefined, dict.get(N('B')), threads);
    }
    if (action === 'URI') {
      const address = textOf(get(dict, 'URI'));
      if (address !== null && isRelative(address)) relative = true;
    }
    if (PLAYING.has(action) && !stream) {
      const target = get(dict, action === 'Rendition' ? 'AN' : 'TA');
      if (isPlainDict(target) && target.keys().length === 0) for (const key of PLAYED) dict.delete(N(key));
    }
    if (OPENING.has(action)) {
      const file = get(dict, 'F');
      if (isPlainDict(file)) for (const key of KEPT_INSIDE) file.delete(N(key));
    }
    if (stream) {
      const subtype = getName(dict, 'Subtype');
      if (subtype === 'Image' || subtype === 'Form' || has(dict, 'PatternType')) dict.delete(N('AF'));
    }
    // Only the files are taken out of such a list: whatever else an entry holds stays as it is.
    const lists = get(dict, 'Properties');
    if (isPlainDict(lists)) {
      for (const entry of lists.values()) {
        const list = resolve(ctx, entry);
        if (list instanceof PDFArray) {
          for (let i = list.size() - 1; i >= 0; i--) if (isFile(resolve(ctx, list.get(i)))) list.remove(i);
        } else if (isPlainDict(list)) list.delete(N('MCAF'));
      }
    }
    for (const value of dict.values()) pending.push(value);
  }
  return relative;
}

function replace(holder, key, renamed) {
  const raw = holder.get(N(key));
  const change = renamed.instead(resolve(renamed.ctx, raw));
  if (!change) return;
  if (change.destination === null) holder.delete(N(key));
  else holder.set(N(key), change.destination);
}

/** The page tree under `root` (the catalog's /Pages): every node and every page it lists, down its /Kids. */
export function pageTree(ctx, root) {
  const nodes = new Set();
  const pending = [];
  if (root !== undefined) pending.push(root);
  while (pending.length) {
    const node = resolve(ctx, pending.pop());
    if (!isPlainDict(node) || nodes.has(node)) continue;
    nodes.add(node);
    const kids = get(node, 'Kids');
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) pending.push(kids.get(i));
  }
  return nodes;
}

/**
 * Takes the list of resources (/Resources) off every node of the page tree (`tree`: its nodes and
 * pages) that none of `staying` takes its resources from. A page without a list of its own takes
 * the one of the nearest node above it that has one; a page turned into a picture has its own,
 * and so needs none.
 */
export function dropUnusedTreeResources(tree, staying) {
  const needed = new Set();
  for (const page of staying) {
    if (get(page, 'Resources') !== undefined) continue;
    let node = get(page, 'Parent');
    // Every node up to the one whose list it is: a damaged tree may give the nearest no list a viewer accepts.
    for (let depth = 0; isPlainDict(node) && depth < 64; depth++) {
      needed.add(node);
      node = get(node, 'Parent');
    }
  }
  for (const node of tree) {
    if (!isPlainDict(node) || needed.has(node)) continue;
    const type = getName(node, 'Type');
    if (type === 'Pages' || (type === null && has(node, 'Kids'))) node.delete(N('Resources'));
  }
}

/** Whether `address` is only a part of a web address: one that doesn't start with a scheme (https:, mailto:, …). */
function isRelative(address) {
  const colon = address.indexOf(':');
  if (colon <= 0) return true;
  // Letter by letter, as the app reads them (UTF-16 units: half a pair is no letter).
  const letter = (c) => /^\p{L}$/u.test(c);
  const scheme = (c) => letter(c) || /^\p{Nd}$/u.test(c) || c === '+' || c === '-' || c === '.';
  for (let i = 0; i < colon; i++) if (!scheme(address[i])) return true;
  return !letter(address[0]);
}

/** Whether `item` is a file specification: it says so, or names a file or holds one. */
function isFile(item) {
  return isPlainDict(item) && (getName(item, 'Type') === 'Filespec' || FILE_KEYS.some((key) => has(item, key)));
}
