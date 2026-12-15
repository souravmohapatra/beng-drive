# 04: Expose and retry completion recovery debt

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** The owner can see failed finalization or completion cleanup, and bounded recovery makes progress when storage returns without requiring a guest poll or restart.

**Blocked by:** 01 — Finish successful finalization after a response timeout; 09 — Protect uploads while startup recovery is pending; 10 — Keep confirmed guest receipts stable across late callbacks.

**Status:** done-local — 01, 09 and 10 locally verified; external release gates remain open

**Priority:** P2

- [x] Inject a completion-sidecar cleanup failure after durable publication and database completion; owner health shows the outstanding error or debt while the completed receipt remains truthful.
- [x] Restore storage and run bounded background recovery without guest requests or an application restart; clear the debt after verified success.
- [x] Finalizing errors remain visible and eligible for safe retry even after the collection or intake window closes.
- [x] Preserve completed payloads, accounting, same-upload exclusion, bounded workers and claims through actual settlement.
- [x] Owner presentation distinguishes deletion cleanup from completion recovery sufficiently to explain the outstanding work; no new operator file-deletion action is introduced.

## Alignment review — 2026-10-29

The relevant decisions have been recorded in [Align beng-drive implementation and corrective work](../../implementation-alignment/map.md). The clarified criteria below supersede ambiguous earlier wording.

## Approved recovery policy — 2026-10-29

- Initiate bounded recovery retry within one minute of storage becoming usable when capacity is available, even with closed intake/no guest browser. Do not promise the entire backlog finishes within one minute.
- Keep a durable saved receipt Completed when only temporary metadata cleanup fails. Correct the guest's current generic error message that says saved completion is not confirmed for every error code; show maintenance debt to the owner.
- Cancellation is unavailable once finalization begins. Before that cutoff, cancellation succeeds only after confirmed deletion and accounting release.
- Preserve worker settlement claims; never replace blocked workers to meet the retry target.

## Implementation clarification — 2026-10-29

- [x] Use the corrected late-settlement completion behavior from Finish successful finalization after a response timeout.
- [x] Exercise more than one page of recovery debt, a failing earliest record and intermittent foreground traffic; later recovery and eligible partial deletion must progress.
- [x] Retry begins within one minute once storage and claim capacity are available; do not repeatedly rehash healthy completed history on every background pass.
- [x] Use the truthful guest terminal-state behavior owned by Keep confirmed guest receipts stable across late callbacks; do not implement a second receipt reconciliation policy.

## Implementation evidence — 2026-10-29

The single-flight 30-second pass rotates through at most 16 debt/eligible-deletion rows, advances past failures/busy claims and never periodically rehashes healthy completed history. Private health and the real owner panel separate completion/metadata debt from partial deletion. Completion regressions exercise 18 failed cleanup rows, an earliest persistent failure, foreground requests, later-page recovery and eligible deletion. A scheduled closed/revoked-collection regression and real browser flow restore storage with intake closed, prove retry initiation within one minute and clear two saved-file cleanup debts without guest polls/restart. The policy bounds initiation, not whole-backlog drain time. Eleven browser-produced completed payloads still matched source and stored SHA-256 afterward.
