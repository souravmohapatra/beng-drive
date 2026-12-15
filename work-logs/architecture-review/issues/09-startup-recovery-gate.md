# 09: Protect uploads while startup recovery is pending

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** Guests cannot mutate upload storage before startup recovery has established safe admission, while liveness and private owner health remain available.

**Blocked by:** None (can start immediately).

**Status:** done-local — external release gates remain open

**Priority:** P1

- [x] Establish startup recovery protection before either listener accepts guest mutations; exercise a request arriving immediately after binding.
- [x] Keep new admission and conflicting mutations unavailable until the appropriate recovery work is safe; do not equate responsive liveness with upload readiness.
- [x] Represent skipped or failed recovery as persisted, visible debt rather than silently declaring recovery complete.
- [x] Exercise restart with creating, uploading, finalizing, completed-with-cleanup-debt and deleting records; preserve files, reservations and actual-settlement claims.
- [x] Use deterministic startup interleaving coverage through the real HTTP interface; preserve fail-closed mount checks and private owner access.

## Origin

Created during the wayfinding feasibility review on 2026-10-29; subsequently implemented and locally validated under the implementation request.

## Implementation evidence — 2026-10-29

The upload coordinator establishes the startup gate synchronously before either bind and persists pending verification. A fixture hook immediately after the guest bind proves liveness stays 200 while POST/PATCH/DELETE/unfinished HEAD are 503 before admin binding/recovery. Injected inspection failure becomes visible persisted recovery debt. Completion/cleanup/restart regressions cover creating, uploading, finalizing, completed cleanup debt and deleting records; claims remain through settlement. The paired-socket packaged smoke also passed abrupt process exit/restart with persistent state and no socket repair.
