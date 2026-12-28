// Feature 006d AC2–AC4: unit tests for the pure model of what a tag cell shows
// (src/content/cell-content-model.js). Loaded in an empty node:vm sandbox with the one model
// it uses, so passing also proves it needs no Zotero, DOM or file globals.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({});
for (const name of ["tag-monitor-model.js", "cell-content-model.js"]) {
  vm.runInContext(readFileSync(join(dir, name), "utf8"), sandbox, { filename: name });
}
const M = sandbox.TabellifyCellContent;

/** The result as plain data of this realm: [[tag, passages], …]. */
const cells = (highlights, mode) => JSON.parse(JSON.stringify([...M.cells(highlights, mode)]));
const highlight = (text, tags, more = {}) => ({ text, comment: null, page: null, tags: tags.map((tag) => ({ tag })), ...more });

test("AC2: only the three modes; anything else is the default (✓ only)", () => {
  assert.equal(M.DEFAULT_MODE, "presence");
  for (const mode of ["presence", "highlights", "comments"]) assert.equal(M.mode(mode), mode);
  for (const bad of [undefined, null, "", "HIGHLIGHTS", 1, true, {}, "__proto__"]) assert.equal(M.mode(bad), "presence");
});

test("AC2: ✓ only gives no passages at all", () => {
  assert.deepEqual(cells([highlight("x", ["T"])], "presence"), []);
  assert.deepEqual(cells([highlight("x", ["T"])], "nonsense"), []);
});

test("AC3: each tag gets its highlights in the given order; one highlight can fill several tags", () => {
  assert.deepEqual(cells([
    highlight("First", ["A", "B"], { page: "2" }),
    highlight("Second", ["A"], { page: "xii" }),
  ], "highlights"), [
    ["A", [{ text: "First", comment: "", page: "2" }, { text: "Second", comment: "", page: "xii" }]],
    ["B", [{ text: "First", comment: "", page: "2" }]],
  ]);
});

test("AC3: automatic tags never fill a cell; tag names are trimmed as in the counting rule", () => {
  assert.deepEqual(cells([{ text: "x", tags: [{ tag: "Auto", type: 1 }, { tag: " T " }, { tag: "" }] }], "highlights"),
    [["T", [{ text: "x", comment: "", page: "" }]]]);
});

test("AC3: comments only in the comments mode; a note without text shows its comment there", () => {
  const list = [
    highlight("Text", ["T"], { comment: "My comment" }),
    highlight(null, ["T"], { comment: "A note", page: "3" }),
    highlight(null, ["Ink"]),
  ];
  assert.deepEqual(cells(list, "highlights"), [["T", [{ text: "Text", comment: "", page: "" }]]]);
  assert.deepEqual(cells(list, "comments"), [["T", [
    { text: "Text", comment: "My comment", page: "" }, { text: "", comment: "A note", page: "3" }]]]);
});

test("AC3: the same passage twice counts once; the same text on another page is kept", () => {
  const list = [highlight("x", ["T", "T"], { page: "1" }), highlight("x", ["T"], { page: "1" }), highlight("x", ["T"], { page: "2" })];
  assert.deepEqual(cells(list, "highlights")[0][1].map((p) => p.page), ["1", "2"]);
});

test("AC4: PDF line breaks become spaces; control and direction characters are removed; markup stays text", () => {
  assert.equal(M.clean("  heat\r\n index\t\u00A0was  high "), "heat index was high");
  assert.equal(M.clean("a\u0000b\u202Ec\u2066d"), "abcd");
  assert.equal(M.clean("<b>x</b>"), "<b>x</b>");
  assert.equal(M.clean(null), "");
  assert.equal(M.clean(undefined), "");
});

test("AC4: missing, empty and odd input gives empty cells, never an error; tag names are safe keys", () => {
  assert.deepEqual(cells(undefined, "highlights"), []);
  assert.deepEqual(cells([null, {}, { text: "x" }, { text: "x", tags: null }], "comments"), []);
  assert.deepEqual(cells([highlight("x", ["__proto__"])], "highlights"), [["__proto__", [{ text: "x", comment: "", page: "" }]]]);
});

test("AC6: the CSV text: text (page) [comment], one passage per line", () => {
  assert.equal(M.csvText([
    { text: "A", comment: "", page: "4" }, { text: "B", comment: "why", page: "" }, { text: "", comment: "note", page: "xi" },
  ], "p."), "A (p. 4)\nB [why]\n(p. xi) [note]");
  assert.equal(M.csvText([], "p."), "");
  assert.equal(M.csvText(undefined, "p."), "");
});
