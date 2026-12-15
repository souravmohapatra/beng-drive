# Verify tunnel and transfer timing feasibility

Type: research
Labels: wayfinder:research
Status: resolved
Assignee: transport_feasibility
Blocked by: None

## Question

Which origin transport and visitor provenance checks are supported by Cloudflare Tunnel, and how can the installed client implement the approved bandwidth and no-progress expectations without confusing transmission with durable completion?

## Comments

Research delegated in this chat. Findings belong in ../transport-research.md. Local scratch only; no production access, branch push or implementation.

## Answer

See [Transport feasibility research](../transport-research.md). Small chunks can fit the bandwidth target; transmission inactivity differs from waiting for durable acknowledgment. Dedicated Unix ingress is supported, but real connector permissions/configuration remain unverified. Rate limits distinguish source addresses, not people behind a shared address.
