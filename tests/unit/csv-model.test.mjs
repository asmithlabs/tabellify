// Feature 008 AC12–AC14: unit tests for the pure CSV builder (src/content/csv-model.js).
//
// csv-model.js is a classic browser script (no import/export). Node runs it here in an
// empty node:vm sandbox (as in table-layout-model.test.mjs); its one global, `TabellifyCsv`,
// appears as a property of the sandbox. The sandbox has no Zotero, window, document,
// IOUtils, PathUtils or ChromeUtils, so loading it proves the model needs none of them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content", "csv-model.js");
const sandbox = vm.createContext({});
vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
// Feature 006d: used only for papers with `cells` (the tests above that part never need it).
const cellFile = join(dirname(file), "cell-content-model.js");
vm.runInContext(readFileSync(cellFile, "utf8"), sandbox, { filename: cellFile });
// ... and TabellifyCustomColumns (Feature 009) for the user's own columns.
const ownFile = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content", "custom-columns-model.js");
vm.runInContext(readFileSync(ownFile, "utf8"), sandbox, { filename: ownFile });
const C = sandbox.TabellifyCsv;

// Arrays made inside the sandbox have a different prototype; compare as plain JSON values.
const plain = (v) => JSON.parse(JSON.stringify(v));

/** Deep-freeze test inputs: any attempt by the model to change them throws (strict mode). */
function frozen(value) {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) frozen(v);
    Object.freeze(value);
  }
  return value;
}

const LABELS = frozen({ title: "Title", untitled: "(untitled)", k: "Tags used (k)", m: "Codebook tags (M)" });

/** The spec's example: Ungrouped: age | Exposure: Heat index, Temperature | Outcome: Hospitalization. */
function exampleView() {
  return frozen({
    counting: true,
    groups: [
      { id: "ungrouped", run: 0, name: "", tags: ["age"], ungrouped: true },
      { id: "g1", name: "Exposure", tags: ["Heat index", "Temperature"] },
      { id: "g2", name: "Outcome", tags: ["Hospitalization"] },
    ],
    papers: [
      { title: "Smith 2020", untitled: false, count: 2, total: 4, groups: [{ present: ["age"] }, { present: ["Temperature"] }] },
      { title: "Heat, humidity and health", untitled: false, count: 1, total: 4, groups: [{ present: ["Heat index"] }] },
      { title: '=HYPERLINK("https://example.org","x")', untitled: false, count: 0, total: 4, groups: [] },
      { title: "", untitled: true, count: 1, total: 4, groups: [{ present: ["Hospitalization"] }] },
    ],
  });
}

test("AC12: loads in an empty sandbox; constants", () => {
  assert.equal(typeof C, "object");
  assert.equal(C.BOM, "﻿");
  assert.equal(C.BOM.length, 1);
  assert.equal(C.EOL, "\r\n");
});

test("AC12–AC14: the spec's example produces exactly the documented file", () => {
  const { text, stats } = C.build(exampleView(), LABELS);
  assert.equal(
    text,
    "﻿,,Exposure,Exposure,Outcome,,\r\n" +
      "Title,age,Heat index,Temperature,Hospitalization,Tags used (k),Codebook tags (M)\r\n" +
      "Smith 2020,1,,1,,2,4\r\n" +
      '"Heat, humidity and health",,1,,,1,4\r\n' +
      '"\'=HYPERLINK(""https://example.org"",""x"")",,,,,0,4\r\n' +
      "(untitled),,,,1,1,4\r\n",
  );
  assert.deepEqual(plain(stats), { papers: 4, tagColumns: 4, groups: 2, headerRows: 2 });
});

test("AC12: two header rows when a real group has columns; group name over every column", () => {
  const rows = plain(C.rows(exampleView(), LABELS));
  assert.deepEqual(rows[0], ["", "", "Exposure", "Exposure", "Outcome", "", ""]);
  assert.deepEqual(rows[1], ["Title", "age", "Heat index", "Temperature", "Hospitalization", "Tags used (k)", "Codebook tags (M)"]);
});

test("AC12: one header row with only ungrouped tags, and with no tag columns", () => {
  const onlyUngrouped = frozen({
    counting: true,
    groups: [{ id: "ungrouped", run: 0, name: "", tags: ["a", "b"], ungrouped: true }],
    papers: [{ title: "P", untitled: false, count: 1, total: 2, groups: [{ present: ["b"] }] }],
  });
  assert.deepEqual(plain(C.rows(onlyUngrouped, LABELS)), [
    ["Title", "a", "b", "Tags used (k)", "Codebook tags (M)"],
    ["P", "", "1", "1", "2"],
  ]);
  assert.equal(C.build(onlyUngrouped, LABELS).stats.headerRows, 1);
  assert.equal(C.build(onlyUngrouped, LABELS).stats.groups, 0);

  const noTags = frozen({ counting: false, groups: [], papers: [{ title: "P", untitled: false, count: 0, total: 0, groups: [] }] });
  assert.deepEqual(plain(C.rows(noTags, LABELS)), [["Title", "Tags used (k)", "Codebook tags (M)"], ["P", "", ""]]);
  // A real group without columns does not make a second row.
  const emptyGroup = frozen({ counting: true, groups: [{ id: "g9", name: "Planned", tags: [] }], papers: [] });
  assert.equal(plain(C.rows(emptyGroup, LABELS)).length, 1);
});

test("AC12: several ungrouped runs stay blank; a real group named \"Ungrouped\" keeps its name", () => {
  const view = frozen({
    counting: true,
    groups: [
      { id: "ungrouped", run: 0, name: "", tags: ["a"], ungrouped: true },
      { id: "g1", name: "Ungrouped", tags: ["b"] },
      { id: "ungrouped", run: 1, name: "", tags: ["c", "d"], ungrouped: true },
    ],
    papers: [],
  });
  const rows = plain(C.rows(view, LABELS));
  assert.deepEqual(rows[0], ["", "", "Ungrouped", "", "", "", ""]);
  assert.deepEqual(rows[1], ["Title", "a", "b", "c", "d", "Tags used (k)", "Codebook tags (M)"]);
  // A run recognised by its id alone (no `ungrouped` flag) is blank too.
  const byId = frozen({ counting: true, groups: [{ id: "ungrouped", name: "x", tags: ["a"] }, { id: "g", name: "G", tags: ["b"] }], papers: [] });
  assert.deepEqual(plain(C.rows(byId, LABELS))[0], ["", "", "G", "", ""]);
});

test("AC12: never the text \"null\" or \"undefined\"", () => {
  const view = frozen({
    counting: true,
    groups: [{ id: "g1", name: null, tags: ["a"] }, { id: "g2", tags: ["b"] }],
    papers: [{ title: undefined, untitled: false, groups: [{}] }, { title: null, untitled: false, count: null, total: undefined }],
  });
  const text = C.build(view, frozen({})).text;
  assert.doesNotMatch(text, /null|undefined/);
  assert.doesNotMatch(C.build(null, null).text, /null|undefined/);
  assert.equal(C.build(null, null).text, "﻿,,\r\n");
});

test("AC13: paper rows follow view.papers exactly; 1 / empty from present; k and M as digits", () => {
  const view = exampleView();
  const rows = plain(C.rows(view, LABELS)).slice(2);
  assert.deepEqual(rows.map((r) => r[0]), ["Smith 2020", "Heat, humidity and health", '=HYPERLINK("https://example.org","x")', "(untitled)"]);
  assert.deepEqual(rows[0], ["Smith 2020", "1", "", "1", "", "2", "4"]);
  for (const r of rows) {
    for (const cell of r.slice(1, -2)) assert.ok(cell === "1" || cell === "", cell);
    assert.match(r[r.length - 2], /^\d+$/);
    assert.match(r[r.length - 1], /^\d+$/);
  }
  // Reversed input → reversed rows (the model never sorts).
  const reversed = frozen({ ...plain(view), papers: plain(view.papers).reverse() });
  assert.deepEqual(plain(C.rows(reversed, LABELS)).slice(2).map((r) => r[0]), rows.map((r) => r[0]).reverse());
});

test("AC13: empty k and M when counting is false; a paper with every tag; untitled label", () => {
  const view = frozen({ ...plain(exampleView()), counting: false });
  for (const r of plain(C.rows(view, LABELS)).slice(2)) assert.deepEqual(r.slice(-2), ["", ""]);
  const all = frozen({
    counting: true,
    groups: exampleView().groups,
    papers: [{ title: "All", untitled: false, count: 4, total: 4, groups: [{ present: ["age"] }, { present: ["Heat index", "Temperature"] }, { present: ["Hospitalization"] }] }],
  });
  assert.deepEqual(plain(C.rows(all, LABELS))[2], ["All", "1", "1", "1", "1", "4", "4"]);
  const untitled = frozen({ counting: true, groups: [], papers: [{ title: "ignored", untitled: true, count: 0, total: 0 }] });
  assert.equal(plain(C.rows(untitled, LABELS))[1][0], "(untitled)");
});

test("AC13: zero papers gives the header rows only; stats count", () => {
  const view = frozen({ ...plain(exampleView()), papers: [] });
  const { text, stats } = C.build(view, LABELS);
  assert.equal(text.split("\r\n").length - 1, 2);
  assert.deepEqual(plain(stats), { papers: 0, tagColumns: 4, groups: 2, headerRows: 2 });
});

test("AC13: inputs are not mutated (deep-frozen inputs build fine)", () => {
  const view = exampleView();
  const before = JSON.stringify(view);
  C.build(view, LABELS);
  assert.equal(JSON.stringify(view), before);
});

test("AC13: 2 000 papers × 200 tags builds without error", () => {
  const tags = Array.from({ length: 200 }, (_, i) => `tag ${i}`);
  const groups = [
    { id: "g1", name: "First", tags: tags.slice(0, 100) },
    { id: "ungrouped", run: 0, name: "", tags: tags.slice(100), ungrouped: true },
  ];
  const papers = Array.from({ length: 2000 }, (_, i) => ({
    title: `Paper ${i}`, untitled: false, count: 2, total: 200,
    groups: [{ present: [tags[i % 200]] }, { present: [tags[(i + 7) % 200]] }],
  }));
  const { text, stats } = C.build({ counting: true, groups, papers }, LABELS);
  assert.equal(stats.papers, 2000);
  assert.equal(stats.tagColumns, 200);
  assert.equal(text.split("\r\n").length - 1, 2002);
});

test("AC14: output starts with the BOM; every row ends with CRLF, the last included", () => {
  const { text } = C.build(exampleView(), LABELS);
  assert.equal(text[0], "﻿");
  assert.ok(text.endsWith("\r\n"));
  // No bare LF or CR outside the row ends.
  assert.equal(text.replace(/\r\n/g, "").search(/[\r\n]/), -1);
  assert.equal(C.toCsv([]), "﻿");
  assert.equal(C.toCsv([["a", "b"], ["c"]]), "﻿a,b\r\nc\r\n");
});

test("AC14: quoting for comma, quote, CR and LF; doubled quotes; no quotes otherwise", () => {
  assert.equal(C.field("plain text"), "plain text");
  assert.equal(C.field("a,b"), '"a,b"');
  assert.equal(C.field('say "hi"'), '"say ""hi"""');
  assert.equal(C.field("line\nbreak"), '"line\nbreak"');
  assert.equal(C.field("line\r\nbreak"), '"line\r\nbreak"');
  assert.equal(C.field("cr\ronly"), '"cr\ronly"');
  assert.equal(C.field(""), "");
  assert.equal(C.field(null), "");
  assert.equal(C.field(undefined), "");
});

test("AC14: formula guard for = + - @ tab CR LF and the full-width forms, also after spaces", () => {
  for (const start of ["=", "+", "-", "@", "\t", "\r", "\n", "＝", "＋", "－", "＠"]) {
    const text = `${start}1+1`;
    assert.equal(C.guardFormula(text), `'${text}`, JSON.stringify(start));
    const field = C.field(text);
    assert.ok(field.startsWith(`"'`) && field.endsWith('"'), `guarded field quoted: ${JSON.stringify(field)}`);
    // Leading spaces are kept after the apostrophe.
    assert.equal(C.guardFormula(`  ${text}`), `'  ${text}`);
  }
  assert.equal(C.field("=1+1"), "\"'=1+1\"");
  assert.equal(C.field("-minus"), "\"'-minus\"");
  assert.equal(C.field("@at"), "\"'@at\"");
  assert.equal(C.field("+plus"), "\"'+plus\"");
  assert.equal(C.field('=HYPERLINK("u","x")'), '"\'=HYPERLINK(""u"",""x"")"');
});

test("AC14: no guard for a=b, 1, a - b, empty text; <b> and emoji pass through", () => {
  for (const text of ["a=b", "1", "42", "a - b", "", "x@y", "<b>bold</b>", "Café \u{1F600}", "'quoted"]) {
    assert.equal(C.guardFormula(text), text);
    assert.equal(C.field(text), text);
  }
});

test("AC14: guard applies to header labels and group names in the file", () => {
  const view = frozen({ counting: true, groups: [{ id: "g", name: "=grp", tags: ["-tag"] }], papers: [{ title: "@t", untitled: false, count: 1, total: 1, groups: [{ present: ["-tag"] }] }] });
  const { text } = C.build(view, { title: "+T", untitled: "", k: "k", m: "m" });
  assert.equal(
    text,
    "﻿,\"'=grp\",,\r\n" + "\"'+T\",\"'-tag\",k,m\r\n" + "\"'@t\",1,1,1\r\n",
  );
});

test("AC14: safeFileBase removes reserved characters, controls, bidi and zero-width characters", () => {
  assert.equal(C.safeFileBase("F005 test"), "F005 test");
  assert.equal(C.safeFileBase('a/b\\c?d*e:f|g"h<i>j'), "abcdefghij");
  assert.equal(C.safeFileBase("a\tb\r\nc\u0000d\u007Fe f g"), "a b c d e f g");
  assert.equal(C.safeFileBase("abc‮vsc.exe"), "abcvsc.exe");
  assert.equal(C.safeFileBase("a​b‏c‪d⁦e⁩f"), "abcdef");
  assert.equal(C.safeFileBase("a     b"), "a b");
  assert.equal(C.safeFileBase("  ..hidden"), "hidden");
  assert.equal(C.safeFileBase("name. . "), "name");
  assert.equal(C.safeFileBase("...."), "");
  assert.equal(C.safeFileBase(""), "");
  assert.equal(C.safeFileBase(null), "");
  assert.equal(C.safeFileBase('/:*?"<>|'), "");
});

test("AC14: safeFileBase normalizes to NFC and cuts at 80 characters without splitting a pair", () => {
  // "e" + combining acute (NFD) becomes the single character é (NFC).
  assert.equal(C.safeFileBase("Témpérature"), "Témpérature");
  const long = "x".repeat(100);
  assert.equal(C.safeFileBase(long).length, 80);
  // 79 x's then emoji: the emoji (two UTF-16 units) is the 80th character and is kept whole.
  const emoji = "x".repeat(79) + "\u{1F600}" + "yyyy";
  assert.equal(C.safeFileBase(emoji), "x".repeat(79) + "\u{1F600}");
  // 80 emoji: 160 UTF-16 units, 80 characters, all whole.
  const emojis = "\u{1F600}".repeat(90);
  const cut = C.safeFileBase(emojis);
  assert.equal(Array.from(cut).length, 80);
  assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no lone high surrogate");
  // A cut that ends in a space or dot is tidied.
  assert.equal(C.safeFileBase("x".repeat(79) + " yyy"), "x".repeat(79));
});

test("AC14: fileName pads the date and uses the fallback for an empty base", () => {
  assert.equal(C.fileName("F005 test", { year: 2026, month: 11, day: 13 }, "Tabellify table"), "F005 test 2026-11-13.csv");
  assert.equal(C.fileName("F005 test", { year: 2026, month: 1, day: 5 }, "Tabellify table"), "F005 test 2026-01-05.csv");
  assert.equal(C.fileName("", { year: 2026, month: 1, day: 5 }, "Tabellify table"), "Tabellify table 2026-01-05.csv");
  assert.equal(C.fileName("///", { year: 2026, month: 1, day: 5 }, "Tabellify table"), "Tabellify table 2026-01-05.csv");
  assert.equal(C.fileName("a:b", { year: 2026, month: 12, day: 31 }, "F"), "ab 2026-12-31.csv");
  assert.equal(C.fileName("", { year: 2026, month: 1, day: 5 }, ""), "2026-01-05.csv");
});

// ------------------------------------------------------------------------------------------
// Feature 011 AC14: the optional Subcollection column
// ------------------------------------------------------------------------------------------

const PLACE_LABELS = frozen({ ...LABELS, subcollection: "Subcollection" });

/** The example view with the Subcollection column shown (as the workspace passes it). */
function placeView() {
  const v = exampleView();
  const places = [["Asthma"], ["Asthma", "COPD"], ["=cmd|' /C calc'!A0"], []];
  return frozen({
    ...v,
    subcollectionColumn: true,
    groupRows: true, // what the table shows on screen; the CSV never writes group rows
    papers: v.papers.map((p, i) => ({ ...p, subcollections: places[i] })),
  });
}

test("F011 AC14: Subcollection after Title, blank cell above it, places joined with \"; \"", () => {
  const { text, stats } = C.build(placeView(), PLACE_LABELS);
  assert.equal(
    text,
    "﻿,,,Exposure,Exposure,Outcome,,\r\n" +
      "Title,Subcollection,age,Heat index,Temperature,Hospitalization,Tags used (k),Codebook tags (M)\r\n" +
      "Smith 2020,Asthma,1,,1,,2,4\r\n" +
      '"Heat, humidity and health",Asthma; COPD,,1,,,1,4\r\n' +
      '"\'=HYPERLINK(""https://example.org"",""x"")","\'=cmd|\' /C calc\'!A0",,,,,0,4\r\n' +
      "(untitled),,,,,1,1,4\r\n",
  );
  // Same counts as without the column; no group header rows in the file.
  assert.deepEqual(plain(stats), { papers: 4, tagColumns: 4, groups: 2, headerRows: 2 });
  assert.equal(text.split("\r\n").length - 1, 2 + 4, "two header rows and one row per paper");
});

test("F011 AC14: one header row: Subcollection still follows Title", () => {
  const view = frozen({
    counting: false,
    subcollectionColumn: true,
    groups: [{ id: "ungrouped", run: 0, name: "", tags: ["age"], ungrouped: true }],
    papers: [{ title: "A", untitled: false, groups: [{ present: ["age"] }], subcollections: ["Respiratory › Bronchitis"] }],
  });
  assert.equal(
    C.build(view, PLACE_LABELS).text,
    "﻿Title,Subcollection,age,Tags used (k),Codebook tags (M)\r\n" +
      "A,Respiratory › Bronchitis,1,,\r\n",
  );
});

test("F011 AC14: without the column the file is byte-for-byte the 0.2.0 output", () => {
  const before = C.build(exampleView(), LABELS).text;
  // Extra fields (subcollections on papers, a subcollection label) change nothing while the
  // column is off.
  const v = exampleView();
  const withData = frozen({ ...v, subcollectionColumn: false, papers: v.papers.map((p) => ({ ...p, subcollections: ["X"] })) });
  assert.equal(C.build(withData, PLACE_LABELS).text, before);
  assert.equal(C.build(frozen({ ...v }), PLACE_LABELS).text, before);
  assert.equal(
    before,
    "﻿,,Exposure,Exposure,Outcome,,\r\n" +
      "Title,age,Heat index,Temperature,Hospitalization,Tags used (k),Codebook tags (M)\r\n" +
      "Smith 2020,1,,1,,2,4\r\n" +
      '"Heat, humidity and health",,1,,,1,4\r\n' +
      '"\'=HYPERLINK(""https://example.org"",""x"")",,,,,0,4\r\n' +
      "(untitled),,,,1,1,4\r\n",
  );
});

test("F011 AC14: a missing or odd subcollections list gives an empty cell, never \"undefined\"", () => {
  const view = frozen({
    counting: false,
    subcollectionColumn: true,
    groups: [],
    papers: [{ title: "A", untitled: false }, { title: "B", untitled: false, subcollections: "Asthma" }, { title: "C", untitled: false, subcollections: [null, "@x"] }],
  });
  const text = C.build(view, PLACE_LABELS).text;
  assert.doesNotMatch(text, /undefined|null/);
  assert.equal(text, "﻿Title,Subcollection,Tags used (k),Codebook tags (M)\r\nA,,,\r\nB,,,\r\nC,; @x,,\r\n");
});

// ---------------------------------------------------------------------------------------
// Feature 006d: highlight text in the tag cells
// ---------------------------------------------------------------------------------------

test("006d AC6: a used cell with passages holds their text, page and comment; ✓ without text stays 1", () => {
  const view = {
    counting: true,
    groups: [{ id: "g1", name: "Exposure", tags: ["Heat index", "Temperature", "Humidity"] }],
    papers: [{
      title: "Smith 2020", count: 2, total: 3, groups: [{ id: "g1", present: ["Heat index", "Temperature"] }],
      cells: new Map([
        ["Heat index", [
          { text: "We used the heat index, daily.", comment: "", page: "4" },
          { text: "=SUM(A1)", comment: "check", page: "" },
        ]],
        // Text for a tag that does not count here must not fill the cell.
        ["Humidity", [{ text: "Humidity was high", comment: "", page: "5" }]],
      ]),
    }],
  };
  const rows = plain(C.rows(view, { ...LABELS, page: "p." }));
  assert.deepEqual(rows[2], ["Smith 2020", "We used the heat index, daily. (p. 4)\n=SUM(A1) [check]", "1", "", "2", "3"]);
  const text = C.toCsv([rows[2]]);
  assert.ok(text.includes('"We used the heat index, daily. (p. 4)\n=SUM(A1) [check]"'), "line break kept inside quotes");
});

test("006d AC6: the formula guard covers highlight text", () => {
  const view = {
    counting: true, groups: [{ id: "g1", name: "G", tags: ["T"] }],
    papers: [{ title: "P", count: 1, total: 1, groups: [{ id: "g1", present: ["T"] }],
      cells: new Map([["T", [{ text: '=HYPERLINK("https://example.org")', comment: "", page: "1" }]]]) }],
  };
  assert.ok(C.build(view, { ...LABELS, page: "p." }).text.includes(`"'=HYPERLINK(""https://example.org"") (p. 1)"`));
});

// ---------------------------------------------------------------------------------------
// Feature 010b AC23 (ADR-0024 §5, spec Q11): "Include accepted AI suggestions".
// Input shape: options = { includeAi: true, aiCells: Map<paper id, Set|Array of tag names> }.

/** The example view with item ids on the papers (as workspace.js's table rows carry). */
function idView() {
  const v = exampleView();
  return frozen({ ...plain(v), papers: plain(v.papers).map((p, i) => ({ ...p, id: 101 + i })) });
}

/** The exact 0.3.0 text of the spec's example (same golden text as the AC12–AC14 test). */
const EXAMPLE_TEXT =
  "﻿,,Exposure,Exposure,Outcome,,\r\n" +
  "Title,age,Heat index,Temperature,Hospitalization,Tags used (k),Codebook tags (M)\r\n" +
  "Smith 2020,1,,1,,2,4\r\n" +
  '"Heat, humidity and health",,1,,,1,4\r\n' +
  '"\'=HYPERLINK(""https://example.org"",""x"")",,,,,0,4\r\n' +
  "(untitled),,,,1,1,4\r\n";

/** Accepted AI cells for idView(): some on empty cells, one on a real-tag cell. */
function aiCells() {
  return new Map([
    [101, new Set(["Heat index", "Temperature"])], // Temperature is a real tag: stays "1"
    [102, ["Hospitalization", "not a column"]], // an array works too; unknown tags ignored
    [999, new Set(["age"])], // not a row: ignored
  ]);
}

test("F010b AC23: option off or absent → byte-identical output for every earlier input", () => {
  const offs = [
    undefined,
    {},
    { includeAi: false, aiCells: aiCells() },
    { includeAi: "true", aiCells: aiCells() }, // only the value true turns it on
    { aiCells: aiCells() },
  ];
  // Every view shape the earlier tests use: two header rows, one header row, no tags,
  // counting off, the Subcollection column, odd values, and the same rows with ids.
  const views = [
    [exampleView(), LABELS],
    [idView(), LABELS],
    [frozen({ ...plain(exampleView()), counting: false }), LABELS],
    [frozen({ ...plain(exampleView()), papers: [] }), LABELS],
    [frozen({ counting: false, groups: [], papers: [{ id: 101, title: "P", untitled: false, count: 0, total: 0, groups: [] }] }), LABELS],
    [frozen({ counting: true, groups: [{ id: "ungrouped", run: 0, name: "", tags: ["a"], ungrouped: true }], papers: [{ id: 101, title: "x", untitled: false, count: 1, total: 1, groups: [{ present: ["a"] }] }] }), LABELS],
    [placeView(), PLACE_LABELS],
    [frozen({ groups: [{ id: "g", name: null, tags: [undefined] }], papers: [{ title: null, groups: [{ present: null }] }] }), frozen({})],
  ];
  assert.equal(C.build(exampleView(), LABELS).text, EXAMPLE_TEXT);
  for (const [view, labels] of views) {
    const before = C.build(view, labels);
    for (const options of offs) {
      const after = C.build(view, labels, options);
      assert.equal(after.text, before.text);
      assert.deepEqual(plain(after.stats), plain(before.stats));
      assert.deepEqual(plain(C.rows(view, labels, options)), plain(C.rows(view, labels)));
    }
  }
  assert.equal(C.build(idView(), LABELS, { includeAi: false, aiCells: aiCells() }).text, EXAMPLE_TEXT);
});

test("F010b AC23: option on → AI cells written as AI; real tags stay 1; k, M and stats unchanged", () => {
  const off = C.build(idView(), LABELS);
  const on = C.build(idView(), LABELS, { includeAi: true, aiCells: aiCells() });
  assert.equal(
    on.text,
    "﻿,,Exposure,Exposure,Outcome,,\r\n" +
      "Title,age,Heat index,Temperature,Hospitalization,Tags used (k),Codebook tags (M)\r\n" +
      "Smith 2020,1,AI,1,,2,4\r\n" +
      '"Heat, humidity and health",,1,,AI,1,4\r\n' +
      '"\'=HYPERLINK(""https://example.org"",""x"")",,,,,0,4\r\n' +
      "(untitled),,,,1,1,4\r\n",
  );
  assert.deepEqual(plain(on.stats), plain(off.stats));
  assert.doesNotMatch(on.text, /✓/);
});

test("F010b AC23: AI cells with counting off, the Subcollection column, and one header row", () => {
  const v = placeView();
  const view = frozen({ ...plain(v), counting: false, papers: plain(v.papers).map((p, i) => ({ ...p, id: `k${i}` })) });
  const rows = plain(C.rows(view, PLACE_LABELS, { includeAi: true, aiCells: new Map([["k3", ["age"]]]) }));
  assert.deepEqual(rows[5], ["(untitled)", "", "AI", "", "", "1", "", ""]);

  const one = frozen({ counting: true, groups: [{ id: "ungrouped", run: 0, name: "", tags: ["a", "b"], ungrouped: true }], papers: [{ id: 1, title: "x", untitled: false, count: 1, total: 2, groups: [{ present: ["a"] }] }] });
  assert.equal(
    C.build(one, LABELS, { includeAi: true, aiCells: new Map([[1, new Set(["a", "b"])]]) }).text,
    "﻿Title,a,b,Tags used (k),Codebook tags (M)\r\nx,1,AI,1,2\r\n",
  );
});

test("F010b AC23: odd aiCells values are ignored; the escaping and formula guard are unchanged", () => {
  const view = idView();
  for (const aiCells of [undefined, null, {}, [], new Map([[101, "Heat index"]]), new Map([[101, null]]), new Map([[101, 5]])]) {
    assert.equal(C.build(view, LABELS, { includeAi: true, aiCells }).text, EXAMPLE_TEXT);
  }
  // A column whose tag text needs guarding: the header is guarded as before; the cell is "AI".
  const guarded = frozen({ counting: true, groups: [{ id: "g", name: "=grp", tags: ["-tag", "a,b"] }], papers: [{ id: 7, title: "@t", untitled: false, count: 0, total: 2, groups: [] }] });
  assert.equal(
    C.build(guarded, LABELS, { includeAi: true, aiCells: new Map([[7, ["-tag", "a,b"]]]) }).text,
    "﻿,\"'=grp\",\"'=grp\",,\r\nTitle,\"'-tag\",\"a,b\",Tags used (k),Codebook tags (M)\r\n\"'@t\",AI,AI,0,2\r\n",
  );
  assert.equal(C.field(C.AI_CELL), "AI");
});

test("F010b AC23: inputs are not mutated", () => {
  const cells = aiCells();
  const snapshot = JSON.stringify([...cells].map(([k, v]) => [k, [...v]]));
  const options = frozen({ includeAi: true, aiCells: cells });
  C.build(idView(), LABELS, options);
  assert.equal(JSON.stringify([...cells].map(([k, v]) => [k, [...v]])), snapshot);
});

test("F006d + F009 + F010b together: text and own columns stay, AI fills only the empty tag cells", () => {
  const view = {
    counting: true, groups: [{ id: "g1", name: "G", tags: ["A", "B", "C"] }],
    ownColumns: [{ name: "Country", type: "text" }],
    papers: [{ id: 1, title: "P", count: 2, total: 3, groups: [{ id: "g1", present: ["A", "B"] }],
      cells: new Map([["A", [{ text: "quoted", comment: "", page: "2" }]]]), own: ["Kenya"] }],
  };
  const labels = { ...LABELS, page: "p.", own: "Your columns", yes: "Yes", no: "No" };
  const options = { includeAi: true, aiCells: new Map([[1, new Set(["A", "B", "C"])]]) };
  assert.deepEqual(plain(C.rows(view, labels, options))[2], ["P", "quoted (p. 2)", "1", "AI", "Kenya", "2", "3"]);
  assert.deepEqual(plain(C.rows(view, labels))[2], ["P", "quoted (p. 2)", "1", "", "Kenya", "2", "3"]);
});
