/* Tabellify — ai-key-store.js (Feature 010a, ADR-0022: keep the user's AI API key)
 *
 * ADAPTER, KEYS ONLY (ADR-0022 §3). This is the only file in src/ allowed to write to the
 * Firefox Login Manager: tests/static/write-guard.test.mjs allows the pattern
 * "Services.logins write" here and nowhere else, and denies removing ALL logins everywhere
 * (this file included). It never touches the Zotero library, Tabellify's JSON files or prefs.
 *
 * Where the key lives (ADR-0022 §1):
 *   1. The key is encrypted with Firefox's OSKeyStore module, which uses a secret kept in
 *      the operating system's key store (macOS Keychain, Windows DPAPI, Linux libsecret).
 *   2. The encrypted text is stored as the "password" of ONE Login Manager entry per
 *      provider: origin "chrome://tabellify", form action null, realm
 *      "Tabellify AI: anthropic" or "Tabellify AI: openai", username "API Key".
 *      (The Login Manager is where Firefox keeps saved website passwords, in the profile.)
 *   3. Reading finds that entry and decrypts it, only when the caller asks for the key.
 * If encryption fails (the OS key store is not available, e.g. Linux without libsecret), the
 * key is kept in memory for this session only and the result says mode "session", so the
 * settings can tell the user (ADR-0022 §2). A plain (unencrypted) key is NEVER stored.
 *
 * INJECTED PLATFORM OBJECTS (why create() takes `logins`, `LoginInfo`, `osKeyStore`):
 * this file does not reach for `Services`, `ChromeUtils` or `Components` itself. Runtime
 * checks RT-AI1 / RT-AI2 decide whether the workspace document can use them or whether the
 * key store has to run in the plugin's bootstrap scope. Because the caller hands them in, the
 * same file works in both places, and tests/unit/ai-key-store.test.mjs runs it in Node with
 * fakes. The caller builds them like this (docs/zotero-api-notes.md, F010 rows):
 *   logins:     Services.logins
 *   LoginInfo:  Components.Constructor("@mozilla.org/login-manager/loginInfo;1",
 *                 Components.interfaces.nsILoginInfo, "init")
 *   osKeyStore: ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs").OSKeyStore
 * Any of them may be missing (null): without `logins` nothing is stored or found on disk;
 * without `LoginInfo` or `osKeyStore` a new key is kept for the session only.
 *
 * Secrets (ADR-0022 §4): the key is never logged (this file has no log calls at all), never
 * put into an error or a result code, and never written anywhere but the encrypted entry.
 * Results are plain data with fixed codes; methods never throw and never reject.
 *
 * Uninstall (ADR-0022 §7): forgetAll() removes Tabellify's entries for every provider. The
 * uninstall hook (reason ADDON_UNINSTALL only) is wired in a later task, once RT-AI2 has run;
 * forgetAll() needs only `logins`.
 *
 * async/await: addLoginAsync and OSKeyStore encrypt/decrypt return Promises (the work may
 * wait for the OS key store). `await` waits for the result without freezing Zotero.
 *
 * Classic script (no import/export): the caller loads it, and its one global,
 * TabellifyAiKeyStore, is then visible to the caller.
 */
"use strict";

var TabellifyAiKeyStore = {
  /** Login Manager origin of every Tabellify entry (ADR-0022 §1). */
  ORIGIN: "chrome://tabellify",

  /** Realm = this prefix + the provider id, e.g. "Tabellify AI: anthropic". */
  REALM_PREFIX: "Tabellify AI: ",

  /** Username of every entry (the same word Zotero uses for its sync key). */
  USERNAME: "API Key",

  /** The providers a key can be saved for (ADR-0021). */
  PROVIDERS: Object.freeze(["anthropic", "openai"]),

  /**
   * Longest key accepted, in characters. Today's provider keys are a little over 100
   * (Anthropic) or under 200 (OpenAI project keys) characters; 512 leaves room for longer
   * formats while refusing a pasted paragraph.
   */
  MAX_KEY_LENGTH: 512,

  /** Where a key is kept. */
  MODES: Object.freeze({
    PERSISTENT: "persistent", // encrypted, in the Login Manager (survives restarts)
    SESSION: "session", // memory only, because the OS key store is not available
  }),

  /** Error codes in a failed result. None of them ever contains the key. */
  ERRORS: Object.freeze({
    BAD_PROVIDER: "bad-provider", // not "anthropic" or "openai"
    EMPTY_KEY: "empty-key", // nothing (or only spaces) pasted, or not text
    KEY_TOO_LONG: "key-too-long", // over MAX_KEY_LENGTH characters
    KEY_BAD_CHARS: "key-bad-chars", // spaces, control characters or non-ASCII inside the key
    STORE_FAILED: "store-failed", // the Login Manager refused to add / change the entry
    READ_FAILED: "read-failed", // the Login Manager could not be searched
    DECRYPT_FAILED: "decrypt-failed", // an entry exists but cannot be decrypted
    REMOVE_FAILED: "remove-failed", // the Login Manager refused to remove an entry
  }),

  /**
   * A result object that carries the plain key in a NON-ENUMERABLE `key` property
   * (ADR-0022 §4). `result.key` reads it as usual, but JSON.stringify(result), a spread
   * `{ ...result }`, Object.keys() and most debug printers skip it, so logging or storing a
   * whole result by mistake does not copy the key. (Enumerable = shown when an object's
   * properties are listed; defineProperty makes it false.)
   * @param {Record<string, unknown>} fields  the other fields
   * @param {string} key
   */
  withHiddenKey(fields, key) {
    return Object.defineProperty(fields, "key", { value: key, enumerable: false, writable: false, configurable: false });
  },

  /** @param {unknown} provider */
  isProvider(provider) {
    return typeof provider === "string" && this.PROVIDERS.includes(provider);
  },

  /** @param {string} provider  A valid provider id */
  realm(provider) {
    return this.REALM_PREFIX + provider;
  },

  /**
   * Check and clean a pasted key. Pure: no platform object needed.
   * Spaces and line breaks around the key are removed (pasting often adds them). Inside,
   * only visible ASCII characters (! to ~) are allowed: provider keys use letters, digits,
   * "-" and "_", and an HTTP header value cannot safely carry anything else.
   * @param {unknown} key
   * @returns {{ ok: true, key: string } | { ok: false, code: string }}
   */
  cleanKey(key) {
    if (typeof key !== "string") return { ok: false, code: this.ERRORS.EMPTY_KEY };
    const trimmed = key.trim();
    if (trimmed === "") return { ok: false, code: this.ERRORS.EMPTY_KEY };
    if (trimmed.length > this.MAX_KEY_LENGTH) return { ok: false, code: this.ERRORS.KEY_TOO_LONG };
    if (!/^[\x21-\x7E]+$/.test(trimmed)) return { ok: false, code: this.ERRORS.KEY_BAD_CHARS };
    return this.withHiddenKey({ ok: true }, trimmed);
  },

  /**
   * Make a key store bound to the platform objects the caller hands in.
   * @param {object} deps
   * @param {AiLogins | null} [deps.logins]  Services.logins (nsILoginManager)
   * @param {AiLoginInfoCtor | null} [deps.LoginInfo]  nsILoginInfo constructor, 7-argument init
   * @param {AiOsKeyStore | null} [deps.osKeyStore]  Firefox's OSKeyStore object
   * @returns {AiKeyStore}
   */
  create(deps = {}) {
    const M = this;
    const logins = deps.logins ?? null;
    const LoginInfo = typeof deps.LoginInfo === "function" ? deps.LoginInfo : null;
    const osKeyStore = deps.osKeyStore ?? null;

    /**
     * Session-only keys (ADR-0022 §2), by provider. Lives as long as this store object: the
     * caller makes one per workspace document, so closing the document (or calling
     * clearMemory()) drops them.
     * @type {Map<string, string>}
     */
    const sessionKeys = new Map();

    /**
     * Writes run one after another (a second Save while the first still waits for the OS
     * key store would otherwise create two entries). Each write is chained onto the last.
     */
    let queue = Promise.resolve();
    /** @template T @param {() => Promise<T>} job @returns {Promise<T>} */
    function serial(job) {
      const run = queue.then(job, job);
      queue = run.then(() => {}, () => {});
      return run;
    }

    /**
     * Tabellify's entries for one provider. findLogins matches origin, form action and realm;
     * the username check keeps us to entries we made ourselves.
     * @param {string} provider
     * @returns {any[]}  Throws if the Login Manager throws (callers catch)
     */
    function findEntries(provider) {
      if (!logins) return [];
      const found = logins.findLogins(M.ORIGIN, null, M.realm(provider));
      return Array.from(found ?? []).filter((l) => l && l.username === M.USERNAME);
    }

    /**
     * Encrypt with the OS key store. Returns null when that is not possible, and also when
     * the result does not look encrypted (empty, or the key itself), so plain text can never
     * reach the Login Manager.
     * @param {string} plain
     * @returns {Promise<string | null>}
     */
    async function encrypt(plain) {
      if (!osKeyStore || typeof osKeyStore.encrypt !== "function") return null;
      try {
        const cipher = await osKeyStore.encrypt(plain);
        if (typeof cipher !== "string" || cipher === "" || cipher.includes(plain)) return null;
        return cipher;
      } catch {
        return null;
      }
    }

    /**
     * Remove the given entries. Returns how many were removed, or null if one failed.
     * @param {any[]} entries
     */
    function removeEntries(entries) {
      let removed = 0;
      try {
        for (const entry of entries) {
          logins.removeLogin(entry);
          removed++;
        }
      } catch {
        return null;
      }
      return removed;
    }

    /** @type {AiKeyStore} */
    const store = {
      /**
       * Save (or replace) the key for one provider.
       * @param {string} provider
       * @param {string} key
       * @returns {Promise<{ status: "saved", mode: string, oldEntryRemoved?: boolean } | { status: "error", code: string }>}
       */
      setKey(provider, key) {
        if (!M.isProvider(provider)) return Promise.resolve({ status: "error", code: M.ERRORS.BAD_PROVIDER });
        const clean = M.cleanKey(key);
        if (!clean.ok) return Promise.resolve({ status: "error", code: clean.code });
        return serial(async () => {
          const cipher = LoginInfo && logins ? await encrypt(clean.key) : null;
          if (cipher === null) {
            // ADR-0022 §2: no OS key store, so memory only. An older saved entry would come
            // back after a restart in place of the key the user just gave, so it is removed.
            sessionKeys.set(provider, clean.key);
            let oldEntryRemoved = true;
            try {
              oldEntryRemoved = removeEntries(findEntries(provider)) !== null;
            } catch {
              oldEntryRemoved = false;
            }
            return { status: "saved", mode: M.MODES.SESSION, oldEntryRemoved };
          }
          try {
            // The same 7 arguments, in the same order, as Zotero's own sync key entry.
            const info = new LoginInfo(M.ORIGIN, null, M.realm(provider), M.USERNAME, cipher, "", "");
            const existing = findEntries(provider);
            if (existing.length === 0) {
              await logins.addLoginAsync(info);
            } else {
              logins.modifyLogin(existing[0], info);
              // Duplicates (should not happen; e.g. made by hand) would hide the new key.
              if (removeEntries(existing.slice(1)) === null) return { status: "error", code: M.ERRORS.STORE_FAILED };
            }
          } catch {
            return { status: "error", code: M.ERRORS.STORE_FAILED };
          }
          sessionKeys.delete(provider);
          return { status: "saved", mode: M.MODES.PERSISTENT };
        });
      },

      /**
       * The key for one provider, decrypted. Call only right before a request is sent.
       * `key` is a non-enumerable property (see withHiddenKey()). Read `result.key` directly
       * and hand it straight to the network client; do NOT copy the result (spread,
       * Object.assign, structuredClone, JSON): a copy silently loses the key, and keeping
       * copies around is exactly what the hidden property is meant to prevent.
       * @param {string} provider
       * @returns {Promise<{ status: "found", key: string, mode: string } | { status: "none" } | { status: "error", code: string }>}
       */
      async getKey(provider) {
        if (!M.isProvider(provider)) return { status: "error", code: M.ERRORS.BAD_PROVIDER };
        const inMemory = sessionKeys.get(provider);
        if (inMemory !== undefined) return M.withHiddenKey({ status: "found", mode: M.MODES.SESSION }, inMemory);
        let entries;
        try {
          entries = findEntries(provider);
        } catch {
          return { status: "error", code: M.ERRORS.READ_FAILED };
        }
        if (entries.length === 0) return { status: "none" };
        if (!osKeyStore || typeof osKeyStore.decrypt !== "function") {
          return { status: "error", code: M.ERRORS.DECRYPT_FAILED };
        }
        try {
          // Default reauth = false: no OS re-authentication prompt is asked for.
          const plain = await osKeyStore.decrypt(entries[0].password);
          const clean = M.cleanKey(plain);
          if (!clean.ok) return { status: "error", code: M.ERRORS.DECRYPT_FAILED };
          return M.withHiddenKey({ status: "found", mode: M.MODES.PERSISTENT }, clean.key);
        } catch {
          return { status: "error", code: M.ERRORS.DECRYPT_FAILED };
        }
      },

      /**
       * Whether a key is saved for one provider, WITHOUT decrypting it (no OS key store
       * access, so no Keychain prompt just to draw the settings).
       * @param {string} provider
       * @returns {Promise<{ status: "saved", mode: string } | { status: "none" } | { status: "error", code: string }>}
       */
      async hasKey(provider) {
        if (!M.isProvider(provider)) return { status: "error", code: M.ERRORS.BAD_PROVIDER };
        if (sessionKeys.has(provider)) return { status: "saved", mode: M.MODES.SESSION };
        try {
          return findEntries(provider).length > 0 ? { status: "saved", mode: M.MODES.PERSISTENT } : { status: "none" };
        } catch {
          return { status: "error", code: M.ERRORS.READ_FAILED };
        }
      },

      /**
       * Forget the key for one provider: the session copy and every Tabellify entry for it.
       * Entries of other origins, realms or usernames are never touched.
       * @param {string} provider
       * @returns {Promise<{ status: "forgotten", removed: number } | { status: "error", code: string }>}
       */
      forgetKey(provider) {
        if (!M.isProvider(provider)) return Promise.resolve({ status: "error", code: M.ERRORS.BAD_PROVIDER });
        return serial(async () => {
          sessionKeys.delete(provider);
          let entries;
          try {
            entries = findEntries(provider);
          } catch {
            return { status: "error", code: M.ERRORS.READ_FAILED };
          }
          const removed = removeEntries(entries);
          if (removed === null) return { status: "error", code: M.ERRORS.REMOVE_FAILED };
          return { status: "forgotten", removed };
        });
      },

      /**
       * Forget every provider's key (ADR-0022 §7: the uninstall hook calls this). Goes on
       * after a failure, so one bad entry does not leave the others behind.
       * @returns {Promise<{ status: "forgotten", removed: number } | { status: "error", code: string, removed: number }>}
       */
      async forgetAll() {
        let removed = 0;
        let code = null;
        for (const provider of M.PROVIDERS) {
          const r = await store.forgetKey(provider);
          if (r.status === "forgotten") removed += r.removed;
          else code ??= r.code;
        }
        return code === null ? { status: "forgotten", removed } : { status: "error", code, removed };
      },

      /** Drop the session-only keys (e.g. on the workspace's unload). Saved entries stay. */
      clearMemory() {
        sessionKeys.clear();
      },
    };
    return store;
  },
};

// Frozen (shallow, plus the nested constant objects above): no other script can change these
// rules or constants at runtime, by mistake or on purpose. Methods still work, since they
// only read `this`. (RegExp constants are not frozen: a regular expression keeps its search
// position in `lastIndex`, which must stay writable.)
Object.freeze(TabellifyAiKeyStore);

/**
 * @typedef {{
 *   findLogins: (origin: string, actionOrigin: null, httpRealm: string) => any[],
 *   addLoginAsync: (info: any) => Promise<any>,
 *   modifyLogin: (oldLogin: any, newLogin: any) => void,
 *   removeLogin: (login: any) => void,
 * }} AiLogins
 * @typedef {new (origin: string, formActionOrigin: null, httpRealm: string, username: string,
 *   password: string, usernameField: string, passwordField: string) => any} AiLoginInfoCtor
 * @typedef {{
 *   encrypt: (plainText: string) => Promise<string>,
 *   decrypt: (cipherText: string) => Promise<string>,
 * }} AiOsKeyStore
 * @typedef {{
 *   setKey: (provider: string, key: string) => Promise<object>,
 *   getKey: (provider: string) => Promise<object>,
 *   hasKey: (provider: string) => Promise<object>,
 *   forgetKey: (provider: string) => Promise<object>,
 *   forgetAll: () => Promise<object>,
 *   clearMemory: () => void,
 * }} AiKeyStore
 */
