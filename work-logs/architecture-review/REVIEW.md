# beng-drive architecture and correctness review

Date: 2026-10-27 (Europe/London). Baseline: master `2386466`; application working tree was clean before review. Planning only; no application implementation, production operations or commit.

## Outcome

Targeted rework is warranted. Preserve the established NAS durability and bounded-worker design. Two opportunities for module depth are supported by actual lifecycle defects; a broad architectural rewrite is not justified.

## Evidence

`npm test` freshly passed: 84 pass, 1 Linux-only RSS skip, 0 failures, including build/typecheck. Runtime used was local Node 24.20.0 rather than the packaged pin 24.21.0. Log: `/tmp/beng-drive-review-tests-20261027.log`. Passing tests do not establish complete production behaviour.

### F01 — P1: Late finalization result is discarded

Reproduced: a real worker succeeded after a shortened 1 ms response deadline three times; the row remained finalizing/STORAGE_ERROR.

Evidence: `src/server/storage/pool.mjs:26; src/server/uploads.mjs:74,174; src/server/storage/worker.mjs:145,164,175`. Actual late-settlement mechanism proved; frequency at the default 120 s on the real NAS is unmeasured.

### F02 — P1: Unconfirmed creation can duplicate reservations

Source-traced: lost POST response leaves an entry without its server ID; receipt polling adds a separate entry; retry creates another upload.

Evidence: `src/client/guest.tsx:67,88,114,324; src/server/uploads.mjs:303,443; test/uploads.test.mjs:507`. Backend deliberately permits a fresh POST; guest recovery must not promise reconciliation it cannot perform. No browser reproducer run.

### F03 — P2: Short whole-request deadline rejects progressing uploads

Reproduced on the original configured guest server: continuous 1 byte/s PATCH returned 408 after 29,924 ms, having sent 29 of 50 bytes.

Evidence: `src/server/http.mjs:155; src/client/guest.tsx:196; docs/runtime-contract.md:38`. The nominal request deadline is 15 s; periodic timeout checks explain the measured approximately 30 s. This was local HTTP, not Cloudflare.

### F04 — P2: Completion recovery debt is hidden and not scheduled

Reproduced: completed/CLEANUP_ERROR persisted after injected EACCES; health showed available, zero errors/pending. Restored storage and receipt polls left the sidecar.

Evidence: `src/server/uploads.mjs:177,182,193,228,284; src/client/owner.tsx:200`. Completed bytes were safe. The defect is visibility and retry, not evidence of corrupt payloads.

### F05 — P2: Tunnel visitors share one unlock source bucket

Reproduced: five failed unlocks using one proxy peer caused another forwarded visitor with the valid key to receive 429.

Evidence: `src/server/guest-auth.mjs:73; docs/guest-auth.md:13; test/auth.test.mjs:176`. This is a documented conservative limitation, not newly discovered header trust. H-05 remains incomplete for the planned tunnel path until T04 supplies verified provenance.

### F06 — P2: Configuration and guest transfer policy disagree

Configuration accepts ten session transfers; guest always sends 10 MiB chunks even when the supported server chunk limit is smaller. The finalizer also enforces an absolute 10 GB ceiling.

Evidence: `src/server/config.mjs:56; src/client/guest.tsx:173,188,196,308; src/server/uploads.mjs:436,450; src/server/storage/worker.mjs:124`. Accepted value ten reproduced. Smaller-chunk mismatch is source-traced; no end-to-end nondefault-configuration browser check run.

### F07 — P2: Owner session reads race concurrent mutations

Reproduced session-read A, session-read B, mutation A with one cookie: A received FORBIDDEN because B rotated the hash.

Evidence: `src/server/admin-api.mjs:17; src/client/owner.tsx:136`. The client refreshes before every write. Ordinary tab switching is covered; only overlapping requests retain this race.

### F08 — P2: Repeated collection pagination appends duplicates

Source-traced: load does not mark pagination pending; repeated clicks request the same cursor and both append the page.

Evidence: `src/client/owner.tsx:106,111,230`. Also test older page responses arriving after a refresh. No browser reproducer run.

## Architectural candidates

1. **Strong — Deepen the existing upload completion module.** The interface leaks the distinction between response timeout and actual settlement across request completion, startup recovery, guest polling and scheduled cleanup. Retain the storage adapter and place durable outcome handling and recovery debt at the existing seam. Depth brings locality to lifecycle transitions and leverage to every entry path. The deletion test supports concentrating duplicated coordination, not deleting necessary durability checks. Let the interface be the test surface for delayed success, delayed failure and recovery without browser activity. No proposed function/type interface is selected at this stage.
2. **Strong — Deepen the guest transfer-lifecycle module.** Rendering currently coordinates mutable entries, admission, server identity, tus callbacks, polling, cancellation and reselection. Put that existing behaviour behind one cohesive seam; retain the current HTTP/tus adapters. Depth brings locality to identity/recovery decisions and leverage to rendering and interaction tests. The deletion test must remove orchestration knowledge from callers, not relocate it into shallow pass-through modules. No adapter family or speculative rewrite is proposed.

Top recommendation: correct F01 first because it can strand an otherwise successfully saved upload indefinitely. Use that focused correction to improve completion locality. Then address F02 and establish production guest-flow regression coverage. Do not require a separate architectural rewrite ticket before functional corrections.

## Understanding and evidence corrections

- No GLOSSARY.md or formal docs/adr entries were found. Use existing collection, grant, reservation, receipt, intake-window and completion terminology, and honour .agent/DECISIONS.md. Do not silently reopen exclusive hard-link publication, authoritative sidecar offsets, retained timed-out workers or conservative chunk reservations.
- A successful worker does not imply a completed receipt; response deadlines and actual settlement are separate facts. F01 demonstrates the missing transition.
- A green suite is not proof of production guest orchestration: most automated client checks render the preview gallery or inspect output, whereas transfer checks largely use direct HTTP/tus. Add regression coverage inside each functional ticket, not a disconnected test-only phase.
- A healthy storage probe is not proof that all completion/recovery work is healthy (F04).
- The source-IP fallback is explicitly documented. It cannot be counted as per-visitor tunnel rate limiting (F05), and trusting arbitrary forwarding headers would be a regression.
- The runtime timing table promises 120 s for chunks, while the actual guest listener uses a 15 s whole-request deadline (F03). Reconcile code and contract before deployment.
- The tail of runtime-contract.md contains old present-tense milestone claims, including unimplemented production upload routes and untested T02 packaging. The README and latest progress record correctly describe later local implementation. T13/T17 must reconcile dated evidence and current claims; this is existing release work, not another feature ticket.
- The original single-global-lock audit is superseded. Shared transfer claims now exist. Do not re-ticket the already corrected concurrency design.
- Production routing, actual 10 GB/default-deadline timing, real-NAS public load, restore/reboot and physical-device tests remain the existing T04/T08b/T13–T17 gates. This review did not close them or duplicate them into new tickets.

## Approved ticket breakdown

All eight slices are independently verifiable; none is a semantic prerequisite for another. Shared-file work may be sequenced to avoid edit conflicts, which is not a blocking edge. Each ticket includes its own full behaviour and regressions. F01/F04 can share a cohesive completion implementation if that proves smaller, but neither requires a broad prefactoring task.

| Ticket | Priority | Ticket title | Blocked by |
| --- | --- | --- | --- |
| 01 | P1 | [Finish successful finalization after a response timeout](issues/01-late-finalization.md) | None |
| 02 | P1 | [Recover an unconfirmed upload creation safely](issues/02-unconfirmed-creation.md) | None |
| 03 | P2 | [Allow progressing uploads within the supported timing budget](issues/03-slow-upload-timing.md) | None |
| 04 | P2 | [Expose and retry completion recovery debt](issues/04-recovery-debt.md) | None |
| 05 | P2 | [Keep unlock limits separate for verified tunnel visitors](issues/05-guest-source-identity.md) | None |
| 06 | P2 | [Make supported transfer limits consistent end to end](issues/06-configured-transfer-limits.md) | None |
| 07 | P2 | [Keep concurrent owner actions authorized](issues/07-owner-session-race.md) | None |
| 08 | P2 | [Show each collection once during pagination](issues/08-owner-pagination.md) | None |

The user approved the eight-ticket breakdown and requested publication on 2026-10-27. All eight tickets are published as one file per ticket in `issues/` with status `ready-for-agent`; priorities, acceptance criteria and no-blocker edges are unchanged. The local Markdown tracker was selected by the user. Implementation has not started; the planning-only constraint remains in force. No external tracker or messages were used.

## Checks and limits

- Reproduced F01 and F04 with the actual HTTP routing, SQLite and worker implementation on disposable local storage. Repro scripts and logs are in the OS temporary directory; no NAS was touched.
- Reproduced F03 with the original timeout configuration and an authenticated slowly streaming request. Preserved the fixture at `/private/tmp/bd-review-slow.mjs`.
- Reproduced F05 and F07 through the real auth functions with disposable SQLite; accepted out-of-contract session limit in F06 was also demonstrated.
- F02/F08 and smaller-chunk F06 are source-traced, not browser-reproduced. Their tickets require interaction regressions.
- No build of the pinned container, remote host check, default-120-second 10 GB experiment, live tunnel/policy change or physical-device check was performed.
- No source/test/config implementation changed. .agent stays local and uncommitted.
