// AC6 [auto]: library-write guard (CLAUDE.md rule 8, ADR-0005).
//
// Fails if any file under src/ contains a call that could create, change, or delete Zotero
// library data (items, collections, attachments, annotations, tags, relations, DB rows), or
// write to disk (attachment files, the data directory) through IOUtils / Zotero.File.
//
// IMPORTANT: this is a HEURISTIC DENYLIST, NOT A PROOF.
// - It matches text patterns. It cannot see calls built dynamically (obj[name]()), calls
//   through aliases (const s = item.saveTx; s()), or writes hidden in code it doesn't know.
// - It may also flag harmless code (false positives), e.g. a non-Zotero object that happens
//   to have a `.save(` or `.removeItem(` method (such as `localStorage.removeItem`).
// - It scans raw file text INCLUDING comments, on purpose: a false positive in a comment is
//   cheap to fix, a missed write is not.
// Independent code review (AC6 "+ review") remains the second line of defence.
//
// Allowlist: a spec that authorizes a write adds a narrow entry here, citing the spec.
// Feature 001–003 authorize none. Feature 004 (docs/features/004-codebook.md, AC11;
// ADR-0012) authorizes exactly one: IOUtils writes in src/content/codebook-store.js, which
// saves Tabellify's own codebooks.json in <data dir>/tabellify/ (never the Zotero library).
// Feature 005c (docs/features/005c-table-layout.md, task T6; ADR-0014 §6, accepted with
// Q1 = C) authorizes exactly one more: IOUtils writes in src/content/layout-store.js, which
// saves Tabellify's own layout.json in the same folder (never the Zotero library).
// Feature 008 (docs/features/008-export-csv.md, AC17; ADR-0017 §3) authorizes a third: the
// one IOUtils.writeUTF8 call in src/content/csv-export.js, and Feature 008b (ADR-0028 §4) the
// one IOUtils.write call beside it, which write the CSV or Excel file to the path the user chose in the save dialog (outside Tabellify's folder, never the library).
// That file has extra rules (the "F008 AC17" test below) that keep the write narrow.
// Feature 007b (docs/features/007b-saved-tables.md, AC22; ADR-0018 §5) authorizes a fourth:
// IOUtils writes in src/content/tables-store.js, which saves Tabellify's own tables.json
// (the saved tables) in <data dir>/tabellify/ (never the Zotero library). Its extra rules
// are in the "F007b AC22" test below.
// Feature 009 (docs/features/009-custom-columns.md, AC9; ADR-0029 §7) authorizes a fifth:
// IOUtils writes in src/content/columns-store.js, which saves Tabellify's own columns.json
// (the user's own columns) in the same folder (never the Zotero library).
// Feature 010b (docs/features/010-ai-fill.md, AC26; ADR-0024 §1) authorizes a sixth:
// IOUtils writes in src/content/ai-runs-store.js, which saves Tabellify's own ai-runs.json
// (AI suggestions, decisions and hints) in <data dir>/tabellify/ (never the Zotero library).
// Its extra rules are in the "F010b AC26" test below.
// Feature 010a (docs/features/010-ai-fill.md, AC8; ADR-0022 §3) authorizes a seventh, of a
// different kind: Login Manager writes ("Services.logins write") in src/content/ai-key-store.js,
// which keeps the user's encrypted AI API key in the Zotero PROFILE's login store (never the
// library, never Tabellify's JSON files). Removing ALL logins is denied everywhere, that file
// included (the "F010a AC8" tests below).
//
// Pattern sources: Zotero's data-object API names (Zotero.DataObject save/erase family,
// Zotero.Item tag/field/collection/relation setters, Zotero.Collection item membership,
// Zotero.Items/Tags/Collections/Attachments/Annotations/Relations write helpers, Zotero.DB,
// Gecko IOUtils file writes, Zotero.File write helpers).
// Where a whole family is matched by prefix (e.g. `Zotero.Tags.remove…`), that is
// deliberate, so the guard does not depend on exact method names.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");

/** @type {Array<{ name: string, re: RegExp }>} */
export const DENYLIST = [
  // Save / delete any data object (item, collection, search, tag-bearing object…)
  { name: ".save(", re: /\.save\s*\(/ },
  { name: ".saveTx(", re: /\.saveTx\s*\(/ },
  { name: ".erase(", re: /\.erase\s*\(/ },
  { name: ".eraseTx(", re: /\.eraseTx\s*\(/ },
  { name: ".deleted = (trash flag)", re: /\.deleted\s*=(?!=)/ },
  // Direct database access: ANY Zotero.DB method call (query, valueQueryAsync,
  // executeTransaction, …). Many are reads, but every direct DB call needs review.
  { name: "Zotero.DB.*(", re: /\bZotero\.DB\.\w+\s*\(/ },
  // File system writes (attachment files, the data directory). Reads (IOUtils.read*,
  // Zotero.File.getContents*) are not matched. makeDirectory creates folders on disk, so it
  // counts as a write too (added in Feature 004).
  { name: "IOUtils write", re: /\bIOUtils\.(?:write|remove|move|copy|setPermissions|makeDirectory)\w*\s*\(/ },
  {
    name: "Zotero.File write",
    re: /\bZotero\.File\.(?:putContents|putContentsAsync|removeIfExists|createDirectoryIfMissing|copyToUnique|rename)\w*\s*\(/,
  },
  // Tags on an item
  { name: ".addTag(", re: /\.addTag\s*\(/ },
  { name: ".removeTag(", re: /\.removeTag\s*\(/ },
  { name: ".setTags(", re: /\.setTags\s*\(/ },
  { name: ".replaceTag(", re: /\.replaceTag\s*\(/ },
  // Item fields, creators, notes
  { name: ".setField(", re: /\.setField\s*\(/ },
  { name: ".setCreator(s)(", re: /\.setCreators?\s*\(/ },
  { name: ".setNote(", re: /\.setNote\s*\(/ },
  // Collection membership
  { name: ".addToCollection(", re: /\.addToCollection\s*\(/ },
  { name: ".removeFromCollection(", re: /\.removeFromCollection\s*\(/ },
  { name: ".setCollections(", re: /\.setCollections\s*\(/ },
  { name: ".addItem(s)( (collection)", re: /\.addItems?\s*\(/ },
  { name: ".removeItem(s)( (collection)", re: /\.removeItems?\s*\(/ },
  // Relations
  { name: ".addRelatedItem(", re: /\.addRelatedItem\s*\(/ },
  { name: ".removeRelatedItem(", re: /\.removeRelatedItem\s*\(/ },
  { name: ".addRelation(", re: /\.addRelation\s*\(/ },
  { name: ".removeRelation(", re: /\.removeRelation\s*\(/ },
  { name: ".setRelations(", re: /\.setRelations\s*\(/ },
  { name: "Zotero.Relations write", re: /Zotero\.Relations\.(?:erase|update|add|remove|delete|set|purge|copy)\w*\s*\(/ },
  // Library-wide helpers
  { name: "Zotero.Items write", re: /Zotero\.Items\.(?:erase|trash|merge|move|copy|delete|remove|add|set|empty)\w*\s*\(/ },
  { name: "Zotero.Tags write", re: /Zotero\.Tags\.(?:rename|remove|set|erase|purge|delete|add)\w*\s*\(/ },
  { name: "Zotero.Collections write", re: /Zotero\.Collections\.(?:erase|delete|remove|create|add|set|move)\w*\s*\(/ },
  { name: "Zotero.Attachments write", re: /Zotero\.Attachments\.(?:import|link|create|add|save|remove|delete|erase|rename|fix|convert|move|set|download)\w*\s*\(/ },
  { name: "Zotero.Annotations write", re: /Zotero\.Annotations\.(?:save|create|add|set|erase|delete|remove|split|merge)\w*\s*\(/ },
  { name: "Zotero.Searches write", re: /Zotero\.Searches\.(?:erase|delete|remove)\w*\s*\(/ },
  // F010a (ADR-0022): writes to the Firefox Login Manager (the profile's saved passwords),
  // matched on the method name alone (the key store calls them on an injected `logins`
  // object, not on `Services.logins`). Prefix match: addLogin, addLoginAsync, addLogins…
  { name: "Services.logins write", re: /\.(?:addLogin|modifyLogin|removeLogin|removeAllLogins)\w*\s*\(/ },
];

/**
 * Spec-authorized exceptions: { file: "relative/path", pattern: DENYLIST name, spec: "docs/features/…" }.
 * @type {Array<{ file: string, pattern: string, spec: string }>}
 */
const ALLOWLIST = [
  // F004: the codebook store writes codebooks.json (+ .tmp/.bak) and creates its folder.
  { file: "content/codebook-store.js", pattern: "IOUtils write", spec: "docs/features/004-codebook.md" },
  // F005c T6 / ADR-0014: the layout store writes layout.json (+ .tmp/.bak) in the same folder.
  { file: "content/layout-store.js", pattern: "IOUtils write", spec: "docs/decisions/0014-table-layout-storage.md" },
  // F008 / ADR-0017: the CSV writer writes the user-chosen export file (+ its .tabellify-tmp).
  { file: "content/csv-export.js", pattern: "IOUtils write", spec: "docs/features/008-export-csv.md" },
  // F007b / ADR-0018 §5: the saved tables store writes tables.json (+ .tmp/.bak) in the same folder.
  { file: "content/tables-store.js", pattern: "IOUtils write", spec: "docs/features/007b-saved-tables.md" },
  // F009 / ADR-0029 §7: the columns store writes columns.json (+ .tmp/.bak) in the same folder.
  { file: "content/columns-store.js", pattern: "IOUtils write", spec: "docs/decisions/0029-custom-columns-storage.md" },
  // F010b AC26 / ADR-0024 §1: the AI runs store writes ai-runs.json (+ .tmp/.bak) in the same folder.
  { file: "content/ai-runs-store.js", pattern: "IOUtils write", spec: "docs/features/010-ai-fill.md" },
  // F010a AC8 / ADR-0022 §3: the key store adds, changes and removes its own Login Manager entries.
  { file: "content/ai-key-store.js", pattern: "Services.logins write", spec: "docs/decisions/0022-ai-api-key-storage.md" },
];

/**
 * Find denylisted write calls in a piece of text.
 * @param {string} text
 * @returns {Array<{ line: number, pattern: string, text: string }>}
 */
export function findWrites(text) {
  const hits = [];
  text.split("\n").forEach((lineText, i) => {
    for (const { name, re } of DENYLIST) {
      if (re.test(lineText)) hits.push({ line: i + 1, pattern: name, text: lineText.trim() });
    }
  });
  return hits;
}

/** Every file under src/ (all types: .js, .xhtml, .ftl, …), as absolute paths. */
function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = join(dir, d.name);
    return d.isDirectory() ? listFiles(full) : d.isFile() ? [full] : [];
  });
}

test("AC6: src/ contains no Zotero library-write calls (heuristic denylist)", () => {
  const files = listFiles(srcDir);
  assert.ok(files.length > 0, "no files found under src/");
  const violations = [];
  for (const file of files) {
    const rel = relative(srcDir, file).split(sep).join("/");
    for (const hit of findWrites(readFileSync(file, "utf8"))) {
      const allowed = ALLOWLIST.some((a) => a.file === rel && a.pattern === hit.pattern);
      if (!allowed) violations.push(`src/${rel}:${hit.line} [${hit.pattern}] ${hit.text}`);
    }
  }
  assert.deepEqual(violations, [], `library-write calls found:\n${violations.join("\n")}`);
});

test("F004 AC11 / F005c T6 / F008 AC17 / F007b AC22 / F009 AC9 / F010b AC26 / F010a AC8: the allow-list has exactly the seven entries, each really needed", () => {
  assert.deepEqual(ALLOWLIST, [
    { file: "content/codebook-store.js", pattern: "IOUtils write", spec: "docs/features/004-codebook.md" },
    { file: "content/layout-store.js", pattern: "IOUtils write", spec: "docs/decisions/0014-table-layout-storage.md" },
    { file: "content/csv-export.js", pattern: "IOUtils write", spec: "docs/features/008-export-csv.md" },
    { file: "content/tables-store.js", pattern: "IOUtils write", spec: "docs/features/007b-saved-tables.md" },
    { file: "content/columns-store.js", pattern: "IOUtils write", spec: "docs/decisions/0029-custom-columns-storage.md" },
    { file: "content/ai-runs-store.js", pattern: "IOUtils write", spec: "docs/features/010-ai-fill.md" },
    { file: "content/ai-key-store.js", pattern: "Services.logins write", spec: "docs/decisions/0022-ai-api-key-storage.md" },
  ]);
  // A stale entry (file no longer writes) would silently allow a future write: fail instead.
  for (const a of ALLOWLIST) {
    const hits = findWrites(readFileSync(join(srcDir, a.file), "utf8")).filter((h) => h.pattern === a.pattern);
    assert.ok(hits.length > 0, `allow-list entry ${a.file} [${a.pattern}] matches nothing`);
  }
  // Only the authorized pattern is allowed there: no other write kind in the store.
  for (const file of ["content/codebook-store.js", "content/layout-store.js", "content/csv-export.js", "content/tables-store.js",
    "content/columns-store.js", "content/ai-runs-store.js"]) {
    const store = findWrites(readFileSync(join(srcDir, file), "utf8"));
    assert.deepEqual(store.filter((h) => h.pattern !== "IOUtils write"), [], file);
  }
  // The layout store writes only layout.json: its file name is fixed, and the only write
  // target is that path (with .tmp/.bak next to it).
  const layoutStore = readFileSync(join(srcDir, "content/layout-store.js"), "utf8");
  assert.match(layoutStore, /FILE_NAME:\s*"layout\.json"/);
  assert.match(layoutStore, /writeJSON\(path, clean, \{ tmpPath: path \+ "\.tmp", backupFile: path \+ "\.bak" \}\)/);
});

/**
 * Source text without comments (JS block comments and `//` comments that follow a space or
 * start a line), so teaching comments can name APIs. `chrome://…` inside a string is kept:
 * its `//` follows a colon, not a space.
 * @param {string} text
 */
function codeOnly(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** Every .js / .mjs / .xhtml file under src/ except `skip`, as [relative path, text]. */
function sourceFiles(skip) {
  return listFiles(srcDir)
    .map((f) => [relative(srcDir, f).split(sep).join("/"), f])
    .filter(([rel]) => /\.(?:m?js|xhtml)$/.test(rel) && rel !== skip)
    .map(([rel, f]) => [rel, readFileSync(f, "utf8")]);
}

test("F007b AC22 / ADR-0018 §5 / F011 AC19 (ADR-0027 §2): tables-store.js writes only tables.json and, once each, tables.v1.json and tables.v2.json (ADR-0030)", () => {
  const raw = readFileSync(join(srcDir, "content/tables-store.js"), "utf8");
  const code = codeOnly(raw);
  const count = (re) => (code.match(re) ?? []).length;
  assert.match(code, /FILE_NAME:\s*"tables\.json"/);
  assert.match(code, /V1_COPY_NAME:\s*"tables\.v1\.json"/);
  assert.match(code, /V2_COPY_NAME:\s*"tables\.v2\.json"/);
  // Exactly two writes (F011): the data, to the store's own path with .tmp and .bak next to
  // it, and the one-time copy of an older file (schema 1 or 2) with mode "create" (never overwrites; the
  // same pattern as codebook-store.js's codebooks.v1.json).
  assert.equal(count(/\bfs\.writeJSON\(/g), 2, "exactly two fs.writeJSON( calls");
  assert.match(code, /writeJSON\(path, clean, \{ tmpPath: path \+ "\.tmp", backupFile: path \+ "\.bak" \}\)/);
  assert.match(code, /const path = fs\.join\(dir, this\.FILE_NAME\);/);
  assert.match(code, /await fs\.writeJSON\(copyPath, onDiskOld, \{ mode: "create" \}\);/);
  assert.match(code, /const name = onDiskOld\.schemaVersion === 1 \? this\.V1_COPY_NAME : this\.V2_COPY_NAME;/);
  assert.match(code, /const copyPath = fs\.join\(dir, name\);/);
  // The copy is the older data read from tables.json itself, and only that.
  assert.match(code, /if \(onDisk\.schemaVersion < TabellifySavedTables\.SCHEMA_VERSION\) onDiskOld = onDisk;/);
  assert.equal(count(/\bonDiskOld = (?!null;)/g), 1, "onDiskOld is assigned once (besides its null start)");
  assert.equal(count(/\blet onDiskOld = null;/g), 1);
  // The only IOUtils members are the read, the write and the folder creation of
  // platformFs (as in layout-store.js), plus the read-only size check (SEC-014); never
  // remove, move or copy.
  assert.deepEqual([...code.matchAll(/\bIOUtils\s*\.\s*(\w+)/g)].map((m) => m[1]), ["readJSON", "stat", "writeJSON", "makeDirectory"]);
  assert.doesNotMatch(code, /\bIOUtils\.(?:remove|move|copy|setPermissions|write(?!JSON))\w*/);
  // The only mode option is the copy's "create" (no "append" or other tricks), and the data
  // directory is not read here.
  assert.deepEqual([...code.matchAll(/\bmode\s*:\s*("?\w+"?)/g)].map((m) => m[1]), ['"create"']);
  assert.doesNotMatch(code, /\bZotero\b/);
  assert.doesNotMatch(raw.replace(/\/\*[\s\S]*?\*\//g, ""), /DataDirectory/);
  // No other file in src/ mentions tables.json except the store (and comments).
  const offenders = sourceFiles("content/tables-store.js")
    .filter(([, text]) => /tables\.json/.test(codeOnly(text)))
    .map(([rel]) => rel);
  assert.deepEqual(offenders, []);
});

test("F009 AC9 / ADR-0029 §7: columns-store.js writes only columns.json, in one call", () => {
  const code = codeOnly(readFileSync(join(srcDir, "content/columns-store.js"), "utf8"));
  assert.match(code, /FILE_NAME:\s*"columns\.json"/);
  assert.equal((code.match(/\bfs\.writeJSON\(/g) ?? []).length, 1, "exactly one fs.writeJSON( call");
  assert.match(code, /const path = fs\.join\(dir, this\.FILE_NAME\);/);
  assert.match(code, /writeJSON\(path, clean, \{ tmpPath: path \+ "\.tmp", backupFile: path \+ "\.bak" \}\)/);
  assert.doesNotMatch(code, /\bmode\s*:/);
  const offenders = sourceFiles("content/columns-store.js")
    .filter(([, text]) => /columns\.json/.test(codeOnly(text)))
    .map(([rel]) => rel);
  assert.deepEqual(offenders, []);
});

test("F010b AC26 / ADR-0024 §1: ai-runs-store.js writes only ai-runs.json (+ .tmp/.bak), in one call", () => {
  const raw = readFileSync(join(srcDir, "content/ai-runs-store.js"), "utf8");
  const code = codeOnly(raw);
  const count = (re) => (code.match(re) ?? []).length;
  assert.match(code, /FILE_NAME:\s*"ai-runs\.json"/);
  // Exactly one write: the data, to the store's own path with .tmp and .bak next to it.
  assert.equal(count(/\bfs\.writeJSON\(/g), 1, "exactly one fs.writeJSON( call");
  assert.match(code, /await fs\.writeJSON\(path, clean, \{ tmpPath: path \+ "\.tmp", backupFile: path \+ "\.bak" \}\);/);
  assert.match(code, /const path = fs\.join\(dir, this\.FILE_NAME\);/);
  // The only IOUtils members are those of platformFs in the other stores: read, size check,
  // write and folder creation; never remove, move or copy, and no mode option.
  assert.deepEqual([...code.matchAll(/\bIOUtils\s*\.\s*(\w+)/g)].map((m) => m[1]), ["readJSON", "stat", "writeJSON", "makeDirectory"]);
  assert.doesNotMatch(code, /\bIOUtils\.(?:remove|move|copy|setPermissions|write(?!JSON))\w*/);
  assert.doesNotMatch(code, /\bmode\s*:/);
  // No Zotero (the folder comes from the caller), no network, no key store.
  assert.doesNotMatch(code, /\b(?:Zotero|Services|ChromeUtils|fetch)\b/);
  assert.doesNotMatch(raw.replace(/\/\*[\s\S]*?\*\//g, ""), /DataDirectory/);
  // No other file in src/ mentions ai-runs.json in code, except the store (and comments).
  const offenders = sourceFiles("content/ai-runs-store.js")
    .filter(([, text]) => /ai-runs\.json/.test(codeOnly(text)))
    .map(([rel]) => rel);
  assert.deepEqual(offenders, []);
});

/** Removing ALL saved logins (every website password in the profile): never allowed. */
const REMOVE_ALL_LOGINS = /removeAllLogins/;

test("F010a AC8 / ADR-0022 §3: no file in src/ mentions removeAllLogins, not even in a comment", () => {
  const offenders = listFiles(srcDir)
    .map((f) => [relative(srcDir, f).split(sep).join("/"), f])
    .filter(([rel]) => !/\.(?:png|svg|ico)$/i.test(rel))
    .filter(([, f]) => REMOVE_ALL_LOGINS.test(readFileSync(f, "utf8")))
    .map(([rel]) => rel);
  assert.deepEqual(offenders, []);
  // Self-test: the check catches the call in every spelling the guard would see.
  for (const code of ["Services.logins.removeAllLogins();", "logins.removeAllLogins()", "// removeAllLogins"]) {
    assert.match(code, REMOVE_ALL_LOGINS);
  }
});

test("F010a AC8 / ADR-0022 §1–§3: ai-key-store.js writes only its own entries, through injected objects", () => {
  const raw = readFileSync(join(srcDir, "content/ai-key-store.js"), "utf8");
  const code = codeOnly(raw);
  const count = (re) => (code.match(re) ?? []).length;
  // No other write kind in the key store (no library, file or DB writes).
  assert.deepEqual(findWrites(raw).filter((h) => h.pattern !== "Services.logins write"), []);
  // Exactly these Login Manager members, each called once, all on the injected `logins`.
  assert.deepEqual([...code.matchAll(/\blogins\s*\.\s*(\w+)/g)].map((m) => m[1]).sort(),
    ["addLoginAsync", "findLogins", "modifyLogin", "removeLogin"]);
  assert.equal(findWrites(code).length, 3, "one add, one modify, one remove call");
  // Every Login Manager read and write uses Tabellify's own origin and realm, and an entry is
  // built in one place, with Zotero's 7-argument order and the fixed username.
  assert.match(code, /logins\.findLogins\(M\.ORIGIN, null, M\.realm\(provider\)\)/);
  assert.equal(count(/new LoginInfo\(/g), 1);
  assert.match(code, /new LoginInfo\(M\.ORIGIN, null, M\.realm\(provider\), M\.USERNAME, cipher, "", ""\)/);
  assert.match(code, /ORIGIN: "chrome:\/\/tabellify",/);
  assert.match(code, /REALM_PREFIX: "Tabellify AI: ",/);
  assert.match(code, /USERNAME: "API Key",/);
  // The platform objects come in through create(); the file reaches for no privileged
  // global itself (RT-AI1 / RT-AI2 decide where they come from), and logs nothing.
  assert.doesNotMatch(code, /\b(?:Services|ChromeUtils|Components|Zotero|IOUtils|PathUtils|fetch|console)\b/);
  // OS key store: encrypt and decrypt only, decrypt with the default reauth (one argument).
  assert.deepEqual([...code.matchAll(/\bosKeyStore\s*\.\s*(\w+)\s*\(/g)].map((m) => m[1]).sort(), ["decrypt", "encrypt"]);
  assert.match(code, /await osKeyStore\.decrypt\(entries\[0\]\.password\)/);
  // No other file in src/ writes to the Login Manager (covered by the allow-list) or names
  // Tabellify's realm in code.
  const offenders = sourceFiles("content/ai-key-store.js")
    .filter(([, text]) => /Tabellify AI: /.test(codeOnly(text)))
    .map(([rel]) => rel);
  assert.deepEqual(offenders, []);
});

test("F008 AC17 / ADR-0017 §3: csv-export.js writes only the user-chosen path, in two narrow calls (F008b, ADR-0028 §4)", () => {
  const raw = readFileSync(join(srcDir, "content/csv-export.js"), "utf8");
  const code = codeOnly(raw);
  const count = (re) => (code.match(re) ?? []).length;
  // Exactly two write calls: IOUtils.writeUTF8 (CSV text) and IOUtils.write (Excel bytes), no
  // other IOUtils / PathUtils member.
  assert.deepEqual([...code.matchAll(/\bIOUtils\s*\.\s*(\w+)/g)].map((m) => m[1]), ["writeUTF8", "write"]);
  assert.equal(count(/\bIOUtils\b/g), 2, "no other use of IOUtils");
  assert.equal(count(/\bPathUtils\b/g), 0, "no PathUtils");
  // The write options are built in exactly one place, from the picked path only, and the
  // platform write passes exportText's arguments straight through.
  assert.equal(count(/\btmpPath\s*:/g), 1, "one place builds the write options");
  assert.match(code, /return \{ tmpPath: path \+ this\.TMP_SUFFIX \};/);
  assert.match(code, /TMP_SUFFIX: "\.tabellify-tmp",/);
  assert.match(code, /writeUTF8: \(path, text, options\) => IOUtils\.writeUTF8\(path, text, options\),/);
  assert.match(code, /await io\.writeUTF8\(path, text, this\.writeOptions\(path\)\)/);
  assert.equal(count(/\bio\.writeUTF8\(/g), 1, "exportText calls io.writeUTF8 once");
  assert.match(code, /write: \(path, bytes, options\) => IOUtils\.write\(path, bytes, options\),/);
  assert.match(code, /await io\.write\(path, bytes, this\.writeOptions\(path\)\)/);
  assert.equal(count(/\bio\.write\(/g), 1, "exportBytes calls io.write once");
  // The dialog offers only the two known file types.
  assert.match(code, /EXTENSIONS: \["csv", "xlsx"\],/);
  assert.match(code, /const type = this\.EXTENSIONS\.includes\(extension\) \? extension : this\.EXTENSIONS\[0\];/);
  // No mode option (the default "overwrite" is wanted; "append" is never allowed), no backup.
  assert.doesNotMatch(raw, /\bmode\s*:/);
  assert.doesNotMatch(raw, /backupFile|flush\s*:/);
  // No Zotero, Services or Zotero.File; the only ChromeUtils use is the filePicker.mjs import.
  assert.doesNotMatch(code, /\bZotero\b/);
  assert.doesNotMatch(code, /\bServices\b/);
  assert.deepEqual(
    [...code.matchAll(/\bChromeUtils\b.*$/gm)].map((m) => m[0]),
    ['ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");'],
  );
});

test("F008 AC17: no other file in src/ mentions filePicker.mjs, FilePicker or writeUTF8", () => {
  const offenders = sourceFiles("content/csv-export.js")
    .filter(([, text]) => /filePicker\.mjs|FilePicker|writeUTF8/.test(text))
    .map(([rel]) => rel);
  assert.deepEqual(offenders, []);
});

test("AC6: guard self-test — every denylist pattern catches a known write call", () => {
  // One positive fixture per pattern, so a broken regex can't silently pass the guard.
  const fixtures = {
    ".save(": "await item.save();",
    ".saveTx(": "await item.saveTx();",
    ".erase(": "await collection.erase();",
    ".eraseTx(": "await item.eraseTx();",
    ".deleted = (trash flag)": "item.deleted = true;",
    "Zotero.DB.*(": 'await Zotero.DB.queryAsync("DELETE FROM items");',
    "IOUtils write": 'await IOUtils.writeUTF8(path, "x");',
    "Zotero.File write": 'await Zotero.File.putContentsAsync(path, "x");',
    ".addTag(": 'item.addTag("Methods");',
    ".removeTag(": 'item.removeTag("Methods");',
    ".setTags(": "item.setTags([]);",
    ".replaceTag(": 'item.replaceTag("a", "b");',
    ".setField(": 'item.setField("title", "x");',
    ".setCreator(s)(": "item.setCreators([]);",
    ".setNote(": 'note.setNote("<p>x</p>");',
    ".addToCollection(": "item.addToCollection(key);",
    ".removeFromCollection(": "item.removeFromCollection(key);",
    ".setCollections(": "item.setCollections([]);",
    ".addItem(s)( (collection)": "await collection.addItems([1, 2]);",
    ".removeItem(s)( (collection)": "await collection.removeItem(1);",
    ".addRelatedItem(": "item.addRelatedItem(other);",
    ".removeRelatedItem(": "item.removeRelatedItem(other);",
    ".addRelation(": 'item.addRelation("dc:relation", uri);',
    ".removeRelation(": 'item.removeRelation("dc:relation", uri);',
    ".setRelations(": "item.setRelations({});",
    "Zotero.Relations write": "await Zotero.Relations.eraseByObject(item);",
    "Zotero.Items write": "await Zotero.Items.erase([1]); await Zotero.Items.trashTx([1]);",
    "Zotero.Tags write": 'await Zotero.Tags.rename(1, "a", "b");',
    "Zotero.Collections write": "await Zotero.Collections.erase(1);",
    "Zotero.Attachments write": "await Zotero.Attachments.importFromFile({ file });",
    "Zotero.Annotations write": "await Zotero.Annotations.saveFromJSON(att, json);",
    "Zotero.Searches write": "await Zotero.Searches.erase(1);",
    "Services.logins write": "await Services.logins.addLoginAsync(info);",
  };
  assert.deepEqual(
    Object.keys(fixtures).sort(),
    DENYLIST.map((d) => d.name).sort(),
    "every denylist pattern needs exactly one fixture",
  );
  for (const [name, code] of Object.entries(fixtures)) {
    const hits = findWrites(code).map((h) => h.pattern);
    assert.ok(hits.includes(name), `pattern "${name}" did not catch: ${code}`);
  }
  // The specific examples named in the task must each be caught.
  for (const code of [
    'Zotero.Tags.removeFromLibrary(1, [2]);',
    "Zotero.Items.trashTx([1]);",
    "Zotero.Items.erase([1]);",
    'Zotero.DB.query("UPDATE items SET x=1");',
    // Any direct DB call, including reads, is flagged for review.
    "await Zotero.DB.executeTransaction(async () => {});",
    'await Zotero.DB.valueQueryAsync("SELECT 1");',
    'await Zotero.DB.rowQueryAsync("SELECT 1");',
    'await Zotero.DB.columnQueryAsync("SELECT 1");',
    // File writes: every IOUtils / Zotero.File family member named in the denylist.
    "await IOUtils.write(path, bytes);",
    'await IOUtils.writeJSON(path, {});',
    "await IOUtils.remove(path);",
    "await IOUtils.move(a, b);",
    "await IOUtils.copy(a, b);",
    "await IOUtils.setPermissions(path, 0o644);",
    "await IOUtils.makeDirectory(dir);",
    'Zotero.File.putContents(file, "x");',
    "await Zotero.File.removeIfExists(path);",
    "await Zotero.File.createDirectoryIfMissing(path);",
    "await Zotero.File.copyToUnique(a, b);",
    'await Zotero.File.rename(path, "new.pdf");',
    // Login Manager writes (F010a), on Services.logins or on any other name for it.
    "Services.logins.addLogin(info);",
    "await logins.addLoginAsync(info);",
    "Services.logins.modifyLogin(old, info);",
    "logins.removeLogin(old);",
    "Services.logins.removeAllLogins();",
    "Services.logins.addLogins([a, b]);",
  ]) {
    assert.ok(findWrites(code).length > 0, `not caught: ${code}`);
  }
});

test("AC6: guard self-test — a source file containing a write call fails the scan", () => {
  const fixtureFile = [
    '"use strict";',
    "var Bad = {",
    "  async run(item) {",
    "    item.setField('title', 'x');",
    "    await item.saveTx();",
    "  },",
    "};",
  ].join("\n");
  const hits = findWrites(fixtureFile);
  assert.deepEqual(
    hits.map((h) => [h.line, h.pattern]),
    [[4, ".setField("], [5, ".saveTx("]],
  );
});

test("AC6: guard self-test — read-only and look-alike code is not flagged", () => {
  for (const code of [
    'Zotero.debug("Tabellify: saved nothing");',
    "if (item.deleted == true) {}",
    "if (item.deleted === true) {}",
    "const ids = await Zotero.Items.getAsync([1]);",
    'const tags = Zotero.Tags.getID("Methods");',
    'const title = item.getField("title");',
    "const tags = item.getTags();",
    "Zotero.MenuManager.registerMenu({});",
    "window.document.querySelector('link')?.remove();",
    // File reads and look-alike names are not writes.
    "const text = await IOUtils.readUTF8(path);",
    "const exists = await IOUtils.exists(path);",
    "const text = await Zotero.File.getContentsAsync(path);",
    "const db = Zotero.DBConnection;",
    "myIOUtils.writeLog(x);",
    // Login Manager reads are not writes.
    'const found = Services.logins.findLogins("chrome://tabellify", null, realm);',
    "const n = Services.logins.countLogins(origin, null, realm);",
  ]) {
    assert.deepEqual(findWrites(code), [], `false positive on: ${code}`);
  }
});
