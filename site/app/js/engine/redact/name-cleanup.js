// The names a PDF gives its layers, its page numbers and the places its links jump to, which no
// page shows (the app's NameCleanup): a viewer lists a layer's name in its layers panel, and writes
// a page label's prefix before the page's number ("Smith-12"); a place a link jumps to by name (a
// named destination) is often named after its heading. Each can say what a redacted page hid, and
// Find text reads none of them, so Redact PDF takes them all out, whatever they say. The layers,
// the numbering and the links go on working as they did.
import {
  N, get, getDict, getArray, getName, resolve, textOf, nameOf, PDFDict, PDFArray, PDFStream, PDFString,
  PDFHexString, PDFName,
} from './objects.js';

/** All a layer keeps: what kind it is, and when it shows (see USAGE_KEYS). */
const LAYER_KEYS = new Set(['Type', 'Name', 'Intent', 'Usage']);

/**
 * What a layer's /Usage keeps: when it shows (on the screen, printed, exported, at which zoom, in
 * which language) and which part of a page it is. Not who made it (/CreatorInfo) nor the people it
 * is meant for (/User), which are names.
 */
const USAGE_KEYS = new Set(['Export', 'Zoom', 'Print', 'View', 'Language', 'PageElement']);

/**
 * What a way of showing the layers (/D, and each of /Configs) keeps: which are on, off or locked,
 * how they are listed, and which go together. Not its own name nor who made it (/Name, /Creator).
 */
const CONFIG_KEYS = new Set(['BaseState', 'ON', 'OFF', 'Intent', 'Order', 'AS', 'ListMode', 'RBGroups', 'Locked']);

/** Takes out of `dict` every key `keep` doesn't have. */
function keepOnly(dict, keep) {
  for (const key of dict.keys()) if (!keep.has(nameOf(key))) dict.delete(key);
}

/** Takes out of `doc` every layer's name and all else it says in words, and every page label's prefix. */
export function forgetNames(doc) {
  const catalog = doc.catalog;
  layers(doc.context, catalog);
  labels(doc.context, getDict(catalog, 'PageLabels'), new Set(), 0);
}

/**
 * Names every layer "Layer 1", "Layer 2", … in the order the PDF lists them, and leaves each only
 * what makes it work (see LAYER_KEYS). So does every way of showing them, and the headings their
 * lists have between the layers become "Group 1", "Group 2", …: a heading taken out would put the
 * layers under it below the layer before them.
 *
 * A layer the PDF's own list leaves out is found too, wherever it is (a page's resources, a
 * picture, a comment), since its name is in the file all the same: everything the PDF holds is
 * looked through for them.
 */
function layers(ctx, catalog) {
  const properties = getDict(catalog, 'OCProperties');
  const found = [];
  const known = new Set();
  const listed = getArray(properties, 'OCGs');
  if (listed) {
    // Only a layer: a damaged list may name something else (a page, a group of layers), which stays as it is.
    for (let i = 0; i < listed.size(); i++) {
      const layer = resolve(ctx, listed.get(i));
      if (!(layer instanceof PDFDict)) continue;
      const type = getName(layer, 'Type');
      if (type !== null && type !== 'OCG') continue;
      if (!known.has(layer)) {
        known.add(layer);
        found.push(layer);
      }
    }
  }
  for (const layer of unlisted(ctx, catalog)) {
    if (!known.has(layer)) {
      known.add(layer);
      found.push(layer);
    }
  }
  found.forEach((layer, index) => {
    keepOnly(layer, LAYER_KEYS);
    layer.set(N('Name'), PDFString.of(`Layer ${index + 1}`));
    const usage = get(layer, 'Usage');
    if (usage instanceof PDFDict) keepOnly(usage, USAGE_KEYS);
    else if (usage !== undefined) layer.delete(N('Usage'));
  });
  if (!properties) return;
  for (const key of properties.keys()) if (!['OCGs', 'D', 'Configs'].includes(nameOf(key))) properties.delete(key);
  const configs = [];
  const shown = getDict(properties, 'D');
  if (shown) configs.push(shown);
  const others = getArray(properties, 'Configs');
  if (others) {
    for (let i = 0; i < others.size(); i++) {
      const config = resolve(ctx, others.get(i));
      if (config instanceof PDFDict) configs.push(config);
    }
  }
  let headings = 0;
  const seen = new Set();
  for (const config of configs) {
    if (seen.has(config)) continue;
    seen.add(config);
    keepOnly(config, CONFIG_KEYS);
    const pending = [];
    const order = getArray(config, 'Order');
    if (order) pending.push(order);
    while (pending.length) {
      const list = pending.pop();
      if (seen.has(list)) continue;
      seen.add(list);
      for (let i = 0; i < list.size(); i++) {
        const item = resolve(ctx, list.get(i));
        if (item instanceof PDFArray) pending.push(item);
        else if (item instanceof PDFString || item instanceof PDFHexString) list.set(i, PDFString.of(`Group ${++headings}`));
      }
    }
  }
}

/** Every layer (a dictionary of /Type /OCG) that anything `catalog` leads to holds. */
function unlisted(ctx, catalog) {
  const found = [];
  const seen = new Set();
  const pending = [catalog];
  while (pending.length) {
    const item = resolve(ctx, pending.pop());
    const dict = item instanceof PDFStream ? item.dict : item;
    if (dict instanceof PDFDict) {
      if (seen.has(dict)) continue;
      seen.add(dict);
      if (item instanceof PDFDict && getName(item, 'Type') === 'OCG') found.push(item);
      for (const value of dict.values()) pending.push(value);
    } else if (item instanceof PDFArray) {
      if (seen.has(item)) continue;
      seen.add(item);
      for (let i = 0; i < item.size(); i++) pending.push(item.get(i));
    }
  }
  return found;
}

/** Takes the prefix (/P) off every label under `node` of the page labels' tree (/Nums, and /Kids below it). */
function labels(ctx, node, seen, depth) {
  if (!(node instanceof PDFDict) || depth > 32 || seen.has(node)) return;
  seen.add(node);
  const nums = getArray(node, 'Nums');
  if (nums) {
    for (let i = 0; i < nums.size(); i++) {
      const label = resolve(ctx, nums.get(i));
      if (label instanceof PDFDict) label.delete(N('P'));
    }
  }
  const kids = getArray(node, 'Kids');
  if (kids) for (let i = 0; i < kids.size(); i++) labels(ctx, resolve(ctx, kids.get(i)), seen, depth + 1);
}

/**
 * Gives every named destination of `catalog` a name that says nothing ("d0000001", …): those of the
 * name tree in the order it lists them, so that it stays sorted by name as a viewer needs it, with
 * each node's first and last name (/Limits) set again; then those of the older list (/Dests).
 * `renamed` (leftovers.js' Renamed) is told each new name, for the links that jump by the old one
 * (see leftovers.js' sweep). Called once the destinations that lead to redacted pages are out.
 */
export function renameDestinations(ctx, catalog, renamed) {
  let count = 0;
  const next = () => `d${String(++count).padStart(7, '0')}`;
  const seen = new Set();
  const rename = (node, root, depth) => {
    if (depth > 64 || seen.has(node)) return null;
    seen.add(node);
    let first = null;
    let last = null;
    const pairs = getArray(node, 'Names');
    if (pairs) {
      for (let i = 0; i + 1 < pairs.size(); i += 2) {
        const name = next();
        const fresh = PDFString.of(name);
        const old = textOf(resolve(ctx, pairs.get(i)));
        if (old !== null && !renamed.movedStrings.has(old)) renamed.movedStrings.set(old, name);
        pairs.set(i, fresh);
        first = first ?? fresh;
        last = fresh;
      }
    }
    const kids = getArray(node, 'Kids');
    if (kids) {
      for (let i = 0; i < kids.size(); i++) {
        const kid = resolve(ctx, kids.get(i));
        const range = kid instanceof PDFDict ? rename(kid, false, depth + 1) : null;
        if (!range) continue;
        first = first ?? range[0];
        last = range[1];
      }
    }
    if (root || first === null || last === null) {
      node.delete(N('Limits'));
      return null;
    }
    node.set(N('Limits'), ctx.obj([first, last]));
    return [first, last];
  };
  const tree = getDict(getDict(catalog, 'Names'), 'Dests');
  if (tree) rename(tree, true, 0);
  const old = getDict(catalog, 'Dests');
  if (old) {
    const entries = old.entries().map(([key]) => [key, old.get(key)]);
    for (const [key] of entries) old.delete(key);
    for (const [key, destination] of entries) {
      const fresh = next();
      const was = nameOf(key);
      if (!renamed.movedNames.has(was)) renamed.movedNames.set(was, fresh);
      old.set(PDFName.of(fresh), destination);
    }
  }
}
