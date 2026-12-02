// Feature 010 AC10 [auto]: secrets and paper text never go into a log call in the AI files
// (ADR-0022 §4: the key never in Debug Output; ADR-0023 §4 and ADR-0026 P9: Debug Output gets
// counts, codes and timings only, never prompts, quotes, paper text or titles).
//
// Scope: every src/content/ai-*.js file, AND every other .js file under src/ whose code
// (comments removed) names TabellifyAiKeyStore, TabellifyAiClient or TabellifyAiProvider:
// that is where keys, requests and answers are handled (today only the ai-*.js files; the
// workspace controller joins automatically when it starts using them). In those files, no
// log call may pass an identifier named key, apiKey, prompt, quote, text, title, auth,
// headers, init, body, bodyText, pages, hint, hints, plain, cipher, password, request,
// response or result, as an argument, inside a template ${…}, or as a property (x.apiKey),
// and no log call may contain JSON.stringify (it would copy a whole object, whatever its
// field names). Log calls are: Zotero.debug( / logError( / log( / warn(, console.<any>(,
// dump(, Cu.reportError( (or Components.utils.reportError(),
// Services.console.logStringMessage(, and a log helper (log(, this.log(, W.log(, …).
// Text inside string literals does not count ("Key saved" is not the variable `key`).
//
// HEURISTIC, not a proof (like the other static guards): a key copied into a variable with
// an innocent name first is not caught. The unit tests (tests/unit/ai-client.test.mjs) check
// the real log lines; review is the third line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../helpers/strip-comments.mjs";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const contentDir = join(srcDir, "content");

/** Identifiers that must never reach a log call in an AI file (spec F010 AC10). */
export const FORBIDDEN_NAMES = [
  "key", "apiKey", "prompt", "quote", "text", "title",
  // request and answer parts: the key header, the paper text, the raw answer
  "auth", "headers", "init", "body", "bodyText", "pages", "hint", "hints",
  // key store values
  "plain", "cipher", "password",
  // whole objects that hold any of the above
  "request", "response", "result",
];

/** The globals whose users handle keys, requests and answers (see the scope above). */
export const AI_GLOBALS = ["TabellifyAiKeyStore", "TabellifyAiClient", "TabellifyAiProvider"];

/**
 * Start of a log call: Zotero.debug( / logError( / log( / warn(, console.x(, dump(,
 * Cu.reportError( / Components.utils.reportError(, Services.console.logStringMessage(,
 * log( / a.log(.
 */
const LOG_CALL = new RegExp(
  [
    "\\bZotero\\s*\\.\\s*(?:debug|logError|log|warn)",
    "\\bconsole\\s*\\.\\s*[\\w$]+",
    "(?<![\\w$.])dump",
    "\\b(?:Cu|Components\\s*\\.\\s*utils)\\s*\\.\\s*reportError",
    "\\bServices\\s*\\.\\s*console\\s*\\.\\s*logStringMessage",
    "(?<![\\w$])(?:[\\w$]+\\s*\\.\\s*)?log",
  ].map((p) => `(?:${p})`).join("|") + "\\s*\\(",
  "g",
);

const FORBIDDEN_RE = new RegExp(`(?<![\\w$])(?:${FORBIDDEN_NAMES.join("|")})(?![\\w$])`);

/** JSON.stringify copies a whole object into the line, whatever its field names. */
const STRINGIFY_RE = /\bJSON\s*\.\s*stringify\b/;

/**
 * Argument text of every log call in `code` (comments already removed), with parentheses
 * matched by counting.
 * @param {string} code
 * @returns {Array<{ line: number, args: string }>}
 */
export function logCalls(code) {
  const out = [];
  for (const m of code.matchAll(LOG_CALL)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < code.length && depth > 0; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")") depth--;
    }
    out.push({ line: code.slice(0, m.index).split("\n").length, args: code.slice(start, i - 1) });
  }
  return out;
}

/**
 * Remove the literal text of strings, keeping the code inside template `${…}` parts.
 * '…' and "…" become '' and ""; `a ${x} b` becomes ` ${x} `.
 * @param {string} args
 */
export function codeOnly(args) {
  let out = "";
  let i = 0;
  while (i < args.length) {
    const c = args[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < args.length && args[j] !== c) j += args[j] === "\\" ? 2 : 1;
      out += c + c;
      i = j + 1;
    } else if (c === "`") {
      let j = i + 1;
      out += "`";
      while (j < args.length && args[j] !== "`") {
        if (args[j] === "\\") { j += 2; continue; }
        if (args[j] === "$" && args[j + 1] === "{") {
          let depth = 1;
          let k = j + 2;
          for (; k < args.length && depth > 0; k++) {
            if (args[k] === "{") depth++;
            else if (args[k] === "}") depth--;
          }
          out += ` ${codeOnly(args.slice(j + 2, k - 1))} `;
          j = k;
          continue;
        }
        j++;
      }
      out += "`";
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * @param {string} code  Text with comments already removed
 * @returns {Array<{ line: number, name: string, text: string }>}
 */
export function findSecretLogs(code) {
  const hits = [];
  for (const { line, args } of logCalls(code)) {
    // Skip a helper's own definition, e.g. `log(message) {`.
    if (/^\s*message\s*$/.test(args)) continue;
    const code = codeOnly(args);
    const m = code.match(FORBIDDEN_RE) ?? code.match(STRINGIFY_RE);
    if (m) hits.push({ line, name: m[0].replace(/\s+/g, ""), text: args.replace(/\s+/g, " ").trim() });
  }
  return hits;
}

/**
 * The files in scope: content/ai-*.js, and any other file whose code (comments removed)
 * names one of AI_GLOBALS.
 * @param {Array<{ path: string, code: string }>} files  path under src/ ("/" separators)
 * @returns {string[]} the paths in scope
 */
export function aiScope(files) {
  const uses = new RegExp(`(?<![\\w$])(?:${AI_GLOBALS.join("|")})(?![\\w$])`);
  return files.filter(({ path, code }) => /^content\/ai-[^/]*\.js$/.test(path) || uses.test(code)).map((f) => f.path);
}

function listJs(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = join(dir, d.name);
    if (d.isDirectory()) return listJs(full);
    return d.isFile() && [".js", ".mjs"].includes(extname(d.name)) ? [full] : [];
  });
}

const srcFiles = listJs(srcDir).map((full) => ({
  path: relative(srcDir, full).split(sep).join("/"),
  code: stripComments(readFileSync(full, "utf8"), extname(full)),
}));
const scope = aiScope(srcFiles);

test("AC10: no log call in the AI files passes a secret, request, answer or paper text, or JSON.stringify", () => {
  assert.ok(scope.includes("content/ai-client.js"), "ai-client.js not scanned (check is vacuous)");
  assert.ok(scope.includes("content/ai-key-store.js"), "ai-key-store.js not scanned");
  let calls = 0;
  const violations = [];
  for (const { path, code } of srcFiles.filter((f) => scope.includes(f.path))) {
    calls += logCalls(code).length;
    for (const hit of findSecretLogs(code)) violations.push(`src/${path}:${hit.line} [${hit.name}] ${hit.text}`);
  }
  assert.ok(calls >= 1, "no log call found in the AI files (pattern broken?)");
  assert.deepEqual(violations, [], `log calls with secrets or paper text:\n${violations.join("\n")}`);
});

test("AC10: ai-client.js logs only the fixed \"Tabellify: AI request\" line", () => {
  const code = stripComments(readFileSync(join(contentDir, "ai-client.js"), "utf8"), ".js");
  const calls = logCalls(code).map((c) => c.args.trim());
  assert.deepEqual(calls, ["`Tabellify: AI request ${provider} ${statusOrCode}`"]);
  assert.doesNotMatch(code, /\bconsole\s*\./);
  assert.doesNotMatch(code, /\bZotero\b/);
});

test("AC10: self-test: forbidden identifiers in log calls are caught", () => {
  for (const code of [
    "Zotero.debug(`Tabellify: key ${key}`);",
    "Zotero.debug('x' + apiKey);",
    "Zotero.logError(prompt);",
    "console.log(quote);",
    "console.error(`t: ${paper.text}`);",
    "this.log(`title ${item.title}`);",
    "log(auth.apiKey);",
    "W.log(`${ `${text}` }`);",
    "Zotero.debug(`a ${f(key)} b`);",
    // more names
    "log(`AI ${result.status}`);",
    "Zotero.debug(`h ${init.headers}`);",
    "log(res.bodyText);",
    "this.log(`pages ${paper.pages.length}`);",
    "log(auth);",
    "Zotero.debug(String(response));",
    "log(`hint: ${hints[t]}`);",
    "log(`${request.url}`);",
    "log(cipher);",
    "log(entry.password);",
    "log(plain);",
    "log(req.body);",
    // more log calls
    "dump(`key ${apiKey}\\n`);",
    "Cu.reportError(result);",
    "Components.utils.reportError(response);",
    "Services.console.logStringMessage(`t ${text}`);",
    "Zotero.log(prompt);",
    "Zotero.warn(quote);",
    // JSON.stringify inside a log call copies whole objects
    "log(JSON.stringify(stats));",
    "Zotero.debug(`run ${JSON.stringify(run)}`);",
    "dump(JSON .stringify(x));",
  ]) {
    assert.ok(findSecretLogs(code).length > 0, `not caught: ${code}`);
  }
});

test("AC10: self-test: the scope takes ai-*.js and any file that names an AI global", () => {
  const files = [
    { path: "content/ai-runs-store.js", code: "var X = 1;" },
    { path: "content/workspace.js", code: "const c = TabellifyAiClient.create(deps);" },
    { path: "content/other.js", code: "const k = await TabellifyAiKeyStore.create({}).getKey(p);" },
    { path: "bootstrap.js", code: "const r = TabellifyAiProvider.buildTestKeyRequest(p, m);" },
    { path: "content/table.js", code: "const notAi = MyTabellifyAiClientLike;" },
    { path: "content/csv-model.js", code: "var TabellifyCsv = {};" },
  ];
  assert.deepEqual(aiScope(files), ["content/ai-runs-store.js", "content/workspace.js", "content/other.js", "bootstrap.js"]);
});

test("AC10: self-test: safe log calls are not flagged", () => {
  for (const code of [
    "Zotero.debug(`Tabellify: AI request ${provider} ${status}`);",
    "this.log('Key saved');",
    "this.log(\"title and text are never logged\");",
    "log(`AI: ${counts.keyed} papers, ${textLength} characters`);",
    "log(message) { Zotero.debug(`Tabellify: ${message}`); }",
    "Zotero.debug(`run ${run.id}: ${quotes.length} quotes`);",
    "log(`Tabellify: AI request ${provider} ${statusOrCode}`);",
    "dump(\"Tabellify: started\\n\");",
    "Cu.reportError(\"Tabellify: could not save ai-runs.json\");",
    "Services.console.logStringMessage(`Tabellify: ${count} suggestions`);",
    "log(`JSON.stringify is never used here`);",
    "const n = Math.log(x);",
  ]) {
    assert.deepEqual(findSecretLogs(code), [], `false positive on: ${code}`);
  }
});

// The other half of AC10 (the key field is <input type="password" autocomplete="off">)
// belongs to the AI settings UI, task T6 (workspace.xhtml). It is recorded here so it is
// not forgotten; T6 replaces this todo with a real check.
test("AC10 (T6): the API key input is type=\"password\" with autocomplete=\"off\"", {
  todo: "F010 T6 adds the AI settings UI and this check",
});
