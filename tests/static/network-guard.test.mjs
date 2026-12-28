// Feature 010 AC7 [auto]: network guard (ADR-0021 §3 and §9, ADR-0026 P8).
//
// Tabellify may talk to the internet from exactly ONE file, src/content/ai-client.js, and
// only to the two AI providers. This test fails if:
//   1. any other file under src/ (comments removed) uses a network API or a way to reach one:
//      `fetch(`, the name `fetch` as a value (`f = window.fetch`, `fetch.call(…)`,
//      `{ fetch }`), a `fetch:` key or destructuring rename (`{ fetch: f } = win`),
//      `["fetch"]` / `["HTTP"]` bracket access, `XMLHttpRequest`, `Zotero.HTTP` (also
//      `const { HTTP } = Zotero`), `WebSocket`, `EventSource`, `sendBeacon`,
//      `Services.io.newChannel`, `NetUtil.asyncFetch`, the XHR contract ID (any case),
//      `Zotero.Attachments.downloadFile` / `importFromURL`, or opening or loading a web page
//      (`<anything>.open(` and a bare `open(`, `launchURL`, `openURL`, `openWebLinkIn`,
//      `openTrustedLinkIn`, `openLinkIn`, `loadURI…`, `Services.ww.openWindow`,
//      `location.href =`, `location.assign(` / `replace(`). Allowed: `.openDialog(` (it
//      opens Tabellify's own chrome:// window), `Zotero.Reader.open(` and `IOUtils.open(`
//      (local items and files); `fetch: null` as an object-literal entry (`{ fetch: null }`,
//      not `cond ? fetch : null`); and handing the window's fetch to the client,
//      `fetch: <win>.fetch.bind(<win>)`, ONLY in a file listed in HANDOVER_FILES (the run
//      controller's wiring file, once it exists);
//   2. any file under src/ (comments removed) names an `http(s)://` or `ws(s)://` address
//      that is not in URL_ALLOWLIST for that file (XML namespace names are allowed
//      everywhere: they are identifiers, never fetched);
//   3. ai-client.js contains an address other than the two base URLs
//      `https://api.anthropic.com/` and `https://api.openai.com/` (comments INCLUDED);
//   4. ai-client.js does not ask for `redirect: "error"` (so a redirect to another host
//      fails instead of being followed), `credentials: "omit"`, `cache: "no-store"` and
//      `referrerPolicy: "no-referrer"`.
//
// Like the other static guards this is a HEURISTIC on text, not a proof: a call built
// dynamically (globalThis["fe" + "tch"]) is not caught. Review is the second line.
// Rules 1 and 2 ignore comments (teaching comments may name the APIs and cite docs); rule 3
// reads the raw text INCLUDING comments, on purpose: a web address in ai-client.js is
// suspicious anywhere.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../helpers/strip-comments.mjs";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");

/** The one file allowed to make network calls (relative to src/, "/" separators). */
const NETWORK_FILE = "content/ai-client.js";

/** The only web addresses NETWORK_FILE may contain. */
const ALLOWED_URLS = ["https://api.anthropic.com/", "https://api.openai.com/"];

/** Network APIs (and ways to reach them) that only NETWORK_FILE may use. */
export const NETWORK_PATTERNS = [
  { name: "fetch(", re: /(?<![\w$])fetch\s*\(/ },
  // Any case: also the XPCOM contract ID "@mozilla.org/xmlextras/xmlhttprequest;1".
  { name: "XMLHttpRequest", re: /\bxmlhttprequest\b/i },
  { name: "Zotero.HTTP", re: /\bZotero\s*\??\.\s*HTTP\b/ },
  { name: "{ HTTP } = Zotero", re: /\{[^{}]*\bHTTP\b[^{}]*\}\s*=\s*Zotero\b/ },
  {
    // `.open(` on ANY object (`w.open(u)`, `win?.open(u)`), except the two local openers:
    // Zotero.Reader.open (a library item in a reader tab) and IOUtils.open (a local file).
    // `.openDialog(` does not match (no "(" right after "open").
    name: ".open(",
    re: /(?<!\b(?:Zotero\s*\??\.\s*Reader|IOUtils)\s*\??)\??\.\s*open\s*(?:\?\.\s*)?\(/,
  },
  // A bare `open(…)` call (the window's own open() in a window script).
  { name: "open(", re: /(?<![\w$.])open\s*\(/ },
  { name: "launchURL / openURL", re: /\b(?:launchURL|openURL)\b/ },
  { name: "openWebLinkIn / openTrustedLinkIn / openLinkIn", re: /\b(?:openWebLinkIn|openTrustedLinkIn|openLinkIn)\b/ },
  { name: "loadURI", re: /\b(?:loadURI\w*|fixupAndLoadURIString)\b/ },
  { name: "Services.ww.openWindow", re: /\bopenWindow\b|\bServices\s*\??\.\s*ww\b/ },
  { name: "location.href = / assign / replace", re: /\blocation\s*\??\.\s*(?:href\s*=(?!=)|(?:assign|replace)\s*\()|\blocation\s*=(?!=)/ },
  { name: "Zotero.Attachments.downloadFile / importFromURL", re: /\b(?:downloadFile|importFromURL)\b/ },
  { name: "WebSocket", re: /\bWebSocket\b/ },
  { name: "EventSource", re: /\bEventSource\b/ },
  { name: "sendBeacon", re: /\bsendBeacon\b/ },
  { name: "Services.io.newChannel", re: /\bnewChannel(?:FromURI)?\w*\s*\(|\bServices\s*\.\s*io\s*\.\s*newChannel/ },
  { name: "NetUtil.asyncFetch", re: /\basyncFetch\b/ },
  { name: '["fetch"] / ["HTTP"]', re: /\[\s*(["'`])(?:fetch|HTTP|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\1\s*\]/ },
  {
    // The name `fetch` used as a value: aliasing (`const f = window.fetch`), passing it on
    // (`run(fetch)`), `fetch.call(…)` / `fetch.apply(…)`, `{ fetch }` shorthand. A `fetch:`
    // key is the next pattern's job.
    name: "fetch reference",
    // (A "-" next to it means an ID such as "tabellify-fetch-label", not code.)
    re: /(?<![\w$-])fetch(?![\w$-]|\s*\(|\s*:)/,
  },
  {
    // A `fetch:` key: `{ fetch: f } = win` (a renamed copy), `{ fetch: win.fetch }`,
    // `{ "fetch": … }`. Removed before this runs (see findNetworkCalls): `fetch: null`, and
    // the hand-over `fetch: win.fetch.bind(win)` in a HANDOVER_FILES file.
    name: "fetch: key",
    re: /(?:(?<![\w$-])fetch|(["'`])fetch\1)\s*:/,
  },
];

/**
 * Files (relative to src/, "/" separators) that may hand the window's fetch to
 * TabellifyAiClient.create() as `fetch: win.fetch.bind(win)`. Empty until the run
 * controller's wiring lands; that task adds its one file here, in review.
 * @type {ReadonlySet<string>}
 */
export const HANDOVER_FILES = new Set([]);

/** The hand-over itself: `fetch: win.fetch.bind(win)` (the same object both times). */
const ALLOWED_FETCH_HANDOVER = /(?<![\w$-])fetch\s*:\s*([\w$]+)\s*\.\s*fetch\s*\.\s*bind\s*\(\s*\1\s*\)/g;

/**
 * `fetch: null` as an ENTRY of an object literal (an empty dependency, e.g. in a test
 * double or a default): after "{" or "," (on this line or the one before) and before "," or
 * "}". Removed from the whole code before the line checks, so `cond ? fetch : null` (a
 * fetch reference) is not mistaken for it.
 */
const FETCH_NULL = /([{,]\s*)fetch[ \t]*:[ \t]*null(?=\s*[,}])/g;

/** XML namespace names: identifiers that look like web addresses but are never fetched. */
const NAMESPACE_URLS = ["http://www.w3.org/1999/xhtml", "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul"];

/**
 * Web addresses allowed in code (comments removed) outside NETWORK_FILE, per file. Each is
 * DATA that Tabellify itself never requests:
 * - ai-provider-model.js: the two endpoints, which it hands to ai-client.js (the client
 *   checks them against its own base URLs), and the price tables' source pages (one per
 *   provider), shown to the user as a link in the run dialog (ADR-0026 §3);
 * - xlsx-model.js: XML namespace names of the Excel file format (F008b), identifiers that
 *   look like web addresses but are never fetched;
 * - manifest.json: the update manifest, fetched by Zotero's add-on updater, not by
 *   Tabellify's code.
 */
const URL_ALLOWLIST = {
  "content/ai-provider-model.js": [
    "https://api.anthropic.com/v1/messages",
    "https://api.openai.com/v1/responses",
    "https://platform.claude.com/docs/en/about-claude/pricing",
    "https://developers.openai.com/api/docs/pricing",
  ],
  "content/xlsx-model.js": [
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "http://schemas.openxmlformats.org/package/2006",
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  ],
  "manifest.json": ["https://raw.githubusercontent.com/asmithlabs/tabellify/main/updates.json"],
};

/** Text files that can hold code (scripts, inline scripts in xhtml). Icons are skipped. */
const TEXT_EXT = new Set([".js", ".mjs", ".xhtml", ".html", ".json", ".ftl", ".css"]);

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = join(dir, d.name);
    return d.isDirectory() ? listFiles(full) : d.isFile() ? [full] : [];
  });
}

const rel = (file) => relative(srcDir, file).split(sep).join("/");

/**
 * @param {string} code  Text with comments already removed
 * @param {string} [relPath]  the file's path under src/ ("/" separators): the hand-over is
 *   allowed only when it is in `handoverFiles`
 * @param {ReadonlySet<string>} [handoverFiles]  defaults to HANDOVER_FILES (the self-test
 *   passes its own set, to prove the allowlist works while the real one is empty)
 * @returns {Array<{ line: number, pattern: string, text: string }>}
 */
export function findNetworkCalls(code, relPath = "", handoverFiles = HANDOVER_FILES) {
  const hits = [];
  const handoverAllowed = handoverFiles.has(relPath);
  const original = code.split("\n");
  // FETCH_NULL keeps line breaks (only "fetch: null" itself goes), so lines still match up.
  code.replace(FETCH_NULL, "$1").split("\n").forEach((cleaned, i) => {
    const text = original[i];
    let line = cleaned;
    if (handoverAllowed) line = line.replace(ALLOWED_FETCH_HANDOVER, "");
    for (const { name, re } of NETWORK_PATTERNS) {
      if (re.test(line)) hits.push({ line: i + 1, pattern: name, text: text.trim() });
    }
  });
  return hits;
}

/**
 * Every web address in `text` (http, https, ws, wss; any case).
 * @param {string} text
 * @returns {string[]}
 */
export function webAddresses(text) {
  return text.match(/\b(?:https?|wss?):\/\/[^\s"'`<>)\]}]*/gi) ?? [];
}

/**
 * Web addresses in a file's code (comments removed) that are neither XML namespace names
 * nor in that file's URL_ALLOWLIST entry.
 * @param {string} code
 * @param {string} relPath  path under src/, "/" separators
 * @returns {string[]}
 */
export function unlistedUrls(code, relPath) {
  const allowed = [...NAMESPACE_URLS, ...(URL_ALLOWLIST[relPath] ?? [])];
  return webAddresses(code).filter((url) => !allowed.includes(url));
}

/**
 * Every web address in `text` that is not one of ALLOWED_URLS. An address is matched up
 * to the first character that cannot be part of it, and must equal an allowed base URL
 * exactly (so "https://api.openai.com/v1" written out in full is reported too: the file
 * builds no paths itself, the provider model hands them in).
 * @param {string} text
 * @returns {string[]}
 */
export function foreignUrls(text) {
  return webAddresses(text).filter((url) => !ALLOWED_URLS.includes(url));
}

test("AC7: only content/ai-client.js uses a network API (fetch, XHR, Zotero.HTTP, WebSocket, …)", () => {
  const files = listFiles(srcDir).filter((f) => TEXT_EXT.has(extname(f)));
  assert.ok(files.some((f) => rel(f) === "content/workspace.js"), "workspace.js not scanned (check is vacuous)");
  const violations = [];
  for (const file of files) {
    if (rel(file) === NETWORK_FILE) continue;
    const code = stripComments(readFileSync(file, "utf8"), extname(file));
    for (const hit of findNetworkCalls(code, rel(file))) violations.push(`src/${rel(file)}:${hit.line} [${hit.pattern}] ${hit.text}`);
  }
  assert.deepEqual(violations, [], `network calls outside ${NETWORK_FILE}:\n${violations.join("\n")}`);
});

test("AC7: no file in src/ names a web address outside its allowlist (comments removed)", () => {
  const files = listFiles(srcDir).filter((f) => TEXT_EXT.has(extname(f)));
  const violations = [];
  const seen = new Map();
  for (const file of files) {
    if (rel(file) === NETWORK_FILE) continue; // checked strictly below, comments included
    const code = stripComments(readFileSync(file, "utf8"), extname(file));
    for (const url of unlistedUrls(code, rel(file))) violations.push(`src/${rel(file)}: ${url}`);
    seen.set(rel(file), webAddresses(code));
  }
  assert.deepEqual(violations, [], `web addresses outside the allowlist:\n${violations.join("\n")}`);
  // Every allowlisted address is still there (a stale entry would hide a later addition).
  for (const [path, urls] of Object.entries(URL_ALLOWLIST)) {
    for (const url of urls) assert.ok(seen.get(path)?.includes(url), `stale allowlist entry: ${path} ${url}`);
  }
});

test("AC7: content/ai-client.js exists and makes its one fetch call (not vacuous)", () => {
  const code = stripComments(readFileSync(join(srcDir, NETWORK_FILE), "utf8"), ".js");
  const fetches = findNetworkCalls(code).filter((h) => h.pattern === "fetch(");
  assert.equal(fetches.length, 1, `expected exactly one fetch( call, found ${fetches.length}`);
  // Even the network file uses neither XHR nor Zotero.HTTP nor any other network API
  // (ADR-0021 option C rejected); it may name its injected `fetch` as a value or key.
  const allowedHere = ["fetch(", "fetch reference", "fetch: key"];
  assert.deepEqual(findNetworkCalls(code, NETWORK_FILE).filter((h) => !allowedHere.includes(h.pattern)), []);
});

test("AC7: content/ai-client.js names no web address except the two base URLs", () => {
  const raw = readFileSync(join(srcDir, NETWORK_FILE), "utf8");
  assert.deepEqual(foreignUrls(raw), []);
  for (const url of ALLOWED_URLS) assert.ok(raw.includes(`"${url}"`), `${url} missing`);
});

test("AC7: content/ai-client.js sends with redirect: \"error\" and never another redirect mode", () => {
  const code = stripComments(readFileSync(join(srcDir, NETWORK_FILE), "utf8"), ".js");
  const modes = [...code.matchAll(/\bredirect\s*:\s*(["'`])([^"'`]*)\1/g)].map((m) => m[2]);
  assert.deepEqual(modes, ["error"]);
});

test("AC7: content/ai-client.js sends without credentials, cache or referrer", () => {
  const code = stripComments(readFileSync(join(srcDir, NETWORK_FILE), "utf8"), ".js");
  const member = (name) => [...code.matchAll(new RegExp(`\\b${name}\\s*:\\s*(["'\`])([^"'\`]*)\\1`, "g"))].map((m) => m[2]);
  assert.deepEqual(member("credentials"), ["omit"]);
  assert.deepEqual(member("cache"), ["no-store"]);
  assert.deepEqual(member("referrerPolicy"), ["no-referrer"]);
});

test("AC7: content/ai-client.js reads no global network or timer function at load", () => {
  // The client takes fetch / AbortController / timers by injection (ADR-0021 §8), so the
  // same file works in the workspace document and in the bootstrap scope. The unit test
  // loads it in an empty sandbox; this checks the text says so too.
  const code = stripComments(readFileSync(join(srcDir, NETWORK_FILE), "utf8"), ".js");
  for (const re of [/\bwindow\s*\./, /\bglobalThis\b/, /\bZotero\b/, /\bServices\b/, /\bChromeUtils\b/,
    /(?<![\w$.])new\s+AbortController\b/, /(?<![\w$.])(?:setTimeout|clearTimeout)\s*\(/]) {
    assert.doesNotMatch(code, re);
  }
  assert.match(code, /const fetch = deps\.fetch;/, "the local fetch must come from the injected deps");
});

test("AC7: self-test: the patterns catch network calls and foreign URLs", () => {
  for (const code of [
    "const r = await fetch(url);",
    "window.fetch (u, {})",
    "const x = new XMLHttpRequest();",
    "await Zotero.HTTP.request('GET', u);",
    // aliasing and indirect calls
    "const f = window.fetch;",
    "const go = fetch;",
    "run(fetch, url);",
    "fetch.call(window, url);",
    "fetch.apply(null, [url]);",
    "const { fetch } = window;",
    "const c = TabellifyAiClient.create({ fetch });",
    "c.create({ fetch: other.fetch.bind(win) });",
    "c.create({ fetch: win.fetch });",
    "c.create({ fetch: (u, i) => win.fetch(u, i) });",
    // fetch: keys and destructuring renames
    "const { fetch: f } = win;",
    "const { fetch: f } = window; f(u);",
    "const deps = { fetch: getter() };",
    'const deps = { "fetch": f };',
    // the hand-over outside an allowlisted file
    "const client = TabellifyAiClient.create({ fetch: win.fetch.bind(win), AbortController: win.AbortController });",
    "fetch: window.fetch.bind(window),",
    // Zotero.HTTP without a dot after it, and destructured
    "const h = Zotero.HTTP;",
    "run(Zotero.HTTP);",
    "Zotero?.HTTP.request('GET', u);",
    "const { HTTP } = Zotero;",
    "const { Items, HTTP: h } = Zotero;",
    // opening a web page
    "window.open(u);",
    "win.open('https://x');",
    "mainWindow.open(u, '_blank');",
    "Zotero.launchURL(u);",
    "Zotero.openURL(u);",
    "const go = launchURL;",
    "w.open(u);",
    "w?.open(u);",
    "this.win.open (u, '_blank');",
    "doc.defaultView.open(u);",
    "open(u);",
    "const w = open (u);",
    "Zotero.Reader2.open(u);",
    "Zotero.openWebLinkIn(u, 'tab');",
    "win.openTrustedLinkIn(u, 'tab');",
    "openLinkIn(u, 'window', {});",
    "browser.loadURI(uri, params);",
    "browser.fixupAndLoadURIString(u, {});",
    "browser.loadURIString(u);",
    "Services.ww.openWindow(null, u, '_blank', '', null);",
    "const ww = Services.ww;",
    "win.openWindow(u);",
    "win.location.href = u;",
    "location.href=u;",
    "document.location.assign(u);",
    "window.location.replace(u);",
    "window.location = u;",
    "await Zotero.Attachments.downloadFile(u, path);",
    "await Zotero.Attachments.importFromURL({ url: u, parentItemID: 1 });",
    // the XPCOM contract ID of XHR, any case
    'Cc["@mozilla.org/xmlextras/xmlhttprequest;1"].createInstance();',
    'const id = "@mozilla.org/xmlextras/XMLHttpRequest;1";',
    // fetch: null outside an object literal is a fetch reference
    "const f = cond ? fetch : null;",
    "const f = cond ? fetch: null : x;",
    "run(cond ? fetch : null, u);",
    // bracket access
    'win["fetch"](u);',
    "Zotero['HTTP'].request('GET', u);",
    "globalThis[`fetch`](u);",
    // other network APIs
    "new WebSocket('wss://x');",
    "const es = new EventSource(u);",
    "navigator.sendBeacon(u, data);",
    "Services.io.newChannelFromURI(uri, null, p, null, 0, 1);",
    "const ch = Services.io.newChannel(u);",
    "NetUtil.asyncFetch(channel, cb);",
  ]) {
    assert.ok(findNetworkCalls(code).length > 0, `not caught: ${code}`);
  }
  for (const code of [
    "const prefetch = 1;",
    "refetchAll()",
    "this.fetched = true;",
    "const opts = { fetch: null };",
    "const s = 'tabellify-fetch-label';",
    "const s = { 'tabellify-fetch': 1 };",
    "const { Items } = Zotero;",
    "const r = Zotero.HTTPS_ONLY;",
    "mainWindow.openDialog(url, name, features);",
    "Zotero.Reader.open(itemID);",
    "Zotero.Reader?.open(itemID);",
    "IOUtils.open(path);",
    "const isOpen = this.suggestionsOpen();",
    "const opened = true;",
    "const opts = { a: 1, fetch: null };",
    "const opts = {\n  fetch: null,\n};",
    "if (location.href === u) x();",
    "const here = location.href;",
  ]) {
    assert.deepEqual(findNetworkCalls(code), [], `false positive: ${code}`);
  }
  // The hand-over is allowed only in a file on the hand-over allowlist; nothing else is.
  const wiring = "content/run-wiring.js";
  const handovers = new Set([wiring]);
  for (const code of [
    "const client = TabellifyAiClient.create({ fetch: win.fetch.bind(win), AbortController: win.AbortController });",
    "fetch: window.fetch.bind(window),",
  ]) {
    assert.deepEqual(findNetworkCalls(code, wiring, handovers), [], `hand-over refused in an allowlisted file: ${code}`);
    assert.ok(findNetworkCalls(code, "content/workspace.js", handovers).length > 0, `hand-over allowed outside the list: ${code}`);
  }
  for (const code of ["c.create({ fetch: other.fetch.bind(win) });", "const { fetch: f } = win;", "c.create({ fetch: win.fetch });"]) {
    assert.ok(findNetworkCalls(code, wiring, handovers).length > 0, `not caught in the wiring file: ${code}`);
  }
  assert.equal(HANDOVER_FILES.size, 0, "no wiring file yet: a new entry needs review");
  assert.deepEqual(foreignUrls('"https://api.anthropic.com/" "https://api.openai.com/"'), []);
  assert.deepEqual(foreignUrls('"https://evil.example/"'), ["https://evil.example/"]);
  assert.deepEqual(foreignUrls('"https://api.openai.com/v1/x"'), ["https://api.openai.com/v1/x"]);
  assert.deepEqual(foreignUrls("see http://api.anthropic.com/"), ["http://api.anthropic.com/"]);
  assert.deepEqual(foreignUrls("HTTPS://API.ANTHROPIC.COM/"), ["HTTPS://API.ANTHROPIC.COM/"]);
  // Per-file allowlist outside the network file.
  assert.deepEqual(unlistedUrls('x = "https://evil.example/collect";', "content/workspace.js"), ["https://evil.example/collect"]);
  assert.deepEqual(unlistedUrls("u = 'wss://evil.example/s';", "content/workspace.js"), ["wss://evil.example/s"]);
  assert.deepEqual(unlistedUrls('e = createElementNS("http://www.w3.org/1999/xhtml", "a");', "content/workspace.js"), []);
  assert.deepEqual(unlistedUrls('u = "https://platform.claude.com/docs/en/about-claude/pricing";', "content/ai-provider-model.js"), []);
  assert.deepEqual(
    unlistedUrls('u = "https://platform.claude.com/docs/en/about-claude/pricing";', "content/workspace.js"),
    ["https://platform.claude.com/docs/en/about-claude/pricing"],
    "an address is allowed only in the file it is listed for",
  );
});

test("AC7: self-test: the comment stripper keeps strings, templates and regular expressions", () => {
  const kept = [
    'const u = "http://example.invalid/x"; fetch(u);',
    "const s = '/*'; fetch(u); const t = '*/';",
    "const t = `a ${\"//\"} b`; fetch(u);",
    "const t = `//`; fetch(u);",
    "const t = `x ${ y ? `//` : z } w`; fetch(u);",
    "const r = /\\/\\//; fetch(u);",
    "const r = /[\"'`]/g; fetch(u);",
    "if (/\\/*/.test(s)) fetch(u);",
    "return /x\\/\\/y/.test(s) && fetch(u);",
  ];
  for (const code of kept) {
    assert.ok(findNetworkCalls(stripComments(code, ".js")).length > 0, `hidden by the stripper: ${code}`);
  }
  const removed = [
    "a = b / c; // fetch(u)",
    "x(); /* fetch(u) */ y();",
    "const t = `a ${ /* fetch(u) */ b } c`;",
    "const r = /x/; // fetch(u)",
    "const s = \"//\"; // fetch(u)",
  ];
  for (const code of removed) {
    assert.deepEqual(findNetworkCalls(stripComments(code, ".js")), [], `comment kept: ${code}`);
  }
  // Block comments keep their line breaks, so reported line numbers stay right.
  const code = "/* one\n two\n three */\nfetch(u);";
  assert.equal(findNetworkCalls(stripComments(code, ".js"))[0].line, 4);
});
