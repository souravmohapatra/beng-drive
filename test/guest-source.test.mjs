import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, createConnection } from 'node:net';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFrom } from '../src/server/config.mjs';
import { openDatabase } from '../src/server/db.mjs';
import { reclaimStaleGuestSocket, startServers } from '../src/server/http.mjs';
import { createCollection } from '../src/server/collections.mjs';

const owner='owner@example.invalid';
const publicOrigin='https://drive.example.invalid';
const defaults={DEFAULT_ALLOWANCE_BYTES:10000000000,COLLECTION_DEFAULT_TTL_SECONDS:604800};
const badKey=()=>randomBytes(32).toString('base64url');
function send(target,path,{method='GET',headers={},body}={}) {
  return new Promise((resolve,reject)=>{
    const opts=target.startsWith('/')?{socketPath:target,path,method,headers}:{hostname:new URL(target).hostname,port:new URL(target).port,path,method,headers};
    const req=request(opts,res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>{
      const raw=Buffer.concat(chunks).toString();let parsed=raw;
      try {parsed=raw?JSON.parse(raw):null;} catch {}
      resolve({status:res.statusCode,headers:res.headers,body:parsed});
    });});
    req.on('error',reject);
    req.end(body===undefined?undefined:JSON.stringify(body));
  });
}
function fixture() {
  const dir=mkdtempSync(join(tmpdir(),'bd-guest-source-'));chmodSync(dir,0o700);
  const guestDir=mkdtempSync(join(dir,'guest-'));
  const env={APP_MODE:'fixture',ADMIN_OWNER_LOGIN:owner,ADMIN_SOCKET_PATH:join(dir,'admin.sock'),
    DB_PATH:join(dir,'app.sqlite'),PUBLIC_ORIGIN:publicOrigin,ADMIN_ORIGIN:'https://admin.example.invalid'};
  const db=openDatabase(env.DB_PATH);
  db.exec("UPDATE intake_window SET closes_at='9999-12-31T23:59:59.999Z' WHERE id=1");
  const collection=createCollection(db,{title:'Source'},publicOrigin,defaults);
  return {dir,guestDir,adminSocket:env.ADMIN_SOCKET_PATH,dbPath:env.DB_PATH,guestSocket:join(guestDir,'guest.sock'),env,db,collection,
    close(){db.close();rmSync(dir,{recursive:true,force:true});}};
}
const unlock=(ctx,target,headers={},key=ctx.collection.key)=>send(target,`/api/c/${ctx.collection.token}/unlock`,{
  method:'POST',headers:{Origin:publicOrigin,'Content-Type':'application/json',...headers},body:{key,displayName:'Guest'}});
const stop=servers=>Promise.all(servers.map(s=>new Promise(resolve=>{s.closeAllConnections();s.close(resolve);})));
const listenAt=path=>new Promise((resolve,reject)=>{const server=createServer(connection=>connection.end());server.once('error',reject);server.listen(path,()=>{chmodSync(path,0o600);resolve(server);});});
const closeServer=server=>new Promise(resolve=>server.close(resolve));
const connectAt=path=>new Promise((resolve,reject)=>{const connection=createConnection({path});connection.once('connect',()=>{connection.destroy();resolve();});connection.once('error',reject);});
const exists=path=>{try {lstatSync(path);return true;} catch {return false;}};

test('direct fixture callers cannot pick a source bucket with forwarding headers',async()=>{
  const ctx=fixture();
  const servers=await startServers(configFrom(ctx.env),[0,0],undefined,ctx.db);
  const guest=`http://127.0.0.1:${servers[0].address().port}`;
  try {
    for (let i=0;i<5;i++) {
      const r=await unlock(ctx,guest,{'CF-Connecting-IP':`198.51.100.${i+1}`,'X-Forwarded-For':`192.0.2.${i+1}`,Forwarded:`for=203.0.113.${i+1}`,Host:'forged.invalid'},badKey());
      assert.equal(r.status,401);
    }
    assert.equal((await unlock(ctx,guest)).status,429);
    assert.deepEqual(ctx.db.prepare('SELECT DISTINCT source_ip FROM unlock_attempts').all().map(x=>x.source_ip),['127.0.0.1']);
  } finally {await stop(servers);ctx.close();}
});

test('the guest socket requires exactly one strictly validated source header',async()=>{
  const ctx=fixture();
  const servers=await startServers(configFrom({...ctx.env,GUEST_SOCKET_PATH:ctx.guestSocket}),[0,0],undefined,ctx.db);
  const socket=ctx.guestSocket;
  const attempts=()=>ctx.db.prepare('SELECT count(*) n FROM unlock_attempts').get().n;
  try {
    const missing=await unlock(ctx,socket);
    assert.equal(missing.status,403);assert.equal(missing.body.error.code,'SOURCE_UNAVAILABLE');
    assert.equal((await unlock(ctx,socket,{'CF-Connecting-IP':['198.51.100.7','203.0.113.9']})).status,403);
    for (const value of ['not-an-ip','1.2.3.4:80','1.2.3.4, 5.6.7.8','1.2.3.4/24','','999.1.1.1','2001:db8::1::2']) {
      const rejected=await unlock(ctx,socket,{'CF-Connecting-IP':value});
      assert.equal(rejected.status,403,value);assert.equal(rejected.body.error.code,'SOURCE_UNAVAILABLE');
    }
    assert.equal(attempts(),0);
    assert.equal(ctx.db.prepare('SELECT count(*) n FROM unlock_buckets').get().n,0);
    assert.equal((await unlock(ctx,socket,{'CF-Connecting-IP':'198.51.100.7'})).status,200);
    assert.equal((await unlock(ctx,socket,{'CF-Connecting-IP':'::ffff:198.51.100.7'})).status,200);
    assert.equal((await unlock(ctx,socket,{'CF-Connecting-IP':'2001:0db8:0000:0000:0000:0000:0000:0001'})).status,200);
    assert.deepEqual(ctx.db.prepare('SELECT source_ip FROM unlock_buckets ORDER BY source_ip').all().map(x=>x.source_ip),['198.51.100.7','2001:db8::1']);
    assert.equal(attempts(),3);
  } finally {await stop(servers);ctx.close();}
});

test('guest socket drops a stale path on restart and reclaims an abandoned one',async()=>{
  const ctx=fixture();
  const config=configFrom({...ctx.env,GUEST_SOCKET_PATH:ctx.guestSocket});
  try {
    let servers=await startServers(config,[0,0],undefined,ctx.db);
    assert.equal(servers[0].address(),ctx.guestSocket);
    await stop(servers);
    assert.equal(exists(ctx.guestSocket),false);
    servers=await startServers(config,[0,0],undefined,ctx.db);
    assert.equal(servers[0].address(),ctx.guestSocket);
    await stop(servers);
    const child=spawn(process.execPath,['-e',"const net=require('net'),fs=require('fs');const s=net.createServer(c=>c.end());s.listen(process.argv[1],()=>{fs.chmodSync(process.argv[1],0o600);console.log('READY');});",ctx.guestSocket],{stdio:['ignore','pipe','pipe']});
    await new Promise((resolve,reject)=>{let out='';child.stdout.on('data',x=>{out+=x;if(out.includes('READY'))resolve();});child.once('exit',()=>reject(new Error('fixture exited early')));});
    child.kill('SIGKILL');
    await new Promise(resolve=>child.once('exit',resolve));
    assert.ok(lstatSync(ctx.guestSocket).isSocket());
    servers=await startServers(config,[0,0],undefined,ctx.db);
    assert.equal(servers[0].address(),ctx.guestSocket);
    await connectAt(ctx.guestSocket);
    await stop(servers);
  } finally {ctx.close();}
});

test('a live guest socket is preserved and a replaced path is rejected',async()=>{
  const ctx=fixture();
  const config=configFrom({...ctx.env,GUEST_SOCKET_PATH:ctx.guestSocket});
  const live=await listenAt(ctx.guestSocket);
  try {
    const before=lstatSync(ctx.guestSocket);
    await assert.rejects(startServers(config,[0,0],undefined,ctx.db),/Guest socket already active/);
    assert.equal(lstatSync(ctx.guestSocket).ino,before.ino);
    await connectAt(ctx.guestSocket);
    assert.equal(exists(`${ctx.guestSocket}.startup-lock`),false);
    let swapped;
    await assert.rejects(reclaimStaleGuestSocket(ctx.guestSocket,async()=>{await closeServer(live);swapped=await listenAt(ctx.guestSocket);return true;}),/changed during probe/);
    assert.notEqual(lstatSync(ctx.guestSocket).ino,before.ino);
    await closeServer(swapped);
  } finally {await closeServer(live).catch(()=>{});ctx.close();}
});

test('guest socket rejects foreign artifacts and the wrong directory mode',async()=>{
  const ctx=fixture();
  const config=configFrom({...ctx.env,GUEST_SOCKET_PATH:ctx.guestSocket});
  try {
    writeFileSync(ctx.guestSocket,'foreign artifact',{mode:0o600});
    const before=lstatSync(ctx.guestSocket);
    await assert.rejects(startServers(config,[0,0],undefined,ctx.db),/Unsafe guest socket/);
    assert.equal(lstatSync(ctx.guestSocket).ino,before.ino);
    rmSync(ctx.guestSocket);
    symlinkSync(join(ctx.dir,'target'),ctx.guestSocket);
    await assert.rejects(startServers(config,[0,0],undefined,ctx.db),/Unsafe guest socket/);
    assert.ok(lstatSync(ctx.guestSocket).isSymbolicLink());
    rmSync(ctx.guestSocket);
    const wrongMode=await listenAt(ctx.guestSocket);
    try {
      chmodSync(ctx.guestSocket,0o644);
      await assert.rejects(startServers(config,[0,0],undefined,ctx.db),/Unsafe guest socket/);
    } finally {await closeServer(wrongMode);}
    chmodSync(ctx.guestDir,0o755);
    await assert.rejects(startServers(config,[0,0],undefined,ctx.db),/Invalid guest socket directory/);
    chmodSync(ctx.guestDir,0o700);
    writeFileSync(`${ctx.guestSocket}.startup-lock`,'busy',{mode:0o600});
    await assert.rejects(startServers(config,[0,0],undefined,ctx.db),/EEXIST/);
  } finally {ctx.close();}
});

test('a failure after the guest bind rolls back both sockets and their locks',async()=>{
  const ctx=fixture();
  const config=configFrom({...ctx.env,GUEST_SOCKET_PATH:ctx.guestSocket});
  try {
    await assert.rejects(startServers(config,[0,0],undefined,ctx.db,{onGuestListening:async()=>{throw new Error('fixture hook failure');}}),/fixture hook failure/);
    assert.equal(exists(ctx.guestSocket),false);
    assert.equal(exists(ctx.adminSocket),false);
    assert.equal(exists(`${ctx.guestSocket}.startup-lock`),false);
    assert.equal(exists(`${ctx.adminSocket}.startup-lock`),false);
    const servers=await startServers(config,[0,0],undefined,ctx.db);
    try {
      assert.equal(lstatSync(ctx.guestSocket).mode&0o777,0o600);
      assert.equal(lstatSync(ctx.guestDir).mode&0o777,0o700);
      assert.equal(ctx.dbPath.startsWith(ctx.guestDir),false);
      assert.deepEqual(readdirSync(ctx.guestDir),['guest.sock']);
    } finally {await stop(servers);}
  } finally {ctx.close();}
});
