// Feature 007b AC14–AC17 (ADR-0018) and Feature 011 AC18 (ADR-0027 §2): unit tests for the pure saved-tables model
// (src/content/saved-tables-model.js).
//
// The model is a classic browser script (no import/export). Node runs it in an empty
// node:vm sandbox together with the pure models it uses, in workspace.xhtml's order. The
// sandbox has no Zotero, window, document, IOUtils, PathUtils or clock wrapper, so loading
// it proves the model needs none of them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({});
for (const name of ["codebook-model.js", "tag-monitor-model.js", "selection-model.js", "table-layout-model.js", "custom-columns-model.js", "cell-content-model.js", "csv-model.js", "saved-tables-model.js"]) {
  const file = join(contentDir, name);
  vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
}
const S = sandbox.TabellifySavedTables;
const T = sandbox.TabellifyTagMonitor;
const L = sandbox.TabellifyTableLayout;
const Csv = sandbox.TabellifyCsv;

// Objects made inside the sandbox have other prototypes; compare as plain JSON values.
const plain = (v) => JSON.parse(JSON.stringify(v));
const NOW = "2026-11-14T15:40:03.000Z";
const LATER = "2026-11-15T09:00:00.000Z";
const LABELS = { title: "Title", untitled: "(untitled)", k: "Tags used (k)", m: "Codebook tags (M)" };

/** Deep-freeze test inputs: any attempt by the model to change them throws (strict mode). */
function frozen(value) {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) frozen(v);
    Object.freeze(value);
  }
  return value;
}

/** A codebooks.json-shaped object (schema 2): groups `{ id, name, tags }` and ungrouped names. */
const codebookData = (groups, ungrouped = []) => ({
  schemaVersion: 2, revision: 1, nextId: 9,
  codebooks: [{
    id: "c1",
    name: "Codebook",
    groups: groups.map((g) => ({ id: g.id, name: g.name })),
    tags: [
      ...ungrouped.map((name) => ({ name, group: null })),
      ...groups.flatMap((g) => g.tags.map((name) => ({ name, group: g.id }))),
    ],
  }],
});

/** A collection as gatherMonitorData() reads it. */
function monitorData(papers = null) {
  return {
    rootId: 1,
    collections: [{ id: 1, parentID: false, name: "F005 test" }],
    papers: papers ?? [
      { id: 101, title: "Paper 1", collectionId: 1, itemTags: [{ tag: "Heat index" }], annotationTags: [{ tag: "Mortality" }, { tag: "age" }] },
      { id: 102, title: "Paper 2", collectionId: 1, itemTags: [], annotationTags: [{ tag: "Temperature" }, { tag: "Heat index" }] },
      { id: 103, title: "", collectionId: 1, itemTags: [], annotationTags: [{ tag: "sex" }] },
      { id: 104, title: "Paper 4", collectionId: 1, itemTags: [], annotationTags: [] },
    ],
    keys: new Map([[101, "ITEM0101"], [102, "ITEM0102"], [103, "ITEM0103"], [104, "ITEM0104"]]),
  };
}
const GROUPS = [
  { id: "g2", name: "Exposure", tags: ["Heat index", "Temperature"] },
  { id: "g3", name: "Outcome", tags: ["Mortality"] },
];

/** What the workspace keeps after renderPaperTable: { groups, papers, counting }. */
function workspaceView(codebook, data = monitorData(), layout = null, sort = { key: "count", direction: "asc" }, countItemTags = false) {
  const result = T.summarize(codebook, data.collections, data.rootId, data.papers, { countItemTags });
  const counting = Boolean(codebook) && result.total > 0;
  const groups = counting ? L.orderedGroups(T.codebookGroups(codebook), layout) : [];
  return { groups, papers: T.sortPapers(result.papers, sort.key, sort.direction), counting };
}
const keyOf = (data) => (p) => data.keys.get(p.id);

/** A full valid file with two tables, as 0.2.0 wrote it (schema 1). */
function validFile() {
  return {
    schemaVersion: 1,
    revision: 4,
    nextId: 3,
    tables: [
      {
        id: "t1",
        name: "Heat and hospitalization",
        description: "Phenotype definitions, first pass.",
        createdAt: "2026-11-14T15:02:11.000Z",
        updatedAt: "2026-11-14T15:40:03.000Z",
        definition: {
          collectionKey: "1/ABCD2345",
          codebookId: "c1",
          columnLayout: { topOrder: [{ tag: "age" }, { group: "g2" }, { group: "ungrouped" }], tagOrder: { g2: ["Temperature", "Heat index"] } },
          sort: { key: "count", direction: "asc" },
          manualOrder: null,
          countItemTags: false,
        },
        snapshot: {
          takenAt: "2026-11-14T15:40:03.000Z",
          collectionName: "F005 test",
          blocks: [{ group: null, tags: ["age"] }, { group: "Exposure", tags: ["Temperature", "Heat index"] }],
          rows: [
            { itemKey: "EFGH6789", title: "Smith 2020", untitled: false, present: [0, 2] },
            { itemKey: "JKLM2345", title: "", untitled: true, present: [] },
          ],
        },
      },
      {
        id: "t2",
        name: "Second",
        description: "",
        createdAt: "2026-11-13T10:00:00.000Z",
        updatedAt: "2026-11-13T10:00:00.000Z",
        definition: {
          collectionKey: "1/OTHER001",
          codebookId: "c1",
          columnLayout: { topOrder: [], tagOrder: {} },
          sort: { key: "manual", direction: "asc" },
          manualOrder: ["EFGH6789"],
          countItemTags: true,
        },
        snapshot: { takenAt: "2026-11-13T10:00:00.000Z", collectionName: "Other", blocks: [], rows: [] },
      },
    ],
  };
}

/** A copy of validFile() with `change(file)` applied. */
function broken(change) {
  const file = validFile();
  change(file);
  return file;
}

// ---------------------------------------------------------------------------------------
// AC14: validation and migration
// ---------------------------------------------------------------------------------------

test("AC14: the model loads in an empty sandbox; emptyData is valid; a full file is valid", () => {
  // ADR-0030: the model writes schema 3 and still reads schema 1 and 2 files.
  assert.equal(S.SCHEMA_VERSION, 3);
  assert.deepEqual(plain(S.emptyData()), { schemaVersion: 3, revision: 0, nextId: 1, tables: [] });
  assert.deepEqual(plain(S.validate(S.emptyData())), { ok: true });
  assert.deepEqual(plain(S.validate(validFile())), { ok: true });
  assert.deepEqual(plain(S.LIMITS), { tables: 100, rows: 5000, columns: 500, name: 200, description: 2000, title: 2000, fileChars: 20000000 });
});

test("AC14: each validation rule rejects, with a reason that names no field value", () => {
  const SECRET = "Secret-Value-123";
  const longName = "N".repeat(201);
  const cases = {
    "not an object": () => [],
    "schemaVersion 0": (f) => { f.schemaVersion = 0; },
    "negative revision": (f) => { f.revision = -1; },
    "nextId 0": (f) => { f.nextId = 0; },
    "tables not an array": (f) => { f.tables = {}; },
    "unknown top-level key": (f) => { f[SECRET] = 1; },
    "bad id": (f) => { f.tables[0].id = `x${SECRET}`; },
    "id with leading zero": (f) => { f.tables[0].id = "t01"; },
    "id not below nextId": (f) => { f.tables[1].id = "t3"; },
    "duplicate id": (f) => { f.tables[1].id = "t1"; },
    "empty name": (f) => { f.tables[0].name = ""; },
    "untrimmed name": (f) => { f.tables[0].name = ` ${SECRET} `; },
    "201-character name": (f) => { f.tables[0].name = longName; },
    "2001-character description": (f) => { f.tables[0].description = SECRET + "d".repeat(2001); },
    "bad createdAt": (f) => { f.tables[0].createdAt = SECRET; },
    "bad updatedAt": (f) => { f.tables[0].updatedAt = 5; },
    "bad takenAt": (f) => { f.tables[0].snapshot.takenAt = SECRET; },
    "bad collectionKey": (f) => { f.tables[0].definition.collectionKey = `${SECRET}/ x`; },
    "empty codebookId": (f) => { f.tables[0].definition.codebookId = ""; },
    "topOrder not an array": (f) => { f.tables[0].definition.columnLayout.topOrder = SECRET; },
    "tagOrder not an object": (f) => { f.tables[0].definition.columnLayout.tagOrder = []; },
    "bad sort.direction": (f) => { f.tables[0].definition.sort.direction = SECRET; },
    "manualOrder with an empty key": (f) => { f.tables[1].definition.manualOrder = ["", SECRET]; },
    "non-boolean countItemTags": (f) => { f.tables[0].definition.countItemTags = "yes"; },
    "collectionName not a text": (f) => { f.tables[0].snapshot.collectionName = null; },
    "present out of range": (f) => { f.tables[0].snapshot.rows[0].present = [0, 3]; },
    "present unsorted": (f) => { f.tables[0].snapshot.rows[0].present = [2, 0]; },
    "present repeated": (f) => { f.tables[0].snapshot.rows[0].present = [0, 0]; },
    "present not integers": (f) => { f.tables[0].snapshot.rows[0].present = [0.5]; },
    "duplicate tag across blocks": (f) => { f.tables[0].snapshot.blocks[1].tags = ["Temperature", "age"]; },
    "neighbouring null blocks": (f) => { f.tables[0].snapshot.blocks = [{ group: null, tags: ["age"] }, { group: null, tags: [SECRET] }]; },
    "empty block": (f) => { f.tables[0].snapshot.blocks.push({ group: "G", tags: [] }); },
    "empty tag name": (f) => { f.tables[0].snapshot.blocks[0].tags = [""]; },
    "itemKey too long": (f) => { f.tables[0].snapshot.rows[0].itemKey = "K".repeat(33); },
    "untitled not boolean": (f) => { f.tables[0].snapshot.rows[0].untitled = 0; },
    "row title too long": (f) => { f.tables[0].snapshot.rows[0].title = SECRET + "x".repeat(2000); },
    "extra nesting in a row": (f) => { f.tables[0].snapshot.rows[0].extra = { SECRET }; },
    "101 tables": (f) => {
      f.nextId = 200;
      f.tables = Array.from({ length: 101 }, (_, i) => ({ ...validFile().tables[1], id: `t${i + 1}` }));
    },
    "5001 rows": (f) => {
      f.tables[1].snapshot.rows = Array.from({ length: 5001 }, (_, i) => ({ itemKey: `K${i}`, title: "", untitled: true, present: [] }));
    },
    "501 columns": (f) => {
      f.tables[1].snapshot.blocks = [{ group: "Big", tags: Array.from({ length: 501 }, (_, i) => `tag${i}`) }];
    },
  };
  for (const [name, change] of Object.entries(cases)) {
    const file = name === "not an object" ? [] : broken(change);
    const result = S.validate(file);
    assert.equal(result.ok, false, `${name} should be invalid`);
    assert.equal(result.newer, undefined, name);
    assert.equal(typeof result.reason, "string", name);
    assert.ok(!result.reason.includes(SECRET), `${name}: reason holds a value: ${result.reason}`);
    assert.ok(!result.reason.includes(longName), `${name}: reason holds the name`);
  }
});

test("AC14: schemaVersion 4 is newer; a __proto__ key in tagOrder stays an own key; migrate copies", () => {
  // ADR-0030: schema 3 is now the current version, so 4 is "made by a newer Tabellify".
  const newer = S.validate({ schemaVersion: 4, revision: 0, anything: true });
  assert.equal(newer.ok, false);
  assert.equal(newer.newer, true);

  // JSON.parse makes "__proto__" an ordinary own key, as a hand-edited file would.
  const file = JSON.parse(JSON.stringify(validFile()).replace('"tagOrder":{"g2"', '"tagOrder":{"__proto__":["Polluted"],"g2"'));
  assert.ok(Object.hasOwn(file.tables[0].definition.columnLayout.tagOrder, "__proto__"));
  assert.deepEqual(plain(S.validate(file)), { ok: true });
  const clean = S.migrate(frozen(file));
  const tagOrder = clean.tables[0].definition.columnLayout.tagOrder;
  assert.ok(Object.hasOwn(tagOrder, "__proto__"), "still an own key");
  assert.deepEqual(plain(tagOrder.__proto__), ["Polluted"]);
  // The prototype is still the sandbox's plain Object.prototype (not the array).
  assert.equal(Object.getPrototypeOf(tagOrder), Object.getPrototypeOf(vm.runInContext("({})", sandbox)));
  assert.equal(Array.isArray(Object.getPrototypeOf(tagOrder)), false);

  // migrate (of a schema 2 file): equal but separate.
  const original = S.migrate(validFile());
  const copy = S.migrate(original);
  assert.deepEqual(plain(copy), plain(original));
  assert.notEqual(copy, original);
  assert.notEqual(copy.tables[0], original.tables[0]);
  assert.notEqual(copy.tables[0].snapshot.rows[0].present, original.tables[0].snapshot.rows[0].present);
  copy.tables[0].name = "changed";
  assert.equal(original.tables[0].name, "Heat and hospitalization");
});

// ---------------------------------------------------------------------------------------
// AC15: snapshot round trip
// ---------------------------------------------------------------------------------------

/** Several views to round-trip: groups + ungrouped runs, only ungrouped, no tags, untitled. */
function fixtures() {
  const mixed = codebookData(GROUPS, ["age", "sex"]);
  const runsLayout = { topOrder: [{ tag: "age" }, { group: "g2" }, { tag: "sex" }, { group: "g3" }], tagOrder: { g2: ["Temperature", "Heat index"] } };
  return {
    "groups + two ungrouped runs": workspaceView(mixed, monitorData(), runsLayout),
    "groups + one ungrouped run, sorted by title desc": workspaceView(mixed, monitorData(), null, { key: "title", direction: "desc" }),
    "only ungrouped": workspaceView(codebookData([], ["age", "sex", "Mortality"])),
    "no tags": workspaceView(codebookData([{ id: "g9", name: "Empty", tags: [] }])),
    "no codebook": workspaceView(null),
    "item tags counted": workspaceView(mixed, monitorData(), null, { key: "count", direction: "desc" }, true),
  };
}

test("AC15: buildSnapshot → snapshotView keeps columns, blocks, rows, ✓, k and M; CSV text identical", () => {
  for (const [name, view] of Object.entries(fixtures())) {
    const data = monitorData();
    const built = S.buildSnapshot(frozen(view), { keyOf: keyOf(data), collectionName: "F005 test", takenAt: NOW });
    assert.equal(built.ok, true, name);
    assert.deepEqual(plain(S.validate({ schemaVersion: 3, revision: 0, nextId: 2, tables: [{
      id: "t1", name: "x", description: "", createdAt: NOW, updatedAt: NOW,
      definition: S.buildDefinition({ collectionKey: "1/COLL0001", codebookId: "c1", columnLayout: null, sort: { key: "count", direction: "asc" }, manualOrder: null, countItemTags: false }),
      snapshot: built.snapshot,
    }] })), { ok: true }, name);
    const back = S.snapshotView(built.snapshot);
    // Same columns per block, same block kinds (null → ungrouped runs, kept apart).
    assert.deepEqual(plain(back.groups.map((g) => [g.ungrouped === true, g.name, g.tags, g.run ?? null])),
      plain(view.groups.map((g) => [g.ungrouped === true, g.ungrouped ? "" : g.name, g.tags, g.run ?? null])), name);
    // Same rows: title, untitled, ✓ set, k and M.
    const rowOf = (p) => [p.untitled ? "" : p.title, p.untitled, [...p.groups.flatMap((g) => g.present)].sort(), p.count, p.total];
    if (view.counting) assert.deepEqual(plain(back.papers.map(rowOf)), plain(view.papers.map(rowOf)), name);
    assert.equal(back.counting, view.counting, name);
    assert.deepEqual(plain(back.papers.map((p) => p.itemKey)), plain(view.papers.map((p) => data.keys.get(p.id))), name);
    // The CSV of the round-tripped view is exactly the CSV of the original.
    assert.equal(Csv.build(back, LABELS).text, Csv.build(view, LABELS).text, `${name}: CSV differs`);
  }
});

test("AC15: blocks: group names, null for ungrouped runs, present as column indexes", () => {
  const view = fixtures()["groups + two ungrouped runs"];
  const { snapshot } = S.buildSnapshot(view, { keyOf: keyOf(monitorData()), collectionName: "F005 test", takenAt: NOW });
  assert.deepEqual(plain(snapshot.blocks), [
    { group: null, tags: ["age"] },
    { group: "Exposure", tags: ["Temperature", "Heat index"] },
    { group: null, tags: ["sex"] },
    { group: "Outcome", tags: ["Mortality"] },
  ]);
  const paper1 = snapshot.rows.find((r) => r.itemKey === "ITEM0101");
  assert.deepEqual(plain(paper1), { itemKey: "ITEM0101", title: "Paper 1", untitled: false, present: [0, 4], subcollections: [], own: [] });
  const untitled = snapshot.rows.find((r) => r.itemKey === "ITEM0103");
  assert.deepEqual(plain(untitled), { itemKey: "ITEM0103", title: "", untitled: true, present: [3], subcollections: [], own: [] });
  assert.equal(snapshot.subcollectionColumn, false);
  assert.equal(snapshot.takenAt, NOW);
  assert.equal(snapshot.collectionName, "F005 test");
  // Two neighbouring runs in a view are merged into one block.
  const merged = S.buildSnapshot({ groups: [
    { id: "ungrouped", run: 0, name: "", tags: ["a"], ungrouped: true },
    { id: "ungrouped", run: 1, name: "", tags: ["b"], ungrouped: true },
  ], papers: [], counting: true }, { keyOf: () => "K", collectionName: "", takenAt: NOW });
  assert.deepEqual(plain(merged.snapshot.blocks), [{ group: null, tags: ["a", "b"] }]);
  // snapshotView ids: runs "ungrouped" 0, 1; real groups s0, s1.
  assert.deepEqual(plain(S.snapshotView(snapshot).groups.map((g) => [g.id, g.run ?? null])),
    [["ungrouped", 0], ["s0", null], ["ungrouped", 1], ["s1", null]]);
});

test("AC15: a 3000-character title is cut to 2000 with … without splitting an emoji", () => {
  // 1998 "a", then an emoji (2 UTF-16 units) across the cut point, then more text.
  const title = "a".repeat(1998) + "😀" + "b".repeat(1000);
  assert.equal(title.length, 3000);
  const view = { groups: [{ id: "g1", name: "G", tags: ["t"] }], papers: [{ id: 1, title, untitled: false, count: 0, total: 1, groups: [{ present: [] }] }], counting: true };
  const { snapshot } = S.buildSnapshot(view, { keyOf: () => "K1", collectionName: "", takenAt: NOW });
  const cut = snapshot.rows[0].title;
  assert.ok(cut.length <= 2000, `length ${cut.length}`);
  assert.ok(cut.endsWith("…"));
  assert.equal(cut, "a".repeat(1998) + "…", "the emoji is dropped whole, not split");
  assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no lone high surrogate");
  // A title that fits is kept as is (with its emoji).
  const fits = "c".repeat(1990) + "😀";
  const kept = S.buildSnapshot({ ...view, papers: [{ ...view.papers[0], title: fits }] }, { keyOf: () => "K1", collectionName: "", takenAt: NOW });
  assert.equal(kept.snapshot.rows[0].title, fits);
});

test("AC15: 5001 rows and 501 columns are refused with the right Fluent ID; inputs are not mutated", () => {
  const paper = { id: 1, title: "x", untitled: false, count: 0, total: 1, groups: [{ present: [] }] };
  const rows = S.buildSnapshot(frozen({ groups: [{ id: "g1", name: "G", tags: ["t"] }], papers: Array.from({ length: 5001 }, () => paper), counting: true }),
    { keyOf: () => "K", collectionName: "", takenAt: NOW });
  assert.deepEqual(plain(rows), { ok: false, error: "tabellify-saved-error-limit-rows", limit: "rows" });
  const columns = S.buildSnapshot(frozen({ groups: [{ id: "g1", name: "G", tags: Array.from({ length: 501 }, (_, i) => `t${i}`) }], papers: [], counting: true }),
    { keyOf: () => "K", collectionName: "", takenAt: NOW });
  assert.deepEqual(plain(columns), { ok: false, error: "tabellify-saved-error-limit-columns", limit: "columns" });
  // Exactly at the limits is fine.
  const at = S.buildSnapshot({ groups: [{ id: "g1", name: "G", tags: Array.from({ length: 500 }, (_, i) => `t${i}`) }], papers: Array.from({ length: 5000 }, () => paper), counting: true },
    { keyOf: () => "K", collectionName: "", takenAt: NOW });
  assert.equal(at.ok, true);
  // Frozen inputs (fixtures + snapshot) never throw: nothing is changed.
  for (const view of Object.values(fixtures())) {
    const built = S.buildSnapshot(frozen(view), { keyOf: keyOf(monitorData()), collectionName: "F005 test", takenAt: NOW });
    S.snapshotView(frozen(built.snapshot));
  }
});

// ---------------------------------------------------------------------------------------
// AC16: ordering and live view
// ---------------------------------------------------------------------------------------

test("AC16: orderPapers follows displayedPapers' rules for title, count, tag and manual", () => {
  const codebook = codebookData(GROUPS, ["age", "sex"]);
  const data = monitorData();
  const { papers } = T.summarize(codebook, data.collections, data.rootId, data.papers);
  const titles = (list) => list.map((p) => p.title || "(untitled)");
  const k = keyOf(data);
  // Title / count / tag: exactly TabellifyTagMonitor.sortPapers.
  for (const sort of [{ key: "title", direction: "asc" }, { key: "title", direction: "desc" }, { key: "count", direction: "desc" },
    { key: "tag:Temperature", direction: "asc" }, { key: "tag:age", direction: "desc" }]) {
    assert.deepEqual(plain(titles(S.orderPapers(frozen(papers), sort, null, k))), plain(titles(T.sortPapers(papers, sort.key, sort.direction))), sort.key);
  }
  // Manual: by item keys; unknown keys skipped; papers not in the order follow in default order.
  const manual = S.orderPapers(papers, { key: "manual", direction: "asc" }, ["ITEM0102", "GONE0000", "ITEM0104"], k);
  const defaultOrder = titles(T.sortPapers(papers, "count", "asc")).filter((t) => t !== "Paper 2" && t !== "Paper 4");
  assert.deepEqual(plain(titles(manual)), ["Paper 2", "Paper 4", ...defaultOrder]);
  // Manual without an order: the default order.
  assert.deepEqual(plain(titles(S.orderPapers(papers, { key: "manual", direction: "asc" }, null, k))), plain(titles(T.sortPapers(papers, "count", "asc"))));
  // A tag no longer in the codebook: the default sort, whatever the direction.
  assert.deepEqual(plain(titles(S.orderPapers(papers, { key: "tag:Gone", direction: "desc" }, null, k))), plain(titles(T.sortPapers(papers, "count", "asc"))));
});

test("AC16: liveView: current codebook decides the columns, the saved layout their order, the saved switch the counting", () => {
  // Saved: g3 first, then g2 with Temperature before Heat index; "age" not in the codebook yet.
  const definition = S.buildDefinition({
    collectionKey: "1/COLL0001", codebookId: "c1",
    columnLayout: { topOrder: [{ group: "g3" }, { group: "g2" }], tagOrder: { g2: ["Temperature", "Heat index"] } },
    sort: { key: "tag:Heat index", direction: "asc" }, manualOrder: null, countItemTags: false,
  });
  const snapshot = { takenAt: NOW, collectionName: "F005 test", blocks: [
    { group: "Outcome", tags: ["Mortality"] }, { group: "Exposure", tags: ["Temperature", "Heat index"] }, { group: "Old", tags: ["Dropped"] },
  ], rows: [] };
  // Today's codebook: Mortality removed, a new ungrouped tag "age", a new tag in g2.
  const today = codebookData([{ id: "g2", name: "Exposure", tags: ["Heat index", "Temperature", "Humidity"] }, { id: "g3", name: "Outcome", tags: [] }], ["age"]);
  const data = monitorData();
  const live = S.liveView(frozen({ codebook: today, monitorData: data, definition, snapshot }));
  // New ungrouped tag at the home marker (far left by default, ADR-0019); g2's saved order, new tag last.
  assert.deepEqual(plain(live.view.groups.map((g) => [g.id, g.tags])), [["ungrouped", ["age"]], ["g2", ["Temperature", "Heat index", "Humidity"]]]);
  assert.equal(live.view.counting, true);
  assert.deepEqual(plain(live.missing), ["Mortality", "Dropped"]);
  // Highlights only (saved switch off): Paper 1's "Heat index" is an item tag, so no ✓.
  const p1 = live.view.papers.find((p) => p.id === 101);
  assert.deepEqual(plain(p1.groups.flatMap((g) => g.present)).sort(), ["age"]);
  // The saved sort: Heat index ✓ first (Paper 2 only).
  assert.equal(live.view.papers[0].id, 102);
  // With the switch on, the item tag counts.
  const on = S.liveView({ codebook: today, monitorData: data, definition: { ...definition, countItemTags: true }, snapshot });
  assert.deepEqual(plain(on.view.papers.find((p) => p.id === 101).groups.flatMap((g) => g.present)).sort(), ["Heat index", "age"]);
  // Manual order by item keys.
  const manual = S.liveView({ codebook: today, monitorData: data, definition: { ...definition, sort: { key: "manual", direction: "asc" }, manualOrder: ["ITEM0104", "ITEM0101"] }, snapshot });
  assert.deepEqual(plain(manual.view.papers.slice(0, 2).map((p) => p.id)), [104, 101]);
  // No codebook: no columns, not counting, every saved column missing.
  const none = S.liveView({ codebook: null, monitorData: data, definition, snapshot });
  assert.deepEqual(plain(none.view.groups), []);
  assert.equal(none.view.counting, false);
  assert.equal(none.missing.length, 4);
});

test("AC16: missingColumns lists snapshot tags not in the given groups, in snapshot order", () => {
  const snapshot = { blocks: [{ group: null, tags: ["a", "b"] }, { group: "G", tags: ["c"] }] };
  assert.deepEqual(plain(S.missingColumns(snapshot, [{ tags: ["b"] }])), ["a", "c"]);
  assert.deepEqual(plain(S.missingColumns(snapshot, [{ tags: ["a", "b", "c", "d"] }])), []);
  assert.deepEqual(plain(S.missingColumns(null, [])), []);
});

test("AC16: buildDefinition copies and cleans the layout; manual order only when sorted manually", () => {
  const layout = { topOrder: [{ group: "g2" }, { group: "g2" }, { bad: 1 }, { tag: "age" }], tagOrder: { g2: ["b", "a", "a"], ungrouped: ["x"] } };
  const d = S.buildDefinition(frozen({ collectionKey: "1/COLL0001", codebookId: "c1", columnLayout: layout, sort: { key: "manual", direction: "asc" }, manualOrder: ["K1", "K1", "K2"], countItemTags: true }));
  assert.deepEqual(plain(d), {
    selection: { include: ["1/COLL0001"], exclude: [] }, codebookId: "c1",
    columnLayout: { topOrder: [{ group: "g2" }, { tag: "age" }], tagOrder: { g2: ["b", "a"] } },
    sort: { key: "manual", direction: "asc" }, manualOrder: ["K1", "K2"], countItemTags: true, cellContent: "presence",
  });
  assert.notEqual(d.columnLayout.topOrder, layout.topOrder);
  const sorted = S.buildDefinition({ collectionKey: "1/C", codebookId: "c1", columnLayout: null, sort: { key: "title", direction: "desc" }, manualOrder: ["K1"], countItemTags: false });
  assert.equal(sorted.manualOrder, null);
  assert.deepEqual(plain(sorted.columnLayout), { topOrder: [], tagOrder: {} });
});

// ---------------------------------------------------------------------------------------
// AC17: edits, list and file size
// ---------------------------------------------------------------------------------------

/** A definition and snapshot ready to add. */
function newTableInput(name = "  Heat test A  ", collectionKey = "1/COLL0001") {
  const data = monitorData();
  const view = workspaceView(codebookData(GROUPS));
  return {
    name,
    description: "First pass",
    definition: S.buildDefinition({ collectionKey, codebookId: "c1", columnLayout: null, sort: { key: "count", direction: "desc" }, manualOrder: null, countItemTags: false }),
    snapshot: S.buildSnapshot(view, { keyOf: keyOf(data), collectionName: "F005 test", takenAt: NOW }).snapshot,
  };
}

test("AC17: addTable assigns t<nextId>, bumps nextId, sets both dates, trims the Name; result is valid", () => {
  const start = frozen(S.emptyData());
  const added = S.addTable(start, frozen(newTableInput()), NOW);
  assert.equal(added.ok, true);
  assert.equal(added.id, "t1");
  assert.equal(added.data.nextId, 2);
  assert.equal(added.data.revision, 0, "the store sets the revision");
  const t = added.data.tables[0];
  assert.equal(t.name, "Heat test A");
  assert.equal(t.description, "First pass");
  assert.equal(t.createdAt, NOW);
  assert.equal(t.updatedAt, NOW);
  assert.deepEqual(plain(S.validate(added.data)), { ok: true });
  const second = S.addTable(added.data, newTableInput("B"), LATER);
  assert.equal(second.id, "t2");
  assert.equal(second.data.tables.length, 2);
  assert.equal(start.tables.length, 0, "input not changed");
});

test("AC17: addTable refuses an empty Name and a 101st table", () => {
  assert.deepEqual(plain(S.addTable(S.emptyData(), newTableInput("   "), NOW)), { ok: false, error: "tabellify-saved-error-name-empty" });
  let data = S.emptyData();
  for (let i = 0; i < 100; i++) data = S.addTable(data, newTableInput(`T${i}`), NOW).data;
  assert.equal(data.tables.length, 100);
  assert.deepEqual(plain(S.addTable(data, newTableInput("one more"), NOW)), { ok: false, error: "tabellify-saved-error-limit-tables" });
});

test("AC17: updateTable changes only the given fields and updatedAt; refuses an unknown id or empty Name", () => {
  const data = S.addTable(S.emptyData(), newTableInput(), NOW).data;
  const before = plain(data.tables[0]);
  const renamed = S.updateTable(frozen(data), "t1", { name: " Heat test B2 " }, LATER);
  assert.equal(renamed.ok, true);
  const t = renamed.data.tables[0];
  assert.equal(t.name, "Heat test B2");
  assert.equal(t.description, before.description);
  assert.deepEqual(plain(t.snapshot), before.snapshot);
  assert.deepEqual(plain(t.definition), before.definition);
  assert.equal(t.createdAt, NOW);
  assert.equal(t.updatedAt, LATER);
  const described = S.updateTable(data, "t1", { description: "New" }, LATER).data.tables[0];
  assert.equal(described.name, "Heat test A");
  assert.equal(described.description, "New");
  const snap = { ...before.snapshot, takenAt: LATER, rows: before.snapshot.rows.slice(0, 1) };
  const updated = S.updateTable(data, "t1", { snapshot: snap }, LATER).data.tables[0];
  assert.equal(updated.snapshot.rows.length, 1);
  assert.equal(updated.snapshot.takenAt, LATER);
  assert.deepEqual(plain(S.updateTable(data, "t9", { name: "x" }, LATER)), { ok: false, error: "tabellify-saved-gone" });
  assert.deepEqual(plain(S.updateTable(data, "t1", { name: "  " }, LATER)), { ok: false, error: "tabellify-saved-error-name-empty" });
  assert.equal(data.tables[0].name, "Heat test A", "input not changed");
});

test("AC17: deleteTable removes exactly one table and never reuses its id", () => {
  let data = S.emptyData();
  for (const name of ["A", "B", "C"]) data = S.addTable(data, newTableInput(name), NOW).data;
  const deleted = S.deleteTable(frozen(data), "t2");
  assert.equal(deleted.ok, true);
  assert.deepEqual(plain(deleted.data.tables.map((t) => t.id)), ["t1", "t3"]);
  assert.equal(deleted.data.nextId, 4);
  assert.equal(S.addTable(deleted.data, newTableInput("D"), NOW).id, "t4");
  assert.deepEqual(plain(S.deleteTable(data, "t9")), { ok: false, error: "tabellify-saved-gone" });
});

test("AC17: listTables filters by selection key (null = all), newest first, then by name", () => {
  let data = S.emptyData();
  data = S.addTable(data, newTableInput("beta", "1/COLL0001"), "2026-11-14T10:00:00.000Z").data;
  data = S.addTable(data, newTableInput("Alpha", "1/COLL0001"), "2026-11-14T10:00:00.000Z").data;
  data = S.addTable(data, newTableInput("Other", "1/COLL0002"), "2026-11-15T10:00:00.000Z").data;
  const all = S.listTables(frozen(data), null);
  assert.deepEqual(plain(all.map((e) => e.name)), ["Other", "Alpha", "beta"]);
  assert.deepEqual(plain(all[1]), {
    id: "t2", name: "Alpha", selection: { include: ["1/COLL0001"], exclude: [] }, selectionKey: "1/COLL0001", collectionName: "F005 test",
    papers: 4, columns: 3, updatedAt: "2026-11-14T10:00:00.000Z",
  });
  assert.deepEqual(plain(S.listTables(data, "1/COLL0001").map((e) => e.id)), ["t2", "t1"]);
  assert.deepEqual(plain(S.listTables(data, "1/NONE").map((e) => e.id)), []);
});

test("AC17: checkFileSize refuses above the limit; edits refuse a file that would be too large", () => {
  const data = S.addTable(S.emptyData(), newTableInput(), NOW).data;
  const length = JSON.stringify(data).length;
  assert.deepEqual(plain(S.checkFileSize(data, length)), { ok: true });
  assert.deepEqual(plain(S.checkFileSize(data, length - 1)), { ok: false, error: "tabellify-saved-error-limit-file" });
  assert.deepEqual(plain(S.checkFileSize(data)), { ok: true });
});

test("AC14/AC17: the model holds no clock, Zotero, page or file access", () => {
  const code = readFileSync(join(contentDir, "saved-tables-model.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  assert.doesNotMatch(code, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils)\b/);
  assert.doesNotMatch(code, /Date\.now|new Date\(/);
});

// SEC-015: revision and nextId must stay below Number.MAX_SAFE_INTEGER, so `+ 1` is exact.
test("SEC-015: revision and nextId at or above MAX_SAFE_INTEGER are rejected", () => {
  const MAX = Number.MAX_SAFE_INTEGER;
  const ok = validFile();
  ok.revision = MAX - 1;
  ok.nextId = MAX - 1;
  assert.deepEqual(plain(S.validate(ok)), { ok: true }, "MAX - 1 is still allowed");
  for (const [field, value] of [["revision", MAX], ["revision", 2 ** 60], ["nextId", MAX], ["nextId", 2 ** 60]]) {
    const f = validFile();
    f[field] = value;
    const r = S.validate(f);
    assert.equal(r.ok, false, `${field} = ${value} must be rejected`);
    assert.match(r.reason, new RegExp(field));
  }
});

// F003b: Zotero can reuse a removed group's library ID, so the library name is shown only
// while the collection key itself is known.
test("F003b: libraryLabel shows the library name only for a known collection key", () => {
  const libraries = new Map([[1, "My Library"], [7, "New Group"]]);
  const collections = new Map([["1/ABCD2345", "Heat"], ["7/KNOWN234", "Shared papers"]]);
  assert.equal(S.libraryLabel("1/ABCD2345", collections, libraries), "My Library");
  assert.equal(S.libraryLabel("7/KNOWN234", collections, libraries), "New Group");
  // Library 7 is listed, but this collection is not found: no library name.
  assert.equal(S.libraryLabel("7/OLDKEY23", collections, libraries), null);
  // Known collection in a library that is no longer listed: no library name.
  assert.equal(S.libraryLabel("9/GONE2345", new Map([["9/GONE2345", "Old"]]), libraries), null);
  assert.equal(S.libraryLabel(null, collections, libraries), null);
});

// ---------------------------------------------------------------------------------------
// Feature 011 AC18 (ADR-0027 §2): schema 2, selections, the Subcollection column, migration
// ---------------------------------------------------------------------------------------

/** A valid schema 2 file: one table of three collections with the Subcollection column. */
function validFileV2() {
  return {
    schemaVersion: 2,
    revision: 5,
    nextId: 2,
    tables: [{
      id: "t1",
      name: "Three diseases",
      description: "",
      createdAt: NOW,
      updatedAt: NOW,
      definition: {
        selection: { include: ["1/ASTH0001", "1/COPD0002", "1/DIAB0003"], exclude: [] },
        codebookId: "c1",
        columnLayout: { topOrder: [], tagOrder: {} },
        sort: { key: "subcollection", direction: "asc" },
        manualOrder: null,
        countItemTags: false,
      },
      snapshot: {
        takenAt: NOW,
        collectionName: "Asthma, COPD, Diabetes",
        subcollectionColumn: true,
        blocks: [{ group: null, tags: ["age"] }],
        rows: [
          { itemKey: "EFGH6789", title: "Smith 2020", untitled: false, present: [0], subcollections: ["Asthma"] },
          { itemKey: "JKLM2345", title: "Jones", untitled: false, present: [], subcollections: ["Asthma", "COPD"] },
        ],
      },
    }],
  };
}
function brokenV2(change) {
  const file = validFileV2();
  change(file);
  return file;
}

test("F011 AC18: a schema 2 file with a selection and the Subcollection column is valid", () => {
  assert.deepEqual(plain(S.validate(validFileV2())), { ok: true });
  assert.deepEqual(plain(S.PLACE_LIMITS), { parts: 50, chars: 500 });
  // Exclude rules and the "subcollection" sort key are fine.
  const withExclude = brokenV2((f) => { f.tables[0].definition.selection = { include: ["1/PHEN0001"], exclude: ["1/ARCH0002"] }; });
  assert.deepEqual(plain(S.validate(withExclude)), { ok: true });
  // The column off, every row empty: valid.
  const off = brokenV2((f) => {
    f.tables[0].snapshot.subcollectionColumn = false;
    for (const r of f.tables[0].snapshot.rows) r.subcollections = [];
  });
  assert.deepEqual(plain(S.validate(off)), { ok: true });
  // At the limits.
  const atLimit = brokenV2((f) => {
    f.tables[0].definition.selection = { include: Array.from({ length: 1000 }, (_, i) => `1/K${i}`), exclude: [] };
    f.tables[0].snapshot.rows[0].subcollections = Array.from({ length: 50 }, () => "x".repeat(500));
  });
  assert.deepEqual(plain(S.validate(atLimit)), { ok: true });
});

test("F011 AC18: schema 2 validation refuses bad selections and Subcollection data; reasons name no value", () => {
  const SECRET = "SECRET99";
  const cases = {
    "collectionKey in schema 2": (f) => { f.tables[0].definition.collectionKey = "1/ABCD2345"; },
    "selection missing": (f) => { delete f.tables[0].definition.selection; },
    "selection not an object": (f) => { f.tables[0].definition.selection = `1/${SECRET}`; },
    "empty include": (f) => { f.tables[0].definition.selection = { include: [], exclude: [] }; },
    "bad pattern": (f) => { f.tables[0].definition.selection = { include: [`x/${SECRET}`], exclude: [] }; },
    "two libraries": (f) => { f.tables[0].definition.selection = { include: [`1/${SECRET}`, `2/${SECRET}`], exclude: [] }; },
    "repeat": (f) => { f.tables[0].definition.selection = { include: [`1/${SECRET}`, `1/${SECRET}`], exclude: [] }; },
    "in both lists": (f) => { f.tables[0].definition.selection = { include: [`1/${SECRET}`], exclude: [`1/${SECRET}`] }; },
    "1001 rules": (f) => { f.tables[0].definition.selection = { include: Array.from({ length: 1001 }, (_, i) => `1/K${i}`), exclude: [] }; },
    "extra selection key": (f) => { f.tables[0].definition.selection.other = [SECRET]; },
    "subcollectionColumn missing": (f) => { delete f.tables[0].snapshot.subcollectionColumn; },
    "subcollectionColumn not boolean": (f) => { f.tables[0].snapshot.subcollectionColumn = "yes"; },
    "row subcollections missing": (f) => { delete f.tables[0].snapshot.rows[0].subcollections; },
    "row subcollections not an array": (f) => { f.tables[0].snapshot.rows[0].subcollections = SECRET; },
    "51 parts": (f) => { f.tables[0].snapshot.rows[0].subcollections = Array.from({ length: 51 }, () => "x"); },
    "501 characters": (f) => { f.tables[0].snapshot.rows[0].subcollections = [SECRET + "x".repeat(500)]; },
    "non-text part": (f) => { f.tables[0].snapshot.rows[0].subcollections = [5]; },
    "parts while the column is off": (f) => { f.tables[0].snapshot.subcollectionColumn = false; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const result = S.validate(brokenV2(change));
    assert.equal(result.ok, false, `${name} should be invalid`);
    assert.equal(result.newer, undefined, name);
    assert.ok(!result.reason.includes(SECRET), `${name}: reason holds a value: ${result.reason}`);
  }
  // A schema 1 file must not use the schema 2 fields.
  const v1WithSelection = broken((f) => { f.tables[0].definition.selection = { include: ["1/A"], exclude: [] }; });
  assert.equal(S.validate(v1WithSelection).ok, false);
  const v1WithColumn = broken((f) => { f.tables[0].snapshot.subcollectionColumn = false; });
  assert.equal(S.validate(v1WithColumn).ok, false);
});

test("F011 AC18 / ADR-0030: migration from 1: collectionKey becomes a selection; every row gets subcollections: []", () => {
  const v1 = frozen(validFile());
  const v2 = S.migrate(v1);
  assert.equal(v2.schemaVersion, 3);
  assert.equal(v2.revision, 4);
  assert.equal(v2.nextId, 3);
  assert.deepEqual(plain(v2.tables[0].definition.selection), { include: ["1/ABCD2345"], exclude: [] });
  assert.equal(Object.hasOwn(v2.tables[0].definition, "collectionKey"), false);
  assert.deepEqual(plain(v2.tables[1].definition.selection), { include: ["1/OTHER001"], exclude: [] });
  for (const t of v2.tables) {
    assert.equal(t.snapshot.subcollectionColumn, false);
    for (const r of t.snapshot.rows) assert.deepEqual(plain(r.subcollections), []);
  }
  // Everything else is unchanged.
  const before = plain(v1);
  const after = plain(v2);
  for (const [i, t] of after.tables.entries()) {
    const old = before.tables[i];
    assert.deepEqual({ ...t, definition: undefined, snapshot: undefined }, { ...old, definition: undefined, snapshot: undefined });
    const { selection, cellContent, ...restDef } = t.definition;
    assert.equal(cellContent, "presence");
    assert.deepEqual(t.snapshot.ownColumns, []);
    const { collectionKey, ...oldRestDef } = old.definition;
    assert.deepEqual(restDef, oldRestDef);
    assert.deepEqual(t.snapshot.blocks, old.snapshot.blocks);
    assert.deepEqual(t.snapshot.rows.map(({ subcollections, own, ...r }) => r), old.snapshot.rows);
  }
  // The result is a valid schema 3 file, and the snapshot looks exactly as before.
  assert.deepEqual(plain(S.validate(v2)), { ok: true });
  const view = S.snapshotView(v2.tables[0].snapshot);
  assert.equal(view.subcollectionColumn, false);
  assert.equal(Csv.build(view, LABELS).text, Csv.build(S.snapshotView(S.copySnapshot(validFile().tables[0].snapshot)), LABELS).text);
});

test("F011 AC18 / ADR-0030: schema 4 is newer; migrate refuses an unknown version", () => {
  const r = S.validate({ ...validFileV2(), schemaVersion: 4 });
  assert.equal(r.ok, false);
  assert.equal(r.newer, true);
  assert.throws(() => S.migrate({ ...validFileV2(), schemaVersion: 4 }));
});

test("F011 AC18: buildSnapshot keeps the Subcollection column, cut to 50 parts of 500 characters", () => {
  const long = "y".repeat(498) + "😀" + "z";
  const view = frozen({
    groups: [{ id: "g1", name: "G", tags: ["t"] }],
    counting: true,
    subcollectionColumn: true,
    papers: [
      { id: 1, title: "A", untitled: false, count: 1, total: 1, groups: [{ present: ["t"] }], subcollections: ["Asthma", "COPD"] },
      { id: 2, title: "B", untitled: false, groups: [], subcollections: Array.from({ length: 60 }, (_, i) => `P${i}`) },
      { id: 3, title: "C", untitled: false, groups: [], subcollections: [long] },
      { id: 4, title: "D", untitled: false, groups: [] },
    ],
  });
  const { snapshot } = S.buildSnapshot(view, { keyOf: (p) => `K${p.id}`, collectionName: "N".repeat(2500), takenAt: NOW });
  assert.equal(snapshot.subcollectionColumn, true);
  assert.deepEqual(plain(snapshot.rows[0].subcollections), ["Asthma", "COPD"]);
  assert.equal(snapshot.rows[1].subcollections.length, 50);
  assert.equal(snapshot.rows[2].subcollections[0], "y".repeat(498) + "…", "cut without splitting the emoji");
  assert.deepEqual(plain(snapshot.rows[3].subcollections), []);
  assert.equal(snapshot.collectionName.length, 2000);
  assert.ok(snapshot.collectionName.endsWith("…"));
  // Valid as part of a schema 3 file; round-trips through snapshotView into the same CSV.
  const file = { schemaVersion: 3, revision: 0, nextId: 2, tables: [{
    id: "t1", name: "x", description: "", createdAt: NOW, updatedAt: NOW,
    definition: S.buildDefinition({ selection: { include: ["1/B", "1/A"], exclude: [] }, codebookId: "c1", columnLayout: null, sort: { key: "subcollection", direction: "asc" }, manualOrder: null, countItemTags: false }),
    snapshot,
  }] };
  assert.deepEqual(plain(S.validate(file)), { ok: true });
  assert.deepEqual(plain(file.tables[0].definition.selection), { include: ["1/A", "1/B"], exclude: [] }, "lists sorted");
  const back = S.snapshotView(snapshot);
  assert.equal(back.subcollectionColumn, true);
  assert.deepEqual(plain(back.papers[0].subcollections), ["Asthma", "COPD"]);
  const labels = { ...LABELS, subcollection: "Subcollection" };
  const first = Csv.build({ ...view, papers: view.papers.slice(0, 1) }, labels).text;
  assert.equal(Csv.build({ ...back, papers: back.papers.slice(0, 1) }, labels).text, first);
  // The column off: rows keep empty lists even when papers carry places.
  const off = S.buildSnapshot({ ...view, subcollectionColumn: false }, { keyOf: (p) => `K${p.id}`, collectionName: "", takenAt: NOW });
  assert.ok(off.snapshot.rows.every((r) => r.subcollections.length === 0));
  assert.equal(off.snapshot.subcollectionColumn, false);
});

test("F011 AC18: liveView uses the scope list and shows the Subcollection column with places", () => {
  const collections = [
    { id: 1, parentID: false, name: "Phenotypes", key: "1/PHEN" },
    { id: 2, parentID: 1, name: "Asthma", key: "1/ASTH" },
    { id: 3, parentID: 1, name: "COPD", key: "1/COPD" },
  ];
  const data = {
    collections,
    scopeIds: [2, 3],
    papers: [
      { id: 101, title: "B paper", collectionId: 3, itemTags: [], annotationTags: [] },
      { id: 102, title: "A paper", collectionId: 2, itemTags: [], annotationTags: [] },
      { id: 102, title: "A paper", collectionId: 3, itemTags: [], annotationTags: [] },
      { id: 103, title: "Root only", collectionId: 1, itemTags: [], annotationTags: [] },
    ],
    keys: new Map([[101, "K101"], [102, "K102"], [103, "K103"]]),
  };
  const definition = S.buildDefinition({ selection: { include: ["1/ASTH", "1/COPD"], exclude: [] }, codebookId: "c1", columnLayout: null, sort: { key: "subcollection", direction: "asc" }, manualOrder: null, countItemTags: false });
  const live = S.liveView(frozen({ codebook: codebookData(GROUPS), monitorData: data, definition }));
  assert.equal(live.view.subcollectionColumn, true);
  assert.deepEqual(plain(live.view.papers.map((p) => [p.id, p.subcollections])), [[102, ["Asthma", "COPD"]], [101, ["COPD"]]]);
  // One collection in scope: no column.
  const single = S.liveView({ codebook: null, monitorData: { ...data, scopeIds: [3] }, definition });
  assert.equal(single.view.subcollectionColumn, false);
  assert.ok(single.view.papers.every((p) => p.subcollections.length === 0));
  // The old shape (rootId) still works.
  const old = S.liveView({ codebook: null, monitorData: { ...data, scopeIds: undefined, rootId: 1 }, definition });
  assert.equal(old.view.papers.length, 3);
  assert.equal(old.view.subcollectionColumn, true);
});

test("F011 AC18: listTables matches by selection key: a single-collection table matches its plain key", () => {
  let data = S.emptyData();
  const add = (name, selection) => {
    const input = newTableInput(name);
    data = S.addTable(data, { ...input, definition: S.buildDefinition({ selection, codebookId: "c1", columnLayout: null, sort: { key: "count", direction: "asc" }, manualOrder: null, countItemTags: false }) }, NOW).data;
  };
  add("single", { include: ["1/ASTH"], exclude: [] });
  add("three", { include: ["1/DIAB", "1/ASTH", "1/COPD"], exclude: [] });
  add("excl", { include: ["1/PHEN"], exclude: ["1/ARCH"] });
  assert.deepEqual(plain(S.listTables(data, "1/ASTH").map((e) => e.name)), ["single"]);
  assert.deepEqual(plain(S.listTables(data, "sel:1/ASTH,1/COPD,1/DIAB").map((e) => e.name)), ["three"]);
  assert.deepEqual(plain(S.listTables(data, "sel:1/PHEN|1/ARCH").map((e) => e.name)), ["excl"]);
  assert.deepEqual(plain(S.listTables(data, "1/PHEN").map((e) => e.name)), []);
  assert.equal(S.listTables(data, null).length, 3);
});

// ---------------------------------------------------------------------------------------
// ADR-0030: schema 3, highlight text and own columns in a snapshot
// ---------------------------------------------------------------------------------------

const passage = (text, comment = "", page = "") => ({ text, comment, page });

/** A view whose cells show text, with two own columns, like the page gives it. */
const richView = () => ({
  groups: [{ id: "g1", name: "Exposure", tags: ["Heat index", "Temperature"] }],
  counting: true,
  subcollectionColumn: false,
  ownColumns: [{ id: "u1", name: "Design", type: "choice", choices: ["Cohort"] }, { id: "u2", name: "Size", type: "number" }],
  papers: [
    {
      id: 1, title: "A", untitled: false, count: 2, total: 2, groups: [{ present: ["Heat index", "Temperature"] }], own: ["Cohort", "500"],
      cells: new Map([["Heat index", [passage("Daily maximum", "check", "4"), passage("Night minimum", "", "9")]], ["Temperature", []]]),
    },
    { id: 2, title: "B", untitled: false, count: 0, total: 2, groups: [{ present: [] }], own: ["", ""], cells: new Map() },
  ],
});
const richBuild = (view = richView()) => S.buildSnapshot(view, { keyOf: (p) => `K${p.id}`, collectionName: "C", takenAt: NOW });
const richFile = (snapshot) => ({ schemaVersion: 3, revision: 0, nextId: 2, tables: [{
  id: "t1", name: "x", description: "", createdAt: NOW, updatedAt: NOW,
  definition: S.buildDefinition({ collectionKey: "1/A", codebookId: "c1", columnLayout: null, sort: { key: "own:u2", direction: "asc" }, manualOrder: null, countItemTags: false, cellContent: "comments" }),
  snapshot,
}] });

test("ADR-0030: the snapshot keeps the text of the cells and the own columns; the exports of it are the same", () => {
  const view = richView();
  const { snapshot, shortened } = richBuild(view);
  assert.equal(shortened, 0);
  assert.deepEqual(plain(snapshot.ownColumns), [{ name: "Design", type: "choice" }, { name: "Size", type: "number" }]);
  assert.deepEqual(plain(snapshot.rows), [
    { itemKey: "K1", title: "A", untitled: false, present: [0, 1], subcollections: [], own: ["Cohort", "500"],
      cells: { 0: [passage("Daily maximum", "check", "4"), passage("Night minimum", "", "9")] } },
    { itemKey: "K2", title: "B", untitled: false, present: [], subcollections: [], own: ["", ""] },
  ]);
  const file = richFile(snapshot);
  assert.deepEqual(plain(S.validate(file)), { ok: true });
  assert.equal(file.tables[0].definition.cellContent, "comments");
  // Through the file and back: the same table.
  const back = S.snapshotView(S.migrate(plain(file)).tables[0].snapshot);
  const labels = { ...LABELS, own: "Your columns", page: "p." };
  assert.equal(Csv.build(back, labels).text, Csv.build(view, labels).text);
  assert.ok(Csv.build(back, labels).text.includes("Daily maximum (p. 4) [check]\nNight minimum (p. 9)"));
  const Own = sandbox.TabellifyCustomColumns;
  assert.equal(Own.fits(back.ownColumns[0], "Cohort"), true, "a saved choice is not marked as wrong");
  assert.equal(S.listTables(file, null)[0].columns, 4);
});

test("ADR-0030: long cells are shortened and counted: 20 passages, 2000 characters each", () => {
  const view = richView();
  view.papers[0].cells = new Map([
    ["Heat index", Array.from({ length: 25 }, (_, i) => passage(`p${i}`))],
    ["Temperature", [passage("x".repeat(3000), "y".repeat(2000), "z".repeat(200))]],
  ]);
  const { snapshot, shortened } = richBuild(view);
  assert.equal(shortened, 2);
  assert.equal(snapshot.rows[0].cells[0].length, 20);
  const [cut] = snapshot.rows[0].cells[1];
  assert.equal(cut.text.length, 2000);
  assert.ok(cut.text.endsWith("…"));
  assert.equal(cut.comment, "y".repeat(2000));
  assert.equal(cut.page.length, 100);
  assert.deepEqual(plain(S.validate(richFile(snapshot))), { ok: true });
});

test("ADR-0030: validate refuses wrong cells and own columns, and new fields in an older file", () => {
  const good = plain(richFile(richBuild().snapshot));
  const broken = (change) => { const f = plain(good); change(f.tables[0].snapshot, f.tables[0].definition, f); return S.validate(f); };
  assert.equal(broken(() => {}).ok, true);
  for (const [name, change] of Object.entries({
    "unknown cellContent": (s, d) => { d.cellContent = "all"; },
    "no cellContent": (s, d) => { delete d.cellContent; },
    "no ownColumns": (s) => { delete s.ownColumns; },
    "own column with an id": (s) => { s.ownColumns[0].id = "u1"; },
    "own column of an unknown type": (s) => { s.ownColumns[0].type = "date"; },
    "own column without a name": (s) => { s.ownColumns[0].name = ""; },
    "own too short": (s) => { s.rows[0].own = ["x"]; },
    "own not text": (s) => { s.rows[0].own = ["x", 5]; },
    "cells a list": (s) => { s.rows[0].cells = []; },
    "cell of a column without ✓": (s) => { s.rows[1].cells = { 0: [passage("SECRET")] }; },
    "cell key not a plain number": (s) => { s.rows[0].cells = { "00": [passage("SECRET")] }; },
    "empty cell": (s) => { s.rows[0].cells = { 0: [] }; },
    "too many passages": (s) => { s.rows[0].cells = { 0: Array.from({ length: 21 }, () => passage("SECRET")) }; },
    "passage with another field": (s) => { s.rows[0].cells = { 0: [{ ...passage("SECRET"), html: "x" }] }; },
    "passage too long": (s) => { s.rows[0].cells = { 0: [passage("x".repeat(2001))] }; },
    "schema 2 with the new fields": (s, d, f) => { f.schemaVersion = 2; },
  })) {
    const result = broken(change);
    assert.equal(result.ok, false, name);
    assert.ok(!result.reason.includes("SECRET"), name);
  }
});

test("ADR-0030: migration from 2: ✓ only, no own columns, the snapshot looks as before", () => {
  const before = frozen(validFileV2());
  const after = S.migrate(before);
  assert.deepEqual(plain(S.validate(before)), { ok: true }, "a schema 2 file is still read");
  assert.equal(after.schemaVersion, 3);
  assert.deepEqual(plain(S.validate(after)), { ok: true });
  assert.equal(after.tables[0].definition.cellContent, "presence");
  assert.deepEqual(plain(after.tables[0].snapshot.ownColumns), []);
  assert.deepEqual(plain(after.tables[0].snapshot.rows.map(({ own, ...r }) => r)), before.tables[0].snapshot.rows);
});

test("ADR-0030: liveView gives today's text and own values, in the saved own-column order", () => {
  const data = {
    libraryID: 1, scopeIds: [1], keys: new Map([[101, "AAAA1111"], [102, "BBBB2222"]]),
    collections: [{ id: 1, parentID: false, name: "C", key: "1/C" }],
    papers: [
      { id: 101, title: "A", collectionId: 1, itemTags: [], annotationTags: [{ tag: "Mortality" }], highlights: [{ text: "Deaths rose", comment: "", page: "7", tags: [{ tag: "Mortality" }] }] },
      { id: 102, title: "B", collectionId: 1, itemTags: [], annotationTags: [], highlights: [] },
    ],
  };
  const ownData = { columns: [{ id: "u2", name: "Size", type: "number" }], values: { "1/AAAA1111": { u2: "500" }, "1/BBBB2222": { u2: "90" } } };
  const definition = (cellContent) => S.buildDefinition({ collectionKey: "1/C", codebookId: "c1", columnLayout: null, sort: { key: "own:u2", direction: "asc" }, manualOrder: null, countItemTags: false, cellContent });
  const codebook = codebookData(GROUPS);
  const live = S.liveView({ codebook, monitorData: data, definition: definition("highlights"), snapshot: null, ownData });
  assert.deepEqual(plain(live.view.papers.map((p) => [p.title, p.own])), [["B", ["90"]], ["A", ["500"]]]);
  assert.deepEqual(plain(live.view.papers[1].cells.get("Mortality")), [passage("Deaths rose", "", "7")]);
  assert.deepEqual(plain(live.view.ownColumns.map((c) => c.name)), ["Size"]);
  // ✓ only, and the own column is gone: no cells, the default sort.
  const bare = S.liveView({ codebook, monitorData: data, definition: definition("presence"), snapshot: null, ownData: null });
  assert.equal(bare.view.papers[0].cells, undefined);
  assert.deepEqual(plain(bare.view.papers.map((p) => p.title)), ["B", "A"]);
});
