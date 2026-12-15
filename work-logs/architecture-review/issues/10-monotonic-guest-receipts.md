# 10: Keep confirmed guest receipts stable across late callbacks

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** Once the server confirms that a file is saved, delayed transfer callbacks cannot make its guest receipt appear unfinished or unsafe.

**Blocked by:** None (can start immediately).

**Status:** done-local — completeness-review cancellation correction verified; external release gates remain open

**Priority:** P2

- [x] Deliver a completed receipt before the tus success callback; the visible receipt stays Completed and saved totals remain correct.
- [x] Delayed progress, success and error callbacks cannot regress a confirmed terminal state or recreate a cancelled transfer; newer server truth governs reconciliation.
- [x] A completed receipt carrying temporary-metadata cleanup debt still confirms saved bytes; show maintenance debt to the owner without telling the guest completion is unconfirmed.
- [x] Keep transmitted bytes, committed offset, finalization and confirmed completion distinct; a late response alone never fabricates completion.
- [x] Cover production guest interaction interleavings, session changes and cancellation-versus-finalization without relying solely on preview rendering.

## Origin

Created during the wayfinding feasibility review on 2026-10-29; subsequently implemented and locally validated under the implementation request.

## Implementation evidence — 2026-10-29

Server-confirmed terminal states and verified grant scope guard transfer, identity and cancellation callbacks. The production guest browser scenario delays final PATCH acknowledgments, injects a late non-retryable error after actual commit, and keeps both rows Completed with correct saved totals while owner health reports two metadata-cleanup debts. It also exercises persisted pre-cutoff cancellation, a finalizing cancellation conflict, reload, cleared-cookie scope isolation and unavailable storage. Background recovery clears maintenance debt without regressing receipts; all 11 completed browser payloads still matched expected bytes and stored SHA-256.

## Completeness review follow-up

Resolved [completeness review](../COMPLETENESS-REVIEW.md): successful DELETE now atomically transitions state/terminal flag and clears file/upload/error references before receipt refresh; receipt-confirmed cancellation also clears the file reference. The production browser regression drains older successful polls, fails every subsequent receipt read, confirms actual DELETE, and asserts Cancelled persists with no transfer actions or attempt metadata even after the delayed creation callback. Full guest flow passed with this isolation; fresh build/type/full suite104 passed/one Linux-only skip. No production or external acceptance is inferred.
