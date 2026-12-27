// Feature 009 AC7 (ADR-0029): the store of columns.json (src/content/columns-store.js) with a
// fake file system, like tests/unit/tables-store.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({});
for (const name of ["tag-monitor-model.js", "custom-columns-model.js", "columns-store.js"]) {
  vm.runInContext(readFileSync(join(contentDir, name), "utf8"), sandbox, { filename: name });
}
const Store = sandbox.TabellifyColumnsStore;
const M = sandbox.TabellifyCustomColumns;
const plain = (v) => JSON.parse(JSON.stringify(v));
const DIR = "/data/tabellify";
const FILE = `${DIR}/columns.json`;
const DATA = (name = "Design") => M.addColumn(M.emptyData(), { name, type: "text" }).data;
const text = (revision, name) => JSON.stringify({ ...DATA(name), revision });

function fakeFs(initial = {}, { failWrite = false, failRead = false, size = null } = {}) {
  const files = new Map(Object.entries(initial));
  const calls = [];
  const missing = () => Object.assign(new Error("missing"), { name: "NotFoundError" });
  return {
    files,
    calls,
    async stat(path) {
      if (failRead) throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      if (!files.has(path)) throw missing();
      return { size: size ?? files.get(path).length };
    },
    async readJSON(path) {
      calls.push(["readJSON", path]);
      return JSON.parse(files.get(path));
    },
    async writeJSON(path, value, options) {
      calls.push(["writeJSON", path, plain(options)]);
      if (failWrite) throw Object.assign(new Error("disk full"), { name: "OperationError" });
      if (files.has(path)) files.set(options.backupFile, files.get(path));
      files.set(path, JSON.stringify(value));
    },
    async makeDirectory(path) { calls.push(["makeDirectory", path]); },
    join: (...parts) => parts.join("/"),
  };
}
const writes = (fs) => fs.calls.filter((c) => c[0] !== "readJSON");

test("a missing file is empty data, and loading writes nothing", async () => {
  const fs = fakeFs();
  const result = await Store.load(fs, DIR);
  assert.deepEqual(plain(result), { status: "ok", data: plain(M.emptyData()), path: FILE, existed: false });
  assert.deepEqual(writes(fs), []);
});

test("save then load gives the data back; the old file is kept as .bak", async () => {
  const fs = fakeFs();
  const first = await Store.saveData(fs, DIR, DATA(), 0);
  assert.equal(first.status, "saved");
  assert.equal(first.data.revision, 1);
  assert.deepEqual(fs.calls.map((c) => c[0]), ["makeDirectory", "writeJSON"]);
  assert.deepEqual(fs.calls[1], ["writeJSON", FILE, { tmpPath: `${FILE}.tmp`, backupFile: `${FILE}.bak` }]);
  const second = await Store.saveData(fs, DIR, DATA("Renamed"), 1);
  assert.equal(second.data.revision, 2);
  assert.equal(JSON.parse(fs.files.get(`${FILE}.bak`)).columns[0].name, "Design");
  assert.deepEqual(plain((await Store.load(fs, DIR)).data), plain(second.data));
});

test("a damaged, newer, huge or unreadable file is never overwritten", async () => {
  for (const [name, content, options, status] of [
    ["damaged JSON", "{", {}, "invalid"],
    ["failed check", JSON.stringify({ schemaVersion: 1 }), {}, "invalid"],
    ["newer", JSON.stringify({ ...DATA(), schemaVersion: 2 }), {}, "newer"],
    ["huge", text(0), { size: Store.MAX_FILE_BYTES + 1 }, "invalid"],
    ["unreadable", text(0), { failRead: true }, "invalid"],
  ]) {
    const fs = fakeFs({ [FILE]: content }, options);
    assert.equal((await Store.load(fs, DIR)).status, status, name);
    assert.equal((await Store.saveData(fs, DIR, DATA(), 0)).status, "conflict", name);
    assert.deepEqual(writes(fs), [], name);
    assert.equal(fs.files.get(FILE), content, name);
  }
});

test("another tab saved first: conflict, nothing written", async () => {
  const fs = fakeFs({ [FILE]: text(4) });
  assert.equal((await Store.saveData(fs, DIR, DATA(), 3)).status, "conflict");
  assert.deepEqual(writes(fs), []);
});

test("invalid or too large data and a failing write are errors; the file is unchanged", async () => {
  const fs = fakeFs({ [FILE]: text(1) });
  const bad = await Store.saveData(fs, DIR, { ...DATA(), nextId: 1 }, 1);
  assert.equal(bad.status, "error");
  assert.deepEqual(writes(fs), []);
  const limit = M.LIMITS.fileChars;
  M.LIMITS.fileChars = 10;
  const large = await Store.saveData(fs, DIR, DATA(), 1);
  M.LIMITS.fileChars = limit;
  assert.equal(large.status, "error");
  assert.equal(large.tooLarge, true);
  const full = fakeFs({ [FILE]: text(1) }, { failWrite: true });
  assert.equal((await Store.saveData(full, DIR, DATA("New"), 1)).status, "error");
  assert.equal(full.files.get(FILE), text(1));
});

test("the read limit covers every file Tabellify can write", () => {
  assert.equal(Store.MAX_FILE_BYTES, 3 * M.LIMITS.fileChars);
});
