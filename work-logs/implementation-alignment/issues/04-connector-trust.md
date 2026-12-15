# Establish trustworthy visitor identity

Type: grilling
Labels: wayfinder:grilling
Status: resolved
Assignee: current chat
Blocked by: 01

## Question

Which isolated connector transport can securely supply visitor source identity, and which local versus deployed proofs gate readiness?

## Answer

2026-10-29: User approved distinct verified source-address semantics (shared NAT addresses share a bucket), and a dedicated private guest Unix socket separate from owner transport. No trusted direct-TCP bypass. Read-only SSH verified hostname beng-mini-pc/login beng; systemd cloudflared runs as root, DynamicUser=no, RootDirectory empty, ProtectHome=no, PrivateTmp=no. This supports reaching a private socket under the existing Beng-owned state ancestry; actual socket connection and confinement/security proof remain deployment acceptance, not claimed here. Use a dedicated socket directory rather than exposing SQLite state to another container. Preserve existing SSH tunnel route.
