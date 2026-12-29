# Memory.Vault

Keep a searchable text archive and decide which memories and communication preferences to carry into a new chat. The app runs in your browser without an account, API key, model or external runtime dependency. Optional accounts and end-to-end encrypted sync are available after you point the app at a Memory.Vault sync server from this repository.

**Experimental. Use invented data until independent security review.** Read [the threat model](SECURITY.md) before trying storage or exports.

## Try it locally

1. Unzip the repository in its own folder. From that folder run `python3 -m http.server 8000 --bind 127.0.0.1` and open [the local app](http://127.0.0.1:8000). If `python3` is missing, try `python -m http.server 8000 --bind 127.0.0.1` or, on Windows, `py -m http.server 8000 --bind 127.0.0.1`. You can also open `index.html` directly; a local server is more reliable for saving, because some browsers isolate `file:` pages. Keep the same browser profile, hostname and port for local saves. After the first visit over HTTP, the app can be installed and can reopen its own files offline.
2. Choose **Load sample**. Click **Use as memory**, enter the key `workspace.theme`, set the value to `dark` and approve it. Add a profile with **New profile**. Inspect the preview.
3. Enter a unique passphrase of at least 12 characters, confirm it, and choose **Save locally**. Use **Show** if you need to check the typing. Very weak passphrases such as repeated characters produce a warning; you can still continue. Lock the tab, reload, enter the passphrase again and choose **Unlock local**. A locked save is detected on startup. Check that the approved value and tone returned. Auto-lock defaults to 15 minutes of inactivity and can also lock when the page is hidden.
4. Edit the memory or forget it. The tab warns before closing with unsaved changes. Save again to persist the change. Each local save keeps the previous three encrypted snapshots under **Previous local saves**. Make a separate **Encrypted backup** before clearing browser storage. Losing the passphrase or every copy can mean losing the entire archive.
5. In a fresh session choose the downloaded file, enter the passphrase and select **Import / unlock**. For your own encrypted backup, choose **Exact restore** to keep approvals, or **Review import** to approve items yourself. **Approve all pending** can approve the rest in one step. Open your latest local save first when merging older files so its deletion history applies. A locked local save can be erased after confirmation without unlocking it.

## Optional account sync

Local-only use needs no account and makes no network requests. To try sync, run the server in [`server/`](server/README.md), then in the app save **Sync server URL** as `http://127.0.0.1:8787`. The app checks the address and `/health` before storing it, without reloading the page. Create an account or sign in with a username of 3 to 32 letters, numbers, underscores or hyphens, and a separate account passphrase of at least 12 characters. After sign-in the app offers to sync immediately. Derived keys stay in memory for the session and are cleared on lock or sign-out. **Sync now** encrypts records on this device, uploads ciphertext, pulls remote records, and merges them. If this device did not change a record, a newer server copy replaces it. If both sides edited the same record, both versions are kept and the status reports the conflict. Approvals travel with synced memories and profiles. Deletions from either side stay deleted.

Stay signed in stores only a session token, username and salts. The passphrase is not written to storage. A forgotten account passphrase cannot be recovered: the server never receives the passphrase or key, so nobody can reset the synced vault. GitHub Pages cannot run the sync server. Deploy [`server/`](server/README.md) on a host that can run Node.js 22 or Docker, put HTTPS in front of it, then save that `https://` URL in the app.

## Import compatibility

The reader detects supported structures by content. If the file picker stalls offline, open **Import text without a file picker** and paste synthetic JSON or JSONL. Clipboard history may keep copies. See the [WebKit test limitation](SECURITY.md#offline-test-scope). The [fixtures](fixtures) are synthetic examples of accepted shapes. Provider exports may change. No sign-in, scraping or cloud requests are involved.

| Source | Accepted input | What survives |
|---|---|---|
| ChatGPT | JSON conversation mapping | Text parts, voice transcriptions, code blocks, role, time, alternate branches and selected node. Hidden thought parts stay in separate `thought` turns. Skipped nodes resolve to the closest retained parent. |
| Claude | JSON with uuid and chat_messages | Human and assistant turns, timestamps, text blocks or text fallback in export order. Parent links follow that order. |
| Gemini | JSON contents with user/model parts, or activity entries with header, time and title | Text turns for contents. Activity entries keep the prompt and any stored answer. Mixed Takeout activity files keep Gemini rows only. |
| Local chat | Role/content JSON array, messages wrapper or JSONL | Ordered text, optional string id and conversation_id. Use a separate source label per independent ID-less thread. |
| Memory.Vault | Portable v1 JSONL, standalone profile JSON, original v1 JSON and encrypted v1/v2 | Portable branch links, approved or pending records and profile fields. Legacy backups retain message text and titles with limited branch metadata. |

Gzip files and ZIPs with one or more `conversations.json`, `conversations-###.json` or `MyActivity.json` files are supported. ZIP uses stored or raw deflate entries, up to 2,048 entries, 100 MiB declared total and 250× expansion for each selected entry. Nested archives, HTML, binaries and attachments are ignored. Split ZIP volumes, encrypted ZIP and path tricks are rejected. Keep the original export. The archive preserves supported text only. Generated IDs for records without a source ID include a content hash so overlapping exports do not reuse the wrong turn.

The file cap is 30 MiB. Decoded content and the combined working archive are limited to 20 MiB and 10,000 records including conversations, profiles and facts. Processing happens in memory. Large imports can block the UI.

## Control what travels

- Reuse a source label to reimport the same account. Equal records with the same identity are skipped. Conflicts in message text keep the existing record and show a count. A newer conversation title or active branch from the file is applied after you confirm the import review. Change the label for a separate provider import to retain both versions. Identical wording alone never removes a turn.
- Session edits stay in memory until you save. Closing or reloading the tab warns when there are unsaved changes. **Save locally** writes an encrypted IndexedDB snapshot and keeps the previous three encrypted copies. It refuses to overwrite an unopened or newer save. **Unlock local** restores the current save. **Previous local saves** can restore an older snapshot into the session. **Lock & clear** discards unsaved edits. Where the browser allows it, the app asks for persistent storage so the origin is less likely to be evicted.
- Encrypted files use gzip then authenticated encryption. Creating a save requires the passphrase twice. Ordinary file imports still require fresh review of profiles and facts. Your own encrypted backup can be restored exactly, including approvals. Forgetting a fact leaves its transcript. Removing a message asks first, reparents remaining replies to the nearest surviving ancestor, keeps a remaining active branch when possible, and asks before forgetting facts linked to that message. **Delete conversation** removes a whole thread. Deletion history is compacted when a conversation is fully removed so the 20,000-entry cap is less likely to block later deletes. Save again after changes. Existing downloads and older standalone saves can still contain deleted data.
- Search the archive by title, text or saved memory. Accents are ignored, results are grouped by conversation with dates, and provider, conversation and date filters are available. The separate context preview contains only the current approved profile and matching approved key/value pairs for an exact scope, up to 4,096 compact UTF-8 bytes. Oversized items are omitted. The item list shows all scopes for review. No model call occurs.
- **Export JSONL**, **Export profile** and **Download context JSON** produce plaintext after confirmation. Review before sharing. A profile describes style and boundaries. It cannot transfer model weights or guarantee identical replies.

## Verify changes

Use Node.js 22 or newer. Run `node --test test.js server/test.js` and `node benchmark.cjs`. For linting, run `npm ci` and `npm run lint`. To reproduce the browser workflow, stop the local server, run `npm ci`, `npx playwright install chromium firefox webkit` and then `npx playwright test`. Browser tests start both the static app and a local sync server. See [Actions](../../actions) for run results. If you host the files yourself, send `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`. A meta CSP cannot enforce `frame-ancestors`.

See the [schema](portable.schema.json) and [roadmap](ROADMAP.md) for the interchange example, storage estimates, compatibility gates and future work. Contribute synthetic examples only. Never submit personal exports, screenshots, private profiles, passphrases or keys. [MIT license](LICENSE).
