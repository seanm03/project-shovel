# Security Policy

## Reporting a vulnerability

Report security issues privately through GitHub's private vulnerability
reporting on this repository (Security tab -> Report a vulnerability). Please
do not open a public issue for a suspected vulnerability.

Include a description, reproduction steps, and any relevant browser details.

## Scope

The default deployment is a static, client-only site. It has no accounts and
no persistent storage.

* In the default `wasm` core mode (and the local `fake` adapter), uploaded CSV
  files are read and processed in the browser and are never sent over the
  network. The default build exposes no metadata controls and makes no external
  requests.
* An optional, un-deployed Axum API adapter (`crates/api`) and opt-in
  `VITE_CORE_MODE=http` client exist for operators who choose to run them. They
  are disabled by default and never required for the static site. When enabled
  as documented in `docs/http-mode.md`, uploaded CSV files are sent to the
  configured same-origin API and processed in memory without persistent
  storage; TLS termination, network exposure, and deployment hardening of that
  operator-run service are the operator's responsibility.
* The deployed pages carry a Content Security Policy that restricts scripts,
  styles, connections, and workers to the same origin. The only external origin
  is the uniform `img-src 'self' data: https://image.tmdb.org` allowance for
  opt-in TMDB poster images; `connect-src 'self'` and `worker-src 'self'` are
  unchanged, and there are no remote fonts, scripts, or styles.
* The application does not log file contents, titles, labels, or filenames.
  The optional API uses static-allowlist request logging and does not log upload
  contents or user data.

### Opt-in TMDB metadata threat model

Metadata is off by default and is available only in operator-enabled HTTP mode.

* **Server-side credential only.** The TMDB credential (`TMDB_READ_ACCESS_TOKEN`
  preferred, `TMDB_API_KEY` fallback) lives only in the API process
  environment. It is never placed in client code, `VITE_*` variables,
  `web/.env.http.example`, build output, logs, or error envelopes. Startup
  configuration errors name the variable and expected form only, never the
  supplied value.
* **No title/token logging, no titles in URLs.** Titles, years, and dedupe keys
  travel only in the POST multipart body, never in URLs. The metadata route logs
  the static label `metadata.enrich` only; outbound TMDB URLs and bodies are not
  logged at info level and are redacted/omitted at debug. Metadata responses
  carry `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and
  `Referrer-Policy: no-referrer`.
* **Memory-only.** Metadata is deduplicated per request in memory only. There is
  no shared server cache, database, or browser storage, and the browser clears
  its in-memory metadata map on file change, file removal, or unmount.
* **Untrusted metadata text.** Titles, director, tagline, and genre names from
  TMDB are treated as untrusted: they are rendered as escaped text nodes with
  `dir="auto"` and `overflow-wrap: anywhere`, never via `{@html}`, inline
  styles, inline scripts, or HTML injection.
* **Poster URLs and CSP.** Poster URLs are constructed server-side only under
  `https://image.tmdb.org/t/p/` at fixed sizes (`w500`, `w342`), validated again
  in the browser, and fall back to the deterministic `FilmPoster` on any error.
  The CSP `img-src` allowance is defense in depth; poster bytes are never
  proxied or rehosted. After explicit opt-in, browser poster loads expose the
  user's IP address and the chosen poster to TMDB's CDN.
* **Operator hardening.** `API_METADATA_ENABLED` should stay off unless needed.
  Same-origin CORS is not an authentication boundary: public deployments should
  add reverse-proxy rate limits and access controls in front of
  `/api/v1/metadata/enrich`, keep `API_RATE_LIMIT_*`, `API_MAX_CONCURRENCY`,
  body caps, and `API_METADATA_*` limits conservative, enable
  `API_TRUST_PROXY=true` only behind a trusted reverse proxy, and monitor for
  429/503/504 abuse. TMDB API usage is non-commercial unless a separate written
  commercial agreement is in place.

Out of scope: issues that require a modified browser, extensions, or a
compromised device; vulnerabilities in GitHub Pages itself; operator
misconfiguration of the opt-in API or metadata deployment (including leaked
operator credentials or public exposure without rate limits); TMDB upstream
availability or data accuracy.
