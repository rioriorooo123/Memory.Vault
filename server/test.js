"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("./index");

function salt() {
  return crypto.randomBytes(16).toString("base64");
}
function authKey() {
  return crypto.randomBytes(32).toString("base64");
}
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mv-sync-"));
}

async function withServer(overrides, fn) {
  const dataDir = overrides.dataDir || tmpDir();
  const app = createServer({ host: "127.0.0.1", port: 0, dataDir, ...overrides });
  const addr = await app.listen();
  const base = "http://127.0.0.1:" + addr.port;
  try {
    await fn({ app, base, dataDir });
  } finally {
    await app.close();
  }
}

async function req(base, pathName, { method = "GET", token, body, origin } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  if (origin) headers.Origin = origin;
  const res = await fetch(base + pathName, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}

async function signup(base, username, key = authKey()) {
  const authSalt = salt();
  let encSalt = salt();
  while (encSalt === authSalt) encSalt = salt();
  const created = await req(base, "/v1/auth/signup", {
    method: "POST",
    body: { username, authSalt, encSalt, authKey: key }
  });
  return { ...created, key, authSalt, encSalt };
}

test("usernames may include hyphens and reject other punctuation", async () => {
  await withServer({}, async ({ base }) => {
    const created = await signup(base, "device-b");
    assert.equal(created.status, 201);
    const bad = await signup(base, "no spaces");
    assert.equal(bad.status, 400);
  });
});

test("health and cors allow github pages and localhost only", async () => {
  await withServer({}, async ({ base }) => {
    const health = await req(base, "/health");
    assert.equal(health.status, 200);
    const pages = await req(base, "/health", { origin: "https://rioriorooo123.github.io" });
    assert.equal(pages.headers.get("access-control-allow-origin"), "https://rioriorooo123.github.io");
    const local = await req(base, "/health", { origin: "http://127.0.0.1:8000" });
    assert.equal(local.headers.get("access-control-allow-origin"), "http://127.0.0.1:8000");
    const evil = await req(base, "/health", { origin: "https://evil.example" });
    assert.equal(evil.headers.get("access-control-allow-origin"), null);
  });
});

test("signup, signin, signout and session tokens are hashed at rest", async () => {
  await withServer({}, async ({ base, dataDir }) => {
    const created = await signup(base, "alice_1");
    assert.equal(created.status, 201);
    assert.match(created.data.token, /^[A-Za-z0-9_-]{43}$/);
    const stored = fs.readFileSync(path.join(dataDir, "store.json"), "utf8");
    assert.equal(stored.includes(created.data.token), false);
    assert.equal(stored.includes(created.key), false);
    const bad = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "alice_1", authKey: authKey() } });
    assert.equal(bad.status, 401);
    const ok = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "alice_1", authKey: created.key } });
    assert.equal(ok.status, 200);
    const account = await req(base, "/v1/account", { token: ok.data.token });
    assert.equal(account.data.username, "alice_1");
    const out = await req(base, "/v1/auth/signout", { method: "POST", token: ok.data.token });
    assert.equal(out.status, 200);
    const after = await req(base, "/v1/account", { token: ok.data.token });
    assert.equal(after.status, 401);
  });
});

test("lockout after repeated failures and auth rate limit", async () => {
  await withServer({ lockoutThreshold: 3, lockoutMs: 60000, authRateLimit: 8, authRateWindowMs: 60000 }, async ({ base }) => {
    const created = await signup(base, "locked_user");
    for (let i = 0; i < 2; i++) {
      const fail = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "locked_user", authKey: authKey() } });
      assert.equal(fail.status, 401);
    }
    const locked = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "locked_user", authKey: authKey() } });
    assert.equal(locked.status, 423);
    const still = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "locked_user", authKey: created.key } });
    assert.equal(still.status, 423);
  });
  await withServer({ authRateLimit: 3, authRateWindowMs: 60000 }, async ({ base }) => {
    await signup(base, "rate_user");
    let last;
    for (let i = 0; i < 4; i++) {
      last = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "rate_user", authKey: authKey() } });
    }
    assert.equal(last.status, 429);
  });
});

test("users cannot read or write each other's records", async () => {
  await withServer({}, async ({ base }) => {
    const a = await signup(base, "user_a");
    const b = await signup(base, "user_b");
    const put = await req(base, "/v1/records/alpha", { method: "PUT", token: a.data.token, body: { revision: 0, blob: "cipher-a" } });
    assert.equal(put.status, 200);
    const stolen = await req(base, "/v1/records/alpha", { token: b.data.token });
    assert.equal(stolen.status, 404);
    const listB = await req(base, "/v1/records", { token: b.data.token });
    assert.deepEqual(listB.data.records, []);
    const overwrite = await req(base, "/v1/records/alpha", { method: "PUT", token: b.data.token, body: { revision: 0, blob: "cipher-b" } });
    assert.equal(overwrite.status, 200);
    const stillA = await req(base, "/v1/records/alpha", { token: a.data.token });
    assert.equal(stillA.data.blob, "cipher-a");
  });
});

test("stale writes return 409 and deletes require the current revision", async () => {
  await withServer({}, async ({ base }) => {
    const user = await signup(base, "rev_user");
    const first = await req(base, "/v1/records/note", { method: "PUT", token: user.data.token, body: { revision: 0, blob: "one" } });
    assert.equal(first.data.revision, 1);
    const stale = await req(base, "/v1/records/note", { method: "PUT", token: user.data.token, body: { revision: 0, blob: "two" } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.revision, 1);
    const second = await req(base, "/v1/records/note", { method: "PUT", token: user.data.token, body: { revision: 1, blob: "two" } });
    assert.equal(second.data.revision, 2);
    const badDelete = await req(base, "/v1/records/note", { method: "DELETE", token: user.data.token, body: { revision: 1 } });
    assert.equal(badDelete.status, 409);
    const gone = await req(base, "/v1/records/note", { method: "DELETE", token: user.data.token, body: { revision: 2 } });
    assert.equal(gone.status, 200);
  });
});

test("chunk-sized records, quotas and oversized payloads", async () => {
  await withServer({ maxRecordBytes: 64, maxUserBytes: 120, maxRecords: 3 }, async ({ base }) => {
    const user = await signup(base, "chunk_user");
    const a = await req(base, "/v1/records/c0", { method: "PUT", token: user.data.token, body: { revision: 0, blob: "a".repeat(40) } });
    const b = await req(base, "/v1/records/c1", { method: "PUT", token: user.data.token, body: { revision: 0, blob: "b".repeat(40) } });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const tooBig = await req(base, "/v1/records/c2", { method: "PUT", token: user.data.token, body: { revision: 0, blob: "c".repeat(80) } });
    assert.equal(tooBig.status, 413);
    const quota = await req(base, "/v1/records/c2", { method: "PUT", token: user.data.token, body: { revision: 0, blob: "c".repeat(50) } });
    assert.equal(quota.status, 413);
    const got = await req(base, "/v1/records/c0", { token: user.data.token });
    assert.equal(got.data.blob, "a".repeat(40));
  });
});

test("delete account removes records and passphrase change replaces ciphertext", async () => {
  await withServer({}, async ({ base, dataDir }) => {
    const user = await signup(base, "erase_me");
    await req(base, "/v1/records/secret", { method: "PUT", token: user.data.token, body: { revision: 0, blob: "old-cipher" } });
    const nextKey = authKey();
    const changed = await req(base, "/v1/account/passphrase", {
      method: "POST",
      token: user.data.token,
      body: {
        authKey: user.key,
        newAuthKey: nextKey,
        newAuthSalt: salt(),
        newEncSalt: salt(),
        records: [{ id: "secret", blob: "new-cipher" }]
      }
    });
    assert.equal(changed.status, 200);
    const stored = fs.readFileSync(path.join(dataDir, "store.json"), "utf8");
    assert.equal(stored.includes("old-cipher"), false);
    assert.equal(stored.includes("new-cipher"), true);
    const oldLogin = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "erase_me", authKey: user.key } });
    assert.equal(oldLogin.status, 401);
    const newLogin = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "erase_me", authKey: nextKey } });
    assert.equal(newLogin.status, 200);
    const removed = await req(base, "/v1/account", { method: "DELETE", token: newLogin.data.token, body: { authKey: nextKey } });
    assert.equal(removed.status, 200);
    const missing = await req(base, "/v1/auth/signin", { method: "POST", body: { username: "erase_me", authKey: nextKey } });
    assert.equal(missing.status, 401);
    const dump = fs.readFileSync(path.join(dataDir, "store.json"), "utf8");
    assert.equal(dump.includes("erase_me"), false);
    assert.equal(dump.includes("new-cipher"), false);
  });
});

test("stored data never contains plaintext vault contents or the passphrase", async () => {
  const Portable = require("../portable");
  const Sync = require("../sync");
  const memory = new Map();
  global.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k)
  };
  global.sessionStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {}
  };
  await withServer({}, async ({ base, dataDir }) => {
    Sync.setUrl(base);
    const passphrase = "synthetic sync passphrase";
    const secret = "PLAINTEXT_VAULT_SECRET_VALUE";
    await Sync.signup({ username: "vault_user", passphrase, stay: true });
    const state = Portable.merge(Portable.empty(), [{
      type: "conversation", id: "demo:c", provider: "generic", source_id: "c", active_leaf: "demo:c:a", title: "Demo"
    }, {
      type: "message", id: "demo:c:a", conversation_id: "demo:c", source_id: "a", parent_id: null, role: "user", created_at: null,
      parts: [{ kind: "text", text: secret }]
    }]).next;
    await Sync.sync(state, passphrase);
    const dump = fs.readFileSync(path.join(dataDir, "store.json"), "utf8");
    assert.equal(dump.includes(secret), false);
    assert.equal(dump.includes(passphrase), false);
    assert.equal(dump.includes("demo:c:a"), false);
    const session = JSON.parse(memory.get("memory-vault-sync-session"));
    assert.equal(JSON.stringify(session).includes(passphrase), false);
    assert.equal("token" in session, true);
    const pulled = await Sync.sync(Portable.empty(), passphrase);
    assert.equal(pulled.state.records.some((r) => r.parts?.[0]?.text === secret), true);
  });
});
