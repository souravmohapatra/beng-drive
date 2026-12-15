# Transport feasibility research

2026-10-29. Planning only; no production access, implementation, branch or external publication.

## Outcome

The approved slow-network target and per-source limiter are feasible directions, but the current fixed 10 MiB chunks and loopback-peer identity cannot satisfy them. Keep actual public-tunnel acceptance separate from local correctness.

## Slow transfers and deadlines

At 256,000 bits/s shared equally by two transfers, each receives 16,000 bytes/s before overhead. A 10 MiB chunk takes about 655 seconds. A 256 KiB chunk takes about 16.4 seconds; 1 MiB takes about 65.5 seconds. These are arithmetic lower bounds, not measured performance. A conservative small initial chunk with bounded adaptation could preserve faster-link performance, but adaptation is an engineering choice to validate, not an already approved implementation.

Cloudflare currently documents a 125-second default proxy read timeout and 30-second proxy write timeout. Read-timeout increases require Enterprise; write timeout cannot be adjusted. Do not treat these as a universal browser-to-edge upload-duration guarantee: the connection-limits page distinguishes the client/edge and edge/origin legs and points Tunnel users to origin configuration. The supported path must be throttled and measured before accepting production timing. [Error 524](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/), [connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/).

Tunnel `connectTimeout` controls establishing the origin TCP connection, not uploading its body. `keepAliveTimeout` controls disposal of idle keepalive connections. Neither is the proposed 60-second upload-progress watchdog. [Origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/).

Installed tus-js-client 4.3.1 uses XHR upload progress (`lib/browser/httpStack.js:setProgressHandler`) and emits file-level progress as chunk start offset plus XHR bytes (`lib/upload.js:_addChunkToRequest`). `onChunkComplete` follows the successful response and accepted offset. The stock XHR adapter sets no timeout and provides no 60-second no-progress policy. The application currently sets no watchdog; `src/client/guest.tsx` only computes rate from callbacks.

**Important distinction:** bytes transmitted by XHR are not durable NAS progress. Once the chunk body is sent, upload progress events can stop while the origin flushes/acknowledges it. A 60-second “no transmitted bytes” timer covering this entire phase could repeatedly abort valid slow storage. Model sending-body inactivity separately from waiting for the chunk acknowledgment and finalizing the complete file. Finalization must be allowed to settle after the browser response deadline; a new browser attempt must not duplicate reservation. Browser suspend/background scheduling also cannot provide an exact wall-clock watchdog guarantee.

Recommended ticket clarification: 60 seconds without sending progress while the body is actively being sent triggers bounded interruption/retry; after body transmission, show waiting for committed offset with a separate bounded response budget. Finalizing remains an explicit server lifecycle state with bounded polling, not a fake stalled upload. Confirm this distinction with the user before treating the policy as aligned.

## Visitor identity and connector isolation

Cloudflare documents `CF-Connecting-IP` as its client-address header and recommends it over parsing X-Forwarded-For. Same-zone Worker subrequests and Pseudo IPv4 overwrite mode can change its semantics; visitor-IP-removal transforms can remove it. Those settings must be inspected for the actual hostname. [Cloudflare HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/).

Tunnel supports HTTP over a Unix socket using `unix:/path/socket`. [Supported routing protocols](https://developers.cloudflare.com/tunnel/concepts/routing/).

**Proposed smallest trustable path:** a dedicated guest Unix socket reachable only by the app and authorized connector principal, separate from the owner socket. Trust a single strictly validated CF-Connecting-IP only on that isolated ingress. Remove or leave untrusted any direct guest TCP listener in production; mere loopback or Docker gateway provenance does not prove that the caller is cloudflared. A socket restricts access only according to its filesystem permissions; same-UID processes and privileged host operators remain trusted, consistent with the existing admin threat model. Do not mount the SQLite-containing private state directory into an unrelated connector container just to share the socket: use a narrowly scoped socket directory if necessary.

The current Compose publishes guest loopback TCP and the current auth module uses only remoteAddress. Implementing socket provenance therefore reaches runtime configuration, listener lifecycle/stale socket cleanup, Compose bind packaging, host connector permissions, source normalization, spoofing tests and routing documentation. It is not a header-only patch.

Actual cloudflared UID, installation confinement (system service versus container/Snap), available socket traversal permissions, hostname Workers/transforms and unauthorized local principal behavior are unverified. Local fixtures can prove header handling and denied access; the routing acceptance task must prove actual connector reachability and forged-header handling without exposing the owner listener.

## Remaining decisions and tests

- Confirm sending inactivity versus awaiting durable acknowledgment semantics with the user.
- Select concrete initial/max chunk and response budgets only after accounting for two-transfer shared bandwidth and protocol overhead; do not simply raise all timeouts.
- For per-source limiting, visitors sharing one public IP will still share a bucket. Distinct people are not distinguishable by IP; describe the guarantee as distinct verified source addresses, not every visitor.
- A dedicated socket is technically supported, but real-host confinement/identity inspection gates deployed feasibility. No approval to mutate production is implied.
- Test throttled two-transfer uploads, pauses/retries, no-progress interruption, late acknowledgment, background suspension/reload, and stable attempt identity at the actual guest interface.

No target-host or public-tunnel tests ran. The proposed numerical envelope is feasible by chunk-size arithmetic, not yet deployment-validated.
