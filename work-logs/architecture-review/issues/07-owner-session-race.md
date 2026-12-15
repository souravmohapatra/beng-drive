# 07: Keep concurrent owner actions authorized

**Start here:** [Shared ticket starting point](../../START-HERE.md).

**What to build:** Two authorized dashboard tabs can read their session and perform overlapping owner actions without invalidating each other solely through token refresh.

**Blocked by:** None (can start immediately).

**Status:** done-local — private-network/device acceptance remains T04/T08b

**Priority:** P2

- [x] Cover the interleaving session read A, session read B, mutation A, mutation B using the same existing owner cookie; both valid actions succeed.
- [x] Ordinary tab switching is already mitigated by refresh-before-write; preserve that behaviour while fixing the remaining overlapping-request race.
- [x] Wrong origin, missing or invalid token, expired session and missing or wrong owner identity remain rejected.
- [x] An action is never blindly replayed after an ambiguous response, particularly collection creation and one-time key rotation.
- [x] Verify owner create/edit/intake interactions through their real session and mutation path without introducing a generic auth framework.

## Implementation evidence — 2026-10-29

Owner session reads return a stable one-way-derived CSRF token; refresh-before-write remains. Real browser fault injection also exposed transparent Chromium POST resends before response headers. The dashboard now sends a per-action identity; schema 7 durably admits it once per owner session and rejects repeats without persisting/replaying one-time keys. HTTP regressions prove overlapping reads/writes, origin/token/identity/expiry rejection, and single create/key-rotation effects. `test/fixtures/owner-browser-scenario.py` passed real two-tab create/edit/intake and lost-response/no-replay interactions. No production policy or login was inferred.
