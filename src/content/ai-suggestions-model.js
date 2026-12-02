/* Tabellify — ai-suggestions-model.js (Feature 010b: AI suggestions, pure logic; ADR-0024 §3–§4)
 *
 * A SUGGESTION is one proposed table cell with its evidence: "this paper, column *Heat
 * index*, page 4, quote '…'". The model (Claude or an OpenAI model) answers one paper at a
 * time with JSON of the shape agreed in ADR-0021 §5:
 *
 *   { "suggestions": [ { "tag": "Heat index", "quote": "…", "page": 4 } ] }
 *
 * The model's answer is UNTRUSTED INPUT (ADR-0026 §5): the paper itself may contain text
 * that tries to steer the model ("prompt injection"), and the model can simply be wrong.
 * So before anything is stored or shown, check() below:
 *   - keeps only suggestions whose tag is one of the run's codebook tags (P1);
 *   - looks for every quote in the paper text that was actually sent, after tidying both
 *     sides with normalizeQuote(), and marks it verified only if it is found (P1);
 *   - corrects the page when the quote is found on another page;
 *   - refuses quotes over 1,000 characters (they are not cut) and huge answers (P5);
 *   - copies only the known fields into fresh objects, so keys such as "__proto__" or
 *     "verified": true sent by the model are ignored (P7, "prototype pollution").
 *
 * The REVIEW STATE of a suggestion (pending, accepted, rejected) changes only through the
 * small functions at the end of this file (decide, acceptAllVerified, rejectAllRemaining).
 * An unverified suggestion can never be accepted.
 *
 * This file returns CODES (such as "bad-output" or "unverified"), never sentences: the user
 * interface turns codes into Fluent strings (tabellify.ftl) in a later task.
 *
 * PURE: no Zotero, page (DOM), file, network or clock globals, so
 * tests/unit/ai-suggestions-model.test.mjs can run it in Node. The caller passes the current
 * time (`now`, an ISO string such as "2026-12-01T10:20:00.000Z") into every decision.
 *
 * IMMUTABLE STYLE (as in the other models): no function changes its inputs; every result is
 * a new object.
 *
 * Why src/content/ and not src/modules/: only src/content/ has a chrome:// URL the
 * workspace document can load a script from (see the top of workspace.js).
 */
"use strict";

/**
 * @typedef {"pending" | "accepted" | "rejected"} Decision
 *
 * @typedef {object} Suggestion  One checked suggestion (ADR-0024 §1, without `id`: the
 *   ai-runs model gives ids when it stores a paper's suggestions).
 * @property {string} tag  The run's tag name, exactly as in the codebook
 * @property {string} quote  The model's quote, trimmed, without zero-width characters or
 *   soft hyphens (at most 1,000 UTF-16 units)
 * @property {number | null} pageIndex  0-based page; null when unknown
 * @property {boolean} pageChecked  true when the paper text had pages, so the page was
 *   checked (or corrected) by the quote search; false for a single block of text, where the
 *   page is the model's and is shown as "p. N (not checked)" (spec "Text source and pages")
 * @property {boolean} verified  The quote was found in the text that was sent
 * @property {Decision} decision
 * @property {string | null} decidedAt  ISO time of the last decision, or null
 * @property {string | null} annotationKey  Always null in 010b (ADR-0024 §1)
 *
 * @typedef {object} CheckContext
 * @property {string[]} tags  The run's codebook tag names
 * @property {string[] | string} text  The paper text that was sent: one string per page
 *   (the source kept page breaks) or a single block (it did not)
 * @property {number} [pageCount]  Single block only: the PDF's page count, used to check
 *   the model's page number. Without it, the model's page is ignored (pageIndex null).
 *
 * @typedef {object} CheckCounts  How many of the model's suggestions went where
 * @property {number} received  Entries in the model's `suggestions` array
 * @property {number} kept  Suggestions returned (after merging duplicates)
 * @property {number} unknownTag  Dropped: tag not in the codebook
 * @property {number} invalid  Dropped: not an object, tag or quote not a string, empty quote,
 *   or a quote with a control or format character (FORBIDDEN_CHARS_RE)
 * @property {number} quoteTooLong  Dropped: quote over LIMITS.quoteChars
 * @property {number} duplicate  Merged into an earlier suggestion
 * @property {number} unverified  Kept, but the quote was not found
 * @property {number} tooShort  Kept, unverified: the normalised quote is shorter than
 *   LIMITS.quoteMinChars, so it was not looked for (not counted in `unverified`)
 * @property {number} pageCorrected  Kept, quote found on another page than the model said
 *
 * @typedef {{ ok: true, suggestions: Suggestion[], counts: CheckCounts }
 *   | { ok: false, error: string, detail: string }} CheckResult
 */

/**
 * One global object (a property of the window, or of the Node test's sandbox, because it is
 * declared with `var`).
 */
var TabellifyAiSuggestions = {
  /**
   * Limits (ADR-0024 §2–§3). Lengths are in UTF-16 units (as `String.length` counts them);
   * the answer size is in UTF-8 bytes, as it arrives over the network.
   * `quoteMinChars`: a quote shorter than this (after normalising) is never VERIFIED. A
   * quote such as "a" or "the" is found in almost any paper, so finding it proves nothing;
   * such a quote is kept, unverified, and counted as `tooShort`.
   */
  LIMITS: { quoteChars: 1000, suggestionsPerPaper: 200, responseBytes: 1000000, quoteMinChars: 15 },

  /** Page numbers in the model's answer start at 1 ("page": 1 is the first page). */
  MODEL_FIRST_PAGE: 1,

  /** Paper error reason when the answer cannot be used (ADR-0024 §1 / §3.1). */
  ERR_BAD_OUTPUT: "bad-output",
  /** check() was called with a wrong context (a programming error, not the model's). */
  ERR_BAD_CONTEXT: "bad-context",

  /** `detail` of a bad-output result: which rule the answer broke. */
  DETAIL_NOT_JSON: "not-json",
  DETAIL_TOO_LARGE: "too-large",
  DETAIL_BAD_SHAPE: "bad-shape",
  DETAIL_TOO_MANY: "too-many-suggestions",

  /** Refusals of a review action (decide / bulk). */
  ERR_UNVERIFIED: "unverified",
  ERR_NOT_PENDING: "not-pending",
  ERR_NOT_DECIDED: "not-decided",
  ERR_LINKED: "linked",
  ERR_BAD_ACTION: "bad-action",
  ERR_BAD_TIME: "bad-time",
  ERR_BAD_SUGGESTION: "bad-suggestion",

  DECISIONS: ["pending", "accepted", "rejected"],

  // ---------------------------------------------------------------------------------------
  // Normaliser
  // ---------------------------------------------------------------------------------------

  /**
   * Tidy a text so that a quote and the paper text compare equal when they differ only in
   * the ways PDF text extraction changes text (ADR-0024 §3.3). Applied to BOTH sides.
   *
   * Steps, in order:
   * 1. Unicode NFKC. "Compatibility" normalisation: it turns ligature characters such as
   *    "ﬁ" (one character) into "fi" (two), a no-break space into a space, full-width
   *    letters into normal ones, and so on.
   * 2. The ligatures ﬁ ﬂ ﬀ ﬃ ﬄ are expanded again explicitly (NFKC already does it; this
   *    keeps the rule visible and tested).
   * 3. Soft hyphens (U+00AD, invisible "you may break here" marks) and zero-width
   *    characters (U+200B–U+200D, U+2060, U+FEFF) are removed.
   * 4. Curly quotes fold to straight ones (‘ ’ ‚ ‛ ′ → ', “ ” „ ‟ → "), and dashes and
   *    hyphen variants (U+2010–U+2015, U+2212 minus) fold to "-".
   * 5. Hyphenation: a "-" between two letters, with or without spaces or a line break
   *    after it, is removed ("hospital-\nization", "hospital- ization" and
   *    "hospital-ization" all become "hospitalization"). This covers end-of-line
   *    hyphenation even after the model has turned the line break into a space, and a
   *    real compound split at a line end ("heat-\nrelated" and "heat-related" both become
   *    "heatrelated"). A hyphen next to a digit ("COVID-19", "1990-2000") is kept.
   * 6. Every run of white space (spaces, tabs, line breaks, page breaks) becomes one
   *    space; leading and trailing space is removed.
   * Case is NOT changed: ADR-0024 lists no case folding, so "Heat" and "heat" differ.
   *
   * @param {unknown} text
   * @returns {string}
   */
  normalizeQuote(text) {
    if (typeof text !== "string") return "";
    return text
      .normalize("NFKC")
      .replace(/[\uFB00-\uFB04]/g, (c) => this.LIGATURES[c])
      .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "")
      .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
      .replace(/[\u2010-\u2015\u2212]/g, "-")
      .replace(/(\p{L})-\s*(?=\p{L})/gu, "$1")
      .replace(/\s+/g, " ")
      .trim();
  },

  /** Zero-width characters and the soft hyphen: removed from a stored quote. */
  INVISIBLE_RE: /[\u00AD\u200B-\u200D\u2060\uFEFF]/g,

  /**
   * Characters a stored quote may not contain: control characters (\p{Cc}) other than tab,
   * line feed and carriage return, and every format character (\p{Cf}: bidi marks,
   * embeddings, overrides and isolates, invisible operators, tag characters …). Applied
   * after INVISIBLE_RE has removed the harmless ones.
   */
  FORBIDDEN_CHARS_RE: /(?![\t\n\r])[\p{Cc}\p{Cf}]/u,

  /** Ligature characters and their letters (ADR-0024 §3.3). */
  LIGATURES: { "\uFB00": "ff", "\uFB01": "fi", "\uFB02": "fl", "\uFB03": "ffi", "\uFB04": "ffl" },

  // ---------------------------------------------------------------------------------------
  // contextFor(): the same paper input the request was built from -> check()'s context
  // ---------------------------------------------------------------------------------------

  /**
   * The CheckContext for one paper, built from the SAME inputs that
   * TabellifyAiProvider.buildPaperRequest() got, so check() looks for quotes in exactly the
   * text that was sent, in the right shape:
   *   - pages known (the default): one string per page -> paged check, pages checked;
   *   - `pagesKnown: false`: the pages joined with "\n", as the request's single
   *     "[Whole paper …]" block -> one block, pages not checked (pageChecked: false).
   * Like buildPaperRequest(), a page that is not a string counts as "".
   * @param {{ pages: unknown[], pagesKnown?: boolean, pageCount?: number }} paperInput
   *   `pageCount` (optional, whole-text mode only): the PDF's page count, used to check the
   *   model's page number. In paged mode the page count is the number of pages.
   * @param {Array<string | { name: string }>} tags  tag names, or the request's TagInput list
   * @returns {CheckContext}
   */
  contextFor(paperInput, tags) {
    const pages = paperInput && Array.isArray(paperInput.pages)
      ? paperInput.pages.map((p) => (typeof p === "string" ? p : ""))
      : [];
    const names = Array.isArray(tags)
      ? tags.map((t) => (typeof t === "string" ? t : t && typeof t.name === "string" ? t.name : ""))
      : [];
    if (paperInput && paperInput.pagesKnown === false) {
      const count = paperInput.pageCount;
      return Number.isInteger(count) && count >= 0
        ? { tags: names, text: pages.join("\n"), pageCount: count }
        : { tags: names, text: pages.join("\n") };
    }
    return { tags: names, text: pages, pageCount: pages.length };
  },

  // ---------------------------------------------------------------------------------------
  // check(): the model's answer -> checked suggestions
  // ---------------------------------------------------------------------------------------

  /**
   * Check one paper's answer (ADR-0024 §3). Never throws for bad model output.
   *
   * @param {unknown} response  The model's answer: its JSON text, or the value already
   *   parsed from it
   * @param {CheckContext} context
   * @returns {CheckResult}
   */
  check(response, context) {
    // --- the context comes from our own code: refuse it loudly if it is wrong ---
    if (!context || typeof context !== "object") return this.badContext("context");
    const { tags, text, pageCount } = context;
    if (!Array.isArray(tags) || !tags.every((t) => typeof t === "string")) return this.badContext("tags");
    const paged = Array.isArray(text);
    if (paged ? !text.every((p) => typeof p === "string") : typeof text !== "string") return this.badContext("text");
    if (pageCount !== undefined && !(Number.isInteger(pageCount) && pageCount >= 0)) return this.badContext("pageCount");

    // --- 3.1: the answer must be JSON of the agreed shape, under 1 MB ---
    const parsed = this.parseResponse(response);
    if (!parsed.ok) return parsed;
    const entries = parsed.entries;
    if (entries.length > this.LIMITS.suggestionsPerPaper) return this.badOutput(this.DETAIL_TOO_MANY);

    // Tag identity as in Zotero: trim + Unicode NFC, then exact (case-sensitive). A Map,
    // not a plain object, so a tag named "__proto__" or "constructor" is an ordinary key.
    /** @type {Map<string, string>} */
    const tagByClean = new Map();
    for (const t of tags) {
      const clean = this.cleanTag(t);
      if (clean !== "" && !tagByClean.has(clean)) tagByClean.set(clean, t);
    }

    const pages = paged ? text.map((p) => this.normalizeQuote(p)) : [this.normalizeQuote(text)];
    const knownPageCount = paged ? text.length : pageCount;

    const counts = { received: entries.length, kept: 0, unknownTag: 0, invalid: 0, quoteTooLong: 0, duplicate: 0, unverified: 0, tooShort: 0, pageCorrected: 0 };
    /** @type {Map<string, Suggestion>} */
    const byKey = new Map();

    for (const entry of entries) {
      // P7: read only own properties of a plain object; ignore everything else.
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) { counts.invalid++; continue; }
      const rawTag = Object.hasOwn(entry, "tag") ? entry.tag : undefined;
      const rawQuote = Object.hasOwn(entry, "quote") ? entry.quote : undefined;
      const rawPage = Object.hasOwn(entry, "page") ? entry.page : undefined;
      if (typeof rawTag !== "string" || typeof rawQuote !== "string") { counts.invalid++; continue; }

      // 3.2: unknown tags are dropped and counted.
      const tag = tagByClean.get(this.cleanTag(rawTag));
      if (tag === undefined) { counts.unknownTag++; continue; }

      // The stored quote is shown to the user, so invisible characters are handled first:
      // zero-width characters and soft hyphens are removed (the normaliser ignores them on
      // both sides anyway), and a quote with any other control or format character (C0/C1
      // controls other than tab and line breaks, bidi marks and overrides such as U+202E,
      // U+2066–U+2069, U+200E/F, U+061C, invisible "tag" characters …) is refused as
      // invalid: such characters can make the text on screen differ from the text stored.
      const quote = rawQuote.replace(this.INVISIBLE_RE, "").trim();
      if (this.FORBIDDEN_CHARS_RE.test(quote)) { counts.invalid++; continue; }

      // 3.3: 1–1,000 characters; longer quotes are refused, not cut.
      if (quote.length > this.LIMITS.quoteChars) { counts.quoteTooLong++; continue; }
      const normQuote = this.normalizeQuote(quote);
      if (normQuote === "") { counts.invalid++; continue; }

      // 3.4: the model's page only counts if it is an integer within the page count.
      const named = this.namedPageIndex(rawPage, knownPageCount);

      // 3.5: exact duplicates (same tag, same normalised quote) are merged into the first.
      const key = `${tag}\u0000${normQuote}`;
      if (byKey.has(key)) { counts.duplicate++; continue; }

      let pageIndex = named;
      let verified = false;
      if (normQuote.length < this.LIMITS.quoteMinChars) {
        // Too short to prove anything: kept, never verified (so never bulk-accepted).
        counts.tooShort++;
      } else {
        if (paged) {
          const found = this.findPage(pages, normQuote, named);
          verified = found !== null;
          if (verified && named !== null && found !== named) counts.pageCorrected++;
          // Not found: keep the model's (valid) page so the user can look; it is unverified.
          if (verified) pageIndex = found;
        } else {
          verified = this.containsWords(pages[0], normQuote);
        }
        if (!verified) counts.unverified++;
      }

      byKey.set(key, {
        tag,
        quote,
        pageIndex,
        pageChecked: paged,
        verified,
        decision: "pending",
        decidedAt: null,
        annotationKey: null,
      });
    }

    const suggestions = [...byKey.values()];
    counts.kept = suggestions.length;
    return { ok: true, suggestions, counts };
  },

  /**
   * Turn the answer into its `suggestions` array, or a bad-output result.
   * @param {unknown} response
   * @returns {{ ok: true, entries: unknown[] } | { ok: false, error: string, detail: string }}
   */
  parseResponse(response) {
    let value = response;
    if (typeof response === "string") {
      if (this.utf8Length(response, this.LIMITS.responseBytes) > this.LIMITS.responseBytes) {
        return this.badOutput(this.DETAIL_TOO_LARGE);
      }
      try {
        value = JSON.parse(response);
      } catch {
        return this.badOutput(this.DETAIL_NOT_JSON);
      }
    } else {
      // Already parsed by the caller: measure it as JSON text, so the same 1 MB cap holds.
      let json;
      try {
        json = JSON.stringify(response);
      } catch {
        return this.badOutput(this.DETAIL_NOT_JSON);
      }
      if (typeof json !== "string") return this.badOutput(this.DETAIL_NOT_JSON);
      if (this.utf8Length(json, this.LIMITS.responseBytes) > this.LIMITS.responseBytes) {
        return this.badOutput(this.DETAIL_TOO_LARGE);
      }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return this.badOutput(this.DETAIL_BAD_SHAPE);
    if (!Object.hasOwn(value, "suggestions") || !Array.isArray(value.suggestions)) {
      return this.badOutput(this.DETAIL_BAD_SHAPE);
    }
    return { ok: true, entries: value.suggestions };
  },

  /**
   * The model's page as a 0-based index, or null when it is not an integer within the page
   * count (or the page count is unknown).
   * @param {unknown} page
   * @param {number | undefined} pageCount
   * @returns {number | null}
   */
  namedPageIndex(page, pageCount) {
    if (typeof page !== "number" || !Number.isInteger(page) || pageCount === undefined) return null;
    const index = page - this.MODEL_FIRST_PAGE;
    return index >= 0 && index < pageCount ? index : null;
  },

  /**
   * The page a normalised quote is on: the named page if the quote is there, otherwise the
   * page nearest to the named one (the earlier one on a tie), or the first page with the
   * quote when no page was named. null when no page has it. A quote is looked for within
   * one page only (spec "Text source and pages": quotes are checked per page).
   * @param {string[]} pages  Normalised page texts
   * @param {string} normQuote
   * @param {number | null} named
   * @returns {number | null}
   */
  findPage(pages, normQuote, named) {
    if (named !== null && this.containsWords(pages[named], normQuote)) return named;
    let best = null;
    for (let i = 0; i < pages.length; i++) {
      if (i === named || !this.containsWords(pages[i], normQuote)) continue;
      if (named === null) return i;
      if (best === null || Math.abs(i - named) < Math.abs(best - named)) best = i;
    }
    return best;
  },

  /**
   * Whether `text` contains `quote` on WORD BOUNDARIES: where the quote starts with a letter,
   * digit or combining mark, the character before the match must not be one, and likewise
   * after the match where the quote ends with one. So "ate" is not found in "too late", and
   * "heat" is not found in "heated"; "heat index" is found in "(heat index)". Both texts are
   * normalised already.
   * @param {string} text
   * @param {string} quote
   * @returns {boolean}
   */
  containsWords(text, quote) {
    const word = /[\p{L}\p{N}\p{M}]/u;
    if (quote === "") return false;
    // First and last CHARACTER (a code point: an emoji or a rare letter is two UTF-16 units).
    const checkBefore = word.test(String.fromCodePoint(quote.codePointAt(0)));
    const checkAfter = word.test([...quote.slice(-2)].pop());
    for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
      const end = at + quote.length;
      if (checkBefore && at > 0 && /[\p{L}\p{N}\p{M}]$/u.test(text.slice(Math.max(0, at - 2), at))) continue;
      if (checkAfter && end < text.length && /^[\p{L}\p{N}\p{M}]/u.test(text.slice(end, end + 2))) continue;
      return true;
    }
    return false;
  },

  /**
   * UTF-8 length of a string in bytes, counting stops a little after `stopAfter` (enough to
   * know the text is too long). Lone surrogates count 3 bytes, as TextEncoder writes U+FFFD.
   * @param {string} s
   * @param {number} [stopAfter]
   * @returns {number}
   */
  utf8Length(s, stopAfter = Infinity) {
    let bytes = 0;
    for (let i = 0; i < s.length && bytes <= stopAfter; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) bytes += 1;
      else if (c < 0x800) bytes += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  },

  /**
   * Zotero's tag identity: trim, then Unicode NFC; case-sensitive (docs/zotero-api-notes.md).
   * @param {string} name
   */
  cleanTag(name) {
    return name.trim().normalize("NFC");
  },

  /** @param {string} detail */
  badOutput(detail) {
    return { ok: false, error: this.ERR_BAD_OUTPUT, detail };
  },

  /** @param {string} detail */
  badContext(detail) {
    return { ok: false, error: this.ERR_BAD_CONTEXT, detail };
  },

  // ---------------------------------------------------------------------------------------
  // Review state (ADR-0024 §4)
  // ---------------------------------------------------------------------------------------
  //
  //   pending --accept (verified only)--> accepted --undo--> pending
  //   pending --reject------------------> rejected --undo--> pending
  //
  // Accepting or rejecting again is refused (undo first), so a click on a stale button
  // cannot silently change a decision.

  /**
   * Whether the Accept button may be enabled for this suggestion.
   * @param {Suggestion} suggestion
   */
  canAccept(suggestion) {
    return this.isSuggestion(suggestion) && suggestion.verified === true && suggestion.decision === "pending";
  },

  /**
   * Apply one review action to one suggestion.
   * @param {Suggestion} suggestion
   * @param {"accept" | "reject" | "undo"} action
   * @param {string} now  ISO time of the click
   * @returns {{ ok: true, suggestion: Suggestion } | { ok: false, error: string }}
   */
  decide(suggestion, action, now) {
    if (!this.isSuggestion(suggestion)) return { ok: false, error: this.ERR_BAD_SUGGESTION };
    if (typeof now !== "string" || now === "") return { ok: false, error: this.ERR_BAD_TIME };
    switch (action) {
      case "accept":
        if (suggestion.decision !== "pending") return { ok: false, error: this.ERR_NOT_PENDING };
        if (suggestion.verified !== true) return { ok: false, error: this.ERR_UNVERIFIED };
        return { ok: true, suggestion: { ...suggestion, decision: "accepted", decidedAt: now } };
      case "reject":
        if (suggestion.decision !== "pending") return { ok: false, error: this.ERR_NOT_PENDING };
        return { ok: true, suggestion: { ...suggestion, decision: "rejected", decidedAt: now } };
      case "undo":
        if (suggestion.decision === "pending") return { ok: false, error: this.ERR_NOT_DECIDED };
        // A suggestion already linked to a highlight (010c/010d) keeps its decision; the
        // link has to be handled first. Always null in 010b.
        if (suggestion.annotationKey !== null && suggestion.annotationKey !== undefined) {
          return { ok: false, error: this.ERR_LINKED };
        }
        return { ok: true, suggestion: { ...suggestion, decision: "pending", decidedAt: null } };
      default:
        return { ok: false, error: this.ERR_BAD_ACTION };
    }
  },

  /**
   * Numbers for the bulk buttons and their inline confirmation ("Accept 5 verified
   * suggestions?").
   * @param {{ suggestions: Suggestion[] }} paper
   * @returns {{ pending: number, verifiedPending: number }}
   */
  pendingCounts(paper) {
    const list = this.paperSuggestions(paper);
    let pending = 0;
    let verifiedPending = 0;
    for (const s of list) {
      if (!this.isSuggestion(s) || s.decision !== "pending") continue;
      pending++;
      if (s.verified === true) verifiedPending++;
    }
    return { pending, verifiedPending };
  },

  /**
   * "Accept all verified in this paper" (spec Q10): every PENDING, VERIFIED suggestion is
   * accepted. Unverified ones and already decided ones are left as they are.
   * @template {{ suggestions: Suggestion[] }} P
   * @param {P} paper
   * @param {string} now
   * @returns {{ ok: true, paper: P, changed: number } | { ok: false, error: string }}
   */
  acceptAllVerified(paper, now) {
    return this.bulk(paper, now, (s) => this.canAccept(s), "accepted");
  },

  /**
   * "Reject all remaining in this paper" (ADR-0024 §4): every PENDING suggestion,
   * verified or not, is rejected. Decided ones are left as they are.
   * @template {{ suggestions: Suggestion[] }} P
   * @param {P} paper
   * @param {string} now
   * @returns {{ ok: true, paper: P, changed: number } | { ok: false, error: string }}
   */
  rejectAllRemaining(paper, now) {
    return this.bulk(paper, now, (s) => this.isSuggestion(s) && s.decision === "pending", "rejected");
  },

  /**
   * @param {{ suggestions: Suggestion[] }} paper
   * @param {string} now
   * @param {(s: Suggestion) => boolean} applies
   * @param {Decision} decision
   */
  bulk(paper, now, applies, decision) {
    if (!paper || typeof paper !== "object" || !Array.isArray(paper.suggestions)) {
      return { ok: false, error: this.ERR_BAD_SUGGESTION };
    }
    if (typeof now !== "string" || now === "") return { ok: false, error: this.ERR_BAD_TIME };
    let changed = 0;
    const suggestions = paper.suggestions.map((s) => {
      if (!applies(s)) return s;
      changed++;
      return { ...s, decision, decidedAt: now };
    });
    // Spread copies own properties as ordinary data properties, so an own "__proto__"
    // key stays a key and never becomes the new object's prototype.
    return { ok: true, paper: { ...paper, suggestions }, changed };
  },

  /** @param {unknown} paper */
  paperSuggestions(paper) {
    return paper && typeof paper === "object" && Array.isArray(paper.suggestions) ? paper.suggestions : [];
  },

  /**
   * @param {unknown} s
   * @returns {s is Suggestion}
   */
  isSuggestion(s) {
    return !!s && typeof s === "object" && !Array.isArray(s) && this.DECISIONS.includes(s.decision);
  },
};
