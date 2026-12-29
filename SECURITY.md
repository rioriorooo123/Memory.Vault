# Security policy

Experimental software; use synthetic data only until independently reviewed. Do not submit private archives, passphrases or keys in public issues. Report vulnerabilities through GitHub private vulnerability reporting if enabled; otherwise open a non-sensitive issue requesting a private reporting channel.

## Threat model and limitations

The application is intended to run from a trusted local checkout on localhost. It does not defend against a compromised browser, malicious extensions, operating system malware, or modified source files. Plaintext is held in browser memory during use; clearing the session is not secure memory erasure. Existing backups remain unchanged after deletion. Password loss means backup loss. Weak passphrases remain vulnerable to offline guessing.

Optional account sync adds a separate Memory.Vault server. The no-account path still makes no network requests. When a sync URL is saved, Content-Security-Policy `connect-src` allows only that origin. The server can see usernames, salts, password-verifier hashes, session token hashes, record ids, ciphertext sizes, revision numbers and request metadata such as IP address and timing. It cannot see vault plaintext, the account passphrase, or the encryption key. Sign-in sends a PBKDF2 verifier derived from a distinct auth salt; the server stores a scrypt hash of that verifier. Records are AES-256-GCM with random IVs and additional data that binds the app and record id. The encryption key is derived from a second salt and never leaves the device. A stolen server database is still ciphertext, but a weak passphrase remains guessable offline. A forgotten account passphrase cannot be recovered. The server operator can withhold, replay or delete ciphertext, lock an account, or observe that sync happened. HTTPS is required except for localhost testing. Session tokens last about 30 days and are stored hashed. Failed sign-in is rate-limited and locked out. Deleting an account removes that account’s stored ciphertext. This is not a substitute for local encrypted backups.

## Preliminary developer review (not independent)

- AES-256-GCM via Web Crypto; random 96-bit IV and 128-bit salt; PBKDF2-SHA256 with 600,000 iterations. Version metadata is authenticated. Wrong-password and ciphertext-tamper tests exist.
- Imported text is rendered using textContent, not HTML. CSP restricts scripts/styles to same origin. `connect-src` is `'none'` until a sync server URL is saved, then it allows only that origin.
- Input and decompression limits exist, but parsing and merging are in-memory and aggregate imports can consume substantial RAM.
- Backup metadata validation and malformed archive handling need expanded fuzz testing. Browser extensions and local server integrity are outside the threat model.
- No automatic storage or telemetry; no promise of secure deletion, anonymity or production-grade protection.
- Independent review remains outstanding. Do not interpret passing unit tests or this developer review as a security certification.

Before production use: independent cryptographic and browser review, aggregate memory limits, fuzzing, cross-browser testing, dependency and release integrity review, and explicit data-retention documentation.

## Browser retention and recovery

The default session is volatile. Closing or reloading the tab warns when the session has unsaved changes; that warning is not a save. Saving locally writes an encrypted snapshot with an opaque revision to IndexedDB and retains the previous three encrypted snapshots for restore. Older snapshots remain encrypted with the passphrase used when they were written. The app calls `navigator.storage.persist()` where available; a denial still leaves the save in ordinary origin storage. Use a trusted, dedicated origin. Other scripts running on that origin could read the encrypted save or interfere with the app. Browser cleanup, private browsing and quota eviction can still remove local copies. Save a separate encrypted file and verify it reopens. Creating a local save or encrypted backup requires the passphrase and a matching confirmation. Very weak passphrases produce a warning rather than a hard block, except for the existing 12-character minimum. Local saves use the passphrase entered for that save, including when replacing an existing snapshot.

Version 1 backups hold the original JSON messages. Version 2 protects typed records and deleted IDs with a version-specific authenticated label. Decryption and bounded gzip expansion precede record validation. A stale tab cannot replace a newer revision through the UI. This does not protect against rollback of the entire browser store.

File imports reset approvals. A session with deletion history rejects matching deleted IDs. Confirming a reimport can update a conversation title and active branch from the newer file while leaving conflicting message text unchanged. A fresh session cannot know about later deletions. Open the latest local save before importing old files. Different IDs, labels and plaintext exports can bypass identity-based suppression. Deletion history can itself contain sensitive IDs. Removing a message reparents surviving replies and asks before cascade-deleting linked memories. Removing local data cannot revoke independent copies or clear browser and OS remnants.

Profiles, examples and imported text can contain malicious instructions. Treat even reviewed context as untrusted input at the model boundary. The app never executes it. Plaintext export buttons require confirmation. Keep all downloads outside the source tree. Ignore patterns are a convenience and cannot identify every private file.

## Offline test scope

Browser CI blocks HTTP and HTTPS requests after the page loads and checks for attempts during file import. Chromium and Firefox also use simulated offline mode during file selection. In WebKit, simulated offline file selection did not reach the review dialog on the synthetic ChatGPT fixture. That path is unresolved. The WebKit UI test uses request blocking, and a separate test runs parsing, merge and encrypted restore with simulated offline mode on all three engines. Verify the file picker with networking disconnected on real Safari before relying on it.
