# 06: Make supported transfer limits consistent end to end

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** Every supported transfer configuration works with the guest interface, and configuration cannot exceed the promised two simultaneous transfers per browser session.

**Blocked by:** None (can start immediately).

**Status:** done-local — external release gates remain open

**Priority:** P2

- [x] Reject configurations that allow more than two simultaneous transfers per session; keep the server authoritative across tabs.
- [x] With a supported smaller maximum chunk, the guest sends acceptable chunks instead of repeatedly failing with an oversized-request error.
- [x] Guest file guidance and validation reflect the supported server file limit; reject unsupported values that conflict with durable completion constraints.
- [x] Check representative default and nondefault limits through configuration, authorized guest flow, actual transfer and receipt.
- [x] Preserve pre-unlock collection privacy and the absolute agreed file-size ceiling. Do not add a general-purpose configuration framework.

## Alignment review — 2026-10-29

The relevant decisions have been recorded in [Align beng-drive implementation and corrective work](../../implementation-alignment/map.md). The clarified criteria below supersede ambiguous earlier wording.

## Implementation clarification — 2026-10-29

- [x] This ticket owns authenticated delivery and enforcement of supported file, chunk and per-session concurrency limits; it does not introduce adaptive chunk selection.
- [x] Expose the negotiated chunk ceiling for Allow progressing uploads within the supported timing budget to consume, retaining the smaller-ceiling end-to-end regression.

## Implementation evidence — 2026-10-29

Configuration rejects session concurrency above two and file maxima above 10 GB. Authorized unlock/session responses deliver enforced file/chunk/concurrency limits; the pre-unlock shell remains private. Real-interface regression completes/hash-verifies a nondefault transfer; the production browser flow uses a 1 MiB file ceiling and 64 KiB chunk ceiling, checks actual PATCH sizes, and completes two multichunk files. Default configuration and concurrency/auth regressions remain passing in the final 104-pass/one-skip suite. Request timing stays the approved fixed 120-second budget rather than adding a configuration framework.
