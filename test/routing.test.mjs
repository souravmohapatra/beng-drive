import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { request } from 'node:http';
import { mkdtempSync, chmodSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFrom } from '../src/server/config.mjs';
import { openDatabase } from '../src/server/db.mjs';
import { startServers } from '../src/server/http.mjs';

const owner = 'owner@example.invalid';
function socketGet(socketPath, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, headers }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('production admin and guest listeners are socket-only and cannot select each other router', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bd-routing-'));
  chmodSync(dir, 0o700);
  const socketPath = join(dir, 'admin.sock');
  const guestDir = mkdtempSync(join(dir, 'guest-'));
  const guestSocket = join(guestDir, 'guest.sock');
  const env = {
    NODE_ENV: 'production', APP_MODE: 'production', ADMIN_OWNER_LOGIN: owner,
    ADMIN_SOCKET_PATH: socketPath, GUEST_SOCKET_PATH: guestSocket, DB_PATH: join(dir, 'app.sqlite'),
    PUBLIC_ORIGIN: 'https://drive.example.invalid', ADMIN_ORIGIN: 'https://admin.example.invalid',
  };
  assert.throws(() => configFrom({ ...env, ADMIN_SOCKET_PATH: '' }), /ADMIN_SOCKET_PATH/);
  assert.throws(() => configFrom({ ...env, TRUSTED_ADMIN_PROXY_IP: '127.0.0.1' }), /ADMIN_SOCKET_PATH/);
  assert.throws(() => configFrom({ ...env, ADMIN_SOCKET_PATH: '/tmp/other.sock' }), /ADMIN_SOCKET_PATH/);
  assert.throws(() => configFrom({ ...env, GUEST_SOCKET_PATH: '' }), /GUEST_SOCKET_PATH/);
  assert.throws(() => configFrom({ ...env, GUEST_SOCKET_PATH: join(dir, 'guest.sock') }), /GUEST_SOCKET_PATH/);
  assert.throws(() => configFrom({ ...env, GUEST_SOCKET_PATH: socketPath }), /GUEST_SOCKET_PATH/);
  assert.throws(() => configFrom({ ...env, GUEST_SOCKET_PATH: '/data/guest.sock' }), /GUEST_SOCKET_PATH/);
  const config = configFrom(env);
  const db = openDatabase(join(dir, 'app.sqlite'));
  db.exec("UPDATE intake_window SET closes_at='9999-12-31T23:59:59.999Z' WHERE id=1");
  const servers = await startServers(config, [0, 0], undefined, db);
  try {
    const forged = { Host: 'admin.example.invalid', 'Tailscale-User-Login': owner, 'X-Forwarded-For': '127.0.0.1' };
    assert.equal((await socketGet(guestSocket, '/api/admin/session', forged)).status, 404);
    assert.equal((await socketGet(guestSocket, '/admin', forged)).status, 404);
    assert.equal((await socketGet(guestSocket, '/', forged)).status, 200);
    assert.equal((await socketGet(guestSocket, '/health/live')).status, 200);
    assert.equal(typeof servers[0].address(), 'string');
    assert.equal(servers[0].address(), guestSocket);
    assert.equal(typeof servers[1].address(), 'string');
    assert.equal(lstatSync(socketPath).mode & 0o777, 0o600);
    assert.equal(lstatSync(guestSocket).mode & 0o777, 0o600);
    assert.equal(lstatSync(guestDir).mode & 0o777, 0o700);
    // Neither listener accepts production TCP: the guest socket directory is the only connector-reachable path.
    for (const port of [config.guestPort, config.adminPort]) {
      const connect = createConnection({ port, host: '127.0.0.1' });
      assert.equal(await new Promise(resolve => { connect.once('error', () => resolve('refused')); connect.once('connect', () => resolve('open')); }), 'refused');
    }
    assert.equal((await socketGet(socketPath, '/api/admin/session')).status, 403);
    assert.equal((await socketGet(socketPath, '/health/live')).status, 403);
    assert.equal((await socketGet(socketPath, '/api/admin/session', { 'Tailscale-User-Login': 'wrong@example.invalid' })).status, 403);
    const ok = await socketGet(socketPath, '/api/admin/session', { 'Tailscale-User-Login': owner });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['cache-control'], 'no-store');
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
