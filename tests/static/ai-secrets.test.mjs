// Feature 010 AC10 [auto]: secrets and paper text never go into a log call in the AI files
// (ADR-0022 §4: the key never in Debug Output; ADR-0023 §4 and ADR-0026 P9: Debug Output gets
// counts, codes and timings only, never prompts, quotes, paper text or titles).
//
// Scope: every src/content/ai-*.js file (today ai-client.js; the provider model, key store,
// runs store and annotation writer join automatically when they land). In those files, no
// call to Zotero.debug(, Zotero.logError(, console.<anything>( or a log helper
// (log(, this.log(, W.log(, …) may pass an identifier named key, apiKey, prompt, quote, text
// or title, as an argument, inside a template ${…}, or as a property (x.apiKey).
// Text inside string literals does not count ("Key saved" is not the variable `key`).
//
// HEURISTIC, not a proof (like the other static guards): a key copied into a variable with
// an innocent name first is not caught. The unit tests (tests/unit/ai-client.test.mjs) check
// the real log lines; review is the third line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../helpers/strip-comments.mjs";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");

/** Identifiers that must never reach a log call in an AI file (spec F010 AC10). */
export const FORBIDDEN_NAMES = ["key", "apiKey", "prompt", "quote", "text", "title"];

/** Start of a log call: Zotero.debug(, Zotero.logError(, console.x(, log( / a.log(. */
const LOG_CALL = /(?:\bZotero\s*\.\s*(?:debug|logError)|\bconsole\s*\.\s*[\w$]+|(?<![\w$])(?:[\w$]+\s*\.\s*)?log)\s*\(/g;

const FORBIDDEN_RE = new RegExp(`(?<![\\w$])(?:${FORBIDDEN_NAMES.join("|")})(?![\\w$])`);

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
    const m = codeOnly(args).match(FORBIDDEN_RE);
    if (m) hits.push({ line, name: m[0], text: args.replace(/\s+/g, " ").trim() });
  }
  return hits;
}

const aiFiles = readdirSync(contentDir).filter((f) => /^ai-.*\.js$/.test(f)).sort();

test("AC10: no log call in src/content/ai-*.js passes key / apiKey / prompt / quote / text / title", () => {
  assert.ok(aiFiles.includes("ai-client.js"), "ai-client.js not scanned (check is vacuous)");
  let calls = 0;
  const violations = [];
  for (const f of aiFiles) {
    const code = stripComments(readFileSync(join(contentDir, f), "utf8"), ".js");
    calls += logCalls(code).length;
    for (const hit of findSecretLogs(code)) violations.push(`src/content/${f}:${hit.line} [${hit.name}] ${hit.text}`);
  }
  assert.ok(calls >= 1, "no log call found in the AI files (pattern broken?)");
  assert.deepEqual(violations, [], `log calls with secrets or paper text:\n${violations.join("\n")}`);
});

test("AC10: ai-client.js logs only the fixed \"Tabellify: AI request\" line", () => {
  const code = stripComments(readFileSync(join(contentDir, "ai-client.js"), "utf8"), ".js");
  const calls = logCalls(code).map((c) => c.args.trim());
  assert.deepEqual(calls, ["`Tabellify: AI request ${provider} ${result.ok ? result.status : result.error}`"]);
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
  ]) {
    assert.ok(findSecretLogs(code).length > 0, `not caught: ${code}`);
  }
});

test("AC10: self-test: safe log calls are not flagged", () => {
  for (const code of [
    "Zotero.debug(`Tabellify: AI request ${provider} ${status}`);",
    "this.log('Key saved');",
    "this.log(\"title and text are never logged\");",
    "log(`AI: ${counts.keyed} papers, ${textLength} characters`);",
    "log(message) { Zotero.debug(`Tabellify: ${message}`); }",
    "Zotero.debug(`run ${run.id}: ${quotes.length} quotes`);",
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
