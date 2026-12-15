# 08: Show each collection once during pagination

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** The owner can request another page repeatedly or encounter delayed responses without duplicate collection rows or stale refresh results.

**Blocked by:** None (can start immediately).

**Status:** done-local — external release gates remain open

**Priority:** P2

- [x] Delay a collection page and activate More collections twice; the visible collection identities remain unique and the cursor advances correctly.
- [x] Handle a refresh overlapping an older page request without appending stale results to the refreshed list.
- [x] Loading, errors and retry remain understandable and keyboard accessible; keep the current server pagination contract.
- [x] Cover the actual owner interaction with multiple pages. No database migration or pagination redesign is needed.

## Implementation evidence — 2026-10-29

Collection/activity pagination uses single-flight cursors, generation/live-cursor guards and generated-ID merging. The production owner browser scenario passed 234 unique collections: double activation sent one delayed page request, refresh discarded an older page, failure exposed an accessible retry, and keyboard Enter advanced the final cursor. Server pagination and its database contract are unchanged.
