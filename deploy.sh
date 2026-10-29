#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
usage() {
  cat <<'EOF'
Usage: OWNER_LOGIN=your-tailscale-login ./deploy.sh --check
       OWNER_LOGIN=your-tailscale-login ./deploy.sh --apply [--tailscale]

Run on beng-mini-pc as beng (not sudo). --check is read-only.
--apply builds and starts the first installation; --tailscale also enables
private HTTPS Serve. Cloudflare routing and Tailnet policy remain manual.
Existing databases require a separate backed-up upgrade procedure.
EOF
}
fail() { echo "Deployment stopped: $*" >&2; exit 1; }
mode=${1:---check}
case "$mode" in --help|-h) usage; exit 0;; --check|--apply) ;; *) usage >&2; exit 2;; esac
serve=false
if [[ ${2:-} == --tailscale && $mode == --apply ]]; then serve=true
elif [[ $# -gt 1 ]]; then usage >&2; exit 2; fi
[[ $# -le 2 ]] || { usage >&2; exit 2; }
[[ $(uname -s) == Linux && $(hostname -s) == beng-mini-pc ]] || fail 'run this on beng-mini-pc.'
[[ $(id -un) == beng && $(id -u) == 1000 ]] || fail 'run as beng, UID 1000, without sudo.'
for command in docker tailscale python3 curl findmnt flock; do
  command -v "$command" >/dev/null || fail "missing prerequisite: $command"
done
[[ -n ${OWNER_LOGIN:-} ]] || fail 'set OWNER_LOGIN to your exact Tailscale login.'
python3 - "$OWNER_LOGIN" <<'PY'
import re,sys
assert re.fullmatch(r'[A-Za-z0-9_.+@-]+',sys.argv[1]), 'Invalid OWNER_LOGIN'
PY
[[ -z ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} ]] || fail 'unset DOCKER_HOST/DOCKER_CONTEXT; deployment must use local Docker.'
[[ $(docker context show) == default ]] || fail 'select the local default Docker context.'
docker info >/dev/null
docker compose version >/dev/null
state=/home/beng/.local/share/beng-drive
nas=/mnt/nas/workspace/beng-drive
# Verify the mounted export, not merely an existing directory on local disk.
mount_info=$(findmnt -T "$nas" -n -o FSTYPE,SOURCE,TARGET)
[[ $mount_info == 'nfs    192.168.68.67:/volume3/workspace /mnt/nas/workspace' ||
   $(echo "$mount_info" | xargs) == 'nfs 192.168.68.67:/volume3/workspace /mnt/nas/workspace' ]] || fail "unexpected NAS mount: $mount_info"
python3 - "$state" "$nas" <<'PY'
import os,stat,sys
from pathlib import Path
state,nas=map(Path,sys.argv[1:])
for p in (state,nas):
    assert str(p.resolve())==str(p), f'Symlinked path: {p}'
    if p.exists():
        s=p.lstat()
        assert stat.S_ISDIR(s.st_mode) and s.st_uid==1000 and stat.S_IMODE(s.st_mode)==0o700, f'Expected app-owned 0700 directory: {p}'
assert nas.is_dir(), 'NAS application directory missing; provision it explicitly'
assert not (state/'app.sqlite').exists(), 'Existing database: stop and plan a consistent SQLite/NAS backup and schema-compatible upgrade'
for name in ('guest','deploy.env','.deploy.lock'):
    p=state/name
    assert not p.is_symlink(), f'Symlinked state entry: {p}'
PY
admin_host=$(tailscale status --json | python3 -c 'import json,re,sys; s=json.load(sys.stdin); assert s.get("BackendState")=="Running", "Tailscale is not running"; h=s["Self"]["DNSName"].rstrip("."); assert re.fullmatch(r"[a-z0-9.-]+\.ts\.net",h), "Unexpected Tailscale DNS name"; print(h)')
if $serve; then
  for kind in serve funnel; do
    tailscale "$kind" status --json | python3 -c 'import json,sys; assert not json.load(sys.stdin), "Existing Serve/Funnel config: review it manually; script will not replace it"'
  done
fi
[[ -f compose.yaml && -f Dockerfile && -f package-lock.json ]] || fail 'application source package is incomplete.'
# Ignore ambient Compose interpolation variables; use only the explicit deployment file.
compose() { env -i PATH="$PATH" HOME="$HOME" docker compose --project-name beng-drive --env-file "$state/deploy.env" -f "$PWD/compose.yaml" "$@"; }
[[ -z $(docker ps -aq --filter label=com.docker.compose.project=beng-drive) ]] || fail 'existing beng-drive containers require reviewed upgrade steps.'
echo "First-install plan: local state $state; NAS payloads $nas."
echo "Private owner URL: https://$admin_host; public hostname: drive.thebeng.dev."
echo "No app TCP ports are published. Intake starts closed. Tailscale setup requested: $serve."
if [[ $mode == --check ]]; then
  echo 'Preflight passed. No files, containers or routing changed.'
  exit 0
fi
mkdir -p "$state"
[[ $(stat -c '%a' "$state") == 700 ]] || fail 'state permissions changed.'
exec 9>"$state/.deploy.lock"
flock -n 9 || fail 'another deployment is running.'
[[ ! -e $state/app.sqlite ]] || fail 'database appeared during deployment; inspect before continuing.'
mkdir -p "$state/guest"
chmod 700 "$state/guest"
cat > "$state/deploy.env" <<EOF
PUBLIC_ORIGIN=https://drive.thebeng.dev
ADMIN_ORIGIN=https://$admin_host
ADMIN_OWNER_LOGIN=$OWNER_LOGIN
STATE_BIND_SOURCE=$state
NAS_BIND_SOURCE=$nas
NODE_ENV=production
APP_MODE=production
EOF
chmod 600 "$state/deploy.env"
compose config --quiet
compose build app
compose up -d --no-build app
healthy=false
for ((i=0; i<60; i++)); do
  if curl --silent --fail --max-time 2 --unix-socket "$state/admin.sock" \
      -H "Tailscale-User-Login: $OWNER_LOGIN" http://localhost/health/ready >/dev/null; then
    healthy=true; break
  fi
  sleep 1
done
if ! $healthy; then
  compose stop app
  fail 'readiness failed; app stopped, state preserved. Inspect docker compose logs with the deployment env file.'
fi
# These local requests verify application checks, not real Serve identity stripping.
code=$(curl --silent --max-time 5 --output /dev/null --write-out '%{http_code}' --unix-socket "$state/admin.sock" http://localhost/api/admin/session)
[[ $code == 403 ]] || { compose stop app; fail 'owner identity rejection failed.'; }
if $serve; then
  echo 'Configuring private Tailscale HTTPS; sudo may request your password.'
  sudo tailscale serve --bg --https=443 "unix:$state/admin.sock"
fi
cat <<EOF
Application ready; intake remains closed. State and configuration: $state
Owner dashboard: https://$admin_host (requires Tailscale Serve).
Cloudflare origin: unix:$state/guest/guest.sock
Next: follow docs/deployment.md for owner-policy review, Cloudflare and real HTTPS checks.
Stop only this app: docker compose --env-file $state/deploy.env -f $PWD/compose.yaml stop app
EOF
