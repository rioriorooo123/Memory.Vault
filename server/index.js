"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { URL } = require("node:url");

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const RECORD_ID_RE = /^[A-Za-z0-9._~-]{1,16000}$/;
const AUTH_KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
const SALT_RE = /^[A-Za-z0-9+/]{22}==$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error("Invalid " + name);
  return Math.floor(n);
}

function loadConfig(overrides = {}) {
  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(__dirname, "data");
  return {
    host: overrides.host || process.env.HOST || "0.0.0.0",
    port: overrides.port ?? envInt("PORT", 8787),
    dataDir,
    dataFile: path.join(dataDir, "store.json"),
    maxRecordBytes: overrides.maxRecordBytes ?? envInt("MAX_RECORD_BYTES", 256 * 1024),
    maxUserBytes: overrides.maxUserBytes ?? envInt("MAX_USER_BYTES", 25 * 1024 * 1024),
    maxRecords: overrides.maxRecords ?? envInt("MAX_RECORDS", 20000),
    maxBodyBytes: overrides.maxBodyBytes ?? envInt("MAX_BODY_BYTES", 512 * 1024),
    sessionMs: overrides.sessionMs ?? envInt("SESSION_DAYS", 30) * 24 * 60 * 60 * 1000,
    lockoutThreshold: overrides.lockoutThreshold ?? envInt("LOCKOUT_THRESHOLD", 5),
    lockoutMs: overrides.lockoutMs ?? envInt("LOCKOUT_MS", 15 * 60 * 1000),
    authRateLimit: overrides.authRateLimit ?? envInt("AUTH_RATE_LIMIT", 30),
    authRateWindowMs: overrides.authRateWindowMs ?? envInt("AUTH_RATE_WINDOW_MS", 15 * 60 * 1000),
    extraOrigins: (overrides.extraOrigins || process.env.CORS_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    now: overrides.now || (() => Date.now())
  };
}

function emptyStore() {
  return { users: {}, sessions: {}, records: {} };
}

function createStore(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let data = emptyStore();
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    data = {
      users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
      sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
      records: parsed.records && typeof parsed.records === "object" ? parsed.records : {}
    };
  }
  let chain = Promise.resolve();
  function persist() {
    const tmp = file + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  }
  function mutate(fn) {
    const run = chain.then(() => {
      const result = fn(data);
      persist();
      return result;
    });
    chain = run.then(() => {}, () => {});
    return run;
  }
  function read(fn) {
    return chain.then(() => fn(data));
  }
  return { mutate, read, snapshot: () => data, file };
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function scryptHash(secret, salt) {
  return crypto.scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 }).toString("base64");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function randomToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function allowedOrigin(origin, extraOrigins) {
  if (!origin) return false;
  if (origin === "https://rioriorooo123.github.io") return true;
  if (extraOrigins.includes(origin)) return true;
  try {
    const url = new URL(origin);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return local && (url.protocol === "http:" || url.protocol === "https:");
  } catch {
    return false;
  }
}

function json(res, status, body, origin) {
  const payload = JSON.stringify(body);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
    headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS";
    headers["Access-Control-Max-Age"] = "600";
  }
  res.writeHead(status, headers);
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function clientIp(req) {
  return req.socket.remoteAddress || "unknown";
}

function bearer(req) {
  const header = req.headers.authorization || "";
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header);
  return match ? match[1] : null;
}

function userBytes(records) {
  let total = 0;
  for (const rec of Object.values(records || {})) total += Buffer.byteLength(rec.blob || "", "utf8");
  return total;
}

function pruneSessions(store, now) {
  for (const [hash, session] of Object.entries(store.sessions)) {
    if (!session || session.expiresAt <= now) delete store.sessions[hash];
  }
}

function createServer(overrides = {}) {
  const config = loadConfig(overrides);
  const store = createStore(config.dataFile);
  const rate = new Map();
  const dummySalt = crypto.randomBytes(16);
  const dummyHash = scryptHash("dummy-auth-key-value-not-used-000", dummySalt);

  function hitRate(ip) {
    const now = config.now();
    const entry = rate.get(ip);
    if (!entry || entry.resetAt <= now) {
      rate.set(ip, { count: 1, resetAt: now + config.authRateWindowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= config.authRateLimit;
  }

  async function authenticate(req) {
    const token = bearer(req);
    if (!token) return null;
    const hash = sha256Hex(token);
    return store.read((data) => {
      pruneSessions(data, config.now());
      const session = data.sessions[hash];
      if (!session || session.expiresAt <= config.now()) return null;
      if (!data.users[session.username]) return null;
      return { username: session.username, tokenHash: hash };
    });
  }

  function issueSession(data, username) {
    pruneSessions(data, config.now());
    const token = randomToken();
    const expiresAt = config.now() + config.sessionMs;
    data.sessions[sha256Hex(token)] = { username, expiresAt };
    return { token, expiresAt };
  }

  async function handle(req, res) {
    const originHeader = req.headers.origin;
    const corsOrigin = allowedOrigin(originHeader, config.extraOrigins) ? originHeader : null;
    if (req.method === "OPTIONS") {
      if (!corsOrigin) {
        res.writeHead(403, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      res.writeHead(204, {
        "Access-Control-Allow-Origin": corsOrigin,
        Vary: "Origin",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Max-Age": "600"
      });
      res.end();
      return;
    }

    const url = new URL(req.url, "http://sync.local");
    const send = (status, body) => json(res, status, body, corsOrigin);

    try {
      if (req.method === "GET" && url.pathname === "/health") {
        send(200, { ok: true, app: "memory-vault-sync" });
        return;
      }

      const authLimited = url.pathname.startsWith("/v1/auth/") ||
        (url.pathname === "/v1/account" && req.method === "DELETE") ||
        url.pathname === "/v1/account/passphrase";
      if (authLimited && !hitRate(clientIp(req))) {
        send(429, { error: "Too many attempts. Try again later." });
        return;
      }

      if (req.method === "GET" && url.pathname === "/v1/auth/salts") {
        const username = url.searchParams.get("username") || "";
        if (!USERNAME_RE.test(username)) {
          send(400, { error: "Invalid username" });
          return;
        }
        const user = await store.read((data) => data.users[username] || null);
        if (!user) {
          send(401, { error: "Invalid credentials" });
          return;
        }
        send(200, { authSalt: user.authSalt, encSalt: user.encSalt });
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/auth/signup") {
        const body = await readBody(req, config.maxBodyBytes);
        const username = body.username;
        if (!USERNAME_RE.test(username) || !SALT_RE.test(body.authSalt) || !SALT_RE.test(body.encSalt) || !AUTH_KEY_RE.test(body.authKey)) {
          send(400, { error: "Invalid signup payload" });
          return;
        }
        if (body.authSalt === body.encSalt) {
          send(400, { error: "Salts must be distinct" });
          return;
        }
        const created = await store.mutate((data) => {
          if (data.users[username]) return null;
          const hashSalt = crypto.randomBytes(16);
          data.users[username] = {
            authSalt: body.authSalt,
            encSalt: body.encSalt,
            authHashSalt: hashSalt.toString("base64"),
            authHash: scryptHash(body.authKey, hashSalt),
            failed: 0,
            lockedUntil: 0,
            createdAt: config.now()
          };
          data.records[username] = {};
          return issueSession(data, username);
        });
        if (!created) {
          send(409, { error: "Username is taken" });
          return;
        }
        send(201, { username, token: created.token, expiresAt: created.expiresAt, authSalt: body.authSalt, encSalt: body.encSalt });
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/auth/signin") {
        const body = await readBody(req, config.maxBodyBytes);
        const username = body.username;
        if (!USERNAME_RE.test(username) || !AUTH_KEY_RE.test(body.authKey)) {
          send(400, { error: "Invalid signin payload" });
          return;
        }
        const result = await store.mutate((data) => {
          const user = data.users[username];
          const now = config.now();
          if (!user) {
            scryptHash(body.authKey, dummySalt);
            return { status: 401, body: { error: "Invalid credentials" } };
          }
          if (user.lockedUntil > now) {
            return { status: 423, body: { error: "Account temporarily locked" } };
          }
          const hashSalt = Buffer.from(user.authHashSalt, "base64");
          const attempt = scryptHash(body.authKey, hashSalt);
          if (!safeEqual(attempt, user.authHash)) {
            user.failed = (user.failed || 0) + 1;
            if (user.failed >= config.lockoutThreshold) {
              user.lockedUntil = now + config.lockoutMs;
              user.failed = 0;
              return { status: 423, body: { error: "Account temporarily locked" } };
            }
            return { status: 401, body: { error: "Invalid credentials" } };
          }
          user.failed = 0;
          user.lockedUntil = 0;
          const session = issueSession(data, username);
          return {
            status: 200,
            body: {
              username,
              token: session.token,
              expiresAt: session.expiresAt,
              authSalt: user.authSalt,
              encSalt: user.encSalt
            }
          };
        });
        send(result.status, result.body);
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/auth/signout") {
        const auth = await authenticate(req);
        if (!auth) {
          send(401, { error: "Sign in required" });
          return;
        }
        await store.mutate((data) => {
          delete data.sessions[auth.tokenHash];
        });
        send(200, { ok: true });
        return;
      }

      if (req.method === "GET" && url.pathname === "/v1/account") {
        const auth = await authenticate(req);
        if (!auth) {
          send(401, { error: "Sign in required" });
          return;
        }
        const user = await store.read((data) => data.users[auth.username]);
        send(200, { username: auth.username, authSalt: user.authSalt, encSalt: user.encSalt });
        return;
      }

      if (req.method === "DELETE" && url.pathname === "/v1/account") {
        const auth = await authenticate(req);
        if (!auth) {
          send(401, { error: "Sign in required" });
          return;
        }
        const body = await readBody(req, config.maxBodyBytes);
        if (!AUTH_KEY_RE.test(body.authKey || "")) {
          send(400, { error: "Current passphrase verifier required" });
          return;
        }
        const deleted = await store.mutate((data) => {
          const user = data.users[auth.username];
          if (!user) return false;
          const attempt = scryptHash(body.authKey, Buffer.from(user.authHashSalt, "base64"));
          if (!safeEqual(attempt, user.authHash)) return false;
          delete data.users[auth.username];
          delete data.records[auth.username];
          for (const [hash, session] of Object.entries(data.sessions)) {
            if (session.username === auth.username) delete data.sessions[hash];
          }
          return true;
        });
        if (!deleted) {
          send(401, { error: "Invalid credentials" });
          return;
        }
        send(200, { ok: true });
        return;
      }

      if (req.method === "POST" && url.pathname === "/v1/account/passphrase") {
        const auth = await authenticate(req);
        if (!auth) {
          send(401, { error: "Sign in required" });
          return;
        }
        const body = await readBody(req, Math.max(config.maxBodyBytes, config.maxUserBytes + 4096));
        if (!AUTH_KEY_RE.test(body.authKey || "") || !AUTH_KEY_RE.test(body.newAuthKey || "") ||
            !SALT_RE.test(body.newAuthSalt || "") || !SALT_RE.test(body.newEncSalt || "") ||
            body.newAuthSalt === body.newEncSalt || !Array.isArray(body.records)) {
          send(400, { error: "Invalid passphrase change payload" });
          return;
        }
        const changed = await store.mutate((data) => {
          const user = data.users[auth.username];
          if (!user) return { status: 401, body: { error: "Invalid credentials" } };
          const attempt = scryptHash(body.authKey, Buffer.from(user.authHashSalt, "base64"));
          if (!safeEqual(attempt, user.authHash)) return { status: 401, body: { error: "Invalid credentials" } };
          const nextRecords = {};
          let total = 0;
          if (body.records.length > config.maxRecords) return { status: 413, body: { error: "Record quota exceeded" } };
          for (const rec of body.records) {
            if (!rec || !RECORD_ID_RE.test(rec.id) || typeof rec.blob !== "string") {
              return { status: 400, body: { error: "Invalid record" } };
            }
            const size = Buffer.byteLength(rec.blob, "utf8");
            if (size > config.maxRecordBytes) return { status: 413, body: { error: "Record too large" } };
            total += size;
            nextRecords[rec.id] = { revision: 1, blob: rec.blob, updatedAt: config.now() };
          }
          if (total > config.maxUserBytes) return { status: 413, body: { error: "Storage quota exceeded" } };
          const hashSalt = crypto.randomBytes(16);
          user.authSalt = body.newAuthSalt;
          user.encSalt = body.newEncSalt;
          user.authHashSalt = hashSalt.toString("base64");
          user.authHash = scryptHash(body.newAuthKey, hashSalt);
          user.failed = 0;
          user.lockedUntil = 0;
          data.records[auth.username] = nextRecords;
          for (const [hash, session] of Object.entries(data.sessions)) {
            if (session.username === auth.username && hash !== auth.tokenHash) delete data.sessions[hash];
          }
          return { status: 200, body: { ok: true, authSalt: user.authSalt, encSalt: user.encSalt } };
        });
        send(changed.status, changed.body);
        return;
      }

      if (url.pathname === "/v1/records" && req.method === "GET") {
        const auth = await authenticate(req);
        if (!auth) {
          send(401, { error: "Sign in required" });
          return;
        }
        const list = await store.read((data) => {
          const records = data.records[auth.username] || {};
          return Object.entries(records).map(([id, rec]) => ({
            id,
            revision: rec.revision,
            size: Buffer.byteLength(rec.blob, "utf8"),
            updatedAt: rec.updatedAt
          }));
        });
        send(200, { records: list });
        return;
      }

      const recordMatch = /^\/v1\/records\/(.+)$/.exec(url.pathname);
      if (recordMatch) {
        const auth = await authenticate(req);
        if (!auth) {
          send(401, { error: "Sign in required" });
          return;
        }
        let id;
        try {
          id = decodeURIComponent(recordMatch[1]);
        } catch {
          send(400, { error: "Invalid record id" });
          return;
        }
        if (!RECORD_ID_RE.test(id)) {
          send(400, { error: "Invalid record id" });
          return;
        }

        if (req.method === "GET") {
          const rec = await store.read((data) => (data.records[auth.username] || {})[id] || null);
          if (!rec) {
            send(404, { error: "Not found" });
            return;
          }
          send(200, { id, revision: rec.revision, blob: rec.blob, updatedAt: rec.updatedAt });
          return;
        }

        if (req.method === "PUT") {
          const body = await readBody(req, config.maxBodyBytes);
          if (typeof body.blob !== "string" || !Number.isSafeInteger(body.revision) || body.revision < 0) {
            send(400, { error: "Invalid record payload" });
            return;
          }
          const size = Buffer.byteLength(body.blob, "utf8");
          if (size > config.maxRecordBytes) {
            send(413, { error: "Record too large" });
            return;
          }
          const written = await store.mutate((data) => {
            const records = data.records[auth.username] || (data.records[auth.username] = {});
            const current = records[id];
            const currentRev = current ? current.revision : 0;
            if (body.revision !== currentRev) {
              return { status: 409, body: { error: "Revision conflict", revision: currentRev } };
            }
            const nextCount = current ? Object.keys(records).length : Object.keys(records).length + 1;
            if (nextCount > config.maxRecords) return { status: 413, body: { error: "Record quota exceeded" } };
            const nextBytes = userBytes(records) - (current ? Buffer.byteLength(current.blob, "utf8") : 0) + size;
            if (nextBytes > config.maxUserBytes) return { status: 413, body: { error: "Storage quota exceeded" } };
            const revision = currentRev + 1;
            records[id] = { revision, blob: body.blob, updatedAt: config.now() };
            return { status: 200, body: { id, revision } };
          });
          send(written.status, written.body);
          return;
        }

        if (req.method === "DELETE") {
          const body = await readBody(req, config.maxBodyBytes);
          if (!Number.isSafeInteger(body.revision) || body.revision < 1) {
            send(400, { error: "Invalid record payload" });
            return;
          }
          const removed = await store.mutate((data) => {
            const records = data.records[auth.username] || {};
            const current = records[id];
            if (!current) return { status: 404, body: { error: "Not found" } };
            if (body.revision !== current.revision) {
              return { status: 409, body: { error: "Revision conflict", revision: current.revision } };
            }
            delete records[id];
            return { status: 200, body: { ok: true } };
          });
          send(removed.status, removed.body);
          return;
        }
      }

      send(404, { error: "Not found" });
    } catch (err) {
      const status = err.status || 500;
      send(status, { error: status === 500 ? "Server error" : err.message });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: "Server error" });
    });
  });

  return {
    config,
    store,
    server,
    listen() {
      return new Promise((resolve) => {
        server.listen(config.port, config.host, () => resolve(server.address()));
      });
    },
    close() {
      return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  };
}

if (require.main === module) {
  const app = createServer();
  app.listen().then((addr) => {
    const host = addr.address === "::" ? "localhost" : addr.address;
    console.log("Memory.Vault sync server listening on http://" + host + ":" + addr.port);
  });
}

module.exports = { createServer, loadConfig };
