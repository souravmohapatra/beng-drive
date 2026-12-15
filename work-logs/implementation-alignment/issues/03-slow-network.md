# Choose the supported slow-network envelope

Type: grilling
Labels: wayfinder:grilling
Status: open
Assignee: unassigned
Blocked by: 01

## Question

What minimum shared upstream bandwidth and maximum no-progress interval should acceptance cover, including two active transfers?

## Comments

2026-10-29 — Human answer recorded: User approved a minimum acceptance target of 256 kbit/s shared upstream including two active transfers, with larger chunks permitted on faster connections. After 60 seconds without transfer progress, stop waiting, retry a bounded number of times, then expose interrupted/resume. A browser timeout must never imply that storage settled or reservations may be released. Technical feasibility and the distinction between transmission progress and waiting for commit still need investigation.

2026-10-29 — User further approved: 60-second inactivity applies while sending bytes; waiting for durable acknowledgment has a separate bounded response budget and truthful waiting/finalizing states. A response timeout must not create another upload or cancel actual storage work.
