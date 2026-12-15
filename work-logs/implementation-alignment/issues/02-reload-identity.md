# Choose reload recovery and browser retention

Type: grilling
Labels: wayfinder:grilling
Status: open
Assignee: unassigned
Blocked by: 01

## Question

What non-secret upload-attempt metadata may persist across reloads, for how long, and how should unavailable browser storage be handled?

## Comments

2026-10-29 — Human answer recorded: User approved retaining non-secret attempt identifier, filename, size and modification time across reloads. Never persist file contents, collection keys or session credentials. Server authorization remains mandatory. Remove metadata after confirmed completion/cancellation or loss of access. If browser storage is unavailable, explain the reload recovery limitation and prevent duplicate creation.
