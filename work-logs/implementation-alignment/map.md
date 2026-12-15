# Align beng-drive implementation and corrective work

For any pending implementation or release ticket, begin with [Start here](../START-HERE.md).

Labels: wayfinder:map

## Destination

An agreed, feasible plan covering the existing implementation, corrective tickets and release prerequisites, with implementation tickets ready only once their decisions and dependencies are resolved. Planning only.

## Notes

Use wayfinder, grilling and domain-modeling. Local Markdown tracker; decision tickets are distinct from implementation tickets in ../architecture-review/issues/. Preserve existing durability invariants. No application implementation or deployment. User approved the first-round direction on 2026-10-29.

## Decisions so far

- [Set recovery, slow-network and rework direction](issues/01-direction.md): automatic recovery of the same upload attempt, support for progressing slow connections, and only necessary restructuring approved.

- [Define bounded background recovery](issues/05-recovery-policy.md): bounded background retries, finalization cancellation cutoff, and truthful completed receipts approved.
- [Verify tunnel and transfer timing feasibility](issues/06-transport-feasibility.md): transmission and acknowledgment need distinct timing; isolated guest socket is supported subject to host proof.

- [Establish trustworthy visitor identity](issues/04-connector-trust.md): private guest socket and verified-address semantics approved; connector runs as root, with deployed socket proof still pending.

## Not yet specified

Full-code and release-plan reconciliation may reveal further decisions concerning retention, cancellation races, startup recovery, operational ownership and acceptance evidence. Do not treat the existing review as a complete feasibility assessment.

## Out of scope

Application implementation, deployment, credential changes and production experiments during this planning effort.
