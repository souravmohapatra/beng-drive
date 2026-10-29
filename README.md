# beng-drive

Private, resumable file intake with a guest upload portal and an owner-only dashboard. Collection/session APIs, NAS-backed transfers, recovery and cleanup are implemented; production routing and release acceptance remain gated. The [runtime contract](docs/runtime-contract.md) defines the behavior and boundaries. No `.agent` document is needed to build or run this source.

## Local setup

Use Node **24.21.0**. Install with `npm ci`, then run `npm run check`, `npm run build`, and `npm test`. `npm start` serves the built assets; build first. SQLite persists collections, sessions, upload accounting and the intake deadline at `DB_PATH`; payloads belong on the NAS. For local testing, use a disposable DB path and explicit fixture mode; do not use a production owner identity:

```sh
APP_MODE=fixture NODE_ENV=test \
PUBLIC_ORIGIN=https://drive.example.invalid ADMIN_ORIGIN=https://admin.example.invalid \
ADMIN_OWNER_LOGIN=fixture-owner@example.invalid TRUSTED_ADMIN_PROXY_IP=127.0.0.1 \
DB_PATH=/tmp/beng-drive-local-fixture.sqlite npm start
```

Fixture mode permits an empty owner login for fail-closed checks and a trusted loopback TCP proxy for isolated tests. Production requires a nonempty exact owner login and private Unix sockets for both the owner and guest ingress (`ADMIN_SOCKET_PATH`, `GUEST_SOCKET_PATH`); TCP proxy trust and a guest TCP route are not production options, and Compose publishes no port. The guest socket lives in its own mode-0700 directory, separate from the SQLite state, and is the only ingress that may trust `CF-Connecting-IP`. Secure-cookie browser flows require HTTPS. Admin access additionally needs private Tailscale Serve and owner-only effective policy; no public test deployment is implied.

The authenticated session publishes file/chunk/concurrency limits; the guest uses conservative chunks no larger than 256 KiB or the configured ceiling, at most two transfers per session, and separate sending/acknowledgment deadlines. Unconfirmed creation retries retain a browser-scoped attempt identity instead of reserving again. Reload metadata contains no file contents, keys or session credentials and is removed after terminal confirmation or loss of access. See [upload API](docs/upload-api.md).

## Opening an upload window

Public intake is **closed by default**, including after upgrading an existing database to schema 6. Visitors to `/` or an invitation see a static “A little quiet, for now” page with no JavaScript. Guest APIs, tus operations and frontend assets are blocked before authentication, body processing or storage work. Only the minimal `/health/live` response remains available.

In the private owner dashboard, set **Accept uploads until (your local time)** and select **Open uploads**. While open, use **Update closing time** or **Close uploads now**. The server persists the UTC deadline and checks it on every guest request; expiry does not depend on leaving the dashboard open or running a scheduler. Collection keys, expiry, revocation and quotas still apply.

Closing blocks subsequent requests, not a chunk already accepted. It does not delete files or revoke keys/sessions; reopening restores access while those credentials remain valid. Normal partial-file cleanup continues. An already-open guest screen switches to the quiet page when its next request receives `INTAKE_CLOSED`.

Startup recovery protects storage before listeners accept mutations. Background debt recovery runs every 30 seconds even with closed intake; finalization/temporary-metadata debt appears separately from partial deletion in owner health. A completed receipt remains saved during metadata-cleanup failures. Schema 7 retains attempt associations and preserves existing intake windows; rollback needs schema-compatible code or a consistent matched SQLite/NAS backup.

This is an application-level gate compatible with the intended free Cloudflare Tunnel setup; no Workers or paid Cloudflare features are required. Closed requests still reach the origin—it is not an edge firewall or a substitute for DDoS protection. See the [private intake API](docs/collections-api.md#intake-window) for automation.

## Container contract

`compose.yaml` mounts local SQLite state at `/var/lib/beng-drive` and only the scoped NAS directory at `/data`. Both bind sources must already exist (`create_host_path: false`). Supply settings from `.env.example` privately and set `STATE_BIND_SOURCE` and `NAS_BIND_SOURCE` for the target host. Serve targets the private admin socket in the state directory. Existing Cloudflare connector credentials stay outside this app. The repository `.gitignore` excludes secret configuration, dependencies, builds and SQLite state; `.agent` and `.agents` use this checkout's Git local exclusion and must remain outside commits. Never package `.env`, `.agent`, `.agents`, `.git`, local dependencies or state.

The image is pinned to Node 24.21.0 by digest. `npm run smoke:container` uses a unique disposable fixture under `/home/beng` on the verified mini PC when local Docker is unavailable (its Snap Docker cannot bind `/tmp`). It transfers only source/build inputs, checks the image, default-closed guest routes, private socket and persistence, then removes its named fixture. It does not deploy the app or access the real NAS. Real tunnel/Serve identity, policy and network isolation still require acceptance before production use.

`npm run smoke:upload-timing` runs two small real HTTP uploads paced at a shared 250 kbit/s payload budget (headroom below the 256 kbit/s target) on disposable local storage, checking committed offsets, completed receipts and payload hashes. It is not Cloudflare or real-NAS acceptance. For repeatable production-UI checks, build and start `node test/fixtures/owner-browser-fixture.mjs`; its HTTPS proxies use isolated sockets, synthetic identity and disposable data only.

The optional repeatable owner browser scenario needs Python Playwright: create a disposable virtualenv, install `playwright==1.64.1`, then run that environment's `python -m playwright install chromium`. With the fixture running, set `ADMIN_URL` and `GUEST_URL` to its printed origins and run `python test/fixtures/owner-browser-scenario.py` from that environment. The fixture and scenario never use production identities or data.

`test/fixtures/guest-browser-scenario.py` exercises the production guest lifecycle and creates its own fresh collection. Start the fixture with `UPLOAD_CHUNK_MAX_BYTES=65536 FILE_MAX_BYTES=1048576`, then provide its printed `ADMIN_URL` and `GUEST_URL` to the scenario using the same Playwright environment. Optional `EVIDENCE_DIR` retains desktop/mobile receipt and owner-debt screenshots. It covers exact remaining allowance, lost/delayed creation, reload/reselection, same-name attempts, pending cancellation, finalization cutoff, late callbacks, closed-intake recovery, scope isolation and bounded watchdog/resume behavior. Watchdog clocks are accelerated only in a separate test browser context; local HTTP/NAS timing claims still require their own smoke and real-host gates.

## Storage spike checks

`npm run test:storage` exercises bounded child-process storage and a loopback-only tus 1.0.0 fixture. `npm run smoke:storage -- --nas-write` checks a 1 MiB scoped NAS write. Run `npm run smoke:storage -- --cleanup-negative` before `--nas-transfer`: it times out an attached Docker CLI against disposable local test storage and proves cleanup retains files until the exact writer container exits. `--nas-transfer` first compares active server-plus-storage-worker RSS for 16 MiB and 128 MiB transfers under the same 8 MiB chunk and single-transfer load; it samples `/proc` every 25 ms while PATCHes run and reports the upload client separately. It then runs the 128 MiB tus server restart/resume/hash case and removes the unique NAS fixture only after its container exits. `--hard-nfs` builds a dedicated internal Ganesha NFS server/client pair, proves normal I/O and unmount/remount, then uses an independent watchdog to restore a paused fixture server while measuring timed-out-but-still-blocked workers and HTTP liveness. It never pauses or mounts the shared NAS. These checks do not enable production uploads. The exact mount and failure evidence is in the [runtime contract](docs/runtime-contract.md#t03-storage-spike-status-2026-09-23).

## First deployment

Use [the first-deployment guide](docs/deployment.md) and `deploy.sh` on beng-mini-pc. Start with `--check`; `--apply --tailscale` activates the first installation and private HTTPS after you review the plan. Existing databases/containers require a separately reviewed upgrade procedure.
