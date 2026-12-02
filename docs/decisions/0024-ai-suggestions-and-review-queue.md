# ADR-0024: AI suggestions, their verification, and the review queue (`ai-runs.json`)

- **Status:** Accepted (owner, 2026-11-18)
- **Date:** 2026-11-18
- **Deciders:** Antonio Smith (owner), Claude (architect, drafted)
- **Amended:** Amendment 1 (2026-12-02, owner-approved): quote verification rules (§3.3,
  §4) and two `ai-runs.json` schema 1 additions (§1). See the section "Amendment 1" below.
  Amendment 2 (2026-12-02, owner-approved): the stored quote is the paper's own text (§3.3),
  the bulk-accept rule (replaces A1.1's 15-character rule), hyphens as word boundaries
  (A1.1 rule 3), and the paper error `detail` field in `ai-runs.json` schema 1 (§1). See the
  section "Amendment 2" below.
- **Related:** ADR-0012 (Accepted: Tabellify's JSON files, write pattern, validation, limits),
  ADR-0018 (Accepted: saved tables; the same store pattern), ADR-0016 (codebook schema 2; not
  changed here), ADR-0021 (providers), ADR-0023 (what is sent), ADR-0025 (library writes, a
  later phase), ADR-0026 (prompt injection), Feature 010 spec `docs/features/010-ai-fill.md`
  (phase 010b).

## Context

The owner's goal is "build backwards": the AI fills the table, and the table's cells become
highlights in the papers. Writing to the Zotero library is risky and is a later phase
(ADR-0025). The owner's v2 note asks for a **review queue** where the owner approves each
change. So phase 010b keeps AI results **outside the library**: as suggestions the user
accepts or rejects inside Tabellify.

A model can be wrong in three ways that matter here:
1. It names a column that is not in the codebook.
2. It "quotes" a sentence that is not in the paper (a hallucination), or puts it on the wrong
   page.
3. A paper contains hidden text that tells the model to do something else (prompt injection,
   ADR-0026 §4).

This ADR decides a **new storage format** (CLAUDE.md rule 7) and the rules every suggestion
must pass before the user sees it.

### Background for a JavaScript learner
- **Suggestion**: one proposed table cell with evidence: "paper 3, column *Heat index*, page 4,
  quote '…'". It is data in Tabellify's file, not a Zotero item.
- **Review queue**: a list of suggestions with Accept and Reject buttons.
- **Verified quote**: Tabellify searches the paper's own text for the quote (after tidying
  spaces, hyphenation and ligatures) and only marks it verified if it is found on the page the
  model named (or on a neighbouring page; the page is then corrected).

## Decision

### 1. File `ai-runs.json` (schema version 1) under ADR-0012
Path `<data dir>/tabellify/ai-runs.json`, with `.tmp` and `.bak`, written only by a new
`src/content/ai-runs-store.js` (write-guard entry, "IOUtils write"), with the ADR-0012 rules:
atomic write, `revision` check against other tabs, strict validation, a damaged or newer file is
never overwritten, size check with `IOUtils.stat` before parsing (ADR-0012 amendment).

```json
{
  "schemaVersion": 1,
  "revision": 3,
  "nextId": 41,
  "hints": { "Heat index": "Any heat metric that combines temperature and humidity." },
  "runs": [
    {
      "id": "r1",
      "createdAt": "2026-12-01T10:02:00.000Z",
      "provider": "anthropic",
      "model": "<model id as sent>",
      "collectionKey": "1/ABCD2345",
      "codebookId": "c1",
      "tags": ["Heat index", "Temperature", "Hospitalization"],
      "status": "complete",
      "usage": { "inputTokens": 182000, "outputTokens": 9100 },
      "papers": [
        {
          "itemKey": "EFGH6789",
          "attachmentKey": "PDFK2345",
          "status": "done",
          "suggestions": [
            {
              "id": "s7",
              "tag": "Heat index",
              "quote": "Heat index was computed from daily maximum temperature and relative humidity.",
              "pageIndex": 3,
              "verified": true,
              "decision": "accepted",
              "decidedAt": "2026-12-01T10:20:00.000Z",
              "annotationKey": null
            }
          ]
        },
        { "itemKey": "JKLM2345", "attachmentKey": null, "status": "skipped", "reason": "no-pdf", "suggestions": [] }
      ]
    }
  ]
}
```
- `status` of a run: `complete`, `partial` (some papers failed), `cancelled`, `failed`.
- `status` of a paper: `done`, `skipped` (with `reason`: `no-pdf`, `no-text`, `too-many-pages`,
  `too-large`), `error` (with `reason`: `auth`, `rate-limit`, `spend-limit`, `network`,
  `bad-output`, `cancelled`).
- `pageIndex` is 0-based (Zotero's annotation positions use `pageIndex`); the UI shows
  `pageIndex + 1` as "p. 4" (the PDF's printed page label may differ; shown as is when known).
- `decision`: `pending`, `accepted`, `rejected`.
- `annotationKey`: always `null` in 010b; filled only by ADR-0025's writer (010d) or by 010c's
  match (§6).
- `hints` (question 4 below; spec Q12): optional text per tag name, sent with the tag list (ADR-0023 §1).
  Stored here, **not** in `codebooks.json`, so the Accepted codebook schema (ADR-0016) is not
  changed.
- **Not stored:** the API key, prompts, raw responses, paper text beyond the quotes.

### 2. Limits (pure, checked before every write; refused with a message naming the limit)
| Limit | Value |
|---|---|
| Runs kept | 50 (the user deletes old runs; no automatic deletion) |
| Papers per run | 100 (the run limit itself is ADR-0026 §2; this is the file limit) |
| Suggestions per paper | 200 |
| Quote length | 1,000 characters (longer quotes are refused, not cut) |
| Hint length | 500 characters per tag; 300 hints |
| Whole file | 20,000,000 characters of JSON (as ADR-0018); `IOUtils.stat` cap 60,000,000 bytes |

### 3. Every suggestion is checked before it is stored
Pure function `TabellifyAiSuggestions.check(response, context)` in
`src/content/ai-suggestions-model.js` (no Zotero globals, tested in Node):
1. The response must parse as JSON of the agreed shape (ADR-0021 §5), under 1 MB of text.
   Anything else → paper `error` / `bad-output`, nothing stored for that paper.
2. `tag` must be exactly one of the run's tag names (same identity rule as Zotero: trim + NFC,
   case-sensitive). Unknown tags are dropped and counted ("2 suggestions named columns that are
   not in the codebook").
3. `quote` must be 1–1,000 characters and must be found in the text that was sent for that
   paper, after normalising both sides (whitespace runs → one space, soft hyphens and
   end-of-line hyphenation removed, ligatures `ﬁ ﬂ ﬀ ﬃ ﬄ` expanded, curly quotes and dashes
   folded, Unicode NFKC). Found on the named page → `verified: true`. Found on another page →
   `verified: true` and `pageIndex` corrected. Not found → `verified: false`.
4. `page` must be an integer within the paper's page count; otherwise it is ignored and the
   quote search decides the page.
5. Exact duplicates (same tag, same normalised quote) are merged.
**Unverified suggestions are shown, marked "Quote not found in paper", and cannot be
accepted.** (They show the user what the model claimed; they are never written anywhere in
the library.)

### 4. Review queue behaviour
- The queue lists, per paper, its suggestions grouped by column, with the quote, "p. N",
  **Show in PDF** (opens Zotero's reader at that page, read-only, spec 010b), **Accept**,
  **Reject**, and **Undo** for a decision. Keyboard: every button is a real `button`.
- Bulk actions (spec Q10): "Accept all verified in this paper" and "Reject all
  remaining in this paper", each with an inline confirmation.
- **All text from the model or the paper is rendered with `textContent` only**, never
  `innerHTML` (ADR-0026 §4); long quotes are clamped visually with a "More" toggle.

### 5. How accepted suggestions show in the table (spec Q11)
- The per-paper table (F005c/F006) gains a **view option** "Show accepted AI suggestions".
  When on, a cell with no real Zotero tag but an accepted suggestion shows a distinct "AI"
  marker (design token colour, plus text for screen readers), never the normal ✓.
- Real tags always win: a cell with a real tag shows ✓ as today.
- k/M counts and the tag monitor count **real tags only**. AI cells never change the codebook
  progress ("Tags used 4/15").
- CSV export (F008) gets an option "Include accepted AI suggestions" (off by default); when
  on, those cells are written as `AI` (not `✓`) so a reader of the CSV can tell them apart.
  Saved tables (ADR-0018) snapshot what is shown, including `AI` cells, only if the option was
  on when saving (snapshot schema change: deferred; until then, saved tables ignore AI cells).

### 6. Link to the library in later phases
- **010c (assisted highlighting):** when Zotero's Notifier reports a new manual tag on an
  annotation (`add` `item-tag`, verified row) whose tag equals an accepted suggestion's tag and
  whose highlight text contains the normalised quote, Tabellify stores that annotation's key in
  `annotationKey` and marks the suggestion "Highlighted". Tabellify writes nothing to the
  library in 010c.
- **010d (AI highlights):** ADR-0025 decides how Tabellify itself creates the annotation and
  fills `annotationKey`.

## Amendment 1 (2026-12-02, owner-approved)

The owner decided spec 010 questions Q21–Q24 on 2026-12-02, choosing the recommended option
each time (Q22 and Q23 are recorded here; Q21 in ADR-0026, Q24 in ADR-0021). The decision
above stands; these points change or add to it. `schemaVersion` stays **1**, because no
`ai-runs.json` exists yet on any computer (nothing to migrate).

### A1.1 When a quote counts as verified (changes §3.3 and §4)

**Why.** A paper can contain text that tries to steer the model (prompt injection, ADR-0026
§5). Without these rules, such text could make the model return very short "quotes" (one
letter, a common word, part of a word) that are trivially found somewhere in the paper, so
they would be marked verified and could then be accepted in bulk. At the same time, short
real evidence such as a statistic (`n = 120`) must stay acceptable.

**Normalisation additions (both sides, as in §3.3).**
- The directional marks U+200E (left-to-right mark), U+200F (right-to-left mark) and U+061C
  (Arabic letter mark) are **removed**, like the zero-width characters (U+200B–U+200D,
  U+2060, U+FEFF) and the soft hyphen.
- A quote that contains a bidirectional embedding, override or isolate (U+202A–U+202E,
  U+2066–U+2069) or any other control character is **invalid**: it is not stored and is
  counted with the other invalid entries. Tab, line feed and carriage return are whitespace,
  not "other control characters"; they are folded to one space as before. (Teaching note:
  these invisible characters can make the text shown on screen differ from the text
  stored, so a quote containing them cannot be trusted as evidence.)

**A suggestion is verified only if all three hold:**
1. Its normalised quote is found in the normalised text that was sent for that paper (as
   before: on the named page, or on another page with `pageIndex` corrected).
2. The normalised quote contains **at least 3 letter-or-digit characters** (Unicode
   `\p{L}` or `\p{N}`; spaces and punctuation do not count). `n = 120` has 4 and passes;
   `p.` has 1 and does not.
3. The match lies on **word boundaries**: at each end of the quote whose edge character is
   a letter, digit or combining mark (`\p{L}`, `\p{N}`, `\p{M}`), the neighbouring character
   of the sent text just outside the match must not be a letter, digit or mark. So `heat`
   is not verified by the text "wheat", but `120` is verified by "n = 120." The check is
   **skipped** at an end where that neighbouring character belongs to a script written
   without spaces between words: Han, Hiragana, Katakana, Thai, Lao, Khmer or Myanmar. One
   occurrence that passes is enough.

A suggestion that fails rule 2 or 3, or is not found, is shown but cannot be accepted (as
§3 says for unverified suggestions); its label follows `checkState` (A1.2).

**Accepting (changes §4).**
- A verified suggestion can always be accepted **one by one** with its own **Accept** button,
  whatever its length.
- **"Accept all verified in this paper" skips verified suggestions whose normalised quote
  is shorter than 15 characters**; they stay `pending` and must be accepted one by one.
  *(Replaced by Amendment 2 §A2.2.)*

### A1.2 `ai-runs.json` schema 1 additions (changes §1)

**(a) New paper error reason `bad-request`.** The `error` reasons become `auth`,
`rate-limit`, `spend-limit`, `network`, `bad-request`, `bad-output`, `cancelled`.
`bad-request` means "The provider refused the request, for example an unknown model ID"
(an HTTP 400 other than the spend-limit message, a 404, or another status Tabellify does not
know; ADR-0026 §4). It **stops the run**, because the next paper would fail the same way.
The same reason is used when a request was **never sent** because Tabellify found it
malformed before sending; the paper's `detail` (for example `not-sent`) tells the two cases
apart. *(Wording replaced by Amendment 2 §A2.4: `detail` is an optional field from a fixed
list of codes.)*

**(b) New per-suggestion field `checkState`.** One of:

| `checkState` | Meaning | `verified` | Review queue shows (wording final in `tabellify.ftl`) |
|---|---|---|---|
| `found` | Quote found; the text had page breaks, so the page was checked (and corrected if needed) | `true` | "p. N" |
| `found-page-unchecked` | Quote found; the text had no page breaks, so the page is the model's | `true` | "p. N (not checked)" |
| `not-found` | Quote not found in the sent text, or found only inside other words (A1.1 rule 3) | `false` | "Quote not found in paper" |
| `too-short` | Fewer than 3 letters or digits (A1.1 rule 2) | `false` | a "too short to check" label |
| `not-checked` | Verification stopped by the search work / text size limit before this quote was decided | `false` | a "not checked" label |

- `verified` **stays** in the file and must equal "`checkState` starts with `found`". The
  strict validation (§1, ADR-0012) refuses a suggestion where the two disagree, or where
  `checkState` is missing or not one of the five values.
- The review queue's label follows `checkState`, never `verified` alone.
- This answers spec Q22 per suggestion (spec option a, extended), so "page not checked"
  survives saving and restarting.

Example suggestion with the new field:
```json
{
  "id": "s7",
  "tag": "Heat index",
  "quote": "Heat index was computed from daily maximum temperature and relative humidity.",
  "pageIndex": 3,
  "checkState": "found",
  "verified": true,
  "decision": "accepted",
  "decidedAt": "2026-12-01T10:20:00.000Z",
  "annotationKey": null
}
```

### A1.3 Consequences of this amendment
- **Easier:** trivial or mid-word "quotes" can no longer be verified, nor bulk-accepted;
  stored runs keep why a quote is unverified and whether its page was checked.
- **Harder:** the checker needs Unicode property tests (`\p{L}`, `\p{N}`, `\p{M}`,
  `\p{Script=…}` in JavaScript regular expressions with the `u` flag) and unit tests for
  each rule, including a Japanese or Thai fixture for the skipped boundary check.
- **Riskier:** a real quote that starts or ends in the middle of a word (the model cut a
  word) now shows "Quote not found in paper"; the user can still highlight it by hand
  (010c).
- **Follow-up:** spec 010 AC19 (updated wording); developer changes
  `src/content/ai-suggestions-model.js` and `src/content/ai-runs-model.js`
  (`ERROR_REASONS`, `checkState` validation); security-auditor re-checks the checker.

## Amendment 2 (2026-12-02, owner-approved)

The owner made four decisions on 2026-12-02 in the Claude Code session, after the final
review of the Amendment 1 build, choosing the recommended option each time. The decision
above and Amendment 1 stand, except where this section says it replaces a point.
`schemaVersion` stays **1**, because no `ai-runs.json` exists yet on any computer.

### A2.1 The stored and shown quote is the paper's own text (changes §3.3)

**Rule.** Verification is unchanged: the model's quote and the sent text are normalised
(§3.3, A1.1) and searched as before, with the A1.1 rules (and A2.3). **After a match**,
Tabellify maps the match back to the **original text that was sent** for that page (or for
the whole paper, when the text has no page breaks) and stores that **slice of the original
characters** (not normalised) as the suggestion's `quote`. The model's own string is not
stored for a verified suggestion and is never shown for one.

- **Mapping.** Normalising changes lengths (a ligature `ﬁ` becomes two letters, a
  line-break hyphen and the line break vanish, a run of spaces becomes one), so the checker
  keeps, for each character of the normalised text, the position of the original character
  it came from. The slice runs from the original position of the first matched character to
  the end of the original character of the last matched one. (Teaching note: this is an
  "offset map", an array where entry *i* says "normalised character *i* came from original
  character *j*".)
- **If the slice cannot be mapped** (for example the match starts or ends in the middle of
  what was one original character, such as the `i` of an expanded `ﬁ`), the suggestion is
  **`not-found`** (`verified: false`).
- **Length.** The 1–1,000 character limit (§2, §3.3) still applies to the model's string
  before the search, and **also applies to the stored slice**. A slice longer than 1,000
  characters (possible, because the original text can hold extra spaces and line breaks) is
  refused like any over-long quote (§2: refused, not cut): it is not stored and is counted
  with the other invalid entries.
- **Unverified suggestions** (`not-found`, `too-short`, `not-checked`) have no slice; they
  keep the model's string, as before, so the user sees what the model claimed (§3).
- **Duplicates** (§3.5) are still found by comparing normalised quotes.

**Consequence.** What the user accepts is **word for word in the PDF's text** as Zotero
extracted it. Example: the model writes `10⁵`, the paper's text has `105` (the extraction
lost the superscript); the two match after NFKC normalisation, and the review queue shows
**`105`**, because that is what the paper's text says. This also fixes the display of
**merged compounds**: the normaliser turns `heat-related` (and `heat-` at a line end plus
`related`) into `heatrelated` for comparison; the stored slice shows the paper's own
`heat-related`, with its hyphen.

**Open point (not decided; for the owner or the security-auditor).** Today the checker
removes invisible format characters from a stored quote (except ZWNJ and ZWJ) and refuses a
quote that contains bidi embeddings, overrides, isolates or other control characters
(A1.1). Should the stored slice get the same treatment (invisible format characters
removed; a slice containing a refused character → `not-found`)? *Recommended: yes*: it
changes no visible letter and keeps A1.1's rule that what is shown on screen equals what is
stored. Until decided, the developer applies the existing stored-quote cleaning to the slice
and records the choice in the PR.

### A2.2 Bulk accept (replaces A1.1 "Accepting", second bullet)

"Accept all verified in this paper" accepts a suggestion only if **all** of these hold;
every other suggestion stays `pending`:
1. It is verified (`checkState` is `found` or `found-page-unchecked`).
2. Its normalised quote contains **at least 10 letter-or-digit characters** (Unicode
   `\p{L}` or `\p{N}`).
3. Its normalised quote contains **at least 2 word tokens**. A word token is a maximal run
   of letter, digit or combining-mark characters (`\p{L}`, `\p{N}`, `\p{M}`); a hyphen
   separates tokens (A2.3), so `heat-related` is 2 tokens.
4. It is **not mostly a web address, DOI or number**, that is, none of these is true of the
   normalised quote:
   - it contains `://`;
   - it contains `doi.org` (letters compared without regard to case);
   - it contains a DOI prefix, matching the regular expression `/\b10\.\d{4,}\//u`
     (`10.` then at least four digits then `/`);
   - digits (`\p{N}`) make up **more than half** of its letter-or-digit characters.

Individual **Accept** is unchanged: any verified suggestion can be accepted one by one.

Examples: `Heat index was computed from daily maximum temperature` passes; `n = 120` (4
letters or digits) and `p < 0.001` are skipped; `https://doi.org/10.1000/xyz123` is
skipped; `Table 2, 1995–2004, 12.4%` (5 letters, 13 digits) is skipped.

**Consequence.** A sentence in a script written without spaces (Japanese, Chinese, Thai) is
usually one word token, so it is never bulk-accepted; the user accepts it one by one.

### A2.3 Hyphens are word boundaries (changes A1.1 rule 3)

In the word-boundary check, a **hyphen** in the paper's text counts as a word boundary.
This covers both:
- a hyphen that stays in the normalised text (next to a digit, as in `COVID-19`); it is not
  a letter or digit, so it was already a boundary; and
- a hyphen that **normalisation removed** (§3.3 hyphenation step: `heat-related`,
  `heat-` + line break + `related`, `hospital-\nization`). The checker remembers each
  position where it removed such a hyphen and treats that position as a boundary.

So `related mortality rose` is verified in the paper text `Heat-related mortality rose`,
and `Heat` is verified at the start of it. A side effect: a quote that starts or ends at the
seam of a word that was only split by end-of-line hyphenation (`hospital` in
`hospital-\nization`) is also verified; that is accepted, because the hyphen is really in the
paper's text and the stored slice (A2.1) shows it.

### A2.4 Paper error `detail` in `ai-runs.json` schema 1 (replaces A1.2(a)'s last sentence)

A paper with `status: "error"` may carry an optional field **`detail`**: one code from the
fixed list below. It is **never text from the provider** (no error message, no body). The
strict validation (§1, ADR-0012) **refuses any other value**, a `detail` that is not a
string, and a `detail` on a paper whose status is not `error`.

The list is exactly the `detail` values that `TabellifyAiProvider.nextStep()` in
`src/content/ai-provider-model.js` produces for a paper error (read 2026-12-02), grouped by
the `reason` they come with:

| `reason` | Allowed `detail` codes | Meaning |
|---|---|---|
| `auth` | `auth` | The provider rejected the key (401/403) |
| `rate-limit` | `retry-after-too-long`, `retries-exhausted` | The provider asked to wait too long, or the retries ran out |
| `spend-limit` | `spend-limit` | Spend cap or usage limit reached |
| `network` | `network`, `overloaded`, `server`, `timeout` | No answer, provider overloaded (529) or failing (5xx) after retries, or the 120 s timeout |
| `bad-request` | `bad-request`, `not-sent`, `not-sent:bad-url`, `not-sent:invalid-request` | The provider refused the request (400 other than the spend-limit text, 404, or an unknown status); or Tabellify refused to send it (`not-sent…`, nothing left the computer) |
| `bad-output` | `bad-output`, `cut-off`, `refused`, `too-large` | Unreadable answer, answer cut off at the output limit, the model refused, or the answer was over 1 MB |
| `cancelled` | `cancelled` | The user pressed Cancel or closed the tab |

Notes:
- `http-400` / `http-404` are **not** in the list, because the code today gives both (and
  any unknown status) the same detail `bad-request`. Telling them apart would be a code
  change in `classifyHttpError()` plus a further amendment.
- `estimate-exceeded` (from `earlyStop()`) is **not** a paper detail: the 50% early stop
  happens between papers, so no paper is in error. How the run record shows that stop is
  not decided here (open point for T11).
- *Recommended, not decided:* the store also refuses a `detail` that belongs to a different
  `reason` than the paper's (the table's rows). Owner to confirm.

Example: `{ "itemKey": "EFGH6789", "attachmentKey": "PDFK2345", "status": "error",
"reason": "bad-request", "detail": "not-sent:bad-url", "suggestions": [] }`.

### A2.5 Consequences of this amendment
- **Easier:** the user sees and accepts the paper's exact words, never the model's
  rewording; bulk accept can no longer sweep in short fragments, addresses, DOIs or tables
  of numbers; compound words split by a hyphen are found; stored errors say why, without
  provider text.
- **Harder:** the checker needs an offset map from normalised to original text (NFKC can
  change several characters at once, so the map must be built per character or per
  combining sequence, with unit tests for ligatures, superscripts and line-break hyphens);
  more unit tests for the bulk rule and the `detail` validation.
- **Riskier:** a real quote whose match cannot be mapped back now shows "Quote not found in
  paper"; the user can still highlight it by hand (010c).
- **Follow-up:** spec 010 AC19 and AC26 (updated wording); developer changes
  `src/content/ai-suggestions-model.js` (slice, bulk rule, hyphen boundary) and
  `src/content/ai-runs-model.js` (`detail` validation), with their unit tests;
  security-auditor re-checks the checker and the store.

## Alternatives considered

| Option | Pros | Cons |
|---|---|---|
| **A. Suggestions in Tabellify's own file, user reviews, no library writes (recommended for 010b)** | Library untouched; every AI claim is checked and reviewable; works in read-only group libraries; easy to throw away (delete a run) | Accepted cells are not in Zotero (not synced, not visible in the reader) until 010c/010d |
| B. Write tags/annotations straight away, review afterwards in Zotero | One step | First library write with no review; mistakes land in synced data; creating annotations is not undoable in Zotero 10 (Z10 guide). Rejected for 010b |
| C. Keep suggestions only in memory | No new file | A 30-paper run costs money; losing results on tab close is unacceptable |
| D. Store suggestions inside `tables.json` | One file fewer | Runs are not tables; a run can serve several tables; mixing concerns (ADR-0014/0018 rejected the same idea) |
| E. Hints in `codebooks.json` (schema 3) | Hints sit with the tags they explain | Changes an Accepted schema for an AI-only feature; can be moved later with a migration |
| F. Trust the model's quotes (no local check) | Simpler | Hallucinated quotes would reach the table and later the PDF. Rejected |

## Consequences
- **Easier:** the owner can try AI fill on real collections with zero library risk; every claim
  carries its evidence; results survive restarts.
- **Harder:** a fourth schema-versioned file, a fifth write-guard entry, and a normaliser that
  must be good enough for real PDFs (unit tests with ligatures, hyphenation, two-column text).
- **Riskier:** the file holds quotes from papers (a second copy of text already in the library;
  privacy note as ADR-0018 §7). The normaliser can miss real quotes (false "not found"): the
  user then highlights by hand (010c).
- **Follow-up:** spec 010b tasks; security-auditor reviews the validator (model output is
  untrusted input to a privileged document) and the renderer; docs pass.
- **Revisit when:** saved tables should keep AI cells (snapshot schema 2); hints should move to
  the codebook; runs grow past the limits.

## Open questions for the owner
1. Approve `ai-runs.json` (schema 1) as above? *Recommended: yes.*
2. Unverified quotes visible but not acceptable? *Recommended: yes.*
3. AI cells shown with an "AI" marker, never counted as real tags? *Recommended: yes.*
4. Hints stored in `ai-runs.json`, not in the codebook? *Recommended: yes.*
