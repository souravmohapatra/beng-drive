# Set recovery, slow-network and rework direction

Type: grilling
Labels: wayfinder:grilling
Status: resolved
Assignee: current chat
Blocked by: None

## Question

Should uncertain creation recover the same upload attempt across reloads, progressing slow uploads be supported, and restructuring be limited to the fixes and meaningful tests?

## Answer

2026-10-29: User answered “yes to all” to the three explicit recommendations. Retry must recover the same attempt without duplicate reservation; deliberately selecting a file again creates a distinct attempt. Slow-network support needs a concrete supported target and coordinated chunks/timeouts. Preserve storage guarantees and worker isolation; no broad rewrite prerequisite. Persistence details and the numerical network target remain separate decisions.
