
// Non-secret upload-attempt metadata retained across reloads so an unfinished
// creation can be matched to its verified server identity instead of blindly
// creating a duplicate reservation. One storage key per attempt keeps two tabs
// from clobbering each other's entries, and unresolved recovery metadata is
// never silently evicted. Never stores file contents, collection keys, session
// credentials or CSRF tokens. Removed after confirmed completion/cancellation
// or loss of access.

export type Attempt = {
  attemptId: string;
  name: string;
  size: number;
  lastModified: number;
  id?: string;
  cancelling?: boolean;
};

const PREFIX = 'beng-drive.attempt.v1.';
const SCOPE_PREFIX = 'beng-drive.attempt-scope.v1.';
const ID = /^[A-Za-z0-9_-]{16,64}$/;

let availability: boolean | null = null;

function store(): Storage | null {
  try {
    const localStorage = window.localStorage;
    if (availability === null) {
      const probe = '__beng_drive_probe__';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      availability = true;
    }
    return availability ? localStorage : null;
  } catch {
    availability = false;
    return null;
  }
}

export function storageAvailable(): boolean {
  return store() !== null;
}

// Secure identifiers only: never fall back to Math.random for upload identity.
export function randomId(): string {
  const webCrypto = typeof crypto !== 'undefined' ? crypto : undefined;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') return webCrypto.randomUUID().replace(/-/g, '');
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    return Array.from(webCrypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('CRYPTO_UNAVAILABLE');
}

const attemptPrefix = (token: string) => `${PREFIX}${token}.`;
const scopeKey = (token: string) => `${SCOPE_PREFIX}${token}`;

function valid(value: unknown): value is Attempt {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item.attemptId === 'string' && ID.test(item.attemptId)
    && typeof item.name === 'string' && item.name.length > 0
    && Number.isSafeInteger(item.size) && (item.size as number) >= 0
    && Number.isSafeInteger(item.lastModified)
    && (item.id === undefined || typeof item.id === 'string')
    && (item.cancelling === undefined || typeof item.cancelling === 'boolean');
}

function readAttempt(token: string, attemptId: string): Attempt | null {
  const storage = store();
  if (!storage || !ID.test(attemptId)) return null;
  try {
    const raw = storage.getItem(attemptPrefix(token) + attemptId);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return valid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function listAttempts(token: string): Attempt[] {
  const storage = store();
  if (!storage) return [];
  const prefix = attemptPrefix(token);
  const attempts: Attempt[] = [];
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key || !key.startsWith(prefix)) continue;
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? 'null');
      if (valid(parsed)) attempts.push(parsed);
    }
  } catch {
    return attempts;
  }
  return attempts;
}

export function saveAttempt(token: string, attempt: Attempt): void {
  const storage = store();
  if (!storage || !ID.test(attempt.attemptId)) return;
  const previous = readAttempt(token, attempt.attemptId);
  // Merge so a later persist cannot clobber a persisted cancellation intent.
  const merged: Attempt = {
    attemptId: attempt.attemptId,
    name: attempt.name,
    size: attempt.size,
    lastModified: attempt.lastModified,
    id: attempt.id ?? previous?.id,
    cancelling: attempt.cancelling ?? previous?.cancelling,
  };
  try {
    storage.setItem(attemptPrefix(token) + attempt.attemptId, JSON.stringify(merged));
  } catch {
    availability = false;
  }
}

export function removeAttempt(token: string, attemptId: string): void {
  const storage = store();
  if (!storage || !ID.test(attemptId)) return;
  try {
    storage.removeItem(attemptPrefix(token) + attemptId);
  } catch {
    /* Access already lost. */
  }
}

export function setCancelling(token: string, attemptId: string, cancelling: boolean): void {
  const previous = readAttempt(token, attemptId);
  if (!previous) return;
  saveAttempt(token, { ...previous, cancelling });
}

export function clearAttempts(token: string): void {
  const storage = store();
  if (!storage) return;
  const prefix = attemptPrefix(token);
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
    storage.removeItem(scopeKey(token));
  } catch {
    /* Access already lost. */
  }
}

export function loadScope(token: string): string | null {
  const storage = store();
  if (!storage) return null;
  try {
    return storage.getItem(scopeKey(token));
  } catch {
    return null;
  }
}

export function saveScope(token: string, scope: string): void {
  const storage = store();
  if (!storage) return;
  try {
    storage.setItem(scopeKey(token), scope);
  } catch {
    availability = false;
  }
}
