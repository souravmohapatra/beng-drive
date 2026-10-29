// Disposable HTTPS fixture for real-browser owner and guest checks.
//
// It serves the built application from dist/client through two HTTPS proxies that reach
// the real guest and admin Unix sockets. Admin traffic carries a synthetic Serve login;
// guest traffic carries a fixture source address. Nothing here is production code.
//
// Run from the repository root after `npm run build`:
//   node test/fixtures/owner-browser-fixture.mjs [--collections 230]
//
// The process prints one line beginning FIXTURE_READY with the two URLs and the seeded
// guest collection, then stays alive until SIGINT/SIGTERM. The control endpoint
// (<adminUrl>/__fixture/...) is served locally and never forwarded:
//
//   POST /__fixture/config   merge any of:
//                            delayPagesMs, delayAckMs, neverAck, loseCreateReply,
//                            loseUploadCreateReply, garbledCreateReply, dropFinalizeAck,
//                            failPage, stallSend, stallBytes, stallMs
//   POST /__fixture/reset    restore defaults and clear one-shot flags
//   GET  /__fixture/state    behaviours, request log, latest upload row
//
// One-shot controls (loseCreateReply, loseUploadCreateReply, garbledCreateReply,
// dropFinalizeAck, failPage, stallSend) fire once and then disarm.
// garbledCreateReply keeps the real creation status/headers but replaces the body with
// truncated JSON, so a client that trusts a malformed success can be caught.
// delayPagesMs applies to admin GETs that carry a cursor, including collection activity.
// delayAckMs and neverAck apply to guest PATCH responses.
// dropFinalizeAck withholds the next guest PATCH 204 after the server has committed, so
// arm it immediately before the final chunk. stallSend forwards only stallBytes of the
// next guest PATCH body and then holds the socket for stallMs before aborting both sides.
// Both proxies share the control endpoint, so a guest page can arm guest-only controls
// and an admin page can arm admin-only controls without cross-origin requests.
import { createServer as createHttpsServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(root);
if (!existsSync(join(root, 'dist/client/index.html'))) {
  console.error('FIXTURE_ERROR build dist/client first with npm run build');
  process.exit(1);
}
const { configFrom } = await import('../../src/server/config.mjs');
const { openDatabase } = await import('../../src/server/db.mjs');
const { startServers } = await import('../../src/server/http.mjs');
const { StoragePool } = await import('../../src/server/storage/pool.mjs');
const { createCollection } = await import('../../src/server/collections.mjs');

const owner = 'browser-fixture@example.invalid';
const collectionCount = (() => {
  const index = process.argv.indexOf('--collections');
  const value = index >= 0 ? Number(process.argv[index + 1]) : 230;
  if (!Number.isSafeInteger(value) || value < 101 || value > 5000) throw new Error('--collections must be 101..5000');
  return value;
})();

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bd-browser-fixture-')));
chmodSync(dir, 0o700);
const adminSocketPath = join(dir, 'admin.sock');
const guestDir = join(dir, 'guest');
const guestSocketPath = join(guestDir, 'guest.sock');
const storageRoot = join(dir, 'storage');
const dbPath = join(dir, 'app.sqlite');
mkdirSync(guestDir, { mode: 0o700 });
mkdirSync(storageRoot, { mode: 0o700 });

const certPath = join(dir, 'fixture-cert.pem');
const keyPath = join(dir, 'fixture-key.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath,
  '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
const tls = { cert: readFileSync(certPath), key: readFileSync(keyPath) };

const defaults = Object.freeze({
  delayPagesMs: 0, delayAckMs: 0, neverAck: false, loseCreateReply: false,
  loseUploadCreateReply: false, garbledCreateReply: false, dropFinalizeAck: false,
  failPage: false, stallSend: false, stallBytes: 65536, stallMs: 90000,
  delayUploadCreateMs: 0, completionCleanupFailure: false, finalizeFailure: false, createAfterCommitFailure: false,
  denyPatchAfterCommit: false,
});
const behaviour = { ...defaults };
const requests = [];
const operations = [];
const state = { db: null };
const targets = { admin: '', guest: '' };

function json(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Length': payload.length });
  res.end(payload);
}
function record(entry) {
  requests.push({ at: new Date().toISOString(), ...entry });
  if (requests.length > 200) requests.shift();
}
function pagePath(kind, method, url) {
  return kind === 'admin' && method === 'GET' && /^\/api\/admin\/collections(?:\/[0-9a-f-]{36})?$/.test(url.pathname)
    && url.searchParams.has('cursor');
}
function takeOnce(name) {
  if (!behaviour[name]) return false;
  behaviour[name] = false;
  return true;
}
function stallOnce(kind, method) {
  return kind === 'guest' && method === 'PATCH' && takeOnce('stallSend');
}
function responseMode(kind, method, url) {
  const create = (kind === 'admin' && method === 'POST' && url.pathname === '/api/admin/collections')
    || (kind === 'guest' && method === 'POST' && /^\/uploads\/[^/]+$/.test(url.pathname));
  if (create && takeOnce('garbledCreateReply')) return 'garble-create';
  if (kind === 'admin' && method === 'POST' && url.pathname === '/api/admin/collections' && takeOnce('loseCreateReply')) return 'lose-create';
  if (kind === 'guest' && method === 'POST' && /^\/uploads\/[^/]+$/.test(url.pathname) && takeOnce('loseUploadCreateReply')) return 'lose-create';
  if (kind === 'guest' && method === 'PATCH' && /^\/uploads\/[^/]+\/[0-9a-f]{32}$/.test(url.pathname) && takeOnce('dropFinalizeAck')) return 'drop-ack';
  if (kind === 'guest' && method === 'PATCH' && takeOnce('denyPatchAfterCommit')) return 'deny-ack';
  return null;
}
function delayFor(kind, method, url) {
  if (pagePath(kind, method, url)) return behaviour.delayPagesMs;
  if (kind === 'guest' && method === 'POST' && /^\/uploads\/[^/]+$/.test(url.pathname)) return behaviour.delayUploadCreateMs;
  if (kind === 'guest' && method === 'PATCH' && behaviour.delayAckMs) return behaviour.delayAckMs;
  return 0;
}
function requestHeaders(kind, req) {
  const headers = { ...req.headers, host: '127.0.0.1' };
  delete headers['x-forwarded-for'];
  delete headers['x-forwarded-proto'];
  if (kind === 'admin') headers['tailscale-user-login'] = owner;
  else headers['cf-connecting-ip'] = '127.0.0.1';
  return headers;
}

function proxyHandler(kind, req, res) {
  const url = new URL(req.url || '/', 'https://fixture.invalid');
  if (url.pathname.startsWith('/__fixture/')) return control(kind, req, res, url);
  const target = targets[kind];
  if (!target) return json(res, 503, { error: { code: 'FIXTURE_NOT_READY' } });
  const entry = { kind, method: req.method, path: url.pathname, cursor: url.searchParams.get('cursor'),
    attempt: req.headers['x-attempt-id'] || null };
  const headers = requestHeaders(kind, req);
  if (pagePath(kind, req.method, url) && takeOnce('failPage')) {
    record({ ...entry, status: 503, mode: 'fail-page' });
    return json(res, 503, { error: { code: 'STORAGE_UNAVAILABLE', message: 'Request unavailable' } });
  }
  const mode = responseMode(kind, req.method, url);

  if (stallOnce(kind, req.method)) {
    record({ ...entry, status: 'stalled' });
    const upstream = httpRequest({ socketPath: target, method: req.method, path: req.url, headers });
    upstream.on('error', () => {});
    let forwarded = 0;
    req.on('data', chunk => {
      if (forwarded < behaviour.stallBytes) {
        upstream.write(chunk);
        forwarded += chunk.length;
      } else req.pause();
    });
    req.on('end', () => upstream.end());
    const timer = setTimeout(() => {
      upstream.destroy();
      req.destroy();
      res.destroy();
    }, behaviour.stallMs);
    timer.unref?.();
    req.on('close', () => clearTimeout(timer));
    return;
  }

  const upstream = httpRequest({ socketPath: target, method: req.method, path: req.url, headers }, incoming => {
    record({ ...entry, status: incoming.statusCode, mode });
    if (mode === 'garble-create') {
      incoming.resume();
      incoming.on('end', () => {
        if (res.destroyed) return;
        const headers = { ...incoming.headers, 'Content-Type': 'application/json; charset=utf-8' };
        delete headers['content-length'];
        delete headers['transfer-encoding'];
        res.writeHead(incoming.statusCode || 201, headers);
        res.end('{"untrusted":');
      });
      return;
    }
    if (mode === 'deny-ack' && incoming.statusCode === 204) {
      incoming.resume();
      incoming.on('end', () => {
        const timer = setTimeout(() => { if (!res.destroyed) json(res, 403, { error: { code: 'FORBIDDEN' } }); }, behaviour.delayAckMs);
        res.once('close', () => clearTimeout(timer));
      });
      return;
    }
    if (mode === 'lose-create' || (mode === 'drop-ack' && incoming.statusCode === 204)) {
      incoming.resume();
      incoming.on('end', () => {
        const delay = mode === 'drop-ack' ? behaviour.delayAckMs : 0;
        if (!delay) return res.destroy();
        const timer = setTimeout(() => res.destroy(), delay);
        res.once('close', () => clearTimeout(timer));
      });
      return;
    }
    if (behaviour.neverAck && kind === 'guest' && req.method === 'PATCH') {
      incoming.resume();
      const timer = setTimeout(() => res.destroy(), 180000);
      timer.unref?.();
      res.once('close', () => clearTimeout(timer));
      return;
    }
    const send = () => {
      if (res.destroyed) return;
      res.writeHead(incoming.statusCode || 502, incoming.headers);
      incoming.pipe(res);
    };
    const delay = delayFor(kind, req.method, url);
    if (delay) {
      const timer = setTimeout(send, delay);
      res.once('close', () => clearTimeout(timer));
    } else send();
  });
  upstream.on('error', () => { if (!res.headersSent) json(res, 502, { error: { code: 'FIXTURE_UPSTREAM' } }); });
  req.pipe(upstream);
}

async function body(req, limit = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

async function control(kind, req, res, url) {
  try {
    if (url.pathname === '/__fixture/state' && req.method === 'GET') {
      const latest = state.db?.prepare(`SELECT id,collection_id,grant_id,original_name,declared_size,status,error_code,attempt_id,upload_metadata,created_at,updated_at
        FROM uploads ORDER BY created_at DESC, id DESC LIMIT 1`).get() ?? null;
      const inventory = state.db?.prepare('SELECT id,collection_id,attempt_id,original_name,declared_size,status,error_code FROM uploads ORDER BY created_at,id').all() ?? [];
      return json(res, 200, { behaviours: behaviour, requests, operations, latestUpload: latest, inventory });
    }
    if (url.pathname === '/__fixture/reset' && req.method === 'POST') {
      Object.assign(behaviour, defaults);
      requests.length = 0;
      operations.length = 0;
      await body(req);
      return json(res, 200, { behaviours: behaviour });
    }
    if (url.pathname === '/__fixture/config' && req.method === 'POST') {
      const input = await body(req);
      for (const [key, value] of Object.entries(input)) {
        if (!Object.hasOwn(defaults, key)) return json(res, 400, { error: { code: 'UNKNOWN_CONTROL' } });
        if (typeof value !== typeof defaults[key]) return json(res, 400, { error: { code: 'INVALID_CONTROL' } });
        if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0 || value > 300000))
          return json(res, 400, { error: { code: 'INVALID_CONTROL' } });
        behaviour[key] = value;
      }
      return json(res, 200, { behaviours: behaviour });
    }
    return json(res, 404, { error: { code: 'NOT_FOUND' } });
  } catch (error) {
    return json(res, 400, { error: { code: error.message === 'BODY_TOO_LARGE' ? 'BODY_TOO_LARGE' : 'INVALID_CONTROL' } });
  }
}

function listen(server) {
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
}

const adminProxy = createHttpsServer(tls, (req, res) => proxyHandler('admin', req, res));
const guestProxy = createHttpsServer(tls, (req, res) => proxyHandler('guest', req, res));
await Promise.all([listen(adminProxy), listen(guestProxy)]);
const adminOrigin = `https://127.0.0.1:${adminProxy.address().port}`;
const guestOrigin = `https://127.0.0.1:${guestProxy.address().port}`;

const config = configFrom({
  NODE_ENV: 'test', APP_MODE: 'production', ADMIN_OWNER_LOGIN: owner,
  ADMIN_SOCKET_PATH: adminSocketPath, GUEST_SOCKET_PATH: guestSocketPath, DB_PATH: dbPath,
  PUBLIC_ORIGIN: guestOrigin, ADMIN_ORIGIN: adminOrigin, FREE_SPACE_FLOOR_BYTES: '1',
  ...(process.env.UPLOAD_CHUNK_MAX_BYTES ? { UPLOAD_CHUNK_MAX_BYTES: process.env.UPLOAD_CHUNK_MAX_BYTES } : {}),
  ...(process.env.FILE_MAX_BYTES ? { FILE_MAX_BYTES: process.env.FILE_MAX_BYTES } : {}),
});
const storage = new StoragePool({ root: storageRoot, expectedSource: '', fixture: true });
const submit = storage.submit.bind(storage);
storage.submit = (op, args, stream, deadline) => {
  if (op === 'finalize' || op === 'cleanupCompletion') {
    operations.push({ at: Date.now(), op, id: args.id });
    if (operations.length > 1000) operations.shift();
  }
  if ((op === 'cleanupCompletion' && behaviour.completionCleanupFailure) || (op === 'finalize' && behaviour.finalizeFailure)) {
    const task = Promise.reject(Object.assign(new Error('fixture outage'), { code: 'EIO' }));
    task.settled = task.catch(() => {});
    return task;
  }
  const task = submit(op, args, stream, deadline);
  if (op !== 'create' || !takeOnce('createAfterCommitFailure')) return task;
  const response = task.then(() => { throw Object.assign(new Error('fixture response error'), { code: 'STORAGE_TIMEOUT' }); });
  response.settled = task.settled;
  return response;
};
const db = openDatabase(config.dbPath);
state.db = db;
db.exec("UPDATE intake_window SET closes_at='9999-12-31T23:59:59.999Z' WHERE id=1");

const guestCollection = createCollection(db, { title: 'Browser fixture uploads' }, config.publicOrigin, config.limits);
for (let index = 1; index <= collectionCount; index += 1) {
  createCollection(db, { title: `Fixture collection ${String(index).padStart(3, '0')}` }, config.publicOrigin, config.limits);
}

const servers = await startServers(config, [0, 0], storage, db);
targets.admin = adminSocketPath;
targets.guest = guestSocketPath;

const ready = {
  adminUrl: adminOrigin,
  guestUrl: guestOrigin,
  owner,
  collections: collectionCount + 1,
  guestCollection: { title: guestCollection.title, token: guestCollection.token, key: guestCollection.key,
    invitationUrl: guestCollection.invitationUrl },
  tempDir: dir,
  control: `${adminOrigin}/__fixture`,
  example: {
    delayPages: { method: 'POST', path: '/__fixture/config', body: { delayPagesMs: 1500 } },
    loseCreateReply: { method: 'POST', path: '/__fixture/config', body: { loseCreateReply: true } },
    failPage: { method: 'POST', path: '/__fixture/config', body: { failPage: true } },
  },
};
console.log(`FIXTURE_READY ${JSON.stringify(ready)}`);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const server of [...servers, adminProxy, guestProxy]) {
    await new Promise(resolveClose => {
      server.closeAllConnections?.();
      server.close(resolveClose);
    });
  }
  db.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
