# Implementation roadmap — multi-platform portability

Status: proposed features, not a production-ready release. The existing browser prototype supports JSON import, session search/removal, gzip and AES-GCM passphrase backups. Preserve the existing UI and working CI. The previous audited baseline passed six Node and six browser cases; new features require new tests.

## Import adapters

| Platform | Proposed input | Requirements |
|---|---|---|
| ChatGPT | JSON and ZIP | Preserve mapping tree, active leaf, alternate branches |
| Claude | User-supplied JSON export | Validate actual schema; preserve roles and content blocks |
| Gemini | Available user export / Takeout | Distinguish activity logs from complete conversations |
| Generic/local AI | JSONL or explicitly role-labelled text | Preview mapping; never invent missing metadata |
| Memory.Vault | Existing encrypted backups | Maintain legacy compatibility and versioned migration |

Provider formats are not yet verified. No scraping, credentials or cloud API required. Implement detect, preview, iterate, normalize, report. Reject unknown schemas; report unsupported parts and missing attachments. Parse HTML as inert text. Bound decoded bytes, record counts, ZIP entry counts and expansion; reject traversal and nested archives.

## Portable format v1 (proposed)

UTF-8 JSONL with manifest and typed records. Browser may wrap equivalent arrays in JSON initially.

```jsonl
{"type":"manifest","schema_version":1,"archive_id":"demo","counts":{"conversations":1,"messages":1}}
{"type":"conversation","id":"demo:c1","provider":"generic","source_id":"c1","active_leaf":"demo:c1:m1"}
{"type":"message","id":"demo:c1:m1","conversation_id":"demo:c1","source_id":"m1","parent_id":null,"role":"user","created_at":null,"parts":[{"kind":"text","text":"The lamp is blue."}]}
{"type":"memory","id":"mem1","subject_key":"lamp.color","value":"blue","status":"approved","scope":"demo","source_ids":["demo:c1:m1"]}
{"type":"profile","id":"demo-profile","version":1,"tone":"concise","examples":[],"boundaries":[]}
```

Add adapter version, source fingerprint, content digest, timestamps, revision and deletion records, attachment manifest and chunk digests. Namespace IDs by provider, local account identifier, conversation and message; parent IDs use the same namespace. Validate schema, references, cycles and sizes. Unknown major versions reject; preserve minor extensions where possible. Keep raw text intact.

## Deduplication and compression

Preview → validate → normalize → hash → stage → compare → commit. Same source ID and digest is a no-op; changed content becomes a revision or conflict. Identical text in distinct threads retains provenance. Missing IDs use deterministic conversation fingerprint and ordered position/parent path; ambiguous matches require review. Near duplicates are suggestions only. Use gzip before encryption, per-conversation chunks with bounded splits for large threads. Avoid redundant permanent raw copies unless requested. Roll back failed imports. Proposed initial browser aggregate ceiling: 20 MiB decoded and 10,000 messages, subject to existing caps and measured performance.

## Storage estimates

Assume 1 KB text per message, 30% metadata overhead, 3–5:1 gzip. Decimal MB, excluding attachments and models.

| Messages | Raw | Compressed | Archive plus one backup |
|---:|---:|---:|---:|
| 1,000 | 1.3 | 0.26–0.43 | 0.52–0.86 |
| 10,000 | 13 | 2.6–4.33 | 5.2–8.66 |
| 100,000 | 130 | 26–43.33 | 52–86.66 |

These are estimates, not benchmarks. Large fixtures are desktop targets, not current browser capacity. Measure database/index/WAL, temporary peak, backup, RAM, import/restore time and p95 search separately. Defer embeddings: 100k 384-dimensional float32 vectors alone require 153.6 MB.

## Local memory and personality

Keep archive, approved memory and versioned personality profile independent. Manual candidate selection first; require approval and source references. Latest approved corrections supersede earlier values; distinguish fictional lore from facts. Filter by scope, sensitivity, approval and deletion before retrieval. Use SQLite/FTS5 in an optional desktop companion, not a rewrite of the browser UI. Model adapters receive bounded context and profile; archived instructions never gain authority. Model switching does not guarantee identical responses.

Restore into staging, authenticate and validate before commit, apply latest deletion ledger before rebuilding indexes, preview conflicts and preserve existing vault on failure. An old backup alone cannot know newer deletions: require latest authenticated ledger or warn and quarantine stale records. Keep legacy encrypted backup reader.

## Privacy and release gates

Synthetic fixtures only, including screenshots, logs and issues. No personal exports, profiles, credentials or keys in Git. Keep private storage outside repo and synced folders; scan full history and author metadata. No telemetry or automatic network fallback. Browser session storage is not encrypted persistent storage. Encrypt desktop DB, indexes, temporary files and backups with vetted libraries. Preserve AES-GCM/PBKDF2 compatibility; validate KDF bounds, metadata and nonce uniqueness. Reject wrong passwords and tampering. Manual encrypted cloud copy optional after restore testing. Independent security review, lockfile, advisory and license audits remain pending. MIT covers project code, not imported content rights.

## Compatibility tests

- Adapter fixtures: Unicode, branches, null timestamps, unsupported parts, malformed and oversize inputs; all supported records preserved.
- Reimport and overlap: zero extra logical records for exact duplicates; no silent overwrites.
- Archive: lossless round trip, corruption rejection, bounded aggregate RAM.
- Restore: legacy/v1, wrong password, tamper, interruption, stale deletion ledger.
- Privacy: zero external requests offline; inert HTML; no plaintext test secrets in encrypted files/logs; injection cannot grant authority.
- Browser: Chromium, Firefox, WebKit on pinned CI; physical iPhone Safari and Windows browsers separately.
- Desktop: Windows and macOS, restart, encrypted store, FTS availability, model switch.
- Retrieval: 40 held-out synthetic queries, recall@5 >=90%, precision@5 >=70% where applicable; zero deleted/out-of-scope facts.
- Personality: held-out paraphrases, correction, forget, exact output, mode changes, fabricated-history checks.
- Performance: 1k/10k/100k desktop fixtures; record commit, fixture hash, platform, RAM, disk, p50/p95 and pass/fail.

## Beginner milestones

- [ ] M0: Freeze baseline and rerun existing tests.
- [ ] M1: Write JSON Schema and synthetic golden fixtures; validate one message.
- [ ] M2: Implement ChatGPT branch adapter, then Claude/Gemini after schema evidence.
- [ ] M3: Implement exact dedup, revisions, gzip and aggregate limits.
- [ ] M4: Implement versioned backup migration and transactional restore; complete privacy/security gates before real data.
- [ ] M5: Optional desktop SQLite/FTS5 approved memory CRUD, restart and portable export.
- [ ] M6: Integrate generic profile and local model adapter; run held-out tests.
- [ ] M7: Benchmark desktop and browser separately, physical device tests and release review.

First task: synthetic two-branch conversation and schema validator. Defer sync, attachments and embeddings until justified. No new tests executed for this documentation update.
