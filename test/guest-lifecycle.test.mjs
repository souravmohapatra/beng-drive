
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, chmodSync, rmSync, realpathSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { configFrom } from '../src/server/config.mjs';
import { openDatabase } from '../src/server/db.mjs';
import { startServers } from '../src/server/http.mjs';
import { StoragePool } from '../src/server/storage/pool.mjs';

const publicOrigin = 'https://drive.example.invalid';
const adminOrigin = 'https://admin.example.invalid';
const owner = 'owner@example.invalid';

function send(target, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const remote = target.startsWith('/') ? { socketPath: target } : { hostname: '127.0.0.1', port: new URL(target).port };
    const clean = Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined));
    const req = request({ ...remote, path, method, headers: clean }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => {
        const raw = Buffer.concat(chunks).toString(); let payload = raw;
        try { payload = raw ? JSON.parse(raw) : null; } catch { /* HEAD has no body. */ }
        resolve({ status: res.statusCode, headers: res.headers, body: payload });
      });
    });
    req.on('error', reject); req.end(body);
  });
}

const meta = name => `filename ${Buffer.from(name).toString('base64')}`;

async function setup(extra = {}, serverOptions = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bd-guest-lifecycle-'))); chmodSync(dir, 0o700);
  const root = join(dir, 'nas'); mkdirSync(root, { mode: 0o700 });
  const env = { APP_MODE: 'fixture', ADMIN_OWNER_LOGIN: owner, ADMIN_SOCKET_PATH: join(dir, 'admin.sock'),
    DB_PATH: join(dir, 'app.sqlite'), PUBLIC_ORIGIN: publicOrigin, ADMIN_ORIGIN: adminOrigin,
    FREE_SPACE_FLOOR_BYTES: '1', ...extra };
  const config = configFrom(env), storage = new StoragePool({ root, fixture: true, expectedSource: '' });
  const db = openDatabase(config.dbPath);
  db.exec("UPDATE intake_window SET closes_at='9999-12-31T23:59:59.999Z' WHERE id=1");
  const servers = await startServers(config, [0, 0], storage, db, serverOptions);
  const guest = () => `http://127.0.0.1:${servers[0].address().port}`;
  const identity = { 'Tailscale-User-Login': owner };
  const adminSession = await send(config.adminSocketPath, '/api/admin/session', { headers: identity });
  const admin = { ...identity, Cookie: adminSession.headers['set-cookie'][0].split(';')[0], Origin: adminOrigin,
    'X-CSRF-Token': adminSession.body.csrfToken, 'Content-Type': 'application/json' };
  const create = async (title, allowance) => {
    const r = await send(config.adminSocketPath, '/api/admin/collections', { method: 'POST', headers: admin,
      body: JSON.stringify({ title, allowance }) }); assert.equal(r.status, 201); return r.body;
  };
  const unlock = async (c, name) => {
    const r = await send(guest(), `/api/c/${c.token}/unlock`, { method: 'POST', headers: { Origin: publicOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: c.key, displayName: name }) }); assert.equal(r.status, 200);
    return { headers: { Cookie: r.headers['set-cookie'][0].split(';')[0], Origin: publicOrigin,
      'X-CSRF-Token': r.body.csrfToken, 'Tus-Resumable': '1.0.0' }, session: r.body };
  };
  const close = async () => {
    await Promise.all(servers.map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); })));
    db.close(); rmSync(dir, { recursive: true, force: true });
  };
  return { dir, root, config, db, storage, guest, admin, create, unlock, close };
}

test('matching attempt replay returns the existing upload before fresh admission', async () => {
  const x = await setup();
  try {
    const c = await x.create('Attempts', 1024), a = await x.unlock(c, 'A');
    const path = `/uploads/${c.token}`;
    const attempt = 'a'.repeat(32);
    const post = (headers, length = '5', name = 'same.txt') => send(x.guest(), path, { method: 'POST',
      headers: { ...a.headers, 'Upload-Length': length, 'Upload-Metadata': meta(name), 'X-Attempt-Id': attempt, ...headers } });
    const first = await post({});
    assert.equal(first.status, 201);
    assert.match(first.headers.location, new RegExp(`^/uploads/${c.token}/[0-9a-f]{32}$`));
    const replay = await post({});
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.location, first.headers.location);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads WHERE collection_id=?').get(c.id).n, 1);
    const changed = await post({}, '6');
    assert.equal(changed.status, 409);
    assert.equal(changed.body.error.code, 'ATTEMPT_CONFLICT');
    // A different filename with the same attempt identity is also a conflict.
    assert.equal((await post({}, '5', 'other.txt')).status, 409);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads WHERE collection_id=?').get(c.id).n, 1);
    // MIME is advisory metadata, not part of the approved immutable
    // declaration: replays with or without it match the same attempt.
    const withMime = type => send(x.guest(), path, { method: 'POST', headers: { ...a.headers, 'Upload-Length': '5',
      'Upload-Metadata': `${meta('same.txt')},filetype ${Buffer.from(type).toString('base64')}`, 'X-Attempt-Id': attempt } });
    const mimeReplay = await withMime('text/plain');
    assert.equal(mimeReplay.status, 201);
    assert.equal(mimeReplay.headers.location, first.headers.location);
    const noMimeReplay = await send(x.guest(), path, { method: 'POST', headers: { ...a.headers, 'Upload-Length': '5',
      'Upload-Metadata': meta('same.txt'), 'X-Attempt-Id': attempt } });
    assert.equal(noMimeReplay.status, 201);
    assert.equal(noMimeReplay.headers.location, first.headers.location);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads WHERE collection_id=?').get(c.id).n, 1);
    const id = first.headers.location.split('/').at(-1);
    assert.equal((await send(x.guest(), first.headers.location, { method: 'PATCH',
      headers: { ...a.headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' }, body: Buffer.from('hello') })).status, 204);
    for (let i = 0; i < 150; i++) {
      if (x.db.prepare('SELECT status FROM uploads WHERE id=?').get(id).status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(x.db.prepare('SELECT status FROM uploads WHERE id=?').get(id).status, 'completed');
    // Delayed creation replay cannot reserve again for a completed record.
    const afterCompletion = await post({});
    assert.equal(afterCompletion.status, 201);
    assert.equal(afterCompletion.headers.location, first.headers.location);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads WHERE collection_id=?').get(c.id).n, 1);
    // Arbitrary invalid attempt identities are rejected.
    assert.equal((await post({ 'X-Attempt-Id': 'short' })).status, 400);
  } finally { await x.close(); }
});

test('cancelled attempt replay does not reserve again and a new attempt is distinct', async () => {
  const x = await setup();
  try {
    const c = await x.create('Cancel replay', 1024), a = await x.unlock(c, 'A');
    const path = `/uploads/${c.token}`;
    const attempt = 'b'.repeat(32);
    const post = id => send(x.guest(), path, { method: 'POST', headers: { ...a.headers, 'Upload-Length': '5',
      'Upload-Metadata': meta('cancel.txt'), 'X-Attempt-Id': id } });
    const made = await post(attempt);
    assert.equal(made.status, 201);
    assert.equal((await send(x.guest(), made.headers.location, { method: 'DELETE', headers: a.headers })).status, 204);
    assert.equal(x.db.prepare('SELECT status FROM uploads WHERE id=?').get(made.headers.location.split('/').at(-1)).status, 'cancelled');
    const replay = await post(attempt);
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.location, made.headers.location);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads WHERE collection_id=?').get(c.id).n, 1);
    const distinct = await post('c'.repeat(32));
    assert.equal(distinct.status, 201);
    assert.notEqual(distinct.headers.location, made.headers.location);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads WHERE collection_id=?').get(c.id).n, 2);
  } finally { await x.close(); }
});

test('configuration rejects more than two simultaneous transfers per session', () => {
  const base = { APP_MODE: 'fixture', ADMIN_OWNER_LOGIN: owner, DB_PATH: '/tmp/bd-config.sqlite',
    PUBLIC_ORIGIN: publicOrigin, ADMIN_ORIGIN: adminOrigin };
  assert.equal(configFrom({ ...base, SESSION_ACTIVE_TRANSFERS: '2' }).limits.SESSION_ACTIVE_TRANSFERS, 2);
  assert.throws(() => configFrom({ ...base, SESSION_ACTIVE_TRANSFERS: '3' }), /limits/);
  assert.throws(() => configFrom({ ...base, FILE_MAX_BYTES: '10000000001' }), /limits/);
});

test('authenticated limits are exposed and enforce the file and chunk ceiling end to end', async () => {
  const x = await setup({ UPLOAD_CHUNK_MAX_BYTES: '1048576', FILE_MAX_BYTES: '2097152', DEFAULT_ALLOWANCE_BYTES: '2097152' });
  try {
    const c = await x.create('Ceilings', 2097152), a = await x.unlock(c, 'A');
    assert.deepEqual(a.session.limits, { fileMaxBytes: 2097152, chunkMaxBytes: 1048576,
      sessionActiveTransfers: 2, uploadRequestBudgetSeconds: 120 });
    const session = await send(x.guest(), `/api/c/${c.token}/session`, { headers: a.headers });
    assert.deepEqual(session.body.limits, a.session.limits);
    assert.equal(typeof session.body.sessionScope, 'string');
    assert.match(session.body.sessionScope, /^[0-9a-f]{32}$/);
    assert.equal(session.body.sessionScope, a.session.sessionScope);
    const path = `/uploads/${c.token}`;
    const make = length => send(x.guest(), path, { method: 'POST', headers: { ...a.headers, 'Upload-Length': String(length),
      'Upload-Metadata': meta('ceiling.bin') } });
    assert.equal((await make(2097153)).status, 413);
    const made = await make(2097152);
    assert.equal(made.status, 201);
    const patch = (offset, body) => send(x.guest(), made.headers.location, { method: 'PATCH',
      headers: { ...a.headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) }, body });
    assert.equal((await patch(0, Buffer.alloc(1048577, 0x61))).status, 413);
    const firstHalf = Buffer.alloc(1048576, 0x61), secondHalf = Buffer.alloc(1048576, 0x62);
    assert.equal((await patch(0, firstHalf)).headers['upload-offset'], '1048576');
    assert.equal((await patch(1048576, secondHalf)).headers['upload-offset'], '2097152');
    const id = made.headers.location.split('/').at(-1);
    let receipt;
    for (let i = 0; i < 150; i++) {
      receipt = await send(x.guest(), `/api/c/${c.token}/uploads/${id}`, { headers: a.headers });
      if (receipt.body?.status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(receipt.body.status, 'completed');
    const locator = x.db.prepare('SELECT storage_locator FROM uploads WHERE id=?').get(id).storage_locator;
    const stored = createHash('sha256').update(readFileSync(join(x.root, locator))).digest('hex');
    const expected = createHash('sha256').update(firstHalf).update(secondHalf).digest('hex');
    assert.equal(stored, expected);
  } finally { await x.close(); }
});

test('a slowly transmitted authenticated PATCH commits its exact offset', async () => {
  const x = await setup();
  try {
    const c = await x.create('Slow patch', 1024), a = await x.unlock(c, 'A');
    const made = await send(x.guest(), `/uploads/${c.token}`, { method: 'POST', headers: { ...a.headers,
      'Upload-Length': '64', 'Upload-Metadata': meta('slow.bin') } });
    assert.equal(made.status, 201);
    const remote = new URL(x.guest());
    const payload = Buffer.alloc(64, 0x7a);
    const result = await new Promise((resolve, reject) => {
      const req = request({ hostname: remote.hostname, port: remote.port, path: made.headers.location, method: 'PATCH',
        headers: { ...a.headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' } }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
      });
      req.on('error', reject);
      let at = 0;
      const write = () => {
        if (at >= payload.length) { req.end(); return; }
        const end = Math.min(at + 8, payload.length);
        req.write(payload.subarray(at, end)); at = end;
        setTimeout(write, 100);
      };
      write();
    });
    assert.equal(result.status, 204);
    assert.equal(result.headers['upload-offset'], '64');
  } finally { await x.close(); }
});

test('replay recovers a lost-response creation after the sidecar is durable', async () => {
  const x = await setup();
  try {
    const c = await x.create('Lost response', 64), a = await x.unlock(c, 'A');
    const actual = x.storage.submit.bind(x.storage);
    let injected = false;
    x.storage.submit = (op, args, stream, deadline) => {
      if (op === 'create' && !injected) {
        injected = true;
        const durable = actual(op, args, stream, deadline);
        const task = durable.then(() => { throw Object.assign(new Error('lost response'), { code: 'STORAGE_TIMEOUT' }); });
        task.settled = durable; return task;
      }
      return actual(op, args, stream, deadline);
    };
    const path = `/uploads/${c.token}`;
    const attempt = 'd'.repeat(32);
    const post = () => send(x.guest(), path, { method: 'POST', headers: { ...a.headers, 'Upload-Length': '8',
      'Upload-Metadata': meta('recover.bin'), 'X-Attempt-Id': attempt } });
    const lost = await post();
    assert.equal(lost.status, 503);
    assert.equal(lost.headers.location, undefined);
    const row = x.db.prepare('SELECT id,status FROM uploads WHERE collection_id=?').get(c.id);
    assert.equal(row.status, 'creating');
    const replay = await post();
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.location, `${path}/${row.id}`);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads').get().n, 1);
    // The exact-id cancellation eventually wins once the failed request's
    // settlement releases its claim; it removes only this upload's artifacts.
    let removed = { status: 0 };
    for (let i = 0; i < 150; i++) {
      removed = await send(x.guest(), replay.headers.location, { method: 'DELETE', headers: a.headers });
      if (removed.status === 204) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(removed.status, 204);
    assert.equal(x.db.prepare('SELECT status FROM uploads WHERE id=?').get(row.id).status, 'cancelled');
  } finally { await x.close(); }
});

test('a reservation-only creation stays reachable through replay and cancels cleanly', async () => {
  const x = await setup();
  try {
    const c = await x.create('Reservation only', 64), a = await x.unlock(c, 'A');
    const actual = x.storage.submit.bind(x.storage);
    let injected = false;
    x.storage.submit = (op, args, stream, deadline) => {
      if (op === 'create' && !injected) { injected = true;
        const task = Promise.reject(Object.assign(new Error('fixture'), { code: 'EACCES' })); task.settled = task; return task; }
      return actual(op, args, stream, deadline);
    };
    const path = `/uploads/${c.token}`;
    const attempt = 'e'.repeat(32);
    const post = () => send(x.guest(), path, { method: 'POST', headers: { ...a.headers, 'Upload-Length': '8',
      'Upload-Metadata': meta('only.bin'), 'X-Attempt-Id': attempt } });
    const failed = await post();
    assert.equal(failed.status, 503);
    const row = x.db.prepare('SELECT id,status FROM uploads WHERE collection_id=?').get(c.id);
    assert.equal(row.status, 'creating');
    const replay = await post();
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.location, `${path}/${row.id}`);
    assert.equal(x.db.prepare('SELECT count(*) n FROM uploads').get().n, 1);
    let removed = { status: 0 };
    for (let i = 0; i < 150; i++) {
      removed = await send(x.guest(), replay.headers.location, { method: 'DELETE', headers: a.headers });
      if (removed.status === 204) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(removed.status, 204);
    assert.equal(x.db.prepare('SELECT status FROM uploads WHERE id=?').get(row.id).status, 'cancelled');
  } finally { await x.close(); }
});



test('fixture upload budget bounds a stalled PATCH and rolls back uncommitted bytes', async () => {
  const x = await setup({}, { uploadRequestBudgetMs: 2000 });
  try {
    const c = await x.create('Budget', 1024), a = await x.unlock(c, 'A');
    const made = await send(x.guest(), `/uploads/${c.token}`, { method: 'POST', headers: { ...a.headers,
      'Upload-Length': '8', 'Upload-Metadata': meta('budget.bin') } });
    assert.equal(made.status, 201);
    const remote = new URL(x.guest());
    const stalled = await new Promise(resolve => {
      const started = Date.now();
      const req = request({ hostname: remote.hostname, port: remote.port, path: made.headers.location, method: 'PATCH',
        headers: { ...a.headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' } }, res => {
        res.resume(); res.on('end', () => resolve({ status: res.statusCode, elapsed: Date.now() - started }));
      });
      req.on('error', () => resolve({ status: 0, elapsed: Date.now() - started }));
      req.write(Buffer.from('x'));
      // Deliberately never end: the configured upload request budget must bound this request.
    });
    assert.ok(stalled.elapsed >= 1200, `stalled PATCH cut too early (${stalled.elapsed}ms)`);
    assert.ok(stalled.elapsed < 8000, `stalled PATCH not bounded by the configured budget (${stalled.elapsed}ms)`);
    // No false committed offset: the uncommitted byte was rolled back.
    let head;
    for (let i = 0; i < 150; i++) {
      head = await send(x.guest(), made.headers.location, { method: 'HEAD', headers: a.headers });
      if (head.status === 200) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(head.status, 200);
    assert.equal(head.headers['upload-offset'], '0');
    // A progressing PATCH inside the budget resumes and completes.
    const resumed = await send(x.guest(), made.headers.location, { method: 'PATCH',
      headers: { ...a.headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': '0' }, body: Buffer.from('resumeme') });
    assert.equal(resumed.status, 204);
    assert.equal(resumed.headers['upload-offset'], '8');
  } finally { await x.close(); }
});
