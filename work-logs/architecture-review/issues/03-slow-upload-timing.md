# 03: Allow progressing uploads within the supported timing budget

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** A guest on a slow connection can finish an upload chunk within the documented upload budget while stalled requests remain bounded.

**Blocked by:** 06 — Make supported transfer limits consistent end to end.

**Status:** done-local — public slow-network acceptance remains T04/T15

**Priority:** P2

- [x] Implement the approved bandwidth/progress envelope and the concrete bounded timing criteria below.
- [x] A continuously progressing authenticated PATCH that lasts beyond the current short request deadline completes within the supported upload budget.
- [x] Keep short protection for headers and small JSON requests; stalled and over-budget uploads stop safely without false committed offsets.
- [x] Interruption rolls back uncommitted bytes and permits correct resume; response timeout does not release still-running storage claims.
- [x] Exercise actual server request timing with an accelerated deterministic regression plus a bounded real-time transport check, and reconcile the runtime documentation.
- [x] Keep public Cloudflare/slow-network acceptance in the existing routing and load tasks; local HTTP checks do not close it.

## Alignment review — 2026-10-29

The relevant decisions have been recorded in [Align beng-drive implementation and corrective work](../../implementation-alignment/map.md). The clarified criteria below supersede ambiguous earlier wording.

## Approved direction — 2026-10-29

Acceptance target approved 2026-10-29: 256 kbit/s total upstream shared by two active files. After 60 seconds without transfer progress, use bounded retries and an explicit interrupted/resume outcome. Transmission progress and waiting for a durable response must be distinguished; transport feasibility research is complete; use the clarified criteria below.

## Approved progress distinction — 2026-10-29

Apply the 60-second inactivity watchdog while sending the request body. Once transmitted, show waiting for committed acknowledgment under a separate bounded response budget; finalization remains a server state. Browser suspension cannot promise exact timer delivery. Never retry creation merely because acknowledgment is late.

## Implementation clarification — 2026-10-29

- [x] This ticket owns chunk selection and sending/acknowledgment watchdogs, consuming the authenticated limits established by Make supported transfer limits consistent end to end.
- [x] Begin conservatively (256 KiB or lower when required by the server ceiling); verify two transfers sharing 256 kbit/s. Any growth must remain below that ceiling and reset conservatively after timeout or slowdown.
- [x] Use the existing documented 120-second chunk request budget as the local upper bound and a distinct bounded acknowledgment wait; retain 60-second sending inactivity. Validate timing with protocol overhead rather than claiming arithmetic proves public-path performance.
- [x] Use bounded retries after missing acknowledgment without duplicating creation or releasing unsettled storage claims; finalizing receipt polling remains distinct from body transmission.

## Implementation evidence — 2026-10-29

Official tus client orchestration is retained with a timed XHR wrapper: fixed `min(256 KiB, negotiated ceiling)` chunks, 60-second sending inactivity, separate 30-second acknowledgment wait and fixed 120-second request budget. No adaptive growth or new production timing setting. A deterministic 2-second server fixture proves stalled-body rollback/resume; the production browser scenario accelerates watchdog clocks, exhausts five sends into Interrupted, then resumes the same upload. `npm run smoke:upload-timing` completed two 512 KiB HTTP streams in 33,885 ms with a shared 250 kbit/s payload budget (headroom below 256 kbit/s), both offsets/receipts/hashes correct. This exceeds the old observed coarse timeout without claiming public-tunnel timing.
