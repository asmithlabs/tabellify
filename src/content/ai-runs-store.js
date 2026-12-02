/* Tabellify — ai-runs-store.js (Feature 010b, ADR-0024 §1: load and save the AI fill runs)
 *
 * Reads and writes <Zotero data directory>/tabellify/ai-runs.json: every AI fill run with its
 * suggestions and the user's decisions, plus the optional per-tag hints. Same rules as the
 * codebook, layout and saved tables files (ADR-0012, ADR-0018), in a separate file so a
 * damaged AI file can never block the codebook, the layout or the saved tables (and the
 * other way round).
 * Owner's dev profile: ~/Zotero tabellify-dev/tabellify/ai-runs.json
 *
 * WRITES TO DISK (one of the five files in src/ that do: codebook-store.js, layout-store.js,
 * csv-export.js, tables-store.js and this one). tests/static/write-guard.test.mjs allows
 * "IOUtils write" calls here (entry 5, ADR-0024 §1). It never touches the Zotero library or
 * zotero.sqlite; it writes only these files in Tabellify's own folder:
 *   ai-runs.json      the data
 *   ai-runs.json.tmp  short-lived: written first, then moved over ai-runs.json
 *   ai-runs.json.bak  the previous version (a one-step manual undo, e.g. after a delete)
 * Nothing is created until the first save (loading a missing file creates nothing), and a
 * file that cannot be read, fails the strict check, or was made by a newer Tabellify is
 * NEVER overwritten (ADR-0012 §3). Deleting a run is a normal save of the list without it:
 * there is no remove, move or copy call here.
 *
 * Never stored here (ADR-0024 §1): the API key, prompts, raw responses, or paper text beyond
 * the quotes. The model's strict check (TabellifyAiRuns.validate) refuses any other field,
 * and every save goes through it.
 *
 * The folder is passed in by the caller (workspace.js gets it from
 * TabellifyCodebookStore.dataDir()), so the internal Zotero data-directory property is
 * still read in exactly one place in src/.
 *
 * TESTABLE WITHOUT ZOTERO: load() and saveData() take the file functions as a parameter
 * `fs` = { readJSON, stat, writeJSON, makeDirectory, join } (same idea as tables-store.js).
 * In Zotero, platformFs() supplies Firefox's IOUtils / PathUtils;
 * tests/unit/ai-runs-store.test.mjs passes a fake that keeps "files" in a Map.
 *
 * async/await: IOUtils functions return Promises (the disk work happens in the background).
 * `await` waits for the result without freezing Zotero; a failed Promise makes `await` throw.
 *
 * Needs ai-runs-model.js loaded first (uses the global TabellifyAiRuns).
 */
"use strict";

var TabellifyAiRunsStore = {
  FILE_NAME: "ai-runs.json",

  /**
   * SEC-014: the largest ai-runs.json Tabellify reads, in bytes (ADR-0024 §2). A save is
   * refused above TabellifyAiRuns.LIMITS.fileChars (20,000,000 UTF-16 units of JSON); one
   * unit is at most 3 bytes in UTF-8, so every file Tabellify can write is at most
   * 60,000,000 bytes. (A literal, not computed, so this file does not depend on load order;
   * a unit test checks it equals 3 × fileChars.)
   */
  MAX_FILE_BYTES: 60000000,

  /**
   * The real file functions. IOUtils and PathUtils are Firefox globals available to
   * privileged (chrome) documents such as the workspace (docs/zotero-api-notes.md, F004 rows).
   * @returns {AiRunsFs}
   */
  platformFs() {
    return {
      readJSON: (path) => IOUtils.readJSON(path),
      // SEC-014: the file size, checked before readJSON parses the file. Read-only.
      stat: (path) => IOUtils.stat(path),
      // tmpPath + backupFile: an atomic write that keeps the previous version (ADR-0012 §2).
      writeJSON: (path, value, options) => IOUtils.writeJSON(path, value, options),
      // Creates the folder (and missing parents); succeeds if it already exists.
      makeDirectory: (path) => IOUtils.makeDirectory(path),
      join: (...parts) => PathUtils.join(...parts),
    };
  },

  /**
   * SEC-014: read and parse `path`, but refuse a file larger than MAX_FILE_BYTES BEFORE
   * parsing it. Parsing a huge (damaged or planted) file would freeze Zotero and use a lot of
   * memory; Tabellify never writes a file that big. `fs.stat` rejects with "NotFoundError"
   * when there is no file, exactly like `readJSON`, so callers handle both the same way.
   * Too large → throws an error named "FileTooLargeError" (only the name is ever logged).
   * @param {{ stat: (path: string) => Promise<{ size: number }>, readJSON: (path: string) => Promise<any> }} fs
   * @param {string} path
   */
  async readJSONCapped(fs, path) {
    const info = await fs.stat(path);
    if (!(typeof info?.size === "number" && info.size <= this.MAX_FILE_BYTES)) {
      throw Object.assign(new Error("file too large"), { name: "FileTooLargeError" });
    }
    return fs.readJSON(path);
  },

  /**
   * Read the AI runs file. Never writes.
   * - `{ status: "ok", data, path, existed, fromVersion }`: usable (checked and copied by
   *   the model). `existed: false` means there was no file: `data` is empty, `fromVersion`
   *   is null, and nothing was created.
   * - `{ status: "newer", path, reason }`: made by a newer Tabellify: never overwrite.
   * - `{ status: "invalid", path, reason }`: not JSON, unreadable, too large, or failed the
   *   strict check: never overwrite (`.bak` is the manual recovery).
   * @param {AiRunsFs} fs
   * @param {string} dir
   * @returns {Promise<object>}
   */
  async load(fs, dir) {
    const path = fs.join(dir, this.FILE_NAME);
    let raw;
    try {
      raw = await this.readJSONCapped(fs, path);
    } catch (e) {
      // IOUtils reports a missing file with an error named "NotFoundError".
      if (e?.name === "NotFoundError") {
        return { status: "ok", data: TabellifyAiRuns.emptyData(), path, existed: false, fromVersion: null };
      }
      return { status: "invalid", path, reason: `could not read: ${e?.name ?? "error"}` }; // SEC-011: name only
    }
    const check = TabellifyAiRuns.validate(raw);
    if (!check.ok) return { status: check.newer ? "newer" : "invalid", path, reason: check.reason };
    return { status: "ok", data: TabellifyAiRuns.migrate(raw), path, existed: true, fromVersion: raw.schemaVersion };
  },

  /**
   * Save `data` (the result of a model edit), unless the file changed since this workspace
   * loaded it.
   *
   * Steps: re-read the file and compare its `revision` with `loadedRevision` (another
   * Tabellify tab may have saved meanwhile, ADR-0012 §5); check the new data (strict check
   * and file size); create the folder; write atomically with a backup. The saved data gets
   * `revision = loadedRevision + 1`.
   * - `{ status: "saved", data, path }`: `data` is what was written (new revision).
   * - `{ status: "conflict", path, reason }`: nothing written; the caller should reload.
   *   Also used when the file on disk has become unreadable, too large or invalid, or was
   *   made by a newer Tabellify, so such a file is never overwritten.
   * - `{ status: "error", path, error, reason?, limit? }`: the data is invalid (`reason`:
   *   what validate() found wrong, naming the field) or too large, or the write failed; the
   *   file on disk is unchanged.
   * @param {AiRunsFs} fs
   * @param {string} dir
   * @param {{ nextId: number, hints: Record<string, string>, runs: object[] }} data
   * @param {number} loadedRevision  revision last loaded or saved (0 = no file)
   * @returns {Promise<object>}
   */
  async saveData(fs, dir, data, loadedRevision) {
    const path = fs.join(dir, this.FILE_NAME);

    // 1. Has someone else saved since we loaded? A missing file counts as revision 0.
    let diskRevision;
    try {
      const onDisk = await this.readJSONCapped(fs, path);
      const check = TabellifyAiRuns.validate(onDisk);
      if (!check.ok) return { status: "conflict", path, reason: `file on disk is not valid: ${check.reason}` };
      diskRevision = onDisk.revision;
    } catch (e) {
      if (e?.name !== "NotFoundError") {
        return { status: "conflict", path, reason: `could not re-read: ${e?.name ?? "error"}` }; // SEC-011: name only
      }
      diskRevision = 0;
    }
    if (diskRevision !== loadedRevision) {
      return { status: "conflict", path, reason: `revision on disk ${diskRevision}, loaded ${loadedRevision}` };
    }

    // 2. Never write something we could not read back, or a file above the size limit.
    const next = {
      schemaVersion: TabellifyAiRuns.SCHEMA_VERSION,
      revision: loadedRevision + 1,
      nextId: data?.nextId,
      hints: data?.hints,
      runs: data?.runs,
    };
    const check = TabellifyAiRuns.validate(next);
    // Fixed error messages (no value from the data): error texts can reach Debug Output.
    // The validate() reason (field names only) is returned beside the error.
    if (!check.ok) return { status: "error", path, reason: check.reason, error: new Error("refusing to save invalid data") };
    const clean = TabellifyAiRuns.migrate(next);
    const size = TabellifyAiRuns.checkFileSize(clean);
    if (!size.ok) return { status: "error", path, error: new Error("refusing to save: the file would be too large"), limit: size.error };

    // 3. Folder first (the write needs its parent to exist), then an atomic write: the data
    //    goes to the .tmp file and is then moved over ai-runs.json; the old file is kept as
    //    .bak.
    try {
      await fs.makeDirectory(dir);
      await fs.writeJSON(path, clean, { tmpPath: path + ".tmp", backupFile: path + ".bak" });
    } catch (e) {
      return { status: "error", path, error: e };
    }
    return { status: "saved", data: clean, path };
  },
};

// Frozen (shallow, plus the nested constant objects above): no other script can change these
// rules or constants at runtime, by mistake or on purpose. Methods still work, since they
// only read `this`. (RegExp constants are not frozen: a regular expression keeps its search
// position in `lastIndex`, which must stay writable.)
Object.freeze(TabellifyAiRunsStore);

/**
 * @typedef {{
 *   readJSON: (path: string) => Promise<any>,
 *   stat: (path: string) => Promise<{ size: number }>,
 *   writeJSON: (path: string, value: any, options: { tmpPath: string, backupFile: string }) => Promise<any>,
 *   makeDirectory: (path: string) => Promise<any>,
 *   join: (...parts: string[]) => string,
 * }} AiRunsFs
 */
