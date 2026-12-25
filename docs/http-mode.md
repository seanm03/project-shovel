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
   it). This repository's CI compiles and tests `crates/api` but publishes no binary
   artifact; run the API binary only where the Rust toolchain is permitted. Local frontend
   development never requires the API.
2. Copy `web/.env.http.example` to `web/.env.http.local` (ignored by `*.local`). It sets
   `VITE_CORE_MODE=http` and keeps `VITE_API_BASE_URL` unset (same-origin).
3. Run `npm --prefix web run dev:http` (or build with `VITE_CORE_MODE=http` and run
   `npm --prefix web run preview:http` for a built HTTP-mode bundle). The scripts pass
   `--mode http` to Vite, which loads `.env.http.local`; plain `dev`/`preview` load
   `.env.development` (`VITE_CORE_MODE=fake`) or the production build mode instead. Both
   Vite `server.proxy` and `preview.proxy` forward `/api` to the API target.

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
| `API_REQUEST_TIMEOUT_SECONDS` | `10` | Per-request timeout enforced by the API middleware; keep below the 15 s client timeout. |
| `API_REQUEST_BODY_LIMIT_BYTES` | core `MAX_REQUEST_BODY_BYTES` | Request body cap; the configured value is reported in 413 envelopes. |
| `API_MAX_CONCURRENCY` | `8` | Concurrent processing requests allowed by the API. |
| `API_RATE_LIMIT_PERIOD_SECONDS` | `2` | Rate-limit replenishment period per client key. |
| `API_RATE_LIMIT_BURST` | `10` | Rate-limit burst size per client key. |
| `API_TRUST_PROXY` | `false` | When `true`, rate limiting keys on proxy-forwarded client addresses; enable only behind a trusted reverse proxy. |
| `API_LOG` | `toolboxd_api=info` | Tracing filter for the API process. |

`HttpCoreClient` applies a 15-second client-side timeout (`DEFAULT_HTTP_TIMEOUT_MS` in
`web/src/lib/core/http.ts`) and classifies caller aborts as `CANCELLED` and timeouts as
`API_UNAVAILABLE`. Keep `API_REQUEST_TIMEOUT_SECONDS` below 15 seconds (the default is 10)
so the API returns its own 408 envelope before the client timeout fires; the client timeout
is fixed and has no environment override. Requests are deliberately not retried
automatically: batch operations can be expensive, and the UI surfaces the error so the
user can retry explicitly.

A request that reaches `API_REQUEST_TIMEOUT_SECONDS` returns the 408 envelope promptly, but
core parse/compare work already running inside `tokio::task::spawn_blocking` cannot be
preempted. That work continues to completion in the background within the core caps
(2 MiB per file, 10,000 rows per file, 50,000 total group rows, 24 MiB request body) and
the request's concurrency permit is released when the response future is dropped. Treat
`API_MAX_CONCURRENCY` as a limit on active request futures rather than a hard bound on
background CPU work after timeouts.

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
implemented in `crates/api` and `web/src/lib/core/http.ts`.

Design rationale (tracked summary): the adapter is an un-deployed opt-in alternative so the
static WASM site remains the default and requires no server. Supporting only same-origin
requests through the Vite dev/preview proxy or a production reverse proxy keeps the shipped
CSP `connect-src 'self'` unchanged; cross-origin browser calls were rejected because they
would require relaxing that policy and adding an origin allowlist. Body/field/row caps,
concurrency, rate limiting, timeout envelopes, `credentials: 'omit'`, `cache: 'no-store'`,
and static-allowlist logging bound resource use and avoid logging user data. The full
decision record is kept locally (gitignored) as ADR 0002 under `docs/decisions/`; this
summary is the tracked reference.

## Privacy and CSP

HTTP mode is opt-in: only a build configured with `VITE_CORE_MODE=http` sends uploads to
the configured API. The static WASM default never sends files off the browser, and the
shipped CSP `connect-src 'self'` stays byte-identical across all four HTML pages.
