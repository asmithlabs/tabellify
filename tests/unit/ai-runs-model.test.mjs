// Feature 010b AC26 (ADR-0024 §1–§2): unit tests for the pure AI runs model
// (src/content/ai-runs-model.js): strict validation, migration (copy), size limits, and the
// edits (add run, save paper, finish run, set decision, hints, delete run).
//
// The model is a classic browser script (no import/export). Node runs it in an empty
// node:vm sandbox. The sandbox has no Zotero, window, document, IOUtils, PathUtils or clock
// wrapper, so loading it proves the model needs none of them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({});
const modelFile = join(contentDir, "ai-runs-model.js");
vm.runInContext(readFileSync(modelFile, "utf8"), sandbox, { filename: modelFile });
const M = sandbox.TabellifyAiRuns;

// Objects made inside the sandbox have other prototypes; compare as plain JSON values.
const plain = (v) => JSON.parse(JSON.stringify(v));
const NOW = "2026-12-01T10:02:00.000Z";
const LATER = "2026-12-01T10:20:00.000Z";

/** Deep-freeze test inputs: any attempt by the model to change them throws (strict mode). */
function frozen(value) {
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) frozen(v);
    Object.freeze(value);
  }
  return value;
}

/** The example file of ADR-0024 §1 (with a placeholder model ID). */
function sample() {
  return {
    schemaVersion: 1,
    revision: 3,
    nextId: 41,
    hints: { "Heat index": "Any heat metric that combines temperature and humidity." },
    runs: [
      {
        id: "r1",
        createdAt: NOW,
        provider: "anthropic",
        model: "example-model-1",
        collectionKey: "1/ABCD2345",
        codebookId: "c1",
        tags: ["Heat index", "Temperature", "Hospitalization"],
        status: "complete",
        usage: { inputTokens: 182000, outputTokens: 9100 },
        papers: [
          {
            itemKey: "EFGH6789",
            attachmentKey: "PDFK2345",
            status: "done",
            suggestions: [
              {
                id: "s7",
                tag: "Heat index",
                quote: "Heat index was computed from daily maximum temperature and relative humidity.",
                pageIndex: 3,
                checkState: "found", verified: true,
                decision: "accepted",
                decidedAt: LATER,
                annotationKey: null,
              },
            ],
          },
          { itemKey: "JKLM2345", attachmentKey: null, status: "skipped", reason: "no-pdf", suggestions: [] },
        ],
      },
    ],
  };
}

const RUN = { provider: "openai", model: "example-model-2", collectionKey: "1/ABCD2345", codebookId: "c1", tags: ["A", "B"] };

/** Empty data with one fresh run ("r1"). */
function withRun() {
  const r = M.addRun(M.emptyData(), RUN, NOW);
  assert.equal(r.ok, true);
  return r.data;
}

/** Mutate a copy of sample() and check that validate rejects it. */
function rejects(mutate, pattern) {
  const d = sample();
  mutate(d);
  const r = M.validate(d);
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(d).slice(0, 80)}`);
  assert.notEqual(r.newer, true);
  if (pattern) assert.match(r.reason, pattern);
}

// ---------------------------------------------------------------------------------------
// validate / migrate
// ---------------------------------------------------------------------------------------

test("AC26: the ADR-0024 example file is valid and migrate returns an equal, separate copy", () => {
  const raw = frozen(sample());
  assert.deepEqual(plain(M.validate(raw)), { ok: true });
  const copy = M.migrate(raw);
  assert.deepEqual(plain(copy), sample());
  assert.notEqual(copy.runs[0], raw.runs[0]);
  assert.notEqual(copy.runs[0].papers[0].suggestions[0], raw.runs[0].papers[0].suggestions[0]);
  assert.deepEqual(plain(M.validate(M.emptyData())), { ok: true });
});

test("AC26: a newer schemaVersion is reported as newer (never overwritten); other versions are invalid", () => {
  const r = M.validate({ ...sample(), schemaVersion: 2 });
  assert.equal(r.ok, false);
  assert.equal(r.newer, true);
  for (const v of [0, -1, 1.5, "1", null]) rejects((d) => { d.schemaVersion = v; }, /schemaVersion/);
  assert.throws(() => M.migrate({ ...sample(), schemaVersion: 2 }));
});

test("AC26: strict top level — not an object, unknown keys, bad counters, missing parts", () => {
  for (const v of [null, [], "x", 3]) assert.equal(M.validate(v).ok, false);
  rejects((d) => { d.extra = 1; }, /unknown top-level key/);
  rejects((d) => { d.apiKey = "sk-123"; }, /unknown top-level key/);
  rejects((d) => { d.revision = -1; }, /revision/);
  rejects((d) => { d.revision = Number.MAX_SAFE_INTEGER; }, /revision/);
  rejects((d) => { d.nextId = 0; }, /nextId/);
  rejects((d) => { d.nextId = 7; }, /id is not below nextId/);
  rejects((d) => { delete d.hints; }, /hints/);
  rejects((d) => { d.runs = {}; }, /runs is not an array/);
});

test("AC26: strict runs — every field checked; nothing beyond ADR-0024 §1 is accepted", () => {
  rejects((d) => { d.runs[0].prompt = "You are…"; }, /unknown key/);
  rejects((d) => { d.runs[0].rawResponse = "{}"; }, /unknown key/);
  rejects((d) => { d.runs[0].id = "t1"; }, /id is not r<number>/);
  rejects((d) => { d.runs[0].id = "r01"; }, /id is not r<number>/);
  rejects((d) => { d.runs[0].createdAt = "yesterday"; }, /createdAt/);
  rejects((d) => { d.runs[0].provider = "other"; }, /provider/);
  rejects((d) => { d.runs[0].model = "bad model id"; }, /model/);
  rejects((d) => { d.runs[0].model = "x".repeat(101); }, /model/);
  rejects((d) => { d.runs[0].collectionKey = "ABCD"; }, /collectionKey/);
  rejects((d) => { d.runs[0].codebookId = ""; }, /codebookId/);
  rejects((d) => { d.runs[0].tags = ["A", "A"]; }, /repeats/);
  rejects((d) => { d.runs[0].tags = ["A", ""]; }, /empty/);
  rejects((d) => { d.runs[0].status = "running"; }, /status/);
  rejects((d) => { d.runs[0].usage = { inputTokens: 1 }; }, /usage/);
  rejects((d) => { d.runs[0].usage.outputTokens = -1; }, /usage/);
  rejects((d) => { d.runs[0].usage.cost = 3; }, /usage/);
  rejects((d) => { d.runs.push(plain(d.runs[0])); }, /duplicate/);
});

test("AC26: strict papers — status and reason pairs, keys, no suggestions unless done", () => {
  rejects((d) => { d.runs[0].papers[0].text = "the whole paper"; }, /unknown key/);
  rejects((d) => { d.runs[0].papers[0].reason = "no-pdf"; }, /unknown key/);
  rejects((d) => { d.runs[0].papers[1].reason = "auth"; }, /reason is not known for skipped/);
  rejects((d) => { delete d.runs[0].papers[1].reason; }, /reason/);
  rejects((d) => { d.runs[0].papers[1].status = "error"; }, /reason is not known for error/);
  rejects((d) => { d.runs[0].papers[1].status = "pending"; }, /status/);
  rejects((d) => { d.runs[0].papers[0].itemKey = "../x"; }, /itemKey/);
  rejects((d) => { d.runs[0].papers[0].attachmentKey = ""; }, /attachmentKey/);
  rejects((d) => { d.runs[0].papers[1].itemKey = "EFGH6789"; }, /duplicate itemKey/);
  rejects((d) => {
    d.runs[0].papers[1].suggestions.push({ ...d.runs[0].papers[0].suggestions[0], id: "s8" });
  }, /not empty/);
  assert.deepEqual(plain(M.ERROR_REASONS), ["auth", "rate-limit", "spend-limit", "network", "bad-output", "cancelled", "bad-request"]);
  for (const reason of M.ERROR_REASONS) {
    const d = sample();
    d.runs[0].papers[1] = { itemKey: "JKLM2345", attachmentKey: "PDFK9999", status: "error", reason, suggestions: [] };
    assert.equal(M.validate(d).ok, true, reason);
  }
});

test("AC26: strict suggestions — tag in the run, quote length, page, decision rules", () => {
  const s = (d) => d.runs[0].papers[0].suggestions[0];
  rejects((d) => { s(d).extra = 1; }, /unknown key/);
  rejects((d) => { s(d).id = "r7"; }, /id is not s<number>/);
  rejects((d) => { s(d).id = "s41"; }, /below nextId/);
  rejects((d) => { s(d).tag = "Unknown"; }, /tag/);
  rejects((d) => { s(d).quote = ""; }, /quote/);
  rejects((d) => { s(d).quote = "x".repeat(1001); }, /quote/);
  rejects((d) => { s(d).pageIndex = -1; }, /pageIndex/);
  rejects((d) => { s(d).pageIndex = 1.5; }, /pageIndex/);
  rejects((d) => { s(d).verified = "yes"; }, /verified/);
  rejects((d) => { s(d).decision = "maybe"; }, /decision/);
  rejects((d) => { Object.assign(s(d), { checkState: "not-found", verified: false }); }, /unverified suggestion is accepted/);
  // checkState is required, one of the known states, and agrees with verified.
  rejects((d) => { delete s(d).checkState; }, /checkState is not known/);
  rejects((d) => { s(d).checkState = "maybe"; }, /checkState is not known/);
  rejects((d) => { s(d).checkState = "not-found"; }, /verified does not match checkState/);
  rejects((d) => { s(d).verified = false; }, /verified does not match checkState/);
  rejects((d) => { s(d).decidedAt = null; }, /decidedAt/);
  rejects((d) => { s(d).decision = "pending"; }, /decidedAt/);
  rejects((d) => { s(d).annotationKey = "a b"; }, /annotationKey/);
  // Allowed: a 1,000-character quote, an unknown page (null), an annotation key (010c).
  const d = sample();
  Object.assign(s(d), { quote: "x".repeat(1000), pageIndex: null, annotationKey: "ANNO2345" });
  assert.equal(M.validate(d).ok, true);
  // Suggestion IDs are unique over the whole file.
  const two = sample();
  two.runs.push({ ...plain(two.runs[0]), id: "r2" });
  two.runs[1].papers[1].itemKey = "OTHER123";
  assert.match(M.validate(two).reason, /duplicate id/);
});

test("AC26: strict hints — count, length, tag names", () => {
  rejects((d) => { d.hints = []; }, /hints/);
  rejects((d) => { d.hints = { A: "" }; }, /hints/);
  rejects((d) => { d.hints = { A: 3 }; }, /hints/);
  rejects((d) => { d.hints = { A: "x".repeat(501) }; }, /hints/);
  rejects((d) => { d.hints = { " A": "x" }; }, /untrimmed/);
  rejects((d) => { d.hints = Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`T${i}`, "x"])); }, /more than 300/);
  const d = sample();
  d.hints = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`T${i}`, "x".repeat(500)]));
  assert.equal(M.validate(d).ok, true);
});

test("AC26: limits — more than 50 runs, 100 papers or 200 suggestions is invalid", () => {
  rejects((d) => {
    d.nextId = 1000;
    d.runs = Array.from({ length: 51 }, (_, i) => ({ ...plain(d.runs[0]), id: `r${i + 1}`, papers: [] }));
  }, /more than 50 runs/);
  rejects((d) => {
    d.runs[0].papers = Array.from({ length: 101 }, (_, i) => ({
      itemKey: `K${i}`, attachmentKey: null, status: "skipped", reason: "no-pdf", suggestions: [],
    }));
  }, /more than 100 papers/);
  rejects((d) => {
    d.nextId = 1000;
    d.runs[0].papers[0].suggestions = Array.from({ length: 201 }, (_, i) => ({
      ...plain(d.runs[0].papers[0].suggestions[0]), id: `s${i + 1}`,
    }));
  }, /more than 200 suggestions/);
});

test("AC26: no prototype pollution — __proto__ keys stay ordinary keys or are refused", () => {
  // JSON.parse makes "__proto__" an own key, exactly as IOUtils.readJSON does.
  const top = JSON.parse(JSON.stringify(sample()).replace('"revision"', '"__proto__":{"polluted":1},"revision"'));
  assert.match(M.validate(top).reason, /unknown top-level key/);
  const run = JSON.parse(JSON.stringify(sample()).replace('"id":"r1"', '"__proto__":{"polluted":1},"id":"r1"'));
  assert.match(M.validate(run).reason, /unknown key/);
  // A hint for a tag named "__proto__" is an ordinary hint, copied as an own key.
  const hinted = JSON.parse(JSON.stringify(sample()).replace('"hints":{', '"hints":{"__proto__":"a hint",'));
  assert.equal(M.validate(hinted).ok, true);
  const copy = M.migrate(hinted);
  assert.ok(Object.hasOwn(copy.hints, "__proto__"));
  assert.equal(copy.hints["__proto__"], "a hint");
  assert.equal(Object.getPrototypeOf(copy.hints), Object.getPrototypeOf(M.emptyData().hints));
  assert.equal({}.polluted, undefined);
  assert.equal(vm.runInContext("Object.prototype.polluted", sandbox), undefined);
  // "toString" finds nothing (inherited members are never read as hints).
  assert.deepEqual(Object.entries(M.hintsFor(copy, ["__proto__", "toString", "Heat index"])), [
    ["__proto__", "a hint"],
    ["Heat index", "Any heat metric that combines temperature and humidity."],
  ]);
});

test("AC26: checkFileSize refuses data above 20,000,000 characters with a code naming the limit", () => {
  assert.equal(M.LIMITS.fileChars, 20000000);
  assert.deepEqual(plain(M.checkFileSize(sample())), { ok: true });
  assert.deepEqual(plain(M.checkFileSize(sample(), 10)), { ok: false, error: "limit-file", limit: "fileChars" });
});

// ---------------------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------------------

test("addRun: new run r<nextId>, status partial, no papers, zero usage; input unchanged", () => {
  const data = frozen(M.emptyData());
  const r = M.addRun(data, frozen({ ...RUN, tags: [...RUN.tags] }), NOW);
  assert.equal(r.ok, true);
  assert.equal(r.id, "r1");
  assert.equal(r.data.nextId, 2);
  assert.deepEqual(plain(r.data.runs), [{
    id: "r1", createdAt: NOW, provider: "openai", model: "example-model-2", collectionKey: "1/ABCD2345",
    codebookId: "c1", tags: ["A", "B"], status: "partial", usage: { inputTokens: 0, outputTokens: 0 }, papers: [],
  }]);
  assert.deepEqual(plain(data), plain(M.emptyData()));
});

test("addRun: extra fields (the key, a prompt) are never stored; bad fields are refused", () => {
  const r = M.addRun(M.emptyData(), { ...RUN, apiKey: "sk-secret", prompt: "system prompt" }, NOW);
  assert.equal(r.ok, true);
  assert.doesNotMatch(JSON.stringify(r.data), /sk-secret|system prompt|apiKey|prompt/);
  assert.deepEqual(plain(M.addRun(M.emptyData(), { ...RUN, provider: "x" }, NOW)), { ok: false, error: "invalid" });
  assert.deepEqual(plain(M.addRun(M.emptyData(), { ...RUN, model: "a b" }, NOW)), { ok: false, error: "invalid" });
  assert.equal(M.addRun(M.emptyData(), RUN, "not a date").error, "invalid");
});

test("addRun: refused at 50 runs (no automatic deletion) and above the tag limit", () => {
  let data = M.emptyData();
  for (let i = 0; i < 50; i++) data = M.addRun(data, RUN, NOW).data;
  assert.equal(data.runs.length, 50);
  assert.deepEqual(plain(M.addRun(data, RUN, NOW)), { ok: false, error: "limit-runs", limit: "runs" });
  const many = Array.from({ length: 10001 }, (_, i) => `T${i}`);
  assert.deepEqual(plain(M.addRun(M.emptyData(), { ...RUN, tags: many }, NOW)), { ok: false, error: "limit-tags", limit: "tags" });
});

test("savePaper: suggestions get ids, pending, no decidedAt / annotationKey; usage adds up; extras dropped", () => {
  const data = frozen(withRun());
  const paper = frozen({
    itemKey: "EFGH6789",
    attachmentKey: "PDFK2345",
    status: "done",
    text: "THE FULL PAPER TEXT",
    rawResponse: "RAW",
    suggestions: [
      { tag: "A", quote: "Quote one.", pageIndex: 3, checkState: "found", verified: true, normalised: "quote one" },
      { tag: "B", quote: "Quote two.", pageIndex: null, checkState: "not-found", verified: false },
    ],
    usage: { inputTokens: 1000, outputTokens: 50 },
  });
  const r = M.savePaper(data, "r1", paper);
  assert.equal(r.ok, true);
  assert.deepEqual(plain(r.ids), ["s2", "s3"]);
  assert.equal(r.data.nextId, 4);
  const run = r.data.runs[0];
  assert.deepEqual(plain(run.usage), { inputTokens: 1000, outputTokens: 50 });
  assert.deepEqual(plain(run.papers), [{
    itemKey: "EFGH6789", attachmentKey: "PDFK2345", status: "done", suggestions: [
      { id: "s2", tag: "A", quote: "Quote one.", pageIndex: 3, checkState: "found", verified: true, decision: "pending", decidedAt: null, annotationKey: null },
      { id: "s3", tag: "B", quote: "Quote two.", pageIndex: null, checkState: "not-found", verified: false, decision: "pending", decidedAt: null, annotationKey: null },
    ],
  }]);
  assert.doesNotMatch(JSON.stringify(r.data), /FULL PAPER|RAW|normalised/);
  // A second paper adds to the usage and keeps the first paper.
  const r2 = M.savePaper(r.data, "r1", { itemKey: "JKLM2345", attachmentKey: null, status: "skipped", reason: "no-pdf" });
  assert.equal(r2.ok, true);
  assert.deepEqual(plain(r2.data.runs[0].papers[1]), { itemKey: "JKLM2345", attachmentKey: null, status: "skipped", reason: "no-pdf", suggestions: [] });
  assert.equal(r2.data.runs[0].papers.length, 2);
  assert.deepEqual(plain(r2.data.runs[0].usage), { inputTokens: 1000, outputTokens: 50 });
});

test("savePaper: refusals — unknown run, repeated paper, unknown tag, long quote, limits, bad shapes", () => {
  const data = withRun();
  const ok = { itemKey: "EFGH6789", attachmentKey: null, status: "done", suggestions: [] };
  assert.deepEqual(plain(M.savePaper(data, "r9", ok)), { ok: false, error: "unknown-run" });
  const once = M.savePaper(data, "r1", ok).data;
  assert.deepEqual(plain(M.savePaper(once, "r1", ok)), { ok: false, error: "paper-exists" });
  const sug = (over) => ({ ...ok, suggestions: [{ tag: "A", quote: "a quote", pageIndex: 0, checkState: "found", verified: true, ...over }] });
  assert.deepEqual(plain(M.savePaper(data, "r1", sug({ tag: "Z" }))), { ok: false, error: "unknown-tag" });
  // Quotes over 1,000 characters are refused, not cut (ADR-0024 §2).
  assert.deepEqual(plain(M.savePaper(data, "r1", sug({ quote: "x".repeat(1001) }))), { ok: false, error: "limit-quote", limit: "quote" });
  assert.equal(M.savePaper(data, "r1", sug({ quote: "x".repeat(1000) })).ok, true);
  assert.equal(M.savePaper(data, "r1", sug({ quote: "" })).error, "invalid");
  assert.equal(M.savePaper(data, "r1", sug({ verified: "yes" })).error, "invalid");
  assert.equal(M.savePaper(data, "r1", sug({ checkState: undefined })).error, "invalid");
  assert.equal(M.savePaper(data, "r1", sug({ checkState: "too-short" })).error, "invalid", "verified must match");
  for (const [checkState, verified] of [["found", true], ["found-page-unchecked", true], ["not-found", false], ["too-short", false], ["not-checked", false]]) {
    assert.equal(M.savePaper(data, "r1", sug({ checkState, verified })).ok, true, checkState);
  }
  const many = { ...ok, suggestions: Array.from({ length: 201 }, () => ({ tag: "A", quote: "a quote", pageIndex: 0, checkState: "found", verified: true })) };
  assert.deepEqual(plain(M.savePaper(data, "r1", many)), { ok: false, error: "limit-suggestions", limit: "suggestions" });
  // Skipped / failed papers keep no suggestions, and need a known reason.
  assert.equal(M.savePaper(data, "r1", { ...sug({}), status: "error", reason: "bad-output" }).error, "invalid");
  assert.equal(M.savePaper(data, "r1", { ...ok, status: "skipped", reason: "auth" }).error, "invalid");
  assert.equal(M.savePaper(data, "r1", { ...ok, status: "done", reason: "no-pdf" }).ok, true, "reason ignored for done");
  assert.equal(M.savePaper(data, "r1", { ...ok, usage: { inputTokens: -1, outputTokens: 0 } }).error, "invalid");
  assert.equal(M.savePaper(data, "r1", null).error, "invalid");
  assert.equal(M.savePaper(data, "r1", { ...ok, suggestions: "x" }).error, "invalid");
  // 100 papers per run.
  let full = data;
  for (let i = 0; i < 100; i++) {
    full = M.savePaper(full, "r1", { itemKey: `K${i}`, attachmentKey: null, status: "skipped", reason: "no-text" }).data;
  }
  assert.deepEqual(plain(M.savePaper(full, "r1", ok)), { ok: false, error: "limit-papers", limit: "papers" });
});

test("finishRun: sets a known final status only", () => {
  const data = frozen(withRun());
  for (const status of M.RUN_STATUSES) assert.equal(M.finishRun(data, "r1", status).data.runs[0].status, status);
  assert.equal(M.finishRun(data, "r1", "running").error, "invalid");
  assert.equal(M.finishRun(data, "r2", "complete").error, "unknown-run");
});

test("setDecision: accept / reject set decidedAt, undo clears it; unverified cannot be accepted", () => {
  const base = M.savePaper(withRun(), "r1", {
    itemKey: "EFGH6789", attachmentKey: null, status: "done",
    suggestions: [{ tag: "A", quote: "Seen.", pageIndex: 1, checkState: "found", verified: true }, { tag: "B", quote: "Not seen.", pageIndex: null, checkState: "not-found", verified: false }],
  }).data;
  frozen(base);
  const accepted = M.setDecision(base, "s2", "accepted", LATER);
  assert.equal(accepted.ok, true);
  const s = (d, i) => d.runs[0].papers[0].suggestions[i];
  assert.deepEqual([s(accepted.data, 0).decision, s(accepted.data, 0).decidedAt], ["accepted", LATER]);
  assert.equal(s(accepted.data, 1).decision, "pending", "other suggestions unchanged");
  const undone = M.setDecision(accepted.data, "s2", "pending", NOW);
  assert.deepEqual([s(undone.data, 0).decision, s(undone.data, 0).decidedAt], ["pending", null]);
  assert.deepEqual(plain(M.setDecision(base, "s3", "accepted", LATER)), { ok: false, error: "not-verified" });
  assert.equal(M.setDecision(base, "s3", "rejected", LATER).data.runs[0].papers[0].suggestions[1].decision, "rejected");
  assert.deepEqual(plain(M.setDecision(base, "s99", "rejected", LATER)), { ok: false, error: "unknown-suggestion" });
  assert.equal(M.setDecision(base, "s2", "maybe", LATER).error, "invalid");
  assert.equal(M.setDecision(base, "s2", "accepted", "later").error, "bad-time");
  assert.equal(M.setDecision(accepted.data, "s2", "pending", undefined).error, "bad-time");
});

test("setDecision: the review rules (no re-decision without undo; undo needs a decision and no highlight)", () => {
  const base = M.savePaper(withRun(), "r1", {
    itemKey: "EFGH6789", attachmentKey: null, status: "done",
    suggestions: [{ tag: "A", quote: "Seen.", pageIndex: 1, checkState: "found", verified: true }],
  }).data;
  frozen(base);
  const accepted = M.setDecision(base, "s2", "accepted", LATER).data;
  assert.deepEqual(plain(M.setDecision(accepted, "s2", "rejected", LATER)), { ok: false, error: "not-pending" });
  assert.deepEqual(plain(M.setDecision(accepted, "s2", "accepted", LATER)), { ok: false, error: "not-pending" });
  assert.deepEqual(plain(M.setDecision(base, "s2", "pending", LATER)), { ok: false, error: "not-decided" });
  const rejected = M.setDecision(base, "s2", "rejected", LATER).data;
  assert.deepEqual(plain(M.setDecision(rejected, "s2", "accepted", LATER)), { ok: false, error: "not-pending" });
  // Linked to a highlight (010c/010d): undo is refused. (Built by hand: 010b never links.)
  const linked = JSON.parse(JSON.stringify(accepted));
  linked.runs[0].papers[0].suggestions[0].annotationKey = "ANNO1234";
  assert.equal(M.validate(linked).ok, true);
  assert.deepEqual(plain(M.setDecision(linked, "s2", "pending", LATER)), { ok: false, error: "linked" });
});

test("deleteRun: removes the run; nextId stays so IDs are never reused", () => {
  const two = M.addRun(withRun(), RUN, NOW).data;
  const r = M.deleteRun(frozen(two), "r1");
  assert.equal(r.ok, true);
  assert.deepEqual(plain(r.data.runs.map((x) => x.id)), ["r2"]);
  assert.equal(r.data.nextId, 3);
  assert.equal(M.addRun(r.data, RUN, NOW).id, "r3");
  assert.equal(M.deleteRun(two, "r9").error, "unknown-run");
});

test("setHint / hintsFor: trimmed, empty removes, limits refused (not cut), order of the asked tags", () => {
  const data = frozen(M.emptyData());
  const a = M.setHint(data, " Heat index ", "  Any heat metric.  ");
  assert.equal(a.ok, true);
  assert.deepEqual(plain(a.data.hints), { "Heat index": "Any heat metric." });
  const b = M.setHint(a.data, "Heat index", "Changed.");
  assert.deepEqual(plain(b.data.hints), { "Heat index": "Changed." });
  assert.deepEqual(plain(M.setHint(b.data, "Heat index", "   ").data.hints), {});
  assert.deepEqual(plain(M.setHint(data, "A", "x".repeat(501))), { ok: false, error: "limit-hint", limit: "hint" });
  assert.equal(M.setHint(data, "A", "x".repeat(500)).ok, true);
  assert.equal(M.setHint(data, "  ", "x").error, "invalid");
  assert.equal(M.setHint(data, "A", 3).error, "invalid");
  let full = data;
  for (let i = 0; i < 300; i++) full = M.setHint(full, `T${i}`, "x").data;
  assert.deepEqual(plain(M.setHint(full, "T300", "x")), { ok: false, error: "limit-hints", limit: "hints" });
  assert.equal(M.setHint(full, "T0", "changed").ok, true, "changing an existing hint at the limit is fine");
  assert.equal(M.setHint(full, "T0", "").data.hints.T0, undefined, "removing at the limit is fine");
  const both = M.setHint(M.setHint(data, "B", "b").data, "A", "a").data;
  assert.deepEqual(plain(M.hintsFor(both, ["A", "Z", "B", "constructor"])), { A: "a", B: "b" });
  assert.deepEqual(Object.keys(M.hintsFor(both, ["B", "A"])), ["B", "A"]);
});

test("every edit refuses a result over the file size limit", () => {
  // A file near the limit: 50 runs of 100 papers with long quotes would be ~10 MB; use a
  // lower limit through checkFileSize's parameter instead (the edits use LIMITS.fileChars).
  // LIMITS is frozen, so the lower limit comes from a second copy of the model, loaded into
  // its own sandbox from the source with the number changed.
  const small = vm.createContext({});
  const lowered = readFileSync(modelFile, "utf8").replace("fileChars: 20000000,", "fileChars: 300,");
  assert.notEqual(lowered, readFileSync(modelFile, "utf8"), "fileChars literal not found");
  vm.runInContext(lowered, small, { filename: modelFile });
  const Small = small.TabellifyAiRuns;
  assert.equal(Small.LIMITS.fileChars, 300);
  const r = Small.addRun(Small.emptyData(), RUN, NOW);
  assert.equal(r.ok, true);
  const big = Small.savePaper(r.data, "r1", {
    itemKey: "EFGH6789", attachmentKey: null, status: "done",
    suggestions: [{ tag: "A", quote: "x".repeat(200), pageIndex: 0, checkState: "found", verified: true }],
  });
  assert.deepEqual(plain(big), { ok: false, error: "limit-file", limit: "fileChars" });
});

test("the global and its constant lists and limits are frozen", () => {
  assert.ok(Object.isFrozen(M));
  for (const k of ["LIMITS", "PROVIDERS", "RUN_STATUSES", "SKIP_REASONS", "ERROR_REASONS", "DECISIONS", "CHECK_STATES"]) {
    assert.ok(Object.isFrozen(M[k]), k);
  }
  // { name } rather than the class: push() throws the sandbox's own TypeError.
  assert.throws(() => { M.LIMITS.papers = 1e9; }, { name: "TypeError" });
  assert.throws(() => { M.ERROR_REASONS.push("anything"); }, { name: "TypeError" });
  assert.throws(() => { M.setDecision = () => ({ ok: true }); }, { name: "TypeError" });
});

test("the model file uses no Zotero, DOM, file, network or clock globals", () => {
  const code = readFileSync(modelFile, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  assert.match(code, /var TabellifyAiRuns\b/);
  assert.doesNotMatch(code, /\b(?:Zotero|window|document|IOUtils|PathUtils|Services|ChromeUtils|fetch|Date\.now|new Date)\b/);
});

test("validate: a loaded quote with a forbidden character, or too few letters or digits, is refused", () => {
  const quoteOf = (d) => d.runs[0].papers[0].suggestions[0];
  for (const bad of ["\u0000", "\u0007", "\u001B", "\u007F", "\u0085", "‪", "‮", "⁦", "⁩", "\uD83C", "\uDF21"]) {
    rejects((d) => { quoteOf(d).quote = `Heat ${bad}index`; }, /quote has a control, bidi or lone surrogate character/);
  }
  // Tab, line breaks and a correct surrogate pair are fine.
  const d = sample();
  quoteOf(d).quote = "Heat\tindex\r\nwas \u{1F321} computed";
  assert.equal(M.validate(d).ok, true);
  // Fewer than 3 letters or digits: only a "too-short" suggestion may have that.
  for (const [checkState, verified] of [["found", true], ["found-page-unchecked", true], ["not-found", false], ["not-checked", false]]) {
    rejects((x) => { Object.assign(quoteOf(x), { quote: "a b", checkState, verified, decision: "pending", decidedAt: null }); },
      /quote has fewer than 3 letters or digits/);
  }
  const short = sample();
  Object.assign(quoteOf(short), { quote: "a b", checkState: "too-short", verified: false, decision: "pending", decidedAt: null });
  assert.equal(M.validate(short).ok, true);
  // Counted after NFKC, as check() counts: the ligature "ﬁ" is two letters.
  const lig = sample();
  quoteOf(lig).quote = "ﬁn";
  assert.equal(M.validate(lig).ok, true);
  assert.equal(M.LIMITS.quoteMinWordChars, 3);
});

test("error papers: an optional detail from the fixed list is stored, copied and reloaded; anything else is refused", () => {
  assert.equal(Object.isFrozen(M.ERROR_DETAILS), true);
  const data = withRun();
  const paper = (over) => ({ itemKey: "EFGH6789", attachmentKey: null, status: "error", reason: "network", suggestions: [], ...over });
  for (const detail of M.ERROR_DETAILS) {
    const r = M.savePaper(data, "r1", paper({ detail }));
    assert.equal(r.ok, true, detail);
    assert.equal(r.data.runs[0].papers[0].detail, detail);
    assert.equal(M.validate(JSON.parse(JSON.stringify(r.data))).ok, true);
    assert.equal(M.migrate(JSON.parse(JSON.stringify(r.data))).runs[0].papers[0].detail, detail);
  }
  // Without a detail, no key is written.
  const none = M.savePaper(data, "r1", paper({}));
  assert.equal(none.ok, true);
  assert.equal(Object.hasOwn(none.data.runs[0].papers[0], "detail"), false);
  // Free text, another type, or a detail on a done or skipped paper: refused.
  for (const detail of ["Network error: paper title here", "", "NETWORK", 42, null, "estimate-exceeded"]) {
    assert.equal(M.savePaper(data, "r1", paper({ detail })).error, "invalid", String(detail));
  }
  assert.equal(M.savePaper(data, "r1", { itemKey: "EFGH6789", attachmentKey: null, status: "done", detail: "network", suggestions: [] }).error, "invalid");
  assert.equal(M.savePaper(data, "r1", { itemKey: "EFGH6789", attachmentKey: null, status: "skipped", reason: "no-pdf", detail: "network", suggestions: [] }).error, "invalid");
  rejects((d) => { d.runs[0].papers[1] = { ...d.runs[0].papers[1], status: "error", reason: "network", detail: "free text" }; }, /detail is not known/);
});
