# Define bounded background recovery

Type: grilling
Labels: wayfinder:grilling
Status: resolved
Assignee: current chat
Blocked by: 01

## Question

What retry cadence and owner-visible distinctions are required for finalization, completion-sidecar cleanup and partial deletion, including closed intake?

## Answer

2026-10-29: User approved automatic recovery retry within one minute of storage usability when capacity is available, including closed intake/no guest tab; bounded workers and no replacements for blocked operations remain mandatory. This is retry initiation, not a promise that a large backlog completes in one minute. Cancellation remains unavailable once durable finalization begins. A durably completed file stays Completed if temporary metadata cleanup fails; the owner sees maintenance debt and automatic retries must preserve completed bytes.
