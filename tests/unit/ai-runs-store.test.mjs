// Feature 010b AC26 (ADR-0024 §1, ADR-0012): AI runs store (src/content/ai-runs-store.js)
// with a fake file system, like tests/unit/tables-store.test.mjs.
//
// The store takes its file functions as a parameter (`fs`), so Node can test it without
// Zotero or IOUtils. The fake keeps "files" as text in a Map and records every call, so the
// tests can check that nothing is written on load, that a damaged or newer file is never
// overwritten, and that the folder is created before the atomic write.
//
// Both scripts are classic browser scripts; they run in one node:vm sandbox in load order
// (model first: the store uses TabellifyAiRuns).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({});
for (const name of ["ai-runs-model.js", "ai-runs-store.js"]) {
  const file = join(contentDir, name);
  vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
}
const Store = sandbox.TabellifyAiRunsStore;
const Model = sandbox.TabellifyAiRuns;

const plain = (v) => JSON.parse(JSON.stringify(v));
const DIR = "/data/tabellify";
const FILE = "/data/tabellify/ai-runs.json";
const TABLES = "/data/tabellify/tables.json";
const NOW = "2026-12-01T10:02:00.000Z";

/**
 * A fake `fs`. readJSON rejects with a NotFoundError for a missing file (like IOUtils) and
 * throws SyntaxError on bad JSON; writeJSON imitates tmpPath + backupFile.
 * @param {Record<string, string>} [initial]
 * @param {{ failWrite?: boolean, failRead?: boolean, size?: number }} [opts]
 */
function fakeFs(initial = {}, opts = {}) {
  const files = new Map(Object.entries(initial));
  const calls = [];
  return {
    files,
    calls,
    writes: () => calls.filter((c) => c[0] === "writeJSON" || c[0] === "makeDirectory"),
    async stat(path) {
      calls.push(["stat", path]);
      if (opts.failRead) throw Object.assign(new Error(`permission denied: ${path}`), { name: "NotAllowedError" });
      if (!files.has(path)) throw Object.assign(new Error(`Could not stat ${path}`), { name: "NotFoundError" });
      return { size: opts.size ?? Buffer.byteLength(String(files.get(path))) };
    },
    async readJSON(path) {
      calls.push(["readJSON", path]);
      if (opts.failRead) throw Object.assign(new Error(`permission denied: ${path}`), { name: "NotAllowedError" });
      if (!files.has(path)) throw Object.assign(new Error(`Could not open ${path}`), { name: "NotFoundError" });
      return JSON.parse(files.get(path));
    },
    async writeJSON(path, value, options) {
      calls.push(["writeJSON", path, options]);
      if (opts.failWrite) throw Object.assign(new Error("disk full"), { name: "OperationError" });
      if (options?.backupFile && files.has(path)) files.set(options.backupFile, files.get(path));
      files.set(path, JSON.stringify(value));
      return 1;
    },
    async makeDirectory(path) {
      calls.push(["makeDirectory", path]);
    },
    join: (...parts) => parts.join("/"),
  };
}

/** A valid file (one run with one done paper), at `revision`. */
function sample(revision = 3) {
  return {
    schemaVersion: 1,
    revision,
    nextId: 3,
    hints: { "Heat index": "Any heat metric." },
    runs: [{
      id: "r1",
      createdAt: NOW,
      provider: "anthropic",
      model: "example-model-1",
      collectionKey: "1/ABCD2345",
      codebookId: "c1",
      tags: ["Heat index"],
      status: "complete",
      usage: { inputTokens: 10, outputTokens: 2 },
      papers: [{
        itemKey: "EFGH6789", attachmentKey: "PDFK2345", status: "done", suggestions: [{
          id: "s2", tag: "Heat index", quote: "Heat index was computed.", pageIndex: 3,
          checkState: "found", verified: true, decision: "pending", decidedAt: null, annotationKey: null,
        }],
      }],
    }],
  };
}

/** The data part a caller passes to saveData. */
const body = (d) => ({ nextId: d.nextId, hints: d.hints, runs: d.runs });

// ---------------------------------------------------------------------------------------
// load
// ---------------------------------------------------------------------------------------

test("AC26: missing file → empty data, existed false, nothing written", async () => {
  const fs = fakeFs({ [TABLES]: "{}" });
  const r = await Store.load(fs, DIR);
  assert.equal(r.status, "ok");
  assert.equal(r.existed, false);
  assert.equal(r.fromVersion, null);
  assert.equal(r.path, FILE);
  assert.deepEqual(plain(r.data), plain(Model.emptyData()));
  assert.deepEqual(fs.writes(), []);
  assert.deepEqual([...fs.files.keys()], [TABLES]);
});

test("AC26: valid file → a checked copy, existed true, nothing written", async () => {
  const fs = fakeFs({ [FILE]: JSON.stringify(sample()) });
  const r = await Store.load(fs, DIR);
  assert.equal(r.status, "ok");
  assert.equal(r.existed, true);
  assert.equal(r.fromVersion, 1);
  assert.deepEqual(plain(r.data), sample());
  assert.deepEqual(fs.writes(), []);
});

test("AC26: corrupt, invalid, newer or unreadable file → invalid / newer, nothing written", async () => {
  for (const [text, status] of [
    ["{ not json", "invalid"],
    [JSON.stringify({ hello: 1 }), "invalid"],
    [JSON.stringify({ ...sample(), apiKey: "sk-x" }), "invalid"],
    [JSON.stringify({ ...sample(), schemaVersion: 2 }), "newer"],
  ]) {
    const fs = fakeFs({ [FILE]: text });
    const r = await Store.load(fs, DIR);
    assert.equal(r.status, status, text);
    assert.equal(typeof r.reason, "string");
    assert.deepEqual(fs.writes(), []);
    assert.equal(fs.files.get(FILE), text);
  }
  const fs = fakeFs({}, { failRead: true });
  const r = await Store.load(fs, DIR);
  assert.equal(r.status, "invalid");
  assert.match(r.reason, /NotAllowedError/);
  // SEC-011: the reason names the error but never its message (with the path).
  assert.doesNotMatch(r.reason, /permission denied|\//);
  assert.deepEqual(fs.writes(), []);
});

test("AC26: an invalid file's reason names the field, never a quote or hint", async () => {
  const d = sample();
  d.runs[0].papers[0].suggestions[0].quote = "SECRET QUOTE ".repeat(100);
  const fs = fakeFs({ [FILE]: JSON.stringify(d) });
  const r = await Store.load(fs, DIR);
  assert.equal(r.status, "invalid");
  assert.doesNotMatch(r.reason, /SECRET/);
});

// ---------------------------------------------------------------------------------------
// saveData
// ---------------------------------------------------------------------------------------

test("AC26: first save creates the folder, then writes atomically with .tmp and .bak", async () => {
  const fs = fakeFs();
  const added = Model.addRun(Model.emptyData(), {
    provider: "openai", model: "example-model-2", collectionKey: "1/ABCD2345", codebookId: "c1", tags: ["A"],
  }, NOW);
  const r = await Store.saveData(fs, DIR, body(added.data), 0);
  assert.equal(r.status, "saved");
  assert.equal(r.data.revision, 1);
  assert.deepEqual(fs.writes().map((c) => c[0]), ["makeDirectory", "writeJSON"]);
  assert.equal(fs.writes()[0][1], DIR);
  assert.deepEqual(plain(fs.writes()[1][2]), { tmpPath: `${FILE}.tmp`, backupFile: `${FILE}.bak` });
  assert.deepEqual(JSON.parse(fs.files.get(FILE)), plain({ ...added.data, revision: 1 }));
});

test("AC26: a later save bumps the revision and keeps the previous file as .bak", async () => {
  const fs = fakeFs({ [FILE]: JSON.stringify(sample(3)) });
  const decided = Model.setDecision(Model.migrate(sample(3)), "s2", "rejected", NOW);
  const r = await Store.saveData(fs, DIR, body(decided.data), 3);
  assert.equal(r.status, "saved");
  assert.equal(r.data.revision, 4);
  assert.equal(JSON.parse(fs.files.get(FILE)).runs[0].papers[0].suggestions[0].decision, "rejected");
  assert.deepEqual(JSON.parse(fs.files.get(`${FILE}.bak`)), sample(3));
});

test("AC26: two tabs — revision on disk differs → conflict, nothing written", async () => {
  const fs = fakeFs({ [FILE]: JSON.stringify(sample(5)) });
  const r = await Store.saveData(fs, DIR, body(sample()), 4);
  assert.equal(r.status, "conflict");
  assert.match(r.reason, /revision on disk 5, loaded 4/);
  assert.deepEqual(fs.writes(), []);
  // A file appeared after we loaded "no file" (revision 0): also a conflict.
  const fs2 = fakeFs({ [FILE]: JSON.stringify(sample(1)) });
  assert.equal((await Store.saveData(fs2, DIR, body(sample()), 0)).status, "conflict");
  assert.deepEqual(fs2.writes(), []);
});

test("AC26: a damaged or newer file on disk is never overwritten (conflict, nothing written)", async () => {
  for (const text of ["{ not json", JSON.stringify({ hello: 1 }), JSON.stringify({ ...sample(3), schemaVersion: 2 })]) {
    const fs = fakeFs({ [FILE]: text });
    const r = await Store.saveData(fs, DIR, body(sample()), 3);
    assert.equal(r.status, "conflict", text);
    assert.deepEqual(fs.writes(), [], text);
    assert.equal(fs.files.get(FILE), text);
  }
  const fs = fakeFs({}, { failRead: true });
  assert.equal((await Store.saveData(fs, DIR, body(sample()), 0)).status, "conflict");
  assert.deepEqual(fs.writes(), []);
});

test("AC26: invalid data to save → error, nothing written (no key or paper text can be saved)", async () => {
  for (const bad of [
    { ...body(sample()), runs: "x" },
    { ...body(sample()), runs: [{ ...sample().runs[0], apiKey: "sk-secret" }] },
    { ...body(sample()), runs: [{ ...sample().runs[0], papers: [{ ...sample().runs[0].papers[0], text: "full text" }] }] },
    null,
  ]) {
    const fs = fakeFs();
    const r = await Store.saveData(fs, DIR, bad, 0);
    assert.equal(r.status, "error");
    assert.deepEqual(fs.writes(), []);
  }
});

test("AC26: data above the file size limit → error naming the limit, nothing written", async () => {
  // LIMITS is frozen: load a second copy of both scripts with a lower limit in the source.
  const small = vm.createContext({});
  for (const name of ["ai-runs-model.js", "ai-runs-store.js"]) {
    const file = join(contentDir, name);
    let code = readFileSync(file, "utf8");
    if (name === "ai-runs-model.js") code = code.replace("fileChars: 20000000,", "fileChars: 100,");
    vm.runInContext(code, small, { filename: file });
  }
  assert.equal(small.TabellifyAiRuns.LIMITS.fileChars, 100);
  const fs = fakeFs();
  const r = await small.TabellifyAiRunsStore.saveData(fs, DIR, body(sample()), 0);
  assert.equal(r.status, "error");
  assert.equal(r.limit, "limit-file");
  assert.deepEqual(fs.writes(), []);
});

test("AC26: a failed write → error; the file on disk is unchanged", async () => {
  const fs = fakeFs({ [FILE]: JSON.stringify(sample(2)) }, { failWrite: true });
  const r = await Store.saveData(fs, DIR, body(sample()), 2);
  assert.equal(r.status, "error");
  assert.equal(r.error.name, "OperationError");
  assert.deepEqual(JSON.parse(fs.files.get(FILE)), sample(2));
});

test("AC26: the store writes only ai-runs.json (+ .tmp/.bak) in its folder, never another file", async () => {
  const fs = fakeFs({ [TABLES]: '{"x":1}' });
  await Store.saveData(fs, DIR, body(sample()), 0);
  for (const [name, path, options] of fs.writes()) {
    if (name === "makeDirectory") assert.equal(path, DIR);
    else {
      assert.equal(path, FILE);
      assert.equal(options.tmpPath, `${FILE}.tmp`);
      assert.equal(options.backupFile, `${FILE}.bak`);
    }
  }
  assert.equal(fs.files.get(TABLES), '{"x":1}');
});

// SEC-014 (ADR-0012 amendment, ADR-0024 §2): an oversized file is refused before parsing.
test("AC26 / SEC-014: a file larger than MAX_FILE_BYTES is not parsed → invalid; a save is a conflict", async () => {
  assert.equal(Store.MAX_FILE_BYTES, 3 * Model.LIMITS.fileChars);
  assert.equal(Store.MAX_FILE_BYTES, 60000000);
  const text = JSON.stringify(sample());
  let fs = fakeFs({ [FILE]: text }, { size: Store.MAX_FILE_BYTES + 1 });
  const r = await Store.load(fs, DIR);
  assert.equal(r.status, "invalid");
  assert.match(r.reason, /FileTooLargeError/);
  assert.deepEqual(fs.calls.map((c) => c[0]), ["stat"], "readJSON is never called");
  fs = fakeFs({ [FILE]: text }, { size: Store.MAX_FILE_BYTES + 1 });
  assert.equal((await Store.saveData(fs, DIR, body(sample()), 3)).status, "conflict");
  assert.deepEqual(fs.writes(), []);
  assert.equal(fs.files.get(FILE), text);
});

test("AC26: a load → edit → save → load round trip keeps every decision and hint", async () => {
  const fs = fakeFs();
  let loaded = await Store.load(fs, DIR);
  let data = Model.addRun(loaded.data, {
    provider: "anthropic", model: "example-model-1", collectionKey: "1/ABCD2345", codebookId: "c1", tags: ["A", "B"],
  }, NOW).data;
  data = Model.savePaper(data, "r1", {
    itemKey: "EFGH6789", attachmentKey: "PDFK2345", status: "done",
    suggestions: [{ tag: "A", quote: "Quote.", pageIndex: 0, checkState: "found", verified: true }],
  }).data;
  data = Model.setDecision(data, "s2", "accepted", NOW).data;
  data = Model.setHint(data, "B", "A hint.").data;
  data = Model.finishRun(data, "r1", "complete").data;
  const saved = await Store.saveData(fs, DIR, body(data), loaded.data.revision);
  assert.equal(saved.status, "saved");
  loaded = await Store.load(fs, DIR);
  assert.equal(loaded.status, "ok");
  assert.deepEqual(plain(loaded.data), plain({ ...data, revision: 1 }));
});
