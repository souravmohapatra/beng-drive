# Architecture review implementation tickets

For any pending implementation or release ticket, begin with [Start here](../START-HERE.md).

Updated 2026-10-29. All ten corrective areas are implemented and validated locally. The subsequent [completeness review](COMPLETENESS-REVIEW.md) cancellation finding and reload-retry follow-up are fixed, with fresh integrated and production-flow browser evidence. `done-local` is not production/release acceptance. Dependencies below are locally satisfied; deployed connector/header-transform proof remains an explicit external checkbox in 05.

| Ticket | Priority | Title | Blocked by | Status |
| --- | --- | --- | --- | --- |
| 01 | P1 | [Finish successful finalization after a response timeout](issues/01-late-finalization.md) | None. | done-local |
| 02 | P1 | [Recover an unconfirmed upload creation safely](issues/02-unconfirmed-creation.md) | None. | done-local |
| 03 | P2 | [Allow progressing uploads within the supported timing budget](issues/03-slow-upload-timing.md) | 06 — satisfied locally. | done-local |
| 04 | P2 | [Expose and retry completion recovery debt](issues/04-recovery-debt.md) | 01, 09, 10 — satisfied locally. | done-local |
| 05 | P2 | [Keep unlock limits separate for verified tunnel visitors](issues/05-guest-source-identity.md) | Local: none; deployed proof: T04. | done-local; external acceptance open |
| 06 | P2 | [Make supported transfer limits consistent end to end](issues/06-configured-transfer-limits.md) | None. | done-local |
| 07 | P2 | [Keep concurrent owner actions authorized](issues/07-owner-session-race.md) | None. | done-local |
| 08 | P2 | [Show each collection once during pagination](issues/08-owner-pagination.md) | None. | done-local |
| 09 | P1 | [Protect uploads while startup recovery is pending](issues/09-startup-recovery-gate.md) | None. | done-local |
| 10 | P2 | [Keep confirmed guest receipts stable across late callbacks](issues/10-monotonic-guest-receipts.md) | None. | done-local; review correction verified |

Decisions and feasibility evidence: [Alignment map](../implementation-alignment/map.md). Existing public routing, real-NAS load, backup/restore and physical-device acceptance remain release gates, not local-ticket completion claims.

Final local evidence: build/type/full suite 104 passed, one Linux-only skip; real owner Chromium two-tab/action/pagination flow; real guest lifecycle/fault/reload/terminal-state flow and 11 completed payload hashes; two paced HTTP uploads completed in 33,885 ms; isolated pinned mini-PC container smoke passed. Runtime/API/operator docs and local workflow memory are updated. Next release frontier is T04/T08b: confirmed owner identity, scoped network-change authorization and authorized/unauthorized-device proof. No production deployment, production migration, network change or commit was performed.
