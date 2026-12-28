/* Tabellify — cell-content-model.js (Feature 006d: what a tag cell shows)
 *
 * A tag cell of the per-paper table shows ✓ when the paper has the tag. With "Cells show"
 * set to "Highlight text" or "Highlight text and comments" it shows the text of the
 * highlights that carry the tag instead (PRD §7 Q1), each with its page, so every cell can
 * be traced back to the paper (PRD §6).
 *
 * This file turns the highlights that workspace.js read into the passages of each cell, and
 * the passages into the text of one CSV cell. It never decides WHETHER a cell is filled:
 * that stays the counting rule in tag-monitor-model.js. So k/M, "Tags used" and sorting are
 * the same whatever the cells show. A filled cell without passages (the tag is only on the
 * paper itself, or on an image or ink annotation without a comment) keeps its ✓.
 *
 * PURE: no Zotero, page (DOM) or file globals, so tests/unit/cell-content-model.test.mjs
 * runs it in Node. Never changes its inputs. Uses TabellifyTagMonitor (loaded before it in
 * workspace.xhtml) for the rule "only manual tags count".
 *
 * Highlight text and comments are untrusted (a PDF, a synced group): they leave this file
 * as plain strings, and workspace.js puts them on the page with textContent only.
 */
"use strict";

var TabellifyCellContent = {
  /** Only ✓ (as before Feature 006d). */
  PRESENCE: "presence",
  /** The highlights' text. */
  HIGHLIGHTS: "highlights",
  /** The highlights' text and the comments on them (and on note annotations). */
  COMMENTS: "comments",

  /** Every mode (a saved table's definition holds one of them, ADR-0030). */
  MODES: ["presence", "highlights", "comments"],

  /** What the table shows until the user chooses (spec 006d, Q1). */
  DEFAULT_MODE: "presence",

  /**
   * Full name of the Zotero pref that remembers the choice (a string; missing = default).
   * Only a NAME here: workspace.js reads and writes it.
   */
  PREF: "extensions.tabellify.cellContent",

  /** Between two passages in one CSV cell: a line break inside the cell. */
  CSV_SEPARATOR: "\n",

  /**
   * A known mode, or the default for anything else (a pref can hold any value).
   * @param {unknown} value
   * @returns {"presence" | "highlights" | "comments"}
   */
  mode(value) {
    return value === this.PRESENCE || value === this.HIGHLIGHTS || value === this.COMMENTS ? value : this.DEFAULT_MODE;
  },

  /**
   * One line of clean text: line breaks and runs of spaces (common in text copied out of a
   * PDF) become one space. Other control characters, and the invisible characters that can
   * reverse or hide text on screen (bidirectional controls), are removed.
   * @param {unknown} value
   * @returns {string}
   */
  clean(value) {
    if (value === null || value === undefined) return "";
    return String(value)
      .replace(/\s+/gu, " ")
      .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/gu, "")
      .trim();
  },

  /**
   * The passages of every tag of one paper.
   * @param {Array<{ text?: string, comment?: string, page?: string,
   *   tags?: Array<{ tag?: string, type?: number }> }>} highlights
   *   The paper's tagged annotations in reading order
   * @param {string} mode
   * @returns {Map<string, Array<{ text: string, comment: string, page: string }>>}
   *   Tag name → its passages, in reading order. Empty for "presence". A tag without any
   *   passage has no entry. The same passage twice (same text, comment and page) counts once.
   */
  cells(highlights, mode) {
    const out = new Map();
    if (this.mode(mode) === this.PRESENCE) return out;
    const withComments = this.mode(mode) === this.COMMENTS;
    for (const h of highlights ?? []) {
      const passage = {
        text: this.clean(h?.text),
        comment: withComments ? this.clean(h?.comment) : "",
        page: this.clean(h?.page),
      };
      if (passage.text === "" && passage.comment === "") continue;
      // A Set: a highlight lists a tag once, but bad data must not repeat its text.
      for (const tag of new Set(TabellifyTagMonitor.manualTagNames(h?.tags))) {
        if (!out.has(tag)) out.set(tag, []);
        const list = out.get(tag);
        const same = (p) => p.text === passage.text && p.comment === passage.comment && p.page === passage.page;
        if (!list.some(same)) list.push(passage);
      }
    }
    return out;
  },

  /**
   * The papers of a table with their `cells` (see cells()), or `papers` as they are for ✓ only.
   * Shared by the page and a saved table's live view.
   * @template {{ id: number }} P
   * @param {P[]} papers
   * @param {Array<{ id: number, highlights?: object[] }>} source  What was read from the
   *   library. A paper in two collections has two entries with the same highlights: the first
   *   one is enough.
   * @param {string} mode
   */
  addCells(papers, source, mode) {
    if (this.mode(mode) === this.PRESENCE) return papers;
    const highlights = new Map();
    for (const p of source) if (!highlights.has(p.id)) highlights.set(p.id, p.highlights);
    return papers.map((p) => ({ ...p, cells: this.cells(highlights.get(p.id), mode) }));
  },

  /**
   * The page as shown after a passage: "p. 12", or "" without a page (EPUB, web snapshot).
   * @param {{ page?: string }} passage
   * @param {string} pageLabel  Fluent text, "p."
   */
  pageText(passage, pageLabel) {
    return passage?.page ? `${pageLabel} ${passage.page}`.trim() : "";
  },

  /**
   * The text of one CSV cell: each passage as `text (p. 12) [comment]`, one per line.
   * The caller (csv-model.js) adds the formula guard and the quotes.
   * @param {Array<{ text: string, comment: string, page: string }>} passages
   * @param {string} pageLabel
   * @returns {string}
   */
  csvText(passages, pageLabel) {
    return (passages ?? []).map((p) => {
      const page = this.pageText(p, pageLabel);
      return [p.text, page && `(${page})`, p.comment && `[${p.comment}]`].filter(Boolean).join(" ");
    }).join(this.CSV_SEPARATOR);
  },
};
