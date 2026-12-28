/* Tabellify — columns-store.js (Feature 009, ADR-0029: load and save your own columns)
 *
 * Reads and writes <Zotero data directory>/tabellify/columns.json: the user's own columns and
 * every value they typed. Same rules as the other files in that folder (ADR-0012); a separate
 * file, so a damaged one can never block the codebook, the layout or the saved tables.
 *
 * WRITES TO DISK (one of the five files in src/ that do). tests/static/write-guard.test.mjs
 * allows "IOUtils write" calls here (ADR-0029 §7). It never touches the Zotero library or
 * zotero.sqlite; it writes only these files in Tabellify's own folder:
 *   columns.json      the data
 *   columns.json.tmp  short-lived: written first, then moved over columns.json
 *   columns.json.bak  the previous version (a one-step manual undo)
 * Nothing is created until the first save, and a file that cannot be read, fails the strict
 * check, or was made by a newer Tabellify is NEVER overwritten.
 *
 * The folder is passed in by the caller (workspace.js gets it from
 * TabellifyCodebookStore.dataDir()).
 *
 * TESTABLE WITHOUT ZOTERO: load() and saveData() take the file functions as a parameter
 * `fs` = { readJSON, stat, writeJSON, makeDirectory, join } (same idea as tables-store.js).
 *
 * Needs custom-columns-model.js loaded first (uses the global TabellifyCustomColumns).
 */
"use strict";

var TabellifyColumnsStore = {
  FILE_NAME: "columns.json",

  /**
   * The largest columns.json Tabellify reads, in bytes: 3 × LIMITS.fileChars (one UTF-16 unit
   * is at most 3 bytes in UTF-8), so every file Tabellify can write is below it. A unit test
   * checks the number. Same idea as SEC-014 in tables-store.js.
   */
  MAX_FILE_BYTES: 60000000,

  /** The real file functions (IOUtils / PathUtils, docs/zotero-api-notes.md, F004 rows). */
  platformFs() {
    return {
      readJSON: (path) => IOUtils.readJSON(path),
      stat: (path) => IOUtils.stat(path),
      // tmpPath + backupFile: an atomic write that keeps the previous version (ADR-0012 §2).
      writeJSON: (path, value, options) => IOUtils.writeJSON(path, value, options),
      makeDirectory: (path) => IOUtils.makeDirectory(path),
      join: (...parts) => PathUtils.join(...parts),
    };
  },

  /** Read and parse `path`, but refuse a file above MAX_FILE_BYTES before parsing it. */
  async readJSONCapped(fs, path) {
    const info = await fs.stat(path);
    if (!(typeof info?.size === "number" && info.size <= this.MAX_FILE_BYTES)) {
      throw Object.assign(new Error("file too large"), { name: "FileTooLargeError" });
    }
    return fs.readJSON(path);
  },

  /**
   * Read the file. Never writes.
   * - `{ status: "ok", data, path, existed }`: usable; `existed: false` = no file yet.
   * - `{ status: "newer" | "invalid", path, reason }`: never overwrite it.
   * @param {ColumnsFs} fs
   * @param {string} dir
   */
  async load(fs, dir) {
    const path = fs.join(dir, this.FILE_NAME);
    let raw;
    try {
      raw = await this.readJSONCapped(fs, path);
    } catch (e) {
      if (e?.name === "NotFoundError") return { status: "ok", data: TabellifyCustomColumns.emptyData(), path, existed: false };
      return { status: "invalid", path, reason: `could not read: ${e?.name ?? "error"}` };
    }
    const check = TabellifyCustomColumns.validate(raw);
    if (!check.ok) return { status: check.newer ? "newer" : "invalid", path, reason: check.reason };
    return { status: "ok", data: TabellifyCustomColumns.copy(raw), path, existed: true };
  },

  /**
   * Save `data` (from a model edit), unless the file changed since it was loaded.
   * - `{ status: "saved", data, path }`: `data` is what was written (new revision).
   * - `{ status: "conflict", path, reason }`: nothing written; the caller reloads.
   * - `{ status: "error", path, error, tooLarge? }`: nothing written.
   * @param {ColumnsFs} fs
   * @param {string} dir
   * @param {object} data
   * @param {number} loadedRevision  revision last loaded or saved (0 = no file)
   */
  async saveData(fs, dir, data, loadedRevision) {
    const path = fs.join(dir, this.FILE_NAME);

    // 1. Has someone else saved since we loaded? A missing file counts as revision 0.
    let diskRevision = 0;
    try {
      const onDisk = await this.readJSONCapped(fs, path);
      const check = TabellifyCustomColumns.validate(onDisk);
      if (!check.ok) return { status: "conflict", path, reason: `file on disk is not valid: ${check.reason}` };
      diskRevision = onDisk.revision;
    } catch (e) {
      if (e?.name !== "NotFoundError") return { status: "conflict", path, reason: `could not re-read: ${e?.name ?? "error"}` };
    }
    if (diskRevision !== loadedRevision) {
      return { status: "conflict", path, reason: `revision on disk ${diskRevision}, loaded ${loadedRevision}` };
    }

    // 2. Never write something we could not read back.
    const next = { ...data, schemaVersion: TabellifyCustomColumns.SCHEMA_VERSION, revision: loadedRevision + 1 };
    const check = TabellifyCustomColumns.validate(next);
    if (!check.ok) return { status: "error", path, error: new Error(`refusing to save invalid data: ${check.reason}`) };
    const clean = TabellifyCustomColumns.copy(next);
    if (!TabellifyCustomColumns.fitsFile(clean)) {
      return { status: "error", path, error: new Error("refusing to save: the file would be too large"), tooLarge: true };
    }

    // 3. Folder first, then the atomic write (.tmp moved over the file; the old one kept as .bak).
    try {
      await fs.makeDirectory(dir);
      await fs.writeJSON(path, clean, { tmpPath: path + ".tmp", backupFile: path + ".bak" });
    } catch (e) {
      return { status: "error", path, error: e };
    }
    return { status: "saved", data: clean, path };
  },
};

/**
 * @typedef {{
 *   readJSON: (path: string) => Promise<any>,
 *   stat: (path: string) => Promise<{ size: number }>,
 *   writeJSON: (path: string, value: any, options: { tmpPath: string, backupFile: string }) => Promise<any>,
 *   makeDirectory: (path: string) => Promise<any>,
 *   join: (...parts: string[]) => string,
 * }} ColumnsFs
 */
