# Partial upload cleanup and private health

The guest's official tus DELETE handler and the hourly cleanup pass use per-upload exclusion and an exclusive storage claim. They cannot overlap concurrent PATCH claims; PATCH streams use the bounded reservation protocol in [upload-api.md](upload-api.md). Claims stay held until their storage workers settle, including after a caller timeout. DELETE requires the current collection session and CSRF/origin guard. A second authorized DELETE of a cancelled upload returns 204; completed and finalizing uploads return 409 without deleting bytes.

Schema v5 adds `uploads.transfer_at`, `deleting_at`, and `deletion_intent`, plus one `cleanup_state` row. The worker persists versioned owner, committed offset, and worker commit time in the fsynced sidecar after successful create or payload fsync. SQLite `transfer_at` is updated from this evidence under the upload's held claim. A response timeout or process exit after that NAS commit can leave SQLite behind; startup, late settlement, and idle cleanup reconcile the sidecar before deleting. HEAD, status/receipt polls, errors, failed writes, and key rotation do not themselves refresh activity. Older sidecars lack a provable last-commit time: idle cleanup retains their reservation and reports `ACTIVITY_UNKNOWN`; expiry or revocation can still trigger validated deletion. Existing v1–v4 partials migrate conservatively from `updated_at`; new completed receipts, ownership, and timestamps are preserved. Schema versions above v5 are rejected. Back up SQLite WAL using the backup API or a stopped consistent checkpoint paired with a NAS snapshot; a database-only or NAS-only restore needs exact-ID reconciliation before reopening admission.

The pass runs every `CLEANUP_INTERVAL_SECONDS` (default 3600, maximum 3600) and scans at most 16 DB-owned rows at a time. It selects creating/uploading partials whose last transfer was at least `PARTIAL_IDLE_SECONDS` old (default 172800), or whose collection expired or was revoked. Rotation alone does not qualify. It also resumes persisted `deleting` rows on startup. Only one pass runs at a time. A failed or busy pass records debt for a later tick; with available storage, the hourly retry cadence is within 24 hours of expiry or revocation. Missing NAS keeps reservations and reports an error. The pass never scans arbitrary NAS orphans or touches completed/finalizing uploads.

The separate 30-second completion-recovery pass also retries eligible partial deletion using the same eligibility, activity-reconciliation and owned-deletion checks. Its rotating 16-row batch keeps an early failed completion from starving later recovery or deletion debt. Neither pass replaces a blocked worker or releases its claim before actual settlement. Intake closure does not suspend either pass.

Deletion first persists `deleting`, then validates the exact generated ID, collection, original name, root/mount and owned regular partial/sidecar. It rejects links, unsafe modes/ownership, prepared finalization evidence and any destination already present under `completed`. When a sidecar exists, the worker writes a scoped deletion marker and fsyncs it before unlinking the payload and sidecar; an empty payload orphan from interrupted creation is verified separately. SQLite records deletion intent before unlink. A retry can resume a sidecar-only marked deletion or verify exact absence after a process crash; cancellation and reservation release happen only after the worker confirms absence. Unexpected missing or conflicting artifacts keep the row `deleting` with its reservation and error. There is no SQLite transaction across NAS I/O and no local payload fallback.

`GET /api/admin/health` is served only on the private admin Unix socket after the owner identity check. Its no-store response is:

```json
{
  "storage": "available",
  "recovery": {
    "pending": 2,
    "errors": 1,
    "finalizing": 1,
    "completionCleanup": 1,
    "partialRecovery": 0,
    "startupPending": false
  },
  "cleanup": {
    "lastAttemptAt": "2026-09-23T00:00:00.000Z",
    "lastSuccessAt": null,
    "pending": 1,
    "overdue": 0,
    "errors": 1,
    "errorCode": "CLEANUP_PENDING"
  }
}
```

Storage is `available` or `unavailable` from a bounded worker probe, or `busy` while a transfer/exclusive/startup claim is held. A null cleanup success means no successful full deletion pass is proved. Recovery counts include finalizing uploads and creating/uploading/completed rows with persisted errors; `completionCleanup` refers to saved files whose temporary metadata still needs verification/cleanup, not unsafe payloads. `startupPending` means the startup sweep is still protecting admission. Counts reveal no paths, hashes, credentials or session identities. The owner dashboard presents recovery separately from partial deletion. `/health/live` stays NAS independent; `/health/ready` is 503 while startup/transfer/exclusive work is active or storage cannot be probed. Local browser proof is separate from T04 private-network/device acceptance.

For overdue or uncertain work, inspect private health and stop admission if storage identity is uncertain. Check the exact upload row and generated ID against the expected NAS root, mount, ownership, sidecar and completed destination. Preserve conflicts and reservations. Restore storage and let bounded startup/background/hourly work retry; do not recursively sweep the NAS, clear rows by hand or delete completed payloads to clear maintenance debt. For either guest or admin startup lock/socket refusal, verify no process owns that exact listener and inspect path type, mode, UID and inode before operator repair. Never blindly remove a lock or socket. Resume through normal startup checks and verify readiness plus both isolated ingress paths.

Local fixture tests cover injected clock boundaries, a committed-write response timeout, full product-process exits after worker commit and after unlink, claim retention, outage/retry, and scoped conflicts. The timeout injection is at the response boundary after a real worker commit. These tests do not prove a physical NFS timeout, power-loss fsync boundary, or a production NAS deletion sweep.
