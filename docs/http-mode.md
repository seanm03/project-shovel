# Opt-in HTTP Core Mode

Project Shovel ships as a static, browser-only site: the default `wasm` core mode runs
the Rust core in the browser and requires no server. The optional Axum adapter in
`crates/api` is an **opt-in, un-deployed** alternative. It is never required for normal
development, tests, or deployment, and the default build makes no network requests with
user data.

## Same-origin topology only

Every page ships a strict CSP with `connect-src 'self'`. HTTP mode is therefore supported
only when the browser and the API share one origin:

* **Local development**: the Vite dev server proxies `/api` to the API on
  `http://127.0.0.1:3000`, so requests stay same-origin even though the two processes use
  different ports.
* **Production / preview**: serve `web/dist` and the API behind one origin with a reverse
  proxy that maps `/api/` to the API process.

A cross-origin `VITE_API_BASE_URL` (for example `http://127.0.0.1:3000` from a page served
on another port) is **not supported**: the browser blocks the request under
`connect-src 'self'`. Supporting it would require relaxing the shipped CSP and adding an
exact origin to `API_ALLOWED_ORIGINS`; that is an explicit, out-of-scope deployment choice,
not a documented example.

## Local development

1. Start the API on its default bind address `127.0.0.1:3000` (`API_BIND_ADDR` overrides
   it). Rust and the API binary are built in CI for this repository; run the binary only
   where the Rust toolchain is permitted.
2. Copy `web/.env.http.example` to `web/.env.http.local` (ignored by `*.local`). It sets
   `VITE_CORE_MODE=http` and keeps `VITE_API_BASE_URL` unset (same-origin).
3. Run `npm --prefix web run dev` (or `npm --prefix web run preview` for a built HTTP-mode
   bundle). Both Vite `server.proxy` and `preview.proxy` forward `/api` to the API target.

The proxy target defaults to `http://127.0.0.1:3000` and can be overridden for local
experiments with `SHOVEL_API_PROXY_TARGET`. The proxy is dev/preview-only and does not
change the build, base path, CSP, or worker configuration.

## Production reverse proxy

Build with `VITE_CORE_MODE=http` (and no `VITE_API_BASE_URL`), serve `web/dist` as static
files, and route `/api/` on the same origin to the API process. Same-origin proxied
requests need no `API_ALLOWED_ORIGINS` entry.

## Configuration

| Variable | Default | Notes |
|----------|---------|-------|
| `VITE_CORE_MODE` | `wasm` | `http` selects `HttpCoreClient`; `fake` is the local test adapter. |
| `VITE_API_BASE_URL` | empty (same origin) | Leave unset; a cross-origin value is blocked by CSP. |
| `SHOVEL_API_PROXY_TARGET` | `http://127.0.0.1:3000` | Dev/preview Vite proxy target only. |
| `API_BIND_ADDR` | `127.0.0.1:3000` | API listen address. |
| `API_ALLOWED_ORIGINS` | empty | Exact-origin CORS allowlist for deliberate cross-origin deployments only; not needed for same-origin requests. |
| `API_REQUEST_TIMEOUT_SECONDS` | `10` | Per-request timeout enforced by the API middleware. |
| `API_REQUEST_BODY_LIMIT_BYTES` | core `MAX_REQUEST_BODY_BYTES` | Request body cap; the configured value is reported in 413 envelopes. |
| `API_MAX_CONCURRENCY` | `8` | Concurrent processing requests allowed by the API. |
| `API_RATE_LIMIT_PERIOD_SECONDS` | `2` | Rate-limit replenishment period per client key. |
| `API_RATE_LIMIT_BURST` | `10` | Rate-limit burst size per client key. |
| `API_TRUST_PROXY` | `false` | When `true`, rate limiting keys on proxy-forwarded client addresses; enable only behind a trusted reverse proxy. |
| `API_LOG` | `toolboxd_api=info` | Tracing filter for the API process. |

`HttpCoreClient` applies a 15-second client-side timeout (`DEFAULT_HTTP_TIMEOUT_MS` in
`web/src/lib/core/http.ts`) and classifies caller aborts as `CANCELLED` and timeouts as
`API_UNAVAILABLE`. Requests are deliberately not retried automatically: batch operations
can be expensive, and the UI surfaces the error so the user can retry explicitly.

## API surface

The adapter reuses the transport-neutral core DTOs and error envelopes:

* `GET /api/v1/health`
* `GET /api/v1/capabilities`
* `POST /api/v1/watchlist/parse`
* `POST /api/v1/watchlist/count-eligible`
* `POST /api/v1/random-picker`
* `POST /api/v1/group-watchlist`

Request-body, field, and row caps, a concurrency limit, rate limiting, request timeouts,
`credentials: 'omit'`/`cache: 'no-store'`, and static-allowlist request logging are
implemented in `crates/api` and `web/src/lib/core/http.ts`. The decision rationale is kept
in the local-only ADR 0002 under `docs/decisions/`.

## Privacy and CSP

HTTP mode is opt-in: only a build configured with `VITE_CORE_MODE=http` sends uploads to
the configured API. The static WASM default never sends files off the browser, and the
shipped CSP `connect-src 'self'` stays byte-identical across all four HTML pages.
