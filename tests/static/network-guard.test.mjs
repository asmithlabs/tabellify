// Feature 010 AC7 [auto]: network guard (ADR-0021 §3 and §9, ADR-0026 P8).
//
// Tabellify may talk to the internet from exactly ONE file, src/content/ai-client.js, and
// only to the two AI providers. This test fails if:
//   1. any other file under src/ contains `fetch(`, `XMLHttpRequest` or `Zotero.HTTP.`;
//   2. ai-client.js contains an `https://` (or `http://`, `ws://`, `wss://`) address other
//      than the two base URLs `https://api.anthropic.com/` and `https://api.openai.com/`;
//   3. ai-client.js does not ask for `redirect: "error"` (so a redirect to another host
//      fails instead of being followed), `credentials: "omit"`, `cache: "no-store"` and
//      `referrerPolicy: "no-referrer"`.
//
// Like the other static guards this is a HEURISTIC on text, not a proof: a call built
// dynamically (globalThis["fe" + "tch"]) is not caught. Review is the second line.
// Rule 1 ignores comments (teaching comments may name the APIs); rule 2 reads the raw text
// INCLUDING comments, on purpose: a web address in ai-client.js is suspicious anywhere.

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

/** Network APIs that only NETWORK_FILE may use. */
export const NETWORK_PATTERNS = [
  { name: "fetch(", re: /(?<![\w$])fetch\s*\(/ },
  { name: "XMLHttpRequest", re: /\bXMLHttpRequest\b/ },
  { name: "Zotero.HTTP.", re: /\bZotero\s*\.\s*HTTP\s*\./ },
];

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
 * @returns {Array<{ line: number, pattern: string, text: string }>}
 */
export function findNetworkCalls(code) {
  const hits = [];
  code.split("\n").forEach((text, i) => {
    for (const { name, re } of NETWORK_PATTERNS) {
      if (re.test(text)) hits.push({ line: i + 1, pattern: name, text: text.trim() });
    }
  });
  return hits;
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
  const found = text.match(/\b(?:https?|wss?):\/\/[^\s"'`<>)\]}]*/gi) ?? [];
  return found.filter((url) => !ALLOWED_URLS.includes(url));
}

test("AC7: only content/ai-client.js contains fetch( / XMLHttpRequest / Zotero.HTTP.", () => {
  const files = listFiles(srcDir).filter((f) => TEXT_EXT.has(extname(f)));
  assert.ok(files.some((f) => rel(f) === "content/workspace.js"), "workspace.js not scanned (check is vacuous)");
  const violations = [];
  for (const file of files) {
    if (rel(file) === NETWORK_FILE) continue;
    const code = stripComments(readFileSync(file, "utf8"), extname(file));
    for (const hit of findNetworkCalls(code)) violations.push(`src/${rel(file)}:${hit.line} [${hit.pattern}] ${hit.text}`);
  }
  assert.deepEqual(violations, [], `network calls outside ${NETWORK_FILE}:\n${violations.join("\n")}`);
});

test("AC7: content/ai-client.js exists and makes its one fetch call (not vacuous)", () => {
  const code = stripComments(readFileSync(join(srcDir, NETWORK_FILE), "utf8"), ".js");
  const fetches = findNetworkCalls(code).filter((h) => h.pattern === "fetch(");
  assert.equal(fetches.length, 1, `expected exactly one fetch( call, found ${fetches.length}`);
  // Even the network file uses neither XHR nor Zotero.HTTP (ADR-0021 option C rejected).
  assert.deepEqual(findNetworkCalls(code).filter((h) => h.pattern !== "fetch("), []);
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
  ]) {
    assert.ok(findNetworkCalls(code).length > 0, `not caught: ${code}`);
  }
  for (const code of ["const prefetch = 1;", "refetchAll()", "this.fetched = true;", "win.fetch.bind(win)"]) {
    assert.deepEqual(findNetworkCalls(code), [], `false positive: ${code}`);
  }
  assert.deepEqual(foreignUrls('"https://api.anthropic.com/" "https://api.openai.com/"'), []);
  assert.deepEqual(foreignUrls('"https://evil.example/"'), ["https://evil.example/"]);
  assert.deepEqual(foreignUrls('"https://api.openai.com/v1/x"'), ["https://api.openai.com/v1/x"]);
  assert.deepEqual(foreignUrls("see http://api.anthropic.com/"), ["http://api.anthropic.com/"]);
  assert.deepEqual(foreignUrls("HTTPS://API.ANTHROPIC.COM/"), ["HTTPS://API.ANTHROPIC.COM/"]);
});
