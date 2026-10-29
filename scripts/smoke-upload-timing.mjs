
// Bounded real-time transport smoke for ticket 03.
//
// Runs the real product HTTP surface (fixture storage, loopback) with the
// default 120 s upload request budget and two simultaneous authenticated tus
// PATCH streams. Each carries 512 KiB at 15,625 payload bytes/s, sharing a
// 250 kbit/s payload budget with headroom below the approved 256 kbit/s uplink.
// Requests last ~34 s, beyond both the old 15 s deadline and its observed
// ~30 s coarse enforcement. This exercises real HTTP overhead and settlement,
// not an arithmetic claim about public-path performance. Local HTTP only; it does not
// close the public Cloudflare/slow-network acceptance.
//
// Usage: node scripts/smoke-upload-timing.mjs

import { request } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, chmodSync, mkdirSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFrom } from '../src/server/config.mjs';
import { openDatabase } from '../src/server/db.mjs';
import { startServers } from '../src/server/http.mjs';
import { StoragePool } from '../src/server/storage/pool.mjs';

const publicOrigin = 'https://drive.example.invalid';
const adminOrigin = 'https://admin.example.invalid';
const owner = 'owner@example.invalid';
const SIZE = 512 * 1024;
const STEP = 8000;
const INTERVAL_MS = 512;
const FILES = 2;

function send(target, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const remote = target.startsWith('/') ? { socketPath: target } : { hostname: '127.0.0.1', port: new URL(target).port };
    const req = request({ ...remote, path, method, headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const raw = Buffer.concat(chunks).toString(); let payload = raw; try { payload = raw ? JSON.parse(raw) : null; } catch { /* opaque */ } resolve({ status: res.statusCode, headers: res.headers, body: payload }); });
    });
    req.on('error', reject); req.end(body);
  });
}

function pacedPatch(target, path, headers, payload) {
  return new Promise((resolve, reject) => {
    const remote = new URL(target);
    const started = Date.now();
    const req = request({ hostname: remote.hostname, port: remote.port, path, method: 'PATCH', headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, elapsed: Date.now() - started }));
    });
    req.on('error', reject);
    let at = 0;
    const tick = () => {
      if (at >= payload.length) { req.end(); return; }
      req.write(payload.subarray(at, at + STEP));
      at += STEP;
      setTimeout(tick, INTERVAL_MS);
    };
    tick();
  });
}

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bd-upload-timing-'))); chmodSync(dir, 0o700);
mkdirSync(join(dir, 'nas'), { mode: 0o700 });
const config = configFrom({ APP_MODE: 'fixture', ADMIN_OWNER_LOGIN: owner, ADMIN_SOCKET_PATH: join(dir, 'admin.sock'),
  DB_PATH: join(dir, 'app.sqlite'), PUBLIC_ORIGIN: publicOrigin, ADMIN_ORIGIN: adminOrigin, FREE_SPACE_FLOOR_BYTES: '1' });
const db = openDatabase(config.dbPath);
db.exec("UPDATE intake_window SET closes_at='9999-12-31T23:59:59.999Z' WHERE id=1");
const storage = new StoragePool({ root: join(dir, 'nas'), fixture: true, expectedSource: '' });
const servers = await startServers(config, [0, 0], storage, db);
const guest = `http://127.0.0.1:${servers[0].address().port}`;
let failed = false;
try {
  const identity = { 'Tailscale-User-Login': owner };
  const adminSession = await send(config.adminSocketPath, '/api/admin/session', { headers: identity });
  const created = await send(config.adminSocketPath, '/api/admin/collections', { method: 'POST',
    headers: { ...identity, Cookie: adminSession.headers['set-cookie'][0].split(';')[0], Origin: adminOrigin,
      'X-CSRF-Token': adminSession.body.csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Timing smoke', allowance: 8 * 1024 * 1024 }) });
  if (created.status !== 201) throw new Error(`collection create failed: ${created.status}`);
  const unlocked = await send(guest, `/api/c/${created.body.token}/unlock`, { method: 'POST',
    headers: { Origin: publicOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: created.body.key, displayName: 'Smoke' }) });
  if (unlocked.status !== 200) throw new Error(`unlock failed: ${unlocked.status}`);
  const auth = { Cookie: unlocked.headers['set-cookie'][0].split(';')[0], Origin: publicOrigin,
    'X-CSRF-Token': unlocked.body.csrfToken, 'Tus-Resumable': '1.0.0' };
  const streams = [];
  for (let index = 0; index < FILES; index++) {
    const payload = Buffer.alloc(SIZE, 0x40 + index);
    const made = await send(guest, `/uploads/${created.body.token}`, { method: 'POST',
      headers: { ...auth, 'Upload-Length': String(SIZE), 'Upload-Metadata': `filename ${Buffer.from(`timing-${index}.bin`).toString('base64')}` } });
    if (made.status !== 201) throw new Error(`create ${index} failed: ${made.status}`);
    streams.push({ payload, path: made.headers.location, id: made.headers.location.split('/').at(-1) });
  }
  const results = await Promise.all(streams.map(stream => pacedPatch(guest, stream.path,
    { ...auth, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' }, stream.payload)));
  results.forEach((result, index) => {
    if (result.status !== 204 || result.headers['upload-offset'] !== String(SIZE)) {
      failed = true; console.error(`stream ${index} failed: ${result.status} offset=${result.headers['upload-offset']}`);
    }
  });
  const elapsed = Math.max(...results.map(result => result.elapsed));
  if (elapsed <= 30000) { failed = true; console.error(`streams finished in ${elapsed}ms, below the old observed 30s bound`); }
  const hashes = [];
  for (const stream of streams) {
    let status;
    for (let i = 0; i < 300; i++) {
      const receipt = await send(guest, `/api/c/${created.body.token}/uploads/${stream.id}`, { headers: auth });
      status = receipt.body?.status;
      if (status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (status !== 'completed') { failed = true; console.error(`stream ${stream.id} not completed: ${status}`); continue; }
    const locator = db.prepare('SELECT storage_locator FROM uploads WHERE id=?').get(stream.id).storage_locator;
    const actual = createHash('sha256').update(readFileSync(join(dir, 'nas', locator))).digest('hex');
    const expected = createHash('sha256').update(stream.payload).digest('hex');
    if (actual !== expected) { failed = true; console.error(`stream ${stream.id} hash mismatch`); }
    hashes.push(actual === expected);
  }
  console.log(JSON.stringify({ event: 'smoke-upload-timing', files: FILES, size: SIZE, intervalMs: INTERVAL_MS,
    elapsedMs: elapsed, sharedPayloadBudgetBitsPerSecond: FILES * STEP * 1000 / INTERVAL_MS * 8,
    completed: hashes.length === FILES, hashesMatch: hashes.every(Boolean) }));
} catch (error) {
  failed = true; console.error(error);
} finally {
  await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); })));
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
