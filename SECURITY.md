# Security Policy

## Reporting a vulnerability

Report security issues privately through GitHub's private vulnerability
reporting on this repository (Security tab -> Report a vulnerability). Please
do not open a public issue for a suspected vulnerability.

Include a description, reproduction steps, and any relevant browser details.

## Scope

The default deployment is a static, client-only site. It has no accounts and
no persistent storage.

* In the default `wasm` core mode, uploaded CSV files are read and processed in
  the browser and are never sent over the network.
* An optional, un-deployed Axum API adapter (`crates/api`) and opt-in
  `VITE_CORE_MODE=http` client exist for operators who choose to run them. They
  are disabled by default and never required for the static site. When enabled
  as documented in `docs/http-mode.md`, uploaded CSV files are sent to the
  configured same-origin API and processed in memory without persistent
  storage; TLS, network exposure, and deployment hardening of that
  operator-run service are outside the default site's scope.
* The deployed pages carry a Content Security Policy that restricts scripts,
  styles, and connections to the same origin.
* The application does not log file contents, titles, labels, or filenames.
  The optional API uses static-allowlist request logging and does not log upload
  contents or user data.
* The frontend is self-hosted and same-origin: there are no third-party fonts,
  CDNs, or runtime assets, and no third-party network requests are made.

Out of scope: issues that require a modified browser, extensions, or a
compromised device; vulnerabilities in GitHub Pages itself; operator
misconfiguration of the opt-in API deployment.
