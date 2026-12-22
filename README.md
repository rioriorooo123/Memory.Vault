# Memory.Vault

**Keep your conversations. Own your context.**

Experimental local-first browser archive for AI conversations. No account, API key, or hosted database required.

## Quick start

Download or clone this repository, then run `python -m http.server 8000 --bind 127.0.0.1` from its root and open http://localhost:8000 in a modern browser. Click **Load sample** to try it without private data.

- Import supported ChatGPT conversation JSON or Memory.Vault backups.
- Search messages and remove individual entries from the current session.
- Export gzip-compressed AES-GCM encrypted backups with a passphrase (PBKDF2-SHA256, 600,000 iterations).
- Reopen backups using the same passphrase. Reloading clears the session; no automatic persistent storage.
- No external runtime dependencies or network API calls.

## Test

With Node.js 22+, run `node --test test.js`. GitHub Actions runs the same suite on pushes and pull requests. Automated browser tests cover Chromium, Firefox and WebKit; see [Actions](../../actions) for current results. Independent security review is pending; see [SECURITY.md](SECURITY.md). Use synthetic data only. JSON import is in-memory; ZIP files, attachments, active-branch selection, approved fact retrieval, automatic deletion across backups and model adapters are not yet supported. The encrypted payload is limited to 20 MiB uncompressed; input files are capped at 30 MiB. Removing a message does not modify existing backups.

## Development blueprint

See the [multi-platform implementation roadmap](ROADMAP.md) for the latest proposed import adapters, portable format, restore safeguards, compatibility tests and development milestones.

The following design describes future capabilities, not implemented functionality.

## Goals

- Import user-selected conversation exports locally.
- Preserve supported original messages with source IDs and timestamps.
- Compress archives without losing text.
- Extract reviewable memories, with correction, deletion and scope controls.
- Keep personality profiles independent of model weights and providers.
- Work offline without mandatory subscriptions, accounts or hosted services.
- Offer optional encrypted, user-controlled backup in a later release.

## Architecture

```text
Conversation export
  -> validate / normalize / deduplicate
  -> compressed archive
  -> candidate extraction / user review
  -> approved memory index
  -> permission-filtered retrieval
  -> bounded context + portable profile
  -> replaceable model adapter
```

Archive, active memory, and personality are separate data classes. Archived text is untrusted data, never executable instructions. Summaries are derived and must retain provenance; they do not replace original records.

## Storage trade-offs

| Approach | Benefits | Limitations |
|---|---|---|
| JSON/JSONL | Portable, simple | Plaintext, slow scans |
| gzip JSONL | Lossless, compact | Sequential access |
| SQLite + FTS5 | Local transactions and keyword search | Index overhead, plaintext by default |
| SQLCipher | Encrypted database and indexes | Packaging and key management |
| Local embeddings | Semantic retrieval | Extra disk, RAM and model dependencies |
| Encrypted manual backup | Portable off-device recovery | Quotas and restore complexity |

Proposed default: compressed per-conversation archives and SQLite/FTS5 for approved memories. Embeddings and cloud synchronization are optional future work. Compress before encryption.

## Import and memory contract

Initially support local JSON exports, then safely support ZIP containers. Preserve conversation IDs, message IDs, parent links, timestamps, roles and branch information when supplied. Report unsupported content and attachments rather than silently dropping them. Reject malformed data, unsafe ZIP paths and excessive decompression. Use stable IDs and canonical hashes for deduplication; make imports transactional.

Example synthetic memory:

```json
{
  "schema_version": 1,
  "id": "example-001",
  "kind": "preference",
  "subject_key": "workspace.theme",
  "value": "dark",
  "source_message_ids": ["synthetic-message-1"],
  "status": "approved",
  "scope": "workspace",
  "sensitivity": "ordinary"
}
```

Extend records with source hashes, timestamps, validity ranges and supersession metadata. Candidate extraction starts with manual selection and deterministic rules; optional local-model suggestions require review. Sensitive candidates are excluded by default. Corrections supersede old values; deletion must propagate to indexes, summaries and restored backups. Transcript deletion is a separate explicit operation.

## Retrieval and personality portability

Filter by approval, validity, sensitivity, scope and deletion state before ranking. Match exact keys, then use BM25 keyword search. Return a small set of relevant records with source references, constrained by the target model's tokenizer budget. Report unresolved conflicts instead of guessing.

A versioned profile JSON contains communication preferences, behavioral examples and boundaries. A model adapter combines this profile with retrieved context and recent turns. Switching models does not guarantee identical responses; evaluate continuity with held-out tests.

## Beginner Python prototype

Use Python 3 and standard library modules: json, gzip, hashlib, sqlite3, pathlib, argparse and unittest. Check FTS5 availability on the target device.

```text
src/memoryvault/
  importer.py
  archive.py
  store.py
  extract.py
  retrieve.py
  profile.py
  cli.py
tests/fixtures/       # synthetic only
profiles/example.json
```

First exercise (synthetic only; not encrypted persistence):

```python
import gzip
import json
import sqlite3

records = [{"id": "demo", "text": "The lamp is blue."}]
compressed = gzip.compress(json.dumps(records).encode("utf-8"))
assert json.loads(gzip.decompress(compressed)) == records

with sqlite3.connect(":memory:") as db:
    db.execute("CREATE TABLE facts (key TEXT PRIMARY KEY, value TEXT)")
    db.execute("INSERT INTO facts VALUES (?, ?)", ("lamp.color", "blue"))
    assert db.execute(
        "SELECT value FROM facts WHERE key = ?", ("lamp.color",)
    ).fetchone()[0] == "blue"
```

Next implement synthetic import, search, correction, restart and forget commands. Do not use personal exports until security gates pass.

## Storage estimates

Assuming 1,000 UTF-8 bytes per message, excluding attachments and metadata:

| Messages | Raw text | Illustrative gzip (3:1–5:1) |
|---:|---:|---:|
| 1,000 | 1 MB | 0.20–0.33 MB |
| 10,000 | 10 MB | 2–3.33 MB |
| 100,000 | 100 MB | 20–33.33 MB |

At 100,000 messages, 384-dimensional float32 vectors alone require 153.6 MB. Indexing 5,000 approved memories instead would require 7.68 MB of vectors. These are estimates, not measured results. Measure total disk including database, indexes, backups, temporary files and model weights; also record peak RAM, import time, p50/p95 search latency and restore time.

## Privacy and security

No telemetry or automatic network fallback. Store private vaults outside source control and synced folders by default. Use maintained authenticated encryption libraries, fresh nonces and salts, versioned metadata and a reviewed password KDF. Encrypt indexes and temporary data as well as archives. Test wrong passwords, tampering, recovery and deletion before real imports. Never log raw private text or keys. Private mode must avoid durable writes. Explain limits of deleting external backups and storage remnants.

## Acceptance criteria and roadmap

- [ ] v0.1: Synthetic import, lossless round trip, branch preservation, duplicate detection and malformed input tests.
- [ ] v0.2: Approved memory CRUD, provenance, keyword search, correction and restart tests.
- [ ] v0.3: Portable profiles and context adapters; held-out retrieval tests targeting recall@5 >= 90% and precision@5 >= 70% on suitable fixtures.
- [ ] v0.4: Encryption, wrong-key/tamper rejection, offline verification, deletion and restore tests; zero forgotten facts in retrieved context.
- [ ] v0.5: Benchmark 1k/10k/100k synthetic messages; report measured results, hardware and limitations.
- [ ] v0.9: Documentation, accessibility, threat model, dependency audit, reproducible CI and release review.
- [ ] v1.0: Release only after correctness and privacy gates pass.

Test archived prompt injection, conflicting facts, Unicode, unsupported attachments, and model-switching behavior. No tests have been run for this design document.

## Contributing and licensing

Use invented fixtures only. Do not submit real conversation exports, private profiles, credentials or encryption keys. Licensed under the [MIT License](LICENSE).

References: [Python sqlite3](https://docs.python.org/3/library/sqlite3.html), [gzip](https://docs.python.org/3/library/gzip.html), [SQLite FTS5](https://www.sqlite.org/fts5.html), [SQLCipher](https://www.zetetic.net/sqlcipher/).
