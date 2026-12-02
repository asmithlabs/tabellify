/* Tabellify — ai-runs-model.js (Feature 010b: AI fill runs, pure logic; ADR-0024 §1–§2)
 *
 * An AI RUN is one "AI fill" over a collection with one codebook: which provider and model
 * were used, which columns (codebook tag names) were asked for, and per paper the
 * SUGGESTIONS the model made (a column, a quote from the paper, a page) together with the
 * user's decision on each (pending, accepted, rejected). All runs, plus the optional per-tag
 * HINTS (spec Q12: a short text per tag name that is sent with the tag list), live in one
 * file, ai-runs.json, read and written by ai-runs-store.js. This file only holds the RULES:
 * checking a loaded file (validate), the size limits, and the edits (add a run, save one
 * paper, finish a run, set a decision, set a hint, delete a run) that return a NEW data
 * object for the store to save.
 *
 * WHAT IS STORED, AND WHAT IS NOT (ADR-0024 §1). Stored: the provider name, the model ID,
 * the collection key, the codebook id, the tag names, token counts, item and attachment
 * keys, and per suggestion its quote (at most 1,000 characters), page and decision. NEVER
 * stored: the API key, prompts, raw responses, or any paper text beyond those quotes. The
 * strict check below rejects any key it does not know, and every edit builds its objects
 * from named fields only, so an extra field passed in (for example the paper's full text)
 * is dropped, never written.
 *
 * PURE: no Zotero, page (DOM), file or clock globals, so tests/unit/ai-runs-model.test.mjs
 * can run it in Node. The caller passes the current time (`now`, an ISO string such as
 * "2026-12-01T10:02:00.000Z") into every edit that records a time.
 *
 * IMMUTABLE STYLE (as in the other models): no function changes its inputs. Every object
 * is rebuilt from literals or Object.fromEntries, and keys are checked with Object.hasOwn.
 * ai-runs.json can be edited by hand, so a key such as "__proto__" (for example a hint for a
 * tag of that name) must stay an ordinary key and never reach an object's prototype.
 * (JSON.parse makes "__proto__" an ordinary own key; Object.fromEntries keeps it one; a
 * plain `obj[key] = value` assignment would NOT, which is why this file never does that.)
 *
 * RETURN CODES, NOT TEXT. Refusals return `{ ok: false, error: <code>, limit? }`, where the
 * code is one of the ERR_* values below (plain identifiers, not Fluent IDs). The workspace
 * maps them to its own Fluent strings. `validate` reasons are English for Debug Output and
 * name the FIELD, never its value, so no quote, hint or key reaches the log (SEC-011).
 *
 * Why src/content/ and not src/modules/: only src/content/ has a chrome:// URL the
 * workspace document can load a script from (see the top of workspace.js).
 */
"use strict";

/**
 * One global object (a property of the window, or of the Node test's sandbox, because it is
 * declared with `var`). ai-runs-store.js uses it, so it must be loaded first.
 */
var TabellifyAiRuns = {
  /** Version of the ai-runs.json format this code reads and writes (ADR-0024 §1). */
  SCHEMA_VERSION: 1,

  /**
   * Size limits (ADR-0024 §2). Lengths are counted in UTF-16 units, as `maxlength` does.
   * `tags` (columns per run) is not in ADR-0024 §2: it is the codebook's own tag limit
   * (TabellifyCodebook.LIMITS.tags, ADR-0012 amendment), so every codebook can be run.
   */
  LIMITS: Object.freeze({
    runs: 50,
    papers: 100,
    suggestions: 200,
    quote: 1000,
    quoteMinWordChars: 3,
    hint: 500,
    hints: 300,
    tags: 10000,
    fileChars: 20000000,
  }),

  /** Refusal codes (plain identifiers; the workspace turns them into Fluent strings). */
  ERR_LIMIT_RUNS: "limit-runs",
  ERR_LIMIT_PAPERS: "limit-papers",
  ERR_LIMIT_SUGGESTIONS: "limit-suggestions",
  ERR_LIMIT_QUOTE: "limit-quote",
  ERR_LIMIT_HINT: "limit-hint",
  ERR_LIMIT_HINTS: "limit-hints",
  ERR_LIMIT_TAGS: "limit-tags",
  ERR_LIMIT_FILE: "limit-file",
  ERR_UNKNOWN_RUN: "unknown-run",
  ERR_UNKNOWN_SUGGESTION: "unknown-suggestion",
  ERR_UNKNOWN_TAG: "unknown-tag",
  ERR_PAPER_EXISTS: "paper-exists",
  ERR_NOT_VERIFIED: "not-verified",
  ERR_NOT_PENDING: "not-pending",
  ERR_NOT_DECIDED: "not-decided",
  ERR_LINKED: "linked",
  ERR_BAD_TIME: "bad-time",
  ERR_INVALID: "invalid",

  // The patterns below are GETTERS that return a new RegExp on every read: a regular
  // expression literal inside a function makes a fresh object each time it runs. So no other
  // script can change the pattern this file uses (RegExp.prototype.compile() changes a
  // RegExp in place, and freezing does not stop it: compile() replaces the pattern before it
  // fails on the frozen lastIndex). `this.KEY_PATTERN.test(x)` reads as before.

  /** Run IDs: "r" and a positive whole number without leading zeros ("r1", "r12"). */
  get RUN_ID_PATTERN() {
    return /^r[1-9][0-9]*$/;
  },

  /** Suggestion IDs: "s" and a positive whole number ("s7"). Shares nextId with runs. */
  get SUGGESTION_ID_PATTERN() {
    return /^s[1-9][0-9]*$/;
  },

  /** Collection keys: "<libraryID>/<collection key>", the shape layout.json uses. */
  get COLLECTION_KEY_PATTERN() {
    return /^[0-9]+\/[A-Za-z0-9]+$/;
  },

  /** Item, attachment and annotation keys (Zotero's keys have 8 characters). */
  get KEY_PATTERN() {
    return /^[A-Za-z0-9]{1,32}$/;
  },

  /** Model IDs, exactly the rule for a typed "Other model ID…" (ADR-0026 §1). */
  get MODEL_PATTERN() {
    return /^[A-Za-z0-9._:-]{1,100}$/;
  },

  /**
   * Characters a stored quote may not contain: control characters other than tab, line feed
   * and carriage return, the bidi embeddings, overrides and isolates (they can make the text
   * on screen read differently from the text stored), and lone surrogates (half of a UTF-16
   * pair, not a character). The same rule as TabellifyAiSuggestions.FORBIDDEN_CHARS_RE, so a
   * hand-edited ai-runs.json cannot bring back a quote check() would refuse
   * (tests/unit/ai-pipeline.test.mjs checks both agree).
   */
  get FORBIDDEN_CHARS_RE() {
    return /[\u202A-\u202E\u2066-\u2069]|(?![\t\n\r])\p{Cc}|\p{Cs}/u;
  },

  /** A letter or digit: what LIMITS.quoteMinWordChars counts. */
  get WORD_CHAR_RE() {
    return /[\p{L}\p{N}]/gu;
  },

  /** The providers of ADR-0021 §1. */
  PROVIDERS: Object.freeze(["anthropic", "openai"]),

  /** Run status (ADR-0024 §1). */
  RUN_STATUSES: Object.freeze(["complete", "partial", "cancelled", "failed"]),

  /** Paper status, and the reasons each status allows (ADR-0024 §1). "done" has none. */
  SKIP_REASONS: Object.freeze(["no-pdf", "no-text", "too-many-pages", "too-large"]),
  // "bad-request": the provider refused the request (HTTP 400/404 …, e.g. an unknown model),
  // or the network client refused to send it (spec Q22/Q23); the run stops at that paper.
  ERROR_REASONS: Object.freeze(["auth", "rate-limit", "spend-limit", "network", "bad-output", "cancelled", "bad-request"]),

  /**
   * The optional `detail` of an error paper (ADR-0024 Amendment 2): EXACTLY the `detail`
   * values TabellifyAiProvider.nextStep() gives with its next-paper and stop-run decisions
   * (tests/unit/ai-pipeline.test.mjs checks every detail nextStep() can produce is here, and
   * nothing else). A fixed list of codes, so a hand-edited ai-runs.json cannot put free text
   * in this field.
   */
  ERROR_DETAILS: Object.freeze([
    "cancelled",
    "auth",
    "spend-limit",
    "bad-request",
    "not-sent",
    "not-sent:bad-url",
    "not-sent:invalid-request",
    "retry-after-too-long",
    "retries-exhausted",
    "overloaded",
    "server",
    "network",
    "timeout",
    "cut-off",
    "refused",
    "too-large",
    "bad-output",
  ]),

  /** Decisions on a suggestion (ADR-0024 §1). */
  DECISIONS: Object.freeze(["pending", "accepted", "rejected"]),

  /**
   * What the quote search said about a suggestion (`checkState`, ADR-0024 §1 amendment): the
   * same list as TabellifyAiSuggestions.CHECK_STATES (tests/unit/ai-pipeline.test.mjs checks
   * they agree). The review queue shows "p. N (not checked)" for "found-page-unchecked".
   * A suggestion is verified exactly when its checkState starts with "found".
   */
  CHECK_STATES: Object.freeze(["found", "found-page-unchecked", "not-found", "too-short", "not-checked"]),

  /**
   * The shape Date.prototype.toISOString() writes: "2026-12-01T10:02:00.000Z" (UTC).
   * Checked as well as Date.parse, because Date.parse alone also reads loose text.
   */
  get ISO_DATE_PATTERN() {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
  },

  // ---------------------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------------------

  /** A plain object (not null, not an array). */
  isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  },

  /** An integer counter >= min and below Number.MAX_SAFE_INTEGER (SEC-015). */
  isCounter(value, min) {
    return Number.isInteger(value) && value >= min && value < Number.MAX_SAFE_INTEGER;
  },

  /** True when `obj` has no own keys other than `allowed` (strict shape check). */
  onlyKeys(obj, allowed) {
    return Object.keys(obj).every((k) => allowed.includes(k));
  },

  /** An ISO date string that Date.parse reads as a real time. */
  isDate(value) {
    return typeof value === "string" && this.ISO_DATE_PATTERN.test(value) && Number.isFinite(Date.parse(value));
  },

  /** A non-empty text. */
  isText(value) {
    return typeof value === "string" && value !== "";
  },

  /** How many letters and digits a quote has after Unicode NFKC. */
  wordCharCount(text) {
    return text.normalize("NFKC").match(this.WORD_CHAR_RE)?.length ?? 0;
  },

  /** The number of an ID such as "r12" or "s7". */
  idNumber(id) {
    return Number(id.slice(1));
  },

  // ---------------------------------------------------------------------------------------
  // The file: empty data, validation, migration, size (ADR-0012 §3, ADR-0024 §1–§2)
  // ---------------------------------------------------------------------------------------

  /** The data used when there is no file yet. Nothing is written for it. */
  emptyData() {
    return { schemaVersion: this.SCHEMA_VERSION, revision: 0, nextId: 1, hints: {}, runs: [] };
  },

  /**
   * Strict check of an ai-runs.json value. One bad run, paper or suggestion makes the whole
   * file invalid (saving the rest would delete it from disk, as ADR-0018 §3).
   * - `{ ok: true }`
   * - `{ ok: false, newer: true, reason }`: made by a newer Tabellify; never overwrite.
   * - `{ ok: false, reason }`: not a valid file; never overwrite.
   * @param {unknown} data
   * @returns {{ ok: boolean, newer?: boolean, reason?: string }}
   */
  validate(data) {
    const fail = (reason) => ({ ok: false, reason });
    if (!this.isObject(data)) return fail("top level is not an object");
    if (!Number.isInteger(data.schemaVersion) || data.schemaVersion < 1) return fail("schemaVersion is not a positive integer");
    if (data.schemaVersion > this.SCHEMA_VERSION) {
      return { ok: false, newer: true, reason: `schemaVersion ${data.schemaVersion} is newer than ${this.SCHEMA_VERSION}` };
    }
    if (!this.onlyKeys(data, ["schemaVersion", "revision", "nextId", "hints", "runs"])) return fail("unknown top-level key");
    // SEC-015: both counters stay below Number.MAX_SAFE_INTEGER so `+ 1` is always exact.
    if (!this.isCounter(data.revision, 0)) return fail("revision is not a non-negative integer below MAX_SAFE_INTEGER");
    if (!this.isCounter(data.nextId, 1)) return fail("nextId is not a positive integer below MAX_SAFE_INTEGER");
    const hints = this.hintsProblem(data.hints);
    if (hints) return fail(`hints ${hints}`);
    if (!Array.isArray(data.runs)) return fail("runs is not an array");
    if (data.runs.length > this.LIMITS.runs) return fail(`more than ${this.LIMITS.runs} runs`);
    const runIds = new Set();
    const suggestionIds = new Set();
    for (let i = 0; i < data.runs.length; i++) {
      const reason = this.runProblem(data.runs[i], data.nextId, suggestionIds);
      if (reason) return fail(`runs[${i}]: ${reason}`);
      if (runIds.has(data.runs[i].id)) return fail(`runs[${i}]: duplicate id`);
      runIds.add(data.runs[i].id);
    }
    return { ok: true };
  },

  /** What is wrong with the hints object, or "". */
  hintsProblem(hints) {
    if (!this.isObject(hints)) return "is not an object";
    const keys = Object.keys(hints);
    if (keys.length > this.LIMITS.hints) return `has more than ${this.LIMITS.hints} entries`;
    for (const tag of keys) {
      if (tag === "" || tag.trim() !== tag) return "has an empty or untrimmed tag name";
      const text = hints[tag];
      if (typeof text !== "string" || text === "" || text.length > this.LIMITS.hint) {
        return `has a hint that is not a text of 1-${this.LIMITS.hint} characters`;
      }
    }
    return "";
  },

  /**
   * What is wrong with one run, or "" when it is valid. Suggestion IDs are added to
   * `suggestionIds` (unique over the whole file).
   * @param {unknown} r
   * @param {number} nextId
   * @param {Set<string>} suggestionIds
   * @returns {string}
   */
  runProblem(r, nextId, suggestionIds) {
    if (!this.isObject(r)) return "not an object";
    const keys = ["id", "createdAt", "provider", "model", "collectionKey", "codebookId", "tags", "status", "usage", "papers"];
    if (!this.onlyKeys(r, keys)) return "unknown key";
    if (typeof r.id !== "string" || !this.RUN_ID_PATTERN.test(r.id)) return "id is not r<number>";
    if (this.idNumber(r.id) >= nextId) return "id is not below nextId";
    if (!this.isDate(r.createdAt)) return "createdAt is not a date";
    if (!this.PROVIDERS.includes(r.provider)) return "provider is not known";
    if (typeof r.model !== "string" || !this.MODEL_PATTERN.test(r.model)) return "model is not a model ID";
    if (typeof r.collectionKey !== "string" || !this.COLLECTION_KEY_PATTERN.test(r.collectionKey)) return "collectionKey is not <library>/<key>";
    if (!this.isText(r.codebookId)) return "codebookId is not a non-empty text";
    const tags = this.tagsProblem(r.tags);
    if (tags) return `tags ${tags}`;
    if (!this.RUN_STATUSES.includes(r.status)) return "status is not known";
    if (!this.isObject(r.usage) || !this.onlyKeys(r.usage, ["inputTokens", "outputTokens"])) return "usage is not an object";
    if (!this.isCounter(r.usage.inputTokens, 0)) return "usage.inputTokens is not a non-negative integer";
    if (!this.isCounter(r.usage.outputTokens, 0)) return "usage.outputTokens is not a non-negative integer";
    if (!Array.isArray(r.papers)) return "papers is not an array";
    if (r.papers.length > this.LIMITS.papers) return `more than ${this.LIMITS.papers} papers`;
    const tagSet = new Set(r.tags);
    const itemKeys = new Set();
    for (let i = 0; i < r.papers.length; i++) {
      const reason = this.paperProblem(r.papers[i], tagSet, nextId, suggestionIds);
      if (reason) return `papers[${i}]: ${reason}`;
      if (itemKeys.has(r.papers[i].itemKey)) return `papers[${i}]: duplicate itemKey`;
      itemKeys.add(r.papers[i].itemKey);
    }
    return "";
  },

  /** What is wrong with a run's tag list, or "". */
  tagsProblem(tags) {
    if (!Array.isArray(tags)) return "is not an array";
    if (tags.length > this.LIMITS.tags) return `has more than ${this.LIMITS.tags} names`;
    if (!tags.every((t) => this.isText(t))) return "has an empty or non-text name";
    if (new Set(tags).size !== tags.length) return "repeats a name";
    return "";
  },

  /**
   * What is wrong with one paper of a run, or "".
   * @param {unknown} p
   * @param {Set<string>} tagSet  the run's tag names
   * @param {number} nextId
   * @param {Set<string>} suggestionIds
   * @returns {string}
   */
  paperProblem(p, tagSet, nextId, suggestionIds) {
    if (!this.isObject(p)) return "not an object";
    if (p.status === "done") {
      if (!this.onlyKeys(p, ["itemKey", "attachmentKey", "status", "suggestions"])) return "unknown key";
    } else if (p.status === "skipped") {
      if (!this.onlyKeys(p, ["itemKey", "attachmentKey", "status", "reason", "suggestions"])) return "unknown key";
      if (!this.SKIP_REASONS.includes(p.reason)) return `reason is not known for ${p.status}`;
    } else if (p.status === "error") {
      // `detail` is optional (ADR-0024 Amendment 2), and only one of ERROR_DETAILS.
      if (!this.onlyKeys(p, ["itemKey", "attachmentKey", "status", "reason", "detail", "suggestions"])) return "unknown key";
      if (!this.ERROR_REASONS.includes(p.reason)) return `reason is not known for ${p.status}`;
      if (Object.hasOwn(p, "detail") && !this.ERROR_DETAILS.includes(p.detail)) return "detail is not known";
    } else {
      return "status is not known";
    }
    if (typeof p.itemKey !== "string" || !this.KEY_PATTERN.test(p.itemKey)) return "itemKey is not a key";
    if (p.attachmentKey !== null && (typeof p.attachmentKey !== "string" || !this.KEY_PATTERN.test(p.attachmentKey))) {
      return "attachmentKey is not null or a key";
    }
    if (!Array.isArray(p.suggestions)) return "suggestions is not an array";
    // Skipped and failed papers store nothing (ADR-0024 §3.1).
    if (p.status !== "done" && p.suggestions.length > 0) return "suggestions is not empty for a paper that is not done";
    if (p.suggestions.length > this.LIMITS.suggestions) return `more than ${this.LIMITS.suggestions} suggestions`;
    for (let i = 0; i < p.suggestions.length; i++) {
      const reason = this.suggestionProblem(p.suggestions[i], tagSet, nextId);
      if (reason) return `suggestions[${i}]: ${reason}`;
      if (suggestionIds.has(p.suggestions[i].id)) return `suggestions[${i}]: duplicate id`;
      suggestionIds.add(p.suggestions[i].id);
    }
    return "";
  },

  /**
   * What is wrong with one suggestion, or "".
   * @param {unknown} s
   * @param {Set<string>} tagSet
   * @param {number} nextId
   * @returns {string}
   */
  suggestionProblem(s, tagSet, nextId) {
    if (!this.isObject(s)) return "not an object";
    const keys = ["id", "tag", "quote", "pageIndex", "checkState", "verified", "decision", "decidedAt", "annotationKey"];
    if (!this.onlyKeys(s, keys)) return "unknown key";
    if (typeof s.id !== "string" || !this.SUGGESTION_ID_PATTERN.test(s.id)) return "id is not s<number>";
    if (this.idNumber(s.id) >= nextId) return "id is not below nextId";
    if (typeof s.tag !== "string" || !tagSet.has(s.tag)) return "tag is not one of the run's tags";
    if (typeof s.quote !== "string" || s.quote === "" || s.quote.length > this.LIMITS.quote) {
      return `quote is not a text of 1-${this.LIMITS.quote} characters`;
    }
    if (this.FORBIDDEN_CHARS_RE.test(s.quote)) return "quote has a control, bidi or lone surrogate character";
    // 0-based page; null when no page is known (ADR-0024 §3.4: the model's page was ignored
    // and the quote was not found).
    if (s.pageIndex !== null && !this.isCounter(s.pageIndex, 0)) return "pageIndex is not null or a non-negative integer";
    if (!this.CHECK_STATES.includes(s.checkState)) return "checkState is not known";
    if (typeof s.verified !== "boolean") return "verified is not true or false";
    if (s.verified !== s.checkState.startsWith("found")) return "verified does not match checkState";
    // Only a "too-short" suggestion may have fewer than quoteMinWordChars letters or digits:
    // every other one was looked for, which check() does only from that many. Counted after
    // NFKC, as check() counts its normalised quote (a ligature "ﬁ" is two letters there).
    if (s.checkState !== "too-short" && this.wordCharCount(s.quote) < this.LIMITS.quoteMinWordChars) {
      return `quote has fewer than ${this.LIMITS.quoteMinWordChars} letters or digits`;
    }
    if (!this.DECISIONS.includes(s.decision)) return "decision is not known";
    // Unverified suggestions cannot be accepted (ADR-0024 §3).
    if (s.decision === "accepted" && !s.verified) return "an unverified suggestion is accepted";
    if (s.decision === "pending" ? s.decidedAt !== null : !this.isDate(s.decidedAt)) {
      return "decidedAt is not null for pending, or a date otherwise";
    }
    if (s.annotationKey !== null && (typeof s.annotationKey !== "string" || !this.KEY_PATTERN.test(s.annotationKey))) {
      return "annotationKey is not null or a key";
    }
    return "";
  },

  /**
   * Bring VALID data (validate first) up to SCHEMA_VERSION as a clean, separate copy. There
   * is only version 1 so far, so this is a deep copy built from the known fields.
   * @param {any} data
   * @returns {AiRunsData}
   */
  migrate(data) {
    if (data.schemaVersion !== this.SCHEMA_VERSION) {
      // A fixed message (no value from the file): error texts can reach Debug Output.
      throw new Error("no migration from this schemaVersion");
    }
    return {
      schemaVersion: this.SCHEMA_VERSION,
      revision: data.revision,
      nextId: data.nextId,
      hints: this.copyHints(data.hints),
      runs: data.runs.map((r) => this.copyRun(r)),
    };
  },

  /** A clean copy of the hints (Object.fromEntries keeps "__proto__" an ordinary key). */
  copyHints(hints) {
    return Object.fromEntries(Object.keys(hints).map((tag) => [tag, hints[tag]]));
  },

  /** A clean copy of one (valid) run. */
  copyRun(r) {
    return {
      id: r.id,
      createdAt: r.createdAt,
      provider: r.provider,
      model: r.model,
      collectionKey: r.collectionKey,
      codebookId: r.codebookId,
      tags: [...r.tags],
      status: r.status,
      usage: { inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens },
      papers: r.papers.map((p) => this.copyPaper(p)),
    };
  },

  /**
   * A clean copy of one (valid) paper. `reason` is present only when the paper has one, and
   * `detail` only when an error paper has one.
   */
  copyPaper(p) {
    return {
      itemKey: p.itemKey,
      attachmentKey: p.attachmentKey,
      status: p.status,
      ...(p.status === "done" ? {} : { reason: p.reason }),
      ...(p.status === "error" && Object.hasOwn(p, "detail") ? { detail: p.detail } : {}),
      suggestions: p.suggestions.map((s) => this.copySuggestion(s)),
    };
  },

  /** A clean copy of one (valid) suggestion. */
  copySuggestion(s) {
    return {
      id: s.id,
      tag: s.tag,
      quote: s.quote,
      pageIndex: s.pageIndex,
      checkState: s.checkState,
      verified: s.verified,
      decision: s.decision,
      decidedAt: s.decidedAt,
      annotationKey: s.annotationKey,
    };
  },

  /**
   * Is the whole file within the size limit (ADR-0024 §2: 20,000,000 characters of JSON)?
   * @param {object} data
   * @param {number} [limit]
   * @returns {{ ok: true } | { ok: false, error: string, limit: string }}
   */
  checkFileSize(data, limit = this.LIMITS.fileChars) {
    return JSON.stringify(data).length <= limit ? { ok: true } : { ok: false, error: this.ERR_LIMIT_FILE, limit: "fileChars" };
  },

  // ---------------------------------------------------------------------------------------
  // Edits: each returns { ok: true, data, ... } with NEW data, or { ok: false, error, limit? }
  // ---------------------------------------------------------------------------------------

  /** A refusal naming the limit that was hit. */
  limitError(name) {
    const codes = {
      runs: this.ERR_LIMIT_RUNS,
      papers: this.ERR_LIMIT_PAPERS,
      suggestions: this.ERR_LIMIT_SUGGESTIONS,
      quote: this.ERR_LIMIT_QUOTE,
      hint: this.ERR_LIMIT_HINT,
      hints: this.ERR_LIMIT_HINTS,
      tags: this.ERR_LIMIT_TAGS,
    };
    return { ok: false, error: codes[name], limit: name };
  },

  /**
   * Final step of every edit: the result must pass the strict check (so the store can always
   * read back what it writes) and the file size limit.
   * @returns {{ ok: true, data: AiRunsData } | { ok: false, error: string, limit?: string }}
   */
  finish(next) {
    if (!this.validate(next).ok) return { ok: false, error: this.ERR_INVALID };
    const size = this.checkFileSize(next);
    if (!size.ok) return size;
    return { ok: true, data: next };
  },

  /** `data` with these runs (and optionally another nextId / hints), as a new object. */
  withRuns(data, runs, nextId = data.nextId, hints = data.hints) {
    return {
      schemaVersion: this.SCHEMA_VERSION,
      revision: data.revision,
      nextId,
      hints: this.copyHints(hints),
      runs,
    };
  },

  /** Index of the run with this id, or -1. */
  runIndex(data, runId) {
    return data.runs.findIndex((r) => r.id === runId);
  },

  /** The run with this id (a copy), or null. */
  findRun(data, runId) {
    const at = this.runIndex(data, runId);
    return at < 0 ? null : this.copyRun(data.runs[at]);
  },

  /**
   * Start a new run (before the first paper is sent). It starts with no papers, no usage
   * and status "partial": ADR-0024 §1 has no "running" status, and a run that stops without
   * finishRun (Zotero closed or crashed) IS partial. finishRun sets the final status.
   * Runs are never deleted automatically: at LIMITS.runs runs, a new one is refused.
   * @param {AiRunsData} data
   * @param {{ provider: string, model: string, collectionKey: string, codebookId: string,
   *   tags: string[] }} run
   * @param {string} now
   * @returns {{ ok: true, data: AiRunsData, id: string } | { ok: false, error: string, limit?: string }}
   */
  addRun(data, { provider, model, collectionKey, codebookId, tags }, now) {
    if (data.runs.length >= this.LIMITS.runs) return this.limitError("runs");
    if (Array.isArray(tags) && tags.length > this.LIMITS.tags) return this.limitError("tags");
    const id = `r${data.nextId}`;
    const run = {
      id,
      createdAt: now,
      provider,
      model,
      collectionKey,
      codebookId,
      tags: Array.isArray(tags) ? [...tags] : tags,
      status: "partial",
      usage: { inputTokens: 0, outputTokens: 0 },
      papers: [],
    };
    const result = this.finish(this.withRuns(data, [...data.runs.map((r) => this.copyRun(r)), run], data.nextId + 1));
    return result.ok ? { ...result, id } : result;
  },

  /**
   * Record one paper's result in a run (saved after each paper, so a crash loses at most
   * one paper). Each suggestion gets a new ID, decision "pending", no decidedAt and no
   * annotationKey. Only the named fields are kept: anything else on the input (paper text,
   * prompts, raw responses) is dropped. The run's usage grows by `usage` when given.
   *
   * Refused: an unknown run, a paper already in the run, more than LIMITS.papers papers or
   * LIMITS.suggestions suggestions, a quote over LIMITS.quote characters (refused, not cut,
   * ADR-0024 §2), a tag that is not one of the run's tags, or anything else the strict
   * check rejects (ERR_INVALID).
   * @param {AiRunsData} data
   * @param {string} runId
   * @param {{ itemKey: string, attachmentKey: string | null, status: "done" | "skipped" | "error",
   *   reason?: string, detail?: string, suggestions?: Array<{ tag: string, quote: string,
   *   pageIndex: number | null, checkState: string, verified: boolean }>,
   *   usage?: { inputTokens: number, outputTokens: number } }} paper
   * @returns {{ ok: true, data: AiRunsData, ids: string[] } | { ok: false, error: string, limit?: string }}
   */
  savePaper(data, runId, paper) {
    const at = this.runIndex(data, runId);
    if (at < 0) return { ok: false, error: this.ERR_UNKNOWN_RUN };
    const run = data.runs[at];
    if (!this.isObject(paper)) return { ok: false, error: this.ERR_INVALID };
    if (run.papers.some((p) => p.itemKey === paper.itemKey)) return { ok: false, error: this.ERR_PAPER_EXISTS };
    if (run.papers.length >= this.LIMITS.papers) return this.limitError("papers");
    const input = paper.suggestions ?? [];
    if (!Array.isArray(input)) return { ok: false, error: this.ERR_INVALID };
    if (input.length > this.LIMITS.suggestions) return this.limitError("suggestions");
    const tagSet = new Set(run.tags);
    let nextId = data.nextId;
    const ids = [];
    const suggestions = [];
    for (const s of input) {
      if (!this.isObject(s)) return { ok: false, error: this.ERR_INVALID };
      if (typeof s.quote === "string" && s.quote.length > this.LIMITS.quote) return this.limitError("quote");
      if (!tagSet.has(s.tag)) return { ok: false, error: this.ERR_UNKNOWN_TAG };
      const id = `s${nextId}`;
      nextId += 1;
      ids.push(id);
      suggestions.push({
        id,
        tag: s.tag,
        quote: s.quote,
        pageIndex: s.pageIndex ?? null,
        checkState: s.checkState,
        verified: s.verified,
        decision: "pending",
        decidedAt: null,
        annotationKey: null,
      });
    }
    const status = paper.status;
    const clean = {
      itemKey: paper.itemKey,
      attachmentKey: paper.attachmentKey ?? null,
      status,
      ...(status === "done" ? {} : { reason: paper.reason }),
      // An error paper's `detail` (nextStep()'s decision.detail) is copied when given; the
      // strict check refuses anything not in ERROR_DETAILS, and a detail on another status.
      ...(Object.hasOwn(paper, "detail") && paper.detail !== undefined ? { detail: paper.detail } : {}),
      suggestions,
    };
    const usage = paper.usage === undefined ? { inputTokens: 0, outputTokens: 0 } : paper.usage;
    if (!this.isObject(usage) || !this.isCounter(usage.inputTokens, 0) || !this.isCounter(usage.outputTokens, 0)) {
      return { ok: false, error: this.ERR_INVALID };
    }
    const updated = {
      ...this.copyRun(run),
      usage: {
        inputTokens: run.usage.inputTokens + usage.inputTokens,
        outputTokens: run.usage.outputTokens + usage.outputTokens,
      },
      papers: [...run.papers.map((p) => this.copyPaper(p)), clean],
    };
    const runs = data.runs.map((r, i) => (i === at ? updated : this.copyRun(r)));
    const result = this.finish(this.withRuns(data, runs, nextId));
    return result.ok ? { ...result, ids } : result;
  },

  /**
   * Set a run's final status ("complete", "partial", "cancelled" or "failed").
   * @param {AiRunsData} data
   * @param {string} runId
   * @param {string} status
   * @returns {{ ok: true, data: AiRunsData } | { ok: false, error: string }}
   */
  finishRun(data, runId, status) {
    const at = this.runIndex(data, runId);
    if (at < 0) return { ok: false, error: this.ERR_UNKNOWN_RUN };
    if (!this.RUN_STATUSES.includes(status)) return { ok: false, error: this.ERR_INVALID };
    const runs = data.runs.map((r, i) => (i === at ? { ...this.copyRun(r), status } : this.copyRun(r)));
    return this.finish(this.withRuns(data, runs));
  },

  /**
   * Accept, reject, or undo ("pending") one suggestion. decidedAt is `now` for accepted /
   * rejected and null for pending.
   *
   * The REVIEW RULES are the same as TabellifyAiSuggestions.decide() in
   * ai-suggestions-model.js (ADR-0024 §3–§4). They are written out again here on purpose:
   * this file must not depend on another file's global, and ai-runs.json must never get a
   * transition the review queue would refuse. tests/unit/ai-pipeline.test.mjs checks that both
   * agree on every transition; change them together.
   *   accepted: only from pending, and only when verified ("not-pending" / "not-verified")
   *   rejected: only from pending ("not-pending")
   *   pending (undo): only from accepted / rejected ("not-decided"), and not when the
   *     suggestion is linked to a highlight (annotationKey set: "linked")
   * `now` must be an ISO date ("bad-time"), for undo too, as decide() asks for a time always.
   * @param {AiRunsData} data
   * @param {string} suggestionId
   * @param {"pending" | "accepted" | "rejected"} decision
   * @param {string} now
   * @returns {{ ok: true, data: AiRunsData } | { ok: false, error: string }}
   */
  setDecision(data, suggestionId, decision, now) {
    if (!this.DECISIONS.includes(decision)) return { ok: false, error: this.ERR_INVALID };
    if (!this.isDate(now)) return { ok: false, error: this.ERR_BAD_TIME };
    let found = null;
    for (const r of data.runs) {
      for (const p of r.papers) {
        for (const s of p.suggestions) if (s.id === suggestionId) found = s;
      }
    }
    if (!found) return { ok: false, error: this.ERR_UNKNOWN_SUGGESTION };
    const refusal = this.decisionRefusal(found, decision);
    if (refusal) return { ok: false, error: refusal };
    const decidedAt = decision === "pending" ? null : now;
    const runs = data.runs.map((r) => {
      const copy = this.copyRun(r);
      return {
        ...copy,
        papers: copy.papers.map((p) => ({
          ...p,
          suggestions: p.suggestions.map((s) => (s.id === suggestionId ? { ...s, decision, decidedAt } : s)),
        })),
      };
    });
    return this.finish(this.withRuns(data, runs));
  },

  /**
   * Why this suggestion may not move to `decision`, or "" when it may (rules: see
   * setDecision(); keep in step with TabellifyAiSuggestions.decide()).
   * @param {{ decision: string, verified: boolean, annotationKey: string | null }} s
   * @param {"pending" | "accepted" | "rejected"} decision
   * @returns {string}
   */
  decisionRefusal(s, decision) {
    if (decision === "pending") {
      if (s.decision === "pending") return this.ERR_NOT_DECIDED;
      if (s.annotationKey !== null && s.annotationKey !== undefined) return this.ERR_LINKED;
      return "";
    }
    if (s.decision !== "pending") return this.ERR_NOT_PENDING;
    if (decision === "accepted" && s.verified !== true) return this.ERR_NOT_VERIFIED;
    return "";
  },

  /**
   * Remove one run (the user deletes old runs; nothing is deleted automatically, ADR-0024
   * §2). nextId stays, so its IDs are never given out again.
   * @param {AiRunsData} data
   * @param {string} runId
   * @returns {{ ok: true, data: AiRunsData } | { ok: false, error: string }}
   */
  deleteRun(data, runId) {
    if (this.runIndex(data, runId) < 0) return { ok: false, error: this.ERR_UNKNOWN_RUN };
    return this.finish(this.withRuns(data, data.runs.filter((r) => r.id !== runId).map((r) => this.copyRun(r))));
  },

  // ---------------------------------------------------------------------------------------
  // Hints (spec Q12, ADR-0024 §1): optional text per tag name, sent with the tag list
  // ---------------------------------------------------------------------------------------

  /**
   * Set or remove the hint for one tag name. The tag name and the text are trimmed; an
   * empty text removes the hint. A text over LIMITS.hint characters is refused (not cut),
   * as is a new hint beyond LIMITS.hints.
   * @param {AiRunsData} data
   * @param {string} tag
   * @param {string} text
   * @returns {{ ok: true, data: AiRunsData } | { ok: false, error: string, limit?: string }}
   */
  setHint(data, tag, text) {
    const name = typeof tag === "string" ? tag.trim() : "";
    if (name === "" || typeof text !== "string") return { ok: false, error: this.ERR_INVALID };
    const clean = text.trim();
    if (clean.length > this.LIMITS.hint) return this.limitError("hint");
    const entries = Object.keys(data.hints).filter((k) => k !== name).map((k) => [k, data.hints[k]]);
    if (clean !== "") {
      if (entries.length >= this.LIMITS.hints) return this.limitError("hints");
      entries.push([name, clean]);
    }
    const runs = data.runs.map((r) => this.copyRun(r));
    return this.finish(this.withRuns(data, runs, data.nextId, Object.fromEntries(entries)));
  },

  /**
   * The hints for these tag names, in their order, as `{ tag: hint }` (tags without a hint
   * are left out). Uses Object.hasOwn, so a tag named "__proto__" or "toString" finds only
   * a real hint, never something inherited from Object.prototype.
   * @param {AiRunsData} data
   * @param {string[]} tags
   * @returns {Record<string, string>}
   */
  hintsFor(data, tags) {
    return Object.fromEntries(tags.filter((t) => Object.hasOwn(data.hints, t)).map((t) => [t, data.hints[t]]));
  },
};

// Frozen (shallow, plus the nested constant objects above): no other script can change these
// rules or constants at runtime, by mistake or on purpose. Methods still work, since they
// only read `this`. The patterns are getters that make a new RegExp on every read (see
// RUN_ID_PATTERN), so nothing outside can change the ones this file uses.
Object.freeze(TabellifyAiRuns);

/**
 * @typedef {{
 *   schemaVersion: number,
 *   revision: number,
 *   nextId: number,
 *   hints: Record<string, string>,
 *   runs: object[],
 * }} AiRunsData
 */
