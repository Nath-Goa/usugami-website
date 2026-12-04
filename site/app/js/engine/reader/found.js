// What Find text in the reader has found, and how a lot of pages' matches go in: the pure part of
// the app's ReaderSession (ui/ReaderState.kt). No DOM, no pdf.js: search.js uses it, and
// tests/reader.test.mjs runs it in Node.
/** How many pages are searched at a time. */
export const CHUNK = 16;

/** The most matches kept. */
export const MAX_MATCHES = 2000;

/**
 * A PDF of `pageCount` pages from page `start` to its end, then from its first page up to `start`,
 * CHUNK pages at a time: [{ first, last }] (zero-based, both included).
 */
export function chunks(start, pageCount) {
  const out = [];
  for (let first = start; first < pageCount; first += CHUNK) out.push({ first, last: Math.min(first + CHUNK, pageCount) - 1 });
  for (let first = 0; first < start; first += CHUNK) out.push({ first, last: Math.min(first + CHUNK, start) - 1 });
  return out;
}

/**
 * What Find text has found so far (the app's Found): `query`; `matches`, in page order, each the
 * boxes over its lines, all on one page ({ page, left, top, right, bottom }, fractions of the page
 * as shown); `current`, the match Next and Previous stand on (-1 while there is none);
 * `searching`; `pagesDone`, for the bar under the search field; `unread`, how many pages had text
 * that couldn't be read; `moves`, counting the times a match was marked (the pages follow the
 * match marked each time, also when it is the same match again).
 */
export function found({ query = '', matches = [], current = -1, searching = false, pagesDone = 0, unread = 0, moves = 0 } = {}) {
  return { query, matches, current, searching, pagesDone, unread, moves };
}

/**
 * `now` with what the search of `chunk` found added (the app's ReaderSession.merge): its `matches`
 * go in by page, before those of later pages, and the match marked stays the same one. The first
 * chunk that finds anything marks its first match. Returns { found, capped }: capped (the search
 * over) when that makes more than MAX_MATCHES; those found first are kept, so the match marked is
 * among them.
 */
export function merge(now, chunk, matches, unread) {
  const room = MAX_MATCHES - now.matches.length;
  const capped = matches.length > room;
  const added = capped ? matches.slice(0, Math.max(0, room)) : matches;
  // The chunks are pages apart: the chunk's matches go in as one, after those of earlier pages.
  let at = now.matches.findIndex((m) => m[0].page > chunk.first);
  if (at < 0) at = now.matches.length;
  const merged = [...now.matches.slice(0, at), ...added, ...now.matches.slice(at)];
  let current;
  if (now.current >= 0) current = at <= now.current ? now.current + added.length : now.current;
  else current = added.length ? at : -1;
  return {
    found: {
      ...now,
      matches: merged,
      current,
      // Followed only when the first match is marked, not each time the match marked shifts.
      moves: now.current < 0 && current >= 0 ? now.moves + 1 : now.moves,
      searching: !capped,
      pagesDone: now.pagesDone + (chunk.last - chunk.first + 1),
      unread: now.unread + unread,
    },
    capped,
  };
}

/** `now` moved to the next (`by` 1) or previous (-1) match, round and round; as it is with none. */
export function step(now, by) {
  const count = now.matches.length;
  if (!count) return now;
  const next = now.current < 0 ? (by > 0 ? 0 : count - 1) : (((now.current + by) % count) + count) % count;
  return { ...now, current: next, moves: now.moves + 1 };
}
