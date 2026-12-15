# 01: Finish successful finalization after a response timeout

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** A guest eventually receives one confirmed saved receipt when durable finalization succeeds after the waiting request has timed out.

**Blocked by:** None (can start immediately).

**Status:** done-local — external release gates remain open

**Priority:** P1

- [x] Exercise a real worker whose successful finalization consistently settles after a shortened response deadline; the saved receipt eventually becomes completed without requiring a faster retry or restart.
- [x] Keep the upload claim and worker slot until actual settlement; reject competing writes and never start replacement workers for blocked work.
- [x] Commit one receipt and one accounting transition from validated completion evidence. Preserve exclusive publication, required fsyncs and completed payloads.
- [x] Late failure retains the reservation and a retryable error; repeated settlement/recovery does not duplicate files or receipts.
- [x] Run a bounded small-fixture regression and retain the separate existing exact-10-GB/public-NAS acceptance gate; do not claim production timing from an accelerated deadline.

## Implementation evidence — 2026-10-29

`test/completion.test.mjs` reproduces the discarded result with a real finalizer and a 1 ms response deadline, then proves late success without a guest retry/restart, late failure/reservation retention, claims/slots and one completion/accounting result. The final integrated `npm test` passed 104 tests with one Linux-only skip. Completion consumes actual `.settled` evidence; publication/fsync worker code is unchanged. Runtime smoke also completed two paced uploads with exact payload hashes. Default-deadline/10 GB/public-NAS timing remains T04/T15 acceptance, not a local claim.
