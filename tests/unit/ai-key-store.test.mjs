// Feature 010a (ADR-0022; spec F010 AC5, AC8, AC10): unit tests for the API key store
// (src/content/ai-key-store.js).
//
// The store is a classic browser script (no import/export). Node runs it in an empty
// node:vm sandbox with no Services, ChromeUtils, Components or Zotero, so loading it proves
// it reaches for none of them: the Login Manager, the nsILoginInfo constructor and the OS
// key store are fakes handed to create().

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "content");
const sandbox = vm.createContext({});
const file = join(contentDir, "ai-key-store.js");
vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
const S = sandbox.TabellifyAiKeyStore;

// Objects made inside the sandbox have other prototypes; compare as plain JSON values.
const plain = (v) => JSON.parse(JSON.stringify(v));
/** plain(), plus the hidden (non-enumerable) key of a found / cleaned result. */
const withKey = (v) => ({ ...plain(v), key: v.key });

const KEY_A = "sk-ant-api03-ABCdef_123-xyz";
const KEY_O = "sk-proj-QRS_456-uvw";

/** Fake nsILoginInfo: records the 7 init arguments under their IDL names. */
class FakeLoginInfo {
  constructor(origin, formActionOrigin, httpRealm, username, password, usernameField, passwordField) {
    this.args = [origin, formActionOrigin, httpRealm, username, password, usernameField, passwordField];
    Object.assign(this, { origin, formActionOrigin, httpRealm, username, password, usernameField, passwordField });
  }
}

/**
 * Fake Login Manager with the four calls the store may use. Every call is recorded in `calls`.
 * @param {{ failAdd?: boolean, failModify?: boolean, failRemove?: boolean, failFind?: boolean }} [opts]
 */
function fakeLogins(opts = {}) {
  const entries = [];
  const calls = [];
  return {
    entries,
    calls,
    findLogins(origin, action, realm) {
      calls.push(["findLogins", origin, action, realm]);
      if (opts.failFind) throw new Error("NS_ERROR_ABORT");
      return entries.filter((e) => e.origin === origin && e.httpRealm === realm);
    },
    async addLoginAsync(info) {
      calls.push(["addLoginAsync"]);
      if (opts.failAdd) throw new Error("NS_ERROR_FAILURE");
      entries.push(info);
      return info;
    },
    modifyLogin(old, info) {
      calls.push(["modifyLogin"]);
      if (opts.failModify) throw new Error("NS_ERROR_FAILURE");
      const i = entries.indexOf(old);
      if (i < 0) throw new Error("no such login");
      entries[i] = info;
    },
    removeLogin(info) {
      calls.push(["removeLogin"]);
      if (opts.failRemove) throw new Error("NS_ERROR_FAILURE");
      const i = entries.indexOf(info);
      if (i < 0) throw new Error("no such login");
      entries.splice(i, 1);
    },
  };
}

/**
 * Fake OS key store: "encrypts" by reversing and base64-ing, with a prefix.
 * @param {{ failEncrypt?: boolean, failDecrypt?: boolean, plainEncrypt?: boolean }} [opts]
 */
function fakeOsKeyStore(opts = {}) {
  const calls = [];
  return {
    calls,
    async encrypt(text) {
      calls.push(["encrypt"]);
      if (opts.failEncrypt) throw new Error("OSKeyStore unavailable");
      if (opts.plainEncrypt) return text;
      return "enc:" + Buffer.from([...text].reverse().join("")).toString("base64");
    },
    async decrypt(cipher, reauth) {
      calls.push(["decrypt", reauth]);
      if (opts.failDecrypt || !cipher.startsWith("enc:")) throw new Error("decrypt failed");
      return [...Buffer.from(cipher.slice(4), "base64").toString()].reverse().join("");
    },
  };
}

function setup({ logins = {}, os = {}, omit = [] } = {}) {
  const L = fakeLogins(logins);
  const O = fakeOsKeyStore(os);
  const deps = { logins: L, LoginInfo: FakeLoginInfo, osKeyStore: O };
  for (const k of omit) deps[k] = null;
  return { L, O, store: S.create(deps) };
}

/** A result serialized to text must never contain the key (ADR-0022 §4). */
function assertNoKey(result, key) {
  assert.ok(!JSON.stringify(result ?? null).includes(key), `result contains the key: ${JSON.stringify(result)}`);
}

test("the global and its constants are frozen", () => {
  assert.ok(Object.isFrozen(S));
  for (const k of ["PROVIDERS", "MODES", "ERRORS"]) assert.ok(Object.isFrozen(S[k]), k);
  assert.throws(() => { S.ORIGIN = "https://evil.example"; }, { name: "TypeError" });
  assert.throws(() => { S.cleanKey = (k) => ({ ok: true, key: k }); }, { name: "TypeError" });
});

test("constants: origin, realm and username as ADR-0022 §1 names them", () => {
  assert.equal(S.ORIGIN, "chrome://tabellify");
  assert.equal(S.realm("anthropic"), "Tabellify AI: anthropic");
  assert.equal(S.realm("openai"), "Tabellify AI: openai");
  assert.equal(S.USERNAME, "API Key");
  assert.deepEqual(plain(S.PROVIDERS), ["anthropic", "openai"]);
});

test("the key in a found or cleaned result is hidden from JSON.stringify, spread and Object.keys", async () => {
  const { store } = setup();
  await store.setKey("anthropic", KEY_A);
  const found = await store.getKey("anthropic");
  assert.equal(found.key, KEY_A, "readable as result.key");
  assert.ok(!JSON.stringify(found).includes(KEY_A));
  assert.ok(!JSON.stringify({ wrapped: [found] }).includes(KEY_A));
  assert.deepEqual(Object.keys(found).sort(), ["mode", "status"]);
  assert.equal({ ...found }.key, undefined);
  assert.equal(Object.assign({}, found).key, undefined);
  // structuredClone (what postMessage and IndexedDB use) copies only enumerable properties.
  const cloned = structuredClone(found);
  assert.equal(cloned.key, undefined);
  assert.equal(cloned.status, "found");
  assert.ok(!JSON.stringify(cloned).includes(KEY_A));
  assert.equal(Object.getOwnPropertyDescriptor(found, "key").enumerable, false);
  assert.throws(() => { found.key = "other"; }, TypeError, "read-only (strict mode)");
  // Session-only keys too.
  const session = setup({ omit: ["osKeyStore"] }).store;
  await session.setKey("openai", KEY_O);
  const s = await session.getKey("openai");
  assert.equal(s.key, KEY_O);
  assertNoKey(s, KEY_O);
  // cleanKey() as well.
  const c = S.cleanKey(KEY_A);
  assert.equal(c.key, KEY_A);
  assertNoKey(c, KEY_A);
});

test("cleanKey: trims, rejects empty, too long, control / space / non-ASCII characters", () => {
  assert.deepEqual(withKey(S.cleanKey(`  ${KEY_A}\n`)), { ok: true, key: KEY_A });
  for (const bad of ["", "   ", "\n\t", null, undefined, 42, {}]) {
    assert.deepEqual(plain(S.cleanKey(bad)), { ok: false, code: "empty-key" }, String(bad));
  }
  assert.deepEqual(withKey(S.cleanKey("a".repeat(512))), { ok: true, key: "a".repeat(512) });
  assert.deepEqual(plain(S.cleanKey("a".repeat(513))), { ok: false, code: "key-too-long" });
  for (const bad of ["sk-a\u0000b", "sk-a\nb", "sk a", "sk-\u007Fx", "sk-é", "sk-​x", "sk-\u0085x"]) {
    assert.deepEqual(plain(S.cleanKey(bad)), { ok: false, code: "key-bad-chars" }, JSON.stringify(bad));
  }
});

test("setKey: encrypts, then adds ONE entry built with Zotero's 7-argument order", async () => {
  const { L, O, store } = setup();
  const r = await store.setKey("anthropic", `  ${KEY_A}  `);
  assert.deepEqual(plain(r), { status: "saved", mode: "persistent" });
  assert.deepEqual(O.calls, [["encrypt"]]);
  assert.equal(L.entries.length, 1);
  const e = L.entries[0];
  assert.ok(e instanceof FakeLoginInfo);
  assert.deepEqual(e.args.map((a, i) => (i === 4 ? "<cipher>" : a)),
    ["chrome://tabellify", null, "Tabellify AI: anthropic", "API Key", "<cipher>", "", ""]);
  // Never plain text in the Login Manager.
  assert.ok(!e.password.includes(KEY_A));
  assert.ok(e.password.startsWith("enc:"));
  assert.deepEqual(L.calls.map((c) => c[0]), ["findLogins", "addLoginAsync"]);
});

test("setKey again: modifies the existing entry (no second entry); providers are separate", async () => {
  const { L, store } = setup();
  await store.setKey("anthropic", KEY_A);
  await store.setKey("openai", KEY_O);
  const r = await store.setKey("anthropic", "sk-ant-new");
  assert.deepEqual(plain(r), { status: "saved", mode: "persistent" });
  assert.equal(L.entries.length, 2);
  assert.ok(L.calls.some((c) => c[0] === "modifyLogin"));
  assert.deepEqual(withKey(await store.getKey("anthropic")), { status: "found", key: "sk-ant-new", mode: "persistent" });
  assert.deepEqual(withKey(await store.getKey("openai")), { status: "found", key: KEY_O, mode: "persistent" });
});

test("setKey: duplicate entries are reduced to one (the newest key wins)", async () => {
  const { L, store } = setup();
  L.entries.push(new FakeLoginInfo(S.ORIGIN, null, S.realm("openai"), "API Key", "enc:old1", "", ""));
  L.entries.push(new FakeLoginInfo(S.ORIGIN, null, S.realm("openai"), "API Key", "enc:old2", "", ""));
  assert.deepEqual(plain(await store.setKey("openai", KEY_O)), { status: "saved", mode: "persistent" });
  assert.equal(L.entries.length, 1);
  assert.deepEqual(withKey(await store.getKey("openai")), { status: "found", key: KEY_O, mode: "persistent" });
});

test("setKey: entries of other usernames, realms or origins are never touched", async () => {
  const { L, store } = setup();
  const foreign = [
    new FakeLoginInfo(S.ORIGIN, null, S.realm("openai"), "someone", "x", "", ""),
    new FakeLoginInfo(S.ORIGIN, null, "Tabellify AI: other", "API Key", "x", "", ""),
    new FakeLoginInfo("chrome://zotero", null, "Zotero Web API (encrypted)", "API Key", "x", "", ""),
  ];
  L.entries.push(...foreign);
  await store.setKey("openai", KEY_O);
  await store.forgetAll();
  assert.deepEqual(L.entries, foreign);
});

test("setKey: invalid input is refused before anything is called; codes never contain the key", async () => {
  const { L, O, store } = setup();
  const cases = [
    [["google", KEY_A], "bad-provider"],
    [["", KEY_A], "bad-provider"],
    [[undefined, KEY_A], "bad-provider"],
    [["Anthropic", KEY_A], "bad-provider"],
    [["anthropic", "  "], "empty-key"],
    [["anthropic", 123], "empty-key"],
    [["anthropic", "x".repeat(600)], "key-too-long"],
    [["anthropic", "sk-ant\u0007bell"], "key-bad-chars"],
  ];
  for (const [args, code] of cases) {
    const r = await store.setKey(...args);
    assert.deepEqual(plain(r), { status: "error", code }, JSON.stringify(args));
    assertNoKey(r, KEY_A);
  }
  assert.deepEqual(L.calls, []);
  assert.deepEqual(O.calls, []);
});

test("ADR-0022 §2: encrypt fails → session-only memory, mode \"session\", nothing stored", async () => {
  const { L, store } = setup({ os: { failEncrypt: true } });
  const r = await store.setKey("anthropic", KEY_A);
  assert.deepEqual(plain(r), { status: "saved", mode: "session", oldEntryRemoved: true });
  assertNoKey(r, KEY_A);
  assert.equal(L.entries.length, 0);
  assert.ok(!L.calls.some((c) => c[0] === "addLoginAsync" || c[0] === "modifyLogin"));
  assert.deepEqual(plain(await store.hasKey("anthropic")), { status: "saved", mode: "session" });
  assert.deepEqual(withKey(await store.getKey("anthropic")), { status: "found", key: KEY_A, mode: "session" });
  // Memory only: a new store (a new workspace / Zotero session) has no key.
  const again = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore({ failEncrypt: true }) });
  assert.deepEqual(plain(await again.hasKey("anthropic")), { status: "none" });
  // clearMemory() drops it too.
  store.clearMemory();
  assert.deepEqual(plain(await store.getKey("anthropic")), { status: "none" });
});

test("ADR-0022 §2: an encrypt that returns the plain key (or empty) is treated as unavailable", async () => {
  const { L, store } = setup({ os: { plainEncrypt: true } });
  assert.deepEqual(plain(await store.setKey("openai", KEY_O)), { status: "saved", mode: "session", oldEntryRemoved: true });
  assert.equal(L.entries.length, 0);
  const empty = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: { encrypt: async () => "", decrypt: async () => "" } });
  assert.deepEqual(plain(await empty.setKey("openai", KEY_O)), { status: "saved", mode: "session", oldEntryRemoved: true });
  assert.equal(L.entries.length, 0);
});

test("session fallback removes an older saved entry, so it cannot come back after restart", async () => {
  const L = fakeLogins();
  const good = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() });
  await good.setKey("anthropic", KEY_A);
  assert.equal(L.entries.length, 1);
  const bad = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore({ failEncrypt: true }) });
  assert.deepEqual(plain(await bad.setKey("anthropic", "sk-ant-new")), { status: "saved", mode: "session", oldEntryRemoved: true });
  assert.equal(L.entries.length, 0);
  // If that removal fails, the result says so (the UI can warn); the session key still works.
  const L2 = fakeLogins({ failRemove: true });
  await S.create({ logins: L2, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() }).setKey("openai", KEY_O);
  const bad2 = S.create({ logins: L2, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore({ failEncrypt: true }) });
  assert.deepEqual(plain(await bad2.setKey("openai", "sk-new")), { status: "saved", mode: "session", oldEntryRemoved: false });
  assert.deepEqual(withKey(await bad2.getKey("openai")), { status: "found", key: "sk-new", mode: "session" });
});

test("missing platform objects: no osKeyStore / LoginInfo → session; no logins → session, reads find nothing", async () => {
  for (const omit of [["osKeyStore"], ["LoginInfo"], ["logins"], ["logins", "LoginInfo", "osKeyStore"]]) {
    const { L, store } = setup({ omit });
    assert.deepEqual(plain(await store.setKey("anthropic", KEY_A)), { status: "saved", mode: "session", oldEntryRemoved: true }, omit.join());
    assert.equal(L.entries.length, 0);
    assert.deepEqual(withKey(await store.getKey("anthropic")), { status: "found", key: KEY_A, mode: "session" });
  }
  const bare = S.create();
  assert.deepEqual(plain(await bare.hasKey("openai")), { status: "none" });
  assert.deepEqual(plain(await bare.forgetAll()), { status: "forgotten", removed: 0 });
});

test("a persistent save replaces a session key from earlier", async () => {
  const L = fakeLogins();
  let fail = true;
  const os = fakeOsKeyStore();
  const flaky = { encrypt: async (t) => { if (fail) throw new Error("x"); return os.encrypt(t); }, decrypt: os.decrypt };
  const store = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: flaky });
  await store.setKey("anthropic", "sk-session");
  fail = false;
  assert.deepEqual(plain(await store.setKey("anthropic", KEY_A)), { status: "saved", mode: "persistent" });
  assert.deepEqual(withKey(await store.getKey("anthropic")), { status: "found", key: KEY_A, mode: "persistent" });
});

test("Login Manager write fails → store-failed (key not kept in memory, no key in result)", async () => {
  for (const logins of [{ failAdd: true }, { failFind: true }]) {
    const { store } = setup({ logins });
    const r = await store.setKey("anthropic", KEY_A);
    assert.deepEqual(plain(r), { status: "error", code: "store-failed" });
    assertNoKey(r, KEY_A);
  }
  const { L, store } = setup({ logins: { failModify: true } });
  L.entries.push(new FakeLoginInfo(S.ORIGIN, null, S.realm("anthropic"), "API Key", "enc:x", "", ""));
  assert.deepEqual(plain(await store.setKey("anthropic", KEY_A)), { status: "error", code: "store-failed" });
  assert.deepEqual(plain(await store.hasKey("anthropic")), { status: "saved", mode: "persistent" });
});

test("getKey: decrypts with the default reauth (no argument); none / errors as codes", async () => {
  const { L, O, store } = setup();
  assert.deepEqual(plain(await store.getKey("openai")), { status: "none" });
  await store.setKey("openai", KEY_O);
  O.calls.length = 0;
  assert.deepEqual(withKey(await store.getKey("openai")), { status: "found", key: KEY_O, mode: "persistent" });
  assert.deepEqual(O.calls, [["decrypt", undefined]]);
  assert.deepEqual(plain(await store.getKey("nope")), { status: "error", code: "bad-provider" });
  // A damaged or foreign cipher text: decrypt-failed, never the stored text.
  L.entries[0].password = "garbage";
  const r = await store.getKey("openai");
  assert.deepEqual(plain(r), { status: "error", code: "decrypt-failed" });
  // Decrypt succeeds but gives something that is not a valid key.
  L.entries[0].password = "enc:" + Buffer.from("x\u0000y").toString("base64");
  assert.deepEqual(plain(await store.getKey("openai")), { status: "error", code: "decrypt-failed" });
});

test("getKey: OS key store fails on read or is missing → decrypt-failed; Login Manager throws → read-failed", async () => {
  const L = fakeLogins();
  await S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() }).setKey("anthropic", KEY_A);
  const failing = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore({ failDecrypt: true }) });
  assert.deepEqual(plain(await failing.getKey("anthropic")), { status: "error", code: "decrypt-failed" });
  const none = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: null });
  assert.deepEqual(plain(await none.getKey("anthropic")), { status: "error", code: "decrypt-failed" });
  const { store } = setup({ logins: { failFind: true } });
  assert.deepEqual(plain(await store.getKey("anthropic")), { status: "error", code: "read-failed" });
  assert.deepEqual(plain(await store.hasKey("anthropic")), { status: "error", code: "read-failed" });
});

test("hasKey: answers without decrypting (no OS key store call)", async () => {
  const { O, store } = setup();
  assert.deepEqual(plain(await store.hasKey("anthropic")), { status: "none" });
  await store.setKey("anthropic", KEY_A);
  O.calls.length = 0;
  assert.deepEqual(plain(await store.hasKey("anthropic")), { status: "saved", mode: "persistent" });
  assert.deepEqual(plain(await store.hasKey("openai")), { status: "none" });
  assert.deepEqual(plain(await store.hasKey("x")), { status: "error", code: "bad-provider" });
  assert.deepEqual(O.calls, []);
});

test("forgetKey: removes that provider's entry and session key only (AC5: then 0 entries)", async () => {
  const { L, store } = setup();
  await store.setKey("anthropic", KEY_A);
  await store.setKey("openai", KEY_O);
  assert.deepEqual(plain(await store.forgetKey("anthropic")), { status: "forgotten", removed: 1 });
  assert.equal(L.findLogins(S.ORIGIN, null, S.realm("anthropic")).length, 0);
  assert.deepEqual(plain(await store.hasKey("anthropic")), { status: "none" });
  assert.deepEqual(plain(await store.hasKey("openai")), { status: "saved", mode: "persistent" });
  assert.deepEqual(plain(await store.forgetKey("anthropic")), { status: "forgotten", removed: 0 });
  assert.deepEqual(plain(await store.forgetKey("other")), { status: "error", code: "bad-provider" });
  // Session keys are forgotten too.
  const s = setup({ os: { failEncrypt: true } }).store;
  await s.setKey("openai", KEY_O);
  assert.deepEqual(plain(await s.forgetKey("openai")), { status: "forgotten", removed: 0 });
  assert.deepEqual(plain(await s.getKey("openai")), { status: "none" });
});

test("forgetKey: Login Manager errors → read-failed / remove-failed", async () => {
  const L = fakeLogins({ failRemove: true });
  await S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() }).setKey("openai", KEY_O);
  const store = S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() });
  assert.deepEqual(plain(await store.forgetKey("openai")), { status: "error", code: "remove-failed" });
  const { store: s2 } = setup({ logins: { failFind: true } });
  assert.deepEqual(plain(await s2.forgetKey("openai")), { status: "error", code: "read-failed" });
});

test("forgetAll: removes every Tabellify entry (ADR-0022 §7), using removeLogin only", async () => {
  const { L, store } = setup();
  await store.setKey("anthropic", KEY_A);
  await store.setKey("openai", KEY_O);
  L.calls.length = 0;
  const { forgetAll } = store; // works when detached from the store object too
  assert.deepEqual(plain(await forgetAll()), { status: "forgotten", removed: 2 });
  assert.equal(L.entries.length, 0);
  assert.deepEqual([...new Set(L.calls.map((c) => c[0]))].sort(), ["findLogins", "removeLogin"]);
  // Needs only `logins` (the uninstall hook has no OS key store to offer).
  const L2 = fakeLogins();
  await S.create({ logins: L2, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() }).setKey("openai", KEY_O);
  assert.deepEqual(plain(await S.create({ logins: L2 }).forgetAll()), { status: "forgotten", removed: 1 });
  assert.equal(L2.entries.length, 0);
});

test("forgetAll: keeps going after a failure and reports the first code", async () => {
  const L = fakeLogins();
  await S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() }).setKey("anthropic", KEY_A);
  await S.create({ logins: L, LoginInfo: FakeLoginInfo, osKeyStore: fakeOsKeyStore() }).setKey("openai", KEY_O);
  let first = true;
  const flaky = { ...L, removeLogin(info) { if (first) { first = false; throw new Error("x"); } return L.removeLogin(info); } };
  const r = await S.create({ logins: flaky }).forgetAll();
  assert.deepEqual(plain(r), { status: "error", code: "remove-failed", removed: 1 });
  assert.equal(L.entries.length, 1);
});

test("concurrent saves are serialized: one entry, the last key wins", async () => {
  const { L, store } = setup();
  await Promise.all([store.setKey("anthropic", "sk-one"), store.setKey("anthropic", "sk-two"), store.setKey("anthropic", "sk-three")]);
  assert.equal(L.entries.length, 1);
  assert.deepEqual(withKey(await store.getKey("anthropic")), { status: "found", key: "sk-three", mode: "persistent" });
});

test("no method throws or rejects, even with throwing platform objects", async () => {
  const boom = () => { throw new Error(`boom ${KEY_A}`); };
  const store = S.create({
    logins: { findLogins: boom, addLoginAsync: boom, modifyLogin: boom, removeLogin: boom },
    LoginInfo: function () { throw new Error(KEY_A); },
    osKeyStore: { encrypt: boom, decrypt: boom },
  });
  for (const r of [
    await store.setKey("anthropic", KEY_A),
    await store.getKey("openai"),
    await store.hasKey("openai"),
    await store.forgetKey("openai"),
    await store.forgetAll(),
  ]) {
    assert.ok(["error", "saved", "none"].includes(r.status), JSON.stringify(r));
    if (r.status === "error") assertNoKey(r, KEY_A);
  }
});
