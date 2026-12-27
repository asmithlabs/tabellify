// Feature 008b: the pure Excel workbook builder (src/content/xlsx-model.js), run in Node.
// The archive is read back with tests/helpers/zip.mjs, which checks every entry's CRC-32.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { readZip } from "../helpers/zip.mjs";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({ TextEncoder });
for (const name of ["cell-content-model.js", "csv-model.js", "xlsx-model.js"]) {
  vm.runInContext(readFileSync(join(contentDir, name), "utf8"), sandbox, { filename: name });
}
const X = sandbox.TabellifyXlsx;
const Csv = sandbox.TabellifyCsv;
const plain = (v) => JSON.parse(JSON.stringify(v));

const LABELS = { title: "Title", untitled: "(untitled)", k: "Tags used (k)", m: "Codebook tags (M)", subcollection: "Subcollection", page: "p." };
const paper = (title, present, extra = {}) => ({ title, groups: [{ present }], count: present.length, total: 3, ...extra });
const VIEW = (papers = [paper("Heat waves", ["Heat index"]), paper("Café & <b>", [])]) => ({
  groups: [
    { id: "g1", name: "Exposure", tags: ["Heat index", "Temperature"] },
    { id: "ungrouped", tags: ["age"] },
    { id: "g2", name: "Outcome", tags: ["Mortality"] },
  ],
  papers,
  counting: true,
});

const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** The workbook's parts by name, and its cells as { A1: { text | number, style } }. */
function open(bytes) {
  const entries = readZip(Buffer.from(bytes));
  const parts = Object.fromEntries(entries.map((e) => [e.name, e.data.toString("utf8")]));
  const xml = parts["xl/worksheets/sheet1.xml"];
  const cells = {};
  for (const [, ref, attrs, inner] of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*)>(.*?)<\/c>/gs)) {
    const style = Number(/s="(\d+)"/.exec(attrs)[1]);
    cells[ref] = attrs.includes('t="inlineStr"')
      ? { text: unescape(/<t xml:space="preserve">(.*)<\/t>/s.exec(inner)[1]), style }
      : { number: Number(/<v>(.*)<\/v>/.exec(inner)[1]), style };
  }
  return { entries, parts, xml, cells };
}

test("AC1: the same headers, papers and values as the CSV; ✓, k and M are numbers", () => {
  for (const view of [VIEW(), { ...VIEW(), subcollectionColumn: true, papers: [paper("A", ["age"], { subcollections: ["COPD", "Asthma"] })] }]) {
    const { cells } = open(X.build(view, LABELS).bytes);
    const rows = Csv.rows(view, LABELS);
    rows.forEach((row, r) => row.forEach((value, c) => {
      const cell = cells[`${X.columnName(c)}${r + 1}`];
      const got = cell === undefined ? "" : cell.text ?? String(cell.number);
      const repeated = r === 0 && c > 0 && value !== "" && row[c - 1] === value;
      assert.equal(got, repeated ? "" : value, `row ${r + 1}, column ${c + 1}`);
    }));
  }
  const { cells } = open(X.build(VIEW(), LABELS).bytes);
  assert.equal(cells.B3.number, 1, "✓ is the number 1");
  assert.equal(cells.F3.number, 1);
  assert.equal(cells.G3.number, 3);
  assert.equal(cells.C3, undefined, "an empty cell is not written");
});

test("AC2: one merged cell per group name; header rows and Title stay visible", () => {
  const { xml, cells } = open(X.build(VIEW(), LABELS).bytes);
  assert.deepEqual([...xml.matchAll(/<mergeCell ref="([^"]+)"/g)].map((m) => m[1]), ["B1:C1"], "one-column groups need no merge");
  assert.equal(cells.B1.text, "Exposure");
  assert.equal(cells.C1, undefined);
  assert.equal(cells.D1, undefined, "nothing above ungrouped tags");
  assert.equal(cells.E1.text, "Outcome");
  assert.match(xml, /<pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"\/>/);
  // Only ungrouped tags: one header row and no merges.
  const single = open(X.build({ groups: [{ id: "ungrouped", tags: ["age"] }], papers: [], counting: true }, LABELS).bytes);
  assert.match(single.xml, /ySplit="1" topLeftCell="B2"/);
  assert.doesNotMatch(single.xml, /mergeCells/);
  assert.equal(single.cells.A1.text, "Title");
});

test("AC2: two blocks of the same group are two merged cells", () => {
  const view = { groups: [{ id: "g1", name: "E", tags: ["a", "b"] }, { id: "g1", name: "E", tags: ["c", "d"], run: 1 }], papers: [], counting: false };
  const { xml, cells } = open(X.build(view, LABELS).bytes);
  assert.deepEqual([...xml.matchAll(/<mergeCell ref="([^"]+)"/g)].map((m) => m[1]), ["B1:C1", "D1:E1"]);
  assert.equal(cells.D1.text, "E");
});

test("AC3: text that looks like a formula stays text, unchanged; the file holds no formula", () => {
  const titles = ['=HYPERLINK("https://example.org")', "+1", "-1", "@SUM(A1)", "  =1", "007", "1e5"];
  const { cells, parts } = open(X.build(VIEW(titles.map((t) => paper(t, []))), LABELS).bytes);
  titles.forEach((t, i) => assert.equal(cells[`A${i + 3}`].text, t));
  for (const text of Object.values(parts)) assert.doesNotMatch(text, /<f[ >]/);
});

test("AC3: markup, emoji, accents, control characters and Excel's own escapes", () => {
  assert.equal(X.escape('a & b < c > d "e"'), 'a &amp; b &lt; c &gt; d "e"');
  assert.equal(X.escape("\u0000a\u0008b\u000Bc\uFFFEd\uFFFFe\tf"), "abcde\tf");
  assert.equal(X.escape("a\r\nb\rc"), "a\nb\nc");
  assert.equal(X.escape("_x0041_"), "_x005F_x0041_", "Excel would show this as A");
  assert.equal(X.escape("snake_x_case"), "snake_x_case");
  assert.equal(X.escape(null), "");
  const title = "Müller 日本 🧪 </t></is></c>";
  const { cells } = open(X.build(VIEW([paper(title, [])]), LABELS).bytes);
  assert.equal(cells.A3.text, title);
});

test("AC4: a cell over Excel's limits is cut with … and counted", () => {
  assert.deepEqual(plain(X.fit("short")), { text: "short", cut: false });
  assert.equal(X.fit("x".repeat(32767)).cut, false);
  const long = X.fit("x".repeat(32768));
  assert.equal(long.cut, true);
  assert.equal(long.text.length, 32767);
  assert.ok(long.text.endsWith("x…"));
  // Never half an emoji.
  const emoji = X.fit("x".repeat(32765) + "🧪🧪");
  assert.equal(emoji.text, "x".repeat(32765) + "…");
  const lines = (n) => Array.from({ length: n + 1 }, (_, i) => `l${i}`).join("\n");
  assert.equal(X.fit(lines(253)).cut, false);
  const broken = X.fit(lines(254));
  assert.equal(broken.text.split("\n").length - 1, 253);
  assert.ok(broken.text.endsWith("l253…"));
  const { stats } = X.build(VIEW([paper("y".repeat(40000), []), paper("ok", [])]), LABELS);
  assert.deepEqual(plain(stats), { papers: 2, tagColumns: 4, groups: 2, headerRows: 2, cut: 1 });
});

test("AC5: a valid archive: the six parts, stored, every checksum right, the same bytes each time", () => {
  const { bytes } = X.build(VIEW(), LABELS);
  const { entries, parts } = open(bytes);
  assert.deepEqual(entries.map((e) => e.name), ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml"]);
  for (const e of entries) {
    assert.equal(e.crcOk, true, e.name);
    assert.equal(e.method, 0, e.name);
    assert.ok(e.data.toString("utf8").startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'), e.name);
  }
  assert.match(parts["xl/workbook.xml"], /<sheet name="Table" sheetId="1" r:id="rId1"\/>/);
  assert.ok(Buffer.from(bytes).equals(Buffer.from(X.build(VIEW(), LABELS).bytes)));
  // The styles the sheet uses all exist.
  const count = Number(/<cellXfs count="(\d+)"/.exec(parts["xl/styles.xml"])[1]);
  assert.equal([.../<cellXfs[^>]*>(.*)<\/cellXfs>/s.exec(parts["xl/styles.xml"])[1].matchAll(/<xf /g)].length, count);
  assert.ok([...parts["xl/worksheets/sheet1.xml"].matchAll(/ s="(\d+)"/g)].every((m) => Number(m[1]) < count));
});

test("006d: highlight text is a wrapped text cell in a wider column, also when it is only a number", () => {
  const cells = new Map([["Heat index", [{ text: "Daily maximum", comment: "check", page: "12" }, { text: "Second", comment: "", page: "" }]],
    ["Temperature", [{ text: "42", comment: "", page: "" }]]]);
  const view = VIEW([paper("A", ["Heat index", "Temperature"], { cells })]);
  const out = open(X.build(view, LABELS).bytes);
  assert.equal(out.cells.B3.text, "Daily maximum (p. 12) [check]\nSecond");
  assert.equal(out.cells.C3.text, "42");
  assert.match(out.xml, /<col min="2" max="2" width="45" customWidth="1"\/>/);
  assert.match(open(X.build(VIEW(), LABELS).bytes).xml, /<col min="2" max="2" width="14" customWidth="1"\/>/);
});

test("column names, and inputs are not changed", () => {
  assert.deepEqual([0, 25, 26, 51, 52, 701, 702].map((n) => X.columnName(n)), ["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"]);
  const view = VIEW();
  const before = JSON.stringify(view);
  X.build(view, LABELS);
  assert.equal(JSON.stringify(view), before);
});
