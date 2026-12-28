/* Tabellify — csv-model.js (Feature 008: build the text of an "Export CSV" file)
 *
 * PURE LOGIC: no Zotero, no page (DOM), no files. It only turns the table that
 * workspace.js last drew (its blocks of tag columns and its papers, in the shown order)
 * into the text of a CSV file. tests/unit/csv-model.test.mjs runs it in Node.
 * Writing the text to disk is csv-export.js's job (ADR-0017 §3), not this file's.
 *
 * The CSV dialect (ADR-0017 §4, spec F008 "CSV dialect"):
 * - RFC 4180: cells separated by commas; a cell that contains a comma, a double quote, a
 *   carriage return (CR) or a line feed (LF) is wrapped in double quotes, and a double
 *   quote inside it is written twice (" becomes ""). Every row ends with CRLF ("\r\n"),
 *   the last row too.
 * - UTF-8 with a BOM: the text starts with the invisible character U+FEFF. When the text
 *   is saved as UTF-8 it becomes the three bytes EF BB BF, which tell Excel "this file is
 *   UTF-8" (without them, Excel shows "é" as "Ã©").
 * - Formula-injection guard: a spreadsheet treats a cell starting with = + - @ as a
 *   formula, so a paper title like =HYPERLINK(...) could run when the file is opened
 *   (OWASP "CSV Injection"). Every text cell that starts (after leading spaces) with one
 *   of those characters, a tab, CR, LF, or their full-width forms gets a ' in front and
 *   is quoted, so spreadsheets show it as plain text.
 *
 * What goes in the file (spec F008 Q1–Q5, Q12): Title, the tag columns in the on-screen
 * order, then k and M as two number columns. Two header rows when the screen shows two
 * (a group name above every column of that group, a blank cell above ungrouped tags,
 * Title, k and M), else only the tag-name row. "1" where the screen shows ✓, empty
 * elsewhere.
 *
 * Feature 011 (spec Q10): when the table shows the Subcollection column
 * (`view.subcollectionColumn === true`), one extra column "Subcollection" comes right after
 * Title (a blank cell above it when there are two header rows). Its cell lists the paper's
 * places joined with "; " (collection names are untrusted text, so the formula guard
 * applies). The table's group header rows ("Asthma · 3 papers") are never written: a
 * spreadsheet sorts and filters a column, and extra rows would break that. Without the
 * column the file is exactly what 0.2.0 writes.
 *
 * Feature 006d: while the table shows highlight text, a paper carries `cells` (tag name → its
 * passages, from TabellifyCellContent.cells), and a tag cell holds that text instead of "1":
 * `text (p. 12) [comment]`, one passage per line inside the cell. A ✓ without any text stays
 * "1". Papers without `cells` give exactly the file 0.3.0 writes. (Uses TabellifyCellContent,
 * loaded before this file, only for papers with `cells`.)
 *
 * Feature 009: the user's own columns (`view.ownColumns`, with each paper's values in `own`)
 * come after the tag columns and before k and M, with the header "Your columns" above them, as
 * on screen. (Uses TabellifyCustomColumns, loaded before this file, only when there are any.)
 *
 * Feature 010b (ADR-0024 §5, spec Q11, AC23): an opt-in option "Include accepted AI
 * suggestions" (off by default). When it is on, a tag cell that has NO real tag but has an
 * accepted AI suggestion is written as "AI" (never "1"), so a reader of the file can tell
 * the two apart. Real tags always win. k and M stay the real-tag counts: an AI cell never
 * changes them or the stats. With the option off or absent, the file is byte-identical to
 * what 0.3.0 writes.
 *
 * Classic script (no import/export): workspace.xhtml loads it with <script>, and its one
 * global, TabellifyCsv, is then visible to workspace.js. Never changes its inputs.
 */
"use strict";

var TabellifyCsv = {
  /** U+FEFF, the byte-order mark: the first character of every exported text. */
  BOM: "\uFEFF",

  /** Line end after every row (RFC 4180). */
  EOL: "\r\n",

  /**
   * The id of a block of ungrouped tags in the table (TabellifyTagMonitor.UNGROUPED_ID and
   * TabellifyTableLayout.UNGROUPED_ID). Repeated here because this file must also run
   * alone in the Node tests.
   */
  UNGROUPED_ID: "ungrouped",

  /** Between two places of one paper in the Subcollection cell (Feature 011). */
  PLACE_SEPARATOR: "; ",

  /** The text of a cell with an accepted AI suggestion but no real tag (Feature 010b). */
  AI_CELL: "AI",

  /** Longest suggested file name (characters, without the date and ".csv"). */
  MAX_FILE_BASE: 80,

  /**
   * A cell that a spreadsheet could run as a formula: after any leading spaces, its first
   * character is = + - @, a tab, CR or LF, or the full-width ＝ ＋ － ＠ (U+FF1D, U+FF0B,
   * U+FF0D, U+FF20). Source: OWASP "CSV Injection".
   */
  FORMULA_START: /^ *[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/,

  /** Characters that force a field into double quotes (RFC 4180). */
  NEEDS_QUOTES: /[",\r\n]/,

  /**
   * Any value as text: null and undefined become "" (never the words "null"/"undefined").
   * @param {unknown} value
   * @returns {string}
   */
  str(value) {
    return value === null || value === undefined ? "" : String(value);
  },

  /**
   * Put a ' in front of the whole text when a spreadsheet could read it as a formula.
   * Leading spaces are kept (after the ').
   * @param {string} text
   * @returns {string}
   */
  guardFormula(text) {
    const s = this.str(text);
    return this.FORMULA_START.test(s) ? `'${s}` : s;
  },

  /**
   * One CSV field: the formula guard first, then quotes when needed. A guarded field is
   * always quoted (OWASP: prefix with ', wrap in double quotes).
   * @param {string} text
   * @returns {string}
   */
  field(text) {
    const raw = this.str(text);
    const guarded = this.guardFormula(raw);
    if (guarded === raw && !this.NEEDS_QUOTES.test(raw)) return raw;
    // A double quote inside a quoted field is written twice (RFC 4180).
    return `"${guarded.replace(/"/g, '""')}"`;
  },

  /**
   * True for a block of tags without a group (ADR-0016 / ADR-0019): its header cell in the
   * file is blank. A real group named "Ungrouped" has a different id and keeps its name.
   * @param {{ id?: string, ungrouped?: boolean }} block
   */
  isUngrouped(block) {
    return block?.ungrouped === true || block?.id === this.UNGROUPED_ID;
  },

  /**
   * A number Tabellify computed itself (k or M) as digits, or "" when it is missing.
   * @param {unknown} n
   */
  number(n) {
    return typeof n === "number" && Number.isFinite(n) ? String(n) : "";
  },

  /**
   * The cell of a tag the paper has: "1", or (Feature 006d) the text of its highlights.
   * @param {{ cells?: Map<string, object[]> }} paper
   * @param {string} tag
   * @param {{ page?: string }} labels
   * @returns {string}
   */
  usedCell(paper, tag, labels) {
    const passages = paper?.cells?.get(tag) ?? [];
    return passages.length === 0 ? "1" : TabellifyCellContent.csvText(passages, this.str(labels?.page));
  },

  /**
   * The tag names with an accepted AI suggestion for one paper, or null when the option is
   * off or the paper has none (Feature 010b). Duck-typed (`.get`), not `instanceof Map`:
   * a Map made in another JavaScript "realm" (another window, or the Node test sandbox)
   * fails `instanceof Map` here, but still has `.get`.
   * @param {CsvOptions | undefined} options
   * @param {{ id?: unknown }} paper
   * @returns {Set<string> | null}
   */
  aiTagsFor(options, paper) {
    if (options?.includeAi !== true) return null;
    const cells = options.aiCells;
    if (!cells || typeof cells.get !== "function") return null;
    const tags = cells.get(paper?.id);
    if (!tags || typeof tags[Symbol.iterator] !== "function" || typeof tags === "string") return null;
    return new Set(Array.from(tags, (t) => this.str(t)));
  },

  /**
   * Options of an export. Every field is optional; `{}` or no options at all give exactly
   * the file Tabellify wrote before Feature 010b.
   * @typedef {object} CsvOptions
   * @property {boolean} [includeAi]  "Include accepted AI suggestions" (default false). Only
   *   the value `true` turns it on.
   * @property {Map<unknown, Iterable<string>>} [aiCells]  The accepted AI cells: key = a
   *   paper's `id` (the same `id` as in `view.papers[i].id`, i.e. the Zotero item ID the
   *   table rows carry), value = the tag names (a Set or an array) that paper has an
   *   accepted suggestion for. Tag names are compared exactly with the column's tag text
   *   (same as `present`), so the caller passes them in the codebook's form. Tags that are
   *   not a column, and ids that are not a row, are ignored.
   */

  /**
   * The rows of the file, cells still unescaped (toCsv quotes them).
   * @param {{ groups?: Array<{ id: string, name?: string, tags?: string[], ungrouped?: boolean, run?: number }>,
   *   papers?: Array<{ title?: string, untitled?: boolean, count?: number, total?: number,
   *     groups?: Array<{ present?: string[] }>, subcollections?: string[],
   *     cells?: Map<string, Array<{ text: string, comment: string, page: string }>> }>,
   *   counting?: boolean, subcollectionColumn?: boolean,
   *   ownColumns?: Array<{ name: string, type: string }> }} view  What the table shows now
   *   (workspace.js tableGroups / tableRows / tableCounting / the Subcollection column)
   * @param {{ title: string, untitled: string, k: string, m: string, subcollection?: string, page?: string,
   *   own?: string, yes?: string, no?: string }} labels  Fluent texts
   * @param {CsvOptions} [options]  Feature 010b: accepted AI cells (off by default)
   * @returns {string[][]}
   */
  rows(view, labels, options) {
    const groups = view?.groups ?? [];
    const papers = view?.papers ?? [];
    const counting = view?.counting === true;
    // Feature 011: the optional Subcollection column right after Title. `extra` is spread
    // into every row, so without the column every row is exactly as before.
    const places = view?.subcollectionColumn === true;
    const placeCell = (paper) => (Array.isArray(paper?.subcollections) ? paper.subcollections : [])
      .map((p) => this.str(p))
      .join(this.PLACE_SEPARATOR);
    // One entry per tag column, left to right, with the text above it.
    const columns = groups.flatMap((g) => (g.tags ?? []).map((tag) => ({
      tag: this.str(tag),
      above: this.isUngrouped(g) ? "" : this.str(g.name),
    })));
    const own = view?.ownColumns ?? []; // F009
    const tagRow = [
      this.str(labels?.title),
      ...(places ? [this.str(labels?.subcollection)] : []),
      ...columns.map((c) => c.tag),
      ...own.map((c) => this.str(c.name)),
      this.str(labels?.k),
      this.str(labels?.m),
    ];
    const out = [];
    if (this.headerRowCount(groups, own.length) === 2) {
      out.push(["", ...(places ? [""] : []), ...columns.map((c) => c.above), ...own.map(() => this.str(labels?.own)), "", ""]);
    }
    out.push(tagRow);
    for (const paper of papers) {
      const present = new Set((paper.groups ?? []).flatMap((g) => g.present ?? []));
      // F010b: null unless the option is on, so the cells below are then exactly as before.
      const ai = this.aiTagsFor(options, paper);
      // Real tags win: "1" or (F006d) their text; else an accepted AI suggestion: "AI"; else
      // empty.
      const cell = (tag) => (present.has(tag) ? this.usedCell(paper, tag, labels) : ai?.has(tag) ? this.AI_CELL : "");
      out.push([
        paper.untitled ? this.str(labels?.untitled) : this.str(paper.title),
        ...(places ? [placeCell(paper)] : []),
        ...columns.map((c) => cell(c.tag)),
        ...own.map((c, i) => this.str(TabellifyCustomColumns.display(c, paper.own?.[i] ?? "", labels))),
        counting ? this.number(paper.count) : "",
        counting ? this.number(paper.total) : "",
      ]);
    }
    return out;
  },

  /**
   * 2 when the screen shows two header rows (at least one real group has columns), else 1
   * (only ungrouped tags, or no tag columns at all): spec F008 Q3. F009: own columns always
   * have their header above them.
   * @param {Array<{ id: string, tags?: string[], ungrouped?: boolean }>} groups
   * @param {number} [own]  How many own columns the table shows
   * @returns {1 | 2}
   */
  headerRowCount(groups, own = 0) {
    return own > 0 || (groups ?? []).some((g) => !this.isUngrouped(g) && (g.tags ?? []).length > 0) ? 2 : 1;
  },

  /**
   * The CSV text: the BOM, then every row's fields joined by commas, each row ending CRLF.
   * @param {string[][]} rows
   * @returns {string}
   */
  toCsv(rows) {
    return this.BOM + rows.map((row) => row.map((cell) => this.field(cell)).join(",") + this.EOL).join("");
  },

  /**
   * The whole export: text plus counts for Debug Output (numbers only, never names).
   * `groups` counts the real groups with columns (ungrouped runs are not groups).
   * @param {Parameters<typeof TabellifyCsv.rows>[0]} view
   * @param {Parameters<typeof TabellifyCsv.rows>[1]} labels
   * @param {CsvOptions} [options]  Feature 010b: accepted AI cells. They change cell text
   *   only: k, M and `stats` count real tags only (ADR-0024 §5).
   * @returns {{ text: string, stats: { papers: number, tagColumns: number, groups: number, headerRows: number } }}
   */
  build(view, labels, options) {
    return { text: this.toCsv(this.rows(view, labels, options)), stats: this.stats(view) };
  },

  /**
   * Counts of an exported table (numbers only, never names).
   * @param {Parameters<typeof TabellifyCsv.rows>[0]} view
   */
  stats(view) {
    const groups = view?.groups ?? [];
    return {
      papers: (view?.papers ?? []).length,
      tagColumns: groups.reduce((sum, g) => sum + (g.tags ?? []).length, 0),
      groups: groups.filter((g) => !this.isUngrouped(g) && (g.tags ?? []).length > 0).length,
      headerRows: this.headerRowCount(groups, view?.ownColumns?.length),
      ...(view?.ownColumns?.length ? { ownColumns: view.ownColumns.length } : {}),
    };
  },

  /**
   * What each column of rows() is, and which group names cover several columns. Feature 008b
   * needs this for the Excel file (number cells, widths, merged cells); a CSV has neither.
   * @param {Parameters<typeof TabellifyCsv.rows>[0]} view
   * @returns {{ kinds: Array<"title" | "places" | "tag" | "own" | "number">,
   *   merges: Array<{ from: number, count: number }>, headerRows: 1 | 2 }}
   */
  shape(view) {
    const kinds = ["title", ...(view?.subcollectionColumn === true ? ["places"] : [])];
    const merges = [];
    for (const g of view?.groups ?? []) {
      const count = (g.tags ?? []).length;
      if (!this.isUngrouped(g) && count > 0) merges.push({ from: kinds.length, count });
      for (let i = 0; i < count; i++) kinds.push("tag");
    }
    const own = view?.ownColumns ?? [];
    if (own.length > 0) merges.push({ from: kinds.length, count: own.length });
    kinds.push(...own.map((c) => (c.type === "number" ? "number" : "own")), "number", "number");
    return { kinds, merges, headerRows: this.headerRowCount(view?.groups ?? [], own.length) };
  },

  /**
   * A name that is safe to suggest in the save dialog (spec F008 "Suggested file name").
   * Mirrors Zotero.File.getValidFileName's rules (docs/zotero-api-notes.md), plus Windows
   * and length rules. "" when nothing is left.
   * @param {string} name  Untrusted text (a collection name)
   * @returns {string}
   */
  safeFileBase(name) {
    let s = this.str(name).normalize("NFC");
    s = s.replace(/[\/\\?*:|"<>]/g, "");
    // Control characters (tab, CR, LF, …) and line/paragraph separators become spaces.
    s = s.replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, " ");
    // Zero-width and bidirectional controls are removed, so a name cannot hide or reverse
    // its real extension (a right-to-left override, U+202E, can make a name ending in
    // "vsc.exe" look like one ending in "exe.csv").
    s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "");
    s = s.replace(/ {2,}/g, " ");
    // No leading dots (a hidden file on macOS), no trailing dots or spaces (Windows).
    const tidy = (t) => t.trim().replace(/^[. ]+/, "").replace(/[. ]+$/, "");
    s = tidy(s);
    // Array.from splits by characters (code points), so a cut never breaks an emoji or
    // any other character made of two UTF-16 units (a "surrogate pair").
    const chars = Array.from(s);
    if (chars.length > this.MAX_FILE_BASE) s = tidy(chars.slice(0, this.MAX_FILE_BASE).join(""));
    return s;
  },

  /**
   * The suggested file name "<base> YYYY-MM-DD.csv" (spec F008 Q10; F008b: or ".xlsx"). `date` is the local
   * date from the caller, so this module needs no clock.
   * @param {string} baseName  e.g. the collection name (cleaned here)
   * @param {{ year: number, month: number, day: number }} date  month 1–12
   * @param {string} fallback  Used when baseName has nothing usable (Fluent text)
   * @param {"csv" | "xlsx"} [extension]
   * @returns {string}
   */
  fileName(baseName, date, fallback, extension = "csv") {
    const base = this.safeFileBase(baseName) || this.safeFileBase(fallback);
    const pad = (n, width) => String(Math.trunc(Number(n) || 0)).padStart(width, "0");
    const day = `${pad(date?.year, 4)}-${pad(date?.month, 2)}-${pad(date?.day, 2)}`;
    return base ? `${base} ${day}.${extension}` : `${day}.${extension}`;
  },
};
