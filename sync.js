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
    const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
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

  async function signup({ url, username, passphrase, stay }) {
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
    await api("/v1/account", { token: session.token });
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

  async function deleteAccount(passphrase) {
    const unlocked = await unlockSession(passphrase);
    await api("/v1/account", { method: "DELETE", token: unlocked.session.token, body: { authKey: unlocked.authKey } });
    writeSession(null);
    writeStatus(null);
  }

  function pruneDeleted(state) {
    const Portable = P();
    const deleted = new Set(state.deleted);
    const records = state.records.filter((r) => !deleted.has(JSON.stringify([r.type, r.id])));
    return { records, deleted: state.deleted };
  }

  function mergeStates(local, remote) {
    const Portable = P();
    const deleted = [...new Set([...(local.deleted || []), ...(remote.deleted || [])])];
    const localPruned = pruneDeleted({ records: local.records, deleted });
    const remotePruned = pruneDeleted({ records: remote.records, deleted });
    const merged = Portable.merge({ records: localPruned.records, deleted }, remotePruned.records);
    const next = pruneDeleted({ records: merged.next.records, deleted });
    Portable.snapshot(next);
    return next;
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

  async function sync(localState, passphrase) {
    const unlocked = await unlockSession(passphrase);
    let lastError;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const pulled = await pullState(unlocked.session, unlocked.encKey);
        const merged = mergeStates(localState, pulled.state);
        await pushState(unlocked.session, unlocked.encKey, merged, pulled.revisions);
        const status = { at: Date.now(), records: merged.records.length, username: unlocked.session.username };
        writeStatus(status);
        return { state: merged, status, encKey: unlocked.encKey, authKey: unlocked.authKey, session: unlocked.session };
      } catch (err) {
        lastError = err;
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
