# Start here: pending beng-drive work

Updated 2026-10-29. This is the shared entry point for every pending corrective or release ticket. Ticket bodies own their acceptance criteria; this document owns the starting workflow.

## Scope and authorization

The current user instruction authorized implementation from this entry point, involving the user only on blockers. All ten local corrective tickets are now implemented and validated; their evidence is recorded in the index and local workflow memory. Deployment, production migrations, network configuration and publication still require authorization appropriate to those actions. Keep `.agent/` local and outside commits/deployment packages.

## Start a ticket

1. Resume [local workflow memory](../.agent/README.md), then read the current sections of [handoff](../.agent/HANDOFF.md), [progress](../.agent/PROGRESS.md) and [plan](../.agent/PLAN.md). Check Git status and preserve unrelated work.
2. Select from the [corrective ticket index](architecture-review/README.md) or [original release backlog](../.agent/TASKS.md). Read the chosen ticket and its blockers. A blocker is complete only when its recorded evidence supports completion; `ready-for-agent` alone does not satisfy it.
3. Read the relevant references below, inspect the actual callers/tests/configuration, and reproduce the reported gap. Historical test results and line references are leads, not current verification.
4. Once implementation is authorized, mark the selected ticket in progress and record it in the local handoff. Keep changes limited to its complete behavior and necessary regressions. Shared files are coordination concerns, not automatic permission for parallel agents.
5. Validate the affected behavior through the real interface, record results and limitations, update the ticket/index and local handoff, and identify the next eligible ticket. Mark done only when its acceptance criteria are met; keep separate external gates explicit.

## Which work to take

All ten corrective tickets are `done-local`; dependency blockers 06→03 and 01/09/10→04 are locally satisfied. The dedicated guest ingress is implemented, but its deployed connector/header-transform proof remains explicitly open under T04.

Next release frontier: **T04 Public/private routing and tunnel proof** and **T08b Owner-only private-browser/network acceptance**. Required external inputs are the confirmed owner Tailscale login, scoped Cloudflare/Tailnet network-change authority, effective owner-only policy and authorized/unauthorized-device proof. Do not infer the owner login from a host account or peer.

Fresh read-only preflight: cloudflared/tailscaled active; no Serve or Funnel configuration; no app container or `/home/beng/beng-drive` deployment directory; the public hostname returned HTTP 525. These observations do not authorize changing the shared host/network.

The older backlog still contains **Public/private routing and tunnel proof**, **Owner-only private-browser/network acceptance**, **Automated integration/security/failure regression**, **Repeatable deployment and recovery runbook**, **Real-host large-file and load acceptance**, **Browser, accessibility and visual acceptance**, and **Final release verification and owner handoff**. Their exact prerequisites and acceptance criteria remain in the original backlog; local corrective completion does not close them. Reconcile the corrective changes into final integration and release evidence before claiming release readiness. Independent local fixes can progress while external owner/account/device gates remain unresolved.

## Read only the references your ticket needs

| Working on | Read |
| --- | --- |
| Any behavior change | [Requirements](../.agent/REQUIREMENTS.md), [approved decisions](../.agent/DECISIONS.md), and the relevant current ticket |
| Meaning of an upload attempt | [Domain glossary](../GLOSSARY.md) |
| Why corrective work exists | [Review evidence](architecture-review/REVIEW.md) and [wayfinding additions](architecture-review/WAYFINDING-CHANGES.md) |
| Approved clarification history | [Alignment map](implementation-alignment/map.md), then the relevant decision file; some decision-file status bookkeeping may lag the recorded human answers |
| Upload identity, retries or limits | [Upload contract](../docs/upload-api.md), [guest authentication](../docs/guest-auth.md), and the updated acceptance criteria in the selected ticket |
| Completion, cleanup or startup | [Completion](../docs/completion.md), [cleanup](../docs/cleanup.md), [runtime contract](../docs/runtime-contract.md) |
| Timing, private guest socket or source addresses | [Transport research](implementation-alignment/transport-research.md), [routing manifest](../docs/routing-manifest.md), and the approved ticket amendments |
| Remote inspection or deployment | [Mini-PC workflow](../.agents/skills/beng-mini-pc/SKILL.md); verify actual host state before relying on historical observations |

Newest explicit user decisions govern. Approved amendments are now reflected in implementation and affected runtime/API contracts. Older review/alignment notes and dated workflow entries are historical; consult the current ticket evidence and topmost handoff first. Do not silently weaken an invariant to make a test pass.

## Shared invariants

- Sidecars remain authoritative for committed offsets. Retain upload claims and worker capacity through actual settlement, even when the response times out.
- Preserve conservative free-space reservations, exclusive durable publication and required synchronization. Completed payloads are retained; cancellation releases reservations only after confirmed deletion.
- Stable attempt replay is scoped to authorized browser/collection identity. Deliberate new selections are distinct attempts. Non-secret reload metadata never replaces authorization.
- Transmitted bytes, committed offsets, finalizing state and saved receipts are separate facts. A confirmed completed receipt cannot regress because a callback arrives late or maintenance cleanup fails.
- Closed intake still permits private owner operations and safe background recovery. Guest and owner ingress remain isolated; trusted source addresses require the approved connector path.
- Preserve the approved limited-rework scope: improve coordination where the correction requires it, without making a broad rewrite a prerequisite.

Numerical limits, timing targets, persistence rules and socket details belong in the individual tickets; use those rather than inventing defaults here.

## Validation and finish

Use the scripts in [package.json](../package.json) and runtime requirements in [README](../README.md). Run focused regressions during work and the applicable build/type/full-suite checks before completing a change. Client changes need production-flow interactions; preview rendering or direct tus tests alone do not prove guest orchestration.

Record the actual Node/runtime version. The current corrective build passed 104 tests with one Linux-only skip on local Node 24.20.0; the separate disposable packaged smoke passed on pinned Node 24.21.0. Real owner/guest Chromium flows, payload hashes and the 33,885 ms paced HTTP smoke passed. See the local validation ledger for commands, failure corrections and limits. Container, actual NAS, public tunnel, backup/restore and physical-device checks must each be reported separately. Use disposable fixtures; preserve unrelated services/data.

A completion entry records the behavior fixed, acceptance evidence, remaining external gates, changed contracts and next eligible ticket. Keep `.agent` out of Git and avoid marking production acceptance complete from local fixtures.
