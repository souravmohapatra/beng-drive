import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('deployment preflight is read-only and rejects unsafe host, mount, existing app and Serve config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bd-deploy-check-'));
  const log = join(dir, 'commands');
  const executable = (name, body) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  executable('flock', 'exit 0');
  executable('uname', 'echo Linux');
  executable('hostname', 'echo "${TEST_HOST:-beng-mini-pc}"');
  executable('id', 'if [ "$1" = -un ]; then echo beng; else echo 1000; fi');
  executable('docker', 'echo "$*" >> "$TEST_LOG"\ncase "$*" in "context show") echo default;; "ps -aq --filter label=com.docker.compose.project=beng-drive") echo "${TEST_CONTAINER:-}";; esac');
  executable('findmnt', 'echo "${TEST_MOUNT:-nfs 192.168.68.67:/volume3/workspace /mnt/nas/workspace}"');
  executable('tailscale', 'case "$1" in status) echo \'{"BackendState":"Running","Self":{"DNSName":"beng-mini-pc.example.ts.net."}}\';; serve|funnel) echo "${TEST_SERVE}";; esac');
  // Filesystem provisioning is not executed; emulate its read-only precondition check.
  executable('python3', 'if [ "$2" = /home/beng/.local/share/beng-drive ]; then cat >/dev/null; exit "${TEST_STATE_STATUS:-0}"; else exec /usr/bin/python3 "$@"; fi');
  const run = (extra = {}, args = ['--check']) => spawnSync('bash', [resolve('deploy.sh'), ...args], {
    encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, OWNER_LOGIN: 'owner@example.invalid',
      DOCKER_HOST: '', DOCKER_CONTEXT: '', TEST_LOG: log, ...extra },
  });
  try {
    let result = run(); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /No files, containers or routing changed/);
    for (const env of [{ TEST_HOST: 'another-host' }, { TEST_MOUNT: 'ext4 /dev/sda /' },
      { TEST_CONTAINER: 'existing-container' }, { TEST_STATE_STATUS: '1' }, { OWNER_LOGIN: 'bad value' }, { DOCKER_HOST: 'tcp://remote:2375' }]) {
      result = run(env); assert.notEqual(result.status, 0, JSON.stringify(env));
    }
    result = run({ TEST_SERVE: '{"TCP":{"443":{}}}' }, ['--apply', '--tailscale']);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /Existing Serve/);
    assert.doesNotMatch(readFileSync(log, 'utf8'), /build|up -d|stop app/);
    result = run({}, ['--unknown']); assert.equal(result.status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
