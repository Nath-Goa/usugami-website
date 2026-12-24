// The web app's service worker: the app works offline once opened, and files shared to the
// installed app (Web Share Target) are received here and handed to the page.
//
// Same-origin GET requests go to the network first, so the app is never stale while online; what
// comes back is kept, and used when the network can't be reached, the server fails, or a request
// with a copy kept gets no answer in NETWORK_WAIT (a connection that is up but gives nothing). The
// shell is kept when this worker installs. Everything else is kept as it is first used, not before:
// libraries (site/app/vendor), fonts (site/app/fonts, and the Devanagari and Arabic fonts of the
// screens in Hindi and Arabic, vendor/noto-sans-devanagari and vendor/noto-sans-arabic), text
// recognition's engine and language data (vendor/tesseract, 4.7 to 8.4 MB a language) and tool
// screens, so a tool, a font or a text language used once works offline afterwards. Other sites'
// requests are never answered or kept here, nor are Range requests. The license texts the
// Open-source licenses screen links are kept when that screen is first opened, not with the shell.
//
// Code belongs to one version of the site: the shell and the code kept as it is used (modules,
// styles, strings, libraries) are kept per version, and a new version fetches again the code the
// last one had kept, with what that code now imports, so offline the app never mixes files of two
// versions and a tool used before still opens. A new version takes over only once it has all of
// that: when the connection or the server fails meanwhile, the last version stays, with its copy.
// Fonts and text recognition's language data don't change between versions and stay.

// The deploy workflow replaces 'dev' with the commit being published.
const VERSION = 'dev';

const SHELL_CACHE = `usugami-shell-${VERSION}`;
const CODE_CACHE = `usugami-code-${VERSION}`;
const RUNTIME_CACHE = 'usugami-runtime';
const SHARE_CACHE = 'usugami-share';

// The codes of locales/languages.js's LANGUAGES (tests/shell.test.mjs checks they agree): the
// strings the app loads at start are kept in each, so it opens offline in the language chosen.
const LANGUAGES = ['en', 'fr', 'es', 'hi', 'de', 'pt', 'id', 'it', 'ar'];

// Relative to this file (site/app/): what the app needs to start and show its own screens (every
// module main.js and the shell's screens import, and what the modules listed here import, which
// tests/shell.test.mjs checks), and the kit.
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  '../assets/css/tokens.css',
  // The text font tokens.css names, so the app reads the same offline from the start.
  'vendor/roboto/roboto-latin-400-normal.woff2',
  'vendor/roboto/roboto-latin-500-normal.woff2',
  'vendor/roboto/roboto-latin-700-normal.woff2',
  'css/app.css',
  'css/components.css',
  // The result screen's watermark card (core/output.js loads it).
  'css/mark.css',
  'js/main.js',
  'js/core/dom.js',
  'js/core/i18n.js',
  'js/core/settings.js',
  // The kept signature: main.js tidies it at start, and Settings can delete it.
  'js/core/kept-signature.js',
  'js/core/router.js',
  'js/core/icons.js',
  'js/core/coffee.js',
  'js/core/recent.js',
  'js/core/names.js',
  'js/core/search.js',
  'js/core/share-inbox.js',
  'js/core/tools.js',
  'js/core/errors.js',
  'js/core/ui.js',
  'js/core/files.js',
  'js/core/pdfdoc.js',
  'js/core/pagegrid.js',
  // Print, where the browser can (the result, Recent files and the reader use it).
  'js/core/print.js',
  'js/core/output.js',
  'js/core/result-mark.js',
  'js/core/batch.js',
  'js/engine/mark-layout.js',
  'js/engine/mark-glyphs.js',
  // What core/files.js tells image files by (by their content) and the types it picks.
  'js/engine/images/image-type.js',
  'js/screens/home.js',
  'js/screens/recent.js',
  'js/screens/settings.js',
  'js/screens/about.js',
  'js/screens/licenses.js',
  'js/screens/donate.js',
  'js/screens/sponsors.js',
  'js/screens/choose.js',
  'js/screens/language.js',
  // How the shell's screens show and hide a block (Home's Scan document and Recent files).
  'js/screens/section.js',
  'js/lib/fflate.js',
  'vendor/fflate/fflate.esm.js',
  'vendor/VERSIONS.json',
  'locales/languages.js',
  // The common, kit and mark strings, loaded at start, in every language.
  ...LANGUAGES.flatMap((code) => [`locales/${code}/common.js`, `locales/${code}/kit.js`, `locales/${code}/mark.js`]),
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
];

/**
 * How long a request waits for the network's answer when a copy of it is kept: the time to its
 * headers (fetch resolves there), so a slow file that has begun to arrive is never cut. A
 * connection that is up but gives nothing (a captive Wi-Fi, a lost signal) would otherwise keep the
 * app from opening offline. A request with no copy (the first visit, a tool never used) waits.
 */
const NETWORK_WAIT = 4000;

/**
 * Pages (and workers) a copy has answered for because the network didn't answer in time: their
 * other requests are answered from the copies at once, so the app opens in one wait rather than
 * one a level of imports, and runs one version's files. Their next page asks the network again.
 * Lost when the browser stops this worker, which only brings the wait back.
 */
const waited = new Set();

const scope = () => self.registration.scope;

/**
 * Whether `url` is data the same for every version (fonts, text recognition's languages), kept in
 * RUNTIME_CACHE across versions; anything else of this site is code, kept per version. The
 * Devanagari font is only for the app in Hindi and the Arabic font only for the app in Arabic, so
 * neither is in SHELL: each is kept when a screen in its language first uses it.
 */
function isData(url) {
  const base = scope();
  if (!url.startsWith(base)) return false;
  const rest = url.slice(base.length).split(/[?#]/)[0];
  return rest.startsWith('fonts/') || rest.startsWith('vendor/tesseract/lang/')
    || rest.startsWith('vendor/noto-sans-devanagari/') || rest.startsWith('vendor/noto-sans-arabic/');
}

/**
 * Fetches `urls` into `cache`, a few at a time, and returns how many couldn't be kept although the
 * site has them: the network or the server failed, or there was no room for the copy. A file the
 * site doesn't have (404, 410) is only left out.
 */
async function keepAll(cache, urls) {
  const queue = urls.slice();
  let failed = 0;
  const one = async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      try {
        // Checked with the server (a 304 costs nothing), not taken blindly from the HTTP cache.
        const request = new Request(url, { cache: 'no-cache' });
        const response = await fetch(request);
        if (response.ok && response.status === 200) await cache.put(request, response);
        else if (response.status !== 404 && response.status !== 410) failed++;
      } catch {
        failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, one));
  return failed;
}

/**
 * Tools another tool took over (core/tools.js's MOVED_TOOLS), with the files of the tool that took
 * each over: a visitor who used the old tool gets those kept in its place, so its old address
 * still opens offline. The modules and style sheets they load follow from them (keepWithImports).
 * Edit PDF became the reader's Annotate: the reader, the Annotate panel and the strings they load
 * (the reader's own, Redact PDF's for Find text, Documents to PDF's for a document it shows, Edit
 * PDF's for Annotate).
 */
const TAKEN_OVER = {
  ...Object.fromEntries(['js/tools/rotate/index.js', 'js/tools/delete-pages/index.js'].map((old) =>
    [old, ['js/tools/reorganize/index.js', ...LANGUAGES.map((code) => `locales/${code}/reorganize.js`)]])),
  'js/tools/edit/index.js': ['js/tools/reader/index.js', 'js/tools/edit/panel.js',
    ...LANGUAGES.flatMap((code) => ['reader', 'redact', 'office', 'edit'].map((ns) => `locales/${code}/${ns}.js`))],
};

/**
 * What the module `text` (at `url`) imports, and the style sheets it loads, read as
 * tests/shell.test.mjs reads them: the static imports of this site's modules and
 * ensureCss(new URL('….css', import.meta.url)).
 */
function linksOf(text, url) {
  const links = [];
  for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm)) links.push(m[1] ?? m[2]);
  for (const m of text.matchAll(/^(?!\s*(?:\*|\/\/)).*ensureCss\(new URL\('([^']+\.css)', import\.meta\.url\)\)/gm)) links.push(m[1]);
  return links.map((path) => new URL(path, url).href);
}

/**
 * Fetches `urls` into `cache`, then what they import and load that is not in `skip` (the shell)
 * nor fetched already, and so on. A tool used before can import a module new in this version, or
 * have been taken over by another tool (TAKEN_OVER): without those it wouldn't open offline.
 * Returns how many couldn't be kept (see keepAll).
 */
async function keepWithImports(cache, urls, skip) {
  const base = scope();
  const seen = new Set([...skip, ...urls]);
  let failed = 0;
  for (let batch = urls; batch.length;) {
    failed += await keepAll(cache, batch);
    const next = [];
    const add = (url) => {
      if (url.startsWith(base) && !seen.has(url)) {
        seen.add(url);
        next.push(url);
      }
    };
    for (const url of batch) {
      const path = url.slice(base.length);
      for (const other of TAKEN_OVER[path] ?? []) add(new URL(other, base).href);
      if (!/\.m?js$/.test(path)) continue;
      const response = await cache.match(url);
      if (response) for (const link of linksOf(await response.text(), url)) add(link);
    }
    batch = next;
  }
  return failed;
}

/** The code earlier versions kept as it was used: fetched again for this version. */
async function earlierCode() {
  const urls = new Set();
  for (const name of await caches.keys()) {
    const old = (name.startsWith('usugami-code-') && name !== CODE_CACHE) || name === RUNTIME_CACHE;
    if (!old) continue;
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      if (request.method === 'GET' && !isData(request.url) && !new URL(request.url).search) urls.add(request.url);
    }
  }
  return [...urls];
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    // One by one: a file missing from the site doesn't stop the others being kept. 'no-cache'
    // checks each with the server, so a file the page has just loaded isn't downloaded again.
    let failed = await keepAll(shell, SHELL.map((path) => new URL(path, scope()).href));
    // The tools used before still open offline after an update, in this version, with any module
    // they import that is new in it.
    const shellUrls = new Set((await shell.keys()).map((r) => r.url));
    failed += await keepWithImports(await caches.open(CODE_CACHE), (await earlierCode()).filter((url) => !shellUrls.has(url)), shellUrls);
    // The connection dropped or the server failed part-way: this version would take over with
    // files missing, and activating it would delete the whole copy the last version kept, so the
    // app would no longer open offline. The install fails instead: the last version and its copy
    // stay, and the browser installs this one again at the next visit.
    if (failed) throw new Error(`${failed} file(s) could not be kept`);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Older versions' shells and code go; fonts and language data stay.
    for (const name of await caches.keys()) {
      if ((name.startsWith('usugami-shell-') && name !== SHELL_CACHE) || (name.startsWith('usugami-code-') && name !== CODE_CACHE)) await caches.delete(name);
    }
    // Code kept by the versions before code had a cache of its own goes too.
    const runtime = await caches.open(RUNTIME_CACHE);
    for (const request of await runtime.keys()) {
      if (!isData(request.url)) await runtime.delete(request);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === 'POST' && url.pathname === new URL('share-target', scope()).pathname) {
    // Files reach the share target from the system's share sheet. A form on another site can post
    // there too, and would open the app on files of its choosing: nothing of it is kept.
    event.respondWith(fromAnotherSite(request) ? Response.redirect(scope(), 303) : receiveShare(request));
    return;
  }
  if (request.method !== 'GET' || request.headers.has('range')) return;
  event.respondWith(networkFirst(request, event));
  if (url.href.split(/[?#]/)[0] === new URL('js/screens/licenses.js', scope()).href) {
    event.waitUntil(keepLicenseTexts().catch(() => {}));
  }
});

/**
 * Keeps the license texts the Open-source licenses screen links (its rows' `text: '…'`, read from
 * the shell's copy of the screen) that aren't kept yet, as the screen is opened: they open in a
 * tab of their own, offline too, from then on. Not in SHELL: 11 files, 91 KB (31 KB compressed),
 * which every visitor would fetch at the first visit for a screen few open. Code like any other
 * file of the site (one version's), but fonts/OFL.txt, under fonts/, is data.
 */
async function keepLicenseTexts() {
  const screen = await (await caches.open(SHELL_CACHE)).match(new URL('js/screens/licenses.js', scope()).href);
  if (!screen) return;
  const texts = [...(await screen.text()).matchAll(/\btext:\s*'([^']+\.(?:txt|md))'/g)].map((m) => new URL(m[1], scope()).href);
  const missing = [];
  for (const url of new Set(texts)) if (!(await fromCache(new Request(url)))) missing.push(url);
  await keepAll(await caches.open(CODE_CACHE), missing.filter((url) => !isData(url)));
  await keepAll(await caches.open(RUNTIME_CACHE), missing.filter(isData));
}

/** Whether the browser says `request` was posted by a page of another site. */
function fromAnotherSite(request) {
  const origin = request.headers.get('origin');
  return !!origin && /^https?:/i.test(origin) && origin !== self.location.origin;
}

/**
 * `request` as it is asked of the network. Code is checked with the server (a copy that is still
 * good costs no download, only a 304) rather than taken from the browser's HTTP cache: the host
 * lets that cache answer for some minutes (GitHub Pages: max-age=600), so just after a deployment
 * it would give the last version's modules beside this version's, and a tool whose module needs
 * something new of another wouldn't open. Pages are asked as the browser asks them, and so are
 * requests that already say how to use the cache (a reload) and data that is the same for every
 * version.
 */
function asked(request) {
  if (request.mode === 'navigate' || request.cache !== 'default' || isData(request.url)) return request;
  try {
    return new Request(request, { cache: 'no-cache' });
  } catch {
    return request;
  }
}

/**
 * Whether to keep the answer to `request`: a whole, good answer from this site. An address of the
 * app with a query (?share=<id>) isn't kept: the shell answers for it offline.
 */
function keepable(request, response) {
  if (!response.ok || response.status !== 200 || response.type !== 'basic') return false;
  return !(request.mode === 'navigate' && new URL(request.url).search);
}

/**
 * The network's answer (kept for later), or the copy kept when the network can't be reached, the
 * server fails, or no answer has come in NETWORK_WAIT. Keeping it is part of the fetch event's
 * work, so the worker isn't stopped while a large file (a text language's data) is still being
 * written to the cache.
 *
 * When the copy has answered for want of time, the network's late answer replaces the copy only for
 * data (fonts, text recognition's languages: the same in every version). The code and the shell
 * kept are this version's (one commit), so a late answer for them is either the same file or a
 * newer version's; the newer one belongs to that version's own worker, which fetches all its files
 * when it installs, and kept here it would mix two versions in this one's copy.
 */
async function networkFirst(request, event) {
  const client = request.mode === 'navigate' ? event.resultingClientId : event.clientId;
  if (client && waited.has(client)) {
    const kept = await fromCache(request);
    if (kept) return kept;
  }
  // Cancelled when a copy answers for code or a page: a request left hanging would keep the
  // browser from asking the network again for the same address when it is back.
  const controller = new AbortController();
  const fetching = fetch(asked(request), { signal: controller.signal });
  // Looked up while the network is asked, and only used if it doesn't answer in time.
  const copy = fromCache(request).catch(() => null);
  let timer;
  const timeUp = new Promise((resolve) => {
    timer = setTimeout(resolve, NETWORK_WAIT);
  }).then(() => copy).then((kept) => (kept ? { kept } : new Promise(() => {})));
  let first;
  try {
    first = await Promise.race([fetching.then((response) => ({ response })), timeUp]);
  } catch (error) {
    clearTimeout(timer);
    const kept = await copy;
    if (kept) return kept;
    throw error;
  }
  clearTimeout(timer);
  if (first.kept) {
    // The network hasn't answered in time.
    if (client) {
      waited.add(client);
      if (waited.size > 50) waited.delete(waited.values().next().value);
    }
    if (isData(request.url)) {
      try {
        event.waitUntil(fetching.then((late) => keep(request, late)).catch(() => {}));
      } catch {
        // The event is over already.
      }
    } else {
      // The late answer would be dropped anyway.
      controller.abort();
    }
    return first.kept;
  }
  const response = first.response;
  if (response.status >= 500) {
    const kept = await copy;
    if (kept) return kept;
  }
  const keeping = keep(request, response);
  try {
    event.waitUntil(keeping);
  } catch {
    // The event is over already: the copy is still written, only without holding the worker.
  }
  return response;
}

/** Keeps a copy of `response` to `request` if it is keepable (in RUNTIME_CACHE for data, else CODE_CACHE). */
function keep(request, response) {
  if (!keepable(request, response)) return Promise.resolve();
  const copy = response.clone();
  const name = isData(request.url) ? RUNTIME_CACHE : CODE_CACHE;
  return caches.open(name).then((cache) => cache.put(request, copy)).catch(() => {});
}

/** Whether a navigation to `url` is the app's own page (its folder, index.html, any query). */
function isAppPage(url) {
  const base = new URL(scope());
  const u = new URL(url);
  if (!u.pathname.startsWith(base.pathname)) return false;
  const rest = u.pathname.slice(base.pathname.length);
  return rest === '' || rest === 'index.html';
}

async function fromCache(request) {
  // Only the app's page is answered with the shell: its files are relative to it, so served at
  // another address (app/tool/split, say) it would load nothing. Another address opened in a tab
  // (a license text) gets its own copy if one is kept.
  const appPage = request.mode === 'navigate' && isAppPage(request.url);
  // Any copy kept will do offline, whatever headers it was asked for with. The shell first: it is
  // always this version's.
  const options = { ignoreSearch: appPage, ignoreVary: true };
  const names = [SHELL_CACHE, CODE_CACHE, RUNTIME_CACHE];
  for (const name of names) {
    const cache = await caches.open(name);
    const hit = await cache.match(request, options);
    if (hit) return hit;
  }
  if (appPage) {
    // ./ and index.html are the same page.
    for (const name of names) {
      const cache = await caches.open(name);
      const hit = (await cache.match(new URL('./', scope()).href)) ?? (await cache.match(new URL('index.html', scope()).href));
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * Files shared to the installed app: kept in the share cache, then the app is opened with
 * ?share=<id>, and it takes them (and deletes them) at once.
 */
async function receiveShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll('files').filter((f) => f && typeof f === 'object' && typeof f.arrayBuffer === 'function');
    if (!files.length) return Response.redirect(scope(), 303);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const cache = await caches.open(SHARE_CACHE);
    const index = { files: [], unreadable: 0 };
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        await cache.put(new URL(`share/${id}/${i}`, scope()).href, new Response(file, { headers: { 'Content-Type': file.type || 'application/octet-stream' } }));
        index.files.push({ i, name: file.name || '', type: file.type || '', lastModified: file.lastModified || Date.now() });
      } catch {
        // No room to keep it: the app says it couldn't be read.
        index.unreadable++;
      }
    }
    await cache.put(new URL(`share/${id}/index`, scope()).href, new Response(JSON.stringify(index), { headers: { 'Content-Type': 'application/json' } }));
    return Response.redirect(new URL(`./?share=${id}`, scope()).href, 303);
  } catch {
    return Response.redirect(scope(), 303);
  }
}
