/* Tabellify — custom-columns-model.js (Feature 009: your own columns and their values)
 *
 * Some columns of a literature table are not passages in a paper: study design, sample size,
 * "include?". The user adds such a column, picks a type, and types a value per paper. This
 * file holds the rules: the shape of columns.json (ADR-0029), every edit, the check of a typed
 * value, and sorting. columns-store.js reads and writes the file; workspace.js draws.
 *
 * Shape: { schemaVersion, revision, nextId, columns: [{ id, name, type, choices? }],
 *          values: { "<libraryID>/<itemKey>": { "<column id>": "<text>" } } }
 * - A value belongs to a PAPER, so it is the same in every collection (ADR-0029 §1).
 * - Every value is stored as the text the user typed. The type decides the editor, the check
 *   and the sorting; changing the type never changes or drops a value (ADR-0029 §2).
 * - An empty value is not stored.
 *
 * PURE: no Zotero, page (DOM), file or clock globals; tests/unit/custom-columns-model.test.mjs
 * runs it in Node. Edits never change their input: they return { ok: true, data } with a new
 * object, or { ok: false, error } with a Fluent ID to show.
 *
 * Classic script (no import/export): workspace.xhtml loads it with <script>, after
 * tag-monitor-model.js (compareText). Its one global is TabellifyCustomColumns.
 */
"use strict";

var TabellifyCustomColumns = {
  SCHEMA_VERSION: 1,

  /** The types, in the order of the Type list. */
  TYPES: ["text", "number", "choice", "yesno"],

  /** ADR-0029 §5. `fileChars` counts the JSON text (UTF-16 units). */
  LIMITS: { columns: 50, name: 200, choices: 100, value: 2000, fileChars: 20000000 },

  ID_PATTERN: /^u[1-9][0-9]*$/,

  /** "<libraryID>/<itemKey>", as for collections elsewhere. */
  PAPER_KEY_PATTERN: /^[0-9]+\/[A-Za-z0-9]+$/,

  /** The sort key of an own column is this prefix plus its id ("own:u2"). */
  SORT_PREFIX: "own:",

  /** Fluent IDs of the refusals (tabellify.ftl). */
  ERR: {
    nameEmpty: "tabellify-own-error-name-empty",
    nameTaken: "tabellify-own-error-name-taken",
    choicesEmpty: "tabellify-own-error-choices-empty",
    tooManyColumns: "tabellify-own-error-limit-columns",
    tooManyChoices: "tabellify-own-error-limit-choices",
    notNumber: "tabellify-own-error-number",
    notChoice: "tabellify-own-error-choice",
    gone: "tabellify-own-error-gone",
  },

  /** No columns yet (also what a missing file means). */
  emptyData() {
    return { schemaVersion: this.SCHEMA_VERSION, revision: 0, nextId: 1, columns: [], values: {} };
  },

  /**
   * One line of clean text: line breaks, tabs and other control characters become spaces,
   * invisible direction characters go, repeated spaces become one.
   * @param {unknown} value
   * @param {number} max  Longest result, in characters
   */
  clean(value, max) {
    const text = String(value ?? "")
      .normalize("NFC")
      .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, " ")
      .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
      .replace(/ {2,}/g, " ")
      .trim();
    // Array.from splits by characters, so an emoji is never cut in half.
    return text.length <= max ? text : Array.from(text).slice(0, max).join("").slice(0, max).trim();
  },

  /**
   * The choices of a "choice" column from the text box: one per line, empty and repeated
   * lines left out.
   * @param {string} text
   * @returns {string[]}
   */
  parseChoices(text) {
    const lines = String(text ?? "").split(/\r\n|\r|\n/).map((line) => this.clean(line, this.LIMITS.name));
    return [...new Set(lines.filter((line) => line !== ""))];
  },

  /** True when `text` is a plain number: digits with a point for decimals ("1250", "0.5", "-3"). */
  isNumber(text) {
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) && Number.isFinite(Number(text));
  },

  /**
   * Does a stored value fit its column's type? One typed before the type or the choices
   * changed may not; it stays, and the table marks it.
   * @param {{ type: string, choices?: string[] }} column
   * @param {string} value
   */
  fits(column, value) {
    if (value === "") return true;
    if (column.type === "number") return this.isNumber(value);
    if (column.type === "yesno") return value === "yes" || value === "no";
    // A saved table's snapshot keeps a column's name and type but not its choices.
    if (column.type === "choice") return column.choices === undefined || column.choices.includes(value);
    return true;
  },

  /**
   * What a cell or an export shows for a stored value ("yes" → the Fluent text for Yes).
   * @param {{ type: string }} column
   * @param {string} value
   * @param {{ yes?: string, no?: string }} labels
   */
  display(column, value, labels) {
    if (column?.type === "yesno" && value === "yes") return labels?.yes ?? value;
    if (column?.type === "yesno" && value === "no") return labels?.no ?? value;
    return value ?? "";
  },

  /**
   * Strict check of a parsed columns.json. `newer: true` = made by a newer Tabellify.
   * @param {any} raw
   * @returns {{ ok: true } | { ok: false, newer?: boolean, reason: string }}
   */
  validate(raw) {
    const fail = (reason) => ({ ok: false, reason });
    const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    if (!isObject(raw)) return fail("not an object");
    if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) return fail("schemaVersion is not a positive integer");
    if (raw.schemaVersion > this.SCHEMA_VERSION) return { ok: false, newer: true, reason: `schemaVersion ${raw.schemaVersion} is newer` };
    if (!Number.isInteger(raw.revision) || raw.revision < 0) return fail("revision is not an integer from 0");
    if (!Number.isInteger(raw.nextId) || raw.nextId < 1) return fail("nextId is not a positive integer");
    if (!Array.isArray(raw.columns)) return fail("columns is not a list");
    if (raw.columns.length > this.LIMITS.columns) return fail("too many columns");
    const text = (v, max) => typeof v === "string" && v !== "" && v.length <= max;
    const ids = new Set();
    const names = new Set();
    for (const c of raw.columns) {
      if (!isObject(c)) return fail("a column is not an object");
      if (typeof c.id !== "string" || !this.ID_PATTERN.test(c.id)) return fail("a column id is not u<number>");
      if (Number(c.id.slice(1)) >= raw.nextId) return fail("a column id is not below nextId");
      if (ids.has(c.id)) return fail("a column id is repeated");
      ids.add(c.id);
      if (!text(c.name, this.LIMITS.name)) return fail("a column name is empty or too long");
      if (names.has(this.nameKey(c.name))) return fail("a column name is repeated");
      names.add(this.nameKey(c.name));
      if (!this.TYPES.includes(c.type)) return fail("a column type is unknown");
      if (c.type === "choice" || c.choices !== undefined) {
        if (!Array.isArray(c.choices) || c.choices.length > this.LIMITS.choices) return fail("choices is not a list within the limit");
        if (!c.choices.every((v) => text(v, this.LIMITS.name))) return fail("a choice is empty or too long");
        if (new Set(c.choices).size !== c.choices.length) return fail("a choice is repeated");
      }
    }
    if (!isObject(raw.values)) return fail("values is not an object");
    for (const [key, own] of Object.entries(raw.values)) {
      if (!this.PAPER_KEY_PATTERN.test(key)) return fail("a paper key is not <library>/<key>");
      if (!isObject(own)) return fail("a paper's values are not an object");
      for (const [id, value] of Object.entries(own)) {
        if (!ids.has(id)) return fail("a value belongs to no column");
        if (!text(value, this.LIMITS.value)) return fail("a value is empty or too long");
      }
    }
    return { ok: true };
  },

  /** A clean copy with only the known fields (`data` must have passed validate). */
  copy(data) {
    return {
      schemaVersion: this.SCHEMA_VERSION,
      revision: data.revision,
      nextId: data.nextId,
      columns: data.columns.map((c) => this.copyColumn(c)),
      values: Object.fromEntries(Object.entries(data.values).map(([key, own]) => [key, { ...own }])),
    };
  },

  copyColumn(c) {
    return { id: c.id, name: c.name, type: c.type, ...(c.choices ? { choices: [...c.choices] } : {}) };
  },

  /** Would the file be too large to save? */
  fitsFile(data) {
    return JSON.stringify(data).length <= this.LIMITS.fileChars;
  },

  /** Two names that differ only in case are the same column name. */
  nameKey(name) {
    return name.normalize("NFC").toLowerCase();
  },

  /** @returns {object | null} the column with this id */
  column(data, id) {
    return (data?.columns ?? []).find((c) => c.id === id) ?? null;
  },

  /**
   * Check the add / edit form. `id`: the column being edited, or null for a new one.
   * @returns {{ ok: true, fields: { name: string, type: string, choices?: string[] } } | { ok: false, error: string }}
   */
  checkFields(data, { name, type, choices }, id = null) {
    const cleanName = this.clean(name, this.LIMITS.name);
    if (cleanName === "") return { ok: false, error: this.ERR.nameEmpty };
    const key = this.nameKey(cleanName);
    if (data.columns.some((c) => c.id !== id && this.nameKey(c.name) === key)) return { ok: false, error: this.ERR.nameTaken };
    const cleanType = this.TYPES.includes(type) ? type : "text";
    if (cleanType !== "choice") return { ok: true, fields: { name: cleanName, type: cleanType } };
    const list = this.parseChoices(Array.isArray(choices) ? choices.join("\n") : choices);
    if (list.length === 0) return { ok: false, error: this.ERR.choicesEmpty };
    if (list.length > this.LIMITS.choices) return { ok: false, error: this.ERR.tooManyChoices };
    return { ok: true, fields: { name: cleanName, type: cleanType, choices: list } };
  },

  /** Add a column at the end. */
  addColumn(data, form) {
    if (data.columns.length >= this.LIMITS.columns) return { ok: false, error: this.ERR.tooManyColumns };
    const check = this.checkFields(data, form);
    if (!check.ok) return check;
    const next = this.copy(data);
    const id = `u${next.nextId}`;
    next.nextId += 1;
    next.columns.push({ id, ...check.fields });
    return { ok: true, data: next, id };
  },

  /** Change a column's name, type or choices. Its values stay as they are. */
  updateColumn(data, id, form) {
    if (!this.column(data, id)) return { ok: false, error: this.ERR.gone };
    const check = this.checkFields(data, form, id);
    if (!check.ok) return check;
    const next = this.copy(data);
    next.columns = next.columns.map((c) => (c.id === id ? { id, ...check.fields } : c));
    return { ok: true, data: next, id };
  },

  /** Move a column one place (`delta` -1 or 1); at the edge nothing changes. */
  moveColumn(data, id, delta) {
    const from = data.columns.findIndex((c) => c.id === id);
    if (from === -1) return { ok: false, error: this.ERR.gone };
    const next = this.copy(data);
    const to = Math.min(Math.max(from + delta, 0), next.columns.length - 1);
    next.columns.splice(to, 0, ...next.columns.splice(from, 1));
    return { ok: true, data: next, id };
  },

  /** Delete a column and all its values. */
  deleteColumn(data, id) {
    if (!this.column(data, id)) return { ok: false, error: this.ERR.gone };
    const next = this.copy(data);
    next.columns = next.columns.filter((c) => c.id !== id);
    for (const [key, own] of Object.entries(next.values)) {
      delete own[id];
      if (Object.keys(own).length === 0) delete next.values[key];
    }
    return { ok: true, data: next, id };
  },

  /** How many papers have a value in this column (named in the delete question). */
  valueCount(data, id) {
    return Object.values(data?.values ?? {}).filter((own) => Object.hasOwn(own, id)).length;
  },

  /**
   * Set one paper's value ("" removes it).
   * @param {object} data
   * @param {string} paperKey  "<libraryID>/<itemKey>"
   * @param {string} id
   * @param {string} typed
   * @returns {{ ok: true, data: object, changed: boolean } | { ok: false, error: string }}
   */
  setValue(data, paperKey, id, typed) {
    const column = this.column(data, id);
    if (!column || !this.PAPER_KEY_PATTERN.test(String(paperKey))) return { ok: false, error: this.ERR.gone };
    const value = this.clean(typed, this.LIMITS.value);
    const before = this.value(data, paperKey, id);
    if (value === before) return { ok: true, data, changed: false };
    if (!this.fits(column, value)) return { ok: false, error: column.type === "number" ? this.ERR.notNumber : this.ERR.notChoice };
    const next = this.copy(data);
    const own = next.values[paperKey] ?? {};
    if (value === "") delete own[id];
    else own[id] = value;
    if (Object.keys(own).length === 0) delete next.values[paperKey];
    else next.values[paperKey] = own;
    return { ok: true, data: next, changed: true };
  },

  /** One stored value, "" when there is none. */
  value(data, paperKey, id) {
    const own = Object.hasOwn(data?.values ?? {}, paperKey) ? data.values[paperKey] : null;
    return own && Object.hasOwn(own, id) ? own[id] : "";
  },

  /** A paper's values in column order: what a table row carries as `own`. */
  valuesFor(data, paperKey) {
    return (data?.columns ?? []).map((c) => this.value(data, paperKey, c.id));
  },

  /**
   * The papers of a table with their `own` values, or `papers` as they are without own columns.
   * Shared by the page and a saved table's live view.
   * @template {{ id: number }} P
   * @param {P[]} papers
   * @param {object | null} data
   * @param {(paper: P) => string} paperKeyOf  "<libraryID>/<itemKey>"
   */
  addValues(papers, data, paperKeyOf) {
    if ((data?.columns ?? []).length === 0) return papers;
    return papers.map((p) => ({ ...p, own: this.valuesFor(data, paperKeyOf(p)) }));
  },

  /** The sort key of a column, and back (null for any other key). */
  sortKey(id) {
    return this.SORT_PREFIX + id;
  },

  sortKeyColumn(key) {
    return typeof key === "string" && key.startsWith(this.SORT_PREFIX) ? key.slice(this.SORT_PREFIX.length) : null;
  },

  /**
   * Sort papers by one own column: numbers by value, choices in the order of the list, yes
   * before no, text by the alphabet. Values that do not fit come after those, and empty cells
   * come last in both directions. Equal papers sort by title. Never changes `papers`.
   * @param {Array<{ id: number, title: string, untitled: boolean, own: string[] }>} papers
   * @param {{ type: string, choices?: string[] }} column
   * @param {number} index  The column's place in `own`
   * @param {"asc" | "desc"} direction
   */
  sortPapers(papers, column, index, direction) {
    const sign = direction === "desc" ? -1 : 1;
    const rank = (v) => (v === "" ? 2 : this.fits(column, v) ? 0 : 1);
    const order = { yesno: (v) => (v === "yes" ? 0 : 1), choice: (v) => (column.choices ?? []).indexOf(v), number: (v) => Number(v) }[column.type];
    const compare = (a, b) => (order ? order(a) - order(b) : TabellifyTagMonitor.compareText(a, b));
    return [...papers].sort((p, q) => {
      const a = p.own?.[index] ?? "";
      const b = q.own?.[index] ?? "";
      const byRank = rank(a) - rank(b);
      if (byRank !== 0) return byRank;
      const primary = rank(a) === 0 ? sign * compare(a, b) : rank(a) === 1 ? sign * TabellifyTagMonitor.compareText(a, b) : 0;
      return primary || (p.untitled - q.untitled) || TabellifyTagMonitor.compareText(p.title, q.title) || (p.id - q.id);
    });
  },
};
