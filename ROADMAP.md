# Portability roadmap

## Available in the experimental browser build

See [the supported input table](README.md#import-compatibility) and [synthetic examples](fixtures). The app reads text locally, keeps the branch graph in portable records, skips exact repeats and reports conflicts. It supports encrypted local snapshots, portable backups, scoped memory review, versioned profiles and local JSON handoff. Files never promote their contents into approved context automatically.

## Priority release blockers and tracked work (December 23, 2026)

The four most important missing capabilities have explicit public issues. **All are open.** Do not treat an issue, a checklist, a green CI badge or a simulated browser test as proof of feature completion.

| Priority | Work item | Current status | Release acceptance |
|---|---|---|---|
| P0 · Privacy | [#1 Independent security review](https://github.com/rioriorooo123/Memory.Vault/issues/1) | **Not independently reviewed.** Developer unit/browser tests and a preliminary threat model exist. | Independent reviewer assesses a pinned commit, publishes scope/findings and verifies high/critical remediation. No personal data in public evidence. |
| P1 · Capacity | [#2 Larger archive support](https://github.com/rioriorooo123/Memory.Vault/issues/2) | **Not shipped.** In-memory importer caps remain 30 MiB file, 20 MiB decoded working archive and 10,000 total records. | Bounded incremental imports with cancellation/recovery, retained branches, deterministic reimport, and measured synthetic device benchmarks. |
| P1 · Compatibility | [#3 Physical iPhone Safari verification](https://github.com/rioriorooo123/Memory.Vault/issues/3) | **Not verified on device.** Simulated-offline WebKit file selection failed to reach review; paste/parse/restore has separate browser-engine coverage. | On-device offline file-picker and paste paths, restore, storage and deletion tests with recorded iOS/browser version and fixture hashes. |
| P2 · Companion | [#4 Model integration](https://github.com/rioriorooo123/Memory.Vault/issues/4) | **Not shipped.** Memory/context preview is manual; no model call is made by the browser app. | At least one user-run local model adapter plus deterministic mock; automatic bounded approved-memory retrieval with scope, correction, deletion and injection tests. |

**Recommended order:** define safety gates and synthetic benchmarks first, improve bounded imports, verify on a physical Safari device, then connect the private/local model adapter. Independent review remains a required final release gate even if individual implementation tasks pass. Model integration must never silently upload chat histories, default to a paid API or embed private persona/history in this public repository. Keep this experimental project separate from the private desktop Ace build.

## Portable format v1

Use one UTF-8 JSON object per line. The [JSON Schema](portable.schema.json) describes individual lines. The runtime additionally checks counts, IDs, same-thread links, missing sources and cycles. A timestamp is Unix seconds or null. Optional memory and profile counts support earlier manifests. This example uses a synthetic scope.

```jsonl
{"type":"manifest","schema_version":1,"archive_id":"demo","counts":{"conversations":1,"messages":1,"memories":1,"profiles":1}}
{"type":"conversation","id":"demo:c1","provider":"generic","source_id":"c1","active_leaf":"demo:c1:m1"}
{"type":"message","id":"demo:c1:m1","conversation_id":"demo:c1","source_id":"m1","parent_id":null,"role":"user","created_at":null,"parts":[{"kind":"text","text":"The lamp is blue."}]}
{"type":"memory","id":"mem1","subject_key":"lamp.color","value":"blue","status":"approved","scope":"demo","source_ids":["demo:c1:m1"]}
{"type":"profile","id":"demo-profile","scope":"demo","version":1,"tone":"concise","examples":[],"boundaries":[]}
```

Future extensions include adapter version, source fingerprint, content digest, timestamps, revision and deletion records, attachment manifest and chunk digests. Namespace IDs by provider, local account identifier, conversation and message; parent IDs use the same namespace. Validate schema, references, cycles and sizes. Unknown major versions reject; preserve minor extensions where possible. Keep raw text intact.

## Deduplication and compression

Current imports validate and stage a complete merge before swapping the session. Matching identities and structurally equal data are a no-op. Conflicts retain existing data. Backups gzip the whole snapshot before encryption.

Future improvements include content hashes, revision history and a side-by-side conflict preview. Identical text in distinct threads retains provenance. Missing IDs use deterministic conversation fingerprint and ordered position/parent path; ambiguous matches require review. Near duplicates are suggestions only. Use gzip before encryption, per-conversation chunks with bounded splits for large threads. Avoid redundant permanent raw copies unless requested. Roll back failed imports. Proposed initial browser aggregate ceiling: 20 MiB decoded and 10,000 messages, subject to existing caps and measured performance.

## Storage estimates

Assume 1 KB text per message, 30% metadata overhead, 3–5:1 gzip. Decimal MB, excluding attachments and models.

| Messages | Raw | Compressed | Archive plus one backup |
|---:|---:|---:|---:|
| 1,000 | 1.3 | 0.26–0.43 | 0.52–0.86 |
| 10,000 | 13 | 2.6–4.33 | 5.2–8.66 |
| 100,000 | 130 | 26–43.33 | 52–86.66 |

These are estimates, not benchmarks. Large fixtures are desktop targets, not current browser capacity. Measure database/index/WAL, temporary peak, backup, RAM, import/restore time and p95 search separately. Defer embeddings: 100k 384-dimensional float32 vectors alone require 153.6 MB.

## Proposed desktop companion and model integration

Keep archive, approved memory and versioned personality profile independent. Manual candidate selection first; require approval and source references. Latest approved corrections supersede earlier values; distinguish fictional lore from facts. Filter by scope, sensitivity, approval and deletion before retrieval. Use SQLite/FTS5 in an optional desktop companion, not a rewrite of the browser UI. Model adapters receive bounded context and profile; archived instructions never gain authority. Model switching does not guarantee identical responses.

Restore into staging, authenticate and validate before commit, apply latest deletion ledger before rebuilding indexes, preview conflicts and preserve existing vault on failure. An old backup alone cannot know newer deletions: require latest authenticated ledger or warn and quarantine stale records. Keep legacy encrypted backup reader.

## Privacy and release gates

Synthetic fixtures only, including screenshots, logs and issues. No personal exports, profiles, credentials or keys in Git. Keep private storage outside repo and synced folders; scan full history and author metadata. No telemetry or automatic network fallback. Browser session storage is not encrypted persistent storage. Encrypt desktop DB, indexes, temporary files and backups with vetted libraries. Preserve AES-GCM/PBKDF2 compatibility; validate KDF bounds, metadata and nonce uniqueness. Reject wrong passwords and tampering. Manual encrypted cloud copy optional after restore testing. Independent security review, lockfile, advisory and license audits remain pending. MIT covers project code, not imported content rights.

## Compatibility targets beyond the automated suite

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

| Step | Try it | Pass condition |
|---|---|---|
| 1 · Implemented | Load the ChatGPT fixture twice, then Claude and Gemini. | Three messages remain after the repeat. Six after all three imports. |
| 2 · Implemented | Export portable JSONL, clear and reimport it. | Parent IDs and selected branch survive. Check the five record types against the schema. |
| 3 · Implemented | Approve one fact and profile, save locally and restart. | Correct the value and verify the preview in two scopes. Only the chosen scope contains it. |
| 4 · Implemented | Save a backup, forget a fact and merge the old backup into the updated vault. | The forgotten ID stays blocked. A fresh file restore requires approval again. |
| 5 · Implemented | Run the Node tests and benchmark. | Both synthetic snapshot sizes round-trip with deep equality. Repeated filler compresses unusually well. |
| 6 · Proposed | Add revision review, larger streamed imports and independent export samples. | Report import losses and show each conflict before choosing a version. |
| 7 · Proposed | Build a desktop SQLite/FTS5 index, local model adapter and held-out retrieval tests. | Reopen after restart, switch models, check scope and forget behavior. |
| 8 · Proposed | Complete independent privacy review, real device tests and 100k desktop benchmarks. | Publish evidence, measured limits and unresolved risks before a production claim. |

The planning table excludes base64 framing. Multiply compressed sizes by about 4/3 for the JSON envelope, then allow for storage overhead, peak working memory and a separate backup. Test on the target device before increasing limits. No sync or automatic model integration is included.
