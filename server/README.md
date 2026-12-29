# Memory.Vault sync server

This is the optional account and encrypted-sync backend for Memory.Vault. It is separate from the PersonaTrace server. GitHub Pages cannot run it. The browser app stays local-only until someone sets a sync server URL in settings.

The server stores account verifiers and ciphertext only. It never receives a passphrase, encryption key, or plaintext vault contents.

## Run locally

Use Node.js 22 or newer. No npm install is required.

```bash
cd server
DATA_DIR=./data PORT=8787 node index.js
```

Then open the Memory.Vault app, unlock or start a session, set **Sync server URL** to `http://127.0.0.1:8787`, and reload when asked.

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `0.0.0.0` | Bind address |
| `PORT` | `8787` | Listen port |
| `DATA_DIR` | `./data` | Directory for `store.json` |
| `MAX_RECORD_BYTES` | `262144` | Per-record ciphertext cap |
| `MAX_USER_BYTES` | `26214400` | Per-account storage cap |
| `MAX_RECORDS` | `20000` | Per-account record cap |
| `SESSION_DAYS` | `30` | Session lifetime |
| `LOCKOUT_THRESHOLD` | `5` | Failed sign-ins before lockout |
| `LOCKOUT_MS` | `900000` | Lockout duration |
| `AUTH_RATE_LIMIT` | `30` | Auth requests per IP per window |
| `AUTH_RATE_WINDOW_MS` | `900000` | Auth rate-limit window |
| `CORS_ORIGINS` | empty | Extra allowed browser origins, comma-separated |

CORS always allows `https://rioriorooo123.github.io` and localhost / `127.0.0.1`.

## Docker

From the `server` folder:

```bash
docker build -t memory-vault-sync .
docker run --rm -p 8787:8787 -v memory-vault-sync-data:/data memory-vault-sync
```

Put HTTPS in front of the container. The GitHub Pages app can only call an `https://` sync URL, except for localhost testing.

## Common hosts

Any host that can run Node 22 or Docker works: a small VPS, Fly.io, Render, Railway, or a home server.

1. Deploy this `server` folder.
2. Persist `DATA_DIR` on a volume.
3. Terminate TLS with the host or a reverse proxy such as Caddy or nginx.
4. If the app is served from an origin other than GitHub Pages or localhost, add that origin to `CORS_ORIGINS`.
5. In the Memory.Vault UI, save the public `https://` server URL.

Example Caddy snippet:

```
sync.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Keep regular copies of `store.json`. Those copies remain encrypted, but losing the file loses synced accounts.

## Tests

```bash
cd server
node --test test.js
```
