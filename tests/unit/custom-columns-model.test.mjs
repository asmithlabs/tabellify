// Feature 009: the pure rules of your own columns (src/content/custom-columns-model.js), and
// how they reach the CSV and the Excel file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { readZip } from "../helpers/zip.mjs";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({ TextEncoder });
for (const name of ["tag-monitor-model.js", "custom-columns-model.js", "cell-content-model.js", "csv-model.js", "xlsx-model.js"]) {
  vm.runInContext(readFileSync(join(contentDir, name), "utf8"), sandbox, { filename: name });
}
const M = sandbox.TabellifyCustomColumns;
const plain = (v) => JSON.parse(JSON.stringify(v));
const P1 = "1/ITEM0101";
const P2 = "1/ITEM0102";

/** Three columns (u1 choice, u2 number, u3 yes/no) and a few values. */
function sample() {
  let d = M.emptyData();
  for (const form of [
    { name: "Study design", type: "choice", choices: "Cohort\nCase-crossover\n\nCohort" },
    { name: "Sample size", type: "number" },
    { name: "Include", type: "yesno" },
  ]) d = M.addColumn(d, form).data;
  d = M.setValue(d, P1, "u1", "Cohort").data;
  d = M.setValue(d, P1, "u2", "12000").data;
  return M.setValue(d, P2, "u3", "yes").data;
}
const refused = (r, error) => assert.deepEqual(plain(r), { ok: false, error: M.ERR[error] });

test("AC1: add: clean name, ids that are never reused, choices one per line", () => {
  const d = sample();
  assert.deepEqual(plain(d.columns), [
    { id: "u1", name: "Study design", type: "choice", choices: ["Cohort", "Case-crossover"] },
    { id: "u2", name: "Sample size", type: "number" },
    { id: "u3", name: "Include", type: "yesno" },
  ]);
  const added = M.addColumn(d, { name: "  Quality\tscore\u202E ", type: "text" });
  assert.equal(added.data.columns.at(-1).name, "Quality score");
  const again = M.addColumn(M.deleteColumn(added.data, "u4").data, { name: "New", type: "text" });
  assert.equal(again.id, "u5");
});

test("AC1: empty and repeated names, no choices and the limits are refused", () => {
  const d = sample();
  refused(M.addColumn(d, { name: " \n ", type: "text" }), "nameEmpty");
  refused(M.addColumn(d, { name: "sample SIZE", type: "text" }), "nameTaken");
  refused(M.addColumn(d, { name: "X", type: "choice", choices: " \n" }), "choicesEmpty");
  refused(M.addColumn(d, { name: "X", type: "choice", choices: Array.from({ length: 101 }, (_, i) => `c${i}`).join("\n") }), "tooManyChoices");
  let full = M.emptyData();
  for (let i = 0; i < 50; i++) full = M.addColumn(full, { name: `c${i}`, type: "text" }).data;
  refused(M.addColumn(full, { name: "one more", type: "text" }), "tooManyColumns");
  assert.equal(M.addColumn(d, { name: "x".repeat(500), type: "weird" }).data.columns.at(-1).name.length, 200);
});

test("AC2: rename, change type (values stay), reorder; the input is never changed", () => {
  const d = sample();
  const before = JSON.stringify(d);
  const renamed = M.updateColumn(d, "u2", { name: "sample size", type: "yesno" });
  assert.equal(renamed.data.columns[1].name, "sample size", "its own name is not 'taken'");
  assert.equal(M.value(renamed.data, P1, "u2"), "12000", "the value stays");
  assert.equal(M.fits(renamed.data.columns[1], "12000"), false, "and is marked");
  refused(M.updateColumn(d, "u2", { name: "Include", type: "number" }), "nameTaken");
  refused(M.updateColumn(d, "u9", { name: "X", type: "number" }), "gone");
  const ids = (r) => r.data.columns.map((c) => c.id).join();
  assert.equal(ids(M.moveColumn(d, "u1", 1)), "u2,u1,u3");
  assert.equal(ids(M.moveColumn(d, "u1", -1)), "u1,u2,u3");
  assert.equal(ids(M.moveColumn(d, "u3", 1)), "u1,u2,u3");
  assert.equal(JSON.stringify(d), before);
});

test("AC3: values: text is cleaned, numbers and choices are checked, empty removes", () => {
  const d = sample();
  for (const ok of ["1250", "0.5", "-3", "+.5", "1e6", " 42 ", "7."]) assert.equal(M.setValue(d, P2, "u2", ok).ok, true, ok);
  for (const bad of ["1,250", "abc", "12 000", "0x10", "Infinity", "1e999", "."]) refused(M.setValue(d, P2, "u2", bad), "notNumber");
  refused(M.setValue(d, P2, "u1", "RCT"), "notChoice");
  refused(M.setValue(d, P2, "u3", "maybe"), "notChoice");
  refused(M.setValue(d, P2, "u9", "x"), "gone");
  refused(M.setValue(d, "__proto__", "u2", "1"), "gone");
  const cleared = M.setValue(d, P2, "u3", "");
  assert.equal(P2 in cleared.data.values, false, "a paper without values leaves the file");
  assert.equal(M.setValue(d, P1, "u2", " 12000 ").changed, false);
  // A value that no longer fits can stay as it is, and can be cleared.
  const narrowed = M.updateColumn(d, "u1", { name: "Study design", type: "choice", choices: "RCT" }).data;
  assert.equal(M.setValue(narrowed, P1, "u1", "Cohort").changed, false);
  assert.equal(M.value(M.setValue(narrowed, P1, "u1", "").data, P1, "u1"), "");
});

test("AC6: delete removes the column's values and names their number", () => {
  const d = sample();
  assert.equal(M.valueCount(d, "u1"), 1);
  assert.equal(M.valueCount(d, "u9"), 0);
  const gone = M.deleteColumn(d, "u3").data;
  assert.deepEqual(plain(gone.values), { [P1]: { u1: "Cohort", u2: "12000" } });
  assert.equal(M.validate(gone).ok, true);
});

test("AC5: sorting: numbers by value, choices in list order, misfits after them, empty last both ways", () => {
  const paper = (id, value, title = `P${id}`) => ({ id, title, untitled: false, own: [value] });
  const order = (column, values, direction) => plain(M.sortPapers(values.map((v, i) => paper(i, v)), column, 0, direction).map((p) => p.own[0]));
  const num = { type: "number" };
  assert.deepEqual(order(num, ["100", "", "9", "n/a", "-1"], "asc"), ["-1", "9", "100", "n/a", ""]);
  assert.deepEqual(order(num, ["100", "", "9", "n/a", "-1"], "desc"), ["100", "9", "-1", "n/a", ""]);
  const choice = { type: "choice", choices: ["RCT", "Cohort"] };
  assert.deepEqual(order(choice, ["", "Cohort", "RCT"], "asc"), ["RCT", "Cohort", ""]);
  assert.deepEqual(order({ type: "yesno" }, ["no", "", "yes"], "asc"), ["yes", "no", ""]);
  assert.deepEqual(order({ type: "text" }, ["b", "", "A", "a10", "a9"], "desc").at(-1), "");
  // Equal values: by title.
  assert.deepEqual(plain(M.sortPapers([paper(1, "", "Z"), paper(2, "", "A")], num, 0, "desc").map((p) => p.title)), ["A", "Z"]);
  assert.equal(M.sortKeyColumn(M.sortKey("u2")), "u2");
  assert.equal(M.sortKeyColumn("count"), null);
});

test("AC7: validate accepts what the edits make and refuses anything else", () => {
  const good = sample();
  assert.deepEqual(plain(M.validate(good)), { ok: true });
  assert.deepEqual(plain(M.copy(good)), plain(good));
  const broken = (change) => { const d = plain(good); change(d); return M.validate(d); };
  for (const [name, change] of Object.entries({
    "no revision": (d) => { delete d.revision; },
    "id not below nextId": (d) => { d.nextId = 3; },
    "bad id": (d) => { d.columns[0].id = "x1"; },
    "repeated id": (d) => { d.columns[1].id = "u1"; },
    "repeated name": (d) => { d.columns[1].name = "INCLUDE"; },
    "empty name": (d) => { d.columns[1].name = ""; },
    "unknown type": (d) => { d.columns[1].type = "date"; },
    "choice without choices": (d) => { delete d.columns[0].choices; },
    "bad paper key": (d) => { d.values["../x"] = { u1: "a" }; },
    "value of no column": (d) => { d.values[P1].u9 = "a"; },
    "value not text": (d) => { d.values[P1].u2 = 5; },
    "value too long": (d) => { d.values[P1].u2 = "9".repeat(2001); },
    "values a list": (d) => { d.values = []; },
  })) assert.equal(broken(change).ok, false, name);
  for (const raw of [null, [], "x", 5]) assert.equal(M.validate(raw).ok, false);
  assert.equal(broken((d) => { d.schemaVersion = 2; }).newer, true);
});

const LABELS = { title: "Title", untitled: "(untitled)", k: "k", m: "M", own: "Your columns", yes: "Yes", no: "No" };
const view = (d, groups) => ({
  groups, counting: true, ownColumns: d.columns,
  papers: [[P1, "Paper 1"], [P2, "=2+2"]].map(([key, title]) => ({ title, groups: [{ present: ["age"] }], count: 1, total: 1, own: M.valuesFor(d, key) })),
});

test("AC8: the CSV has the columns after the tags, under \"Your columns\", with the formula guard", () => {
  let d = sample();
  d = M.addColumn(d, { name: "Note", type: "text" }).data;
  d = M.setValue(d, P1, "u4", '=HYPERLINK("x")').data;
  const { text, stats } = sandbox.TabellifyCsv.build(view(d, [{ id: "ungrouped", tags: ["age"] }]), LABELS);
  assert.deepEqual(text.slice(1).split("\r\n"), [
    ",,Your columns,Your columns,Your columns,Your columns,,",
    "Title,age,Study design,Sample size,Include,Note,k,M",
    `Paper 1,1,Cohort,12000,,"'=HYPERLINK(""x"")",1,1`,
    `"'=2+2",1,,,Yes,,1,1`,
    "",
  ]);
  assert.equal(stats.ownColumns, 4);
  assert.equal(stats.headerRows, 2);
});

test("AC8: the Excel file has them too: one merged header, numbers as numbers, the rest as text", () => {
  let d = sample();
  d = M.setValue(d, P2, "u2", "12345678901234567890").data;
  const { bytes } = sandbox.TabellifyXlsx.build(view(d, [{ id: "g1", name: "G", tags: ["age"] }]), LABELS);
  const xml = readZip(Buffer.from(bytes)).find((e) => e.name.endsWith("sheet1.xml")).data.toString("utf8");
  assert.match(xml, /<mergeCell ref="C1:E1"\/>/);
  assert.match(xml, /<c r="C1"[^>]*><is><t xml:space="preserve">Your columns<\/t>/);
  assert.match(xml, /<c r="D3" s="3"><v>12000<\/v><\/c>/);
  assert.match(xml, /<c r="D4" t="inlineStr"[^>]*><is><t xml:space="preserve">12345678901234567890<\/t>/, "Excel would change its last digits");
  assert.match(xml, /<c r="C3" t="inlineStr"[^>]*><is><t xml:space="preserve">Cohort<\/t>/);
  assert.match(xml, /<c r="E4" t="inlineStr"[^>]*><is><t xml:space="preserve">Yes<\/t>/);
});
