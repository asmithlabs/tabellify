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
 *     sides with normalizeQuote(), and marks it verified only if it is found on word
 *     boundaries and has at least 3 letters or digits (P1);
 *   - corrects the page when the quote is found on another page;
 *   - stores a found quote as the paper's OWN text at that place, not the model's string
 *     (ADR-0024 Amendment 2), so what the user reviews is what the paper says;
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
 * @typedef {"found" | "found-page-unchecked" | "not-found" | "too-short" | "not-checked"} CheckState
 *   What the quote search said about one suggestion (CHECK_STATES):
 *   found                 the quote is in the text, on page `pageIndex` (checked or corrected)
 *   found-page-unchecked  the quote is in the text, which had no page breaks, so the page is
 *                         the model's and is shown as "p. N (not checked)"
 *   not-found             the quote was looked for and is not in the text
 *   too-short             not looked for: fewer than LIMITS.quoteMinWordChars letters or digits
 *   not-checked           not looked for: the search budget ran out, or the text was too long
 *
 * @typedef {object} Suggestion  One checked suggestion (ADR-0024 §1, without `id`: the
 *   ai-runs model gives ids when it stores a paper's suggestions).
 * @property {string} tag  The run's tag name, exactly as in the codebook
 * @property {string} quote  For a FOUND quote: the paper's own text at the place it was found
 *   (ADR-0024 Amendment 2; see paperSlice()), white space runs made one space. Otherwise: the
 *   model's quote, trimmed. Either way without invisible format characters (soft hyphen,
 *   zero-width space, bidi marks …; see STRIP_RE), at most 1,000 UTF-16 units. ZWNJ and ZWJ
 *   (U+200C, U+200D) are kept: Persian and Indic text needs them to display right.
 * @property {number | null} pageIndex  0-based page; null when unknown
 * @property {CheckState} checkState  What the quote search found (spec "Text source and pages")
 * @property {boolean} verified  The quote was found in the text that was sent: exactly when
 *   `checkState` starts with "found"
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
 *   or a quote with a control character, a bidi embedding, override or isolate, or a
 *   lone surrogate (FORBIDDEN_CHARS_RE)
 * @property {number} quoteTooLong  Dropped: quote over LIMITS.quoteChars
 * @property {number} duplicate  Merged into an earlier suggestion
 * @property {number} unverified  Kept, but the quote was not found
 * @property {number} tooShort  Kept, unverified: the normalised quote has fewer than
 *   LIMITS.quoteMinWordChars letters or digits, so it was not looked for (not counted in
 *   `unverified`)
 * @property {number} notChecked  Kept, unverified: the search budget (LIMITS.searchWork) ran
 *   out, or the normalised text is over LIMITS.textChars (not counted in `unverified`)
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
   * `quoteMinWordChars`: a quote with fewer letters or digits (\p{L}, \p{N}) than this, after
   * normalising, is never VERIFIED. A quote such as "a", "to" or a row of dots is found in
   * almost any paper, so finding it proves nothing; such a quote is kept, unverified, and
   * counted as `tooShort`. Short real evidence such as "n = 120" or "p < 0.05" passes.
   * `bulkAcceptMinWordChars`, `bulkAcceptMinWords`: "Accept all verified" accepts a
   * verified quote only when its normalised text has at least this many letters or digits
   * AND at least this many WORDS (runs of 3 or more letters, so "et", "al" or "n" are not
   * words), and is not mostly a web address, DOI or number (see canBulkAccept()). Any other
   * verified quote stays pending, so the user looks at it before accepting it one by one.
   * `textChars`: most characters of paper text check() takes (twice the hard maximum of
   * characters per paper, ADR-0026 §2, so normalising cannot push sent text over it). More
   * is a programming error (bad-context); after normalising, more means nothing is searched.
   * `searchWork`: a budget for one check() call, in work units: roughly one character
   * comparison each (see containsWords() for what is charged). It keeps a pathological
   * answer (200 quotes that almost match a repetitive 600,000-character text) from freezing
   * Zotero: once it is used up, the remaining suggestions are kept unverified and counted
   * as `notChecked`. A long normal paper (100 pages, 200 quotes) uses well under it.
   */
  LIMITS: Object.freeze({
    quoteChars: 1000,
    suggestionsPerPaper: 200,
    responseBytes: 1000000,
    quoteMinWordChars: 3,
    bulkAcceptMinWordChars: 10,
    bulkAcceptMinWords: 2,
    textChars: 1200000,
    searchWork: 800000000,
  }),

  /**
   * Work units charged for every place the quote's start (its anchor) is found: the call
   * that found it, and checking the rest of the quote and the word boundaries there.
   */
  SEARCH_STEP_COST: 1024,

  /** Work units per character of the quote compared where its anchor is found. */
  SEARCH_COMPARE_COST: 8,

  /** Work units per character for counting the characters of a page (charCounts()). */
  SEARCH_COUNT_COST: 16,

  /** Length of the start of a quote that is searched for first (see containsWords()). */
  SEARCH_ANCHOR: 32,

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

  DECISIONS: Object.freeze(["pending", "accepted", "rejected"]),

  /**
   * The shape Date.prototype.toISOString() writes: "2026-12-01T10:20:00.000Z" (UTC). The same
   * rule as TabellifyAiRuns.ISO_DATE_PATTERN, so a time decide() takes is one ai-runs.json
   * stores (tests/unit/ai-pipeline.test.mjs checks both agree).
   */
  get ISO_DATE_PATTERN() {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
  },

  /** Every CheckState, in the order of the CheckState typedef above. */
  CHECK_STATES: Object.freeze(["found", "found-page-unchecked", "not-found", "too-short", "not-checked"]),

  // ---------------------------------------------------------------------------------------
  // Normaliser
  // ---------------------------------------------------------------------------------------
  //
  // The pattern constants of this file (ISO_DATE_PATTERN above, the *_RE below) are GETTERS
  // that return a new RegExp on every read: a regular expression literal inside a function
  // makes a fresh object each time it runs. So no other script can change the pattern this
  // file uses (RegExp.prototype.compile() changes a RegExp in place, and freezing does not
  // stop it), and a "g" pattern's search position (lastIndex) is never shared between calls.

  /**
   * Tidy a text so that a quote and the paper text compare equal when they differ only in
   * the ways PDF text extraction changes text (ADR-0024 §3.3). Applied to BOTH sides.
   *
   * Steps, in order:
   * 1. Unicode NFKC. "Compatibility" normalisation: it turns ligature characters such as
   *    "ﬁ" (one character) into "fi" (two), a no-break space into a space, full-width
   *    letters into normal ones, superscript digits into digits ("10⁵" becomes "105"), and
   *    so on. It is applied to one CLUSTER at a time: a character together with the
   *    combining marks (and Hangul vowel and final jamo) that follow it, which is all NFKC
   *    ever joins, so the result is the same as for the whole text, and every output
   *    character can be traced back to the cluster it came from (see normalizeMapped()).
   * 2. The ligatures ﬁ ﬂ ﬀ ﬃ ﬄ are expanded again explicitly (NFKC already does it; this
   *    keeps the rule visible and tested).
   * 3. Every FORMAT character (Unicode category Cf: invisible marks such as the soft hyphen
   *    U+00AD, zero-width characters U+200B–U+200D, U+2060, U+FEFF, and the bidi marks
   *    U+200E, U+200F, U+061C) is removed. They change no letter a reader sees, and PDF
   *    text extraction adds or drops them at random.
   * 4. Curly quotes fold to straight ones (‘ ’ ‚ ‛ ′ → ', “ ” „ ‟ → "), and dashes and
   *    hyphen variants (U+2010–U+2015, U+2212 minus) fold to "-".
   * 5. Hyphenation: a "-" between two letters, with or without spaces or a line break
   *    after it, is removed ("hospital-\nization", "hospital- ization" and
   *    "hospital-ization" all become "hospitalization"). This covers end-of-line
   *    hyphenation even after the model has turned the line break into a space, and a
   *    real compound split at a line end ("heat-\nrelated" and "heat-related" both become
   *    "heatrelated"). A hyphen next to a digit ("COVID-19", "1990-2000") is kept.
   *    In the paper's text, the place of a removed hyphen is remembered (normalizeMapped()
   *    `breaks`) and counts as a word boundary when a quote is looked for (findWords()).
   * 6. Every run of white space (spaces, tabs, line breaks, page breaks) becomes one
   *    space; leading and trailing space is removed.
   * Case is NOT changed: ADR-0024 lists no case folding, so "Heat" and "heat" differ.
   *
   * @param {unknown} text
   * @returns {string}
   */
  normalizeQuote(text) {
    if (typeof text !== "string") return "";
    return this.normalizeMapped(text).text;
  },

  /**
   * normalizeQuote() plus a MAP from the normalised text back to the input (ADR-0024
   * Amendment 2). For every UTF-16 unit `k` of the result:
   *   starts[k], ends[k]  the input range [start, end) the unit came from (a whole cluster,
   *                       see step 1; the single space of a white-space run maps to the
   *                       whole run);
   *   breaks[k]           1 when a hyphen between two letters was removed (step 5) right
   *                       before this unit, else 0.
   * check() uses the map to store the paper's OWN characters for a quote it found:
   * input.slice(starts[at], ends[at + length - 1]).
   *
   * One pass over the text, with a small state machine for step 5: a "-" after a letter is
   * HELD with the white space after it until the next character shows whether it is
   * removed (a letter follows) or kept (anything else).
   * @param {string} text
   * @returns {{ text: string, starts: Int32Array, ends: Int32Array, breaks: Uint8Array }}
   */
  normalizeMapped(text) {
    const LETTER_RE = /\p{L}/u;
    const SPACE_RE = /\s/;
    const n = text.length;
    // Output buffers ("typed arrays": fixed-size arrays of numbers), doubled when full: NFKC
    // can make a text longer (one "ﬃ" becomes "ffi").
    let cap = n + 16;
    let units = new Uint16Array(cap);
    let starts = new Int32Array(cap);
    let ends = new Int32Array(cap);
    let breaks = new Uint8Array(cap);
    let len = 0;
    const put = (unit, from, to, brk) => {
      if (len === cap) {
        cap *= 2;
        const grow = (Kind, old) => { const a = new Kind(cap); a.set(old); return a; };
        units = grow(Uint16Array, units);
        starts = grow(Int32Array, starts);
        ends = grow(Int32Array, ends);
        breaks = grow(Uint8Array, breaks);
      }
      units[len] = unit;
      starts[len] = from;
      ends[len] = to;
      breaks[len] = brk;
      len++;
    };
    const isLetter = (cp) => (cp < 0x80 ? (cp | 0x20) >= 0x61 && (cp | 0x20) <= 0x7a : LETTER_RE.test(String.fromCodePoint(cp)));
    const isSpace = (cp) => cp === 0x20 || (cp >= 0x09 && cp <= 0x0d) || (cp >= 0x80 && SPACE_RE.test(String.fromCodePoint(cp)));

    // State of steps 5 and 6.
    let prev = -1; // the previous code point after steps 1-4 (white space included)
    let wsFrom = -1; // input range of a white-space run not yet written
    let wsTo = -1;
    let brk = 0; // a hyphen was just removed
    let held = null; // a "-" after a letter, and the white space after it

    const write = (cp, from, to) => {
      if (wsFrom >= 0) {
        if (len > 0) put(0x20, wsFrom, wsTo, 0); // leading white space is dropped
        wsFrom = -1;
      }
      if (cp > 0xffff) {
        // Outside the Basic Multilingual Plane: two UTF-16 units (a surrogate pair).
        put(0xd800 + ((cp - 0x10000) >> 10), from, to, brk);
        put(0xdc00 + ((cp - 0x10000) & 0x3ff), from, to, 0);
      } else {
        put(cp, from, to, brk);
      }
      brk = 0;
    };
    const space = (from, to) => {
      if (wsFrom < 0) wsFrom = from;
      wsTo = to;
    };
    const step = (cp, from, to) => {
      if (held) {
        if (isSpace(cp)) {
          if (held.wsFrom < 0) held.wsFrom = from;
          held.wsTo = to;
          prev = cp;
          return;
        }
        const h = held;
        held = null;
        if (isLetter(cp)) {
          brk = 1; // step 5: the hyphen and the white space after it are removed
        } else {
          write(0x2d, h.from, h.to); // kept: write it back, then its white space
          if (h.wsFrom >= 0) space(h.wsFrom, h.wsTo);
        }
      }
      if (cp === 0x2d && prev >= 0 && isLetter(prev)) {
        held = { from, to, wsFrom: -1, wsTo: -1 };
      } else if (isSpace(cp)) {
        space(from, to);
      } else {
        write(cp, from, to);
      }
      prev = cp;
    };

    let i = 0;
    while (i < n) {
      const first = text.codePointAt(i);
      let j = i + (first > 0xffff ? 2 : 1);
      // Fast path: an ASCII character not followed by a combining mark is its own NFKC
      // form, and none of steps 2-4 changes it.
      if (first < 0x80 && (j >= n || text.charCodeAt(j) < 0x300)) {
        step(first, i, j);
        i = j;
        continue;
      }
      while (j < n) {
        const next = text.codePointAt(j);
        if (next < 0x300 || !this.joinsCluster(next)) break;
        j += next > 0xffff ? 2 : 1;
      }
      for (const ch of text.slice(i, j).normalize("NFKC")) {
        for (const c of this.foldChar(ch)) step(c.codePointAt(0), i, j);
      }
      i = j;
    }
    if (held) write(0x2d, held.from, held.to); // a final hyphen is kept; its white space is trailing

    let out = "";
    for (let a = 0; a < len; a += 8192) out += String.fromCharCode.apply(null, units.subarray(a, Math.min(len, a + 8192)));
    return { text: out, starts: starts.subarray(0, len), ends: ends.subarray(0, len), breaks: breaks.subarray(0, len) };
  },

  /**
   * Whether a code point belongs to the cluster before it for NFKC (step 1 of
   * normalizeQuote()): a combining mark (\p{M}), or a Hangul vowel or final jamo, which
   * NFKC joins with the syllable or jamo before it.
   * @param {number} cp
   * @returns {boolean}
   */
  joinsCluster(cp) {
    return (cp >= 0x1160 && cp <= 0x11ff) || (cp >= 0xd7b0 && cp <= 0xd7ff) || /\p{M}/u.test(String.fromCodePoint(cp));
  },

  /**
   * Steps 2-4 of normalizeQuote() for one character (after NFKC): a ligature becomes its
   * letters, a format character disappears, curly quotes and dashes fold.
   * @param {string} ch  one code point
   * @returns {string}  zero, one or more characters
   */
  foldChar(ch) {
    if (Object.hasOwn(this.LIGATURES, ch)) return this.LIGATURES[ch];
    const c = ch.codePointAt(0);
    if (c === 0x2018 || c === 0x2019 || c === 0x201a || c === 0x201b || c === 0x2032) return "'";
    if (c >= 0x201c && c <= 0x201f) return '"';
    if ((c >= 0x2010 && c <= 0x2015) || c === 0x2212) return "-";
    if (/\p{Cf}/u.test(ch)) return "";
    return ch;
  },

  /**
   * Invisible format characters (\p{Cf}) removed from a stored quote: the soft hyphen,
   * zero-width characters, the bidi MARKS U+200E, U+200F and U+061C (Hebrew and Arabic text
   * often has them), invisible operators, tag characters, Arabic number signs … Not removed:
   * ZWNJ and ZWJ (U+200C, U+200D), which Persian and Indic scripts need to display a word
   * right (the normaliser still ignores them when it compares), and the bidi embeddings,
   * overrides and isolates, which FORBIDDEN_CHARS_RE refuses.
   * Global ("g") flag: String.replace() uses it to find every match.
   */
  get STRIP_RE() {
    return /(?![\u200C\u200D\u202A-\u202E\u2066-\u2069])\p{Cf}/gu;
  },

  /**
   * Characters a stored quote may not contain: control characters (\p{Cc}) other than tab,
   * line feed and carriage return, and the bidi embeddings, overrides and isolates
   * (U+202A–U+202E, U+2066–U+2069). Those can make the text on screen read differently from
   * the text stored (for example, reversed), so such a quote is refused, not cleaned.
   * Also refused: a LONE SURROGATE (\p{Cs}). Characters outside the Basic Multilingual Plane
   * (emoji, rare letters) are stored as a PAIR of UTF-16 units; one half without the other
   * is not a character at all, and the "u" flag makes the pattern see it as one code point
   * of category Cs (a correct pair is read as the one character it encodes, so it passes).
   */
  get FORBIDDEN_CHARS_RE() {
    return /[\u202A-\u202E\u2066-\u2069]|(?![\t\n\r])\p{Cc}|\p{Cs}/u;
  },

  /** A letter or digit: what LIMITS.quoteMinWordChars counts. */
  get WORD_CHAR_RE() {
    return /[\p{L}\p{N}]/gu;
  },

  /**
   * Scripts written without spaces between words (Chinese, Japanese, Thai, Lao, Khmer,
   * Myanmar). Next to such a character a quote can start or end in the middle of a "word",
   * so the word-boundary rule of containsWords() does not apply on that side.
   * Script_Extensions (scx) rather than Script, so characters these scripts share, such as
   * the Japanese long-vowel mark "ー" (U+30FC), count too.
   */
  get NO_SPACE_SCRIPT_RE() {
    return /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/u;
  },

  /** A WORD for the bulk rule (LIMITS.bulkAcceptMinWords): 3 or more letters in a row. */
  get BULK_WORD_RE() {
    return /(?:\p{L}\p{M}*){3,}/gu;
  },

  /** A digit (\p{N}), for the "mostly digits" part of the bulk rule. */
  get DIGIT_RE() {
    return /\p{N}/gu;
  },

  /**
   * A web address or DOI in a quote: "://", "doi.org", or a DOI prefix such as "10.1016/".
   * Such a quote is a reference, not evidence, so it is never accepted in bulk.
   */
  get LINK_RE() {
    return /:\/\/|doi\.org|\b10\.\d{4,}\//i;
  },

  /** A letter, digit or combining mark: a character inside a word. */
  get IN_WORD_RE() {
    return /[\p{L}\p{N}\p{M}]/u;
  },

  /** Ligature characters and their letters (ADR-0024 §3.3). */
  LIGATURES: Object.freeze({ "\uFB00": "ff", "\uFB01": "fi", "\uFB02": "fl", "\uFB03": "ffi", "\uFB04": "ffl" }),

  // ---------------------------------------------------------------------------------------
  // contextFor(): the same paper input the request was built from -> check()'s context
  // ---------------------------------------------------------------------------------------

  /**
   * The CheckContext for one paper, built from the SAME inputs that
   * TabellifyAiProvider.buildPaperRequest() got, so check() looks for quotes in exactly the
   * text that was sent, in the right shape:
   *   - pages known (the default): one string per page -> paged check, pages checked;
   *   - `pagesKnown: false`: the pages joined with "\n", as the request's single
   *     "[Whole paper …]" block -> one block, pages not checked ("found-page-unchecked").
   * Like buildPaperRequest(), a page that is not a string counts as "".
   * The paper's TITLE is sent too, but is not part of the searched text: a quote must come
   * from the paper's pages, so a quote found only in the title stays unverified.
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
    const rawChars = paged ? text.reduce((n, p) => n + p.length, 0) : text.length;
    if (rawChars > this.LIMITS.textChars) return this.badContext("text-too-large");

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

    // Each page normalised WITH its map back to the text that was sent, so a quote that is
    // found can be stored as the paper's own characters (paperSlice()).
    const sources = paged ? text : [text];
    const mapped = sources.map((p) => this.normalizeMapped(p));
    const pages = mapped.map((m) => m.text);
    const knownPageCount = paged ? text.length : pageCount;
    // The search budget for this call (see LIMITS.searchWork). Text that normalising made
    // longer than the cap is not searched at all.
    const overCap = pages.reduce((n, p) => n + p.length, 0) > this.LIMITS.textChars;
    const budget = { left: overCap ? 0 : this.LIMITS.searchWork, exhausted: overCap };
    // Character counts per page, made when a page is first searched (see containsWords()).
    /** @type {Array<Map<number, number> | null>} */
    const pageCounts = pages.map(() => null);

    const counts = { received: entries.length, kept: 0, unknownTag: 0, invalid: 0, quoteTooLong: 0, duplicate: 0, unverified: 0, tooShort: 0, notChecked: 0, pageCorrected: 0 };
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
      // invisible format characters (soft hyphens, zero-width characters, bidi marks such as
      // U+200F, tag characters …) are removed (the normaliser ignores them on both sides
      // anyway), and a quote with a control character (C0/C1 controls other than tab and line
      // breaks), a bidi embedding, override or isolate (U+202A–U+202E, U+2066–U+2069) or a
      // lone surrogate is refused as invalid: those can make the text on screen differ from
      // the text stored.
      const quote = rawQuote.replace(this.STRIP_RE, "").trim();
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
      // The quote that is stored: the model's (cleaned) quote, unless the quote is found, in
      // which case it is the paper's own text at that place (ADR-0024 Amendment 2).
      let stored = quote;
      /** @type {CheckState} */
      let checkState;
      if (this.wordCharCount(normQuote) < this.LIMITS.quoteMinWordChars) {
        // Too few letters or digits to prove anything: kept, never verified.
        checkState = "too-short";
        counts.tooShort++;
      } else if (budget.exhausted) {
        // The search budget is used up: kept, unverified, the model's page kept.
        checkState = "not-checked";
        counts.notChecked++;
      } else {
        /** @type {{ page: number, at: number } | null} */
        let hit;
        if (paged) {
          hit = this.locate(pages, normQuote, named, budget, pageCounts, mapped);
        } else {
          const at = this.findWords(pages[0], normQuote, budget, this.countsFor(pages, 0, pageCounts, budget), mapped[0]);
          hit = at === -1 ? null : { page: 0, at };
        }
        const slice = hit ? this.paperSlice(sources[hit.page], mapped[hit.page], hit.at, normQuote.length) : null;
        // 3.3 applies to what is stored: a paper slice over 1,000 characters is refused.
        if (slice !== null && slice.length > this.LIMITS.quoteChars) { counts.quoteTooLong++; continue; }
        if (slice !== null) {
          stored = slice;
          checkState = paged ? "found" : "found-page-unchecked";
          if (paged) {
            if (named !== null && hit.page !== named) counts.pageCorrected++;
            pageIndex = hit.page;
          }
          // Not found: keep the model's (valid) page so the user can look; it is unverified.
        } else if (!hit && budget.exhausted) {
          // A search cut short by the budget is "not checked", not "not found".
          checkState = "not-checked";
          counts.notChecked++;
        } else {
          // Not in the text, or found but the paper's text there cannot be stored (see
          // paperSlice()): not found.
          checkState = "not-found";
          counts.unverified++;
        }
      }

      byKey.set(key, {
        tag,
        quote: stored,
        pageIndex,
        checkState,
        verified: checkState.startsWith("found"),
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
   * Pages are searched nearest first (named, named - 1, named + 1, named - 2 …), so the
   * search stops at the first page that has the quote.
   * @param {string[]} pages  Normalised page texts
   * @param {string} normQuote
   * @param {number | null} named
   * @param {{ left: number, exhausted: boolean } | null} [budget]  see containsWords()
   * @param {Array<Map<number, number> | null> | null} [counts]  per-page character counts,
   *   filled as pages are searched (see countsFor())
   * @returns {number | null}
   */
  findPage(pages, normQuote, named, budget = null, counts = null) {
    return this.locate(pages, normQuote, named, budget, counts)?.page ?? null;
  },

  /**
   * findPage(), and WHERE on the page the quote starts (an index into the normalised page).
   * With `maps` (normalizeMapped() of each page), a match must also start and end on
   * cluster edges (see findWords()).
   * @param {string[]} pages
   * @param {string} normQuote
   * @param {number | null} named
   * @param {{ left: number, exhausted: boolean } | null} [budget]
   * @param {Array<Map<number, number> | null> | null} [counts]
   * @param {Array<{ starts: Int32Array, ends: Int32Array, breaks: Uint8Array }> | null} [maps]
   * @returns {{ page: number, at: number } | null}
   */
  locate(pages, normQuote, named, budget = null, counts = null, maps = null) {
    // The budget is checked BEFORE a page's character counts are made (and charged): once
    // it is used up, no further page is counted or searched, not even the second page of
    // the same nearest-first step (named - d, then named + d).
    const find = (i) => {
      if (budget?.exhausted) return null;
      const at = this.findWords(pages[i], normQuote, budget, this.countsFor(pages, i, counts, budget), maps ? maps[i] : null);
      return at === -1 ? null : { page: i, at };
    };
    if (named === null) {
      for (let i = 0; i < pages.length && !budget?.exhausted; i++) {
        const hit = find(i);
        if (hit) return hit;
      }
      return null;
    }
    const first = find(named);
    if (first) return first;
    for (let d = 1; d < pages.length && !budget?.exhausted; d++) {
      const before = named - d >= 0 ? find(named - d) : null;
      if (before) return before;
      const after = named + d < pages.length ? find(named + d) : null;
      if (after) return after;
      if (named - d < 0 && named + d >= pages.length) break;
    }
    return null;
  },

  /**
   * The quote to store for a match: the text that was SENT at that place, in its own
   * characters (ADR-0024 Amendment 2), so what the user sees is what the paper says, not the
   * model's version of it ("10⁵" in the answer, "105" in the paper: "105" is stored).
   * The slice runs from the input start of the match's first unit to the input end of its
   * last unit (normalizeMapped()). It is then tidied for display only: invisible format
   * characters are removed (STRIP_RE, as for the model's quote) and every run of white space
   * becomes one space, so a line break in the paper ("hospital-\nization") is stored as
   * "hospital- ization"; every other character is the paper's.
   * null ("cannot be stored"; the caller counts the quote as not found) when the slice is
   * empty, has a forbidden character (FORBIDDEN_CHARS_RE), or has fewer than
   * LIMITS.quoteMinWordChars letters or digits. The 1,000-character limit is the caller's.
   * @param {string} source  the page (or whole text) as sent
   * @param {{ starts: Int32Array, ends: Int32Array }} map  normalizeMapped(source)
   * @param {number} at  where the match starts in the normalised text
   * @param {number} length  the normalised quote's length (UTF-16 units)
   * @returns {string | null}
   */
  paperSlice(source, map, at, length) {
    if (length <= 0 || at < 0 || at + length > map.starts.length) return null;
    const clean = source.slice(map.starts[at], map.ends[at + length - 1])
      .replace(this.STRIP_RE, "")
      .replace(/\s+/g, " ")
      .trim();
    if (clean === "" || this.FORBIDDEN_CHARS_RE.test(clean)) return null;
    if (this.wordCharCount(this.normalizeQuote(clean)) < this.LIMITS.quoteMinWordChars) return null;
    return clean;
  },

  /**
   * The character counts of page `i` (charCounts()), made on first use and kept in
   * `counts`; their cost is charged to the budget. null without a budget (nothing to charge).
   * @param {string[]} pages
   * @param {number} i
   * @param {Array<Map<number, number> | null> | null} counts
   * @param {{ left: number, exhausted: boolean } | null} budget
   * @returns {Map<number, number> | null}
   */
  countsFor(pages, i, counts, budget) {
    if (!budget || !counts) return null;
    if (counts[i] === null) {
      counts[i] = this.charCounts(pages[i]);
      this.charge(budget, pages[i].length * this.SEARCH_COUNT_COST);
    }
    return counts[i];
  },

  /**
   * How often each UTF-16 unit occurs in a text (char code -> count).
   * @param {string} text
   * @returns {Map<number, number>}
   */
  charCounts(text) {
    const counts = new Map();
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    return counts;
  },

  /**
   * Take `units` from the budget; mark it exhausted when nothing is left.
   * @param {{ left: number, exhausted: boolean }} budget
   * @param {number} units
   * @returns {boolean} true when the budget is used up
   */
  charge(budget, units) {
    budget.left -= units;
    if (budget.left <= 0) {
      budget.left = 0;
      budget.exhausted = true;
    }
    return budget.exhausted;
  },

  /**
   * How many letters and digits (code points) a text has.
   * @param {string} text
   * @returns {number}
   */
  wordCharCount(text) {
    return text.match(this.WORD_CHAR_RE)?.length ?? 0;
  },

  /**
   * Whether `text` contains `quote` on WORD BOUNDARIES: where the quote starts with a letter,
   * digit or combining mark, the character before the match must not be one, and likewise
   * after the match where the quote ends with one. So "ate" is not found in "too late", and
   * "heat" is not found in "heated"; "heat index" is found in "(heat index)". Both texts are
   * normalised already.
   * Exception: on a side where the neighbouring character of the text is from a script
   * written without spaces (NO_SPACE_SCRIPT_RE: Chinese, Japanese, Thai …), there is no
   * boundary to check, so that side is not checked: a quote from the middle of a Chinese
   * sentence is found.
   *
   * With a `budget`, the work is counted (see LIMITS.searchWork), and a search that would
   * go over it is not done: `budget.exhausted` becomes true and false is returned ("not
   * found within the budget"; the caller counts it as not checked). Charged:
   *   - before searching, the most work the engine's search for the anchor can do in this
   *     text: one unit per character, plus the anchor's length for every character of the
   *     text equal to the anchor's FIRST or LAST character. (A built-in indexOf() compares
   *     more than one character only where the text matches the pattern's first character,
   *     for a simple search, or its last one, for a Boyer-Moore-Horspool search; either
   *     way at most the anchor's length there.) So "aaa…" searched for "aaa…ab" or
   *     "baa…aa" costs its real price, while normal text, where most characters are not
   *     the anchor's first or last one, costs little;
   *   - at every place the anchor is found: SEARCH_STEP_COST, plus SEARCH_COMPARE_COST per
   *     character of the quote, for comparing the rest of the quote there.
   * @param {string} text
   * @param {string} quote
   * @param {{ left: number, exhausted: boolean } | null} [budget]
   * @param {Map<number, number> | null} [counts]  charCounts(text), if already made
   * @returns {boolean}
   */
  containsWords(text, quote, budget = null, counts = null) {
    return this.findWords(text, quote, budget, counts) !== -1;
  },

  /**
   * containsWords(), returning WHERE the first match starts (-1: none). With `map`
   * (normalizeMapped() of the text), a removed hyphen counts as a word boundary, and a
   * match must also start and end on the edge of a
   * cluster: a match that begins or ends inside the letters one input character became
   * ("3" out of "⅓", which NFKC makes "1⁄3") has no exact place in the paper's own text,
   * so it does not count.
   * @param {string} text
   * @param {string} quote
   * @param {{ left: number, exhausted: boolean } | null} [budget]
   * @param {Map<number, number> | null} [counts]
   * @param {{ starts: Int32Array, breaks: Uint8Array } | null} [map]
   * @returns {number}
   */
  findWords(text, quote, budget = null, counts = null, map = null) {
    if (quote === "" || budget?.exhausted) return -1;
    // First and last CHARACTER (a code point: an emoji or a rare letter is two UTF-16 units).
    const checkBefore = this.IN_WORD_RE.test(String.fromCodePoint(quote.codePointAt(0)));
    const checkAfter = this.IN_WORD_RE.test([...quote.slice(-2)].pop());
    // Search for the quote's first SEARCH_ANCHOR characters, then compare the rest at each
    // hit. A JavaScript engine's search for a pattern can take up to (text length × pattern
    // length) steps on repetitive text; a short anchor keeps that factor small, and every
    // hit is a step of this loop, so the budget sees the real work.
    const anchor = quote.length > this.SEARCH_ANCHOR ? quote.slice(0, this.SEARCH_ANCHOR) : quote;
    if (budget) {
      const charCounts = counts ?? this.charCounts(text);
      const first = anchor.charCodeAt(0);
      const last = anchor.charCodeAt(anchor.length - 1);
      const edges = (charCounts.get(first) ?? 0) + (last === first ? 0 : charCounts.get(last) ?? 0);
      if (this.charge(budget, text.length + anchor.length * edges + (counts ? 0 : text.length * this.SEARCH_COUNT_COST))) {
        return -1;
      }
    }
    let from = 0;
    for (;;) {
      const at = text.indexOf(anchor, from);
      if (at === -1) return -1;
      if (budget && this.charge(budget, this.SEARCH_STEP_COST + quote.length * this.SEARCH_COMPARE_COST)) return -1;
      // slice + === rather than startsWith(): engines compare two strings as one block of
      // memory, which is many times faster on long quotes.
      if (anchor !== quote && text.slice(at, at + quote.length) !== quote) {
        from = at + 1;
        continue;
      }
      const end = at + quote.length;
      if (map && !this.onClusterEdges(map, at, end)) {
        from = at + 1;
        continue;
      }
      // A hyphen the normaliser removed between two letters ("Heat-related" became
      // "Heatrelated", map.breaks) is a word boundary too (ADR-0024 Amendment 2): "related
      // mortality" is found in "Heat-related mortality", while "heat" is still not found in
      // "wheat".
      const badBefore = checkBefore && at > 0 && !(map && map.breaks[at]) &&
        this.inWordNeighbour([...text.slice(Math.max(0, at - 2), at)].pop());
      const badAfter = !badBefore && checkAfter && end < text.length && !(map && map.breaks[end]) &&
        this.inWordNeighbour(String.fromCodePoint(text.codePointAt(end)));
      if (!badBefore && !badAfter) return at;
      from = at + 1;
    }
  },

  /**
   * Whether [at, end) of a normalised text starts and ends on cluster edges: two
   * neighbouring units with the same input start came from the same cluster.
   * @param {{ starts: Int32Array }} map
   * @param {number} at
   * @param {number} end
   * @returns {boolean}
   */
  onClusterEdges(map, at, end) {
    const { starts } = map;
    return (at === 0 || starts[at] !== starts[at - 1]) && (end >= starts.length || starts[end] !== starts[end - 1]);
  },

  /**
   * Whether a neighbouring character of a match breaks the word boundary: it is a letter,
   * digit or combining mark of a script that puts spaces between words.
   * @param {string} char  one code point
   * @returns {boolean}
   */
  inWordNeighbour(char) {
    return this.IN_WORD_RE.test(char) && !this.NO_SPACE_SCRIPT_RE.test(char);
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
   * An ISO time as setDecision() in ai-runs-model.js requires it: the toISOString() shape,
   * and a real date (Date.parse alone also reads loose text such as "yesterday" in some
   * engines, and the pattern alone allows month 13).
   * @param {unknown} value
   * @returns {boolean}
   */
  isIsoTime(value) {
    return typeof value === "string" && this.ISO_DATE_PATTERN.test(value) && Number.isFinite(Date.parse(value));
  },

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
   * @param {string} now  ISO time of the click (isIsoTime(); otherwise "bad-time")
   * @returns {{ ok: true, suggestion: Suggestion } | { ok: false, error: string }}
   */
  decide(suggestion, action, now) {
    if (!this.isSuggestion(suggestion)) return { ok: false, error: this.ERR_BAD_SUGGESTION };
    if (!this.isIsoTime(now)) return { ok: false, error: this.ERR_BAD_TIME };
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
   * suggestions?"). `bulkAcceptable` is how many "Accept all verified" accepts (pending,
   * verified and passing the bulk rule of canBulkAccept()); the confirmation shows that
   * number.
   * @param {{ suggestions: Suggestion[] }} paper
   * @returns {{ pending: number, verifiedPending: number, bulkAcceptable: number }}
   */
  pendingCounts(paper) {
    const list = this.paperSuggestions(paper);
    let pending = 0;
    let verifiedPending = 0;
    let bulkAcceptable = 0;
    for (const s of list) {
      if (!this.isSuggestion(s) || s.decision !== "pending") continue;
      pending++;
      if (s.verified === true) verifiedPending++;
      if (this.canBulkAccept(s)) bulkAcceptable++;
    }
    return { pending, verifiedPending, bulkAcceptable };
  },

  /**
   * Whether "Accept all verified" accepts this suggestion (ADR-0024 Amendment 2): it can be
   * accepted, and its normalised quote
   *   - has at least LIMITS.bulkAcceptMinWordChars letters or digits (punctuation and
   *     spaces do not count, so a row of dots with a page number is not enough);
   *   - has at least LIMITS.bulkAcceptMinWords words (BULK_WORD_RE: 3 or more letters in a
   *     row, so a citation such as "et al., 2020; Smith" has one);
   *   - is not a web address or DOI (LINK_RE), and not mostly digits (more than half of its
   *     letters and digits are digits: "312 456 789 1011").
   * Short or odd verified quotes ("n = 120") can be real evidence, but prove less, so they
   * are accepted one by one only.
   * @param {Suggestion} suggestion
   */
  canBulkAccept(suggestion) {
    if (!this.canAccept(suggestion) || typeof suggestion.quote !== "string") return false;
    const norm = this.normalizeQuote(suggestion.quote);
    const wordChars = this.wordCharCount(norm);
    if (wordChars < this.LIMITS.bulkAcceptMinWordChars) return false;
    if ((norm.match(this.BULK_WORD_RE)?.length ?? 0) < this.LIMITS.bulkAcceptMinWords) return false;
    if (this.LINK_RE.test(norm)) return false;
    return (norm.match(this.DIGIT_RE)?.length ?? 0) * 2 <= wordChars;
  },

  /**
   * "Accept all verified in this paper" (spec Q10): every PENDING, VERIFIED suggestion whose
   * quote passes the bulk rule (canBulkAccept()) is accepted. Unverified ones, ones the bulk
   * rule leaves out and already decided ones are left as they are.
   * @template {{ suggestions: Suggestion[] }} P
   * @param {P} paper
   * @param {string} now
   * @returns {{ ok: true, paper: P, changed: number } | { ok: false, error: string }}
   */
  acceptAllVerified(paper, now) {
    return this.bulk(paper, now, (s) => this.canBulkAccept(s), "accepted");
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
    if (!this.isIsoTime(now)) return { ok: false, error: this.ERR_BAD_TIME };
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

// Frozen (shallow, plus the nested constant objects above): no other script can change these
// rules or constants at runtime, by mistake or on purpose. Methods still work, since they
// only read `this`. The patterns are getters that make a new RegExp on every read (see the
// note at "Normaliser"), so nothing outside can change the ones this file uses.
Object.freeze(TabellifyAiSuggestions);
