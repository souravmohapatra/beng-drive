# 02: Recover an unconfirmed upload creation safely

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** A guest whose creation response is lost can continue or cancel the original upload without blindly creating another reservation.

**Blocked by:** None (can start immediately).

**Status:** done-local — external release gates remain open

**Priority:** P1

- [x] Cover both a lost successful creation response and a server error after durable creation using the production guest flow.
- [x] Refreshing receipts and retrying an unconfirmed selection must not silently issue another creation; automatically recover its verified server identity for the same upload attempt, including after reload. Deliberate new selections remain separate attempts.
- [x] Recover with exact remaining allowance and with multiple same-name selections; do not associate an upload by filename alone.
- [x] Cancellation during creation must not claim server cancellation while an unresolved reservation can still appear.
- [x] Reload/reselection and another browser session retain their existing ownership protections; only completed server receipts mean saved.
- [x] Add repeatable interaction coverage at the transfer-lifecycle seam rather than relying on preview rendering or direct tus-only checks.

## Alignment review — 2026-10-29

The relevant decisions have been recorded in [Align beng-drive implementation and corrective work](../../implementation-alignment/map.md). The clarified criteria below supersede ambiguous earlier wording.

## Approved direction — 2026-10-29

Persist only the approved non-secret attempt/file metadata for reload recovery; remove it after confirmed completion/cancellation or loss of access. Detect unavailable browser storage and explain the limitation without falling back to blind duplicate creation.

## Implementation clarification — 2026-10-29

- [x] Atomically associate an attempt identity with one authorized collection/grant and immutable file declaration. Matching replay returns the existing upload before fresh quota/free-space admission; changed declarations conflict.
- [x] Retain attempt association for completed/cancelled records: delayed creation replay cannot reserve again. Deliberate new selection uses a new attempt identity.
- [x] Persist unresolved cancellation intent across reload and reconcile the server outcome; a finalizing conflict is shown truthfully rather than called cancelled.
- [x] Cover reservation-only, empty-payload-only and durable-sidecar/lost-response failures separately. Identity lookup alone must not strand a creating row; recover the same identity when safe or expose actionable retained-debt/cancel status while preserving uncertain artifacts.

## Implementation evidence — 2026-10-29

Schema 7 associates grant/attempt identity atomically; replay precedes new quota/free-space admission and conflicts on changed filename/size/modification time. Authorized receipts expose non-secret attempt identity so early receipt polling and delayed creation responses merge safely. Metadata is per attempt, scoped to the verified grant, and removed after terminal confirmation/access loss. `test/guest-lifecycle.test.mjs`, completion/cleanup creation-fault regressions and `test/fixtures/guest-browser-scenario.py` exercise lost/delayed responses, durable-create errors, exact allowance, same-name attempts, reload/reselection, cancellation intent, scope changes and unavailable storage. Browser-created payloads were hash-verified; no production storage was touched.

## Completeness review follow-up

Identity-less reload entries now offer **Retry recovery** rather than a reselection action that cannot perform HEAD. It explicitly replays the same scoped persisted attempt and exposes reselection only after identity is confirmed. The production browser regression rejects original creation and the first reload replay before admission, then retries within the same page and completes exactly one row with the original attempt ID. The full guest scenario and fresh build/type/full suite104-pass/one-skip verification passed; see [completeness review](../COMPLETENESS-REVIEW.md).
