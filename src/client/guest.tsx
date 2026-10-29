
import React, { useEffect, useRef, useState } from 'react';
import { Upload, DetailedError } from 'tus-js-client';
import { Alert, ApiError, Confirm, Shell, api, bytes, problem } from './ui';
import { clearAttempts, listAttempts, loadScope, randomId, removeAttempt, saveAttempt, saveScope, setCancelling, storageAvailable } from './attempts';
import { RETRY_DELAYS_MS, TimingHttpStack, conservativeChunk } from './http-stack';

type Limits = { fileMaxBytes: number; chunkMaxBytes: number; sessionActiveTransfers: number; uploadRequestBudgetSeconds: number };
type Session = { title: string; welcome: string | null; expiresAt: string; remainingBytes: number; displayName: string; csrfToken: string; sessionScope: string; limits: Limits };
type Receipt = { id: string; attemptId: string | null; originalName: string; declaredSize: number; status: string; errorCode: string | null; completedAt: string | null };
type State = 'queued' | 'uploading' | 'paused' | 'interrupted' | 'finalizing' | 'completed' | 'cancelling' | 'cancelled' | 'failed';
type Entry = { local: string; attempt: string; id?: string; name: string; size: number; lastModified: number; file?: File; upload?: Upload;
  state: State; cancelPending?: boolean; sent: number; committed: number; rate: number; error: string; completedAt?: string | null; terminal?: boolean };


function transferError(error: Error | DetailedError): string {
  if (error instanceof DetailedError) {
    const response = error.originalResponse;
    if (response) {
      let code = 'REQUEST_FAILED';
      try { code = JSON.parse(response.getBody()).error.code; } catch { /* A proxy may return non-JSON. */ }
      return problem(new ApiError(response.getStatus(), code, Number(response.getHeader('Retry-After'))));
    }
    // Keep the transmission-versus-acknowledgment distinction visible to the guest.
    const cause = error.causingError as (Error & { code?: string }) | null | undefined;
    const code = cause?.code ?? '';
    if (code === 'SEND_STALLED') return 'This upload stopped making progress and was interrupted. Retry to resume from the last confirmed offset; nothing was saved yet.';
    if (code === 'ACK_TIMEOUT') return 'The server did not confirm the last chunk in time. Retry to resume; saved completion is not confirmed.';
    if (code === 'REQUEST_BUDGET') return 'A chunk took longer than the supported upload budget. Retry to resume from the last confirmed offset.';
  }
  return problem(error);
}

export function Guest({ token }: { token: string }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [drag, setDrag] = useState(false);
  const [announcement, announce] = useState('');
  const [view, setView] = useState<Entry[]>([]);
  const [reselection, setReselection] = useState<{ entry: Entry; file: File } | null>(null);
  const [matching, setMatching] = useState(false);
  const entries = useRef<Entry[]>([]);
  const active = useRef(new Set<string>());
  const alive = useRef(true);
  const refreshing = useRef(false);
  const admitting = useRef(false);
  const recovering = useRef(false);
  const pollFailures = useRef(0);
  const authorized = useRef(false);
  const receiptScope = useRef<string | null>(null);
  const recoveredScope = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const reselect = useRef<HTMLInputElement>(null);
  const target = useRef<Entry | null>(null);
  const base = `/api/c/${encodeURIComponent(token)}`;
  const endpoint = `/uploads/${encodeURIComponent(token)}`;
  const storageNote = storageAvailable() ? '' : 'This browser is not storing unfinished-upload recovery information (private mode or blocked storage). After a reload, an unconfirmed upload cannot be matched automatically: keep this tab open and avoid re-adding the same file.';
  const render = () => { if (alive.current) setView(entries.current.map(item => ({ ...item }))); };
  const change = (entry: Entry, update: Partial<Entry>) => {
    if (entry.terminal && update.state && update.state !== entry.state) return;
    if (entry.state === 'cancelling' && update.state === 'interrupted') update.state = 'cancelling';
    Object.assign(entry, update); render();
  };
  const sameScope = (owned: string) => alive.current && receiptScope.current === owned;
  const live = (entry: Entry, owned: string) => sameScope(owned) && !entry.terminal;
  const stop = () => { for (const entry of entries.current) void entry.upload?.abort().catch(() => {}); active.current.clear(); };
  const showQuietPage = (failure: unknown) => {
    let code = failure instanceof ApiError ? failure.code : '';
    if (failure instanceof DetailedError && failure.originalResponse) {
      try { code = JSON.parse(failure.originalResponse.getBody()).error?.code; } catch { /* HEAD has no response body. */ }
    }
    if (code !== 'INTAKE_CLOSED') return false;
    authorized.current = false; alive.current = false; stop();
    window.location.reload();
    return true;
  };
  const identify = (entry: Entry, id: string) => {
    // Receipt polling may discover a row before its creation response arrives.
    // Merge by server ID only, never by filename.
    const known = entries.current.find(item => item !== entry && item.id === id);
    if (known?.terminal) Object.assign(entry, {
      terminal: true, state: known.state, sent: known.sent, committed: known.committed,
      completedAt: known.completedAt, error: known.error, file: undefined, upload: undefined,
    });
    entries.current = entries.current.filter(item => item === entry || item.id !== id);
    change(entry, { id });
  };
  const persist = (entry: Entry, extra: { id?: string } = {}) => {
    if (entry.terminal) removeAttempt(token, entry.attempt);
    else saveAttempt(token, { attemptId: entry.attempt, name: entry.name, size: entry.size, lastModified: entry.lastModified, id: extra.id ?? entry.id });
  };

  // The immutable declaration is the approved triple; MIME stays advisory, so a
  // replay after reload (no File type) never conflicts with the original.
  function metadataHeader(entry: Entry): Record<string, string> {
    const metadata: Record<string, string> = { filename: entry.name, lastModified: String(entry.lastModified) };
    if (entry.file?.type) metadata.filetype = entry.file.type;
    return metadata;
  }

  async function createUpload(current: Session, entry: Entry): Promise<string> {
    // A stable attempt identity makes an unconfirmed creation replay return the
    // existing server upload instead of reserving a second one.
    const response = await fetch(endpoint, { method: 'POST', headers: {
      'Tus-Resumable': '1.0.0', 'Upload-Length': String(entry.size),
      'Upload-Metadata': Object.entries(metadataHeader(entry)).map(([field, value]) =>
        `${field} ${btoa(String.fromCharCode(...new TextEncoder().encode(value)))}`).join(','),
      'X-CSRF-Token': current.csrfToken, 'X-Attempt-Id': entry.attempt,
    } });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new ApiError(response.status, body?.error?.code || 'REQUEST_FAILED');
    }
    const id = response.headers.get('Location')?.split('/').at(-1);
    if (!id || !/^[0-9a-f]{32}$/.test(id)) throw new Error('Missing upload identity');
    return id;
  }

  async function admitQueued(current: Session) {
    const owned = current.sessionScope;
    admitting.current = true;
    try {
      for (const entry of entries.current) {
        if (entry.id || !entry.file || entry.state !== 'queued' || entry.terminal) continue;
        persist(entry);
        try {
          const id = await createUpload(current, entry);
          if (!sameScope(owned)) return;
          if (entry.terminal) continue;
          identify(entry, id);
          persist(entry, { id });
          if (['cancelled', 'cancelling'].includes(entry.state)) await cancel(entry, current);
        } catch (failure) {
          if (!sameScope(owned)) return;
          if (showQuietPage(failure)) return;
          if (entry.terminal) continue;
          change(entry, { state: 'interrupted', error: `${problem(failure)} Retry to recover this upload by its original selection; it will not create a second copy.` });
        }
      }
    } finally { admitting.current = false; render(); }
  }

  async function recoverAttempts(current: Session) {
    if (recovering.current || !storageAvailable()) return;
    const owned = current.sessionScope;
    // Never replay metadata recorded under a different session scope.
    if (loadScope(token) !== current.sessionScope) return;
    recovering.current = true;
    try {
      for (const stored of listAttempts(token)) {
        if (!sameScope(owned)) return;
        let entry = entries.current.find(item => item.attempt === stored.attemptId);
        if (entry?.terminal) { removeAttempt(token, stored.attemptId); continue; }
        if (entry?.id) {
          if (stored.cancelling) await cancel(entry, current);
          continue;
        }
        if (!entry) {
          entry = { local: randomId(), attempt: stored.attemptId, name: stored.name, size: stored.size,
            lastModified: stored.lastModified, state: 'interrupted', sent: 0, committed: 0, rate: 0, error: '' };
          entries.current.push(entry); render();
        }
        if (entry.terminal) continue;
        try {
          const id = await createUpload(current, entry);
          if (!sameScope(owned)) return;
          if (entry.terminal) continue;
          identify(entry, id);
          persist(entry, { id });
        } catch (failure) {
          if (!sameScope(owned)) return;
          if (showQuietPage(failure)) return;
          if (entry.terminal) continue;
          change(entry, { state: 'interrupted', error: `${problem(failure)} This unfinished upload could not be matched to the server yet; retry to recover it.` });
          continue;
        }
        if (stored.cancelling && entry.id) await cancel(entry, current);
      }
      if (alive.current) void refresh();
    } finally { recovering.current = false; }
  }

  async function refresh(initial = false) {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const current = await api<Session>(`${base}/session`);
      const receipts: Receipt[] = [];
      let cursor: string | null = null;
      do {
        const page: { items: Receipt[]; nextCursor: string | null } = await api(`${base}/uploads${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
        receipts.push(...page.items); cursor = page.nextCursor;
      } while (cursor && alive.current);
      if (!alive.current) return;
      if (receiptScope.current && receiptScope.current !== current.sessionScope) {
        stop(); entries.current = []; recoveredScope.current = null;
      }
      // Reconcile the non-secret metadata scope before any replay: attempt
      // metadata belongs to one authorized session/collection scope only.
      if (loadScope(token) !== current.sessionScope) {
        clearAttempts(token); saveScope(token, current.sessionScope); recoveredScope.current = null;
      }
      receiptScope.current = current.sessionScope;
      setSession(current);
      authorized.current = true;
      const storedAttempts = new Map(listAttempts(token).map(item => [item.attemptId, item]));
      for (const receipt of receipts) {
        let entry = entries.current.find(item => item.id === receipt.id ||
          (receipt.attemptId && item.attempt === receipt.attemptId && item.name === receipt.originalName && item.size === receipt.declaredSize));
        if (!entry) {
          const stored = receipt.attemptId ? storedAttempts.get(receipt.attemptId) : undefined;
          entry = { local: randomId(), attempt: receipt.attemptId || '', id: receipt.id, name: receipt.originalName, size: receipt.declaredSize,
            lastModified: stored?.lastModified ?? 0, state: 'interrupted', sent: 0, committed: 0, rate: 0, error: '' };
          entries.current.push(entry);
        }
        if (!entry.id) { identify(entry, receipt.id); persist(entry); }
        if (receipt.status === 'completed' || receipt.status === 'cancelled') {
          // A confirmed terminal server state is monotonic: late callbacks,
          // maintenance debt and a changed session cannot regress it.
          if (receipt.status === 'completed' && !entry.terminal) announce(`${entry.name} is confirmed saved.`);
          entry.terminal = true;
          entry.state = receipt.status as State;
          entry.upload = undefined;
          if (receipt.status !== 'cancelled') entry.sent = entry.committed = entry.size;
          entry.completedAt = receipt.completedAt;
          entry.file = undefined; entry.error = '';
          if (entry.attempt) removeAttempt(token, entry.attempt);
        } else if (receipt.status === 'finalizing') {
          if (!entry.terminal && entry.state !== 'finalizing') change(entry, { state: 'finalizing', sent: entry.size, committed: entry.size, rate: 0 });
        } else if (receipt.status === 'deleting') { if (!entry.terminal) entry.state = 'cancelling'; }
        if (receipt.status === 'completed') {
          if (receipt.errorCode) entry.error = 'Saved and confirmed. Temporary upload cleanup still needs attention from your host.';
        } else if (receipt.errorCode) {
          entry.error = 'Storage needs attention. Saved completion is not confirmed yet; retry later.';
        }
      }
      pollFailures.current = 0;
      setError(''); render();
    } catch (failure) {
      if (!alive.current) return;
      if (showQuietPage(failure)) return;
      pollFailures.current++;
      if (failure instanceof ApiError && [401, 404, 410].includes(failure.status)) {
        authorized.current = false;
        receiptScope.current = null; recoveredScope.current = null;
        stop(); entries.current = []; render(); setSession(null);
        clearAttempts(token);
        if (!(initial && failure.status === 401)) setError(problem(failure));
      } else setError(problem(failure));
    } finally { refreshing.current = false; if (alive.current) setLoading(false); }
  }

  useEffect(() => {
    alive.current = true;
    void refresh(true);
    const timer = setInterval(() => { if (authorized.current && pollFailures.current < 3) void refresh(); }, 3000);
    return () => { alive.current = false; clearInterval(timer); stop(); };
  }, [token]);

  // Recover persisted unfinished attempts once per authorized session scope,
  // including immediately after a reload.
  useEffect(() => {
    if (!session || !authorized.current || refreshing.current) return;
    if (recoveredScope.current === session.sessionScope) return;
    recoveredScope.current = session.sessionScope;
    void recoverAttempts(session);
  }, [view, session]);

  useEffect(() => {
    if (!cooldown) return;
    const timer = setInterval(() => setCooldown(value => Math.max(0, value - 1)), 1000);
    return () => clearInterval(timer);
  }, [cooldown > 0]);

  async function unlock(event: React.FormEvent) {
    event.preventDefault(); setUnlocking(true); setError('');
    try {
      const current = await api<Session>(`${base}/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: key.trim(), displayName: name.trim() }) });
      setKey(''); setSession(current); authorized.current = true; pollFailures.current = 0;
      recoveredScope.current = null; await refresh();
    } catch (failure) {
      if (showQuietPage(failure)) return;
      setError(problem(failure));
      if (failure instanceof ApiError && failure.status === 429) setCooldown(failure.retryAfter || 60);
    } finally { setUnlocking(false); }
  }

  function choose(files: FileList | null) {
    if (!files || !session) return;
    const max = session.limits.fileMaxBytes;
    let unsupported = false;
    for (const file of files) {
      let local: string, attempt: string;
      try { local = randomId(); attempt = randomId(); }
      catch { unsupported = true; break; }
      const invalid = file.size > max || new TextEncoder().encode(file.name).length > 255 || /[/\\\x00-\x1f\x7f-\x9f]/.test(file.name);
      entries.current.push({ local, attempt, file, name: file.name, size: file.size, lastModified: file.lastModified,
        state: invalid ? 'failed' : 'queued', sent: 0, committed: 0, rate: 0,
        error: invalid ? `Choose a file up to ${bytes(max)} with a filename of at most 255 UTF-8 bytes and no path separators or control characters.` : '' });
    }
    if (unsupported) setError('This browser cannot generate secure upload identifiers, so new uploads are unavailable here. Use a current browser over HTTPS.');
    render(); announce(`${files.length} files selected.`);
  }

  function beginTransfer(entry: Entry, current: Session) {
    const owned = current.sessionScope;
    const file = entry.file as File;
    active.current.add(entry.local);
    change(entry, { state: 'uploading', error: '', rate: 0 });
    const started = performance.now();
    let initialSent: number | null = null;
    const upload = new Upload(file, {
      endpoint, uploadUrl: entry.id ? `${endpoint}/${entry.id}` : null,
      chunkSize: conservativeChunk(current.limits.chunkMaxBytes),
      retryDelays: RETRY_DELAYS_MS, parallelUploads: 1, storeFingerprintForResuming: false,
      httpStack: new TimingHttpStack(current.limits.uploadRequestBudgetSeconds * 1000, phase => {
        if (phase === 'ack' && live(entry, owned)) announce(`${entry.name} transmitted this chunk. Waiting for the server to confirm it.`);
      }),
      headers: { 'X-CSRF-Token': current.csrfToken },
      metadata: metadataHeader(entry),
      onShouldRetry: (failure, attempt) => {
        const status = failure.originalResponse ? failure.originalResponse.getStatus() : 0;
        return attempt < RETRY_DELAYS_MS.length && (status === 0 || status === 408 || status === 409 || status === 423 || status === 429 || status >= 500);
      },
      onUploadUrlAvailable: () => {
        const id = upload.url?.split('/').at(-1);
        if (live(entry, owned) && id && /^[0-9a-f]{32}$/.test(id)) { identify(entry, id); persist(entry, { id }); }
      },
      onProgress: sent => {
        if (!live(entry, owned) || entry.state !== 'uploading') return;
        initialSent ??= sent;
        change(entry, { sent: Math.max(entry.sent, sent), rate: Math.max(0, sent - initialSent) / Math.max(1, (performance.now() - started) / 1000) });
      },
      onChunkComplete: (_chunk, committed) => { if (live(entry, owned)) change(entry, { committed, sent: Math.max(entry.sent, committed) }); },
      onSuccess: () => {
        active.current.delete(entry.local);
        if (!live(entry, owned)) { render(); return; }
        change(entry, { state: 'finalizing', sent: entry.size, committed: entry.size, rate: 0 });
        announce(`${entry.name} transmitted. Waiting for saved confirmation.`);
        void refresh();
      },
      onError: failure => {
        active.current.delete(entry.local);
        if (showQuietPage(failure)) return;
        if (!live(entry, owned)) { render(); return; }
        if (failure instanceof DetailedError && failure.originalResponse?.getStatus() === 403) void refresh();
        change(entry, { state: 'interrupted', error: transferError(failure), rate: 0 });
        announce(`${entry.name} interrupted. Retry or reselect the file.`);
      },
    });
    entry.upload = upload;
    upload.start();
  }

  useEffect(() => {
    if (!session || admitting.current) return;
    if (entries.current.some(entry => entry.state === 'queued' && entry.file && !entry.id && !entry.terminal)) {
      if (!active.current.size) void admitQueued(session);
      return;
    }
    for (const entry of entries.current) {
      if (active.current.size >= session.limits.sessionActiveTransfers) break;
      if (entry.state !== 'queued' || !entry.file || entry.terminal) continue;
      beginTransfer(entry, session);
    }
  }, [view, session]);

  async function pause(entry: Entry) {
    change(entry, { state: 'paused', rate: 0 });
    try { await entry.upload?.abort(); }
    catch (failure) { change(entry, { error: problem(failure) }); }
    finally { active.current.delete(entry.local); render(); }
  }

  async function cancel(entry: Entry, current: Session | null = session) {
    if (!current) return;
    const owned = current.sessionScope;
    change(entry, { state: 'cancelling', cancelPending: true, rate: 0, error: '' });
    void entry.upload?.abort().catch(() => {});
    if (entry.attempt) setCancelling(token, entry.attempt, true);
    try {
      if (!entry.id) {
        // Creation may be unconfirmed: recover the verified identity first so a
        // reservation can never still appear after we claim cancellation.
        const id = await createUpload(current, entry);
        if (!sameScope(owned)) return;
        if (entry.terminal && entry.state === 'completed') return;
        identify(entry, id);
        persist(entry, { id });
      }
      if (!entry.id) throw new ApiError(503, 'REQUEST_FAILED');
      await Upload.terminate(`${endpoint}/${entry.id}`, { headers: { 'X-CSRF-Token': current.csrfToken },
        retryDelays: RETRY_DELAYS_MS, onShouldRetry: failure => !failure.originalResponse });
      if (!sameScope(owned)) return;
      if (entry.terminal && entry.state === 'completed') return;
      if (entry.attempt) removeAttempt(token, entry.attempt);
      change(entry, { state: 'cancelled', terminal: true, file: undefined, upload: undefined, error: '' });
      announce(`${entry.name} cancelled.`); void refresh();
    } catch (failure) {
      if (!sameScope(owned) || entry.terminal) return;
      if (showQuietPage(failure)) return;
      const response = failure instanceof DetailedError ? failure.originalResponse : null;
      if (response?.getStatus() === 409) {
        let code = '';
        try { code = JSON.parse(response.getBody()).error?.code; } catch { /* non-JSON proxy body */ }
        if (code === 'UPLOAD_FINALIZING') {
          if (entry.attempt) setCancelling(token, entry.attempt, false);
          if (!entry.terminal) change(entry, { state: 'finalizing', error: 'This file already reached finalizing, so it cannot be cancelled. Waiting for saved confirmation.', cancelPending: false });
          announce(`${entry.name} is finalizing and cannot be cancelled.`);
          void refresh();
          return;
        }
      }
      if (!sameScope(owned) || entry.terminal) return;
      change(entry, { state: 'cancelling', error: transferError(failure as Error | DetailedError) });
    } finally { active.current.delete(entry.local); change(entry, { cancelPending: false }); }
  }

  async function matchFile() {
    if (!reselection) return;
    const { entry, file } = reselection;
    setMatching(true); setError('');
    try {
      if (!entry.id) throw new Error('NO_IDENTITY');
      const response = await fetch(`${endpoint}/${entry.id}`, { method: 'HEAD', cache: 'no-store', headers: { 'Tus-Resumable': '1.0.0' } });
      if (!response.ok) throw new ApiError(response.status, 'REQUEST_FAILED');
      const metadata = new Map((response.headers.get('Upload-Metadata') || '').split(',').map(item => {
        const [field, encoded] = item.trim().split(' ');
        return [field, new TextDecoder().decode(Uint8Array.from(atob(encoded || ''), char => char.charCodeAt(0)))];
      }));
      if (Number(response.headers.get('Upload-Length')) !== file.size || metadata.get('filename') !== file.name ||
        metadata.get('lastModified') !== String(file.lastModified)) {
        throw new Error('FILE_MISMATCH');
      }
      const committed = Number(response.headers.get('Upload-Offset'));
      entry.lastModified = file.lastModified;
      change(entry, { file, state: 'queued', sent: committed, committed, error: '' });
      setReselection(null);
    } catch (failure) {
      setError(failure instanceof Error && failure.message === 'FILE_MISMATCH' ?
        'This file does not match the original name, size and modification time. Select the original file, or add this as a new upload.' :
        failure instanceof Error && failure.message === 'NO_IDENTITY' ?
        'This upload is not yet matched to the server. Use Retry recovery before reselecting the original file.' : problem(failure));
      setReselection(null);
    } finally { setMatching(false); }
  }

  const selected = view.filter(item => item.state !== 'cancelled');
  const total = selected.reduce((sum, item) => sum + item.size, 0);
  const transmitted = selected.reduce((sum, item) => sum + item.sent, 0);
  const saved = selected.filter(item => item.state === 'completed');
  const savedBytes = saved.reduce((sum, item) => sum + item.size, 0);
  return <Shell><div className="live-only" role="status" aria-live="polite">{announcement}</div>
    <Alert message={error} />
    {loading ? <p role="status">Checking this invitation…</p> : !session ? <div className="hero-grid">
      <div className="hero-copy"><h1 className="screen-title">A little space to share.</h1><p>Enter the key shared separately by your host and the name you want shown on your files. Collection details appear after you unlock.</p>
        <p className="product-note">Your receipts belong only to this browser. Clearing cookies or switching devices loses access.</p></div>
      <form className="form-card" onSubmit={unlock}><h2>Unlock this collection</h2>
        <div className="field"><label htmlFor="collection-key">Collection key</label><input id="collection-key" type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} required /></div>
        <div className="field"><label htmlFor="display-name">Your display name</label><input id="display-name" autoComplete="nickname" value={name} maxLength={80} onChange={event => setName(event.target.value)} required /></div>
        <button className="primary" disabled={unlocking || cooldown > 0}>{cooldown ? `Try again in ${cooldown}s` : unlocking ? 'Unlocking…' : 'Unlock collection'}</button>
      </form></div> : <>
      <div className="collection-head"><div><h1 className="screen-title">{session.title}</h1><p>{session.welcome}</p></div>
        <span className="pill">Until {new Date(session.expiresAt).toLocaleDateString()}</span></div>
      <div className="summary-card summary-grid"><div><strong>{bytes(session.remainingBytes)}</strong><span>Remaining allowance</span></div>
        <div><strong>{saved.length} files</strong><span>{bytes(savedBytes)} confirmed saved</span></div><div><strong>{bytes(total)}</strong><span>Selected in this browser</span></div></div>
      <div className="overall-progress"><strong>{bytes(transmitted)} of {bytes(total)} transmitted</strong>
        <progress aria-label="Overall bytes transmitted, not saved confirmation" max={total || 1} value={transmitted} />
        <p>Transmitted bytes are not a saved receipt. Only “Completed” confirms storage.</p></div>
      <div className={`upload-zone ${drag ? 'dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={event => { event.preventDefault(); setDrag(false); if ([...event.dataTransfer.items].some(item => item.webkitGetAsEntry()?.isDirectory)) {
          setError('Folders are not supported. Select individual files.'); return;
        } choose(event.dataTransfer.files); }}>
        <div><strong>Drop files here, or choose from your device.</strong><p>Up to {bytes(session.limits.fileMaxBytes)} per file, within the remaining allowance. {session.limits.sessionActiveTransfers} files upload at a time.</p>
          <input ref={picker} type="file" multiple tabIndex={-1} aria-label="Choose files" onChange={event => { choose(event.target.files); event.target.value = ''; }} />
          <button className="primary" onClick={() => picker.current?.click()}>Choose files or photos</button></div></div>
      {storageNote && <p className="notice">{storageNote}</p>}
      <p className="product-note">Keep this tab open and your phone awake. Background uploads are not guaranteed. After a reload, reselect the original file to resume; an unconfirmed upload is matched by its original selection rather than creating a second copy.</p>
      <div className="section-head"><h2>Your private receipts</h2><button className="text-button" onClick={() => { pollFailures.current = 0; void refresh(); }}>Refresh status</button></div>
      {!view.length && <p className="notice">No files yet. Choose files to start your collection.</p>}
      <ul className="queue product-queue">{view.map(item => <li className="file-row" key={item.local}>
        <div className="file-icon" aria-hidden="true">{item.state === 'completed' ? '✓' : '↑'}</div>
        <div className="file-main"><strong>{item.name}</strong><small>{bytes(item.size)} · {bytes(item.sent)} transmitted · {item.state === 'interrupted' && !item.file ? 'reselect to read committed offset' : `${bytes(item.committed)} confirmed offset`}</small>
          <progress aria-label={`${item.name} bytes transmitted`} max={item.size || 1} value={item.sent} />
          {item.rate > 0 && item.state === 'uploading' && <small>{bytes(item.rate)}/s · about {Math.ceil((item.size - item.sent) / item.rate)}s remaining</small>}
          {item.error && <p className="field-error">{item.error}</p>}
          {item.completedAt && <small>Saved {new Date(item.completedAt).toLocaleString()}</small>}
        </div><div className="file-side"><span className="state-word">{item.state === 'finalizing' ? 'Finalizing — not yet saved' : item.state[0].toUpperCase() + item.state.slice(1)}</span>
          <div className="file-actions">
            {item.state === 'uploading' && <button className="text-button" onClick={() => { const entry = entries.current.find(e => e.local === item.local)!; void pause(entry); }}>Pause</button>}
            {['paused', 'interrupted', 'failed'].includes(item.state) && <button className="text-button" disabled={active.current.has(item.local)} onClick={() => {
              const entry = entries.current.find(e => e.local === item.local)!;
              if (entry.file) change(entry, { state: 'queued' });
              else if (!entry.id && session) void recoverAttempts(session);
              else { target.current = entry; reselect.current?.click(); }
            }}>{item.file ? 'Retry / resume' : !item.id ? 'Retry recovery' : 'Reselect to resume'}</button>}
            {!['completed', 'cancelled', 'finalizing'].includes(item.state) && <button className="text-button" disabled={item.cancelPending} onClick={() => void cancel(entries.current.find(e => e.local === item.local)!)}>
              {item.cancelPending ? 'Cancelling…' : item.state === 'cancelling' ? 'Retry cancellation' : 'Cancel'}
            </button>}
          </div></div></li>)}</ul>
      <input className="live-only" ref={reselect} type="file" tabIndex={-1} aria-label="Reselect original file" onChange={event => {
        const file = event.target.files?.[0]; if (file && target.current) setReselection({ entry: target.current, file }); event.target.value = '';
      }} />
      {reselection && <Confirm title="Resume with this original file?" confirm={() => void matchFile()} close={() => setReselection(null)} busy={matching}>
        <p>Resume {reselection.entry.name} using {reselection.file.name}? Name, size and modification time must match. Those checks cannot prove identical contents: confirm this is the original, unchanged file.</p>
      </Confirm>}
    </>}
  </Shell>;
}
