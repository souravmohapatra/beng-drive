# 05: Keep unlock limits separate for verified tunnel visitors

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** Through the intended tunnel, exhausting the per-source unlock limit for one verified source address does not exhaust that bucket for a different verified source address. People sharing a public address still share that bucket; collection/global limits remain applicable.

**Blocked by:** None (can start immediately).

**Status:** done-local — deployed connector/header-transform acceptance blocked on T04

**Priority:** P2

- [x] Demonstrate five failed attempts from visitor A followed by a valid unlock from visitor B on the same collection through a controlled connector fixture.
- [x] Accept visitor identity only over an explicitly isolated, verified connector path; arbitrary direct callers and forged forwarding headers cannot select another source bucket.
- [x] Preserve collection-wide and global limits, persisted cooldowns and bounded state. Do not fix the problem by trusting forwarding headers on every request.
- [x] Expose a clear fail-closed configuration when visitor identity cannot be established, and document any deliberate shared-bucket limitation.
- [x] Local implementation and spoofing regressions are independent work; final deployment acceptance remains blocked on the existing owner-authorized routing gate.

## Alignment review — 2026-10-29

The relevant decisions have been recorded in [Align beng-drive implementation and corrective work](../../implementation-alignment/map.md). The clarified criteria below supersede ambiguous earlier wording.

## Feasibility clarification

See [Transport feasibility research](../../implementation-alignment/transport-research.md). The approved dedicated guest socket and read-only connector preflight establish the local implementation direction; deployed connection proof remains a release gate. A loopback peer alone is not proof of connector identity.

## Approved ingress plan — 2026-10-29

Use a dedicated private guest Unix socket, separate from owner transport and with narrowly scoped filesystem access. Trust exactly one validated Cloudflare source-address header only on that ingress. Production must have no alternate trusted TCP route. Same-UID and privileged host processes remain trusted, consistent with owner ingress. Preserve source normalization, collection/global limits and forged-header rejection.

Read-only host preflight confirmed systemd cloudflared runs as root without a configured RootDirectory, ProtectHome or PrivateTmp. No host configuration changed. Implementation covers listener lifecycle/stale socket safety, configuration, Compose socket binding and routing documentation as well as authentication. Actual connector connectivity, hostname transforms/Workers and spoofing checks remain deployment gates; do not count fixture success as public acceptance.

## Implementation clarification — 2026-10-29

- [x] Test both socket lifecycles together: ordinary restart, partial-bind rollback, live socket preservation, replaced-path identity checks and narrow connector permissions.
- [x] Use a dedicated guest socket share; do not expose the private SQLite directory to a connector container. Production has no trusted direct-TCP bypass.
- [x] Validate missing, duplicate and malformed source-address headers. Shared public IPs intentionally share a bucket.
- [ ] **External T04 gate:** inspect actual hostname header transforms/Workers and verify deployed connector connectivity/spoofing semantics.

## Implementation evidence — 2026-10-29

Production guest ingress is a dedicated mode-0600 Unix socket in a private mode-0700 directory; Compose publishes no TCP port. Exactly one validated CF-Connecting-IP is trusted only on this ingress; direct fixture TCP ignores forwarding headers. Auth/source/socket regressions passed, including A's five failures then B's valid unlock, malformed/duplicate/missing headers, shared/mapped address normalization, restart/stale/live/replaced sockets, rollback and foreign principal rejection. Pinned mini-PC container smoke passed paired sockets, EACCES, no published ports and abrupt restart without socket repair. These are disposable fixtures, not deployed Cloudflare acceptance; the external checkbox remains open.
