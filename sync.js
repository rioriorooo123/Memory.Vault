(function (root) {
  "use strict";
  const cryptoApi = globalThis.crypto || require("node:crypto").webcrypto;
  const enc = new TextEncoder();
  const dec = new TextDecoder("utf-8", { fatal: true });
  const APP = "memory-vault-sync:1:";
  const ITERATIONS = 600000;
  const PLAIN_CHUNK = 120000;
  const URL_KEY = "memory-vault-sync-url";
  const SESSION_KEY = "memory-vault-sync-session";
  const STATUS_KEY = "memory-vault-sync-status";
  const BASE_KEY = "memory-vault-sync-base";
  const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
  const P = () => root.Portable || require("./portable");

  const b64 = (a) => {
    let s = "";
    for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192));
    return btoa(s);
  };
  const un = (s) => Uint8Array.from(atob(s), (x) => x.charCodeAt(0));
  const b64url = (text) => b64(enc.encode(text)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const unb64url = (id) => {
    const pad = id.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((id.length + 3) % 4);
    return dec.decode(un(pad));
  };

  function storage(stay) {
    if (typeof localStorage === "undefined") return null;
    return stay ? localStorage : sessionStorage;
  }

  function normalizeUrl(value) {
    const url = new URL(String(value || "").trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw Error("Use an https sync URL");
    if (url.username || url.password) throw Error("Invalid sync URL");
    return url.origin;
  }

  function getUrl() {
    try {
      return localStorage.getItem(URL_KEY) || "";
    } catch {
      return "";
    }
  }

  function setUrl(value) {
    if (!value) {
      localStorage.removeItem(URL_KEY);
      return "";
    }
    const origin = normalizeUrl(value);
    localStorage.setItem(URL_KEY, origin);
    return origin;
  }

  function readSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeSession(session, stay) {
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    if (!session) return;
    const payload = JSON.stringify({
      username: session.username,
      token: session.token,
      expiresAt: session.expiresAt,
      authSalt: session.authSalt,
      encSalt: session.encSalt,
      stay: !!stay
    });
    storage(stay).setItem(SESSION_KEY, payload);
  }

  function readStatus() {
    try {
      return JSON.parse(localStorage.getItem(STATUS_KEY) || "null");
    } catch {
      return null;
    }
  }

  function writeStatus(status) {
    localStorage.setItem(STATUS_KEY, JSON.stringify(status));
  }

  async function deriveBits(passphrase, salt) {
    if (typeof passphrase !== "string" || passphrase.length < 12) throw Error("Use at least 12 characters");
    const key = await cryptoApi.subtle.importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await cryptoApi.subtle.deriveBits({ name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" }, key, 256));
  }

  async function deriveEncKey(passphrase, salt) {
    const bits = await deriveBits(passphrase, salt);
    return cryptoApi.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }

  function randomSalt() {
    return cryptoApi.getRandomValues(new Uint8Array(16));
  }

  async function makeAccountKeys(passphrase) {
    let authSalt = randomSalt();
    let encSalt = randomSalt();
    while (b64(authSalt) === b64(encSalt)) encSalt = randomSalt();
    const authKey = b64(await deriveBits(passphrase, authSalt));
    const encKey = await deriveEncKey(passphrase, encSalt);
    return { authSalt: b64(authSalt), encSalt: b64(encSalt), authKey, encKey };
  }

  async function unlockKeys(passphrase, authSalt, encSalt) {
    return {
      authKey: b64(await deriveBits(passphrase, un(authSalt))),
      encKey: await deriveEncKey(passphrase, un(encSalt))
    };
  }

  async function encryptBlob(encKey, recordId, plaintext) {
    const iv = cryptoApi.getRandomValues(new Uint8Array(12));
    const data = await cryptoApi.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(APP + recordId) },
      encKey,
      enc.encode(plaintext)
    );
    return JSON.stringify({ v: 1, iv: b64(iv), data: b64(new Uint8Array(data)) });
  }

  async function decryptBlob(encKey, recordId, blob) {
    const parsed = JSON.parse(blob);
    if (parsed?.v !== 1 || typeof parsed.iv !== "string" || typeof parsed.data !== "string") throw Error("Invalid ciphertext");
    const raw = await cryptoApi.subtle.decrypt(
      { name: "AES-GCM", iv: un(parsed.iv), additionalData: enc.encode(APP + recordId) },
      encKey,
      un(parsed.data)
    );
    return dec.decode(raw);
  }

  function splitPlain(text) {
    const bytes = enc.encode(text);
    if (bytes.length <= PLAIN_CHUNK) return [text];
    const parts = [];
    let start = 0;
    while (start < bytes.length) {
      let end = Math.min(start + PLAIN_CHUNK, bytes.length);
      while (end > start && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
      parts.push(dec.decode(bytes.subarray(start, end)));
      start = end;
    }
    return parts;
  }
  function chunkLogical(logical, index, total) {
    return "chunk:" + total + ":" + index + ":" + logical;
  }

  async function api(path, { method = "GET", token, body, url } = {}) {
    const base = url || getUrl();
    if (!base) throw Error("Set a sync server URL first");
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    let res;
    try {
      res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch {
      throw Error("Can't reach the sync server. Check the address or your connection.");
    }
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: "Invalid server response" };
    }
    if (!res.ok) {
      const err = Error(data.error || "Sync request failed");
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function logicalId(kind, id) {
    return kind === "deleted" ? "meta:deleted" : "record:" + JSON.stringify([kind, id]);
  }

  function serverId(logical) {
    return b64url(logical);
  }

  function assertUsername(username) {
    if (!USERNAME_RE.test(username || "")) throw Error("Use 3 to 32 letters, numbers, underscores or hyphens for the username.");
  }

  async function checkHealth(origin = getUrl()) {
    if (!origin) throw Error("Set a sync server URL first");
    let res;
    try {
      res = await fetch(origin + "/health", { headers: { Accept: "application/json" } });
    } catch {
      throw Error("Can't reach the sync server. Check the address or your connection.");
    }
    if (!res.ok) throw Error("The sync server did not answer a health check.");
    return true;
  }

  function explainError(err) {
    const message = typeof err?.message === "string" ? err.message : "";
    if (/Failed to fetch|Load failed|NetworkError|Can't reach the sync server/i.test(message) || err?.name === "TypeError") {
      return "Can't reach the sync server. Check the address or your connection.";
    }
    const map = {
      "Invalid signup payload": "Check the username and try creating the account again.",
      "Invalid signin payload": "Check the username and passphrase.",
      "Invalid username": "Use 3 to 32 letters, numbers, underscores or hyphens for the username.",
      "Invalid credentials": "The username or passphrase is incorrect.",
      "Sign in required": "Sign in again. This account session is no longer valid.",
      "Username taken": "That username is already taken.",
      "Revision conflict": "Another device synced at the same time. Sync again to merge both copies."
    };
    return map[message] || message || "Sync did not complete. Local data is unchanged.";
  }

  async function signup({ url, username, passphrase, stay }) {
    assertUsername(username);
    const origin = url ? setUrl(url) : getUrl();
    const keys = await makeAccountKeys(passphrase);
    const result = await api("/v1/auth/signup", {
      method: "POST",
      url: origin,
      body: { username, authSalt: keys.authSalt, encSalt: keys.encSalt, authKey: keys.authKey }
    });
    const session = { ...result, stay: !!stay };
    writeSession(session, stay);
    return { session, encKey: keys.encKey, authKey: keys.authKey };
  }

  async function signin({ url, username, passphrase, stay }) {
    assertUsername(username);
    const origin = url ? setUrl(url) : getUrl();
    const salts = await api("/v1/auth/salts?username=" + encodeURIComponent(username), { url: origin });
    const keys = await unlockKeys(passphrase, salts.authSalt, salts.encSalt);
    const result = await api("/v1/auth/signin", {
      method: "POST",
      url: origin,
      body: { username, authKey: keys.authKey }
    });
    const session = { ...result, stay: !!stay };
    writeSession(session, stay);
    return { session, encKey: keys.encKey, authKey: keys.authKey };
  }

  async function unlockSession(passphrase) {
    const session = readSession();
    if (!session) throw Error("Sign in first");
    const keys = await unlockKeys(passphrase, session.authSalt, session.encSalt);
    try {
      await api("/v1/account", { token: session.token });
    } catch (err) {
      if (err.status === 401) {
        writeSession(null);
        throw Error("Sign in required");
      }
      throw err;
    }
    return { session, encKey: keys.encKey, authKey: keys.authKey };
  }

  async function signout() {
    const session = readSession();
    if (session?.token) {
      try {
        await api("/v1/auth/signout", { method: "POST", token: session.token });
      } catch {}
    }
    writeSession(null);
  }

  async function deleteAccount(passphrase, existingKeys) {
    const unlocked = existingKeys?.authKey && existingKeys?.session ? existingKeys : await unlockSession(passphrase);
    await api("/v1/account", { method: "DELETE", token: unlocked.session.token, body: { authKey: unlocked.authKey } });
    writeSession(null);
    writeStatus(null);
    try { localStorage.removeItem(BASE_KEY); } catch {}
  }

  function pruneDeleted(state) {
    const Portable = P();
    const deleted = new Set(state.deleted);
    const records = Portable.prune(state.records, deleted);
    return { records, deleted: state.deleted };
  }

  function comparable(record) {
    return JSON.stringify(record, (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]]))
        : value
    );
  }
  function recordKey(record) {
    return JSON.stringify([record.type, record.id]);
  }
  function fingerprint(record) {
    const text = comparable(record);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16) + "-" + text.length.toString(16);
  }
  function readBase() {
    try {
      return JSON.parse(localStorage.getItem(BASE_KEY) || "null");
    } catch {
      return null;
    }
  }
  function writeBase(state, username) {
    const records = {};
    for (const record of state.records || []) records[recordKey(record)] = fingerprint(record);
    localStorage.setItem(BASE_KEY, JSON.stringify({ username: username || "", records, deleted: state.deleted || [] }));
  }
  function conflictCopy(record) {
    const suffix = "::conflict::" + fingerprint(record);
    const copy = { ...record, id: (record.id + suffix).slice(0, 2048) };
    if (copy.type === "memory" || copy.type === "profile") copy.status = "pending";
    if (copy.type === "conversation") {
      copy.title = ((record.title || record.source_id || "Conversation") + " (conflict)").slice(0, 2048);
      copy.active_leaf = null;
    }
    if (copy.type === "message") copy.conversation_id = record.conversation_id;
    return copy;
  }
  function mergeStates(local, remote, base = readBase()) {
    const Portable = P();
    const deleted = [...new Set([...(local.deleted || []), ...(remote.deleted || [])])];
    const localPruned = pruneDeleted({ records: local.records, deleted });
    const remotePruned = pruneDeleted({ records: remote.records, deleted });
    const localMap = new Map(localPruned.records.map((r) => [recordKey(r), r]));
    const remoteMap = new Map(remotePruned.records.map((r) => [recordKey(r), r]));
    const baseRecords = base?.records || {};
    const merged = [];
    const conflicts = [];
    const seen = new Set();
    for (const [key, localRecord] of localMap) {
      seen.add(key);
      const remoteRecord = remoteMap.get(key);
      if (!remoteRecord) {
        merged.push(localRecord);
        continue;
      }
      if (comparable(localRecord) === comparable(remoteRecord)) {
        merged.push(localRecord);
        continue;
      }
      const basePrint = baseRecords[key];
      const localUnchanged = basePrint && fingerprint(localRecord) === basePrint;
      const remoteUnchanged = basePrint && fingerprint(remoteRecord) === basePrint;
      if (localUnchanged && !remoteUnchanged) {
        merged.push(remoteRecord);
        continue;
      }
      if (remoteUnchanged && !localUnchanged) {
        merged.push(localRecord);
        continue;
      }
      merged.push(localRecord);
      const copy = conflictCopy(remoteRecord);
      if (!localMap.has(recordKey(copy)) && !remoteMap.has(recordKey(copy))) merged.push(copy);
      conflicts.push({ id: localRecord.id, type: localRecord.type });
    }
    for (const [key, remoteRecord] of remoteMap) {
      if (seen.has(key)) continue;
      merged.push(remoteRecord);
    }
    const next = pruneDeleted({ records: merged, deleted });
    Portable.snapshot(next);
    return Object.assign(next, { conflicts });
  }

  async function pullState(session, encKey) {
    const listed = await api("/v1/records", { token: session.token });
    const remote = { records: [], deleted: [] };
    const revisions = {};
    const chunks = {};
    for (const item of listed.records) {
      revisions[item.id] = item.revision;
      const logical = unb64url(item.id);
      const got = await api("/v1/records/" + encodeURIComponent(item.id), { token: session.token });
      const plain = await decryptBlob(encKey, logical, got.blob);
      if (logical === "meta:deleted") {
        remote.deleted = JSON.parse(plain);
        continue;
      }
      const chunkMatch = /^chunk:(\d+):(\d+):(.*)$/.exec(logical);
      if (chunkMatch) {
        const base = chunkMatch[3];
        chunks[base] = chunks[base] || [];
        chunks[base][Number(chunkMatch[2])] = plain;
        chunks[base].n = Number(chunkMatch[1]);
        continue;
      }
      remote.records.push(JSON.parse(plain));
    }
    for (const [base, parts] of Object.entries(chunks)) {
      const text = Array.from({ length: parts.n }, (_, i) => parts[i]).join("");
      remote.records.push(JSON.parse(text));
    }
    return { state: remote, revisions };
  }

  async function putRecord(session, encKey, logical, plaintext, revisions) {
    const parts = splitPlain(plaintext);
    const ids = parts.length === 1 ? [logical] : parts.map((_, i) => chunkLogical(logical, i, parts.length));
    const written = [];
    for (let i = 0; i < parts.length; i++) {
      const id = serverId(ids[i]);
      const blob = await encryptBlob(encKey, ids[i], parts[i]);
      const revision = revisions[id] || 0;
      const result = await api("/v1/records/" + encodeURIComponent(id), {
        method: "PUT",
        token: session.token,
        body: { revision, blob }
      });
      written.push(id);
      revisions[id] = result.revision;
    }
    return written;
  }

  async function pushState(session, encKey, state, revisions) {
    const keep = new Set();
    const deletedBlob = JSON.stringify(state.deleted || []);
    keep.add(serverId("meta:deleted"));
    await putRecord(session, encKey, "meta:deleted", deletedBlob, revisions);
    for (const record of state.records) {
      const logical = logicalId(record.type, record.id);
      const ids = await putRecord(session, encKey, logical, JSON.stringify(record), revisions);
      for (const id of ids) keep.add(id);
    }
    for (const [id, revision] of Object.entries(revisions)) {
      if (keep.has(id)) continue;
      try {
        await api("/v1/records/" + encodeURIComponent(id), {
          method: "DELETE",
          token: session.token,
          body: { revision }
        });
      } catch (err) {
        if (err.status !== 404) throw err;
      }
    }
  }

  async function sync(localState, passphrase, existingKeys) {
    const unlocked = existingKeys?.encKey && existingKeys?.session
      ? existingKeys
      : await unlockSession(passphrase);
    let lastError;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const pulled = await pullState(unlocked.session, unlocked.encKey);
        const merged = mergeStates(localState, pulled.state);
        const conflicts = merged.conflicts || [];
        delete merged.conflicts;
        await pushState(unlocked.session, unlocked.encKey, merged, pulled.revisions);
        writeBase(merged, unlocked.session.username);
        const status = { at: Date.now(), records: merged.records.length, username: unlocked.session.username, conflicts: conflicts.length };
        writeStatus(status);
        return { state: merged, status, conflicts, encKey: unlocked.encKey, authKey: unlocked.authKey, session: unlocked.session };
      } catch (err) {
        lastError = err;
        if (err.status === 401) {
          writeSession(null);
          throw Error("Sign in required");
        }
        if (err.status !== 409) throw err;
      }
    }
    throw lastError;
  }

  async function changePassphrase(currentPass, nextPass) {
    const unlocked = await unlockSession(currentPass);
    const pulled = await pullState(unlocked.session, unlocked.encKey);
    const keys = await makeAccountKeys(nextPass);
    const records = [];
    const add = async (logical, plaintext) => {
      const parts = splitPlain(plaintext);
      const ids = parts.length === 1 ? [logical] : parts.map((_, i) => chunkLogical(logical, i, parts.length));
      for (let i = 0; i < parts.length; i++) {
        records.push({ id: serverId(ids[i]), blob: await encryptBlob(keys.encKey, ids[i], parts[i]) });
      }
    };
    await add("meta:deleted", JSON.stringify(pulled.state.deleted || []));
    for (const record of pulled.state.records) {
      await add(logicalId(record.type, record.id), JSON.stringify(record));
    }
    await api("/v1/account/passphrase", {
      method: "POST",
      token: unlocked.session.token,
      body: {
        authKey: unlocked.authKey,
        newAuthKey: keys.authKey,
        newAuthSalt: keys.authSalt,
        newEncSalt: keys.encSalt,
        records
      }
    });
    const session = { ...unlocked.session, authSalt: keys.authSalt, encSalt: keys.encSalt };
    writeSession(session, !!session.stay);
    return { session, encKey: keys.encKey, authKey: keys.authKey };
  }

  const apiOut = {
    ITERATIONS,
    normalizeUrl,
    getUrl,
    setUrl,
    readSession,
    writeSession,
    readStatus,
    makeAccountKeys,
    unlockKeys,
    encryptBlob,
    decryptBlob,
    splitPlain,
    chunkLogical,
    mergeStates,
    fingerprint,
    readBase,
    writeBase,
    checkHealth,
    explainError,
    validUsername: (username) => USERNAME_RE.test(username || ""),
    signup,
    signin,
    unlockSession,
    signout,
    deleteAccount,
    sync,
    changePassphrase,
    logicalId,
    serverId
  };
  if (typeof module !== "undefined") module.exports = apiOut;
  else root.Sync = apiOut;
})(globalThis);
