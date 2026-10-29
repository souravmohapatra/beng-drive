import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { chmod, lstat, open, readFile, unlink } from 'node:fs/promises';
import { lstatSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeIP } from './config.mjs';
import { adminApi } from './admin-api.mjs';
import { guestApi } from './guest-auth.mjs';
import { uploadApi } from './uploads.mjs';
import { createIntakeWindow } from './intake.mjs';
import { closedResponse } from './closed-page.mjs';

const assets = resolve('dist/client');
const mime = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const ownSocket = st => st.isSocket() && st.uid === process.getuid() && (st.mode & 0o777) === 0o600;
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode && a.isSocket() === b.isSocket();

async function probeSocket(path, label) {
  return new Promise((resolve, reject) => {
    const connection = createConnection({ path });
    connection.setTimeout(1000);
    connection.once('connect', () => { connection.destroy(); reject(new Error(`${label} socket already active`)); });
    connection.once('error', error => {
      connection.destroy();
      if (error.code === 'ECONNREFUSED') resolve(true);
      else reject(new Error(`${label} socket probe uncertain`));
    });
    connection.once('timeout', () => { connection.destroy(); reject(new Error(`${label} socket probe timed out`)); });
  });
}
async function reclaimStaleSocket(path, label, probe = candidate => probeSocket(candidate, label)) {
  let before;
  try { before = await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!ownSocket(before)) throw new Error(`Unsafe ${label.toLowerCase()} socket`);
  const refused = await probe(path);
  if (!refused) throw new Error(`${label} socket probe uncertain`);
  let after;
  try { after = await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!ownSocket(after) || !sameIdentity(before, after)) throw new Error(`${label} socket changed during probe`);
  await unlink(path);
}
export function reclaimStaleAdminSocket(path, probe) { return reclaimStaleSocket(path, 'Admin', probe); }
export function reclaimStaleGuestSocket(path, probe) { return reclaimStaleSocket(path, 'Guest', probe); }

function reply(res, status, payload, requestId, allow, extraHeaders={}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(allow ? { Allow: allow } : {}),
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
  console.info(JSON.stringify({ event: 'request', status, requestId }));
}
function error(res, status, code, requestId, allow, retryAfterSeconds) {
  reply(res, status, { error: { code, message: status >= 500 ? 'Service unavailable' : 'Request unavailable',
    ...(retryAfterSeconds ? {retryAfterSeconds} : {}) }, requestId }, requestId, allow,
  retryAfterSeconds ? {'Retry-After':String(retryAfterSeconds)} : {});
}
async function shell(res, requestId, kind) {
  try {
    const body = (await readFile(join(assets, 'index.html'), 'utf8')).replace('data-view="guest"', `data-view="${kind}"`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  } catch { error(res, 500, 'INTERNAL_ERROR', requestId); }
}
async function asset(res, pathname, requestId) {
  const path = resolve(assets, `.${pathname}`);
  if (!path.startsWith(`${assets}${sep}`)) return error(res, 404, 'NOT_FOUND', requestId);
  try {
    const body = await readFile(path);
    const ext = path.slice(path.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  } catch { error(res, 404, 'NOT_FOUND', requestId); }
}
function handler(kind, config, storage, db, options, uploads, intake, ingress = {}) {
  return async (req, res) => {
    if (kind === 'guest' && !intake.isOpen()) {
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname !== '/health/live') return closedResponse(req, res, pathname);
    }
    const requestId = randomUUID();
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    if (kind === 'guest' && !path.startsWith('/uploads/')) {
      // Node has no per-route requestTimeout, and the guest server carries the long upload budget, so small guest
      // requests are bounded here instead. Upload progress is governed by the tus handler's own chunk budget.
      const guard = setTimeout(() => {
        if (res.headersSent) res.destroy();
        else { reply(res, 408, { error: { code: 'REQUEST_TIMEOUT', message: 'Request unavailable' } }, requestId); req.destroy(); }
      }, 15000);
      guard.unref();
      res.once('close', () => clearTimeout(guard));
    }
    const peer = normalizeIP(req.socket.remoteAddress);
    const trusted = kind === 'admin' && config.adminSocketPath ? true : peer === config.peer && !!config.peer;
    const admin = kind === 'admin';
    if (admin && !trusted) return error(res, 403, 'FORBIDDEN', requestId);
    if (admin && (!config.owner || req.headers['tailscale-user-login'] !== config.owner)) return error(res, 403, 'FORBIDDEN', requestId);

    if (path === '/health/live' || (admin && path === '/health/ready')) {
      if (req.method !== 'GET') return error(res, 405, 'METHOD_NOT_ALLOWED', requestId, 'GET');
      if (path === '/health/ready') {
        if (!storage || !uploads?.ready() || !await storage.readiness()) return error(res, 503, 'STORAGE_UNAVAILABLE', requestId);
        return reply(res, 200, { status: 'ok' }, requestId);
      }
      return reply(res, 200, { status: 'ok' }, requestId);
    }
    if (admin && path.startsWith('/api/admin/')) {
      try {
        const result = await adminApi(req, config, db, url, uploads, intake);
        return reply(res, result.status, result.payload, requestId, undefined, result.headers);
      } catch (failure) {
        if (failure.status) return error(res, failure.status, failure.code, requestId, failure.allow);
        throw failure;
      }
    }
    if (!admin && path.startsWith('/api/c/')) {
      try {
        const result=await guestApi(req,config,db,url,ingress.trustSourceHeader?{...options,trustSourceHeader:true}:options);
        if (uploads && path.includes('/uploads')) {
          if (result.payload?.id && result.payload.status === 'finalizing') uploads.kick(result.payload.id);
          for (const item of result.payload?.items || []) if (item.status === 'finalizing') uploads.kick(item.id);
        }
        return reply(res,result.status,result.payload,requestId,undefined,result.headers);
      } catch (failure) {
        if (failure.status) return error(res,failure.status,failure.code,requestId,failure.allow,failure.retryAfterSeconds);
        throw failure;
      }
    }
    if (!admin && path.startsWith('/uploads/')) {
      if (!uploads) return error(res, 404, 'NOT_FOUND', requestId);
      try { return await uploads(req, res, url, requestId); }
      catch (failure) {
        if (!failure.status) throw failure;
        if (res.headersSent) return res.destroy();
        const headers = { 'Tus-Resumable': '1.0.0', ...(failure.tusVersion ? { 'Tus-Version': failure.tusVersion } : {}),
          ...(failure.offset !== undefined ? { 'Upload-Offset': String(failure.offset) } : {}) };
        return reply(res, failure.status, { error: { code: failure.code, message: failure.status >= 500 ? 'Service unavailable' : 'Request unavailable' }, requestId }, requestId,
          failure.allow, { ...headers, ...(failure.retryAfterSeconds ? { 'Retry-After': String(failure.retryAfterSeconds) } : {}) });
      }
    }
    const page = path === '/' || (!admin && /^\/c\/[^/]+$/.test(path));
    const staticAsset = path.startsWith('/assets/');
    if (page || staticAsset) {
      if (req.method !== 'GET') return error(res, 405, 'METHOD_NOT_ALLOWED', requestId, 'GET');
      return staticAsset ? asset(res, path, requestId) : shell(res, requestId, kind);
    }
    return error(res, 404, 'NOT_FOUND', requestId);
  };
}
export async function startServers(config, ports = [config.guestPort, config.adminPort], storage, db, options) {
  const uploads = storage && db ? uploadApi(config, storage, db, options) : null;
  const intake = createIntakeWindow(db, options?.clock);
  if (config.fixture && options?.onCleanupReady && uploads) options.onCleanupReady(uploads.cleanup);
  if (config.fixture && options?.onRecoveryReady && uploads) options.onRecoveryReady(uploads.recoverBackground);
  // Production guest ingress is the dedicated private Unix socket only. A fixture may still use loopback TCP, where
  // forged forwarding headers are ignored and identity stays the connection address.
  const listeners = [
    { kind: 'guest', label: 'Guest', socketPath: config.guestSocketPath || null, port: ports[0], trustSourceHeader: !!config.guestSocketPath },
    { kind: 'admin', label: 'Admin', socketPath: config.adminSocketPath || null, port: ports[1], trustSourceHeader: false },
  ];
  const servers = listeners.map(entry => {
    const route = handler(entry.kind, config, storage, db, options, uploads, intake, { trustSourceHeader: entry.trustSourceHeader });
    return createServer({ maxHeaderSize: 16384 }, (req, res) => {
      route(req, res).catch(() => res.headersSent ? res.destroy() : error(res, 500, 'INTERNAL_ERROR', randomUUID()));
    });
  });
  for (const [index, entry] of listeners.entries()) {
    servers[index].headersTimeout = 10000;
    servers[index].requestTimeout = entry.kind === 'guest' ? config.limits.UPLOAD_REQUEST_BUDGET_SECONDS * 1000 : 15000;
  }
  const locks = [];
  const releaseSocketLocks = async () => {
    while (locks.length) {
      const { handle, lockPath, identity, label } = locks.pop();
      await handle.close();
      const current = await lstat(lockPath);
      if (current.dev !== identity.dev || current.ino !== identity.ino || current.uid !== process.getuid() || !current.isFile() || (current.mode & 0o777) !== 0o600) throw new Error(`${label} startup lock changed`);
      await unlink(lockPath);
    }
  };
  const acquireSocket = async entry => {
    const parent = await lstat(dirname(entry.socketPath));
    if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o777) !== 0o700) throw new Error(`Invalid ${entry.label.toLowerCase()} socket directory`);
    const lockPath = `${entry.socketPath}.startup-lock`;
    const handle = await open(lockPath, 'wx', 0o600);
    locks.push({ handle, lockPath, identity: await handle.stat(), label: entry.label });
    await reclaimStaleSocket(entry.socketPath, entry.label);
  };
  const finalizeSocket = async (entry, server) => {
    const created = await lstat(entry.socketPath);
    if (!created.isSocket() || created.uid !== process.getuid()) throw new Error(`Invalid new ${entry.label.toLowerCase()} socket`);
    await chmod(entry.socketPath, 0o600);
    const identity = await lstat(entry.socketPath);
    if (!ownSocket(identity) || created.dev !== identity.dev || created.ino !== identity.ino) throw new Error(`${entry.label} socket changed after bind`);
    server.once('close', () => {
      try { if (sameIdentity(lstatSync(entry.socketPath), identity)) unlinkSync(entry.socketPath); }
      catch { /* Keep an uncertain path for operator inspection. */ }
    });
  };
  try {
    for (const entry of listeners) if (entry.socketPath) await acquireSocket(entry);
    for (let i = 0; i < listeners.length; i++) {
      const entry = listeners[i];
      await new Promise((resolve, reject) => {
        servers[i].once('error', reject);
        if (entry.socketPath) servers[i].listen(entry.socketPath, resolve);
        else servers[i].listen(entry.port, config.host, resolve);
      });
      // Finalize each socket as soon as it binds, so a later bind failure can roll back both sockets and their paths.
      if (entry.socketPath) await finalizeSocket(entry, servers[i]);
      if (config.fixture && entry.kind === 'guest' && options?.onGuestListening) await options.onGuestListening(servers[i]);
    }
    await releaseSocketLocks();
    if (uploads && db.prepare("SELECT 1 FROM uploads WHERE status IN ('creating','uploading','finalizing','completed','deleting') LIMIT 1").get()) {
      setImmediate(() => uploads.recoverStartup().catch(() => {}));
    }
    if (uploads) {
      const timer = setInterval(() => uploads.cleanup().catch(() => {}), config.limits.CLEANUP_INTERVAL_SECONDS * 1000);
      timer.unref();
      servers[0].once('close', () => clearInterval(timer));
      const recoveryTimer = setInterval(() => uploads.recoverBackground().catch(() => {}),
        config.fixture && options?.recoveryIntervalMs ? options.recoveryIntervalMs : 30000);
      recoveryTimer.unref();
      servers[0].once('close', () => clearInterval(recoveryTimer));
    }
    return servers;
  } catch (e) {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await releaseSocketLocks();
    throw e;
  }
}
