
// Ticket 03 timing envelope for the official tus-js-client upload engine.
//
// Keeps the installed tus orchestration (creation, HEAD/resume, PATCH,
// DELETE/termination, retryDelays) and only wraps its XHR HTTP stack so a
// stalled or unacknowledged request is bounded instead of hanging:
//   * 60 s sending inactivity — reset on transmitted-progress events;
//   * a distinct bounded acknowledgment wait once the whole request body has
//     been transmitted;
//   * an overall per-request budget matching the server's advertised upload
//     request budget (120 s by default).
// On expiry the request is aborted and the in-flight tus request rejects, so
// the official retry/backoff and resume logic handles it. The underlying XHR
// adapter stays the installed `DefaultHttpStack`.

import { DefaultHttpStack } from 'tus-js-client';
import type { HttpRequest, HttpResponse, HttpStack } from 'tus-js-client';

export const SEND_IDLE_MS = 60_000;
export const ACK_WAIT_MS = 30_000;
export const REQUEST_BUDGET_MS_FALLBACK = 120_000;
export const CONSERVATIVE_CHUNK_BYTES = 256 * 1024;
export const RETRY_DELAYS_MS: number[] = [0, 2000, 5000, 10000];

// Deliberately conservative start: never above the server ceiling, and only
// the fixed 256 KiB slice — no adaptive growth.
export function conservativeChunk(ceiling: number): number {
  const bounded = Number.isSafeInteger(ceiling) && ceiling > 0 ? ceiling : CONSERVATIVE_CHUNK_BYTES;
  return Math.max(1, Math.min(CONSERVATIVE_CHUNK_BYTES, bounded));
}

export type TransferPhase = 'sending' | 'ack';

class TimedRequest implements HttpRequest {
  private idle: ReturnType<typeof setTimeout> | undefined;
  private budget: ReturnType<typeof setTimeout> | undefined;
  private settled = false;
  private phase: 'idle' | 'sending' | 'ack' = 'idle';
  private readonly trip: Promise<never>;
  private rejectTrip!: (error: unknown) => void;

  constructor(private readonly inner: HttpRequest, private readonly budgetMs: number,
    private readonly onPhase?: (phase: TransferPhase) => void) {
    this.trip = new Promise<never>((_resolve, reject) => { this.rejectTrip = reject; });
  }

  getMethod(): string { return this.inner.getMethod(); }
  getURL(): string { return this.inner.getURL(); }
  setHeader(header: string, value: string): void { this.inner.setHeader(header, value); }
  getHeader(header: string): string | undefined { return this.inner.getHeader(header); }
  getUnderlyingObject(): unknown { return this.inner.getUnderlyingObject(); }

  setProgressHandler(handler: (bytesSent: number) => void): void {
    this.inner.setProgressHandler(bytesSent => {
      if (this.phase === 'sending') this.arm(SEND_IDLE_MS, 'SEND_STALLED');
      handler(bytesSent);
    });
  }

  send(body: unknown): Promise<HttpResponse> {
    const xhr = this.inner.getUnderlyingObject() as XMLHttpRequest | undefined;
    this.budget = setTimeout(() => this.tripWith('REQUEST_BUDGET'), this.budgetMs);
    if (xhr && xhr.upload) {
      xhr.upload.onload = () => {
        // Body fully transmitted: switch to the distinct bounded ack wait.
        if (this.settled) return;
        this.phase = 'ack';
        this.arm(ACK_WAIT_MS, 'ACK_TIMEOUT');
        this.onPhase?.('ack');
      };
    }
    this.phase = 'sending';
    const hasBody = body !== null && body !== undefined;
    if (hasBody) {
      // Sending inactivity only applies while a request body is transmitted.
      this.arm(SEND_IDLE_MS, 'SEND_STALLED');
      this.onPhase?.('sending');
    }
    const inFlight = this.inner.send(body);
    return Promise.race([inFlight, this.trip]).then(
      response => { this.finish(); return response; },
      error => { this.finish(); throw error; },
    );
  }

  abort(): Promise<void> {
    this.finish();
    return this.inner.abort();
  }

  private arm(ms: number, code: string): void {
    if (this.idle !== undefined) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.tripWith(code), ms);
  }

  private tripWith(code: string): void {
    if (this.settled) return;
    this.settled = true;
    this.clear();
    void this.inner.abort();
    this.rejectTrip(Object.assign(new Error(code), { code }));
  }

  private finish(): void {
    if (this.settled) return;
    this.settled = true;
    this.clear();
  }

  private clear(): void {
    if (this.idle !== undefined) clearTimeout(this.idle);
    if (this.budget !== undefined) clearTimeout(this.budget);
    this.idle = undefined;
    this.budget = undefined;
  }
}

export class TimingHttpStack implements HttpStack {
  private readonly base = new DefaultHttpStack({});

  constructor(private readonly budgetMs: number = REQUEST_BUDGET_MS_FALLBACK,
    private readonly onPhase?: (phase: TransferPhase) => void) {}

  createRequest(method: string, url: string): HttpRequest {
    return new TimedRequest(this.base.createRequest(method, url), this.budgetMs, this.onPhase);
  }

  getName(): string {
    return 'TimingHttpStack';
  }
}
