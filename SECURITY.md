# Security Policy

## Reporting a vulnerability

Report security issues privately through GitHub's private vulnerability
reporting on this repository (Security tab -> Report a vulnerability). Please
do not open a public issue for a suspected vulnerability.

Include a description, reproduction steps, and any relevant browser details.

## Scope

This is a static, client-only site. It has no server, no accounts, and no
storage.

* Uploaded CSV files are read and processed in the browser and are never sent
  over the network.
* The deployed pages carry a Content Security Policy that restricts scripts,
  styles, and connections to the same origin.
* The application does not log file contents, titles, labels, or filenames.
* The frontend is self-hosted and same-origin: there are no third-party fonts,
  CDNs, or runtime assets, and no third-party network requests are made.

Out of scope: issues that require a modified browser, extensions, or a
compromised device; vulnerabilities in GitHub Pages itself.
