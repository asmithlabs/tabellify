// Feature 010 AC10 [auto]: secrets and paper text never go into a log call in the AI files
// (ADR-0022 §4: the key never in Debug Output; ADR-0023 §4 and ADR-0026 P9: Debug Output gets
// counts, codes and timings only, never prompts, quotes, paper text or titles).
//
// Scope: every src/content/ai-*.js file, AND every other .js file under src/ whose code
// (comments removed) names TabellifyAiKeyStore, TabellifyAiClient or TabellifyAiProvider:
// that is where keys, requests and answers are handled (today only the ai-*.js files; the
// workspace controller joins automatically when it starts using them). In those files every
// argument of a log call must be on an ALLOWLIST (spec F010 AC10, ADR-0023 §4: counts, codes
// and timings only):
//   - a string literal ('…', "…"), or a number;
//   - a template literal `…` whose ${…} parts are each an allowed name (below);
//   - an allowed name, or a property of one (counts.kept): provider, status, statusOrCode,
//     code, counts, reason, detail, phase;
//   - several of these joined with "+".
// Anything else (paper, suggestions, answer, item, e, JSON.stringify(…), a call …) is
// flagged. Log calls are: Zotero.debug( / logError( / log( / warn(, console.<any>(, dump(,
// Cu.reportError( (or Components.utils.reportError(), Services.console.logStringMessage( /
// logMessage(, and a log helper named log, debug, info, warn, error or trace on any receiver
// (log(, this.debug(, W.warn(, …; not Math.log). Each also as an optional call (`?.(`,
// `Zotero?.debug(`), through bracket access (`Zotero["debug"](`), and through `.call(` /
// `.apply(` (all their arguments are checked, the `this` value too: strict on purpose).
// Also flagged: a log function used as a value instead of being called there: stored
// under another name (`const d = Zotero.debug`, `{ w: console.warn }`) or passed on
// (`.catch(Zotero.logError)`, `forEach(Zotero.debug)`), whose calls the patterns above
// would not see.
// And in the same files, the arguments of `Error(`, `TypeError(` and `RangeError(` must be
// string literals: an error's message can reach Debug Output when it is logged or reported.
//
// HEURISTIC, not a proof (like the other static guards): a value copied into a variable
// with an allowed name first is not caught. The unit tests (tests/unit/ai-client.test.mjs)
// check the real log lines; review is the third line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../helpers/strip-comments.mjs";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const contentDir = join(srcDir, "content");

/** The only names a log call in an AI file may pass (spec F010 AC10: counts and codes). */
export const ALLOWED_LOG_NAMES = ["provider", "status", "statusOrCode", "code", "counts", "reason", "detail", "phase"];

/** The globals whose users handle keys, requests and answers (see the scope above). */
export const AI_GLOBALS = ["TabellifyAiKeyStore", "TabellifyAiClient", "TabellifyAiProvider"];

/**
 * A member access to a property named by the regular expression `names`: `.name`,
 * `?.name`, or bracket access `["name"]` / `['name']` / `[`name`]` (also after `?.`).
 * @param {string} names
 */
const member = (names) =>
  `(?:\\s*\\??\\.\\s*(?:${names})(?![\\w$])|\\s*(?:\\?\\.)?\\s*\\[\\s*["'\`](?:${names})["'\`]\\s*\\])`;

/** The log functions themselves (without the call's "("). */
const LOG_FUNCTIONS = [
  `\\bZotero${member("debug|logError|log|warn")}`,
  `\\bconsole${member("[\\w$]+")}`,
  "(?<![\\w$.])dump(?![\\w$])",
  `\\b(?:Cu|Components${member("utils")})${member("reportError")}`,
  `\\bServices${member("console")}${member("log(?:StringMessage|Message)")}`,
];

/** Log helper names: called on any receiver (or none) they count as log calls. */
const LOG_HELPERS = "log|debug|info|warn|error|trace";

/**
 * How a log function is called: directly, as an optional call `?.(`, or with `.call(` /
 * `.apply(` (also `?.call(`).
 */
const CALL_SUFFIX = "\\s*(?:\\?\\.\\s*)?(?:\\??\\.\\s*(?:call|apply)\\s*(?:\\?\\.\\s*)?)?\\(";

/**
 * Start of a log call: one of LOG_FUNCTIONS, or a log helper: log( / a.debug( / a.b.warn( /
 * a["error"]( … (not Math.log).
 */
const LOG_CALL = new RegExp(
  // The whole alternation in one group, so CALL_SUFFIX follows every alternative.
  `(?:${[
    ...LOG_FUNCTIONS,
    `(?<![\\w$.])(?!Math\\s*\\??\\.)(?:[\\w$]+\\s*\\??\\.\\s*)*(?:${LOG_HELPERS})(?![\\w$])`,
    `(?<![\\w$.])(?!Math\\b)(?:[\\w$]+\\s*\\??\\.\\s*)*[\\w$]+\\s*(?:\\?\\.)?\\s*\\[\\s*["'\`](?:${LOG_HELPERS})["'\`]\\s*\\]`,
  ].map((p) => `(?:${p})`).join("|")})${CALL_SUFFIX}`,
  "g",
);

/**
 * A log function used as a VALUE, not called right there: stored under another name
 * (`= Zotero.debug`, `: console.warn`, `= Services.console.logMessage.bind(…)`) or passed on
 * (`.catch(Zotero.logError)`, `forEach(Zotero.debug)`). Its later calls would not be seen.
 */
const LOGGER_ALIAS = new RegExp(
  `(?:${LOG_FUNCTIONS.join("|")})(?!\\s*\\(|\\s*\\?\\.\\s*\\(|\\s*\\??\\.\\s*(?:call|apply)\\s*(?:\\?\\.\\s*)?\\()`,
  "g",
);

/** `Error(`, `TypeError(`, `RangeError(` (with or without `new`). */
const ERROR_CALL = /(?<![\w$.])(?:Error|TypeError|RangeError)\s*\(/g;

/** An allowed name, or a property chain on one (counts.kept). */
const ALLOWED_VALUE_RE = new RegExp(`^(?:${ALLOWED_LOG_NAMES.join("|")})(?:\\s*\\.\\s*[A-Za-z_$][\\w$]*)*$`);

/**
 * Argument text of every log call in `code` (comments already removed), with parentheses
 * matched by counting.
 * @param {string} code
 * @returns {Array<{ line: number, args: string, definition: boolean }>}
 */
export function logCalls(code) {
  return callsOf(code, LOG_CALL);
}

/**
 * Argument text of every call matched by `re` (a global pattern ending at the call's "("),
 * with parentheses matched by counting.
 * @param {string} code
 * @param {RegExp} re
 * @returns {Array<{ line: number, args: string, definition: boolean }>}
 */
function callsOf(code, re) {
  const out = [];
  for (const m of code.matchAll(re)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < code.length && depth > 0; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")") depth--;
    }
    // `log(message) {` is a method or function DEFINITION, not a call.
    const definition = /^\s*\{/.test(code.slice(i, i + 20));
    out.push({ line: code.slice(0, m.index).split("\n").length, args: code.slice(start, i - 1), definition });
  }
  return out;
}

/**
 * Split `text` at top-level `sep` characters (not inside brackets, strings or templates).
 * @param {string} text
 * @param {string} sep  one character
 * @returns {string[]}
 */
export function splitTopLevel(text, sep) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"' || c === "`") {
      // Skip the whole literal (a template's ${…} parts are checked separately).
      let j = i + 1;
      let inner = 0;
      while (j < text.length && (text[j] !== c || inner > 0)) {
        if (text[j] === "\\") j++;
        else if (c === "`" && text[j] === "$" && text[j + 1] === "{") { inner++; j++; }
        else if (c === "`" && inner > 0 && text[j] === "}") inner--;
        j++;
      }
      i = j;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * The code of each ${…} part of a template literal, or null when `text` is not exactly one
 * template literal.
 * @param {string} text  trimmed
 * @returns {string[] | null}
 */
function templateParts(text) {
  if (!text.startsWith("`") || !text.endsWith("`") || text.length < 2) return null;
  const parts = [];
  let i = 1;
  const end = text.length - 1;
  while (i < end) {
    if (text[i] === "\\") { i += 2; continue; }
    if (text[i] === "`") return null; // two templates side by side, not one
    if (text[i] === "$" && text[i + 1] === "{") {
      let depth = 1;
      let k = i + 2;
      for (; k < end && depth > 0; k++) {
        if (text[k] === "{") depth++;
        else if (text[k] === "}") depth--;
      }
      parts.push(text.slice(i + 2, k - 1));
      i = k;
      continue;
    }
    i++;
  }
  return parts;
}

/**
 * Whether one operand of a log argument is allowed (see the allowlist at the top).
 * @param {string} operand
 * @returns {boolean}
 */
export function allowedLogOperand(operand) {
  const t = operand.trim();
  if (/^(["'])(?:\\.|(?!\1)[^\\])*\1$/.test(t)) return true; // a string literal
  if (/^-?\d[\d_]*(?:\.\d+)?$/.test(t)) return true; // a number
  if (ALLOWED_VALUE_RE.test(t)) return true;
  const parts = templateParts(t);
  return parts !== null && parts.every((p) => ALLOWED_VALUE_RE.test(p.trim()));
}

/**
 * @param {string} code  Text with comments already removed
 * @returns {Array<{ line: number, name: string, text: string }>}
 */
export function findSecretLogs(code) {
  const hits = [];
  for (const { line, args, definition } of logCalls(code)) {
    // A log helper's own definition, e.g. `log(message) {`, is not a call.
    if (definition) continue;
    const bad = splitTopLevel(args, ",")
      .filter((arg) => arg.trim() !== "")
      .flatMap((arg) => splitTopLevel(arg, "+"))
      .find((operand) => !allowedLogOperand(operand));
    if (bad !== undefined) hits.push({ line, name: bad.replace(/\s+/g, " ").trim(), text: args.replace(/\s+/g, " ").trim() });
  }
  for (const m of code.matchAll(LOGGER_ALIAS)) {
    hits.push({ line: code.slice(0, m.index).split("\n").length, name: "logger alias", text: m[0].replace(/\s+/g, " ").trim() });
  }
  for (const { line, args } of callsOf(code, ERROR_CALL)) {
    const bad = splitTopLevel(args, ",").find((arg) => !isStringLiteral(arg.trim()));
    if (bad !== undefined && args.trim() !== "") {
      hits.push({ line, name: "error message", text: args.replace(/\s+/g, " ").trim() });
    }
  }
  return hits;
}

/**
 * A plain string literal: '…', "…", or a template literal without ${…} parts.
 * @param {string} t  trimmed
 */
function isStringLiteral(t) {
  if (/^(["'])(?:\\.|(?!\1)[^\\])*\1$/.test(t)) return true;
  const parts = templateParts(t);
  return parts !== null && parts.length === 0;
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

test("AC10: every log call in the AI files passes only allowlisted values (no secret, request, answer or paper text)", () => {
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
  assert.deepEqual(calls.filter((c, i) => !logCalls(code)[i].definition), ["`Tabellify: AI request ${provider} ${statusOrCode}`"]);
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
    // anything not on the allowlist: whole objects with innocent names
    "log(paper);",
    "W.helpers.log(paper);",
    "deps.log(suggestions);",
    "Zotero.debug(suggestions);",
    "Zotero.debug(`Tabellify: ${suggestions.length} ${answer}`);",
    "log(item, 'x');",
    "log(entry);",
    "log(data);",
    "log(json);",
    "log(run);",
    "Zotero.logError(e);",
    "log('x' + paper.title);",
    "log(`${counts.kept} ${String(paper)}`);",
    "log(provider, paper);",
    "log(counts[paper]);",
    "log(`a` `b`);",
    "Services.console.logMessage(msg);",
    // a log function under another name (its calls would not be seen)
    "const d = Zotero.debug; d(paper);",
    "let warn = console.warn;",
    "const L = { w: Zotero.debug };",
    "this.out = Services.console.logStringMessage.bind(Services.console);",
    "const w = dump;",
    // optional calls and bracket access
    "Zotero.debug?.(paper);",
    "Zotero?.debug(paper);",
    "Zotero?.debug?.(paper);",
    "console?.log(quote);",
    'Zotero["debug"](paper);',
    "Zotero['logError'](e);",
    "console[`warn`](text);",
    'Services.console["logStringMessage"](text);',
    "log?.(paper);",
    "this.log?.(paper);",
    'this["log"](paper);',
    // .call( / .apply(
    "Zotero.debug.call(Zotero, paper);",
    "Zotero.debug.apply(Zotero, [paper]);",
    "console.log.call(console, quote);",
    "this.log.call(this, paper);",
    // a log function passed on, not called
    "promise.catch(Zotero.logError);",
    "lines.forEach(Zotero.debug);",
    "texts.map(console.log);",
    "run(dump);",
    "setTimeout(Cu.reportError, 0, e);",
    // helper names on any receiver
    "debug(paper);",
    "this.info(`t ${text}`);",
    "W.warn(quote);",
    "logger.error(e);",
    "deps.trace(answer);",
    "a.b.debug(response);",
    // error messages built from values
    "throw new Error(`no ${data.schemaVersion}`);",
    "throw new TypeError('bad ' + key);",
    "throw RangeError(paper.title);",
    "reject(new Error(message));",
    'throw new Error("x", { cause: e });',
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
    "log(`AI: ${counts.kept} kept, ${counts.unverified} unverified`);",
    "log(message) { return 1; }",
    "Zotero.debug(`run: ${reason} ${detail} ${phase} ${code}`);",
    "log(`Tabellify: AI request ${provider} ${statusOrCode}`);",
    "log('Tabellify: AI ' + provider + ' ' + 3);",
    "log(\"it's \\\"fine\\\"\", 42);",
    "log(`a \\` b`);",
    "const d = Zotero.debug(`Tabellify: ${code}`);",
    "Services.console.logMessage(`Tabellify: ${counts.kept}`);",
    "dump(\"Tabellify: started\\n\");",
    "Cu.reportError(\"Tabellify: could not save ai-runs.json\");",
    "Services.console.logStringMessage(`Tabellify: ${counts.kept} suggestions`);",
    "log(`JSON.stringify is never used here`);",
    "const n = Math.log(x);",
    "const n = Math?.log(x);",
    "Zotero.debug?.(`Tabellify: ${code}`);",
    'Zotero["debug"]("Tabellify: started");',
    "this.warn('Tabellify: key missing');",
    "logger.error(`Tabellify: ${reason} ${detail}`);",
    'throw new TypeError("ai-invalid-paper");',
    "throw new Error('file too large');",
    "throw new RangeError(`fixed text`);",
    "const e = new Error();",
    "const s = { error: code, debugging: true };",
    "if (result.error) return result.error;",
    "const fn = Zotero.debugMode;",
    "classifyHttpError(provider, status);",
    "this.limitError('quote');",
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
