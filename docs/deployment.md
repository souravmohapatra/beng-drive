# First deployment on beng-mini-pc

`deploy.sh` is a first-install helper. The owner runs it on the mini PC as `beng`, not as root. Creating this script does not activate the deployment. It does not install dependencies, modify Cloudflare, change Tailnet-wide policy, open intake, or publish application TCP ports.

## What it does

`--check` checks the host/login, local Docker/Compose, Tailscale status, expected NFS export and scoped folder ownership, and absence of an existing app/database. It prints a plan without changing files or routing. `--apply` repeats those checks, creates private local state and guest socket directories, writes a mode-0600 deployment environment file, builds the pinned image, and starts only the `beng-drive` Compose project. It waits for bounded readiness and checks missing owner identity is rejected. Failed readiness stops only this app and preserves state.

Add `--tailscale` to `--apply` to configure private HTTPS Serve on port 443 to the owner Unix socket. This refuses any existing Serve/Funnel configuration; it never resets or overwrites shared routing. It may request sudo authorization or a Tailscale HTTPS enablement step. If Serve fails after startup, the app stays private on its sockets; inspect the error and configure Serve separately after review.

The script intentionally refuses an existing database or beng-drive container. This prevents an unreviewed schema migration or overwriting an existing installation. It is not an upgrade/restore tool: take a consistent SQLite backup with coordinated NAS evidence and plan compatible rollback before updates. A first installation can create schema7 state; older code must not be used against it. Do not delete the database to bypass this check after an incomplete deployment.

## Transfer the reviewed source from the Mac

Use the current local files: the implementation has not yet been committed/pushed, so cloning the remote alone will not contain it. From the repository root on the Mac:

```sh
tar -czf /tmp/beng-drive-deploy.tgz deploy.sh Dockerfile compose.yaml package.json package-lock.json tsconfig.json vite.config.mjs index.html src docs README.md
scp /tmp/beng-drive-deploy.tgz beng-mini-pc:/home/beng/beng-drive-deploy.tgz
ssh beng-mini-pc
```

On the mini PC, choose a fresh source directory; stop if `/home/beng/beng-drive` already contains a deployment you need to preserve:

```sh
mkdir /home/beng/beng-drive
tar -xzf /home/beng/beng-drive-deploy.tgz -C /home/beng/beng-drive
cd /home/beng/beng-drive
OWNER_LOGIN='tubun09sourav@gmail.com' ./deploy.sh --check
```

Review the output. When you intend to activate the app and private dashboard:

```sh
OWNER_LOGIN='tubun09sourav@gmail.com' ./deploy.sh --apply --tailscale
```

The private deployment file is `/home/beng/.local/share/beng-drive/deploy.env`. SQLite and owner socket remain under that private state directory; file bytes live only under `/mnt/nas/workspace/beng-drive`. The guest connector uses its own subdirectory/socket. The source archive includes no `.env`, `.agent`, `.git`, local dependencies or database. Keep deployment state and archive/source permissions private.

## Tailscale: what is automatic and what you review

The script configures Serve using the installed CLI's Unix-socket target. Reference: [Tailscale Serve command](https://tailscale.com/docs/reference/tailscale-cli/serve).

Connect your laptop/phone to Tailscale and open the private URL printed by the script. Sign in to Tailscale as the confirmed owner. The app checks that exact identity on every private request; a local curl with an identity header tests only the application, not Serve's identity handling. Tagged/shared-node access can differ from an ordinary logged-in owner device and needs separate review.

In the Tailscale admin console, inspect the effective access policy for the mini PC's TCP443. The intended allowance is the owner login to this node/port. Additive grants do not narrow an existing broad allowance: examine existing rules before changing them, and preserve SSH and unrelated application access. The script deliberately does not replace the policy using an account-wide API credential. If HTTPS certificates are disabled, follow the CLI's enablement link, enable HTTPS/MagicDNS as required and retry the scoped Serve command after checking status.

You stated you are the only Tailnet user and do not want a second-user test. That test is deferred; do not call unauthorized-Tailnet-user denial verified. Retain local missing/wrong identity regressions and confirm Funnel is off. If you add another Tailnet user or share/tag this node later, review policy and perform a real denial test.

## Cloudflare: your step after deployment

For `drive.thebeng.dev`, route to this exact HTTP-over-Unix-socket origin in the existing mini-PC connector:

```yaml
- hostname: drive.thebeng.dev
  service: unix:/home/beng/.local/share/beng-drive/guest/guest.sock
```

This is the guest socket, not `admin.sock`. Preserve the existing SSH route and final 404 catchall. The current host connector runs as root and can traverse the private socket directories; another container/non-root connector needs an explicit permission/mount review. Do not expose the SQLite directory to a connector container or chmod the sockets world-writable.

Use the appropriate tunnel DNS route for the hostname, validate the connector configuration before reload, and retain a restricted backup and independent SSH control path. Do not put this socket pathname in a public IP/port field: a dashboard-managed connector must support the equivalent Unix origin, or use the locally managed ingress file. Keep caching disabled for private/session/upload responses and verify the connector supplies the original `CF-Connecting-IP` (without header-removal/rewriting transforms). Missing or malformed source identity fails closed while intake is open.

Keep intake closed during setup; use temporary Cloudflare Access protection if doing public setup/testing before final acceptance. After routing, the public root should show the quiet page. Public `/api/admin/session` must not expose administration. Open a short window from your private dashboard, create a disposable collection, and verify unlock/upload/receipt plus NAS hash. These are deployment acceptance checks, not claims made by the script.

## Stop and diagnostics

```sh
docker compose --env-file /home/beng/.local/share/beng-drive/deploy.env logs --tail=100 app
docker compose --env-file /home/beng/.local/share/beng-drive/deploy.env stop app
tailscale serve status
tailscale funnel status
```

Run Compose commands from the deployed source directory. Logs must not be shared with credentials or private metadata. If this is the only Serve route created for beng-drive, disable just its HTTPS route with `sudo tailscale serve --https=443 off`; first confirm it has not been repurposed. Never use global Serve reset or Docker cleanup. Stopping the app preserves SQLite and NAS files.

Remaining acceptance: actual owner HTTPS identity, effective policy, public connector/header behavior, large/10GB and concurrent NAS uploads, restore/reboot/mount ordering and physical-device/browser checks. The second-user denial test is an explicitly deferred gap.
